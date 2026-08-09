import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { UploadManager } from '../src/upload-manager.js';

test('UploadManager assembles ordered chunks without buffering the whole upload', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mc-upload-'));
  const manager = new UploadManager(directory, { chunkSize: 4, maxSize: 100 });
  await manager.initialize();
  const upload = await manager.create({ name: 'world.mcpack', size: 10 });
  await manager.writeChunk(upload.id, 0, Readable.from(Buffer.from('abcd')), 4);
  await manager.writeChunk(upload.id, 1, Readable.from(Buffer.from('efgh')), 4);
  await manager.writeChunk(upload.id, 2, Readable.from(Buffer.from('ij')), 2);
  const completed = await manager.complete(upload.id);
  assert.equal(completed.complete, true);
  assert.equal((await readFile(await manager.resolve(upload.id))).toString(), 'abcdefghij');
});

