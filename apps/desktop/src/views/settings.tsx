import { useEffect, useState } from 'react';
import { BookOpen, Check, Cpu, Download, Mic, Palette, RotateCcw, ScrollText, Type, Waves, FolderOpen } from 'lucide-react';
import { get, put } from '../lib/api';
import { useApp } from '../lib/app';
import type { Book } from '../lib/types';
import { loadPref, money, savePref } from '../lib/util';
import { Badge, Button, Field, Segmented } from '../components/ui';
import { WritingSettings } from './writing-settings';
import { StyleSettings } from './style-settings';
import { ApiKeyCard } from '../components/api-key';
import { VoiceSettings } from './voice-settings';
import { NarratorSettings } from './narrator-settings';
import { useDraft } from '../hooks/use-draft';
import { useUnsavedChanges } from '../lib/unsaved';
import { useConfirm } from '../components/confirm';
import { BASE_MODELS, CODEX_MODELS, DEFAULT_AGENT_EFFORT, DEFAULT_AGENT_TIERS, HYBRID_E, modelForTier, bookLanguage } from '@quillgon/core/schemas';

const TABS = [
  { id: 'book', label: 'Книга', icon: BookOpen },
  { id: 'narrator', label: 'Рассказчик', icon: ScrollText },
  { id: 'models', label: 'ИИ и расход', icon: Cpu },
  { id: 'writing', label: 'Написание', icon: ScrollText },
  { id: 'style', label: 'Стиль', icon: Type },
  { id: 'voice', label: 'Диктовка', icon: Mic },
  { id: 'prompts', label: 'Инструкции ИИ (расширенные)', icon: ScrollText },
  { id: 'appearance', label: 'Внешний вид', icon: Palette },
] as const;

export function SettingsView({ tab }: { tab?: string }) {
  const { project: p, go } = useApp();
  const tabs = TABS.filter((t) => p?.film
    ? ['models', 'prompts', 'appearance'].includes(t.id)
    : !['writing', 'narrator'].includes(t.id) || p?.book.kind === 'novel');
  const current = tabs.some((t) => t.id === tab) ? tab! : tabs[0].id;
  if (!p) return null;
  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-head">
          <div>
            <h1>Настройки</h1>
            <p className="sub">{p.film ? 'Manage model choices, costs and screenplay instructions.' : 'Make this space your own. Manage your book, writing style, and preferences.'}</p>
          </div>
        </div>
        <div className="settings-layout">
          <nav className="settings-nav list" aria-label="Настройки">
            {tabs.map((t) => (
              <button key={t.id} className="nav-item" aria-current={current === t.id ? 'page' : undefined} onClick={() => go('settings', t.id)}>
                <t.icon /> <span className="label">{t.label}</span>
              </button>
            ))}
          </nav>
          <div>
            {current === 'book' && <BookSettings key={p.dir + ':' + p.branches.current} />}
            {current === 'narrator' && <NarratorSettings key={p.dir + ':' + p.branches.current} />}
            {current === 'models' && <ModelSettings />}
            {current === 'writing' && <WritingSettings key={p.dir} />}
            {current === 'style' && <StyleSettings />}
            {current === 'voice' && <VoiceSettings />}
            {current === 'prompts' && <PromptSettings key={p.dir + ':' + p.branches.current} />}
            {current === 'appearance' && <Appearance />}
          </div>
        </div>
      </div>
    </div>
  );
}

function useSaver() {
  const { toast, refresh, markSaved } = useApp();
  return async (fn: () => Promise<unknown>, msg = 'Сохранено') => {
    try {
      await fn();
      markSaved();
      toast({ kind: 'success', message: msg });
      refresh();
    } catch (e) {
      toast({ kind: 'error', message: 'Не сохранено', detail: (e as Error).message });
    }
  };
}

function BookSettings() {
  const { project: p, go } = useApp();
  const save = useSaver();
  const { value: b, set: setB, dirty } = useDraft<Book>(p!.book);
  useUnsavedChanges(dirty, 'настройки книги');
  return (
    <div className="stack lg">
      <div className="card stack lg">
        <Field label="Название">
          <input className="input" value={b.title} onChange={(e) => setB({ ...b, title: e.target.value })} />
        </Field>
        <div className="grid-2">
          <Field label="Жанр">
            <input className="input" value={b.genre} onChange={(e) => setB({ ...b, genre: e.target.value })} />
          </Field>
          <Field label="Целевой объём (слов)">
            <input className="input num" type="number" step={1000} value={b.target_words} onChange={(e) => setB({ ...b, target_words: Number(e.target.value) })} />
          </Field>
          <Field label="Язык книги" hint="Определяет язык моделей, редактуру и правила пунктуации.">
            <select className="select" value={bookLanguage(b)} onChange={(e) => setB({ ...b, language: e.target.value as Book['language'] })}>
              <option value="ru-RU">Русский</option>
              <option value="en">English</option>
            </select>
          </Field>
          <Field label="Точка зрения">
            <select className="select" value={b.pov_mode} onChange={(e) => setB({ ...b, pov_mode: e.target.value as Book['pov_mode'] })}>
              <option value="first">Первое лицо</option>
              <option value="third-limited">Третье лицо, ограниченная перспектива</option>
              <option value="third-omniscient">Третье лицо, всеведущий рассказчик</option>
              <option value="multiple">Несколько точек зрения</option>
              <option value="custom">Авторская перспектива</option>
            </select>
          </Field>
          <Field label="Время повествования">
            <select className="select" value={b.tense} onChange={(e) => setB({ ...b, tense: e.target.value as Book['tense'] })}>
              <option value="past">Прошедшее</option>
              <option value="present">Настоящее</option>
            </select>
          </Field>
        </div>
        {b.kind === 'novel' && <>
          <div className="section-title">Рассказчик и авторская перспектива</div>
          <div className="grid-2">
            <Field label="Дистанция рассказчика">
              <select className="select" value={b.narration?.distance ?? 'custom'} onChange={(e) => setB({ ...b, narration: { ...b.narration, distance: e.target.value as NonNullable<Book['narration']>['distance'] } })}>
                <option value="custom">По профилю автора</option>
                <option value="close">Близкая</option><option value="medium">Средняя</option><option value="distant">Отстранённая</option>
              </select>
            </Field>
            <Field label="Смена точки зрения">
              <select className="select" value={b.narration?.allow_pov_switch ?? 'custom'} onChange={(e) => setB({ ...b, narration: { ...b.narration, allow_pov_switch: e.target.value as NonNullable<Book['narration']>['allow_pov_switch'] } })}>
                <option value="custom">По профилю автора</option>
                <option value="scene">Между сценами</option><option value="chapter">Между главами</option><option value="within-scene">Внутри сцены</option>
              </select>
            </Field>
          </div>
          <Field label="Дополнительные инструкции рассказчика" hint="Короткие правила в book.yaml. Основной развёрнутый профиль narrator.md редактируется на вкладке «Рассказчик». Не дублируйте правила в обоих местах.">
            <textarea className="textarea" rows={8} maxLength={8000} value={b.narration?.profile ?? ''} onChange={(e) => setB({ ...b, narration: { ...b.narration, profile: e.target.value } })} placeholder="Рассказчик, его голос, ограничения, правила повествования…" />
          </Field>
          <div className="row">
            <Button icon={<ScrollText />} onClick={() => go('settings', 'narrator')}>Редактировать narrator.md</Button>
            <span className="muted">{p!.book.narration?.narrator_profile === 'narrator.md' ? 'Профиль подключён' : 'Профиль не подключён'}</span>
          </div>
        </>}
        {bookLanguage(b) === 'ru-RU' && <>
          <div className="section-title">Русская орфография и оформление</div>
          <div className="grid-2">
            <Field label="Прямая речь">
              <select className="select" value={b.orthography?.dialogue_format ?? 'dash'} onChange={(e) => setB({ ...b, orthography: { ...b.orthography, dialogue_format: e.target.value as NonNullable<Book['orthography']>['dialogue_format'] } })}>
                <option value="dash">Тире — с новой строки</option><option value="quotes">Кавычки «ёлочки»</option>
              </select>
            </Field>
            <Field label="Буква ё">
              <select className="select" value={b.orthography?.yo_policy ?? 'where-needed'} onChange={(e) => setB({ ...b, orthography: { ...b.orthography, yo_policy: e.target.value as NonNullable<Book['orthography']>['yo_policy'] } })}>
                <option value="where-needed">При необходимости</option><option value="always">Всегда по норме</option><option value="optional">По авторским образцам</option>
              </select>
            </Field>
          </div>
          <p className="muted">Русская пунктуация сохраняется при генерации и редактуре. Внешние кавычки — «ёлочки», вложенные — „лапки“. Орфографические правила передаются модели.</p>
        </>}
        <div className="section-title">Локальная проверка грамматики</div>
        <Field label="LanguageTool" hint="Необязательно. Запустите собственный локальный сервер, облачные запросы не выполняются. Проверка не расходует квоту Codex и не переписывает текст.">
          <select className="select" value={b.orthography?.checker ?? 'off'} onChange={(e) => setB({ ...b, orthography: { ...b.orthography, checker: e.target.value as NonNullable<Book['orthography']>['checker'] } })}>
            <option value="off">Выключено</option><option value="languagetool">Локальный LanguageTool</option>
          </select>
        </Field>
        {b.orthography?.checker === 'languagetool' && <Field label="Порт на 127.0.0.1" hint="Пользовательские термины: style/dictionary.yaml">
          <input className="input num" type="number" min={1024} max={65535} value={b.orthography?.languagetool_port ?? 8081} onChange={(e) => setB({ ...b, orthography: { ...b.orthography, languagetool_port: Number(e.target.value) } })} />
        </Field>}
        <div>
          <Button variant="primary" icon={<Check />} onClick={() => save(() => put('/book', { book: b }))}>
            Сохранить
          </Button>
        </div>
      </div>
      {p!.life && <LifeSettingsCard />}
      <div className="card stack">
        <div className="card-head">
          <Waves size={16} />
          <h3>Связанные изменения</h3>
        </div>
        <div className="grid-3">
          <Field label="Глубина поиска связей" hint="1 — прямые ссылки; 2 — также сюжетные линии и состояния персонажей.">
            <select className="select" value={b.ripple.hop_limit} onChange={(e) => setB({ ...b, ripple: { ...b.ripple, hop_limit: Number(e.target.value) } })}>
              {[1, 2, 3].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </Field>
          <Field label="Предел каскада" hint="Число раундов перед остановкой и формированием отчёта.">
            <input className="input num" type="number" min={1} max={10} value={b.ripple.round_cap} onChange={(e) => setB({ ...b, ripple: { ...b.ripple, round_cap: Number(e.target.value) } })} />
          </Field>
          <Field label="Порог сходства" hint="Для поиска связанных сцен (глубина 3).">
            <input className="input num" type="number" step={0.02} min={0} max={1} value={b.ripple.similarity_threshold} onChange={(e) => setB({ ...b, ripple: { ...b.ripple, similarity_threshold: Number(e.target.value) } })} />
          </Field>
        </div>
        <div>
          <Button icon={<Check />} onClick={() => save(() => put('/book', { book: b }))}>
            Сохранить
          </Button>
        </div>
      </div>
      <div className="card stack">
        <div className="card-head">
          <FolderOpen size={16} />
          <h3>Файлы</h3>
        </div>
        <p className="mono muted">{p!.dir}</p>
        <div className="btn-row">
          <Button icon={<Download />} onClick={() => save(() => get('/export?format=md'), 'Экспортировано в export/')}>
            Экспорт Markdown
          </Button>
          <Button icon={<Download />} onClick={() => save(() => get('/export?format=docx'), 'Экспортировано в .docx')}>
            Экспорт .docx
          </Button>
          <Button icon={<Download />} onClick={() => save(() => get('/export?format=epub'), 'Экспортировано в .epub')}>
            Экспорт .epub
          </Button>
        </div>
        <span className="faint">Для .docx и .epub необходим Pandoc.</span>
      </div>
    </div>
  );
}

const TIERS = ['frontier', 'mid', 'small', 'reader'] as const;
const AGENTS = ['muse', 'interviewer', 'planner', 'writer', 'editor', 'reviser', 'extractor', 'humaniser', 'judge', 'critic', 'reader', 'continuity', 'scribe', 'ghostwriter', 'interviewee'] as const;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const AGENT_LABEL_RU: Record<(typeof AGENTS)[number], string> = {
  muse: 'Генератор идей', interviewer: 'Интервьюер', planner: 'Планировщик', writer: 'Писатель', editor: 'Редактор',
  reviser: 'Переработка', extractor: 'Извлечение фактов', humaniser: 'Литературная правка',
  judge: 'Судья', critic: 'Критик', reader: 'Читатель', continuity: 'Проверка канона',
  scribe: 'Обработка диктовки', ghostwriter: 'Помощник по мемуарам', interviewee: 'Тестовый собеседник',
};
const EFFORT_LABEL_RU: Record<(typeof EFFORTS)[number], string> = { low: 'Низкая', medium: 'Средняя', high: 'Высокая', xhigh: 'Очень высокая', max: 'Максимальная' };

function ModelSettings() {
  const { project: p } = useApp();
  const save = useSaver();
  const [b, setB] = useState<Book>(p!.book);
  const [goalBudget, setGoalBudget] = useState(String(p!.book.writing?.goal_token_budget ?? 64000));
  useEffect(() => {
    setB(p!.book);
    setGoalBudget(String(p!.book.writing?.goal_token_budget ?? 64000));
  }, [p!.book]);
  const defaults = b.kind === 'novel' ? HYBRID_E.models : BASE_MODELS;
  const tier = (t: (typeof TIERS)[number]) => modelForTier(b.models, t);
  const setTier = (t: (typeof TIERS)[number], patch: object) => setB({ ...b, models: { ...b.models, [t]: { ...tier(t), ...patch } } });
  const offline = tier('frontier').provider === 'offline';
  const openAI = TIERS.every((t) => tier(t).provider === 'openai');
  const hybrid = b.kind === 'novel' && openAI && !b.models.writer
    && b.agents.extractor === HYBRID_E.agents.extractor && Object.keys(b.agents).length === 1
    && !Object.keys(b.efforts).length
    && TIERS.every((t) => tier(t).model === defaults[t].model && tier(t).effort === defaults[t].effort);
  const usesAnthropic = TIERS.some((t) => tier(t).provider === 'anthropic');
  const goalAgents = (['writer', 'reviser'] as const).filter((agent) => {
    const config = agent === 'writer' && b.models.writer ? b.models.writer : tier(b.agents[agent] ?? DEFAULT_AGENT_TIERS[agent]);
    return config.provider === 'codex';
  });
  const goalMode = b.writing?.goal_mode ?? 'normal';
  const goalBudgetNumber = Number(goalBudget);
  const goalBudgetValid = Number.isInteger(goalBudgetNumber) && goalBudgetNumber >= 8000 && goalBudgetNumber <= 1000000;
  // One dial for thinking time; "custom" when the models have been set one by one.
  const base = (t: (typeof TIERS)[number]) => (tier(t).provider === 'codex' ? CODEX_MODELS : defaults)[t].effort ?? 'medium';
  const thinking = TIERS.every((t) => (tier(t).effort ?? 'medium') === base(t)) ? 'standard' : TIERS.every((t) => tier(t).effort === 'low') ? 'low' : TIERS.every((t) => tier(t).effort === 'high') ? 'high' : 'custom';
  return (
    <div className="stack lg">
      <ApiKeyCard provider="openai" />
      {usesAnthropic && <ApiKeyCard provider="anthropic" />}
      <div className="card stack">
        <div className="row">
          <h3 className="grow">Источник моделей ИИ</h3>
          <Segmented
            value={offline ? 'offline' : TIERS.every((t) => tier(t).provider === 'codex') ? 'codex' : openAI ? 'live' : 'custom'}
            options={[
              { value: 'live', label: 'OpenAI, собственный ключ' },
              { value: 'codex', label: 'Подписка ChatGPT (Codex)' },
              { value: 'offline', label: 'Демонстрационный режим' },
            ]}
            onChange={(v) => {
              if (v === 'live' && b.kind === 'novel') {
                if (!openAI) setB({ ...b, ...HYBRID_E });
                return;
              }
              const models = Object.fromEntries(TIERS.map((t) => [t, v === 'offline' ? { provider: 'offline', model: 'offline', price_in: 0, price_out: 0 } : v === 'codex' ? CODEX_MODELS[t] : defaults[t]]));
              setB({ ...b, models, agents: hybrid ? {} : b.agents });
            }}
          />
        </div>
        <p className="muted">
          {offline
            ? 'Демонстрационный режим без ИИ и расходов: используется тестовый текст.'
            : TIERS.every((t) => tier(t).provider === 'codex')
              ? 'Используется подписка ChatGPT. Выполните codex login на этом компьютере. Действуют лимиты подписки, без отдельной оплаты за запросы.'
              : 'Quillgon использует указанный ключ OpenAI. Оплата по фактическому расходу.'}
        </p>
        {openAI && b.kind === 'novel' && (
          <div className="row wrap">
            <p className="muted grow">
              Hybrid E использует Sol для планирования, написания, переработки, вычитки и проверки; Terra — для литературной правки, Luna — для фиксации фактов.
              {!hybrid && ' При сохранении будут сброшены модели, назначения агентов и уровни рассуждений этой книги.'}
            </p>
            {hybrid
              ? <Badge kind="accent">Hybrid E</Badge>
              : <Button icon={<RotateCcw />} onClick={() => setB({ ...b, ...HYBRID_E })}>Использовать Hybrid E</Button>}
          </div>
        )}
        {!offline && (
          <Field label="Глубина рассуждений ИИ" hint="Глубокие рассуждения требуют больше времени и ресурсов. Стандарт подходит большинству книг.">
            <Segmented
              value={thinking}
              options={[
                { value: 'low', label: 'Быстрее' },
                { value: 'standard', label: 'Стандарт' },
                { value: 'high', label: 'Тщательнее' },
                ...(thinking === 'custom' ? [{ value: 'custom', label: 'Свои настройки' }] : []),
              ]}
              onChange={(v) => {
                if (v === 'custom') return;
                const models = Object.fromEntries(TIERS.map((t) => [t, { ...tier(t), effort: v === 'standard' ? base(t) : v }]));
                setB({ ...b, models: { ...b.models, ...models } as Book['models'] });
              }}
            />
          </Field>
        )}
        <Field
          label="Как ИИ следует планам сцен"
          hint={(b.writing?.plan_use ?? 'freely') === 'freely' ? 'ИИ получает цель, результат и необходимые раскрытия сцены, а способ выбирает сам. В тестах это улучшило качество текста.' : 'ИИ последовательно выполняет пункты плана. Выберите этот режим, если хотите сохранить самостоятельно разработанный порядок.'}
        >
          <Segmented
            value={b.writing?.plan_use ?? 'freely'}
            options={[
              { value: 'freely', label: 'Свободное написание' },
              { value: 'closely', label: 'Строго по плану' },
            ]}
            onChange={(v) => setB({ ...b, writing: { ...b.writing, plan_use: v as 'freely' | 'closely' } })}
          />
        </Field>
        {!offline && <div className="goal-settings stack">
          <Field label="Режим работы автора и редактора" hint="Goal задаёт цель для написания и переработки (Writer и Reviser). Codex может продолжать работу в пределах заданного бюджета токенов.">
            <div className="segmented">
              <button type="button" aria-pressed={goalMode === 'normal'} onClick={() => setB({ ...b, writing: { ...b.writing, goal_mode: 'normal' } })}>Обычный</button>
              <button
                type="button" aria-pressed={goalMode === 'persistent'} disabled={goalAgents.length === 0}
                title={goalAgents.length === 0 ? 'Выберите Codex для писателя или редактора в настройках моделей' : undefined}
                onClick={() => setB({ ...b, writing: { ...b.writing, goal_mode: 'persistent', goal_token_budget: goalBudgetValid ? goalBudgetNumber : 64000 } })}
              >Goal / Persistent</button>
            </div>
          </Field>
          <p className="hint">
            {goalAgents.length > 0
              ? `Применяется к агентам на Codex: ${goalAgents.join(', ')}. Если выбранная модель поддерживает глубину persistent, она включится автоматически; иначе Goal использует текущую глубину рассуждений.`
              : 'Доступно для моделей Codex. Выберите «Подписка ChatGPT (Codex)» или назначьте Codex писателю и редактору в расширенных настройках.'}
          </p>
          {goalMode === 'persistent' && <Field label="Бюджет токенов на цель" hint="От 8 000 до 1 000 000 токенов на один запуск. Больше бюджет — дольше возможная работа и выше расход лимитов подписки. Остановить запрос можно в панели «Ход работы ИИ».">
            <input
              className="input goal-budget" type="number" min={8000} max={1000000} step={1000}
              value={goalBudget} aria-invalid={!goalBudgetValid}
              onChange={(e) => {
                const raw = e.target.value;
                setGoalBudget(raw);
                const value = Number(raw);
                if (Number.isInteger(value) && value >= 8000 && value <= 1000000) setB({ ...b, writing: { ...b.writing, goal_token_budget: value } });
              }}
            />
          </Field>}
          {goalMode === 'persistent' && !goalBudgetValid && <p className="hint" role="alert">Введите целое число от 8 000 до 1 000 000.</p>}
        </div>}
        {offline && <div className="banner warning" style={{ marginBottom: 0 }}><Cpu /><div className="banner-body"><span className="banner-title">Офлайн-модели</span><span>Демонстрационный текст. Без API-запросов и расходов.</span></div></div>}
        {!offline && (
        <details className="advanced">
          <summary>Расширенные настройки: выбор моделей</summary>
          <div className="stack">
          <p className="muted">Каждая задача использует одну из четырёх групп. Одну модель можно назначить нескольким группам. Цены указаны в долларах за миллион токенов.</p>
        {TIERS.map((t) => {
            const m = tier(t);
            return (
              <div key={t} className="grid-3" style={{ gridTemplateColumns: '100px 1.4fr 1fr 1fr 1fr', alignItems: 'end' }}>
                <div style={{ paddingBottom: 8 }}>
                  <Badge kind="outline">{t}</Badge>
                </div>
                <Field label="Модель">
                  <input className="input mono" value={m.model} placeholder={m.provider === 'codex' ? 'Account default' : 'Model ID'} onChange={(e) => setTier(t, { model: e.target.value })} />
                </Field>
                <Field label="Провайдер">
                  <select className="select" value={m.provider} onChange={(e) => setTier(t, e.target.value === 'codex' ? CODEX_MODELS[t] : e.target.value === 'openai' ? defaults[t] : { provider: e.target.value, model: e.target.value === 'anthropic' ? 'claude-sonnet-5-5' : '', effort: undefined, base_url: undefined, api_key_env: undefined, price_in: 0, price_out: 0 })}>
                    <option value="openai">OpenAI Responses API</option>
                    <option value="codex">Подписка Codex</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="openai-compatible">Совместимый с OpenAI</option>
                  </select>
                </Field>
                <Field label="Глубина рассуждений">
                  <select className="select" value={m.effort ?? 'medium'} onChange={(e) => setTier(t, { effort: e.target.value })}>
                    {['low', 'medium', 'high', 'xhigh', 'max'].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </Field>
                <Field label="$ / млн токенов: вход · выход">
                  <div className="row">
                    <input className="input num" type="number" step={0.1} disabled={m.provider === 'codex'} value={m.provider === 'codex' ? 0 : m.price_in ?? 0} onChange={(e) => setTier(t, { price_in: Number(e.target.value) })} />
                    <input className="input num" type="number" step={0.1} disabled={m.provider === 'codex'} value={m.provider === 'codex' ? 0 : m.price_out ?? 0} onChange={(e) => setTier(t, { price_out: Number(e.target.value) })} />
                  </div>
                </Field>
                {(m.provider === 'openai-compatible' || m.provider === 'openai' || m.provider === 'anthropic') && (
                  <>
                    <div />
                    <Field label="Адрес API">
                      <input className="input mono" value={m.base_url ?? ''} onChange={(e) => setTier(t, { base_url: e.target.value })} placeholder="https://api.example.com/v1" />
                    </Field>
                    <Field label="Переменная ключа (расширенные)" hint="Оставьте пустым для использования ключа выше. Указывайте только имя переменной окружения, не сам ключ.">
                      <input className="input mono" value={m.api_key_env ?? ''} onChange={(e) => setTier(t, { api_key_env: e.target.value })} placeholder={m.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'} />
                    </Field>
                  </>
                )}
              </div>
            );
          })}
          <>
            <div className="section-title">Модели и глубина рассуждений по агентам</div>
            <div className="grid-3">
              {AGENTS.filter((a) => p?.film ? ['planner', 'writer', 'reader', 'reviser', 'judge'].includes(a) : p?.life ? a !== 'editor' : a !== 'ghostwriter' && a !== 'interviewee').map((a) => (
                <Field key={a} label={`${AGENT_LABEL_RU[a]} (${a})`}>
                  <div className="row">
                    <select className="select" aria-label={`${AGENT_LABEL_RU[a]}: группа модели`} value={b.agents[a] ?? DEFAULT_AGENT_TIERS[a]} onChange={(e) => setB({ ...b, agents: { ...b.agents, [a]: e.target.value as never } })}>
                      {TIERS.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                    <select
                      className="select"
                      aria-label={`${AGENT_LABEL_RU[a]}: глубина рассуждений`}
                      value={b.efforts?.[a] ?? ''}
                      onChange={(e) => {
                        const efforts = { ...(b.efforts ?? {}) } as Record<string, string>;
                        if (e.target.value) efforts[a] = e.target.value;
                        else delete efforts[a];
                        setB({ ...b, efforts: efforts as Book['efforts'] });
                      }}
                    >
                      <option value="">{DEFAULT_AGENT_EFFORT[a] ? `${DEFAULT_AGENT_EFFORT[a]} (по умолчанию)` : 'Настройка группы'}</option>
                      {EFFORTS.map((x) => (
                        <option key={x} value={x}>
                          {EFFORT_LABEL_RU[x]} ({x})
                        </option>
                      ))}
                    </select>
                  </div>
                </Field>
              ))}
            </div>
            <p className="muted">Глубина рассуждений влияет на время и расход ресурсов. Судье обычно достаточно low, а писателю — medium, поскольку план сцены уже готов.</p>
            <div className="section-title">Отдельная модель писателя (необязательно)</div>
            <p className="muted">Модель только для написания сцен вместо общей группы писателя. Например, специализированная литературная модель. Оставьте поле пустым для использования группы.</p>
            <div className="grid-3" style={{ alignItems: 'end' }}>
              <Field label="Модель">
                <input
                  className="input mono"
                  value={b.models.writer?.model ?? ''}
                  placeholder="Использовать группу писателя"
                  onChange={(e) => {
                    const { writer: prev, ...rest } = b.models;
                    setB({ ...b, models: e.target.value ? { ...rest, writer: { provider: 'openai-compatible', price_in: 0, price_out: 0, ...(prev ?? {}), model: e.target.value } } : rest });
                  }}
                />
              </Field>
              <Field label="Адрес API">
                <input className="input mono" disabled={!b.models.writer} value={b.models.writer?.base_url ?? ''} placeholder="http://localhost:8080/v1" onChange={(e) => b.models.writer && setB({ ...b, models: { ...b.models, writer: { ...b.models.writer, base_url: e.target.value || undefined } } })} />
              </Field>
              <Field label="Переменная ключа">
                <input className="input mono" disabled={!b.models.writer} value={b.models.writer?.api_key_env ?? ''} placeholder="Не требуется для локального сервера" onChange={(e) => b.models.writer && setB({ ...b, models: { ...b.models, writer: { ...b.models.writer, api_key_env: e.target.value || undefined } } })} />
              </Field>
            </div>
          </>
          </div>
        </details>
        )}
        <div>
          <Button variant="primary" icon={<Check />} disabled={!offline && goalMode === 'persistent' && !goalBudgetValid} onClick={() => save(() => put('/book', { book: b }))}>
            Сохранить
          </Button>
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h3>Расход</h3>
          <Badge kind="accent">{money(p!.costs.total_usd)} spent</Badge>
        </div>
        <table className="table" style={{ boxShadow: 'none' }}>
          <thead>
            <tr>
              <th>Осталось выполнить</th>
              <th>Модель</th>
              <th style={{ textAlign: 'right' }}>Вызовы</th>
              <th style={{ textAlign: 'right' }}>Оценка</th>
            </tr>
          </thead>
          <tbody>
            {p!.estimate.lines.map((l) => (
              <tr key={l.stage} style={{ cursor: 'default' }}>
                <td>{l.stage}</td>
                <td className="mono muted">{l.model}</td>
                <td className="num" style={{ textAlign: 'right' }}>{l.calls}</td>
                <td className="num" style={{ textAlign: 'right' }}>{money(l.cost_usd)}</td>
              </tr>
            ))}
            <tr style={{ cursor: 'default' }}>
              <td colSpan={3}>
                <strong>Всего до завершения</strong>
              </td>
              <td className="num" style={{ textAlign: 'right' }}>
                <strong>{money(p!.estimate.total_usd)}</strong>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PromptSettings() {
  const { project: p, go, toast, markSaved, refresh } = useApp();
  const confirm = useConfirm();
  type Prompt = { name: string; text: string; builtin: string; overridden: boolean };
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [sel, setSel] = useState('writer');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cur = prompts.find((x) => x.name === sel);
  const dirty = !!cur && text !== cur.text;
  useUnsavedChanges(dirty || busy, 'промпты агентов');

  const load = async (name: string) => {
    const ps = await get<Prompt[]>('/prompts');
    const chosen = ps.find((x) => x.name === name) ?? ps[0];
    setPrompts(ps);
    setSel(chosen?.name ?? 'writer');
    setText(chosen?.text ?? '');
    setError('');
  };
  useEffect(() => {
    let cancelled = false;
    get<Prompt[]>('/prompts').then((ps) => {
      if (cancelled) return;
      const chosen = ps.find((x) => x.name === 'writer') ?? ps[0];
      setPrompts(ps);
      setSel(chosen?.name ?? 'writer');
      setText(chosen?.text ?? '');
    }).catch((e: Error) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, []);
  const select = async (name: string) => {
    if (name === sel) return;
    if (dirty && !await confirm({ title: 'Отменить правки промпта?', message: 'Несохранённые изменения текущего промпта будут потеряны.', confirmLabel: 'Переключиться' })) return;
    setSel(name);
    setText(prompts.find((x) => x.name === name)?.text ?? '');
    setError('');
  };
  const save = async (reset = false) => {
    if (!cur) return;
    if (reset && !await confirm({ title: 'Восстановить встроенный промпт?', message: 'Пользовательский файл этого агента будет удалён, снова будет использоваться встроенный промпт.', confirmLabel: 'Восстановить' })) return;
    setBusy(true);
    try {
      await put(`/prompts/${sel}`, reset ? { reset: true } : { text });
      await load(sel);
      markSaved();
      toast({ kind: 'success', message: reset ? 'Встроенный промпт восстановлен' : 'Промпт сохранён' });
      void refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const label = (x: Prompt) => /^<!-- quillgon-agent: ([^.\r\n]+)\./.exec(x.builtin)?.[1] ?? x.name;
  return (
    <div className="card stack">
      <div className="row">
        <h3 className="grow">Промпты агентов</h3>
        <select className="select" aria-label="Агент" style={{ maxWidth: '60%', width: 320 }} value={sel} disabled={busy || !prompts.length} onChange={(e) => void select(e.target.value)}>
          {prompts.map((x) => (
            <option key={x.name} value={x.name}>
              {label(x)}{x.overridden ? ' — изменён' : ''}
            </option>
          ))}
        </select>
      </div>
      <p className="muted">В начале каждого промпта есть русский комментарий о назначении агента. Эти служебные комментарии не отправляются модели. Правки сохраняются в prompts/{sel}.md в папке книги и заменяют встроенный промпт. Замысел и обязательные правила добавляются отдельно.</p>
      {p?.book.kind === 'novel' && <div><Button icon={<ScrollText />} onClick={() => go('settings', 'narrator')}>Редактировать общий профиль рассказчика</Button></div>}
      {error && <p role="alert" className="muted">{error}</p>}
      <textarea className="textarea prompt-editor" aria-label="Текст промпта" value={text} disabled={busy || !cur} onChange={(e) => setText(e.target.value)} />
      <div className="btn-row">
        <Button variant="primary" icon={<Check />} onClick={() => void save()} disabled={busy || !dirty}>Сохранить промпт</Button>
        {cur?.overridden && <Button variant="ghost" icon={<RotateCcw />} onClick={() => void save(true)} disabled={busy}>Восстановить встроенный</Button>}
        {!prompts.length && <Button icon={<RotateCcw />} disabled={busy} onClick={() => { setBusy(true); void load(sel).catch((e: Error) => setError(e.message)).finally(() => setBusy(false)); }}>Загрузить промпты</Button>}
      </div>
    </div>
  );
}

function Appearance() {
  const [theme, setTheme] = useState<string>(() => loadPref('theme', 'system'));
  const [size, setSize] = useState<number>(() => loadPref('proseSize', 19));
  const [measure, setMeasure] = useState<number>(() => loadPref('measure', 66));
  const apply = (t: string) => {
    setTheme(t);
    savePref('theme', t);
    try {
      localStorage.setItem('ne.theme', t);
    } catch {
      // ignore
    }
    if (t === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
  };
  useEffect(() => {
    document.documentElement.style.setProperty('--prose-size', `${size}px`);
    savePref('proseSize', size);
  }, [size]);
  useEffect(() => {
    document.documentElement.style.setProperty('--prose-measure', `${measure}ch`);
    savePref('measure', measure);
  }, [measure]);
  return (
    <div className="card stack lg">
      <Field label="Тема">
        <Segmented
          value={theme}
          options={[
            { value: 'system', label: 'Системная' },
            { value: 'light', label: 'Светлая' },
            { value: 'dark', label: 'Тёмная' },
          ]}
          onChange={apply}
        />
      </Field>
      <Field label={`Prose size · ${size}px`}>
        <input type="range" min={16} max={23} value={size} onChange={(e) => setSize(Number(e.target.value))} />
      </Field>
      <Field label={`Line length · ${measure} characters`} hint="Оптимально 50–75 символов.">
        <input type="range" min={50} max={80} value={measure} onChange={(e) => setMeasure(Number(e.target.value))} />
      </Field>
      <div className="prose-readonly" style={{ maxWidth: `${measure}ch` }}>
        <p>Вода тихо плескалась у стены. Она заметила, что плачет, и не стала вытирать слёзы.</p>
      </div>
    </div>
  );
}

/** A life story's own settings: whose life, when they were born, who the book is for, how long sessions run. */
function LifeSettingsCard() {
  const { project: p } = useApp();
  const save = useSaver();
  const saved = p!.book.life;
  const [l, setL] = useState(saved);
  const savedKey = JSON.stringify(saved);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setL(saved), [savedKey]);
  return (
    <div className="card stack">
      <div className="card-head">
        <h3>История жизни</h3>
      </div>
      <div className="grid-2">
        <Field label="Год рождения" hint="Для расчёта возраста в хронологии.">
          <input className="input" value={l.born} placeholder="1948" onChange={(e) => setL({ ...l, born: e.target.value.trim() })} />
        </Field>
        <Field label="Для кого книга">
          <select className="select" value={l.audience} onChange={(e) => setL({ ...l, audience: e.target.value as typeof l.audience })}>
            <option value="family">Семья и друзья</option>
            <option value="public">Для публикации</option>
          </select>
        </Field>
        <Field label="Сеансы интервью">
          <select className="select" value={l.session_minutes} onChange={(e) => setL({ ...l, session_minutes: Number(e.target.value) })}>
            {[15, 20, 30, 45, 60].map((m) => (
              <option key={m} value={m}>
                О чём {m} minutes
              </option>
            ))}
          </select>
        </Field>
        <Field label="Уточняющие вопросы">
          <select className="select" value={l.push} onChange={(e) => setL({ ...l, push: e.target.value as typeof l.push })}>
            <option value="gentle">Мягкие</option>
            <option value="thorough">Подробные</option>
          </select>
        </Field>
      </div>
      <div>
        <Button icon={<Check />} onClick={() => save(() => put('/life/settings', { life: l }))}>
          Сохранить
        </Button>
      </div>
    </div>
  );
}
