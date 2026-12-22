import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, BookOpen, ChevronDown, ChevronRight, GitBranch } from 'lucide-react';
import type { EndingMenu, EndingSelection, StructuralSession } from '@quillgon/core';
import { Button, Field, Segmented, Working } from '../components/ui';
import { useConfirm } from '../components/confirm';
import { ProseDiff } from '../components/diff';
import { StepError } from '../components/step-error';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app';
import { useResumable } from '../lib/jobs';
import { plural } from '../lib/util';

export function StructuralDraft({ onSaved }: { onSaved: () => void }) {
  const { project: p, refresh, job, toast } = useApp();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<EndingMenu>();
  const [s, setSession] = useState<StructuralSession | null>();
  const [focus, setFocus] = useState('');
  const [budget, setBudget] = useState('3');
  const [scenes, setScenes] = useState('6');
  const [polish, setPolish] = useState(true);
  const [notes, setNotes] = useState('');
  const [start, setStart] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [books, setBooks] = useState<{ original: string; alternative: string }>();
  const [side, setSide] = useState<'original' | 'alternative'>('alternative');
  const show = useCallback((session: StructuralSession | null) => {
    setSession(session);
    setMenu(undefined);
    if (session) setOpen(true);
    setNotes(session?.work?.notes ?? session?.preview?.notes ?? '');
    const conflicts = session?.preview?.review.conflicts ?? [];
    const pages = session?.preview?.pages ?? [];
    setStart(pages.find((page) => conflicts.some((c) => c.scene === page.scene))?.scene ?? pages[0]?.scene ?? '');
    setBooks(undefined);
    setAck(false);
  }, []);
  const load = useCallback(async () => {
    try { show(await get<StructuralSession | null>('/reshape')); }
    catch (err) { setError((err as Error).message); }
  }, [show]);
  useEffect(() => { void load(); }, [load]);
  const planning = useResumable('/reshape/plan', undefined, load);
  const drafting = useResumable('/reshape/preview', undefined, load);
  const reading = useResumable('/reshape/compare', undefined, load);
  const inspecting = useResumable('/reshape/inspect', undefined, load);
  const running = planning ?? drafting ?? reading ?? inspecting;
  const working = busy || !!running;
  const plan = s?.plan;
  const preview = s?.preview;
  const current = !!preview && preview.notes === notes && !s?.work;
  const canSpend = !s || s.spent < s.options.budgetUSD;
  const risks = [...(preview?.review.risks ?? []), ...(preview?.warnings ?? [])];
  const valid = +budget >= .01 && +budget <= 100 && (!!menu || (+scenes >= 1 && +scenes <= 100 && Number.isInteger(+scenes)));
  const changed = plan && (plan.writes.length || plan.cuts.length || plan.placements.length);
  const sceneTitle = (id: string) => plan?.writes.find((w) => w.scene === id)?.title || p?.scenes.find((e) => e.id === id)?.card.title || id;
  const ending = async (choice?: EndingSelection) => {
    setBusy(true);
    setError('');
    try {
      if (!choice) setMenu(await get<EndingMenu>('/reshape/endings'));
      else show(await post<StructuralSession>('/reshape/ending', { choice, budgetUSD: +budget }));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const run = async (action: 'plan' | 'preview' | 'inspect' | 'compare' | 'pages' | 'panel' | 'discard' | 'accept', from?: string) => {
    if (action === 'discard' && !await confirm({
      title: 'Отклонить предложение по структуре?', message: 'Предпросмотры и сравнения моделей будут удалены. Рукопись и учтённые расходы останутся без изменений.', confirmLabel: 'Отклонить предложение',
    })) return;
    setBusy(true);
    setError('');
    const url = '/reshape/' + action;
    const ids = { id: s?.id, previewId: preview?.id };
    try {
      if (action === 'pages') setBooks(await post(url, ids));
      else if (action === 'panel') {
        const { dir } = await post<{ dir: string }>(url, ids);
        toast({ kind: 'success', message: 'Пять файлов для пробного чтения сохранены', detail: dir });
      } else if (action === 'accept' || action === 'discard') {
        await post(url, { ...ids, acknowledge: ack });
        show(null);
        setOpen(false);
        await refresh();
        if (action === 'accept') {
          onSaved();
          toast({ kind: 'success', message: 'Черновик структуры сохранён', detail: 'Удалённые сцены находятся в папке cuts книги.' });
        }
      } else {
        const options = s ? { ...ids, notes, from } : { focus, maxScenes: +scenes, polish, budgetUSD: +budget };
        show(await job<StructuralSession>(url, options, action === 'compare' ? 'Comparing both books' : 'Structural revision'));
      }
    } catch (e) {
      if (['plan', 'preview', 'inspect', 'compare'].includes(action)) await load();
      else setError((e as Error).message);
    } finally { setBusy(false); }
  };
  return <section aria-label="Альтернативная структура" className="card stack novel-work">
    <div className="row wrap">
      <GitBranch size={18} /><h3 className="grow">Альтернативная структура</h3>
      {s && <span className="muted num">About ${s.spent.toFixed(3)} of ${s.options.budgetUSD.toFixed(2)}</span>}
      <Button variant="ghost" icon={open ? <ChevronDown /> : <ChevronRight />} disabled={working} aria-expanded={open}
        onClick={() => setOpen(!open)}>{open ? 'Закрыть' : s ? 'Review alternative' : 'Explore a different structure'}</Button>
    </div>
    <p className="muted">Попробуйте другой ход событий. Редактор может перемещать и удалять сцены, добавлять главы, менять точку зрения или финал в рамках замысла. Оригинал сохраняется до подтверждения.</p>
    {(open || running) && <>
      {s === null && <>
        {!menu && <Field label="Что можно изменить в книге?" hint="Необязательно. Опишите сомнение или вариант, который хотите попробовать.">
          <textarea className="textarea" rows={3} maxLength={2000} disabled={working} value={focus} onChange={(e) => setFocus(e.target.value)} />
        </Field>}
        <div className="grid-2">
          {!menu && <Field label="Максимум изменяемых сцен" hint="Включая перемещения, удаления и добавления.">
            <input className="input num" type="number" min={1} max={100} value={scenes} disabled={working} onChange={(e) => setScenes(e.target.value)} />
          </Field>}
          <Field label="Общий лимит (USD)" hint="Включает план, предпросмотры и сравнения моделей.">
            <input className="input num" type="number" min={.01} max={100} step={.01} value={budget} disabled={working} onChange={(e) => setBudget(e.target.value)} />
          </Field>
        </div>
        {!menu && <label className="row"><input type="checkbox" disabled={working} checked={polish} onChange={(e) => setPolish(e.target.checked)} />Редактировать новые страницы перед проверкой согласованности</label>}
        <p className="muted">{p?.mode === 'offline' ? 'Practice mode demonstrates the steps with placeholder pages.' :
          'Книга и сюжетные записи передаются настроенным моделям целиком. Лимит рассчитывается по ценам в настройках ИИ. Каждый предпросмотр читает альтернативу полностью.'}</p>
        {menu ? <ClosingLines menu={menu} choose={ending} cancel={() => { setMenu(undefined); setError(''); }} disabled={working || !valid} /> :
          <div className="btn-row">
            <Button disabled={!valid || working} onClick={() => run('plan')}>Предложить новую структуру</Button>
            <Button disabled={working} onClick={() => ending()}>Попробовать более короткий финал</Button>
          </div>}
      </>}
      {s && !plan && !working && <div className="btn-row">
        <Button disabled={!canSpend} onClick={() => run('plan')}>Повторить планирование структуры</Button>
        <span className="muted">Предыдущая попытка не завершилась. Повтор может потребовать дополнительных расходов.</span>
      </div>}
      {s && plan && <>
        <div className="editor-strength">
          <strong>{s.ending ? 'Where the cut starts' : 'What the pages revealed'}</strong>
          <p>{plan.discovery}</p>
          <p className="serif">“{plan.evidence.quote}”</p>
          <span className="muted">{sceneTitle(plan.evidence.scene)}</span>
        </div>
        <div className="stack">
          <strong>Что изменится</strong><p>{plan.proposal}</p>
          <p className="muted">Под угрозой · {plan.tradeoff}</p>
          <p>Сохранить в {sceneTitle(plan.protect.scene)} · <span className="serif">“{plan.protect.quote}”</span></p>
        </div>
        {plan.cuts.map((cut) => <div className="editor-proposal" key={cut.scene}>
          <strong>Удалить · {sceneTitle(cut.scene)}</strong><p>{cut.reason}</p>
          {cut.into && <p className="muted">Перенести обязательства в {sceneTitle(cut.into)}</p>}
        </div>)}
        {plan.placements.map((m) => <div className="editor-proposal" key={m.scene}>
          <strong>{p?.scenes.some((e) => e.id === m.scene) ? 'Move' : 'Добавить'} · {sceneTitle(m.scene)} {m.side} {sceneTitle(m.anchor)}</strong>
          {m.chapter && <p>Новая глава · {m.chapter}</p>}<p>{m.reason}</p>
        </div>)}
        {plan.people.map((c) => <p key={c.id}>Новый персонаж · <strong>{c.name}</strong> · {c.role} · {c.want}</p>)}
        {plan.places.map((l) => <p key={l.id}>Новая локация · {l.name}</p>)}
        {plan.turns.map((t) => <p key={t.id}>Изменённое событие · {t.id} · {t.description}</p>)}
        {!!plan.retire.length && <p className="novel-risk">Исключить факты · {plan.retire.join(', ')}</p>}
        {!!changed && !s.ending && <details className="advanced">
          <summary>Предлагаемый порядок глав и инструкции написания</summary>
          <div className="stack">
            {s.outline?.map((ch, index) => <div key={ch.chapter}><strong>{index + 1}. {ch.title || ch.chapter}</strong>
              {ch.scenes.map((id) => {
                const w = plan.writes.find((task) => task.scene === id);
                return <div key={id}><p>{sceneTitle(id)} {w && <span className="muted">· {w.pov} · {w.words} words</span>}</p>
                  {w && <div className="editor-strength"><p>{w.change}</p><p>{w.outcome}</p></div>}</div>;
              })}
            </div>)}
          </div>
        </details>}
        {!changed ? <p>Редактор рекомендует сохранить текущую структуру.</p> : <>
          {s.ending ? <p className="muted">Предпросмотр проверяет сокращённую сцену и перечитывает роман. Новый текст не создаётся и не редактируется.</p> :
          <Field label="Направление альтернативы" hint="Необязательно. Можно изменить между предпросмотрами.">
            <textarea className="textarea" rows={2} maxLength={3000} disabled={working} value={notes}
              onChange={(e) => { setNotes(e.target.value); setAck(false); setBooks(undefined); }} />
          </Field>}
          {s.work && <p className="muted">Сохранено {s.work.pages.length} of {plural(plan.writes.length, 'scene')}. Keep the instructions unchanged to reuse them.</p>}
          {!s.ending && preview && !s.work && !!preview.pages.length && <details className="advanced" open={preview.blockers.length > 0 || undefined}>
            <summary>Переработать часть альтернативы</summary>
            <div className="stack">
              <p className="muted">Сохраните предыдущие страницы. Перепишите выбранную сцену и последующие задания с учётом последнего чтения и указаний выше. Новая проверка всей книги заменит прежний предпросмотр и сравнения.</p>
              <Field label="Начать переработку с">
                <select className="input" disabled={working} value={start} onChange={(e) => setStart(e.target.value)}>
                  {preview.pages.map((page) => <option key={page.scene} value={page.scene}>{sceneTitle(page.scene)}</option>)}
                </select>
              </Field>
              <div><Button disabled={working || !canSpend || !start} onClick={() => run('preview', start)}>Переработать с этой сцены</Button></div>
            </div>
          </details>}
          {(!current || (!s.ending && !!preview?.blockers.length)) && <div className="btn-row">
            <Button disabled={working || !canSpend} onClick={() => run('preview')}>
              {s.work && notes === s.work.notes ? 'Resume preview' : preview ? 'Start a fresh preview' : 'Preview alternative'}
            </Button>
            {!s.ending && <span className="muted">{plan.writes.length ? `Draft ${plural(plan.writes.length, 'scene')} and read the new book` : 'Прочитать новую последовательность'}</span>}
          </div>}
        </>}
      </>}
      {current && preview && <div className="editor-proposal stack">
        <div className="row wrap"><h3 className="grow">Альтернативный черновик</h3>
          <span className="row num">{preview.originalWords.toLocaleString()} <ArrowRight size={15} /> {preview.words.toLocaleString()} words</span>
        </div>
        <p>{preview.review.effect}</p>
        {preview.pages.map((entry) => <details className="advanced" key={entry.scene}>
          <summary>{sceneTitle(entry.scene)} · {entry.after.summary}</summary>
          <ProseDiff before={entry.before} after={entry.after.prose} />
        </details>)}
        <div className="btn-row">
          <Button icon={<BookOpen />} disabled={working} onClick={() => books ? setBooks(undefined) : run('pages')}>{books ? 'Close manuscripts' : 'Read both manuscripts'}</Button>
          {!preview.blockers.length && <Button disabled={working} onClick={() => run('panel')}>Экспортировать копии книги для читателей</Button>}
        </div>
        {books && <>
          <Segmented value={side} options={[{ value: 'original', label: 'Оригинал' }, { value: 'alternative', label: 'Альтернатива' }]} onChange={setSide} />
          <div className="novel-reading" key={side} tabIndex={0}><article className="novel-pages">{books[side]}</article></div>
        </>}
        {!!preview.blockers.length && <div role="alert" className="novel-error">
          <strong>Решить перед сохранением</strong>{preview.blockers.map((text, i) => <p key={i}>{text}</p>)}
          {!!preview.questions?.length && <div className="stack">
            <p>Некоторые предупреждения могут ошибочно считать действия ранее известными фактами. Повторное чтение проверит их по тем же страницам. Перед сохранением вы увидите каждое исправление и подтверждение.</p>
            <div><Button disabled={working || !canSpend} onClick={() => run('inspect')}>Проверить действия без переписывания</Button></div>
          </div>}
        </div>}
        {!!risks.length && <div className="novel-risk">
          <strong>Проверить последствия</strong>{risks.map((text, i) => <p key={i}>{text}</p>)}
        </div>}
        {!preview.blockers.length && <>
          <div className="editor-proposal stack">
            <strong>Слепое сравнение</strong>
            <p className="muted">{s?.ending ? 'The reader sees the common text once per reading, then both final pages. The second reading reverses their order.' :
              'Одна модель читает обе книги целиком дважды, в противоположном порядке.'} You can also give five people separate private reading copies. Neither step selects the winner for you.</p>
            {preview.readings.length === 2 && preview.readings[0].vote !== preview.readings[1].vote &&
              <p className="novel-risk">Устойчивого предпочтения нет. Выбор читателя изменился при смене порядка.</p>}
            {preview.readings.map((r, i) => <details className="advanced" key={r.first}>
              <summary>Чтение {i + 1} · {r.first} first · {r.vote === 'tie' ? 'No preference' : 'Prefers the ' + r.vote}</summary>
              <div className="stack"><p>{r.reason}</p><p>{r.loss}</p><p className="serif">A · “{r.a}”</p><p className="serif">B · “{r.b}”</p></div>
            </details>)}
            {preview.readings.length < 2 && <div><Button disabled={working || !canSpend} onClick={() => run('compare')}>
              {preview.readings.length ? 'Finish comparison' : 'Compare in both orders'}
            </Button></div>}
          </div>
          {!!risks.length && <label className="row"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />Я проверил последствия выше.</label>}
          <div className="btn-row">
            <Button variant="primary" disabled={working || (!!risks.length && !ack)} onClick={() => run('accept')}>Сохранить черновик структуры</Button>
            <span className="muted">Все изменения сохраняются вместе. Удалённые сцены перемещаются в папку cuts книги.</span>
          </div>
        </>}
      </div>}
      {working && <Working job={running} fallback="Работа над альтернативой" />}
      {!canSpend && !working && <p className="muted">Достигнут лимит расходов предложения.</p>}
      {s && <div><Button variant="ghost" disabled={working} onClick={() => run('discard')}>Отклонить новую структуру</Button></div>}
      {['plan', 'preview', 'inspect', 'compare'].map((path) => <StepError key={path} path={'/reshape/' + path} hidden={working} />)}
    </>}
    {error && <p role="alert" className="novel-error">{error}</p>}
  </section>;
}

function ClosingLines({ menu, choose, cancel, disabled }: {
  menu: EndingMenu; choose: (choice: EndingSelection) => void; cancel: () => void; disabled: boolean;
}) {
  const [key, setKey] = useState(menu.choices[0].id);
  const [outcome, setOutcome] = useState(menu.outcome);
  const [beats, setBeats] = useState(menu.beats.join('\n'));
  const lines = beats.split('\n').map((s) => s.trim()).filter(Boolean);
  const item = menu.choices.find((c) => c.id === key)!;
  const kept = menu.text.slice(0, item.stop).split(/\n\s*\n/).slice(-3).join('\n\n');
  return <div className="stack editor-proposal">
    <h3>Попробовать более короткий финал</h3>
    <p>Выберите строку последней сцены. Этот шаг выполняется локально и бесплатно. Из альтернативы удалится только текст после этой строки.</p>
    <Field label="Закончить после этой строки">
      <select className="input" value={key} onChange={(e) => setKey(e.target.value)}>
        {menu.choices.map((c) => <option key={c.id} value={c.id}>
          {c.line.length > 105 ? '…' + c.line.slice(-103) : c.line} (cut {plural(c.words, 'word')})
        </option>)}
      </select>
    </Field>
    <div className="novel-reading" tabIndex={0}><article className="novel-pages">
      {kept.length > 500 ? '… ' + kept.slice(-500).replace(/^\S+\s+/, '') : kept}
    </article></div>
    <div className="novel-risk"><strong>Будет удалено {plural(item.words, 'word')}</strong>
      <p style={{ whiteSpace: 'pre-wrap' }}>{menu.text.slice(item.stop).trim()}</p>
    </div>
    <p className="muted">Проверьте план сцены ниже. Удалите события, которых больше нет. Пустое поле оставляет текущий план.</p>
    <Field label="Результат финальной сцены">
      <textarea className="textarea" rows={2} maxLength={1600} value={outcome} onChange={(e) => setOutcome(e.target.value)} />
    </Field>
    <Field label="Сохраняемые события" hint="До восьми, по одному на строку">
      <textarea className="textarea" rows={Math.min(8, Math.max(3, lines.length))} value={beats} onChange={(e) => setBeats(e.target.value)} />
    </Field>
    {lines.length > 8 && <p role="alert">Объедините события максимум в восемь строк.</p>}
    <div className="btn-row">
      <Button disabled={disabled || lines.length > 8} onClick={() => choose({
        id: key, outcome: outcome.trim() || undefined, beats: lines.length ? lines : undefined,
      })}>Подготовить сокращение</Button>
      <Button variant="ghost" onClick={cancel}>Вернуться к структуре</Button>
    </div>
  </div>;
}
