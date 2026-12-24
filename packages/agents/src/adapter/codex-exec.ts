import { Codex, type AgentMessageItem, type ThreadItem, type Usage } from '@openai/codex-sdk';
import { nativeSchema } from './schema.js';
import { BackendError, type BackendActivity, type RawRequest, type RawResponse } from './types.js';
import { CHATGPT_HTTPS_PROFILE_OVERRIDE, CHATGPT_HTTPS_STATUS, CHATGPT_SUBSCRIPTION_CONFIG } from './codex-transport.js';

// Some CLI versions omit this counter despite the SDK's current required type.
type ReportedUsage = Omit<Usage, 'reasoning_output_tokens'> & { reasoning_output_tokens?: number };

/** Ordinary Codex requests retain the SDK exec path and prompt used before Goal.
 * Streaming adds observation and author cancellation without a new model deadline. */
export async function runCodexExec(req: RawRequest, workingDirectory: string, env: Record<string, string>): Promise<RawResponse> {
  req.signal?.throwIfAborted();
  const codex = new Codex({
    ...(process.env.QUILLGON_CODEX_PATH ? { codexPathOverride: process.env.QUILLGON_CODEX_PATH } : {}),
    env,
    config: { ...CHATGPT_SUBSCRIPTION_CONFIG, features: { shell_tool: false, apps: false } },
    configOverrides: [CHATGPT_HTTPS_PROFILE_OVERRIDE, 'mcp_servers={}'],
  });
  const thread = codex.startThread({
    ...(req.config.model ? { model: req.config.model } : {}),
    modelReasoningEffort: req.config.effort,
    workingDirectory,
    skipGitRepoCheck: true,
    sandboxMode: 'read-only',
    approvalPolicy: 'never',
    networkAccessEnabled: false,
    webSearchMode: 'disabled',
  });
  let threadId: string | undefined;
  const activity = (event: BackendActivity) => req.onActivity?.({ ...event, ...(threadId ? { threadId } : {}) });
  activity({ type: 'status', status: 'starting', message: 'Запускаем обычный режим Codex. Ограничения в 15 минут нет.' });
  activity({ type: 'status', status: 'transport', message: `Обычный режим Codex: ${CHATGPT_HTTPS_STATUS}` });
  const stream = await thread.runStreamed(
    `${req.system}\n\nUse only the supplied story context. ${req.jsonSchema ? 'Return the requested JSON' : 'Return only the requested text'}; do not use tools or inspect files.\n\nConversation:\n${JSON.stringify(req.messages)}`,
    { ...(req.jsonSchema ? { outputSchema: nativeSchema(req.jsonSchema) } : {}), ...(req.signal ? { signal: req.signal } : {}) },
  );
  const messages = new Map<string, AgentMessageItem>();
  const summaries = new Map<string, string>();
  let previewItem = '';
  let previewText = '';
  let finalText = '';
  let completed = false;
  let lastError = '';
  let usage: ReportedUsage | undefined;

  const message = (item: AgentMessageItem, complete: boolean) => {
    const previous = messages.get(item.id);
    messages.set(item.id, item);
    if (item.phase === 'commentary') {
      if (item.text && (previous?.text !== item.text || previous.phase !== item.phase)) {
        activity({ type: 'status', status: 'commentary', itemId: item.id, message: item.text });
      }
      return;
    }
    if (complete && item.text.trim()) finalText = item.text;
    if (!item.text || (previous?.text === item.text && previous.phase === item.phase)) return;
    activity({ type: 'text', itemId: item.id, text: item.text, append: false, status: item.phase });
    if (!req.jsonSchema && req.onText) {
      if (previewItem !== item.id || !item.text.startsWith(previewText)) {
        if (previewItem) req.onTextReset?.();
        previewItem = item.id;
        previewText = '';
      }
      const delta = item.text.slice(previewText.length);
      previewText = item.text;
      if (delta) req.onText(delta);
    }
  };
  const item = (value: ThreadItem, complete: boolean) => {
    if (value.type === 'agent_message') message(value, complete);
    else if (value.type === 'reasoning') {
      // SDK 0.179 declares ReasoningItem.text as the public reasoning summary.
      // Unknown/raw event payloads, tool inputs and tool outputs are not exposed.
      if (value.text && summaries.get(value.id) !== value.text) {
        summaries.set(value.id, value.text);
        activity({ type: 'summary', itemId: value.id, text: value.text, append: false });
      }
    } else if (value.type === 'error') {
      activity({ type: 'status', status: value.severity === 'warning' ? 'warning' : 'error', itemId: value.id, message: value.message });
      if (value.severity !== 'warning') lastError = value.message;
    } else if (value.type === 'todo_list') {
      activity({ type: 'status', status: 'planning', itemId: value.id, message: 'Codex обновил план работы.' });
    } else if (['command_execution', 'file_change', 'mcp_tool_call', 'tool_call', 'collab_tool_call', 'function_call_output', 'web_search'].includes(value.type)) {
      activity({ type: 'status', status: complete ? 'tool_completed' : 'tool_running', itemId: value.id, message: `Codex: ${value.type}${'tool' in value ? ` (${value.tool})` : ''}.` });
    }
  };

  for await (const event of stream.events) {
    req.signal?.throwIfAborted();
    if (event.type === 'thread.started') {
      threadId = event.thread_id;
      activity({ type: 'status', status: 'ready', message: 'Сессия Codex открыта.' });
    } else if (event.type === 'turn.started') {
      finalText = '';
      completed = false;
      activity({ type: 'status', status: 'running', message: 'Codex начал обработку запроса.' });
    } else if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
      item(event.item, event.type === 'item.completed');
    } else if (event.type === 'turn.completed') {
      completed = true;
      const next = event.usage;
      const reasoning = typeof next.reasoning_output_tokens === 'number' && Number.isFinite(next.reasoning_output_tokens)
        && (!usage || usage.reasoning_output_tokens !== undefined)
        ? (usage?.reasoning_output_tokens ?? 0) + next.reasoning_output_tokens : undefined;
      usage = {
        input_tokens: (usage?.input_tokens ?? 0) + (next.input_tokens ?? 0),
        cached_input_tokens: (usage?.cached_input_tokens ?? 0) + (next.cached_input_tokens ?? 0),
        cache_write_input_tokens: (usage?.cache_write_input_tokens ?? 0) + (next.cache_write_input_tokens ?? 0),
        output_tokens: (usage?.output_tokens ?? 0) + (next.output_tokens ?? 0),
        ...(reasoning !== undefined ? { reasoning_output_tokens: reasoning } : {}),
      };
      activity({ type: 'usage', inputTokens: usage.input_tokens, cachedInputTokens: usage.cached_input_tokens, outputTokens: usage.output_tokens,
        ...(usage.reasoning_output_tokens !== undefined ? { reasoningOutputTokens: usage.reasoning_output_tokens } : {}) });
      activity({ type: 'status', status: 'turn_completed', message: 'Codex завершил ход.' });
    } else if (event.type === 'turn.failed') {
      activity({ type: 'status', status: 'failed', message: event.error.message });
      throw new Error(event.error.message);
    } else if (event.type === 'error') {
      // Match SDK.run: a stream diagnostic may precede native reconnection and
      // a later successful turn. turn.failed or process exit decides failure.
      lastError = event.message;
      activity({ type: 'status', status: /reconnect/i.test(event.message) ? 'retrying' : 'error', message: event.message });
    }
  }
  req.signal?.throwIfAborted();
  if (!completed) throw new BackendError(lastError || 'Поток Codex завершился до окончания ответа.', false);
  if (!finalText.trim()) throw new BackendError('Codex завершил работу без текста результата.', false);
  return {
    text: finalText,
    inputTokens: Math.max(0, (usage?.input_tokens ?? 0) - (usage?.cached_input_tokens ?? 0)),
    cacheReadTokens: usage?.cached_input_tokens ?? 0,
    ...(usage?.cache_write_input_tokens ? { cacheWriteTokens: usage.cache_write_input_tokens } : {}),
    outputTokens: usage?.output_tokens ?? 0,
    ...(usage?.reasoning_output_tokens !== undefined ? { reasoningOutputTokens: usage.reasoning_output_tokens } : {}),
    model: req.config.model || 'codex-account-default',
  };
}
