import { HumaniseInput, LineEditOutput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

export const humaniser = defineAgent({
  name: 'humaniser',
  task: 'line-edit',
  input: HumaniseInput,
  output: LineEditOutput,
  maxTokens: 16000,
  render: (i) =>
    [
      i.skill ? `## Авторское задание и подход к редактуре\n${i.skill}` : '',
      i.style_rules.length ? `## Литературные рекомендации и явно отмеченные обязательства\n${i.style_rules.map((r) => `- ${r}`).join('\n')}` : '',
      i.violations.length ? json('Программные наблюдения: проверь действительность проблемы', i.violations) : '',
      i.banned_hits.length ? json('Совпадения с авторскими обязательными ограничениями', i.banned_hits) : '',
      i.style_samples ? `## Авторские образцы\n${i.style_samples}` : '',
      i.voices.length && i.lines.length ? json('Речевые профили участников', i.voices) : '',
      i.voices.length && i.lines.length ? json('Реплики по говорящим', i.lines) : '',
      `## Проза\n${i.prose}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
});
