import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function ensureDirectory(directory) {
  await mkdir(directory, { recursive: true });
  return directory;
}

export function createId() {
  return randomUUID();
}

export function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function safeFileName(value) {
  const cleaned = String(value ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return cleaned || 'minecraft-server';
}

export function assertSimpleName(value, label = 'file name') {
  if (!value || path.basename(value) !== value || value.includes('\0')) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

export function isSafeArchiveEntry(entry) {
  const normalized = String(entry).replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0')) return false;
  const parts = normalized.split('/').filter(Boolean);
  return !parts.some((part) => part === '..');
}

export function formatTimestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

export function publicError(error) {
  return error instanceof Error ? error.message : String(error);
}
