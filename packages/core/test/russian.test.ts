import { describe, expect, it } from 'vitest';
import {
  Book, StyleSheet, bookLanguage, preserveBookPunctuation, quotedSpans, dialogueDashPositions,
  narrationMask, literalPhraseRegex, tokens, russianStem, LocalEmbedder, cosine,
  checkStyle, applyFixes, fingerprint, suggestSheet, parseBannedPatterns, findBannedPatterns,
  slugify, checkOrthography, proofreadingChunks, AuthorDictionary,
} from '../src/index.js';

describe('Russian manuscript support', () => {
  const book = Book.parse({ title: 'Владыки подземелья' });

  it('infers Russian for existing titles and accepts an explicit custom narrator', () => {
    expect(bookLanguage(book)).toBe('ru-RU');
    expect(preserveBookPunctuation(book)).toBe(true);
    expect(bookLanguage(Book.parse({ title: book.title, language: 'en' }))).toBe('en');
    expect(preserveBookPunctuation(Book.parse({ title: 'English' }))).toBe(false);
    expect(Book.parse({ title: book.title, pov_mode: 'custom', narration: { profile: 'Ненадёжный рассказчик' } }).pov_mode).toBe('custom');
    expect(Book.safeParse({ title: book.title, narration: { narrator_profile: '../secret.md' } }).success).toBe(false);
  });

  it('recognises dash dialogue and attribution without confusing a dash within speech', () => {
    const prose = '— Ты вернулся? — спросил Иван.\n— Я — владыка.\n— Я, — сказал Иван, — ухожу.';
    expect(quotedSpans(prose).map((s) => s.text)).toEqual(['Ты вернулся?', 'Я — владыка.', 'Я,', 'ухожу.']);
    expect(dialogueDashPositions(prose).size).toBe(6);
    expect(narrationMask(prose)).toContain('спросил Иван.');
    expect(narrationMask(prose)).not.toContain('Ты вернулся?');
    expect(narrationMask(prose)).toHaveLength(prose.length);
    expect(quotedSpans('«Он сказал: „Иду“».')[0]?.text).toBe('Он сказал: „Иду“');
  });

  it('matches Cyrillic whole words and preserves correctly formatted dialogue', () => {
    expect([...('мир мирный полумир Мир').matchAll(literalPhraseRegex('мир'))].map((m) => m[0])).toEqual(['мир', 'Мир']);
    const sheet = StyleSheet.parse({ spelling: 'ru', quotes: 'guillemets', em_dashes: 'ban', exclamations: 'dialogue-only', prefer: [{ avoid: 'мана', use: 'сила' }] });
    const text = '— Стой! — сказал Иван.\n\nмана манат Мана.';
    const report = checkStyle(text, sheet, { book });
    expect(report.violations.filter((v) => ['em-dash', 'exclamation', 'quotes'].includes(v.rule))).toEqual([]);
    expect(applyFixes(text, report.violations).text).toBe('— Стой! — сказал Иван.\n\nсила манат Сила.');
    const patterns = parseBannedPatterns('- em-dash: /—/\n- мир', { preservePunctuation: true });
    expect(findBannedPatterns('— мир мирный Мир.', patterns).map((v) => v.match)).toEqual(['мир', 'Мир']);
  });

  it('measures Russian samples without learning a prohibition on dialogue dashes', () => {
    const fp = fingerprint('— Привет! — сказал Иван.');
    expect(fp.quotes).toBe('dash');
    expect(fp.spelling).toBe('ru');
    expect(fp.em_dashes_per_1000).toBe(0);
    expect(fp.dialogue_share).toBeGreaterThan(0);
    expect(suggestSheet(fp).em_dashes).toBe('allow');
  });

  it('treats a long Russian sentence as guidance while enforcing explicit author exclusions', () => {
    const sheet = StyleSheet.parse({ spelling: 'ru', sentence_words: { max: 8 }, never: ['табу'] });
    const text = 'Рассказчик охотно задержался здесь, потому что последняя подробность меняла весь смысл его истории.';
    const report = checkStyle(text, sheet, { book });
    expect(report.violations).toContainEqual(expect.objectContaining({ rule: 'sentence-length', kind: 'guided' }));
    expect(report.enforced).toBe(0);
    const excluded = checkStyle(`${text} табу.`, sheet, { book });
    expect(excluded.violations).toContainEqual(expect.objectContaining({ rule: 'never', kind: 'enforced' }));
    expect(excluded.enforced).toBe(1);
    const english = checkStyle('The narrator paused here because the last detail changed the meaning of the whole story.',
      StyleSheet.parse({ sentence_words: { max: 8 } }), { book: Book.parse({ title: 'Novel', language: 'en' }) });
    expect(english.violations).toContainEqual(expect.objectContaining({ rule: 'sentence-length', kind: 'enforced' }));
  });

  it('indexes Cyrillic inflections, preserves English tokens and transliterates IDs', () => {
    expect(russianStem('подземелье')).toBe(russianStem('подземелья'));
    expect(tokens('В подземелье')).toEqual(tokens('из подземелья'));
    expect(tokens('the dragon')).toEqual(['dragon']);
    const e = new LocalEmbedder();
    expect(cosine(e.embedOne('подземелье дракона'), e.embedOne('подземелья драконов'))).toBeGreaterThan(cosine(e.embedOne('подземелье дракона'), e.embedOne('деревня и река')));
    expect(slugify('Иван Петров')).toBe('ivan-petrov');
  });

  it('checks only the local LanguageTool and exempts dictionary spelling, not grammar', async () => {
    const localBook = Book.parse({ title: book.title, orthography: { checker: 'languagetool' } });
    const fake: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('http://127.0.0.1:8081/v2/check');
      expect(init?.redirect).toBe('error');
      expect((init?.body as URLSearchParams).get('language')).toBe('ru');
      return new Response(JSON.stringify({ matches: [
        { message: 'Имя', offset: 0, length: 5, replacements: [], rule: { id: 'RU_SPELL', issueType: 'misspelling' } },
        { message: 'Грамматика', offset: 0, length: 5, replacements: [], rule: { id: 'RU_GRAMMAR', issueType: 'grammar' } },
      ] }));
    };
    const findings = await checkOrthography('Арвек идёт.', 's01', localBook, AuthorDictionary.parse({ words: ['Арвек'] }), fake);
    expect(findings.map((f) => f.rule)).toEqual(['RU_GRAMMAR']);
    expect(findings[0]?.text).toBe('Арвек');
    await expect(checkOrthography('Арвек идёт.', 's01', book, undefined, fake)).rejects.toThrow();
  });

  it('keeps UTF-16 offsets when splitting text for local proofing', () => {
    const text = 'слово 😀 слово.\nДругое предложение.';
    const chunks = [...proofreadingChunks(text, 8)];
    expect(chunks.map((c) => c.text).join('')).toBe(text);
    for (const c of chunks) {
      expect(text.slice(c.offset, c.offset + c.text.length)).toBe(c.text);
      expect(/[\uD800-\uDBFF]$/.test(c.text)).toBe(false);
    }
  });
});
