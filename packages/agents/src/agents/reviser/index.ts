import { ProseOutput, ReviseCardInput, ReviseCardOutput, ReviseProseInput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';
import { SHORT_SCENE_GUIDANCE } from '../scene-length.js';

export const reviseCard = defineAgent({
  name: 'reviser',
  task: 'revise-card',
  input: ReviseCardInput,
  output: ReviseCardOutput,
  render: (i) =>
    [
      '# Задача: исправить карточку сцены по авторскому запросу или найденной проблеме',
      `## Запрошенное изменение\n${i.change}`,
      `## Причины проверки\n${i.reasons.map((r) => `- ${r}`).join('\n')}`,
      json('Текущая карточка', i.card),
      json('Знания каждого участника к началу сцены', i.states_before),
      json('Канон', i.facts),
      json('Персонажи', i.characters),
    ].join('\n\n'),
});

export const reviseProse = defineAgent({
  name: 'reviser',
  task: 'revise-prose',
  input: ReviseProseInput,
  output: ProseOutput,
  // Minimal edits to existing prose: at high effort a scene took about four minutes.
  effort: 'medium',
  maxTokens: 32000,
  render: (i) =>
    [
      '# Задача: правка прозы по новой карточке в пределах авторского запроса',
      `## Изменение\n${i.change}`,
      json('Прежняя карточка', i.old_card),
      json('Новая карточка', i.new_card),
      ...(i.new_card.length === 'short' ? [SHORT_SCENE_GUIDANCE,
        'При переработке прежней длинной версии сократи её до выбранного короткого формата, сохранив опорные события и авторский голос.'] : []),
      `## Голоса\n${i.voices.map((v) => `- ${v.name}: ${v.voice.speech_patterns.join('; ')}`).join('\n')}`,
      `## Прежняя проза\n${i.old_prose}`,
    ].join('\n\n'),
});
