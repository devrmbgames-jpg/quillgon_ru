import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectChangeContent } from './project-change';

afterEach(cleanup);
const renderChange = (kind: string, before: unknown, after: unknown) => render(<ProjectChangeContent change={{
  target: { kind, id: 'example' }, before: before === undefined ? '' : JSON.stringify(before), after: after === undefined ? '' : JSON.stringify(after),
}} />);

describe('human-readable project change', () => {
  it('shows only the changed chapter description with Russian labels', () => {
    const before = { id: 'ch-1', title: 'Возвращение', summary: 'Герой уходит.', planned_scenes: 3, scenes: ['s01', 's02'] };
    renderChange('chapter', before, { ...before, summary: 'Герой остаётся.' });
    expect(screen.getByText('Описание')).toBeTruthy();
    expect(screen.getByText('Герой уходит.')).toBeTruthy();
    expect(screen.getByText('Герой остаётся.')).toBeTruthy();
    expect(screen.queryByText('Возвращение')).toBeNull();
    expect(document.body.textContent).not.toContain('planned_scenes');
    expect(document.body.textContent).not.toContain('s01');
  });

  it('keeps state changes visible and groups revision hashes in a closed disclosure', () => {
    renderChange('state', { s12: { knows: ['old-fact'], alive: true, location: 'harbour' }, prose_hash: 'old-revision' }, {
      s12: { knows: ['new-fact'], alive: false, location: 'harbour' }, prose_hash: 'new-revision',
    });
    expect(screen.getByText('s12 → Что знает')).toBeTruthy();
    expect(screen.getByText('old-fact')).toBeTruthy();
    expect(screen.getByText('new-fact')).toBeTruthy();
    expect(screen.getByText('s12 → Жив')).toBeTruthy();
    expect(screen.getByText('Да')).toBeTruthy();
    expect(screen.getByText('Нет')).toBeTruthy();
    expect(screen.queryByText('harbour')).toBeNull();
    const disclosure = screen.getByText('Служебные сведения').closest('details')!;
    expect(disclosure.hasAttribute('open')).toBe(false);
    expect(disclosure.textContent).toContain('old-revision');
    expect(disclosure.textContent).toContain('new-revision');
  });

  it('displays a new fact and explicit empty or false values instead of dropping them', () => {
    renderChange('fact', undefined, { id: 'new-fact', statement: 'Письмо сохранено.', characters: [], private_until_revealed: false });
    expect(screen.getByText('Формулировка факта')).toBeTruthy();
    expect(screen.getByText('Письмо сохранено.')).toBeTruthy();
    expect(screen.getByText('Персонажи')).toBeTruthy();
    expect(screen.getByText('Пусто')).toBeTruthy();
    expect(screen.getByText('Нет')).toBeTruthy();
    expect(screen.getAllByText('Не задано').length).toBeGreaterThan(0);
  });

  it('keeps prose in a text diff rather than interpreting it as structured data', () => {
    const { container } = render(<ProjectChangeContent change={{ target: { kind: 'prose', id: 's12' }, before: 'Он ушёл.', after: 'Он остался.' }} />);
    expect(container.querySelector('del')?.textContent).toBeTruthy();
    expect(container.querySelector('ins')?.textContent).toBeTruthy();
    const spans = [...container.querySelectorAll('.prose-diff p > *')];
    expect(spans.filter(node => node.tagName !== 'INS').map(node => node.textContent).join('')).toBe('Он ушёл.');
    expect(spans.filter(node => node.tagName !== 'DEL').map(node => node.textContent).join('')).toBe('Он остался.');
    expect(container.querySelector('.project-change-columns')).toBeNull();
  });

  it('falls back to the exact before and after text if structured data cannot be parsed', () => {
    render(<ProjectChangeContent change={{ target: { kind: 'unknown', id: 'example' }, before: 'A plain note.', after: '{Unfinished but meaningful note.' }} />);
    expect(screen.getByText('A plain note.')).toBeTruthy();
    expect(screen.getByText('{Unfinished but meaningful note.')).toBeTruthy();
  });
});
