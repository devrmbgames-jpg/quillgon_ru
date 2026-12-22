/** Stable hue for an id: threads and characters get consistent colours everywhere. */
export function hue(id: string): number {
  const palette = [62, 150, 235, 300, 28, 190, 95, 330, 265, 120];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

const RU_NOUNS: Record<string, readonly [string, string, string]> = {
  scene: ['сцена', 'сцены', 'сцен'], chapter: ['глава', 'главы', 'глав'], act: ['акт', 'акта', 'актов'],
  word: ['слово', 'слова', 'слов'], page: ['страница', 'страницы', 'страниц'], story: ['рассказ', 'рассказа', 'рассказов'],
  session: ['сеанс', 'сеанса', 'сеансов'], note: ['заметка', 'заметки', 'заметок'], question: ['вопрос', 'вопроса', 'вопросов'],
  'style rule': ['правило стиля', 'правила стиля', 'правил стиля'], rule: ['правило', 'правила', 'правил'],
  suggestion: ['рекомендация', 'рекомендации', 'рекомендаций'], step: ['шаг', 'шага', 'шагов'],
  'remaining scene': ['оставшаяся сцена', 'оставшиеся сцены', 'оставшихся сцен'], 'more scene': ['дополнительная сцена', 'дополнительные сцены', 'дополнительных сцен'],
  'affected scene': ['затронутая сцена', 'затронутые сцены', 'затронутых сцен'], decision: ['решение', 'решения', 'решений'],
  'slow stretch': ['затянутый участок', 'затянутых участка', 'затянутых участков'], twist: ['поворот', 'поворота', 'поворотов'],
  'automatic fix': ['автоматическая правка', 'автоматические правки', 'автоматических правок'], 'wording change': ['правка формулировки', 'правки формулировок', 'правок формулировок'],
  'fix to how a character speaks': ['правка речи персонажа', 'правки речи персонажей', 'правок речи персонажей'],
  request: ['запрос', 'запроса', 'запросов'], draft: ['черновик', 'черновика', 'черновиков'], repair: ['исправление', 'исправления', 'исправлений'],
  issue: ['проблема', 'проблемы', 'проблем'], 'AI error': ['ошибка ИИ', 'ошибки ИИ', 'ошибок ИИ'], 'Ошибка ИИ': ['ошибка ИИ', 'ошибки ИИ', 'ошибок ИИ'],
  thing: ['пункт', 'пункта', 'пунктов'], 'confusing moment': ['неясный момент', 'неясных момента', 'неясных моментов'],
  'other part': ['другой фрагмент', 'других фрагмента', 'других фрагментов'], file: ['файл', 'файла', 'файлов'],
  character: ['персонаж', 'персонажа', 'персонажей'], thread: ['сюжетная линия', 'сюжетные линии', 'сюжетных линий'],
  event: ['событие', 'события', 'событий'], change: ['изменение', 'изменения', 'изменений'], minute: ['минута', 'минуты', 'минут'],
  fix: ['исправление', 'исправления', 'исправлений'],
  call: ['вызов', 'вызова', 'вызовов'], warning: ['предупреждение', 'предупреждения', 'предупреждений'],
};
const pluralRules = new Intl.PluralRules('ru');
export const plural = (n: number, s: string, p = `${s}s`) => {
  const forms = RU_NOUNS[s];
  const category = pluralRules.select(n);
  return `${n.toLocaleString('ru-RU')} ${forms ? forms[category === 'one' ? 0 : category === 'few' ? 1 : 2] : n === 1 ? s : p}`;
};

export function ago(iso: string | number | null | undefined): string {
  if (!iso) return 'никогда';
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 10) return 'только что';
  if (d < 60) return `${Math.round(d)} с назад`;
  if (d < 3600) return `${Math.round(d / 60)} мин назад`;
  if (d < 86400) return `${Math.round(d / 3600)} ч назад`;
  return new Date(iso).toLocaleDateString('ru-RU', { month: 'short', day: 'numeric' });
}

export const money = (n: number) => (n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(2)}`);

export const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
export const mod = isMac ? '⌘' : 'Ctrl';

export function cx(...xs: (string | false | null | undefined)[]) {
  return xs.filter(Boolean).join(' ');
}

export function factLabel(facts: { id: string; statement: string }[], id: string) {
  return facts.find((f) => f.id === id)?.statement ?? id.replace(/-/g, ' ');
}

export function firstName(chars: { id: string; bio: { name: string } }[], id: string) {
  return chars.find((c) => c.id === id)?.bio.name.split(' ')[0] ?? id;
}

export function loadPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(`ne.${key}`);
    if (v === null) return fallback;
    // Theme preferences written by older versions were stored as plain strings.
    if (key === 'theme' && ['light', 'dark', 'system'].includes(v)) return v as T;
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export function savePref(key: string, value: unknown) {
  try {
    localStorage.setItem(`ne.${key}`, JSON.stringify(value));
  } catch {
    // storage unavailable: preferences just don't persist
  }
}

/** A shortcut label for this platform: ⌘K on macOS, Ctrl K elsewhere. */
export const keys = (k: string) => (isMac ? `⌘${k}` : `Ctrl ${k}`);

/** Structural equality for plain JSON-like values (cards, style sheets). Undefined keys count as absent. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra).filter((k) => ra[k] !== undefined);
  const kb = Object.keys(rb).filter((k) => rb[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && deepEqual(ra[k], rb[k]));
}
