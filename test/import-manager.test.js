import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { ArchiveManager } from '../src/archive-manager.js';
import { ImportManager } from '../src/import-manager.js';
import { TaskManager } from '../src/task-manager.js';
import { UploadManager } from '../src/upload-manager.js';

async function waitForTask(task) {
  while (['queued', 'running'].includes(task.status)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return task;
}

test('ImportManager installs a completed portable upload transactionally', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-import-'));
  const sourceData = path.join(root, 'source');
  const sourceServer = path.join(sourceData, 'server');
  const sourceState = path.join(sourceData, 'state');
  await mkdir(path.join(sourceServer, 'world'), { recursive: true });
  await writeFile(path.join(sourceServer, 'server.properties'), 'level-name=world\n');
  await writeFile(path.join(sourceServer, 'world', 'level.dat'), 'portable-world');
  const sourceArchiveManager = new ArchiveManager({
    dataDirectory: sourceData,
    serverDirectory: sourceServer,
    stateDirectory: sourceState
  });
  await sourceArchiveManager.initialize();
  const archive = path.join(root, 'portable.mcpack');
  await sourceArchiveManager.createPortableArchive(archive, { version: 1 });
  const archiveBytes = await readFile(archive);

  const destination = path.join(root, 'destination');
  const destinationServer = path.join(destination, 'server');
  const destinationState = path.join(destination, 'state');
  const uploads = new UploadManager(path.join(destination, 'uploads'), { chunkSize: archiveBytes.length, maxSize: 10_000_000 });
  await uploads.initialize();
  const upload = await uploads.create({ name: 'portable.mcpack', size: archiveBytes.length });
  await uploads.writeChunk(upload.id, 0, Readable.from(archiveBytes), archiveBytes.length);
  await uploads.complete(upload.id);

  const archiveManager = new ArchiveManager({
    dataDirectory: destination,
    serverDirectory: destinationServer,
    stateDirectory: destinationState
  });
  await archiveManager.initialize();
  const taskManager = new TaskManager();
  const serverManager = {
    status: () => ({ state: 'stopped' }),
    stop: async () => {},
    start: async () => { throw new Error('start should not be called'); }
  };
  const snapshotManager = { createImmediate: async () => {}, prune: async () => {} };
  const manager = new ImportManager({ uploadManager: uploads, archiveManager, snapshotManager, serverManager, taskManager });
  const task = manager.importUpload(upload.id, false);
  await waitForTask(task);

  assert.equal(task.status, 'completed', task.error);
  assert.equal(await readFile(path.join(destinationServer, 'world', 'level.dat'), 'utf8'), 'portable-world');
});

