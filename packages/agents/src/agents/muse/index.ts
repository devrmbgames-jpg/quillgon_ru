import { DivergeInput, DivergeOutput, ExpandInput, ExpandOutput, TalkInput, TalkOutput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

export const museDiverge = defineAgent({
  name: 'muse',
  task: 'diverge',
  input: DivergeInput,
  output: DivergeOutput,
  render: (i) =>
    [
      `# Предложи идеи с позиции ${i.persona}`,
      `## Исходный замысел\n${i.seed}`,
      i.genre ? `Жанр: ${i.genre}` : '',
      `Виды идей: ${i.kinds.join(', ')}. Предложи ${i.k} вариантов.`,
      i.kept.length ? json('Принятые идеи — основа развития', i.kept) : '',
      i.discarded.length ? json('Отвергнутые направления', i.discarded) : '',
      i.avoid.length ? json('Известные клише', i.avoid) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

export const museExpand = defineAgent({
  name: 'muse',
  task: 'expand',
  input: ExpandInput,
  output: ExpandOutput,
  maxTokens: 16000,
  render: (i) =>
    [
      `# Развитие замысла, этап: ${i.step}`,
      `## Исходный замысел\n${i.seed}`,
      i.kept.length ? json('Принятые идеи', i.kept) : '',
      i.logline ? `## Выбранный логлайн\n${i.logline}` : '',
      i.paragraph ? `## Выбранный абзац\n${i.paragraph}` : '',
      i.synopsis ? `## Синопсис\n${i.synopsis}` : '',
      i.avoid.length ? json('Нежелательные направления', i.avoid) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

const FOCUS: Record<string, string> = {
  seed: 'исходный замысел',
  genre: 'жанр',
  logline: 'логлайн',
  paragraph: 'краткое описание',
  synopsis: 'синопсис',
  tone: 'тон',
  ending: 'финал',
  themes: 'темы',
  never: 'явные обязательные границы автора',
  open: 'открытые вопросы',
};

export const museTalk = defineAgent({
  name: 'muse',
  task: 'talk',
  input: TalkInput,
  output: TalkOutput,
  maxTokens: 12000,
  // A conversation turn: quick and cheap beats deep. Diverge and Expand keep the muse's tier.
  tier: 'small',
  effort: 'medium',
  render: (i) => {
    const b = i.board;
    const line = (label: string, v: string) => `${label}: ${v || '(пока не определено)'}`;
    const list = (label: string, v: string[]) => `${label}: ${v.length ? v.map((x) => `\n- ${x}`).join('') : '(пока нет)'}`;
    const ideas = b.pile
      .filter((x) => x.status !== 'discarded')
      .map((x) => `- ${x.id} [${x.mine ? 'авторская' : x.status === 'kept' ? 'принята' : 'на рассмотрении'}] (${x.kind}) ${x.text}`);
    const binned = b.pile.filter((x) => x.status === 'discarded').map((x) => `- ${x.text}`);
    let focus = '';
    if (i.focus) {
      const [kind, id] = i.focus.split(/:(.*)/s);
      if (kind === 'cast') focus = `персонаж ${b.cast.find((c) => c.id === id)?.name ?? id} (id ${id})`;
      else if (kind === 'idea') focus = `идея ${id}: “${b.pile.find((x) => x.id === id)?.text ?? ''}”`;
      else focus = FOCUS[i.focus] ?? i.focus;
    }
    return [
      '# Обсуждение',
      '## Доска замысла',
      [line('Замысел', b.seed), line('Жанр', b.genre), line('Логлайн', b.logline), line('Краткое описание', b.paragraph), line('Синопсис', b.synopsis), line('Тон', b.tone), line('Финал', b.ending), list('Темы', b.themes), list('Явные обязательные границы автора', b.never), list('Открытые вопросы', b.open)].join('\n'),
      ideas.length ? `## Идеи на доске (id [статус] (вид) текст)\n${ideas.join('\n')}` : '## Идеи на доске\n(пока нет)',
      binned.length ? `## Отвергнутые идеи\n${binned.join('\n')}` : '',
      b.cast.length ? json('Персонажи', b.cast) : '## Персонажи\n(пока нет)',
      b.cliches.length ? json('Известные клише', b.cliches) : '',
      i.history.length
        ? `## Предыдущее обсуждение\n${i.history.map((t) => `**${t.role === 'author' ? 'Автор' : 'Собеседник'}:** ${t.text}${t.undone ? '\n(Автор отменил изменения доски из этого ответа.)' : ''}`).join('\n\n')}`
        : '## Предыдущее обсуждение\n(первое сообщение)',
      `## Автор говорит${focus ? ` (тема: ${focus})` : ''}\n${i.message}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  },
});
