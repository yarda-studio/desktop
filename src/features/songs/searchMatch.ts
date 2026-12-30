import {
  collapseRepeats,
  normalizeSearchText,
  tokenSimilarity,
  type GlobalHymn,
} from "./globalHymnsLogic.ts";

/** [start, end) character offsets to highlight. */
export type Range = [number, number];

export interface SearchableSong {
  title: string;
  author: string;
  sections: { label: string; lines: string[] }[];
  /** Other searched text, such as alternate titles; shown only when nothing else matched. */
  extra?: { label: string; text: string }[];
}

export interface SongMatch {
  title: Range[];
  author: Range[];
  /** The line that matched, when the title alone does not explain the result. */
  snippet: { label: string; text: string; ranges: Range[] } | null;
}

interface Word {
  norm: string;
  start: number;
  end: number;
}

const NONE: SongMatch = { title: [], author: [], snippet: null };
/** Characters kept before the match when a long line has to be cut. */
const LEAD = 30;

function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  for (const m of text.matchAll(/[\p{L}\p{M}\p{N}'’`]+/gu)) {
    const norm = normalizeSearchText(m[0]);
    if (norm) out.push({ norm, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

type Same = (token: string, word: string, isLast: boolean) => boolean;
// The last word may still be being typed, so it only has to start the word.
const exact: Same = (t, w, isLast) => w === t || (isLast && w.startsWith(t));
const loose: Same = (t, w) => tokenSimilarity(t, w) > 0;

/** Words matching all tokens in order, skipping at most `gap` words between them. */
function findPhrase(words: Word[], tokens: string[], same: Same, gap: number): Word[] | null {
  for (let s = 0; s < words.length; s++) {
    if (!same(tokens[0], words[s].norm, tokens.length === 1)) continue;
    const hit = [words[s]];
    let pos = s;
    for (let t = 1; t < tokens.length; t++) {
      let next = -1;
      for (let j = pos + 1; j < words.length && j <= pos + 1 + gap; j++) {
        if (same(tokens[t], words[j].norm, t === tokens.length - 1)) {
          next = j;
          break;
        }
      }
      if (next === -1) break;
      hit.push(words[next]);
      pos = next;
    }
    if (hit.length === tokens.length) return hit;
  }
  return null;
}

/** Join neighbouring words into one highlight so a phrase reads as a unit. */
function toRanges(text: string, words: Word[]): Range[] {
  const out: Range[] = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && !/[\p{L}\p{N}]/u.test(text.slice(last[1], w.start))) last[1] = w.end;
    else out.push([w.start, w.end]);
  }
  return out;
}

function snippet(label: string, text: string, hit: Word[]) {
  // Keep only the lines the match touches.
  const from = text.lastIndexOf("\n", hit[0].start) + 1;
  const nl = text.indexOf("\n", hit[hit.length - 1].end);
  const to = nl === -1 ? text.length : nl;
  let start = from;
  if (hit[0].start - from > LEAD * 2) {
    start = text.indexOf(" ", hit[0].start - LEAD) + 1;
    if (start === 0 || start > hit[0].start) start = hit[0].start;
  }
  const lead = start > from ? "…" : "";
  const shift = lead.length - start;
  return {
    label,
    text: lead + text.slice(start, to).replace(/\n/g, " "),
    ranges: toRanges(text, hit).map(([a, b]): Range => [a + shift, b + shift]),
  };
}

/** Explain why a song is in the results: which part of it matched, and where. */
export function findSongMatch(song: SearchableSong, query: string): SongMatch {
  const full = normalizeSearchText(query).split(" ").filter(Boolean);
  if (full.length === 0) return NONE;
  const once = collapseRepeats(full);
  const queries = once.length < full.length ? [full, once] : [full];

  const title = wordsOf(song.title);
  const author = wordsOf(song.author);
  const blocks = song.sections.map((s) => {
    const text = s.lines.join("\n");
    return { label: s.label, text, words: wordsOf(text) };
  });

  // Exact wording first, then typos and skipped words; the title wins a tie.
  for (const [same, gap] of [[exact, 0], [loose, 2]] as const) {
    for (const tokens of queries) {
      const inTitle = findPhrase(title, tokens, same, gap);
      if (inTitle) return { ...NONE, title: toRanges(song.title, inTitle) };
      const inAuthor = findPhrase(author, tokens, same, gap);
      if (inAuthor) return { ...NONE, author: toRanges(song.author, inAuthor) };
      for (const b of blocks) {
        const hit = findPhrase(b.words, tokens, same, gap);
        if (hit) return { ...NONE, snippet: snippet(b.label, b.text, hit) };
      }
      for (const e of song.extra ?? []) {
        const hit = findPhrase(wordsOf(e.text), tokens, same, gap);
        if (hit) return { ...NONE, snippet: snippet(e.label, e.text, hit) };
      }
    }
  }

  // Words scattered over the song: mark them, and quote the line with most of the rest.
  const matching = (words: Word[], tokens: string[]) =>
    words.filter((w) => tokens.some((t) => loose(t, w.norm, false)));
  const titleHit = matching(title, once);
  const authorHit = matching(author, once);
  const rest = once.filter((t) => ![...titleHit, ...authorHit].some((w) => loose(t, w.norm, false)));
  let best: SongMatch["snippet"] = null;
  let bestCount = 0;
  if (rest.length > 0) {
    for (const s of song.sections) {
      for (const line of s.lines) {
        const hit = matching(wordsOf(line), rest);
        const count = rest.filter((t) => hit.some((w) => loose(t, w.norm, false))).length;
        if (count > bestCount) {
          bestCount = count;
          best = snippet(s.label, line, hit);
        }
      }
    }
  }
  return {
    title: toRanges(song.title, titleHit),
    author: toRanges(song.author, authorHit),
    snippet: best,
  };
}

export function hymnSearchExtras(h: GlobalHymn): { label: string; text: string }[] {
  return [
    ...(h.alternate_titles ?? []).map((text) => ({ label: "Also listed as", text })),
    { label: "First line", text: h.first_line },
    { label: "Tune", text: h.tune?.name ?? "" },
    ...h.tags.map((text) => ({ label: "Tag", text })),
  ].filter((e) => e.text);
}
