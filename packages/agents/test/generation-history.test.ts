import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExtractOutput, fixScene, paths, proseHash, SupersededSceneError } from '@quillgon/core';
import { fixtureEngine } from './helpers.js';

const empty = () => ExtractOutput.parse({ facts: [], states: [] });
interface Trace {
  status: string;
  selected_variant: number;
  draft: string;
  polished: string;
  final: string;
  error: string | null;
  variants: { variant: number; prose: string; context: { card: { id: string } } }[];
  versions: { stage: string; prose: string; kept: boolean }[];
}
function trace(dir: string): Trace {
  const file = fs.readdirSync(path.join(dir, 'reports')).find(n => /^draft-s03-.*\.json$/.test(n));
  expect(file).toBeTruthy();
  return JSON.parse(fs.readFileSync(path.join(dir, 'reports', file!), 'utf8'));
}

describe('reviewable generation history', () => {
  it('checkpoints an autosaved author version before fresh regeneration replaces it', async () => {
    let checkpoint = '';
    let preserved = '';
    const { store, engine, agents } = await fixtureEngine({ extract: async () => empty() });
    const authored = store.scene('s03').prose!.body + '\n\nAn unsaved author addition must remain in history.';
    const previousHead = await store.repo.head();
    store.saveProse('s03', authored, 'author');
    agents.write = async () => {
      checkpoint = (await store.repo.head())!;
      preserved = (await store.repo.readAt(checkpoint, paths.prose('s03')))!;
      return { prose: 'A new draft from the scene plan.', needs_decision: [] };
    };
    try {
      await engine.pipeline.regenerate('s03', 'fresh');
      expect(checkpoint).not.toBe(previousHead);
      expect(preserved).toContain(authored);
      expect(store.scene('s03').prose!.body).not.toContain('An unsaved author addition');
    } finally { store.close(); }
  });

  it('keeps every writer candidate and a rejected line edit with the correct selection', async () => {
    let variant = 0;
    const { store, engine, dir } = await fixtureEngine({
      write: async () => ({ prose: `Draft ${variant++}. Mara waited beside the water.`, needs_decision: [] }),
      judge: async i => ({ winner: i.a.startsWith('Draft 1') ? 'a' : 'b', reason: 'second draft' }),
      humanise: async () => ({ edits: [{ find: 'Mara waited', replace: `Mara ${'very '.repeat(60)}patiently waited`, category: 'cliche', reason: 'proposal' }] }),
      extract: async () => empty(),
    });
    try {
      await engine.pipeline.writeScene('s03', { drafts: 2, fix: false });
      const saved = trace(dir);
      expect(saved).toMatchObject({ status: 'complete', selected_variant: 1 });
      expect(saved.variants.map(v => v.variant)).toEqual([0, 1]);
      expect(saved.variants.every(v => v.context.card.id === 's03')).toBe(true);
      expect(saved.draft).toContain('Draft 1.');
      expect(saved.versions.some(v => v.stage === 'line-edit' && !v.kept && v.prose.includes('very very'))).toBe(true);
      expect(saved.final).toBe(store.scene('s03').prose!.body);
      expect(saved.final).not.toContain('very very');
    } finally { store.close(); }
  });

  it('extracts evidence from the selected polished text and records the same source hash', async () => {
    let extracted = '';
    const { store, engine, dir } = await fixtureEngine({
      write: async () => ({ prose: 'Mara was really very tired. She sat down by the water.', needs_decision: [] }),
      humanise: async () => ({ edits: [{ find: 'really very tired', replace: 'tired', category: 'cliche', reason: 'unneeded modifiers' }] }),
      judge: async i => ({ winner: i.a.includes('really very') ? 'b' : 'a', reason: 'cleaner' }),
      extract: async i => { extracted = i.prose; return empty(); },
    });
    try {
      const result = await engine.pipeline.writeScene('s03', { fix: false });
      expect(extracted).not.toContain('really very');
      expect(extracted).toBe(store.scene('s03').prose!.body);
      expect(result.extraction.prose_hash).toBe(proseHash(extracted));
      expect(trace(dir).polished).toBe(extracted);
    } finally { store.close(); }
  });

  it('preserves an author edit made while the writer is running', async () => {
    const { store, engine, agents, dir } = await fixtureEngine({ extract: async () => empty() });
    agents.write = async () => {
      store.saveProse('s03', 'The author chose a different opening.', 'author');
      return { prose: 'A generated opening.', needs_decision: [] };
    };
    try {
      const result = await engine.pipeline.writeScene('s03', { fix: false });
      expect(result.superseded).toBe(true);
      expect(store.scene('s03').prose!.body).toBe('The author chose a different opening.');
      expect(trace(dir)).toMatchObject({ status: 'superseded', draft: 'A generated opening.' });
    } finally { store.close(); }
  });

  it('retains the saved draft and failure stage when extraction fails', async () => {
    const { store, engine, dir } = await fixtureEngine({
      write: async () => ({ prose: 'A complete draft survives the failed reading.', needs_decision: [] }),
      extract: async () => { throw new Error('test extraction failed'); },
    });
    try {
      await expect(engine.pipeline.writeScene('s03', { style: false, fix: false })).rejects.toThrow('test extraction failed');
      expect(trace(dir)).toMatchObject({ status: 'failed', error: 'test extraction failed', draft: 'A complete draft survives the failed reading.' });
      expect(store.scene('s03').prose!.body).toBe(trace(dir).draft);
      expect(await store.repo.head()).toBeTruthy();
    } finally { store.close(); }
  });

  it('does not replace the author text after a delayed automatic correction', async () => {
    const { store, agents } = await fixtureEngine();
    agents.reviseProse = async () => {
      store.saveProse('s03', 'A deliberate author correction.', 'author');
      return { prose: 'An obsolete automatic correction.', summary: 'test correction', needs_decision: [] };
    };
    try {
      await expect(fixScene(store, agents, 's03', ['Correct a fact.'])).rejects.toBeInstanceOf(SupersededSceneError);
      expect(store.scene('s03').prose!.body).toBe('A deliberate author correction.');
    } finally { store.close(); }
  });

  it('saves the editor candidate before a failed judge can discard it', async () => {
    const { store, engine, dir } = await fixtureEngine({
      write: async () => ({ prose: 'Mara waited beside the water. She held a stone.', needs_decision: [] }),
      humanise: async () => ({ edits: [{ find: 'stone', replace: 'shell', category: 'cliche', reason: 'test proposal' }] }),
      judge: async () => { throw new Error('test judge interrupted'); },
      extract: async () => empty(),
    });
    try {
      await expect(engine.pipeline.writeScene('s03', { fix: false })).rejects.toThrow('test judge interrupted');
      const saved = trace(dir);
      expect(saved.status).toBe('failed');
      expect(saved.versions.some(v => v.stage === 'line-edit' && v.prose.includes('shell') && !v.kept)).toBe(true);
      expect(store.scene('s03').prose!.body).toContain('stone');
    } finally { store.close(); }
  });

  it('honours a newly applied lock and retains the unaccepted automatic correction', async () => {
    const { store, agents } = await fixtureEngine();
    const before = store.scene('s03').prose!.body;
    const candidates: string[] = [];
    agents.reviseProse = async () => {
      store.saveCard({ ...store.scene('s03').card, lock: 'prose' });
      return { prose: 'A generated correction after the lock.', summary: 'test', needs_decision: [] };
    };
    try {
      await expect(fixScene(store, agents, 's03', ['Correct a fact.'], undefined, { onCandidate: p => candidates.push(p) })).rejects.toBeInstanceOf(SupersededSceneError);
      expect(store.scene('s03').prose!.body).toBe(before);
      expect(candidates).toEqual(['A generated correction after the lock.']);
    } finally { store.close(); }
  });
});
