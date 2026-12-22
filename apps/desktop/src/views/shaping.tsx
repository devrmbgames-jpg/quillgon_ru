import { useCallback, useEffect, useState } from 'react';
import { Check, FilePenLine, Lock, LockOpen, Mic, PenLine, Sparkles, X } from 'lucide-react';
import { get, post, put } from '../lib/api';
import { useApp } from '../lib/app';
import { useResumable } from '../lib/jobs';
import type { Chapter } from '../lib/types';
import { cx, plural } from '../lib/util';
import { Badge, Button, Field, Segmented, Working } from '../components/ui';

type Stage = NonNullable<Chapter['stage']>;
interface ChapterRow extends Omit<Chapter, 'stage' | 'stories'> {
  stage: Stage;
  stories: string[];
  open_notes: number;
  words: number;
}
interface Proposal {
  shape: string;
  rationale: string;
  chapters: { id: string; title: string; summary: string; stories: string[] }[];
  left_out: { id: string; why: string }[];
}

const SHAPES: { value: string; label: string; desc: string }[] = [
  { value: 'chronological', label: 'Хронологическая', desc: 'В порядке событий жизни' },
  { value: 'thematic', label: 'Тематическая', desc: 'A chapter per subject: work, family, faith' },
  { value: 'braided', label: 'Переплетённая', desc: 'Чередование прошлого и настоящего' },
  { value: 'frame', label: 'Обрамление', desc: 'Начать с позднего события, затем вернуться назад' },
  { value: 'vignettes', label: 'Зарисовки', desc: 'Короткие фрагменты, выстроенные ради эффекта' },
  { value: 'one-season', label: 'Один период', desc: 'Один период или перемена; остальное — воспоминания' },
];

const PENS = [
  { value: 'interviewer', label: 'Интервьюер', desc: 'Вы пишете сами. Помощник задаёт вопросы, сохраняет и проверяет.' },
  { value: 'co-writer', label: 'Соавтор', desc: 'Вы пишете и поручаете помощнику черновики глав по желанию.' },
  { value: 'ghostwriter', label: 'Литературный помощник', desc: 'Помощник пишет главы по воспоминаниям; вы отвечаете, комментируете и утверждаете.' },
] as const;

const COLUMNS: { stage: Stage; label: string }[] = [
  { stage: 'gathering', label: 'Сбор материала' },
  { stage: 'ready', label: 'Готово' },
  { stage: 'draft', label: 'Черновик' },
  { stage: 'notes', label: 'Ваши заметки' },
  { stage: 'revising', label: 'Редактура' },
  { stage: 'approved', label: 'Утверждено' },
];

/** Shaping the book: what it is about, who holds the pen, the shape, and every chapter on its own cycle. */
export function Shaping() {
  const { project: p, go, job, refresh, fail, toast } = useApp();
  const [rows, setRows] = useState<ChapterRow[] | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [about, setAbout] = useState(p?.intent.premise ?? '');
  const [localBusy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => get<{ chapters: ChapterRow[]; proposal: Proposal | null }>('/life/chapters').then((r) => (setRows(r.chapters), setProposal(r.proposal)), fail('Не удалось загрузить главы')), [fail]);
  // Proposing carries on if you leave; coming back shows it, and the proposal when it lands.
  const proposing = useResumable('/life/shape/propose', undefined, (j) => j.result && setProposal(j.result as Proposal));
  const busy = localBusy ?? (proposing ? 'propose' : null);
  const premise = p?.intent.premise ?? '';
  useEffect(() => void load(), [load, p?.structure, p?.life?.stories.length]);
  useEffect(() => setAbout(premise), [premise]);
  if (!p?.life) return null;
  const life = p.book.life;
  const stories = p.life.stories;
  const title = (id: string) => stories.find((s) => s.id === id)?.title ?? id;
  const unplaced = stories.filter((s) => s.status !== 'cut' && !rows?.some((c) => c.stories.includes(s.id)));
  const saveLife = (patch: Partial<typeof life>) => put('/life/settings', { life: patch }).then(refresh, fail('Не сохранено'));
  const run = async (key: string, fn: () => Обещание<unknown>, problem = 'Не удалось обновить главу') => {
    setBusy(key);
    try {
      await fn();
      await load();
    } catch (e) {
      // A job has already reported its own failure; fail() shows anything else and never repeats.
      fail(problem)(e);
    } finally {
      setBusy(null);
    }
  };
  const waitingOnYou = rows?.filter((r) => r.stage === 'notes' || r.stage === 'gathering').length ?? 0;

  return (
    <div className="page">
      <div className="page-inner wide">
        <div className="page-head">
          <div>
            <span className="eyebrow">ОТ ВОСПОМИНАНИЙ К КНИГЕ</span>
            <h1>Структура книги</h1>
            <p className="sub">Определите, о чём книга и как она рассказана. Каждая глава проходит сбор материала, написание, замечания, правку и утверждение.</p>
          </div>
        </div>

        <div className="shaping-grid">
          <div className="card stack">
            <div className="card-head">
              <h3 className="grow">О чём книга на самом деле</h3>
            </div>
            <p className="muted small">Не просто что произошло, а что вы поняли. Это определяет, что войдёт в книгу.</p>
            <textarea className="textarea" rows={3} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="Как девушка из скромного дома поняла, что имеет право мечтать." aria-label="О чём книга" />
            <div>
              <Button size="sm" icon={<Check />} disabled={about === premise} onClick={() => put('/intent', { intent: { premise: about } }).then(() => (refresh(), toast({ kind: 'success', message: 'Сохранено' })), fail('Не сохранено'))}>
                Сохранить
              </Button>
            </div>
          </div>
          <div className="card stack">
            <div className="card-head">
              <PenLine size={16} />
              <h3 className="grow">Кто пишет?</h3>
            </div>
            <div className="pens" role="radiogroup" aria-label="Кто пишет">
              {PENS.map((x) => (
                <button key={x.value} type="button" role="radio" aria-checked={life.pen === x.value} className="kind" onClick={() => saveLife({ pen: x.value })}>
                  <span className="kind-name">{x.label}</span>
                  <span className="kind-desc">{x.desc}</span>
                </button>
              ))}
            </div>
            <Field label="Уточняющие вопросы">
              <Segmented value={life.push} options={[{ value: 'gentle', label: 'Мягкие' }, { value: 'thorough', label: 'Подробные' }]} onChange={(push) => saveLife({ push })} />
            </Field>
          </div>
        </div>

        <h3 className="section-title">Структура</h3>
        <div className="shapes" role="radiogroup" aria-label="Структура">
          {SHAPES.map((x) => (
            <button key={x.value} type="button" role="radio" aria-checked={(life.shape ?? 'chronological') === x.value} className="kind" onClick={() => saveLife({ shape: x.value as typeof life.shape })}>
              <span className="kind-name">{x.label}</span>
              <span className="kind-desc">{x.desc}</span>
            </button>
          ))}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <Button icon={<Sparkles />} disabled={!stories.length || !!busy} onClick={() => run('propose', () => job<Proposal>('/life/shape/propose', { shape: life.shape }, 'Предложение глав').then(setProposal), 'Не удалось спланировать главы')}>
            {rows?.length ? 'Propose chapters again' : 'Propose chapters'}
          </Button>
          {!stories.length && <span className="muted small">Главы создаются из рассказов. Начните с интервью.</span>}
        </div>
        {busy === 'propose' && <Working job={proposing} fallback="Чтение ваших рассказов" />}
        {proposal && (
          <div className="card stack proposal" style={{ marginTop: 12 }}>
            <div className="card-head">
              <h3 className="grow">Предложено: {SHAPES.find((s) => s.value === proposal.shape)?.label ?? proposal.shape}</h3>
              <Button size="sm" variant="ghost" icon={<X />} onClick={() => post('/life/shape/discard').then(() => setProposal(null), fail('Не удалось отклонить предложение'))}>
                Отклонить
              </Button>
              <Button size="sm" variant="primary" icon={<Check />} onClick={() => run('accept', () => post('/life/shape/accept').then(refresh), 'Не удалось использовать эти главы')}>
                Use these chapters
              </Button>
            </div>
            <p className="muted">{proposal.rationale}</p>
            <ol className="proposal-chapters">
              {proposal.chapters.map((c) => (
                <li key={c.id}>
                  <strong>{c.title}</strong>
                  {c.summary && <span className="muted"> · {c.summary}</span>}
                  <div className="faint small">{c.stories.map(title).join(' · ') || 'Рассказов пока нет'}</div>
                </li>
              ))}
            </ol>
            {proposal.left_out.length > 0 && (
              <p className="faint small">
                Kept, not cut: {proposal.left_out.map((x) => `${title(x.id)} (${x.why})`).join('; ')}
              </p>
            )}
          </div>
        )}

        <div className="row" style={{ marginTop: 28 }}>
          <h3 className="section-title grow" style={{ margin: 0 }}>
            Главы
          </h3>
          {waitingOnYou > 0 && <Badge kind="warning">{plural(waitingOnYou, 'chapter')} waiting on you</Badge>}
        </div>
        {!rows ? (
          <Working fallback="Загрузка глав" />
        ) : rows.length === 0 ? (
          <p className="muted">Глав пока нет. Предложите их на основе рассказов или добавьте в рукописи.</p>
        ) : (
          <div className="track" role="table" aria-label="Главы и этапы работы">
            <div className="trow head" role="row">
              <div role="columnheader">Глава</div>
              {COLUMNS.map((c) => (
                <div key={c.stage} role="columnheader">
                  {c.label}
                </div>
              ))}
            </div>
            {rows.map((r, i) => {
              const at = COLUMNS.findIndex((c) => c.stage === r.stage);
              return (
                <div className="trow" role="row" key={r.id}>
                  <div className="c1" role="cell">
                    <span className="serif">
                      {i + 1} · {r.title || r.id}
                    </span>
                    <small>
                      {plural(r.stories.length, 'story', 'stories')}
                      {r.words ? ` · ${r.words.toLocaleString('en')} words` : ''}
                      {r.round ? ` · draft ${r.round}` : ''}
                      {life.voice_sample === r.id ? ' · sets the voice' : ''}
                    </small>
                  </div>
                  {COLUMNS.map((c, k) => (
                    <div key={c.stage} role="cell" className={cx('cell', k < at && 'past')}>
                      {k === at && <ChapterToken row={r} pen={life.pen} busy={busy === r.id} onRun={(fn) => run(r.id, fn)} reload={load} go={go} job={job} refresh={refresh} />}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}

        {unplaced.length > 0 && rows && rows.length > 0 && (
          <>
            <h3 className="section-title">Рассказы вне глав</h3>
            <ul className="question-list">
              {unplaced.map((s) => (
                <li key={s.id}>
                  <div className="grow">
                    <div className="serif">{s.title}</div>
                    <div className="faint small">{[s.when, s.summary].filter(Boolean).join(' · ')}</div>
                  </div>
                  <select className="select" aria-label={`Chapter for ${s.title}`} value="" onChange={(e) => post(`/life/stories/${s.id}/assign`, { chapter: e.target.value }).then(() => (load(), refresh()), fail('Не удалось переместить рассказ'))}>
                    <option value="">Поместить в главу…</option>
                    {rows.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title || c.id}
                      </option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

function ChapterToken({ row, pen, busy, onRun, reload, go, job, refresh }: { row: ChapterRow; pen: string; busy: boolean; onRun: (fn: () => Обещание<unknown>) => void; reload: () => void; go: (v: any, id?: string) => void; job: <T>(path: string, body?: unknown, label?: string) => Обещание<T>; refresh: () => Обещание<void> }) {
  const draft = () => onRun(() => job(`/life/chapters/${row.id}/draft`, {}, 'Написание главы').then(refresh));
  const open = () => row.scenes[0] && go('scene', row.scenes[0]);
  const canDraft = pen !== 'interviewer' && row.stories.length > 0;
  // A draft started before you left still shows as working, and the row moves on when it is done.
  const drafting = useResumable(`/life/chapters/${row.id}/draft`, { id: row.id }, () => (refresh(), reload()));
  if (busy || drafting) return <span className="tok gw">Выполнение…</span>;
  switch (row.stage) {
    case 'gathering':
      return (
        <span className="tok you">
          <b>{row.stories.length ? 'Нужно дополнить' : 'Рассказов пока нет'}</b>
          <span className="tok-actions">
            <button className="link small" onClick={() => go('sessions')}>
              <Mic size={11} /> Talk about it
            </button>
            {canDraft && (
              <button className="link small" onClick={draft}>
                Draft anyway
              </button>
            )}
          </span>
        </span>
      );
    case 'ready':
      return (
        <span className="tok gw">
          <b>Готово к написанию</b>
          {canDraft ? (
            <button className="link small" onClick={draft}>
              <FilePenLine size={11} /> Draft it
            </button>
          ) : (
            <button className="link small" onClick={() => go('outline')}>
              <PenLine size={11} /> You write it
            </button>
          )}
        </span>
      );
    case 'draft':
      return (
        <span className="tok gw">
          <b>Написание</b>
          <button className="link small" onClick={open}>
            Открыть
          </button>
        </span>
      );
    case 'revising':
      return (
        <span className="tok you">
          <b>Правки для проверки</b>
          <button className="link small" onClick={() => go('revision', row.id)}>
            Проверить
          </button>
        </span>
      );
    case 'notes':
      return (
        <span className="tok you">
          <b>{row.open_notes ? plural(row.open_notes, 'question') : 'Прочитать'}</b>
          <span className="tok-actions">
            <button className="link small" onClick={open}>
              Open draft
            </button>
            <button className="link small" onClick={() => onRun(() => post(`/life/chapters/${row.id}/approve`).then(refresh))}>
              <Lock size={11} /> Утвердить
            </button>
          </span>
        </span>
      );
    case 'approved':
      return (
        <span className="tok ok">
          <b>Утверждено</b>
          <button className="link small" onClick={() => onRun(() => post(`/life/chapters/${row.id}/reopen`).then(refresh))}>
            <LockOpen size={11} /> Reopen
          </button>
        </span>
      );
  }
}
