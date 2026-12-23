import { z } from 'zod';
import type { GraphStore } from './store.js';
import { Id, type Chapter } from './schemas/index.js';

/** Editing a heading never replaces the chapter's scene list or its place in the book. */
export const ChapterDescriptionEdit = z.object({
  title: z.string().trim().min(1, 'Укажите название главы.'),
  summary: z.string(),
  expected: z.object({ title: z.string(), summary: z.string() }).strict(),
}).strict();
export type ChapterDescriptionEdit = z.infer<typeof ChapterDescriptionEdit>;

export class ChapterMissingError extends Error {
  readonly status = 404;
  constructor(id: string) {
    super(`Глава «${id}» больше не существует. Обновите рукопись.`);
    this.name = 'ChapterMissingError';
  }
}

export class ChapterEditConflictError extends Error {
  readonly status = 409;
  constructor() {
    super('Название или описание главы изменилось после открытия формы. Обновите исходную версию главы и повторите изменение.');
    this.name = 'ChapterEditConflictError';
  }
}

/**
 * Update only a chapter's title and description against the current structure.
 * A concurrent reorder, scene insertion or unrelated chapter edit survives. A
 * conflicting edit of these two fields must be reviewed instead of overwritten.
 * The caller commits the operation with its other related changes, if any.
 */
export function updateChapterDescription(store: GraphStore, chapterId: string, value: unknown): Chapter {
  const id = Id.parse(chapterId);
  const input = ChapterDescriptionEdit.parse(value);
  const current = store.project.structure.acts.flatMap(a => a.chapters).find(c => c.id === id);
  if (!current) throw new ChapterMissingError(id);
  if (current.title !== input.expected.title || current.summary !== input.expected.summary) throw new ChapterEditConflictError();
  if (current.title === input.title && current.summary === input.summary) return current;

  const structure = structuredClone(store.project.structure);
  const chapter = structure.acts.flatMap(a => a.chapters).find(c => c.id === id)!;
  chapter.title = input.title;
  chapter.summary = input.summary;
  const saved = store.saveStructure(structure);
  return saved.acts.flatMap(a => a.chapters).find(c => c.id === id)!;
}
