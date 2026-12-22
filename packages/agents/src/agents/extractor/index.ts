import { ExtractInput, ExtractOutput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

export const extractor = defineAgent({
  name: 'extractor',
  task: 'extract',
  input: ExtractInput,
  output: ExtractOutput,
  render: (i) =>
    [
      `# Извлечение фактов сцены ${i.card.id}`,
      json('Персонажи', i.characters),
      json('Канон', i.facts),
      i.previous_draft_facts?.length ? json('Факты предыдущего черновика — подтвердить заново, если сохранились', i.previous_draft_facts) : '',
      json('Локации', i.locations),
      json('Состояния персонажей к началу сцены', i.states_before),
      json('Карточка сцены: основание для проверки расхождений', i.card),
      i.obligations.length ? json('Завязки и обещания сцены', i.obligations.map((o) => ({ id: o.id, kind: o.kind, description: o.description }))) : '',
      `## Проза\n${i.prose}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
});
