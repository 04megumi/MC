import { readdir } from 'node:fs/promises';
import { rm } from 'node:fs/promises';

export class ImportManager {
  constructor({ uploadManager, archiveManager, snapshotManager, serverManager, taskManager }) {
    this.uploadManager = uploadManager;
    this.archiveManager = archiveManager;
    this.snapshotManager = snapshotManager;
    this.serverManager = serverManager;
    this.taskManager = taskManager;
  }

  importUpload(uploadId, startAfter = true) {
    if (['import', 'restore', 'snapshot', 'world-import', 'world-switch', 'mods-import', 'mods-update', 'mod-lab-install', 'mod-lab-toggle', 'mod-lab-test'].some((type) => this.taskManager.hasRunning(type))) {
      throw new Error('Another data or snapshot task is already running');
    }
    return this.taskManager.create('import', async (progress) => {
      const archive = await this.uploadManager.resolve(uploadId);
      progress(5, 'Validating and extracting upload');
      const extracted = await this.archiveManager.extractArchive(archive);
      let installed = false;
      try {
        const running = this.serverManager.status().state === 'running';
        if (running) {
          progress(35, 'Stopping Minecraft');
          await this.serverManager.stop();
        }

        const current = await readdir(this.archiveManager.serverDirectory).catch(() => []);
        if (current.length > 0) {
          progress(45, 'Creating a safety snapshot of current data');
          await this.snapshotManager.createImmediate(
            'before-import',
            (value, message) => progress(45 + value * 0.2, message),
            false
          );
        }

        progress(75, 'Installing imported server data');
        await this.archiveManager.installExtracted(extracted);
        installed = true;
        await this.uploadManager.remove(uploadId);
        await this.snapshotManager.prune();
        if (startAfter) {
          progress(90, 'Starting Minecraft');
          await this.serverManager.start();
        }
        return { imported: true, started: startAfter };
      } finally {
        if (!installed) await rm(extracted.staging, { recursive: true, force: true });
      }
    }, uploadId);
  }
}
