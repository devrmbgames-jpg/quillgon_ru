import { describe, expect, it } from 'vitest';
import {
  CardsOutput, editingReference, pickLiterarySamples, pickSamples, sceneLiterarySamples,
  writerContext, type CardsInput, type CritiqueInput,
} from '@quillgon/core';
import { ModelAdapter, ModelSuite, type Backend, type RawRequest } from '../src/index.js';
import { writer } from '../src/agents/writer/index.js';
import { fixtureEngine } from './helpers.js';

const panorama = '# Panorama\n<!-- quillgon-sample: opening comedy mystery -->\n\n'
  + 'The view travels from the kingdom to the gate. '.repeat(65)
  + '\n\n## Dialogue inside the same sample\n\nThe ruler has the last word.\n\nEND OF OPENING';
const satire = '## Council\n<!-- quillgon-sample: satire comedy -->\n\n'
  + 'The councillor explains another regulation. '.repeat(90) + '\n\nEND OF SATIRE';
const tagged = `${panorama}\n\n${satire}`;

describe('the chapter task reaches the writer', () => {
  it('keeps the complete current chapter task in the real freely prompt without leaking a future chapter', async () => {
    const { store } = await fixtureEngine();
    const structure = structuredClone(store.project.structure);
    structure.acts[0].chapters[0].summary = 'PANORAMA: kingdom → gate → dungeon → unexpected ruler. Preserve the active narrator.';
    structure.acts[0].chapters[1].summary = 'FUTURE SECRET: the witness is the murderer.';
    store.saveStructure(structure);
    const calls: RawRequest[] = [];
    const backend: Backend = {
      provider: 'openai',
      async call(req) {
        calls.push(req);
        return { text: 'The gate stood open.', model: req.config.model, inputTokens: 10, outputTokens: 5 };
      },
    };
    const suite = new ModelSuite(new ModelAdapter({ openai: backend }, () => store.book), {
      book: () => store.book, intent: () => store.project.intent, project: () => store.project,
    });
    const input = writerContext(store.project, 's01', null);
    input.plan_use = 'freely';
    await suite.write(input);
    const prompt = calls[0].messages.map((m) => m.content).join('\n');
    expect(prompt).toContain(structure.acts[0].chapters[0].summary);
    expect(prompt).toContain('Сцена 1 из 2');
    expect(prompt).toContain('ту часть задачи, которая относится к этой сцене');
    expect(prompt).not.toContain('FUTURE SECRET');
    expect(prompt).not.toContain('Вступление ведёт рассказчик');
    expect(writer.render({ ...input, plan_use: 'closely' })).toContain(structure.acts[0].chapters[0].summary);
  });

  it('recognises a regenerated opening by structure position rather than scene number', async () => {
    const { store } = await fixtureEngine();
    const structure = structuredClone(store.project.structure);
    store.saveCard({ ...store.scene('s01').card, id: 's006', narrative_mode: 'satire' });
    structure.acts[0].chapters[0].scenes[0] = 's006';
    store.saveStructure(structure);
    store.project.style.samples = tagged;
    const input = writerContext(store.project, 's006', null);
    expect(input.chapter_context?.opening).toBe(true);
    expect(input.style_samples).toContain('END OF OPENING');
    expect(input.style_samples).not.toContain('END OF SATIRE');
    const reference = editingReference(store.project, 3000, 's006');
    expect(reference).toBe(input.style_samples);
    expect(reference.length).toBeGreaterThan(3000);

    structure.acts[0].chapters[0].scenes = [];
    structure.acts[0].chapters[1].scenes = ['s006'];
    store.saveStructure(structure);
    const later = writerContext(store.project, 's006', null);
    expect(later.chapter_context?.opening).toBe(false);
    expect(later.style_samples).toContain('END OF SATIRE');
  });
});

describe('literary references follow artistic function', () => {
  it('keeps the dialogue and payoff under internal headings of the selected sample', () => {
    const opening = pickLiterarySamples(tagged, 'councillor regulation', 19, 'opening', 3000);
    expect(opening).toContain('## Dialogue inside the same sample');
    expect(opening).toContain('END OF OPENING');
    expect(opening).not.toContain('END OF SATIRE');
    expect(opening).not.toContain('quillgon-sample:');
    const selected = pickLiterarySamples(tagged, 'kingdom gate', 0, 'satire');
    expect(selected).toContain('END OF SATIRE');
    expect(selected).not.toContain('END OF OPENING');
  });

  it('retains the established scene and draft rotation for untagged samples', async () => {
    const { store } = await fixtureEngine();
    const topics = ['harbour boats', 'kitchen bread', 'train whistle', 'garden roses', 'school chalk', 'church hymn', 'market coins', 'mine lamp'];
    const raw = topics.map((topic, i) => `## Sample ${i}\n\n${`${topic} `.repeat(140)}`).join('\n\n');
    const id = 's03';
    const card = store.scene(id).card;
    const chapter = store.project.structure.acts.flatMap((act) => act.chapters).find((ch) => ch.scenes.includes(id))!;
    const query = [chapter.summary, card.title, card.purpose, ...card.beats].filter(Boolean).join('\n');
    const first = sceneLiterarySamples(store.project, id, raw, 0, 3000);
    const variant = sceneLiterarySamples(store.project, id, raw, 1, 3000);
    expect(first).toBe(pickSamples(raw, query, 2, 3000));
    expect(variant).toBe(pickSamples(raw, query, 4, 3000));
    expect(first).not.toBe(variant);
  });

  it('uses the author reference before any generated voice demonstration', async () => {
    const { store } = await fixtureEngine();
    store.project.style.samples = 'AUTHOR REFERENCE. A complete passage with a distinctive voice.';
    store.saveBook({ ...store.book, writing: {
      ...store.book.writing, use_voice: true,
      voice_direction: { direction: 'GENERATED DIRECTION', sample: 'GENERATED EXAMPLE', title: 'Trial' },
    } });
    expect(editingReference(store.project, 3000).startsWith(store.project.style.samples)).toBe(true);
    expect(editingReference(store.project, store.project.style.samples.length)).toBe(store.project.style.samples);
  });
});

function alternatives(input: CardsInput, title: string) {
  return CardsOutput.parse({ alternatives: [{
    label: 'Opening', kind: 'obvious', rationale: 'Meet the world and ruler.',
    cards: [{ id: 's099', title, pov: 'mara', characters: ['mara'], location: 'harbour',
      purpose: input.chapter.summary, beats: ['The ruler makes a decision.'], outcome: 'The ruler goes to the council.' }],
  }], needs_decision: [] });
}

describe('card-stage causal and comic review', () => {
  it('reviews candidates before selection and supplies a concrete correction for one replan', async () => {
    const calls: string[] = [];
    const { store, engine, agents } = await fixtureEngine({
      cards: async (input) => {
        calls.push('cards');
        if (input.revise.length) {
          expect(input.revise.join(' ')).toContain('unmotivated shoe trick');
          return alternatives(input, 'A purposeful refusal');
        }
        return alternatives(input, 'The hidden shoe');
      },
      critique: async (input) => {
        calls.push('critique');
        expect(input.level).toBe('cards');
        expect(input.plan).toContain('MAGICAL GOVERNANCE OF TEN WORLDS');
        expect(input.plan).toContain('PANORAMIC COMIC INTRODUCTION');
        return { findings: [{ kind: 'other', where: 'Opening / s099', evidence: 'unmotivated shoe trick',
          suggestion: 'Tie the refusal and the attendant response to the council.', severity: 'high' }], strengths: [] };
      },
    });
    store.saveBook({ ...store.book, language: 'ru-RU', writing: { ...store.book.writing, use_character_profiles: true } });
    const bio = store.project.characters.get('mara')!.bio;
    store.saveCharacter({ bio: { ...bio, background: 'MAGICAL GOVERNANCE OF TEN WORLDS' } });
    const structure = structuredClone(store.project.structure);
    structure.acts[0].chapters[0].summary = 'PANORAMIC COMIC INTRODUCTION';
    store.saveStructure(structure);
    const ch = structure.acts[0].chapters[0];
    const before = [...ch.scenes];
    const out = await engine.pipeline.proposeCards(ch.id);
    expect(calls).toEqual(['cards', 'critique', 'cards']);
    expect(agents.count('critique')).toBe(1);
    expect(out.review).toMatchObject({ replanned: true, findings: [{ evidence: 'unmotivated shoe trick' }] });
    expect(out.alternatives[0].cards[0].title).toBe('A purposeful refusal');
    expect(store.project.structure.acts[0].chapters[0].scenes).toEqual(before);
    expect(store.readReport(`cards-review-${ch.id}.json`)).toContain('The hidden shoe');
  });

  it('keeps the proposed cards available when the critic is unavailable', async () => {
    const { store, engine, agents } = await fixtureEngine({
      cards: async (input) => alternatives(input, 'Usable opening'),
      critique: async () => { throw new Error('critic unavailable'); },
    });
    store.saveBook({ ...store.book, language: 'ru-RU', writing: { ...store.book.writing, use_character_profiles: true } });
    const chapter = engine.pipeline.chapters()[0].id;
    const out = await engine.pipeline.proposeCards(chapter);
    expect(out.alternatives[0].cards[0].title).toBe('Usable opening');
    expect(out.review).toMatchObject({ replanned: false, error: 'Error: critic unavailable' });
    expect(agents.count('cards')).toBe(1);
    expect(engine.pipeline.proposals.get(`cards-${chapter}`)).toEqual(out);
  });

  it('supplies approved biographies to a manual card review, including a POV absent from the participant list', async () => {
    let seen: CritiqueInput | undefined;
    const { store, engine } = await fixtureEngine({ critique: async (input) => {
      seen = input;
      return { findings: [], strengths: [] };
    } });
    store.saveBook({ ...store.book, writing: { ...store.book.writing, use_character_profiles: true } });
    const card = store.scene('s01').card;
    const bio = store.project.characters.get(card.pov)!.bio;
    store.saveCharacter({ bio: { ...bio, background: 'ESTABLISHED RULER RESPONSIBILITIES' } });
    store.saveCard({ ...card, characters: [] });
    const structure = structuredClone(store.project.structure);
    structure.acts[0].chapters[0].scenes = ['s01'];
    structure.acts[0].chapters[0].summary = 'AUTHOR TASK FOR THE OPENING';
    store.saveStructure(structure);
    await engine.critiqueCards(structure.acts[0].chapters[0].id);
    expect(seen?.plan).toContain('ESTABLISHED RULER RESPONSIBILITIES');
    expect(seen?.plan).toContain('AUTHOR TASK FOR THE OPENING');
    expect(seen?.characters.map((c) => c.id)).toEqual([card.pov]);
  });
});
