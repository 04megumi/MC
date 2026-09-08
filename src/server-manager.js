import { EventEmitter, once } from 'node:events';
import { access, readdir } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import process from 'node:process';
import { sleep } from './utils.js';

const LAUNCHER_PATTERNS = [
  /^fabric-server-launch\.jar$/i,
  /^paper.*\.jar$/i,
  /^purpur.*\.jar$/i,
  /^server\.jar$/i,
  /forge.*\.jar$/i,
  /\.jar$/i
];

export async function detectLauncherJar(serverDirectory, configured = '') {
  if (configured) {
    await access(path.join(serverDirectory, configured));
    return configured;
  }
  const files = await readdir(serverDirectory, { withFileTypes: true }).catch(() => []);
  const names = files.filter((entry) => entry.isFile()).map((entry) => entry.name);
  for (const pattern of LAUNCHER_PATTERNS) {
    const match = names.sort().find((name) => pattern.test(name));
    if (match) return match;
  }
  throw new Error('No server launcher JAR found. Upload a complete server or configure launcherJar.');
}

export class ServerManager extends EventEmitter {
  constructor(serverDirectory, configStore, options = {}) {
    super();
    this.serverDirectory = serverDirectory;
    this.configStore = configStore;
    this.prepareServer = options.prepareServer || null;
    this.child = null;
    this.state = 'stopped';
    this.startedAt = null;
    this.exit = null;
    this.logs = [];
    this.nextLogId = 1;
    this.partial = { stdout: '', stderr: '' };
  }

  async start() {
    if (this.child) throw new Error('Minecraft is already running');
    if (this.prepareServer) await this.prepareServer();
    const config = this.configStore.get().server;
    const jar = await detectLauncherJar(this.serverDirectory, config.launcherJar);
    const args = [
      `-Xms${config.memoryMin}`,
      `-Xmx${config.memoryMax}`,
      ...config.javaArgs,
      '-jar',
      jar,
      ...config.serverArgs
    ];

    this.state = 'starting';
    this.exit = null;
    this.#appendLog('system', `Starting: java ${args.join(' ')}`);
    const child = spawn('java', args, {
      cwd: this.serverDirectory,
      env: { ...process.env, HOME: this.serverDirectory },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    });
    this.child = child;
    this.startedAt = new Date();

    child.stdout.on('data', (chunk) => this.#consume('stdout', chunk));
    child.stderr.on('data', (chunk) => this.#consume('stderr', chunk));
    child.once('spawn', () => {
      this.state = 'running';
      this.emit('status', this.status());
    });
    child.once('error', (error) => {
      this.#appendLog('system', `Process error: ${error.message}`);
    });
    child.once('close', (code, signal) => {
      this.#flushPartials();
      this.exit = { code, signal, at: new Date().toISOString() };
      this.#appendLog('system', `Minecraft exited (code=${code ?? 'none'}, signal=${signal ?? 'none'})`);
      this.child = null;
      this.state = this.state === 'stopping' || code === 0 ? 'stopped' : 'crashed';
      this.startedAt = null;
      this.emit('status', this.status());
    });
    return this.status();
  }

  async stop() {
    const child = this.child;
    if (!child) return this.status();
    this.state = 'stopping';
    this.#appendLog('system', 'Stopping Minecraft gracefully');
    child.stdin.write('stop\n');
    const exited = once(child, 'close');
    const timeout = this.configStore.get().server.stopTimeoutSeconds * 1000;
    const graceful = await Promise.race([exited.then(() => true), sleep(timeout).then(() => false)]);
    if (!graceful && this.child) {
      this.#appendLog('system', 'Graceful stop timed out; sending SIGTERM');
      this.#signalProcessGroup('SIGTERM');
      const terminated = await Promise.race([exited.then(() => true), sleep(10000).then(() => false)]);
      if (!terminated && this.child) {
        this.#appendLog('system', 'SIGTERM timed out; sending SIGKILL');
        this.#signalProcessGroup('SIGKILL');
        await exited;
      }
    }
    return this.status();
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  command(value) {
    if (!this.child || this.state !== 'running') throw new Error('Minecraft is not running');
    const command = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!command) throw new Error('Command is empty');
    if (command.length > 500) throw new Error('Command is too long');
    this.child.stdin.write(`${command}\n`);
    this.#appendLog('command', `> ${command}`);
  }

  async prepareSnapshot(seconds) {
    if (!this.child || this.state !== 'running') return async () => {};
    this.command('save-off');
    this.command('save-all flush');
    await sleep(seconds * 1000);
    return async () => {
      if (this.child && this.state === 'running') this.command('save-on');
    };
  }

  status() {
    return {
      state: this.state,
      pid: this.child?.pid ?? null,
      startedAt: this.startedAt?.toISOString() ?? null,
      uptimeSeconds: this.startedAt ? Math.floor((Date.now() - this.startedAt.getTime()) / 1000) : 0,
      exit: this.exit
    };
  }

  logsAfter(id = 0) {
    return this.logs.filter((entry) => entry.id > Number(id || 0));
  }

  #signalProcessGroup(signal) {
    if (!this.child) return;
    try {
      if (process.platform === 'win32') this.child.kill(signal);
      else process.kill(-this.child.pid, signal);
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error;
    }
  }

  #consume(stream, chunk) {
    const text = this.partial[stream] + chunk.toString('utf8');
    const lines = text.split(/\r?\n/);
    this.partial[stream] = lines.pop() ?? '';
    for (const line of lines) this.#appendLog(stream, line);
  }

  #flushPartials() {
    for (const stream of ['stdout', 'stderr']) {
      if (this.partial[stream]) this.#appendLog(stream, this.partial[stream]);
      this.partial[stream] = '';
    }
  }

  #appendLog(stream, line) {
    if (!line) return;
    const entry = { id: this.nextLogId++, time: new Date().toISOString(), stream, line };
    this.logs.push(entry);
    if (this.logs.length > 3000) this.logs.splice(0, this.logs.length - 3000);
    this.emit('log', entry);
  }
}
