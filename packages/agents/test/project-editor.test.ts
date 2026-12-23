import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  applyProjectProseEdits, Engine, ExtractOutput, GraphStore, ProjectEditKind, ProjectEditOutput, ProjectEditPatch,
  type AgentSuite, type ProjectEditInput, type ProjectEditSelection,
} from '@quillgon/core';
import { ModelAdapter, ModelSuite, OfflineSuite, nativeSchema, stripInventedNulls, type Backend, type RawRequest } from '../src/index.js';
import { fixtureEngine, fixtureExtractor } from './helpers.js';

const target = (kind: ProjectEditSelection['kind'], id: string, create = false): ProjectEditSelection => ({ kind, id, create });
const planned = (targets: ProjectEditSelection[], edits: unknown[], questions: string[] = []): NonNullable<AgentSuite['projectEdit']> => async i => ProjectEditOutput.parse(i.phase === 'select'
  ? { summary: 'Прочитаю указанные объекты.', targets }
  : { summary: 'Подготовлены связанные изменения.', edits, needs_decision: questions });

type JsonSchemaNode = Record<string, unknown> & {
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
  $defs?: Record<string, JsonSchemaNode>;
};

describe('project editing by an author instruction', () => {
  it.each(['nullable', 'responses'] as const)('sends a complete %s response schema with supported keywords and disjoint anyOf branches', dialect => {
    const schema = nativeSchema(z.toJSONSchema(ProjectEditOutput), dialect) as JsonSchemaNode | undefined;
    expect(schema).toBeTruthy();
    expect(schema!.type).toBe('object');
    const allowed = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'anyOf', 'enum', 'const', 'title', 'description', '$defs', '$ref', 'minItems']);
    if (dialect === 'responses') for (const key of ['minimum', 'maximum', 'maxItems']) allowed.add(key);
    // Visit schema nodes, not property-name dictionaries or enum values. This
    // checks the actual provider payload, including every nested patch shape.
    function check(node: JsonSchemaNode, address: string) {
      expect(Object.keys(node).filter(key => !allowed.has(key)), address).toEqual([]);
      if (node.type === 'object') {
        expect(node.additionalProperties, address).toBe(false);
        expect(node.required, address).toEqual(Object.keys(node.properties!));
      }
      for (const [key, child] of Object.entries(node.properties ?? {})) check(child, `${address}.properties.${key}`);
      if (node.items) check(node.items, `${address}.items`);
      for (const [i, child] of (node.anyOf ?? []).entries()) check(child, `${address}.anyOf[${i}]`);
      for (const [key, child] of Object.entries(node.$defs ?? {})) check(child, `${address}.$defs.${key}`);
    }
    check(schema!, '$');
    const edit = schema!.properties!.edits.items!;
    expect(Object.keys(edit)).toEqual(['anyOf']);
    expect(edit.anyOf!.map(branch => branch.properties!.kind.const)).toEqual(ProjectEditKind.options);
  });

  it.each([
    ['character', { background: 'Only this background changes.' }],
    ['voice', { notes: 'Only this note changes.' }],
    ['chapter', { summary: 'Only this summary changes.' }],
    ['card', { purpose: 'Only this purpose changes.' }],
    ['fact', { statement: 'Only this definition changes.' }],
    ['thread', { description: 'Only this relationship description changes.' }],
    ['plot_point', { description: 'Only this event description changes.' }],
    ['location', { description: 'Only this place description changes.' }],
    ['intent', { notes: 'Only this author note changes.' }],
  ])('keeps omitted %s patch fields absent across validation and strict model schemas', (kind, patch) => {
    const raw = { kind, id: 'existing', patch };
    const parsed = ProjectEditPatch.parse(raw);
    expect('patch' in parsed && parsed.patch).toEqual(patch);
    // Both output validation and saved-proposal validation parse patches again.
    const twice = ProjectEditPatch.parse(JSON.parse(JSON.stringify(parsed)));
    expect('patch' in twice && twice.patch).toEqual(patch);
    const json = z.toJSONSchema(ProjectEditOutput) as unknown as JsonSchemaNode;
    const branch = json.properties!.edits.items!.anyOf!.find(b => b.properties!.kind.const === kind)!;
    expect(branch).toBeTruthy();
    const properties = branch.properties!.patch.properties!;
    // OpenAI/Codex require every optional property to be returned as null when
    // absent. Restore omission using the actual union branch, not the first one.
    const strictPatch = { ...Object.fromEntries(Object.keys(properties).map(k => [k, null])), ...patch as object };
    const expected = ProjectEditOutput.parse({ edits: [raw] });
    const restored = ProjectEditOutput.parse(stripInventedNulls({ ...expected, edits: [{ ...parsed, patch: strictPatch }] }, json));
    expect(restored).toEqual(expected);
    expect(Object.values(properties).every(p => !!p && typeof p === 'object' && !Object.hasOwn(p, 'default'))).toBe(true);
  });

  it('preserves prose deletion and explicit nullable-field clears through a complete strict response', () => {
    const json = z.toJSONSchema(ProjectEditOutput) as unknown as JsonSchemaNode;
    const expected = ProjectEditOutput.parse({ edits: [
      { kind: 'prose', id: 's01', edits: [{ find: 'Delete this exact passage.', replace: '' }] },
      { kind: 'character', id: 'mara', patch: {}, clear: ['living'] },
      { kind: 'thread', id: 'mara-jory', patch: {}, clear: ['setup_scene', 'payoff_scene', 'setup_chapter', 'payoff_chapter'] },
    ] });
    const strictEdits = expected.edits.map(edit => {
      if (!('patch' in edit)) return edit;
      const branch = json.properties!.edits.items!.anyOf!.find(b => b.properties!.kind.const === edit.kind)!;
      return { ...edit, patch: Object.fromEntries(Object.keys(branch.properties!.patch.properties!).map(key => [key, null])) };
    });
    expect(ProjectEditOutput.parse(stripInventedNulls({ ...expected, edits: strictEdits }, json))).toEqual(expected);
  });

  it('changes only the requested field of every entity while preserving all other stored values', async () => {
    const { store, engine, agents } = await fixtureEngine();
    const pp = [...store.project.plotPoints.values()][0];
    store.savePlotPoint({ ...pp, locked: false, position: { act: 2 }, involves: ['mara', 'jory'], threads: ['mara-jory'] });
    const before = {
      card: structuredClone(store.scene('s01').card),
      bio: structuredClone(store.project.characters.get('mara')!.bio),
      voice: structuredClone(store.project.characters.get('mara')!.voice),
      state: structuredClone(store.project.characters.get('mara')!.state),
      chapter: structuredClone(store.project.structure.acts[0].chapters[0]),
      thread: structuredClone(store.project.threads.get('mara-jory')!),
      plot: structuredClone(store.project.plotPoints.get(pp.id)!),
      location: structuredClone(store.project.locations.locations.find(l => l.id === 'harbour')!),
      fact: structuredClone(store.project.factGlossary.facts.find(f => f.id === 'walter-drowned')!),
      intent: structuredClone(store.project.intent),
      prose: store.scene('s01').prose!.body,
    };
    agents.projectEdit = planned([
      target('card', 's01'), target('character', 'mara'), target('voice', 'mara'), target('chapter', 'ch-1'),
      target('thread', 'mara-jory'), target('plot_point', pp.id), target('location', 'harbour'), target('fact', 'walter-drowned'), target('intent', 'book'),
    ], [
      { kind: 'card', id: 's01', patch: { purpose: 'A new purpose.' } },
      { kind: 'character', id: 'mara', patch: { background: 'A new background.' } },
      { kind: 'voice', id: 'mara', patch: { notes: 'A new voice note.' } },
      { kind: 'chapter', id: 'ch-1', patch: { summary: 'A new summary.' } },
      { kind: 'thread', id: 'mara-jory', patch: { description: 'A new relationship description.' } },
      { kind: 'plot_point', id: pp.id, patch: { description: 'A new event description.' } },
      { kind: 'location', id: 'harbour', patch: { description: 'A new place description.' } },
      { kind: 'fact', id: 'walter-drowned', patch: { statement: 'An explicit corrected author fact.' } },
      { kind: 'intent', id: 'book', patch: { notes: 'An added author note.' } },
    ]);
    const preview = await engine.projectEditor.propose('Внеси перечисленные адресные правки.');
    expect(preview.changes).toHaveLength(9);
    await engine.projectEditor.apply(preview.id);
    expect(store.scene('s01').card).toEqual({ ...before.card, purpose: 'A new purpose.' });
    expect(store.project.characters.get('mara')!.bio).toEqual({ ...before.bio, background: 'A new background.' });
    expect(store.project.characters.get('mara')!.voice).toEqual({ ...before.voice, notes: 'A new voice note.' });
    expect(store.project.characters.get('mara')!.state).toEqual(before.state);
    expect(store.project.structure.acts[0].chapters[0]).toEqual({ ...before.chapter, summary: 'A new summary.' });
    expect(store.project.threads.get('mara-jory')).toEqual({ ...before.thread, description: 'A new relationship description.' });
    expect(store.project.plotPoints.get(pp.id)).toEqual({ ...before.plot, description: 'A new event description.' });
    expect(store.project.locations.locations.find(l => l.id === 'harbour')).toEqual({ ...before.location, description: 'A new place description.' });
    expect(store.project.factGlossary.facts.find(f => f.id === 'walter-drowned')).toEqual({ ...before.fact, statement: 'An explicit corrected author fact.' });
    expect(store.project.intent).toEqual({ ...before.intent, notes: 'An added author note.' });
    expect(store.scene('s01').prose!.body).toBe(before.prose);
    store.close();
  });

  it('clears nullable fields only with an explicit typed clear list', async () => {
    const { store, engine, agents } = await fixtureEngine();
    const c = store.project.characters.get('mara')!;
    store.saveCharacter({ bio: { ...c.bio, living: true } });
    const bio = structuredClone(store.project.characters.get('mara')!.bio);
    const thread = structuredClone(store.project.threads.get('mara-jory')!);
    agents.projectEdit = planned([target('character', 'mara'), target('thread', 'mara-jory')], [
      { kind: 'character', id: 'mara', patch: {}, clear: ['living'] },
      { kind: 'thread', id: 'mara-jory', patch: {}, clear: ['payoff_scene'] },
    ]);
    const preview = await engine.projectEditor.propose('Убери фиксированное завершение линии и отметку о том, жив ли персонаж.');
    expect(store.project.threads.get('mara-jory')).toEqual(thread);
    await engine.projectEditor.apply(preview.id);
    expect(store.project.characters.get('mara')!.bio).toEqual({ ...bio, living: null });
    expect(store.project.threads.get('mara-jory')).toEqual({ ...thread, payoff_scene: null });
    expect(ProjectEditPatch.safeParse({ kind: 'thread', id: 'mara-jory', patch: {}, clear: ['id'] }).success).toBe(false);
    expect(ProjectEditPatch.safeParse({ kind: 'thread', id: 'mara-jory', patch: { payoff_scene: null } }).success).toBe(false);
    store.close();
  });

  it('reads selected sources, previews actual project changes and applies one undoable batch without a second model call', async () => {
    const targets = [target('chapter', 'ch-1'), target('character', 'mara'), target('voice', 'mara'),
      target('fact', 'new-letter', true), target('thread', 'mara-letter', true), target('plot_point', 'pp-letter', true), target('card', 's01')];
    const { store, engine, agents, dir } = await fixtureEngine({ projectEdit: planned(targets, [
      { kind: 'chapter', id: 'ch-1', patch: { summary: 'Возвращение и письмо.' } },
      { kind: 'character', id: 'mara', patch: { background: 'She keeps the unopened letter.' } },
      { kind: 'voice', id: 'mara', patch: { notes: 'She leaves room for an answer.' } },
      { kind: 'fact', id: 'new-letter', patch: { statement: 'Mara keeps an unopened letter.', characters: ['mara'] } },
      { kind: 'thread', id: 'mara-letter', patch: { title: 'The letter', kind: 'relationship', description: 'Trust and a letter.', setup_scene: 's01' } },
      { kind: 'plot_point', id: 'pp-letter', patch: { title: 'Letter', description: 'Mara decides to read.', involves: ['mara'], threads: ['mara-letter'] } },
      { kind: 'card', id: 's01', patch: { purpose: 'Wait for an answer.', threads_touched: ['mara-jory', 'mara-letter'], plot_points: ['pp-drowning', 'pp-letter'] } },
    ]) });
    const before = store.scene('s01').prose!.body;
    const originalBio = structuredClone(store.project.characters.get('mara')!.bio);
    const originalChapter = structuredClone(store.project.structure.acts[0].chapters[0]);
    const head = await store.repo.head();
    const preview = await engine.projectEditor.propose('Уточни первую главу, героиню и связанные опоры.', { kind: 'chapter', id: 'ch-1' });
    expect(await store.repo.head()).toBe(head);
    expect(store.project.characters.get('mara')!.bio).toEqual(originalBio);
    expect(preview.changes).toHaveLength(7);
    expect(preview.focus).toEqual({ kind: 'chapter', id: 'ch-1' });
    const inputs = agents.calls.filter(c => c.method === 'projectEdit').map(c => c.input as ProjectEditInput);
    expect(inputs).toHaveLength(2);
    expect(inputs[0].documents).toEqual([]);
    expect(inputs[1].documents.map(t => [t.kind, t.id])).toEqual(targets.map(t => [t.kind, t.id]));
    expect(inputs[1].documents.find(t => t.kind === 'character')!.content).toContain(originalBio.name);
    expect(inputs[1].context).toContain(store.scene('s01').prose!.body);
    expect(inputs[1].context).toContain(store.scene('s02').prose!.body);
    expect(inputs[0].inventory.find(t => t.kind === 'fact' && t.id === 'walter-drowned')?.references).toContain('сцена s01');
    expect(inputs[1].inventory.some(t => t.id === 's12')).toBe(true);
    // Resuming in a new engine proves the proposal does not rely on an in-memory closure.
    const reopened = GraphStore.open(dir, { memoryIndex: true });
    const resumed = new Engine(reopened, new OfflineSuite());
    expect(resumed.projectEditor.current()?.id).toBe(preview.id);
    const saved = await resumed.projectEditor.apply(preview.id);
    expect(saved.changes).toBe(7);
    expect(saved.commit).toBeTruthy();
    expect(resumed.projectEditor.current()).toBeNull();
    const chapter = reopened.project.structure.acts[0].chapters[0];
    expect(chapter).toEqual({ ...originalChapter, summary: 'Возвращение и письмо.' });
    expect(reopened.scene('s01').card.status).toBe('approved');
    expect(reopened.scene('s01').card.lock).toBe('none');
    expect(reopened.scene('s01').prose!.body).toBe(before);
    expect(reopened.project.characters.get('mara')!.bio.name).toBe(originalBio.name);
    expect(reopened.project.factGlossary.facts.find(f => f.id === 'new-letter')?.characters).toEqual(['mara']);
    expect(reopened.errors()).toEqual([]);
    await reopened.revertCommits([saved.commit!], 'Undo project instruction');
    reopened.reload();
    expect(reopened.project.characters.get('mara')!.bio).toEqual(originalBio);
    expect(reopened.project.structure.acts[0].chapters[0]).toEqual(originalChapter);
    expect(reopened.project.threads.has('mara-letter')).toBe(false);
    reopened.close(); store.close();
  });

  it('stages prose and its refreshed facts together; apply replays the saved reading without paid calls', async () => {
    const { engine, store, agents } = await fixtureEngine();
    const original = store.scene('s01').prose!.body;
    agents.projectEdit = planned([target('prose', 's01')], [{ kind: 'prose', id: 's01', edits: [{ find: original.slice(0, 100), replace: 'The new opening. ' + original.slice(0, 100) }] }]);
    const extract = vi.fn(fixtureExtractor(store));
    agents.extract = extract;
    const preview = await engine.projectEditor.propose('Добавь новую первую фразу.', { kind: 'prose', id: 's01' });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0][0].prose).toContain('The new opening.');
    expect(store.scene('s01').prose!.body).toBe(original);
    expect(preview.changes.some(c => c.target.kind === 'scene_facts')).toBe(true);
    const applied = await engine.projectEditor.apply(preview.id);
    expect(applied.scenes).toEqual(['s01']);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(store.scene('s01').prose!.body).toContain('The new opening.');
    expect(store.sceneSync('s01').state).toBe('in_sync');
    expect(store.scene('s01').facts!.extracted_from).toBe(store.scene('s01').prose!.meta.last_extracted);
    store.close();
  });

  it('can clear prose explicitly and withdraw its draft facts in the same preview', async () => {
    const { store, engine, agents } = await fixtureEngine();
    const original = store.scene('s01').prose!.body;
    store.replaceDraftFacts('s01', [{ id: 'to-be-withdrawn', statement: 'An old event.' }]);
    agents.projectEdit = planned([target('prose', 's01')], [{ kind: 'prose', id: 's01', edits: [{ find: original, replace: '' }] }]);
    agents.extract = async () => { throw new Error('Empty text must not need a model reading'); };
    const preview = await engine.projectEditor.propose('Удали весь текст этого черновика.', { kind: 'prose', id: 's01' });
    expect(preview.changes.find(c => c.target.kind === 'prose')?.after).toBe('');
    expect(store.scene('s01').prose!.body).toBe(original);
    await engine.projectEditor.apply(preview.id);
    expect(store.scene('s01').prose!.body).toBe('');
    expect(store.scene('s01').facts!.facts).toEqual([]);
    expect(store.project.factGlossary.facts.find(f => f.id === 'to-be-withdrawn')?.draft_source?.retired).toBe(true);
    store.close();
  });

  it('honours independent card and prose locks and invalidates readings based on old cards', async () => {
    const { store, engine, agents } = await fixtureEngine();
    const original = store.scene('s01').prose!.body;
    store.saveCard({ ...store.scene('s01').card, lock: 'prose' });
    agents.projectEdit = planned([target('card', 's01')], [{ kind: 'card', id: 's01', patch: { purpose: 'A new purpose.' } }]);
    engine.pipeline.proposals.set('extract-s01', { old: 'A reading based on the old card, with unchanged prose.' });
    const preview = await engine.projectEditor.propose('Уточни цель карточки.');
    await engine.projectEditor.apply(preview.id);
    expect(store.scene('s01').card.purpose).toBe('A new purpose.');
    expect(store.scene('s01').card.lock).toBe('prose');
    expect(store.scene('s01').prose!.body).toBe(original);
    expect(engine.pipeline.proposals.get('extract-s01')).toBeNull();

    store.saveCard({ ...store.scene('s01').card, lock: 'card' });
    const before = structuredClone(store.scene('s01').card);
    agents.projectEdit = planned([target('prose', 's01')], [{ kind: 'prose', id: 's01', edits: [{ find: original, replace: original + '\nA new line.' }] }]);
    agents.extract = fixtureExtractor(store);
    const text = await engine.projectEditor.propose('Добавь строку в текст.');
    await engine.projectEditor.apply(text.id);
    expect(store.scene('s01').card).toEqual(before);
    expect(store.scene('s01').prose!.body).toContain('A new line.');
    store.close();
  });

  it('preserves a concurrent saved or external edit and never applies an old preview', async () => {
    const setup = async () => fixtureEngine({ projectEdit: planned([target('chapter', 'ch-1')], [{ kind: 'chapter', id: 'ch-1', patch: { summary: 'New plan.' } }]) });
    for (const external of [false, true]) {
      const { engine, store, dir } = await setup();
      const preview = await engine.projectEditor.propose('Уточни описание первой главы.');
      if (external) fs.appendFileSync(path.join(dir, 'characters/mara/bio.md'), '\nAn external edit.\n');
      else store.saveProse('s02', store.scene('s02').prose!.body + '\nA new author line.', 'author');
      expect(engine.projectEditor.current()?.stale).toBe(true);
      await expect(engine.projectEditor.apply(preview.id)).rejects.toThrow(/изменился/);
      expect(store.project.structure.acts[0].chapters[0].summary).toBe('');
      expect(engine.projectEditor.current()?.id).toBe(preview.id);
      store.close();
    }
  });

  it('does not publish partial edits when a later prose extraction fails', async () => {
    const { store, engine, agents } = await fixtureEngine();
    const old = store.scene('s01').prose!.body;
    agents.projectEdit = planned([target('chapter', 'ch-1'), target('prose', 's01')], [
      { kind: 'chapter', id: 'ch-1', patch: { summary: 'Changed.' } },
      { kind: 'prose', id: 's01', edits: [{ find: old, replace: old + '\nThe letter fell.' }] },
    ]);
    agents.extract = async () => { throw new Error('Simulated provider error'); };
    await expect(engine.projectEditor.propose('Исправь главу и текст.')).rejects.toThrow(/provider error/);
    expect(store.project.structure.acts[0].chapters[0].summary).toBe('');
    expect(store.scene('s01').prose!.body).toBe(old);
    expect(engine.projectEditor.current()).toBeNull();
    store.close();
  });

  it('rejects unknown references, unopened targets, changed IDs, overlapping spans and locked sources', async () => {
    const { store, engine, agents } = await fixtureEngine();
    const old = structuredClone(store.scene('s01').card);
    agents.projectEdit = planned([target('card', 's01')], [{ kind: 'card', id: 's01', patch: { characters: ['not-a-person'] } }]);
    await expect(engine.projectEditor.propose('Исправь карточку.')).rejects.toThrow(/неверные ссылки/);
    expect(store.scene('s01').card).toEqual(old);
    agents.projectEdit = planned([target('chapter', 'ch-1')], [{ kind: 'chapter', id: 'ch-2', patch: { summary: 'Unexpected.' } }]);
    await expect(engine.projectEditor.propose('Первая глава.')).rejects.toThrow(/прочитанным/);
    expect(ProjectEditPatch.safeParse({ kind: 'card', id: 's01', patch: { id: 's99' } }).success).toBe(false);
    expect(ProjectEditPatch.safeParse({ kind: 'card', id: 's01', patch: { lock: 'none' } }).success).toBe(false);
    expect(() => applyProjectProseEdits('A little book', [{ find: 'little', replace: 'new' }, { find: 'little book', replace: 'letter' }])).toThrow(/пересекаются/);
    expect(() => applyProjectProseEdits('a a', [{ find: 'a', replace: 'b' }])).toThrow(/несколько раз/);
    store.saveCard({ ...old, lock: 'card' });
    agents.projectEdit = planned([target('card', 's01')], [{ kind: 'card', id: 's01', patch: { purpose: 'Changed.' } }]);
    await expect(engine.projectEditor.propose('Исправь карточку.')).rejects.toThrow(/закреплён/);
    expect(store.scene('s01').card.purpose).toBe(old.purpose);
    store.close();
  });

  it('holds unresolved author decisions without quietly applying the decidable subset', async () => {
    const { store, engine } = await fixtureEngine({ projectEdit: planned([target('chapter', 'ch-1')],
      [{ kind: 'chapter', id: 'ch-1', patch: { summary: 'Chosen anyway.' } }], ['Письмо пришло до встречи или после?']) });
    const preview = await engine.projectEditor.propose('Перенеси письмо и уточни встречу.');
    expect(preview.questions).toHaveLength(1);
    expect(preview.changes).toEqual([]);
    await expect(engine.projectEditor.apply(preview.id)).rejects.toThrow(/уточните/);
    expect(store.project.structure.acts[0].chapters[0].summary).toBe('');
    engine.projectEditor.discard(preview.id);
    expect(engine.projectEditor.current()).toBeNull();
    store.close();
  });

  it('promotes an explicit author fact correction, retires draft facts and refuses dangling canonical fact deletion', async () => {
    const { store, engine, agents } = await fixtureEngine();
    store.replaceDraftFacts('s01', [{ id: 'draft-letter', statement: 'A green letter.' }, { id: 'draft-removed', statement: 'A bird.' }]);
    agents.projectEdit = planned([target('fact', 'draft-letter'), target('fact', 'draft-removed')], [
      { kind: 'fact', id: 'draft-letter', patch: { statement: 'A blue letter.' } },
      { kind: 'fact', id: 'draft-removed', remove: true, patch: {} },
    ]);
    const preview = await engine.projectEditor.propose('Письмо синее, прежнюю птицу убери.');
    expect(preview.warnings).toHaveLength(2);
    await engine.projectEditor.apply(preview.id);
    expect(store.project.factGlossary.facts.find(f => f.id === 'draft-letter')!.draft_source).toBeUndefined();
    expect(store.project.factGlossary.facts.find(f => f.id === 'draft-removed')!.draft_source?.retired).toBe(true);
    agents.projectEdit = planned([target('fact', 'walter-drowned')], [{ kind: 'fact', id: 'walter-drowned', remove: true, patch: {} }]);
    await expect(engine.projectEditor.propose('Убери прежний канонический факт.')).rejects.toThrow(/используется/);
    expect(store.project.factGlossary.facts.some(f => f.id === 'walter-drowned')).toBe(true);
    store.close();
  });

  it('rolls every staged source back if the final commit fails', async () => {
    const { engine, store } = await fixtureEngine({ projectEdit: planned([target('chapter', 'ch-1'), target('character', 'mara')], [
      { kind: 'chapter', id: 'ch-1', patch: { summary: 'New summary.' } }, { kind: 'character', id: 'mara', patch: { background: 'New background.' } },
    ]) });
    const previous = structuredClone(store.project.characters.get('mara')!.bio);
    const preview = await engine.projectEditor.propose('Исправь главу и персонажа.');
    const original = store.repo.commit.bind(store.repo);
    vi.spyOn(store.repo, 'commit').mockImplementation(async (message, options) => {
      if (message.startsWith('Поручение')) throw new Error('Simulated disk failure');
      return original(message, options);
    });
    await expect(engine.projectEditor.apply(preview.id)).rejects.toThrow(/disk failure/);
    expect(store.project.structure.acts[0].chapters[0].summary).toBe('');
    expect(store.project.characters.get('mara')!.bio).toEqual(previous);
    expect(engine.projectEditor.current()?.stale).toBe(false);
    store.close();
  });

  it('routes through the real structured editor adapter with book language and only selected full sources', async () => {
    const { store } = await fixtureEngine();
    store.updateBook({ language: 'ru-RU' });
    const calls: RawRequest[] = [];
    const backend: Backend = { provider: 'openai', async call(request) {
      calls.push(request);
      const output = calls.length === 1 ? { targets: [target('chapter', 'ch-1')] } : { edits: [{ kind: 'chapter', id: 'ch-1', patch: { summary: 'Герои встречаются.' } }] };
      return { text: JSON.stringify(output), model: request.config.model, inputTokens: 10, outputTokens: 10 };
    } };
    const adapter = new ModelAdapter({ openai: backend }, () => store.book);
    const suite = new ModelSuite(adapter, { book: () => store.book, intent: () => store.project.intent, project: () => store.project });
    const engine = new Engine(store, suite);
    const preview = await engine.projectEditor.propose('Обнови описание первой главы.');
    expect(calls.map(c => c.schemaName)).toEqual(['editor.project-edit', 'editor.project-edit']);
    expect(calls.every(c => c.system.includes('на русском языке'))).toBe(true);
    expect(calls[1].messages[0].content).toContain('Прочитанные объекты для правки');
    expect(calls[1].messages[0].content).not.toContain(store.scene('s12').prose!.body);
    expect(preview.changes[0].after).toContain('Герои встречаются.');
    store.close();
  });

  it('offers honest offline exact replacement and never fabricates a completed arbitrary command', async () => {
    const { store } = await fixtureEngine();
    const engine = new Engine(store, new OfflineSuite());
    const preview = await engine.projectEditor.propose('Замени «The Calm Night» на «Возвращение».', { kind: 'chapter', id: 'ch-1' });
    expect(preview.changes).toHaveLength(1);
    await engine.projectEditor.apply(preview.id);
    expect(store.project.structure.acts[0].chapters[0].title).toBe('Возвращение');
    const vague = await engine.projectEditor.propose('Сделай всё интереснее.', { kind: 'chapter', id: 'ch-1' });
    expect(vague.changes).toEqual([]);
    expect(vague.questions[0]).toContain('подключите модель');
    store.close();
  });
});

// Every reading used by the replay remains the existing extractor contract.
it('keeps extracted data separate from project patches', () => {
  expect(ExtractOutput.safeParse({ facts: [], states: [] }).success).toBe(true);
  expect(ProjectEditPatch.safeParse({ kind: 'fact', id: 'f', patch: { draft_source: { scene: 's01', prose_hash: 'forged' } } }).success).toBe(false);
});
