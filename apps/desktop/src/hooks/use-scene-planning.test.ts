import { Book } from '@quillgon/core';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  project: { book: { kind: 'novel', stage: 'structure' }, structure: { acts: [{ chapters: [{ id: 'ch01' }] }] } },
  post: vi.fn(),
  refresh: vi.fn(),
  go: vi.fn(),
  fail: vi.fn(),
}));
vi.mock('../lib/api', () => ({ post: mocks.post }));
vi.mock('../lib/app', () => ({ useApp: () => mocks }));

import { canResumeScenePlanning, useScenePlanning } from './use-scene-planning';

describe('resume scene planning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.project.book.stage = 'structure';
    mocks.post.mockResolvedValue({ stage: 'cards' });
    mocks.refresh.mockResolvedValue(undefined);
    mocks.fail.mockReturnValue(vi.fn());
  });
  it('persists the stage before refreshing and navigating', async () => {
    const { result } = renderHook(() => useScenePlanning());
    await act(() => result.current.openScenePlans());
    expect(mocks.post).toHaveBeenCalledWith('/pipeline/finish-structure');
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(mocks.go).toHaveBeenCalledWith('build', 'cards');
    expect(mocks.post.mock.invocationCallOrder[0]).toBeLessThan(mocks.refresh.mock.invocationCallOrder[0]);
    expect(mocks.refresh.mock.invocationCallOrder[0]).toBeLessThan(mocks.go.mock.invocationCallOrder[0]);
  });
  it('does not navigate on a failed transition', async () => {
    mocks.post.mockRejectedValueOnce(new Error('failed'));
    const { result } = renderHook(() => useScenePlanning());
    await act(() => result.current.openScenePlans());
    expect(mocks.go).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.fail).toHaveBeenCalled();
    expect(result.current.continuing).toBe(false);
  });
  it('opens already completed gates without writing or rolling the stage back', async () => {
    mocks.project.book.stage = 'prose';
    const { result } = renderHook(() => useScenePlanning());
    await act(() => result.current.openScenePlans());
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.go).toHaveBeenCalledWith('build', 'cards');
  });
  it('requires an actual saved chapter', () => {
    expect(canResumeScenePlanning({ book: Book.parse({ title: 'Test', kind: 'novel', stage: 'structure' }), structure: { acts: [] } })).toBe(false);
  });
});

