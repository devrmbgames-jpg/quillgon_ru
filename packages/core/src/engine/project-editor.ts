import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentSuite } from '../agents/contracts.js';
import { ExtractOutput } from '../agents/contracts.js';
import {
  ProjectEditInput, ProjectEditKind, ProjectEditOutput, ProjectEditPatch, ProjectEditSelection, ProjectEditTarget,
  type ProjectEditApplied, type ProjectEditChange, type ProjectEditPreview,
} from '../agents/project-editor.js';
import { updateChapterDescription } from '../chapters.js';
import { authorSceneContext } from '../author-context.js';
import { loadProject, sceneOrder, validateReferences, type Project } from '../project.js';
import type { GraphStore } from '../store.js';
import { mechanicalContinuity } from '../quality/continuity.js';
import { hashValue } from '../util.js';
import { editorialSource } from './editor.js';
import { Proposals } from './pipeline.js';
import { applySceneRefresh, stageSceneRefresh } from './scene-refresh.js';

const KEY = 'project-edit';
const canCreate = new Set<ProjectEditKind>(['character', 'fact', 'thread', 'plot_point', 'location']);
const address = (t: { kind: string; id: string }) => `${t.kind}:${t.id}`;
const printed = (value: unknown) => value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);

const Reading = z.object({ scene: z.string(), prose_hash: z.string(), output: ExtractOutput });
const Saved = z.object({
  id: z.string().uuid(), source: z.string(), instruction: z.string(), focus: ProjectEditTarget.nullable(),
  summary: z.string(), questions: z.array(z.string()), warnings: z.array(z.string()), created_at: z.string(),
  targets: z.array(ProjectEditSelection), edits: z.array(ProjectEditPatch), readings: z.array(Reading),
  changes: z.array(z.object({ target: z.object({ kind: z.string(), id: z.string() }), label: z.string(), before: z.string(), after: z.string() })),
});
type Saved = z.infer<typeof Saved>;

interface Document {
  target: { kind: string; id: string };
  label: string;
  value: unknown;
  summary: string;
  locked: boolean;
}

/** Includes derived documents for the review, although only explicit editable kinds
 * are offered to the model. Thus the author can inspect the whole linked change. */
function documents(p: Project): Map<string, Document> {
  const out = new Map<string, Document>();
  const add = (kind: string, id: string, label: string, value: unknown, summary = '', locked = false) => {
    out.set(`${kind}:${id}`, { target: { kind, id }, label, value, summary: summary.slice(0, 360), locked });
  };
  add('intent', 'book', 'Замысел книги', p.intent, p.intent.premise);
  for (const c of p.characters.values()) {
    add('character', c.id, `Персонаж · ${c.bio.name}`, c.bio, `${c.bio.role}. ${c.bio.want}. ${c.bio.background}`);
    add('voice', c.id, `Речь · ${c.bio.name}`, c.voice, c.voice.speech_patterns.join('; '));
    add('state', c.id, `Состояния · ${c.bio.name}`, c.state);
  }
  for (const a of p.structure.acts) for (const c of a.chapters) add('chapter', c.id, `Глава · ${c.title || c.id}`, c, c.summary);
  for (const s of p.scenes.values()) {
    const locked = s.card.status === 'locked';
    add('card', s.id, `Карточка · ${s.card.title || s.id}`, s.card, `${s.card.purpose} ${s.card.outcome}`, locked || s.card.lock === 'card' || s.card.lock === 'both');
    if (s.prose) {
      add('prose', s.id, `Текст · ${s.card.title || s.id}`, s.prose.body, `${s.card.purpose} ${s.prose.body.slice(0, 220)}`, locked || s.prose.meta.status === 'locked' || s.card.lock === 'prose' || s.card.lock === 'both');
      add('prose_meta', s.id, `Согласованность текста · ${s.card.title || s.id}`, s.prose.meta);
    }
    if (s.facts) add('scene_facts', s.id, `Факты сцены · ${s.card.title || s.id}`, s.facts);
  }
  for (const f of p.factGlossary.facts) add('fact', f.id, `Факт · ${f.id}`, f, `${f.draft_source?.retired ? '(Отозван) ' : ''}${f.statement}`);
  for (const t of p.threads.values()) add('thread', t.id, `Связь · ${t.title || t.id}`, t, t.description);
  for (const pp of p.plotPoints.values()) add('plot_point', pp.id, `Сюжетная точка · ${pp.title || pp.id}`, pp, pp.description, pp.locked);
  for (const l of p.locations.locations) add('location', l.id, `Место · ${l.name}`, l, l.description);
  for (const o of p.obligations.values()) add('obligation', o.id, `Завязка · ${o.id}`, o, o.description);
  add('timeline', 'book', 'Хронология', p.timeline);
  return out;
}

function changes(before: Project, after: Project): ProjectEditChange[] {
  const a = documents(before), b = documents(after);
  return [...new Set([...a.keys(), ...b.keys()])].flatMap(key => {
    const old = a.get(key), next = b.get(key), item = next ?? old!;
    const before = printed(old?.value), after = printed(next?.value);
    return before === after ? [] : [{ target: item.target, label: item.label, before, after }];
  });
}

function inventory(p: Project): ProjectEditInput['inventory'] {
  return [...documents(p).values()].flatMap(d => {
    const kind = ProjectEditKind.safeParse(d.target.kind);
    return kind.success ? [{ kind: kind.data, id: d.target.id, label: d.label, summary: d.summary, locked: d.locked,
      references: kind.data === 'fact' ? factReferences(p, d.target.id) : [],
    }] : [];
  });
}

function selected(p: Project, targets: ProjectEditSelection[]): ProjectEditSelection[] {
  const all = documents(p), seen = new Set<string>();
  for (const t of targets) {
    const key = address(t);
    if (seen.has(key)) throw new Error(`Объект «${key}» выбран дважды.`);
    seen.add(key);
    const item = all.get(key);
    if (t.create) {
      if (!canCreate.has(t.kind) || item) throw new Error(`Нельзя создать объект «${key}»: он уже существует или этот тип не поддерживает создание.`);
    } else if (!item) throw new Error(`Объект «${key}» не найден. Уточните название или идентификатор.`);
  }
  return targets;
}

function context(p: Project, targets: ProjectEditSelection[]): string {
  const parts: string[] = [];
  const order = sceneOrder(p);
  const chapterScenes = new Set<string>();
  for (const t of targets.filter(t => t.kind === 'chapter')) {
    const c = p.structure.acts.flatMap(a => a.chapters).find(c => c.id === t.id);
    if (!c) continue;
    parts.push(`Текущая рукопись главы ${c.id} (${c.title}). Это источники для описания главы; они не становятся целями правки автоматически.`);
    for (const id of c.scenes) {
      const s = p.scenes.get(id);
      if (!s || chapterScenes.has(id)) continue;
      chapterScenes.add(id);
      if (!targets.some(t => t.kind === 'card' && t.id === id)) parts.push(`Карточка ${id} для чтения:\n${printed(s.card)}`);
      if (!targets.some(t => t.kind === 'prose' && t.id === id)) parts.push(`Текущий текст ${id} для чтения:\n${s.prose?.body ?? '(Сцена ещё не написана.)'}`);
    }
  }
  for (const id of new Set(targets.filter(t => t.kind === 'prose' || t.kind === 'card').map(t => t.id))) {
    const scene = p.scenes.get(id);
    if (!scene) continue;
    parts.push(`Сцена ${id}:\n${authorSceneContext(p, scene.card)}`);
    if (!chapterScenes.has(id) && !targets.some(t => t.kind === 'card' && t.id === id)) parts.push('Карточка для чтения:\n' + printed(scene.card));
    if (!chapterScenes.has(id) && !targets.some(t => t.kind === 'prose' && t.id === id) && scene.prose) parts.push('Текущий текст для чтения:\n' + scene.prose.body);
    const at = order.indexOf(id);
    const previous = p.scenes.get(order[at - 1]);
    const next = p.scenes.get(order[at + 1]);
    if (previous?.prose) parts.push(`Конец предыдущей сцены ${previous.id}:\n${previous.prose.body.slice(-2500)}`);
    if (next?.prose) parts.push(`Начало следующей сцены ${next.id}:\n${next.prose.body.slice(0, 1500)}`);
  }
  return parts.join('\n\n');
}

/** Count all matches in the original, then apply from right to left. A preceding
 * replacement cannot accidentally manufacture the next find or hide an overlap. */
export function applyProjectProseEdits(body: string, edits: { find: string; replace: string }[]): string {
  const spans = edits.map(e => {
    const start = body.indexOf(e.find);
    if (!e.find || start < 0 || body.indexOf(e.find, start + 1) >= 0) throw new Error('Фрагмент правки не найден или встречается несколько раз. Нужен новый вариант по текущему тексту.');
    return { start, end: start + e.find.length, replace: e.replace };
  }).sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) if (spans[i].start < spans[i - 1].end) throw new Error('Фрагменты правки пересекаются. Подготовьте новый вариант.');
  let result = body;
  for (const s of spans.reverse()) result = result.slice(0, s.start) + s.replace + result.slice(s.end);
  return result;
}

function factReferences(p: Project, id: string): string[] {
  const refs = new Set<string>();
  for (const s of p.scenes.values()) {
    if (s.card.reveals.includes(id) || s.card.mentions.some(m => m.fact === id) || s.card.deltas.some(d => d.learns.includes(id) || d.forgets.includes(id)) ||
      s.facts?.facts.some(f => (f.predicate === 'knows' || f.predicate === 'mentions') && f.object === id) ||
      s.facts?.reader_reveals?.some(r => r.fact === id) || s.facts?.knowledge_evidence?.some(e => e.fact === id) ||
      Object.values(s.facts?.knowledge_gained ?? {}).some(fs => fs.includes(id))) refs.add(`сцена ${s.id}`);
  }
  for (const c of p.characters.values()) if (Object.values(c.state).some(s => s.knows.includes(id))) refs.add(`знания ${c.id}`);
  for (const o of p.obligations.values()) if (o.facts.includes(id)) refs.add(`завязка ${o.id}`);
  return [...refs];
}

function applyPatches(store: GraphStore, targets: ProjectEditSelection[], edits: ProjectEditPatch[]): string[] {
  selected(store.project, targets);
  const allowed = new Map(targets.map(t => [address(t), t]));
  const used = new Set<string>(), warnings: string[] = [];
  const before = documents(store.project);
  for (const edit of edits) {
    const key = address(edit);
    if (!allowed.has(key) || used.has(key)) throw new Error(`Правка «${key}» не относится к прочитанным объектам или повторена.`);
    if (before.get(key)?.locked) throw new Error(`Объект «${key}» закреплён. Снимите его блокировку перед изменением.`);
    used.add(key);
  }
  // Definitions first, references next. Final validation runs over the complete batch.
  const ranks = ['character', 'fact', 'location', 'thread', 'plot_point', 'chapter', 'intent', 'voice', 'card', 'prose'];
  for (const edit of [...edits].sort((a, b) => ranks.indexOf(a.kind) - ranks.indexOf(b.kind))) {
    const p = store.project;
    switch (edit.kind) {
      case 'character': {
        const bio = p.characters.get(edit.id)?.bio;
        if (edit.clear.some(k => edit.patch[k] !== undefined)) throw new Error('Одно поле нельзя одновременно изменить и очистить.');
        store.saveCharacter({ bio: { ...bio, ...edit.patch, ...(edit.clear.includes('living') ? { living: null } : {}), id: edit.id } });
        break;
      }
      case 'voice': {
        const c = p.characters.get(edit.id)!;
        store.saveCharacter({ bio: c.bio, voice: { ...c.voice, ...edit.patch } });
        break;
      }
      case 'chapter': {
        const c = p.structure.acts.flatMap(a => a.chapters).find(c => c.id === edit.id)!;
        updateChapterDescription(store, c.id, { title: c.title, summary: c.summary, ...edit.patch, expected: { title: c.title, summary: c.summary } });
        break;
      }
      case 'card': store.saveCard({ ...store.scene(edit.id).card, ...edit.patch, id: edit.id }); break;
      case 'prose': store.saveProse(edit.id, applyProjectProseEdits(store.scene(edit.id).prose!.body, edit.edits), 'author'); break;
      case 'fact': {
        if (edit.remove) {
          if (Object.keys(edit.patch).length) throw new Error('Удаление факта не может одновременно менять его определение.');
          break;
        }
        const g = structuredClone(p.factGlossary);
        const at = g.facts.findIndex(f => f.id === edit.id);
        const old = g.facts[at];
        const next = { ...old, ...edit.patch, id: edit.id };
        // An explicitly authored replacement is canon, rather than a claim still
        // attributed to prose that may no longer say it. The preview shows this.
        if (old?.draft_source && edit.patch.statement !== undefined) {
          delete next.draft_source;
          warnings.push(`Факт «${edit.id}» сохранится как авторское решение, независимо от прежнего черновика.`);
        }
        if (at < 0) g.facts.push(next); else g.facts[at] = next;
        store.saveFactGlossary(g);
        break;
      }
      case 'thread': {
        if (edit.clear.some(k => edit.patch[k] !== undefined)) throw new Error('Одно поле нельзя одновременно изменить и очистить.');
        store.saveThread({ ...p.threads.get(edit.id), ...edit.patch, ...Object.fromEntries(edit.clear.map(k => [k, null])), id: edit.id });
        break;
      }
      case 'plot_point': store.savePlotPoint({ ...p.plotPoints.get(edit.id), ...edit.patch, id: edit.id }); break;
      case 'location': {
        const l = structuredClone(p.locations), at = l.locations.findIndex(l => l.id === edit.id);
        const next = { ...l.locations[at], ...edit.patch, id: edit.id };
        if (at < 0) l.locations.push(next); else l.locations[at] = next;
        store.saveLocations(l);
        break;
      }
      case 'intent': store.saveIntent({ ...p.intent, ...edit.patch, approved: p.intent.approved }); break;
    }
  }
  return warnings;
}

/** Prose replacements are read first, so a linked removal may withdraw the last
 * supported reference in the same atomic batch. */
function removeFacts(store: GraphStore, edits: ProjectEditPatch[]) {
  const warnings: string[] = [];
  for (const id of edits.filter(e => e.kind === 'fact' && e.remove).map(e => e.id)) {
    const g = structuredClone(store.project.factGlossary);
    const fact = g.facts.find(f => f.id === id);
    if (!fact) throw new Error(`Факт «${id}» не существует.`);
    if (fact.draft_source) {
      fact.draft_source.retired = true;
      warnings.push(`Факт «${id}» отозван. Его запись останется в истории, чтобы старые ссылки не возвращали его в активную память.`);
    } else {
      const refs = factReferences(store.project, id);
      if (refs.length) throw new Error(`Факт «${id}» используется: ${refs.join(', ')}. Сначала исправьте эти ссылки или текст-источник.`);
      g.facts = g.facts.filter(f => f.id !== id);
    }
    store.saveFactGlossary(g);
  }
  return warnings;
}

/** Reference checks missing from the legacy loader are included here. Existing
 * legacy diagnostics do not prevent an unrelated, valid correction. */
function graphProblems(p: Project): Set<string> {
  const out = new Set(validateReferences(p).filter(i => i.severity === 'error' || i.message.startsWith('unknown location')).map(i => `${i.file}: ${i.path}: ${i.message}`));
  const known = new Set(p.factGlossary.facts.map(f => f.id));
  const locations = new Set(p.locations.locations.map(l => l.id));
  const chapters = new Set(p.structure.acts.flatMap(a => a.chapters.map(c => c.id)));
  for (const s of p.scenes.values()) {
    for (const f of [...s.card.reveals, ...s.card.mentions.map(m => m.fact), ...s.card.deltas.flatMap(d => [...d.learns, ...d.forgets])])
      if (!known.has(f)) out.add(`Карточка ${s.id}: неизвестный факт ${f}`);
    for (const d of s.card.deltas) if (d.location && !locations.has(d.location)) out.add(`Карточка ${s.id}: неизвестное место ${d.location}`);
  }
  for (const f of p.factGlossary.facts) {
    for (const c of f.characters ?? []) if (!p.characters.has(c)) out.add(`Факт ${f.id}: неизвестный персонаж ${c}`);
    for (const l of f.locations ?? []) if (!locations.has(l)) out.add(`Факт ${f.id}: неизвестное место ${l}`);
  }
  for (const l of p.locations.locations) for (const near of l.near) if (!locations.has(near)) out.add(`Место ${l.id}: неизвестное соседнее место ${near}`);
  for (const t of p.threads.values()) for (const c of [t.setup_chapter, t.payoff_chapter]) if (c && !chapters.has(c)) out.add(`Связь ${t.id}: неизвестная глава ${c}`);
  return out;
}

function validateBatch(before: Project, after: Project) {
  const existing = graphProblems(before);
  const added = [...graphProblems(after)].filter(x => !existing.has(x));
  if (added.length) throw new Error('Правка создаёт неверные ссылки:\n' + added.join('\n'));
}

/** Real project edits, separate from the ideation chat. A proposal is a reproducible
 * typed patch plus saved readings; applying it makes no further model calls. */
export class ProjectEditor {
  private readonly proposals: Proposals;
  private busy = false;
  constructor(readonly store: GraphStore, readonly agents: AgentSuite) { this.proposals = new Proposals(store.dir); }

  private check(source: string) {
    if (editorialSource(this.store.project) !== source || editorialSource(loadProject(this.store.dir).project) !== source)
      throw new Error('Проект изменился после подготовки правок. Подготовьте новый вариант по актуальным данным.');
  }

  current(): ProjectEditPreview | null {
    const raw = this.proposals.get<unknown>(KEY);
    if (!raw) return null;
    const saved = Saved.parse(raw);
    const { targets: _targets, edits: _edits, readings: _readings, ...preview } = saved;
    return { ...preview, stale: editorialSource(this.store.project) !== saved.source || editorialSource(loadProject(this.store.dir).project) !== saved.source };
  }

  async propose(instruction: string, focus: ProjectEditTarget | null = null): Promise<ProjectEditPreview> {
    if (this.busy) throw new Error('Дождитесь завершения текущего поручения.');
    if (!this.agents.projectEdit) throw new Error('Для поручений проекту нужен редактор с поддержкой projectEdit. Обновите настройки модели.');
    this.busy = true;
    try {
      const input = ProjectEditInput.parse({ phase: 'select', instruction, focus, inventory: inventory(this.store.project) });
      if (input.focus && !documents(this.store.project).has(address(input.focus))) throw new Error('Выбранный объект больше не существует.');
      const source = editorialSource(this.store.project);
      this.check(source);
      const choose = ProjectEditOutput.parse(await this.agents.projectEdit(input));
      this.check(source);
      if (choose.edits.length) throw new Error('Редактор предложил правки до чтения источников. Повторите поручение.');
      const targets = selected(this.store.project, choose.targets);
      const docs = documents(this.store.project);
      const out = choose.needs_decision.length || !targets.length ? choose : ProjectEditOutput.parse(await this.agents.projectEdit({
        ...input, phase: 'edit', documents: targets.map(t => ({ ...t, content: printed(docs.get(address(t))?.value) })), context: context(this.store.project, targets),
      }));
      this.check(source);
      const scratch = this.store.preview();
      const edits = out.needs_decision.length ? [] : out.edits;
      const warnings = applyPatches(scratch, targets, edits);
      const readings: Saved['readings'] = [];
      const changedProse = new Set(edits.filter(e => e.kind === 'prose').map(e => e.id));
      for (const id of sceneOrder(scratch.project).filter(id => changedProse.has(id))) {
        const result = await stageSceneRefresh(scratch, this.agents, id);
        readings.push(result.reading);
        warnings.push(...result.warnings);
        this.check(source);
      }
      if (changedProse.size !== readings.length) throw new Error('Редактируемая сцена должна находиться в структуре книги.');
      warnings.push(...removeFacts(scratch, edits));
      validateBatch(this.store.project, scratch.project);
      const oldProblems = new Set(mechanicalContinuity(this.store.project).map(i => `${i.scene}|${i.message}`));
      warnings.push(...mechanicalContinuity(scratch.project).filter(i => !oldProblems.has(`${i.scene}|${i.message}`)).map(i => `Согласованность ${i.scene}: ${i.message}`));
      const saved: Saved = {
        id: randomUUID(), source, instruction: input.instruction, focus: input.focus, created_at: new Date().toISOString(),
        summary: out.summary || choose.summary || 'Подготовлены изменения проекта.', questions: out.needs_decision,
        targets, edits, readings, warnings: [...new Set(warnings)], changes: changes(this.store.project, scratch.project),
      };
      this.check(source);
      this.proposals.set(KEY, saved);
      return this.current()!;
    } finally { this.busy = false; }
  }

  async apply(id: string): Promise<ProjectEditApplied> {
    if (this.busy) throw new Error('Дождитесь завершения текущего поручения.');
    this.busy = true;
    try {
      const saved = Saved.parse(this.proposals.get<unknown>(KEY));
      if (saved.id !== id) throw new Error('Этот вариант правок уже заменён. Откройте актуальный результат.');
      if (saved.questions.length) throw new Error('Сначала уточните вопросы редактора и подготовьте новый вариант.');
      if (!saved.changes.length) throw new Error('Нет изменений для применения.');
      this.check(saved.source);
      const scratch = this.store.preview();
      applyPatches(scratch, saved.targets, saved.edits);
      const changedProse = new Set(saved.edits.filter(e => e.kind === 'prose').map(e => e.id));
      const readIds = new Set(saved.readings.map(r => r.scene));
      if (readIds.size !== saved.readings.length || readIds.size !== changedProse.size || [...readIds].some(id => !changedProse.has(id)))
        throw new Error('Не хватает чтения исправленного текста. Подготовьте новый вариант.');
      for (const reading of saved.readings) applySceneRefresh(scratch, reading);
      removeFacts(scratch, saved.edits);
      validateBatch(this.store.project, scratch.project);
      if (hashValue(changes(this.store.project, scratch.project)) !== hashValue(saved.changes))
        throw new Error('Состав правок изменился. Подготовьте новый вариант для проверки.');
      const commit = await this.store.acceptPreview(scratch, 'Поручение автора: ' + saved.instruction.slice(0, 140), () => this.check(saved.source));
      // Old planner proposals must not undo the newly changed description.
      for (const e of saved.edits) if (e.kind === 'chapter') this.proposals.delete(`cards-${e.id}`);
      // Old readings were built against a different graph. Even unchanged prose
      // does not make their proposed cards/states valid after a project edit.
      for (const key of this.proposals.list()) if (key.startsWith('extract-')) this.proposals.delete(key);
      this.proposals.delete(KEY);
      return { changes: saved.changes.length, scenes: [...changedProse], warnings: saved.warnings, commit };
    } finally { this.busy = false; }
  }

  discard(id?: string) {
    if (this.busy) throw new Error('Дождитесь завершения текущего поручения.');
    const saved = this.proposals.get<{ id: string }>(KEY);
    if (id && saved?.id !== id) throw new Error('Этот вариант правок уже заменён.');
    this.proposals.delete(KEY);
    return { ok: true };
  }
}
