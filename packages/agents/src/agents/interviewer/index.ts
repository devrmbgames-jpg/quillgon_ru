import { InterviewInput, InterviewOutput } from '@quillgon/core';
import { defineAgent } from '../define.js';

export const interviewer = defineAgent({
  name: 'interviewer',
  task: 'interview',
  input: InterviewInput,
  output: InterviewOutput,
  render: (i) =>
    [
      `## Замысел\n${i.premise}`,
      settled(i.known),
      i.answers.length ? `## Полученные ответы\n${i.answers.map((a) => `**${a.question}**\n${a.answer}`).join('\n\n')}` : '## Полученные ответы\n(пока нет)',
      i.answers.length ? 'Ответы получены. Сформулируй замысел (done: true).' : 'Уточни существенные пробелы или сформулируй замысел, если данных достаточно.',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

function settled(k: InterviewInput['known']): string {
  const lines = [
    k.themes?.length ? `Темы: ${k.themes.join('; ')}` : '',
    k.tone ? `Тон: ${k.tone}` : '',
    k.ending_type ? `Финал: ${k.ending_type}` : '',
    k.hard_rules?.length ? `Авторские ограничения: ${k.hard_rules.join('; ')}` : '',
  ].filter(Boolean);
  return lines.length ? `## Принятые решения\n${lines.join('\n')}` : '';
}
