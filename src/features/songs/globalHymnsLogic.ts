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
  if (!norm) return { norm: "", words: [], masks: new Uint32Array(0) };
  const seen = new Set<string>();
  for (const w of norm.split(" ")) {
    if (w) seen.add(w);
  }
  const words = [...seen];
  const masks = new Uint32Array(words.length);
  for (let i = 0; i < words.length; i++) {
    masks[i] = wordBitMask(words[i]);
  }
  return { norm, words, masks };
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
  if (qlen >= 3 && wt.includes(qt)) return 0.72;
  if (qlen < 3) return 0;

  const maxEdits = qlen <= 5 ? 1 : 2;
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
  if (p.allText.includes(qt)) return true;
  if (qt.length < 3) return false;
  const maxEdits = qt.length <= 5 ? 1 : 2;
  if (popcount32(qMask & ~p.allCharMask) > maxEdits) return false;

  const words = p.allWords;
  const masks = p.allMasks;
  for (let i = 0; i < words.length; i++) {
    if (tokenSimilarityWithMask(qt, qMask, words[i], masks[i]) > 0) return true;
  }
  return false;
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

/** Lightweight relevance score for ranking a title (e.g. when merging local and global search hits). */
export function scoreTitleForQuery(title: string, query: string): number {
  const pq = parseSearchQuery(query);
  if (!pq) return 0;
  const field = buildField(title);
  if (!field.norm) return 0;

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

export function searchGlobalHymns(hymns: GlobalHymn[], query: string): GlobalHymn[] {
  const pq = parseSearchQuery(query);
  if (!pq) return hymns;

  const scored: { hymn: GlobalHymn; score: number; idx: number }[] = [];
  for (let i = 0; i < hymns.length; i++) {
    const h = hymns[i];
    const score = scorePreparedHymn(prepareHymn(h), pq);
    if (score > 0) scored.push({ hymn: h, score, idx: i });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.idx - b.idx;
  });
  return scored.map((entry) => entry.hymn);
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
