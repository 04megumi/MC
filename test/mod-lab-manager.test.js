import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFile } from '../src/archive-manager.js';
import { ModLabManager } from '../src/mod-lab-manager.js';
import { TaskManager } from '../src/task-manager.js';

async function waitForTask(task) {
  while (['queued', 'running'].includes(task.status)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return task;
}

async function createJar(directory, name, id) {
  const source = path.join(directory, `${id}-source`);
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'fabric.mod.json'), JSON.stringify({ schemaVersion: 1, id }));
  const output = path.join(directory, name);
  await runFile('zip', ['-q', output, 'fabric.mod.json'], { cwd: source });
  return output;
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-mod-lab-'));
  const serverDirectory = path.join(root, 'server');
  const stateDirectory = path.join(root, 'state');
  const bundleRoot = path.join(root, 'bundles', 'afk-miner');
  await Promise.all([
    mkdir(path.join(serverDirectory, 'mods'), { recursive: true }),
    mkdir(path.join(serverDirectory, 'logs'), { recursive: true }),
    mkdir(stateDirectory, { recursive: true }),
    mkdir(bundleRoot, { recursive: true })
  ]);
  await writeFile(path.join(serverDirectory, 'fabric-server-launch.jar'), 'launcher');
  await writeFile(path.join(serverDirectory, 'logs', 'latest.log'), [
    '[main/INFO]: Loading Minecraft 1.21.11 with Fabric Loader 0.19.2',
    '[Server thread/INFO]: Starting minecraft server version 1.21.11',
    ''
  ].join('\n'));
  await createJar(bundleRoot, 'mc-launcher-afk-miner-0.1.0.jar', 'mc_launcher_afk_miner');
  await createJar(bundleRoot, 'fabric-api.jar', 'fabric-api');
  await writeFile(path.join(bundleRoot, 'manifest.json'), JSON.stringify({
    id: 'afk-miner',
    name: '挂机挖矿',
    version: '0.1.0',
    minecraft: '1.21.11',
    loader: 'Fabric',
    loaderMinimum: '0.17.3',
    description: 'test bundle',
    startupMarker: '[AFK Miner] Ready',
    commands: ['/afkminer start'],
    files: [
      { source: 'mc-launcher-afk-miner-0.1.0.jar', target: 'mc-launcher-afk-miner-0.1.0.jar', role: 'primary' },
      { source: 'fabric-api.jar', target: 'fabric-api.jar', role: 'dependency', satisfyPrefix: 'fabric-api-' }
    ]
  }));

  let state = 'stopped';
  let snapshotCount = 0;
  const taskManager = new TaskManager();
  const serverManager = {
    status: () => ({ state }),
    stop: async () => { state = 'stopped'; },
    start: async () => { state = 'running'; },
    restart: async () => { state = 'running'; },
    logsAfter: () => []
  };
  const snapshotManager = {
    createImmediate: async () => { snapshotCount += 1; }
  };
  const manager = new ModLabManager({
    bundleDirectory: path.join(root, 'bundles'),
    serverDirectory,
    stateDirectory,
    serverManager,
    snapshotManager,
    taskManager
  });
  return { manager, serverDirectory, snapshotCount: () => snapshotCount };
}

test('ModLabManager installs and disables the bundled AFK miner transactionally', async () => {
  const { manager, serverDirectory, snapshotCount } = await fixture();
  const before = await manager.status();
  assert.equal(before.available, true);
  assert.equal(before.fabric.loaderReady, true);
  assert.equal(before.fabric.detectedVersion, '1.21.11');
  assert.equal(before.fabric.versionCompatible, true);
  assert.equal(before.fabric.detectedLoader, '0.19.2');
  assert.equal(before.fabric.loaderCompatible, true);
  assert.equal(before.installed, false);

  const install = manager.install(false);
  await waitForTask(install);
  assert.equal(install.status, 'completed', install.error);
  assert.equal(snapshotCount(), 1);
  assert.match(await readFile(path.join(serverDirectory, 'mods', 'mc-launcher-afk-miner-0.1.0.jar'), 'utf8'), /PK/);

  let status = await manager.status();
  assert.equal(status.installed, true);
  assert.equal(status.enabled, true);
  assert.equal(status.ready, true);

  const disable = manager.setEnabled(false, false);
  await waitForTask(disable);
  assert.equal(disable.status, 'completed', disable.error);
  status = await manager.status();
  assert.equal(status.installed, true);
  assert.equal(status.enabled, false);
});

test('ModLabManager blocks installation on a non-Fabric server', async () => {
  const { manager, serverDirectory } = await fixture();
  await import('node:fs/promises').then(({ rm }) => rm(path.join(serverDirectory, 'fabric-server-launch.jar')));
  const task = manager.install(false);
  await waitForTask(task);
  assert.equal(task.status, 'failed');
  assert.match(task.error, /Fabric/);
});

test('ModLabManager blocks installation when Fabric Loader is too old', async () => {
  const { manager, serverDirectory } = await fixture();
  await writeFile(path.join(serverDirectory, 'logs', 'latest.log'), [
    '[main/INFO]: Loading Minecraft 1.21.11 with Fabric Loader 0.16.10',
    '[Server thread/INFO]: Starting minecraft server version 1.21.11',
    ''
  ].join('\n'));

  const status = await manager.status();
  assert.equal(status.fabric.loaderCompatible, false);

  const task = manager.install(false);
  await waitForTask(task);
  assert.equal(task.status, 'failed');
  assert.match(task.error, /0\.16\.10.*0\.17\.3/);
});
