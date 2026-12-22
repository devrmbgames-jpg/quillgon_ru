import { useEffect, useState, type ReactNode } from 'react';
import { Check, Fingerprint as FingerprintIcon, GraduationCap, Plus, ScanText, X } from 'lucide-react';
import { get, post, put } from '../lib/api';
import { useApp } from '../lib/app';
import type { Fingerprint, RuleSuggestion, StyleSheet } from '../lib/types';
import { bookLanguage } from '@quillgon/core/schemas';
import type { OrthographyReport } from '@quillgon/core';
import { cx, plural } from '../lib/util';
import { Badge, Button, Field, ListEditor, Segmented } from '../components/ui';
import { useDraft } from '../hooks/use-draft';
import { useUnsavedChanges } from '../lib/unsaved';

/**
 * The style sheet as dials. Enforced rules are checked by code on every word after every
 * write and repaired before the draft reaches you; guided ones are measured and nudged.
 */
export function StyleSettings() {
  const { project: p, toast, refresh, markSaved, fail, job } = useApp();
  const russian = !!p && bookLanguage(p.book) === 'ru-RU';
  // Drafts follow the server copy only while untouched, so a refresh never wipes edits.
  const sheetDraft = useDraft<StyleSheet>(p!.style.sheet);
  const samplesDraft = useDraft(p!.style.samples);
  const bannedDraft = useDraft(p!.style.banned);
  const { value: sheet, set: setSheet, dirty } = sheetDraft;
  const { value: samples, set: setSamples } = samplesDraft;
  const { value: banned, set: setBanned } = bannedDraft;
  useUnsavedChanges(dirty, 'style settings');
  useUnsavedChanges(samplesDraft.dirty || bannedDraft.dirty, 'writing samples and banned phrases');
  const [spellingReport, setSpellingReport] = useState<OrthographyReport | null>(null);
  const [checkingSpelling, setCheckingSpelling] = useState(false);
  const checkSpelling = async () => {
    setCheckingSpelling(true);
    try { setSpellingReport(await job<OrthographyReport>('/style/orthography', {}, 'Орфография и грамматика')); }
    catch (e) { fail('Не удалось проверить орфографию')(e); }
    finally { setCheckingSpelling(false); }
  };
  const [fit, setFit] = useState<{ fingerprint: Fingerprint; suggested: StyleSheet } | null>(null);
  const [learned, setLearned] = useState<{ edits: number; suggestions: RuleSuggestion[] } | null>(null);
  useEffect(() => {
    get('/style/suggestions').then(setLearned).catch(() => undefined);
  }, [p?.style.sheet]);

  const set = <K extends keyof StyleSheet>(k: K, v: StyleSheet[K]) => setSheet((cur) => ({ ...cur, [k]: v }));
  const saveSheet = async (next = sheet, msg = 'Настройки стиля сохранены') => {
    try {
      // Keep the server's normalised copy so the draft is clean once the refresh lands.
      setSheet(await put<StyleSheet>('/style/sheet', { sheet: next }));
    } catch (e) {
      toast({ kind: 'error', message: 'Настройки стиля не сохранены', detail: (e as Error).message });
      return;
    }
    markSaved();
    toast({ kind: 'success', message: msg, detail: 'Каждая новая сцена будет проверяться по этим правилам.' });
    refresh();
  };
  const fitSamples = () => post('/style/fingerprint', { text: samples }).then(setFit, fail('Не удалось проанализировать образцы'));
  const checkAll = async () => {
    try {
      const r = await post<Record<string, { enforced: number; guided: number }>>('/style/check-all');
      const scenes = Object.values(r);
      const bad = scenes.filter((s) => s.enforced).length;
      toast({ kind: bad ? 'warning' : 'success', message: bad ? `${plural(bad, 'scene')} break a rule` : `All ${plural(scenes.length, 'scene')} follow your style settings`, detail: bad ? 'They are flagged on the dashboard and underlined in the editor.' : undefined });
      refresh();
    } catch (e) {
      fail('Не удалось проверить книгу')(e);
    }
  };
  const decide = (action: 'dismiss' | 'accept', id: string) =>
    post(`/style/suggestions/${action}`, { id }).then((r) => {
      setLearned((cur) => (cur ? { ...cur, ...r } : cur));
      if (action === 'accept') refresh();
    }, fail(action === 'accept' ? 'Could not add the rule' : 'Could not dismiss the suggestion'));

  return (
    <div className="stack lg">
      <div className="card">
        <div className="card-head">
          <h3>Настройки стиля</h3>
          <span className="muted grow">Строгие правила исправляются автоматически. Рекомендации направляют написание.</span>
          <Button size="sm" variant="ghost" icon={<ScanText />} onClick={checkAll}>
            Check the whole book
          </Button>
        </div>
        {russian && <p className="muted">Русский режим: английские эвристики сокращений, глаголов речи, наречий и слов-фильтров отключены. Стиль оценивается по русским образцам, длине предложений, диалогам и вашим правилам.</p>}
        <div className="dials">
          <Dial label="Орфография" enforced={!russian} hint={russian ? 'Русские нормы передаются модели. Это не словарная проверка.' : undefined}>
            <Segmented value={sheet.spelling} onChange={(v) => set('spelling', v)} options={[{ value: 'any', label: 'Любая' }, { value: 'uk', label: 'Британская' }, { value: 'us', label: 'Американская' }, { value: 'ru', label: 'Русская' }]} />
          </Dial>
          <Dial label="Кавычки в диалогах" enforced>
            <Segmented value={sheet.quotes} onChange={(v) => set('quotes', v)} options={[{ value: 'any', label: 'Любая' }, { value: 'single', label: '«Одинарные»' }, { value: 'double', label: '«Двойные»' }, { value: 'guillemets', label: '«Ёлочки»' }]} />
          </Dial>
          {!russian && (<Dial label="Глаголы речи" enforced hint="Выразительные глаголы речи (прошипел, воскликнул) заменяются нейтральным «сказал».">
            <Segmented value={sheet.dialogue_tags} onChange={(v) => set('dialogue_tags', v)} options={[{ value: 'any', label: 'Любая' }, { value: 'simple', label: 'Простые' }, { value: 'said-only', label: 'Только «сказал»' }]} />
          </Dial>)}
          <Dial label="Длинное тире" enforced={!russian} hint={russian ? 'Ограничение только для повествования. Разделители прямой речи не удаляются.' : undefined}>
            <div className="row">
              <Segmented value={sheet.em_dashes} onChange={(v) => set('em_dashes', v)} options={[{ value: 'allow', label: 'Разрешить' }, { value: 'limit', label: 'Ограничить' }, { value: 'ban', label: 'Нет' }]} />
              {sheet.em_dashes === 'limit' && <Num value={sheet.em_dashes_per_1000} onChange={(v) => set('em_dashes_per_1000', v)} suffix="per 1,000 words" step={0.5} />}
            </div>
          </Dial>
          <Dial label="Точки с запятой" enforced>
            <Segmented value={sheet.semicolons} onChange={(v) => set('semicolons', v)} options={[{ value: 'allow', label: 'Разрешить' }, { value: 'dialogue-only', label: 'Только в диалогах' }, { value: 'ban', label: 'Нет' }]} />
          </Dial>
          <Dial label="Восклицательные знаки" enforced>
            <Segmented value={sheet.exclamations} onChange={(v) => set('exclamations', v)} options={[{ value: 'allow', label: 'Разрешить' }, { value: 'dialogue-only', label: 'Только в диалогах' }, { value: 'ban', label: 'Нет' }]} />
          </Dial>
          <Dial label="Максимальная длина предложения" enforced>
            <Num value={sheet.sentence_words.max} onChange={(v) => set('sentence_words', { ...sheet.sentence_words, max: v })} suffix="words" />
          </Dial>
          {!russian && (<Dial label="Сокращения в повествовании">
            <Segmented value={sheet.contractions} onChange={(v) => set('contractions', v)} options={[{ value: 'any', label: 'Допустимо' }, { value: 'avoid-in-narration', label: 'Избегать' }]} />
          </Dial>)}
          <Dial label="Средняя длина предложения">
            <div className="row">
              <Num value={sheet.sentence_words.mean_min} onChange={(v) => set('sentence_words', { ...sheet.sentence_words, mean_min: v })} />
              <span className="faint">to</span>
              <Num value={sheet.sentence_words.mean_max} onChange={(v) => set('sentence_words', { ...sheet.sentence_words, mean_max: v })} suffix="words" />
            </div>
          </Dial>
          <Dial label="Доля диалогов">
            <div className="row">
              <Num value={Math.round(sheet.dialogue_share.min * 100)} onChange={(v) => set('dialogue_share', { ...sheet.dialogue_share, min: v / 100 })} />
              <span className="faint">to</span>
              <Num value={Math.round(sheet.dialogue_share.max * 100)} onChange={(v) => set('dialogue_share', { ...sheet.dialogue_share, max: v / 100 })} suffix="%" />
            </div>
          </Dial>
          <Dial label="Длина абзаца">
            <Num value={sheet.paragraph_sentences_max} onChange={(v) => set('paragraph_sentences_max', v)} suffix="sentences at most" />
          </Dial>
          {!russian && (<Dial label="Наречия">
            <Num value={sheet.adverbs_per_1000_max} onChange={(v) => set('adverbs_per_1000_max', v)} suffix="per 1,000 words at most" />
          </Dial>)}
          {!russian && (<Dial label="Слова-фильтры" hint="«Она увидела», «он почувствовал», «она заметила».">
            <Num value={sheet.filter_words_per_1000_max} onChange={(v) => set('filter_words_per_1000_max', v)} suffix="per 1,000 words at most" />
          </Dial>)}
          <Dial label="Раунды литературной правки" hint="Сколько раз редактируется формулировка после черновика. Раунд сохраняется, только если улучшает текст без новых проблем.">
            <Segmented value={String(sheet.repair_passes) as '0'} onChange={(v) => set('repair_passes', Number(v))} options={['0', '1', '2', '3', '4'].map((n) => ({ value: n as '0', label: n }))} />
          </Dial>
        </div>
        <div className="grid-2" style={{ marginTop: 18 }}>
          <Field label={<span className="row" style={{ gap: 6 }}>Никогда не использовать <Badge kind="accent">Строгие правила</Badge></span>} hint="Слова и фразы, которые нигде не должны появляться.">
            <ListEditor items={sheet.never} onChange={(v) => set('never', v)} numbered={false} placeholder="Добавить слово или фразу" />
          </Field>
          <Field label={<span className="row" style={{ gap: 6 }}>Всегда писать <Badge kind="accent">Строгие правила</Badge></span>} hint="Автоматическая замена во всех совпадениях.">
            <PreferEditor items={sheet.prefer} onChange={(v) => set('prefer', v)} />
          </Field>
        </div>
        <div style={{ marginTop: 14 }}>
          <Field label="Рекомендации" hint="Правила, которые может оценить только читатель. ИИ учитывает их при написании и редактуре; отдельная проверка сообщает о нарушениях.">
            <ListEditor items={sheet.guidance} onChange={(v) => set('guidance', v)} numbered={false} placeholder="Передавать чувства через предметы и жесты, не называя их прямо" />
          </Field>
        </div>
        <div className="btn-row" style={{ marginTop: 16 }}>
          <Button variant="primary" icon={<Check />} onClick={() => saveSheet()} disabled={!dirty}>
            Save style settings
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={sheetDraft.reset}>
              Отклонить
            </Button>
          )}
        </div>
      </div>

      <div className="card stack">
        <h3>Орфография и грамматика</h3>
        <p className="muted">Отдельная проверка через локальный LanguageTool. Имена и вымышленные термины можно добавить в style/dictionary.yaml. Все исправления остаются предложениями, рукопись не меняется.</p>
        <div className="btn-row">
          <Button icon={<ScanText />} onClick={checkSpelling} disabled={checkingSpelling || p!.book.orthography?.checker !== 'languagetool'}>
            {checkingSpelling ? 'Проверка…' : 'Проверить рукопись'}
          </Button>
        </div>
        {p!.book.orthography?.checker !== 'languagetool' && <p className="faint">Включите LanguageTool в разделе «Книга».</p>}
        {spellingReport && <>
          <p>Проверено сцен: {spellingReport.scenes}. Замечаний: {spellingReport.findings.length}. Полный отчёт: reports/orthography-latest.json.</p>
          <div className="list">
            {spellingReport.findings.slice(0, 80).map((f, i) => <div key={i} className="list-item" style={{ cursor: 'default' }}>
              <span className="grow"><strong>{f.scene}: {f.text || '(пунктуация)'}</strong><br />{f.message}{f.replacements.length > 0 && <span className="muted"> → {f.replacements.join(', ')}</span>}</span>
            </div>)}
          </div>
        </>}
      </div>
      {learned && (learned.suggestions.length > 0 || learned.edits > 0) && (
        <div className="card">
          <div className="card-head">
            <h3>
              <GraduationCap size={16} style={{ verticalAlign: -2, marginRight: 6 }} />
              Learned from your edits
            </h3>
            <span className="muted">{plural(learned.edits, 'edit')} of your own so far</span>
          </div>
          {learned.suggestions.length ? (
            <div className="list">
              {learned.suggestions.map((s) => (
                <div key={s.id} className="list-item" style={{ cursor: 'default' }}>
                  <span className="grow">
                    <div className="primary-text">{s.title}</div>
                    <div className="secondary-text">{s.evidence}</div>
                  </span>
                  <Button size="sm" variant="ghost" iconOnly icon={<X />} tip="Не правило" onClick={() => decide('dismiss', s.id)} />
                  <Button size="sm" variant="success" icon={<Plus />} onClick={() => decide('accept', s.id)}>
                    Add rule
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">Повторяющихся правок пока нет. Если вы несколько раз внесёте похожее изменение, здесь появится предлагаемое правило.</p>
          )}
        </div>
      )}

      <div className="card stack">
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h3>Образцы авторского стиля</h3>
          <Button size="sm" icon={<FingerprintIcon />} onClick={fitSamples} disabled={!samples.trim()}>
            Set the style from these
          </Button>
        </div>
        <p className="muted">Несколько абзацев желаемого стиля. Лучше всего подходят ваши собственные тексты. ИИ ориентируется на них и вычисляет параметры стиля.</p>
        <textarea className="textarea prose" rows={12} value={samples} onChange={(e) => setSamples(e.target.value)} />
        {fit && <FitResult fit={fit} current={sheet} onUse={() => (setSheet(fit.suggested), setFit(null), saveSheet(fit.suggested, 'Стиль настроен по образцам'))} onClose={() => setFit(null)} />}
      </div>
      <div className="card stack">
        <h3>Запрещённые фразы</h3>
        <p className="muted">
          Одна фраза на пункт списка. Совпадения проверяются по целым словам. Добавьте <span className="mono">(max 2 per scene)</span> чтобы разрешить несколько употреблений. Расширенный формат: <span className="mono">/a pattern/</span> между косыми чертами — регулярное выражение. Проверка выполняется автоматически; совпадения отмечаются в редакторе.
        </p>
        <textarea className="textarea mono" rows={14} value={banned} onChange={(e) => setBanned(e.target.value)} style={{ fontSize: 12.5 }} />
      </div>
      <div>
        <Button
          variant="primary"
          icon={<Check />}
          onClick={async () => {
            try {
              await put('/style', { samples, banned });
            } catch (e) {
              toast({ kind: 'error', message: 'Образцы и запреты не сохранены', detail: (e as Error).message });
              return;
            }
            markSaved();
            toast({ kind: 'success', message: 'Образцы и запреты сохранены' });
            refresh();
          }}
        >
          Save samples and banned phrases
        </Button>
      </div>
    </div>
  );
}

function Dial({ label, enforced, hint, children }: { label: string; enforced?: boolean; hint?: string; children: ReactNode }) {
  return (
    <div className={cx('dial', enforced && 'enforced')}>
      <div className="dial-label">
        <span>{label}</span>
        <span className={cx('dial-kind', enforced ? 'enforced' : 'guided')} title={enforced ? 'Checked automatically and fixed before you see the draft' : 'Aimed for and reported, but never forced'}>
          {enforced ? 'Строгие правила' : 'Guided'}
        </span>
        {hint && <div className="faint dial-hint">{hint}</div>}
      </div>
      <div>{children}</div>
    </div>
  );
}

function Num({ value, onChange, suffix, step = 1 }: { value: number; onChange: (v: number) => void; suffix?: string; step?: number }) {
  return (
    <span className="row" style={{ gap: 6 }}>
      <input className="input num-input" type="number" min={0} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      {suffix && <span className="faint" style={{ fontSize: 'var(--fs-label)' }}>{suffix}</span>}
    </span>
  );
}

function PreferEditor({ items, onChange }: { items: { avoid: string; use: string }[]; onChange: (v: { avoid: string; use: string }[]) => void }) {
  const [avoid, setAvoid] = useState('');
  const [use, setUse] = useState('');
  const add = () => {
    if (!avoid.trim() || !use.trim()) return;
    onChange([...items, { avoid: avoid.trim(), use: use.trim() }]);
    setAvoid('');
    setUse('');
  };
  return (
    <div className="stack" style={{ gap: 6 }}>
      {items.map((x, i) => (
        <div key={i} className="row prefer-row">
          <span className="mono" style={{ textDecoration: 'line-through', color: 'var(--text-3)' }}>{x.avoid}</span>
          <span className="faint">→</span>
          <span className="mono grow">{x.use}</span>
          <Button size="sm" variant="ghost" iconOnly icon={<X />} tip="Удалить" onClick={() => onChange(items.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div className="row">
        <input className="input" placeholder="gaze" value={avoid} onChange={(e) => setAvoid(e.target.value)} />
        <span className="faint">→</span>
        <input className="input" placeholder="look" value={use} onChange={(e) => setUse(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Button size="sm" iconOnly icon={<Plus />} tip="Добавить" onClick={add} />
      </div>
    </div>
  );
}

function FitResult({ fit, current, onUse, onClose }: { fit: { fingerprint: Fingerprint; suggested: StyleSheet }; current: StyleSheet; onUse: () => void; onClose: () => void }) {
  const f = fit.fingerprint;
  const s = fit.suggested;
  const changes: [string, string, string][] = [];
  const cmp = (label: string, a: unknown, b: unknown, fmt = (x: unknown) => String(x)) => fmt(a) !== fmt(b) && changes.push([label, fmt(a), fmt(b)]);
  cmp('Орфография', current.spelling, s.spelling);
  cmp('Кавычки', current.quotes, s.quotes);
  cmp('Длинное тире', `${current.em_dashes}${current.em_dashes === 'limit' ? ` ${current.em_dashes_per_1000}` : ''}`, `${s.em_dashes}${s.em_dashes === 'limit' ? ` ${s.em_dashes_per_1000}` : ''}`);
  cmp('Точки с запятой', current.semicolons, s.semicolons);
  cmp('Восклицания', current.exclamations, s.exclamations);
  cmp('Средняя длина предложения', `${current.sentence_words.mean_min}–${current.sentence_words.mean_max}`, `${s.sentence_words.mean_min}–${s.sentence_words.mean_max}`);
  cmp('Максимальная длина предложения', current.sentence_words.max, s.sentence_words.max);
  cmp('Наречий на 1000 слов', current.adverbs_per_1000_max, s.adverbs_per_1000_max);
  return (
    <div className="fit">
      <div className="row">
        <strong className="grow">Параметры ваших образцов</strong>
        <Button size="sm" variant="ghost" iconOnly icon={<X />} tip="Закрыть" onClick={onClose} />
      </div>
      <div className="fit-stats">
        <Stat v={f.sentence_mean} l="слов в предложении" />
        <Stat v={`${Math.round(f.dialogue_share * 100)}%`} l="доля диалогов" />
        {f.spelling !== 'ru' && <Stat v={f.adverbs_per_1000} l="наречий / 1000" />}
        <Stat v={f.em_dashes_per_1000} l="тире / 1000 слов" />
        <Stat v={f.quotes} l="кавычки" />
        <Stat v={f.spelling === 'unknown' ? '—' : f.spelling.toUpperCase()} l="орфография" />
      </div>
      {f.words < 300 && <p className="faint" style={{ fontSize: 'var(--fs-label)' }}>Только {f.words} слов. От тысячи слов оценки становятся устойчивее.</p>}
      {changes.length ? (
        <>
          <table className="table compact">
            <tbody>
              {changes.map(([l, a, b]) => (
                <tr key={l}>
                  <td className="muted">{l}</td>
                  <td className="faint" style={{ textDecoration: 'line-through' }}>{a}</td>
                  <td>{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button variant="primary" icon={<Check />} onClick={onUse} style={{ alignSelf: 'flex-start' }}>
            Use these settings
          </Button>
        </>
      ) : (
        <p className="muted">Настройки стиля уже соответствуют образцам.</p>
      )}
    </div>
  );
}

function Stat({ v, l }: { v: ReactNode; l: string }) {
  return (
    <div className="stat">
      <div className="stat-v num">{v}</div>
      <div className="stat-l">{l}</div>
    </div>
  );
}
