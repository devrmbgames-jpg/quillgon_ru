import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Backend, RawRequest, RawResponse } from './types.js';
import { BackendError } from './types.js';
import { runCodexAppServer } from './codex-app-server.js';
import { runCodexExec } from './codex-exec.js';

/**
 * What the Codex child process may see: enough to find its home, its saved ChatGPT login,
 * temp space, locale and the network (proxies, CA certificates). Nothing else: no API keys,
 * no cloud or GitHub credentials, whatever else is in the environment that launched Quillgon.
 */
const CODEX_ENV = /^(PATH|PATHEXT|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|USER|USERNAME|LOGNAME|SHELL|LANG|LANGUAGE|TERM|TZ|LC_[A-Z]+|XDG_[A-Z_]+|CODEX_HOME|(HTTPS?|ALL|NO)_PROXY|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS)$/i;

export function codexEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && CODEX_ENV.test(entry[0])));
}

/** Runs locally with the user's saved ChatGPT login, never with Quillgon's API key. */
export class CodexBackend implements Backend {
  readonly provider = 'codex';

  async call(req: RawRequest): Promise<RawResponse> {
    const workingDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'quillgon-codex-'));
    try {
      return await (req.goal ? runCodexAppServer : runCodexExec)(req, workingDirectory, codexEnv());
    } catch (error) {
      if (req.signal?.aborted || (error as Error).name === 'AbortError') throw error;
      if (error instanceof BackendError) throw error;
      const message = (error as Error).message;
      if (req.goal && /goals? feature|unknown (variant|method).*goal|method.*not found|does not support goals/i.test(message)) {
        throw new BackendError(`Установленный Codex не поддерживает Goal. Обновите зависимости проекта или внешний CLI из QUILLGON_CODEX_PATH. Обычный режим доступен в настройках написания. ${message}`, false);
      }
      if (/model_not_in_accessible_catalog|model_not_found/i.test(message)) {
        const runtime = process.env.QUILLGON_CODEX_PATH
          ? `Проверьте версию внешнего CLI (QUILLGON_CODEX_PATH: ${process.env.QUILLGON_CODEX_PATH}).`
          : 'Проверьте установленные зависимости Codex SDK (pnpm install --frozen-lockfile).';
        throw new BackendError(
          `Codex отклонил модель «${req.config.model || 'по умолчанию'}». Это может быть связано с версией CLI, каталогом моделей или выбранным аккаунтом/рабочим пространством. Для GPT-6.3 Astra требуется CLI 0.177.1 или новее. ${runtime} Модель и способ оплаты не изменены. Исходная ошибка: ${message}`,
          false,
        );
      }
      const auth = /log ?in|auth|unauthori[sz]ed|401|403|token|credential/i.test(message);
      throw new BackendError(
        `Codex subscription: ${message}.${auth ? ' Run codex login and sign in with ChatGPT on this computer.' : ''} Your plan's model access and usage limits apply; Quillgon will not fall back to API billing.`,
        false,
      );
    } finally {
      // Windows may keep a handle to the working directory briefly after Codex exits.
      // Cleanup must never discard a successful response or hide the original model error.
      try {
        await fs.rm(workingDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (error) {
        console.warn('[Quillgon] Не удалось удалить временную папку Codex:', workingDirectory, error);
      }
    }
  }
}
