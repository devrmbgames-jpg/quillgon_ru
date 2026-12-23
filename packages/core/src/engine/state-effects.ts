import { StateSnapshot, type ReadingStateEffect, type SceneFacts } from '../schemas/index.js';
import { stateBefore, type Project } from '../project.js';
import type { GraphStore } from '../store.js';
import { proseHash } from '../sync.js';
import type { ExtractionResult } from './extraction.js';

type Effects = Record<string, ReadingStateEffect[]>;
type Value = string | boolean | null;

function value(snapshot: StateSnapshot, effect: ReadingStateEffect): Value {
  return effect.field === 'feels' ? snapshot.feels[effect.character] ?? null : snapshot[effect.field];
}

function set(snapshot: StateSnapshot, effect: ReadingStateEffect, next: Value) {
  if (effect.field === 'feels') {
    if (typeof next === 'string') snapshot.feels[effect.character] = next;
    else delete snapshot.feels[effect.character];
  } else if (effect.field === 'wants' && typeof next === 'string') snapshot.wants = next;
  else if (effect.field === 'alive' && typeof next === 'boolean') snapshot.alive = next;
  else if (effect.field === 'location' && (next === null || typeof next === 'string')) snapshot.location = next;
}

function sameField(a: ReadingStateEffect, b: ReadingStateEffect) {
  return a.field === b.field && (a.field !== 'feels' || (b.field === 'feels' && a.character === b.character));
}

/** Without provenance, only an explicit old extracted fact proves ownership.
 * Do not infer death/feelings from mere absence or wipe an author's initial state. */
export function sceneStateEffects(p: Project, scene: string, facts: SceneFacts | null): Effects {
  if (facts?.state_effects) return structuredClone(facts.state_effects);
  const effects: Effects = {};
  for (const fact of facts?.facts ?? []) {
    if (!p.characters.has(fact.subject)) continue;
    const before = stateBefore(p, fact.subject, scene)?.snapshot ?? StateSnapshot.parse({});
    let effect: ReadingStateEffect | undefined;
    if (fact.predicate === 'located_at' && p.locations.locations.some(l => l.id === fact.object))
      effect = { field: 'location', before: before.location, after: fact.object };
    if (fact.predicate === 'wants') effect = { field: 'wants', before: before.wants, after: fact.object };
    if (fact.predicate === 'dies') effect = { field: 'alive', before: before.alive, after: false };
    if (fact.predicate === 'feels') {
      const match = /^([a-z0-9][a-z0-9-]*):\s*(.+)$/s.exec(fact.object);
      if (match && p.characters.has(match[1])) effect = { field: 'feels', character: match[1], before: before.feels[match[1]] ?? null, after: match[2] };
    }
    if (effect) {
      const owned = effects[fact.subject] ?? [];
      effects[fact.subject] = [...owned.filter(e => !sameField(e, effect!)), effect];
    }
  }
  return effects;
}

/** The latest prior snapshot is the baseline. At a first appearance keep
 * independently maintained values; exclude explicit planned deltas. */
export function sceneStateBaseline(p: Project, character: string, scene: string): StateSnapshot {
  const before = stateBefore(p, character, scene)?.snapshot;
  const current = p.characters.get(character)?.state[scene];
  const entry = p.scenes.get(scene)!;
  if (before) {
    const baseline = structuredClone(before);
    // A changed value no longer belongs to the old reading. Preserve that
    // author override when the new text makes no corresponding assertion.
    if (current) for (const effect of entry.facts?.state_effects?.[character] ?? [])
      if (value(current, effect) !== effect.after) set(baseline, effect, value(current, effect));
    return baseline;
  }
  const baseline = structuredClone(current ?? StateSnapshot.parse({}));
  // Repeated regeneration of a first scene must not turn its former generated
  // value into an independent starting state. Keep the original owned baseline.
  for (const effect of entry.facts?.state_effects?.[character] ?? [])
    if (value(baseline, effect) === effect.after) set(baseline, effect, effect.before);
  if (!entry.facts?.extracted_from) {
    for (const delta of entry.card.deltas.filter(d => d.character === character)) {
      if (delta.wants !== undefined && baseline.wants === delta.wants) baseline.wants = '';
      if (delta.location !== undefined && baseline.location === delta.location) baseline.location = null;
      if (delta.dies && !baseline.alive) baseline.alive = true;
    }
  }
  return baseline;
}

/** Store actual snapshot changes, including host-derived defaults. An explicit
 * identical assertion also counts as independent later evidence. */
export function captureStateEffects(p: Project, r: ExtractionResult): Effects {
  const effects: Effects = {};
  for (const state of r.output.states) {
    const baseline = sceneStateBaseline(p, state.character, r.scene);
    const snapshot = r.states[state.character];
    if (!snapshot) continue;
    const owned: ReadingStateEffect[] = [];
    if (state.wants !== null || snapshot.wants !== baseline.wants) owned.push({ field: 'wants', before: baseline.wants, after: snapshot.wants });
    if (state.location !== null || snapshot.location !== baseline.location) owned.push({ field: 'location', before: baseline.location, after: snapshot.location });
    if (!snapshot.alive || snapshot.alive !== baseline.alive) owned.push({ field: 'alive', before: baseline.alive, after: snapshot.alive });
    for (const character of new Set([...Object.keys(baseline.feels), ...Object.keys(snapshot.feels), ...Object.keys(state.feels)])) {
      const before = baseline.feels[character] ?? null;
      const after = snapshot.feels[character] ?? null;
      if (before !== after || Object.hasOwn(state.feels, character)) owned.push({ field: 'feels', character, before, after });
    }
    effects[state.character] = owned;
  }
  return effects;
}

function independent(p: Project, scene: string, character: string, effect: ReadingStateEffect) {
  const entry = p.scenes.get(scene)!;
  if (entry.prose && entry.facts?.extracted_from === proseHash(entry.prose.body))
    return (sceneStateEffects(p, scene, entry.facts)[character] ?? []).some(e => sameField(e, effect));
  if (!entry.prose?.body.trim() && !entry.facts?.extracted_from)
    return entry.card.deltas.some(d => d.character === character &&
      (effect.field === 'wants' && d.wants !== undefined || effect.field === 'location' && d.location !== undefined || effect.field === 'alive' && d.dies));
  return false;
}

/** Change only the carried value owned by a reading. A different saved value,
 * or a later independent reading/plan, is a boundary rather than a rewrite target. */
function carry(store: GraphStore, scene: string, effects: Effects, undo: boolean) {
  const order = store.order();
  const start = order.indexOf(scene);
  if (start < 0) throw new Error('Сцена должна находиться в структуре книги для обновления её связей.');
  for (const [character, owned] of Object.entries(effects)) {
    const entry = store.project.characters.get(character);
    if (!entry) continue;
    const states = structuredClone(entry.state);
    let changed = false;
    for (const effect of owned) {
      const upstream = stateBefore(store.project, character, scene)?.snapshot;
      const from = undo ? effect.after : effect.before;
      const to = undo ? upstream ? value(upstream, effect) : effect.before : effect.after;
      if (from === to) continue;
      for (const sid of order.slice(start + (undo ? 0 : 1))) {
        if (sid !== scene && independent(store.project, sid, character, effect)) break;
        const snapshot = states[sid];
        if (!snapshot) continue;
        if (value(snapshot, effect) !== from) break;
        set(snapshot, effect, to);
        changed = true;
      }
    }
    if (changed) store.saveCharacterState(character, states);
  }
}

export function withdrawSceneStateEffects(store: GraphStore, scene: string, previous: SceneFacts | null) {
  carry(store, scene, sceneStateEffects(store.project, scene, previous), true);
}

export function carrySceneStateEffects(store: GraphStore, scene: string) {
  carry(store, scene, store.scene(scene).facts?.state_effects ?? {}, false);
}
