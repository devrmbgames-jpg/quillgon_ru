import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AgentName, RETIRED_AGENTS, Book } from '@quillgon/core';
import { builtinPrompt, loadPrompt, FILM_AGENTS, stripPromptNotes } from '../src/agents/define.js';
import { bookSystem } from '../src/adapter/language.js';
import { extractJson, ModelAdapter, RecordReplayBackend, SchemaFailure, strictify, undash, undashAll, type Backend, type RawRequest, type UsageRecord } from '../src/index.js';

const book = Book.parse({ title: 'T' });

function backend(replies: string[]): Backend & { requests: RawRequest[] } {
  const requests: RawRequest[] = [];
  return {
    provider: 'openai',
    requests,
    async call(req) {
      requests.push(structuredClone(req));
      return { text: replies.shift() ?? '', inputTokens: 1000, outputTokens: 200, model: req.config.model };
    },
  };
}

const Out = z.object({ answer: z.string(), score: z.number().int().min(1).max(5) });

describe('phase 3: model adapter', () => {
  it('extracts JSON from fences and preamble', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! Here it is: {"a":{"b":"}"}} trailing')).toEqual({ a: { b: '}' } });
  });

  it('validates output and logs cost', async () => {
    const usage: UsageRecord[] = [];
    const b = backend(['{"answer":"yes","score":4}']);
    const a = new ModelAdapter({ openai: b }, () => book, (u) => usage.push(u));
    const r = await a.complete({ agent: 'reader.read', tier: 'frontier', system: 'S', messages: [{ role: 'user', content: 'Q' }], schema: Out, schemaName: 'reader.read' });
    expect(r).toEqual({ answer: 'yes', score: 4 });
    expect(usage[0]).toMatchObject({ agent: 'reader.read', model: 'gpt-6.1-sol', input_tokens: 1000, output_tokens: 200, attempts: 1, ok: true });
    expect(usage[0].cost_usd).toBeCloseTo((1000 * 2 + 200 * 10) / 1e6);
    expect(b.requests[0].system).toContain('JSON Schema');
  });

  it('re-prompts with the validation error, at most twice', async () => {
    const b = backend(['not json', '{"answer":"x","score":9}', '{"answer":"x","score":3}']);
    const a = new ModelAdapter({ openai: b }, () => book);
    const r = await a.complete({ agent: 'x', tier: 'mid', system: 'S', messages: [{ role: 'user', content: 'Q' }], schema: Out, schemaName: 'x' });
    expect(r.score).toBe(3);
    expect(b.requests).toHaveLength(3);
    const last = b.requests[2].messages.at(-1)!.content;
    expect(last).toMatch(/score: Too big/);
  });

  it('fails after three bad attempts', async () => {
    const b = backend(['{}', '{}', '{}']);
    const usage: UsageRecord[] = [];
    const a = new ModelAdapter({ openai: b }, () => book, (u) => usage.push(u));
    await expect(a.complete({ agent: 'x', tier: 'mid', system: 'S', messages: [], schema: Out, schemaName: 'x' })).rejects.toBeInstanceOf(SchemaFailure);
    expect(usage[0]).toMatchObject({ ok: false, attempts: 3 });
  });

  it('routes tiers to the models configured in book.yaml', async () => {
    const custom = Book.parse({ title: 'T', models: { mid: { provider: 'openai-compatible', model: 'local-llm', price_in: 0, price_out: 0 } } });
    const b = backend(['{"answer":"a","score":1}']);
    const a = new ModelAdapter({ 'openai-compatible': b }, () => custom);
    await a.complete({ agent: 'x', tier: 'mid', system: 'S', messages: [], schema: Out, schemaName: 'x' });
    expect(b.requests[0].config.model).toBe('local-llm');
  });

  it('strictify makes objects closed and drops unsupported constraints', () => {
    const s = strictify(z.toJSONSchema(Out)) as any;
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(['answer', 'score']);
    expect(s.properties.score.maximum).toBeUndefined();
  });

  it('records and replays responses', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
    const live = backend(['{"answer":"recorded","score":2}']);
    const rec = new ModelAdapter({ openai: new RecordReplayBackend(dir, 'record', live) }, () => book);
    const opts = { agent: 'x', tier: 'mid' as const, system: 'S', messages: [{ role: 'user' as const, content: 'Q' }], schema: Out, schemaName: 'x.y' };
    await rec.complete(opts);
    const rep = new ModelAdapter({ openai: new RecordReplayBackend(dir, 'replay') }, () => book);
    expect(await rep.complete(opts)).toEqual({ answer: 'recorded', score: 2 });
    await expect(rep.complete({ ...opts, messages: [{ role: 'user', content: 'other' }] })).rejects.toThrow(/no recording/);
  });
});

describe('no em dashes from any agent', () => {
  it('rewrites em dashes and spaced en dashes as ordinary punctuation', () => {
    expect(undash('The clause is the hinge — though it could feel cheap.')).toBe('The clause is the hinge, though it could feel cheap.');
    expect(undash('She paused—then ran—and kept running.')).toBe('She paused, then ran, and kept running.');
    expect(undash('"I don\'t—" she said.')).toBe('"I don\'t…" she said.');
    expect(undash('—And then nothing.')).toBe('And then nothing.');
    expect(undash('What does it cost—?')).toBe('What does it cost?');
    expect(undash('Pages 10–12, a – b')).toBe('Pages 10–12, a, b');
  });

  it('leaves fields that quote the author verbatim alone', () => {
    const out = undashAll({ reply: 'Yes — go on', edits: [{ find: 'old—text', replace: 'new—text' }], quote: 'a—b', quotes: [{ text: 'c—d' }], verbatim: ['e—f'] });
    expect(out).toEqual({ reply: 'Yes, go on', edits: [{ find: 'old—text', replace: 'new, text' }], quote: 'a—b', quotes: [{ text: 'c—d' }], verbatim: ['e—f'] });
  });

  it('the adapter never returns one', async () => {
    const a = new ModelAdapter({ openai: backend(['{"answer":"yes — mostly","score":4}']) }, () => book, () => {});
    expect(await a.complete({ agent: 'reader.read', tier: 'frontier', system: 'S', messages: [{ role: 'user', content: 'Q' }], schema: Out, schemaName: 'reader.read' })).toEqual({ answer: 'yes, mostly', score: 4 });
  });
});


describe('Russian language and narrator contract', () => {
  it('keeps Russian punctuation in structured output and plain prose', async () => {
    const russian = Book.parse({
      title: 'Владыки подземелья', pov_mode: 'custom',
      narration: { profile: 'Рассказчик ненадёжен' },
      orthography: { yo_policy: 'always' },
    });
    const prose = '— Ты вернулся? — спросил он.';
    const b = backend([JSON.stringify({ answer: prose, score: 4 }), prose]);
    const a = new ModelAdapter({ openai: b }, () => russian);
    const system = '- Never write an em dash; use a comma, a colon, a full stop or parentheses.';
    const r = await a.complete({ agent: 'reader.read', tier: 'frontier', system, messages: [], schema: Out, schemaName: 'russian' });
    expect(r.answer).toBe(prose);
    expect(b.requests[0].system).not.toContain('Never write an em dash');
    expect(b.requests[0].system).toContain('Рассказчик ненадёжен');
    expect(b.requests[0].system).toContain('Пиши букву ё');
    expect(b.requests[0].system).toContain('JSON Schema');
    expect(await a.completeText({ agent: 'writer.write', tier: 'frontier', system, messages: [] })).toBe(prose);
    expect(b.requests[1].system).toContain('Рассказчик ненадёжен');
  });
});


describe('author documentation and narrator profile', () => {
  it('documents every active agent in Russian without sending the comment to the model', () => {
    const names = AgentName.options.filter((name) => !RETIRED_AGENTS.includes(name));
    for (const [name, film] of [...names.map((name) => [name, false] as const), ...FILM_AGENTS.map((name) => [name, true] as const)]) {
      const raw = builtinPrompt(name, film);
      expect(raw).toMatch(/^<!-- quillgon-agent: [^\n]*[А-Яа-яЁё]/);
      expect(bookSystem(raw, book)).toBe(stripPromptNotes(raw));
      expect(stripPromptNotes(raw)).not.toContain('quillgon-agent:');
    }
    expect(stripPromptNotes('<!-- ordinary comment -->\nText')).toBe('<!-- ordinary comment -->\nText');
  });
  it('adds help to an older custom prompt without changing its instructions', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quillgon-prompt-'));
    try {
      fs.mkdirSync(path.join(dir, 'prompts'));
      fs.writeFileSync(path.join(dir, 'prompts', 'writer.md'), 'My exact custom instructions.\n');
      const loaded = loadPrompt('writer', dir);
      expect(loaded).toMatch(/^<!-- quillgon-agent:/);
      expect(bookSystem(loaded, book)).toBe('My exact custom instructions.\n');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('reads the enabled narrator file again after an author edit', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quillgon-narrator-'));
    try {
      const b = Book.parse({ title: 'Роман', narration: { narrator_profile: 'narrator.md' } });
      fs.writeFileSync(path.join(dir, 'narrator.md'), 'Первая перспектива.');
      expect(bookSystem('Writer', b, dir)).toContain('Первая перспектива.');
      fs.writeFileSync(path.join(dir, 'narrator.md'), 'Другая перспектива.');
      expect(bookSystem('Writer', b, dir)).toContain('Другая перспектива.');
      expect(bookSystem('Writer', b, dir)).not.toContain('Первая перспектива.');
      const off = Book.parse({ ...b, narration: {} });
      expect(bookSystem('Writer', off, dir)).not.toContain('Другая перспектива.');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
