import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Activity, ArrowDown, MessageSquareText, Square, Terminal, Wifi, WifiOff } from 'lucide-react';
import { cancelJob, get, getEventConnectionState, subscribe, subscribeEventConnection } from '../lib/api';
import { useApp } from '../lib/app';
import { elapsedText, stageName } from '../lib/job-labels';
import type { Job, JobActivityEvent } from '../lib/types';
import { Button, Drawer } from './ui';
import '../styles/job-console.css';

const STATE_NAMES: Record<Job['state'], string> = {
  running: 'В работе', done: 'Завершено', error: 'Ошибка', stopped: 'Остановлено', gone: 'Недоступно',
};
const GOAL_NAMES: Record<string, string> = {
  active: 'Цель активна', paused: 'Приостановлен', blocked: 'Возникло препятствие',
  usageLimited: 'Достигнут лимит использования', budgetLimited: 'Достигнут бюджет токенов', complete: 'Цель выполнена',
};
const EVENT_NAMES: Record<JobActivityEvent['type'], string> = {
  status: 'Событие', summary: 'Сводка провайдера', goal: 'Цель', usage: 'Расход',
};
const EMPTY_EVENTS: JobActivityEvent[] = [];
const clockTime = (at: number) => new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const ageText = (at: number | undefined, now: number) => at ? `${elapsedText(Math.max(0, now - at))} назад` : 'Пока нет';
const freshness = (job: Job) => Math.max(job.finished ?? 0, job.activity?.lastEventAt ?? 0, job.activity?.lastContentAt ?? 0, job.activity?.heartbeatAt ?? 0, job.activity?.connection?.at ?? 0, job.activity?.operation?.at ?? 0, job.activity?.usage?.at ?? 0, job.activity?.output?.updatedAt ?? 0, job.activity?.events.at(-1)?.at ?? 0, job.started ?? 0);
const priority = (job: Job) => job.state === 'running' ? (job.stage === 'queued' ? 1 : 2) : 0;

/** An HTTP catch-up must not replace a more recent SSE snapshot. */
function mergeRecent(current: Job[], incoming: Job[]) {
  const jobs = new Map(current.map((job) => [job.id, job]));
  for (const job of incoming) {
    const previous = jobs.get(job.id);
    if (previous && previous.state !== 'running' && job.state === 'running') continue;
    // A restored terminal record may be older than the last live heartbeat.
    // Completion still wins: otherwise an interrupted job can look running forever.
    if (!previous || (previous.state === 'running' && job.state !== 'running') || freshness(job) >= freshness(previous)) jobs.set(job.id, job);
  }
  return [...jobs.values()].sort((a, b) => priority(b) - priority(a) || (b.started ?? 0) - (a.started ?? 0)).slice(0, 20);
}

/** Kept in the shell: closing a panel or changing pages does not stop the job. */
export function JobConsoleLauncher() {
  const { jobs, openDir } = useApp();
  const [open, setOpen] = useState(false);
  return <>
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="job-console-trigger"
      icon={<Activity />}
      aria-label="Ход работы ИИ"
      tip="Ход работы ИИ: события, сводки и текст"
      onClick={() => setOpen(true)}
    >
      <span className="job-console-trigger-label">Ход работы</span>
      {jobs.length > 0 && <span className="job-console-count">{jobs.length}</span>}
    </Button>
    {open && <JobConsole key={openDir ?? 'project'} onClose={() => setOpen(false)} />}
  </>;
}

function JobConsole({ onClose }: { onClose: () => void }) {
  const { jobs: runningJobs } = useApp();
  const [jobs, setJobs] = useState<Job[]>(() => mergeRecent([], runningJobs));
  const [selectedId, setSelectedId] = useState(() => runningJobs.find((job) => job.stage !== 'queued')?.id ?? runningJobs[0]?.id ?? '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const connection = useSyncExternalStore(subscribeEventConnection, getEventConnectionState);

  useEffect(() => {
    let disposed = false;
    let inFlight = false;
    let reload = false;
    const load = () => {
      if (inFlight) { reload = true; return; }
      inFlight = true;
      void get<Job[]>('/jobs?recent=1').then((recent) => {
        if (disposed) return;
        setJobs((current) => mergeRecent(current, recent));
        setError('');
      }).catch((e: unknown) => {
        if (!disposed) setError(e instanceof Error ? e.message : 'Не удалось получить журнал. Повторяем подключение.');
      }).finally(() => {
        inFlight = false;
        if (disposed) return;
        setLoading(false);
        if (reload) { reload = false; load(); }
      });
    };
    const off = subscribe((type, data) => {
      if (type === 'job') setJobs((current) => mergeRecent(current, [data as Job]));
      if (type === 'hello' || type === 'reconnected') load();
    });
    load();
    // Keep a useful view even if an event is lost or the SSE connection is recovering.
    const poll = setInterval(load, 5000);
    return () => { disposed = true; clearInterval(poll); off(); };
  }, []);

  const selected = jobs.find((job) => job.id === selectedId) ?? jobs[0];
  return <Drawer title="Ход работы ИИ" onClose={onClose}>
    <div className="job-console">
      <div className={`job-console-connection ${connection}`} role="status" aria-live="polite">
        {connection === 'connected' ? <Wifi size={16} /> : <WifiOff size={16} />}
        <span>{connection === 'connected' ? 'Сервер подключён' : connection === 'connecting' ? 'Подключение к серверу…' : 'Восстанавливаем соединение с сервером…'}</span>
      </div>
      {error && <p className="job-console-error" role="alert">{error}</p>}
      {jobs.length > 0 && <label className="job-console-picker">
        <span>Текущие и недавние задачи</span>
        <select className="select" aria-label="Задача в журнале" value={selected?.id ?? ''} onChange={(e) => setSelectedId(e.target.value)}>
          {jobs.map((job) => <option key={job.id} value={job.id}>
            {STATE_NAMES[job.state]} · {stageName('starting', job.name)}{job.started ? ` · ${clockTime(job.started)}` : ''}
          </option>)}
        </select>
      </label>}
      {selected
        ? <JobDetail key={selected.id} job={selected} connected={connection === 'connected'} onUpdate={(updated) => setJobs((current) => mergeRecent(current, [updated]))} />
        : <div className="job-console-empty">{loading ? 'Загружаем ход работы…' : 'Запустите задачу ИИ: здесь появятся её этапы, события провайдера и текст.'}</div>}
      <p className="job-console-retention">Журнал последних 20 задач сохраняется вместе с последней частью вывода. После перезапуска Quillgon незавершённые задачи отмечаются прерванными. Закрытие панели и переход между страницами не останавливают работу.</p>
    </div>
  </Drawer>;
}

function JobDetail({ job, connected, onUpdate }: { job: Job; connected: boolean; onUpdate: (job: Job) => void }) {
  const [now, setNow] = useState(Date.now);
  const [following, setFollowing] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const feed = useRef<HTMLDivElement>(null);
  const activity = job.activity;
  const request = activity?.request;
  const activeRequest = job.state === 'running' && request && !request.finished;
  const events = activity?.events ?? EMPTY_EVENTS;
  const output = activity?.output;
  const hasCurrentText = output?.requestId === request?.id && !!output?.text.trim();
  const usage = activity?.usage?.requestId === request?.id ? activity?.usage : undefined;
  const contentSince = activity?.lastContentAt ?? request?.started;
  const duration = job.started && (job.state === 'running' || job.finished)
    ? elapsedText(Math.max(0, (job.finished ?? now) - job.started)) : undefined;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (following && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [following, events, output?.updatedAt, output?.text]);

  const cancel = async () => {
    setCancelling(true);
    setCancelError('');
    try {
      const result = await cancelJob(job.id);
      if (!result.ok) {
        setCancelling(false);
        setCancelError('Запрос уже завершён или сейчас не может быть отменён. Обновляем состояние…');
        const current = await get<Job>(`/jobs/${job.id}`);
        onUpdate(current);
        setCancelError(current.state === 'running' ? 'На текущем этапе запрос не может быть отменён.' : '');
      }
    }
    catch (e) {
      setCancelling(false);
      setCancelError(e instanceof Error ? e.message : 'Не удалось отменить запрос.');
    }
  };
  const processInfo = activeRequest
    ? activity?.connection?.status === 'responsive'
      ? `Codex ответил на проверку: ${ageText(activity.heartbeatAt ?? activity.connection.at, now)}`
      : activity?.connection?.status === 'unresponsive'
        ? `Codex пока не ответил на проверку${activity.heartbeatAt ? ` · последний ответ ${ageText(activity.heartbeatAt, now)}` : ''}`
        : request.provider === 'codex'
          ? activity?.goal ? 'Ответ на проверку Codex ещё не получен' : 'Состояние Codex отслеживается по событиям запроса'
          : 'Провайдер не передаёт проверку соединения'
    : request?.finished ? 'Запрос завершён' : job.stage === 'queued' ? 'Ожидает своей очереди' : 'Активного запроса к модели нет';

  return <>
    <section className="job-console-overview" aria-label="Состояние задачи">
      <div className="job-console-heading">
        <div>
          <h3>{stageName(job.stage, job.name)}</h3>
          <span className={`job-console-state ${job.state}`}>{STATE_NAMES[job.state]}</span>
        </div>
        {job.state === 'running' && job.cancellable && <Button
          type="button" size="sm" variant="danger" icon={<Square />} disabled={cancelling}
          tip="Прервать текущий запрос к модели. Уже завершённые шаги сохранятся."
          onClick={() => void cancel()}
        >{cancelling ? 'Отменяем…' : 'Отменить сейчас'}</Button>}
      </div>
      {job.detail && <p className="job-console-detail">{job.detail}</p>}
      <dl className="job-console-metrics">
        <div><dt>Время задачи</dt><dd>{duration ?? '—'}</dd></div>
        <div><dt>Новый текст или сводка</dt><dd>{ageText(activity?.lastContentAt, now)}</dd></div>
        <div><dt>Служебное событие запроса</dt><dd>{ageText(activity?.lastEventAt, now)}</dd></div>
        {job.total !== undefined && job.total > 0 && <div><dt>Завершено шагов</dt><dd>{job.done ?? 0} / {job.total}</dd></div>}
      </dl>
      {activeRequest && !hasCurrentText && <p className="job-console-no-result" role="status" aria-live="off">
        Текст результата ещё не получен — {elapsedText(Math.max(0, now - request.started))}.
      </p>}
      {activity?.operation?.message && <div className="job-console-operation">
        <span>Последнее подтверждённое действие</span>
        <strong>{activity.operation.message}</strong>
        <span>Состояние не менялось {elapsedText(Math.max(0, now - activity.operation.since))}</span>
      </div>}
      {request && <div className="job-console-request">
        <span><strong>{request.agent}</strong> · {request.provider} · {request.model || 'Модель по умолчанию'}</span>
        <span className={(!connected || activity?.connection?.status === 'unresponsive') && activeRequest ? 'job-console-stale' : undefined}>{processInfo}{!connected && activeRequest ? ' · данные могут устареть' : ''}</span>
      </div>}
      {usage && <div className="job-console-usage">
        <span>Счётчики потока: вход {usage.inputTokens.toLocaleString('ru-RU')} · кэш {usage.cachedInputTokens.toLocaleString('ru-RU')} · выход {usage.outputTokens.toLocaleString('ru-RU')}{usage.reasoningOutputTokens !== undefined ? ` · рассуждения ${usage.reasoningOutputTokens.toLocaleString('ru-RU')}` : ''}</span>
        <span>Последнее изменение счётчиков: {ageText(usage.at, now)}. Эти числа не измеряют объём написанной сцены.</span>
      </div>}
      {activity?.goal && <div className="job-console-goal">
        <strong>Goal: {GOAL_NAMES[activity.goal.status] ?? activity.goal.status}</strong>
        {(activity.goal.tokensUsed !== undefined || activity.goal.tokenBudget !== undefined) && <span>
          Токены: {activity.goal.tokensUsed?.toLocaleString('ru-RU') ?? '—'}{activity.goal.tokenBudget !== undefined ? ` / ${activity.goal.tokenBudget.toLocaleString('ru-RU')}` : ''}
        </span>}
      </div>}
      {activeRequest && contentSince !== undefined && now - contentSince >= 60000 && <p className="job-console-quiet">
        Нового текста или публичной сводки нет {elapsedText(Math.max(0, now - contentSince))}. {activity?.connection || activity?.goal
          ? 'Служебные сообщения и ответ на проверку соединения не подтверждают продвижение текста.'
          : 'Служебные сообщения не подтверждают продвижение текста.'}
      </p>}
      {job.error && <p className="job-console-error" role="alert">{job.error}</p>}
      {cancelError && <p className="job-console-error" role="alert">{cancelError}</p>}
    </section>
    <div className="job-console-feed-head">
      <h3>События и текст</h3>
      <label><input type="checkbox" checked={following} onChange={(e) => setFollowing(e.target.checked)} /> Следить за новыми</label>
      {!following && <Button type="button" size="sm" variant="ghost" iconOnly icon={<ArrowDown />} tip="К новым событиям" onClick={() => setFollowing(true)} />}
    </div>
    <div
      className="job-console-feed"
      ref={feed}
      role="log"
      aria-label="События и текст провайдера"
      aria-live="off"
      tabIndex={0}
      onScroll={(e) => {
        const element = e.currentTarget;
        if (following && element.scrollHeight - element.clientHeight - element.scrollTop > 48) setFollowing(false);
      }}
    >
      {activity?.truncated && <p className="job-console-truncated">Показана последняя часть журнала: ранние события или начало длинного вывода сокращены.</p>}
      {events.length === 0 && !output?.text && <p className="job-console-empty">
        {job.state === 'running' ? 'Ждём первых событий провайдера. Сводки и текст появляются, когда модель передаёт их приложению.' : 'Для этой задачи подробный журнал не записан.'}
      </p>}
      {events.map((event) => <article key={event.id} className={`job-console-event ${event.type}`}>
        <header>
          {event.type === 'summary' && <MessageSquareText size={14} />}
          <strong>{EVENT_NAMES[event.type]}</strong>
          {event.agent && <span>{event.agent}</span>}
          <time dateTime={new Date(event.at).toISOString()}>{clockTime(event.at)}</time>
        </header>
        <p>{event.message}</p>
      </article>)}
      {output?.text && <article className="job-console-output">
        <header><Terminal size={14} /><strong>Текст {output.requestId === request?.id && activeRequest ? 'текущего' : 'последнего'} запроса</strong><span>{output.format === 'json' ? 'JSON' : 'Текст'}</span><time dateTime={new Date(output.updatedAt).toISOString()}>{clockTime(output.updatedAt)}</time></header>
        <pre>{output.text}</pre>
      </article>}
    </div>
  </>;
}
