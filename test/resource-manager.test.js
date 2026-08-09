import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { ArchiveManager, runFile } from '../src/archive-manager.js';
import { ResourceManager, resolveWorldName } from '../src/resource-manager.js';
import { TaskManager } from '../src/task-manager.js';
import { UploadManager } from '../src/upload-manager.js';

async function waitForTask(task) {
  while (['queued', 'running'].includes(task.status)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return task;
}

async function uploadFile(manager, file, name) {
  const bytes = await readFile(file);
  const upload = await manager.create({ name, size: bytes.length });
  await manager.writeChunk(upload.id, 0, Readable.from(bytes), bytes.length);
  await manager.complete(upload.id);
  return upload.id;
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-resources-'));
  const server = path.join(root, 'server');
  const state = path.join(root, 'state');
  await mkdir(path.join(server, 'world'), { recursive: true });
  await mkdir(path.join(server, 'mods'), { recursive: true });
  await writeFile(path.join(server, 'server.properties'), 'level-name=world\n');
  await writeFile(path.join(server, 'server.jar'), 'launcher');
  await writeFile(path.join(server, 'world', 'level.dat'), 'old-world');
  await writeFile(path.join(server, 'mods', 'existing.jar'), 'existing');

  const uploadManager = new UploadManager(path.join(root, 'uploads'), { chunkSize: 10_000_000, maxSize: 10_000_000 });
  await uploadManager.initialize();
  const archiveManager = new ArchiveManager({ dataDirectory: root, serverDirectory: server, stateDirectory: state });
  await archiveManager.initialize();
  const taskManager = new TaskManager();
  const serverManager = {
    status: () => ({ state: 'stopped' }),
    stop: async () => {},
    start: async () => {},
    prepareSnapshot: async () => async () => {}
  };
  const snapshotManager = { createImmediate: async () => {}, prune: async () => {} };
  const manager = new ResourceManager({
    serverDirectory: server,
    stateDirectory: state,
    uploadManager,
    archiveManager,
    snapshotManager,
    serverManager,
    taskManager
  });
  await manager.initialize();
  return { root, server, uploadManager, manager };
}

test('resolveWorldName reads level-name and rejects paths outside the server', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-world-name-'));
  await writeFile(path.join(root, 'server.properties'), 'level-name=my-world\n');
  assert.equal((await resolveWorldName(root)).name, 'my-world');
  await writeFile(path.join(root, 'server.properties'), 'level-name=../escape\n');
  await assert.rejects(resolveWorldName(root), /inside the server directory/);
});

test('ResourceManager replaces only the world from an archive', async () => {
  const { root, server, uploadManager, manager } = await fixture();
  const source = path.join(root, 'incoming');
  await mkdir(path.join(source, 'world'), { recursive: true });
  await writeFile(path.join(source, 'world', 'level.dat'), 'new-world');
  await writeFile(path.join(source, 'world', 'custom.dat'), 'kept');
  const archive = path.join(root, 'world.zip');
  await runFile('zip', ['-qr', archive, 'world'], { cwd: source });
  const uploadId = await uploadFile(uploadManager, archive, 'world.zip');

  const task = manager.importWorld(uploadId, false);
  await waitForTask(task);

  assert.equal(task.status, 'completed', task.error);
  assert.equal(await readFile(path.join(server, 'world', 'level.dat'), 'utf8'), 'new-world');
  assert.equal(await readFile(path.join(server, 'mods', 'existing.jar'), 'utf8'), 'existing');
});

test('ResourceManager adds uploaded mod JARs and exports all mods', async () => {
  const { root, server, uploadManager, manager } = await fixture();
  const modSource = path.join(root, 'mod-source');
  await mkdir(modSource);
  await writeFile(path.join(modSource, 'fabric.mod.json'), '{}');
  const mod = path.join(root, 'example.jar');
  await runFile('zip', ['-q', mod, 'fabric.mod.json'], { cwd: modSource });
  const uploadId = await uploadFile(uploadManager, mod, 'example.jar');

  const task = manager.importMods([uploadId], false);
  await waitForTask(task);
  assert.equal(task.status, 'completed', task.error);
  assert.deepEqual((await manager.status()).mods, { count: 2 });

  const exported = await manager.createExport('mods');
  const listing = await runFile('tar', ['-tzf', exported.file]);
  assert.match(listing.stdout, /mods\/example\.jar/);
  assert.match(listing.stdout, /mods\/existing\.jar/);
  assert.equal(await readFile(path.join(server, 'world', 'level.dat'), 'utf8'), 'old-world');

  const worldExport = await manager.createExport('world');
  const worldListing = await runFile('tar', ['-tzf', worldExport.file]);
  assert.match(worldListing.stdout, /world\/level\.dat/);
});
