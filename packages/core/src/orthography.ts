import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { bookLanguage, type Book } from './schemas/index.js';
import { fromYaml } from './util.js';
import type { GraphStore } from './store.js';
import type { Progress } from './engine/style-passes.js';

export const AuthorDictionary = z.object({
  words: z.array(z.string().trim().min(1).max(100)).max(5000).default([]),
  ignore_rules: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).max(200).default([]),
});
export type AuthorDictionary = z.infer<typeof AuthorDictionary>;

export function readAuthorDictionary(dir: string): AuthorDictionary {
  const file = path.join(dir, 'style', 'dictionary.yaml');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw new Error('Недопустимый файл style/dictionary.yaml');
    return AuthorDictionary.parse(fromYaml(fs.readFileSync(file, 'utf8')) ?? {});
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return AuthorDictionary.parse({});
    throw e;
  }
}

const LTResponse = z.object({
  warnings: z.object({ incompleteResults: z.boolean().optional() }).optional(),
  matches: z.array(z.object({
    message: z.string(),
    offset: z.number().int().min(0),
    length: z.number().int().min(0),
    replacements: z.array(z.object({ value: z.string() })).default([]),
    rule: z.object({ id: z.string(), issueType: z.string().optional() }),
  })).max(20000),
});
export interface OrthographyFinding {
  scene: string;
  offset: number;
  length: number;
  text: string;
  rule: string;
  category: string;
  message: string;
  replacements: string[];
}
export interface OrthographyReport {
  checked_at: string;
  language: string;
  scenes: number;
  findings: OrthographyFinding[];
}

/** Split on paragraph/word boundaries without losing offsets or splitting surrogate pairs. */
export function* proofreadingChunks(text: string, limit = 10000): Generator<{ offset: number; text: string }> {
  if (!Number.isInteger(limit) || limit < 2) throw new Error('Invalid proofreading chunk size');
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + limit, text.length);
    if (end < text.length) {
      const min = start + Math.floor(limit / 2);
      const paragraph = text.lastIndexOf('\n', end - 1);
      const space = text.lastIndexOf(' ', end - 1);
      if (paragraph >= min) end = paragraph + 1;
      else if (space >= min) end = space + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
    }
    yield { offset: start, text: text.slice(start, end) };
    start = end;
  }
}

/** Explicit, local-only check. Suggestions are never applied to the manuscript automatically. */
export async function checkOrthography(
  text: string,
  scene: string,
  book: Book,
  dictionary: AuthorDictionary = AuthorDictionary.parse({}),
  fetcher: typeof fetch = fetch,
  englishVariant: 'en-US' | 'en-GB' = 'en-US',
): Promise<OrthographyFinding[]> {
  if (book.orthography?.checker !== 'languagetool') throw new Error('Включите локальный LanguageTool в настройках книги.');
  const port = book.orthography.languagetool_port ?? 8081;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Некорректный порт LanguageTool');
  const url = 'http://127.0.0.1:' + port + '/v2/check';
  const language = bookLanguage(book) === 'ru-RU' ? 'ru' : englishVariant;
  const words = new Set(dictionary.words.map((w) => w.normalize('NFC').toLowerCase()));
  const ignored = new Set(dictionary.ignore_rules);
  const out: OrthographyFinding[] = [];
  for (const chunk of proofreadingChunks(text)) {
    if (!chunk.text.trim()) continue;
    let response: Response;
    try {
      response = await fetcher(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
        body: new URLSearchParams({ language, text: chunk.text }),
      });
    } catch (e) {
      throw new Error('Не удалось обратиться к локальному LanguageTool (' + url + '). Проверьте, что сервер запущен.', { cause: e });
    }
    if (!response.ok) throw new Error('LanguageTool вернул HTTP ' + response.status);
    const result = LTResponse.parse(await response.json());
    if (result.warnings?.incompleteResults) throw new Error('LanguageTool вернул неполные результаты; проверка не завершена.');
    for (const m of result.matches) {
      if (m.offset + m.length > chunk.text.length || ignored.has(m.rule.id)) continue;
      const value = chunk.text.slice(m.offset, m.offset + m.length);
      const category = m.rule.issueType ?? 'unknown';
      if (category === 'misspelling' && words.has(value.normalize('NFC').toLowerCase())) continue;
      out.push({ scene, offset: chunk.offset + m.offset, length: m.length, text: value, rule: m.rule.id,
        category, message: m.message, replacements: m.replacements.slice(0, 8).map((r) => r.value) });
    }
  }
  return out;
}

export async function runOrthographyCheck(store: GraphStore, scene?: string, progress: Progress = () => undefined): Promise<OrthographyReport> {
  const book = store.book;
  if (book.orthography?.checker !== 'languagetool') throw new Error('Включите локальный LanguageTool в настройках книги.');
  const dictionary = readAuthorDictionary(store.dir);
  const selected = scene ? [scene] : store.order();
  const written = selected.map((id) => store.scene(id)).filter((s) => s.prose?.body.trim());
  const report: OrthographyReport = { checked_at: new Date().toISOString(), language: bookLanguage(book), scenes: written.length, findings: [] };
  for (const [i, entry] of written.entries()) {
    progress('orthography', 'Орфография и грамматика: ' + (entry.card.title || entry.id) + ' (' + (i + 1) + '/' + written.length + ')');
    report.findings.push(...await checkOrthography(entry.prose!.body, entry.id, book, dictionary, fetch,
      store.project.style.sheet.spelling === 'uk' ? 'en-GB' : 'en-US'));
  }
  store.writeReport('orthography-latest.json', JSON.stringify(report, null, 2));
  return report;
}
