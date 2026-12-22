import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  CircleAlert,
  Coins,
  FileWarning,
  GitCommitHorizontal,
  Layers,
  ShieldCheck,
  Waves,
  Lightbulb,
  ListChecks,
  BookText,
  PenLine,
  Telescope,
  Sparkles,
  Link2,
  SpellCheck,
  MessageSquareText,
  Mic,
} from 'lucide-react';
import { get } from '../lib/api';
import { useApp } from '../lib/app';
import { canResumeScenePlanning, useScenePlanning } from '../hooks/use-scene-planning';
import type { Commit, Snapshot } from '../lib/types';
import { ago, loadPref, money, plural } from '../lib/util';
import { Badge, Button, SyncBadge } from '../components/ui';

export const STAGES = [
  { id: 'idea', name: 'Идея', desc: 'Найти историю', icon: Sparkles },
  { id: 'intent', name: 'Замысел книги', desc: 'О чём книга', icon: Lightbulb },
  { id: 'plot-points', name: 'Поворотные моменты', desc: 'Что должно произойти', icon: ListChecks },
  { id: 'structure', name: 'Структура', desc: 'Акты и главы', icon: Layers },
  { id: 'cards', name: 'Планы сцен', desc: 'Что происходит в каждой сцене', icon: BookText },
  { id: 'prose', name: 'Написание', desc: 'Написать сцены', icon: PenLine },
  { id: 'complete', name: 'Проверка', desc: 'Пробное чтение', icon: Telescope },
] as const;

export function Stepper({ stage, onPick, current, resumeStructure = false, continuingStructure = false }: { stage: string; onPick: (id: string) => void; current?: string; resumeStructure?: boolean; continuingStructure?: boolean }) {
  const at = STAGES.findIndex((s) => s.id === stage);
  return (
    <nav className="stepper" aria-label="Этапы планирования сюжета">
      {STAGES.map((s, i) => {
        const done = i < at || (stage === 'complete' && i === at);
        const locked = i > at && !(stage === 'structure' && resumeStructure && s.id === 'cards');
        const isCurrent = (current ?? stage) === s.id;
        return (
          <button key={s.id} className={`step ${done ? 'done' : ''} ${locked ? 'locked' : ''}`} aria-current={isCurrent ? 'step' : undefined} onClick={() => !locked && onPick(s.id)} disabled={locked || (continuingStructure && s.id === 'cards')} title={locked ? 'Сначала завершите предыдущие этапы' : s.desc}>
            <span className="step-dot">{done && !isCurrent ? <Check /> : i + 1}</span>
            <span className="step-text">
              <div className="step-name">{s.name}</div>
              <div className="step-desc">{s.desc}</div>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

/** A life story's next step follows whose turn it is: a session, notes to answer, a chapter to draft. */
function lifeNext(p: Snapshot): { label: string; stage: string; view: Parameters<ReturnType<typeof useApp>['go']>[0]; id?: string } {
  const life = p.life!;
  const active = life.sessions.find((s) => !s.ended);
  if (active) return { label: 'Продолжить сеанс', stage: 'Ваше интервью', view: 'sessions', id: active.id };
  const chapters = p.structure.acts.flatMap((a) => a.chapters);
  const revising = chapters.find((c) => c.stage === 'revising');
  if (revising) return { label: `Review the changes to ${revising.title}`, stage: 'Правки', view: 'revision', id: revising.id };
  const notes = chapters.map((c) => ({ c, n: p.scenes.filter((s) => c.scenes.includes(s.id)).reduce((n, s) => n + s.notes, 0) })).find((x) => x.n > 0);
  if (notes) return { label: `Ответить на замечания (${notes.n}): ${notes.c.title}`, stage: 'Ваши заметки', view: 'scene', id: notes.c.scenes[0] };
  if (!life.stories.length) return { label: 'Начать первое интервью', stage: 'Сбор материала', view: 'sessions' };
  if (!chapters.length) return { label: 'Разделить книгу на главы', stage: 'Shaping', view: 'build' };
  const undrafted = chapters.find((c) => !c.scenes.length && (c.stories ?? []).length);
  if (undrafted && p.book.life.pen !== 'interviewer') return { label: `Draft ${undrafted.title}`, stage: 'Написание', view: 'build' };
  return { label: 'Начать сеанс', stage: 'Сбор материала', view: 'sessions' };
}

function nextStep(p: Snapshot): { label: string; view: Parameters<ReturnType<typeof useApp>['go']>[0]; id?: string } {
  if (p.life) return lifeNext(p);
  if (p.ripple) return { label: 'Проверить связанные изменения', view: 'ripple' };
  const conflict = p.scenes.find((s) => s.sync === 'conflict');
  if (conflict) return { label: `Resolve scene ${conflict.index + 1}`, view: 'scene', id: conflict.id };
  switch (p.book.stage) {
    case 'idea':
      return { label: 'Найти историю', view: 'build', id: 'idea' };
    case 'intent':
      return { label: 'Описать книгу', view: 'build', id: 'intent' };
    case 'plot-points':
      return { label: 'Выбрать поворотные моменты', view: 'build', id: 'plot-points' };
    case 'structure':
      return canResumeScenePlanning(p)
        ? { label: 'Перейти к планам сцен', view: 'build', id: 'cards' }
        : { label: 'Выбрать структуру', view: 'build', id: 'structure' };
    case 'cards':
      return { label: 'Спланировать сцены', view: 'build', id: 'cards' };
    case 'prose':
      return { label: 'Написать сцены', view: 'build', id: 'prose' };
    default:
      return p.reader ? { label: 'Открыть отчёт читателя', view: 'reader' } : { label: 'Запустить пробное чтение', view: 'reader' };
  }
}

export function Dashboard() {
  const { project: p, go } = useApp();
  const { continuing, openScenePlans } = useScenePlanning();
  const [history, setHistory] = useState<Commit[]>([]);
  useEffect(() => {
    get<Commit[]>('/history?limit=6').then(setHistory).catch(() => setHistory([]));
  }, [p?.totals.words, p?.ripple?.round]);
  if (!p) return null;

  const next = nextStep(p);
  const openNext = () => next.view === 'build' && next.id === 'cards' && canResumeScenePlanning(p)
    ? void openScenePlans() : go(next.view, next.id);
  // " · Scene 12" for a scene id, or nothing when the scene is unknown.
  const sceneName = (id?: string | null) => {
    const s = p.scenes.find((x) => x.id === id);
    return s ? ` · Scene ${s.index + 1}` : '';
  };
  const attention: { icon: React.ReactNode; title: string; sub: string; onClick: () => void; badge?: React.ReactNode }[] = [];
  if (p.ripple)
    attention.push({ icon: <Waves size={16} style={{ color: 'var(--accent)' }} />, title: 'Связанные изменения ожидают проверки', sub: p.ripple.description, onClick: () => go('ripple'), badge: <Badge kind="accent">Шаг {p.ripple.round}</Badge> });
  if (p.life) {
    for (const c of p.structure.acts.flatMap((a) => a.chapters)) {
      const n = p.scenes.filter((s) => c.scenes.includes(s.id)).reduce((k, s) => k + s.notes, 0);
      if (n) attention.push({ icon: <MessageSquareText size={16} style={{ color: 'var(--warning)' }} />, title: `${plural(n, 'question')}: ${c.title}`, sub: 'Заметки литературного помощника к черновику', onClick: () => go('scene', c.scenes[0]) });
    }
    const queued = p.life.questions.filter((q) => q.status === 'queued' && !q.ask).length;
    if (queued) attention.push({ icon: <Mic size={16} style={{ color: 'var(--accent)' }} />, title: `Для следующего сеанса: ${plural(queued, 'question')}`, sub: p.life.questions.find((q) => q.status === 'queued' && !q.ask)?.text ?? '', onClick: () => go('sessions') });
  }
  for (const s of p.scenes.filter((s) => s.sync === 'conflict' || (!p.life && (s.sync === 'card_ahead' || s.sync === 'prose_ahead'))))
    attention.push({ icon: <FileWarning size={16} style={{ color: s.sync === 'conflict' ? 'var(--danger)' : 'var(--warning)' }} />, title: `Сцена ${s.index + 1}: ${s.card.title}`, sub: s.sync === 'prose_ahead' ? 'You edited the text. Open the scene to check what changed' : s.sync === 'card_ahead' ? 'План изменился после написания' : 'Изменены и план, и текст', onClick: () => go('scene', s.id), badge: <SyncBadge state={s.sync} compact /> });
  for (const s of p.scenes.filter((s) => s.contradictions.length))
    attention.push({ icon: <AlertTriangle size={16} style={{ color: 'var(--warning)' }} />, title: `Сцена ${s.index + 1}: the text disagrees with its plan`, sub: s.contradictions.map((c) => c.card_says).join('; '), onClick: () => go('scene', s.id) });
  for (const i of [...p.continuity.mechanical, ...p.continuity.model].slice(0, 6))
    attention.push({ icon: <CircleAlert size={16} style={{ color: i.severity === 'high' ? 'var(--danger)' : 'var(--warning)' }} />, title: i.message, sub: `Continuity${sceneName(i.scene)}`, onClick: () => i.scene && go('scene', i.scene) });
  for (const i of p.life ? [] : p.obligationIssues.filter((x) => x.severity !== 'low').slice(0, 4))
    attention.push({ icon: <Link2 size={16} style={{ color: i.severity === 'high' ? 'var(--danger)' : 'var(--warning)' }} />, title: i.message, sub: `Setups and payoffs${sceneName(i.scene)}`, onClick: () => go('threads', 'ledger') });
  for (const s of p.scenes.filter((s) => s.style?.enforced).slice(0, 4))
    attention.push({ icon: <SpellCheck size={16} style={{ color: 'var(--warning)' }} />, title: `Сцена ${s.index + 1}: ${plural(s.style!.enforced, 'style rule')} нарушено`, sub: 'Эти проблемы не удалось исправить автоматически; они подчёркнуты в сцене', onClick: () => go('scene', s.id) });
  for (const e of p.issues.filter((i) => i.severity === 'error').slice(0, 4))
    attention.push({ icon: <CircleAlert size={16} style={{ color: 'var(--danger)' }} />, title: e.message, sub: `${e.file}${e.path ? ` › ${e.path}` : ''}`, onClick: () => go('settings') });

  const t = p.totals;
  const written = p.scenes.filter((s) => s.sync !== 'unwritten').length;
  const lastScene = loadPref<string>(`lastScene:${p.dir}`, '');
  const resume = canResumeScenePlanning(p) ? undefined : (p.scenes.find((s) => s.id === lastScene) ?? p.scenes.find((s) => s.sync !== 'unwritten') ?? p.scenes[0]);
  const progress = Math.min(100, Math.round(t.words / Math.max(1, p.book.target_words) * 100));
  const chapters = p.structure.acts.flatMap((a) => a.chapters);

  return (
    <div className="page desk-page">
      <div className="page-inner desk-inner">
        <div className="desk-heading"><span className="eyebrow">ВАШ РАБОЧИЙ СТОЛ</span><span className="desk-edition">{p.book.genre || 'Работа в процессе'}</span></div>
        <section className="book-intro">
          <div className="book-cover" aria-hidden="true"><span>QUILLGON / РУКОПИСЬ</span><div className="cover-rule" /><strong>{p.book.title}</strong><div className="cover-ornament">Q</div><small>{p.book.genre || (p.life ? 'История жизни' : 'Роман')}</small></div>
          <div className="book-intro-copy">
            <span className="eyebrow">{p.book.stage === 'complete' ? 'IN REVIEW' : 'WORK IN PROGRESS'}</span>
            <h1>{p.book.title}</h1>
            {p.intent.premise && <p className="book-premise">{p.intent.premise}</p>}
            {p.life ? (
              <div className="book-metadata"><span>{plural(chapters.length, 'chapter')}</span><span>{plural(p.life.stories.length, 'story', 'stories')} собрано</span><span>{plural(p.life.sessions.length, 'session')}</span>{lifeYears(p) && <span>{lifeYears(p)}</span>}</div>
            ) : (
              <div className="book-metadata"><span>{plural(chapters.length, 'chapter')}</span><span>{plural(t.scenes, 'scene')}</span><span>{({ first: 'первое лицо', 'third-limited': 'третье лицо (ограниченная)', 'third-omniscient': 'третье лицо (всеведущий)', multiple: 'несколько точек зрения' } as Record<string, string>)[p.book.pov_mode] ?? p.book.pov_mode} · {p.book.tense === 'past' ? 'прошедшее время' : 'настоящее время'}</span></div>
            )}
            <div className="btn-row">
              <Button variant="primary" size="lg" icon={<PenLine />} disabled={continuing} onClick={() => resume ? go('scene', resume.id) : openNext()}>{continuing ? 'Сохранение этапа…' : resume ? 'Продолжить написание' : next.label}</Button>
              <Button variant="ghost" size="lg" icon={<ArrowRight />} onClick={() => go('outline')}>Открыть рукопись</Button>
            </div>
          </div>
        </section>
        <div className="manuscript-progress">
          <div><strong>{t.words.toLocaleString('ru-RU')}</strong><span> из {p.book.target_words.toLocaleString('ru-RU')} слов</span></div>
          <div className="progress-track" role="progressbar" aria-label="Целевой объём рукописи" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${progress}%` }} /></div>
          <span>{progress}% от цели</span>
          <span className="progress-scenes">{p.life ? `${p.life.stories.filter((s) => s.status === 'enough').length} of ${p.life.stories.length} stories ready to write` : `${written} of ${t.scenes} scenes written`}</span>
        </div>
        <div className="desk-columns">
          <section className="desk-manuscript">
            <div className="section-heading"><h2>Рукопись</h2><Button variant="ghost" size="sm" onClick={() => go('outline')}>Все сцены <ArrowRight size={14} /></Button></div>
            {resume && <button className="resume-scene" onClick={() => go('scene', resume.id)}>
              <span className="eyebrow">{lastScene === resume.id ? 'PICK UP WHERE YOU LEFT OFF' : 'OPEN YOUR MANUSCRIPT'}</span>
              <span className="resume-title">{resume.card.title || 'Сцена без названия'}<ArrowRight size={20} /></span>
              <span className="resume-excerpt">{resume.excerpt || resume.card.purpose || 'Следующая страница — ваша.'}</span>
              <span className="resume-meta">Сцена {String(resume.index + 1).padStart(2, '0')}<span>·</span>{resume.words.toLocaleString('ru-RU')} слов<SyncBadge state={resume.sync} compact /></span>
            </button>}
            <div className="chapter-list">
              {chapters.slice(0, 5).map((c, i) => {
                const scenes = p.scenes.filter((s) => c.scenes.includes(s.id));
                return <button className="chapter-row" key={c.id} onClick={() => scenes[0] ? go('scene', scenes[0].id) : go('outline')}>
                  <span className="chapter-number">{String(i + 1).padStart(2, '0')}</span>
                  <span className="grow"><strong>{c.title || c.id}</strong><small>{plural(c.scenes.length, 'scene')} · {scenes.reduce((n, s) => n + s.words, 0).toLocaleString('ru-RU')} слов</small></span>
                  <span className="chapter-dots" aria-label={`${scenes.filter(s => s.sync !== 'unwritten').length} scenes written`}>{scenes.map(s => <i key={s.id} className={s.sync !== 'unwritten' ? 'written' : ''} />)}</span><ArrowRight size={15} />
                </button>;
              })}
              {!chapters.length && (p.life ? <div className="desk-empty"><p>Ваша книга начинается с разговора.</p><Button onClick={() => go('sessions')}>Начать сеанс</Button></div> : <div className="desk-empty"><p>Придайте истории форму.</p><Button onClick={() => go('build', 'structure')}>Спланировать главы</Button></div>)}
            </div>
            <div className="section-heading activity-heading"><h2>Недавняя активность</h2><Button variant="ghost" size="sm" onClick={() => go('history')}>Открыть историю</Button></div>
            <div className="activity-list">{history.slice(0, 3).map(c => <button key={c.hash} onClick={() => go('history', c.hash)}><GitCommitHorizontal size={15} /><span>{c.message}</span><time>{ago(c.date)}</time></button>)}{!history.length && <p className="muted">Здесь появятся сохранённые изменения.</p>}</div>
          </section>
          <aside className="desk-notes">
            <div className="section-heading"><h2>Заметки редактора</h2><span className="note-count">{attention.length}</span></div>
            <p className="section-description">Внимание к деталям.</p>
            <div className="editor-notes">{attention.length ? attention.slice(0, 4).map((a, i) => <button key={i} onClick={a.onClick}>{a.icon}<span><strong>{a.title}</strong><small>{a.sub}</small></span><ArrowRight size={14} /></button>) : <div className="notes-clear"><ShieldCheck size={20} /><strong>Всё согласовано.</strong><p>Конфликтов и нарушений согласованности нет.</p></div>}</div>
            {attention.length > 4 && <details className="more-notes"><summary>Show {attention.length - 4} more notes</summary>{attention.slice(4).map((a, i) => <button key={i} onClick={a.onClick}>{a.title}<ArrowRight size={14} /></button>)}</details>}
            <div className="next-step"><span className="eyebrow">СЛЕДУЮЩИЙ ЭТАП</span><h3>{p.life ? lifeNext(p).stage : STAGES.find(s => s.id === p.book.stage)?.name || 'Проверка'}</h3><p>Ещё один шаг к окончательной рукописи.</p><Button variant="ghost" disabled={continuing} onClick={openNext}>{next.label}<ArrowRight size={14} /></Button></div>
            <div className="desk-tools"><button onClick={() => go('reader')}><Activity size={16} /><span>Отчёт читателя</span><strong>{p.reader?.pageStatus === 'changed' ? 'Earlier draft' : p.reader ? `${p.reader.mean.toFixed(1)} / 5` : 'Not run'}</strong></button>{p.life ? <button onClick={() => go('share')}><ShieldCheck size={16} /><span>Перед публикацией</span><ArrowRight size={14} /></button> : <button onClick={() => go('threads', 'ledger')}><Link2 size={16} /><span>Завязки и раскрытия</span><strong>{p.obligations.filter(o => o.payoff_scene).length} / {p.obligations.length}</strong></button>}<button onClick={() => go('settings', 'style')}><SpellCheck size={16} /><span>Авторский стиль</span><ArrowRight size={14} /></button><button onClick={() => go('settings', 'models')}><Coins size={16} /><span>Расход ИИ на данный момент</span><strong>{money(p.costs.total_usd)}</strong></button></div>
          </aside>
        </div>
      </div>
    </div>
  );
}

/** The years a life story's stories cover so far ("1948 to 1994"). */
function lifeYears(p: Snapshot): string {
  const ys = p.life!.stories.map((s) => Number(s.when.match(/\b(1[89]\d\d|20\d\d)\b/)?.[1])).filter((y) => y > 0);
  return ys.length ? `${Math.min(...ys)} to ${Math.max(...ys)}` : '';
}
