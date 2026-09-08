import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDirectory } from './utils.js';

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  server: {
    launcherJar: '',
    memoryMin: '1G',
    memoryMax: '4G',
    javaArgs: [],
    serverArgs: ['nogui'],
    autoStart: false,
    stopTimeoutSeconds: 45
  },
  snapshots: {
    enabled: true,
    intervalMinutes: 60,
    keep: 10,
    retention: {
      hourly: 24,
      daily: 7,
      weekly: 4,
      monthly: 12,
      manual: 10
    },
    pauseSeconds: 5
  }
});

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function validateMemory(value, field) {
  if (!/^\d+[MG]$/i.test(value)) throw new Error(`${field} must look like 1024M or 4G`);
  return value.toUpperCase();
}

function stringArray(value, field, maxItems = 32) {
  if (!Array.isArray(value) || value.length > maxItems || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${field} must be an array of strings`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

export function normalizeConfig(input = {}) {
  const defaults = cloneDefaults();
  const server = { ...defaults.server, ...(input.server ?? {}) };
  const snapshots = { ...defaults.snapshots, ...(input.snapshots ?? {}) };

  server.launcherJar = String(server.launcherJar ?? '').trim();
  if (server.launcherJar.includes('/') || server.launcherJar.includes('\\') || server.launcherJar.includes('\0')) {
    throw new Error('launcherJar must be a file in the server root');
  }
  server.memoryMin = validateMemory(String(server.memoryMin), 'memoryMin');
  server.memoryMax = validateMemory(String(server.memoryMax), 'memoryMax');
  server.javaArgs = stringArray(server.javaArgs, 'javaArgs');
  server.serverArgs = stringArray(server.serverArgs, 'serverArgs');
  server.autoStart = Boolean(server.autoStart);
  server.stopTimeoutSeconds = Math.min(300, Math.max(10, Number(server.stopTimeoutSeconds) || 45));

  snapshots.enabled = Boolean(snapshots.enabled);
  snapshots.intervalMinutes = Math.min(10080, Math.max(15, Number(snapshots.intervalMinutes) || 180));
  snapshots.keep = Math.min(100, Math.max(1, Number(snapshots.keep) || 5));
  snapshots.intervalMinutes = 60;
  const retention = { ...defaults.snapshots.retention, ...(snapshots.retention ?? {}) };
  for (const [name, maximum] of Object.entries({ hourly: 168, daily: 90, weekly: 52, monthly: 60, manual: 100 })) {
    retention[name] = Math.min(maximum, Math.max(1, Number(retention[name]) || defaults.snapshots.retention[name]));
  }
  snapshots.retention = retention;
  snapshots.pauseSeconds = Math.min(60, Math.max(1, Number(snapshots.pauseSeconds) || 5));

  return { version: 1, server, snapshots };
}

export class ConfigStore {
  constructor(stateDirectory) {
    this.stateDirectory = stateDirectory;
    this.file = path.join(stateDirectory, 'config.json');
    this.value = cloneDefaults();
  }

  async load() {
    await ensureDirectory(this.stateDirectory);
    try {
      this.value = normalizeConfig(JSON.parse(await readFile(this.file, 'utf8')));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      await this.save(this.value);
    }
    return this.value;
  }

  get() {
    return this.value;
  }

  async save(nextValue) {
    const normalized = normalizeConfig(nextValue);
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    this.value = normalized;
    return normalized;
  }
}
