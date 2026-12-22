import { useEffect, useState } from 'react';
import { Check, RotateCcw, ScrollText } from 'lucide-react';
import { get, put } from '../lib/api';
import { useApp } from '../lib/app';
import { Button, Field } from '../components/ui';
import { useUnsavedChanges } from '../lib/unsaved';
import { useConfirm } from '../components/confirm';

interface NarratorFile {
  dir: string;
  branch: string;
  text: string | null;
  enabled: boolean;
  maxChars: number;
}

export function NarratorSettings() {
  const { project, toast, markSaved, refresh } = useApp();
  const confirm = useConfirm();
  const [saved, setSaved] = useState<NarratorFile | null>(null);
  const [text, setText] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = saved !== null && (text !== (saved.text ?? '') || enabled !== saved.enabled);
  useUnsavedChanges(dirty || busy, 'профиль рассказчика');

  const apply = (value: NarratorFile) => {
    setSaved(value);
    setText(value.text ?? '');
    setEnabled(value.enabled);
    setError('');
  };
  useEffect(() => {
    let cancelled = false;
    get<NarratorFile>('/narrator').then((value) => {
      if (!cancelled) apply(value);
    }).catch((e: Error) => {
      if (!cancelled) setError(e.message);
    });
    return () => { cancelled = true; };
  }, []);

  const reload = async () => {
    if (dirty && !await confirm({ title: 'Отменить несохранённые правки?', message: 'Текст будет перечитан с диска.', confirmLabel: 'Перечитать' })) return;
    setBusy(true);
    try { apply(await get<NarratorFile>('/narrator')); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!saved) return;
    setBusy(true);
    try {
      apply(await put<NarratorFile>('/narrator', {
        dir: saved.dir, branch: saved.branch, text, enabled,
        expectedText: saved.text, expectedEnabled: saved.enabled,
      }));
      markSaved();
      toast({ kind: 'success', message: 'Профиль рассказчика сохранён' });
      void refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <div className="card stack lg">
    <div className="card-head"><ScrollText size={18} /><h3>Профиль рассказчика — narrator.md</h3></div>
    <p className="muted">Определите голос рассказчика, его знания, отношение к героям, авторскую дистанцию и переходы между точками зрения. Это Markdown-файл в корне книги, а не промпт отдельного агента. При подключении он учитывается литературными агентами при следующих запросах.</p>
    <p className="mono muted">{project?.dir}/narrator.md</p>
    {error && <p role="alert" className="muted">{error}</p>}
    {saved ? <>
      {saved.text === null && <p className="muted">Файл ещё не создан. Сохранение создаст его в папке романа.</p>}
      <label className="row">
        <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => setEnabled(e.target.checked)} />
        Использовать профиль в инструкциях литературных агентов
      </label>
      <Field label="Текст профиля" hint={text.length + ' / ' + saved.maxChars + ' символов. Сохранение не переписывает уже написанные сцены.'}>
        <textarea className="textarea prompt-editor" aria-label="Текст narrator.md" rows={20} maxLength={saved.maxChars} value={text} disabled={busy}
          onChange={(e) => setText(e.target.value)} placeholder="# Рассказчик\n\nОпишите свою авторскую перспективу…" />
      </Field>
      <div className="btn-row">
        <Button variant="primary" icon={<Check />} onClick={save} disabled={busy || text.length > saved.maxChars || (!dirty && saved.text !== null)}>Сохранить narrator.md</Button>
        <Button icon={<RotateCcw />} onClick={reload} disabled={busy}>Перечитать с диска</Button>
      </div>
    </> : <div><Button icon={<RotateCcw />} onClick={reload} disabled={busy}>Загрузить профиль</Button></div>}
  </div>;
}
