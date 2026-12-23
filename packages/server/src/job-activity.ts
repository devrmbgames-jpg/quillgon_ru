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
  heartbeatAt?: number;
  request?: { id: string; agent: string; provider: string; model: string; started: number; finished?: number };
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

  accept(event: ModelActivity) {
    if (this.job.state !== 'running') return;
    const activity = this.job.activity!;
    if (event.type === 'heartbeat') {
      activity.heartbeatAt = event.at;
      this.notify();
      return;
    }
    activity.lastEventAt = event.at;
    const meta = { at: event.at, agent: event.agent, requestId: event.requestId };
    if (event.type === 'status') {
      if (event.status === 'started') {
        this.active.add(event.requestId);
        activity.request = { id: event.requestId, agent: event.agent, provider: event.provider, model: event.model, started: event.at };
        activity.heartbeatAt = undefined;
        activity.goal = undefined;
      } else if (['completed', 'failed', 'cancelled'].includes(event.status ?? '')) {
        this.active.delete(event.requestId);
        if (activity.request?.id === event.requestId) activity.request.finished = event.at;
      }
      // Cancellation must remain available during retry backoff and between model calls.
      if (event.status === 'started' && !this.job.stopping) this.job.cancellable = true;
      if (event.message) this.add({ ...meta, type: 'status', message: event.message });
    } else if (event.type === 'text') {
      const before = this.outputs.get(event.requestId) ?? '';
      const text = event.append ? before + (event.text ?? '') : (event.text ?? '');
      if (text.length > MAX_OUTPUT) activity.truncated = true;
      this.outputs.set(event.requestId, text.slice(-MAX_OUTPUT));
      while (this.outputs.size > 6) this.outputs.delete(this.outputs.keys().next().value!);
      activity.output = { text: text.slice(-MAX_OUTPUT), format: event.format, updatedAt: event.at, requestId: event.requestId };
    } else if (event.type === 'summary') {
      const key = `${event.requestId}:${event.itemId ?? 'summary'}`;
      const previous = this.summaries.get(key);
      if (previous && activity.events.includes(previous)) {
        previous.message = (event.append ? previous.message + (event.text ?? '') : (event.text ?? '')).slice(-MAX_MESSAGE);
        previous.at = event.at;
      } else {
        this.summaries.set(key, this.add({ ...meta, type: 'summary', message: event.text ?? event.message ?? '' }));
      }
      while (this.summaries.size > MAX_EVENTS) this.summaries.delete(this.summaries.keys().next().value!);
    } else if (event.type === 'goal') {
      const changed = activity.goal?.status !== event.status;
      activity.goal = {
        ...activity.goal,
        status: event.status ?? activity.goal?.status ?? 'active',
        ...(event.tokenBudget !== undefined ? { tokenBudget: event.tokenBudget } : {}),
        ...(event.tokensUsed !== undefined ? { tokensUsed: event.tokensUsed } : {}),
      };
      if (changed || event.message) this.add({ ...meta, type: 'goal', message: event.message ?? `Goal: ${activity.goal.status}` });
    } else if (event.type === 'usage') {
      this.add({ ...meta, type: 'usage', message: `Токены: вход ${event.inputTokens ?? 0}, ответ ${event.outputTokens ?? 0}${event.cachedInputTokens ? `, кэш ${event.cachedInputTokens}` : ''}` });
    }
    this.notify();
  }
}
