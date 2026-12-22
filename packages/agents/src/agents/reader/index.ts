import { BookVerdict, BookVerdictInput, ReaderInput, ReaderOutput } from '@quillgon/core';
import { defineAgent } from '../define.js';

export const reader = defineAgent({
  name: 'reader',
  task: 'read',
  input: ReaderInput,
  output: ReaderOutput,
  render: (i) => {
    // With a long book only the latest entries are shown; number them by their real scene.
    const first = i.scene_number - i.log.length;
    const e = i.earlier;
    return [
      e
        ? `## Что осталось в памяти после первых ${e.scenes_read} сцен\n${[
            e.predictions.length ? `Прежние предположения: ${e.predictions.join(' | ')}` : 'Предположений пока нет.',
            e.open_confusions.length ? `Ещё неясно: ${e.open_confusions.map((c) => `[${c.id}] ${c.text}`).join(' ')}` : '',
          ]
            .filter(Boolean)
            .join('\n')}`
        : '',
      i.log.length
        ? `## Журнал чтения${e ? ', последние сцены' : ''}\n${i.log
            .map(
              (e, n) =>
                `Сцена ${first + n}: понимание: ${e.believes} Ожидания: ${e.expects} Интерес ${e.engagement}/5.${e.confusions.length ? ` Неясно: ${e.confusions.map((c) => `[${c.id}] ${c.text}`).join(' ')}` : ''}${e.predictions.length ? ` Предположения: ${e.predictions.join(' | ')}` : ''}`,
            )
            .join('\n')}`
        : '## Журнал чтения\n(первая сцена)',
      `## Сцена ${i.scene_number}${i.mode === 'outline' ? ' (краткое содержание)' : ''}\n${i.prose}`,
      i.fairness_question ? `## Вопрос\n${i.fairness_question}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  },
});

/** The same reader, having finished the book, on what only shows across the whole of it. */
export const readerVerdict = defineAgent({
  name: 'reader',
  task: 'verdict',
  input: BookVerdictInput,
  output: BookVerdict,
  maxTokens: 6000,
  render: (i) =>
    [
      `## Вся книга
Ты прочитал «${i.title}» (${i.words.toLocaleString('ru-RU')} слов). Ниже полный текст. Укажи только конкретные недостатки и числовую оценку.`,
      i.manuscript,
    ].join('\n\n'),
});
