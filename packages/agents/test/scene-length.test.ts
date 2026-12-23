import { describe, expect, it } from 'vitest';
import { loadProject, ReviseProseInput, WriterInput, writerContext } from '@quillgon/core';
import { writer } from '../src/agents/writer/index.js';
import { reviseProse } from '../src/agents/reviser/index.js';
import { fixtureEngine } from './helpers.js';

describe('author-selected short scenes', () => {
  it('persists the preference, overrides only this scene and returns to the book allocation', async () => {
    const { store, dir } = await fixtureEngine();
    try {
      store.updateBook({ target_words: 48000, writing: {
        ...store.book.writing, variable_lengths: true, scene_weights: { s03: 3 },
      } });
      const card = structuredClone(store.scene('s03').card);
      const before = store.scene('s03').prose!.body;
      const bookTarget = writerContext(store.project, 's03', null).target_words;
      const neighbourTarget = writerContext(store.project, 's04', null).target_words;
      expect(bookTarget).toBeGreaterThan(900);
      expect(card.length).toBeUndefined();

      store.saveCard({ ...card, length: 'short' });
      const reopened = loadProject(dir).project;
      expect(reopened.scenes.get('s03')!.card.length).toBe('short');
      const input = WriterInput.parse(writerContext(reopened, 's03', null));
      expect(input.target_words).toBe(700);
      expect(writerContext(reopened, 's04', null).target_words).toBe(neighbourTarget);
      const prompt = writer.render(input);
      expect(prompt).toContain('500–900 слов');
      expect(prompt).toContain('ключевые этапы');
      expect(prompt).toContain('голос рассказчика');
      expect(prompt).toContain('завершённость задуманных шуток');
      expect(prompt).not.toContain(`Около ${bookTarget} слов`);
      expect(store.scene('s03').prose!.body).toBe(before);

      store.saveCard(card);
      expect(writerContext(loadProject(dir).project, 's03', null).target_words).toBe(bookTarget);
      expect(writer.render(writerContext(store.project, 's03', null))).not.toContain('500–900 слов');
    } finally { store.close(); }
  });

  it('passes the saved preference through regeneration and keeps an over-target response intact for review', async () => {
    let captured: ReviseProseInput | undefined;
    const proposal = 'A complete sentence with the narrator still present. '.repeat(130).trim();
    const { store, engine, agents } = await fixtureEngine({ reviseProse: async (input) => {
      captured = input;
      return { prose: proposal, summary: 'A complete proposal.', needs_decision: [] };
    } });
    try {
      store.markInSync('s03');
      const before = store.scene('s03').prose!.body;
      store.saveCard({ ...store.scene('s03').card, length: 'short' });
      const result = await engine.pipeline.regenerate('s03', 'minimal');
      const input = ReviseProseInput.parse(captured);
      expect(input.new_card.length).toBe('short');
      expect(input.old_prose).toBe(before);
      const prompt = reviseProse.render(input);
      expect(prompt).toContain('500–900 слов');
      expect(prompt).toContain('прежней длинной версии');
      expect(prompt).toContain('завершённость задуманных шуток');
      expect(result.after).toBe(proposal);
      expect(store.scene('s03').prose!.body).toBe(before);
      expect(agents.count('reviseProse')).toBe(1);
    } finally { store.close(); }
  });
});
