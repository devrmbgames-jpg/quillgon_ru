import { useId, useState } from 'react';
import { Check, Pencil } from 'lucide-react';
import { put } from '../lib/api';
import { useApp } from '../lib/app';
import { useUnsavedChanges } from '../lib/unsaved';
import type { Chapter } from '../lib/types';
import { useConfirm } from './confirm';
import { Button, Dialog, Field } from './ui';

type ChapterHeading = Pick<Chapter, 'id' | 'title' | 'summary'>;

/** Available both in the manuscript outline and after the chapter has been planned. */
export function ChapterEditButton({ chapter, disabled, onSaved }: { chapter: ChapterHeading; disabled?: boolean; onSaved?: () => void }) {
  const [editing, setEditing] = useState<ChapterHeading | null>(null);
  return (
    <>
      <Button size="sm" variant="ghost" icon={<Pencil />} disabled={disabled}
        onClick={() => setEditing({ id: chapter.id, title: chapter.title, summary: chapter.summary })}
        aria-label={`Редактировать описание главы «${chapter.title || chapter.id}»`}>
        Описание главы
      </Button>
      {editing && <ChapterEditDialog chapter={editing} onClose={() => setEditing(null)} onSaved={onSaved} />}
    </>
  );
}

function ChapterEditDialog({ chapter, onClose, onSaved }: { chapter: ChapterHeading; onClose: () => void; onSaved?: () => void }) {
  const { refresh, markSaved, toast } = useApp();
  const confirm = useConfirm();
  const formId = useId();
  const [title, setTitle] = useState(chapter.title);
  const [summary, setSummary] = useState(chapter.summary);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = title !== chapter.title || summary !== chapter.summary;
  useUnsavedChanges(dirty || saving, 'название и описание главы');

  const close = async () => {
    if (saving) return;
    if (dirty && !await confirm({
      title: 'Отклонить правки главы?',
      message: 'Изменения названия и описания ещё не сохранены.',
      confirmLabel: 'Отклонить правки',
      cancelLabel: 'Продолжить редактирование',
      danger: true,
    })) return;
    onClose();
  };

  const save = async () => {
    if (saving) return;
    if (!title.trim()) { setError('Укажите название главы.'); return; }
    setSaving(true);
    setError(null);
    try {
      await put(`/chapters/${encodeURIComponent(chapter.id)}`, {
        title: title.trim(), summary,
        expected: { title: chapter.title, summary: chapter.summary },
      });
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
      return;
    }
    markSaved();
    onClose();
    toast({ kind: 'success', message: 'Описание главы сохранено' });
    try { await refresh(); onSaved?.(); }
    catch (e) { toast({ kind: 'error', message: 'Глава сохранена, но список не обновился', detail: (e as Error).message }); }
  };

  return (
    <Dialog title="Редактировать главу" onClose={() => void close()} wide footer={
      <>
        <Button variant="ghost" disabled={saving} onClick={() => void close()}>Отмена</Button>
        <Button variant="primary" icon={<Check />} type="submit" form={formId} disabled={saving || !dirty || !title.trim()}>
          {saving ? 'Сохранение…' : 'Сохранить главу'}
        </Button>
      </>
    }>
      <form id={formId} className="stack lg" onSubmit={e => { e.preventDefault(); void save(); }}>
        <Field label="Название главы">
          <input className="input" value={title} disabled={saving} onChange={e => { setTitle(e.target.value); setError(null); }} />
        </Field>
        <Field label="Описание главы" hint="Опишите задачу главы, события и то, к чему она приводит. Это описание учитывается при дальнейшем планировании и написании.">
          <textarea className="textarea" rows={8} value={summary} disabled={saving} onChange={e => { setSummary(e.target.value); setError(null); }} />
        </Field>
        {error && <div className="banner danger" role="alert">{error}</div>}
      </form>
    </Dialog>
  );
}
