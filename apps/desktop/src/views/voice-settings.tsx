import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Cloud, HardDrive, Mic } from 'lucide-react';
import { put } from '../lib/api';
import { useApp } from '../lib/app';
import type { Book } from '../lib/types';
import { Badge, Button, Field, ListEditor, Segmented } from '../components/ui';
import { fieldTarget, MicButton, useDictation, type DictateResponse } from '../components/dictate';

type Voice = Book['voice'];

const LEVELS: { value: Voice['cleanup']; label: string; hint: string }[] = [
  { value: 'verbatim', label: 'Дословно', hint: 'Точно ваши слова, с исправлением пробелов и регистра.' },
  { value: 'light', label: 'Лёгкая', hint: 'Удаляются слова-паразиты, запинки и оговорки. Остальные слова сохраняются.' },
  { value: 'polished', label: 'Литературная', hint: 'Также улучшается структура предложений. Новые факты и имена не добавляются.' },
];

/** Settings → Voice: which recogniser hears you, how much it tidies, and the words it must spell right. */
export function VoiceSettings() {
  const { project: p, toast, refresh, markSaved } = useApp();
  const saved = p!.book.voice;
  const [v, setV] = useState<Voice>(saved);
  const savedKey = JSON.stringify(saved);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setV(saved), [savedKey]);
  const status = p!.dictation;
  const people = useMemo(() => p!.characters.flatMap((c) => [c.bio.name, ...c.bio.aliases]).length + p!.locations.length, [p]);
  const save = async () => {
    try {
      await put('/book', { book: { voice: v } });
      markSaved();
      toast({ kind: 'success', message: 'Настройки диктовки сохранены' });
      refresh();
    } catch (e) {
      toast({ kind: 'error', message: 'Не сохранено', detail: (e as Error).message });
    }
  };
  return (
    <div className="stack lg">
      <div className="card stack">
        <div className="card-head">
          <Mic size={16} />
          <h3 className="grow">Ввод голосом</h3>
          {status.ready ? <Badge kind="success">Готово</Badge> : <Badge kind="warning">Не настроено</Badge>}
        </div>
        {status.ready ? (
          <p className="row">
            {status.local ? <HardDrive size={15} /> : <Cloud size={15} />}
            <span>
              {status.provider === 'offline'
                ? 'Practice mode: recordings are not really turned into text. Choose a service below to dictate for real.'
                : status.local
                  ? `Runs on this computer (${status.model}). Your voice never leaves it.`
                  : `Uses OpenAI (${status.model}). Your recordings are sent to OpenAI to be turned into text.`}
            </span>
          </p>
        ) : (
          <p className="muted">{status.reason}</p>
        )}
        <div className="grid-3">
          <Field label="Распознавание речи через">
            <select className="select" value={v.provider} onChange={(e) => setV({ ...v, provider: e.target.value as Voice['provider'] })}>
              <option value="auto">Автоматически (сначала локально)</option>
              <option value="local">На компьютере (whisper.cpp)</option>
              <option value="openai">OpenAI</option>
              <option value="offline">Демонстрационный режим (без ИИ)</option>
            </select>
          </Field>
          <Field label="Модель (расширенные)" hint="Оставьте пустым, если не нужна другая модель.">
            <input className="input" value={v.model} placeholder="gpt-4o-mini-transcribe" onChange={(e) => setV({ ...v, model: e.target.value })} />
          </Field>
          <Field label="Язык" hint="Двухбуквенный код, например ru. Пустое поле — автоопределение.">
            <input className="input" value={v.language} maxLength={5} onChange={(e) => setV({ ...v, language: e.target.value.trim() })} />
          </Field>
        </div>
        <details className="muted">
          <summary>Расширенные: локальный запуск whisper.cpp</summary>
          <p>
            Build <span className="mono">whisper-cli</span> с github.com/ggml-org/whisper.cpp и скачайте модель, например <span className="mono">ggml-large-v3-turbo-q5_0.bin</span>. Затем запустите Quillgon с{' '}
            <span className="mono">QUILLGON_WHISPER_CMD=/path/to/whisper-cli</span> and <span className="mono">QUILLGON_WHISPER_MODEL=/path/to/model.bin</span> set. Automatic then uses it before any online service.
          </p>
        </details>
      </div>

      <div className="card stack">
        <div className="card-head">
          <h3 className="grow">Обработка текста</h3>
        </div>
        <Segmented value={v.cleanup} options={LEVELS.map((l) => ({ value: l.value, label: l.label }))} onChange={(cleanup) => setV({ ...v, cleanup })} />
        <p className="muted">{LEVELS.find((l) => l.value === v.cleanup)?.hint} If a tidy-up ever adds a name you did not say, or rewrites too much, your words go in as said instead and you are told why.</p>
      </div>

      <div className="card stack">
        <div className="card-head">
          <h3 className="grow">Словарь произношения</h3>
          <span className="faint">plus {people} names from your book</span>
        </div>
        <p className="muted">Имена героев и названия мест уже в списке. Добавьте фамилии, прозвища и слова, которые трудно распознать.</p>
        <ListEditor items={v.dictionary} onChange={(dictionary) => setV({ ...v, dictionary: dictionary.map((d) => d.trim()).filter((d, i, a) => d || i === a.length - 1) })} placeholder="Добавить слово" numbered={false} />
      </div>

      <div>
        <Button variant="primary" icon={<Check />} onClick={save}>
          Сохранить
        </Button>
      </div>

      <TryIt />
    </div>
  );
}

function TryIt() {
  const [text, setText] = useState('');
  const [last, setLast] = useState<DictateResponse | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const dictation = useDictation({ target: useMemo(() => fieldTarget(() => ref.current, () => textRef.current, setText), []), onText: setLast });
  return (
    <div className="card stack">
      <div className="card-head">
        <h3 className="grow">Попробовать</h3>
        <MicButton dictation={dictation} />
      </div>
      <textarea ref={ref} className="textarea" rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label="Проверка диктовки" placeholder="Нажмите «Диктовать», произнесите предложение с именем и остановите запись." />
      {last && (
        <p className="muted">
          Heard: “{last.raw}” · {last.seconds.toFixed(1)} s · {LEVELS.find((l) => l.value === last.level)?.label ?? last.level}
          {last.flags.length ? ` · not tidied: ${last.flags.join('; ')}` : ''}
        </p>
      )}
    </div>
  );
}
