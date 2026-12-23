import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GraphStore } from '../src/store.js';
import { ChapterEditConflictError, ChapterMissingError, updateChapterDescription } from '../src/chapters.js';
import { loadProject } from '../src/project.js';
import { copyFixture } from './helpers.js';

const opened: GraphStore[] = [];
const make = () => {
  const store = GraphStore.open(copyFixture(), { memoryIndex: true });
  opened.push(store);
  return store;
};
afterEach(() => {
  for (const store of opened.splice(0)) {
    store.close();
    fs.rmSync(store.dir, { recursive: true, force: true });
  }
});

describe('editing a chapter description', () => {
  it('updates only the heading while preserving a concurrent reorder and unrelated chapter edits', () => {
    const store = make();
    const before = structuredClone(store.project.structure.acts[0].chapters[0]);
    const structure = structuredClone(store.project.structure);
    const chapter = structure.acts[0].chapters[0];
    chapter.scenes.reverse();
    chapter.planned_scenes += 1;
    chapter.stage = 'notes';
    chapter.round = 2;
    structure.acts[0].chapters[1].title = 'Изменено в другом окне';
    store.saveStructure(structure);

    const saved = updateChapterDescription(store, chapter.id, {
      title: '  Новое название  ', summary: 'Новое описание.\n\nВторой абзац.',
      expected: { title: before.title, summary: before.summary },
    });
    expect(saved).toEqual({ ...chapter, title: 'Новое название', summary: 'Новое описание.\n\nВторой абзац.' });
    const expected = structuredClone(structure);
    Object.assign(expected.acts[0].chapters[0], saved);
    expect(store.project.structure).toEqual(expected);
    expect(loadProject(store.dir).project.structure).toEqual(expected);
  });

  it.each(['title', 'summary'] as const)('rejects an obsolete %s without writing any chapter', field => {
    const store = make();
    const original = structuredClone(store.project.structure.acts[0].chapters[0]);
    const changed = structuredClone(store.project.structure);
    changed.acts[0].chapters[0][field] = 'Новая версия из другого окна';
    store.saveStructure(changed);
    const disk = fs.readFileSync(path.join(store.dir, 'structure.yaml'), 'utf8');

    expect(() => updateChapterDescription(store, original.id, {
      title: 'Моя правка', summary: 'Моё описание',
      expected: { title: original.title, summary: original.summary },
    })).toThrow(ChapterEditConflictError);
    expect(store.project.structure).toEqual(changed);
    expect(fs.readFileSync(path.join(store.dir, 'structure.yaml'), 'utf8')).toBe(disk);
  });

  it('allows clearing the description, but not a blank title or changes to the scene list', () => {
    const store = make();
    const chapter = store.project.structure.acts[0].chapters[0];
    const input = { title: chapter.title, summary: '', expected: { title: chapter.title, summary: chapter.summary } };
    expect(() => updateChapterDescription(store, chapter.id, { ...input, title: '  ' })).toThrow();
    expect(() => updateChapterDescription(store, chapter.id, { ...input, scenes: [] })).toThrow();
    expect(updateChapterDescription(store, chapter.id, input).summary).toBe('');
    expect(store.project.structure.acts[0].chapters[0].scenes).toEqual(chapter.scenes);
  });

  it('reports a removed chapter instead of editing the first chapter', () => {
    const store = make();
    const original = structuredClone(store.project.structure);
    expect(() => updateChapterDescription(store, 'missing-chapter', {
      title: 'Название', summary: '', expected: { title: '', summary: '' },
    })).toThrow(ChapterMissingError);
    expect(store.project.structure).toEqual(original);
  });
});
