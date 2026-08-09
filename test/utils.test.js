import assert from 'node:assert/strict';
import test from 'node:test';
import { isSafeArchiveEntry, safeFileName } from '../src/utils.js';

test('archive path validation rejects traversal and absolute paths', () => {
  assert.equal(isSafeArchiveEntry('world/region/r.0.0.mca'), true);
  assert.equal(isSafeArchiveEntry('./world/level.dat'), true);
  assert.equal(isSafeArchiveEntry('../etc/passwd'), false);
  assert.equal(isSafeArchiveEntry('world/../../etc/passwd'), false);
  assert.equal(isSafeArchiveEntry('/etc/passwd'), false);
  assert.equal(isSafeArchiveEntry('..\\etc\\passwd'), false);
});

test('safeFileName keeps useful unicode and removes separators', () => {
  assert.equal(safeFileName('好友生存服 / 迁移'), '好友生存服-迁移');
  assert.equal(safeFileName('../../'), '..-..');
});

