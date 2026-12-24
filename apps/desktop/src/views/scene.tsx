import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Lock,
  LockOpen,
  Maximize2,
  Minimize2,
  PenLine,
  RefreshCw,
  ScanText,
  Sparkles,
  Undo2,
  Wand2,
  Waves,
  BookOpenCheck,
  Plus,
  X,
  Trash2,
  Link2,
  SpellCheck,
  PanelRight,
  MessageSquareText,
} from 'lucide-react';
import { del, post, put, runJob, subscribe } from '../lib/api';
import { errorMessage, useApp } from '../lib/app';
import { useUnsavedChanges } from '../lib/unsaved';
import { useResumable } from '../lib/jobs';
import { useConfirm } from '../components/confirm';
import { useProseAutosave } from '../hooks/use-prose-autosave';
import { useSceneDetail } from '../hooks/use-scene-detail';
import { useStyleCheck } from '../hooks/use-style-check';
import type { Contradiction, ExtractionResult, Fact, ImpactResult, Job, SceneCard, SceneDetail, StyleReport, StyleViolation } from '../lib/types';
import { factLabel, firstName, keys, loadPref, plural, savePref, isMac } from '../lib/util';
import { Avatar, Badge, Button, Chip, Dialog, Empty, Field, StatusBadge, SyncBadge, TagSelect, Working } from '../components/ui';
import { SceneBeatsEditor } from '../components/scene-beats-editor';
import { SceneLengthField } from '../components/scene-length-field';
import { SceneWorkspace } from '../components/scene-workspace';
import { ProseEditor, bannedRegexes, type EditorApi, type StyleMark } from '../components/prose-editor';
import { MicButton, useDictation, useHoldToTalk, type DictationTarget } from '../components/dictate';
import { NotesPanel, NOTE_KIND, ReviseBox } from '../components/notes-panel';
import { PredictabilityCheck } from './critique';
import { OBLIGATION_KIND } from './ledger';
import { CardDiff, ProseDiff, ProseSideBySide } from '../components/diff';
import type { SceneRefreshResult } from '@quillgon/core';

type ProseReview = { title: string; before: string; after: string; summary?: string; apply: (text: string) => Promise<void> };

export function SceneEditor({ id }: { id: string }) {
  const { project: p, go, toast, refresh, markSaved, markSaveFailed, fail, focus, setFocus, jobs } = useApp();
  const confirm = useConfirm();
  const closely = p?.book.writing?.plan_use === 'closely';
  const [localBusy, setBusy] = useState<string | null>(null);
  const [impact, setImpact] = useState<{ result: ImpactResult; change: any } | null>(null);
  const [review, setReview] = useState<ProseReview | null>(null);
  const [facts, setFacts] = useState<ExtractionResult['diff'] | null>(null);
  const [refreshed, setRefreshed] = useState<SceneRefreshResult | null>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  // The scene as the writer writes it. Shown until the draft is saved and loads into the editor.
  const [liveDraft, setLiveDraft] = useState<string | null>(null);
  useEffect(() => {
    setLiveDraft(null);
    return subscribe((type, data) => {
      if (type === 'draft' && (data as { scene?: string }).scene === id) setLiveDraft((data as { text: string | null }).text);
    });
  }, [id]);
  const [inspector, setInspector] = useState(() => loadPref('sceneInspector', false));
  useEffect(() => { if (p) savePref(`lastScene:${p.dir}`, id); }, [p?.dir, id]);
  const [jump, setJump] = useState<{ from: number; to: number } | null>(null);
  const editorApi = useRef<EditorApi | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Prose autosave. A failure keeps the text, says so (once per streak, and always once the
  // editor has gone), and retries on the next edit.
  const setDetailRef = useRef<(fn: (cur: SceneDetail | null) => SceneDetail | null) => void>(() => undefined);
  const failureShown = useRef(false);
  const prose = useProseAutosave<SceneDetail>({
    docKey: id,
    save: (key, body, { keepalive }) => put<SceneDetail>(`/scenes/${key}/prose`, { body }, { keepalive }),
    onSaved: (d, key) => {
      failureShown.current = false;
      if (key === id && mounted.current) setDetailRef.current((cur) => (cur ? { ...cur, prose: d.prose, sync: d.sync } : cur));
      markSaved();
    },
    onError: (e, key, retry) => {
      const message = errorMessage(e);
      markSaveFailed(`Scene text not saved: ${message}`);
      const gone = key !== id || !mounted.current;
      if (failureShown.current && !gone) return;
      failureShown.current = true;
      toast({
        kind: 'error',
        message: gone ? 'Your last edits to the scene you just left were not saved' : 'Последние изменения не сохранены',
        detail: gone ? message : `${message}. The text is kept here and saving retries when you type.`,
        action: { label: 'Повторить', run: () => void retry() },
      });
    },
  });

  const { detail, setDetail, card, setCard, cardDirty, load, accept, discardCard, loadError } = useSceneDetail(id, { refreshKey: p?.scenes, prose });
  useEffect(() => {
    if (refreshed && detail?.sync.proseHash !== refreshed.extraction.prose_hash) setRefreshed(null);
  }, [refreshed, detail?.sync.proseHash]);
  setDetailRef.current = setDetail;
  useUnsavedChanges(cardDirty, 'scene plan edits');
  // Typing not yet confirmed by the server (waiting, in flight or failed) blocks closing the
  // window; in-app navigation saves it on unmount instead of asking.
  useUnsavedChanges(prose.hasUnsaved, 'scene text', { inApp: false, flush: prose.flush });

  type StyleResult = { before: string; after: string; report: { voiceFlags: unknown[]; autoFixes: number; habits?: { message: string }[]; enforcedBefore: number; enforcedAfter: number; rounds: { kept: boolean; applied: number; why: string }[] } };
  const reviewRevision = (r: { before: string; after: string }) =>
    setReview({
      title: 'Привести текст в соответствие с планом',
      before: r.before,
      after: r.after,
      apply: async (text) => {
        await runJob(`/scenes/${id}/accept-prose`, { body: text });
        toast({ kind: 'success', message: 'Текст обновлён', detail: 'Изменения сюжета зафиксированы.' });
      },
    });
  const reviewStyle = (r: StyleResult) => {
    const kept = r.report.rounds.filter((x) => x.kept);
    setReview({
      title: 'Формулировки улучшены',
      before: r.before,
      after: r.after,
      summary: [
        r.report.voiceFlags.length && plural(r.report.voiceFlags.length, 'fix to how a character speaks', 'fixes to how characters speak'),
        r.report.autoFixes && `${plural(r.report.autoFixes, 'automatic fix', 'automatic fixes')}`,
        `${plural(kept.reduce((n, x) => n + x.applied, 0), 'wording change')} сохранено${r.report.rounds.some((x) => !x.kept) ? ` (${r.report.rounds.find((x) => !x.kept)!.why})` : ''}`,
        `style rules broken: ${r.report.enforcedBefore} → ${r.report.enforcedAfter}`,
      ]
        .filter(Boolean)
        .join(' · '),
      apply: async (text) => {
        await runJob(`/scenes/${id}/accept-prose`, { body: text });
      },
    });
  };
  // Work on this scene carries on if you leave it. Coming back shows it still running, and a result
  // that finished while you were away is picked up here (when this page is awaiting it, it does that itself).
  const reloadScene = () => (void load(), refresh());
  const done = (j: Job) => j.state === 'done' && !localBusy;
  const writing = useResumable(`/scenes/${id}/write`, undefined, reloadScene);
  const revising = useResumable(`/scenes/${id}/regenerate`, undefined, (j) => {
    if (done(j) && j.about?.mode !== 'fresh') reviewRevision(j.result as { before: string; after: string });
    reloadScene();
  });
  const styling = useResumable(`/scenes/${id}/style`, undefined, (j) => {
    if (done(j)) reviewStyle(j.result as StyleResult);
    reloadScene();
  });
  const reading = useResumable(`/scenes/${id}/reconcile`, undefined, (j) => {
    const r = j.result as { presentationOnly: boolean; diff: ExtractionResult['diff'] } | undefined;
    if (done(j) && r && !r.presentationOnly) setFacts(r.diff);
    reloadScene();
  });
  const accepting = useResumable(`/scenes/${id}/accept-prose`, undefined, reloadScene);
  const refreshing = useResumable(`/scenes/${id}/refresh`, undefined, (j) => {
    if (done(j)) setRefreshed(j.result as SceneRefreshResult);
    reloadScene();
  });
  // A whole-chapter or whole-book write that has reached this scene: it is being written
  // right now, by a job started somewhere else.
  const elsewhere = jobs.find((j) => j.state === 'running' && j.scene === id && !j.path?.startsWith(`/scenes/${id}/`));
  const wasElsewhere = useRef(false);
  useEffect(() => {
    if (wasElsewhere.current && !elsewhere) reloadScene();
    wasElsewhere.current = !!elsewhere;
  }, [!!elsewhere]);
  const running = writing ?? revising ?? styling ?? reading ?? accepting ?? refreshing ?? elsewhere;
  // Once the draft is saved it belongs in the editor, also for a write this page did not start.
  const polishing = running?.stage === 'polish';
  useEffect(() => {
    if (!polishing) return;
    setLiveDraft(null);
    void load();
  }, [polishing]);
  const busy =
    localBusy ??
    (elsewhere ? 'Написание' : writing ? 'Написание' : revising ? (revising.about?.mode === 'fresh' ? 'Rewriting' : 'Редактура') : styling ? 'Литературная правка' : refreshing ? 'Обновление фактов и связей' : reading ? 'Фиксация изменений сюжета' : accepting ? 'Фиксация изменений сюжета' : null);

  const styleReport = useStyleCheck(prose.text, p?.style.sheet);
  const styleMarks = useMemo<StyleMark[]>(() => (styleReport?.violations ?? []).filter((v) => v.end > v.start).map((v) => ({ from: v.start, to: v.end, kind: v.kind, message: v.message })), [styleReport]);
  // Life stories: the ghostwriter's margin notes and gap markers, underlined in the text.
  const notes = useMemo(() => detail?.notes ?? [], [detail?.notes]);
  const marks = useMemo<StyleMark[]>(() => {
    if (!p?.life) return styleMarks;
    const text = prose.text;
    const out: StyleMark[] = [...styleMarks];
    for (const n of notes) {
      if (n.status !== 'open' || !n.quote) continue;
      const at = text.indexOf(n.quote);
      if (at >= 0) out.push({ from: at, to: at + n.quote.length, kind: n.kind === 'source' ? 'source' : n.kind === 'gap' ? 'gap' : 'note', message: `${NOTE_KIND[n.kind].label}: ${n.text}` });
    }
    for (const m of text.matchAll(/\[TK:[^\]]*\]/g)) if (!out.some((x) => x.from === m.index)) out.push({ from: m.index!, to: m.index! + m[0].length, kind: 'gap', message: 'Пробел, оставленный литературным помощником' });
    return out;
  }, [styleMarks, notes, prose.text, p?.life]);
  const [notesOpen, setNotesOpen] = useState(true);
  const jumpTo = (quote: string) => {
    const at = prose.text.indexOf(quote);
    if (at >= 0) setJump({ from: at, to: at + quote.length });
  };
  const banned = useMemo(() => bannedRegexes(p?.style.banned ?? ''), [p?.style.banned]);
  const words = useMemo(() => (prose.text.trim() ? prose.text.trim().split(/\s+/).length : 0), [prose.text]);

  const saveCard = useCallback(async () => {
    if (!card || !cardDirty) return;
    try {
      const r = await put<{ scene: SceneDetail; change: any; impact: ImpactResult }>(`/scenes/${id}/card`, { card });
      accept(r.scene);
      markSaved();
      const others = r.impact.impacts.filter((i) => i.scene !== id && i.hop <= 2);
      if (others.length) setImpact({ result: r.impact, change: r.change });
      else toast({ kind: 'success', message: 'План сцены сохранён', detail: r.scene.prose ? 'No other scene is affected.' : undefined });
      refresh();
    } catch (e) {
      toast({ kind: 'error', message: 'План сцены не сохранён', detail: errorMessage(e) });
    }
  }, [accept, card, cardDirty, id, markSaved, refresh, toast]);

  const flushProse = prose.flush;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveCard();
        void flushProse();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [saveCard, flushProse]);

  const dictationOff = !card || card.lock === 'prose' || card.lock === 'both';
  // Dictation goes in at the cursor, as an ordinary edit (autosaved, undoable).
  const dictationTarget = useMemo<DictationTarget>(
    () => ({
      context: () => editorApi.current?.context() ?? { before: '', after: '' },
      insert: (text) => editorApi.current?.insert(text) ?? (() => undefined),
    }),
    [],
  );
  const dictation = useDictation({ target: dictationOff ? null : dictationTarget, scene: id });
  useHoldToTalk(dictation, !dictationOff);

  if (!p) return null;
  if (!detail || !card)
    return (
      <div className="page">
        <div className="page-inner">
          {loadError ? (
            <Empty icon={<AlertTriangle />} title="Не удалось загрузить сцену" actions={<Button icon={<RefreshCw />} onClick={() => void load()}>Повторить</Button>}>
              {loadError}
            </Empty>
          ) : (
            <>
              <div className="skeleton" style={{ height: 32, width: 320, marginBottom: 16 }} />
              <div className="skeleton" style={{ height: 420 }} />
            </>
          )}
        </div>
      </div>
    );

  const sceneNumber = (sid: string) => p.scenes.findIndex((s) => s.id === sid) + 1;
  const blankNovel = p.book.kind === 'novel' && !prose.text.trim();
  const sync = blankNovel ? 'unwritten' : detail.sync.state;
  const chars = p.characters;
  const name = (cid: string) => firstName(chars, cid);
  const charOpts = chars.map((c) => ({ id: c.id, label: c.bio.name }));
  const factOpts = p.facts.map((f) => ({ id: f.id, label: f.statement.length > 60 ? f.statement.slice(0, 58) + '…' : f.statement }));
  const set = <K extends keyof SceneCard>(k: K, v: SceneCard[K]) => setCard({ ...card, [k]: v });
  const proseLocked = card.lock === 'prose' || card.lock === 'both';
  const cardLocked = card.status === 'locked' || card.lock === 'card' || card.lock === 'both';

  const withBusy = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      toast({ kind: 'error', message: `${label} failed`, detail: errorMessage(e) });
    } finally {
      setBusy(null);
      void load();
      refresh();
    }
  };
  /** Jobs read the prose from disk: make sure it has what is on screen first. */
  const saveProseFirst = async () => {
    if (!(await prose.flush())) throw new Error('Последние изменения не удалось сохранить, поэтому операция не началась');
  };

  const write = () =>
    withBusy('Написание', async () => {
      await saveProseFirst();
      // Once the draft is saved it is in the editor, while the line edit and read-back carry on.
      const r = await runJob<{ words: number; contradictions: unknown[]; fixed?: string[]; superseded?: boolean }>(`/scenes/${id}/write`, {}, (j) => {
        if (j.stage === 'polish') {
          setLiveDraft(null);
          void load();
        }
      });
      setLiveDraft(null);
      const fixedNote = r.fixed?.length ? ` The writer fixed ${r.fixed.length === 1 ? 'a problem' : `${r.fixed.length} problems`} in its first draft.` : '';
      toast({
        kind: r.contradictions.length ? 'warning' : 'success',
        message: `Wrote ${r.words} слов`,
        detail: r.superseded ? 'You edited the draft while it was being polished, so your version was kept.' : (r.contradictions.length ? 'The text disagrees with the scene plan in places. See the warning above the text.' : 'The wording has been tidied and what changed in the story has been noted.') + fixedNote,
      });
    });

  const regenerate = (mode: 'minimal' | 'fresh') =>
    withBusy(mode === 'fresh' ? 'Написание заново' : 'Редактура', async () => {
      if (cardDirty) throw new Error('Сначала сохраните план сцены, чтобы применить выбранный объём и остальные изменения.');
      await saveProseFirst();
      const r = await runJob<{ before: string; after: string }>(`/scenes/${id}/regenerate`, { mode });
      if (mode === 'fresh') return void toast({ kind: 'success', message: 'Сцена переписана по плану' });
      reviewRevision(r);
    });

  const style = () =>
    withBusy('Литературная правка', async () => {
      await saveProseFirst();
      reviewStyle(await runJob<StyleResult>(`/scenes/${id}/style`));
    });

  const refreshFromText = (updateCard = false) =>
    withBusy(updateCard ? 'Обновление карточки по тексту' : 'Обновление фактов и связей', async () => {
      if (cardDirty) throw new Error('Сначала сохраните изменения карточки сцены.');
      await saveProseFirst();
      const r = await runJob<SceneRefreshResult>(`/scenes/${id}/refresh`, { updateCard });
      setFacts(null);
      setRefreshed(r);
      markSaved();
      toast({ kind: r.warnings.length ? 'warning' : 'success', message: updateCard ? 'Карточка, факты и связи обновлены' : 'Факты и связи обновлены', detail: 'Память сцены пересобрана по текущему тексту.' });
    });
  const readBack = () => refreshFromText();
  const askProject = (kind: 'card' | 'prose') => withBusy('Открытие помощника', async () => {
    await saveProseFirst();
    go('project-edit', `${kind}:${id}`);
  });

  const acceptFacts = () =>
    withBusy('Обновление плана сцены', async () => {
      await post(`/scenes/${id}/accept-facts`);
      setFacts(null);
      go('ripple');
    });

  const setLock = (lock: SceneCard['lock']) =>
    withBusy('Блокировка', async () => {
      await post(`/scenes/${id}/status`, { lock, ...(lock === 'both' ? { status: 'locked' } : card.status === 'locked' ? { status: 'approved' } : {}) });
      toast({ kind: 'success', message: lock === 'none' ? 'Unlocked' : 'Заблокировано', detail: lock === 'none' ? undefined : 'Knock-on changes will ask you about this scene instead of changing it.' });
    });

  const approve = () =>
    withBusy('Утверждение', async () => {
      await post(`/scenes/${id}/status`, { status: card.status === 'approved' ? 'draft' : 'approved' });
    });

  const remove = async () => {
    const ok = await confirm({
      title: 'Удалить эту сцену?',
      message: `“${card.title || 'Сцена без названия'}” will be removed. You will then be shown any other scenes this affects.`,
      confirmLabel: 'Удалить сцену',
      danger: true,
    });
    if (!ok) return;
    try {
      // The scene is going: nothing typed into it should be saved after this.
      prose.discard();
      const r = await del<{ ripple?: unknown; impact?: ImpactResult }>(`/scenes/${id}?ripple=1`);
      discardCard();
      toast({ kind: 'info', message: `Deleted “${card.title || 'Сцена без названия'}”` });
      await refresh();
      go(r.ripple ? 'ripple' : 'outline');
    } catch (e) {
      toast({ kind: 'error', message: 'Не удалось удалить сцену', detail: errorMessage(e) });
    }
  };

  const pov = chars.find((c) => c.id === card.pov);

  return (
    <SceneWorkspace inspector={inspector} focus={focus} notesOpen={!!(p.life && detail.prose && notesOpen)}>
      {/* ---------------- card */}
      <aside className="card-pane" id="scene-inspector" aria-label="План сцены" hidden={!inspector || focus}>
        <div className="inspector-title"><span>План сцены</span><Button size="sm" variant="ghost" iconOnly icon={<X />} tip="Закрыть план сцены" onClick={() => { setInspector(false); savePref('sceneInspector', false); }} /></div>
        <div className="card-pane-inner">
          {p.book.kind === 'novel' && <div className="stack" style={{ gap: 6, marginBottom: 12 }}>
            <Button size="sm" icon={<RefreshCw />} onClick={() => refreshFromText(true)} disabled={!!busy || cardDirty || cardLocked || !detail.prose} tip={cardDirty ? 'Сначала сохраните изменения карточки' : 'Обновить описание карточки, факты и связи по текущему тексту'}>Обновить карточку по тексту</Button>
            <Button size="sm" variant="ghost" icon={<MessageSquareText />} onClick={() => askProject('card')} disabled={!!busy || cardDirty}>Поручение по карточке</Button>
          </div>}
          <div className="row">
            <span className="faint">Сцена {sceneNumber(id)}</span>
            <StatusBadge status={card.status} lock={card.lock} />
            <span className="grow" />
            <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} tip="Удалить сцену" onClick={remove} />
          </div>
          <input className="input title" value={card.title} onChange={(e) => set('title', e.target.value)} aria-label="Название сцены" placeholder="Сцена без названия" />
          {!p.life && <SceneLengthField value={card.length} onChange={(value) => set('length', value)} disabled={!!busy} />}
          {p.life && (
            <>
              <Field label="Тогда" hint="Что вы знали и чувствовали в тот момент.">
                <textarea className="textarea" rows={2} value={card.then ?? ''} onChange={(e) => set('then', e.target.value)} />
              </Field>
              <Field label="Сейчас" hint="Что вы понимаете, оглядываясь назад.">
                <textarea className="textarea" rows={2} value={card.now ?? ''} onChange={(e) => set('now', e.target.value)} />
              </Field>
              {(card.stories ?? []).length > 0 && (
                <Field label="Из рассказов">
                  <div className="row wrap">
                    {(card.stories ?? []).map((sid) => (
                      <Badge key={sid} kind="outline">{p.life!.stories.find((x) => x.id === sid)?.title ?? sid}</Badge>
                    ))}
                  </div>
                </Field>
              )}
            </>
          )}
          <div className="grid-2">
            <Field label="От чьего лица ведётся повествование">
              <select className="select" value={card.pov} onChange={(e) => set('pov', e.target.value)}>
                {chars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.bio.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Где">
              {p.locations.length ? (
                <select className="select" value={card.location} onChange={(e) => set('location', e.target.value)}>
                  {!p.locations.some((l) => l.id === card.location) && <option value={card.location}>{card.location}</option>}
                  {p.locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input className="input" value={card.location} onChange={(e) => set('location', e.target.value)} />
              )}
            </Field>
          </div>
          <Field label="Когда">
            <input className="input" value={card.time} onChange={(e) => set('time', e.target.value)} placeholder="1926-03-12 вечер" />
          </Field>
          <Field label="Цель" hint="Зачем нужна эта сцена.">
            <textarea className="textarea" rows={2} value={card.purpose} onChange={(e) => set('purpose', e.target.value)} style={{ minHeight: 0, fieldSizing: 'content' } as React.CSSProperties} />
          </Field>
          <Field label="Что происходит шаг за шагом" hint={closely ? undefined : 'Это ориентир для сцены. Писатель может выбрать другой путь к результату. Следование шагам настраивается в разделе использования планов сцен.'}>
            <SceneBeatsEditor key={id} items={card.beats} onChange={(v) => set('beats', v)} disabled={!!busy} />
          </Field>
          <Field label="Результат">
            <textarea className="textarea" rows={2} value={card.outcome} onChange={(e) => set('outcome', e.target.value)} style={{ minHeight: 0, fieldSizing: 'content' } as React.CSSProperties} />
          </Field>
          {!p.life && (
            <>
              <Field label="Что остаётся невысказанным" hint="Чего персонаж хочет, но не говорит. Писатель показывает это через поведение, не объясняя напрямую.">
                <textarea className="textarea" rows={2} value={card.unsaid ?? ''} onChange={(e) => set('unsaid', e.target.value || undefined)} style={{ minHeight: 0, fieldSizing: 'content' } as React.CSSProperties} />
              </Field>
              <Field label="Завершение" hint="Как заканчивается сцена.">
                <select className="select" value={card.ending ?? ''} onChange={(e) => set('ending', (e.target.value || undefined) as SceneCard['ending'])}>
                  <option value="">Последнее событие</option>
                  <option value="action">Действие</option>
                  <option value="dialogue">Реплика</option>
                  <option value="image">Образ</option>
                  <option value="reversal">Сам поворот</option>
                  <option value="question">Открытый вопрос</option>
                  <option value="interruption">Прерывание</option>
                  <option value="reflection">Мысль (использовать редко)</option>
                </select>
              </Field>
            </>
          )}

          {!p.life && <LedgerFields card={card} onChange={(k, v) => set(k, v)} />}

          <details className="more">
            <summary>
              <ChevronRight /> People, threads and who knows what
            </summary>
            <div className="stack">
              <Field label="Участвующие персонажи">
                <TagSelect value={card.characters} options={charOpts} onChange={(v) => set('characters', v)} />
              </Field>
              <Field label="Затронутые сюжетные линии">
                <TagSelect value={card.threads_touched} options={p.threads.map((t) => ({ id: t.id, label: t.title || t.id }))} onChange={(v) => set('threads_touched', v)} />
              </Field>
              <Field label="Сюжетные повороты в сцене">
                <TagSelect value={card.plot_points} options={p.plotPoints.map((x) => ({ id: x.id, label: x.title || x.id }))} onChange={(v) => set('plot_points', v)} />
              </Field>
              <Field label="Раскрытия" hint="Что раскрывается в этой сцене.">
                <TagSelect value={card.reveals} options={factOpts} onChange={(v) => set('reveals', v)} />
              </Field>
              <Field label="Кто о чём говорит" hint="Персонаж может упоминать лишь то, что знает.">
                <div className="stack" style={{ gap: 6 }}>
                  {card.mentions.map((m, i) => (
                    <div className="row" key={i}>
                      <select className="select" style={{ width: 110 }} value={m.character} onChange={(e) => set('mentions', card.mentions.map((x, j) => (j === i ? { ...x, character: e.target.value } : x)))}>
                        {chars.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.bio.name.split(' ')[0]}
                          </option>
                        ))}
                      </select>
                      <select className="select grow" value={m.fact} onChange={(e) => set('mentions', card.mentions.map((x, j) => (j === i ? { ...x, fact: e.target.value } : x)))}>
                        {!p.facts.some((f) => f.id === m.fact) && <option value={m.fact}>{factLabel(p.facts, m.fact)}</option>}
                        {factOpts.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                      <Button size="sm" variant="ghost" iconOnly icon={<X />} tip="Удалить" onClick={() => set('mentions', card.mentions.filter((_, j) => j !== i))} />
                    </div>
                  ))}
                  <Button size="sm" variant="ghost" icon={<Plus />} style={{ alignSelf: 'flex-start' }} onClick={() => set('mentions', [...card.mentions, { character: card.pov, fact: p.facts[0]?.id ?? 'fact' }])}>
                    Добавить
                  </Button>
                </div>
              </Field>
            </div>
          </details>

          {!p.life && <KnowledgePanel detail={detail} name={name} facts={p.facts} onOpen={(c) => go('characters', c)} />}
          {!p.life && card.beats.length > 1 && <PredictabilityCheck scene={id} />}

          {cardDirty && (
            <div className="decision-bar">
              <Button variant="primary" icon={<Check />} kbd={keys('S')} onClick={saveCard}>
                Сохранить план сцены
              </Button>
              <Button variant="ghost" icon={<Undo2 />} onClick={discardCard}>
                Отклонить
              </Button>
            </div>
          )}
        </div>
      </aside>

      {/* ---------------- prose */}
      <section className="prose-pane">
        <div className="prose-toolbar">
          <Button size="sm" variant="ghost" iconOnly icon={<ArrowLeft />} tip="Предыдущая сцена" disabled={!detail.prev} onClick={() => detail.prev && go('scene', detail.prev)} />
          <Button size="sm" variant="ghost" iconOnly icon={<ArrowRight />} tip="Следующая сцена" disabled={!detail.next} onClick={() => detail.next && go('scene', detail.next)} />
          <SyncBadge state={sync} />
          <span className="faint num" style={{ fontSize: 'var(--fs-caption)' }}>
            {words.toLocaleString('ru-RU')} слов
          </span>
          {styleReport && (
            <button className={`style-chip ${styleReport.enforced ? 'bad' : 'ok'}`} onClick={() => setStyleOpen(!styleOpen)} aria-expanded={styleOpen} title="Проверено на соответствие стилю">
              <SpellCheck size={13} />
              {styleReport.enforced ? `${styleReport.enforced} to fix` : 'Проблем со стилем нет'}
              {styleReport.guided > 0 && <span className="faint">· {plural(styleReport.guided, 'suggestion')}</span>}
            </button>
          )}
          <span className="grow" />
          {!proseLocked && <MicButton dictation={dictation} hint={isMac ? "hold ⌥D" : "hold Alt+D"} />}
          {detail.prose && !p.life && <Button size="sm" variant="ghost" icon={<ScanText />} aria-label="Обновить факты и связи" onClick={readBack} disabled={!!busy || cardDirty} tip={cardDirty ? 'Сначала сохраните изменения карточки' : 'Перечитать текущий текст, обновить связи и убрать сведения из прежней версии сцены'}><span className="btn-text">Обновить факты и связи</span></Button>}
          {detail.prose && !blankNovel && !p.life ? (
            <>
              <Button size="sm" variant="ghost" icon={<Sparkles />} onClick={style} disabled={!!busy || proseLocked}>
                Отредактировать черновик
              </Button>
              <Button size="sm" variant="ghost" icon={<RefreshCw />} aria-label="Привести в соответствие с планом" onClick={() => regenerate('minimal')} disabled={!!busy || proseLocked || cardDirty} tip={cardDirty ? 'Сначала сохраните план сцены' : 'Изменить только то, что требует новый план'}>
                <span className="btn-text">Привести в соответствие с планом</span>
              </Button>
              <Button
                size="sm" variant="ghost" icon={<Wand2 />} aria-label="Написать заново"
                onClick={() => regenerate('fresh')}
                disabled={!!busy || proseLocked || cardDirty || sync === 'conflict'}
                tip={cardDirty ? 'Сначала сохраните изменения плана сцены' : proseLocked ? 'Сначала разблокируйте текст сцены' : sync === 'conflict' ? 'Сначала выберите верную версию плана и текста в предупреждении ниже' : 'Написать новый вариант по сохранённому плану. Текущий текст останется в истории.'}
              >Написать заново</Button>
            </>
          ) : null}
          {!p.life && <Button size="sm" variant="ghost" icon={<MessageSquareText />} onClick={() => askProject('prose')} disabled={!!busy || cardDirty}>Поручение агенту</Button>}
          <Button size="sm" variant="ghost" icon={card.status === 'approved' ? <BookOpenCheck /> : <Check />} onClick={approve} disabled={!!busy || card.status === 'locked'}>
            {card.status === 'approved' ? 'Утверждено' : 'Утвердить'}
          </Button>
          <Button size="sm" variant="ghost" iconOnly icon={card.lock === 'none' ? <LockOpen /> : <Lock />} tip={card.lock === 'none' ? 'Lock this scene so nothing changes its plan or text' : 'Разблокировать'} onClick={() => setLock(card.lock === 'none' ? 'both' : 'none')} disabled={!!busy} />
          {p.life && detail.prose && (
            <Button size="sm" variant="ghost" icon={<MessageSquareText />} aria-expanded={notesOpen && !focus} onClick={() => setNotesOpen(!notesOpen)}>
              Заметки{notes.some((n) => n.status === 'open') ? ` (${notes.filter((n) => n.status === 'open').length})` : ''}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<PanelRight />} aria-expanded={inspector && !focus} aria-controls="scene-inspector" onClick={() => { const next = focus || !inspector; if (focus) setFocus(false); setInspector(next); savePref('sceneInspector', next); }}>План сцены{cardDirty ? ' •' : ''}</Button>
          <Button size="sm" variant="ghost" iconOnly icon={focus ? <Minimize2 /> : <Maximize2 />} tip="Режим концентрации" kbd={keys('.')} onClick={() => setFocus(!focus)} />
        </div>
        {!p.life && <div className="scene-length-toolbar">
          <SceneLengthField compact value={card.length} onChange={(value) => set('length', value)} disabled={!!busy} />
          {cardDirty && <Button size="sm" variant="primary" icon={<Check />} onClick={saveCard} disabled={!!busy}>Сохранить план</Button>}
        </div>}
        <div className="prose-scroll">
          <div className="prose-column">
            <div className="scene-kicker">{p.structure.acts.flatMap(a => a.chapters).find(c => c.scenes.includes(id))?.title || 'MANUSCRIPT'}<span>СЦЕНА {String(p.scenes.findIndex(s => s.id === id) + 1).padStart(2, '0')}</span></div>
            <h1 className="scene-heading">{card.title || 'Сцена без названия'}</h1>
            <div className="scene-sub">
              {pov && (
                <span className="row">
                  <Avatar id={pov.id} name={pov.bio.name} /> {pov.bio.name}
                </span>
              )}
              <span>{p.locations.find((l) => l.id === card.location)?.name ?? card.location}</span>
              {card.time && <span>{card.time}</span>}
              {card.threads_touched.map((t) => (
                <Chip key={t} id={t}>
                  {p.threads.find((x) => x.id === t)?.title || t}
                </Chip>
              ))}
            </div>

            {busy && <div style={{ marginBottom: 20 }}><Working job={running} fallback={busy} /></div>}
            {busy && liveDraft ? (
              <div className="prose-readonly" aria-live="off" aria-label="Сцена в процессе написания">
                {liveDraft.split(/\n\s*\n/).map((para, i) => (
                  <p key={i}>{para}</p>
                ))}
              </div>
            ) : null}
            {!p.life && <SyncBanner state={sync} busy={!!busy} onReadBack={readBack} onRevise={() => regenerate('minimal')} onFresh={() => regenerate('fresh')} onKeep={() => withBusy('Разметка', async () => void (await post(`/scenes/${id}/mark-in-sync`)))} cardDirty={cardDirty} />}
            {refreshed && <div className={`banner ${refreshed.warnings.length ? 'warning' : 'info'} scene-refresh-result`} role="status">
              <Check /><div className="banner-body"><span className="banner-title">Факты и связи обновлены по тексту</span>
                <p>Записей добавлено: {refreshed.extraction.diff.added.length}, удалено из этой сцены: {refreshed.extraction.diff.removed.length}. Новых фактов: {refreshed.extraction.diff.fact_definitions?.added.length ?? 0}, больше не подтверждены черновиком: {refreshed.extraction.diff.fact_definitions?.removed.length ?? 0}.</p>
                {refreshed.warnings.length > 0 && <ul>{refreshed.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
                <details><summary>Посмотреть изменения</summary>
                  <FactList title="Добавлено в память сцены" facts={refreshed.extraction.diff.added} kind="ins" name={name} glossary={p.facts} changes={refreshed.extraction.diff.fact_definitions?.details} />
                  <FactList title="Удалено из памяти сцены" facts={refreshed.extraction.diff.removed} kind="del" name={name} glossary={p.facts} changes={refreshed.extraction.diff.fact_definitions?.details} />
                  <FactReferenceChanges title="Новые факты" ids={refreshed.extraction.diff.fact_definitions?.added} glossary={p.facts} changes={refreshed.extraction.diff.fact_definitions?.details} definitionChange />
                  <FactReferenceChanges title="Изменённые факты" ids={refreshed.extraction.diff.fact_definitions?.changed} glossary={p.facts} changes={refreshed.extraction.diff.fact_definitions?.details} definitionChange />
                  <FactReferenceChanges title="Больше не подтверждены черновиком" ids={refreshed.extraction.diff.fact_definitions?.removed} glossary={p.facts} changes={refreshed.extraction.diff.fact_definitions?.details} definitionChange />
                </details>
              </div><Button size="sm" variant="ghost" iconOnly icon={<X />} tip="Скрыть результат обновления" onClick={() => setRefreshed(null)} />
            </div>}
            {!blankNovel && detail.facts?.unattributed?.length ? (
              <div className="banner warning">
                <AlertTriangle />
                <div className="banner-body">
                  <span className="banner-title">Проверить результаты анализа сцены</span>
                  <p>Эти записи не удалось подтвердить при последнем анализе. Сверьте их с текстом сцены и справочником книги.</p>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {detail.facts.unattributed.map((message) => <li key={message}>{message}</li>)}
                  </ul>
                </div>
              </div>
            ) : null}
            {!blankNovel && detail.facts?.contradictions.length ? (
              <div className="banner warning">
                <AlertTriangle />
                <div className="banner-body">
                  <span className="banner-title">Сверить текст с планом</span>
                  <ReadingDisagreements key={id} scene={id} entries={detail.facts.contradictions} />
                  <div className="btn-row">
                    <Button size="sm" onClick={() => regenerate('minimal')} disabled={!!busy || proseLocked || cardDirty} icon={<Wand2 />}>
                      Исправить текст
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => refreshFromText(true)} disabled={!!busy || cardDirty || cardLocked}>
                      Вместо этого обновить план
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {(blankNovel || (!detail.prose && !prose.text)) && !busy ? (
              <Empty
                icon={<PenLine />}
                title={blankNovel && detail.prose ? 'Текст сцены очищен' : 'Эта сцена ещё не написана'}
                actions={
                  <Button variant="primary" icon={<Wand2 />} onClick={write} disabled={!!busy || proseLocked || cardDirty || !(card.beats.length || card.outcome)}>
                    {detail.prose ? 'Написать сцену заново' : 'Написать эту сцену'}
                  </Button>
                }
              >
                {card.beats.length || card.outcome
                  ? `${closely ? `Писатель будет следовать плану сцены (${plural(card.beats.length, 'step')}).` : 'Писатель самостоятельно найдёт путь к результату, указанному в плане.'} Вы увидите черновик по мере написания. Затем текст будет отредактирован, а изменения сюжета зафиксированы. Можно также начать писать вручную.`
                  : 'Сначала задайте результат сцены или начните писать вручную.'}
              </Empty>
            ) : null}
            {prose.error && (
              <div className="banner danger" role="alert">
                <AlertTriangle />
                <div className="banner-body">
                  <span className="banner-title">Последние изменения не сохранены</span>
                  <span>{prose.error}. Текст остаётся здесь. При вводе сохранение будет повторено.</span>
                  <div className="btn-row">
                    <Button size="sm" icon={<RefreshCw />} onClick={() => void prose.flush()} disabled={prose.status === 'saving'}>
                      Повторить сейчас
                    </Button>
                  </div>
                </div>
              </div>
            )}
            {styleOpen && styleReport && <StylePanel report={styleReport} onJump={(v) => setJump({ from: v.start, to: v.end })} onClose={() => setStyleOpen(false)} onSettings={() => go('settings', 'style')} />}
            <ProseEditor value={prose.text} onChange={text => { prose.edit(text); setRefreshed(null); }} banned={banned} readOnly={proseLocked} marks={marks} jump={jump} onReady={(api) => (editorApi.current = api)} placeholder={busy && !prose.text ? 'Подготовка текста…' : detail.prose ? undefined : `Начните писать или удерживайте ${isMac ? '⌥D' : 'Alt+D'} для диктовки…`} />
          </div>
        </div>
      </section>
      {p.life && detail.prose && notesOpen && !focus && <NotesPanel scene={id} notes={notes} onJump={jumpTo} onChanged={() => (load(), refresh())} footer={!proseLocked && <ReviseBox scene={id} />} />}

      {impact && (
        <Dialog
          title="Изменение затрагивает другие сцены"
          onClose={() => setImpact(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setImpact(null)}>
                Не сейчас
              </Button>
              <Button variant="primary" icon={<Waves />} onClick={() => post('/ripple/start', { change: impact.change }).then(() => (setImpact(null), go('ripple')), fail('Не удалось определить связанные изменения'))}>
                See knock-on changes
              </Button>
            </>
          }
        >
          <p className="muted" style={{ marginBottom: 12 }}>{impact.result.description}</p>
          <div className="list">
            {impact.result.impacts
              .filter((i) => i.scene !== id)
              .map((i) => (
                <div key={i.scene} className="list-item" style={{ cursor: 'default' }}>
                  <span className="hop">{i.hop <= 1 ? 'Directly affected' : 'Indirectly affected'}</span>
                  <span className="grow">
                    <div className="primary-text">
                      <span className="faint">Сцена {sceneNumber(i.scene)}</span> {p.scenes.find((s) => s.id === i.scene)?.card.title}
                    </div>
                    <div className="secondary-text">{i.reasons[0]}</div>
                  </span>
                  {i.conflict && <Badge kind="info" icon={<Lock />}>Заблокировано</Badge>}
                </div>
              ))}
          </div>
          <p className="faint" style={{ marginTop: 12 }}>Ничего не изменится, пока вы не примете предложения.</p>
        </Dialog>
      )}

      {review && <ProseReviewDialog review={review} onClose={() => setReview(null)} onDone={() => (setReview(null), load(), refresh())} />}

      {facts && (
        <Dialog
          title="Изменились факты или раскрытия читателю"
          onClose={() => setFacts(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setFacts(null)}>
                Пока нет
              </Button>
              <Button variant="primary" icon={<Waves />} onClick={acceptFacts} disabled={!!busy}>
                Update the plan and see knock-on changes
              </Button>
            </>
          }
        >
          <p className="muted" style={{ marginBottom: 16 }}>Принятие обновит факты и раскрытия этой сцены и покажет зависимые сцены. Раскрытие читателю само по себе не даёт знания персонажам.</p>
          <FactList title="Больше не подтверждено этой сценой" facts={facts.removed} kind="del" name={name} glossary={p.facts} changes={facts.fact_definitions?.details} />
          <FactList title="Подтверждено текущим текстом" facts={facts.added} kind="ins" name={name} glossary={p.facts} changes={facts.fact_definitions?.details} />
          <FactReferenceChanges title="Теперь раскрыто читателю" ids={facts.reader_reveals?.added} glossary={p.facts} changes={facts.fact_definitions?.details} />
          <FactReferenceChanges title="Больше не раскрыто в этой сцене" ids={facts.reader_reveals?.removed} glossary={p.facts} changes={facts.fact_definitions?.details} />
          <FactReferenceChanges title="Новые факты черновика" ids={facts.fact_definitions?.added} glossary={p.facts} changes={facts.fact_definitions?.details} definitionChange />
          <FactReferenceChanges title="Изменённые факты черновика" ids={facts.fact_definitions?.changed} glossary={p.facts} changes={facts.fact_definitions?.details} definitionChange />
          <FactReferenceChanges title="Больше не подтверждены черновиком" ids={facts.fact_definitions?.removed} glossary={p.facts} changes={facts.fact_definitions?.details} definitionChange />
        </Dialog>
      )}
    </SceneWorkspace>
  );
}

function FactList({ title, facts, kind, name, glossary, changes }: { title: string; facts: Fact[]; kind: 'ins' | 'del'; name: (id: string) => string; glossary: { id: string; statement: string }[]; changes?: { id: string; before: string | null; after: string | null }[] }) {
  if (!facts.length) return null;
  const verb: Record<string, string> = { knows: 'знает:', mentions: 'упоминает:', located_at: 'находится:', feels: 'испытывает:', wants: 'хочет:', dies: 'погибает:', event: '' };
  const definitions = new Map(glossary.map(f => [f.id, f.statement]));
  for (const change of changes ?? []) {
    const statement = kind === 'del' ? change.before : change.after;
    if (statement !== null) definitions.set(change.id, statement);
  }
  const label = (id: string) => definitions.get(id) ?? factLabel(glossary, id);
  return (
    <div style={{ marginBottom: 16 }}>
      <div className="section-title">{title}</div>
      <ul className="reasons" style={{ margin: 0 }}>
        {facts.map((f, i) => (
          <li key={i}>
            {kind === 'ins' ? <ins>{name(f.subject)} {verb[f.predicate]} {label(f.object)}</ins> : <del>{name(f.subject)} {verb[f.predicate]} {label(f.object)}</del>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SyncBanner({ state, busy, onReadBack, onRevise, onFresh, onKeep, cardDirty }: { state: string; busy: boolean; onReadBack: () => void; onRevise: () => void; onFresh: () => void; onKeep: () => void; cardDirty: boolean }) {
  if (cardDirty)
    return (
      <div className="banner info">
        <PenLine />
        <div className="banner-body">
          <span className="banner-title">Несохранённые изменения плана сцены</span>
          <span>Сохраните план, чтобы увидеть затронутые сцены. Текст не будет переписан без вашего согласия.</span>
        </div>
      </div>
    );
  if (state === 'prose_ahead')
    return (
      <div className="banner info">
        <ScanText />
        <div className="banner-body">
          <span className="banner-title">Вы изменили текст</span>
          <span>Обновите память сцены по текущему тексту. Сведения из удалённых фрагментов перестанут считаться подтверждёнными этой сценой.</span>
          <div className="btn-row">
            <Button size="sm" variant="primary" onClick={onReadBack} disabled={busy} icon={<ScanText />}>
              Обновить факты и связи
            </Button>
          </div>
        </div>
      </div>
    );
  if (state === 'card_ahead')
    return (
      <div className="banner warning">
        <AlertTriangle />
        <div className="banner-body">
          <span className="banner-title">План изменился после написания</span>
          <span>Точечно приведите текст в соответствие с планом, перепишите его или оставьте без изменений.</span>
          <div className="btn-row">
            <Button size="sm" variant="primary" onClick={onRevise} disabled={busy} icon={<Wand2 />}>
              Revise to match
            </Button>
            <Button size="sm" onClick={onFresh} disabled={busy}>
              Rewrite from the plan
            </Button>
            <Button size="sm" variant="ghost" onClick={onKeep} disabled={busy}>
              They already match
            </Button>
          </div>
        </div>
      </div>
    );
  if (state === 'conflict')
    return (
      <div className="banner danger">
        <AlertTriangle />
        <div className="banner-body">
          <span className="banner-title">Изменены и план, и текст</span>
          <span>{busy ? 'Сейчас выполняется задача. После её завершения можно будет выбрать верную версию.' : 'Перед следующим написанием выберите верную версию сцены.'}</span>
          <div className="btn-row">
            <Button size="sm" onClick={onReadBack} disabled={busy}>
              Верен текст
            </Button>
            <Button size="sm" onClick={onRevise} disabled={busy}>
              Верен план
            </Button>
          </div>
        </div>
      </div>
    );
  return null;
}

function KnowledgePanel({ detail, name, facts, onOpen }: { detail: SceneDetail; name: (id: string) => string; facts: { id: string; statement: string }[]; onOpen: (c: string) => void }) {
  if (!detail.states.length) return null;
  return (
    <div className="stack" style={{ gap: 10, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <span className="label">Что они знают к концу сцены</span>
      {detail.states.map((s) => {
        const before = new Set(s.before?.knows ?? []);
        const after = s.after?.knows ?? s.before?.knows ?? [];
        return (
          <div key={s.character} className="stack" style={{ gap: 6 }}>
            <button className="row" style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', color: 'inherit' }} onClick={() => onOpen(s.character)}>
              <Avatar id={s.character} name={name(s.character)} />
              <strong>{name(s.character)}</strong>
              {s.after?.alive === false && <Badge kind="danger">dies</Badge>}
            </button>
            <div className="knows">
              {after.length ? (
                after.map((f) => (
                  <span key={f} className={`chip ${before.has(f) ? '' : 'new'}`} style={{ '--h': before.has(f) ? 60 : 150 } as React.CSSProperties} title={factLabel(facts, f)}>
                    {!before.has(f) && '+ '}
                    {factLabel(facts, f).length > 60 ? factLabel(facts, f).slice(0, 58) + '…' : factLabel(facts, f)}
                  </span>
                ))
              ) : (
                <span className="faint">Пока ничего</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ProseReviewDialog({ review, onClose, onDone }: { review: ProseReview; onClose: () => void; onDone: () => void }) {
  const { fail } = useApp();
  const [mode, setMode] = useState<'inline' | 'side'>('inline');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      wide
      title={review.title}
      onClose={onClose}
      footer={
        <>
          <span className="segmented" style={{ marginRight: 'auto' }}>
            <button aria-pressed={mode === 'inline'} onClick={() => setMode('inline')}>
              Inline
            </button>
            <button aria-pressed={mode === 'side'} onClick={() => setMode('side')}>
              Side by side
            </button>
          </span>
          <Button variant="ghost" onClick={onClose}>
            Отклонить
          </Button>
          <Button
            variant="primary"
            icon={<Check />}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await review.apply(review.after);
                onDone();
              } catch (e) {
                fail('Не удалось внести изменение')(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Принять
          </Button>
        </>
      }
    >
      {review.summary && <p className="muted" style={{ marginBottom: 16 }}>{review.summary}</p>}
      {mode === 'inline' ? <ProseDiff before={review.before} after={review.after} /> : <ProseSideBySide before={review.before} after={review.after} />}
    </Dialog>
  );
}

export { CardDiff };

const RULE: Record<string, string> = {
  never: 'Запреты',
  prefer: 'Предпочтительное слово',
  banned: 'Запрещённая формулировка',
  spelling: 'Орфография',
  'em-dash': 'Длинное тире',
  semicolon: 'Точки с запятой',
  exclamation: 'Восклицательные знаки',
  quotes: 'Кавычки',
  'dialogue-tag': 'Глаголы речи',
  'sentence-length': 'Sentence length',
  pov: 'Точка зрения',
  tense: 'Время повествования',
  contraction: 'Сокращения',
  adverb: 'Наречия',
  'filter-word': 'Слова-фильтры',
  rhythm: 'Ритм',
  'dialogue-share': 'Amount of dialogue',
  'paragraph-length': 'Длина абзаца',
};

/** Every style-sheet violation in the scene, grouped by rule; click one to jump to it. */
function StylePanel({ report, onJump, onClose, onSettings }: { report: StyleReport; onJump: (v: StyleViolation) => void; onClose: () => void; onSettings: () => void }) {
  const groups = new Map<string, StyleViolation[]>();
  for (const v of report.violations) groups.set(v.rule, [...(groups.get(v.rule) ?? []), v]);
  const ordered = [...groups.entries()].sort((a, b) => Number(b[1][0].kind === 'enforced') - Number(a[1][0].kind === 'enforced'));
  return (
    <div className="style-panel">
      <div className="row">
        <strong className="grow">
          {report.enforced ? `${plural(report.enforced, 'rule')} нарушено` : 'Нарушений стиля нет'}
          {report.guided > 0 && <span className="faint" style={{ fontWeight: 400 }}> · {plural(report.guided, 'suggestion')}</span>}
        </strong>
        <Button size="sm" variant="ghost" onClick={onSettings}>
          Writing style settings
        </Button>
        <Button size="sm" variant="ghost" iconOnly icon={<X />} tip="Закрыть" onClick={onClose} />
      </div>
      <div className="style-stats faint">
        {report.stats.sentence_mean} слов a sentence · {Math.round(report.stats.dialogue_share * 100)}% dialogue · {report.stats.adverbs_per_1000} adverbs per 1,000
      </div>
      {ordered.map(([rule, vs]) => (
        <div key={rule} className="style-group">
          <div className="row" style={{ gap: 6 }}>
            <span className={`sev ${vs[0].kind === 'enforced' ? 'high' : 'low'}`} />
            <span style={{ fontWeight: 600 }}>{RULE[rule] ?? rule}</span>
            <span className="faint">{vs.length}</span>
          </div>
          <div className="style-hits">
            {vs.slice(0, 12).map((v, i) =>
              v.end > v.start ? (
                <button key={i} className="style-hit" onClick={() => onJump(v)} title={v.message}>
                  {v.text.length > 40 ? v.text.slice(0, 38) + '…' : v.text}
                  {v.fix !== undefined && <span className="faint"> → {v.fix || 'remove'}</span>}
                </button>
              ) : (
                <span key={i} className="faint" style={{ fontSize: 'var(--fs-label)' }}>
                  {v.message}
                </span>
              ),
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function ReadingDisagreements({ scene, entries }: { scene: string; entries: Contradiction[] }) {
  const { project: p } = useApp();
  if (!p) return null;
  const payoffs = p.obligationIssues.filter((i) => i.scene === scene && i.reportedPayoffs?.length);
  const list = (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {entries.map((item, i) => {
        const setup = item.field === 'sets_up' && /^plants ([a-z0-9-]+)$/.exec(item.card_says)?.[1];
        const payoff = item.field === 'pays_off' && /^pays off ([a-z0-9-]+)$/.exec(item.card_says)?.[1];
        const reveal = item.field === 'reveals' && /^reveals ([a-z0-9-]+)$/.exec(item.card_says)?.[1];
        const target = p.obligations.find((o) => o.id === (setup || payoff));
        const learns = /^deltas\.(.+)\.learns$/.exec(item.field);
        const person = learns && p.characters.find((c) => c.id === learns[1]);
        const learned = person && p.facts.find((f) => `${person.id} learns ${f.id}` === item.card_says);
        const plan = reveal ? `Раскрыть читателю «${p.facts.find(f => f.id === reveal)?.statement ?? reveal}»`
          : setup ? `Подготовить завязку «${target?.description ?? setup}»`
          : payoff ? `Разрешить завязку «${target?.description ?? payoff}»`
          : learned && person ? `${person.bio.name} узнаёт «${learned.statement}»` : item.card_says;
        const analysis = item.prose_says === 'not revealed in the prose' ? 'Раскрытие факта в тексте не подтверждено.'
          : item.prose_says === 'not planted in the prose' ? 'Завязка в тексте не найдена.'
          : item.prose_says === 'not paid off in the prose' ? 'Развязка в тексте не найдена.'
          : item.prose_says === 'not established in the prose' ? 'Текст этого не подтверждает.' : item.prose_says;
        return (
          <li key={i} style={{ marginBottom: 5 }}>
            <div><strong>План</strong> {plan}</div>
            <div><strong>Последний анализ</strong> {analysis}</div>
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      {payoffs.map((issue) => (
        <div key={issue.obligation}>
          {issue.message}
          <PayoffLinks scenes={issue.reportedPayoffs} />
        </div>
      ))}
      {entries.length > 3 ? (
        <details>
          <summary style={{ cursor: 'pointer' }}>Проверить расхождения ({entries.length})</summary>
          {list}
        </details>
      ) : list}
    </>
  );
}

function PayoffLinks({ scenes }: { scenes?: string[] }) {
  const { project, go } = useApp();
  if (!scenes?.length || !project) return null;
  return (
    <div className="btn-row">
      {scenes.map((id) => (
        <Button key={id} variant="ghost" size="sm" onClick={() => go('scene', id)}>
          Check possible payoff in scene {project.scenes.findIndex((scene) => scene.id === id) + 1}
        </Button>
      ))}
    </div>
  );
}

/** What this scene plants for later and what it pays off, from the obligations ledger. */
function LedgerFields({ card, onChange }: { card: SceneCard; onChange: <K extends 'sets_up' | 'pays_off'>(k: K, v: SceneCard[K]) => void }) {
  const { project: p, go } = useApp();
  if (!p) return null;
  const opts = p.obligations.map((o) => ({ id: o.id, label: `${OBLIGATION_KIND[o.kind]}: ${o.description.length > 50 ? o.description.slice(0, 48) + '…' : o.description}` }));
  const order = p.scenes.map((s) => s.id);
  const here = order.indexOf(card.id);
  const open = p.obligations.filter((o) => o.status !== 'dropped' && o.setup_scene && order.indexOf(o.setup_scene) < here && (!o.payoff_scene || order.indexOf(o.payoff_scene) > here) && !card.pays_off.includes(o.id));
  const issues = p.obligationIssues.filter((i) => i.scene === card.id);
  return (
    <div className="ledger-fields">
      <div className="row">
        <Link2 size={14} className="faint" />
        <span className="grow" style={{ fontWeight: 600, fontSize: 'var(--fs-label)' }}>
          Setups and payoffs
        </span>
        <Button size="sm" variant="ghost" onClick={() => go('threads', 'ledger')}>
          Показать все
        </Button>
      </div>
      <Field label="Закладывает">
        <TagSelect value={card.sets_up} options={opts} onChange={(v) => onChange('sets_up', v)} placeholder="Добавить завязку…" />
      </Field>
      <Field label="Раскрывает">
        <TagSelect value={card.pays_off} options={opts} onChange={(v) => onChange('pays_off', v)} placeholder="Добавить раскрытие…" />
      </Field>
      {open.length > 0 && (
        <div className="faint" style={{ fontSize: 'var(--fs-label)', lineHeight: 1.5 }}>
          Set up earlier and not to be paid off yet: {open.slice(0, 4).map((o) => o.description).join('; ')}
          {open.length > 4 ? ` and ${open.length - 4} more` : ''}.
        </div>
      )}
      {issues.map((i, k) => (
        <div key={k} className="row" style={{ gap: 6, color: 'var(--warning)', fontSize: 'var(--fs-label)' }}>
          <AlertTriangle size={12} />
          <div>
            {i.message}
            <PayoffLinks scenes={i.reportedPayoffs} />
          </div>
        </div>
      ))}
    </div>
  );
}


function FactReferenceChanges({ title, ids, glossary, changes, definitionChange }: {
  title: string; ids?: string[]; glossary: { id: string; statement: string }[];
  changes?: { id: string; before: string | null; after: string | null }[];
  definitionChange?: boolean;
}) {
  if (!ids?.length) return null;
  return <div style={{ marginBottom: 16 }}>
    <div className="section-title">{title}</div>
    <ul className="reasons" style={{ margin: 0 }}>{ids.map(id => {
      const change = changes?.find(d => d.id === id);
      return <li key={id}>{definitionChange && change?.before && change.after
        ? <><del>{change.before}</del> → <ins>{change.after}</ins></>
        : change?.after ?? change?.before ?? factLabel(glossary, id)}</li>;
    })}</ul>
  </div>;
}
