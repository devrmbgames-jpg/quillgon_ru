import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from '../lib/types';

const state = vi.hoisted(() => ({ jobs: [] as Job[], listeners: new Set<(type: string, data: unknown) => void>() }));
vi.mock('../lib/app', () => ({ useApp: () => ({ jobs: state.jobs, openDir: '/public-fixture' }) }));
vi.mock('../lib/api', () => ({
  get: vi.fn(async () => state.jobs), cancelJob: vi.fn(async () => ({ ok: true })), stopJob: vi.fn(),
  getEventConnectionState: () => 'connected', subscribeEventConnection: () => () => {},
  subscribe: (listener: (type: string, data: unknown) => void) => {
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  },
}));

import { get } from '../lib/api';
import { JobConsoleLauncher } from './job-console';

const now = Date.UTC(2026, 11, 24, 12);
const running = (): Job => ({
  id: 'public-job', name: 'write', state: 'running', stage: 'write', detail: 'Пишем сцену',
  started: now - 20 * 60_000, cancellable: true,
  activity: {
    events: [{ id: 1, at: now - 20_000, type: 'usage', message: 'Повторный служебный отчёт' }],
    lastEventAt: now - 20_000, heartbeatAt: now,
    request: { id: 'current-request', agent: 'writer', provider: 'codex', model: 'test-model', started: now - 20 * 60_000 },
    output: { text: 'Текст предыдущего запроса', requestId: 'old-request', format: 'text', updatedAt: now - 25 * 60_000 },
    operation: { status: 'waiting', message: 'Ожидание следующего хода Codex', since: now - 5 * 60_000, at: now - 5 * 60_000 },
    usage: { inputTokens: 44130, outputTokens: 54, cachedInputTokens: 21706, reasoningOutputTokens: 0, at: now - 5 * 60_000, requestId: 'current-request' },
    goal: { status: 'active', tokenBudget: 100000, tokensUsed: 22478 },
  },
});
const emit = (type: string, data: unknown) => act(() => { for (const listener of state.listeners) listener(type, data); });
const open = async () => {
  render(<JobConsoleLauncher />);
  fireEvent.click(screen.getByRole('button', { name: 'Ход работы ИИ', exact: true }));
  await waitFor(() => expect(get).toHaveBeenCalledWith('/jobs?recent=1'));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  state.listeners.clear();
  state.jobs = [running()];
  vi.mocked(get).mockResolvedValue(state.jobs);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('job console diagnostics', () => {
  it('keeps missing result text visible despite fresh service events and old output from another request', async () => {
    await open();
    expect(screen.getByText(/Текст результата ещё не получен/).textContent).toContain('20 мин 00 с');
    expect(screen.getByText('Новый текст или сводка').parentElement?.textContent).toContain('Пока нет');
    expect(screen.getByText(/Нового текста или публичной сводки нет/).textContent).toContain('20 мин 00 с');
    expect(screen.getByText('Ожидание следующего хода Codex')).toBeTruthy();
    expect(screen.getByText(/Последнее изменение счётчиков/).textContent).toContain('5 мин 00 с');
    expect(screen.getByText('Goal: Цель активна')).toBeTruthy();
    const updated = running();
    updated.activity!.lastEventAt = now;
    emit('job', updated);
    expect(screen.getByText(/Текст результата ещё не получен/).textContent).toContain('20 мин 00 с');
    updated.activity = { ...updated.activity!, lastContentAt: now, output: { text: 'Новый текст сцены', requestId: 'current-request', format: 'text', updatedAt: now } };
    emit('job', { ...updated });
    expect(screen.queryByText(/Текст результата ещё не получен/)).toBeNull();
    expect(screen.getByText('Новый текст сцены')).toBeTruthy();
    expect(screen.getByText('Новый текст или сводка').parentElement?.textContent).toContain('0 с назад');
  });

  it('requires an actual responsive probe instead of treating a legacy heartbeat as a Codex reply', async () => {
    await open();
    expect(screen.getByText('Сервер подключён')).toBeTruthy();
    expect(screen.getByText('Ответ на проверку Codex ещё не получен')).toBeTruthy();
    const updated = running();
    updated.activity!.connection = { status: 'responsive', at: now };
    emit('job', updated);
    expect(screen.getByText('Codex ответил на проверку: 0 с назад')).toBeTruthy();
    updated.activity = { ...updated.activity!, connection: { status: 'unresponsive', at: now, message: 'Нет ответа на проверку' } };
    emit('job', { ...updated });
    expect(screen.getByText(/Codex пока не ответил на проверку/)).toBeTruthy();
    expect(screen.queryByText('Codex ответил на проверку: 0 с назад')).toBeNull();
    expect(screen.getByText(/Текст результата ещё не получен/)).toBeTruthy();
  });

  it('accepts a restored terminal job with older timestamps and rejects a later stale running snapshot', async () => {
    await open();
    const restored = running();
    restored.state = 'stopped';
    restored.cancellable = false;
    restored.finished = now - 10 * 60_000;
    restored.activity = { events: [], lastEventAt: restored.finished, heartbeatAt: restored.finished };
    vi.mocked(get).mockResolvedValue([restored]);
    emit('reconnected', {});
    await waitFor(() => expect(screen.getByText('Остановлено', { exact: true })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Отменить сейчас', exact: true })).toBeNull();
    emit('job', running());
    expect(screen.getByText('Остановлено', { exact: true })).toBeTruthy();
  });
});
