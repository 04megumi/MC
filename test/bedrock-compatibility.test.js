import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BedrockCompatibilityManager } from '../src/bedrock-compatibility.js';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-bedrock-'));
  const serverDirectory = path.join(root, 'server');
  const bundleFile = path.join(root, 'Floodgate-Fabric-2.2.6-b60.jar');
  await mkdir(serverDirectory, { recursive: true });
  await writeFile(bundleFile, 'floodgate');
  return { root, serverDirectory, bundleFile };
}

test('installs bundled Floodgate before a Fabric server starts', async () => {
  const { serverDirectory, bundleFile } = await fixture();
  await writeFile(path.join(serverDirectory, 'fabric-server-launch.jar'), 'launcher');
  const manager = new BedrockCompatibilityManager({ serverDirectory, bundleFile });

  const result = await manager.prepareServer();

  assert.equal(result.installed, true);
  assert.equal(result.reason, 'installed');
  assert.equal(
    await readFile(path.join(serverDirectory, 'mods', 'Floodgate-Fabric-2.2.6-b60.jar'), 'utf8'),
    'floodgate'
  );
});

test('does not modify non-Fabric servers', async () => {
  const { serverDirectory, bundleFile } = await fixture();
  await writeFile(path.join(serverDirectory, 'server.jar'), 'launcher');
  const manager = new BedrockCompatibilityManager({ serverDirectory, bundleFile });

  const result = await manager.prepareServer();

  assert.deepEqual(result, { supported: false, installed: false, reason: 'not-fabric' });
});

test('respects an explicitly disabled Floodgate mod', async () => {
  const { serverDirectory, bundleFile } = await fixture();
  await writeFile(path.join(serverDirectory, 'fabric-server-launch.jar'), 'launcher');
  await mkdir(path.join(serverDirectory, 'mods'));
  await writeFile(path.join(serverDirectory, 'mods', 'Floodgate-Fabric-old.jar.disabled'), 'disabled');
  const manager = new BedrockCompatibilityManager({ serverDirectory, bundleFile });

  const result = await manager.prepareServer();

  assert.equal(result.installed, false);
  assert.equal(result.reason, 'disabled');
});
