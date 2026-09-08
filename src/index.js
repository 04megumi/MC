import path from 'node:path';
import process from 'node:process';
import { ArchiveManager } from './archive-manager.js';
import { BedrockCompatibilityManager } from './bedrock-compatibility.js';
import { ConfigStore } from './config.js';
import { HttpServer } from './http-server.js';
import { ImportManager } from './import-manager.js';
import { ModLabManager } from './mod-lab-manager.js';
import { ResourceManager } from './resource-manager.js';
import { ServerManager } from './server-manager.js';
import { SnapshotManager } from './snapshot-manager.js';
import { TaskManager } from './task-manager.js';
import { UploadManager } from './upload-manager.js';
import { ensureDirectory } from './utils.js';

const dataDirectory = path.resolve(process.env.DATA_DIR || '/data');
const serverDirectory = path.join(dataDirectory, 'server');
const stateDirectory = path.join(dataDirectory, 'state');
const snapshotDirectory = path.join(dataDirectory, 'snapshots');
const uploadDirectory = path.join(dataDirectory, 'uploads');
const bundleDirectory = path.resolve(process.env.BUNDLED_MOD_DIR || '/app/bundled-mods');
const floodgateBundle = path.resolve(
  process.env.FLOODGATE_BUNDLE || path.join(bundleDirectory, 'bedrock', 'Floodgate-Fabric-2.2.6-b60.jar')
);

await Promise.all([
  ensureDirectory(dataDirectory),
  ensureDirectory(serverDirectory),
  ensureDirectory(stateDirectory),
  ensureDirectory(snapshotDirectory),
  ensureDirectory(uploadDirectory)
]);

const configStore = new ConfigStore(stateDirectory);
await configStore.load();

const taskManager = new TaskManager();
const bedrockCompatibilityManager = new BedrockCompatibilityManager({
  serverDirectory,
  bundleFile: floodgateBundle
});
const serverManager = new ServerManager(serverDirectory, configStore, {
  prepareServer: () => bedrockCompatibilityManager.prepareServer()
});
const archiveManager = new ArchiveManager({ dataDirectory, serverDirectory, stateDirectory });
await archiveManager.initialize();
const uploadManager = new UploadManager(uploadDirectory, {
  chunkSize: Number(process.env.UPLOAD_CHUNK_SIZE) || 8 * 1024 * 1024,
  maxSize: Number(process.env.MAX_UPLOAD_SIZE) || 200 * 1024 * 1024 * 1024
});
await uploadManager.initialize();
const snapshotManager = new SnapshotManager({
  directory: snapshotDirectory,
  serverDirectory,
  archiveManager,
  serverManager,
  configStore,
  taskManager
});
await snapshotManager.initialize();
const importManager = new ImportManager({ uploadManager, archiveManager, snapshotManager, serverManager, taskManager });
const resourceManager = new ResourceManager({
  dataDirectory,
  serverDirectory,
  stateDirectory,
  uploadManager,
  archiveManager,
  snapshotManager,
  serverManager,
  taskManager
});
await resourceManager.initialize();
const modLabManager = new ModLabManager({
  bundleDirectory,
  serverDirectory,
  stateDirectory,
  serverManager,
  snapshotManager,
  taskManager
});

const httpServer = new HttpServer({
  password: process.env.LAUNCHER_PASSWORD,
  port: Number(process.env.PORT) || 8080,
  host: process.env.HOST || '0.0.0.0',
  secureCookie: process.env.SECURE_COOKIE === 'true',
  managers: { configStore, taskManager, serverManager, snapshotManager, uploadManager, importManager, resourceManager, modLabManager },
  onShutdown: () => shutdown('web panel')
});
await httpServer.listen();

console.log(`MC Portable Launcher listening on http://${process.env.HOST || '0.0.0.0'}:${Number(process.env.PORT) || 8080}`);
console.log(`Persistent data directory: ${dataDirectory}`);

if (configStore.get().server.autoStart) {
  serverManager.start().catch((error) => console.error('[auto-start]', error));
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down`);
  try {
    await serverManager.stop();
    await httpServer.close();
    process.exit(0);
  } catch (error) {
    console.error('[shutdown]', error);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
