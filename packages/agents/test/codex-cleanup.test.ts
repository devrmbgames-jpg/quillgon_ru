import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawRequest } from '../src/adapter/types.js';

const mocks = vi.hoisted(() => ({
  mkdtemp: vi.fn(),
  rm: vi.fn(),
  run: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  default: { mkdtemp: mocks.mkdtemp, rm: mocks.rm },
}));
vi.mock('@openai/codex-sdk', () => ({
  Codex: class {
    startThread() { return { run: mocks.run }; }
  },
}));

import { CodexBackend } from '../src/adapter/codex.js';

const directory = path.join(os.tmpdir(), 'quillgon-codex-test');
const request: RawRequest = {
  config: { provider: 'codex', model: 'test-model' },
  system: 'Write a scene.',
  messages: [],
  schemaName: 'test',
  maxTokens: 100,
};
const expected = {
  text: 'Completed scene',
  inputTokens: 75,
  cacheReadTokens: 25,
  outputTokens: 10,
  model: 'test-model',
};

describe('Codex temporary directory cleanup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.mkdtemp.mockResolvedValue(directory);
    mocks.run.mockResolvedValue({
      finalResponse: expected.text,
      usage: { input_tokens: 100, cached_input_tokens: 25, output_tokens: 10 },
    });
    mocks.rm.mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('uses bounded filesystem retries and returns the model response', async () => {
    await expect(new CodexBackend().call(request)).resolves.toEqual(expected);
    expect(mocks.rm).toHaveBeenCalledWith(directory, {
      recursive: true, force: true, maxRetries: 5, retryDelay: 200,
    });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each(['EBUSY', 'EPERM'])('preserves the answer if cleanup still fails with %s', async (code) => {
    mocks.rm.mockRejectedValueOnce(Object.assign(new Error('directory locked'), { code }));
    await expect(new CodexBackend().call(request)).resolves.toEqual(expected);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(expect.any(String), directory, expect.objectContaining({ code }));
  });

  it('preserves the original model error when cleanup fails as well', async () => {
    mocks.run.mockRejectedValueOnce(new Error('original model failure'));
    mocks.rm.mockRejectedValueOnce(Object.assign(new Error('directory locked'), { code: 'EBUSY' }));
    await expect(new CodexBackend().call(request)).rejects.toMatchObject({
      name: 'BackendError',
      message: expect.stringContaining('original model failure'),
    });
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalled();
  });
});
