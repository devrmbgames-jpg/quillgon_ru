import { useEffect, useState } from 'react';
import { GitBranch, GitCommitHorizontal, RotateCcw, Spline } from 'lucide-react';
import { get } from '../lib/api';
import { useApp } from '../lib/app';
import { useResumable } from '../lib/jobs';
import type { Commit } from '../lib/types';
import { ago, cx, plural } from '../lib/util';
import { Button, Empty } from '../components/ui';
import { ProseDiff } from '../components/diff';
import { useConfirm } from '../components/confirm';

interface Compare {
  a: string;
  b: string;
  files: string[];
  scenes: { id: string; card: { a: string | null; b: string | null }; prose: { a: string | null; b: string | null } }[];
}

const body = (md: string | null) => (md ?? '').replace(/^---[\s\S]*?---\s*/, '');

export function HistoryView({ id }: { id?: string }) {
  const { project: p, job, toast, go, fail } = useApp();
  const confirm = useConfirm();
  const [log, setLog] = useState<Commit[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [patch, setPatch] = useState<{ files: string[]; patch: string } | null>(null);
  const [cmp, setCmp] = useState<Compare | null>(null);
  const compareBranch = id?.startsWith('compare:') ? id.slice(8) : null;
  // A revert carries on if you leave; coming back shows it running and reloads the log when it ends.
  const [reverted, setReverted] = useState(0);
  const reverting = useResumable('/history/revert', undefined, () => setReverted((n) => n + 1));

  useEffect(() => {
    get<Commit[]>('/history?limit=200').then((l) => {
      setLog(l);
      if (!compareBranch) setSel(id && l.some((c) => c.hash === id) ? id : (l[0]?.hash ?? null));
    }, fail('Не удалось загрузить историю'));
  }, [p?.totals.words, p?.ripple?.round, id, reverted]);
  useEffect(() => {
    if (sel) get(`/history/${sel}`).then(setPatch, fail('Не удалось загрузить изменение'));
  }, [sel]);
  useEffect(() => {
    if (compareBranch) get<Compare>(`/branches/compare?a=main&b=${encodeURIComponent(compareBranch)}`).then(setCmp, fail('Не удалось сравнить альтернативный вариант'));
    else setCmp(null);
  }, [compareBranch]);

  if (!p) return null;
  const revert = async (hash: string) => {
    const ok = await confirm({ title: 'Отменить это изменение?', message: 'Отмена сохраняется как новое изменение, поэтому ничего не теряется и её можно отменить.', confirmLabel: 'Отменить изменение', danger: true });
    if (!ok) return;
    try {
      await job('/history/revert', { hash }, 'Отмена изменения');
      toast({ kind: 'success', message: 'Изменение отменено' });
    } catch {
      // job() has already reported it
    }
  };

  return (
    <div className="page">
      <div className="page-inner wide">
        <div className="page-head">
          <div>
            <h1>{compareBranch ? `What-if: ${compareBranch}` : 'История'}</h1>
            <p className="sub">{compareBranch ? 'Scene by scene, how this what-if differs from the main version.' : 'Every change you accept is saved here. Undo any of them; nothing is ever lost.'}</p>
          </div>
          <div className="actions">
            {p.branches.all
              .filter((b) => b !== 'main')
              .map((b) => (
                <Button key={b} size="sm" variant={compareBranch === b ? 'primary' : 'default'} icon={<Spline />} onClick={() => go('history', `compare:${b}`)}>
                  Compare {b}
                </Button>
              ))}
            {compareBranch && (
              <Button size="sm" variant="ghost" onClick={() => go('history')}>
                Back to history
              </Button>
            )}
          </div>
        </div>
        {cmp ? (
          cmp.scenes.length ? (
            <div className="stack lg">
              {cmp.scenes.map((s) => (
                <div className="card" key={s.id}>
                  <div className="card-head">
                    {p.scenes.some((x) => x.id === s.id) ? <span className="faint">Сцена {p.scenes.findIndex((x) => x.id === s.id) + 1}</span> : <span className="faint">Новая сцена</span>}
                    <h3>{p.scenes.find((x) => x.id === s.id)?.card.title}</h3>
                    <span className="faint">Основная версия → {cmp.b}</span>
                  </div>
                  {s.prose.a !== s.prose.b ? <ProseDiff before={body(s.prose.a)} after={body(s.prose.b)} /> : <pre className="patch">{s.card.b}</pre>}
                </div>
              ))}
            </div>
          ) : (
            <Empty icon={<GitBranch />} title="Отличий между сценами пока нет">
              {cmp.files.length ? `So far this what-if has changed ${plural(cmp.files.length, 'other part')} of the book, but no scenes.` : 'В альтернативном варианте ещё нет изменений.'}
            </Empty>
          )
        ) : (
          <div className="history-split">
            <div className="card tight" style={{ maxHeight: 'calc(100vh - 220px)', overflowY: 'auto' }}>
              {log.map((c) => (
                <div key={c.hash} className={cx('timeline-commit', c.message.startsWith('Связанные изменения') && 'ripple')} style={sel === c.hash ? { background: 'var(--accent-subtle)' } : undefined} onClick={() => setSel(c.hash)} role="button" tabIndex={0}>
                  <span className="node" />
                  <span>
                    <div className="msg">{c.message}</div>
                  </span>
                  <span className="when">{ago(c.date)}</span>
                </div>
              ))}
            </div>
            <div className="card" style={{ minWidth: 0 }}>
              {patch && sel ? (
                <>
                  <div className="card-head">
                    <GitCommitHorizontal size={16} />
                    <h3>{log.find((c) => c.hash === sel)?.message}</h3>
                    <Button size="sm" className="more" icon={<RotateCcw />} onClick={() => revert(sel)} disabled={!!reverting}>
                      {reverting ? 'Undoing…' : 'Отменить изменение'}
                    </Button>
                  </div>
                  {log.find((c) => c.hash === sel)?.body && <pre className="patch" style={{ marginBottom: 12 }}>{log.find((c) => c.hash === sel)?.body}</pre>}
                  <div className="faint" style={{ marginBottom: 8 }} title={patch.files.join('\n')}>Что изменилось · {plural(patch.files.length, 'file')}</div>
                  <pre className="patch">
                    {patch.patch.split('\n').slice(0, 800).map((l, i) => (
                      <div key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'a' : l.startsWith('-') && !l.startsWith('---') ? 'd' : l.startsWith('@@') ? 'h' : ''}>
                        {l || ' '}
                      </div>
                    ))}
                  </pre>
                </>
              ) : (
                <p className="muted">Выберите сохранённое изменение для просмотра.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
