import { ContinuityInput, ContinuityOutput, ProofInput, ProofOutput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

export const continuity = defineAgent({
  name: 'continuity',
  task: 'continuity',
  input: ContinuityInput,
  output: ContinuityOutput,
  render: (i) =>
    [
      `## Сцена ${i.a.id}: ${i.a.card.title}\n${i.a.prose}`,
      json('Состояния персонажей в конце первой сцены', i.states),
      `## Сцена ${i.b.id}: ${i.b.card.title}\n${i.b.prose}`,
    ].join('\n\n'),
});

/** The same checker with the whole book in front of it: what one scene says against another, and what the book does too often. */
export const proof = defineAgent({
  name: 'continuity',
  task: 'proof',
  input: ProofInput,
  output: ProofOutput,
  maxTokens: 12000,
  tier: 'frontier',
  render: (i) =>
    [
      `## Вся книга\nСцены «${i.title}» приведены в порядке чтения под своими id. Зафиксируй только конкретные проблемы.`,
      i.people.length ? `## Персонажи по авторским карточкам\n${i.people.map((x) => `- ${x.name}${x.pronoun ? ` (${x.pronoun})` : ''}${x.role ? `: ${x.role}` : ''}`).join('\n')}` : '',
      ...i.scenes.map((s) => `## Сцена ${s.id}${s.title ? `: ${s.title}` : ''}\n${s.prose}`),
    ]
      .filter(Boolean)
      .join('\n\n'),
});
