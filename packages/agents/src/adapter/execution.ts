import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelActivity } from './types.js';

export interface ModelExecution {
  signal: AbortSignal;
  onActivity: (event: ModelActivity) => void;
}

/** A server job owns all of its calls, including parallel variants and retries. */
const execution = new AsyncLocalStorage<ModelExecution>();

export function withModelExecution<T>(context: ModelExecution, work: () => Promise<T>): Promise<T> {
  return execution.run(context, work);
}

export function modelExecution(): ModelExecution | undefined {
  return execution.getStore();
}

export class ModelCancelledError extends Error {
  readonly stopped = true;
  constructor() {
    super('Отменено автором. Завершённые этапы сохранены.');
    this.name = 'ModelCancelledError';
  }
}
