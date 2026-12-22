import { useEffect, useState } from 'react';
import { Gauge, ScanSearch, ShieldCheck, ThumbsUp } from 'lucide-react';
import { get } from '../lib/api';
import { useApp } from '../lib/app';
import { StepError } from '../components/step-error';
import { useResumable } from '../lib/jobs';
import type { Critique, Predictability, ShapeFinding } from '../lib/types';
import { ago, cx, plural } from '../lib/util';
import { Badge, Button, Working } from '../components/ui';

export const FINDING: Record<ShapeFinding['kind'], string> = {
  'theme-stated': 'Theme stated, not shown',
  'single-track': 'Only one storyline',
  'flat-escalation': 'Stakes don’t rise',
  'tidy-resolution': 'Everything resolves at once',
  'no-moral-ambiguity': 'No one is in the wrong for a good reason',
  archetype: 'A stock character',
  rushed: 'Слишком поспешно',
  'sagging-middle': 'Sagging middle',
  'passive-protagonist': 'Things just happen to the main character',
  coincidence: 'Разрешено случайностью',
  'unpaid-setup': 'Setup never paid off',
  'acceptance-ending': 'Ends on a quiet realisation',
  'protagonist-solves-all': 'The main character resolves everything',
  'ideas-debated': 'People debate instead of wanting',
  'rumour-device': 'News arrives as hearsay',
  'same-shape-scenes': 'Scenes all built the same way',
  'no-subtext': 'Nothing left unsaid',
  'generic-beat': 'Could be any book',
  overplanned: 'Излишне подробный план',
  other: 'Заметка',
};

export function FindingList({ findings, empty }: { findings: ShapeFinding[]; empty?: string }) {
  if (!findings.length)
    return (
      <div className="row muted" style={{ padding: '6px 2px' }}>
        <ShieldCheck size={15} style={{ color: 'var(--success)' }} /> {empty ?? 'Слабых мест не найдено.'}
      </div>
    );
  const order = { high: 0, medium: 1, low: 2 };
  return (
    <ul className="findings">
      {[...findings]
        .sort((a, b) => order[a.severity] - order[b.severity])
        .map((f, i) => (
          <li key={i} className={cx('finding', f.severity)}>
            <div className="row" style={{ gap: 8 }}>
              <span className={cx('sev', f.severity)} aria-label={`${f.severity} importance`} />
              <strong>{FINDING[f.kind]}</strong>
              {f.where && <span className="faint mono">{f.where}</span>}
            </div>
            <p className="finding-evidence">{f.evidence}</p>
            {f.suggestion && <p className="finding-fix">{f.suggestion}</p>}
          </li>
        ))}
    </ul>
  );
}

/** The whole-plan critic: run it before writing, when changing the plan is cheap. */
export function PlanCritique() {
  const { project: p, job: run, toast } = useApp();
  const [c, setC] = useState<Critique | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<Critique | null>('/reports/critique').then(setC).catch(() => undefined);
  }, [p?.critique?.ran_at]);
  // The check carries on if you leave; coming back shows it running and picks up its result.
  const running = useResumable('/critique', undefined, (j) => j.state === 'done' && setC(j.result as Critique));
  const revising = useResumable('/critique/revise', undefined, (j) => j.state === 'done' && setC((j.result as { critique: Critique }).critique));
  const working = busy || !!running || !!revising;
  const go = async () => {
    setBusy(true);
    try {
      setC(await run<Critique>('/critique', {}, 'Проверка плана'));
    } finally {
      setBusy(false);
    }
  };
  const findings = c ? [...c.mechanical, ...c.findings] : [];
  // Only scenes not yet written are revised: a written scene's plan is changed by the author, with its text.
  const unwritten = p?.scenes.filter((s) => s.sync === 'unwritten').length ?? 0;
  const serious = findings.filter((f) => f.severity === 'high' || f.severity === 'medium').length;
  const revise = async () => {
    setBusy(true);
    try {
      const r = await run<{ critique: Critique; changed: string[] }>('/critique/revise', {}, 'Переработка плана');
      setC(r.critique);
      toast({ kind: 'success', message: r.changed.length ? `Revised ${plural(r.changed.length, 'scene plan')}` : 'Планы сцен не требуют изменений', detail: r.changed.length ? 'The plan has been checked again.' : undefined });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <div className="card-head">
        <h3>Проверка плана</h3>
        <span className="muted grow">Выявляет слабые места плана до написания текста.</span>
        <Button size="sm" icon={<ScanSearch />} onClick={go} disabled={working || !p?.scenes.length}>
          {c ? 'Проверить снова' : 'Check the plan'}
        </Button>
      </div>
      {working && <Working job={running ?? revising} fallback="Чтение плана" />}
      <StepError path="/critique" hidden={working} retry={go} />
      <StepError path="/critique/revise" hidden={working} retry={revise} />
      {c && !working && (
        <>
          <FindingList findings={findings} />
          {serious > 0 && unwritten > 0 && (
            <div className="row" style={{ gap: 12, marginTop: 12 }}>
              <Button size="sm" variant="primary" onClick={revise} disabled={working}>
                Revise the plan to fix these
              </Button>
              <span className="faint" style={{ fontSize: 'var(--fs-label)' }}>
                Rewrites the plans of the scenes named above that are not yet written, then checks again. Written scenes are left alone, and the change can be undone from History.
              </span>
            </div>
          )}
          {c.strengths.length > 0 && (
            <div className="strengths">
              {c.strengths.map((s, i) => (
                <div key={i} className="row muted" style={{ gap: 8 }}>
                  <ThumbsUp size={13} style={{ color: 'var(--success)' }} /> {s}
                </div>
              ))}
            </div>
          )}
          <p className="faint" style={{ fontSize: 'var(--fs-label)', marginTop: 8 }}>Проверено {ago(c.ran_at)}</p>
        </>
      )}
      {!c && !working && <p className="muted">Ищет однообразный сюжет, провисания середины, чрезмерно аккуратный финал, прямолинейное изложение тем, поспешное развитие отношений, забытые завязки и повторяющиеся завершения сцен.</p>}
    </div>
  );
}

/** “Would a model have picked this turn anyway?” for one scene. */
export function PredictabilityCheck({ scene }: { scene: string }) {
  const { job: run } = useApp();
  const [r, setR] = useState<Predictability | null>(null);
  const [localBusy, setBusy] = useState(false);
  // Sampling carries on if you leave the scene; coming back shows it and picks up its result.
  const busy = !!useResumable(`/scenes/${scene}/predictability`, undefined, (j) => j.state === 'done' && setR(j.result as Predictability)) || localBusy;
  const go = async () => {
    setBusy(true);
    try {
      setR(await run<Predictability>(`/scenes/${scene}/predictability`, {}, 'Насколько это предсказуемо?'));
    } finally {
      setBusy(false);
    }
  };
  const tone = r?.verdict === 'predictable' ? 'danger' : r?.verdict === 'expected' ? 'warning' : 'success';
  return (
    <div className="predict">
      <div className="row">
        <Gauge size={15} className="faint" />
        <span className="grow" style={{ fontWeight: 600 }}>
          Насколько это предсказуемо?
        </span>
        <Button size="sm" variant="ghost" onClick={go} disabled={busy}>
          {busy ? 'Checking…' : r ? 'Проверить снова' : 'Check it'}
        </Button>
      </div>
      {r && (
        <div className="stack" style={{ marginTop: 8 }}>
          <div className="row">
            <Badge kind={tone}>{r.verdict === 'predictable' ? 'Easy to guess' : r.verdict === 'expected' ? 'Fairly easy to guess' : 'Hard to guess'}</Badge>
            <span className="faint" style={{ fontSize: 'var(--fs-label)' }}>
              The AI guessed what happens here {Math.round(r.score * 100)}% of the time
            </span>
          </div>
          <ul className="samples">
            {r.samples.map((s, i) => (
              <li key={i} className={cx(s.similarity >= 0.3 && 'match')}>
                {s.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!r && <p className="faint" style={{ fontSize: 'var(--fs-label)', margin: '4px 0 0' }}>ИИ предлагает своё развитие событий. Если он угадает ваш план, читатели тоже могут его предугадать.</p>}
    </div>
  );
}
