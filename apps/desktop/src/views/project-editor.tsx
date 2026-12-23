import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronRight, MessageSquareText, RefreshCw, Sparkles, X } from 'lucide-react';
import { get, post, runJob } from '../lib/api';
import { errorMessage, useApp } from '../lib/app';
import { useResumable } from '../lib/jobs';
import { useUnsavedChanges } from '../lib/unsaved';
import { Button, Empty, Field, Working } from '../components/ui';
import { ProjectChangeContent } from '../components/project-change';
import type { ProjectEditApplied, ProjectEditPreview, ProjectEditTarget } from '@quillgon/core';

type TargetKind = 'character' | 'voice' | 'chapter' | 'card' | 'prose' | 'fact' | 'thread' | 'plot_point' | 'location' | 'intent';
type Target = ProjectEditTarget;
/** Only display fields cross this boundary; the server keeps the validated patch. */
export type ProjectEditPreviewView = ProjectEditPreview;

const KINDS: Record<TargetKind, string> = {
  character: 'Персонаж', voice: 'Голос персонажа', chapter: 'Глава', card: 'Карточка сцены',
  prose: 'Текст сцены', fact: 'Факт', thread: 'Сюжетная линия', plot_point: 'Сюжетный поворот',
  location: 'Место', intent: 'Замысел книги',
};

export function projectEditFocus(value?: string): Target | undefined {
  if (!value) return undefined;
  const at = value.indexOf(':');
  const kind = value.slice(0, at) as TargetKind;
  const id = value.slice(at + 1);
  return at > 0 && id && Object.hasOwn(KINDS, kind) ? { kind, id } : undefined;
}

export function ProjectEditor({ focus: initialFocus }: { focus?: string }) {
  const { project: p, refresh, toast, markSaved, go } = useApp();
  const [instruction, setInstruction] = useState('');
  const [focus, setFocus] = useState(initialFocus ?? '');
  const [preview, setPreview] = useState<ProjectEditPreviewView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [localBusy, setBusy] = useState<string | null>(null);
  const mounted = useRef(true);
  const loadVersion = useRef(0);
  const edited = useRef(false);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    try {
      const current = await get<ProjectEditPreviewView | null>('/project-edit');
      if (!mounted.current || version !== loadVersion.current) return;
      setPreview(current);
      setLoadError(null);
      if (current && !edited.current) {
        setInstruction(current.instruction);
        if (!initialFocus && current.focus) setFocus(`${current.focus.kind}:${current.focus.id}`);
      }
    } catch (e) {
      if (mounted.current && version === loadVersion.current) setLoadError(errorMessage(e));
    } finally {
      if (mounted.current && version === loadVersion.current) setLoading(false);
    }
  }, [initialFocus]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);
  useEffect(() => { setFocus(initialFocus ?? ''); }, [initialFocus]);

  const proposing = useResumable('/project-edit/propose', undefined, () => { void load(); });
  const applying = useResumable('/project-edit/apply', undefined, () => { void load(); void refresh(); });
  const busy = localBusy ?? (proposing ? 'Подготовка изменений' : applying ? 'Сохранение изменений' : null);
  useUnsavedChanges(instruction.trim().length > 0 && instruction !== preview?.instruction && !busy, 'поручение помощнику');

  if (!p) return null;
  if (p.book.kind !== 'novel') return <div className="page"><Empty icon={<MessageSquareText />} title="Помощник проекта доступен для романов">Для этого типа книги используйте его рабочие инструменты.</Empty></div>;

  const changeInstruction = (text: string) => { edited.current = true; setInstruction(text); };
  const propose = async () => {
    if (!instruction.trim() || busy) return;
    setBusy('Подготовка изменений');
    try {
      const result = await runJob<ProjectEditPreviewView>('/project-edit/propose', { instruction: instruction.trim(), focus: projectEditFocus(focus) });
      if (mounted.current) {
        setPreview(result);
        setInstruction(result.instruction);
        setLoadError(null);
        edited.current = false;
      }
    } catch (e) {
      toast({ kind: 'error', message: 'Не удалось подготовить изменения', detail: errorMessage(e) });
    } finally {
      if (mounted.current) setBusy(null);
    }
  };
  const apply = async () => {
    if (!preview || busy) return;
    setBusy('Сохранение изменений');
    try {
      const result = await runJob<ProjectEditApplied>('/project-edit/apply', { id: preview.id });
      if (mounted.current) {
        setPreview(null);
        setInstruction('');
        edited.current = false;
      }
      markSaved();
      toast({ kind: result.warnings?.length ? 'warning' : 'success', message: 'Изменения проекта сохранены', detail: result.warnings?.join(' '), action: { label: 'История', run: () => go('history') } });
      await refresh();
    } catch (e) {
      toast({ kind: 'error', message: 'Изменения не сохранены', detail: errorMessage(e) });
    } finally {
      if (mounted.current) setBusy(null);
    }
  };
  const discard = async () => {
    if (!preview || busy) return;
    setBusy('Отклонение предложения');
    try {
      await post('/project-edit/discard', { id: preview.id });
      setPreview(null);
      // Keep the request available for refinement and another attempt.
      edited.current = true;
    } catch (e) {
      toast({ kind: 'error', message: 'Не удалось отклонить предложение', detail: errorMessage(e) });
    } finally { if (mounted.current) setBusy(null); }
  };

  const chapters = p.structure.acts.flatMap(a => a.chapters);
  const groups = [
    { name: 'Главы', kind: 'chapter', items: chapters.map(c => ({ id: c.id, label: c.title || c.id })) },
    { name: 'Карточки сцен', kind: 'card', items: p.scenes.map(s => ({ id: s.id, label: s.card.title || s.id })) },
    { name: 'Тексты сцен', kind: 'prose', items: p.scenes.map(s => ({ id: s.id, label: s.card.title || s.id })) },
    { name: 'Персонажи', kind: 'character', items: p.characters.map(c => ({ id: c.id, label: c.bio.name })) },
    { name: 'Голоса персонажей', kind: 'voice', items: p.characters.map(c => ({ id: c.id, label: c.bio.name })) },
    { name: 'Факты', kind: 'fact', items: p.facts.map(f => ({ id: f.id, label: f.statement })) },
    { name: 'Сюжетные линии', kind: 'thread', items: p.threads.map(t => ({ id: t.id, label: t.title || t.id })) },
    { name: 'Сюжетные повороты', kind: 'plot_point', items: p.plotPoints.map(t => ({ id: t.id, label: t.title || t.id })) },
    { name: 'Места', kind: 'location', items: p.locations.map(l => ({ id: l.id, label: l.name })) },
  ];
  const examples = ['Уточни описание второй главы по её сценам.', 'Исправь карточку сцены по текущему тексту.', 'Убери устаревший факт и связанные с ним упоминания в плане.'];

  return <div className="page"><div className="page-inner wide project-editor">
    <div className="page-head"><div><span className="eyebrow">РАБОТА С КНИГОЙ</span><h1>Помощник проекта</h1><p className="sub">Попросите изменить персонажа, факты и связи, описание главы, план или конкретный текст. Помощник подготовит правки для просмотра и сохранения.</p></div></div>
    <section className="project-command-form stack" aria-label="Поручение помощнику">
      <Field label="Что изменить" hint="Можно выбрать объект или назвать его в поручении.">
        <select className="select" value={focus} disabled={!!busy} onChange={e => setFocus(e.target.value)}>
          <option value="">Весь проект — найти по поручению</option>
          <option value="intent:book">Замысел книги</option>
          {groups.filter(g => g.items.length).map(g => <optgroup key={g.kind} label={g.name}>{g.items.map(item => <option key={item.id} value={`${g.kind}:${item.id}`}>{item.label}</option>)}</optgroup>)}
        </select>
      </Field>
      <Field label="Ваше поручение">
        <textarea className="textarea" rows={5} value={instruction} disabled={!!busy} onChange={e => changeInstruction(e.target.value)} placeholder="Например: исправь описание главы, убери из него встречу, которую я удалил из текста, и обнови связанные факты." />
      </Field>
      {!preview && !instruction && <div className="project-command-examples">{examples.map(text => <button key={text} className="project-example" disabled={!!busy} onClick={() => changeInstruction(text)}><ChevronRight size={14} />{text}</button>)}</div>}
      <div className="btn-row"><Button variant="primary" icon={<Sparkles />} onClick={propose} disabled={!instruction.trim() || !!busy || loading || !!loadError}>{preview ? 'Подготовить заново' : 'Подготовить изменения'}</Button><span className="faint">Предложение сохраняется: к нему можно вернуться позже.</span></div>
    </section>
    {busy && <Working job={proposing ?? applying} fallback={busy} />}
    {loadError && <div className="banner danger" role="alert"><AlertTriangle /><div className="banner-body"><span className="banner-title">Не удалось загрузить предложение</span><p>{loadError}</p><Button size="sm" icon={<RefreshCw />} onClick={() => void load()}>Повторить</Button></div></div>}
    {preview && <section className="project-edit-preview stack" aria-label="Подготовленные изменения">
      <div><h2>Подготовленные изменения</h2><p>{preview.summary}</p></div>
      {preview.stale && <div className="banner warning" role="alert"><AlertTriangle /><div className="banner-body"><span className="banner-title">Проект изменился после подготовки</span><p>Нажмите «Подготовить заново», чтобы учесть последние правки.</p></div></div>}
      {!!preview.questions.length && <div className="banner info"><MessageSquareText /><div className="banner-body"><span className="banner-title">Уточнения</span><ul>{preview.questions.map((q, i) => <li key={i}>{q}</li>)}</ul><p>Добавьте ответ в поручение и нажмите «Подготовить заново».</p></div></div>}
      {!!preview.warnings.length && <div className="banner warning"><AlertTriangle /><div className="banner-body"><span className="banner-title">Связанные изменения</span><ul>{preview.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div></div>}
      {preview.changes.map((change, index) => <details className="project-change" key={`${change.target.kind}:${change.target.id}:${index}`} open={preview.changes.length < 4 || undefined}>
        <summary><ChevronRight size={16} /><span><span className="faint">{KINDS[change.target.kind as TargetKind] ?? 'Связанные данные'}</span><strong>{change.label}</strong></span></summary>
        <ProjectChangeContent change={change} />
      </details>)}
      {!preview.changes.length && <p className="muted">Изменений для сохранения нет. Можно уточнить поручение.</p>}
      <div className="btn-row project-edit-actions"><Button variant="primary" icon={<Check />} onClick={apply} disabled={!preview.changes.length || !!busy || !!loadError || !!preview.stale || !!preview.questions.length}>Применить изменения</Button><Button variant="ghost" icon={<X />} onClick={discard} disabled={!!busy}>Отклонить предложение</Button></div>
    </section>}
  </div></div>;
}
