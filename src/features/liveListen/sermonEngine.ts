import {
  matchFollowAlongSplitPart,
  matchFollowAlongVerse,
  type ChapterVersePlain,
} from "./passageFollower.ts";
import { parseSpokenScripture, type ActiveScriptureRef } from "./spokenRefParser.ts";

export type DetectionSource = "spoken_ref" | "follow_along" | "local_quote" | "sermon_ai";
export type DetectionConfidence = "match" | "related" | "unverified";

export interface DetectedPassage {
  id: string;
  book: string;
  chapter: number;
  verse: number;
  endVerse?: number;
  source: DetectionSource;
  confidence: DetectionConfidence;
  summary?: string;
  strongsQuery?: string;
  supersedesPrevious?: boolean;
  detectedAtMs: number;
  /** Exact word, phrase, or sentence in the transcript that produced this verse. */
  matchedText?: string;
  /** Character start offset inside `sourceUtteranceText` (when known). */
  matchStart?: number;
  /** Character end offset inside `sourceUtteranceText` (when known). */
  matchEnd?: number;
  /** Transcript utterance string from which this passage was detected. */
  sourceUtteranceText?: string;
}

export interface SermonAiResponse {
  intent: "none" | "reference" | "paraphrase" | "hint" | "correction" | "strongs";
  supersedesPrevious: boolean;
  hintSummary?: string;
  strongsQuery?: string;
  hits: Array<{
    book: string;
    chapter: number;
    verse: number;
    endVerse?: number;
    confidence: DetectionConfidence;
  }>;
}

export interface SermonEngineDeps {
  localQuoteSearch?: (
    phrase: string,
  ) => Promise<Array<{ book: string; chapter: number; verse: number; text: string }>>;
  sermonAiDetect?: (req: {
    transcriptWindow: string;
    activeRef: ActiveScriptureRef | null;
    recentRefs: ActiveScriptureRef[];
    queuedRefs: ActiveScriptureRef[];
    force?: boolean;
  }) => Promise<SermonAiResponse>;
  onDetections: (items: DetectedPassage[]) => void;
  onFollowStep?: (step: { verse?: number; part?: number }) => void;
  onStrongsCue?: (query: string) => void;
  onAutoLive?: (item: DetectedPassage) => void;
}

interface UtteranceEntry {
  text: string;
  timestampMs: number;
}

const WINDOW_MS = 45_000;
const AI_COOLDOWN_MS = 1_800;
const QUOTE_COOLDOWN_MS = 1_400;
const MANUAL_GUARD_MS = 3_000;
const MIN_NEW_WORDS_FOR_AI = 4;
const CUE_ACTIVE_WINDOW_MS = 30_000;

const CORRECTION_CUE_RE = /\b(wait no|sorry i meant|no not)\b/i;

const AI_TRIGGER_CUE_RE =
  /\b(?:(?:the\s+)?bible\s+(?:says|tells(?:\s+us)?|teaches|reads|states|talks)|in\s+the\s+bible|scripture\s+(?:says|tells|teaches|reads)|(?:there'?s|is)\s+(?:a\s+)?verse|(?:which|what)\s+verse|(?:that|this)\s+verse|(?:he|she|it|god|the\s+lord|jesus|paul|solomon|david|peter|john|moses|the\s+word)\s+(?:says|said|wrote|tells|told|asks)|word\s+of\s+god|remember\s+when|what'?s\s+that\s+verse|the\s+prophet|talked\s+about|talks\s+about|it\s+is\s+written|saith\s+the\s+lord|wait\s+no|sorry\s+i\s+meant|no\s+not)\b/i;

/**
 * Extracts the clause following a scripture cue phrase (e.g. "He says, \"Dar has done virtuously\""
 * -> "Dar has done virtuously") so filler before the cue doesn't dilute search queries.
 */
export function extractAfterScriptureCue(text: string): string {
  const m = AI_TRIGGER_CUE_RE.exec(text);
  if (!m || m.index === undefined) return text;
  const after = text
    .slice(m.index + m[0].length)
    .replace(/^[\s,.:;"'“”()]+|["'“”]+$/g, "")
    .trim();
  return after.length >= 4 ? after : text;
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function refKey(r: { book: string; chapter: number; verse: number; endVerse?: number }): string {
  return `${r.book}|${r.chapter}|${r.verse}|${r.endVerse ?? ""}`;
}

interface TextSpanMatch {
  start: number;
  end: number;
  text: string;
}

function contentWordsSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );
}

/**
 * Locates the tightest contiguous phrase span inside `transcript` overlapping a matched
 * verse's words, bridging short connector words so only the quoted portion highlights.
 */
export function findQuoteSpanInTranscript(
  transcript: string,
  verseText?: string,
): TextSpanMatch | null {
  const trimmed = transcript.trim();
  if (!trimmed) return null;
  if (!verseText) {
    const start = transcript.indexOf(trimmed);
    return { start, end: start + trimmed.length, text: trimmed };
  }

  const verseWords = contentWordsSet(verseText);
  const words: Array<{ word: string; start: number; end: number; hit: boolean }> = [];
  const re = /[A-Za-z0-9'’]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(transcript)) !== null) {
    const clean = m[0].toLowerCase().replace(/['’]/g, "");
    words.push({
      word: clean,
      start: m.index,
      end: m.index + m[0].length,
      hit: clean.length >= 3 && verseWords.has(clean),
    });
  }

  let bestStart = -1;
  let bestEnd = -1;
  let bestScore = 0;
  let runStart = -1;
  let runEnd = -1;
  let runHits = 0;
  let gap = 0;

  for (let i = 0; i < words.length; i++) {
    if (words[i].hit) {
      if (runStart === -1) {
        runStart = i;
        runHits = 0;
      }
      runEnd = i;
      runHits += 1;
      gap = 0;
      if (runHits > bestScore) {
        bestScore = runHits;
        bestStart = runStart;
        bestEnd = runEnd;
      }
    } else if (runStart !== -1) {
      gap += 1;
      if (gap > 3) {
        runStart = -1;
        runHits = 0;
        gap = 0;
      }
    }
  }

  if (bestStart !== -1 && bestScore >= 2) {
    const start = words[bestStart].start;
    const end = words[bestEnd].end;
    return { start, end, text: transcript.slice(start, end) };
  }

  const start = transcript.indexOf(trimmed);
  return { start, end: start + trimmed.length, text: trimmed };
}

/**
 * Picks the sentence (or clause) inside `transcript` most likely responsible for a detection,
 * falling back cleanly to the final sentence so paraphrased detections highlight the sentence cleanly.
 */
export function pickMatchingSentenceSpan(
  transcript: string,
  hintSummary?: string,
): TextSpanMatch | null {
  const sentences: TextSpanMatch[] = [];
  const re = /[^.!?\n]+[.!?]?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(transcript)) !== null) {
    const raw = m[0];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const leadWs = raw.indexOf(trimmed);
    const start = m.index + leadWs;
    sentences.push({ start, end: start + trimmed.length, text: trimmed });
  }
  if (sentences.length === 0) return null;
  if (sentences.length === 1 || !hintSummary) return sentences[sentences.length - 1];

  const hintWords = contentWordsSet(hintSummary);
  if (hintWords.size === 0) return sentences[sentences.length - 1];

  let best = sentences[sentences.length - 1];
  let bestHits = 0;
  for (const s of sentences) {
    const sw = contentWordsSet(s.text);
    let hits = 0;
    for (const w of sw) {
      if (hintWords.has(w)) hits++;
    }
    if (hits > bestHits) {
      bestHits = hits;
      best = s;
    }
  }
  return best;
}

/**
 * Stateful real-time sermon listening engine.
 * Combines deterministic spoken-reference parsing, passage follow-along,
 * local FTS quote lookup, and rolling-window Sermon AI detection with
 * Preview-first safety and guarded Auto-Live arbitrage.
 */
export class SermonEngine {
  private readonly deps: SermonEngineDeps;
  private utterances: UtteranceEntry[] = [];
  private interimText = "";
  private activeRef: ActiveScriptureRef | null = null;
  private recentRefs: ActiveScriptureRef[] = [];
  private queuedRefs: ActiveScriptureRef[] = [];
  private chapterVerses: ChapterVersePlain[] = [];
  private splitParts: string[] = [];
  private currentPart = 0;

  private autoLive = false;
  private suppressed = false;
  private lastManualActionMs = 0;
  private lastAiCallMs = 0;
  private lastQuoteCallMs = 0;
  private wordsAtLastAi = 0;
  private totalFinalWords = 0;
  private aiSeq = 0;
  private quoteSeq = 0;
  private lastEmittedKey = "";
  private lastFollowEmitMs = 0;
  private cueAnchorIdx = -1;
  private cueActiveUntilMs = 0;
  private detections: DetectedPassage[] = [];

  constructor(deps: SermonEngineDeps) {
    this.deps = deps;
  }

  setContext(ctx: {
    activeRef?: ActiveScriptureRef | null;
    queuedRefs?: ActiveScriptureRef[];
    chapterVerses?: ChapterVersePlain[];
    splitParts?: string[];
    currentPart?: number;
  }) {
    if (ctx.activeRef !== undefined) {
      this.activeRef = ctx.activeRef;
    }
    if (ctx.queuedRefs !== undefined) {
      this.queuedRefs = ctx.queuedRefs;
    }
    if (ctx.chapterVerses !== undefined) {
      this.chapterVerses = ctx.chapterVerses;
    }
    if (ctx.splitParts !== undefined) {
      this.splitParts = ctx.splitParts;
    }
    if (ctx.currentPart !== undefined) {
      this.currentPart = ctx.currentPart;
    }
  }

  setAutoLive(enabled: boolean) {
    this.autoLive = enabled;
  }

  setSuppressed(suppressed: boolean) {
    this.suppressed = suppressed;
  }

  markManualNavigation(nowMs = Date.now()) {
    this.lastManualActionMs = nowMs;
  }

  reset() {
    this.utterances = [];
    this.interimText = "";
    this.detections = [];
    this.lastEmittedKey = "";
    this.wordsAtLastAi = 0;
    this.totalFinalWords = 0;
    this.cueAnchorIdx = -1;
    this.cueActiveUntilMs = 0;
    this.aiSeq++;
    this.quoteSeq++;
    this.deps.onDetections([]);
  }

  getTranscriptWindow(nowMs = Date.now()): string {
    this.pruneWindow(nowMs);
    const parts = this.utterances.map((u) => u.text);
    if (this.interimText) parts.push(this.interimText);
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }

  /**
   * Accepts a pre-verified detection pushed from the Hosted or Local Sidecar
   * Sermon Engine so it runs through Preview-first & guarded Auto-Live cleanly.
   */
  ingestExternalDetection(res: SermonAiResponse, nowMs = Date.now()) {
    if (this.suppressed) return;
    if (res.strongsQuery) {
      this.deps.onStrongsCue?.(res.strongsQuery);
    }
    if (res.intent === "none" || res.hits.length === 0) return;

    const latestText =
      this.utterances[this.utterances.length - 1]?.text ?? (this.interimText || undefined);
    const span = latestText ? pickMatchingSentenceSpan(latestText, res.hintSummary) : null;

    this.aiSeq++;
    const mapped: DetectedPassage[] = res.hits.map((h, idx) => ({
      id: `engine-${nowMs}-${idx}-${refKey(h)}`,
      book: h.book,
      chapter: h.chapter,
      verse: h.verse,
      endVerse: h.endVerse,
      source: res.intent === "reference" || res.intent === "correction" ? "spoken_ref" : "sermon_ai",
      confidence: h.confidence,
      summary: res.hintSummary,
      strongsQuery: res.strongsQuery,
      supersedesPrevious: res.supersedesPrevious,
      detectedAtMs: nowMs,
      matchedText: span?.text,
      matchStart: span?.start,
      matchEnd: span?.end,
      sourceUtteranceText: latestText,
    }));
    this.pushDetections(mapped, res.supersedesPrevious, nowMs);
  }

  /**
   * Feeds a transcript update from Cloud STT or Local Whisper.
   */
  ingestTranscript(input: { text: string; isFinal: boolean; nowMs?: number; skipAi?: boolean }) {
    if (this.suppressed) return;
    const nowMs = input.nowMs ?? Date.now();
    const text = input.text.trim();
    if (!text) return;

    if (input.isFinal) {
      this.utterances.push({ text, timestampMs: nowMs });
      this.totalFinalWords += wordCount(text);
      this.interimText = "";
      if (AI_TRIGGER_CUE_RE.test(text)) {
        this.cueAnchorIdx = this.utterances.length - 1;
        this.cueActiveUntilMs = nowMs + CUE_ACTIVE_WINDOW_MS;
      }
    } else {
      this.interimText = text;
    }
    this.pruneWindow(nowMs);

    // ── Tier A.1: Instant spoken reference & Strong's cue ──
    // First check the incoming chunk; if it doesn't contain a full ref (e.g. Moonshine split
    // "Turn to John chapter 3" / "verse 16" across two pauses), check the ongoing unfinished tail.
    let spoken = parseSpokenScripture(text, this.activeRef);
    let spokenSourceText = input.text;
    if (!spoken.ref && this.utterances.length > 0) {
      const tailParts: string[] = [];
      for (let i = this.utterances.length - (input.isFinal ? 2 : 1); i >= 0 && tailParts.length < 3; i--) {
        const u = this.utterances[i];
        if (!u || nowMs - u.timestampMs > 10_000) break;
        if (/[.!?]["'”)]*$/.test(u.text.trim())) break;
        tailParts.unshift(u.text.trim());
      }
      if (tailParts.length > 0) {
        const combined = [...tailParts, text].join(" ");
        const tailParsed = parseSpokenScripture(combined, this.activeRef);
        if (
          tailParsed.ref &&
          tailParsed.matchEnd !== undefined &&
          tailParsed.matchEnd > combined.length - text.length - 1
        ) {
          spoken = tailParsed;
          spokenSourceText = combined;
        }
      }
    }
    if (spoken.strongsQuery) {
      this.deps.onStrongsCue?.(spoken.strongsQuery);
    }

    if (spoken.ref) {
      const item: DetectedPassage = {
        id: `spoken-${nowMs}-${refKey(spoken.ref)}`,
        book: spoken.ref.book,
        chapter: spoken.ref.chapter,
        verse: spoken.ref.verse,
        endVerse: spoken.ref.endVerse,
        source: "spoken_ref",
        // Interim text may be a half-spoken reference ("John 3" before "16"): show it, but never as a
        // `match`, so it can't be staged to Preview or sent live until the final transcript confirms it.
        confidence: input.isFinal ? "match" : "related",
        supersedesPrevious: spoken.isCorrection && input.isFinal,
        strongsQuery: spoken.strongsQuery ?? undefined,
        detectedAtMs: nowMs,
        matchedText: spoken.matchedText,
        matchStart: spoken.matchStart,
        matchEnd: spoken.matchEnd,
        sourceUtteranceText: spokenSourceText,
      };
      this.pushDetections([item], spoken.isCorrection && input.isFinal, nowMs);
      return;
    }

    // ── Tier A.2: Local passage follow-along (only on finalized or rich chunks) ──
    if (this.activeRef && this.chapterVerses.length > 0 && nowMs - this.lastFollowEmitMs >= 800) {
      const tailText = this.utterances.slice(-2).map((u) => u.text).join(" ") || text;
      const partStep = matchFollowAlongSplitPart(tailText, this.splitParts, this.currentPart);
      if (partStep !== null) {
        this.lastFollowEmitMs = nowMs;
        this.currentPart = partStep;
        this.deps.onFollowStep?.({ part: partStep });
      } else {
        const nextVerse = matchFollowAlongVerse(tailText, this.chapterVerses, this.activeRef.verse);
        if (nextVerse && nextVerse.verse !== this.activeRef.verse) {
          this.lastFollowEmitMs = nowMs;
          this.deps.onFollowStep?.({ verse: nextVerse.verse });
        }
      }
    }

    if (!input.isFinal) return;

    // ── Tier A.3: Local FTS quote match (checks current chunk, post-cue clause, or unfinished sentence) ──
    let quoteSource = text;
    if (wordCount(quoteSource) < 5 && this.utterances.length > 1) {
      const prev = this.utterances[this.utterances.length - 2];
      if (prev && nowMs - prev.timestampMs <= 8_000 && !/[.!?]["'”)]*$/.test(prev.text.trim())) {
        quoteSource = `${prev.text.trim()} ${text}`;
      }
    }
    const afterCue = extractAfterScriptureCue(quoteSource);
    const quoteQuery = afterCue.length >= 6 ? afterCue : quoteSource;
    const hasCueInChunk = AI_TRIGGER_CUE_RE.test(text);
    const inActiveCueFollow = nowMs <= this.cueActiveUntilMs;
    const minQuoteWords = hasCueInChunk || inActiveCueFollow ? 2 : 5;
    const quoteCooldownElapsed = nowMs - this.lastQuoteCallMs >= (hasCueInChunk ? 300 : QUOTE_COOLDOWN_MS);
    if (
      this.deps.localQuoteSearch &&
      wordCount(quoteQuery) >= minQuoteWords &&
      quoteCooldownElapsed
    ) {
      this.lastQuoteCallMs = nowMs;
      const qSeq = ++this.quoteSeq;
      void this.deps
        .localQuoteSearch(quoteQuery)
        .then((hits) => {
          if (qSeq !== this.quoteSeq || hits.length === 0) return;
          const mapped: DetectedPassage[] = hits.slice(0, 2).map((h, idx) => {
            const span = findQuoteSpanInTranscript(quoteSource, h.text);
            return {
              id: `quote-${nowMs}-${idx}-${h.book}-${h.chapter}-${h.verse}`,
              book: h.book,
              chapter: h.chapter,
              verse: h.verse,
              source: "local_quote",
              confidence: idx === 0 ? "match" : "related",
              summary: "Exact phrase match",
              detectedAtMs: nowMs,
              matchedText: span?.text ?? quoteQuery,
              matchStart: span?.start,
              matchEnd: span?.end,
              sourceUtteranceText: quoteSource,
            };
          });
          this.pushDetections(mapped, false, nowMs);
        })
        .catch(() => {});
    }

    // ── Tier B: Sermon AI for paraphrases, hints, and continuing verse quotes ──
    if (input.skipAi || !this.deps.sermonAiDetect) return;
    const newWords = this.totalFinalWords - this.wordsAtLastAi;
    const cooldownOk = nowMs - this.lastAiCallMs >= (hasCueInChunk ? 300 : AI_COOLDOWN_MS);
    if (!cooldownOk) return;
    const activeSearchWorthy = inActiveCueFollow && wordCount(text) >= 2;
    if (newWords < MIN_NEW_WORDS_FOR_AI && !hasCueInChunk && !spoken.isCorrection && !activeSearchWorthy) {
      return;
    }

    this.triggerAiDetect(nowMs, activeSearchWorthy || hasCueInChunk ? 2 : 4);
  }

  /**
   * Forces a Sermon AI classification over the current rolling transcript window
   * immediately (used when capturing a 10s context clip).
   */
  forceAiSearch(nowMs = Date.now()): boolean {
    if (!this.deps.sermonAiDetect) return false;
    return this.triggerAiDetect(nowMs, 2, true);
  }

  private getFocusedWindow(nowMs: number, force = false): { windowText: string; sourceText: string } {
    const full = this.getTranscriptWindow(nowMs);
    const lastUtt = this.utterances[this.utterances.length - 1]?.text ?? (this.interimText || full);
    if (force || CORRECTION_CUE_RE.test(full) || this.cueAnchorIdx < 0) {
      return { windowText: full, sourceText: lastUtt };
    }

    const fromAnchor = this.utterances.slice(this.cueAnchorIdx);
    const anchorParts = fromAnchor.map((u, idx) =>
      idx === 0 ? extractAfterScriptureCue(u.text) : u.text,
    );
    if (this.interimText) anchorParts.push(this.interimText);
    const focused = anchorParts.join(" ").replace(/\s+/g, " ").trim();
    return {
      windowText: wordCount(focused) >= 2 ? focused : full,
      sourceText: lastUtt,
    };
  }

  private triggerAiDetect(nowMs: number, minWords: number, force = false): boolean {
    if (!this.deps.sermonAiDetect) return false;
    const { windowText: transcriptWindow, sourceText } = this.getFocusedWindow(nowMs, force);
    if (wordCount(transcriptWindow) < minWords) return false;

    this.lastAiCallMs = nowMs;
    this.wordsAtLastAi = this.totalFinalWords;
    const seq = ++this.aiSeq;

    void this.deps
      .sermonAiDetect({
        transcriptWindow,
        activeRef: this.activeRef,
        recentRefs: [...this.recentRefs],
        queuedRefs: [...this.queuedRefs],
        force,
      })
      .then((res) => {
        if (seq !== this.aiSeq) return;
        if (res.strongsQuery) this.deps.onStrongsCue?.(res.strongsQuery);
        if (res.intent === "none" || res.hits.length === 0) return;

        const postCue = extractAfterScriptureCue(sourceText);
        const span =
          postCue !== sourceText
            ? pickMatchingSentenceSpan(sourceText, postCue)
            : pickMatchingSentenceSpan(sourceText, res.hintSummary);
        const mapped: DetectedPassage[] = res.hits.map((h, idx) => ({
          id: `ai-${nowMs}-${idx}-${refKey(h)}`,
          book: h.book,
          chapter: h.chapter,
          verse: h.verse,
          endVerse: h.endVerse,
          source: "sermon_ai",
          confidence: h.confidence,
          summary: res.hintSummary,
          strongsQuery: res.strongsQuery,
          supersedesPrevious: res.supersedesPrevious,
          detectedAtMs: nowMs,
          matchedText: span?.text,
          matchStart: span?.start,
          matchEnd: span?.end,
          sourceUtteranceText: sourceText,
        }));
        this.pushDetections(mapped, res.supersedesPrevious, nowMs);
      })
      .catch(() => {});
    return true;
  }

  private pruneWindow(nowMs: number) {
    const cutoff = nowMs - WINDOW_MS;
    const before = this.utterances.length;
    this.utterances = this.utterances.filter((u) => u.timestampMs >= cutoff);
    const dropped = before - this.utterances.length;
    if (dropped > 0 && this.cueAnchorIdx >= 0) {
      this.cueAnchorIdx = Math.max(-1, this.cueAnchorIdx - dropped);
    }
  }

  private pushDetections(
    incoming: DetectedPassage[],
    supersedesPrevious: boolean,
    nowMs: number,
  ) {
    if (incoming.length === 0) return;
    const primary = incoming[0];
    const primaryKey = refKey(primary);

    if (supersedesPrevious) {
      this.detections = [...incoming].slice(0, 6);
    } else {
      const existingKeys = new Set(incoming.map(refKey));
      const kept = this.detections.filter((d) => !existingKeys.has(refKey(d)));
      this.detections = [...incoming, ...kept].slice(0, 6);
    }

    this.recordRecentRef({ book: primary.book, chapter: primary.chapter, verse: primary.verse });
    this.deps.onDetections(this.detections);

    if (
      this.autoLive &&
      primary.confidence === "match" &&
      primaryKey !== this.lastEmittedKey &&
      nowMs - this.lastManualActionMs >= MANUAL_GUARD_MS
    ) {
      this.lastEmittedKey = primaryKey;
      this.deps.onAutoLive?.(primary);
    }
  }

  private recordRecentRef(ref: ActiveScriptureRef) {
    this.recentRefs = [
      ref,
      ...this.recentRefs.filter(
        (r) => !(r.book === ref.book && r.chapter === ref.chapter && r.verse === ref.verse),
      ),
    ].slice(0, 5);
  }
}
