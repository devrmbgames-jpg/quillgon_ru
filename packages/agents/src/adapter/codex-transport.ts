/** Shared transport for every Codex subscription request, including ordinary
 * SDK exec and native Goal. Codex 0.179 reserves the built-in provider IDs;
 * a named profile selects HTTP/SSE without changing login or billing.
 *
 * The SDK forwards configOverrides verbatim as --config arguments. Keep the
 * provider as one TOML table, exactly as the app-server CLI receives it, rather
 * than letting SDK config serialization split it into individual overrides. */
export const CHATGPT_HTTPS_PROVIDER = 'quillgon_chatgpt_https';

export const CHATGPT_SUBSCRIPTION_CONFIG = {
  forced_login_method: 'chatgpt',
  model_provider: CHATGPT_HTTPS_PROVIDER,
} as const;

// This is an inactivity deadline between stream events, never a task deadline.
// No env_key, external auth command, bearer token or API endpoint is supplied.
export const CHATGPT_HTTPS_PROFILE_OVERRIDE = `model_providers.${CHATGPT_HTTPS_PROVIDER}={ name="OpenAI", base_url="https://chatgpt.com/backend-api/codex", wire_api="responses", requires_openai_auth=true, supports_websockets=false, stream_idle_timeout_ms=3600000, stream_max_retries=2 }`;

export const CHATGPT_HTTPS_STATUS = 'HTTPS / SSE через подписку ChatGPT. Допустимая пауза между событиями ответа — 60 минут; общего ограничения времени задачи нет.';
