import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, FileText, Lock, LockOpen, PenLine, Trash2, WandSparkles } from 'lucide-react';
import { isSlugLine, layoutScreenplay, scriptChecks } from '@quillgon/core/screenplay';
import type { Screenplay } from '@quillgon/core';
import { Badge, Button, Dialog, Field, Segmented, TagSelect, Working } from '../components/ui';
import { useConfirm } from '../components/confirm';
import { ProseSideBySide } from '../components/diff';
import { useProseAutosave } from '../hooks/use-prose-autosave';
import { useSceneDetail } from '../hooks/use-scene-detail';
import { useApp, errorMessage } from '../lib/app';
import { del, get, post, put, subscribe } from '../lib/api';
import { useResumable } from '../lib/jobs';
import { useUnsavedChanges } from '../lib/unsaved';
import { plural } from '../lib/util';
import type { SceneCard, SceneDetail } from '../lib/types';
import { ScriptSheet } from './film-pages';

type Rewrite = Awaited<ReturnType<Screenplay['revision']>>;
type Read = ReturnType<Screenplay['notes']>;
const sizes = [
  [0.32, 'Мгновение'], [0.7, 'Кратко'], [1.25, 'Стандарт'], [2.3, 'Расширенно'],
] as const;

export function FilmScene({ id }: { id: string }) {
  const { project, go, markSaveFailed, markSaved, job, jobs, fail, refresh, toast, focus, setFocus } = useApp();
  const p = project!;
  const film = p.film!;
  const confirm = useConfirm();
  const [mode, setMode] = useState<'page' | 'edit' | 'plan'>(film.spans[id] ? 'page' : 'plan');
  const [direction, setDirection] = useState('');
  const [lineChange, setLineChange] = useState(0);
  const [proposed, setProposed] = useState<Rewrite>();
  const [notes, setNotes] = useState<Read>(null);
  const [stream, setStream] = useState('');
  const [busy, setBusy] = useState(false);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const base = '/scenes/' + id;
  const revise = '/film/' + id + '/revise';
  const prose = useProseAutosave<SceneDetail>({
    docKey: id,
    save: (key, body, { keepalive }) => put('/scenes/' + key + '/prose', { body }, { keepalive }),
    onSaved: () => markSaved(),
    onError: (e, _key, retry) => {
      markSaveFailed(errorMessage(e));
      toast({ kind: 'error', message: 'Правки сценария не сохранены', detail: errorMessage(e), action: { label: 'Повторить', run: () => void retry() } });
    },
  });
  const { detail, card, setCard, cardDirty, load, accept, discardCard, loadError } = useSceneDetail(id, { refreshKey: p.scenes, prose });
  useUnsavedChanges(cardDirty, 'scene plan');
  useUnsavedChanges(prose.hasUnsaved, 'script edits', { inApp: false, flush: prose.flush });
  useResumable(revise, undefined, (finished) => setProposed(finished.result as Rewrite));
  useEffect(() => {
    let live = true;
    get<{ notes: Read }>('/film/notes/' + id).then((d) => { if (live) setNotes(d.notes); }, () => { if (live) setNotes(null); });
    return () => { live = false; };
  }, [id, detail?.prose?.body]);
  useEffect(() => subscribe((type, data) => {
    if (type === 'draft' && (data.scene ?? data.id) === id) setStream(data.text ?? '');
  }), [id]);
  const body = prose.text;
  const proof = useMemo(() => layoutScreenplay([{ id, body }]), [id, body]);
  const adjustment = lineChange < 0 && proof.rows + lineChange < 5 ? 0 : lineChange;
  const local = useMemo(() => scriptChecks([{ id, body }]), [id, body]);
  const span = film.spans[id];
  const index = p.scenes.findIndex((s) => s.id === id);
  const written = !!body.trim();
  const working = jobs.length > 0 || busy;
  const locked = !!card && (card.status === 'locked' || card.lock !== 'none');
  const heading = card?.film?.heading ?? '';
  const headingOK = isSlugLine(heading) && (heading.startsWith('.') || /\s[-–—]\s*\S+/.test(heading));
  const suggestions = film.coverage?.stale ? [] : film.coverage?.coverage.priorities.filter((n) => n.scene === id) ?? [];

  if (loadError) return <div className="stack"><p>{loadError}</p><Button onClick={() => go('build')}>Вернуться к плану сцен</Button></div>;
  if (!detail || !card) return <Working fallback="Загрузка сцены…" />;
  const update = (fields: Partial<SceneCard>) => setCard({ ...card, ...fields });
  const doWork = async (work: () => Обещание<void>) => {
    setBusy(true);
    try {
      if (!(await prose.flush())) return;
      await work();
    } catch (e) {
      fail('Не удалось обновить сцену')(e);
    } finally { setBusy(false); }
  };
  const saveCard = () => doWork(async () => {
    const { scene } = await put<{ scene: SceneDetail }>(base + '/card', { card: { ...card, pov: card.characters[0] ?? card.pov } });
    accept(scene);
    await refresh();
    markSaved();
  });
  const toggle = () => doWork(async () => {
    const status = locked ? 'draft' : 'locked';
    accept(await post(base + '/status', { status, lock: locked ? 'none' : 'both' }));
    await refresh();
  });
  const write = () => doWork(async () => {
    try {
      await job(base + '/write', {}, 'Черновик сцены');
      await load();
      setMode('page');
    } finally { setStream(''); }
  });
  const request = (dialogueOnly = false) => doWork(async () => {
    setProposed(await job<Rewrite>(revise, { direction, dialogueOnly, lineChange: dialogueOnly ? 0 : adjustment }, dialogueOnly ? 'Dialogue rehearsal' : 'Revision'));
  });
  const apply = (preview: Rewrite) => doWork(async () => {
    await post('/film/' + id + '/apply', { body: preview.body, version: preview.version });
    setProposed(undefined);
    setLineChange(0);
    setDirection('');
    await load();
    await refresh();
    setMode('page');
    toast({ kind: 'success', message: 'Правки применены', detail: 'Предыдущий черновик сохранён в истории.' });
  });
  const remove = async () => {
    if (!await confirm({ title: 'Удалить эту сцену?', message: 'Удалить план сцены и написанный текст. Копия останется в истории.', confirmLabel: 'Удалить сцену', danger: true })) return;
    await doWork(async () => {
      await del(base);
      prose.discard();
      await refresh();
      go('build');
    });
  };
  const jump = (line: number) => {
    setMode('edit');
    requestAnimationFrame(() => {
      const area = textArea.current;
      if (!area) return;
      const lines = body.split('\n');
      const from = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0);
      area.focus();
      area.setSelectionRange(from, from + (lines[line - 1]?.length ?? 0));
      area.scrollTop = Math.max(0, (line - 3) * parseFloat(getComputedStyle(area).lineHeight));
    });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <span className="eyebrow">СЦЕНА {index + 1} OF {p.scenes.length}{span && ' / ' + (span.from === span.to ? 'СТРАНИЦА ' + span.from : 'СТРАНИЦЫ ' + span.from + '–' + span.to)}</span>
          <h1>{card.title}</h1>
        </div>
        <div className="row">
          <Button size="sm" iconOnly icon={<ArrowLeft />} tip="Предыдущая сцена" disabled={!detail.prev} onClick={() => go('scene', detail.prev!)} />
          <Button size="sm" iconOnly icon={<ArrowRight />} tip="Следующая сцена" disabled={!detail.next} onClick={() => go('scene', detail.next!)} />
          <Button size="sm" icon={locked ? <LockOpen /> : <Lock />} disabled={working || cardDirty} onClick={toggle}>{locked ? 'Разблокировать' : 'Заблокировать'}</Button>
          {focus && <Button size="sm" onClick={() => setFocus(false)}>Выйти из режима концентрации</Button>}
        </div>
      </div>
      <div className="film-workbench">
        <div className="stack">
          <div className="film-toolbar">
            <Segmented value={mode} options={[{ value: 'page', label: 'Предпросмотр' }, { value: 'edit', label: 'Fountain' }, { value: 'plan', label: 'План сцены' }]} onChange={setMode} />
            {cardDirty ? <Badge kind="warning">План не сохранён</Badge> : locked ? <Badge icon={<Lock />}>Заблокировано</Badge> : written && <span className="muted">{plural(proof.rows, 'line')} · {prose.status === 'saved' ? 'Сохранено' : prose.status === 'error' ? 'Save failed' : 'Saving…'}</span>}
          </div>
          {mode === 'plan' ? (
            <fieldset className="film-fields stack" disabled={locked || working}>
              <Field label="Рабочее название"><input className="input" value={card.title} onChange={(e) => update({ title: e.target.value })} /></Field>
              <Field label="Заголовок сцены" hint={written ? 'For future drafts. To change the page, edit the heading in Fountain too.' : 'Use INT. or EXT. and include the time of day.'}>
                <input className="input mono" value={heading} onChange={(e) => update({ film: { ...card.film, heading: e.target.value.toUpperCase(), weight: card.film?.weight ?? 1.25 } })} />
              </Field>
              <Field label="Персонажи в сцене">
                <TagSelect value={card.characters.filter((person) => p.characters.find((c) => c.id === person)?.bio.name !== 'ACTION')}
                  options={p.characters.filter((c) => c.bio.name !== 'ACTION').map((c) => ({ id: c.id, label: c.bio.name }))}
                  onChange={(characters) => update({ characters, film: card.film && { ...card.film, heard_only: card.film.heard_only?.filter((id) => characters.includes(id)) } })} />
              </Field>
              {card.film && card.characters.some((id) => p.characters.some((c) => c.id === id && c.bio.name !== 'ACTION')) && (
                <Field label="Только голос" hint="Голос по телефону или за кадром. Эти персонажи не участвуют в видимом действии.">
                  <TagSelect value={card.film.heard_only ?? []} options={p.characters.filter((c) => c.bio.name !== 'ACTION' && card.characters.includes(c.id)).map((c) => ({ id: c.id, label: c.bio.name }))}
                    onChange={(heard_only) => update({ film: { ...card.film!, heard_only } })} />
                </Field>
              )}
              <Field label="Напряжение"><textarea className="input" rows={3} value={card.purpose} onChange={(e) => update({ purpose: e.target.value })} placeholder="Что персонажу нужно сейчас? Кто или что ему мешает?" /></Field>
              <Field label="Что остаётся невысказанным?"><textarea className="input" rows={2} value={card.unsaid ?? ''} onChange={(e) => update({ unsaid: e.target.value })} /></Field>
              <Field label="Что меняется к концу сцены?"><textarea className="input" rows={2} value={card.outcome} onChange={(e) => update({ outcome: e.target.value })} /></Field>
              {card.film?.callbacks?.map((beat, i) => (
                <Field key={beat.id} label={(beat.kind === 'setup' ? 'Setup' : 'Payoff') + ' · ' + beat.id}>
                  <textarea className="input" rows={2} value={beat.beat} onChange={(e) => update({
                    film: { ...card.film!, callbacks: card.film!.callbacks!.map((b, j) => i === j ? { ...b, beat: e.target.value } : b) },
                  })} />
                </Field>
              ))}
              {card.film?.story?.map((q, i) => <details key={q.id} className="film-details">
                <summary>{q.question}</summary>
                {(['show', 'consequence'] as const).map((part) => {
                  const by = part === 'show' ? 'show_by' : 'consequence_by';
                  const physical = part === 'show' ? 'show_action' : 'consequence_action';
                  const here = part === 'consequence' || q.setup === card.id;
                  const location = here ? card : p.scenes.find((s) => s.card.id === q.setup)?.card;
                  const cast = location?.characters;
                  const voiceOnly = q[by] && location?.film?.heard_only?.includes(q[by]);
                  const change = (field: typeof part | typeof by | typeof physical, value?: string | boolean) => update({
                    film: { ...card.film!, story: card.film!.story!.map((link, j) => i === j ? { ...link, [field]: value } : link) },
                  });
                  return <div key={part} className="stack">
                    <Field label={part === 'show' ? 'Причина в ' + q.setup : 'Последствие здесь'}>
                      <textarea className="input" rows={3} value={q[part]} onChange={(e) => change(part, e.target.value)} />
                    </Field>
                    <Field label={part === 'show' ? 'Who sets this up?' : 'Who acts on it?'}>
                      <select className="input" value={q[by] ?? ''} onChange={(e) => change(by, e.target.value || undefined)}>
                        <option value="">Без конкретного персонажа</option>
                        {q[by] && !cast?.includes(q[by]) && <option value={q[by]}>Больше не в этой сцене</option>}
                        {p.characters.filter((c) => cast?.includes(c.id) && c.bio.name !== 'ACTION')
                          .map((c) => <option key={c.id} value={c.id}>{c.bio.name}</option>)}
                      </select>
                    </Field>
                    <label className="film-check"><input type="checkbox" checked={!!q[physical]}
                      onChange={(e) => change(physical, e.target.checked || undefined)} />
                      <span>Требовать физическое действие<small>{voiceOnly && q[physical]
                        ? 'This person is heard only. Choose a visible performer or clear this option.'
                        : 'Одного диалога недостаточно для подтверждения события.'}</small></span>
                    </label>
                  </div>;
                })}
                <Button size="sm" onClick={() => update({ film: { ...card.film!, story: card.film!.story!.filter((_, j) => i !== j) } })}>Удалить проверку</Button>
              </details>)}
              {card.film?.pace && <Field label="Темп" hint={card.film.pace.cut + ' Give the space to ' + card.film.pace.to + '.'}>
                <Button size="sm" onClick={() => update({ film: { ...card.film!, pace: undefined } })}>Восстановить исходную долю объёма</Button>
              </Field>}
              <Field label="Относительный объём" hint="Quillgon распределяет оставшиеся страницы между ненаписанными сценами.">
                <select className="select" value={card.film?.weight ?? 1.25} onChange={(e) => update({ film: { ...card.film, heading, weight: +e.target.value } })}>
                  {sizes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  {card.film && !sizes.some(([v]) => v === card.film?.weight) && <option value={card.film.weight}>Как при импорте</option>}
                </select>
              </Field>
              {cardDirty && <div className="row">
                <Button variant="primary" disabled={!headingOK || !card.title.trim()} icon={<Check />} onClick={saveCard}>Сохранить план сцены</Button>
                <Button variant="ghost" onClick={discardCard}>Отклонить</Button>
                {!headingOK && <span className="muted">Укажите место и время суток.</span>}
              </div>}
              <div><Button size="sm" variant="ghost" disabled={cardDirty} icon={<Trash2 />} onClick={remove}>Удалить сцену</Button></div>
            </fieldset>
          ) : mode === 'edit' ? (
            <>
              <textarea className="film-editor" aria-label="Сцена Fountain" spellCheck ref={textArea} value={body} readOnly={locked || busy}
                placeholder={heading + '\n\nA line of action in the present tense.\n\nSPEAKER\nOne line of dialogue.'}
                onChange={(e) => prose.edit(e.target.value)} />
              <p className="muted">Пустые строки разделяют действие и диалог. Имя говорящего пишется прописными буквами, реплика сразу под ним. Ремарка — отдельной строкой. Изменения сохраняются автоматически.</p>
            </>
          ) : !written ? <div className="film-ears"><p>Текст сцены пока отсутствует. Напишите по плану или начните вручную в Fountain.</p></div> : (
            <>
              <div className="film-paper-stage">{proof.pages.map((lines, i) => <ScriptSheet key={i} lines={lines} number={i + 1} />)}</div>
              <p className="muted">В предпросмотре сцена начинается с новой страницы. Полная вёрстка доступна в разделе страниц сценария.</p>
            </>
          )}
        </div>
        <aside className="stack">
          {jobs[0] && <Working job={jobs[0]} />}
          {stream && jobs.length > 0 && <pre className="film-live">{stream.slice(-680)}</pre>}
          {!written ? (
            <>
              <Button variant="primary" icon={<PenLine />} disabled={working || locked || cardDirty || !headingOK} onClick={write}>Написать сцену</Button>
              {mode !== 'edit' && <Button disabled={locked} onClick={() => {
                setMode('edit');
                if (heading && !cardDirty) prose.edit(heading + '\n\n');
                requestAnimationFrame(() => textArea.current?.focus());
              }}>Начать писать вручную</Button>}
            </>
          ) : (
            <>
              {span && <Button icon={<FileText />} onClick={() => go('outline', String(span.from))}>Открыть в сценарии</Button>}
              {!locked && (
                <div className="stack film-ears">
                  <Field label="Направление правки" hint="Сравните результат перед изменением страниц.">
                    <textarea className="input" rows={4} placeholder="Что в этой сцене должно быть иначе?" value={direction} onChange={(e) => setDirection(e.target.value)} />
                  </Field>
                  <Field label="Объём правки" hint="Целевой объём сцены. Проверьте фактическое число страниц в предпросмотре.">
                    <select className="select" value={adjustment} onChange={(e) => setLineChange(+e.target.value)}>
                      {[-54, -27, -14, 0, 14, 27, 54].filter((n) => n >= 0 || proof.rows + n >= 5).map((n) => (
                        <option key={n} value={n}>{n === 0 ? 'Same length' :
                          (n < 0 ? 'Trim ' : 'Add ') + (Math.abs(n) === 54 ? '1 page' : Math.abs(n) === 27 ? '½ page' : '¼ page')}
                          {' · ' + plural(proof.rows + n, 'line')}</option>
                      ))}
                    </select>
                  </Field>
                  <Button icon={<WandSparkles />} variant="primary" disabled={!direction.trim() || working || cardDirty} onClick={() => request()}>Предпросмотр правок</Button>
                  {local.dialogueWords > 0 && p.mode !== 'offline' && (
                    <>
                      <Button disabled={working || cardDirty} onClick={() => request(true)}>Репетиция диалога</Button>
                      <p className="muted">Попробуйте новые варианты только произносимых реплик. Указания необязательны. Включает два слепых сравнения ИИ.</p>
                    </>
                  )}
                </div>
              )}
              {suggestions.map((n, i) => <div key={i} className="stack film-ears">
                <h3>Читка · {n.category}</h3><q>{n.quote}</q><p>{n.problem}</p><p>{n.direction}</p>
                {!locked && <Button size="sm" onClick={() => setDirection(n.direction)}>Использовать указание</Button>}
              </div>)}
              {notes?.storyReview && prose.status === 'saved' && <details className="film-details">
                <summary>{{ corrected: 'Сюжетная правка принята', alternate: 'Выбран другой вариант ради сюжета', original: 'После проверки сохранён исходный черновик' }[notes.storyReview.result]}</summary>
                {notes.storyReview.reasons.map((reason, i) => <p key={i} className="muted">{reason}</p>)}
              </details>}
              {notes?.continuityReview && prose.status === 'saved' && (
                <details className="film-details" open={!notes.continuityReview.fixed}>
                  <summary>{notes.continuityReview.fixed ? 'Continuity correction accepted' : 'Check the continuity of this scene'}</summary>
                  {notes.continuityReview.conflicts.map((issue, i) => <div className="film-note" key={i}>
                    <span className="eyebrow">Первый черновик</span><q>{issue.quote}</q>
                    {issue.copiedNote ? <span className="eyebrow">Личная заметка скопирована</span> :
                      <><span className="eyebrow">Предыдущие страницы или план</span><q>{issue.evidence}</q></>}
                    <span>{issue.correction}</span>
                    {!locked && !notes.continuityReview!.fixed && <div><Button size="sm" onClick={() => setDirection(issue.correction)}>Использовать указание</Button></div>}
                  </div>)}
                  {notes.continuityReview.reasons.map((r, i) => <p key={i} className="muted">{r}</p>)}
                </details>
              )}
              {notes && !notes.evidenceOnly && prose.status === 'saved' && (
                <details className="film-details">
                  <summary>Заметки к черновику</summary>
                  <div className="stack">
                    <p className="muted">{plural(notes.attempts, 'draft')} · {notes.targetRows} lines planned</p>
                    {notes.continuity && <p>{notes.continuity}</p>}
                    {notes.keep && <p><strong>Стоит сохранить</strong> · “{notes.keep}”</p>}
                    {notes.takes && <>
                      <p>Сохранённый вариант {notes.takes.kept} · {notes.takes.rows.join(' and ')} lines</p>
                      {notes.takes.reasons.map((reason, i) => <p key={i} className="muted">{reason}</p>)}
                    </>}
                    {notes.edits.length > 0 && (
                      <details className="film-details">
                        <summary>Предложения по репликам · {notes.edits.length}</summary>
                        {notes.edits.map((edit, i) => <div className="film-note" key={i}>
                          <q>{edit.quote}</q>
                          <span className="film-direction"><ArrowRight size={14} /> {edit.replacement}</span>
                          <span>{edit.reason}</span>
                        </div>)}
                      </details>
                    )}
                    {notes.reasons.length > 0 && <p>{notes.decision === 'edited' ? 'Dialogue edit accepted' : 'Original dialogue kept'}</p>}
                    {notes.reasons.map((reason, i) => <p key={i} className="muted">{reason}</p>)}
                  </div>
                </details>
              )}
              {local.notes.length > 0 && <div className="film-list">{local.notes.slice(0, 12).map((n, i) => (
                <button key={i} className="film-note" onClick={() => jump(n.line)}>
                  <span className="eyebrow">{n.kind.toUpperCase()} · LINE {n.line}</span>{n.message}
                </button>
              ))}</div>}
            </>
          )}
        </aside>
      </div>
      {proposed && <Dialog wide title="Сравнить черновики сцены" onClose={() => setProposed(undefined)} footer={<>
        <Button disabled={busy} onClick={() => setProposed(undefined)}>Оставить оригинал</Button>
        <Button variant="primary" disabled={working || locked || cardDirty || proposed.original !== body || proposed.original === proposed.body} onClick={() => apply(proposed)}>Применить правки</Button>
      </>}>
        {proposed.original !== body && <p className="muted">Сценарий изменился. Запросите новые правки, чтобы сохранить текущий текст.</p>}
        {proposed.length && <p className="film-length-comparison">
          <strong>Страницы сценария</strong> {proposed.length.before} → {proposed.length.after} of {proposed.length.target}
          <span>Реплики сцены {proposed.length.originalRows} → {proposed.length.revisedRows}</span>
        </p>}
        {proposed.rehearsal && (
          <div className="stack">
            {proposed.rehearsal.changes > 0 && <p>{plural(proposed.rehearsal.changes, 'spoken line')} changed. {proposed.rehearsal.winner === 'b' ? 'Both readings preferred the revision.' : proposed.rehearsal.winner === 'a' ? 'Both readings preferred the original.' : 'The readings had no clear winner.'}</p>}
            {proposed.rehearsal.reasons.map((r, i) => <p className="muted" key={i}>{r}</p>)}
          </div>
        )}
        <div className="film-comparison"><ProseSideBySide before={proposed.original} after={proposed.body} /></div>
      </Dialog>}
    </>
  );
}
