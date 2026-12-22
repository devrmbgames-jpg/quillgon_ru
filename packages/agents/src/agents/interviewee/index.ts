import { IntervieweeInput, IntervieweeOutput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

export const interviewee = defineAgent({
  name: 'interviewee',
  task: 'answer',
  input: IntervieweeInput,
  output: IntervieweeOutput,
  maxTokens: 3000,
  render: (i) =>
    [
      `# Собеседник: ${i.narrator}${i.born ? `, год рождения ${i.born}` : ''}`,
      json('Факты твоей жизни (доступны только тебе)', i.facts),
      i.told.length ? json('Уже рассказано', i.told) : '',
      i.history.length ? `## Предыдущее интервью\n${i.history.map((t) => `**${t.role === 'author' ? 'Ты' : 'Интервьюер'}:** ${t.text}`).join('\n\n')}` : '',
      `## Вопрос интервьюера\n${i.question}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
});
