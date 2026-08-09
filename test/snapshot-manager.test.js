import assert from 'node:assert/strict';
import { access, mkdtemp, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SnapshotManager } from '../src/snapshot-manager.js';

test('SnapshotManager retention removes only the oldest snapshots', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mc-snapshots-'));
  const names = ['snapshot-old.mcpack', 'snapshot-middle.mcpack', 'snapshot-new.mcpack'];
  for (let index = 0; index < names.length; index += 1) {
    const file = path.join(directory, names[index]);
    await writeFile(file, names[index]);
    const time = new Date(Date.now() + index * 1000);
    await utimes(file, time, time);
  }
  const manager = new SnapshotManager({
    directory,
    serverDirectory: directory,
    archiveManager: {},
    serverManager: {},
    configStore: { get: () => ({ snapshots: { keep: 2 } }) },
    taskManager: {}
  });
  await manager.prune();
  await assert.rejects(access(path.join(directory, names[0])));
  await access(path.join(directory, names[1]));
  await access(path.join(directory, names[2]));
  assert.deepEqual((await manager.list()).map((item) => item.name), [names[2], names[1]]);
});

