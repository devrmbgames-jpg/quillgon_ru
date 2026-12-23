import type { Job } from './types';

/**
 * What a job is doing, in the author's words. A job reports a stage as it goes; until its
 * first report it is "starting", and then the kind of job says what is happening, with a
 * line on how long that usually takes where the wait is long.
 */
const JOBS: Record<string, { title: string; hint?: string }> = {
  orthography: { title: 'Орфография и грамматика' },
  'film-verify': { title: 'Checking story evidence on the current pages' },
  'film-plan': { title: 'Planning the film' },
  'film-write': { title: 'Writing the screenplay', hint: 'Each finished scene is saved. You can stop and resume.' },
  'film-polish': { title: 'Trying the table read notes', hint: 'Winning revisions are saved one scene at a time.' },
  'film-revise': { title: 'Preparing a revision for review' },
  'film-read': { title: 'Reading the script for voice, continuity and payoff' },
  interview: { title: 'Подготовка вопросов' },
  'plot-points': { title: 'Разработка поворотных моментов', hint: 'Обычно занимает несколько минут.' },
  structures: { title: 'Планирование трёх вариантов повествования', hint: 'Самый долгий этап планирования. Можно покинуть страницу: работа продолжится.' },
  cards: { title: 'Планирование сцен', hint: 'Несколько минут на главу.' },
  'pick-structure': { title: 'Подготовка выбранной структуры', hint: 'Working out how each character speaks. About a minute.' },
  critique: { title: 'Поиск слабых мест плана', hint: 'Обычно занимает несколько минут.' },
  'revise-plan': { title: 'Переработка плана', hint: 'Rewrites the scene plans the check named, then checks again. Often 10 minutes or so.' },
  predictability: { title: 'Проверка предсказуемости сцены' },
  diverge: { title: 'Поиск идей', hint: 'Около минуты.' },
  expand: { title: 'Развитие идеи', hint: 'Около минуты.' },
  talk: { title: 'Обдумывание' },
  'project-edit-propose': { title: 'Подготовка изменений проекта' },
  'project-edit-apply': { title: 'Сохранение изменений проекта' },
  'refresh-scene': { title: 'Обновление фактов и связей по тексту' },
  write: { title: 'Написание' },
  regenerate: { title: 'Переписывание сцены' },
  'accept-prose': { title: 'Фиксация изменений сюжета' },
  reconcile: { title: 'Фиксация изменений сюжета' },
  style: { title: 'Литературная правка' },
  propose: { title: 'Подготовка предложений' },
  'propose-prose': { title: 'Переработка затронутого текста' },
  apply: { title: 'Внесение изменений' },
  revert: { title: 'Отмена изменения' },
  editor: { title: 'Чтение для второго черновика' },
  redraft: { title: 'Подготовка второго черновика' },
  portraits: { title: 'Разработка персонажей' },
  directions: { title: 'Проверка двух вариантов начала' },
  reader: { title: 'Пробное чтение' },
  continuity: { title: 'Проверка согласованности' },
  proof: { title: 'Вычитка всей книги', hint: 'Полное чтение и точечные исправления отмеченных сцен.' },
  fix: { title: 'Исправление сцены' },
  cover: { title: 'Создание обложки', hint: 'Может занять несколько минут.' },
  shape: { title: 'Разработка глав', hint: 'Обычно занимает несколько минут.' },
  draft: { title: 'Написание главы' },
  revise: { title: 'Редактура' },
};

const STAGES: Record<string, string> = {
  orthography: 'Проверка орфографии и грамматики',
  'film-outline': 'Разработка персонажей и эпизодов',
  'film-plan': 'Планирование сцен',
  'film-challenge': 'Проверка сюжетных решений до написания',
  'film-resume': 'Продолжение прерванной сцены',
  'film-story': 'Проверка причин и последствий',
  'film-write': 'Написание сценария',
  'film-dialogue': 'Анализ диалога',
  'film-continuity': 'Проверка согласованности монтажа',
  'film-read': 'Чтение всего сценария',
  'film-judge': 'Сравнение версий',
  'film-polish': 'Переработка сценария',
  queued: 'Ожидание очереди',
  write: 'Написание',
  rewrite: 'Переписывание',
  polish: 'Редактура черновика',
  banned: 'Проверка правил стиля',
  humanise: 'Литературная правка',
  judge: 'Проверка качества правки',
  extract: 'Фиксация изменений сюжета',
  propose: 'Подготовка предложений',
  prose: 'Переработка затронутого текста',
  apply: 'Внесение изменений',
  read: 'Пробное чтение',
  verdict: 'Анализ книги в целом',
  critique: 'Проверка изменённого плана',
  continuity: 'Проверка согласованности',
  proof: 'Вычитка всей книги',
  cards: 'Планирование сцен',
  revise: 'Переработка планов сцен',
  fix: 'Исправление сцены',
  drafting: 'Написание главы',
  saving: 'Сверка с вашими словами',
  revising: 'Редактура',
  generating: 'Создание обложки',
  saved: 'Сохранено',
};

const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).replace(/-/g, ' ') : 'Выполнение');

/** The heading for a job's current stage. */
export const stageName = (stage: string, name?: string) => (stage === 'starting' ? JOBS[name ?? '']?.title : STAGES[stage]) ?? JOBS[name ?? '']?.title ?? sentence(stage === 'starting' ? (name ?? '') : stage);

/** How long this usually takes, for a job that has not reported any progress of its own. */
export const jobHint = (job: Pick<Job, 'name' | 'stage' | 'detail'>) => (job.stage === 'starting' && !job.detail ? JOBS[job.name]?.hint : undefined);

/** "1m 05s" */
export const elapsedText = (ms: number) => {
  const secs = Math.floor(ms / 1000);
  return secs < 60 ? `${secs} с` : `${Math.floor(secs / 60)} мин ${String(secs % 60).padStart(2, '0')} с`;
};

/** The screen where a job's work shows up. */
export function jobHome(job: Pick<Job, 'path' | 'about' | 'scene' | 'name'>): { view: string; id?: string } | null {
  const p = job.path ?? '';
  if (p.startsWith('/project-edit')) return { view: 'project-edit' };
  if (p === '/film/write' || p === '/film/plan') return { view: 'build' };
  if (p === '/film/read' || p === '/film/polish') return { view: 'reader' };
  if (p.startsWith('/film/') && job.about?.id) return { view: 'scene', id: String(job.about.id) };
  if (job.scene) return { view: 'scene', id: job.scene };
  if (p.startsWith('/scenes/') && job.about?.id) return { view: 'scene', id: String(job.about.id) };
  if (p.startsWith('/idea')) return { view: 'build', id: 'idea' };
  if (p === '/pipeline/interview') return { view: 'build', id: 'intent' };
  if (p === '/pipeline/propose-plot-points') return { view: 'build', id: 'plot-points' };
  if (p.includes('structure')) return { view: 'build', id: 'structure' };
  if (p.includes('cards')) return { view: 'build', id: 'cards' };
  if (p.startsWith('/pipeline/write')) return { view: 'build', id: 'prose' };
  if (p.startsWith('/quality/reader') || p.startsWith('/critique')) return { view: 'reader' };
  if (p.startsWith('/ripple')) return { view: 'ripple' };
  if (p.startsWith('/covers')) return { view: 'covers' };
  if (p.startsWith('/sessions')) return { view: 'sessions' };
  if (p.startsWith('/life')) return { view: 'build' };
  return null;
}
