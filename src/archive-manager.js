import { execFile } from 'node:child_process';
import { access, lstat, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { ensureDirectory, isSafeArchiveEntry } from './utils.js';
import { validateServerData, validationError } from './server-validator.js';

const execFileAsync = promisify(execFile);
const ARCHIVE_EXTENSIONS = ['.mcpack', '.tar.gz', '.tgz', '.zip'];

export function archiveType(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (ARCHIVE_EXTENSIONS.some((extension) => lower.endsWith(extension))) return 'tar';
  throw new Error('Supported import formats: .mcpack, .tar.gz, .tgz, and .zip');
}

export async function runFile(command, args, options = {}) {
  try {
    return await execFileAsync(command, args, { maxBuffer: 64 * 1024 * 1024, ...options });
  } catch (error) {
    const detail = String(error?.stderr || error?.stdout || error?.message || error).trim();
    throw new Error(`${command} failed: ${detail}`);
  }
}

export class ArchiveManager {
  constructor({ dataDirectory, serverDirectory, stateDirectory }) {
    this.dataDirectory = dataDirectory;
    this.serverDirectory = serverDirectory;
    this.stateDirectory = stateDirectory;
    this.stagingDirectory = path.join(stateDirectory, 'staging');
  }

  async initialize() {
    await Promise.all([
      ensureDirectory(this.dataDirectory),
      ensureDirectory(this.serverDirectory),
      ensureDirectory(this.stagingDirectory)
    ]);
  }

  async createPortableArchive(outputFile, manifest, options = {}) {
    await ensureDirectory(path.dirname(outputFile));
    const marker = path.join(this.serverDirectory, '.mc-launcher-manifest.json');
    await writeFile(marker, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    try {
      const additionalExcludes = (options.excludePaths || []).map((entry) => `--exclude=./${entry}`);
      await runFile('tar', [
        '-czf', outputFile,
        '--exclude=./logs',
        '--exclude=./crash-reports',
        '--exclude=./cache',
        '--exclude=./.cache',
        '--exclude=./.DS_Store',
        '--exclude=./.fabric/processedMods',
        '--exclude=./.fabric/remappedJars',
        '--exclude=*/session.lock',
        ...additionalExcludes,
        '-C', this.serverDirectory,
        '.'
      ]);
    } finally {
      await rm(marker, { force: true });
    }
    return stat(outputFile);
  }

  async extractArchive(archiveFile, options = {}) {
    const { validateServer = true } = options;
    const type = archiveType(archiveFile);
    const staging = await mkdtemp(path.join(this.stagingDirectory, 'import-'));
    try {
      const entries = await this.#listEntries(archiveFile, type);
      if (entries.length === 0) throw new Error('The archive is empty');
      const unsafe = entries.find((entry) => !isSafeArchiveEntry(entry));
      if (unsafe) throw new Error(`Unsafe archive path: ${unsafe}`);

      if (type === 'zip') {
        await runFile('unzip', ['-oq', archiveFile, '-d', staging]);
      } else {
        await runFile('tar', ['-xzf', archiveFile, '--no-same-owner', '--no-same-permissions', '-C', staging]);
      }
      await this.#removeMacMetadata(staging);
      const root = await this.#unwrapRoot(staging);
      await this.#rejectLinks(root);
      if (validateServer) await this.#validateServerRoot(root);
      return { staging, root };
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  }

  async installExtracted({ staging, root }) {
    const previous = path.join(this.stateDirectory, `previous-${Date.now()}`);
    let movedPrevious = false;
    try {
      await access(this.serverDirectory);
      const currentEntries = await readdir(this.serverDirectory);
      if (currentEntries.length > 0) {
        await rename(this.serverDirectory, previous);
        movedPrevious = true;
      } else {
        await rm(this.serverDirectory, { recursive: true, force: true });
      }
      if (root === staging) {
        await rename(staging, this.serverDirectory);
      } else {
        await rename(root, this.serverDirectory);
        await rm(staging, { recursive: true, force: true });
      }
      if (movedPrevious) await rm(previous, { recursive: true, force: true });
    } catch (error) {
      await rm(this.serverDirectory, { recursive: true, force: true });
      if (movedPrevious) await rename(previous, this.serverDirectory).catch(() => {});
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  }

  async #listEntries(archiveFile, type) {
    if (type === 'tar') {
      const verbose = await runFile('tar', ['-tvzf', archiveFile]);
      const linked = verbose.stdout.split(/\r?\n/).find((line) => /^[lh]/.test(line));
      if (linked) throw new Error('Archive links are not allowed');
    }
    const result = type === 'zip' ? await runFile('unzip', ['-Z1', archiveFile]) : await runFile('tar', ['-tzf', archiveFile]);
    return result.stdout.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
  }

  async #unwrapRoot(staging) {
    const ignored = new Set(['.DS_Store', '__MACOSX']);
    const entries = (await readdir(staging, { withFileTypes: true })).filter((entry) => !ignored.has(entry.name));
    if (entries.length === 1 && entries[0].isDirectory()) return path.join(staging, entries[0].name);
    return staging;
  }

  async #removeMacMetadata(directory) {
    await rm(path.join(directory, '__MACOSX'), { recursive: true, force: true });
  }

  async #rejectLinks(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const location = path.join(directory, entry.name);
      const info = await lstat(location);
      if (info.isSymbolicLink()) throw new Error(`Symbolic links are not allowed: ${entry.name}`);
      if (info.isDirectory()) await this.#rejectLinks(location);
    }
  }

  async #validateServerRoot(root) {
    const properties = path.join(root, 'server.properties');
    const world = path.join(root, 'world', 'level.dat');
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const hasJar = entries.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jar'));
    const hasProperties = await access(properties).then(() => true).catch(() => false);
    const hasWorld = await access(world).then(() => true).catch(() => false);
    if (!hasJar && !hasProperties && !hasWorld) {
      throw new Error('This does not look like a Minecraft server directory');
    }
    const report = await validateServerData(root);
    if (!report.valid) throw new Error(validationError(report));
  }
}
