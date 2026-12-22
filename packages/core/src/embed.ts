import type { Project, SceneEntry } from './project.js';

/**
 * Scene embeddings for similarity queries ("which later scenes resemble this change?",
 * "nearest scenes to avoid repeating images").
 *
 * The default embedder is local and deterministic: hashed, sublinear TF vectors over
 * word unigrams and bigrams with stopwords removed. No network, no model, stable across
 * runs, which keeps the impact analyser testable. A model-backed embedder can be
 * plugged in through the same interface.
 */
export interface Embedder {
  readonly name: string;
  readonly dims: number;
  embed(texts: string[]): Promise<number[][]> | number[][];
}

const STOP = new Set(
  `a an and are as at be been but by for from had has have he her hers him his i if in into is it its me my no not of on or our she so than that the their them then there they this to too up us was we were what when where which who will with would you your
  said says say just like out over back down off now one all any some about could did do does get got go going know more only own same should through very can will after before again once here how why still even s t d ll re ve m o`.split(/\s+/),
);

// A light Russian suffix stemmer for local similarity, not a morphological dictionary.
// Fold ё only in the search index, never in the manuscript.
const RU_STOP = new Set(
  'а без бы был была были было быть в вам вас весь во вот все всё вы где да даже для до его ее её ей если есть еще ещё же за здесь и из или им их к как ко когда кого кто ли либо мне мог мой мы на над нам нас не него нее неё нет ни них но ну о об один он она они оно от по под при про раз с сам себе себя со так там те тем то того той только том тот ту тут ты у уж уже хотя чем что чтобы это этот эта эти я'.split(' '),
);

export function russianStem(word: string): string {
  const w = word.toLowerCase().replace(/ё/g, 'е');
  const rv = w.search(/[аеиоуыэюя]/u);
  if (rv < 0 || rv >= w.length - 2 || w.length < 4) return w;
  const prefix = w.slice(0, rv + 1);
  let tail = w.slice(rv + 1);
  const cut = (re: RegExp): boolean => {
    const next = tail.replace(re, '');
    if (next === tail) return false;
    tail = next;
    return true;
  };
  if (!cut(/(?:ивши|ывши|ившись|ывшись|ив|ыв)$/u) && !cut(/(?<=[ая])(?:вшись|вши|в)$/u)) {
    cut(/(?:ся|сь)$/u);
    if (cut(/(?:ими|ыми|его|ого|ему|ому|ее|ие|ые|ое|ей|ий|ый|ой|ем|им|ым|ом|их|ых|ую|юю|ая|яя|ою|ею)$/u)) {
      if (!cut(/(?:ивш|ывш|ующ)$/u)) cut(/(?<=[ая])(?:ем|нн|вш|ющ|щ)$/u);
    } else if (!cut(/(?:ила|ыла|ена|ейте|уйте|ите|или|ыли|ей|уй|ил|ыл|им|ым|ен|ило|ыло|ено|ят|ует|уют|ит|ыт|ены|ить|ыть|ишь|ую|ю)$/u)
      && !cut(/(?<=[ая])(?:ла|на|ете|йте|ли|й|л|ем|н|ло|но|ет|ют|ны|ть|ешь|нно)$/u)) {
      cut(/(?:иями|ями|ами|ией|иям|ием|иях|ев|ов|ие|ье|еи|ии|ей|ой|ий|ям|ям|ем|ам|ом|ах|иях|ях|ию|ью|ия|ья|а|е|и|й|о|у|ы|ь|ю|я)$/u);
    }
  }
  cut(/и$/u);
  if (!cut(/ь$/u)) {
    cut(/(?:ейше|ейш)$/u);
    tail = tail.replace(/нн$/u, 'н');
  }
  const stem = prefix + tail;
  return stem.length >= 3 ? stem : w;
}

/** Light stemmer: enough to fold plurals and common suffixes together. */
function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokens(text: string): string[] {
  return (text.normalize('NFC').toLowerCase().match(/[\p{L}][\p{L}'’-]*/gu) ?? [])
    .map((w) => w.replace(/['’].*$/, ''))
    .filter((w) => w.length > 2 && !STOP.has(w) && !RU_STOP.has(w.replace(/ё/g, 'е')))
    .map((w) => /^[а-яё]+$/u.test(w) ? russianStem(w) : /^[a-z-]+$/.test(w) ? stem(w) : w);
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class LocalEmbedder implements Embedder {
  readonly name = 'local-hash-v2-ru';
  constructor(readonly dims = 512) {}

  embedOne(text: string): number[] {
    const v = new Float64Array(this.dims);
    const toks = tokens(text);
    const counts = new Map<string, number>();
    for (let i = 0; i < toks.length; i++) {
      counts.set(toks[i], (counts.get(toks[i]) ?? 0) + 1);
      if (i + 1 < toks.length) {
        const bg = `${toks[i]}_${toks[i + 1]}`;
        counts.set(bg, (counts.get(bg) ?? 0) + 0.5);
      }
    }
    for (const [t, c] of counts) {
      const h = fnv1a(t);
      const sign = h & 1 ? 1 : -1;
      v[h % this.dims] += sign * (1 + Math.log(c));
    }
    let norm = 0;
    for (const x of v) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    return Array.from(v, (x) => x / norm);
  }

  embed(texts: string[]): number[][] {
    return texts.map((t) => this.embedOne(t));
  }
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** The text a scene is embedded from: its card plus its prose. */
export function sceneText(s: SceneEntry, p?: Project): string {
  const c = s.card;
  const names = (ids: string[]) => ids.map((id) => p?.characters.get(id)?.bio.name ?? id).join(' ');
  return [
    c.title,
    c.purpose,
    c.beats.join(' '),
    c.outcome,
    names(c.characters),
    c.reveals.join(' ').replace(/-/g, ' '),
    s.prose?.body ?? '',
  ].join('\n');
}
