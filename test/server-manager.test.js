import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectLauncherJar } from '../src/server-manager.js';

test('detectLauncherJar prefers Fabric and respects explicit configuration', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mc-launcher-'));
  await Promise.all([
    writeFile(path.join(directory, 'server.jar'), ''),
    writeFile(path.join(directory, 'fabric-server-launch.jar'), ''),
    writeFile(path.join(directory, 'other.jar'), '')
  ]);
  assert.equal(await detectLauncherJar(directory), 'fabric-server-launch.jar');
  assert.equal(await detectLauncherJar(directory, 'other.jar'), 'other.jar');
});

