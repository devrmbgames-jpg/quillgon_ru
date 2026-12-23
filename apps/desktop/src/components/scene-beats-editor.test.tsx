import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SceneBeatsEditor } from './scene-beats-editor';

afterEach(cleanup);

function Editor({ initial = ['Начало', 'Середина', 'Конец'], disabled = false, change = () => undefined }: { initial?: string[]; disabled?: boolean; change?: (items: string[]) => void }) {
  const [items, setItems] = useState(initial);
  return <>
    <SceneBeatsEditor items={items} onChange={next => { change(next); setItems([...next]); }} disabled={disabled} />
    <button onClick={() => setItems([...initial])}>Отменить правки</button>
  </>;
}
const inputs = () => screen.queryAllByRole('textbox') as HTMLTextAreaElement[];
const values = () => inputs().map(input => input.value);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('SceneBeatsEditor', () => {
  it('inserts in the middle, before the first and after the last, focusing the new step', () => {
    const change = vi.fn();
    render(<Editor change={change} />);
    click('Вставить шаг после 1');
    expect(values()).toEqual(['Начало', '', 'Середина', 'Конец']);
    expect(document.activeElement).toBe(inputs()[1]);
    fireEvent.change(inputs()[1], { target: { value: 'Новый поворот' } });
    expect(change).toHaveBeenLastCalledWith(['Начало', 'Новый поворот', 'Середина', 'Конец']);
    click('Вставить шаг в начало');
    expect(document.activeElement).toBe(inputs()[0]);
    expect(values()).toEqual(['', 'Начало', 'Новый поворот', 'Середина', 'Конец']);
    click('Вставить шаг после 5');
    expect(document.activeElement).toBe(inputs()[5]);
    expect(values()).toEqual(['', 'Начало', 'Новый поворот', 'Середина', 'Конец', '']);
  });

  it('moves an edited step both ways without replacing its DOM field or its current text', () => {
    render(<Editor />);
    const second = inputs()[1];
    fireEvent.change(second, { target: { value: 'Середина с новой деталью' } });
    second.setSelectionRange(4, 9);
    click('Переместить шаг 2 вверх');
    expect(values()).toEqual(['Середина с новой деталью', 'Начало', 'Конец']);
    expect(inputs()[0]).toBe(second);
    expect(document.activeElement).toBe(second);
    expect([second.selectionStart, second.selectionEnd]).toEqual([4, 9]);
    click('Переместить шаг 1 вниз');
    expect(inputs()[1]).toBe(second);
    expect(values()).toEqual(['Начало', 'Середина с новой деталью', 'Конец']);
    expect((screen.getByRole('button', { name: 'Переместить шаг 1 вверх' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Переместить шаг 3 вниз' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps duplicate and empty steps distinct while moving by keyboard', () => {
    render(<Editor initial={['Повтор', '', 'Повтор', '']} />);
    const [first, empty, second, last] = inputs();
    second.focus();
    second.setSelectionRange(1, 4, 'backward');
    fireEvent.keyDown(second, { key: 'ArrowUp', altKey: true });
    expect(inputs()).toEqual([first, second, empty, last]);
    expect(document.activeElement).toBe(second);
    expect([second.selectionStart, second.selectionEnd, second.selectionDirection]).toEqual([1, 4, 'backward']);
    fireEvent.keyDown(second, { key: 'ArrowDown', altKey: true });
    expect(inputs()).toEqual([first, empty, second, last]);
    fireEvent.change(second, { target: { value: 'Другой повтор' } });
    expect(values()).toEqual(['Повтор', '', 'Другой повтор', '']);
  });

  it('inserts on Enter but lets Shift+Enter and IME composition retain normal text input', () => {
    render(<Editor />);
    const field = inputs()[1];
    field.focus();
    expect(fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(values()).toHaveLength(3);
    fireEvent.change(field, { target: { value: 'Строка один\nСтрока два' } });
    expect(fireEvent.keyDown(field, { key: 'Enter', isComposing: true })).toBe(true);
    expect(values()).toHaveLength(3);
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
    expect(values()).toEqual(['Начало', 'Строка один\nСтрока два', '', 'Конец']);
    expect(document.activeElement).toBe(inputs()[2]);
  });

  it('removes steps with a useful next focus and permits rebuilding an empty list', () => {
    render(<Editor initial={['Первый', '', 'Последний']} />);
    inputs()[1].focus();
    fireEvent.keyDown(inputs()[1], { key: 'Backspace' });
    expect(values()).toEqual(['Первый', 'Последний']);
    expect(document.activeElement).toBe(inputs()[1]);
    click('Удалить шаг 2');
    expect(document.activeElement).toBe(inputs()[0]);
    click('Удалить шаг 1');
    expect(values()).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Добавить шаг' }));
    click('Добавить шаг');
    expect(values()).toEqual(['']);
    expect(document.activeElement).toBe(inputs()[0]);
  });

  it('accepts an external cancellation after local insertion, edits and reordering', () => {
    render(<Editor />);
    click('Вставить шаг после 1');
    fireEvent.change(inputs()[1], { target: { value: 'Отменяемый шаг' } });
    click('Переместить шаг 4 вверх');
    click('Отменить правки');
    expect(values()).toEqual(['Начало', 'Середина', 'Конец']);
    fireEvent.change(inputs()[1], { target: { value: 'Правка после отмены' } });
    click('Переместить шаг 2 вниз');
    expect(values()).toEqual(['Начало', 'Конец', 'Правка после отмены']);
  });

  it('blocks editing, insertion, deletion and keyboard moves while disabled', () => {
    const change = vi.fn();
    render(<Editor disabled change={change} />);
    for (const input of inputs()) expect(input.disabled).toBe(true);
    for (const button of screen.getAllByRole('button').filter(button => button.textContent !== 'Отменить правки')) expect((button as HTMLButtonElement).disabled).toBe(true);
    click('Вставить шаг после 1');
    click('Удалить шаг 1');
    fireEvent.keyDown(inputs()[1], { key: 'ArrowUp', altKey: true });
    fireEvent.keyDown(inputs()[1], { key: 'Enter' });
    expect(change).not.toHaveBeenCalled();
    expect(values()).toEqual(['Начало', 'Середина', 'Конец']);
  });
});
