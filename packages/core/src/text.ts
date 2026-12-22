/** Text segmentation shared by dialogue attribution, style checks and fingerprints. */

const OPEN = new Map<string, string>([["'", "'"], ['‘', '’'], ['"', '"'], ['“', '”'], ['«', '»'], ['„', '“']]);
const BEFORE_OPEN = /[\s(—–-]/u;
const AFTER_CLOSE = /[\s,.;:!?…—–)\]»“”]/u;
const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** Exact literal match with Unicode word boundaries (JS \b is ASCII-only). */
export function literalPhraseRegex(phrase: string, flags = 'giu'): RegExp {
  const clean = phrase.trim();
  if (!clean) return /(?!) /gu;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(
    (WORD_CHAR.test(clean[0]) ? '(?<![\\p{L}\\p{N}_])' : '') + escaped
      + (WORD_CHAR.test(clean[clean.length - 1]) ? '(?![\\p{L}\\p{N}_])' : ''),
    flags.includes('u') ? flags : flags + 'u',
  );
}
export const hasCyrillic = (text: string): boolean => /\p{Script=Cyrillic}/u.test(text);

export interface SpeechSpan { start: number; end: number; text: string }

/**
 * Russian dialogue paragraphs. Only a dash at the beginning of a line starts a
 * speech turn. After punctuation, a spaced dash can switch to or from the
 * author's words. A dash inside an utterance ("Я — владыка") is not a switch.
 * This is intentionally a conservative heuristic, not a full syntactic parser.
 */
function dashLine(line: string, offset: number): { spans: SpeechSpan[]; dashes: number[] } | null {
  const open = /^[ \t]*([—–])[ \t]+/u.exec(line);
  if (!open) return null;
  const dashes = [offset + open[0].indexOf(open[1])];
  const spans: SpeechSpan[] = [];
  let speech = true;
  let start = open[0].length;
  let marker = open[0].indexOf(open[1]);
  const push = (end: number) => {
    const value = line.slice(start, end).trim();
    if (value) spans.push({ start: offset + marker, end: offset + end, text: value });
  };
  for (const sep of line.matchAll(/([,.:;!?…])([ \t]+)([—–])[ \t]+/gu)) {
    const dash = sep.index! + sep[1].length + sep[2].length;
    if (dash < start) continue;
    // In speech, comma/terminal punctuation followed by an em dash and lower
    // case usually marks attribution. In author words it resumes the same turn.
    const next = line.slice(sep.index! + sep[0].length);
    if (speech && !/^[\p{Ll}«„"'(]/u.test(next) && !/^[\p{Lu}][\p{L}-]+(?:\s+[\p{L}-]+){0,2}\s+(?:сказал[аи]?|ответил[аи]?|спросил[аи]?|прошептал[аи]?|воскликнул[аи]?|пробормотал[аи]?|возразил[аи]?|произн[её]с(?:ла|ли)?|кивнул[аи]?|усмехнул(?:ся|ась|ись)|поднял[аи]?|покачал[аи]?)(?![\p{L}])/u.test(next)) continue;
    dashes.push(offset + dash);
    if (speech) push(dash);
    speech = !speech;
    marker = dash;
    start = sep.index! + sep[0].length;
  }
  if (speech) push(line.length);
  return { spans, dashes };
}

function quoteLine(para: string, offset = 0): SpeechSpan[] {
  const spans: SpeechSpan[] = [];
  let open = -1;
  const close: string[] = [];
  for (let i = 0; i < para.length; i++) {
    const ch = para[i];
    const prev = i > 0 ? para[i - 1] : ' ';
    const next = i + 1 < para.length ? para[i + 1] : ' ';
    if (open < 0) {
      if (OPEN.has(ch) && BEFORE_OPEN.test(prev) && !/\s/u.test(next)) {
        open = i;
        close.push(OPEN.get(ch)!);
      }
    } else if (ch === close[close.length - 1] && !/\s/u.test(prev) && (close.length > 1 || AFTER_CLOSE.test(next))) {
      // For straight apostrophes, keep contractions and possessives inside quotes.
      if ((ch === "'" || ch === '’') && WORD_CHAR.test(prev) && WORD_CHAR.test(next)) continue;
      close.pop();
      if (!close.length) {
        spans.push({ start: offset + open, end: offset + i + 1, text: para.slice(open + 1, i) });
        open = -1;
      }
    } else if ((ch === '«' || ch === '„' || ch === '“') && OPEN.has(ch) && ch !== close[close.length - 1]) {
      close.push(OPEN.get(ch)!);
    }
  }
  return spans;
}

/** Quoted and Russian dash-led speech spans, with original UTF-16 offsets. */
export function quotedSpans(para: string): SpeechSpan[] {
  if (!/^[ \t]*[—–][ \t]+/m.test(para)) return quoteLine(para);
  const out: SpeechSpan[] = [];
  let offset = 0;
  for (const line of para.split('\n')) {
    out.push(...(dashLine(line, offset)?.spans ?? quoteLine(line, offset)));
    offset += line.length + 1;
  }
  return out;
}

/** Delimiters in Russian direct speech, excluded from narration dash limits. */
export function dialogueDashPositions(text: string): Set<number> {
  const positions = new Set<number>();
  let offset = 0;
  for (const line of text.split('\n')) {
    for (const at of dashLine(line, offset)?.dashes ?? []) positions.add(at);
    offset += line.length + 1;
  }
  return positions;
}

export interface Segment {
  start: number;
  end: number;
  text: string;
  dialogue: boolean;
}

/** Split a paragraph into narration and dialogue segments. */
export function segments(para: string, offset = 0): Segment[] {
  const out: Segment[] = [];
  let cursor = 0;
  for (const s of quotedSpans(para)) {
    if (s.start > cursor) out.push({ start: offset + cursor, end: offset + s.start, text: para.slice(cursor, s.start), dialogue: false });
    out.push({ start: offset + s.start, end: offset + s.end, text: para.slice(s.start, s.end), dialogue: true });
    cursor = s.end;
  }
  if (cursor < para.length) out.push({ start: offset + cursor, end: offset + para.length, text: para.slice(cursor), dialogue: false });
  return out;
}

export interface Paragraph {
  start: number;
  end: number;
  text: string;
}

export function paragraphs(text: string): Paragraph[] {
  const out: Paragraph[] = [];
  const re = /\n\s*\n/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > start) out.push({ start, end: m.index, text: text.slice(start, m.index) });
    start = m.index + m[0].length;
  }
  if (start < text.length) out.push({ start, end: text.length, text: text.slice(start) });
  return out.filter((p) => p.text.trim());
}

export interface Sentence {
  start: number;
  end: number;
  text: string;
  words: number;
}

const ABBREV = /\b(Mr|Mrs|Ms|Dr|St|Mt|Jr|Sr|vs|etc|e\.g|i\.e)\.$/;
const RU_ABBREV = /(?:^|[^\p{L}])(?:г|ул|д|стр|рис|им|тов|проф|акад|т|п|и|др|руб|коп|см|ср)\.$/iu;

/** Sentences across a text, with offsets. Dialogue inside a sentence stays part of it. */
export function sentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  for (const p of paragraphs(text)) {
    let start = 0;
    const t = p.text;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;
      let j = i + 1;
      while (j < t.length && /[.!?…'’"”»“)\]]/u.test(t[j])) j++;
      if (j < t.length && !/\s/.test(t[j])) continue;
      if (ABBREV.test(t.slice(Math.max(0, i - 5), i + 1)) || (j < t.length && RU_ABBREV.test(t.slice(Math.max(0, i - 10), i + 1)))) continue;
      const nextStart = t.slice(j).search(/\S/);
      if (nextStart >= 0 && /\p{Ll}/u.test(t[j + nextStart])) continue; // 'Yes,' he said. / ...dialogue continues
      const seg = t.slice(start, j);
      if (seg.trim()) out.push({ start: p.start + start, end: p.start + j, text: seg.trim(), words: countWords(seg) });
      start = j;
      i = j - 1;
    }
    const rest = t.slice(start);
    if (rest.trim()) out.push({ start: p.start + start, end: p.end, text: rest.trim(), words: countWords(rest) });
  }
  return out;
}

export function countWords(s: string): number {
  return (s.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
}

/** Narration only (dialogue and *italic thoughts* removed), keeping offsets via spaces. */
export function narrationMask(text: string): string {
  let out = '';
  for (const p of paragraphs(text)) {
    out = out.padEnd(p.start, ' ');
    for (const s of segments(p.text, p.start)) out = out.padEnd(s.start, ' ') + (s.dialogue ? ' '.repeat(s.text.length) : s.text);
  }
  out = out.padEnd(text.length, ' ');
  return out.replace(/\*[^*\n]+\*/g, (m) => ' '.repeat(m.length));
}
