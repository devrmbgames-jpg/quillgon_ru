import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendActivity, RawRequest } from '../src/adapter/types.js';

const mocked = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocked.spawn }));
import { runCodexAppServer } from '../src/adapter/codex-app-server.js';

type Wire = Record<string, any>;
/** Simulates the native JSONL protocol; no Codex account or paid model is used. */
class NativeProtocol extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin: Writable;
  exitCode: number | null = null;
  killed = false;
  calls: Wire[] = [];
  goal: Wire = { status: 'paused', tokensUsed: 0, tokenBudget: 64000 };
  persistent = true;
  status = 'idle';
  holdInitialize = false;
  callback?: (request: Wire) => boolean;
  constructor() {
    super();
    this.stdin = new Writable({ write: (chunk, _encoding, done) => {
      for (const line of String(chunk).trim().split('\n')) {
        const request = JSON.parse(line);
        this.calls.push(request);
        if (request.id === undefined || !request.method || this.callback?.(request)) continue;
        if (request.method === 'initialize') {
          if (!this.holdInitialize) this.reply(request, { userAgent: 'test-native' });
        } else if (request.method === 'account/read') this.reply(request, { account: { type: 'chatgpt', planType: 'pro' }, requiresOpenaiAuth: true });
        else if (request.method === 'model/list') this.reply(request, { data: [{ id: 'test-model', model: 'test-model', isDefault: true,
          supportedReasoningEfforts: this.persistent ? [{ reasoningEffort: 'persistent' }] : [{ reasoningEffort: 'high' }] }], nextCursor: null });
        else if (request.method === 'thread/start') this.reply(request, { thread: { id: 't1' }, model: 'test-model', modelProvider: request.params.modelProvider });
        else if (request.method === 'thread/read') this.reply(request, { thread: { id: 't1', status: { type: this.status } } });
        else if (request.method === 'thread/goal/set') {
          this.goal = { ...this.goal, ...request.params };
          this.reply(request, { goal: this.goal });
          this.notify('thread/goal/updated', { goal: this.goal });
        } else if (request.method === 'thread/goal/get') this.reply(request, { goal: this.goal });
        else if (request.method === 'turn/start') {
          this.startTurn('u1');
          this.reply(request, { turn: { id: 'u1', status: 'inProgress' } });
        } else if (request.method === 'turn/interrupt') this.reply(request, {});
      }
      done();
    } });
  }
  reply(request: Wire, result: Wire) { this.stdout.write(JSON.stringify({ id: request.id, result }) + '\n'); }
  notify(method: string, params: Wire = {}) { this.stdout.write(JSON.stringify({ method, params: { threadId: 't1', ...params } }) + '\n'); }
  startTurn(id: string) { this.status = 'active'; this.notify('turn/started', { turn: { id, status: 'inProgress' } }); }
  endTurn(id: string) { this.status = 'idle'; this.notify('turn/completed', { turn: { id, status: 'completed', items: [] } }); }
  message(id: string, text: string, phase = 'final_answer') {
    this.notify('item/started', { item: { id, type: 'agentMessage', text: '', phase } });
    for (const delta of [text.slice(0, 3), text.slice(3)]) this.notify('item/agentMessage/delta', { itemId: id, delta });
    this.notify('item/completed', { item: { id, type: 'agentMessage', text, phase } });
  }
  setGoal(status: string) { this.goal = { ...this.goal, status }; this.notify('thread/goal/updated', { goal: this.goal }); }
  kill() { this.killed = true; this.exitCode = 0; this.stdout.end(); this.emit('close', 0, null); return true; }
}

const base: RawRequest = { config: { provider: 'codex', model: 'test-model', effort: 'high' },
  system: 'Write the public fixture scene.', messages: [{ role: 'user', content: 'A traveler arrives.' }], schemaName: 'writer.write', maxTokens: 32000 };
const goal = { objective: 'Write and check one complete public fixture scene.', tokenBudget: 64000 };
async function drain() { for (let i = 0; i < 35; i++) await Promise.resolve(); }

describe('Codex app-server protocol', () => {
  let native: NativeProtocol;
  beforeEach(() => {
    native = new NativeProtocol();
    mocked.spawn.mockReturnValue(native);
    vi.stubEnv('QUILLGON_CODEX_PATH', '/test/codex-executable');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

  it('uses ChatGPT-only login with read-only files, no shell, apps, MCP or web access', async () => {
    const running = runCodexAppServer(base, '/tmp', { PATH: '/user/bin' });
    await drain();
    const [file, args, options] = mocked.spawn.mock.calls[0];
    expect(file).toBe('/test/codex-executable');
    expect(args).toEqual(expect.arrayContaining(['app-server', 'forced_login_method="chatgpt"', 'model_provider="quillgon_chatgpt_https"',
      'features.shell_tool=false', 'features.apps=false', 'features.multi_agent=false', '--disable', 'defer_goal_tools', 'sleep_tool', 'mcp_servers={}', 'web_search="disabled"', 'show_raw_agent_reasoning=false']));
    expect(options).toMatchObject({ cwd: '/tmp', env: { PATH: '/user/bin' }, shell: false });
    expect(native.calls.find(r => r.method === 'thread/start')?.params).toMatchObject({ approvalPolicy: 'never', sandbox: 'read-only',
      config: { web_search: 'disabled', 'sandbox_workspace_write.network_access': false, 'features.shell_tool': false, 'features.apps': false,
        'features.defer_goal_tools': false, 'features.sleep_tool': false, mcp_servers: {} } });
    native.message('answer', 'A fixture scene.');
    native.endTurn('u1');
    await running;
  });

  it('resolves the installed ESM-only SDK and its native pnpm dependency without a path override', async () => {
    vi.stubEnv('QUILLGON_CODEX_PATH', '');
    const running = runCodexAppServer(base, '/tmp', {});
    await drain();
    expect(mocked.spawn.mock.calls[0][0]).toMatch(/vendor[/\\][^/\\]+[/\\](?:bin|codex)[/\\]codex(?:\.exe)?$/);
    native.message('answer', 'A fixture scene.');
    native.endTurn('u1');
    await expect(running).resolves.toMatchObject({ text: 'A fixture scene.' });
  });

  it('uses the ChatGPT HTTPS profile for Goal, without the five-minute WebSocket retry loop', async () => {
    const activity: BackendActivity[] = [];
    const running = runCodexAppServer({ ...base, goal, onActivity: e => activity.push(e) }, '/tmp', {});
    await drain();
    const args = mocked.spawn.mock.calls[0][1] as string[];
    expect(args).toContain('forced_login_method="chatgpt"');
    expect(args).toContain('model_provider="quillgon_chatgpt_https"');
    const profile = args.find(arg => arg.startsWith('model_providers.quillgon_chatgpt_https='));
    expect(profile).toContain('base_url="https://chatgpt.com/backend-api/codex"');
    expect(profile).toContain('requires_openai_auth=true');
    expect(profile).toContain('supports_websockets=false');
    expect(profile).toContain('stream_idle_timeout_ms=3600000');
    expect(profile).toContain('stream_max_retries=2');
    expect(profile).not.toMatch(/env_key|experimental_bearer_token|api\.openai\.com/);
    expect(native.calls.find(r => r.method === 'account/read')?.params).toEqual({ refreshToken: false });
    expect(native.calls.find(r => r.method === 'thread/start')?.params).toMatchObject({
      modelProvider: 'quillgon_chatgpt_https', config: { model_reasoning_effort: 'high' },
    });
    expect(activity.some(event => event.status === 'transport' && event.message?.includes('HTTPS / SSE'))).toBe(true);
    native.message('answer', 'A completed Goal scene.');
    native.setGoal('complete');
    native.endTurn('u1');
    await expect(running).resolves.toMatchObject({ text: 'A completed Goal scene.' });
  });

  it.each([null, { type: 'apiKey' }])('does not send a Goal request without a ChatGPT account (%j)', async account => {
    native.callback = request => {
      if (request.method !== 'account/read') return false;
      native.reply(request, { account, requiresOpenaiAuth: true });
      return true;
    };
    await expect(runCodexAppServer({ ...base, goal }, '/tmp', {})).rejects.toThrow('нужен вход Codex через ChatGPT');
    expect(native.calls.some(r => r.method === 'thread/start' || r.method === 'turn/start')).toBe(false);
    expect(native.killed).toBe(true);
  });

  it('reports an enforced provider change instead of silently returning Goal to WebSockets', async () => {
    native.callback = request => {
      if (request.method !== 'thread/start') return false;
      native.reply(request, { thread: { id: 't1' }, model: 'test-model', modelProvider: 'openai' });
      return true;
    };
    await expect(runCodexAppServer({ ...base, goal }, '/tmp', {})).rejects.toThrow('вместо HTTPS-профиля ChatGPT');
    expect(native.calls.some(r => r.method === 'turn/start')).toBe(false);
    expect(native.killed).toBe(true);
  });

  it('streams public summaries and prose without replaying snapshots or commentary into prose', async () => {
    const activity: BackendActivity[] = [];
    const deltas: string[] = [];
    const running = runCodexAppServer({ ...base, onActivity: e => activity.push(e), onText: text => deltas.push(text) }, '/tmp', {});
    await drain();
    native.notify('item/reasoning/summaryTextDelta', { itemId: 'r1', summaryIndex: 0, delta: 'Checking the scene.' });
    native.notify('item/started', { item: { id: 'r1', type: 'reasoning', summary: [], content: ['PRIVATE RAW TEXT'] } });
    native.notify('item/reasoning/textDelta', { itemId: 'r1', delta: 'PRIVATE RAW TEXT' });
    native.notify('item/completed', { item: { id: 'r1', type: 'reasoning', summary: ['Checking the scene.'], content: ['PRIVATE RAW TEXT'] } });
    native.notify('item/completed', { item: { id: 'g1', type: 'functionCallOutput', namespace: 'goals', name: 'get_goal', output: 'PRIVATE TOOL BODY' } });
    native.message('comment', 'A public progress comment.', 'commentary');
    native.message('answer', 'The traveler arrived.');
    native.notify('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 25, outputTokens: 10, reasoningOutputTokens: 7 } } });
    native.endTurn('u1');
    await expect(running).resolves.toMatchObject({ text: 'The traveler arrived.', inputTokens: 75, cacheReadTokens: 25, outputTokens: 10, reasoningOutputTokens: 7 });
    expect(deltas.join('')).toBe('The traveler arrived.');
    expect(JSON.stringify(activity)).not.toContain('PRIVATE RAW TEXT');
    expect(JSON.stringify(activity)).not.toContain('PRIVATE TOOL BODY');
    expect(activity.some(e => e.status === 'tool_result' && e.message?.includes('goals.get_goal'))).toBe(true);
    expect(activity.some(e => e.type === 'summary')).toBe(true);
    expect(activity.some(e => e.type === 'status' && e.status === 'commentary' && e.message?.includes('public'))).toBe(true);
    expect(native.killed).toBe(true);
  });

  it('does not expire at fifteen minutes while the native process is still running', async () => {
    vi.useFakeTimers();
    let completed = false;
    const activity: BackendActivity[] = [];
    const running = runCodexAppServer({ ...base, goal, onActivity: e => activity.push(e) }, '/tmp', {}).finally(() => { completed = true; });
    await drain();
    await vi.advanceTimersByTimeAsync(21 * 60 * 1000);
    expect(completed).toBe(false);
    expect(native.killed).toBe(false);
    expect(activity.filter(e => e.type === 'heartbeat' && e.status === 'responsive').length).toBeGreaterThan(200);
    expect(native.calls.filter(r => r.method === 'thread/read').length).toBeGreaterThan(200);
    native.message('answer', 'A completed long-running draft.');
    native.setGoal('complete');
    native.endTurn('u1');
    await expect(running).resolves.toMatchObject({ text: 'A completed long-running draft.' });
  });

  it('reports an unanswered bounded probe without pretending the native process replied or restarting the turn', async () => {
    vi.useFakeTimers();
    const activity: BackendActivity[] = [];
    native.callback = request => request.method === 'thread/read';
    const running = runCodexAppServer({ ...base, onActivity: e => activity.push(e) }, '/tmp', {});
    await drain();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(activity.some(e => e.type === 'heartbeat')).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activity.some(e => e.type === 'heartbeat' && e.status === 'unresponsive')).toBe(true);
    expect(activity.some(e => e.type === 'heartbeat' && e.status === 'responsive')).toBe(false);
    expect(native.calls.filter(r => r.method === 'turn/start')).toHaveLength(1);
    expect(native.killed).toBe(false);
    native.message('answer', 'A completed draft after a delayed observation.');
    native.endTurn('u1');
    await running;
  });

  it('rearms an idle active goal once and reports a stall instead of waiting forever', async () => {
    vi.useFakeTimers();
    const activity: BackendActivity[] = [];
    const running = runCodexAppServer({ ...base, goal, onActivity: e => activity.push(e) }, '/tmp', {});
    const rejected = expect(running).rejects.toMatchObject({ name: 'BackendError', transient: false });
    await drain();
    native.endTurn('u1');
    await drain();
    await vi.advanceTimersByTimeAsync(20_000);
    await rejected;
    expect(native.calls.filter(r => r.method === 'thread/goal/set' && r.params.status === 'active')).toHaveLength(2);
    expect(native.calls.filter(r => r.method === 'turn/start')).toHaveLength(1);
    expect(activity.some(e => e.status === 'stalled' && e.message?.includes('t1'))).toBe(true);
  });

  it('keeps waiting when a single native rearm starts a real active turn', async () => {
    vi.useFakeTimers();
    native.callback = request => {
      if (request.method === 'thread/goal/set' && request.params.origin === 'automatic' && request.params.status === 'active') native.startTurn('u2');
      return false;
    };
    const running = runCodexAppServer({ ...base, goal }, '/tmp', {});
    await drain();
    native.endTurn('u1');
    await drain();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(native.killed).toBe(false);
    expect(native.calls.filter(r => r.method === 'thread/goal/set' && r.params.status === 'active')).toHaveLength(2);
    native.message('answer', 'The native continuation completed the scene.');
    native.setGoal('complete');
    native.endTurn('u2');
    await expect(running).resolves.toMatchObject({ text: 'The native continuation completed the scene.' });
  });

  it('runs native goal continuations, resets a new candidate and waits for the final turn', async () => {
    const deltas: string[] = [];
    const reset = vi.fn(() => { deltas.length = 0; });
    let completed = false;
    const running = runCodexAppServer({ ...base, goal, onText: text => deltas.push(text), onTextReset: reset }, '/tmp', {}).finally(() => { completed = true; });
    await drain();
    const paused = native.calls.findIndex(r => r.method === 'thread/goal/set' && r.params.status === 'paused');
    const start = native.calls.findIndex(r => r.method === 'turn/start');
    const active = native.calls.findIndex(r => r.method === 'thread/goal/set' && r.params.status === 'active');
    expect(paused).toBeLessThan(start);
    expect(start).toBeLessThan(active);
    expect(native.calls[paused].params).toMatchObject({ tokenBudget: 64000, origin: 'user' });
    expect(native.calls.find(r => r.method === 'thread/start')?.params).toMatchObject({ ephemeral: false, config: { model_reasoning_effort: 'high' } });
    native.message('candidate1', 'A first draft.');
    native.endTurn('u1');
    await drain();
    expect(completed).toBe(false);
    native.startTurn('u2');
    native.setGoal('complete');
    await drain();
    expect(completed).toBe(false);
    native.message('candidate2', 'The complete, revised draft.');
    native.endTurn('u2');
    await expect(running).resolves.toMatchObject({ text: 'The complete, revised draft.' });
    expect(deltas.join('')).toBe('The complete, revised draft.');
    expect(reset).toHaveBeenCalledTimes(1);
    expect(native.calls.filter(r => r.method === 'turn/start')).toHaveLength(1);
  });

  it('preserves the selected effort even when the model offers Persistent', async () => {
    const running = runCodexAppServer({ ...base, goal }, '/tmp', {});
    await drain();
    expect(native.calls.find(r => r.method === 'turn/start')?.params.effort).toBe('high');
    expect(native.calls.some(r => r.method === 'model/list')).toBe(false);
    native.message('answer', 'A checked scene.');
    native.setGoal('complete');
    native.endTurn('u1');
    await running;
  });

  it('does not reactivate a goal that already completed before the initial turn response', async () => {
    native.callback = request => {
      if (request.method !== 'turn/start') return false;
      native.startTurn('u1');
      native.message('answer', 'A quickly completed scene.');
      native.setGoal('complete');
      native.endTurn('u1');
      native.reply(request, { turn: { id: 'u1', status: 'inProgress' } });
      return true;
    };
    await expect(runCodexAppServer({ ...base, goal }, '/tmp', {})).resolves.toMatchObject({ text: 'A quickly completed scene.' });
    expect(native.calls.some(r => r.method === 'thread/goal/set' && r.params.status === 'active')).toBe(false);
    expect(native.goal.status).toBe('complete');
  });

  it('does not overwrite a terminal native notification with a stale activation response', async () => {
    native.callback = request => {
      if (request.method !== 'thread/goal/set' || request.params.status !== 'active') return false;
      native.message('answer', 'A completed scene.');
      native.setGoal('complete');
      native.endTurn('u1');
      native.reply(request, { goal: { ...native.goal, status: 'active' } });
      return true;
    };
    await expect(runCodexAppServer({ ...base, goal }, '/tmp', {})).resolves.toMatchObject({ text: 'A completed scene.' });
    expect(native.goal.status).toBe('complete');
    expect(native.calls.filter(r => r.method === 'thread/goal/set' && r.params.status === 'paused')).toHaveLength(1);
  });

  it('cancels a running goal and the native process without another generation request', async () => {
    const controller = new AbortController();
    const running = runCodexAppServer({ ...base, goal, signal: controller.signal }, '/tmp', {});
    const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await drain();
    controller.abort();
    await rejected;
    expect(native.calls.some(r => r.method === 'turn/interrupt' && r.params.turnId === 'u1')).toBe(true);
    expect(native.calls.filter(r => r.method === 'thread/goal/set').at(-1)?.params).toMatchObject({ status: 'paused', origin: 'user' });
    expect(native.calls.filter(r => r.method === 'turn/start')).toHaveLength(1);
    expect(native.killed).toBe(true);
  });

  it('can cancel while initialization has no response', async () => {
    native.holdInitialize = true;
    const controller = new AbortController();
    const running = runCodexAppServer({ ...base, signal: controller.signal }, '/tmp', {});
    const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await drain();
    controller.abort();
    await rejected;
    expect(native.calls.some(r => r.method === 'thread/start')).toBe(false);
    expect(native.killed).toBe(true);
  });

  it.each(['budgetLimited', 'blocked', 'usageLimited'])('does not accept an unfinished %s goal as a completed manuscript', async status => {
    const activity: BackendActivity[] = [];
    const running = runCodexAppServer({ ...base, goal, onActivity: e => activity.push(e) }, '/tmp', {});
    const rejected = expect(running).rejects.toMatchObject({ name: 'BackendError', transient: false });
    await drain();
    native.message('candidate', 'An unfinished candidate.');
    native.setGoal(status);
    native.endTurn('u1');
    await rejected;
    expect(activity.some(e => e.type === 'text' && e.text?.includes('unfinished'))).toBe(true);
    expect(native.goal.status).toBe(status);
    expect(native.killed).toBe(true);
  });

  it('rejects a pending setup call when native error arrives without its RPC response', async () => {
    native.holdInitialize = true;
    const running = runCodexAppServer(base, '/tmp', {});
    const rejected = expect(running).rejects.toThrow('Native failed');
    await drain();
    native.notify('error', { error: { message: 'Native failed' }, willRetry: false });
    await rejected;
    expect(native.killed).toBe(true);
  });

  it('reports a native process exit instead of leaving the job pending', async () => {
    const running = runCodexAppServer(base, '/tmp', {});
    const rejected = expect(running).rejects.toThrow('Процесс Codex завершился');
    await drain();
    native.stderr.write('Native connection closed');
    native.exitCode = 1;
    native.emit('close', 1, null);
    await rejected;
  });

  it('retains the original JSON contract when native strict output cannot represent a record', async () => {
    const jsonSchema = { type: 'object', additionalProperties: { type: 'string' } };
    const running = runCodexAppServer({ ...base, jsonSchema }, '/tmp', {});
    await drain();
    const thread = native.calls.find(r => r.method === 'thread/start');
    expect(thread?.params.developerInstructions).toContain(JSON.stringify(jsonSchema));
    expect(thread?.params.developerInstructions).not.toContain('schema: undefined');
    expect(native.calls.find(r => r.method === 'turn/start')?.params).not.toHaveProperty('outputSchema');
    native.message('answer', '{"name":"traveler"}');
    native.endTurn('u1');
    await expect(running).resolves.toMatchObject({ text: '{"name":"traveler"}' });
  });
});
