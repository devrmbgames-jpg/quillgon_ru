import { describe, expect, it } from 'vitest';
import { applyExtraction, deriveExtraction, extractInput, proseHash, repairBook, stateAt, type EditorialCheck, type KnowledgeQuestion, mechanicalContinuity } from '@quillgon/core';
import { fixtureEngine, fixtureExtractor } from './helpers.js';
import { checkKnowledge } from '../../core/src/engine/knowledge.js';

const fact = 'ledger-storm-entry';
const quote = '*High water 21.40. Wind S.W., force 8, rising. Heavy sea. Boats warned. All in.*';
const claim = { scene: 's02', source: 's02', character: 'mara', fact, quote, reason: 'Mara reads the entry herself.' };

async function missedEntry(opts: { remove?: boolean; forget?: boolean; future?: boolean } = {}) {
  const { store, agents, engine } = await fixtureEngine();
  const card = store.scene('s02').card;
  store.saveCard({ ...card, mentions: [{ character: 'mara', fact }] }, { adoptIntoProse: true });
  if (opts.future) {
    const later = store.scene('s05').card;
    store.saveCard({ ...later, deltas: [...later.deltas.filter((d) => d.character !== 'mara'), { ...card.deltas[0] }] }, { adoptIntoProse: true });
  }
  // The first extraction knew this fact, the next one misses it.
  const extract = fixtureExtractor(store);
  agents.extract = async (input) => {
    const out = await extract(input);
    if (input.card.id === 's02') {
      out.facts = out.facts.filter((f) => f.object !== fact);
      const mara = out.states.find((s) => s.character === 'mara')!;
      mara.learns = mara.learns.filter((id) => id !== fact);
      if (opts.forget) mara.forgets = [fact];
    }
    return out;
  };
  const write = agents.editorial.redraft;
  agents.editorial.redraft = async (i) => {
    const result = await write(i);
    if (opts.remove) result.prose = result.prose.replace(quote, 'The entry had been torn out.');
    return result;
  };
  const questions: KnowledgeQuestion[] = [];
  const session = await engine.editor.plan({ maxScenes: 2 });
  const tryReview = async (changes: Partial<EditorialCheck> = {}) => {
    agents.editorial.assess = async (input) => {
      questions.push(...(input.knowledge ?? []));
      return { effect: 'Check the ledger.', remaining: [], conflicts: [], evidence: [claim], ...changes };
    };
    return (await engine.editor.preview(session.id, [0])).preview!;
  };
  return { store, engine, session, questions, tryReview };
}

describe('evidence for a fact lost on re-extraction', () => {
  it('keeps restored knowledge dependent on the actual earlier source of its verified evidence', async () => {
    const { store } = await fixtureEngine();
    const draft = store.preview();
    try {
      // The earlier reading missed Mara's acquisition. Her later words are
      // restored by a verified passage from s02, not by an acquisition in s03.
      const character = draft.project.characters.get('mara')!;
      draft.saveCharacterState('mara', Object.fromEntries(Object.entries(character.state).map(([id, snapshot]) =>
        [id, { ...snapshot, knows: snapshot.knows.filter(f => f !== fact) }])));
      const input = extractInput(draft, 's03');
      const extraction = deriveExtraction(draft, input, await fixtureExtractor(store)(input));
      applyExtraction(draft, extraction);
      const sourceText = draft.scene('s02').prose!.body;
      const sourceState = structuredClone(draft.project.characters.get('mara')!.state.s02);
      const sourceFacts = structuredClone(draft.scene('s02').facts);
      const warnings = checkKnowledge(store.project, draft, [{ scene: 's03', extraction }], {
        conflicts: [], evidence: [{ ...claim, scene: 's03', source: 's02' }],
      });
      expect(warnings).toHaveLength(1);
      repairBook(draft);
      expect(stateAt(draft.project, 'mara', 's03')?.snapshot.knows).toContain(fact);
      expect(draft.scene('s03').facts?.knowledge_gained?.mara).not.toContain(fact);
      expect(draft.scene('s03').facts?.knowledge_evidence).toContainEqual({
        character: 'mara', fact, source: 's02', prose_hash: proseHash(sourceText),
      });
      expect(draft.scene('s02').prose!.body).toBe(sourceText);
      expect(draft.scene('s02').facts).toEqual(sourceFacts);
      expect(draft.project.characters.get('mara')!.state.s02).toEqual(sourceState);

      draft.saveProse('s02', 'The ledger was missing. Mara found no entry to read.', 'author');
      expect(stateAt(draft.project, 'mara', 's03')?.snapshot.knows).not.toContain(fact);
      const changed = extractInput(draft, 's02');
      const reading = await fixtureExtractor(store)(changed);
      reading.facts = reading.facts.filter(f => f.object !== fact);
      reading.states = reading.states.map(s => ({ ...s, learns: s.learns.filter(id => id !== fact) }));
      applyExtraction(draft, deriveExtraction(draft, changed, reading));
      expect(draft.project.characters.get('mara')!.state.s03.knows).not.toContain(fact);
      expect(stateAt(draft.project, 'mara', 's12')?.snapshot.knows).not.toContain(fact);
    } finally { draft.close(); store.close(); }
  });

  it('shows the preserved lines and requires acknowledgment before saving the verified state', async () => {
    const { store, engine, session, questions, tryReview } = await missedEntry();
    try {
      const preview = await tryReview();
      expect(questions).toContainEqual(expect.objectContaining({ scene: 's02', character: 'mara', fact, sources: ['s02'] }));
      expect(preview.blockers).toEqual([]);
      expect(preview.warnings.some((w) => w.includes(quote))).toBe(true);
      expect(preview.edits[1].extraction.states.mara.knows).not.toContain(fact);
      await expect(engine.editor.accept(session.id, preview.id)).rejects.toThrow(/acknowledge/);
      await engine.editor.accept(session.id, preview.id, true);
      store.reload();
      expect(store.project.characters.get('mara')!.state.s02.knows).toContain(fact);
      expect(mechanicalContinuity(store.project).filter((i) => i.fact === fact)).toEqual([]);
    } finally { store.close(); }
  });

  it('cannot accept a lost passage, a remembered line from the future, or a fact explicitly forgotten', async () => {
    for (const opts of [{ remove: true }, { forget: true }, { future: true }]) {
      const { store, engine, session, questions, tryReview } = await missedEntry(opts);
      try {
        const preview = await tryReview();
        expect(preview.blockers.some((w) => w.includes(fact))).toBe(true);
        if (!opts.remove) expect(questions).toEqual([]);
        await expect(engine.editor.accept(session.id, preview.id, true)).rejects.toThrow(fact);
      } finally { store.close(); }
    }
  });

  it('keeps the block on fabricated citations, ambiguous evidence and contradictory assessments', async () => {
    const { store, tryReview } = await missedEntry();
    try {
      for (const changes of [
        { evidence: [] }, { evidence: [claim, claim] },
        { evidence: [{ ...claim, source: 's04' }] },
        { evidence: [{ ...claim, quote: 'She had seen the book already.' }] },
        { evidence: [{ ...claim, character: 'tom' }] },
        { conflicts: [{ scene: 's02', problem: 'She already knew before she read the ledger.' }] },
      ]) {
        expect((await tryReview(changes)).blockers.some((w) => w.includes(fact))).toBe(true);
      }
    } finally { store.close(); }
  });
});

describe('a named actor omitted by an earlier extraction', () => {
  const scene = 's01';
  const fact = 'lantern-dark';
  const quote = 'Mara turned the wick down until the last scrap of light was gone.';
  const noName = 'the wick down until the last scrap of light was gone.';

  async function missedActor(opts: { absent?: boolean; noListener?: boolean; ambiguous?: boolean; low?: boolean } = {}) {
    const { store, agents, engine } = await fixtureEngine();
    const original = store.scene(scene);
    store.addFacts([{ id: fact, statement: 'Mara extinguishes the light on the harbour wall.' }]);
    store.saveProse(scene, original.prose!.body.trim() + '\n\n' + quote, 'generated');
    const history = { subject: 'jory', predicate: 'knows', object: fact, confidence: 1 };
    const previous = original.facts!.facts;
    store.markExtracted(scene, { ...original.facts, facts: opts.absent ? previous : [...previous, history] });
    if (opts.ambiguous) {
      const jory = store.project.characters.get('jory')!;
      store.saveCharacter({ bio: { ...jory.bio, aliases: [...jory.bio.aliases, 'Mara'] } });
    }
    const extract = fixtureExtractor(store);
    agents.extract = async (input) => {
      const out = await extract(input);
      if (input.card.id !== scene) return out;
      out.facts = [...previous, { subject: 'mara', predicate: 'mentions', object: fact, confidence: opts.low ? .7 : .95 }];
      out.states.find((s) => s.character === 'jory')!.learns = opts.noListener ? [] : [fact];
      return out;
    };
    const session = await engine.editor.plan({ maxScenes: 1 });
    const preview = async (line: string) => {
      agents.editorial.assess = async () => ({
        evidence: [{ scene, fact, quote: line, source: scene, character: 'mara', reason: 'She turns down the wick herself.' }],
        effect: 'The light goes out.', remaining: [], conflicts: [],
      });
      return (await engine.editor.preview(session.id, [0])).preview!;
    };
    return { store, session, engine, preview };
  }

  it('requires the named actor in the surviving passage and an explicit acknowledgment at save', async () => {
    const { store, session, engine, preview } = await missedActor();
    try {
      expect((await preview(noName)).blockers.join()).toContain(fact);
      const result = await preview(quote);
      expect(result.blockers).toEqual([]);
      expect(result.warnings.join()).toContain('Mara Penrose performs this action');
      await expect(engine.editor.accept(session.id, result.id)).rejects.toThrow(/acknowledge/);
      await engine.editor.accept(session.id, result.id, true);
      store.reload();
      expect(store.project.characters.get('mara')!.state[scene].knows).toContain(fact);
    } finally { store.close(); }
  });

  it.each([
    { absent: true }, { noListener: true }, { ambiguous: true }, { low: true },
  ])('keeps the knowledge block when evidence is incomplete (%j)', async (opts) => {
    const { store, preview } = await missedActor(opts);
    try {
      expect((await preview(quote)).blockers.join()).toContain(fact);
    } finally { store.close(); }
  }, 60000);
});

