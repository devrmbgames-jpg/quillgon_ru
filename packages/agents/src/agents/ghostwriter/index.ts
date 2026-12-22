import { GhostDraftInput, GhostDraftOutput, GhostReviseInput, GhostReviseOutput, GhostPlanInput, GhostPlanOutput, GhostShapeInput, GhostShapeOutput, GhostTurnInput, GhostTurnOutput, GhostWrapInput, GhostWrapOutput, LADDER } from '@quillgon/core';
import { defineAgent, json } from '../define.js';

const said = (h: { role: string; text: string }[]) => h.map((t) => `**${t.role === 'author' ? 'Автор' : 'Собеседник'}:** ${t.text}`).join('\n\n');

export const ghostPlan = defineAgent({
  name: 'ghostwriter',
  task: 'plan',
  input: GhostPlanInput,
  output: GhostPlanOutput,
  maxTokens: 6000,
  render: (i) =>
    [
      `# План беседы (около ${i.minutes} минут)`,
      `Рассказчик: ${i.narrator}${i.born ? `, год рождения ${i.born}` : ''}.${i.speaker ? ` Собеседник этой встречи — ${i.speaker}, разговор о жизни рассказчика.` : ''}`,
      i.about ? `Тема книги: ${i.about}` : 'Тема книги пока не определена.',
      `Глубина вопросов: ${i.push}.`,
      i.chapters.length ? json('Главы и их материал', i.chapters) : '## Главы\n(структура пока не определена)',
      i.stories.length ? json('Собранные истории и степень разработки', i.stories) : '## Истории\n(пока нет)',
      i.people.length ? json('Люди', i.people) : '',
      i.gaps.length ? json('Периоды жизни без собранных сведений', i.gaps) : '',
      i.questions.length ? json('Очередь вопросов (1 — высший приоритет)', i.questions) : '',
      i.promises.length ? json('Темы для возвращения', i.promises) : '',
      i.recent.length ? json('Недавние встречи', i.recent) : '## Недавние встречи\n(первая встреча)',
      i.off_limits.length ? json('Закрытые для обсуждения темы', i.off_limits) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

export const ghostTurn = defineAgent({
  name: 'ghostwriter',
  task: 'turn',
  input: GhostTurnInput,
  output: GhostTurnOutput,
  maxTokens: 8000,
  render: (i) =>
    [
      '# Следующий вопрос',
      `Рассказчик: ${i.narrator}${i.born ? `, год рождения ${i.born}` : ''}.${i.speaker ? ` Собеседник — ${i.speaker}; сохраняй сказанное как его версию.` : ''} Глубина вопросов: ${i.push}.`,
      json('План беседы', i.agenda.map((a, n) => ({ n, topic: a.topic, question: a.question, done: a.done }))),
      i.story ? json('Текущая история', i.story) : '## Текущая история\n(пока нет)',
      i.next_rung ? `Следующий ориентир: ${i.next_rung} (порядок ступеней: ${LADDER.join(', ')}).` : '',
      i.stories.length ? json('Другие истории: существующие id эпизодов', i.stories) : '',
      i.people.length ? json('Люди: используй существующие id', i.people) : '',
      i.history.length ? `## Текущая беседа\n${said(i.history)}` : '',
      i.signal ? `## Сигнал автора: ${{ 'dont-remember': 'Больше не помню', 'move-on': 'Дальше', 'off-record': 'Вне записи: не сохранять', hard: 'Об этом трудно говорить' }[i.signal]}` : '',
      `## Ответ автора\n${i.answer || '(нет ответа)'}`,
      i.probes.length ? json('Возможные направления уточнения', i.probes) : '',
      i.off_limits.length ? json('Закрытые темы', i.off_limits) : '',
      i.retry ? `## Предыдущий вопрос отклонён\n${i.retry}\nВыбери другой открытый вопрос.` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

export const ghostWrap = defineAgent({
  name: 'ghostwriter',
  task: 'wrap',
  input: GhostWrapInput,
  output: GhostWrapOutput,
  maxTokens: 6000,
  render: (i) =>
    [
      '# Завершение беседы',
      `Рассказчик: ${i.narrator}.`,
      json('План беседы', i.agenda),
      i.stories.length ? json('Истории (полнота 0..1)', i.stories) : '',
      `## Беседа\n${said(i.history)}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
});

export const ghostShape = defineAgent({
  name: 'ghostwriter',
  task: 'shape',
  input: GhostShapeInput,
  output: GhostShapeOutput,
  maxTokens: 10000,
  render: (i) =>
    [
      '# Структура книги',
      `Рассказчик: ${i.narrator}${i.born ? `, год рождения ${i.born}` : ''}; около ${i.target_words.toLocaleString('ru-RU')} слов.`,
      i.about ? `Тема книги: ${i.about}` : 'Тема книги пока открыта; опирайся на события жизни.',
      `Форма: ${i.shape ?? 'chronological (автор ещё не выбрал)'}`,
      json('Истории (полнота 0..1)', i.stories),
      i.chapters.length ? json('Существующие главы: сохраняй id', i.chapters) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

export const ghostDraft = defineAgent({
  name: 'ghostwriter',
  task: 'draft',
  input: GhostDraftInput,
  output: GhostDraftOutput,
  maxTokens: 32000,
  render: (i) =>
    [
      `# Черновик главы ${i.chapter.number}: ${i.chapter.title}`,
      `Рассказчик: ${i.narrator}${i.born ? `, год рождения ${i.born}` : ''}; около ${i.words.toLocaleString('ru-RU')} слов.`,
      i.chapter.summary ? `Задача главы: ${i.chapter.summary}` : '',
      json('Подтверждённые истории — источник материала', i.stories),
      json('Люди', i.people),
      i.voice_notes.length ? json('Индивидуальная речь автора', i.voice_notes) : '',
      i.voice_samples ? `## Слова автора в интервью\n${i.voice_samples}` : '',
      i.voice_chapter ? `## Глава-образец голоса\n${i.voice_chapter}` : '',
      i.previous_ending ? `## Конец предыдущей главы\n${i.previous_ending}` : '',
      i.style_rules.length ? json('Авторский стиль', i.style_rules) : '',
      i.hard_rules.length ? json('Обязательные границы', i.hard_rules) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});

export const ghostRevise = defineAgent({
  name: 'ghostwriter',
  task: 'revise',
  input: GhostReviseInput,
  output: GhostReviseOutput,
  maxTokens: 24000,
  render: (i) =>
    [
      `# Редактура главы: ${i.chapter.title} (версия ${i.chapter.round + 1})`,
      `Рассказчик: ${i.narrator}.`,
      i.feedback ? `## Замечания автора к черновику\n${i.feedback}` : '## Замечания автора к черновику\n(только ответы на заметки)',
      ...i.scenes.map((sc) => [`## Сцена ${sc.id}: ${sc.title}`, sc.prose, sc.notes.length ? json(`Заметки к ${sc.id}`, sc.notes) : ''].filter(Boolean).join('\n\n')),
      json('Истории', i.stories),
      i.verbatim.length ? json('Фрагменты для дословного сохранения', i.verbatim) : '',
      i.voice_notes.length ? json('Индивидуальная речь автора', i.voice_notes) : '',
      i.decisions.length ? json('Согласованные решения', i.decisions) : '',
      i.style_rules.length ? json('Авторский стиль', i.style_rules) : '',
      i.hard_rules.length ? json('Обязательные границы', i.hard_rules) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
});
