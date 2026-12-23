import { describe, expect, it } from 'vitest';
import {
  activeFacts, applyExtraction, deriveExtraction, draftProblems, ExtractOutput,
  extractInput, obligationIssues, preparationBrief, proseHash, repairBook, stateAt,
  type GraphStore, type ExtractOutput as Reading,
} from '@quillgon/core';
import { fixtureEngine } from './helpers.js';
import { structuralBrief } from '../../core/src/engine/reshape-reading.js';

const state = (character: string, learns: string[] = []) => ({
  character, learns, forgets: [], location: null, wants: null, feels: {}, alive: true,
});

function read(store: GraphStore, scene: string, output: Partial<Reading> = {}) {
  return deriveExtraction(store, extractInput(store, scene), ExtractOutput.parse({ facts: [], states: [], ...output }));
}

describe('reader disclosures and revision-owned facts', () => {
  it('includes the viewpoint character in the starting knowledge even when the cast list omits them', async () => {
    const { store } = await fixtureEngine();
    try {
      store.saveCard({ ...store.scene('s02').card, pov: 'mara', characters: ['jory'] });
      const input = extractInput(store, 's02');
      expect(input.states_before.find(s => s.character === 'mara')?.snapshot?.knows).toContain('walter-drowned');
      expect(input.states_before.filter(s => s.character === 'jory')).toHaveLength(1);
    } finally { store.close(); }
  });

  it('accepts a narrator disclosure without giving any character that knowledge or rewriting the prose', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = 'ten-worlds';
      const quote = 'Beneath the kingdom lay ten worlds.';
      store.addFacts([{ id: fact, statement: quote }]);
      store.saveCard({ ...store.scene('s01').card, reveals: [fact], deltas: [] });
      store.saveProse('s01', `${quote}\n\nMara slept.`, 'generated');
      const result = read(store, 's01', {
        reader_reveals: [{ fact, evidence: quote }, { fact, evidence: quote }],
        states: [state('mara'), state('jory')],
        contradictions: [{ field: 'reveals', card_says: `reveals ${fact}`, prose_says: 'No character learned this.' }],
      });
      expect(result.output.reader_reveals).toEqual([{ fact, evidence: quote }]);
      expect(result.contradictions).toEqual([]);
      expect(result.proposedCard.reveals).toContain(fact);
      expect(result.states.mara.knows).not.toContain(fact);
      expect(result.states.jory.knows).not.toContain(fact);
      expect(draftProblems(store.project, 's01', new Set(), [], result)).toEqual([]);
      applyExtraction(store, result);
      expect(store.scene('s01').facts?.reader_reveals).toEqual([{ fact, evidence: quote }]);
      expect(stateAt(store.project, 'mara', 's02')?.snapshot.knows).not.toContain(fact);
    } finally { store.close(); }
  });

  it('rejects invented quotations and unknown fact IDs while accepting whitespace-only quote differences', async () => {
    const { store } = await fixtureEngine();
    try {
      store.addFacts([{ id: 'ten-worlds', statement: 'Ten worlds lie below.' }]);
      store.saveCard({ ...store.scene('s01').card, reveals: ['ten-worlds'], deltas: [] });
      store.saveProse('s01', 'Ten worlds\nlay below.', 'generated');
      const invalid = read(store, 's01', { reader_reveals: [
        { fact: 'ten-worlds', evidence: 'A fabricated sentence.' },
        { fact: 'unknown-fact', evidence: 'Ten worlds lay below.' },
      ] });
      expect(invalid.output.reader_reveals).toEqual([]);
      expect(invalid.unattributed).toHaveLength(2);
      expect(invalid.unattributed).toContainEqual(expect.stringContaining('Цитата для раскрытия «ten-worlds»'));
      expect(invalid.unattributed).toContainEqual(expect.stringMatching(/unknown-fact.*нет такого идентификатора/));
      expect(invalid.contradictions.some(c => c.field === 'reveals')).toBe(true);
      expect(read(store, 's01', { reader_reveals: [{ fact: 'ten-worlds', evidence: 'Ten worlds lay below.' }] })
        .output.reader_reveals).toHaveLength(1);
    } finally { store.close(); }
  });

  it('matches canonically equivalent Russian quotations but rejects paraphrases and changed letters', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = 'upper-seat';
      store.addFacts([{ id: fact, statement: 'Она просит место на галёрке.' }]);
      store.saveCard({ ...store.scene('s03').card, reveals: [fact] });
      store.saveProse('s03', '— Дайте мне\nместо на галёрке!', 'generated');
      const quote = '— Дайте мне\u00a0место на галёрке!'.normalize('NFD');
      const result = read(store, 's03', { reader_reveals: [{ fact, evidence: quote }] });
      expect(result.output.reader_reveals).toEqual([{ fact, evidence: quote }]);
      expect(result.unattributed).toBeUndefined();
      for (const evidence of ['место на галерке', 'Дайте… на галёрке!', 'Она просит место на галёрке.', '   ']) {
        const rejected = read(store, 's03', { reader_reveals: [{ fact, evidence }] });
        expect(rejected.output.reader_reveals).toEqual([]);
        expect(rejected.contradictions).toContainEqual(expect.objectContaining({ field: 'reveals' }));
      }
    } finally { store.close(); }
  });

  it('rejects retired and unconfirmed draft definitions even with exact quotes and clears warnings on confirmation', async () => {
    const { store } = await fixtureEngine();
    try {
      const evidence = 'Два источника придётся вернуть.';
      const fact = { id: 'repayment', statement: evidence };
      store.saveProse('s02', evidence, 'generated');
      const source = { scene: 's02', prose_hash: proseHash(evidence) };
      store.saveFactGlossary({ facts: [...store.project.factGlossary.facts, { ...fact, draft_source: source },
        { id: 'secret-shared', statement: 'Секрет раскрыли.', draft_source: { ...source, retired: true } }] });
      store.saveCard({ ...store.scene('s02').card, reveals: [fact.id, 'secret-shared'] });
      const result = read(store, 's02', { reader_reveals: [{ fact: fact.id, evidence }, { fact: 'secret-shared', evidence }] });
      expect(result.output.reader_reveals).toEqual([]);
      expect(result.unattributed).toContainEqual(expect.stringMatching(/repayment.*определение/));
      expect(result.unattributed).toContainEqual(expect.stringMatching(/secret-shared.*снят с учёта/));
      applyExtraction(store, result);
      const confirmed = read(store, 's02', { new_facts: [fact], reader_reveals: [{ fact: fact.id, evidence }] });
      applyExtraction(store, confirmed);
      expect(store.scene('s02').facts?.reader_reveals).toEqual([{ fact: fact.id, evidence }]);
      expect(store.scene('s02').facts?.unattributed).toBeUndefined();
      expect(store.scene('s02').facts?.contradictions).toContainEqual(expect.objectContaining({ card_says: 'reveals secret-shared' }));
    } finally { store.close(); }
  });

  it('keeps a payoff reported in the setup scene for review without closing the obligation', async () => {
    const { store } = await fixtureEngine();
    try {
      const id = 'two-inks';
      store.saveObligation({ ...store.project.obligations.get(id)!, status: 'planned' });
      applyExtraction(store, read(store, 's05', { obligations: [{ id, action: 'paid' }] }));
      expect(store.scene('s05').facts?.obligations).toEqual([{ id, action: 'paid' }]);
      expect(store.project.obligations.get(id)?.status).toBe('planned');
      expect(obligationIssues(store.project)).toContainEqual(expect.objectContaining({ obligation: id, scene: 's05' }));
      applyExtraction(store, read(store, 's05', { obligations: [{ id, action: 'planted' }] }));
      expect(store.project.obligations.get(id)?.status).toBe('open');
      applyExtraction(store, read(store, 's10', { obligations: [{ id, action: 'paid' }] }));
      expect(store.project.obligations.get(id)?.status).toBe('paid');
    } finally { store.close(); }
  });

  it('retires discarded draft facts and their carried knowledge, while preserving author canon', async () => {
    const { store } = await fixtureEngine();
    try {
      const canon = structuredClone(store.project.factGlossary.facts);
      const oldFact = { id: 'north-gate-sealed', statement: 'Mara learns that the north gate is sealed.' };
      store.saveProse('s01', oldFact.statement, 'generated');
      applyExtraction(store, read(store, 's01', { new_facts: [oldFact], states: [state('mara', [oldFact.id])] }));
      expect(stateAt(store.project, 'mara', 's02')?.snapshot.knows).toContain(oldFact.id);
      expect(activeFacts(store.project, 's02')).toEqual(expect.arrayContaining([expect.objectContaining({ id: oldFact.id })]));

      store.saveProse('s01', 'Mara meets the ferryman.', 'generated');
      expect(activeFacts(store.project).some(f => f.id === oldFact.id)).toBe(false);
      expect(stateAt(store.project, 'mara', 's02')?.snapshot.knows).not.toContain(oldFact.id);
      const result = read(store, 's01', { states: [state('mara', [oldFact.id])] });
      expect(result.states.mara.knows).not.toContain(oldFact.id);
      applyExtraction(store, result);
      store.reload();
      expect(store.project.factGlossary.facts.find(f => f.id === oldFact.id)?.draft_source?.retired).toBe(true);
      expect(store.project.factGlossary.facts.filter(f => !f.draft_source)).toEqual(canon);
      expect(Object.values(store.project.characters.get('mara')!.state).some(s => s.knows.includes(oldFact.id))).toBe(false);
      repairBook(store);
      expect(stateAt(store.project, 'mara', 's12')?.snapshot.knows).not.toContain(oldFact.id);
    } finally { store.close(); }
  });

  it('withdraws character knowledge when a surviving fact becomes a reader-only revelation', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = 'ten-worlds';
      store.addFacts([{ id: fact, statement: 'Ten worlds lie below.' }]);
      store.saveProse('s01', 'The traveller teaches Mara about the ten worlds.', 'generated');
      applyExtraction(store, read(store, 's01', { states: [state('mara', [fact])] }));
      expect(store.scene('s01').facts?.knowledge_gained?.mara).toContain(fact);
      expect(stateAt(store.project, 'mara', 's02')?.snapshot.knows).toContain(fact);

      const quote = 'Ten worlds lay below, unknown to Mara.';
      store.saveProse('s01', quote, 'generated');
      expect(stateAt(store.project, 'mara', 's02')?.snapshot.knows).not.toContain(fact);
      const result = read(store, 's01', { reader_reveals: [{ fact, evidence: quote }], states: [state('mara')] });
      expect(result.states.mara.knows).not.toContain(fact);
      applyExtraction(store, result);
      expect(activeFacts(store.project).some(f => f.id === fact)).toBe(true);
      expect(store.scene('s01').facts?.reader_reveals?.[0].fact).toBe(fact);
      expect(stateAt(store.project, 'mara', 's12')?.snapshot.knows).not.toContain(fact);
      expect(store.project.characters.get('mara')!.state.s01.knows).toContain('walter-drowned');
    } finally { store.close(); }
  });

  it('does not reclassify authored starting knowledge as draft-derived just because the character mentions it', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = 'walter-drowned';
      expect(store.project.characters.get('mara')!.state.s01.knows).toContain(fact);
      store.saveProse('s01', 'Mara mentions the death of her father.', 'generated');
      applyExtraction(store, read(store, 's01', {
        facts: [{ subject: 'mara', predicate: 'mentions', object: fact, confidence: 1 }],
        states: [state('mara')],
      }));
      expect(store.scene('s01').facts?.knowledge_gained?.mara).not.toContain(fact);
      store.saveProse('s01', 'Mara slept.', 'generated');
      applyExtraction(store, read(store, 's01', { states: [state('mara')] }));
      expect(stateAt(store.project, 'mara', 's01')?.snapshot.knows).toContain(fact);
      expect(stateAt(store.project, 'mara', 's12')?.snapshot.knows).toContain(fact);
    } finally { store.close(); }
  });

  it('keeps a later independent acquisition when replacing an earlier one', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = 'ten-worlds';
      store.addFacts([{ id: fact, statement: 'Ten worlds lie below.' }]);
      store.saveProse('s01', 'Mara learns about ten worlds.', 'generated');
      applyExtraction(store, read(store, 's01', { states: [state('mara', [fact])] }));
      // Another scene has an independently confirmed acquisition, for example
      // after a deliberate forget or an author-approved continuity repair.
      store.markExtracted('s05', { ...store.scene('s05').facts, knowledge_gained: { mara: [fact] } });
      store.saveProse('s01', 'Mara hears only the wind.', 'generated');
      applyExtraction(store, read(store, 's01', { states: [state('mara')] }));
      expect(stateAt(store.project, 'mara', 's04')?.snapshot.knows).not.toContain(fact);
      expect(stateAt(store.project, 'mara', 's05')?.snapshot.knows).toContain(fact);
      expect(stateAt(store.project, 'mara', 's12')?.snapshot.knows).toContain(fact);
    } finally { store.close(); }
  });

  it('does not leak future draft facts or replace canon through a colliding extracted ID', async () => {
    const { store } = await fixtureEngine();
    try {
      const future = { id: 'future-gate', statement: 'The northern gate has opened.' };
      store.saveProse('s05', future.statement, 'generated');
      applyExtraction(store, read(store, 's05', { new_facts: [future], states: [state('mara', [future.id])] }));
      expect(extractInput(store, 's01').facts.some(f => f.id === future.id)).toBe(false);
      const oldCanon = structuredClone(store.project.factGlossary.facts.find(f => f.id === 'walter-drowned'));
      store.saveProse('s01', 'Mara surveys the closed gate.', 'generated');
      const result = read(store, 's01', {
        new_facts: [{ id: 'walter-drowned', statement: 'Walter is alive.' }, { ...future, statement: 'An incompatible earlier claim.' }],
        states: [state('mara', [future.id])],
      });
      expect(result.output.new_facts).toEqual([]);
      expect(result.states.mara.knows).not.toContain(future.id);
      applyExtraction(store, result);
      expect(store.project.factGlossary.facts.find(f => f.id === 'walter-drowned')).toEqual(oldCanon);
      expect(store.project.factGlossary.facts.find(f => f.id === future.id)?.draft_source?.scene).toBe('s05');
    } finally { store.close(); }
  });

  it('reconfirms an owned fact from the new prose without treating its old character knowledge as a baseline', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = { id: 'north-gate', statement: 'The northern gate is sealed.' };
      store.saveProse('s01', fact.statement, 'generated');
      applyExtraction(store, read(store, 's01', { new_facts: [fact], states: [state('mara', [fact.id])] }));
      const revision = 'The gate is still sealed, though Mara has never seen it.';
      store.saveProse('s01', revision, 'generated');
      const result = read(store, 's01', { new_facts: [fact], reader_reveals: [{ fact: fact.id, evidence: revision }], states: [state('mara')] });
      expect(result.states.mara.knows).not.toContain(fact.id);
      applyExtraction(store, result);
      const saved = store.project.factGlossary.facts.find(f => f.id === fact.id)!;
      expect(saved.draft_source).toEqual({ scene: 's01', prose_hash: proseHash(revision) });
      expect(stateAt(store.project, 'mara', 's12')?.snapshot.knows).not.toContain(fact.id);
    } finally { store.close(); }
  });

  it('keeps retired facts out of preparation, structural planning and editorial rewriting context', async () => {
    const { store, engine, agents } = await fixtureEngine();
    try {
      const stale = { id: 'old-cargo-dispute', statement: 'STALE_CARGO_COMPENSATION_DETAIL',
        draft_source: { scene: 's01', prose_hash: proseHash(store.scene('s01').prose!.body), retired: true } };
      const future = { id: 'future-claim', statement: 'FUTURE_DRAFT_DETAIL',
        draft_source: { scene: 's05', prose_hash: proseHash(store.scene('s05').prose!.body) } };
      store.saveFactGlossary({ facts: [...store.project.factGlossary.facts, stale, future] });
      store.saveCard({ ...store.scene('s01').card, reveals: ['walter-drowned', stale.id, future.id] });
      store.markInSync('s01');
      expect(preparationBrief(store.project).facts.some(f => f.id === stale.id)).toBe(false);
      expect(structuralBrief(store.project)).not.toContain(stale.statement);
      const rewrite = agents.editorial.redraft;
      const contexts: string[] = [];
      agents.editorial.redraft = async input => { contexts.push(input.context); return rewrite(input); };
      const session = await engine.editor.plan({ maxScenes: 1 });
      await engine.editor.preview(session.id, [0]);
      expect(contexts).toHaveLength(1);
      expect(contexts[0]).not.toContain(stale.statement);
      expect(contexts[0]).not.toContain(future.statement);
      expect(contexts[0]).toContain('Walter Penrose drowned');
    } finally { store.close(); }
  });

  it('keeps cleared prose from re-granting its old knowledge through the planned card', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = 'ten-worlds';
      store.addFacts([{ id: fact, statement: 'Ten worlds lie below.' }]);
      store.saveCard({ ...store.scene('s01').card, deltas: [{ character: 'mara', learns: [fact], forgets: [] }] });
      store.saveProse('s01', 'Mara learns about ten worlds.', 'generated');
      applyExtraction(store, read(store, 's01', { states: [state('mara', [fact])] }));
      store.saveProse('s01', '', 'author');
      expect(stateAt(store.project, 'mara', 's02')?.snapshot.knows).not.toContain(fact);
      applyExtraction(store, read(store, 's01'));
      expect(stateAt(store.project, 'mara', 's12')?.snapshot.knows).not.toContain(fact);
    } finally { store.close(); }
  });

  it('refuses a stale extraction before changing facts, snapshots, timeline or source hashes', async () => {
    const { store } = await fixtureEngine();
    try {
      store.saveProse('s01', 'The gate opens.', 'generated');
      const result = read(store, 's01', {
        new_facts: [{ id: 'gate-open', statement: 'The gate opens.' }],
        states: [state('mara', ['gate-open'])], timeline: [{ when: '1', description: 'The gate opens.' }],
      });
      store.saveProse('s01', 'The author keeps the gate closed.', 'author');
      const before = JSON.stringify({
        glossary: store.project.factGlossary, characters: [...store.project.characters],
        timeline: store.project.timeline, scene: store.scene('s01'),
      });
      expect(() => applyExtraction(store, result, { adoptCard: true })).toThrow(/изменился после извлечения/);
      expect(JSON.stringify({
        glossary: store.project.factGlossary, characters: [...store.project.characters],
        timeline: store.project.timeline, scene: store.scene('s01'),
      })).toBe(before);
    } finally { store.close(); }
  });

  it('treats a changed narrator disclosure or derived definition as a story change, without inventing character facts', async () => {
    const { store } = await fixtureEngine();
    try {
      const fact = { id: 'ten-worlds', statement: 'Ten worlds lie below.' };
      store.saveProse('s01', fact.statement, 'generated');
      applyExtraction(store, read(store, 's01', {
        new_facts: [fact], reader_reveals: [{ fact: fact.id, evidence: fact.statement }],
      }));
      store.saveProse('s01', 'Below lie ten worlds.', 'author');
      const wording = read(store, 's01', { new_facts: [fact], reader_reveals: [{ fact: fact.id, evidence: 'Below lie ten worlds.' }] });
      expect(wording.diff.graphLevel).toBe(false);
      applyExtraction(store, wording);

      store.saveProse('s01', 'Below lie eleven worlds.', 'author');
      const changed = read(store, 's01', {
        new_facts: [{ ...fact, statement: 'Eleven worlds lie below.' }],
        reader_reveals: [{ fact: fact.id, evidence: 'Below lie eleven worlds.' }],
      });
      expect(changed.diff.graphLevel).toBe(true);
      expect(changed.diff.fact_definitions?.changed).toEqual([fact.id]);
      expect(changed.diff.fact_definitions?.details).toEqual([
        { id: fact.id, before: fact.statement, after: 'Eleven worlds lie below.' },
      ]);
      expect(changed.diff.added).toEqual([]);

      const withdrawn = read(store, 's01');
      expect(withdrawn.diff.graphLevel).toBe(true);
      expect(withdrawn.diff.reader_reveals?.removed).toEqual([fact.id]);
      expect(withdrawn.diff.fact_definitions?.removed).toEqual([fact.id]);
      expect(withdrawn.diff.fact_definitions?.details).toEqual([{ id: fact.id, before: fact.statement, after: null }]);
      expect(withdrawn.states).toEqual({});
    } finally { store.close(); }
  });
});
