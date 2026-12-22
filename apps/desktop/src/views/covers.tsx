import { useEffect, useState } from 'react';
import { BookOpen, Download, Sparkles } from 'lucide-react';
import { coverImageUrl, get } from '../lib/api';
import { useApp } from '../lib/app';
import { Button } from '../components/ui';

interface Cover {
  id: string; title: string; created: string; model: string; prompt: string;
  options: { author: string; direction: string; style: string; typography: boolean };
}
interface Library { ready: boolean; reason?: string; covers: Cover[] }

export function Covers() {
  const { project, job, jobs, toast } = useApp();
  const [library, setLibrary] = useState<Library | null>(null);
  const [error, setError] = useState('');
  const [author, setAuthor] = useState('');
  const [direction, setDirection] = useState('');
  const [style, setStyle] = useState('auto');
  const [typography, setTypography] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState('');
  const [thumbnail, setThumbnail] = useState(false);
  const running = jobs.some(j => j.name === 'cover');
  useEffect(() => {
    let active = true;
    get<Library>('/covers').then(value => { if (active) setLibrary(value); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [running]);
  const cover = library?.covers.find(c => c.id === selected) ?? library?.covers[0];
  const generate = async () => {
    setBusy(true); setError('');
    try {
      const result = await job<Cover>('/covers/generate', { author, direction, style, typography }, 'Создание обложки');
      setSelected(result.id);
      setLibrary(await get<Library>('/covers'));
      toast({ kind: 'success', message: 'Обложка готова' });
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="page"><div className="page-inner wide">
    <div className="page-head"><div><h1>Обложки книги</h1><p className="sub">Создайте первое впечатление о книге. Используйте её содержание или предложите собственную концепцию.</p></div></div>
    <div className="cover-workspace">
      <section className="cover-controls" aria-label="Концепция обложки">
        <h2>Настройте под себя</h2>
        <p className="muted">Будет использовано {project?.book.title}’s premise, tone, characters and setting to choose a distinctive cover. Every field below is optional.</p>
        <label htmlFor="cover-author">Имя автора</label>
        <input className="input" id="cover-author" value={author} maxLength={120} onChange={e => setAuthor(e.target.value)} placeholder="Имя или псевдоним" />
        <label htmlFor="cover-style">Стиль изображения</label>
        <select className="select" id="cover-style" value={style} onChange={e => setStyle(e.target.value)}>
          <option value="auto">Выбрать по книге</option><option value="illustration">Живописная иллюстрация</option><option value="photography">Естественная фотография</option><option value="printmaking">Тушь и печатная графика</option><option value="minimal">Минимализм и символизм</option>
        </select>
        <label htmlFor="cover-direction">Что вы хотите увидеть</label>
        <textarea className="textarea" id="cover-direction" rows={5} maxLength={3000} value={direction} onChange={e => setDirection(e.target.value)} placeholder="Журнал с пятнами соли на тихом берегу. Приглушённые синие тона, красная нить. Без лиц. Или оставьте поле пустым." />
        <label className="row"><input type="checkbox" checked={typography} onChange={e => setTypography(e.target.checked)} /> Добавить название и имя автора</label>
        <p className="faint">Отключите надписи, чтобы добавить их самостоятельно.</p>
        <Button variant="primary" icon={<Sparkles size={16} />} disabled={!library?.ready || busy || running} onClick={generate}>{busy || running ? 'Creating your cover…' : direction.trim() || style !== 'auto' ? 'Make a cover my way' : 'Make a cover from my book'}</Button>
        <p className="faint">Одно изображение за запрос. OpenAI взимает плату за каждое. Генерация может занять несколько минут.</p>
        {library && !library.ready && <p role="status" className="muted">{library.reason}</p>}
        {error && <p role="alert">{error}</p>}
        <details><summary>Что делает обложку удачной?</summary><p className="muted">Понятный жанр, один запоминающийся акцент, сдержанные цвета и читаемые надписи. Выверенные материалы и естественные детали помогают избежать шаблонного глянца.</p></details>
      </section>
      <section className="cover-results" aria-label="Созданные обложки" aria-busy={busy || running}>
        {cover ? <>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}><h2>Ваша обложка</h2><label className="row"><input type="checkbox" checked={thumbnail} onChange={e => setThumbnail(e.target.checked)} /> Показать миниатюру, как в магазине</label></div>
          <div className="cover-preview"><img className={thumbnail ? 'thumbnail' : ''} src={coverImageUrl(cover.id)} alt={`Generated cover for ${cover.title}`} /></div>
          <div className="row"><a className="btn" href={coverImageUrl(cover.id, true)} download="book-cover.png"><Download size={16} /> Скачать изображение</a><Button variant="ghost" onClick={() => { setAuthor(cover.options.author); setStyle(cover.options.style); setDirection(cover.options.direction); setTypography(cover.options.typography); }}>Использовать эти настройки снова</Button></div>
          <p className="faint">Только лицевая сторона. Перед публикацией проверьте надписи, детали и читаемость миниатюры. Для печатной книги нужны также корешок и задняя сторона.</p>
          <div className="cover-gallery">{library?.covers.map(c => <button key={c.id} aria-label={`View cover from ${new Date(c.created).toLocaleString()}`} aria-pressed={cover.id === c.id} onClick={() => setSelected(c.id)}><img src={coverImageUrl(c.id)} alt={c.title} loading="lazy" /></button>)}</div>
          <details><summary>Посмотреть промпт обложки</summary><pre className="cover-brief">{cover.prompt}</pre></details>
        </> : <div className="cover-placeholder"><BookOpen size={40} strokeWidth={1} /><h2>Обложка, подходящая вашей истории</h2><p className="muted">Создайте первую обложку. Все версии сохраняются, поэтому можно экспериментировать без потери понравившихся вариантов.</p></div>}
      </section>
    </div>
  </div></div>;
}
