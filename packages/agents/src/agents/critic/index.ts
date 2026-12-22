import { CritiqueInput, CritiqueOutput, SampleTurnsInput, SampleTurnsOutput } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

export const critic = defineAgent({
  name: 'critic',
  task: 'critique',
  input: CritiqueInput,
  output: CritiqueOutput,
  render: (i) => [`# Проверка плана (${i.level}): только обоснованные замечания`, i.characters.length ? json('Персонажи', i.characters) : '', `## План\n${i.plan}`].filter(Boolean).join('\n\n'),
});

export const sampler = defineAgent({
  name: 'critic',
  task: 'sample-turns',
  input: SampleTurnsInput,
  output: SampleTurnsOutput,
  render: (i) => [`# Предложи ${i.k} продолжений`, `## Предшествующие события\n${i.context || '(начало истории)'}`, `## Сцена\n${i.setup}`].join('\n\n'),
});
