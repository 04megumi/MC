import { copyFile, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { runFile } from './archive-manager.js';
import { ensureDirectory, sleep } from './utils.js';

const BUSY_TASKS = [
  'snapshot', 'restore', 'import', 'world-import', 'world-switch', 'mods-import', 'mods-update',
  'mod-lab-install', 'mod-lab-toggle', 'mod-lab-test'
];

async function exists(location) {
  return stat(location).then(() => true).catch(() => false);
}

function safeBundleName(value, label) {
  const name = String(value || '');
  if (!name || path.basename(name) !== name || name.includes('\0')) throw new Error(`Invalid bundle ${label}`);
  return name;
}

function versionAtLeast(actual, minimum) {
  const parse = (value) => {
    const match = String(value || '').match(/^(\d+)\.(\d+)\.(\d+)/);
    return match ? match.slice(1).map(Number) : null;
  };
  const actualParts = parse(actual);
  const minimumParts = parse(minimum);
  if (!actualParts || !minimumParts) return null;
  for (let index = 0; index < minimumParts.length; index += 1) {
    if (actualParts[index] !== minimumParts[index]) return actualParts[index] > minimumParts[index];
  }
  return true;
}

export class ModLabManager {
  constructor({ bundleDirectory, serverDirectory, stateDirectory, serverManager, snapshotManager, taskManager }) {
    this.bundleDirectory = bundleDirectory;
    this.serverDirectory = serverDirectory;
    this.stateDirectory = stateDirectory;
    this.serverManager = serverManager;
    this.snapshotManager = snapshotManager;
    this.taskManager = taskManager;
    this.manifestFile = path.join(bundleDirectory, 'afk-miner', 'manifest.json');
  }

  async status() {
    const manifest = await this.#manifest().catch(() => null);
    if (!manifest) {
      return {
        available: false,
        installed: false,
        enabled: false,
        ready: false,
        fabric: await this.#serverCompatibility(null),
        error: '当前启动器镜像没有内置模组产物，请重新执行 ./start.sh 构建镜像。'
      };
    }

    const files = await this.#fileStates(manifest);
    const primary = files.find((file) => file.role === 'primary');
    const fabric = await this.#serverCompatibility(manifest);
    const available = files.every((file) => file.available);
    const installed = Boolean(primary?.installed);
    const enabled = Boolean(primary?.enabled);
    return {
      available,
      installed,
      enabled,
      ready: available && installed && enabled && fabric.loaderReady
        && fabric.versionCompatible !== false && fabric.loaderCompatible !== false,
      manifest: {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        minecraft: manifest.minecraft,
        loader: manifest.loader,
        loaderMinimum: manifest.loaderMinimum || null,
        description: manifest.description,
        commands: manifest.commands
      },
      files,
      fabric
    };
  }

  install(startAfter = true) {
    this.#assertIdle();
    return this.taskManager.create('mod-lab-install', async (progress) => {
      const manifest = await this.#manifest();
      const compatibility = await this.#serverCompatibility(manifest);
      if (!compatibility.loaderReady) throw new Error(`需要先导入 Minecraft ${manifest.minecraft} Fabric 服务端`);
      if (compatibility.versionCompatible === false) {
        throw new Error(`服务端版本 ${compatibility.detectedVersion} 与模组目标版本 ${manifest.minecraft} 不兼容`);
      }
      if (compatibility.loaderCompatible === false) {
        throw new Error(`Fabric Loader ${compatibility.detectedLoader} 低于模组要求的 ${compatibility.loaderMinimum}`);
      }

      const sourceStates = await this.#fileStates(manifest);
      const missing = sourceStates.find((file) => !file.available);
      if (missing) throw new Error(`内置模组产物缺失：${missing.source}`);
      if (this.serverManager.status().state === 'running') {
        progress(15, '正在安全停止 Minecraft');
        await this.serverManager.stop();
      }
      const serverEntries = await readdir(this.serverDirectory).catch(() => []);
      if (serverEntries.length > 0) {
        progress(28, '正在创建安装前快照');
        await this.snapshotManager.createImmediate('before-afk-miner-install', (value, message) => {
          progress(28 + value * 0.22, message);
        }, false);
      }

      progress(55, '正在挂载模组和 Fabric API');
      const installed = await this.#installFiles(manifest);
      if (startAfter) {
        progress(82, '正在启动 Fabric 服务端');
        await this.serverManager.start();
      }
      return { installed, started: startAfter };
    }, 'AFK Miner bundle');
  }

  setEnabled(enabled, startAfter = true) {
    this.#assertIdle();
    return this.taskManager.create('mod-lab-toggle', async (progress) => {
      const manifest = await this.#manifest();
      const primary = manifest.files.find((file) => file.role === 'primary');
      if (!primary) throw new Error('Bundle has no primary mod file');
      const targetName = safeBundleName(primary.target, 'target');
      const enabledFile = path.join(this.serverDirectory, 'mods', targetName);
      const disabledFile = `${enabledFile}.disabled`;
      const source = enabled ? disabledFile : enabledFile;
      const target = enabled ? enabledFile : disabledFile;
      if (!await exists(source)) {
        if (await exists(target)) return { changed: false, enabled, started: false };
        throw new Error('挂机挖矿模组尚未安装');
      }
      if (this.serverManager.status().state === 'running') {
        progress(25, '正在安全停止 Minecraft');
        await this.serverManager.stop();
      }
      progress(60, enabled ? '正在启用模组' : '正在停用模组');
      await rename(source, target);
      if (startAfter) {
        progress(82, '正在重新启动 Minecraft');
        try {
          await this.serverManager.start();
        } catch (error) {
          await rename(target, source).catch(() => {});
          throw error;
        }
      }
      return { changed: true, enabled, started: startAfter };
    }, enabled ? 'Enable AFK Miner' : 'Disable AFK Miner');
  }

  testStartup() {
    this.#assertIdle();
    return this.taskManager.create('mod-lab-test', async (progress) => {
      const current = await this.status();
      if (!current.available || !current.installed || !current.enabled) {
        throw new Error('请先安装并启用挂机挖矿模组');
      }
      if (!current.fabric.loaderReady || current.fabric.versionCompatible === false
        || current.fabric.loaderCompatible === false) {
        throw new Error('Fabric 服务端兼容性检查未通过');
      }
      const marker = (await this.#manifest()).startupMarker;
      const existingLogs = this.serverManager.logsAfter(0);
      const afterId = existingLogs.at(-1)?.id || 0;
      progress(15, '正在重启服务器进行启动验证');
      if (this.serverManager.status().state === 'running') await this.serverManager.restart();
      else await this.serverManager.start();

      for (let attempt = 0; attempt < 120; attempt += 1) {
        const status = this.serverManager.status();
        const matched = this.serverManager.logsAfter(afterId).some((entry) => entry.line.includes(marker));
        if (matched) return { verified: true, marker };
        if (status.state === 'crashed' || status.exit) throw new Error('Minecraft 在模组启动验证期间退出，请查看控制台日志');
        progress(25 + attempt * 0.55, '等待 Fabric 加载挂机挖矿模组');
        await sleep(500);
      }
      throw new Error('60 秒内未检测到模组启动标记，请查看控制台日志');
    }, 'Restart and inspect startup marker');
  }

  async #manifest() {
    const manifest = JSON.parse(await readFile(this.manifestFile, 'utf8'));
    if (!manifest || !Array.isArray(manifest.files) || !manifest.id) throw new Error('Invalid bundled mod manifest');
    manifest.files.forEach((file) => {
      safeBundleName(file.source, 'source');
      safeBundleName(file.target, 'target');
    });
    return manifest;
  }

  async #fileStates(manifest) {
    const installedEntries = await readdir(path.join(this.serverDirectory, 'mods')).catch(() => []);
    return Promise.all(manifest.files.map(async (file) => {
      const source = safeBundleName(file.source, 'source');
      const target = safeBundleName(file.target, 'target');
      let installedName = installedEntries.find((name) => name === target || name === `${target}.disabled`);
      if (!installedName && file.satisfyPrefix) {
        installedName = installedEntries.find((name) => name.startsWith(file.satisfyPrefix) && name.endsWith('.jar'));
      }
      return {
        source,
        target,
        role: file.role,
        available: await exists(path.join(path.dirname(this.manifestFile), source)),
        installed: Boolean(installedName),
        enabled: Boolean(installedName && !installedName.endsWith('.disabled')),
        installedName: installedName || null
      };
    }));
  }

  async #serverCompatibility(manifest) {
    const rootFiles = await readdir(this.serverDirectory).catch(() => []);
    const launcher = rootFiles.find((name) => /^fabric-server-launch.*\.jar$/i.test(name)) || null;
    const latestLog = await readFile(path.join(this.serverDirectory, 'logs', 'latest.log'), 'utf8').catch(() => '');
    const versionMatch = latestLog.match(/Starting minecraft server version\s+([^\s]+)/i);
    const loaderMatch = latestLog.match(/Loading Minecraft\s+[^\s]+\s+with Fabric Loader\s+([^\s]+)/i);
    const detectedVersion = versionMatch?.[1] || null;
    const detectedLoader = loaderMatch?.[1] || null;
    const loaderMinimum = manifest?.loaderMinimum || null;
    return {
      loaderReady: Boolean(launcher),
      launcher,
      detectedVersion,
      detectedLoader,
      loaderMinimum,
      versionCompatible: !manifest || !detectedVersion ? null : detectedVersion === manifest.minecraft,
      loaderCompatible: !loaderMinimum || !detectedLoader
        ? null
        : versionAtLeast(detectedLoader, loaderMinimum)
    };
  }

  async #installFiles(manifest) {
    const bundleRoot = path.dirname(this.manifestFile);
    const modsDirectory = path.join(this.serverDirectory, 'mods');
    const backupDirectory = path.join(this.stateDirectory, `mod-lab-backup-${Date.now()}`);
    await Promise.all([ensureDirectory(modsDirectory), mkdir(backupDirectory, { recursive: true })]);
    const completed = [];
    try {
      const states = await this.#fileStates(manifest);
      for (const [index, file] of manifest.files.entries()) {
        const state = states[index];
        if (file.role === 'dependency' && state.installed && state.enabled) continue;
        const target = path.join(modsDirectory, safeBundleName(file.target, 'target'));
        const disabledTarget = `${target}.disabled`;
        for (const existing of [target, disabledTarget]) {
          if (await exists(existing)) {
            const backup = path.join(backupDirectory, path.basename(existing));
            await rename(existing, backup);
            completed.push({ target: existing, backup });
          }
        }
        await copyFile(path.join(bundleRoot, safeBundleName(file.source, 'source')), target);
        await runFile('unzip', ['-tq', target]);
        completed.push({ target, backup: null });
      }
      await rm(backupDirectory, { recursive: true, force: true });
      return manifest.files.map((file) => file.target);
    } catch (error) {
      for (const change of completed.reverse()) {
        await rm(change.target, { force: true });
        if (change.backup) await rename(change.backup, change.target).catch(() => {});
      }
      await rm(backupDirectory, { recursive: true, force: true });
      throw error;
    }
  }

  #assertIdle() {
    if (BUSY_TASKS.some((type) => this.taskManager.hasRunning(type))) {
      throw new Error('另一个数据、快照或模组任务正在运行，请稍后再试');
    }
  }
}
