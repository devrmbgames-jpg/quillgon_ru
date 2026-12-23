import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Book, GraphStore } from '@quillgon/core';
import { BackendError, ModelAdapter, type Backend, type ModelActivity, type RawRequest, type RawResponse, type UsageRecord } from '@quillgon/agents';
import { FIXTURE } from '../../core/test/helpers.js';
import { NovelServer } from '../src/index.js';
import { JobActivityTracker, type Job } from '../src/job-activity.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const response = (text = 'Законченная тестовая сцена.'): RawResponse => ({ text, model: 'fake-codex', inputTokens: 20, outputTokens: 10 });
const request = { agent: 'writer.write', tier: 'frontier' as const, system: 'Write only the public test scene.', messages: [], maxTokens: 100 };

/** An abortable provider with deliberately no deadline. It only receives context
 * through ModelAdapter, so these checks exercise the server's inherited signal. */
function heldBackend() {
  const entered = deferred<RawRequest>();
  const answer = deferred<RawResponse>();
  const call = vi.fn((req: RawRequest) => {
    entered.resolve(req);
    const abort = () => answer.reject(new BackendError('Provider connection closed during cancellation', true));
    req.signal?.addEventListener('abort', abort, { once: true });
    if (req.signal?.aborted) abort();
    return answer.promise.finally(() => req.signal?.removeEventListener('abort', abort));
  });
  return { backend: { provider: 'codex', call } satisfies Backend, call, entered: entered.promise, answer };
}

describe('server model-job cancellation and retained activity', () => {
  let temp: string;
  let bookDir: string;
  let server: NovelServer;
  let base: string;
  let book: Book;
  const opened = new Set<NovelServer>();

  async function start() {
    const next = new NovelServer();
    next.open(bookDir);
    opened.add(next);
    server = next;
    base = `http://127.0.0.1:${await next.listen(0)}`;
  }

  async function close(next = server) {
    if (!opened.delete(next)) return;
    next.close();
    next.http.closeAllConnections();
    // Let abort rejection, job persistence and deferred store.close finish.
    await new Promise<void>(resolve => setImmediate(resolve));
  }

  async function api<T>(method: string, endpoint: string): Promise<T> {
    const res = await fetch(`${base}/api${endpoint}`, {
      method,
      headers: { 'x-quillgon-token': server.token, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    expect(res.ok).toBe(true);
    return res.json() as Promise<T>;
  }

  async function finished(id: string) {
    let result!: Job;
    await vi.waitFor(async () => {
      result = await api<Job>('GET', `/jobs/${id}`);
      expect(result.state).not.toBe('running');
    }, { timeout: 3000, interval: 10 });
    return result;
  }

  function adapter(backend: Backend, opts: ConstructorParameters<typeof ModelAdapter>[3] = {}) {
    return new ModelAdapter({ codex: backend }, () => book, undefined, { networkRetries: 2, ...opts });
  }

  beforeEach(async () => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quillgon-job-activity-'));
    bookDir = path.join(temp, 'book');
    fs.cpSync(FIXTURE, bookDir, { recursive: true, filter: source => !source.includes(`${path.sep}.engine`) });
    vi.stubEnv('QUILLGON_HOME', path.join(temp, 'settings'));
    vi.stubEnv('QUILLGON_OFFLINE', '1');
    const initial = GraphStore.open(bookDir, { memoryIndex: true });
    await initial.repo.init();
    await initial.checkpoint('Public fixture for job cancellation');
    book = Book.parse({ ...initial.book, models: { ...initial.book.models, frontier: { provider: 'codex', model: 'fake-codex', effort: 'high' } } });
    initial.close();
    await start();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const next of [...opened]) await close(next);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(temp, { recursive: true, force: true });
  });

  it('aborts an in-flight provider through the job context without retrying its connection error', async () => {
    const pending = heldBackend();
    const sleep = vi.fn(async () => {});
    const model = adapter(pending.backend, { sleep });
    const { job } = server.job('write', () => model.completeText(request));
    const sent = await pending.entered;
    expect(sent.signal).toBeInstanceOf(AbortSignal);
    expect((await api<Job>('GET', `/jobs/${job}`)).cancellable).toBe(true);

    expect(await api('POST', `/jobs/${job}/cancel`)).toEqual({ ok: true });
    expect(await finished(job)).toMatchObject({ state: 'stopped', cancellable: false, error: expect.stringContaining('Отменено автором') });
    expect(sent.signal!.aborted).toBe(true);
    expect(pending.call).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(await api('POST', `/jobs/${job}/cancel`)).toEqual({ ok: false });
  });

  it('never invokes a queued operation cancelled before the preceding call finishes', async () => {
    const pending = heldBackend();
    const model = adapter(pending.backend);
    const first = server.job('write', () => model.completeText(request)).job;
    await pending.entered;
    const queuedWork = vi.fn(async () => 'must not run');
    const second = server.job('regenerate', queuedWork).job;
    expect(await api<Job>('GET', `/jobs/${second}`)).toMatchObject({ state: 'running', stage: 'queued', cancellable: true });
    expect(await api('POST', `/jobs/${second}/cancel`)).toEqual({ ok: true });

    pending.answer.resolve(response());
    expect((await finished(first)).state).toBe('done');
    expect((await finished(second)).state).toBe('stopped');
    expect(queuedWork).not.toHaveBeenCalled();
    const next = server.job('write', async () => 'queue continues').job;
    expect(await finished(next)).toMatchObject({ state: 'done', result: 'queue continues' });
  });

  it('retains the provider-reported partial usage when a Codex request is cancelled', async () => {
    const pending = heldBackend();
    const records: UsageRecord[] = [];
    const model = new ModelAdapter({ codex: pending.backend }, () => book, record => records.push(record));
    const { job } = server.job('write', () => model.completeText(request));
    const sent = await pending.entered;
    sent.onActivity!({ type: 'usage', inputTokens: 44130, cachedInputTokens: 21706, outputTokens: 54, reasoningOutputTokens: 20 });
    expect(await api('POST', `/jobs/${job}/cancel`)).toEqual({ ok: true });
    expect((await finished(job)).state).toBe('stopped');
    expect(records).toEqual([expect.objectContaining({
      ok: false, input_tokens: 22424, cache_read_tokens: 21706, output_tokens: 54, cost_usd: 0,
    })]);
    expect(pending.call).toHaveBeenCalledTimes(1);
  });

  it('keeps final console input totals consistent with live cumulative usage', async () => {
    const pending = heldBackend();
    const { job } = server.job('write', () => adapter(pending.backend).completeText(request));
    const sent = await pending.entered;
    sent.onActivity!({ type: 'usage', inputTokens: 44130, cachedInputTokens: 21706, outputTokens: 54, reasoningOutputTokens: 20 });
    pending.answer.resolve({ text: 'Тестовая сцена закончена.', model: 'fake-codex', inputTokens: 22424, cacheReadTokens: 21706, outputTokens: 54, reasoningOutputTokens: 20 });
    const completed = await finished(job);
    expect(completed.activity?.usage).toMatchObject({ inputTokens: 44130, cachedInputTokens: 21706, outputTokens: 54, reasoningOutputTokens: 20 });
    expect(completed.activity?.events.filter(event => event.type === 'usage')).toHaveLength(1);
  });

  it('cancels during retry backoff without waiting for the delay or making another call', async () => {
    const sleeping = deferred<void>();
    const releaseDelay = deferred<void>();
    const call = vi.fn(async () => { throw new BackendError('temporary overload', true); });
    const model = adapter({ provider: 'codex', call }, { sleep: () => { sleeping.resolve(); return releaseDelay.promise; } });
    const { job } = server.job('write', () => model.completeText(request));
    await sleeping.promise;
    expect((await api<Job>('GET', `/jobs/${job}`)).cancellable).toBe(true);
    expect(await api('POST', `/jobs/${job}/cancel`)).toEqual({ ok: true });
    expect((await finished(job)).state).toBe('stopped');
    expect(call).toHaveBeenCalledTimes(1);
    releaseDelay.resolve();
  });

  it('retains partial text and a provider summary in recent jobs, including after reopening the book', async () => {
    const proseFile = path.join(bookDir, 'scenes', 's12', 'prose.md');
    const manuscript = fs.readFileSync(proseFile, 'utf8');
    const pending = heldBackend();
    const { job } = server.job('write', () => adapter(pending.backend).completeText(request));
    const sent = await pending.entered;
    sent.onActivity!({ type: 'summary', itemId: 'summary-1', text: 'Уточняю связь письма с решением Мары.', append: false });
    sent.onActivity!({ type: 'text', itemId: 'draft-1', text: 'Мара раскрыла письмо.', append: false });
    sent.onActivity!({ type: 'text', itemId: 'draft-1', text: '\nДжори ждал ответа.', append: true });
    const partial = 'Мара раскрыла письмо.\nДжори ждал ответа.';
    expect((await api<Job[]>('GET', '/jobs?recent=1')).find(j => j.id === job)?.activity?.output?.text).toBe(partial);
    await api('POST', `/jobs/${job}/cancel`);
    const stopped = await finished(job);
    await api('POST', `/jobs/${job}/seen`);
    expect(stopped.activity?.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'summary', message: 'Уточняю связь письма с решением Мары.' })]));
    expect((await api<Job[]>('GET', '/jobs?recent=1')).find(j => j.id === job)?.activity?.output?.text).toBe(partial);

    const saved = JSON.parse(fs.readFileSync(path.join(bookDir, '.engine', 'jobs', `${job}.json`), 'utf8'));
    expect(saved).toMatchObject({ state: 'stopped', activity: { output: { text: partial } } });
    expect(saved).not.toHaveProperty('result');
    await close();
    await start();
    const restored = (await api<Job[]>('GET', '/jobs?recent=1')).find(j => j.id === job);
    expect(restored).toMatchObject({ state: 'stopped', cancellable: false, seen: true, activity: { output: { text: partial } } });
    expect(restored?.activity?.events).toEqual(stopped.activity?.events);
    expect(fs.readFileSync(proseFile, 'utf8')).toBe(manuscript);
    expect(pending.call).toHaveBeenCalledTimes(1);
  });

  it('keeps an active server job alive beyond twenty minutes without an implicit cancellation', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const snapshots: Job[] = [];
    const done = deferred<Job>();
    vi.spyOn(server, 'broadcast').mockImplementation((type, value) => {
      if (type !== 'job') return;
      const state = structuredClone(value) as Job;
      snapshots.push(state);
      if (state.state !== 'running') done.resolve(state);
    });
    const pending = heldBackend();
    server.job('write', () => adapter(pending.backend).completeText(request));
    const sent = await pending.entered;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(sent.signal!.aborted).toBe(false);
    expect(snapshots.at(-1)?.state).toBe('running');
    expect(pending.call).toHaveBeenCalledTimes(1);
    pending.answer.resolve(response());
    const final = await done.promise;
    expect(final.state).toBe('done');
    expect(final.finished! - final.started).toBe(20 * 60_000);
  });

  it('restores an interrupted duration through the last durable connection snapshot', async () => {
    await close();
    const id = 'write-interrupted-public';
    const saved: Job = {
      id, name: 'write', state: 'running', stage: 'write', detail: '', started: 1000,
      activity: {
        events: [{ id: 1, type: 'status', at: 2000, message: 'Запрос начат' }],
        lastEventAt: 2000, lastContentAt: 3000, heartbeatAt: 1_200_000,
        connection: { status: 'unresponsive', at: 1_205_000 },
        output: { text: 'Сохранённый фрагмент.', format: 'text', updatedAt: 3000, requestId: 'request-public' },
      },
    };
    const dir = path.join(bookDir, '.engine', 'jobs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(saved));
    await start();
    expect(await api<Job>('GET', `/jobs/${id}`)).toMatchObject({ state: 'stopped', finished: 1_205_000, activity: { output: { text: 'Сохранённый фрагмент.' } } });
  });

  it('flushes interrupted activity before closing the store on shutdown', async () => {
    const done = deferred<Job>();
    const originalBroadcast = server.broadcast.bind(server);
    vi.spyOn(server, 'broadcast').mockImplementation((type, value) => {
      originalBroadcast(type, value);
      if (type === 'job' && (value as Job).state !== 'running') done.resolve(structuredClone(value) as Job);
    });
    const closeStore = vi.spyOn(server.engine!.store, 'close');
    const pending = heldBackend();
    const { job } = server.job('write', () => adapter(pending.backend).completeText(request));
    const sent = await pending.entered;
    sent.onActivity!({ type: 'text', itemId: 'draft-1', text: 'Сохраняемый фрагмент перед закрытием.', append: false });
    server.close();
    opened.delete(server);
    expect(closeStore).not.toHaveBeenCalled();
    expect(sent.signal!.aborted).toBe(true);
    expect((await done.promise).state).toBe('stopped');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(closeStore).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fs.readFileSync(path.join(bookDir, '.engine', 'jobs', `${job}.json`), 'utf8'))).toMatchObject({
      state: 'stopped', activity: { output: { text: 'Сохраняемый фрагмент перед закрытием.' } },
    });
  });
});

describe('bounded activity snapshots', () => {
  const event = (patch: Partial<ModelActivity>): ModelActivity => ({
    type: 'status', status: 'started', requestId: 'request-a', at: 1000, agent: 'writer.write',
    provider: 'codex', model: 'fake-codex', format: 'text', ...patch,
  });
  const job = (): Job => ({ id: 'write-public-test', name: 'write', state: 'running', stage: 'write', detail: '', started: 1000 });

  it('records process heartbeats without making an old provider event appear recent', () => {
    const state = job();
    const tracker = new JobActivityTracker(state, vi.fn());
    tracker.accept(event({ message: 'Запрос начат' }));
    tracker.accept(event({ type: 'text', text: 'Начало сцены', append: false, at: 2000 }));
    const events = structuredClone(state.activity!.events);
    tracker.accept(event({ type: 'heartbeat', status: 'responsive', at: 60_000 }));
    expect(state.activity?.lastEventAt).toBe(2000);
    expect(state.activity?.heartbeatAt).toBe(60_000);
    expect(state.activity?.output?.updatedAt).toBe(2000);
    expect(state.activity?.events).toEqual(events);
    tracker.accept(event({ type: 'heartbeat', status: 'unresponsive', at: 90_000, message: 'Ответ RPC не получен' }));
    expect(state.activity?.connection).toMatchObject({ status: 'unresponsive', at: 90_000 });
    expect(state.activity?.heartbeatAt).toBe(60_000);
    expect(state.activity?.lastEventAt).toBe(2000);
    expect(state.activity?.lastContentAt).toBe(2000);
  });

  it('does not count identical usage and Goal snapshots as new activity', () => {
    const state = job();
    const notify = vi.fn();
    const tracker = new JobActivityTracker(state, notify);
    const usage = event({ type: 'usage', inputTokens: 44130, cachedInputTokens: 21706, outputTokens: 54, reasoningOutputTokens: 20, at: 2000 });
    const goal = event({ type: 'goal', status: 'active', tokenBudget: 100000, tokensUsed: 22478, at: 3000 });
    tracker.accept(usage);
    tracker.accept(goal);
    const before = structuredClone(state.activity);
    tracker.accept({ ...usage, at: 302_000 });
    tracker.accept({ ...goal, at: 303_000 });
    expect(state.activity).toEqual(before);
    expect(notify).toHaveBeenCalledTimes(2);
    tracker.accept({ ...usage, outputTokens: 55, at: 304_000 });
    expect(state.activity?.usage).toMatchObject({ outputTokens: 55, at: 304_000 });
    expect(state.activity?.lastEventAt).toBe(304_000);
    expect(state.activity?.lastContentAt).toBeUndefined();
  });

  it('advances content time only for a changed nonempty text or public summary', () => {
    const state = job();
    const tracker = new JobActivityTracker(state, vi.fn());
    const text = event({ type: 'text', text: 'Начало сцены.', append: false, at: 2000 });
    const summary = event({ type: 'summary', itemId: 'summary-1', text: 'Уточняю переход сцены.', append: false, at: 3000 });
    tracker.accept(text);
    tracker.accept(summary);
    tracker.accept({ ...text, at: 60_000 });
    tracker.accept({ ...summary, at: 61_000 });
    expect(state.activity?.lastEventAt).toBe(3000);
    expect(state.activity?.lastContentAt).toBe(3000);
    expect(state.activity?.output?.updatedAt).toBe(2000);
    tracker.accept({ ...text, text: '', at: 62_000 });
    expect(state.activity?.lastContentAt).toBe(3000);
    tracker.accept({ ...text, text: ' Продолжение.', append: true, at: 63_000 });
    expect(state.activity?.lastContentAt).toBe(63_000);
  });

  it('tracks an operation duration and resets request-specific diagnostics for the next call', () => {
    const state = job();
    const tracker = new JobActivityTracker(state, vi.fn());
    tracker.accept(event({ message: 'Запрос начат' }));
    tracker.accept(event({ status: 'waiting', message: 'Ожидание Goal', at: 2000 }));
    tracker.accept(event({ status: 'waiting', message: 'Ожидание Goal', at: 3000 }));
    expect(state.activity?.operation).toEqual({ status: 'waiting', message: 'Ожидание Goal', since: 2000, at: 3000 });
    tracker.accept(event({ type: 'text', text: 'Черновик.', at: 4000 }));
    tracker.accept(event({ type: 'usage', inputTokens: 50, outputTokens: 5, at: 5000 }));
    tracker.accept(event({ type: 'heartbeat', status: 'responsive', at: 6000 }));
    tracker.accept(event({ requestId: 'request-b', status: 'started', message: 'Следующий запрос', at: 7000 }));
    expect(state.activity?.lastContentAt).toBeUndefined();
    expect(state.activity?.usage).toBeUndefined();
    expect(state.activity?.connection).toBeUndefined();
    expect(state.activity?.heartbeatAt).toBeUndefined();
    expect(state.activity?.operation).toEqual({ status: 'started', message: 'Следующий запрос', since: 7000, at: 7000 });
    expect(state.activity?.output?.text).toBe('Черновик.');
  });

  it('keeps concurrent draft text separate and bounds a long-running console', () => {
    const state = job();
    const tracker = new JobActivityTracker(state, vi.fn());
    tracker.accept(event({ type: 'text', text: 'Первый: ', append: false }));
    tracker.accept(event({ requestId: 'request-b', type: 'text', text: 'Другой вариант.', append: false }));
    tracker.accept(event({ type: 'text', text: 'продолжение.', append: true }));
    expect(state.activity?.output).toMatchObject({ requestId: 'request-a', text: 'Первый: продолжение.' });
    tracker.accept(event({ type: 'text', text: 'X'.repeat(120_000) + 'конец', append: false }));
    for (let i = 0; i < 160; i++) tracker.accept(event({ message: `Этап ${i}`, at: 3000 + i }));
    expect(state.activity?.output?.text).toHaveLength(120_000);
    expect(state.activity?.output?.text.endsWith('конец')).toBe(true);
    expect(state.activity?.events).toHaveLength(150);
    expect(state.activity?.events.at(-1)?.message).toBe('Этап 159');
    expect(state.activity?.truncated).toBe(true);
  });
});
