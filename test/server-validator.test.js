import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateServerData } from '../src/server-validator.js';

test('validateServerData reports truncated region and JAR files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-validate-'));
  await mkdir(path.join(root, 'world', 'region'), { recursive: true });
  await writeFile(path.join(root, 'server.jar'), Buffer.alloc(1024));
  await writeFile(path.join(root, 'world', 'region', 'r.0.0.mca'), Buffer.alloc(4096));
  const report = await validateServerData(root);
  assert.equal(report.valid, false);
  assert.deepEqual(report.invalidJars, ['server.jar']);
  assert.deepEqual(report.invalidRegions, [path.join('world', 'region', 'r.0.0.mca')]);
});

test('validateServerData warns about empty auxiliary regions without blocking migration', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-validate-aux-'));
  await mkdir(path.join(root, 'world', 'poi'), { recursive: true });
  await mkdir(path.join(root, 'world', 'entities'), { recursive: true });
  await writeFile(path.join(root, 'world', 'poi', 'r.0.0.mca'), Buffer.alloc(0));
  await writeFile(path.join(root, 'world', 'entities', 'r.0.0.mca'), Buffer.alloc(0));
  const report = await validateServerData(root);
  assert.equal(report.valid, true);
  assert.equal(report.invalidRegions.length, 0);
  assert.equal(report.emptyAuxiliaryRegions.length, 2);
});
