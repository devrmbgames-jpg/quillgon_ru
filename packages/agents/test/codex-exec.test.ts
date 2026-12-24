import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodexOptions, ThreadEvent, ThreadOptions, TurnOptions, Usage } from '@openai/codex-sdk';
import type { BackendActivity, RawRequest } from '../src/adapter/types.js';

const mocks = vi.hoisted(() => ({ constructor: vi.fn(), startThread: vi.fn(), runStreamed: vi.fn() }));
vi.mock('@openai/codex-sdk', () => ({
  Codex: class {
    constructor(options: CodexOptions) { mocks.constructor(options); }
    startThread(options: ThreadOptions) {
      mocks.startThread(options);
      return { runStreamed: mocks.runStreamed };
    }
  },
}));
import { runCodexExec } from '../src/adapter/codex-exec.js';

const request: RawRequest = {
  config: { provider: 'codex', model: 'test-model', effort: 'high' },
  system: 'Write the public fixture scene.', messages: [{ role: 'user', content: 'A letter arrives.' }],
  schemaName: 'writer.write', maxTokens: 32000,
};
const usage: Usage = { input_tokens: 1000, cached_input_tokens: 300, cache_write_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 20 };
const started: ThreadEvent[] = [{ type: 'thread.started', thread_id: 'thread-public' }, { type: 'turn.started' }];
const answer = (text: string): ThreadEvent => ({ type: 'item.completed', item: { type: 'agent_message', id: 'answer', text, phase: 'final_answer' } });
const completed: ThreadEvent = { type: 'turn.completed', usage };
function respond(events: ThreadEvent[]) {
  mocks.runStreamed.mockResolvedValue({ events: (async function* () { for (const event of events) yield event; })() });
}

describe('ordinary Codex SDK exec bridge', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

  it('uses ChatGPT HTTPS while preserving SDK prompt roles, effort and author signal', async () => {
    vi.stubEnv('QUILLGON_CODEX_PATH', '/fixture/codex');
    const signal = new AbortController().signal;
    const env = { PATH: '/fixture/bin' };
    const jsonSchema = { type: 'object', properties: { prose: { type: 'string' } } };
    const activity: BackendActivity[] = [];
    respond([...started, answer('{"prose":"A public scene."}'), completed]);
    const result = await runCodexExec({ ...request, signal, jsonSchema, onActivity: e => activity.push(e) }, '/fixture/work', env);
    expect(mocks.constructor).toHaveBeenCalledWith({ codexPathOverride: '/fixture/codex', env,
      config: { forced_login_method: 'chatgpt', model_provider: 'quillgon_chatgpt_https', features: { shell_tool: false, apps: false } },
      configOverrides: [expect.stringMatching(/^model_providers\.quillgon_chatgpt_https=\{.*\}$/), 'mcp_servers={}'] });
    expect(mocks.startThread).toHaveBeenCalledWith({ model: 'test-model', modelReasoningEffort: 'high', workingDirectory: '/fixture/work', skipGitRepoCheck: true, sandboxMode: 'read-only', approvalPolicy: 'never', networkAccessEnabled: false, webSearchMode: 'disabled' });
    expect(mocks.runStreamed).toHaveBeenCalledWith(`${request.system}\n\nUse only the supplied story context. Return the requested JSON; do not use tools or inspect files.\n\nConversation:\n${JSON.stringify(request.messages)}`,
      { signal, outputSchema: expect.objectContaining({ type: 'object', required: ['prose'], additionalProperties: false }) });
    expect(result).toMatchObject({ text: '{"prose":"A public scene."}', model: 'test-model', inputTokens: 700, cacheReadTokens: 300, outputTokens: 100, reasoningOutputTokens: 20 });
    expect(activity).toContainEqual(expect.objectContaining({ type: 'usage', inputTokens: 1000, cachedInputTokens: 300 }));
    expect(activity).toContainEqual(expect.objectContaining({ type: 'status', status: 'transport', message: expect.stringContaining('Обычный режим Codex: HTTPS / SSE') }));
    expect(activity.some(event => event.type === 'heartbeat' || event.type === 'goal')).toBe(false);
  });

  it('applies the same subscription HTTPS profile to planner cards without enabling Goal', async () => {
    const activity: BackendActivity[] = [];
    const jsonSchema = { type: 'object', properties: { variants: { type: 'array', items: { type: 'string' } } } };
    respond([...started, answer('{"variants":["A public fixture variant."]}'), completed]);
    await runCodexExec({ ...request, schemaName: 'planner.cards', jsonSchema, onActivity: e => activity.push(e) }, '/fixture/work', {});
    const options = mocks.constructor.mock.calls[0][0] as CodexOptions;
    const profile = options.configOverrides?.find(value => value.startsWith('model_providers.quillgon_chatgpt_https='));
    expect(profile).toContain('name="OpenAI"');
    expect(profile).toContain('base_url="https://chatgpt.com/backend-api/codex"');
    expect(profile).toContain('wire_api="responses"');
    expect(profile).toContain('requires_openai_auth=true');
    expect(profile).toContain('supports_websockets=false');
    expect(profile).toContain('stream_idle_timeout_ms=3600000');
    expect(profile).toContain('stream_max_retries=2');
    expect(profile).not.toMatch(/env_key|experimental_bearer_token|api\.openai\.com/);
    expect(options.config).not.toHaveProperty('features.goals', true);
    expect(mocks.startThread).toHaveBeenCalledWith(expect.objectContaining({ modelReasoningEffort: 'high' }));
    expect(mocks.runStreamed).toHaveBeenCalledTimes(1);
    expect(activity.some(event => event.type === 'goal')).toBe(false);
  });

  it('streams changed item snapshots, resets replacements and keeps commentary outside the prose', async () => {
    const deltas: string[] = [];
    const reset = vi.fn();
    const activity: BackendActivity[] = [];
    respond([...started,
      { type: 'item.completed', item: { type: 'agent_message', id: 'comment', text: 'Preparing the scene.', phase: 'commentary' } },
      { type: 'item.updated', item: { type: 'agent_message', id: 'draft', text: 'First', phase: 'partial_answer' } },
      { type: 'item.updated', item: { type: 'agent_message', id: 'draft', text: 'First part', phase: 'partial_answer' } },
      { type: 'item.updated', item: { type: 'agent_message', id: 'draft', text: 'First part', phase: 'partial_answer' } },
      { type: 'item.updated', item: { type: 'agent_message', id: 'draft', text: 'Replacement.', phase: 'partial_answer' } },
      answer('Final scene.'), completed,
    ]);
    const result = await runCodexExec({ ...request, onText: text => deltas.push(text), onTextReset: reset, onActivity: e => activity.push(e) }, '/fixture/work', {});
    expect(deltas).toEqual(['First', ' part', 'Replacement.', 'Final scene.']);
    expect(reset).toHaveBeenCalledTimes(2);
    expect(result.text).toBe('Final scene.');
    expect(activity.filter(event => event.type === 'text').map(event => event.text)).toEqual(['First', 'First part', 'Replacement.', 'Final scene.']);
    expect(activity).toContainEqual(expect.objectContaining({ type: 'status', status: 'commentary', message: 'Preparing the scene.' }));
  });

  it('leaves reasoning usage unknown when the CLI omits that optional runtime counter', async () => {
    const activity: BackendActivity[] = [];
    const missing = { ...usage };
    delete (missing as Partial<Usage>).reasoning_output_tokens;
    respond([...started, answer('Final scene.'), { type: 'turn.completed', usage: missing }]);
    const result = await runCodexExec({ ...request, onActivity: e => activity.push(e) }, '/fixture/work', {});
    expect(result).not.toHaveProperty('reasoningOutputTokens');
    expect(activity.find(event => event.type === 'usage')).not.toHaveProperty('reasoningOutputTokens');
    expect(result).toMatchObject({ inputTokens: 700, cacheReadTokens: 300, outputTokens: 100 });
  });

  it('shows only the SDK public summary and ignores unknown raw reasoning events', async () => {
    const activity: BackendActivity[] = [];
    respond([...started,
      { type: 'item.updated', item: { type: 'reasoning', id: 'summary', text: 'Checking the scene transition.' } },
      { type: 'item.completed', item: { type: 'reasoning', id: 'summary', text: 'Checking the scene transition.' } },
      { type: 'item.completed', item: { type: 'raw_reasoning', id: 'private', text: 'Do not expose this raw payload.' } } as unknown as ThreadEvent,
      answer('Final scene.'), completed,
    ]);
    await runCodexExec({ ...request, onActivity: e => activity.push(e) }, '/fixture/work', {});
    expect(activity.filter(event => event.type === 'summary')).toEqual([expect.objectContaining({ text: 'Checking the scene transition.', append: false })]);
    expect(JSON.stringify(activity)).not.toContain('raw payload');
  });

  it('records a native reconnect diagnostic while allowing its eventual successful answer', async () => {
    const activity: BackendActivity[] = [];
    respond([...started, { type: 'error', message: 'Reconnecting... 1/5' }, answer('Recovered scene.'), completed]);
    await expect(runCodexExec({ ...request, onActivity: e => activity.push(e) }, '/fixture/work', {})).resolves.toMatchObject({ text: 'Recovered scene.' });
    expect(activity).toContainEqual(expect.objectContaining({ type: 'status', status: 'retrying', message: 'Reconnecting... 1/5' }));
    expect(mocks.runStreamed).toHaveBeenCalledTimes(1);
  });

  it('rejects a failed turn and keeps its provider error visible', async () => {
    const activity: BackendActivity[] = [];
    respond([...started, { type: 'turn.failed', error: { message: 'The provider could not finish this request.' } }]);
    await expect(runCodexExec({ ...request, onActivity: e => activity.push(e) }, '/fixture/work', {})).rejects.toThrow('could not finish');
    expect(activity).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', message: 'The provider could not finish this request.' }));
  });

  it('passes cancellation to the SDK and closes the stream without retrying', async () => {
    const controller = new AbortController();
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const closed = vi.fn();
    mocks.runStreamed.mockImplementation(async (_input: string, options: TurnOptions) => ({
      events: (async function* () {
        try {
          yield started[0];
          entered();
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(new DOMException('Author cancelled.', 'AbortError'));
            options.signal!.addEventListener('abort', abort, { once: true });
            if (options.signal!.aborted) abort();
          });
        } finally { closed(); }
      })(),
    }));
    const running = runCodexExec({ ...request, signal: controller.signal }, '/fixture/work', {});
    const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await waiting;
    controller.abort();
    await rejected;
    expect(closed).toHaveBeenCalledTimes(1);
    expect(mocks.runStreamed).toHaveBeenCalledTimes(1);
  });

  it('does not present an interrupted stream as a completed manuscript', async () => {
    respond([...started, answer('An unfinished candidate.')]);
    await expect(runCodexExec(request, '/fixture/work', {})).rejects.toThrow('до окончания ответа');
  });
});
