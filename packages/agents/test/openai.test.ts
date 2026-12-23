import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Book, CODEX_MODELS } from '@quillgon/core';
import { CodexBackend, idleLimitMs, ModelAdapter, OpenAIBackend, OutputLimitError, RefusalError, type RawRequest, type UsageRecord } from '../src/index.js';

const mocks = vi.hoisted(() => ({ create: vi.fn(), openai: vi.fn(), runCodex: vi.fn(), runGoal: vi.fn() }));
vi.mock('openai', () => ({ default: class { responses = { create: mocks.create }; constructor(options: unknown) { mocks.openai(options); } } }));
vi.mock('../src/adapter/codex-exec.js', () => ({ runCodexExec: mocks.runCodex }));
vi.mock('../src/adapter/codex-app-server.js', () => ({ runCodexAppServer: mocks.runGoal }));

const request: RawRequest = { config: { provider: 'openai', model: 'gpt-6.1-sol', effort: 'high' }, system: 'Return JSON', messages: [{ role: 'user', content: 'Story context' }], schemaName: 'writer.draft', jsonSchema: { type: 'object', properties: { prose: { type: 'string' } } }, maxTokens: 32000 };
const completed = { status: 'completed', model: 'gpt-6.1-sol', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"prose":"A story"}' }] }], usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 200 }, output_tokens: 50 } };
function respond(response = completed, type = 'response.completed') {
  mocks.create.mockImplementation(async function* () { yield { type, response }; });
}
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe('OpenAI Responses', () => {
  it('uses native structured output, effort, no storage, and separates cached tokens', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    respond();
    const signal = new AbortController().signal;
    const result = await new OpenAIBackend().call({ ...request, signal });
    expect(mocks.openai).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'test-key' }));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ instructions: 'Return JSON', input: request.messages, max_output_tokens: 32000, reasoning: { effort: 'high' }, store: false, stream: true, text: { format: expect.objectContaining({ name: 'writer_draft', strict: true, schema: expect.objectContaining({ additionalProperties: false, required: ['prose'] }) }) } }), { signal });
    expect(result).toMatchObject({ text: '{"prose":"A story"}', inputTokens: 800, cacheReadTokens: 200, outputTokens: 50 });
  });
  it('reserves retries in the adapter without changing SDK behaviour outside an edit', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    respond();
    const client = new OpenAIBackend();
    await client.call(request);
    await client.call({ ...request, metered: true });
    await client.call(request);
    expect(mocks.openai).toHaveBeenCalledTimes(2);
    expect(mocks.openai.mock.calls[0][0].maxRetries).toBeUndefined();
    expect(mocks.openai.mock.calls[1][0].maxRetries).toBe(0);
  });
  it('fails before requesting when no key is configured', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    await expect(new OpenAIBackend().call(request)).rejects.toThrow('No OpenAI API key yet');
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each([
    ['credit_balance_exhausted', 'no credits remaining'],
    ['insufficient_quota', 'insufficient API quota'],
    ['insufficient_permissions', 'Responses write permissions'],
    ['invalid_api_key', 'did not accept'],
  ])('separates %s from rate limits without logging a credential', async (code, detail) => {
    vi.stubEnv('OPENAI_API_KEY', 'private-value');
    const failure = { code, message: 'private-value' };
    for (const phase of ['initial', 'iterator', 'event', 'final']) {
      if (phase === 'initial') mocks.create.mockRejectedValueOnce({ status: 429, error: failure });
      else mocks.create.mockImplementationOnce(async function* () {
        if (phase === 'iterator') throw failure;
        if (phase === 'event') yield { type: 'error', ...failure };
        else yield { type: 'response.failed', response: { ...completed, status: 'failed', error: failure } };
      });
      const err = await new OpenAIBackend().call(request).catch((e) => e);
      expect(err).toMatchObject({ transient: false, message: expect.stringContaining(detail) });
      expect(err.message).not.toContain('private-value');
    }
  });
  it('keeps arbitrary-key records in prompt-validated JSON mode', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key'); respond();
    await new OpenAIBackend().call({ ...request, jsonSchema: z.toJSONSchema(z.object({ feels: z.record(z.string(), z.string()) })) });
    expect(mocks.create.mock.calls[0][0].text.format).toEqual({ type: 'json_object' });
  });
  it('rejects incomplete output instead of presenting truncated prose', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    respond({ ...completed, status: 'incomplete' }, 'response.incomplete');
    await expect(new OpenAIBackend().call(request)).rejects.toThrow('incomplete');
  });
  it('tells reasoning that used the whole output limit apart from a long answer', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    respond({ ...completed, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] } as any, 'response.incomplete');
    const err = await new OpenAIBackend().call(request).catch((e) => e);
    expect(err).toBeInstanceOf(OutputLimitError);
    expect(err).toMatchObject({ visible: false, usage: { inputTokens: 800, cacheReadTokens: 200, outputTokens: 50 } });
  });
  it('aborts and retries a stream that goes silent', async () => {
    vi.useFakeTimers();
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    const controller = new AbortController();
    mocks.create.mockImplementation(async () => {
      const gen = (async function* () {
        yield { type: 'response.created' };
        await new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      })();
      return Object.assign(gen, { controller });
    });
    const call = new OpenAIBackend().call(request).catch((e) => e);
    await vi.advanceTimersByTimeAsync(idleLimitMs(request.maxTokens) + 1);
    const err = await call;
    vi.useRealTimers();
    expect(err).toMatchObject({ transient: true, message: expect.stringContaining('stalled') });
  });
  it('propagates a refusal without schema retries', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    mocks.create.mockImplementation(async function* () { yield { type: 'response.completed', response: { ...completed, output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Declined' }] }] } }; });
    await expect(new OpenAIBackend().call(request)).rejects.toBeInstanceOf(RefusalError);
  });
});

describe('Codex subscription', () => {
  it('removes API credentials and gives the SDK adapter an empty isolated directory', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'must-not-be-used'); vi.stubEnv('CODEX_API_KEY', 'must-not-be-used');
    vi.stubEnv('GITHUB_TOKEN', 'must-not-be-used');
    mocks.runCodex.mockImplementation(async (_request, directory) => {
      expect(fs.readdirSync(directory)).toEqual([]);
      return { text: '{"prose":"Codex story"}', inputTokens: 700, cacheReadTokens: 300, outputTokens: 100, model: 'codex-account-default' };
    });
    const result = await new CodexBackend().call({ ...request, config: CODEX_MODELS.frontier });
    const [forwarded, directory, env] = mocks.runCodex.mock.calls[0];
    expect(env.OPENAI_API_KEY).toBeUndefined(); expect(env.CODEX_API_KEY).toBeUndefined(); expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(forwarded.config).toEqual(CODEX_MODELS.frontier);
    expect(fs.existsSync(directory)).toBe(false);
    expect(result).toMatchObject({ inputTokens: 700, cacheReadTokens: 300, outputTokens: 100, model: 'codex-account-default' });
    expect(mocks.runGoal).not.toHaveBeenCalled();
  });
  it('reports auth/limit failures and cleans up without falling back to the API', async () => {
    mocks.runCodex.mockRejectedValue(new Error('usage limit reached'));
    await expect(new CodexBackend().call(request)).rejects.toThrow('will not fall back to API billing');
    expect(fs.existsSync(mocks.runCodex.mock.calls[0][1])).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('logs subscription tokens without inventing an API charge even with stale prices', async () => {
    const usage: UsageRecord[] = [];
    const book = Book.parse({ title: 'T', models: { frontier: { provider: 'codex', model: '', price_in: 99, price_out: 99 } } });
    const adapter = new ModelAdapter({ codex: { provider: 'codex', call: async () => ({ text: '{"prose":"Story"}', inputTokens: 1000, outputTokens: 200, model: 'codex-account-default' }) } }, () => book, (u) => usage.push(u));
    await adapter.complete({ agent: 'writer', tier: 'frontier', system: 'S', messages: [], schema: z.object({ prose: z.string() }), schemaName: 'writer' });
    expect(usage[0]).toMatchObject({ provider: 'codex', cost_usd: 0, input_tokens: 1000, output_tokens: 200 });
  });
});
