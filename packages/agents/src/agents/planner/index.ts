import { CardsInput, CardsOutput, CastVoicesInput, CastVoicesOutput, CharacterBio, PlotPointsInput, PlotPointsOutput, sceneBudget, SCENE_WORDS, StructureAlternative, StructureInput, StructureKind } from '@quillgon/core';
import { z } from 'zod';
import { defineAgent, json } from '../define.js';

export const plannerPlotPoints = defineAgent({
  name: 'planner',
  task: 'plot-points',
  input: PlotPointsInput,
  output: PlotPointsOutput,
  render: (i) =>
    [
      '# Задача: сюжетные точки',
      `Целевой объём: около ${i.target_words.toLocaleString('ru-RU')} слов.`,
      json('Закреплённые сюжетные опоры: сохраняй id и события', i.pinned),
      json('Существующие персонажи', i.cast),
      ...(i.discovery ? [json('Утверждённые находки пробных страниц', i.discovery)] : []),
      'Предложи недостающие сюжетные точки, связывающие утверждённые события.',
    ].join('\n\n'),
});

/** One alternative per call, so the three are written at the same time and independently. */
export const OneStructureInput = StructureInput.extend({ kind: StructureKind });
export const OneStructureOutput = z.object({
  // Bios only: voice sheets are written for the structure the author picks, not for all three.
  alternative: StructureAlternative.extend({ characters: z.array(z.object({ bio: CharacterBio })) }),
  needs_decision: z.array(z.string()).default([]),
});

const KIND_BRIEF: Record<z.infer<typeof StructureKind>, string> = {
  obvious: 'естественное и убедительное развитие замысла',
  unexpected: 'осмысленно неожиданная композиция; объясни выбор в rationale',
  wildcard: 'более смелое решение с сохранением авторских опор',
};

/** The scene budget, in words the planner can act on. */
const scenes = (words: number) => {
  const b = sceneBudget(words);
  return `Ориентир композиции: ${b.ideal} сцен в книге (${b.min}–${b.max}), в среднем около ${SCENE_WORDS.ideal.toLocaleString('ru-RU')} слов на сцену. Отдельные сцены могут быть короче или длиннее по художественной функции; среднее не задаёт обязательную длину каждого эпизода. Суммарный scene_count должен соответствовать указанному диапазону.`;
};

export const plannerStructure = defineAgent({
  name: 'planner',
  task: 'structure',
  input: OneStructureInput,
  output: OneStructureOutput,
  maxTokens: 32000,
  render: (i) =>
    [
      ` # Задача: структура актов и глав, вариант "${i.kind}"`,
      `Предложи ${KIND_BRIEF[i.kind]}. Остальные варианты создаются отдельно.`,
      `Целевой объём: около ${i.target_words.toLocaleString('ru-RU')} слов.`,
      scenes(i.target_words),
      json('Сюжетные точки', i.plot_points),
      json('Персонажи', i.cast),
      i.discovery && json('Утверждённые художественные находки', i.discovery),
      i.avoid.length ? `## Уже предложенные композиции\n${i.avoid.map((a) => `- ${a}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

export const plannerVoices = defineAgent({
  name: 'planner',
  task: 'voices',
  input: CastVoicesInput,
  output: CastVoicesOutput,
  maxTokens: 16000,
  render: (i) => ['# Задача: речевые профили', json('Персонажи', i.characters)].join('\n\n'),
});

export const plannerCards = defineAgent({
  name: 'planner',
  task: 'cards',
  input: CardsInput,
  output: CardsOutput,
  // Medium effort: high took three to eight minutes a chapter and sometimes thought through
  // the whole limit without answering. A runaway now fails sooner and retries at low.
  effort: 'medium',
  maxTokens: 24000,
  render: (i) =>
    [
      `# Задача: карточки главы ${i.chapter.id}, два варианта (obvious, unexpected)`,
      `## Глава\n**${i.chapter.title}** (${i.chapter.scene_count} сцен, около ${i.words_per_scene} слов на сцену)\n\n${i.chapter.summary}`,
      'Объём сцены — ориентир композиции. Соразмерь шаги её главному переживанию и результату; проходной жест или панчлайн обычно входит в более крупный шаг. Оставь место голосу рассказчика и завершению задуманного комического хода.',
      `Первый id сцены: s${String(i.first_scene_number).padStart(3, '0')}`,
      json('Сюжетные точки', i.plot_points),
      json('Сюжетные линии', i.threads),
      i.discovery && json('Утверждённые находки: подготовка событий и границы раскрытий', i.discovery),
      json('Персонажи и их знания к началу главы', i.characters),
      json('Известные места', i.locations),
      json('Канон', i.facts),
      i.obligations.length ? json('Открытые завязки: учитывай предназначение и планируемую развязку', i.obligations.map((o) => ({ id: o.id, kind: o.kind, description: o.description, set_up_in: o.setup_scene }))) : '',
      json('Предыдущие карточки сцен', i.previous_cards),
      i.moves.length
        ? `## Предыдущие действия персонажей\nКаждая строка — предыдущая сцена. Развивай привычные способы действий с учётом изменившихся обстоятельств; повторяющийся мотив уместен, если выполняет новую или намеренно повторяющуюся функцию.\n\n${i.moves.map((m) => `### ${m.name}\n${m.so_far.map((x) => `- ${x}`).join('\n')}`).join('\n\n')}`
        : '',
      i.revise.length ? `## Замечания к предыдущему варианту: проверь и исправь обоснованные\n${i.revise.map((r) => `- ${r}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});
