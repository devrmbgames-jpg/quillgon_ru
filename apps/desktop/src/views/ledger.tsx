import { useState } from 'react';
import { Check, Link2, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { del, put } from '../lib/api';
import { useApp } from '../lib/app';
import type { Obligation } from '../lib/types';
import { cx, plural } from '../lib/util';
import { Badge, Button, Drawer, Empty, Field } from '../components/ui';

export const OBLIGATION_KIND: Record<Obligation['kind'], string> = {
  clue: 'Улика',
  promise: 'Обещание',
  question: 'Вопрос',
  foreshadowing: 'Предвестие',
  chekhov: 'Чеховское ружьё',
  reveal: 'Раскрытие',
};

const blank: Obligation = { id: '', kind: 'clue', description: '', setup_scene: null, eligible_from: null, payoff_scene: null, status: 'planned', threads: [], facts: [], notes: '' };

/**
 * Every clue, promise and question the book plants, drawn across the book in story order:
 * a dot where it is planted, a ring where it pays off, and the span between. Anything the
 * book forgets to pay off is drawn trailing off the end, in the warning colour.
 */
export function Ledger({ onOffer }: { onOffer: (r: any, saved: string) => void }) {
  const { project: p, go } = useApp();
  const [editing, setEditing] = useState<Obligation | null>(null);
  if (!p) return null;
  const order = p.scenes.map((s) => s.id);
  const pos = (s: string | null) => (s ? order.indexOf(s) : -1);
  const list = [...p.obligations].sort((a, b) => pos(a.setup_scene) - pos(b.setup_scene) || pos(a.payoff_scene) - pos(b.payoff_scene));
  const issuesFor = (id: string) => p.obligationIssues.filter((i) => i.obligation === id);
  const col = (i: number) => `${((i + 0.5) / Math.max(1, order.length)) * 100}%`;

  return (
    <div className="stack lg">
      <div className="row">
        <p className="muted grow" style={{ margin: 0 }}>
          {p.obligations.length
            ? `${plural(p.obligations.length, 'promise')} to the reader. ${p.obligationIssues.length ? `${plural(p.obligationIssues.length, 'problem')}.` : 'Every one is set up before it pays off.'}`
            : 'При создании планов сцен здесь появляются улики, обещания и вопросы.'}
        </p>
        <Button icon={<Plus />} onClick={() => setEditing(blank)}>
          New setup
        </Button>
      </div>
      {!list.length ? (
        <Empty icon={<Link2 />} title="Завязок пока нет">
          When Quillgon plans a scene it records what the scene sets up and where that is paid off. When it writes, it knows exactly what to set up, what to pay off, and what to keep open.
        </Empty>
      ) : (
        <div className="ledger card">
          <div className="ledger-axis">
            <div className="ledger-label" />
            <div className="ledger-track">
              {order.map((s, i) => (
                <button key={s} className="ledger-tick" style={{ left: col(i) }} onClick={() => go('scene', s)} title={p.scenes[i].card.title}>
                  {i + 1}
                </button>
              ))}
            </div>
          </div>
          {list.map((o) => {
            const a = pos(o.setup_scene);
            const b = pos(o.payoff_scene);
            const issues = issuesFor(o.id);
            const bad = issues.some((i) => i.severity === 'high');
            const end = b >= 0 ? b : order.length - 0.5;
            return (
              <button key={o.id} className={cx('ledger-row', issues.length > 0 && 'has-issue', bad && 'bad')} onClick={() => setEditing(o)}>
                <div className="ledger-label">
                  <Badge kind="outline">{OBLIGATION_KIND[o.kind]}</Badge>
                  <span className="ledger-desc">{o.description}</span>
                  {issues.length > 0 && (
                    <span className="ledger-issue">
                      <TriangleAlert size={12} />
                      <span>
                        {issues[0].message.replace(/^"[^"]*" /, '')}
                        {issues[0].reportedPayoffs && ` Check ${issues[0].reportedPayoffs.join(', ')} for a possible payoff.`}
                      </span>
                    </span>
                  )}
                </div>
                <div className="ledger-track">
                  {a >= 0 && (
                    <span
                      className={cx('ledger-span', b < 0 && 'open')}
                      style={{ left: col(a), width: `${((end - a) / Math.max(1, order.length)) * 100}%` }}
                    />
                  )}
                  {o.eligible_from && pos(o.eligible_from) >= 0 && <span className="ledger-gate" style={{ left: col(pos(o.eligible_from)) }} title={`Not before scene ${pos(o.eligible_from) + 1}`} />}
                  {a >= 0 && <span className="ledger-plant" style={{ left: col(a) }} title={`Set up in scene ${a + 1}`} />}
                  {b >= 0 && <span className={cx('ledger-pay', o.status === 'paid' && 'paid')} style={{ left: col(b) }} title={`Paid off in scene ${b + 1}`} />}
                </div>
              </button>
            );
          })}
          <div className="ledger-legend faint">
            <span>
              <i className="ledger-plant" /> set up
            </span>
            <span>
              <i className="ledger-pay paid" /> paid off
            </span>
            <span>
              <i className="ledger-gate" /> earliest allowed payoff
            </span>
          </div>
        </div>
      )}
      {editing && (
        <ObligationDrawer
          obligation={editing}
          onClose={() => setEditing(null)}
          onSaved={(r, msg) => {
            setEditing(null);
            onOffer(r, msg);
          }}
        />
      )}
    </div>
  );
}

function ObligationDrawer({ obligation, onClose, onSaved }: { obligation: Obligation; onClose: () => void; onSaved: (r: any, msg: string) => void }) {
  const { project: p, refresh } = useApp();
  const [o, setO] = useState(obligation);
  const isNew = !obligation.id;
  const save = async () => {
    const id = o.id || o.description.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'setup';
    const r = await put(`/obligations/${id}`, { obligation: { ...o, id, status: o.status === 'planned' && o.setup_scene ? 'open' : o.status } });
    onSaved(r, isNew ? 'Setup added' : 'Setup saved');
  };
  const remove = async () => {
    await del(`/obligations/${o.id}`);
    await refresh();
    onClose();
  };
  const sceneOpts = p!.scenes.map((s, i) => (
    <option key={s.id} value={s.id}>
      Сцена {i + 1}: {s.card.title}
    </option>
  ));
  const pick = (k: 'setup_scene' | 'payoff_scene' | 'eligible_from') => (
    <select className="select" value={o[k] ?? ''} onChange={(e) => setO({ ...o, [k]: e.target.value || null })}>
      <option value="">—</option>
      {sceneOpts}
    </select>
  );
  return (
    <Drawer
      title={isNew ? 'New setup' : OBLIGATION_KIND[o.kind]}
      onClose={onClose}
      footer={
        <>
          {!isNew && (
            <Button variant="ghost" icon={<Trash2 />} onClick={remove}>
              Удалить
            </Button>
          )}
          <span className="grow" />
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button variant="primary" icon={<Check />} onClick={save} disabled={!o.description.trim()}>
            Сохранить
          </Button>
        </>
      }
    >
      <div className="stack lg">
        <Field label="Что обещано читателю" hint="Сформулируйте как напоминание себе: «Чернила записи о шторме отличаются».">
          <textarea className="textarea" rows={3} value={o.description} onChange={(e) => setO({ ...o, description: e.target.value })} />
        </Field>
        <div className="grid-2">
          <Field label="Тип">
            <select className="select" value={o.kind} onChange={(e) => setO({ ...o, kind: e.target.value as Obligation['kind'] })}>
              {Object.entries(OBLIGATION_KIND).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Статус">
            <select className="select" value={o.status} onChange={(e) => setO({ ...o, status: e.target.value as Obligation['status'] })}>
              <option value="planned">Запланировано</option>
              <option value="open">Заложено, ещё не раскрыто</option>
              <option value="paid">Раскрыто</option>
              <option value="dropped">Намеренно отменено</option>
            </select>
          </Field>
        </div>
        <div className="grid-2">
          <Field label="Заложено в">{pick('setup_scene')}</Field>
          <Field label="Раскрыто в">{pick('payoff_scene')}</Field>
        </div>
        <Field label="Не раньше" hint="Необязательно. Предотвращает слишком раннее раскрытие, чтобы читатель успел забыть деталь.">
          {pick('eligible_from')}
        </Field>
        <Field label="Заметки">
          <textarea className="textarea" rows={2} value={o.notes} onChange={(e) => setO({ ...o, notes: e.target.value })} />
        </Field>
        <p className="faint">Сохранение обновляет планы завязки и раскрытия и предлагает связанные правки текста.</p>
      </div>
    </Drawer>
  );
}
