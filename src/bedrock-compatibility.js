import { access, copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

const FABRIC_LAUNCHER = /^fabric-server-launch.*\.jar$/i;
const FLOODGATE_MOD = /^floodgate-fabric.*\.jar(?:\.disabled)?$/i;

async function exists(location) {
  return access(location).then(() => true).catch(() => false);
}

export class BedrockCompatibilityManager {
  constructor({ serverDirectory, bundleFile }) {
    this.serverDirectory = serverDirectory;
    this.bundleFile = bundleFile;
  }

  async prepareServer() {
    const rootEntries = await readdir(this.serverDirectory).catch(() => []);
    if (!rootEntries.some((name) => FABRIC_LAUNCHER.test(name))) {
      return { supported: false, installed: false, reason: 'not-fabric' };
    }

    const modsDirectory = path.join(this.serverDirectory, 'mods');
    const mods = await readdir(modsDirectory).catch(() => []);
    const existing = mods.find((name) => FLOODGATE_MOD.test(name));
    if (existing) {
      return {
        supported: true,
        installed: !existing.endsWith('.disabled'),
        file: existing,
        reason: existing.endsWith('.disabled') ? 'disabled' : 'existing'
      };
    }

    if (!await exists(this.bundleFile)) throw new Error('Bundled Floodgate compatibility mod is missing');
    await mkdir(modsDirectory, { recursive: true });
    const target = path.join(modsDirectory, path.basename(this.bundleFile));
    const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
    try {
      await copyFile(this.bundleFile, temporary);
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
    return { supported: true, installed: true, file: path.basename(target), reason: 'installed' };
  }
}
