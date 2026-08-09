import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpServer } from '../src/http-server.js';
import { TaskManager } from '../src/task-manager.js';

test('HttpServer accepts the default root password and schedules web shutdown', async () => {
  let shutdown;
  const shutdownRequested = new Promise((resolve) => { shutdown = resolve; });
  const server = new HttpServer({
    password: 'root',
    port: 0,
    host: '127.0.0.1',
    secureCookie: false,
    managers: { taskManager: new TaskManager() },
    onShutdown: shutdown
  });
  await server.listen();
  const address = server.server.address();
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ password: 'root' })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const response = await fetch(`${base}/api/system/shutdown`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', connection: 'close' },
      body: '{}'
    });
    assert.equal(response.status, 202);
    await shutdownRequested;
  } finally {
    await server.close();
  }
});

test('HttpServer rejects management passwords shorter than four characters', () => {
  assert.throws(() => new HttpServer({
    password: 'abc',
    port: 0,
    host: '127.0.0.1',
    secureCookie: false,
    managers: {},
    onShutdown: () => {}
  }), /at least 4 characters/);
});
