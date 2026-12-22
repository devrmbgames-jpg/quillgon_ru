import { useCallback, useEffect, useState } from 'react';
import { BookOpenCheck, Check, Feather } from 'lucide-react';
import type { EditorialSession } from '@quillgon/core';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app';
import { useResumable } from '../lib/jobs';
import { plural } from '../lib/util';
import { Button, Field, Working } from '../components/ui';
import { ProseDiff, ProseSideBySide } from '../components/diff';
import { StepError } from '../components/step-error';

export function SecondDraft({ onSaved }: { onSaved: () => void }) {
  const { project, job, refresh, toast } = useApp();
  const [session, setSession] = useState<EditorialSession | null>();
  const [focus, setFocus] = useState('');
  const [repetitions, setRepetitions] = useState(true);
  const [pass, setPass] = useState<'' | 'relationships' | 'resistance'>('');
  const [budget, setBudget] = useState('1');
  const [count, setCount] = useState('5');
  const [selected, setSelected] = useState<number[]>([]);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState('');
  const show = useCallback((s: EditorialSession | null) => {
    setSession(s);
    setSelected(s?.preview?.selected ?? s?.letter.proposals.map((_, i) => i) ?? []);
    setNotes(s?.preview?.notes ?? '');
    setAck(false);
  }, []);
  const load = useCallback(async () => {
    try {
      show(await get<EditorialSession | null>('/editor'));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [show]);
  useEffect(() => { void load(); }, [load]);
  const plan = useResumable('/editor/plan', undefined, () => void load());
  const draft = useResumable('/editor/preview', undefined, () => void load());
  const running = plan ?? draft;
  const working = busy || !!running;
  const preview = session?.preview;
  const review = preview?.review;
  const warnings = [...(preview?.warnings ?? []), ...(review?.conflicts.map((c) => `${c.scene} · ${c.problem}`) ?? [])];
  const needsPreview = !preview || preview.notes !== notes || selected.join() !== preview.selected.join();
  const scenes = project!.scenes;
  const sceneName = (id: string) => {
    const i = scenes.findIndex((s) => s.id === id);
    return i < 0 ? id : `Scene ${i + 1} · ${scenes[i].card.title}`;
  };
  const generate = async () => {
    setBusy(true);
    try {
      const result = session
        ? await job<EditorialSession>('/editor/preview', { id: session.id, selected, notes }, 'Второй черновик')
        : await job<EditorialSession>('/editor/plan', { maxScenes: Number(count), budgetUSD: Number(budget), focus, repetitions, pass: pass || undefined }, 'Редакторское заключение');
      show(result);
    } finally {
      setBusy(false);
    }
  };
  const exportPanel = async () => {
    if (!session || !preview) return;
    try {
      const { dir } = await post<{ dir: string }>('/editor/panel', { id: session.id, previewId: preview.id });
      toast({ kind: 'success', message: 'Пять обезличенных копий сохранены. Передавайте только отдельные файлы читателя.', detail: dir });
    } catch (e) {
      toast({ kind: 'error', message: 'Не удалось экспортировать комплект для чтения', detail: (e as Error).message });
    }
  };
  const finish = async (accept: boolean) => {
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      if (accept) {
        await post('/editor/accept', { id: session.id, previewId: preview!.id, acknowledge: ack });
        toast({ kind: 'success', message: 'Второй черновик сохранён', detail: 'Всю правку можно отменить в истории.' });
      } else {
        await post('/editor/discard', { id: session.id });
        toast({ kind: 'info', message: 'Рукопись не изменена' });
      }
      show(null);
      await refresh();
      if (accept) onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const choose = (i: number) => {
    setSelected(selected.includes(i) ? selected.filter((j) => j !== i) : [...selected, i].sort((a, b) => a - b));
    setAck(false);
  };
  const invalid = !Number.isInteger(Number(count)) || +count < 1 || +count > 20 || !(+budget >= .01 && +budget <= 100);
  const chosen = session?.letter.proposals.flatMap((p, i) => selected.includes(i) ? p.changes : []) ?? [];
  return (
    <section className="card stack second-draft" aria-label="Второй черновик">
      <div className="row wrap">
        <Feather size={17} />
        <h3 className="grow">{session ? 'Editorial letter' : 'Второй черновик'}</h3>
        {session && <span className="muted num">About ${session.spent.toFixed(3)} of ${session.options.budgetUSD.toFixed(2)}</span>}
        {session && <Button variant="ghost" disabled={working} onClick={() => finish(false)}>Оставить оригинал</Button>}
      </div>
      {error && <div role="alert">{error} <Button onClick={load}>Перезагрузить заключение</Button></div>}
      {session === null && (
        <>
          <p className="muted">Анализ всего романа для поиска полезных правок. Вы выбираете, что предварительно просмотреть и сохранить. Заблокированные сцены не изменяются.</p>
          <Field label="Тип редакторской правки">
            <select className="input" disabled={working} value={pass} onChange={(e) => setPass(e.target.value as typeof pass)}>
              <option value="">Сюжетная редактура · Переработать связанные сцены</option>
              <option value="relationships">Внутренний мир · Углубить отношения</option>
              <option value="resistance">Трудный выбор · Сделать поворот убедительным</option>
            </select>
          </Field>
          {pass && <p className="muted">Редактор предлагает отдельные фрагменты, затем проверяет их вместе на конфликты. Предпросмотр проверяет каждую затронутую сцену. Остальной текст сохраняется.</p>}
          {pass === 'resistance' && <Field label="Какое решение кажется необоснованным?" hint="Оставьте пустым, чтобы использовать самое слабое место из последнего чтения этих страниц.">
            <textarea className="textarea" maxLength={2000} rows={3} value={focus} onChange={(e) => setFocus(e.target.value)} />
          </Field>}
          <details className="advanced">
            <summary>Приоритеты и лимит расходов</summary>
            <div className="stack">
              {pass !== 'resistance' && <Field label="На что редактору обратить внимание?">
                <textarea className="textarea" maxLength={2000} rows={2} value={focus} onChange={(e) => setFocus(e.target.value)} />
              </Field>}
              <div className="grid-2">
                <Field label="Максимум сцен"><input className="input num" type="number" min={1} max={20} value={count} onChange={(e) => setCount(e.target.value)} /></Field>
                <Field label="Заключение и предпросмотры (USD)" hint="Использует цены из настроек ИИ. Останавливается до запроса, который может превысить лимит."><input className="input num" type="number" min={.01} max={100} step={.01} value={budget} onChange={(e) => setBudget(e.target.value)} /></Field>
              </div>
              {!pass && <label className="row"><input type="checkbox" checked={repetitions} onChange={() => setRepetitions(!repetitions)} /> Искать повторяющиеся драматические приёмы</label>}
            </div>
          </details>
          <div className="btn-row">
            <Button onClick={generate} disabled={working || invalid}>Спланировать второй черновик</Button>
            <span className="muted">{invalid ? 'Choose 1–20 scenes and a limit between $0.01 and $100.' : `Up to ${plural(+count, 'scene')} · $${(+budget).toFixed(2)} limit`}</span>
          </div>
        </>
      )}
      {session && (
        <>
          {session.options.pass === 'resistance' && <div><strong>Решение на проверке</strong><p>{session.options.focus}</p></div>}
          <div className="editor-strength"><strong>{session.options.pass ? 'Editorial reading' : 'Protect'}</strong><p>{session.letter.strengths}</p></div>
          {session.letter.repetitions.length > 0 && (
            <details className="advanced">
              <summary>Повторяющиеся приёмы в книге</summary>
              <div className="stack">{session.letter.repetitions.map((r, i) => <div key={i}>
                <strong>{r.move}</strong><p>{r.advice}</p><p className="muted">{r.scenes.map(sceneName).join(' / ')}</p>
              </div>)}</div>
            </details>
          )}
          {session.letter.decisions.length > 0 && <div><strong>Вам решать</strong>{session.letter.decisions.map((d, i) => <p key={i}>{d}</p>)}</div>}
          {session.letter.proposals.length === 0 && <p>Подходящих изменений нет. Рукопись не изменена.</p>}
          {session.letter.proposals.map((p, i) => (
            <div className="editor-proposal stack" key={i}>
              <label className="row"><input type="checkbox" checked={selected.includes(i)} disabled={working} onChange={() => choose(i)} /><strong>{p.title}</strong></label>
              <div><p>{p.problem}</p><p>{p.solution}</p></div>
              <p className="muted">Под угрозой · {p.tradeoff}</p>
              {p.changes.map((c) => (
                <details key={c.scene} className="advanced">
                  <summary>{sceneName(c.scene)}</summary>
                  <div className="stack">
                    {session.passages ? session.passages.filter((e) => e.scene === c.scene).map((e) => (
                      <div key={e.id} className="stack">
                        <p>{e.reason}</p>
                        <ProseDiff before={e.original} after={e.replace} />
                      </div>
                    )) : <>
                      <p className="serif">“{c.evidence}”</p><p>{c.change}</p>
                      <p><strong>Освободить место</strong> · {c.cut}</p><p><strong>Сохранить</strong> · <span className="serif">“{c.keep}”</span></p>
                    </>}
                  </div>
                </details>
              ))}
            </div>
          ))}
          {session.letter.proposals.length > 0 && (
            <>
              {!session.passages && <Field label="Ваши указания для выбранных правок">
                <textarea className="textarea" rows={2} maxLength={3000} disabled={working} value={notes} onChange={(e) => { setNotes(e.target.value); setAck(false); }} />
              </Field>}
              <div className="btn-row">
                <Button icon={<BookOpenCheck />} disabled={working || !chosen.length || !needsPreview || session.spent >= session.options.budgetUSD} onClick={generate}>Предпросмотр {plural(chosen.length, 'scene')}</Button>
                <span className="muted">Связанные правки сохраняются вместе.</span>
              </div>
            </>
          )}
        </>
      )}
      {working && <Working job={running} fallback="Подготовка второго черновика" />}
      <StepError path="/editor/plan" hidden={working || !!session} />
      <StepError path="/editor/preview" hidden={working || !session} />
      {preview && review && !needsPreview && (
        <div className="stack editor-proposal">
          <h3>Предпросмотр</h3>
          <p>{review.effect}</p>
          {review.remaining.map((r, i) => <p className="muted" key={i}>{r}</p>)}
          {preview.edits.map((e) => (
            <details key={e.scene} className="advanced">
              <summary>{sceneName(e.scene)} · {e.after.summary}</summary>
              <div className="stack">
                <p><strong>Результат</strong> · {e.after.outcome}</p>
                {e.impacts.length > 0 && (
                  <details className="advanced">
                    <summary>Проверить связанные сцены ({e.impacts.length})</summary>
                    <div className="stack">{e.impacts.map((i) => <div key={i.scene}>
                      <strong>{sceneName(i.scene)}{i.conflict && ' · Locked'}</strong>
                      {i.reasons.map((r) => <p key={r}>{r}</p>)}
                    </div>)}</div>
                  </details>
                )}
                <ProseDiff before={e.before} after={e.after.prose} />
                <details className="advanced"><summary>Прочитать обе сцены целиком</summary>
                  <div className="grid-2"><strong>Оригинал</strong><strong>Предпросмотр</strong></div>
                  <ProseSideBySide before={e.before} after={e.after.prose} /></details>
              </div>
            </details>
          ))}
          {preview.blockers.map((b, i) => <p role="alert" key={i}><strong>Невозможно сохранить</strong> · {b}</p>)}
          {warnings.map((w, i) => <p key={i}><strong>Проверить</strong> · {w}</p>)}
          {warnings.length > 0 && <label className="row"><input type="checkbox" checked={ack} onChange={() => setAck(!ack)} /> Я проверил предупреждения и хочу продолжить.</label>}
          <div className="btn-row">
            <Button variant="primary" icon={<Check />} disabled={working || !!preview.blockers.length || (!!warnings.length && !ack)} onClick={() => finish(true)}>Сохранить {plural(preview.edits.length, 'scene')}{preview.edits.length > 1 ? ' together' : ''}</Button>
            <Button disabled={working || !!preview.blockers.length} onClick={exportPanel}>Экспортировать обезличенные копии для чтения</Button>
            <span className="muted">Отменить всё изменение в истории.</span>
          </div>
        </div>
      )}
    </section>
  );
}
