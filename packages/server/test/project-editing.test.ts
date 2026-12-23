import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExtractOutput, GraphStore, ProjectEditOutput, proseHash } from '@quillgon/core';
import { NovelServer } from '../src/index.js';
import { copyFixture } from '../../core/test/helpers.js';

process.env.QUILLGON_OFFLINE = '1';
let server: NovelServer;
let base: string;

async function api(method: string, route: string, body?: unknown) {
  const res = await fetch(`${base}/api${route}`, {
    method, headers: { 'x-quillgon-token': server.token, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json: any = await res.json();
  if (!res.ok) throw Object.assign(new Error(json.error), { status: res.status });
  return json;
}
async function job(route: string, body: unknown) {
  const started = await api('POST', route, body);
  for (let i = 0; i < 250; i++) {
    const result = await api('GET', `/jobs/${started.job}`);
    if (result.state === 'done') return result.result;
    if (result.state === 'error') throw new Error(result.error);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Test job did not finish.');
}

beforeAll(async () => {
  const dir = copyFixture();
  const store = GraphStore.open(dir, { memoryIndex: true });
  await store.repo.init();
  await store.checkpoint('Fixture');
  store.close();
  server = new NovelServer();
  server.open(dir);
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(() => server?.close());

describe('author project editing API', () => {
  it('saves and clears a scene length preference without changing the manuscript', async () => {
    const before = await api('GET', '/scenes/s03');
    const saved = await api('PUT', '/scenes/s03/card', { card: { ...before.card, length: 'short' } });
    expect(saved.scene.card.length).toBe('short');
    expect((await api('GET', '/scenes/s03')).card.length).toBe('short');
    expect(saved.scene.prose.body).toBe(before.prose.body);
    const restored = await api('PUT', '/scenes/s03/card', { card: before.card });
    expect(restored.scene.card.length).toBeUndefined();
    expect(restored.scene.prose.body).toBe(before.prose.body);
  });

  it('updates only the chapter heading, drops obsolete planning proposals and detects a stale form', async () => {
    const engine = server.engine!;
    const structure = structuredClone(engine.store.project.structure);
    const chapter = structure.acts[0].chapters[0];
    const expected = { title: chapter.title, summary: chapter.summary };
    engine.pipeline.proposals.set(`cards-${chapter.id}`, { old: true });
    const saved = await api('PUT', `/chapters/${chapter.id}`, { title: '  Новая глава  ', summary: '', expected });
    expect(saved).toEqual({ ...chapter, title: 'Новая глава', summary: '' });
    expect(engine.pipeline.proposals.get(`cards-${chapter.id}`)).toBeNull();
    expect(engine.store.project.structure.acts[0].chapters[0].scenes).toEqual(chapter.scenes);
    expect(engine.store.project.structure.acts.slice(1)).toEqual(structure.acts.slice(1));
    await expect(api('PUT', `/chapters/${chapter.id}`, { title: 'Stale', summary: 'Stale', expected })).rejects.toMatchObject({ status: 409 });
    await expect(api('PUT', '/chapters/nonexistent', { title: 'Other', summary: '', expected })).rejects.toMatchObject({ status: 404 });
  });

  it('refreshes current saved text in one job and retires a fact removed from that text', async () => {
    const engine = server.engine!;
    const statement = 'Mara found a silver ticket.';
    engine.agents.extract = async input => ExtractOutput.parse({
      facts: [], states: [{ character: 'mara', learns: ['silver-ticket'] }],
      new_facts: [{ id: 'silver-ticket', statement }], reader_reveals: [{ fact: 'silver-ticket', evidence: input.prose }],
    });
    await api('PUT', '/scenes/s01/prose', { body: statement });
    const read = await job('/scenes/s01/refresh', { expectedProseHash: proseHash(statement) });
    expect(read.extraction.diff.fact_definitions.added).toContain('silver-ticket');
    expect((await api('GET', '/scenes/s01')).card.reveals).toContain('silver-ticket');
    await api('PUT', '/scenes/s01/prose', { body: '' });
    const cleared = await job('/scenes/s01/refresh', {});
    expect(cleared.extraction.diff.fact_definitions.removed).toContain('silver-ticket');
    expect(engine.store.project.factGlossary.facts.find(f => f.id === 'silver-ticket')?.draft_source?.retired).toBe(true);
    expect((await api('GET', '/project')).facts.some((f: { id: string }) => f.id === 'silver-ticket')).toBe(false);
    const scene = await api('GET', '/scenes/s01');
    expect(scene.prose.body).toBe('');
    expect(scene.card.reveals).toEqual([]);
    await expect(job('/scenes/s01/refresh', { expectedProseHash: proseHash(statement) })).rejects.toThrow('Текст изменился');
    await expect(api('POST', '/scenes/s01/refresh', { updateCard: 'yes' })).rejects.toMatchObject({ status: 400 });
  });

  it('stores a project instruction preview and applies only the server-side saved proposal', async () => {
    const engine = server.engine!;
    const before = engine.store.project.structure.acts[0].chapters[0].summary;
    engine.agents.projectEdit = async input => ProjectEditOutput.parse(input.phase === 'select'
      ? { targets: [{ kind: 'chapter', id: 'ch-1' }] }
      : { summary: 'Описание первой главы обновлено.', edits: [{ kind: 'chapter', id: 'ch-1', patch: { summary: 'Встреча происходит у гавани.' } }] });
    const proposal = await job('/project-edit/propose', { instruction: 'Исправь описание первой главы.', focus: { kind: 'chapter', id: 'ch-1' } });
    expect(proposal.changes).toHaveLength(1);
    expect(engine.store.project.structure.acts[0].chapters[0].summary).toBe(before);
    expect((await api('GET', '/project-edit')).id).toBe(proposal.id);
    const applied = await job('/project-edit/apply', { id: proposal.id, edits: [{ kind: 'chapter', id: 'ch-2', patch: { summary: 'Injected client edit' } }] });
    expect(applied.changes).toBe(1);
    expect(engine.store.project.structure.acts[0].chapters[0].summary).toBe('Встреча происходит у гавани.');
    expect(JSON.stringify(engine.store.project.structure)).not.toContain('Injected client edit');
    expect(await api('GET', '/project-edit')).toBeNull();
    await expect(api('POST', '/project-edit/propose', { instruction: 'Исправь', focus: { kind: 'file', id: 'book' } })).rejects.toMatchObject({ status: 400 });
    await expect(api('POST', '/project-edit/propose', { instruction: '  ' })).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a stale project proposal without overwriting a newer author edit', async () => {
    const engine = server.engine!;
    engine.agents.projectEdit = async input => ProjectEditOutput.parse(input.phase === 'select'
      ? { targets: [{ kind: 'chapter', id: 'ch-1' }] }
      : { edits: [{ kind: 'chapter', id: 'ch-1', patch: { summary: 'Stale agent proposal' } }] });
    const proposal = await job('/project-edit/propose', { instruction: 'Уточни описание.' });
    const current = engine.store.project.structure.acts[0].chapters[0];
    await api('PUT', '/chapters/ch-1', { title: current.title, summary: 'Ручная правка автора', expected: { title: current.title, summary: current.summary } });
    expect((await api('GET', '/project-edit')).stale).toBe(true);
    await expect(job('/project-edit/apply', { id: proposal.id })).rejects.toThrow('Проект изменился');
    expect(engine.store.project.structure.acts[0].chapters[0].summary).toBe('Ручная правка автора');
    await api('POST', '/project-edit/discard', { id: proposal.id });
    expect(await api('GET', '/project-edit')).toBeNull();
  });
});
