import type { ReactNode } from 'react';
import { ProseDiff } from './diff';

type Change = { target: { kind: string; id: string }; before: string; after: string };
type FieldChange = { path: string[]; before: unknown; after: unknown };

const LABELS: Record<string, string> = {
  title: 'Название', summary: 'Описание', description: 'Описание', name: 'Имя',
  statement: 'Формулировка факта', characters: 'Персонажи', locations: 'Места',
  purpose: 'Задача сцены', outcome: 'Результат сцены', beats: 'Ход сцены',
  length: 'Объём сцены',
  pov: 'Персонаж, через которого показана сцена', time: 'Время', location: 'Место',
  unsaid: 'Невысказанное', ending: 'Завершение', narrative_mode: 'Повествовательный режим',
  role: 'Роль', aliases: 'Другие имена', pronouns: 'Местоимения', age: 'Возраст',
  background: 'Предыстория', appearance: 'Внешность', personality: 'Характер',
  want: 'Желание', wants: 'Желание', need: 'Потребность', wound: 'Уязвимость',
  lie: 'Ошибочное убеждение', arc: 'Развитие персонажа', traits: 'Черты характера',
  relationships: 'Отношения', relationship: 'Связь', knows: 'Что знает',
  feels: 'Отношение к другим персонажам', alive: 'Жив',
  speech_patterns: 'Особенности речи', vocabulary: 'Словарь', rhythm: 'Ритм речи',
  register: 'Речевой регистр', avoid: 'Чего избегать', sample_lines: 'Примеры реплик',
  diction: 'Выбор слов', syntax: 'Построение фраз', tics: 'Речевые привычки',
  threads_touched: 'Сюжетные линии сцены', threads: 'Сюжетные линии',
  plot_points: 'Поворотные точки', involves: 'Участники', position: 'Место в сюжете',
  act: 'Акт', chapter: 'Глава', scenes: 'Сцены', scene: 'Сцена',
  setup_scene: 'Сцена завязки', payoff_scene: 'Сцена развязки',
  setup_chapter: 'Глава завязки', payoff_chapter: 'Глава развязки',
  sets_up: 'Подготовленные завязки', pays_off: 'Раскрытые завязки',
  reveals: 'Раскрытые факты', mentions: 'Упоминания фактов', deltas: 'Изменения состояния',
  learns: 'Узнаёт', forgets: 'Забывает', character: 'Персонаж', fact: 'Факт',
  facts: 'Факты', subject: 'Кто', predicate: 'Связь', object: 'С чем', confidence: 'Уверенность',
  reader_reveals: 'Что раскрыто читателю', knowledge_gained: 'Полученные знания',
  knowledge_evidence: 'Подтверждения знаний', evidence: 'Подтверждение в тексте',
  contradictions: 'Расхождения', card_says: 'По плану', prose_says: 'В тексте',
  field: 'Поле', events: 'События', when: 'Когда', obligations: 'Завязки и обещания',
  notes: 'Заметки', near: 'Рядом', atmosphere: 'Атмосфера',
  premise: 'Замысел', themes: 'Темы', tone: 'Тон', ending_type: 'Тип финала',
  hard_rules: 'Обязательные условия', approved: 'Утверждено', locked: 'Закреплено',
  status: 'Статус', stage: 'Этап', lock: 'Блокировка', kind: 'Тип',
  planned_scenes: 'Запланировано сцен', round: 'Редакция', stories: 'Исходные истории',
  word_count: 'Число слов', private_until_revealed: 'Скрыт до раскрытия',
  draft_source: 'Источник в черновике', retired: 'Больше не подтверждён черновиком',
  extracted_from: 'Версия прочитанного текста', generated_from: 'Версия исходной карточки',
  last_extracted: 'Версия последнего анализа', prose_hash: 'Версия текста',
  id: 'Идентификатор', origin: 'Источник', provenance: 'Происхождение',
};

const ENUMS: Record<string, Record<string, string>> = {
  length: { book: 'По настройкам книги', short: 'Короткая — 500–900 слов' },
  status: { draft: 'Черновик', approved: 'Утверждено', locked: 'Заблокировано', planned: 'Запланировано', open: 'Открыто', paid: 'Раскрыто', dropped: 'Снято' },
  lock: { none: 'Нет', card: 'Карточка', prose: 'Текст', both: 'Карточка и текст' },
  predicate: { knows: 'знает', mentions: 'упоминает', located_at: 'находится', feels: 'чувствует', wants: 'хочет', dies: 'погибает', event: 'событие' },
};

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const equal = (a: unknown, b: unknown): boolean => {
  if (record(a) && record(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every(key => equal(a[key], b[key]));
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]));
  return a === b;
};

function changedFields(before: unknown, after: unknown, path: string[] = []): FieldChange[] {
  if (equal(before, after)) return [];
  if ((record(before) || before === undefined) && (record(after) || after === undefined)) {
    const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
    if (keys.size) return [...keys].flatMap(key => changedFields(before?.[key], after?.[key], [...path, key]));
  }
  return [{ path, before, after }];
}

function label(path: string[]) {
  return path.map(key => LABELS[key] ?? key.replaceAll('_', ' ')).join(' → ') || 'Содержимое';
}

function Value({ value, field }: { value: unknown; field?: string }): ReactNode {
  if (value === undefined) return <span className="faint">Не задано</span>;
  if (value === null || value === '' || Array.isArray(value) && !value.length || record(value) && !Object.keys(value).length)
    return <span className="faint">Пусто</span>;
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
  if (typeof value === 'number') return value.toLocaleString('ru-RU');
  if (typeof value === 'string') return <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{ENUMS[field ?? '']?.[value] ?? value}</span>;
  if (Array.isArray(value)) return <ol style={{ margin: 0, paddingLeft: 20 }}>{value.map((item, index) => <li key={index}><Value value={item} field={field} /></li>)}</ol>;
  if (record(value)) return <dl style={{ margin: 0 }}>{Object.entries(value).map(([key, item]) => <div key={key} style={{ marginBottom: 8 }}><dt className="faint">{label([key])}</dt><dd style={{ margin: 0 }}><Value value={item} field={key} /></dd></div>)}</dl>;
  return String(value);
}

function Fields({ fields }: { fields: FieldChange[] }) {
  return <>{fields.map(field => <section key={field.path.join('.')}>
    <div className="section-title" style={{ padding: '12px 18px 0' }}>{label(field.path)}</div>
    <div className="project-change-columns">
      <div><h3>Сейчас</h3><Value value={field.before} field={field.path.at(-1)} /></div>
      <div><h3>После изменения</h3><Value value={field.after} field={field.path.at(-1)} /></div>
    </div>
  </section>)}</>;
}

/** Review the changed values, rather than asking the author to inspect JSON or
 * repeatedly scan unchanged scene lists. Technical revisions remain inspectable. */
export function ProjectChangeContent({ change }: { change: Change }) {
  if (change.target.kind === 'prose') return <div className="project-prose-change"><ProseDiff before={change.before} after={change.after} /></div>;
  let before: unknown, after: unknown;
  try {
    before = change.before === '' ? undefined : JSON.parse(change.before);
    after = change.after === '' ? undefined : JSON.parse(change.after);
  } catch {
    return <Fields fields={[{ path: [], before: change.before || undefined, after: change.after || undefined }]} />;
  }
  const fields = changedFields(before, after);
  const technical = (field: FieldChange) => /^(?:id|hash|.*_hash|extracted_from|generated_from|last_extracted)$/.test(field.path.at(-1) ?? '');
  const visible = fields.filter(field => !technical(field));
  const metadata = fields.filter(technical);
  return <>
    <Fields fields={visible} />
    {metadata.length > 0 && <details style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
      <summary style={{ cursor: 'pointer', padding: '0 18px 10px' }}>Служебные сведения</summary>
      <Fields fields={metadata} />
    </details>}
  </>;
}
