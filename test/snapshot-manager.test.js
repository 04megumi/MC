import assert from 'node:assert/strict';
import { access, mkdtemp, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SnapshotManager, retentionPlan } from '../src/snapshot-manager.js';

test('SnapshotManager applies tiered retention instead of a flat count', async () => {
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
    configStore: { get: () => ({ snapshots: { retention: { hourly: 1, daily: 1, weekly: 1, monthly: 1, manual: 1 } } }) },
    taskManager: {}
  });
  await manager.prune();
  await assert.rejects(access(path.join(directory, names[0])));
  await access(path.join(directory, names[2]));
  assert.deepEqual((await manager.list()).map((item) => item.name), [names[2]]);
});

test('retentionPlan keeps hourly, daily, weekly, monthly and manual restore points', () => {
  const now = new Date('2026-09-08T12:00:00Z');
  const snapshots = [];
  for (let days = 0; days < 80; days += 1) {
    const date = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    snapshots.push({ name: `snapshot-${days}-scheduled.mcpack`, createdAt: date.toISOString() });
  }
  snapshots.push({ name: 'snapshot-manual.mcpack', createdAt: '2026-01-01T00:00:00Z' });
  const plan = retentionPlan(snapshots, { hourly: 24, daily: 7, weekly: 4, monthly: 12, manual: 10 }, now);
  assert(plan.get('snapshot-0-scheduled.mcpack').has('hourly'));
  assert(plan.get('snapshot-6-scheduled.mcpack').has('daily'));
  assert([...plan.values()].some((tiers) => tiers.has('weekly')));
  assert([...plan.values()].some((tiers) => tiers.has('monthly')));
  assert(plan.get('snapshot-manual.mcpack').has('manual'));
});
