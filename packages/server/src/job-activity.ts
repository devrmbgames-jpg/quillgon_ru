import type { ModelActivity } from '@quillgon/agents';

export interface JobActivityEvent {
  id: number;
  at: number;
  type: 'status' | 'summary' | 'goal' | 'usage';
  message: string;
  agent?: string;
  requestId?: string;
}

export interface JobActivity {
  events: JobActivityEvent[];
  lastEventAt?: number;
  lastContentAt?: number;
  heartbeatAt?: number;
  connection?: { status: 'responsive' | 'unresponsive'; at: number; message?: string };
  operation?: { status: string; message: string; since: number; at: number };
  usage?: { inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningOutputTokens?: number; at: number; requestId: string };
  request?: { id: string; agent: string; provider: string; model: string; started: number; finished?: number; threadId?: string; turnId?: string };
  output?: { text: string; format: 'text' | 'json'; updatedAt: number; requestId: string };
  goal?: { status: string; tokenBudget?: number; tokensUsed?: number };
  truncated?: boolean;
}

export interface Job {
  id: string;
  name: string;
  path?: string;
  about?: Record<string, string | number | boolean>;
  seen?: boolean;
  state: 'running' | 'done' | 'error' | 'stopped';
  stage: string;
  detail: string;
  scene?: string;
  done?: number;
  total?: number;
  stoppable?: boolean;
  stopping?: boolean;
  cancellable?: boolean;
  result?: unknown;
  error?: string;
  started: number;
  finished?: number;
  activity?: JobActivity;
}

const MAX_EVENTS = 150;
const MAX_OUTPUT = 120_000;
const MAX_MESSAGE = 4000;

/** Bound the console in memory; separate request buffers prevent parallel drafts mixing. */
export class JobActivityTracker {
  private sequence = 0;
  private active = new Set<string>();
  private outputs = new Map<string, string>();
  private summaries = new Map<string, JobActivityEvent>();
  private usages = new Map<string, NonNullable<JobActivity['usage']>>();
  private goals = new Map<string, { value: NonNullable<JobActivity['goal']>; message?: string }>();

  constructor(private job: Job, private notify: () => void) {
    job.activity = { events: [] };
  }

  stage(message: string) {
    if (message) this.add({ type: 'status', at: Date.now(), message });
  }

  private add(event: Omit<JobActivityEvent, 'id'>): JobActivityEvent {
    const activity = this.job.activity!;
    const item = { ...event, id: ++this.sequence, message: event.message.slice(-MAX_MESSAGE) };
    activity.events.push(item);
    if (activity.events.length > MAX_EVENTS) {
      activity.events.splice(0, activity.events.length - MAX_EVENTS);
      activity.truncated = true;
    }
    return item;
  }

  private remember<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key);
    map.set(key, value);
    while (map.size > 6) map.delete(map.keys().next().value!);
  }

  accept(event: ModelActivity) {
    if (this.job.state !== 'running') return;
    const activity = this.job.activity!;
    if (activity.request?.id === event.requestId) {
      if (event.threadId) activity.request.threadId = event.threadId;
      if (event.turnId) activity.request.turnId = event.turnId;
    }
    if (event.type === 'heartbeat') {
      if (event.status !== 'responsive' && event.status !== 'unresponsive') return;
      if (activity.request && activity.request.id !== event.requestId) return;
      activity.connection = { status: event.status, at: event.at, ...(event.message ? { message: event.message.slice(-MAX_MESSAGE) } : {}) };
      if (event.status === 'responsive') activity.heartbeatAt = event.at;
      this.notify();
      return;
    }
    const meta = { at: event.at, agent: event.agent, requestId: event.requestId };
    if (event.type === 'status') {
      if (event.status === 'started') {
        this.active.add(event.requestId);
        activity.request = { id: event.requestId, agent: event.agent, provider: event.provider, model: event.model, started: event.at };
        activity.heartbeatAt = undefined;
        activity.lastContentAt = undefined;
        activity.connection = undefined;
        activity.operation = undefined;
        activity.usage = undefined;
        activity.goal = undefined;
      } else if (['completed', 'failed', 'cancelled'].includes(event.status ?? '')) {
        this.active.delete(event.requestId);
        if (activity.request?.id === event.requestId) activity.request.finished = event.at;
      }
      // Cancellation must remain available during retry backoff and between model calls.
      if (event.status === 'started' && !this.job.stopping) this.job.cancellable = true;
      const previous = activity.operation;
      const status = event.status ?? previous?.status ?? 'running';
      const message = (event.message ?? previous?.message ?? '').slice(-MAX_MESSAGE);
      activity.operation = {
        status, message, at: event.at,
        since: previous?.status === status && previous.message === message ? previous.since : event.at,
      };
      if (event.message) this.add({ ...meta, type: 'status', message: event.message });
    } else if (event.type === 'text') {
      const before = this.outputs.get(event.requestId) ?? '';
      const text = event.append ? before + (event.text ?? '') : (event.text ?? '');
      const visible = text.slice(-MAX_OUTPUT);
      // Completed items and polling can repeat an authoritative snapshot. Replays
      // must not make an otherwise silent request look as though it is advancing.
      if (visible === before) return;
      if (text.length > MAX_OUTPUT) activity.truncated = true;
      this.remember(this.outputs, event.requestId, visible);
      activity.output = { text: visible, format: event.format, updatedAt: event.at, requestId: event.requestId };
      if (visible) activity.lastContentAt = event.at;
    } else if (event.type === 'summary') {
      const key = `${event.requestId}:${event.itemId ?? 'summary'}`;
      const previous = this.summaries.get(key);
      const incoming = event.text ?? event.message ?? '';
      const text = (event.append ? (previous?.message ?? '') + incoming : incoming).slice(-MAX_MESSAGE);
      if (text === (previous?.message ?? '')) return;
      if (previous && activity.events.includes(previous)) {
        previous.message = text;
        previous.at = event.at;
      } else {
        this.summaries.set(key, this.add({ ...meta, type: 'summary', message: text }));
      }
      while (this.summaries.size > MAX_EVENTS) this.summaries.delete(this.summaries.keys().next().value!);
      if (text) activity.lastContentAt = event.at;
    } else if (event.type === 'goal') {
      const previous = this.goals.get(event.requestId);
      const goal = {
        ...previous?.value,
        status: event.status ?? previous?.value.status ?? 'active',
        ...(event.tokenBudget !== undefined ? { tokenBudget: event.tokenBudget } : {}),
        ...(event.tokensUsed !== undefined ? { tokensUsed: event.tokensUsed } : {}),
      };
      const changed = !previous || previous.value.status !== goal.status || previous.value.tokenBudget !== goal.tokenBudget || previous.value.tokensUsed !== goal.tokensUsed;
      const messageChanged = event.message !== undefined && event.message !== previous?.message;
      if (!changed && !messageChanged) return;
      activity.goal = goal;
      this.remember(this.goals, event.requestId, { value: goal, message: event.message ?? previous?.message });
      if (previous?.value.status !== goal.status || messageChanged) this.add({ ...meta, type: 'goal', message: event.message ?? `Goal: ${goal.status}` });
    } else if (event.type === 'usage') {
      const previous = this.usages.get(event.requestId);
      const usage = {
        inputTokens: event.inputTokens ?? 0,
        cachedInputTokens: event.cachedInputTokens ?? 0,
        outputTokens: event.outputTokens ?? 0,
        reasoningOutputTokens: event.reasoningOutputTokens ?? previous?.reasoningOutputTokens,
        at: event.at, requestId: event.requestId,
      };
      if (previous && previous.inputTokens === usage.inputTokens && previous.cachedInputTokens === usage.cachedInputTokens && previous.outputTokens === usage.outputTokens && previous.reasoningOutputTokens === usage.reasoningOutputTokens) return;
      this.remember(this.usages, event.requestId, usage);
      activity.usage = usage;
      this.add({ ...meta, type: 'usage', message: `Токены: вход ${usage.inputTokens}${usage.cachedInputTokens ? ` (включая кэш ${usage.cachedInputTokens})` : ''}, ответ ${usage.outputTokens}${usage.reasoningOutputTokens !== undefined ? ` (рассуждения ${usage.reasoningOutputTokens})` : ''}` });
    }
    activity.lastEventAt = event.at;
    this.notify();
  }
}
