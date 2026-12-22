import { ScribeInput, ScribeOutput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

export const scribe = defineAgent({
  name: 'scribe',
  task: 'clean',
  input: ScribeInput,
  output: ScribeOutput,
  maxTokens: 4000,
  render: (i) =>
    [
      `# Обработка диктовки (${i.level})`,
      i.before ? `## Текст перед курсором\n${i.before.slice(-600)}` : '## Текст перед курсором\n(начало текста)',
      i.after ? `## Текст после курсора\n${i.after.slice(0, 200)}` : '',
      i.dictionary.length ? json('Словарь: точное написание', i.dictionary.slice(0, 150)) : '',
      `Оформление: орфография ${i.style.spelling}, кавычки ${i.style.quotes}.`,
      `## Диктовка автора\n${i.raw}`,
      'В поле `text` верни готовый фрагмент для вставки; добавь начальный пробел, если он необходим для соединения с предыдущим текстом.',
    ]
      .filter(Boolean)
      .join('\n\n'),
});
