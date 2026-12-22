import { useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, Check, ChevronRight, Clapperboard, FileText, FolderOpen, Lock, Plus, ScrollText, Users } from 'lucide-react';
import { Badge, Button, Empty, Field, ListEditor, Working } from '../components/ui';
import { usePrompt } from '../components/confirm';
import { useDraft } from '../hooks/use-draft';
import { useApp } from '../lib/app';
import { post, put } from '../lib/api';
import { useUnsavedChanges } from '../lib/unsaved';
import { money, plural } from '../lib/util';
import type { CharacterEntry, Snapshot } from '../lib/types';
import { FilmPages, ScriptExports } from './film-pages';
import { FilmScene } from './film-scene';
import { FilmRead } from './film-read';

export function FilmWorkspace() {
  const { project: p, route } = useApp();
  if (!p?.film) return null;
  return (
    <div className="page film" key={route.view + (route.id || '')}>
      <div className="page-inner">
        {route.view === 'outline' ? <FilmPages start={Number(route.id) || 1} />
          : route.view === 'build' ? <ScenePlan />
          : route.view === 'scene' && route.id ? (p.scenes.some((s) => s.id === route.id) ? <FilmScene key={route.id} id={route.id} /> : <ScenePlan />)
          : route.view === 'characters' ? <Cast />
          : route.view === 'reader' ? <FilmRead />
          : <FilmDesk />}
      </div>
    </div>
  );
}

function brief(p: Snapshot) {
  return {
    title: p.book.title, genre: p.book.genre,
    pages: String(p.film!.target), author: p.book.screenplay?.author ?? '',
    story: p.book.screenplay?.story_check ?? true,
    characterLed: p.book.screenplay?.character_led ?? false,
    dialogue: p.book.screenplay?.dialogue_pass ?? true,
    takes: p.book.screenplay?.two_takes ?? false,
    continuity: p.book.screenplay?.continuity ?? '',
    premise: p.intent.premise, tone: p.intent.tone, ending: p.intent.ending_type, rules: p.intent.hard_rules.join('\n'),
  };
}

function FilmDesk() {
  const { project, go, toast, fail, refresh, markSaved, jobs } = useApp();
  const p = project!;
  const film = p.film!;
  const { value: b, set, dirty, reset } = useDraft(brief(p));
  const [saving, setSaving] = useState(false);
  const valid = b.title.trim() && Number.isInteger(+b.pages) && +b.pages >= 1 && +b.pages <= 180;
  useUnsavedChanges(dirty, 'film brief');
  const save = async () => {
    setSaving(true);
    try {
      const intent = { premise: b.premise, tone: b.tone, ending_type: b.ending, hard_rules: b.rules.split('\n').map((s) => s.trim()).filter(Boolean) };
      const book = { title: b.title.trim(), genre: b.genre.trim(), screenplay: {
        pages: +b.pages, author: b.author.trim(), story_check: b.story, dialogue_pass: b.dialogue,
        character_led: b.characterLed || undefined, two_takes: b.takes, continuity: b.continuity.trim() || undefined,
      } };
      await put('/film/brief', { book, intent });
      set({ ...b, title: book.title, genre: book.genre, pages: String(+b.pages), author: book.screenplay.author, continuity: book.screenplay.continuity ?? '', rules: intent.hard_rules.join('\n') });
      await refresh();
      markSaved();
      toast({ kind: 'success', message: 'Замысел фильма сохранён' });
    } catch (e) {
      fail('Не удалось сохранить замысел')(e);
    } finally {
      setSaving(false);
    }
  };
  const busy = jobs.length > 0 || saving;
  const planned = p.structure.acts.length > 0;
  return (
    <>
      <div className="page-head">
        <div>
          <span className="eyebrow">СЦЕНАРИЙ {p.book.genre && ' / ' + p.book.genre.toUpperCase()}</span>
          <h1>{p.book.title}</h1>
          {p.book.screenplay?.author && <p className="sub">Автор {p.book.screenplay.author}</p>}
        </div>
        {film.pages > 0 && <Button icon={<FileText />} onClick={() => go('outline')}>Открыть сценарий</Button>}
      </div>
      <div className="film-desk">
        <section className="stack">
          <div className="row"><h2 className="grow">Замысел фильма</h2>{dirty && <Badge kind="warning">Не сохранено</Badge>}</div>
          <fieldset className="stack film-fields" disabled={busy}>
            <Field label="Идея фильма" hint="Опишите центральный конфликт и важные сведения о мире, аудитории и персонажах.">
              <textarea className="input film-idea" rows={6} placeholder="Чего хотят герои и что им мешает?" value={b.premise} onChange={(e) => set({ ...b, premise: e.target.value })} />
            </Field>
            <div className="grid-2">
              <Field label="Жанр"><input className="input" value={b.genre} onChange={(e) => set({ ...b, genre: e.target.value })} placeholder="Любой жанр" /></Field>
              <Field label="Целевое число страниц сценария"><input className="input" type="number" min={1} max={180} value={b.pages} onChange={(e) => set({ ...b, pages: e.target.value })} /></Field>
            </div>
            <Field label="Тон и диалоги"><input className="input" value={b.tone} onChange={(e) => set({ ...b, tone: e.target.value })} placeholder="Как это должно звучать?" /></Field>
            <details className="film-details">
              <summary>Титульная страница, финал и ограничения{planned && ' · Continuity'}</summary>
              <div className="stack">
                <div className="grid-2">
                  <Field label="Название"><input className="input" value={b.title} onChange={(e) => set({ ...b, title: e.target.value })} /></Field>
                  <Field label="Автор"><input className="input" maxLength={120} placeholder="Необязательно" value={b.author} onChange={(e) => set({ ...b, author: e.target.value })} /></Field>
                </div>
                <Field label="Финал"><textarea rows={2} className="input" value={b.ending} onChange={(e) => set({ ...b, ending: e.target.value })} placeholder="Оставьте открытым или опишите финальное изменение." /></Field>
                {planned && <Field label="Согласованность" hint="Факты и правила, необходимые писателю в разных сценах. Обновляйте по мере развития фильма."><textarea rows={6} className="input" value={b.continuity} onChange={(e) => set({ ...b, continuity: e.target.value })} /></Field>}
                <Field label="Ограничения" hint="По одному на строку"><textarea rows={3} className="input" value={b.rules} onChange={(e) => set({ ...b, rules: e.target.value })} placeholder="Например, всё действие происходит в поезде." /></Field>
              </div>
            </details>
            <label className="film-check"><input type="checkbox" checked={b.characterLed} onChange={(e) => set({ ...b, characterLed: e.target.checked })} />
              <span>Повествование от персонажей<small>Учитывать ранние разговоры и позволять персонажам найти собственный путь к запланированному результату. {b.dialogue && 'Защитить выдающуюся реплику или действие при автоматической редактуре. '}Uses the same models and writing steps.</small></span>
            </label>
            {!planned && <label className="film-check"><input type="checkbox" checked={b.story} onChange={(e) => set({ ...b, story: e.target.checked })} />
              <span>Проверить сюжет до написания<small>Отдельный читатель проверяет решения и забытые обещания. Планировщик устраняет пробелы и меняет темп до написания. Требуются дополнительные запросы ИИ.</small></span>
            </label>}
            <label className="film-check"><input type="checkbox" checked={b.dialogue} onChange={(e) => set({ ...b, dialogue: e.target.checked })} />
              <span>Проверять диалоги после каждой сцены<small>Проверять голос и согласованность. Второй читатель видит только сцену и проверки сюжета. Пробуется одна правка отсутствующих действий или противоречий. Варианты сравниваются в обоих порядках. Требуются дополнительные запросы.</small></span>
            </label>
            <label className="film-check"><input type="checkbox" checked={b.takes} onChange={(e) => set({ ...b, takes: e.target.checked })} />
              <span>Создавать два варианта каждой сцены<small>Создавать второй вариант с нуля, сравнивать в обоих порядках и сохранять подходящий победивший вариант. Увеличивает время и расход ИИ.</small></span>
            </label>
            {b.story && !b.dialogue && <p className="muted">Писатель продолжит следовать плану. Сюжетные факты останутся непроверенными до запроса чтения.</p>}
            {planned && <p className="muted">Изменения влияют на будущие черновики. Существующие планы и страницы сохраняются.</p>}
            {dirty && <div className="row">
              <Button variant="primary" icon={<Check />} disabled={!valid} onClick={save}>Сохранить замысел</Button>
              <Button variant="ghost" onClick={reset}>Отклонить</Button>
              {!valid && <span className="muted">Укажите название и от 1 до 180 страниц.</span>}
            </div>}
          </fieldset>
        </section>
        <aside className="stack lg">
          <div className="film-progress stack">
            <span className="eyebrow">СТРАНИЦЫ СЦЕНАРИЯ</span>
            <div className="film-figure">{film.pages} <small>/ {film.target}</small></div>
            <progress max={film.target} value={film.pages} aria-label="Написано страниц сценария" />
            <p>{planned ? film.written + ' of ' + p.scenes.length + ' scenes drafted' : 'Ready to plan'}{film.complete && film.delta !== 0 && ' · ' + plural(Math.abs(film.delta), 'page') + (film.delta < 0 ? ' under' : ' over')}</p>
            <p className="muted">Расчёт для US Letter шрифтом Courier 12. Титульная страница отдельно. Хронометраж зависит от исполнения и монтажа.</p>
            <FilmActions disabled={dirty || busy} />
            {dirty && <span className="muted">Сохраните замысел до написания.</span>}
            {planned && <Button icon={<ScrollText />} onClick={() => go('build')}>Открыть план сцен</Button>}
          </div>
          {jobs[0] && <Working job={jobs[0]} />}
          {!!film.written && <ScriptExports />}
          {!planned && <ImportScript disabled={dirty || busy} />}
        </aside>
      </div>
    </>
  );
}

function FilmActions({ disabled }: { disabled?: boolean }) {
  const { project, job, go, fail, toast, jobs, refresh } = useApp();
  const p = project!;
  const film = p.film!;
  const planned = !!p.structure.acts.length;
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const blocked = busy || disabled || jobs.length > 0 || (!planned && !p.intent.premise.trim());
  const begin = async (planOnly: boolean) => {
    setBusy(true);
    try {
      const reviewAndApply = !planOnly && review && p.mode !== 'offline';
      const result = await job(planOnly ? '/film/plan' : '/film/write', { reviewAndApply }, planOnly ? 'Film plan' : 'Screenplay');
      await refresh();
      toast({ kind: 'success', message: planOnly ? 'Scene plan ready' : plural(result.pages, 'script page') + ' drafted',
        detail: planOnly ? plural(result.scenes, 'scene') : reviewAndApply
          ? plural(result.revised, 'scene') + ' revised. Open Table read to see the latest notes.'
          : 'Цель: ' + result.target + ' pages, excluding the title.' });
    } finally {
      setBusy(false);
    }
  };
  if (film.complete) return <Button variant="primary" icon={<ArrowRight />} onClick={() => go('reader')}>Проверить черновик</Button>;
  if (planned && !p.scenes.length) return null;
  return (
    <div className="stack">
      {!planned && <Button icon={<ScrollText />} onClick={() => begin(true).catch(fail('Планирование остановлено'))} disabled={blocked}>Спланировать фильм</Button>}
      {p.mode !== 'offline' && (
        <label className="film-check">
          <input type="checkbox" checked={review} disabled={busy || disabled || !!jobs.length} onChange={(e) => setReview(e.target.checked)} />
          <span>Завершить читкой и правками<small>Примените удачные правки к незаблокированным сценам, включая ранние страницы, и при необходимости прочитайте снова. Дополнительные запросы не входят в оценку черновика. Старые версии сохранены в истории.</small></span>
        </label>
      )}
      <Button icon={<Clapperboard />} variant="primary" onClick={() => begin(false).catch(fail('Написание остановлено'))} disabled={blocked}>
        {planned ? film.written ? 'Write remaining scenes' : 'Write screenplay' : 'Plan and write'}
      </Button>
      {!planned && !p.intent.premise.trim() && <p className="muted">Добавьте идею фильма для начала планирования.</p>}
      <p className="muted">{p.mode === 'offline' ? 'Practice mode creates placeholder scenes. No AI calls.' : 'Estimated cost to finish drafting ' + money(p.estimate.total_usd) + '. Actual usage varies.'}</p>
    </div>
  );
}

function ImportScript({ disabled }: { disabled: boolean }) {
  const { refresh, fail, go, toast } = useApp();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const open = async (file: File) => {
    setBusy(true);
    try {
      const result = await post('/film/import', { text: await file.text() });
      await refresh();
      toast({ kind: 'success', message: 'Импортировано ' + plural(result.scenes, 'scene') });
      go('outline');
    } finally {
      if (input.current) input.current.value = '';
      setBusy(false);
    }
  };
  return (
    <section className="stack">
      <h3>Уже есть сценарий?</h3>
      <p className="muted">Импортируйте обычный сценарий Fountain с пустыми строками между элементами. Название проекта останется на обложке.</p>
      <input type="file" ref={input} hidden aria-label="Сценарий Fountain" accept=".fountain,.txt" onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) open(file).catch(fail('Не удалось импортировать сценарий'));
      }} />
      <Button disabled={disabled || busy} icon={<FolderOpen />} onClick={() => input.current?.click()}>Импортировать Fountain</Button>
    </section>
  );
}

function StoryChecks() {
  const { project, jobs, go, job, refresh, fail } = useApp();
  const p = project!;
  const story = p.film!.story;
  const order = p.structure.acts.flatMap((a) => a.chapters.flatMap((c) => c.scenes));
  const scene = (id: string) => order.includes(id) ? 'Сцена ' + (order.indexOf(id) + 1) : 'Сцена отсутствует';
  const pace = p.book.screenplay?.story_check === false ? [] : p.scenes.flatMap(({ card }) => card.film?.pace ? [{ from: card.id, ...card.film.pace }] : []);
  if (!story.length && !pace.length) return null;
  const labels = { seen: 'В тексте', planned: 'Запланировано', ambiguous: 'Неоднозначно', unchecked: 'Не прочитано', missing: 'Не найдено', stale: 'Изменено' };
  const beats = story.flatMap((q) => [q.setup, q.decision, ...(q.bridge ? [q.bridge] : [])]);
  const verify = async (id: string) => {
    await job('/film/' + id + '/verify', {}, 'Проверить сюжетные факты');
    await refresh();
  };
  return <details className="film-details film-sequence film-story">
    <summary>Проверки сюжета · {beats.filter((b) => b.status === 'seen').length} of {beats.length} actions located
      {story.some((q) => q.warning) && ' · Check the plan'}</summary>
    <p className="muted">Читатель выбирает подтверждение. Quillgon проверяет наличие цитаты и порядок причины и следствия. Сцену можно перепроверить одним запросом ИИ, не изменяя сценарий.</p>
    {story.map((q) => <section key={q.id} className="film-list">
      <div className="row"><strong>{q.question}</strong><Badge>{q.kind}</Badge>{q.warning && <Badge kind="warning">{q.warning}</Badge>}</div>
      {[q.setup, q.bridge, q.decision].map((b, i) => b && <div key={i} className="film-evidence">
        <div className="film-passage">
          <button className="film-note" disabled={!order.includes(b.scene)} onClick={() => go('scene', b.scene)}>
            <span className="eyebrow">{['Причина', 'Причина в сцене', 'Последствие'][i]} · {scene(b.scene)} · {b.status === 'unchecked' && b.reason ? 'Check citation' : b.status === 'missing' && b.observed ? 'Check this passage' : labels[b.status]}{b.line && ' · Line ' + b.line}</span>
            <span>{b.performer && <strong>{b.performer} · </strong>}{b.task}{b.action_only && <small> · Требуется действие</small>}</span>
            {(b.quote || b.observed) && <div>{b.speaker && <span className="eyebrow">{b.speaker} · </span>}<q>{b.quote || b.observed}</q></div>}
            {b.reason && <span className="muted">Мнение читателя · {b.reason}</span>}
          </button>
          {b.context && <details>
            <summary>Читать в контексте</summary>
            <pre>{b.context}</pre>
          </details>}
        </div>
        {!q.warning && b.status !== 'planned' && [q.setup, q.bridge, q.decision].findIndex((beat) => beat?.scene === b.scene) === i &&
          <Button size="sm" disabled={!!jobs.length} onClick={() => verify(b.scene).catch(fail('Не удалось проверить сцену'))}>Перепроверить {scene(b.scene).toLowerCase()}</Button>}
      </div>)}
    </section>)}
    {pace.length > 0 && <section className="film-list">
      <strong>Распределение времени</strong>
      {pace.map((p) => <div key={p.from}>
        <button className="film-note" onClick={() => go('scene', p.from)}><span className="eyebrow">{scene(p.from)} · Shorten</span>{p.cut}</button>
        <button className="film-note" disabled={!order.includes(p.to)} onClick={() => go('scene', p.to)}><span className="eyebrow">{scene(p.to)} · Develop</span>{p.develop}</button>
      </div>)}
    </section>}
  </details>;
}

function ScenePlan() {
  const { project, go, refresh, jobs, fail } = useApp();
  const p = project!;
  const film = p.film!;
  const [busy, setBusy] = useState(false);
  const disabled = busy || jobs.length > 0;
  const chapters = p.structure.acts.flatMap((a) => a.chapters);
  const add = async (chapter: string) => {
    setBusy(true);
    try {
      const { id } = await post('/scenes', { chapter, title: 'Новая сцена', heading: 'INT. LOCATION - DAY' });
      await refresh();
      go('scene', id);
    } finally { setBusy(false); }
  };
  const move = async (id: string, offset: number) => {
    setBusy(true);
    try {
      const structure = structuredClone(p.structure);
      const order = structure.acts.flatMap((a) => a.chapters).flatMap((c) => c.scenes.map((scene, index) => ({ scene, index, chapter: c })));
      const n = order.findIndex((entry) => entry.scene === id);
      const source = order[n], target = order[n + offset];
      if (!source || !target) return;
      source.chapter.scenes[source.index] = target.scene;
      target.chapter.scenes[target.index] = source.scene;
      await put('/structure', { structure });
      await refresh();
    } finally { setBusy(false); }
  };
  if (!chapters.length) return jobs[0] ? <Working job={jobs[0]} /> : (
    <Empty title="Спланировать фильм" icon={<ScrollText />} actions={<Button variant="primary" onClick={() => go('dashboard')}>Открыть рабочий стол сценариста</Button>}>
      Add your idea to the film brief, then plan the cast, sequences and scenes.
    </Empty>
  );
  return (
    <>
      <div className="page-head">
        <div><span className="eyebrow">ПЛАН СЦЕН</span><h1>{p.book.title}</h1>
          <p className="sub">{plural(chapters.length, 'sequence')} · {film.written} of {p.scenes.length} scenes drafted · {film.pages} / {film.target} pages</p></div>
        <FilmActions disabled={disabled} />
      </div>
      {jobs[0] && <Working job={jobs[0]} />}
      <StoryChecks />
      {film.callbacks.length > 0 && <details className="film-details film-sequence">
        <summary>Завязки и раскрытия · {film.callbacks.length}{film.callbacks.some((l) => l.warning) && ' · Check scene order'}</summary>
        {film.callbacks.map((link) => <section key={link.id} className="film-list">
          {link.warning && <Badge kind="warning">{link.warning}</Badge>}
          {[link.setup, link.payoff].map((point, i) => point && (
            <button key={point.scene} className="film-note" onClick={() => go('scene', point.scene)}>
              <span className="eyebrow">{i ? 'PAYOFF' : 'SETUP'} · SCENE {point.index + 1}</span>
              {point.beat}
            </button>
          ))}
        </section>)}
      </details>}
      {chapters.map((c, i) => (
        <section className="film-sequence" key={c.id}>
          <div className="row"><span className="eyebrow grow">ЭПИЗОД {String(i + 1).padStart(2, '0')}</span>
            <Button icon={<Plus />} size="sm" disabled={disabled} onClick={() => add(c.id).catch(fail('Не удалось добавить сцену'))}>Добавить сцену</Button></div>
          <h2>{c.title}</h2>
          {c.summary && <p className="muted">{c.summary}</p>}
          <div className="film-list">
            {c.scenes.map((id) => {
              const n = p.scenes.findIndex((s) => s.id === id);
              const s = p.scenes[n];
              if (!s) return null;
              const span = film.spans[id];
              return (
                <div className="film-plan-row" key={id}>
                  <button className="film-scene-link" onClick={() => go('scene', id)}>
                    <span className="film-index">{String(n + 1).padStart(2, '0')}</span>
                    <span className="grow">
                      <span className="primary-text">{s.card.title}</span>
                      {s.card.film?.heading !== s.card.title && <span className="film-slug">{s.card.film?.heading}</span>}
                      {s.card.purpose && <span className="secondary-text">{s.card.purpose}</span>}
                    </span>
                    {s.card.status === 'locked' ? <Lock size={14} /> : span && <Check size={14} />}
                    <span className="film-span">{span ? span.from === span.to ? 'p. ' + span.from : 'pp. ' + span.from + '–' + span.to : 'Запланировано'}</span>
                    <ChevronRight size={14} />
                  </button>
                  <div className="row">
                    {[-1, 1].map((dir) => <Button key={dir} size="sm" variant="ghost" iconOnly icon={dir === 1 ? <ArrowDown /> : <ArrowUp />} tip={'Переместить сцену ' + (n + 1) + (dir === 1 ? ' down' : ' up')}
                      disabled={disabled || !p.scenes[n + dir]} onClick={() => move(id, dir).catch(fail('Не удалось изменить порядок сцен'))} />)}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

function Cast() {
  const { project, go, route, refresh, fail, jobs } = useApp();
  const prompt = usePrompt();
  const p = project!;
  const cast = p.characters.filter((c) => c.bio.name !== 'ACTION');
  const selected = cast.find((c) => c.id === route.id) ?? cast[0];
  const add = async () => {
    const name = await prompt({ title: 'Добавить персонажа', label: 'Имя в сценарии', confirmLabel: 'Добавить', validate: (v) => cast.some((c) => c.bio.name.toUpperCase() === v.toUpperCase()) ? 'This name is already in the cast.' : null });
    if (!name?.trim()) return;
    let i = p.characters.length + 1;
    while (p.characters.some((c) => c.id === 'cast-' + i)) i++;
    await put('/characters/cast-' + i, { bio: { name: name.trim() }, voice: {} });
    await refresh();
    go('characters', 'cast-' + i);
  };
  if (!p.structure.acts.length) return (
    <Empty icon={<Users />} title="Знакомство с персонажами" actions={<Button variant="primary" onClick={() => go('dashboard')}>Открыть рабочий стол сценариста</Button>}>
      Plan a film or import a screenplay to start working on voices.
    </Empty>
  );
  return (
    <>
      <div className="page-head">
        <div><span className="eyebrow">CAST &amp; VOICES</span><h1>Кто говорит?</h1>
          <p className="sub">У каждого персонажа должна быть причина говорить и причина умолчать. Изменения направляют новые черновики и правки.</p></div>
        <Button icon={<Plus />} disabled={!!jobs.length} onClick={() => add().catch(fail('Не удалось добавить персонажа'))}>Добавить персонажа</Button>
      </div>
      {selected ? (
        <div className="film-cast">
          <nav aria-label="Персонажи" className="list">{cast.map((c) => (
            <button key={c.id} className="film-cast-item" aria-current={selected === c ? 'page' : undefined} onClick={() => go('characters', c.id)}>
              {c.bio.name}<small>{plural(p.scenes.filter((s) => s.card.characters.includes(c.id)).length, 'scene')}</small>
            </button>
          ))}</nav>
          <CastMember key={selected.id} person={selected} />
        </div>
      ) : <p className="muted">На этих страницах нет говорящих. Можно добавить и немую роль.</p>}
    </>
  );
}

function CastMember({ person }: { person: CharacterEntry }) {
  const { markSaved, jobs, refresh, fail } = useApp();
  const { value, set, dirty, reset } = useDraft({ bio: person.bio, voice: person.voice });
  useUnsavedChanges(dirty, 'character edits');
  const [busy, setBusy] = useState(false);
  const { bio, voice } = value;
  const save = async () => {
    setBusy(true);
    try {
      await put('/characters/' + person.id, value);
      await refresh();
      markSaved();
    } finally { setBusy(false); }
  };
  return (
    <fieldset className="film-fields stack" disabled={!!jobs.length || busy}>
      <div className="grid-2">
        <Field label="Имя говорящего" hint="Существующие диалоги сохраняют имена говорящих."><input className="input" value={bio.name} onChange={(e) => set({ ...value, bio: { ...bio, name: e.target.value } })} /></Field>
        <Field label="Роль"><input className="input" value={bio.role} onChange={(e) => set({ ...value, bio: { ...bio, role: e.target.value } })} /></Field>
      </div>
      <Field label="Чего они хотят?"><textarea className="input" rows={2} value={bio.want} onChange={(e) => set({ ...value, bio: { ...bio, want: e.target.value } })} /></Field>
      <Field label="Личные ставки"><textarea className="input" rows={2} value={bio.need} onChange={(e) => set({ ...value, bio: { ...bio, need: e.target.value } })} /></Field>
      <Field label="Как они говорят, особенно под давлением">
        <ListEditor items={voice.speech_patterns} onChange={(speech_patterns) => set({ bio, voice: { ...voice, speech_patterns } })} placeholder="Смена ритма, тактика, речевая привычка…" />
      </Field>
      <Field label="Примеры реплик" hint="Сгенерированные реплики демонстрируют голос. Добавьте или измените образец для писателя.">
        <ListEditor items={voice.sample_lines} onChange={(sample_lines) => set({ bio, voice: { ...voice, sample_lines } })} placeholder="Реплика, которую мог бы произнести только этот персонаж" />
      </Field>
      {dirty && <div className="row"><Button variant="primary" disabled={!bio.name.trim()} onClick={() => save().catch(fail('Не удалось сохранить голос'))}>Сохранить персонажа</Button><Button variant="ghost" onClick={reset}>Отклонить</Button></div>}
    </fieldset>
  );
}
