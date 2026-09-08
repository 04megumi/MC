import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicError } from './utils.js';

const PUBLIC_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function hash(value) {
  return createHash('sha256').update(value).digest();
}

function json(response, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store'
  });
  response.end(data);
}

async function readJson(request, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('Request body is too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Invalid JSON body');
  }
}

function cookies(request) {
  return Object.fromEntries(String(request.headers.cookie ?? '').split(';').map((item) => {
    const [name, ...value] = item.trim().split('=');
    return [name, decodeURIComponent(value.join('='))];
  }).filter(([name]) => name));
}

function routeMatch(pathname, expression) {
  const match = pathname.match(expression);
  return match ? match.slice(1).map(decodeURIComponent) : null;
}

export class HttpServer {
  constructor({ password, port, host, secureCookie, managers, onShutdown }) {
    if (!password || password.length < 8) throw new Error('LAUNCHER_PASSWORD must contain at least 8 characters');
    this.passwordHash = hash(password);
    this.port = port;
    this.host = host;
    this.secureCookie = secureCookie;
    this.managers = managers;
    this.onShutdown = onShutdown;
    this.sessions = new Map();
    this.loginAttempts = new Map();
    this.server = http.createServer((request, response) => this.#handle(request, response));
  }

  async listen() {
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, resolve);
    });
  }

  async close() {
    await new Promise((resolve) => this.server.close(resolve));
  }

  async #handle(request, response) {
    this.#securityHeaders(response);
    try {
      const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
      if (request.method === 'GET' && url.pathname === '/api/health') {
        return json(response, 200, { ok: true });
      }
      if (request.method === 'POST' && url.pathname === '/api/login') {
        this.#checkSameOrigin(request);
        const client = request.socket.remoteAddress || 'unknown';
        const attempt = this.loginAttempts.get(client);
        if (attempt && attempt.resetAt > Date.now() && attempt.count >= 10) {
          return json(response, 429, { error: 'Too many login attempts. Try again later.' });
        }
        const body = await readJson(request);
        const candidate = hash(String(body.password ?? ''));
        if (!timingSafeEqual(candidate, this.passwordHash)) {
          const current = attempt && attempt.resetAt > Date.now() ? attempt : { count: 0, resetAt: Date.now() + 10 * 60_000 };
          current.count += 1;
          this.loginAttempts.set(client, current);
          return json(response, 401, { error: 'Invalid password' });
        }
        this.loginAttempts.delete(client);
        const token = randomBytes(32).toString('base64url');
        this.sessions.set(token, Date.now() + 24 * 60 * 60 * 1000);
        response.setHeader('Set-Cookie', `mc_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${this.secureCookie ? '; Secure' : ''}`);
        return json(response, 200, { ok: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/session') {
        return json(response, 200, { authenticated: this.#authenticated(request) });
      }
      if (url.pathname.startsWith('/api/')) {
        if (!this.#authenticated(request)) return json(response, 401, { error: 'Authentication required' });
        this.#checkSameOrigin(request);
        return await this.#api(request, response, url);
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return json(response, 405, { error: 'Method not allowed' });
      return await this.#static(response, url.pathname, request.method === 'HEAD');
    } catch (error) {
      if (!response.headersSent) json(response, 400, { error: publicError(error) });
      else response.destroy(error);
    }
  }

  async #api(request, response, url) {
    const { serverManager, snapshotManager, uploadManager, importManager, resourceManager, modLabManager, taskManager, configStore } = this.managers;

    if (request.method === 'POST' && url.pathname === '/api/logout') {
      const token = cookies(request).mc_session;
      if (token) this.sessions.delete(token);
      response.setHeader('Set-Cookie', 'mc_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
      return json(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/system/shutdown') {
      const activeTask = taskManager.list().find((task) => ['queued', 'running'].includes(task.status));
      if (activeTask) throw new Error(`请等待当前任务完成：${activeTask.type}`);
      json(response, 202, { ok: true, message: 'Launcher is shutting down' });
      setTimeout(() => this.onShutdown?.(), 300);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/status') {
      return json(response, 200, {
        server: serverManager.status(),
        resources: await resourceManager.status(),
        modLab: modLabManager ? await modLabManager.status() : null,
        snapshots: await snapshotManager.list(),
        tasks: taskManager.list().slice(0, 10)
      });
    }
    if (request.method === 'POST' && url.pathname === '/api/server/start') {
      return json(response, 200, await serverManager.start());
    }
    if (request.method === 'POST' && url.pathname === '/api/server/stop') {
      return json(response, 200, await serverManager.stop());
    }
    if (request.method === 'POST' && url.pathname === '/api/server/restart') {
      return json(response, 200, await serverManager.restart());
    }
    if (request.method === 'POST' && url.pathname === '/api/server/command') {
      const body = await readJson(request);
      serverManager.command(body.command);
      return json(response, 200, { ok: true });
    }
    if (request.method === 'GET' && url.pathname === '/api/logs') {
      return json(response, 200, { entries: serverManager.logsAfter(url.searchParams.get('after')) });
    }
    if (request.method === 'GET' && url.pathname === '/api/snapshots') {
      return json(response, 200, { snapshots: await snapshotManager.list() });
    }
    if (request.method === 'POST' && url.pathname === '/api/snapshots') {
      const body = await readJson(request);
      return json(response, 202, { task: snapshotManager.create(String(body.reason || 'manual')) });
    }
    const snapshotDownload = routeMatch(url.pathname, /^\/api\/snapshots\/([^/]+)\/download$/);
    if (request.method === 'GET' && snapshotDownload) {
      const file = snapshotManager.resolve(snapshotDownload[0]);
      const info = await stat(file);
      response.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Length': info.size,
        'Content-Disposition': `attachment; filename="minecraft-snapshot.mcpack"; filename*=UTF-8''${encodeURIComponent(snapshotDownload[0])}`,
        'Cache-Control': 'private, no-store'
      });
      return createReadStream(file).pipe(response);
    }
    const snapshotRestore = routeMatch(url.pathname, /^\/api\/snapshots\/([^/]+)\/restore$/);
    if (request.method === 'POST' && snapshotRestore) {
      const body = await readJson(request);
      return json(response, 202, { task: snapshotManager.restore(snapshotRestore[0], body.startAfter !== false) });
    }
    const snapshotDelete = routeMatch(url.pathname, /^\/api\/snapshots\/([^/]+)$/);
    if (request.method === 'DELETE' && snapshotDelete) {
      await snapshotManager.remove(snapshotDelete[0]);
      return json(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/uploads') {
      return json(response, 201, await uploadManager.create(await readJson(request)));
    }
    const uploadChunk = routeMatch(url.pathname, /^\/api\/uploads\/([^/]+)\/chunks\/(\d+)$/);
    if (request.method === 'PUT' && uploadChunk) {
      return json(response, 200, await uploadManager.writeChunk(
        uploadChunk[0], uploadChunk[1], request, request.headers['content-length']
      ));
    }
    const uploadComplete = routeMatch(url.pathname, /^\/api\/uploads\/([^/]+)\/complete$/);
    if (request.method === 'POST' && uploadComplete) {
      return json(response, 200, await uploadManager.complete(uploadComplete[0]));
    }
    if (request.method === 'POST' && url.pathname === '/api/imports') {
      const body = await readJson(request);
      return json(response, 202, { task: importManager.importUpload(body.uploadId, body.startAfter !== false) });
    }
    if (request.method === 'POST' && url.pathname === '/api/resources/world/import') {
      const body = await readJson(request);
      return json(response, 202, {
        task: resourceManager.importWorld(body.uploadId, body.startAfter !== false, body.name)
      });
    }
    if (request.method === 'POST' && url.pathname === '/api/resources/world/switch') {
      const body = await readJson(request);
      return json(response, 202, { task: resourceManager.switchWorld(body.name, body.startAfter !== false) });
    }
    if (request.method === 'PUT' && url.pathname === '/api/resources/gameplay') {
      return json(response, 200, await resourceManager.updateGameplay(await readJson(request)));
    }
    if (request.method === 'POST' && url.pathname === '/api/resources/mods/import') {
      const body = await readJson(request);
      return json(response, 202, { task: resourceManager.importMods(body.uploadIds, body.startAfter !== false) });
    }
    if (request.method === 'PUT' && url.pathname === '/api/resources/mods/enabled') {
      const body = await readJson(request);
      return json(response, 202, { task: resourceManager.updateMods(body.names, body.startAfter !== false) });
    }
    if (request.method === 'GET' && url.pathname === '/api/mod-lab') {
      return json(response, 200, await modLabManager.status());
    }
    if (request.method === 'POST' && url.pathname === '/api/mod-lab/install') {
      const body = await readJson(request);
      return json(response, 202, { task: modLabManager.install(body.startAfter !== false) });
    }
    if (request.method === 'PUT' && url.pathname === '/api/mod-lab/enabled') {
      const body = await readJson(request);
      return json(response, 202, { task: modLabManager.setEnabled(Boolean(body.enabled), body.startAfter !== false) });
    }
    if (request.method === 'POST' && url.pathname === '/api/mod-lab/test') {
      return json(response, 202, { task: modLabManager.testStartup() });
    }
    const resourceExport = routeMatch(url.pathname, /^\/api\/resources\/(worlds|mods|server)\/export$/);
    if (request.method === 'GET' && resourceExport) {
      return resourceManager.streamExport(response, resourceExport[0], url.searchParams.getAll('name'));
    }
    if (request.method === 'GET' && url.pathname === '/api/tasks') {
      return json(response, 200, { tasks: taskManager.list() });
    }
    if (request.method === 'GET' && url.pathname === '/api/config') {
      return json(response, 200, configStore.get());
    }
    if (request.method === 'PUT' && url.pathname === '/api/config') {
      return json(response, 200, await configStore.save(await readJson(request)));
    }
    return json(response, 404, { error: 'API route not found' });
  }

  #authenticated(request) {
    const token = cookies(request).mc_session;
    const expiry = token ? this.sessions.get(token) : null;
    if (!expiry || expiry < Date.now()) {
      if (token) this.sessions.delete(token);
      return false;
    }
    return true;
  }

  #checkSameOrigin(request) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (request.headers['sec-fetch-site'] === 'cross-site') throw new Error('Cross-site request rejected');
    const origin = request.headers.origin;
    if (origin && new URL(origin).host !== request.headers.host) throw new Error('Origin mismatch');
  }

  async #static(response, pathname, headOnly) {
    const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIRECTORY, requested);
    if (!file.startsWith(`${PUBLIC_DIRECTORY}${path.sep}`) && file !== PUBLIC_DIRECTORY) {
      return json(response, 404, { error: 'Not found' });
    }
    try {
      const info = await stat(file);
      if (!info.isFile()) throw new Error('Not a file');
      response.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(file)] || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600'
      });
      if (headOnly) return response.end();
      createReadStream(file).pipe(response);
    } catch {
      const html = await readFile(path.join(PUBLIC_DIRECTORY, 'index.html'));
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
      if (headOnly) return response.end();
      response.end(html);
    }
  }

  #securityHeaders(response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'");
  }
}
