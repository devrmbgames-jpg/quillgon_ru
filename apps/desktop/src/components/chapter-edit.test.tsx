import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ refresh: vi.fn(async () => undefined), markSaved: vi.fn(), toast: vi.fn() }));
vi.mock('../lib/app', () => ({ useApp: () => app }));
vi.mock('../lib/api', () => ({ put: vi.fn(async () => ({})), stopJob: vi.fn() }));

import { put } from '../lib/api';
import { unsavedChanges } from '../lib/unsaved';
import { DialogsProvider } from './confirm';
import { ChapterEditButton } from './chapter-edit';

const chapter = { id: 'ch01', title: 'Прибытие', summary: 'Дан приходит в город.' };
const mount = (value = chapter) => render(<DialogsProvider><ChapterEditButton chapter={value} /></DialogsProvider>);
const open = () => fireEvent.click(screen.getByRole('button', { name: /Редактировать описание главы/ }));
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Сохранить главу' }));

beforeEach(() => { vi.clearAllMocks(); vi.mocked(put).mockResolvedValue({}); });
afterEach(cleanup);

describe('chapter editing', () => {
  it('saves title and a cleared description with the original heading as the conflict guard', async () => {
    mount(); open();
    expect(screen.getByRole('dialog', { name: 'Редактировать главу' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Название главы'), { target: { value: '  Возвращение  ' } });
    fireEvent.change(screen.getByLabelText('Описание главы'), { target: { value: '' } });
    expect(unsavedChanges()).toContain('название и описание главы');
    save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(put).toHaveBeenCalledWith('/chapters/ch01', {
      title: 'Возвращение', summary: '', expected: { title: chapter.title, summary: chapter.summary },
    });
    expect(app.markSaved).toHaveBeenCalledOnce();
    expect(app.refresh).toHaveBeenCalledOnce();
    await waitFor(() => expect(unsavedChanges()).toEqual([]));
  });

  it('keeps unsaved text and the original revision after a background refresh or failed save', async () => {
    const view = mount(); open();
    fireEvent.change(screen.getByLabelText('Описание главы'), { target: { value: 'Мой новый абзац.' } });
    view.rerender(<DialogsProvider><ChapterEditButton chapter={{ ...chapter, summary: 'Изменено другим редактором.' }} /></DialogsProvider>);
    vi.mocked(put).mockRejectedValueOnce(new Error('Описание уже изменено.'));
    save();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Описание уже изменено.'));
    expect((screen.getByLabelText('Описание главы') as HTMLTextAreaElement).value).toBe('Мой новый абзац.');
    expect(put).toHaveBeenCalledWith('/chapters/ch01', {
      title: chapter.title, summary: 'Мой новый абзац.', expected: { title: chapter.title, summary: chapter.summary },
    });
    expect(app.markSaved).not.toHaveBeenCalled();
    expect(unsavedChanges()).toContain('название и описание главы');
  });

  it('protects unsaved changes on close and permits continuing the edit', async () => {
    mount(); open();
    fireEvent.change(screen.getByLabelText('Описание главы'), { target: { value: 'Новый замысел главы.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(screen.getByRole('dialog', { name: 'Отклонить правки главы?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить редактирование' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Отклонить правки главы?' })).toBeNull());
    expect((screen.getByLabelText('Описание главы') as HTMLTextAreaElement).value).toBe('Новый замысел главы.');
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отклонить правки' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(put).not.toHaveBeenCalled();
  });

  it('disables save for a blank title and for an untouched chapter', () => {
    mount(); open();
    expect((screen.getByRole('button', { name: 'Сохранить главу' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Название главы'), { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: 'Сохранить главу' }) as HTMLButtonElement).disabled).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });
});
