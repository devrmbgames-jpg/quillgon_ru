import { WriterInput, type WriterOutput } from '@quillgon/core';
import { z } from 'zod';
import { SHORT_SCENE_GUIDANCE } from '../scene-length.js';

/** Prose is written as free text; anything the writer needs to ask comes after this line. */
export const QUESTIONS_MARKER = '=== QUESTIONS FOR THE AUTHOR ===';

const ENDS_ON: Record<string, string> = {
  action: 'действие в момент его совершения',
  dialogue: 'заключительная реплика',
  image: 'конкретный зрительный или звуковой образ',
  reversal: 'поворот событий',
  question: 'открытый вопрос',
  interruption: 'внезапное прерывание',
  reflection: 'мысль или наблюдение в голосе книги, уместное в финале сцены',
};

/**
 * The writer is the one agent that answers in plain text, not JSON: asking for a format in
 * the same call costs writing quality, and plain text can be shown as it is written.
 */
export const writer = {
  name: 'writer' as const,
  task: 'write',
  input: WriterInput,
  maxTokens: 32000,
  render: (i: z.infer<typeof WriterInput>, authorContext = '') => {
    const c = i.card;
    const name = (id: string) => i.states.find((s) => s.character === id)?.name ?? i.voices.find((v) => v.character === id)?.name ?? id;
    const fact = (id: string) => i.facts.find((f) => f.id === id)?.statement ?? id;
    const closely = i.plan_use === 'closely';
    const parts: string[] = [];
    // Keep an independent author reference, so a recent draft is not the only voice model.
    if (i.direction) parts.push(`# Выбранная манера — ориентир голоса, а не сюжет\n\n${i.direction}`);
    if (i.artistic_voice) parts.push(`## Художественное направление\n${i.artistic_voice}`);
    if (i.style_samples) parts.push(`# Авторские образцы голоса\n\n${i.style_samples}`);
    parts.push(`# ${i.book.title}\n\nПерспектива: ${i.book.pov_mode}; время: ${i.book.tense}.`);
    if (i.chapter_context) parts.push(`## Художественная задача главы «${i.chapter_context.title}»\nСцена ${i.chapter_context.scene_number} из ${i.chapter_context.scene_count}. ${i.chapter_context.summary}\nРеализуй ту часть задачи, которая относится к этой сцене. Авторская композиция и художественный эффект сохраняются при любом режиме работы с планом; конкретные действия и шутки в свободном режиме выбирай самостоятельно.${i.chapter_context.opening ? ' Это вступление книги: создай заданный автором первый читательский опыт. Роль рассказчика и движение внимания определяются этой задачей и авторскими образцами.' : ''}`);
    if (i.story_so_far) parts.push(`## Предшествующие события\n${i.story_so_far}`);
    if (i.recent_cards.length) parts.push(`## Недавние сцены\n${i.recent_cards.map((r) => `- ${r.title || r.id}: ${r.outcome}`).join('\n')}`);
    if (i.previous_tail) parts.push(`## Конец предыдущей сцены\nОриентир для связности событий и перехода. Манеру следующей сцены задают авторские образцы и профиль рассказчика.\n${i.previous_tail}`);
    // The brief is short on purpose. Handed the whole plan (beats, who knows what, voice notes,
    // threads), the writer has its people confirm what is already settled; told only where the
    // scene must end, it finds a cost and a choice. What the scene must not contradict is
    // checked after it is written, not listed before.
    const others = c.characters.filter((x) => x !== c.pov).map(name);
    const must = [...i.obligations.plant.map((o) => `Подготовить естественную завязку: ${o.description}`), ...i.obligations.pay.map((o) => `Развить или завершить завязку: ${o.description}`)];
    parts.push(
      [
        `## Следующая сцена: ${c.title || c.id}`,
        `- Персонаж в фокусе событий: ${name(c.pov)}; повествовательная дистанция — по профилю книги.`,
        `- Место и время: ${i.place || c.location}${c.time ? `. ${c.time}` : ''}`,
        ...(others.length ? [`- Участники: ${others.join(', ')}`] : []),
        `- Назначение: ${c.purpose}`,
        i.completed?.length
          ? `- Прежний план; учитывай уже написанное: ${c.outcome}`
          : `- Заданный результат: ${c.outcome}`,
        ...(c.reveals.length ? [`- Предусмотренные раскрытия: ${c.reveals.map(fact).join('; ')}`] : []),
        ...must.map((m) => `- ${m}`),
        ...(c.ending ? [`- Ориентир завершения: ${ENDS_ON[c.ending] ?? c.ending}. Подведи к нему законченный смысловой ход.`] : []),
      ].join('\n'),
    );
    // What drifts from scene to scene when nobody holds it still: who people are, and numbers.
    if (i.perspective) parts.push(`## Индивидуальное восприятие героя\n${i.perspective}\nУчитывай эти сведения для реакций героя; голос рассказчика и его доступ к знаниям определяет профиль книги.`);
    if (authorContext) parts.push(authorContext);
    if (!authorContext && i.people.length)
      parts.push(
        `## Участники сцены\n${i.people
          .map((x) => `- ${x.name}${x.pronoun ? ` (${x.pronoun})` : ''}${x.role ? `: ${x.role.replace(/\.$/, '')}.` : '.'}${x.talks && !closely ? ` Речь: ${x.talks}` : ''}`)
          .join('\n')}`,
      );
    if (!authorContext && i.fixed.length) parts.push(`## Установленные числа и даты\nИспользуй при необходимости, сохраняя точность.\n${i.fixed.map((f) => `- ${f}`).join('\n')}`);
    if (i.openings.length) parts.push(`## Начала недавних сцен\nВыбери начало, подходящее этой сцене; разнообразие полезно, если оно служит повествованию.\n${i.openings.map((o) => `- ${o}`).join('\n')}`);
    if (!closely && c.beats.length) parts.push(['## Предложенный ход сцены', 'Используй как ориентир для авторской задачи и причинности. Свободно выбирай конкретные действия и комические ситуации, если они убедительнее; сохрани необходимые события, раскрытия и результат.', ...c.beats.map((b) => '- ' + b)].join('\n'));
    if (closely) {
      parts.push(['## План сцены в заданном порядке', ...c.beats.map((b, n) => `${n + 1}. ${b}`), ...(c.unsaid ? ['', `Подтекст: ${c.unsaid}`] : [])].join('\n'));
      const voiced = i.voices.filter((v) => v.voice.sample_lines.length);
      if (!authorContext && voiced.length) parts.push(`## Речевые ориентиры\n${voiced.map((v) => `- ${v.name}: ${v.voice.sample_lines.slice(0, 2).map((l) => `“${l}”`).join(' ')}`).join('\n')}`);
    }
    if (c.beats.length) parts.push('Пункты плана имеют разный смысловой вес. Простое перемещение или побочная острота могут занять краткий переход; больше пространства получает важное изменение, переживание или развивающийся комический поворот.');
    if (i.completed?.length) parts.push([
      '## Уже произошло в тексте',
      ...i.completed,
      'Уже написанные события имеют приоритет. Если действие состоялось, развивай его последствия. Знания персонажей зависят от того, что они наблюдали или узнали.',
    ].join('\n'));
    if (i.style_rules.length) parts.push(`## Литературные ориентиры\n${i.style_rules.map((r) => `- ${r}`).join('\n')}`);
    if (i.preparation?.length) parts.push([
      '## Подготовка читательского опыта',
      ...i.preparation,
      'Учитывай разумные альтернативы, уже предложенные герою; покажи убедительный выбор через действие и обстоятельства. Прежняя проза — источник сведений; знания и раскрытия соответствуют текущему моменту.',
      'При неразрешимом противоречии заданного результата с написанным или авторским обязательством верни === PLAN CONFLICT === отдельной строкой и кратко объясни проблему и предлагаемое решение.',
    ].join('\n'));
    parts.push([
      '## Ориентир на всю сцену',
      `Напиши сцену «${c.title || c.id}». Её задача: ${c.purpose}`,
      c.length === 'short' ? SHORT_SCENE_GUIDANCE : `Около ${i.target_words} слов — ориентир объёма; выбирай фактическую длину по значимости происходящего и завершённости сцены.`,
      'Сохраняй голос из профиля и авторских образцов в начале, середине и конце: отношение рассказчика проявляется в отборе деталей, интонации и уместном комментарии. Дай задуманной шутке состояться и верни внимание основному движению сцены.',
    ].join('\n'));
    return parts.join('\n\n');
  },
};

/** Split the writer's plain text into the prose and any questions it asked. */
export function parseWriterText(text: string): WriterOutput {
  const at = text.indexOf(QUESTIONS_MARKER);
  const body = at >= 0 ? text.slice(0, at) : text;
  const prose = body
    .replace(/^\s*```[a-z]*\n/i, '')
    .replace(/\n```\s*$/i, '')
    .trim();
  const needs_decision =
    at >= 0
      ? text
          .slice(at + QUESTIONS_MARKER.length)
          .split('\n')
          .map((l) => l.replace(/^[-*\d.\s]+/, '').trim())
          .filter(Boolean)
      : [];
  return { prose, needs_decision };
}

/**
 * Turn a stream of deltas into "the prose so far", never showing the questions marker or
 * anything after it. Holds back the last few characters in case they begin the marker.
 */
export function proseStream(onText: (text: string) => void): { push(delta: string): void; reset(): void } {
  let full = '';
  let shown = 0;
  return {
    push(delta: string) {
      full += delta;
      const at = full.indexOf(QUESTIONS_MARKER);
      const safe = at >= 0 ? at : Math.max(0, full.length - QUESTIONS_MARKER.length);
      if (safe > shown) {
        shown = safe;
        onText(full.slice(0, safe));
      }
    },
    reset() {
      full = '';
      shown = 0;
      onText('');
    },
  };
}

