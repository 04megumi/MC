import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const ZIP_END_SIGNATURE = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const SKIPPED_DIRECTORIES = new Set(['logs', 'crash-reports', 'cache', '.cache', 'processedMods', 'remappedJars']);

async function walk(directory, visit) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const location = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) await walk(location, visit);
    } else if (entry.isFile()) {
      await visit(location);
    }
  }
}

async function jarHasCentralDirectory(file, size) {
  if (size < 22) return false;
  const length = Math.min(size, 65_557);
  const buffer = Buffer.allocUnsafe(length);
  const handle = await open(file, 'r');
  try {
    const { bytesRead } = await handle.read(buffer, 0, length, size - length);
    return buffer.subarray(0, bytesRead).lastIndexOf(ZIP_END_SIGNATURE) !== -1;
  } finally {
    await handle.close();
  }
}

async function regionHeaderIsSane(file, size) {
  if (size < 8192 || size % 4096 !== 0) return false;
  const buffer = Buffer.allocUnsafe(4096);
  const handle = await open(file, 'r');
  try {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== buffer.length) return false;
    for (let index = 0; index < 1024; index += 1) {
      const location = buffer.readUInt32BE(index * 4);
      const sectorOffset = location >>> 8;
      const sectorCount = location & 0xff;
      if (sectorOffset === 0 && sectorCount === 0) continue;
      if (sectorOffset < 2 || sectorCount === 0 || (sectorOffset + sectorCount) * 4096 > size) return false;
    }
    return true;
  } finally {
    await handle.close();
  }
}

export async function validateServerData(serverDirectory) {
  const report = {
    valid: true,
    jarFiles: 0,
    regionFiles: 0,
    invalidJars: [],
    invalidRegions: [],
    emptyAuxiliaryRegions: []
  };

  await walk(serverDirectory, async (file) => {
    const lower = file.toLowerCase();
    if (!lower.endsWith('.jar') && !lower.endsWith('.mca')) return;
    const info = await stat(file);
    const relative = path.relative(serverDirectory, file);
    if (lower.endsWith('.jar')) {
      report.jarFiles += 1;
      if (!await jarHasCentralDirectory(file, info.size)) report.invalidJars.push(relative);
    } else {
      report.regionFiles += 1;
      const parent = path.basename(path.dirname(file));
      if (info.size === 0 && ['entities', 'poi'].includes(parent)) {
        report.emptyAuxiliaryRegions.push(relative);
      } else if (!await regionHeaderIsSane(file, info.size)) {
        report.invalidRegions.push(relative);
      }
    }
  });

  report.valid = report.invalidJars.length === 0 && report.invalidRegions.length === 0;
  return report;
}

export function validationError(report) {
  const details = [];
  if (report.invalidJars.length) details.push(`${report.invalidJars.length} damaged JAR file(s)`);
  if (report.invalidRegions.length) details.push(`${report.invalidRegions.length} damaged world region file(s)`);
  const samples = [...report.invalidJars, ...report.invalidRegions].slice(0, 3).join(', ');
  return `Server data integrity check failed: ${details.join(' and ')}${samples ? ` (${samples})` : ''}`;
}
