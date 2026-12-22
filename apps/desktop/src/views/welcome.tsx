import { useEffect, useState } from 'react';
import { ArrowLeft, BookOpen, FolderOpen, Feather, ArrowRight, Clock } from 'lucide-react';
import { get, post } from '../lib/api';
import { useApp } from '../lib/app';
import { ago } from '../lib/util';
import { Badge, Button, Field, Segmented } from '../components/ui';
import { ThemeToggle } from '../components/shell';
import { ApiKeyCard } from '../components/api-key';

type Kind = 'novel' | 'life-story' | 'memoir' | 'screenplay';
const KINDS: { value: Kind; label: string; desc: string }[] = [
  { value: 'novel', label: 'Роман', desc: 'Планируйте, пишите и редактируйте художественную прозу' },
  { value: 'screenplay', label: 'Сценарий', desc: 'Создавайте фильм, сцена за сценой' },
  { value: 'life-story', label: 'История жизни', desc: 'История всей жизни на основе интервью' },
  { value: 'memoir', label: 'Мемуары', desc: 'Воспоминания об отдельном периоде жизни' },
];

export function Welcome() {
  const { project, refresh, toast, go, fail } = useApp();
  const [recent, setRecent] = useState<{ dir: string; title: string; opened: string; kind?: Kind }[]>([]);
  const [kind, setKind] = useState<Kind>('novel');
  const [subject, setSubject] = useState<'self' | 'other'>('self');
  const [subjectName, setSubjectName] = useState('');
  const [audience, setAudience] = useState<'family' | 'public'>('family');
  const [born, setBorn] = useState('');
  const [title, setTitle] = useState('');
  const [language, setLanguage] = useState<'ru-RU' | 'en'>('ru-RU');
  const [dir, setDir] = useState('');
  const film = kind === 'screenplay';
  const life = kind === 'life-story' || kind === 'memoir';
  const folder = film ? 'Screenplays' : life ? 'Books' : 'Novels';
  const [pages, setPages] = useState('100');
  const [premise, setPremise] = useState('');
  const [genre, setGenre] = useState('');
  const valid = !!title.trim() && (!film || (Number.isInteger(+pages) && +pages >= 1 && +pages <= 180));
  const [words, setWords] = useState(12000);
  const [lifeWords, setLifeWords] = useState(50000);
  const [provider, setProvider] = useState('openai');
  const [openPath, setOpenPath] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get('/health').then((h) => setRecent(h.recent ?? []), fail('Не удалось подключиться к серверу Quillgon'));
  }, []);

  const open = async (d: string) => {
    setBusy(true);
    try {
      await post('/open', { dir: d });
      await refresh();
      go('dashboard');
    } catch (e) {
      toast({ kind: 'error', message: 'Не удалось открыть папку', detail: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await post('/init', {
        title,
        language,
        dir: dir || `~/${folder}/${(title.replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-') || 'my-book')}`,
        target_words: life ? lifeWords : words,
        offline: provider === 'offline',
        codex: provider === 'codex',
        kind,
        ...(film ? { screenplay: { pages: +pages }, genre: genre.trim(), premise: premise.trim() } : {}),
        ...(life ? { subject, subject_name: subject === 'other' ? subjectName.trim() : '', audience, born: born.trim() } : {}),
      });
      // Load the new project before navigating so the previous project's
      // brief is never mounted against the new project on the server.
      await refresh();
      go(film ? 'dashboard' : life ? 'sessions' : 'build');
    } catch (e) {
      toast({ kind: 'error', message: film ? 'Не удалось создать сценарий' : 'Не удалось создать книгу', detail: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const sample = async () => {
    setBusy(true);
    try {
      await post('/open-sample');
      await refresh();
      go('dashboard');
    } catch (e) {
      toast({ kind: 'error', message: 'Не удалось открыть пример', detail: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const choose = async () => {
    const d = await window.quillgon?.chooseFolder?.().catch(fail('Не удалось выбрать папку'));
    if (d) open(d);
  };

  return (
    <div className="welcome">
      <div className="welcome-theme">
        {project && (
          <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={() => go('dashboard')}>
            Back to {project.book.title}
          </Button>
        )}
        <ThemeToggle />
      </div>
      <div className="welcome-inner">
        <div style={{ display: 'grid', placeItems: 'center', marginBottom: 20 }}>
          <span className="brand-mark" style={{ width: 52, height: 52, borderRadius: 14 }}>
            <Feather size={36} strokeWidth={1.4} />
          </span>
        </div>
        <h1>Quillgon</h1>
        <p className="tag">Напишите книгу или сценарий вместе с ИИ — от первой идеи до последней страницы.</p>
        <div className="welcome-grid">
          <div className="card">
            <h3>Создать проект</h3>
            <p className="muted" style={{ lineHeight: 1.55, marginBottom: 12 }}>{film ? 'Начните с идеи фильма или импортируйте сценарий Fountain после создания проекта.' : 'Для начала достаточно названия. Quillgon уточнит замысел и поможет спланировать историю.'}</p>
            <div className="stack">
              <Field label="Что вы пишете?">
                <div className="kinds" role="radiogroup" aria-label="Тип проекта">
                  {KINDS.map((k) => (
                    <button key={k.value} type="button" role="radio" aria-checked={kind === k.value} className="kind" onClick={() => setKind(k.value)}>
                      <span className="kind-name">{k.label}</span>
                      <span className="kind-desc">{k.desc}</span>
                    </button>
                  ))}
                </div>
              </Field>
              {life && (
                <>
                  <Field label="Чья это история?" hint={subject === 'other' ? 'Литературный помощник проведёт интервью и сохранит манеру речи рассказчика.' : 'Литературный помощник проведёт интервью с вами и сохранит вашу манеру речи.'}>
                    <Segmented value={subject} options={[{ value: 'self', label: 'Моя' }, { value: 'other', label: 'Другого человека' }]} onChange={setSubject} />
                  </Field>
                  {subject === 'other' && (
                    <Field label="Имя рассказчика">
                      <input className="input" value={subjectName} onChange={(e) => setSubjectName(e.target.value)} placeholder="Маргарита" />
                    </Field>
                  )}
                  <div className="grid-2">
                    <Field label="Для кого книга?">
                      <Segmented value={audience} options={[{ value: 'family', label: 'Для семьи' }, { value: 'public', label: 'Для публикации' }]} onChange={setAudience} />
                    </Field>
                    <Field label="Год рождения" hint="Необязательно; для расчёта возраста в хронологии.">
                      <input className="input" value={born} onChange={(e) => setBorn(e.target.value)} placeholder="1948" inputMode="numeric" />
                    </Field>
                  </div>
                </>
              )}
              <Field label="Название">
                <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Название произведения" autoFocus onKeyDown={(e) => e.key === 'Enter' && create()} />
              </Field>
              <Field label="Язык произведения">
                <Segmented value={language} options={[{ value: 'ru-RU', label: 'Русский' }, { value: 'en', label: 'English' }]} onChange={setLanguage} />
              </Field>
              {film ? (
                <>
                  <div className="grid-2">
                    <Field label="Страницы сценария" hint="От 1 до 180, без титульной страницы">
                      <input className="input" type="number" min="1" max="180" value={pages} onChange={(e) => setPages(e.target.value)} />
                    </Field>
                    <Field label="Жанр" hint="Необязательно">
                      <input className="input" value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="Например, судебная драма" />
                    </Field>
                  </div>
                  <Field label="Идея фильма" hint="Можно развить на рабочем столе сценариста.">
                    <textarea className="input" rows={3} value={premise} onChange={(e) => setPremise(e.target.value)} placeholder="Чего хотят герои и что им мешает?" />
                  </Field>
                </>
              ) : kind === 'novel' ? (
                <Field label="Какой объём планируется?" hint="Ориентир для планирования, не ограничение. Можно изменить позже.">
                  <select className="select" value={words} onChange={(e) => setWords(Number(e.target.value))}>
                    <option value={12000}>Повесть · около 50 страниц (12 000 слов)</option>
                    <option value={40000}>Короткий роман · около 160 страниц (40 000 слов)</option>
                    <option value={80000}>Роман · около 320 страниц (80 000 слов)</option>
                    <option value={110000}>Большой роман · около 440 страниц (110 000 слов)</option>
                  </select>
                </Field>
              ) : (
                <Field label="Какой объём планируется?" hint="Ориентир для планирования, не ограничение. Можно изменить позже.">
                  <select className="select" value={lifeWords} onChange={(e) => setLifeWords(Number(e.target.value))}>
                    <option value={25000}>Семейная книга · около 100 страниц (25 000 слов)</option>
                    <option value={50000}>Мемуары · около 200 страниц (50 000 слов)</option>
                    <option value={80000}>Автобиография · около 320 страниц (80 000 слов)</option>
                  </select>
                </Field>
              )}
              {provider === 'openai' && <ApiKeyCard provider="openai" compact />}
              <details className="advanced">
                <summary>Дополнительные параметры</summary>
                <div className="stack">
                  <Field label="Источник моделей ИИ" hint={provider === 'codex' ? 'Выполните codex login на этом компьютере. Действуют лимиты подписки.' : provider === 'offline' ? 'Без ИИ и расходов: используется демонстрационный текст.' : 'Оплата OpenAI по фактическому использованию.'}>
                    <select className="select" value={provider} onChange={(e) => setProvider(e.target.value)}>
                      <option value="openai">OpenAI, собственный API-ключ</option>
                      <option value="codex">Подписка ChatGPT через Codex</option>
                      <option value="offline">Демонстрационный режим (без ИИ)</option>
                    </select>
                  </Field>
                  <Field label="Папка сохранения" hint={`Оставьте пустым для сохранения в ${folder} в домашней папке.`}>
                    <input className="input" value={dir} onChange={(e) => setDir(e.target.value)} placeholder={`~/${folder}/${(title.replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-') || 'my-book')}`} />
                  </Field>
                </div>
              </details>
              <Button variant="primary" size="lg" disabled={!valid || busy} onClick={create} icon={<Feather />}>
                {film ? 'Создать сценарий' : 'Создать книгу'}
              </Button>
            </div>
          </div>
          <div className="stack">
            <div className="card">
              <h3>Открыть проект</h3>
              {recent.length > 0 && (
                <div className="list" style={{ marginBottom: 12 }}>
                  {recent.slice(0, 5).map((r) => (
                    <button key={r.dir} className="list-item" onClick={() => open(r.dir)} disabled={busy}>
                      <Clock size={15} className="faint" />
                      <span className="grow">
                        <div className="primary-text serif">{r.title}</div>
                        <div className="secondary-text">{r.dir}</div>
                      </span>
                      {r.kind && r.kind !== 'novel' && <Badge kind="accent">{r.kind === 'screenplay' ? 'Screenplay' : r.kind === 'memoir' ? 'Memoir' : 'История жизни'}</Badge>}
                      <span className="end faint">{ago(r.opened)}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="row">
                <input className="input grow" value={openPath} onChange={(e) => setOpenPath(e.target.value)} placeholder="Папка проекта" aria-label="Папка книги" onKeyDown={(e) => e.key === 'Enter' && openPath && open(openPath)} />
                {window.quillgon?.chooseFolder ? (
                  <Button icon={<FolderOpen />} onClick={choose}>
                    Обзор
                  </Button>
                ) : (
                  <Button icon={<ArrowRight />} disabled={!openPath} onClick={() => open(openPath)}>
                    Открыто
                  </Button>
                )}
              </div>
            </div>
            <div className="card">
              <h3>Посмотреть пример</h3>
              <p className="muted" style={{ lineHeight: 1.55, marginBottom: 12 }}>
                <span className="serif" style={{ color: 'var(--text)' }}>Книга хранителя приливов</span> is a short Cornish mystery, already written. A safe place to try things: change a detail and see what else in the story it affects.
              </p>
              <Button onClick={sample} disabled={busy} icon={<BookOpen />}>
                Открыть пример повести
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
