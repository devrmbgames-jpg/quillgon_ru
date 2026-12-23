import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { BackendActivity, RawRequest, RawResponse } from './types.js';
import { BackendError } from './types.js';
import { nativeSchema } from './schema.js';

type Wire = Record<string, any>;
type GoalStatus = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
type Goal = { status: GoalStatus; tokensUsed: number; tokenBudget: number | null };

const CHATGPT_GOAL_PROVIDER = 'quillgon_chatgpt_goal';
const GOAL_STREAM_IDLE_TIMEOUT_MS = 60 * 60_000;
type NativeTransportOptions = { modelProvider: string; extraArgs?: readonly string[] };

/** Codex 0.179 reserves built-in provider IDs. A named Responses profile is the
 * supported way to select HTTPS while retaining the native ChatGPT login.
 * A silent Astra response can exceed the built-in five-minute WebSocket idle
 * deadline. This is a per-event read deadline, not a limit on the entire Goal. */
function goalTransport(): NativeTransportOptions {
  return {
    modelProvider: CHATGPT_GOAL_PROVIDER,
    extraArgs: ['-c', `model_providers.${CHATGPT_GOAL_PROVIDER}={ name="OpenAI", base_url="https://chatgpt.com/backend-api/codex", wire_api="responses", requires_openai_auth=true, supports_websockets=false, stream_idle_timeout_ms=${GOAL_STREAM_IDLE_TIMEOUT_MS}, stream_max_retries=2 }`],
  };
}

/** Use the native binary already installed by the SDK, including pnpm's nested layout. */
function codexCommand(env: Record<string, string>): { file: string; args: string[] } {
  const override = process.env.QUILLGON_CODEX_PATH;
  if (override && !/\.(?:[cm]?js|cmd|ps1)$/i.test(override)) return { file: override, args: [] };
  const targets: Record<string, string> = {
    'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl',
    'darwin-x64': 'x86_64-apple-darwin', 'darwin-arm64': 'aarch64-apple-darwin',
    'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc',
  };
  const platform = process.platform === 'android' ? 'linux' : process.platform;
  const target = targets[`${platform}-${process.arch}`];
  if (!target) throw new Error(`Codex не поддерживает ${process.platform}/${process.arch}.`);
  let cliPackage: string;
  try {
    if (override) {
      // Resolve npm shims to the native process, so Stop kills the actual Codex process
      // rather than leaving a grandchild behind. No cmd.exe or shell quoting is involved.
      cliPackage = /\.(cmd|ps1)$/i.test(override)
        ? path.join(path.dirname(override), 'node_modules', '@openai', 'codex', 'package.json')
        : path.resolve(path.dirname(override), '..', 'package.json');
    } else {
      // SDK exports are ESM-only; require.resolve uses the wrong export condition.
      // import.meta.resolve also preserves pnpm's real package location for nested deps.
      const sdkRequire = createRequire(fileURLToPath(import.meta.resolve('@openai/codex-sdk')));
      cliPackage = sdkRequire.resolve('@openai/codex/package.json');
    }
  } catch {
    throw new Error('Не найдена установка Codex. В сборке приложения задайте QUILLGON_CODEX_PATH — полный путь к установленному codex.exe (или npm-shim Codex). В исходниках выполните pnpm install --frozen-lockfile.');
  }
  const nativePackage = createRequire(cliPackage).resolve(`@openai/codex-${platform}-${process.arch}/package.json`);
  const root = path.join(path.dirname(nativePackage), 'vendor', target);
  const binary = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const file = [path.join(root, 'bin', binary), path.join(root, 'codex', binary)].find(existsSync);
  if (!file) throw new Error('Не найден бинарный файл Codex. Выполните pnpm install --frozen-lockfile с optional dependencies.');
  const extraPath = [path.join(root, 'codex-path'), path.join(root, 'path')].filter(existsSync);
  const pathKey = process.platform === 'win32' ? Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH' : 'PATH';
  env[pathKey] = [...extraPath, env[pathKey] ?? ''].filter(Boolean).join(path.delimiter);
  return { file, args: [] };
}

/**
 * Internal JSONL transport. Production Goal uses a ChatGPT-only HTTPS profile.
 * Integration fixtures may inject a separately configured native transport
 * without changing book settings or account state.
 */
export class CodexAppServerTransport {
  readonly modelProvider: string;
  readonly chatgptGoal: boolean;
  private readonly child: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: Wire) => void; reject: (error: Error) => void }>();
  private error: Error | undefined;
  private stopping = false;
  private stderr = '';
  private killTimer: ReturnType<typeof setTimeout> | undefined;
  onNotification: (method: string, params: Wire) => void = () => {};
  onFailure: (error: Error) => void = () => {};
  onServerRequest: (method: string, params: Wire) => void = () => {};

  constructor(cwd: string, env: Record<string, string>, goal: boolean, transport?: NativeTransportOptions) {
    this.chatgptGoal = goal && transport === undefined;
    const selected: NativeTransportOptions = transport ?? (goal ? goalTransport() : { modelProvider: 'openai' });
    this.modelProvider = selected.modelProvider;
    const command = codexCommand(env);
    this.child = spawn(command.file, [...command.args, 'app-server', '--listen', 'stdio://',
      '-c', 'forced_login_method="chatgpt"', '-c', `model_provider=${JSON.stringify(this.modelProvider)}`,
      '-c', 'features.shell_tool=false', '-c', 'features.apps=false', '-c', 'features.multi_agent=false',
      '--disable', 'defer_goal_tools', '--disable', 'sleep_tool',
      '-c', 'mcp_servers={}', '-c', 'web_search="disabled"',
      '-c', 'show_raw_agent_reasoning=false', '-c', `features.goals=${goal}`,
      ...(selected.extraArgs ?? []),
    ], { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (!line.trim()) return;
      let value: Wire;
      try { value = JSON.parse(line); } catch { this.fail(new Error('Codex app-server вернул повреждённое JSONL-сообщение.')); return; }
      if (typeof value.method === 'string') {
        try {
          if (value.id !== undefined) {
            // Quillgon never grants the model approval or exposes author files through tools.
            this.send({ id: value.id, error: { code: -32601, message: 'Quillgon does not provide external tools or interactive approvals for this writing request.' } });
            this.onServerRequest(value.method, value.params ?? {});
          } else this.onNotification(value.method, value.params ?? {});
        } catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); }
        return;
      }
      const pending = this.pending.get(value.id);
      if (!pending) return;
      this.pending.delete(value.id);
      if (value.error) pending.reject(new Error(`${value.error.message ?? 'Codex protocol error'}${value.error.data ? ` (${JSON.stringify(value.error.data)})` : ''}`));
      else pending.resolve(value.result ?? {});
    });
    this.child.stderr.on('data', (data: Buffer) => { this.stderr = (this.stderr + data.toString('utf8')).slice(-16_384); });
    this.child.stdin.on('error', (error) => { if (!this.stopping) this.fail(error); });
    this.child.on('error', (error) => this.fail(error));
    this.child.on('close', (code, signal) => {
      lines.close();
      if (this.killTimer) clearTimeout(this.killTimer);
      if (!this.stopping) this.fail(new Error(`Процесс Codex завершился до ответа (${signal || code || 'exit'}). ${this.stderr.trim()}`));
      else this.rejectPending(new Error('Codex app-server закрыт.'));
    });
  }

  request(method: string, params: Wire, timeoutMs?: number): Promise<Wire> {
    if (this.error) return Promise.reject(this.error);
    if (this.stopping) return Promise.reject(new Error('Codex app-server закрыт.'));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      // Only status probes use a deadline. Generation remains unbounded in wall time.
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex не ответил на проверку ${method} за ${timeoutMs / 1000} с.`));
      }, timeoutMs);
      timer?.unref();
      this.pending.set(id, {
        resolve: value => { if (timer) clearTimeout(timer); resolve(value); },
        reject: error => { if (timer) clearTimeout(timer); reject(error); },
      });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params: Wire = {}) { this.send({ method, params }); }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.rejectPending(new Error('Codex app-server закрыт.'));
    this.child.stdin.end();
    this.child.kill();
    // A native process should exit promptly; never leave an orphan after cancellation.
    this.killTimer = setTimeout(() => { if (this.child.exitCode === null) this.child.kill('SIGKILL'); }, 1_000);
    this.killTimer.unref();
  }

  private send(value: Wire) {
    if (this.stopping || this.child.stdin.destroyed) return;
    this.child.stdin.write(JSON.stringify(value) + '\n', (error) => { if (error && !this.stopping) this.fail(error); });
  }

  private rejectPending(error: Error) {
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  private fail(error: Error) {
    if (this.error || this.stopping) return;
    this.error = error;
    this.rejectPending(error);
    this.onFailure(error);
  }
}

function stoppedGoal(goal: Goal): BackendError {
  const reasons: Record<string, string> = {
    budgetLimited: 'Достигнут бюджет токенов Goal', usageLimited: 'Достигнут лимит использования Codex',
    blocked: 'Codex сообщил о препятствии для выполнения цели', paused: 'Цель приостановлена',
  };
  return new BackendError(`${reasons[goal.status] || 'Цель не завершена'}. Полученный текст доступен в консоли; он не выдан за готовую рукопись.`, false);
}

/** Native Goal lifecycle and live events. There is deliberately no generation deadline. */
export async function runCodexAppServer(req: RawRequest, cwd: string, env: Record<string, string>): Promise<RawResponse> {
  req.signal?.throwIfAborted();
  return runCodexAppServerWithTransport(req, cwd, new CodexAppServerTransport(cwd, env, !!req.goal));
}

/** Internal lifecycle entry for a real, explicitly supplied native transport. */
export async function runCodexAppServerWithTransport(req: RawRequest, cwd: string, server: CodexAppServerTransport): Promise<RawResponse> {
  // An injected transport already owns its native child before entering here.
  if (req.signal?.aborted) {
    server.stop();
    req.signal.throwIfAborted();
  }
  let threadId = '';
  let turnId = '';
  const activity = (event: BackendActivity) => req.onActivity?.({ ...event,
    ...(threadId ? { threadId } : {}), ...(turnId ? { turnId } : {}) });
  let activeTurn = false;
  let ready = false;
  let lifecycleRevision = 0;
  let goalRevision = 0;
  let goalActivated = false;
  let goal: Goal | undefined;
  let finalText = '';
  let previewItem = '';
  let previewText = '';
  let model = req.config.model || 'codex-account-default';
  let usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number; cacheWriteInputTokens: number; reasoningOutputTokens?: number } =
    { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, cacheWriteInputTokens: 0 };
  let settled = false;
  let resolve!: (response: RawResponse) => void;
  let reject!: (error: Error) => void;
  const result = new Promise<RawResponse>((yes, no) => { resolve = yes; reject = no; });
  // Setup requests and the event listener run concurrently; keep a rejected event handled
  // until setup has unwound to the final await.
  void result.catch(() => {});
  // Fatal events also interrupt setup RPCs, rather than waiting on an unanswered request.
  const failure = result.then(() => new Promise<never>(() => {}));
  void failure.catch(() => {});
  const request = (method: string, params: Wire, timeoutMs?: number) => Promise.race([server.request(method, params, timeoutMs), failure]);
  const items = new Map<string, { text: string; phase?: string }>();
  const completedTurns = new Set<string>();
  const fail = (error: Error) => { if (!settled) { settled = true; reject(error); } };
  const finish = () => {
    if (settled || activeTurn || (req.goal && !goalActivated)) return;
    if (req.goal) {
      if (!goal || goal.status === 'active') return;
      if (goal.status !== 'complete') { fail(stoppedGoal(goal)); return; }
    }
    if (!finalText.trim()) { fail(new BackendError('Codex завершил работу без текста результата.', false)); return; }
    settled = true;
    resolve({ text: finalText, inputTokens: Math.max(0, usage.inputTokens - usage.cachedInputTokens),
      outputTokens: usage.outputTokens, cacheReadTokens: usage.cachedInputTokens,
      ...(usage.reasoningOutputTokens !== undefined ? { reasoningOutputTokens: usage.reasoningOutputTokens } : {}),
      ...(usage.cacheWriteInputTokens ? { cacheWriteTokens: usage.cacheWriteInputTokens } : {}), model });
  };
  const updateGoal = (next: Goal) => {
    goalRevision++;
    goal = next;
    activity({ type: 'goal', status: next.status, tokensUsed: next.tokensUsed, tokenBudget: next.tokenBudget ?? undefined });
    finish();
  };
  const streamPreview = (id: string, text: string) => {
    if (req.jsonSchema || !req.onText) return;
    if (previewItem !== id || !text.startsWith(previewText)) {
      if (previewItem) req.onTextReset?.();
      previewItem = id;
      previewText = '';
    }
    const delta = text.slice(previewText.length);
    previewText = text;
    if (delta) req.onText(delta);
  };
  const message = (item: Wire, complete: boolean) => {
    if (typeof item.id !== 'string') return;
    if (item.type === 'reasoning') {
      activity({ type: 'status', itemId: `${item.id}:phase`, status: complete ? 'reasoning_completed' : 'reasoning',
        message: complete ? 'Модель завершила этап рассуждения.' : 'Модель обдумывает текст; публичное резюме пока не поступило.' });
      // The protocol also carries raw `content`. Only its public `summary` is allowed here.
      if (complete && Array.isArray(item.summary)) item.summary.forEach((text: unknown, i: number) => {
        if (typeof text === 'string') activity({ type: 'summary', itemId: `${item.id}:${i}`, text, append: false });
      });
      return;
    }
    if (item.type !== 'agentMessage') {
      if (item.type === 'functionCallOutput') {
        const name = [item.namespace, item.name].filter(value => typeof value === 'string').join('.');
        activity({ type: 'status', itemId: item.id, status: 'tool_result', message: `Получен ответ встроенного инструмента ${name || 'Codex'}.` });
      }
      if (item.type === 'dynamicToolCall') activity({ type: 'status', itemId: item.id,
        status: item.success === false || item.status === 'failed' ? 'tool_failed' : complete ? 'tool_completed' : 'tool_running',
        message: `${complete ? 'Завершён вызов' : 'Выполняется'} ${[item.namespace, item.tool].filter(value => typeof value === 'string').join('.') || 'инструмента Codex'}${item.success === false ? ' (ошибка)' : ''}.` });
      if (item.type === 'sleep') activity({ type: 'status', itemId: item.id, status: complete ? 'wait_completed' : 'waiting',
        message: complete ? 'Встроенное ожидание Codex завершено.' : `Codex сообщил о встроенном ожидании${typeof item.durationMs === 'number' ? ` (${Math.round(item.durationMs / 1000)} с)` : ''}.` });
      if (item.type === 'plan' && typeof item.text === 'string') activity({ type: 'status', itemId: item.id, message: item.text });
      if (item.type === 'contextCompaction') activity({ type: 'status', status: 'compacting', message: complete ? 'Контекст Codex уплотнён; работа продолжается.' : 'Codex уплотняет контекст.' });
      return;
    }
    const previous = items.get(item.id);
    const text = typeof item.text === 'string' ? item.text : previous?.text ?? '';
    const phase = typeof item.phase === 'string' ? item.phase : previous?.phase;
    items.set(item.id, { text, phase });
    if (phase === 'commentary') {
      if (text) activity({ type: 'status', itemId: item.id, message: text, status: 'commentary' });
    } else activity({ type: 'text', itemId: item.id, text, append: false, status: phase });
    if (phase !== 'commentary') {
      if (phase || complete) streamPreview(item.id, text);
      if (complete && text.trim()) finalText = text;
    }
  };
  server.onFailure = fail;
  server.onServerRequest = (method) => {
    activity({ type: 'status', status: 'blocked', message: `Codex запросил недоступное взаимодействие: ${method}.` });
    fail(new BackendError('Codex запросил инструмент или подтверждение, недоступное в режиме написания. Запрос остановлен; исходные файлы не изменены.', false));
  };
  server.onNotification = (method, p) => {
    if (p.threadId && threadId && p.threadId !== threadId) return;
    if (method === 'turn/started') {
      lifecycleRevision++;
      turnId = p.turn?.id ?? turnId;
      activeTurn = true;
      activity({ type: 'status', status: 'running', message: 'Codex начал следующий этап работы.' });
    } else if (method === 'item/started' || method === 'item/completed') message(p.item ?? {}, method === 'item/completed');
    else if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
      const item: { text: string; phase?: string } = items.get(p.itemId) ?? { text: '' };
      item.text += p.delta;
      items.set(p.itemId, item);
      if (item.phase === 'commentary') activity({ type: 'status', itemId: p.itemId, message: item.text, status: 'commentary' });
      else activity({ type: 'text', itemId: p.itemId, text: p.delta, append: true, status: item.phase });
      if (item.phase && item.phase !== 'commentary') streamPreview(p.itemId, item.text);
    } else if (method === 'item/reasoning/summaryTextDelta' && typeof p.delta === 'string') {
      activity({ type: 'summary', itemId: `${p.itemId}:${p.summaryIndex ?? 0}`, text: p.delta, append: true });
    } else if (method === 'turn/plan/updated') {
      const plan = Array.isArray(p.plan) ? p.plan.map((step: Wire) => `${step.status === 'completed' ? '✓ ' : ''}${step.step}`).join('\n') : '';
      activity({ type: 'status', itemId: `${p.turnId}:plan`, message: [p.explanation, plan].filter(Boolean).join('\n') });
    } else if (method === 'thread/tokenUsage/updated') {
      const total = p.tokenUsage?.total;
      if (total) {
        usage = { inputTokens: Number(total.inputTokens) || 0, cachedInputTokens: Number(total.cachedInputTokens) || 0,
          outputTokens: Number(total.outputTokens) || 0, cacheWriteInputTokens: Number(total.cacheWriteInputTokens) || 0,
          ...(typeof total.reasoningOutputTokens === 'number' ? { reasoningOutputTokens: total.reasoningOutputTokens } : {}) };
        activity({ type: 'usage', ...usage });
      }
    } else if (method === 'thread/goal/updated' && p.goal) updateGoal(p.goal);
    else if (method === 'thread/goal/cleared' && req.goal) fail(new BackendError('Цель Codex была снята до завершения.', false));
    else if (method === 'thread/status/changed') {
      if (p.status?.type === 'active') lifecycleRevision++;
      if (p.status?.type === 'systemError') fail(new BackendError('Codex сообщил об ошибке состояния потока.', false));
      else if (p.status?.type === 'idle' && req.goal && goal?.status === 'active') activity({ type: 'status', status: 'waiting', message: 'Ход завершён; Codex проверяет продолжение активной цели.' });
    } else if (method === 'error') {
      const detail = [...new Set([p.error?.message, p.error?.additionalDetails]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0))].join('\n') || 'Ошибка Codex';
      activity({ type: 'status', status: p.willRetry ? 'retrying' : 'error', message: detail });
      if (!p.willRetry) fail(new BackendError(detail, false));
    } else if (method === 'turn/completed') {
      lifecycleRevision++;
      if (typeof p.turn?.id === 'string') completedTurns.add(p.turn.id);
      for (const item of p.turn?.items ?? []) message(item, true);
      if (!p.turn?.id || p.turn.id === turnId) activeTurn = false;
      if (p.turn?.status === 'failed') { fail(new BackendError(p.turn.error?.message || 'Ход Codex завершился ошибкой.', false)); return; }
      if (p.turn?.status === 'interrupted') { fail(new DOMException('Работа Codex остановлена.', 'AbortError')); return; }
      if (req.goal && goalActivated) {
        // Get the authoritative goal after turn accounting, including budget exhaustion.
        const revision = goalRevision;
        void request('thread/goal/get', { threadId }).then((response) => {
          if (response.goal) { if (goalRevision === revision) updateGoal(response.goal); }
          else fail(new BackendError('Codex завершил ход без состояния Goal.', false));
        }).catch(fail);
      } else finish();
    } else if (method === 'model/rerouted') {
      // Do not silently accept a model change for an explicitly selected writing model.
      fail(new BackendError(`Codex изменил модель с ${p.fromModel} на ${p.toModel}. Запрос остановлен; выбранная модель в настройках сохранена.`, false));
    }
    // Raw reasoning, raw Responses items, shell output and unknown notifications are ignored.
  };
  let stopping: Promise<void> | undefined;
  const stop = (origin: 'user' | 'automatic') => stopping ??= (async () => {
    const requests: Promise<unknown>[] = [];
    if (threadId && req.goal && (!goal || goal.status === 'active')) requests.push(server.request('thread/goal/set', { threadId, status: 'paused', origin }));
    if (threadId && turnId && activeTurn) requests.push(server.request('turn/interrupt', { threadId, turnId }));
    if (requests.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // This bounds shutdown only, never model generation. A dead native process cannot
      // prevent the author's Stop button from closing the job.
      try { await Promise.race([Promise.allSettled(requests), new Promise<void>((done) => { timer = setTimeout(done, 1_000); })]); }
      finally { if (timer) clearTimeout(timer); }
    }
    server.stop();
  })();
  const abort = () => {
    fail(new DOMException('Работа Codex остановлена пользователем.', 'AbortError'));
    void stop('user');
  };
  req.signal?.addEventListener('abort', abort, { once: true });
  let probing = false;
  let idleSamples = 0;
  let idleRevision = -1;
  let rearmed = false;
  const probe = async () => {
    if (settled || !ready || !threadId || probing) return;
    probing = true;
    try {
      const revision = lifecycleRevision;
      const state = await request('thread/read', { threadId, includeTurns: false }, 10_000);
      if (settled) return;
      const status = state.thread?.status?.type;
      activity({ type: 'heartbeat', status: 'responsive', message: `Codex ответил на проверку состояния: ${status || 'неизвестно'}.` });
      if (status === 'systemError' || status === 'notLoaded') {
        fail(new BackendError(`Codex отвечает, но рабочий поток недоступен (${status}). Поток: ${threadId}.`, false));
        return;
      }
      // An active model turn can legitimately take a long time. Never restart it
      // because prose, summaries, or token counters have not changed.
      if (!req.goal || status !== 'idle' || revision !== lifecycleRevision) { idleSamples = 0; return; }
      const observedGoal = goalRevision;
      const current = await request('thread/goal/get', { threadId }, 10_000);
      if (settled || revision !== lifecycleRevision) { idleSamples = 0; return; }
      if (!current.goal) { fail(new BackendError(`Codex не вернул состояние Goal. Поток: ${threadId}.`, false)); return; }
      // A newer native notification wins over an older read response, especially
      // complete/blocked/budgetLimited arriving while this RPC is in flight.
      if (observedGoal === goalRevision) updateGoal(current.goal);
      if (settled) return;
      idleSamples = idleRevision === revision ? idleSamples + 1 : 1;
      idleRevision = revision;
      if (idleSamples < 2) return;
      // Two metadata reads with no intervening lifecycle event confirm that no
      // model turn is running, even if a turn/completed notification was lost.
      activeTurn = false;
      if (goal?.status !== 'active') { finish(); return; }
      if (rearmed) {
        const detail = `Codex Goal остаётся active, но новых ходов нет после одной попытки восстановления. Поток: ${threadId}; последний ход: ${turnId || 'не получен'}; использовано ${goal.tokensUsed} токенов Goal.`;
        activity({ type: 'status', status: 'stalled', message: detail });
        fail(new BackendError(detail + ' Полученный текст остаётся в консоли; рукопись не заменена.', false));
        return;
      }
      rearmed = true;
      idleSamples = 0;
      activity({ type: 'status', status: 'recovering', message: 'Codex подтверждает, что ходов нет, но Goal активен. Один раз повторно включаем нативное продолжение цели.' });
      const beforeRearm = goalRevision;
      const active = await request('thread/goal/set', { threadId, status: 'active', origin: 'automatic' }, 10_000);
      if (!settled && active.goal && beforeRearm === goalRevision) updateGoal(active.goal);
    } catch (error) {
      if (!settled) activity({ type: 'heartbeat', status: 'unresponsive', message: error instanceof Error ? error.message : String(error) });
      // A failed observation is not evidence that the model stopped. Keep the
      // same native work and let the next bounded probe check it again.
      idleSamples = 0;
    } finally { probing = false; }
  };
  const heartbeat = setInterval(() => {
    void probe();
  }, 5_000);
  heartbeat.unref();
  try {
    activity({ type: 'status', status: 'starting', message: 'Запускаем Codex. Ограничения в 15 минут нет.' });
    await request('initialize', { clientInfo: { name: 'quillgon', title: 'Quillgon', version: '0.1.0' },
      capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: ['item/reasoning/textDelta'] } });
    server.notify('initialized');
    if (server.chatgptGoal) {
      // Check the native account without reading, copying, or modifying credentials.
      // A saved API-key login must never be used by the subscription-only profile.
      const account = await request('account/read', { refreshToken: false });
      if (account.account?.type !== 'chatgpt') {
        throw new BackendError('Для Goal нужен вход Codex через ChatGPT. Выполните codex login и выберите вход через ChatGPT; запрос к модели не отправлен.', false);
      }
      activity({ type: 'status', status: 'transport', message: 'Goal: HTTPS / SSE через подписку ChatGPT. Допустимая пауза между событиями ответа — 60 минут; общего ограничения времени задачи нет.' });
    }
    // Goal persistence and model reasoning effort are separate controls.
    const effort = req.config.effort;
    if (req.goal) activity({ type: 'status', message: `Goal включён; уровень рассуждений ${effort || 'модели по умолчанию'} сохранён.` });
    const output = req.jsonSchema
      ? `Return a single JSON object matching this schema, with no prose outside the JSON: ${JSON.stringify(nativeSchema(req.jsonSchema) ?? req.jsonSchema)}`
      : 'Return only the complete requested prose as your final answer, with the requested questions marker when applicable.';
    const boundaries = [
      'Use only the supplied story context. Do not inspect files, run commands, browse, call apps, delegate agents, or use external tools.',
      output,
      req.goal ? 'A native thread Goal is enabled. Use its built-in get_goal and update_goal tools; native tool_search is allowed only if needed to discover those Goal tools. This does not authorize external tools, files, shell, apps, web access, agents, or sleep. The supplied story context and the prose you produce are the authoritative state for this literary task. Make progress by composing the requested text; checking Goal metadata is not progress. Check the whole final text against the supplied context, and use update_goal to mark complete only when the literary objective is fulfilled. After marking it complete, return the whole final artifact in the required format. Goal budget/status reports belong in commentary, never in the final prose or JSON. Automatic continuations obey the same output contract. Do not create additional goals.' : 'Do not use tools.',
    ].join('\n\n');
    const started = await request('thread/start', {
      ...(req.config.model ? { model: req.config.model } : {}), modelProvider: server.modelProvider, cwd,
      approvalPolicy: 'never', sandbox: 'read-only', ephemeral: !req.goal,
      baseInstructions: req.system, developerInstructions: boundaries,
      config: { ...(effort ? { model_reasoning_effort: effort } : {}), web_search: 'disabled',
        'sandbox_workspace_write.network_access': false, 'features.shell_tool': false, 'features.apps': false,
        'features.defer_goal_tools': false, 'features.sleep_tool': false, 'mcp_servers': {} },
    });
    threadId = started.thread?.id;
    if (!threadId) throw new Error('Codex app-server не вернул идентификатор потока.');
    if (server.chatgptGoal && started.modelProvider !== server.modelProvider) {
      throw new BackendError(`Codex применил провайдера «${started.modelProvider || 'не указан'}» вместо HTTPS-профиля Goal. Проверьте ограничения выбора провайдера в конфигурации Codex; запрос к модели не отправлен.`, false);
    }
    model = started.model || model;
    if (req.goal) {
      const paused = await request('thread/goal/set', { threadId, objective: req.goal.objective,
        status: 'paused', tokenBudget: req.goal.tokenBudget, origin: 'user' });
      if (paused.goal) updateGoal(paused.goal);
    }
    const turn = await request('turn/start', {
      threadId, input: [{ type: 'text', text: `Conversation:\n${JSON.stringify(req.messages)}`, text_elements: [] }],
      ...(effort ? { effort } : {}), summary: 'auto',
      ...(req.jsonSchema ? { outputSchema: nativeSchema(req.jsonSchema) } : {}),
    });
    turnId = turn.turn?.id ?? turnId;
    activeTurn = !completedTurns.has(turnId) && (turn.turn?.status === 'inProgress' || activeTurn);
    if (req.goal) {
      if (goal && goal.status !== 'paused' && goal.status !== 'active') {
        goalActivated = true;
        finish();
      } else {
        const revision = goalRevision;
        const active = await request('thread/goal/set', { threadId, status: 'active', origin: 'user' });
        goalActivated = true;
        if (active.goal && revision === goalRevision) updateGoal(active.goal);
        finish();
      }
    }
    req.signal?.throwIfAborted();
    ready = true;
    return await result;
  } catch (error) {
    if (req.signal?.aborted) throw new DOMException('Работа Codex остановлена пользователем.', 'AbortError');
    throw error;
  } finally {
    clearInterval(heartbeat);
    req.signal?.removeEventListener('abort', abort);
    // Persist the stopped lifecycle when possible before shutting down the local process.
    await stop(req.signal?.aborted ? 'user' : 'automatic');
  }
}
