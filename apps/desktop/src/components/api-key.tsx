import { useEffect, useState } from 'react';
import { Check, KeyRound } from 'lucide-react';
import { del, get, put } from '../lib/api';
import { errorMessage, useApp } from '../lib/app';
import { Badge, Button } from './ui';

type Provider = 'openai' | 'anthropic';
interface KeyStatus {
  provider: Provider;
  label: string;
  variable: string;
  source: 'app' | 'environment' | null;
  hint: string | null;
}

const WHERE: Record<Provider, { url: string; host: string }> = {
  openai: { url: 'https://platform.openai.com/api-keys', host: 'platform.openai.com/api-keys' },
  anthropic: { url: 'https://console.anthropic.com/settings/keys', host: 'console.anthropic.com' },
};

/**
 * The one place to enter an API key. The key is checked with the provider before it is
 * saved, kept on this computer only (never in a book), and used at once: no restart.
 */
export function ApiKeyCard({ provider = 'openai', compact = false }: { provider?: Provider; compact?: boolean }) {
  const { toast } = useApp();
  const [status, setStatus] = useState<KeyStatus | null>(null);
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = (all: KeyStatus[]) => setStatus(all.find((s) => s.provider === provider) ?? null);
  useEffect(() => {
    get<KeyStatus[]>('/keys').then(pick, () => undefined);
  }, [provider]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      pick(await put<KeyStatus[]>(`/keys/${provider}`, { key: value }));
      setValue('');
      setEditing(false);
      toast({ kind: 'success', message: `${status?.label ?? 'API'}: ключ сохранён`, detail: 'Quillgon сразу начнёт использовать ключ. Проверка ключа не определяет доступный баланс.' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      pick(await del<KeyStatus[]>(`/keys/${provider}`));
      toast({ kind: 'success', message: 'Ключ удалён с компьютера' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const label = status?.label ?? (provider === 'openai' ? 'OpenAI' : 'Anthropic');
  const has = !!status?.source;
  const showInput = !has || editing;

  return (
    <div className={compact ? 'stack' : 'card stack'}>
      <div className="row">
        {!compact && <h3 className="grow">{label} — API-ключ</h3>}
        {compact && <strong className="grow">{label} — API-ключ</strong>}
        {has ? (
          <Badge kind="success" icon={<Check />}>
            {status!.source === 'app' ? 'Сохранено' : 'Настроено'} · последние символы: {status!.hint}
          </Badge>
        ) : (
          <Badge kind="warning">Не настроено</Badge>
        )}
      </div>
      {has && !editing && (
        <div className="row">
          <span className="muted grow">
            {status!.source === 'app' ? 'Сохранено на этом компьютере и используется для всех книг.' : `Используется ключ, настроенный вне Quillgon на этом компьютере (${status!.variable}).`}
          </span>
          <Button size="sm" onClick={() => setEditing(true)} disabled={busy}>
            Заменить
          </Button>
          {status!.source === 'app' && (
            <Button size="sm" variant="ghost" onClick={remove} disabled={busy}>
              Удалить
            </Button>
          )}
        </div>
      )}
      {has && !editing && !compact && provider === 'openai' && (
        <p className="muted" style={{ margin: 0 }}>
          Проверьте для этой организации API{' '}
          <a href="https://platform.openai.com/settings/organization/analytics/spend" target="_blank" rel="noreferrer">расход по ключу</a>{' '}
          и <a href="https://platform.openai.com/settings/organization/billing/credit-grants" target="_blank" rel="noreferrer">начисленные кредиты</a>.
          Quillgon оценивает расходы до учёта кредитов.
        </p>
      )}
      {showInput && (
        <>
          <div className="row">
            <input
              className="input mono grow"
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label={`${label} — API-ключ`}
              placeholder={provider === 'openai' ? 'sk-…' : 'sk-ant-…'}
              value={value}
              onChange={(e) => (setValue(e.target.value), setError(null))}
              onKeyDown={(e) => e.key === 'Enter' && value.trim() && !busy && void save()}
            />
            <Button variant="primary" icon={<KeyRound />} onClick={save} disabled={!value.trim() || busy}>
              {busy ? 'Проверка…' : 'Сохранить ключ'}
            </Button>
            {editing && (
              <Button variant="ghost" onClick={() => (setEditing(false), setValue(''), setError(null))} disabled={busy}>
                Отмена
              </Button>
            )}
          </div>
          {provider === 'openai' && !!value && (
            <p className="muted" aria-live="polite" style={{ margin: 0 }}>
              {value.replace(/\s/g, '').length} символов введено. Вставьте полный ключ, включая префикс.
            </p>
          )}
          {error && (
            <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>
              {error}
            </p>
          )}
          <p className="muted" style={{ margin: 0 }}>
            API-ключ позволяет Quillgon использовать ИИ {label} от имени вашего аккаунта. Создайте ключ на{' '}
            <a href={WHERE[provider].url} target="_blank" rel="noreferrer">
              {WHERE[provider].host}
            </a>{' '}
            и вставьте сюда. Quillgon проверит ключ у {label} и сохранит его на компьютере, вне папки книги. {provider === 'openai' ? <>
              OpenAI списывает средства с организации API, которой принадлежит ключ. Пользователи ChatGPT с соответствующим правом могут{' '}
              <a href="https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions" target="_blank" rel="noreferrer">
                получить кредиты API
              </a>{' '}в ChatGPT Settings → Billing. Проверьте организацию перед привязкой.
            </> : 'Anthropic оплачивается за использование API отдельно от подписки Claude.'}
          </p>
        </>
      )}
    </div>
  );
}
