import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectEditor, projectEditFocus, type ProjectEditPreviewView } from './project-editor';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), runJob: vi.fn(), toast: vi.fn(), refresh: vi.fn(), markSaved: vi.fn(), go: vi.fn() }));
vi.mock('../lib/api', () => ({ get: mocks.get, post: mocks.post, runJob: mocks.runJob }));
vi.mock('../lib/jobs', () => ({ useResumable: () => undefined }));
vi.mock('../lib/unsaved', () => ({ useUnsavedChanges: () => undefined }));
vi.mock('../lib/app', () => ({
  errorMessage: (e: Error) => e.message,
  useApp: () => ({
    ...mocks,
    project: {
      dir: '/test-book', book: { kind: 'novel' },
      structure: { acts: [{ chapters: [{ id: 'ch-1', title: 'Встреча', scenes: ['s01'] }] }] },
      scenes: [{ id: 's01', card: { title: 'Прибытие' } }],
      characters: [], facts: [], threads: [], plotPoints: [], locations: [],
    },
  }),
}));

const proposal = (extra: Partial<ProjectEditPreviewView> = {}): ProjectEditPreviewView => ({
  id: 'preview-1', source: 'source', instruction: 'Обнови описание главы', focus: { kind: 'chapter', id: 'ch-1' },
  created_at: '2026-12-24T00:00:00Z', summary: 'Описание соответствует текущим сценам.', questions: [], warnings: [],
  changes: [{ target: { kind: 'chapter', id: 'ch-1' }, label: 'Встреча', before: 'Старое описание', after: 'Новое описание' }],
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(null);
  mocks.refresh.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('project assistant', () => {
  it('prepares scoped changes, shows a concrete review, and applies only its saved id', async () => {
    mocks.runJob.mockResolvedValueOnce(proposal()).mockResolvedValueOnce({ changes: 1, scenes: [], warnings: [], commit: 'abc' });
    render(<ProjectEditor focus="chapter:ch-1" />);
    fireEvent.change(screen.getByLabelText('Ваше поручение'), { target: { value: 'Обнови описание главы' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Подготовить изменения' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить изменения' }));
    await screen.findByText('Новое описание');
    expect(mocks.runJob).toHaveBeenCalledWith('/project-edit/propose', { instruction: 'Обнови описание главы', focus: { kind: 'chapter', id: 'ch-1' } });
    expect(mocks.runJob).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Применить изменения' }));
    await waitFor(() => expect(mocks.runJob).toHaveBeenLastCalledWith('/project-edit/apply', { id: 'preview-1' }));
    await waitFor(() => expect(mocks.markSaved).toHaveBeenCalledOnce());
    expect(screen.queryByText('Новое описание')).toBeNull();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('restores a pending review after reopening and blocks a stale result', async () => {
    mocks.get.mockResolvedValue(proposal({ stale: true }));
    render(<ProjectEditor />);
    await screen.findByText('Проект изменился после подготовки');
    expect((screen.getByLabelText('Ваше поручение') as HTMLTextAreaElement).value).toBe('Обнови описание главы');
    expect((screen.getByLabelText('Что изменить') as HTMLSelectElement).value).toBe('chapter:ch-1');
    expect((screen.getByRole('button', { name: 'Применить изменения' }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.runJob).not.toHaveBeenCalled();
  });

  it('keeps the review and request if saving fails', async () => {
    mocks.get.mockResolvedValue(proposal());
    mocks.runJob.mockRejectedValue(new Error('Проект изменился. Подготовьте новый вариант.'));
    render(<ProjectEditor />);
    fireEvent.click(await screen.findByRole('button', { name: 'Применить изменения' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', message: 'Изменения не сохранены' })));
    expect(screen.getByText('Новое описание')).toBeTruthy();
    expect((screen.getByLabelText('Ваше поручение') as HTMLTextAreaElement).value).toBe('Обнови описание главы');
    expect(mocks.markSaved).not.toHaveBeenCalled();
  });

  it('rejects unknown focus kinds instead of turning them into a project target', () => {
    expect(projectEditFocus('prose:s005')).toEqual({ kind: 'prose', id: 's005' });
    expect(projectEditFocus('file:../../book.yaml')).toBeUndefined();
    expect(projectEditFocus('chapter:')).toBeUndefined();
    expect(projectEditFocus('unknown')).toBeUndefined();
  });
});
