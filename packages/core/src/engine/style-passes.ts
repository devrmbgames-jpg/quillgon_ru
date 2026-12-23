import { editingReference } from '../craft.js';
import type { AgentSuite, SpanEdit, VoiceFlag } from '../agents/contracts.js';
import { rangesFrom, rateFindings, referenceText, similes, type RateFinding } from '../style-rates.js';
import { countWords } from '../text.js';
import { bookLanguage } from '../schemas/index.js';
import type { GraphStore } from '../store.js';
import { dialogue } from '../context.js';
import { findBannedPatterns, type BannedHit } from '../style.js';
import { applyFixes, checkStyle, type StyleViolation } from '../style-check.js';
import { styleRules } from '../style-sheet.js';
import { judgeBothWays } from './judge.js';

export interface StylePassReport {
  voiceFlags: VoiceFlag[];
  bannedBefore: BannedHit[];
  bannedAfter: BannedHit[];
  /** Deterministic fixes applied (spelling, preferred words, dialogue tags). */
  autoFixes: number;
  rounds: { edits: number; applied: number; enforcedBefore: number; enforcedAfter: number; kept: boolean; why: string }[];
  /** Habits counted against human writing (similes, lists of three, even rhythm…) still outside its range. */
  habits: RateFinding[];
  /** What is still wrong after repair; shown to the author, never hidden. */
  remaining: StyleViolation[];
  enforcedBefore: number;
  enforcedAfter: number;
  guidedAfter: number;
}

/**
 * Where a long job is: which scene it is on, how far through a run of items, and whether this
 * is a point where stopping loses nothing (between scenes, between chapters).
 */
export interface ProgressAt {
  scene?: string;
  done?: number;
  total?: number;
  safe?: boolean;
}

export type Progress = (stage: string, detail?: string, at?: ProgressAt) => void;

/** Reviewable prose versions, including an editor's rejected proposal. */
export interface StyleVersion {
  stage: 'style-rules' | 'line-edit';
  prose: string;
  kept: boolean;
  evaluated?: boolean;
  round?: number;
  reason?: string;
}

/** Apply span edits whose `find` text occurs exactly once; skip the rest. */
export function applySpanEdits(text: string, edits: SpanEdit[]): { text: string; applied: SpanEdit[] } {
  let out = text;
  const applied: SpanEdit[] = [];
  for (const e of edits) {
    const at = out.indexOf(e.find);
    if (at < 0 || out.indexOf(e.find, at + 1) >= 0 || e.find === e.replace) continue;
    out = out.slice(0, at) + e.replace + out.slice(at + e.find.length);
    applied.push(e);
  }
  return { text: out, applied };
}

/** Share by which a line edit may lengthen a scene before it is refused: the editor's job is to cut. */
const MAX_GROWTH = 1.03;

/**
 * Edits the gate refuses before any judge sees them: ones that add a figure of speech.
 * A model judge leans towards the more decorated version, so ornament is capped by code.
 */
export function withoutOrnament(edits: SpanEdit[]): SpanEdit[] {
  return edits.filter((e) => similes(e.replace) <= similes(e.find));
}

/**
 * Run after every prose write, in order:
 *  1. deterministic fixes: spelling, preferred words, dialogue tags (no model)
 *  2. repair rounds: code finds style violations and habits counted against human writing;
 *     the line editor proposes span edits for those, for the habits of machine prose, and
 *     for dialogue that has drifted from a character's voice sheet, all in one call.
 *     Edits that add ornament are dropped. A round is kept only if it removes enforced
 *     violations, or keeps them level, does not lengthen the scene, and wins a both-ways
 *     judge against the original.
 * Nothing here rewrites a scene wholesale. Extraction is done by the caller.
 */
export async function runStylePasses(
  store: GraphStore,
  agents: AgentSuite,
  sceneId: string,
  prose: string,
  progress: Progress = () => undefined,
  opts: { repair?: boolean; onVersion?: (version: StyleVersion) => void } = {},
): Promise<{ prose: string; report: StylePassReport }> {
  const p = store.project;
  const russian = bookLanguage(p.book) === 'ru-RU' || p.style.sheet.spelling === 'ru';
  const card = store.scene(sceneId).card;
  const sheet = p.style.sheet;
  const check = (t: string) => checkStyle(t, sheet, { book: p.book, banned: p.style.banned });
  const reference = rangesFrom(referenceText(p));
  const habitsOf = (t: string) => rateFindings(t, reference.ranges, reference.measured);
  let text = prose;

  progress('banned', 'Checking every word against the style sheet');
  const bannedBefore = findBannedPatterns(text, p.style.banned);
  const first = check(text);
  const fixed = applyFixes(text, first.violations);
  text = fixed.text;
  opts.onVersion?.({ stage: 'style-rules', prose: text, kept: true, reason: `${fixed.applied} deterministic fixes` });

  const chapter = p.structure.acts.flatMap(a => a.chapters).find(ch => ch.scenes.includes(sceneId));
  const artisticTask = [chapter?.summary, card.purpose, card.outcome].filter(Boolean).join('\n');

  const voices = card.characters
    .filter((c) => p.characters.has(c))
    .map((c) => ({ character: c, name: p.characters.get(c)!.bio.name, voice: p.characters.get(c)!.voice }))
    .filter((v) => v.voice.speech_patterns.length || v.voice.sample_lines.length || v.voice.avoid.length);

  const voiceFlags: VoiceFlag[] = [];
  const rounds: StylePassReport['rounds'] = [];
  if (opts.repair !== false) {
    for (let round = 1; round <= Math.max(1, sheet.repair_passes); round++) {
      const before = check(text);
      const habits = habitsOf(text);
      progress('humanise', `Line edit${sheet.repair_passes > 1 ? `, round ${round}` : ''}`);
      const lines = voices.length
        ? dialogue(p, sceneId, text)
            .filter((l) => l.character && voices.some((v) => v.character === l.character))
            .map((l) => ({ character: l.character!, line: l.line }))
        : [];
      const out = await agents.humanise({
        prose: text,
        skill: '',
        banned_hits: findBannedPatterns(text, p.style.banned).map((h) => ({ text: h.match, rule: h.label })),
        violations: [
          ...before.violations.filter((v) => v.text).slice(0, 40).map((v) => ({ rule: v.rule, text: v.text, message: v.message })),
          // Rates invite a contextual reread; they are not quotas or deletion commands.
          ...habits.map((h) => ({ rule: `habit:${h.key}`, text: '', message: `${h.message} Это наблюдение о частоте: проверь роль приёма в тексте и сохраняй его, если он работает.` })),
        ],
        style_rules: [...styleRules(p), ...(artisticTask ? [`Художественная задача: ${artisticTask}. Сохраняй относящиеся к ней голос, композицию и комический эффект.`] : [])],
        style_samples: editingReference(p, 4000, sceneId),
        voices: lines.length ? voices : [],
        lines,
      });
      const plain = russian ? out.edits : withoutOrnament(out.edits);
      const candidate = applySpanEdits(text, plain);
      if (!candidate.applied.length) {
        rounds.push({ edits: out.edits.length, applied: 0, enforcedBefore: before.enforced, enforcedAfter: before.enforced, kept: false, why: out.edits.length ? 'no edit could be applied safely' : 'nothing to change' });
        break;
      }
      // Persist the proposal before asking the judge: an interrupted verdict must not lose it.
      opts.onVersion?.({ stage: 'line-edit', prose: candidate.text, kept: false, evaluated: false, round, reason: 'awaiting evaluation' });
      const after = check(candidate.text);
      let kept = false;
      let why = '';
      if (!russian && countWords(candidate.text) > countWords(text) * MAX_GROWTH) {
        why = 'the edit made the scene longer';
      } else if (!russian && after.enforced < before.enforced) {
        kept = true;
        why = `fixed ${before.enforced - after.enforced} enforced issue(s)`;
      } else if (after.enforced <= before.enforced) {
        progress('judge', 'Judging the edit against the original, both ways');
        const verdict = await judgeBothWays(agents, {
          task: russian ? 'Какая версия лучше выполняет художественную задачу сцены, сохраняет инициативу рассказчика, русский литературный язык, юмор и образность, не меняя события и смысл?' : 'Two versions of the same scene. Which would a good editor keep: the one that is plainer, more exact and closer to the reference voice, without changing what happens?',
          criteria: [
            'Сохранены события и факты',
            'Соответствие авторскому голосу',
            russian ? 'Сохраняет авторские метафоры, ритм и оформление прямой речи; исправляет только реальные недостатки' : 'Plainer and more exact: fewer figures of speech, fewer stock phrases, nothing explained that the scene already shows',
            'Конкретность и ясность',
            'Индивидуальность речи персонажей',
          ],
          a: text,
          b: candidate.text,
          reference: [artisticTask && `Художественная задача этой сцены:\n${artisticTask}`, editingReference(p, 3000, sceneId)].filter(Boolean).join('\n\n'),
        });
        kept = verdict.winner === 'b';
        why = kept ? 'judge preferred the edit both ways' : verdict.winner === 'tie' ? 'judge split: kept the original' : 'judge preferred the original';
      } else {
        why = 'the edit introduced new style violations';
      }
      rounds.push({ edits: out.edits.length, applied: candidate.applied.length, enforcedBefore: before.enforced, enforcedAfter: kept ? after.enforced : before.enforced, kept, why });
      opts.onVersion?.({ stage: 'line-edit', prose: candidate.text, kept, evaluated: true, round, reason: why });
      if (!kept) break;
      text = candidate.text;
      for (const e of candidate.applied) if (e.category === 'voice') voiceFlags.push({ character: e.character ?? '', line: e.find, reason: e.reason, suggestion: e.replace });
      if (after.violations.length === 0 && !habitsOf(text).length) break;
    }
  }

  const final = check(text);
  return {
    prose: text.trim(),
    report: {
      voiceFlags,
      bannedBefore,
      bannedAfter: findBannedPatterns(text, p.style.banned),
      autoFixes: fixed.applied,
      rounds,
      habits: habitsOf(text),
      remaining: final.violations,
      enforcedBefore: first.enforced,
      enforcedAfter: final.enforced,
      guidedAfter: final.guided,
    },
  };
}

