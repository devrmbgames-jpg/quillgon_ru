import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { put } from '../lib/api';
import { useApp } from '../lib/app';
import type { Notebook } from '../lib/types';
import { Button, ListEditor } from '../components/ui';

const SECTIONS: { key: keyof Notebook; title: string; hint: string; placeholder: string }[] = [
  { key: 'voice', title: 'Как вы говорите', hint: 'Извлечено из интервью и правок. Учитывается в каждом черновике.', placeholder: 'Добавить речевую особенность' },
  { key: 'off_limits', title: 'Запретные темы', hint: 'Помощник никогда не затрагивает эти темы в вопросах и книге.', placeholder: 'Добавить тему' },
  { key: 'promises', title: 'Обещано вернуться к', hint: 'Добавлено в план будущих интервью.', placeholder: 'Добавить обещание' },
  { key: 'decisions', title: 'Решено', hint: 'Решения, на которых вы настояли. Помощник не будет пересматривать их.', placeholder: 'Добавить решение' },
];

/**
 * What the ghostwriter knows about you, out in the open: a human ghostwriter keeps these notes
 * between sessions. Anything crossed out here, it stops doing.
 */
export function NotebookView() {
  const { project: p, refresh, toast, fail } = useApp();
  const saved = p?.life?.notebook;
  const [nb, setNb] = useState<Notebook | null>(saved ?? null);
  // The snapshot is a new object on every refresh; only a real change replaces what is being edited.
  const savedKey = JSON.stringify(saved ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setNb(saved ?? null), [savedKey]);
  if (!p?.life || !nb) return null;
  const others = p.life.questions.filter((q) => q.ask && q.status === 'queued');
  const name = (id: string) => p.characters.find((c) => c.id === id)?.bio.name ?? id;
  const dirty = JSON.stringify(nb) !== JSON.stringify(saved);
  const save = () =>
    put('/notebook', { notebook: { ...nb, ...Object.fromEntries(SECTIONS.map((s) => [s.key, nb[s.key].map((x) => x.trim()).filter(Boolean)])) } }).then(
      () => (refresh(), toast({ kind: 'success', message: 'Заметки сохранены' })),
      fail('Не сохранено'),
    );
  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-head">
          <div>
            <h1>Заметки литературного помощника</h1>
            <p className="sub">Что помощник узнал о вас и книге. Ничего не скрыто: любые изменения здесь будут учтены в тексте.</p>
          </div>
          <div className="actions">
            <Button variant="primary" icon={<Check />} disabled={!dirty} onClick={save}>
              Сохранить
            </Button>
          </div>
        </div>
        <div className="notebook-grid">
          {SECTIONS.map((s) => (
            <div key={s.key} className="card stack">
              <h3>{s.title}</h3>
              <p className="muted small">{s.hint}</p>
              <ListEditor items={nb[s.key].length ? nb[s.key] : ['']} onChange={(v) => setNb({ ...nb, [s.key]: v })} placeholder={s.placeholder} numbered={false} />
            </div>
          ))}
          <div className="card stack">
            <h3>Спросить другого человека</h3>
            <p className="muted small">Вопросы, на которые может ответить только другой человек. Его ответы хранятся отдельно от вашей версии.</p>
            {others.length ? (
              <ul className="question-list">
                {others.map((q) => (
                  <li key={q.id}>
                    <div className="grow">
                      <strong>{name(q.ask)}:</strong> {q.text}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="faint small">Пока ничего.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
