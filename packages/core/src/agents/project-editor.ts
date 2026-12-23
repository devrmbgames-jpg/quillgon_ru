import { z } from 'zod';
import { CharacterBio, CharacterVoice, FactDef, Id, Intent, Location, PlotPoint, SceneCard, Thread } from '../schemas/index.js';

/** Stable entity addresses, never paths supplied by a model. */
export const ProjectEditKind = z.enum(['character', 'voice', 'chapter', 'card', 'prose', 'fact', 'thread', 'plot_point', 'location', 'intent']);
export type ProjectEditKind = z.infer<typeof ProjectEditKind>;
export const ProjectEditTarget = z.object({ kind: ProjectEditKind, id: Id }).strict();
export type ProjectEditTarget = z.infer<typeof ProjectEditTarget>;

export const ProjectEditSelection = ProjectEditTarget.extend({ create: z.boolean().default(false) });
export type ProjectEditSelection = z.infer<typeof ProjectEditSelection>;

const change = { id: Id, reason: z.string().default('') };

/** Zod 4 applies a default even inside optional(). Entity schemas use defaults
 * for new records, but a patch must preserve absence. Unwrap those outer wrappers
 * before making each field optional; nullable fields use an explicit clear list
 * so a strict model's required null placeholder cannot delete a real link.
 * Nested objects/array items are complete
 * replacements and keep their own validation. The returned shape also describes
 * genuinely optional, default-free properties to the model's JSON Schema. */
function patchObject<T extends Record<string, z.ZodType>>(schema: z.ZodObject<T>) {
  type Shape = { [K in keyof T]: z.ZodOptional<z.ZodType<NonNullable<z.output<T[K]>>>> };
  const shape = {} as Shape;
  for (const key of Object.keys(schema.shape) as (keyof T)[]) {
    let field: z.ZodType = schema.shape[key];
    while (field instanceof z.ZodDefault || field instanceof z.ZodOptional || field instanceof z.ZodNullable) field = field.unwrap() as z.ZodType;
    shape[key] = field.optional() as Shape[typeof key];
  }
  return z.object(shape).strict();
}

/** Patches are typed and partial: omitted fields keep their current values. Locks,
 * identities, approval flags and evidence hashes are controlled by the engine.
 * Literal kinds keep these branches disjoint; plain union emits anyOf, supported
 * by strict structured output, instead of discriminatedUnion's oneOf. */
export const ProjectEditPatch = z.union([
  z.object({ kind: z.literal('character'), ...change, patch: patchObject(CharacterBio.omit({ id: true })), clear: z.array(z.enum(['living'])).default([]) }).strict(),
  z.object({ kind: z.literal('voice'), ...change, patch: patchObject(CharacterVoice) }).strict(),
  z.object({ kind: z.literal('chapter'), ...change, patch: z.object({ title: z.string().optional(), summary: z.string().optional() }).strict() }).strict(),
  z.object({ kind: z.literal('card'), ...change, patch: patchObject(SceneCard.omit({ id: true, lock: true, status: true })) }).strict(),
  z.object({ kind: z.literal('prose'), ...change, edits: z.array(z.object({ find: z.string().min(1), replace: z.string() }).strict()).min(1).max(40) }).strict(),
  z.object({ kind: z.literal('fact'), ...change, remove: z.boolean().default(false), patch: patchObject(FactDef.omit({ id: true, draft_source: true })) }).strict(),
  z.object({ kind: z.literal('thread'), ...change, patch: patchObject(Thread.omit({ id: true })), clear: z.array(z.enum(['setup_scene', 'payoff_scene', 'setup_chapter', 'payoff_chapter'])).default([]) }).strict(),
  z.object({ kind: z.literal('plot_point'), ...change, patch: patchObject(PlotPoint.omit({ id: true, locked: true, proposed: true })) }).strict(),
  z.object({ kind: z.literal('location'), ...change, patch: patchObject(Location.omit({ id: true })) }).strict(),
  z.object({ kind: z.literal('intent'), ...change, patch: patchObject(Intent.omit({ approved: true })) }).strict(),
]);
export type ProjectEditPatch = z.infer<typeof ProjectEditPatch>;

export const ProjectEditInput = z.object({
  phase: z.enum(['select', 'edit']),
  instruction: z.string().trim().min(1).max(16000),
  focus: ProjectEditTarget.nullable().default(null),
  /** Compact names and summaries, not the complete manuscript. */
  inventory: z.array(ProjectEditTarget.extend({ label: z.string(), summary: z.string(), locked: z.boolean(), references: z.array(z.string()).default([]) })),
  /** Only the selected sources are supplied in full. Related documents are clearly read-only. */
  documents: z.array(ProjectEditSelection.extend({ content: z.string() })).default([]),
  context: z.string().default(''),
});
export type ProjectEditInput = z.infer<typeof ProjectEditInput>;

export const ProjectEditOutput = z.object({
  summary: z.string().default(''),
  targets: z.array(ProjectEditSelection).max(40).default([]),
  edits: z.array(ProjectEditPatch).max(40).default([]),
  needs_decision: z.array(z.string()).default([]),
});
export type ProjectEditOutput = z.infer<typeof ProjectEditOutput>;

export interface ProjectEditChange {
  target: { kind: string; id: string };
  label: string;
  before: string;
  after: string;
}

export interface ProjectEditPreview {
  id: string;
  source: string;
  instruction: string;
  focus: ProjectEditTarget | null;
  summary: string;
  questions: string[];
  changes: ProjectEditChange[];
  warnings: string[];
  created_at: string;
  stale?: boolean;
}

export interface ProjectEditApplied {
  changes: number;
  scenes: string[];
  warnings: string[];
  commit: string | null;
}
