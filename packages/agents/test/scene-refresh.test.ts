import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { activeFacts, applyExtraction, applySceneRefresh, deriveExtraction, ExtractOutput, extractInput, proseHash, stageSceneRefresh, type AgentSuite, type ExtractOutput as Reading } from '@quillgon/core';
import { fixtureEngine } from './helpers.js';

const empty = (extra: Partial<Reading> = {}) => ExtractOutput.parse({ facts: [], states: [], ...extra });
const state = (character: string, learns: string[] = []) => ({ character, learns, forgets: [], location: null, wants: null, feels: {}, alive: true });

async function controllableFixture() {
  const overrides: Pick<AgentSuite, 'extract' | 'reviseCard'> = {
    extract: async () => empty(),
    reviseCard: async () => ({ action: 'no_change', justification: 'No change.', needs_decision: [] }),
  };
  const fixture = await fixtureEngine({ extract: input => overrides.extract(input), reviseCard: input => overrides.reviseCard(input) });
  return { ...fixture, agents: Object.assign(fixture.agents, { overrides }) };
}

function initialReading(store: Parameters<typeof extractInput>[0], output: Partial<Reading>) {
  const r = deriveExtraction(store, extractInput(store, 's01'), empty(output));
  applyExtraction(store, r, { adoptCard: true });
}

function factualProject(store: Parameters<typeof extractInput>[0]) {
  return JSON.stringify({
    facts: store.project.factGlossary, characters: Object.fromEntries(store.project.characters),
    scenes: Object.fromEntries(store.project.scenes), timeline: store.project.timeline,
    obligations: Object.fromEntries(store.project.obligations),
  });
}

describe('one-click scene refresh', () => {
  it('replaces an obsolete draft reading and links with the current text while preserving canon and prose', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      const oldFact = { id: 'temporary-gate', statement: 'The north gate is sealed.' };
      const nextFact = { id: 'new-bridge', statement: 'The bridge is open.' };
      const canon = structuredClone(store.project.factGlossary.facts);
      store.saveProse('s01', oldFact.statement, 'generated');
      store.saveCard({ ...store.scene('s01').card, characters: ['mara', 'jory'], deltas: [
        { character: 'jory', learns: [oldFact.id], forgets: [], wants: 'Open the old gate' },
      ], sets_up: [], pays_off: [] });
      initialReading(store, {
        new_facts: [oldFact], facts: [{ subject: 'jory', predicate: 'mentions', object: oldFact.id, confidence: 1 }],
        states: [state('jory', [oldFact.id])], timeline: [{ when: 'd1 dawn', description: 'The gate was sealed.' }],
      });
      store.saveProse('s01', nextFact.statement, 'author');
      agents.overrides.extract = async () => empty({
        new_facts: [nextFact], reader_reveals: [{ fact: nextFact.id, evidence: nextFact.statement }],
        facts: [{ subject: 'mara', predicate: 'mentions', object: nextFact.id, confidence: 1 }],
        states: [{ ...state('mara', [nextFact.id]), feels: { jory: 'Grateful for the news' } }],
        timeline: [{ when: 'd1 dawn', description: 'The bridge opened.' }],
      });
      engine.pipeline.proposals.set('extract-s03', { old: true });
      const result = await engine.pipeline.refreshSceneFromProse('s01');
      expect(engine.pipeline.proposals.list().filter(name => name.startsWith('extract-'))).toEqual([]);
      expect(result.commit).toBeTruthy();
      expect(store.scene('s01').prose!.body).toBe(nextFact.statement);
      expect(store.scene('s01').card.characters).toEqual(['mara']);
      expect(store.scene('s01').card.reveals).toEqual([nextFact.id]);
      expect(store.scene('s01').card.mentions).toEqual([{ character: 'mara', fact: nextFact.id }]);
      expect(store.scene('s01').card.deltas).toEqual([{ character: 'mara', learns: [nextFact.id], forgets: [] }]);
      expect(store.project.characters.get('mara')!.state.s01.feels.jory).toBe('Grateful for the news');
      expect(store.project.factGlossary.facts.filter(f => !f.draft_source)).toEqual(canon);
      expect(store.project.factGlossary.facts.find(f => f.id === oldFact.id)?.draft_source?.retired).toBe(true);
      expect(activeFacts(store.project).map(f => f.id)).toContain(nextFact.id);
      expect(Object.values(store.project.characters.get('jory')!.state).some(s => s.knows.includes(oldFact.id))).toBe(false);
      expect(store.project.timeline.events.some(e => e.description === 'The gate was sealed.')).toBe(false);
      expect(store.project.timeline.events.some(e => e.description === 'The bridge opened.')).toBe(true);
      expect(result.extraction.diff.fact_definitions).toMatchObject({ added: [nextFact.id], removed: [oldFact.id] });
      expect(store.sceneSync('s01').state).toBe('in_sync');
      store.reload();
      expect(store.scene('s01').card.characters).toEqual(['mara']);
    } finally { store.close(); }
  });

  it('refreshes the narrative card on request, leaving factual links, approval, lock and prose under host control', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      const before = structuredClone(store.scene('s03').card);
      const prose = store.scene('s03').prose!.body;
      agents.overrides.extract = async () => empty({ states: [state('mara')] });
      agents.overrides.reviseCard = async input => {
        expect(input.change).toContain(prose);
        expect(input.change).toContain('Сократи описание');
        return {
          action: 'revise', justification: 'Restated the scene', needs_decision: [],
          card: { ...input.card, title: 'The revised title', purpose: 'A new concise account.', beats: ['The actual action.'], outcome: 'The actual result.',
            reveals: ['unverified-agent-fact'], characters: ['jory'], deltas: [],
          },
        };
      };
      await engine.pipeline.refreshSceneFromProse('s03', { updateCard: true, instruction: 'Сократи описание' });
      const card = store.scene('s03').card;
      expect(card).toMatchObject({ title: 'The revised title', purpose: 'A new concise account.', beats: ['The actual action.'], outcome: 'The actual result.', status: before.status, lock: before.lock });
      expect(card.characters).toEqual(['mara']);
      expect(card.reveals).toEqual([]);
      expect(store.scene('s03').prose!.body).toBe(prose);
    } finally { store.close(); }
  });

  it('rejects a stale in-flight reading without overwriting newer prose or partial graph changes', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      agents.overrides.extract = async () => {
        store.saveProse('s03', 'A newer author edit while the model was reading.', 'author');
        return empty({ new_facts: [{ id: 'should-not-be-saved', statement: 'Old reading.' }] });
      };
      const facts = structuredClone(store.project.factGlossary);
      const card = structuredClone(store.scene('s03').card);
      await expect(engine.pipeline.refreshSceneFromProse('s03')).rejects.toThrow('Проект изменился');
      expect(store.scene('s03').prose!.body).toBe('A newer author edit while the model was reading.');
      expect(store.scene('s03').card).toEqual(card);
      expect(store.project.factGlossary).toEqual(facts);
      await expect(engine.pipeline.refreshSceneFromProse('s03', { expectedProseHash: proseHash('An older editor version') })).rejects.toThrow('Текст изменился');
    } finally { store.close(); }
  });

  it('rejects an external file edit and malformed links without writing the staged graph', async () => {
    const { dir, store, engine, agents } = await controllableFixture();
    try {
      agents.overrides.extract = async () => {
        fs.writeFileSync(path.join(dir, 'scenes/s03/prose.md'), fs.readFileSync(path.join(dir, 'scenes/s03/prose.md'), 'utf8') + '\nExternal addition.\n');
        return empty();
      };
      const facts = fs.readFileSync(path.join(dir, 'scenes/s03/facts.yaml'), 'utf8');
      await expect(engine.pipeline.refreshSceneFromProse('s03')).rejects.toThrow('Проект изменился');
      expect(fs.readFileSync(path.join(dir, 'scenes/s03/facts.yaml'), 'utf8')).toBe(facts);
      store.reload();
      agents.overrides.extract = async () => empty({ states: [{ ...state('mara'), location: 'imaginary-place' }] });
      const before = factualProject(store);
      await expect(engine.pipeline.refreshSceneFromProse('s03')).rejects.toThrow('Не удалось безопасно');
      expect(factualProject(store)).toBe(before);
    } finally { store.close(); }
  });

  it('keeps a locked card but refreshes facts, and refuses narrative revision without a model call', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      store.setSceneStatus('s03', { lock: 'card' });
      const before = structuredClone(store.scene('s03').card);
      agents.overrides.extract = async () => empty();
      const result = await engine.pipeline.refreshSceneFromProse('s03');
      expect(store.scene('s03').card).toEqual(before);
      expect(result.warnings.join(' ')).toContain('заблокированная карточка');
      const n = agents.count('extract');
      await expect(engine.pipeline.refreshSceneFromProse('s03', { updateCard: true })).rejects.toThrow('заблокирована');
      expect(agents.count('extract')).toBe(n);
    } finally { store.close(); }
  });

  it('withdraws old facts for an intentionally emptied manuscript without asking the model for invented replacements', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      const fact = { id: 'empty-draft-fact', statement: 'This will be removed.' };
      store.saveProse('s01', fact.statement, 'generated');
      initialReading(store, { new_facts: [fact], states: [state('mara', [fact.id])] });
      store.saveProse('s01', '', 'author');
      agents.overrides.extract = async () => { throw new Error('Empty prose does not need a model.'); };
      await engine.pipeline.refreshSceneFromProse('s01');
      expect(store.scene('s01').prose!.body).toBe('');
      expect(store.scene('s01').facts?.facts).toEqual([]);
      expect(store.scene('s01').card.characters).toEqual([]);
      expect(store.project.factGlossary.facts.find(f => f.id === fact.id)?.draft_source?.retired).toBe(true);
      expect(agents.count('extract')).toBe(0);
    } finally { store.close(); }
  });

  it('reopens a removed payoff and clears its obsolete scene link while preserving the obligation definition', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      const id = 'refresh-payoff';
      const obligation = store.saveObligation({ id, description: 'Mara promises to return the key.', setup_scene: 's01', payoff_scene: 's03', status: 'paid' });
      store.saveCard({ ...store.scene('s03').card, pays_off: [id] });
      store.markExtracted('s01', { ...store.scene('s01').facts, obligations: [{ id, action: 'planted' }] });
      store.markExtracted('s03', { ...store.scene('s03').facts, obligations: [{ id, action: 'paid' }] });
      agents.overrides.extract = async () => empty();
      await engine.pipeline.refreshSceneFromProse('s03');
      expect(store.project.obligations.get(id)).toMatchObject({ status: 'open', description: obligation.description, setup_scene: 's01' });
      expect(store.project.obligations.get(id)?.payoff_scene).not.toBe('s03');
      expect(store.scene('s03').card.pays_off).toEqual([]);
    } finally { store.close(); }
  });

  it('withdraws removed death, location and relationship effects, preserving author overrides and later independent evidence', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      const baseline = structuredClone(store.project.characters.get('jory')!.state.s01);
      store.saveProse('s01', 'Jory died on the quay, furious at Mara.', 'generated');
      initialReading(store, { states: [{ ...state('jory'), alive: false, location: 'quay', wants: 'Remain on the quay', feels: { mara: 'furious' } }] });
      const changed = structuredClone(store.project.characters.get('jory')!.state.s01);
      const jory = store.project.characters.get('jory')!;
      store.saveCharacterState('jory', { ...jory.state, s02: { ...changed, wants: 'An independent author override' }, s03: changed });
      // A later actual reading independently confirms these same values.
      store.markExtracted('s03', { ...store.scene('s03').facts, state_effects: { jory: [
        { field: 'alive', before: true, after: false }, { field: 'location', before: 'harbour', after: 'quay' },
        { field: 'feels', character: 'mara', before: null, after: 'furious' },
      ] } });
      store.saveProse('s01', 'Mara waits alone.', 'author');
      agents.overrides.extract = async () => empty({ states: [state('mara')] });
      await engine.pipeline.refreshSceneFromProse('s01');
      const states = store.project.characters.get('jory')!.state;
      expect(states.s01.alive).toBe(baseline.alive);
      expect(states.s01.location).toBe(baseline.location);
      expect(states.s01.feels.mara).toBe(baseline.feels.mara);
      expect(states.s02.alive).toBe(baseline.alive);
      expect(states.s02.location).toBe(baseline.location);
      expect(states.s02.feels.mara).toBe(baseline.feels.mara);
      expect(states.s02.wants).toBe('An independent author override');
      expect(states.s03).toMatchObject({ alive: false, location: 'quay', feels: { mara: 'furious' } });
      expect(store.scene('s01').facts?.state_effects?.jory).toBeUndefined();
    } finally { store.close(); }
  });

  it('withdraws a legacy explicit death without touching unrelated initial character state', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      const old = store.project.characters.get('jory')!.state;
      store.saveCharacterState('jory', { ...old, s01: { ...old.s01, alive: false, wants: 'An authored starting goal', feels: { mara: 'An authored relationship' } } });
      store.markExtracted('s01', { facts: [{ subject: 'jory', predicate: 'dies', object: 'true', confidence: 1 }] });
      store.saveProse('s01', 'Mara waits alone.', 'author');
      agents.overrides.extract = async () => empty({ states: [state('mara')] });
      await engine.pipeline.refreshSceneFromProse('s01');
      expect(store.project.characters.get('jory')!.state.s01).toMatchObject({ alive: true, wants: 'An authored starting goal', feels: { mara: 'An authored relationship' } });
    } finally { store.close(); }
  });

  it('removes a discarded scene link from a shared generated event but keeps history and author-named events', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      initialReading(store, { timeline: [{ when: 'd1 dawn', description: 'A generated shared event.' }] });
      const timeline = structuredClone(store.project.timeline);
      timeline.events.find(e => e.description === 'A generated shared event.')!.scenes.push('s02');
      timeline.events.push({ id: 'author-event', when: 'd1 dawn', description: 'A manually placed historical event.', scenes: ['s01', 's02'] });
      store.saveTimeline(timeline);
      agents.overrides.extract = async () => empty();
      await engine.pipeline.refreshSceneFromProse('s01');
      expect(store.project.timeline.events.find(e => e.description === 'A generated shared event.')?.scenes).toEqual(['s02']);
      expect(store.project.timeline.events.find(e => e.id === 'author-event')?.scenes).toEqual(['s01', 's02']);
    } finally { store.close(); }
  });

  it('reports ignored model references and keeps unrelated canonical contradictions visible', async () => {
    const { store, engine, agents } = await controllableFixture();
    try {
      agents.overrides.extract = async () => empty({
        states: [state('not-a-cast-member')],
        contradictions: [{ field: 'canon.calendar', card_says: 'Winter', prose_says: 'The current text says summer.' }],
      });
      const result = await engine.pipeline.refreshSceneFromProse('s03');
      expect(result.warnings.join(' ')).toContain('not-a-cast-member');
      expect(store.scene('s03').facts?.unattributed?.join(' ')).toContain('not-a-cast-member');
      expect(store.scene('s03').facts?.contradictions).toEqual([{ field: 'canon.calendar', card_says: 'Winter', prose_says: 'The current text says summer.' }]);
    } finally { store.close(); }
  });

  it('rolls back graph files if publishing the history entry fails', async () => {
    const { dir, store, engine, agents } = await controllableFixture();
    try {
      agents.overrides.extract = async () => empty({ states: [state('mara')] });
      const before = factualProject(store);
      const card = fs.readFileSync(path.join(dir, 'scenes/s03/card.yaml'), 'utf8');
      const commit = store.repo.commit.bind(store.repo);
      vi.spyOn(store.repo, 'commit').mockImplementationOnce((message, opts) => commit(message, opts))
        .mockRejectedValueOnce(new Error('Simulated disk failure'));
      await expect(engine.pipeline.refreshSceneFromProse('s03')).rejects.toThrow('Simulated disk failure');
      expect(factualProject(store)).toBe(before);
      expect(fs.readFileSync(path.join(dir, 'scenes/s03/card.yaml'), 'utf8')).toBe(card);
    } finally { store.close(); }
  });

  it('can stage and replay a reading inside a linked project edit without any model or file writes during replay', async () => {
    const { dir, store, agents } = await controllableFixture();
    try {
      agents.overrides.extract = async () => empty({ states: [state('mara')] });
      const original = fs.readFileSync(path.join(dir, 'scenes/s03/card.yaml'), 'utf8');
      const preview = store.preview();
      const result = await stageSceneRefresh(preview, agents, 's03');
      expect(fs.readFileSync(path.join(dir, 'scenes/s03/card.yaml'), 'utf8')).toBe(original);
      const replay = store.preview();
      const applied = applySceneRefresh(replay, result.reading);
      expect(applied.change.after).toEqual(result.change.after);
      expect(factualProject(replay)).toBe(factualProject(preview));
      expect(agents.count('extract')).toBe(1);
    } finally { store.close(); }
  });
});
