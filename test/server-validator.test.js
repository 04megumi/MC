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

