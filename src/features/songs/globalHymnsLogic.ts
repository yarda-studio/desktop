import type { Song } from "./api.ts";

export interface GlobalHymnAuthor {
  name: string;
  role: "words" | "translator";
  born?: number;
  died?: number;
  anonymous?: boolean;
}

export interface GlobalHymnSection {
  key: string;
  label: string;
  lines: string[];
}

export interface GlobalHymn {
  id: string;
  hash: string;
  title: string;
  alternate_titles?: string[];
  first_line: string;
  authors: GlobalHymnAuthor[];
  tune?: { name?: string; meter?: string };
  first_published?: { year?: number; in?: string };
  text_source?: { title?: string; year?: number; url?: string };
  copyright: string;
  sections: GlobalHymnSection[];
  arrangement: string[];
  tags: string[];
  withdrawn?: { date: string; reason: string };
}

export interface CatalogManifest {
  format: number;
  version: string;
  generated_at: string;
  count: number;
  catalog?: string;
}

export interface CatalogPayload {
  format: number;
  version: string;
  generated_at: string;
  hymns: GlobalHymn[];
}

export interface CachedCatalog {
  version: string;
  generated_at: string;
  checked_at: number;
  hymns: GlobalHymn[];
}

export interface CatalogTransport {
  fetchManifest: () => Promise<CatalogManifest>;
  fetchCatalog: (manifest: CatalogManifest) => Promise<CatalogPayload>;
}

export const CHECK_INTERVAL_MS = 5 * 60 * 1000;

export function formatGlobalAuthors(authors: GlobalHymnAuthor[]): string {
  return authors
    .map((a) => {
      const years = a.anonymous
        ? ""
        : a.born
          ? ` (${a.born}–${a.died ?? "?"})`
          : a.died
            ? ` (d. ${a.died})`
            : "";
      return `${a.name}${a.role === "translator" ? ", tr." : ""}${years}`;
    })
    .join("; ");
}

/**
 * Convert a global public-domain hymn into a `Song` ready for previewing
 * or saving into the user's personal or team library.
 */
export function globalHymnToSong(
  hymn: GlobalHymn,
  collection = "default",
): Song {
  const sections = hymn.sections.map((s) => ({
    key: s.key,
    label: s.label,
    lyrics: s.lines.join("\n"),
  }));
  const defaultOrder = sections.map((s) => s.key);
  const arrangement =
    hymn.arrangement.length > 0 &&
    (hymn.arrangement.length !== defaultOrder.length ||
      hymn.arrangement.some((k, i) => k !== defaultOrder[i]))
      ? [...hymn.arrangement]
      : [];

  const noteLines: string[] = [];
  if (hymn.first_published?.in || hymn.first_published?.year) {
    const pub = [hymn.first_published.in, hymn.first_published.year ? `(${hymn.first_published.year})` : ""]
      .filter(Boolean)
      .join(" ");
    noteLines.push(`First published: ${pub}`);
  }
  if (hymn.text_source?.url) {
    noteLines.push(`Source: ${hymn.text_source.url}`);
  } else if (hymn.text_source?.title || hymn.text_source?.year) {
    const src = [hymn.text_source.title, hymn.text_source.year ? `(${hymn.text_source.year})` : ""]
      .filter(Boolean)
      .join(" ");
    noteLines.push(`Text source: ${src}`);
  }
  if (hymn.tune?.name) {
    noteLines.push(
      `Tune: ${hymn.tune.name}${hymn.tune.meter ? ` (${hymn.tune.meter})` : ""}`,
    );
  }

  return {
    id: null,
    title: hymn.title,
    author: formatGlobalAuthors(hymn.authors),
    copyright: hymn.copyright || "Public domain",
    ccli_number: "",
    key: "",
    tempo: "",
    tags: [collection.trim() || "default"],
    notes: noteLines.join("\n"),
    arrangement,
    favourite: false,
    sections,
    updated_at: 0,
    sync_uuid: null,
    org_id: null,
    remote_id: null,
    remote_version: 0,
    source_hymn_id: hymn.id,
    source_hymn_hash: hymn.hash,
  };
}

interface PreparedField {
  norm: string;
  /** Words in original order (for ordered phrase/proximity matching). */
  seqWords: string[];
  seqMasks: Uint32Array;
  /** Deduplicated words (for fast bag-of-words / field scoring). */
  words: string[];
  masks: Uint32Array;
}

interface PreparedHymn {
  title: PreparedField;
  secondary: PreparedField;
  meta: PreparedField;
  lyrics: PreparedField;
  allText: string;
  allWords: string[];
  allMasks: Uint32Array;
  allCharMask: number;
}

const preparedCache = new WeakMap<GlobalHymn, PreparedHymn>();

// Reusable DP scratch rows for zero-allocation bounded Damerau-Levenshtein.
let dlCap = 64;
let dlPrev2 = new Int32Array(dlCap);
let dlPrev = new Int32Array(dlCap);
let dlCurr = new Int32Array(dlCap);

function ensureDlScratch(needed: number): void {
  if (needed <= dlCap) return;
  while (dlCap < needed) dlCap *= 2;
  dlPrev2 = new Int32Array(dlCap);
  dlPrev = new Int32Array(dlCap);
  dlCurr = new Int32Array(dlCap);
}

/** 27-bit ASCII presence bitmask (bits 0..25 for a-z, bit 26 for 0-9). */
function wordBitMask(w: string): number {
  let mask = 0;
  for (let i = 0; i < w.length; i++) {
    const c = w.charCodeAt(i);
    if (c >= 97 && c <= 122) mask |= 1 << (c - 97);
    else if (c >= 48 && c <= 57) mask |= 1 << 26;
  }
  return mask;
}

/** Fast 32-bit Hamming weight (SWAR popcount). */
function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Normalize text for case-, diacritic-, apostrophe-, and punctuation-insensitive search. */
export function normalizeSearchText(text: string): string {
  // Fast ASCII path when no diacritics or quotes need NFD decomposition.
  const hasNonAsciiOrQuote = /[^\x20-\x7e]|['`]/.test(text);
  const folded = hasNonAsciiOrQuote
    ? text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/['’`]/g, "")
    : text;
  return folded
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function buildField(text: string): PreparedField {
  const norm = normalizeSearchText(text);
  if (!norm) {
    return {
      norm: "",
      seqWords: [],
      seqMasks: new Uint32Array(0),
      words: [],
      masks: new Uint32Array(0),
    };
  }
  const rawWords = norm.split(" ").filter(Boolean);
  const seqMasks = new Uint32Array(rawWords.length);
  const seen = new Set<string>();
  const words: string[] = [];
  const wordMaskList: number[] = [];
  for (let i = 0; i < rawWords.length; i++) {
    const w = rawWords[i];
    const m = wordBitMask(w);
    seqMasks[i] = m;
    if (!seen.has(w)) {
      seen.add(w);
      words.push(w);
      wordMaskList.push(m);
    }
  }
  return {
    norm,
    seqWords: rawWords,
    seqMasks,
    words,
    masks: Uint32Array.from(wordMaskList),
  };
}

function prepareHymn(h: GlobalHymn): PreparedHymn {
  const existing = preparedCache.get(h);
  if (existing) return existing;

  const title = buildField(h.title);
  const secondary = buildField([...(h.alternate_titles ?? []), h.first_line].join(" "));
  const meta = buildField(
    [...h.authors.map((a) => a.name), ...(h.tags ?? []), h.tune?.name ?? ""].join(" "),
  );
  const lyrics = buildField(h.sections.flatMap((s) => s.lines).join(" "));

  const union = new Set<string>([
    ...title.words,
    ...secondary.words,
    ...meta.words,
    ...lyrics.words,
  ]);
  const allWords = [...union];
  const allMasks = new Uint32Array(allWords.length);
  let allCharMask = 0;
  for (let i = 0; i < allWords.length; i++) {
    const m = wordBitMask(allWords[i]);
    allMasks[i] = m;
    allCharMask |= m;
  }

  const allText = [title.norm, secondary.norm, meta.norm, lyrics.norm]
    .filter(Boolean)
    .join(" ");

  const prepared: PreparedHymn = {
    title,
    secondary,
    meta,
    lyrics,
    allText,
    allWords,
    allMasks,
    allCharMask,
  };
  preparedCache.set(h, prepared);
  return prepared;
}

/** Pre-warm search normalization cache for a catalog batch. */
export function warmGlobalHymnsSearchCache(hymns: GlobalHymn[]): void {
  for (let i = 0; i < hymns.length; i++) {
    prepareHymn(hymns[i]);
  }
}

/** Optimal string alignment (Damerau-Levenshtein) bounded by `maxDist`. */
function damerauLevenshtein(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  ensureDlScratch(lb + 1);
  let prev2 = dlPrev2;
  let prev = dlPrev;
  let curr = dlCurr;
  for (let j = 0; j <= lb; j++) {
    prev[j] = j;
    prev2[j] = 0;
  }

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let val = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      if (ins < val) val = ins;
      const sub = prev[j - 1] + cost;
      if (sub < val) val = sub;
      if (
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
      ) {
        const tr = prev2[j - 2] + 1;
        if (tr < val) val = tr;
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev2;
    prev2 = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

function tokenSimilarityWithMask(qt: string, qMask: number, wt: string, wMask: number): number {
  if (wt === qt) return 1.0;
  if (wt.startsWith(qt)) return 0.9;
  const qlen = qt.length;
  // Require 4+ chars for inner-substring or fuzzy edits so short words like
  // "the", "his", "all", "god" never match hundreds of unrelated words.
  if (qlen >= 4 && wt.includes(qt)) return 0.72;
  if (qlen < 4) return 0;

  const maxEdits = qlen <= 6 ? 1 : 2;
  // Bitmask prefilter rejects ~95% of unrelated words without DP.
  const missingFromW = popcount32(qMask & ~wMask);
  if (missingFromW <= maxEdits && popcount32(wMask & ~qMask) <= maxEdits) {
    const dist = damerauLevenshtein(qt, wt, maxEdits);
    if (dist <= maxEdits) {
      if (dist === 1) return 0.62;
      if (dist === 2) return 0.42;
    }
  }

  if (qlen >= 5 && wt.length > qlen + 1 && missingFromW <= 1) {
    const p1 = damerauLevenshtein(qt, wt.slice(0, qlen), 1);
    const p2 = damerauLevenshtein(qt, wt.slice(0, qlen + 1), 1);
    if (Math.min(p1, p2) <= 1) return 0.55;
  }
  return 0;
}

/** How alike a typed word and a song word are, 0..1; both already normalized. */
export function tokenSimilarity(token: string, word: string): number {
  return tokenSimilarityWithMask(token, wordBitMask(token), word, wordBitMask(word));
}

/** Strict exact/prefix match with no edit distance (for high-precision tiers). */
function fieldHasStrictToken(qt: string, field: PreparedField): boolean {
  const words = field.words;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === qt || w.startsWith(qt)) return true;
  }
  return false;
}

/**
 * True when every query token matches in order within `field`, allowing at most
 * `maxGap` skipped words between consecutive tokens (catches typos or a dropped
 * word inside a long lyric line without matching scattered bag-of-words hits).
 */
function fieldHasOrderedNearPhrase(
  tokens: string[],
  masks: Uint32Array,
  field: PreparedField,
  maxGap = 2,
): boolean {
  const seq = field.seqWords;
  const seqMasks = field.seqMasks;
  const tLen = tokens.length;
  if (tLen === 0 || seq.length === 0 || tLen > seq.length + 1) return false;

  const first = tokens[0];
  const firstMask = masks[0];
  const maxStart = seq.length - 1;
  for (let start = 0; start <= maxStart; start++) {
    if (tokenSimilarityWithMask(first, firstMask, seq[start], seqMasks[start]) === 0) continue;
    let pos = start;
    let ok = true;
    for (let ti = 1; ti < tLen; ti++) {
      const qt = tokens[ti];
      const qm = masks[ti];
      const limit = Math.min(seq.length - 1, pos + 1 + maxGap);
      let found = -1;
      for (let j = pos + 1; j <= limit; j++) {
        if (tokenSimilarityWithMask(qt, qm, seq[j], seqMasks[j]) > 0) {
          found = j;
          break;
        }
      }
      if (found === -1) {
        ok = false;
        break;
      }
      pos = found;
    }
    if (ok) return true;
  }
  return false;
}

function bestFieldScore(qt: string, qMask: number, field: PreparedField): number {
  const words = field.words;
  const masks = field.masks;
  let best = 0;
  for (let i = 0; i < words.length; i++) {
    const s = tokenSimilarityWithMask(qt, qMask, words[i], masks[i]);
    if (s > best) {
      best = s;
      if (best === 1.0) break;
    }
  }
  return best;
}

function hymnContainsFuzzyToken(qt: string, qMask: number, p: PreparedHymn): boolean {
  if (p.allText.includes(qt) && (qt.length >= 4 || p.allWords.some((w) => w === qt || w.startsWith(qt)))) {
    return true;
  }
  if (qt.length < 4) return false;
  const maxEdits = qt.length <= 6 ? 1 : 2;
  if (popcount32(qMask & ~p.allCharMask) > maxEdits) return false;

  const words = p.allWords;
  const masks = p.allMasks;
  for (let i = 0; i < words.length; i++) {
    if (tokenSimilarityWithMask(qt, qMask, words[i], masks[i]) > 0) return true;
  }
  return false;
}

/**
 * Drop back-to-back repeats: "even me even me" -> "even me". People type a refrain
 * the way it is sung, while hymnals often print the repeated line only once.
 */
export function collapseRepeats(tokens: string[]): string[] {
  const out: string[] = [];
  for (const t of tokens) {
    out.push(t);
    for (let len = 1; len * 2 <= out.length; len++) {
      const a = out.length - len * 2;
      const b = out.length - len;
      let same = true;
      for (let i = 0; i < len && same; i++) same = out[a + i] === out[b + i];
      if (same) {
        out.length = b;
        break;
      }
    }
  }
  return out;
}

/** Phrase match that must start on a word, so "even me" is not found in "seven men". */
function hasPhrase(norm: string, qNorm: string): boolean {
  return norm.startsWith(qNorm) || norm.includes(` ${qNorm}`);
}

function countPhrase(norm: string, qNorm: string): number {
  return ` ${norm}`.split(` ${qNorm}`).length - 1;
}

/**
 * Rank a hymn that contains the whole query as a phrase. Loose title words earn
 * nothing here (a title with just "me" says little about "even me"); a phrase that
 * keeps coming back is a refrain, which is what people remember and type.
 */
function scorePhraseHit(p: PreparedHymn, qNorm: string): number {
  let total = 0;
  if (p.title.norm === qNorm) total += 100;
  else if (p.title.norm.startsWith(qNorm)) total += 80;
  else if (hasPhrase(p.title.norm, qNorm)) total += 60;
  if (hasPhrase(p.secondary.norm, qNorm)) total += 16;
  return total + Math.min(countPhrase(p.lyrics.norm, qNorm), 8) * 4;
}

interface ParsedQuery {
  qNorm: string;
  tokens: string[];
  masks: Uint32Array;
}

function parseSearchQuery(query: string): ParsedQuery | null {
  const qNorm = normalizeSearchText(query);
  if (!qNorm) return null;
  const tokens = qNorm.split(" ").filter(Boolean);
  if (tokens.length === 0) return null;
  const masks = new Uint32Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) masks[i] = wordBitMask(tokens[i]);
  return { qNorm, tokens, masks };
}

function scorePreparedHymn(p: PreparedHymn, pq: ParsedQuery): number {
  const { qNorm, tokens, masks } = pq;
  // Fast rejection: verify every token exists (exact substring or fuzzy) before field scoring.
  for (let i = 0; i < tokens.length; i++) {
    if (!hymnContainsFuzzyToken(tokens[i], masks[i], p)) return 0;
  }

  let total = 0;
  for (let i = 0; i < tokens.length; i++) {
    const qt = tokens[i];
    const qm = masks[i];
    const sTitle = bestFieldScore(qt, qm, p.title);
    const sSec = bestFieldScore(qt, qm, p.secondary);
    const sMeta = bestFieldScore(qt, qm, p.meta);
    const sLyrics = bestFieldScore(qt, qm, p.lyrics);
    if (sTitle === 0 && sSec === 0 && sMeta === 0 && sLyrics === 0) return 0;
    total += sTitle * 12 + sSec * 6 + sMeta * 3 + sLyrics * 2;
  }

  if (p.title.norm === qNorm) total += 60;
  else if (p.title.norm.startsWith(qNorm)) total += 40;
  else if (p.title.norm.includes(qNorm)) total += 28;

  if (p.secondary.norm.includes(qNorm)) total += 16;
  if (p.lyrics.norm.includes(qNorm)) total += 12;

  return total;
}

/**
 * Lightweight relevance score for ranking a title (e.g. when merging local and global search hits).
 * A multi-word query must appear in the title as a phrase (typos allowed): sharing only
 * a word like "me" must not lift a title above a real lyric match.
 */
export function scoreTitleForQuery(title: string, query: string): number {
  const full = parseSearchQuery(query);
  if (!full) return 0;
  const field = buildField(title);
  if (!field.norm) return 0;
  const pq = hasPhrase(field.norm, full.qNorm)
    ? full
    : (parseSearchQuery(collapseRepeats(full.tokens).join(" ")) ?? full);
  if (pq.tokens.length >= 2 && !fieldHasOrderedNearPhrase(pq.tokens, pq.masks, field)) return 0;

  let tokenSum = 0;
  let matched = 0;
  for (let i = 0; i < pq.tokens.length; i++) {
    const s = bestFieldScore(pq.tokens[i], pq.masks[i], field);
    if (s > 0) {
      matched += 1;
      tokenSum += s * 12;
    }
  }
  if (matched === 0) return 0;

  let phraseBonus = 0;
  if (field.norm === pq.qNorm) phraseBonus = 60;
  else if (field.norm.startsWith(pq.qNorm)) phraseBonus = 40;
  else if (field.norm.includes(pq.qNorm)) phraseBonus = 28;
  return tokenSum + phraseBonus + (matched === pq.tokens.length ? 15 : 0);
}

/** Score a global hymn against a search query, returning 0 if not all tokens match. */
export function scoreGlobalHymn(h: GlobalHymn, query: string): number {
  const pq = parseSearchQuery(query);
  if (!pq) return 1;
  return scorePreparedHymn(prepareHymn(h), pq);
}

function matchTier(p: PreparedHymn, pq: ParsedQuery): 0 | 1 | 2 | 3 | 4 {
  const { qNorm, tokens, masks } = pq;
  const multiWord = tokens.length >= 2;

  // Tier 1: exact consecutive phrase match in any primary field.
  // (Handles single words cleanly and locks multi-word lyric searches onto exact quotes.)
  const contains = (norm: string) => (multiWord ? hasPhrase(norm, qNorm) : norm.includes(qNorm));
  if (
    contains(p.title.norm) ||
    contains(p.secondary.norm) ||
    contains(p.meta.norm) ||
    contains(p.lyrics.norm)
  ) {
    // For single short words (<4 chars), require exact/prefix token match rather than inner substring.
    if (multiWord || qNorm.length >= 4) return 1;
    if (
      fieldHasStrictToken(tokens[0], p.title) ||
      fieldHasStrictToken(tokens[0], p.secondary) ||
      fieldHasStrictToken(tokens[0], p.meta) ||
      fieldHasStrictToken(tokens[0], p.lyrics)
    ) {
      return 1;
    }
  }

  // Tier 2: ordered near-phrase match (tolerates a typo or 1–2 skipped words inside a lyric line).
  if (multiWord) {
    if (
      fieldHasOrderedNearPhrase(tokens, masks, p.title, 2) ||
      fieldHasOrderedNearPhrase(tokens, masks, p.secondary, 2) ||
      fieldHasOrderedNearPhrase(tokens, masks, p.lyrics, 2)
    ) {
      return 2;
    }
  }

  // Tier 3: strict all-tokens match (exact/prefix, any order — e.g. "newton grace").
  let allStrict = true;
  for (let i = 0; i < tokens.length; i++) {
    const qt = tokens[i];
    if (
      !fieldHasStrictToken(qt, p.title) &&
      !fieldHasStrictToken(qt, p.secondary) &&
      !fieldHasStrictToken(qt, p.meta) &&
      !fieldHasStrictToken(qt, p.lyrics)
    ) {
      allStrict = false;
      break;
    }
  }
  if (allStrict) return 3;

  // Tier 4: fuzzy fallback (all tokens match with tightened edit distance).
  for (let i = 0; i < tokens.length; i++) {
    if (!hymnContainsFuzzyToken(tokens[i], masks[i], p)) return 0;
  }
  return 4;
}

export interface RankedHymn {
  hymn: GlobalHymn;
  /** 1 exact phrase, 2 near or repeated phrase, 3 all words, 4 typos; 0 when not searching. */
  matchRank: number;
}

export function searchGlobalHymns(hymns: GlobalHymn[], query: string): GlobalHymn[] {
  return rankGlobalHymns(hymns, query).map((r) => r.hymn);
}

export function rankGlobalHymns(hymns: GlobalHymn[], query: string): RankedHymn[] {
  const pq = parseSearchQuery(query);
  if (!pq) return hymns.map((hymn) => ({ hymn, matchRank: 0 }));

  // A repeated refrain: hymns printing the repeat come first, then those printing it once.
  const collapsed = collapseRepeats(pq.tokens);
  if (collapsed.length < pq.tokens.length) {
    const withRepeat = hymns.filter((h) => hasPhrase(prepareHymn(h).allText, pq.qNorm));
    const exact = rankParsed(withRepeat, pq).filter((r) => r.matchRank === 1);
    // "holy holy holy" must not widen to every song that says "holy".
    if (collapsed.length === 1 && exact.length > 0) return exact;
    const seen = new Set(exact.map((r) => r.hymn));
    const once = parseSearchQuery(collapsed.join(" "));
    const rest = once ? rankParsed(hymns, once).filter((r) => !seen.has(r.hymn)) : [];
    return [...exact, ...rest.map((r) => ({ ...r, matchRank: Math.max(2, r.matchRank) }))];
  }
  return rankParsed(hymns, pq);
}

function rankParsed(hymns: GlobalHymn[], pq: ParsedQuery): RankedHymn[] {
  const isSpecificQuery = pq.tokens.length >= 2 || pq.qNorm.length >= 10;
  type Hit = RankedHymn & { score: number; idx: number };
  const tiers: Hit[][] = [
    [],
    [], // 1: exact phrase
    [], // 2: ordered near-phrase
    [], // 3: strict all-tokens
    [], // 4: fuzzy fallback
  ];

  for (let i = 0; i < hymns.length; i++) {
    const h = hymns[i];
    const p = prepareHymn(h);
    const tier = matchTier(p, pq);
    if (tier === 0) continue;
    // Skip computing full field scores for weaker tiers once a stronger tier already hit.
    if (isSpecificQuery && tier > 1 && tiers[1].length > 0) continue;
    if (isSpecificQuery && tier > 2 && tiers[2].length > 0) continue;
    if (isSpecificQuery && tier > 3 && tiers[3].length > 0) continue;
    const score =
      tier === 1 && pq.tokens.length >= 2 ? scorePhraseHit(p, pq.qNorm) : scorePreparedHymn(p, pq);
    // A phrase found only in the author or tags scores 0 but is still an exact match.
    if (score > 0 || tier === 1) tiers[tier].push({ hymn: h, matchRank: tier, score, idx: i });
  }

  let selected: Hit[];
  if (isSpecificQuery) {
    // Return only the strongest non-empty tier so long lyric queries never drown
    // exact phrase matches in hundreds of unrelated bag-of-words or fuzzy hits.
    if (tiers[1].length > 0) selected = tiers[1];
    else if (tiers[2].length > 0) selected = tiers[2];
    else if (tiers[3].length > 0) selected = tiers[3];
    else selected = tiers[4];
  } else {
    // Single-word short queries: combine exact/strict hits, only using fuzzy when empty.
    const exactAndStrict = [...tiers[1], ...tiers[2], ...tiers[3]];
    selected = exactAndStrict.length > 0 ? exactAndStrict : tiers[4];
  }

  selected.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.idx - b.idx;
  });
  return selected.map(({ hymn, matchRank }) => ({ hymn, matchRank }));
}

export function splitCatalog(all: GlobalHymn[]): {
  active: GlobalHymn[];
  withdrawn: Record<string, GlobalHymn>;
} {
  const active: GlobalHymn[] = [];
  const withdrawn: Record<string, GlobalHymn> = {};
  for (const h of all) {
    if (h.withdrawn) {
      withdrawn[h.id] = h;
    } else {
      active.push(h);
    }
  }
  active.sort((a, b) => a.title.localeCompare(b.title));
  return { active, withdrawn };
}

export async function syncCatalogWithTransport(
  transport: CatalogTransport,
  cached: CachedCatalog | null,
  options?: { force?: boolean; now?: number },
): Promise<{ status: "skipped" | "unchanged" | "updated"; cache: CachedCatalog }> {
  const now = options?.now ?? Date.now();
  // Never stay stuck on an empty cached catalog for the cooldown window.
  if (!options?.force && cached && cached.hymns.length > 0 && now - cached.checked_at < CHECK_INTERVAL_MS) {
    return { status: "skipped", cache: cached };
  }

  const manifest = await transport.fetchManifest();
  if (!manifest || manifest.format !== 1 || typeof manifest.version !== "string") {
    throw new Error("Unsupported global hymns catalog format");
  }

  if (
    cached &&
    cached.version === manifest.version &&
    (cached.hymns.length > 0 || manifest.count === 0)
  ) {
    return { status: "unchanged", cache: { ...cached, checked_at: now } };
  }

  const payload = await transport.fetchCatalog(manifest);
  const all = Array.isArray(payload?.hymns) ? payload.hymns : [];
  return {
    status: "updated",
    cache: {
      version: manifest.version,
      generated_at: manifest.generated_at ?? payload?.generated_at ?? "",
      checked_at: now,
      hymns: all,
    },
  };
}
