import { createWriteStream } from 'node:fs';
import { open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createId, ensureDirectory, safeFileName } from './utils.js';

export class UploadManager {
  constructor(directory, options = {}) {
    this.directory = directory;
    this.chunkSize = options.chunkSize ?? 8 * 1024 * 1024;
    this.maxSize = options.maxSize ?? 200 * 1024 * 1024 * 1024;
    this.uploads = new Map();
  }

  async initialize() {
    await ensureDirectory(this.directory);
  }

  async create({ name, size }) {
    const normalizedSize = Number(size);
    if (!Number.isSafeInteger(normalizedSize) || normalizedSize <= 0 || normalizedSize > this.maxSize) {
      throw new Error(`Upload size must be between 1 byte and ${this.maxSize} bytes`);
    }
    const id = createId();
    const upload = {
      id,
      name: safeFileName(name),
      size: normalizedSize,
      chunkSize: this.chunkSize,
      chunks: Math.ceil(normalizedSize / this.chunkSize),
      received: [],
      complete: false,
      createdAt: new Date().toISOString(),
      file: path.join(this.directory, `${id}.part`),
      meta: path.join(this.directory, `${id}.json`)
    };
    await writeFile(upload.file, '');
    this.uploads.set(id, upload);
    await this.#save(upload);
    return this.#public(upload);
  }

  async writeChunk(id, index, stream, contentLength) {
    const upload = await this.#get(id);
    const chunkIndex = Number(index);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= upload.chunks) {
      throw new Error('Invalid chunk index');
    }
    const expected = chunkIndex === upload.chunks - 1
      ? upload.size - chunkIndex * upload.chunkSize
      : upload.chunkSize;
    if (Number(contentLength) !== expected) throw new Error(`Chunk must be exactly ${expected} bytes`);

    const handle = await open(upload.file, 'r+');
    try {
      const target = createWriteStream(upload.file, {
        fd: handle.fd,
        autoClose: false,
        start: chunkIndex * upload.chunkSize
      });
      await pipeline(stream, target);
    } finally {
      await handle.close();
    }
    if (!upload.received.includes(chunkIndex)) upload.received.push(chunkIndex);
    upload.received.sort((a, b) => a - b);
    await this.#save(upload);
    return this.#public(upload);
  }

  async complete(id) {
    const upload = await this.#get(id);
    if (upload.received.length !== upload.chunks) throw new Error('Not all chunks have been uploaded');
    const info = await stat(upload.file);
    if (info.size !== upload.size) throw new Error(`Uploaded file size mismatch: ${info.size} != ${upload.size}`);
    const completeFile = path.join(this.directory, `${upload.id}-${upload.name}`);
    await rename(upload.file, completeFile);
    upload.file = completeFile;
    upload.complete = true;
    await this.#save(upload);
    return this.#public(upload);
  }

  async resolve(id) {
    const upload = await this.#get(id);
    if (!upload.complete) throw new Error('Upload is not complete');
    return upload.file;
  }

  async remove(id) {
    const upload = await this.#get(id);
    await Promise.all([rm(upload.file, { force: true }), rm(upload.meta, { force: true })]);
    this.uploads.delete(id);
  }

  async #get(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid upload id');
    if (this.uploads.has(id)) return this.uploads.get(id);
    const meta = path.join(this.directory, `${id}.json`);
    try {
      const upload = JSON.parse(await readFile(meta, 'utf8'));
      upload.meta = meta;
      this.uploads.set(id, upload);
      return upload;
    } catch {
      throw new Error('Upload not found');
    }
  }

  async #save(upload) {
    await writeFile(upload.meta, JSON.stringify({
      id: upload.id,
      name: upload.name,
      size: upload.size,
      chunkSize: upload.chunkSize,
      chunks: upload.chunks,
      received: upload.received,
      complete: upload.complete,
      createdAt: upload.createdAt,
      file: upload.file
    }));
  }

  #public(upload) {
    return {
      id: upload.id,
      name: upload.name,
      size: upload.size,
      chunkSize: upload.chunkSize,
      chunks: upload.chunks,
      received: upload.received.length,
      complete: upload.complete,
      createdAt: upload.createdAt
    };
  }
}

