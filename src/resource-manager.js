import { createReadStream } from 'node:fs';
import {
  access,
  copyFile,
  cp,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat
} from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ensureDirectory, formatTimestamp } from './utils.js';
import { archiveType, runFile } from './archive-manager.js';

const ARCHIVE_PATTERN = /\.(?:mcpack|tar\.gz|tgz|zip)$/i;
const BUSY_TASKS = ['import', 'restore', 'snapshot', 'world-import', 'mods-import'];

async function exists(location) {
  return access(location).then(() => true).catch(() => false);
}

export async function resolveWorldName(serverDirectory) {
  const properties = await readFile(path.join(serverDirectory, 'server.properties'), 'utf8').catch(() => '');
  const entry = properties.split(/\r?\n/).find((line) => /^\s*level-name\s*=/.test(line));
  const name = (entry?.replace(/^\s*level-name\s*=\s*/, '') || 'world').trim();
  if (!name || path.isAbsolute(name) || name.includes('\0')) throw new Error('server.properties contains an unsafe level-name');
  const resolved = path.resolve(serverDirectory, name);
  if (resolved === serverDirectory || !resolved.startsWith(`${serverDirectory}${path.sep}`)) {
    throw new Error('server.properties level-name must stay inside the server directory');
  }
  return { name, directory: resolved };
}

export class ResourceManager {
  constructor({ serverDirectory, stateDirectory, uploadManager, archiveManager, snapshotManager, serverManager, taskManager }) {
    this.serverDirectory = serverDirectory;
    this.stateDirectory = stateDirectory;
    this.uploadManager = uploadManager;
    this.archiveManager = archiveManager;
    this.snapshotManager = snapshotManager;
    this.serverManager = serverManager;
    this.taskManager = taskManager;
    this.exportDirectory = path.join(stateDirectory, 'exports');
    this.stagingDirectory = path.join(stateDirectory, 'resource-staging');
  }

  async initialize() {
    await Promise.all([ensureDirectory(this.exportDirectory), ensureDirectory(this.stagingDirectory)]);
  }

  async status() {
    const world = await resolveWorldName(this.serverDirectory);
    const modsDirectory = path.join(this.serverDirectory, 'mods');
    const mods = await readdir(modsDirectory, { withFileTypes: true }).catch(() => []);
    return {
      world: { name: world.name, available: await exists(path.join(world.directory, 'level.dat')) },
      mods: { count: mods.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jar')).length }
    };
  }

  importWorld(uploadId, startAfter = true) {
    this.#assertIdle();
    return this.taskManager.create('world-import', async (progress) => {
      const archive = await this.uploadManager.resolve(uploadId);
      if (!ARCHIVE_PATTERN.test(archive)) throw new Error('World import must be a .zip, .tar.gz, .tgz, or .mcpack archive');
      progress(5, '正在检查并解压世界文件');
      const extracted = await this.archiveManager.extractArchive(archive, { validateServer: false });
      let installed = false;
      try {
        if (!await exists(path.join(extracted.root, 'level.dat'))) {
          throw new Error('压缩包中没有找到 level.dat；请选择 world 文件夹本身并压缩');
        }
        await this.#stopAndSnapshot(progress, 'before-world-import');
        const world = await resolveWorldName(this.serverDirectory);
        progress(72, `正在替换世界 ${world.name}`);
        await this.#replaceDirectory(extracted.root, world.directory, 'world');
        installed = true;
        await rm(extracted.staging, { recursive: true, force: true });
        await this.uploadManager.remove(uploadId);
        await this.snapshotManager.prune();
        if (startAfter) {
          progress(90, '正在启动 Minecraft');
          await this.serverManager.start();
        }
        return { imported: world.name, started: startAfter };
      } finally {
        if (!installed) await rm(extracted.staging, { recursive: true, force: true });
      }
    }, uploadId);
  }

  importMods(uploadIds, startAfter = true) {
    this.#assertIdle();
    const ids = [...new Set(Array.isArray(uploadIds) ? uploadIds : [])];
    if (ids.length === 0 || ids.length > 200) throw new Error('请选择 1 到 200 个模组文件');
    return this.taskManager.create('mods-import', async (progress) => {
      const staging = await mkdtemp(path.join(this.stagingDirectory, 'mods-'));
      const extractedDirectories = [];
      try {
        const jars = [];
        const names = new Set();
        for (let index = 0; index < ids.length; index += 1) {
          const uploaded = await this.uploadManager.resolve(ids[index]);
          const name = path.basename(uploaded).replace(/^[0-9a-f-]{36}-/i, '');
          progress(5 + (index / ids.length) * 25, `正在检查 ${name}`);
          if (name.toLowerCase().endsWith('.jar')) {
            await runFile('unzip', ['-tqq', uploaded]);
            const target = path.join(staging, path.basename(name));
            if (names.has(path.basename(name))) throw new Error(`存在重名模组：${path.basename(name)}`);
            await copyFile(uploaded, target);
            names.add(path.basename(name));
            jars.push(target);
          } else if (ARCHIVE_PATTERN.test(name)) {
            archiveType(name);
            const extracted = await this.archiveManager.extractArchive(uploaded, { validateServer: false });
            extractedDirectories.push(extracted.staging);
            const entries = await readdir(extracted.root, { withFileTypes: true });
            for (const entry of entries.filter((item) => item.isFile() && item.name.toLowerCase().endsWith('.jar'))) {
              const jar = path.join(extracted.root, entry.name);
              const target = path.join(staging, path.basename(jar));
              if (names.has(path.basename(jar))) throw new Error(`存在重名模组：${path.basename(jar)}`);
              await copyFile(jar, target);
              names.add(path.basename(jar));
              jars.push(target);
            }
          } else {
            throw new Error(`不支持的模组文件：${name}`);
          }
        }
        if (jars.length === 0) throw new Error('没有找到任何 .jar 模组');
        await this.#stopAndSnapshot(progress, 'before-mods-import');
        progress(75, `正在安装 ${jars.length} 个模组`);
        await this.#mergeMods(staging, jars);
        await Promise.all(ids.map((id) => this.uploadManager.remove(id)));
        await this.snapshotManager.prune();
        if (startAfter) {
          progress(90, '正在启动 Minecraft');
          await this.serverManager.start();
        }
        return { imported: jars.length, started: startAfter };
      } finally {
        await Promise.all(extractedDirectories.map((directory) => rm(directory, { recursive: true, force: true })));
        await rm(staging, { recursive: true, force: true });
      }
    }, `${ids.length} upload(s)`);
  }

  async createExport(kind) {
    this.#assertIdle();
    if (!['world', 'mods'].includes(kind)) throw new Error('Unknown resource export type');
    const timestamp = formatTimestamp();
    const output = path.join(this.exportDirectory, `${kind}-${timestamp}.tar.gz`);
    try {
      if (kind === 'world') {
        const world = await resolveWorldName(this.serverDirectory);
        if (!await exists(path.join(world.directory, 'level.dat'))) throw new Error(`世界 ${world.name} 不存在`);
        const release = await this.serverManager.prepareSnapshot(2);
        try {
          await runFile('tar', ['-czf', output, '--exclude=*/session.lock', '-C', path.dirname(world.directory), path.basename(world.directory)]);
        } finally {
          await release();
        }
      } else {
        const mods = path.join(this.serverDirectory, 'mods');
        const files = await readdir(mods, { withFileTypes: true }).catch(() => []);
        if (!files.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jar'))) throw new Error('当前服务器没有可导出的模组');
        await runFile('tar', ['-czf', output, '-C', this.serverDirectory, 'mods']);
      }
      const info = await stat(output);
      return { file: output, name: path.basename(output), size: info.size };
    } catch (error) {
      await rm(output, { force: true });
      throw error;
    }
  }

  async streamExport(response, kind) {
    const exported = await this.createExport(kind);
    response.writeHead(200, {
      'Content-Type': 'application/gzip',
      'Content-Length': exported.size,
      'Content-Disposition': `attachment; filename="${exported.name}"`,
      'Cache-Control': 'private, no-store'
    });
    try {
      await pipeline(createReadStream(exported.file), response);
    } finally {
      await rm(exported.file, { force: true });
    }
  }

  #assertIdle() {
    if (BUSY_TASKS.some((type) => this.taskManager.hasRunning(type))) {
      throw new Error('另一个数据或快照任务正在运行，请稍后再试');
    }
  }

  async #stopAndSnapshot(progress, reason) {
    if (this.serverManager.status().state === 'running') {
      progress(38, '正在安全停止 Minecraft');
      await this.serverManager.stop();
    }
    const entries = await readdir(this.serverDirectory).catch(() => []);
    if (entries.length > 0) {
      progress(48, '正在创建操作前安全快照');
      await this.snapshotManager.createImmediate(reason, (value, message) => progress(48 + value * 0.18, message), false);
    }
  }

  async #replaceDirectory(source, destination, label) {
    const backup = path.join(this.stateDirectory, `${label}-previous-${Date.now()}`);
    const hadPrevious = await exists(destination);
    try {
      if (hadPrevious) await rename(destination, backup);
      await ensureDirectory(path.dirname(destination));
      await rename(source, destination);
      await rm(backup, { recursive: true, force: true });
    } catch (error) {
      await rm(destination, { recursive: true, force: true });
      if (hadPrevious) await rename(backup, destination).catch(() => {});
      throw error;
    }
  }

  async #mergeMods(staging, jars) {
    const destination = path.join(this.serverDirectory, 'mods');
    const backup = path.join(this.stateDirectory, `mods-previous-${Date.now()}`);
    const hadPrevious = await exists(destination);
    try {
      if (hadPrevious) await cp(destination, backup, { recursive: true });
      await ensureDirectory(destination);
      for (const jar of jars) await copyFile(jar, path.join(destination, path.basename(jar)));
      await rm(backup, { recursive: true, force: true });
    } catch (error) {
      await rm(destination, { recursive: true, force: true });
      if (hadPrevious) await rename(backup, destination).catch(() => {});
      throw error;
    }
  }
}
