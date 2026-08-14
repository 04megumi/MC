import { access, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { ensureDirectory, formatTimestamp, safeFileName } from './utils.js';

export class SnapshotManager {
  constructor({ directory, serverDirectory, archiveManager, serverManager, configStore, taskManager }) {
    this.directory = directory;
    this.serverDirectory = serverDirectory;
    this.archiveManager = archiveManager;
    this.serverManager = serverManager;
    this.configStore = configStore;
    this.taskManager = taskManager;
    this.timer = null;
  }

  async initialize() {
    await ensureDirectory(this.directory);
    this.timer = setInterval(() => this.#schedule().catch((error) => {
      console.error('[snapshot scheduler]', error);
    }), 30_000);
    this.timer.unref();
  }

  create(reason = 'manual') {
    if (['snapshot', 'import', 'restore', 'world-import', 'world-switch', 'mods-import', 'mods-update', 'mod-lab-install', 'mod-lab-toggle', 'mod-lab-test'].some((type) => this.taskManager.hasRunning(type))) {
      throw new Error('Another data or snapshot task is already running');
    }
    return this.taskManager.create('snapshot', async (progress) => {
      return this.createImmediate(reason, progress, true);
    }, reason);
  }

  async createImmediate(reason, progress = () => {}, prune = true) {
    progress(5, 'Preparing Minecraft data');
    const release = await this.serverManager.prepareSnapshot(this.configStore.get().snapshots.pauseSeconds);
    const base = `snapshot-${formatTimestamp()}-${safeFileName(reason)}`;
    const temporary = path.join(this.directory, `${base}.tmp`);
    const output = path.join(this.directory, `${base}.mcpack`);
    try {
      progress(20, 'Compressing portable server data');
      await this.archiveManager.createPortableArchive(temporary, {
        format: 'mc-portable-snapshot',
        version: 1,
        createdAt: new Date().toISOString(),
        reason,
        launcher: this.configStore.get().server
      });
      await rename(temporary, output);
      if (prune) {
        progress(90, 'Applying retention policy');
        await this.prune();
      }
      const info = await stat(output);
      return { name: path.basename(output), size: info.size };
    } finally {
      await release();
      await rm(temporary, { force: true });
    }
  }

  async list() {
    const entries = await readdir(this.directory, { withFileTypes: true });
    const snapshots = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.mcpack')) continue;
      const info = await stat(path.join(this.directory, entry.name));
      snapshots.push({ name: entry.name, size: info.size, createdAt: info.mtime.toISOString() });
    }
    return snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async prune() {
    const snapshots = await this.list();
    const keep = this.configStore.get().snapshots.keep;
    await Promise.all(snapshots.slice(keep).map((item) => rm(path.join(this.directory, item.name), { force: true })));
  }

  async remove(name) {
    const file = this.resolve(name);
    await rm(file);
  }

  resolve(name) {
    if (!name || path.basename(name) !== name || !name.endsWith('.mcpack')) throw new Error('Invalid snapshot name');
    return path.join(this.directory, name);
  }

  restore(name, startAfter = true) {
    if (['restore', 'import', 'snapshot', 'world-import', 'world-switch', 'mods-import', 'mods-update', 'mod-lab-install', 'mod-lab-toggle', 'mod-lab-test'].some((type) => this.taskManager.hasRunning(type))) {
      throw new Error('Another data or snapshot task is already running');
    }
    const archive = this.resolve(name);
    return this.taskManager.create('restore', async (progress) => {
      await access(archive);
      progress(10, 'Validating and extracting snapshot');
      const extracted = await this.archiveManager.extractArchive(archive);
      let installed = false;
      try {
        const wasRunning = this.serverManager.status().state === 'running';
        if (wasRunning) {
          progress(35, 'Stopping Minecraft');
          await this.serverManager.stop();
        }
        progress(50, 'Creating rescue snapshot');
        await this.#createRescueSnapshot();
        progress(75, 'Installing selected snapshot');
        await this.archiveManager.installExtracted(extracted);
        installed = true;
        if (startAfter) {
          progress(90, 'Starting Minecraft');
          await this.serverManager.start();
        }
        await this.prune();
        return { restored: name, started: startAfter };
      } finally {
        if (!installed) await rm(extracted.staging, { recursive: true, force: true });
      }
    }, name);
  }

  async #createRescueSnapshot() {
    const entries = await readdir(this.serverDirectory).catch(() => []);
    if (entries.length === 0) return;
    await this.createImmediate('before-restore', () => {}, false);
  }

  async #schedule() {
    const settings = this.configStore.get().snapshots;
    const dataTaskRunning = ['snapshot', 'import', 'restore', 'world-import', 'world-switch', 'mods-import', 'mods-update', 'mod-lab-install', 'mod-lab-toggle', 'mod-lab-test']
      .some((type) => this.taskManager.hasRunning(type));
    if (!settings.enabled || this.serverManager.status().state !== 'running' || dataTaskRunning) return;
    const latest = (await this.list())[0];
    const elapsed = latest ? Date.now() - new Date(latest.createdAt).getTime() : Infinity;
    if (elapsed >= settings.intervalMinutes * 60_000) this.create('scheduled');
  }
}
