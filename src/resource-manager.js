import { createReadStream } from 'node:fs';
import {
  access,
  copyFile,
  cp,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ensureDirectory, formatTimestamp } from './utils.js';
import { archiveType, runFile } from './archive-manager.js';

const ARCHIVE_PATTERN = /\.(?:mcpack|tar\.gz|tgz|zip)$/i;
const DIFFICULTIES = new Set(['peaceful', 'easy', 'normal', 'hard']);
const BUSY_TASKS = [
  'import',
  'restore',
  'snapshot',
  'world-import',
  'world-switch',
  'mods-import',
  'mods-update',
  'mod-lab-install',
  'mod-lab-toggle',
  'mod-lab-test'
];

async function exists(location) {
  return access(location).then(() => true).catch(() => false);
}

async function readTail(file, maximum = 512 * 1024) {
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) return '';
  try {
    const info = await handle.stat();
    const length = Math.min(info.size, maximum);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, info.size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

function propertyValue(contents, name, fallback = '') {
  const expression = new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\s*=\\s*(.*)$`);
  return contents.split(/\r?\n/).find((line) => expression.test(line))?.match(expression)?.[1]?.trim() || fallback;
}

async function setProperty(file, name, value) {
  const original = await readFile(file, 'utf8').catch(() => '');
  const lines = original.split(/\r?\n/);
  const expression = new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\s*=`);
  const index = lines.findIndex((line) => expression.test(line));
  if (index >= 0) lines[index] = `${name}=${value}`;
  else lines.push(`${name}=${value}`);
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${lines.filter((line, lineIndex) => line || lineIndex < lines.length - 1).join('\n')}\n`);
  await rename(temporary, file);
}

async function setYamlBoolean(file, name, value) {
  const original = await readFile(file, 'utf8');
  const expression = new RegExp(`^(\\s*)${name}:\\s*(?:true|false)\\s*$`, 'm');
  if (!expression.test(original)) throw new Error(`Geyser 配置中没有找到 ${name}`);
  const temporary = `${file}.tmp`;
  await writeFile(temporary, original.replace(expression, `$1${name}: ${value ? 'true' : 'false'}`));
  await rename(temporary, file);
}

function directChild(parent, name, label) {
  const value = String(name ?? '').normalize('NFKC').trim();
  if (!value || value === '.' || value === '..' || path.basename(value) !== value || value.includes('\0')) {
    throw new Error(`无效的${label}名称`);
  }
  const resolved = path.resolve(parent, value);
  if (!resolved.startsWith(`${parent}${path.sep}`)) throw new Error(`无效的${label}路径`);
  return { name: value, directory: resolved };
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

export async function setWorldName(serverDirectory, name) {
  const world = directChild(serverDirectory, name, '世界');
  const propertiesFile = path.join(serverDirectory, 'server.properties');
  const temporary = `${propertiesFile}.tmp`;
  const original = await readFile(propertiesFile, 'utf8').catch(() => '');
  const lines = original.split(/\r?\n/);
  const index = lines.findIndex((line) => /^\s*level-name\s*=/.test(line));
  if (index >= 0) lines[index] = `level-name=${world.name}`;
  else lines.push(`level-name=${world.name}`);
  await writeFile(temporary, `${lines.filter((line, lineIndex) => line || lineIndex < lines.length - 1).join('\n')}\n`);
  await rename(temporary, propertiesFile);
  return world;
}

export class ResourceManager {
  constructor({ dataDirectory, serverDirectory, stateDirectory, uploadManager, archiveManager, snapshotManager, serverManager, taskManager }) {
    this.dataDirectory = dataDirectory || path.dirname(serverDirectory);
    this.serverDirectory = serverDirectory;
    this.stateDirectory = stateDirectory;
    this.uploadManager = uploadManager;
    this.archiveManager = archiveManager;
    this.snapshotManager = snapshotManager;
    this.serverManager = serverManager;
    this.taskManager = taskManager;
    this.exportDirectory = path.join(stateDirectory, 'exports');
    this.stagingDirectory = path.join(stateDirectory, 'resource-staging');
    this.exporting = false;
  }

  async initialize() {
    await Promise.all([ensureDirectory(this.exportDirectory), ensureDirectory(this.stagingDirectory)]);
  }

  async listWorlds() {
    const active = await resolveWorldName(this.serverDirectory);
    const entries = await readdir(this.serverDirectory, { withFileTypes: true }).catch(() => []);
    const worlds = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const level = path.join(this.serverDirectory, entry.name, 'level.dat');
      if (!await exists(level)) continue;
      const info = await stat(level);
      worlds.push({ name: entry.name, active: entry.name === active.name, modifiedAt: info.mtime.toISOString() });
    }
    return worlds.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  }

  async listMods() {
    const directory = path.join(this.serverDirectory, 'mods');
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const mods = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      const enabled = lower.endsWith('.jar');
      const disabled = lower.endsWith('.jar.disabled');
      if (!enabled && !disabled) continue;
      const name = disabled ? entry.name.slice(0, -'.disabled'.length) : entry.name;
      const info = await stat(path.join(directory, entry.name));
      mods.push({ name, fileName: entry.name, enabled, size: info.size });
    }
    return mods.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  }

  async status() {
    const active = await resolveWorldName(this.serverDirectory);
    const [worlds, mods, gameplay] = await Promise.all([this.listWorlds(), this.listMods(), this.gameplayStatus()]);
    return {
      world: { name: active.name, available: worlds.some((world) => world.active) },
      worlds,
      mods: {
        count: mods.length,
        enabledCount: mods.filter((mod) => mod.enabled).length,
        entries: mods
      },
      gameplay
    };
  }

  async gameplayStatus() {
    const properties = await readFile(path.join(this.serverDirectory, 'server.properties'), 'utf8').catch(() => '');
    const geyserFile = path.join(this.dataDirectory, 'bedrock', 'plugins', 'Geyser', 'config.yml');
    const geyser = await readFile(geyserFile, 'utf8').catch(() => '');
    const log = await readTail(path.join(this.serverDirectory, 'logs', 'latest.log'));
    const joinedPattern = /Floodgate player (?:who is )?logged in as ([^\s]+).*joined/g;
    const players = [];
    let lastJoin = -1;
    for (const match of log.matchAll(joinedPattern)) {
      players.push(match[1].replace(/^\./, ''));
      lastJoin = match.index;
    }
    const lastSkinError = log.lastIndexOf('Got disconnected from the skin uploader');
    return {
      difficulty: propertyValue(properties, 'difficulty', 'easy'),
      javaBackendOnlineMode: propertyValue(properties, 'online-mode', 'true') === 'true',
      bedrock: {
        available: Boolean(geyser),
        xboxAuthenticationRequired: /validate-bedrock-login:\s*true\s*$/m.test(geyser),
        authType: geyser.match(/^\s*auth-type:\s*([^\s#]+)/m)?.[1] || 'unknown',
        skinRelay: lastSkinError >= 0 && lastSkinError > lastJoin ? 'degraded' : (players.length ? 'healthy' : 'unknown'),
        recentGamertags: [...new Set(players)].slice(-8)
      }
    };
  }

  async updateGameplay({ difficulty, xboxAuthenticationRequired }) {
    const normalizedDifficulty = String(difficulty || '').toLowerCase();
    if (!DIFFICULTIES.has(normalizedDifficulty)) throw new Error('世界难度只能是 peaceful、easy、normal 或 hard');
    if (typeof xboxAuthenticationRequired !== 'boolean') throw new Error('Xbox 登录验证设置无效');
    await setProperty(path.join(this.serverDirectory, 'server.properties'), 'difficulty', normalizedDifficulty);
    const geyserFile = path.join(this.dataDirectory, 'bedrock', 'plugins', 'Geyser', 'config.yml');
    await setYamlBoolean(geyserFile, 'validate-bedrock-login', xboxAuthenticationRequired);
    if (this.serverManager.status().state === 'running') this.serverManager.command(`difficulty ${normalizedDifficulty}`);
    return this.gameplayStatus();
  }

  switchWorld(name, startAfter = true) {
    this.#assertIdle();
    return this.taskManager.create('world-switch', async (progress) => {
      const selected = await this.#requireWorld(name);
      const current = await resolveWorldName(this.serverDirectory);
      if (selected.name === current.name) return { active: selected.name, changed: false };
      if (this.serverManager.status().state === 'running') {
        progress(25, '正在安全停止 Minecraft');
        await this.serverManager.stop();
      }
      progress(65, `正在切换到世界 ${selected.name}`);
      await setWorldName(this.serverDirectory, selected.name);
      if (startAfter) {
        progress(85, '正在启动选中的世界');
        await this.serverManager.start();
      }
      return { active: selected.name, changed: true, started: startAfter };
    }, name);
  }

  importWorld(uploadId, startAfter = true, targetName = 'world') {
    this.#assertIdle();
    const target = directChild(this.serverDirectory, targetName, '世界');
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
        progress(72, `正在安装世界 ${target.name}`);
        await this.#replaceDirectory(extracted.root, target.directory, 'world');
        installed = true;
        await rm(extracted.staging, { recursive: true, force: true });
        await setWorldName(this.serverDirectory, target.name);
        await this.uploadManager.remove(uploadId);
        await this.snapshotManager.prune();
        if (startAfter) {
          progress(90, '正在启动新世界');
          await this.serverManager.start();
        }
        return { imported: target.name, active: target.name, started: startAfter };
      } finally {
        if (!installed) await rm(extracted.staging, { recursive: true, force: true });
      }
    }, `${uploadId}:${target.name}`);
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
          if (name.toLowerCase().endsWith('.jar') || name.toLowerCase().endsWith('.jar.disabled')) {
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
            for (const entry of entries.filter((item) => item.isFile() && /\.jar(?:\.disabled)?$/i.test(item.name))) {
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

  updateMods(enabledNames, startAfter = true) {
    this.#assertIdle();
    const desired = new Set(Array.isArray(enabledNames) ? enabledNames.map(String) : []);
    return this.taskManager.create('mods-update', async (progress) => {
      const mods = await this.listMods();
      const known = new Set(mods.map((mod) => mod.name));
      const unknown = [...desired].find((name) => !known.has(name));
      if (unknown) throw new Error(`找不到模组：${unknown}`);
      const changes = mods.filter((mod) => mod.enabled !== desired.has(mod.name));
      if (changes.length === 0) return { changed: 0, started: false };
      if (this.serverManager.status().state === 'running') {
        progress(25, '正在安全停止 Minecraft');
        await this.serverManager.stop();
      }
      progress(60, `正在更新 ${changes.length} 个模组状态`);
      await this.#renameMods(changes);
      if (startAfter) {
        progress(85, '正在重新启动 Minecraft');
        await this.serverManager.start();
      }
      return { changed: changes.length, started: startAfter };
    }, `${desired.size} enabled`);
  }

  async createSelectedExport(kind, names) {
    this.#assertIdle();
    if (this.exporting) throw new Error('另一个导出任务正在运行');
    this.exporting = true;
    const timestamp = formatTimestamp();
    const extension = kind === 'server' ? 'mcpack' : 'tar.gz';
    const output = path.join(this.exportDirectory, `${kind}-${timestamp}.${extension}`);
    try {
      if (kind === 'worlds') await this.#createWorldsExport(output, names);
      else if (kind === 'mods') await this.#createModsExport(output, names);
      else if (kind === 'server') await this.#createServerExport(output, names);
      else throw new Error('Unknown resource export type');
      const info = await stat(output);
      return { file: output, name: path.basename(output), size: info.size };
    } catch (error) {
      await rm(output, { force: true });
      throw error;
    } finally {
      this.exporting = false;
    }
  }

  async streamExport(response, kind, names) {
    const exported = await this.createSelectedExport(kind, names);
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

  async #requireWorld(name) {
    const selected = directChild(this.serverDirectory, name, '世界');
    if (!await exists(path.join(selected.directory, 'level.dat'))) throw new Error(`找不到世界：${selected.name}`);
    return selected;
  }

  async #selectedWorlds(names) {
    const requested = [...new Set(Array.isArray(names) ? names.map(String) : [])];
    if (requested.length === 0) throw new Error('请至少选择一个世界');
    const available = new Map((await this.listWorlds()).map((world) => [world.name, world]));
    for (const name of requested) if (!available.has(name)) throw new Error(`找不到世界：${name}`);
    return requested;
  }

  async #selectedMods(names) {
    const requested = [...new Set(Array.isArray(names) ? names.map(String) : [])];
    if (requested.length === 0) throw new Error('请至少选择一个模组');
    const available = new Map((await this.listMods()).map((mod) => [mod.name, mod]));
    return requested.map((name) => {
      const mod = available.get(name);
      if (!mod) throw new Error(`找不到模组：${name}`);
      return mod;
    });
  }

  async #createWorldsExport(output, names) {
    const selected = await this.#selectedWorlds(names);
    const release = await this.serverManager.prepareSnapshot(2);
    try {
      await runFile('tar', ['-czf', output, '--exclude=*/session.lock', '-C', this.serverDirectory, '--', ...selected]);
    } finally {
      await release();
    }
  }

  async #createModsExport(output, names) {
    const selected = await this.#selectedMods(names);
    await runFile('tar', ['-czf', output, '-C', this.serverDirectory, '--', ...selected.map((mod) => `mods/${mod.fileName}`)]);
  }

  async #createServerExport(output, names) {
    const selected = await this.#selectedWorlds(names);
    const allWorlds = await this.listWorlds();
    const included = new Set(selected);
    const active = await resolveWorldName(this.serverDirectory);
    if (!included.has(active.name)) throw new Error(`完整服务器导出必须包含当前世界：${active.name}`);
    const release = await this.serverManager.prepareSnapshot(2);
    try {
      await this.archiveManager.createPortableArchive(output, {
        format: 'mc-portable-selection',
        version: 1,
        createdAt: new Date().toISOString(),
        includedWorlds: selected
      }, { excludePaths: allWorlds.filter((world) => !included.has(world.name)).map((world) => world.name) });
    } finally {
      await release();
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
      for (const jar of jars) {
        const name = path.basename(jar);
        if (name.toLowerCase().endsWith('.jar.disabled')) {
          await rm(path.join(destination, name.slice(0, -'.disabled'.length)), { force: true });
        } else {
          await rm(path.join(destination, `${name}.disabled`), { force: true });
        }
        await copyFile(jar, path.join(destination, name));
      }
      await rm(backup, { recursive: true, force: true });
    } catch (error) {
      await rm(destination, { recursive: true, force: true });
      if (hadPrevious) await rename(backup, destination).catch(() => {});
      throw error;
    }
  }

  async #renameMods(changes) {
    const directory = path.join(this.serverDirectory, 'mods');
    const completed = [];
    try {
      for (const mod of changes) {
        const source = path.join(directory, mod.fileName);
        const targetName = mod.enabled ? `${mod.name}.disabled` : mod.name;
        const target = path.join(directory, targetName);
        if (await exists(target)) throw new Error(`无法切换 ${mod.name}：目标文件已存在`);
        await rename(source, target);
        completed.push({ source, target });
      }
    } catch (error) {
      for (const change of completed.reverse()) await rename(change.target, change.source).catch(() => {});
      throw error;
    }
  }
}
