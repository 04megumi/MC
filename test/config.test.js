import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/config.js';

test('normalizeConfig applies safe defaults', () => {
  const config = normalizeConfig({});
  assert.deepEqual(config, DEFAULT_CONFIG);
  assert.notEqual(config, DEFAULT_CONFIG);
});

test('normalizeConfig validates memory and launcher paths', () => {
  assert.throws(() => normalizeConfig({ server: { memoryMax: 'lots' } }), /memoryMax/);
  assert.throws(() => normalizeConfig({ server: { launcherJar: '../server.jar' } }), /launcherJar/);
});

test('normalizeConfig clamps snapshot policy', () => {
  const config = normalizeConfig({ snapshots: { intervalMinutes: 1, keep: 1000, pauseSeconds: 0, retention: { hourly: 999, monthly: 0 } } });
  assert.equal(config.snapshots.intervalMinutes, 60);
  assert.equal(config.snapshots.keep, 100);
  assert.equal(config.snapshots.pauseSeconds, 5);
  assert.equal(config.snapshots.retention.hourly, 168);
  assert.equal(config.snapshots.retention.monthly, 12);
});
