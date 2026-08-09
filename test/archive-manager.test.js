import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ArchiveManager } from '../src/archive-manager.js';

test('portable archive contains server data, omits logs, and can be extracted', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mc-archive-'));
  const server = path.join(root, 'server');
  const state = path.join(root, 'state');
  await mkdir(path.join(server, 'world'), { recursive: true });
  await mkdir(path.join(server, 'logs'), { recursive: true });
  await writeFile(path.join(server, 'server.properties'), 'level-name=world\n');
  await writeFile(path.join(server, 'world', 'level.dat'), 'world-data');
  await writeFile(path.join(server, 'logs', 'latest.log'), 'skip-me');

  const manager = new ArchiveManager({ dataDirectory: root, serverDirectory: server, stateDirectory: state });
  await manager.initialize();
  const archive = path.join(root, 'snapshot.mcpack');
  await manager.createPortableArchive(archive, { version: 1 });

  await assert.rejects(access(path.join(server, '.mc-launcher-manifest.json')));
  const extracted = await manager.extractArchive(archive);
  assert.equal(await readFile(path.join(extracted.root, 'world', 'level.dat'), 'utf8'), 'world-data');
  assert.equal(JSON.parse(await readFile(path.join(extracted.root, '.mc-launcher-manifest.json'), 'utf8')).version, 1);
  await assert.rejects(access(path.join(extracted.root, 'logs', 'latest.log')));
});
