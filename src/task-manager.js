import { createId, publicError } from './utils.js';

export class TaskManager {
  constructor(limit = 100) {
    this.limit = limit;
    this.tasks = new Map();
  }

  create(type, work, detail = '') {
    const id = createId();
    const task = {
      id,
      type,
      detail,
      status: 'queued',
      progress: 0,
      message: 'Waiting',
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      error: null
    };
    this.tasks.set(id, task);
    this.#trim();

    queueMicrotask(async () => {
      task.status = 'running';
      task.startedAt = new Date().toISOString();
      try {
        const result = await work((progress, message) => {
          task.progress = Math.min(100, Math.max(0, Number(progress) || 0));
          if (message) task.message = message;
        });
        task.status = 'completed';
        task.progress = 100;
        task.message = 'Completed';
        task.result = result ?? null;
      } catch (error) {
        task.status = 'failed';
        task.error = publicError(error);
        task.message = task.error;
      } finally {
        task.finishedAt = new Date().toISOString();
      }
    });

    return task;
  }

  list() {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id) {
    return this.tasks.get(id);
  }

  hasRunning(type) {
    return this.list().some((task) => task.type === type && ['queued', 'running'].includes(task.status));
  }

  #trim() {
    const tasks = this.list();
    for (const task of tasks.slice(this.limit)) this.tasks.delete(task.id);
  }
}

