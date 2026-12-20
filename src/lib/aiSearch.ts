import { BIBLE_BOOKS, normalizeBookName } from "../data/books.ts";
import type { VerseRef } from "../store/app.ts";
import { getSupabase } from "./supabase.ts";

/**
 * How sure the service is about a result. "match" and "related" were checked against the real
 * text of the passage; "unverified" means that check couldn't run, so look before you show it.
 */
export type Confidence = "match" | "related" | "unverified";

/** A verse the search service believes matches the question. Text comes from the user's own module. */
export interface AiHit extends VerseRef {
  score: number;
  confidence?: Confidence;
  endVerse?: number;
}

/** What a search through a Scriptura account returns besides the verses. */
export interface Quota {
  remaining: number;
  limit: number;
}

/** A search that failed, with a message that's safe to show the person. */
export class AiSearchError extends Error {
  readonly quota?: Quota;

  constructor(message: string, quota?: Quota) {
    super(message);
    this.quota = quota;
  }
}

/** Active Bible module metadata sent so search adapts to the translation being read. */
export interface SearchTranslation {
  module: string;
  name?: string;
  language?: string;
}

/**
 * Searches through the signed-in account's gateway (the Supabase Edge Function), which
 * enforces daily plan quotas and uses Claude to find and verify passages for the active Bible.
 */
export async function searchViaAccount(
  query: string,
  topK = 10,
  translation?: SearchTranslation,
): Promise<{ hits: unknown; quota?: Quota }> {
  const supabase = getSupabase();
  if (!supabase) throw new AiSearchError("Accounts aren't available in this build.");

  const bodyPayload: Record<string, unknown> = { query, top_k: topK };
  if (translation?.module) {
    bodyPayload.module = translation.module;
    if (translation.name) bodyPayload.translation_name = translation.name;
    if (translation.language) bodyPayload.language = translation.language;
  }

  const { data, error } = await supabase.functions.invoke("search", { body: bodyPayload });
  if (error) {
    // For an HTTP error the gateway's JSON body rides on error.context (a Response).
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const body = (await ctx.json().catch(() => null)) as {
        error?: unknown;
        message?: unknown;
        remaining?: unknown;
        limit?: unknown;
      } | null;

      const quota =
        typeof body?.remaining === "number" && typeof body?.limit === "number"
          ? { remaining: body.remaining, limit: body.limit }
          : undefined;

      if (ctx.status === 401) {
        throw new AiSearchError("Please sign in to use Ask Scripture.");
      }
      if (ctx.status === 429) {
        const msg =
          typeof body?.message === "string"
            ? body.message
            : body?.error === "org_limit"
              ? "Your team has used today's searches."
              : "You've used all of today's searches. They reset at midnight UTC.";
        throw new AiSearchError(msg, quota);
      }
      if (ctx.status === 504) {
        throw new AiSearchError("The search service took too long to respond. Please try again.");
      }
      if (ctx.status === 502) {
        throw new AiSearchError("The search service had a problem. Please try again.");
      }
      if (typeof body?.message === "string") {
        throw new AiSearchError(body.message, quota);
      }
    }
    throw new AiSearchError("Couldn't reach the search service. Check your connection and try again.");
  }

  const body = (data ?? {}) as { results?: unknown; remaining?: unknown; limit?: unknown };
  const quota =
    typeof body.remaining === "number" && typeof body.limit === "number"
      ? { remaining: body.remaining, limit: body.limit }
      : undefined;

  return { hits: body.results, quota };
}

const BOOK_SET = new Set(BIBLE_BOOKS);

/**
 * Keeps only hits that name a real book with a positive chapter and verse, and drops
 * repeats. Normalizes book aliases like "Psalm" to "Psalms".
 */
export function sanitizeHits(raw: unknown): AiHit[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const hits: AiHit[] = [];

  for (const h of raw) {
    if (!h || typeof h !== "object") continue;
    const { book, chapter, verse, score, confidence, end_verse, endVerse } = h as Record<string, unknown>;

    const normBook = typeof book === "string" ? normalizeBookName(book) : null;
    if (!normBook || !BOOK_SET.has(normBook)) continue;
    if (!Number.isInteger(chapter) || (chapter as number) < 1) continue;
    if (!Number.isInteger(verse) || (verse as number) < 1) continue;

    const end =
      typeof end_verse === "number" && end_verse > (verse as number)
        ? end_verse
        : typeof endVerse === "number" && endVerse > (verse as number)
          ? endVerse
          : undefined;

    const key = `${normBook}|${chapter}|${verse}|${end ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    hits.push({
      book: normBook,
      chapter: chapter as number,
      verse: verse as number,
      score: typeof score === "number" ? score : 0,
      confidence:
        confidence === "match" || confidence === "related" || confidence === "unverified"
          ? (confidence as Confidence)
          : undefined,
      endVerse: end,
    });
  }

  return hits;
}

/** Error message helper. */
export function errorMessage(e: unknown): string {
  if (typeof e === "string" && e) return e;
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong";
}

export interface LocalSearchHitInput {
  book: string;
  chapter: number;
  verse: number;
  text: string;
}

const FTS_STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "into", "your", "you",
  "are", "was", "were", "have", "has", "had", "will", "would", "could", "should",
  "not", "but", "his", "her", "its", "our", "they", "them", "their", "what",
  "when", "where", "who", "whom", "whose", "which", "why", "how", "about",
]);

/** Extracts lowercase Unicode alphanumeric tokens, stripping FTS highlight tags. */
export function tokenizeForQuote(text: string): string[] {
  const clean = text.replace(/<\/?mark>/gi, "");
  return clean.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Builds a safe local FTS query string when the user's input looks like it could be
 * a multi-word quote from their active Bible (>= 3 words, >= 2 non-stopword tokens >= 3 chars).
 */
export function extractLocalFtsQuery(query: string): string | null {
  const tokens = tokenizeForQuote(query);
  if (tokens.length < 3) return null;
  const content = tokens.filter((t) => t.length >= 3 && !FTS_STOPWORDS.has(t));
  if (content.length < 2) return null;
  const unique: string[] = [];
  for (const t of content) {
    if (!unique.includes(t)) unique.push(t);
  }
  return unique.slice(0, 8).join(" ");
}

function hasContiguousTokenSlice(queryTokens: string[], verseTokens: string[], minRun: number): boolean {
  if (queryTokens.length < minRun || verseTokens.length < minRun) return false;
  for (let i = 0; i <= queryTokens.length - minRun; i++) {
    for (let j = 0; j <= verseTokens.length - minRun; j++) {
      let matched = true;
      for (let k = 0; k < minRun; k++) {
        if (queryTokens[i + k] !== verseTokens[j + k]) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
  }
  return false;
}

/**
 * Finds exact contiguous quote matches from the user's active Bible module that aren't
 * already covered by cloud hits. Only accepts specific, non-boilerplate matches (1–4 hits).
 */
export function findActiveModuleQuoteHits(
  query: string,
  localResults: LocalSearchHitInput[],
  existingHits: AiHit[],
): AiHit[] {
  const queryTokens = tokenizeForQuote(query);
  if (queryTokens.length < 3 || localResults.length === 0 || localResults.length >= 8) {
    return [];
  }

  const minRun = queryTokens.length >= 4 ? 4 : 3;
  const matched: AiHit[] = [];

  for (const r of localResults) {
    const normBook = normalizeBookName(r.book);
    if (!normBook || !BOOK_SET.has(normBook)) continue;
    if (!Number.isInteger(r.chapter) || r.chapter < 1 || !Number.isInteger(r.verse) || r.verse < 1) continue;

    const verseTokens = tokenizeForQuote(r.text);
    if (!hasContiguousTokenSlice(queryTokens, verseTokens, minRun)) continue;

    const alreadyCovered = existingHits.some(
      (h) =>
        h.book === normBook &&
        h.chapter === r.chapter &&
        r.verse >= h.verse &&
        r.verse <= (h.endVerse ?? h.verse),
    );
    if (alreadyCovered) continue;

    if (matched.some((m) => m.book === normBook && m.chapter === r.chapter && m.verse === r.verse)) {
      continue;
    }

    matched.push({
      book: normBook,
      chapter: r.chapter,
      verse: r.verse,
      score: 1,
      confidence: "match",
    });
  }

  // Only surface quote hits when specific (1-4 verses), never boilerplate phrases.
  return matched.length > 0 && matched.length <= 4 ? matched : [];
}

/** Prepends any new active-module quote hits ahead of cloud hits, capped at `maxHits`. */
export function mergeAiAndQuoteHits(cloudHits: AiHit[], quoteHits: AiHit[], maxHits = 10): AiHit[] {
  if (quoteHits.length === 0) return cloudHits.slice(0, maxHits);
  return [...quoteHits, ...cloudHits].slice(0, maxHits);
}
