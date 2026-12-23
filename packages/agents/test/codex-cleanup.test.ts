import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawRequest } from '../src/adapter/types.js';

const mocks = vi.hoisted(() => ({
  mkdtemp: vi.fn(),
  rm: vi.fn(),
  run: vi.fn(),
  runGoal: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  default: { mkdtemp: mocks.mkdtemp, rm: mocks.rm },
}));
vi.mock('../src/adapter/codex-exec.js', () => ({ runCodexExec: mocks.run }));
vi.mock('../src/adapter/codex-app-server.js', () => ({ runCodexAppServer: mocks.runGoal }));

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
    mocks.run.mockResolvedValue(expected);
    mocks.runGoal.mockResolvedValue(expected);
    mocks.rm.mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('uses bounded filesystem retries and returns the model response', async () => {
    await expect(new CodexBackend().call(request)).resolves.toEqual(expected);
    expect(mocks.rm).toHaveBeenCalledWith(directory, {
      recursive: true, force: true, maxRetries: 5, retryDelay: 200,
    });
    expect(console.warn).not.toHaveBeenCalled();
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.runGoal).not.toHaveBeenCalled();
  });

  it('uses the app-server only for an explicitly requested Goal', async () => {
    const goal = { objective: 'Finish the fixture scene.', tokenBudget: 64000 };
    await expect(new CodexBackend().call({ ...request, goal })).resolves.toEqual(expected);
    expect(mocks.runGoal).toHaveBeenCalledWith(expect.objectContaining({ goal }), directory, expect.any(Object));
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(['EBUSY', 'EPERM'])('preserves the answer if cleanup still fails with %s', async (code) => {
    mocks.rm.mockRejectedValueOnce(Object.assign(new Error('directory locked'), { code }));
    await expect(new CodexBackend().call(request)).resolves.toEqual(expected);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(expect.any(String), directory, expect.objectContaining({ code }));
  });

  it('explains catalog rejection without changing the model or provider', async () => {
    mocks.run.mockRejectedValueOnce(new Error('{"error":{"code":"model_not_found","subreason":"model_not_in_accessible_catalog"}}'));
    await expect(new CodexBackend().call({ ...request, config: { ...request.config, model: 'gpt-6.3-astra' } })).rejects.toMatchObject({
      name: 'BackendError',
      transient: false,
      message: expect.stringContaining('CLI 0.177.1 или новее'),
    });
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.rm).toHaveBeenCalledTimes(1);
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
