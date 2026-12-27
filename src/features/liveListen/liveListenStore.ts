import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { useAssistantDock } from "../../components/aiSearch/assistantDockStore.ts";
import { getSupabase } from "../../lib/supabase.ts";
import {
  api,
  type LocalSttDownloadProgress,
  type LocalSttStatus,
  type OmtRuntimeDownloadProgress,
  type SearchResult,
} from "../../lib/tauri.ts";
import {
  computePcm16Rms,
  formatOmtDeviceId,
  listAudioInputs,
  parseNdiDeviceAddress,
  parseOmtDeviceAddress,
  splitPcmFrames,
  startAudioCapture,
  type AudioCaptureSession,
  type AudioInputDevice,
  type ChannelMode,
} from "./audioCapture.ts";
import { createWebAudioMonitor, type AudioMonitorSession } from "./audioMonitor.ts";
import type { ChapterVersePlain } from "./passageFollower.ts";
import {
  SermonEngine,
  pickMatchingSentenceSpan,
  type DetectedPassage,
  type SermonAiResponse,
} from "./sermonEngine.ts";
import type { ActiveScriptureRef } from "./spokenRefParser.ts";
import {
  startSttController,
  type ActiveSttProvider,
  type SttController,
  type SttMode,
} from "./sttClient.ts";

export interface TranscriptHighlight {
  id: string;
  start: number;
  end: number;
  passage: DetectedPassage;
}

export interface TranscriptEntry {
  id: string;
  text: string;
  timestampMs: number;
  highlights: TranscriptHighlight[];
}

export type DetectionMode = "notify" | "preview" | "auto_live";

export interface LiveListenHandlers {
  onPreview?: (item: DetectedPassage) => void;
  onGoLive?: (item: DetectedPassage) => void;
  onFollowStep?: (step: { verse?: number; part?: number }, activeRef?: ActiveScriptureRef) => void;
  onStrongsCue?: (query: string) => void;
}

interface SermonDetectServerResponse {
  intent: SermonAiResponse["intent"];
  supersedes_previous: boolean;
  hint_summary?: string;
  strongs_query?: string;
  results: Array<{
    book: string;
    chapter: number;
    verse: number;
    end_verse?: number;
    score: number;
    confidence: "match" | "related" | "unverified";
  }>;
  remaining?: number;
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "you",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "his",
  "her",
  "him",
  "she",
  "they",
  "them",
  "their",
  "our",
  "your",
  "who",
  "what",
  "when",
  "where",
  "which",
  "from",
  "into",
  "unto",
  "shall",
  "will",
  "would",
  "should",
  "could",
  "said",
  "say",
  "says",
  "all",
  "one",
  "out",
  "there",
  "then",
  "than",
  "yeah",
  "yes",
  "okay",
  "like",
  "just",
  "really",
  "actually",
  "basically",
  "literally",
  "something",
  "someone",
  "somewhere",
  "anything",
  "everything",
  "nothing",
  "thing",
  "things",
  "bible",
  "scripture",
  "verse",
  "verses",
  "word",
  "tells",
  "told",
  "talks",
  "talked",
  "talking",
  "know",
  "think",
  "mean",
  "look",
  "thou",
  "thee",
  "thy",
  "thine",
  "hast",
  "shalt",
  "saith",
  "ye",
]);

function normalizeQuoteSttSoundalikes(text: string): string {
  return text
    .replace(/<[^>]+>/g, " ")
    .toLowerCase()
    .replace(/\b(?:dar|dow)\b/g, "thou");
}

function extractContentTokens(text: string): string[] {
  const plain = normalizeQuoteSttSoundalikes(text);
  const words = plain.match(/[a-z]{3,}/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    if (STOPWORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

export function resolveQuoteSearchModules(
  primaryModule: string,
  extraModules: readonly string[] = [],
): string[] {
  const primary = primaryModule.trim() || "KJV";
  const seen = new Set<string>([primary]);
  const out = [primary];
  for (const m of extraModules) {
    const clean = m.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function filterQuoteSearchResults(
  phrase: string,
  results: SearchResult[],
  cued = true,
): Array<{ book: string; chapter: number; verse: number; text: string }> {
  const spokenTokens = extractContentTokens(phrase);
  if (spokenTokens.length === 0) return [];
  const spokenSet = new Set(spokenTokens);

  const uniqueVerses = new Set(results.map((r) => `${r.book}|${r.chapter}|${r.verse}`)).size;

  const byVerse = new Map<
    string,
    {
      overlap: number;
      maxMatchedLen: number;
      item: { book: string; chapter: number; verse: number; text: string };
    }
  >();

  for (const r of results) {
    const verseTokens = extractContentTokens(r.text);
    let overlap = 0;
    let maxMatchedLen = 0;
    for (const tok of verseTokens) {
      if (spokenSet.has(tok)) {
        overlap += 1;
        if (tok.length > maxMatchedLen) maxMatchedLen = tok.length;
      }
    }
    const strongOverlap = spokenTokens.length >= 4 && overlap >= 4;
    // Also accept unique rare biblical hits only when the speaker explicitly cued a verse/quote,
    // so uncued conversational speech doesn't fire false positives off 1-2 shared words.
    const rarePhraseHit = cued && uniqueVerses <= 3 && overlap >= 2 && maxMatchedLen >= 6;
    const uniqueRareWordHit = cued && uniqueVerses <= 2 && overlap >= 1 && maxMatchedLen >= 8;
    if (strongOverlap || rarePhraseHit || uniqueRareWordHit) {
      const key = `${r.book}|${r.chapter}|${r.verse}`;
      const existing = byVerse.get(key);
      if (
        !existing ||
        overlap > existing.overlap ||
        (overlap === existing.overlap && maxMatchedLen > existing.maxMatchedLen)
      ) {
        byVerse.set(key, {
          overlap,
          maxMatchedLen,
          item: { book: r.book, chapter: r.chapter, verse: r.verse, text: r.text },
        });
      }
    }
  }

  const scored = Array.from(byVerse.values());
  scored.sort((a, b) => b.overlap - a.overlap || b.maxMatchedLen - a.maxMatchedLen);
  return scored.slice(0, 2).map((s) => s.item);
}

async function extractEdgeError(error: unknown, fallback: string): Promise<string> {
  const maybeErr = error as { context?: Response; message?: string };
  if (maybeErr?.context && typeof maybeErr.context.json === "function") {
    try {
      const body = (await maybeErr.context.json()) as { message?: string };
      if (body?.message) return body.message;
    } catch {
      // Ignore parse failures and keep fallback.
    }
  }
  return maybeErr?.message || fallback;
}

const PREFS_STORAGE_KEY = "scriptura.liveListen.prefs";

export interface LiveListenPrefs {
  sttMode: SttMode;
  deviceId: string;
  channelMode: ChannelMode;
  followAlong: boolean;
  smartListen: boolean;
  detectionMode: DetectionMode;
  /** Additional installed Bible module IDs included alongside the active primary Bible. */
  searchModules: string[];
  omtManualAddress: string;
  monitorVolume: number;
}

export function loadSavedLiveListenPrefs(): LiveListenPrefs {
  const defaults: LiveListenPrefs = {
    sttMode: "auto",
    deviceId: "",
    channelMode: "mix",
    followAlong: true,
    smartListen: false,
    detectionMode: "notify",
    searchModules: [],
    omtManualAddress: "",
    monitorVolume: 0.8,
  };
  try {
    if (typeof window === "undefined" || !window.localStorage) return defaults;
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<LiveListenPrefs>;
    const searchModules = Array.isArray(parsed.searchModules)
      ? Array.from(
          new Set(
            parsed.searchModules
              .filter((m): m is string => typeof m === "string")
              .map((m) => m.trim())
              .filter(Boolean),
          ),
        )
      : defaults.searchModules;
    const detectionMode: DetectionMode =
      parsed.detectionMode === "notify" ||
      parsed.detectionMode === "preview" ||
      parsed.detectionMode === "auto_live"
        ? parsed.detectionMode
        : defaults.detectionMode;
    return {
      sttMode:
        parsed.sttMode === "cloud" || parsed.sttMode === "local" || parsed.sttMode === "auto"
          ? parsed.sttMode
          : defaults.sttMode,
      deviceId: typeof parsed.deviceId === "string" ? parsed.deviceId : defaults.deviceId,
      channelMode:
        parsed.channelMode === "left" || parsed.channelMode === "right" || parsed.channelMode === "mix"
          ? parsed.channelMode
          : defaults.channelMode,
      followAlong: typeof parsed.followAlong === "boolean" ? parsed.followAlong : defaults.followAlong,
      smartListen: typeof parsed.smartListen === "boolean" ? parsed.smartListen : defaults.smartListen,
      detectionMode,
      searchModules,
      omtManualAddress:
        typeof parsed.omtManualAddress === "string"
          ? parsed.omtManualAddress.trim()
          : defaults.omtManualAddress,
      monitorVolume:
        typeof parsed.monitorVolume === "number" && Number.isFinite(parsed.monitorVolume)
          ? Math.max(0, Math.min(1, parsed.monitorVolume))
          : defaults.monitorVolume,
    };
  } catch {
    return defaults;
  }
}

function saveLiveListenPrefs(prefs: LiveListenPrefs) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

let activeAudioSession: AudioCaptureSession | null = null;
let activeAudioDeviceId = "";
let activeAudioMonitor: AudioMonitorSession | null = null;
let activeSttController: SttController | null = null;
let hostHandlers: LiveListenHandlers = {};
let primarySearchModule = "KJV";
let lastAutoPreviewKey = "";
let lastManualInteractionMs = 0;
let clip10sTimer: ReturnType<typeof setInterval> | null = null;
let loadedFollowChapterKey = "";
let anchorChapterFetchSeq = 0;

function clearClip10sTimer() {
  if (clip10sTimer !== null) {
    clearInterval(clip10sTimer);
    clip10sTimer = null;
  }
}

function refKey(d: { book: string; chapter: number; verse: number; endVerse?: number }): string {
  return `${d.book}|${d.chapter}|${d.verse}|${d.endVerse ?? ""}`;
}

export interface LiveListenState {
  panelOpen: boolean;
  listening: boolean;
  starting: boolean;
  paused: boolean;
  smartListen: boolean;
  standbyArmed: boolean;
  recording10s: boolean;
  recording10sRemaining: number;
  sttMode: SttMode;
  activeProvider: ActiveSttProvider;
  providerNote: string | null;
  deviceId: string;
  devices: AudioInputDevice[];
  channelMode: ChannelMode;
  omtAvailable: boolean;
  omtDownloadSupported: boolean;
  omtInstalling: boolean;
  omtInstallProgress: OmtRuntimeDownloadProgress | null;
  omtSources: string[];
  omtManualAddress: string;
  omtError: string | null;
  ndiAvailable: boolean;
  ndiSources: string[];
  ndiError: string | null;
  monitorEnabled: boolean;
  monitorVolume: number;
  detectionMode: DetectionMode;
  autoLive: boolean;
  followAlong: boolean;
  searchModules: string[];
  rmsLevel: number;
  transcriptLines: string[];
  transcriptEntries: TranscriptEntry[];
  interimText: string;
  detections: DetectedPassage[];
  notificationItem: DetectedPassage | null;
  strongsCue: string | null;
  lastAutoLiveRef: DetectedPassage | null;
  localSttStatus: LocalSttStatus | null;
  localSermonMlStatus?: Awaited<ReturnType<typeof api.getLocalSermonMlStatus>> | null;
  downloadingModel: boolean;
  downloadingModelId: string | null;
  downloadProgress: LocalSttDownloadProgress | null;
  downloadErrorModelId: string | null;
  checkingSermonMlUpdate?: boolean;
  downloadingSermonMl?: boolean;
  sermonMlUpdateNote?: string | null;
  aiRemaining: number | null;
  error: string | null;

  setPanelOpen: (open: boolean) => void;
  setSttMode: (mode: SttMode) => void;
  setDeviceId: (deviceId: string) => void;
  setChannelMode: (mode: ChannelMode) => void;
  setOmtManualAddress: (address: string) => void;
  setMonitorEnabled: (enabled: boolean) => Promise<void>;
  setMonitorVolume: (volume: number) => void;
  refreshOmtStatus: () => Promise<void>;
  installOmtRuntime: () => Promise<void>;
  setDetectionMode: (mode: DetectionMode) => void;
  setAutoLive: (enabled: boolean) => void;
  setFollowAlong: (enabled: boolean) => void;
  setSearchModules: (modules: string[]) => void;
  dismissNotification: () => void;
  setSmartListen: (enabled: boolean) => Promise<void>;
  armStandbyIfEnabled: () => Promise<void>;
  refreshDevices: (requestPermission?: boolean, forceProbe?: boolean) => Promise<void>;
  refreshLocalSttStatus: () => Promise<void>;
  downloadLocalModel: (modelId?: string) => Promise<void>;
  updateMoonshineRuntime: () => Promise<void>;
  checkSermonMlUpdate: () => Promise<void>;
  downloadSermonMlArtifacts: () => Promise<void>;
  setLocalBinaryPath: (path: string) => Promise<void>;
  setLocalSidecarPath: (path: string) => Promise<void>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  teardown: () => Promise<void>;
  capture10sAndSearch: () => Promise<void>;
  togglePause: () => void;
  clearDetections: () => void;
  simulateTranscript: (text: string, isFinal?: boolean) => void;
  syncContext: (ctx: {
    moduleId?: string;
    activeRef?: ActiveScriptureRef | null;
    queuedRefs?: ActiveScriptureRef[];
    chapterVerses?: ChapterVersePlain[];
    chapterRef?: { book: string; chapter: number } | null;
    splitParts?: string[];
    currentPart?: number;
  }) => void;
  markManualNavigation: () => void;
}

let transcriptEntrySeq = 0;

function normalizeTranscriptPunctuation(raw: string): string {
  return raw
    .trim()
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ");
}

/**
 * Merges mid-sentence STT chunks into a flowing paragraph so spoken pauses don't create awkward
 * line breaks, starting a new paragraph only after completed sentences with a pause or length.
 */
export function appendFinalChunkToEntries(
  entries: TranscriptEntry[],
  rawText: string,
  nowMs = Date.now(),
): TranscriptEntry[] {
  const clean = normalizeTranscriptPunctuation(rawText);
  if (!clean) return entries;

  const last = entries[entries.length - 1];
  if (last) {
    const endsSentence = /[.!?]["'”)]*$/.test(last.text);
    const shouldStartNewParagraph =
      endsSentence && (nowMs - last.timestampMs >= 2_500 || last.text.length >= 160);
    if (!shouldStartNewParagraph) {
      const updated = [...entries];
      updated[updated.length - 1] = {
        ...last,
        text: `${last.text} ${clean}`,
        timestampMs: nowMs,
      };
      return updated;
    }
  }

  return [
    ...entries.slice(-49),
    {
      id: `tx-${nowMs}-${++transcriptEntrySeq}`,
      text: clean,
      timestampMs: nowMs,
      highlights: [],
    },
  ];
}

function resolveSpanInEntryText(entryText: string, item: DetectedPassage): { start: number; end: number } | null {
  if (!entryText) return null;
  if (
    item.matchStart !== undefined &&
    item.matchEnd !== undefined &&
    item.sourceUtteranceText
  ) {
    const src = item.sourceUtteranceText;
    const containerOffset = entryText.toLowerCase().indexOf(src.toLowerCase());
    if (containerOffset >= 0) {
      const adjStart = containerOffset + item.matchStart;
      const adjEnd = containerOffset + item.matchEnd;
      if (
        adjStart >= 0 &&
        adjEnd > adjStart &&
        adjEnd <= entryText.length &&
        (!item.matchedText ||
          entryText.slice(adjStart, adjEnd).toLowerCase() === item.matchedText.toLowerCase())
      ) {
        return { start: adjStart, end: adjEnd };
      }
    }
  }
  if (item.matchedText) {
    const idx = entryText.toLowerCase().lastIndexOf(item.matchedText.toLowerCase());
    if (idx >= 0) {
      return { start: idx, end: idx + item.matchedText.length };
    }
  }
  const sentence = pickMatchingSentenceSpan(entryText, item.summary);
  if (sentence && sentence.end > sentence.start) {
    return { start: sentence.start, end: sentence.end };
  }
  const trimmed = entryText.trim();
  if (!trimmed) return null;
  const start = entryText.indexOf(trimmed);
  return { start, end: start + trimmed.length };
}

/**
 * Attaches detected passages onto their originating finalized transcript entries as clickable
 * highlight spans, avoiding duplicate/overlapping wrappers on the same phrase.
 */
export function attachDetectionsToEntries(
  entries: TranscriptEntry[],
  items: DetectedPassage[],
): TranscriptEntry[] {
  if (entries.length === 0 || items.length === 0) return entries;

  const next = entries.map((e) => ({ ...e, highlights: [...e.highlights] }));
  let changed = false;

  for (const item of items) {
    // Secondary "related" suggestions share the exact same phrase as primary item[0]; keep only
    // non-colliding highlights or stronger "match" detections.
    let targetIdx = -1;

    if (item.sourceUtteranceText) {
      const targetTrimmed = normalizeTranscriptPunctuation(item.sourceUtteranceText).toLowerCase();
      for (let i = next.length - 1; i >= 0; i--) {
        const normalizedEntry = normalizeTranscriptPunctuation(next[i].text).toLowerCase();
        if (normalizedEntry === targetTrimmed || normalizedEntry.includes(targetTrimmed)) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx === -1 && item.matchedText) {
      const needle = item.matchedText.toLowerCase();
      for (let i = next.length - 1; i >= 0; i--) {
        if (next[i].text.toLowerCase().includes(needle)) {
          targetIdx = i;
          break;
        }
      }
    }
    if (targetIdx === -1) {
      const latest = next[next.length - 1];
      if (latest && Math.abs(item.detectedAtMs - latest.timestampMs) <= 15_000) {
        targetIdx = next.length - 1;
      }
    }
    if (targetIdx === -1) continue;

    const entry = next[targetIdx];
    const span = resolveSpanInEntryText(entry.text, item);
    if (!span) continue;

    const overlappingIdx = entry.highlights.findIndex(
      (h) => !(h.end <= span.start || h.start >= span.end),
    );
    if (overlappingIdx !== -1) {
      const existing = entry.highlights[overlappingIdx];
      // Skip weaker secondary hits when a stronger or identical highlight already owns this span.
      if (item.confidence !== "match" && existing.passage.confidence === "match") {
        continue;
      }
      if (
        existing.start === span.start &&
        existing.end === span.end &&
        refKey(existing.passage) === refKey(item) &&
        existing.passage.confidence === item.confidence
      ) {
        continue;
      }
      entry.highlights = entry.highlights.filter(
        (h) => h.end <= span.start || h.start >= span.end,
      );
    }

    entry.highlights.push({
      id: `${entry.id}-${item.id}`,
      start: span.start,
      end: span.end,
      passage: item,
    });
    entry.highlights.sort((a, b) => a.start - b.start);
    changed = true;
  }

  return changed ? next : entries;
}

const engine = new SermonEngine({
  async localQuoteSearch(phrase, quoteOpts) {
    const cued = quoteOpts?.cued ?? false;
    const tokens = extractContentTokens(phrase);
    if (tokens.length === 0) return [];
    const modules = resolveQuoteSearchModules(
      primarySearchModule,
      useLiveListenStore.getState().searchModules,
    );
    const opts = {
      modules,
      page: 0,
      page_size: Math.min(24, 8 * modules.length),
    };

    const byLen = [...tokens].sort((a, b) => b.length - a.length);
    const queries: string[] = [];
    if (tokens.length >= 2) {
      queries.push(tokens.slice(0, 6).join(" "));
    }
    if (byLen.length >= 4) {
      queries.push(byLen.slice(0, 4).join(" "));
    }
    if (cued && byLen.length >= 2) {
      queries.push(byLen.slice(0, 2).join(" "));
    }
    if (cued && byLen[0] && byLen[0].length >= 8) {
      queries.push(byLen[0]);
    }

    const seenQueries = new Set<string>();
    for (const q of queries) {
      if (!q || seenQueries.has(q)) continue;
      seenQueries.add(q);
      const results = await api.search(q, opts);
      const hits = filterQuoteSearchResults(phrase, results, cued);
      if (hits.length > 0) return hits;
    }
    return [];
  },

  async sermonAiDetect(req) {
    let localDecision: Awaited<ReturnType<typeof api.classifyLocalSermonTranscript>> | null = null;
    try {
      localDecision = await api.classifyLocalSermonTranscript(
        req.transcriptWindow,
        Boolean(req.force),
        Boolean(req.cued),
      );
      const localHits = localDecision.results.map((h) => ({
        book: h.book,
        chapter: h.chapter,
        verse: h.verse,
        endVerse: h.end_verse ?? undefined,
        confidence: h.confidence,
      }));
      const hasStrongMatch = localHits.some((h) => h.confidence === "match");
      if (localDecision.intent === "none" || hasStrongMatch) {
        return {
          intent: localDecision.intent,
          supersedesPrevious: localDecision.supersedes_previous,
          hintSummary: localDecision.hint_summary ?? undefined,
          hits: localHits,
        };
      }
    } catch {
      // Local ONNX/BM25 classifier unavailable (e.g. non-Tauri env or missing artifacts); fall back to cloud.
    }

    const fallbackLocalHits = () =>
      localDecision && localDecision.results.length > 0
        ? {
            intent: localDecision.intent,
            supersedesPrevious: localDecision.supersedes_previous,
            hintSummary: localDecision.hint_summary ?? undefined,
            hits: localDecision.results.map((h) => ({
              book: h.book,
              chapter: h.chapter,
              verse: h.verse,
              endVerse: h.end_verse ?? undefined,
              confidence: h.confidence,
            })),
          }
        : null;

    const supabase = getSupabase();
    if (!supabase) {
      const localOnly = fallbackLocalHits();
      if (localOnly) return localOnly;
      throw new Error("Sign in to use cloud sermon paraphrase detection.");
    }
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session) {
      const localOnly = fallbackLocalHits();
      if (localOnly) return localOnly;
      throw new Error("Sign in to use cloud sermon paraphrase detection.");
    }

    const { data, error } = await supabase.functions.invoke<SermonDetectServerResponse>(
      "sermon-detect",
      {
        body: {
          transcript_window: req.transcriptWindow,
          active_ref: req.activeRef ?? undefined,
          recent_refs: req.recentRefs,
          queued_refs: req.queuedRefs,
        },
      },
    );

    if (error) {
      const localOnly = fallbackLocalHits();
      if (localOnly) return localOnly;
      const message = await extractEdgeError(error, "Cloud sermon detection unavailable.");
      throw new Error(message);
    }
    if (!data) {
      return fallbackLocalHits() ?? { intent: "none", supersedesPrevious: false, hits: [] };
    }

    if (typeof data.remaining === "number") {
      useLiveListenStore.setState({ aiRemaining: data.remaining });
    }

    return {
      intent: data.intent,
      supersedesPrevious: Boolean(data.supersedes_previous),
      hintSummary: data.hint_summary,
      strongsQuery: data.strongs_query,
      hits: (data.results ?? []).map((h) => ({
        book: h.book,
        chapter: h.chapter,
        verse: h.verse,
        endVerse: h.end_verse,
        confidence: h.confidence,
      })),
    };
  },

  onAnchorChange(anchor) {
    const mod = primarySearchModule || "KJV";
    const key = `${mod}|${anchor.book}|${anchor.chapter}`;
    if (key === loadedFollowChapterKey) return;
    const seq = ++anchorChapterFetchSeq;
    void api
      .getChapter(mod, anchor.book, anchor.chapter)
      .then((ch) => {
        if (seq !== anchorChapterFetchSeq || !ch || ch.verses.length === 0) return;
        loadedFollowChapterKey = key;
        engine.setContext({
          chapterRef: { book: ch.book, chapter: ch.chapter },
          chapterVerses: ch.verses.map((v) => ({
            verse: v.verse,
            text: v.spans.map((s) => s.text).join(""),
          })),
        });
      })
      .catch(() => {});
  },

  onDetections(items) {
    const primary = items[0];
    const shouldNotify = Boolean(
      primary && primary.confidence === "match" && primary.source !== "follow_along",
    );
    useLiveListenStore.setState((s) => ({
      detections: items,
      transcriptEntries: attachDetectionsToEntries(s.transcriptEntries, items),
      notificationItem: shouldNotify ? primary : s.notificationItem,
    }));
    const state = useLiveListenStore.getState();
    // Preview-first: only auto-stage high-confidence matches into Preview when user chose `preview` mode.
    if (
      primary &&
      primary.confidence === "match" &&
      primary.source !== "follow_along" &&
      state.detectionMode === "preview" &&
      Date.now() - lastManualInteractionMs >= 2_500
    ) {
      const key = refKey(primary);
      if (key !== lastAutoPreviewKey) {
        lastAutoPreviewKey = key;
        hostHandlers.onPreview?.(primary);
      }
    }
  },

  onFollowStep(step, activeRef) {
    if (!useLiveListenStore.getState().followAlong) return;
    hostHandlers.onFollowStep?.(step, activeRef);
  },

  onStrongsCue(query) {
    useLiveListenStore.setState({ strongsCue: query });
    hostHandlers.onStrongsCue?.(query);
  },

  onAutoLive(item) {
    useLiveListenStore.setState({ lastAutoLiveRef: item });
    hostHandlers.onGoLive?.(item);
  },
});

export function setLiveListenHandlers(handlers: LiveListenHandlers): () => void {
  hostHandlers = handlers;
  return () => {
    if (hostHandlers === handlers) {
      hostHandlers = {};
    }
  };
}

const initialPrefs = loadSavedLiveListenPrefs();
engine.setAutoLive(initialPrefs.detectionMode === "auto_live");

function persistPrefs(
  s: Pick<
    LiveListenState,
    | "sttMode"
    | "deviceId"
    | "channelMode"
    | "followAlong"
    | "smartListen"
    | "detectionMode"
    | "searchModules"
    | "omtManualAddress"
    | "monitorVolume"
  >,
) {
  saveLiveListenPrefs({
    sttMode: s.sttMode,
    deviceId: s.deviceId,
    channelMode: s.channelMode,
    followAlong: s.followAlong,
    smartListen: s.smartListen,
    detectionMode: s.detectionMode,
    searchModules: s.searchModules,
    omtManualAddress: s.omtManualAddress,
    monitorVolume: s.monitorVolume,
  });
}

async function syncAudioMonitor(enabled: boolean, volume: number): Promise<void> {
  if (!enabled && !activeAudioMonitor) return;
  if (!activeAudioMonitor) {
    activeAudioMonitor = createWebAudioMonitor(enabled, volume);
  }
  activeAudioMonitor.setVolume(volume);
  await activeAudioMonitor.setEnabled(enabled);
}

async function ensureAudioCaptureSession(
  standby: boolean,
  setRms: (rmsLevel: number) => void,
): Promise<AudioCaptureSession> {
  const s = useLiveListenStore.getState();
  const desiredDeviceId = s.deviceId || "";
  await syncAudioMonitor(s.monitorEnabled, s.monitorVolume);
  if (activeAudioSession && activeAudioDeviceId === desiredDeviceId) {
    activeAudioSession.setStandby(standby);
    activeAudioSession.setPaused(false);
    activeAudioSession.setMonitorEnabled(s.monitorEnabled);
    return activeAudioSession;
  }
  if (activeAudioSession) {
    const stale = activeAudioSession;
    activeAudioSession = null;
    activeAudioDeviceId = "";
    await stale.stop().catch(() => {});
  }
  const audio = await startAudioCapture({
    deviceId: desiredDeviceId || undefined,
    channelMode: s.channelMode,
    paused: false,
    standby,
    monitorEnabled: s.monitorEnabled,
    onLevel: setRms,
    onMonitorAudio(samples, sampleRate) {
      activeAudioMonitor?.pushSamples(samples, sampleRate);
    },
    onPcmFrame(pcm) {
      activeSttController?.pushPcmFrame(pcm);
    },
    onSpeechSegment(segment) {
      if (activeSttController?.streamsLivePcm) return;
      const hint = engine.getTranscriptWindow().slice(-140);
      activeSttController?.pushSpeechSegment(segment, hint || undefined);
    },
  });
  activeAudioSession = audio;
  activeAudioDeviceId = desiredDeviceId;
  return audio;
}

async function replayBacklogIntoStt(stt: SttController, backlog: Int16Array): Promise<void> {
  if (backlog.length === 0 || computePcm16Rms(backlog) < 0.008) return;
  if (!stt.streamsLivePcm) {
    const hint = engine.getTranscriptWindow().slice(-140);
    stt.pushSpeechSegment(backlog, hint || undefined);
    return;
  }
  const slices = splitPcmFrames(backlog, 4096);
  for (let i = 0; i < slices.length; i += 1) {
    stt.pushPcmFrame(slices[i]);
    if ((i + 1) % 4 === 0) {
      await new Promise((r) => setTimeout(r, 12));
    }
  }
  stt.flushAi?.();
}

function formatInvokeError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  if (err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  const str = String(err);
  return str && str !== "[object Object]" ? str : fallback;
}

async function runTrackedSttTask(
  activeId: string,
  initialPhase: string,
  fallbackError: string,
  task: () => Promise<LocalSttStatus>,
  get: () => LiveListenState,
  set: (partial: Partial<LiveListenState>) => void,
) {
  if (get().downloadingModel) return;
  set({
    downloadingModel: true,
    downloadingModelId: activeId,
    downloadErrorModelId: null,
    downloadProgress: {
      model_id: activeId,
      status: "downloading",
      phase: initialPhase,
      downloaded_bytes: 0,
      total_bytes: 0,
      percent: 0,
      file_index: 0,
      total_files: 0,
      error: null,
    },
    error: null,
  });
  let unlisten: (() => void) | null = null;
  try {
    try {
      unlisten = await listen<LocalSttDownloadProgress>("local-stt-download-progress", (e) => {
        const p = e.payload;
        if (!p || p.model_id !== activeId) return;
        if (p.status === "error") {
          set({
            downloadProgress: null,
            downloadErrorModelId: activeId,
            error: p.error || p.phase || fallbackError,
          });
          return;
        }
        set({ downloadProgress: p });
      });
    } catch {
      // Ignore in non-Tauri environments.
    }
    const localSttStatus = await task();
    const localSermonMlStatus = await api.getLocalSermonMlStatus().catch(() => get().localSermonMlStatus ?? null);
    set({
      localSttStatus,
      localSermonMlStatus,
      downloadingModel: false,
      downloadingModelId: null,
      downloadProgress: null,
      downloadErrorModelId: null,
      error: null,
    });
  } catch (err) {
    set({
      downloadingModel: false,
      downloadingModelId: null,
      downloadProgress: null,
      downloadErrorModelId: activeId,
      error: formatInvokeError(err, fallbackError),
    });
  } finally {
    unlisten?.();
  }
}

export const useLiveListenStore = create<LiveListenState>((set, get) => ({
  panelOpen: false,
  listening: false,
  starting: false,
  paused: false,
  smartListen: initialPrefs.smartListen,
  standbyArmed: false,
  recording10s: false,
  recording10sRemaining: 0,
  sttMode: initialPrefs.sttMode,
  activeProvider: null,
  providerNote: null,
  deviceId: initialPrefs.deviceId,
  devices: [],
  channelMode: initialPrefs.channelMode,
  omtAvailable: false,
  omtDownloadSupported: true,
  omtInstalling: false,
  omtInstallProgress: null,
  omtSources: [],
  omtManualAddress: initialPrefs.omtManualAddress,
  omtError: null,
  ndiAvailable: false,
  ndiSources: [],
  ndiError: null,
  monitorEnabled: false,
  monitorVolume: initialPrefs.monitorVolume,
  detectionMode: initialPrefs.detectionMode,
  autoLive: initialPrefs.detectionMode === "auto_live",
  followAlong: initialPrefs.followAlong,
  searchModules: initialPrefs.searchModules,
  rmsLevel: 0,
  transcriptLines: [],
  transcriptEntries: [],
  interimText: "",
  detections: [],
  notificationItem: null,
  strongsCue: null,
  lastAutoLiveRef: null,
  localSttStatus: null,
  downloadingModel: false,
  downloadingModelId: null,
  downloadProgress: null,
  downloadErrorModelId: null,
  aiRemaining: null,
  error: null,

  setPanelOpen(open) {
    set({ panelOpen: open });
    if (open) {
      useAssistantDock.getState().openTab("listen");
      void get().refreshDevices();
      void get().refreshLocalSttStatus();
      void get().armStandbyIfEnabled();
    } else if (useAssistantDock.getState().mode === "listen") {
      useAssistantDock.getState().openTab("ask");
    }
  },

  setSttMode(sttMode) {
    set({ sttMode, error: null });
    persistPrefs({ ...get(), sttMode });
  },

  setDeviceId(deviceId) {
    set({ deviceId, error: null });
    persistPrefs({ ...get(), deviceId });
    activeAudioMonitor?.clear();
    // If standby or audio monitoring is running on the old device, switch onto the new device.
    if ((get().standbyArmed || get().monitorEnabled) && !get().listening && activeAudioSession) {
      const old = activeAudioSession;
      activeAudioSession = null;
      activeAudioDeviceId = "";
      void old
        .stop()
        .catch(() => {})
        .then(async () => {
          if (get().monitorEnabled) {
            try {
              await ensureAudioCaptureSession(true, (rmsLevel) => set({ rmsLevel }));
            } catch (err) {
              set({
                monitorEnabled: false,
                rmsLevel: 0,
                error: formatInvokeError(err, "Couldn't switch audio monitor input."),
              });
            }
          } else {
            await get().armStandbyIfEnabled();
          }
        });
    }
  },

  setChannelMode(channelMode) {
    set({ channelMode });
    activeAudioSession?.setChannelMode(channelMode);
    persistPrefs({ ...get(), channelMode });
  },

  setOmtManualAddress(omtManualAddress) {
    const clean = omtManualAddress.trim();
    const prevManualId = get().omtManualAddress ? formatOmtDeviceId(get().omtManualAddress) : "";
    const nextDeviceId =
      clean && (get().deviceId === prevManualId || !get().deviceId)
        ? formatOmtDeviceId(clean)
        : !clean && get().deviceId === prevManualId
          ? ""
          : get().deviceId;
    set({ omtManualAddress: clean, deviceId: nextDeviceId, omtError: null });
    persistPrefs({ ...get(), omtManualAddress: clean, deviceId: nextDeviceId });
  },

  async setMonitorEnabled(enabled) {
    set({ monitorEnabled: enabled, error: null });
    try {
      await syncAudioMonitor(enabled, get().monitorVolume);
      if (enabled) {
        if (activeAudioSession) {
          activeAudioSession.setMonitorEnabled(true);
        } else if (!get().listening && !get().starting) {
          await ensureAudioCaptureSession(true, (rmsLevel) => set({ rmsLevel }));
        }
      } else {
        activeAudioSession?.setMonitorEnabled(false);
        if (!get().listening && !get().smartListen && activeAudioSession) {
          const audio = activeAudioSession;
          activeAudioSession = null;
          activeAudioDeviceId = "";
          await audio.stop().catch(() => {});
          set({ standbyArmed: false, rmsLevel: 0 });
        }
      }
    } catch (err) {
      await syncAudioMonitor(false, get().monitorVolume).catch(() => {});
      set({
        monitorEnabled: false,
        error: formatInvokeError(err, "Couldn't start audio monitoring."),
      });
    }
  },

  setMonitorVolume(volume) {
    const clamped = Math.max(0, Math.min(1, volume));
    set({ monitorVolume: clamped });
    activeAudioMonitor?.setVolume(clamped);
    persistPrefs({ ...get(), monitorVolume: clamped });
  },

  async refreshOmtStatus() {
    try {
      const status = await api.omtStatus();
      set({
        omtAvailable: status.available,
        omtDownloadSupported: status.download_supported,
        omtError: status.error,
      });
    } catch {
      // Ignore in non-Tauri environments.
    }
  },

  async installOmtRuntime() {
    if (get().omtInstalling) return;
    set({
      omtInstalling: true,
      omtInstallProgress: {
        status: "downloading",
        phase: "Starting OMT download...",
        downloaded_bytes: 0,
        total_bytes: 0,
        percent: 0,
      },
      omtError: null,
    });
    let unlisten: (() => void) | null = null;
    try {
      try {
        unlisten = await listen<OmtRuntimeDownloadProgress>("omt-runtime-download-progress", (e) => {
          set({ omtInstallProgress: e.payload });
        });
      } catch {
        // Ignore in non-Tauri environments.
      }
      const status = await api.omtInstallRuntime();
      set({
        omtAvailable: status.available,
        omtDownloadSupported: status.download_supported,
        omtInstalling: false,
        omtInstallProgress: null,
        omtError: status.error,
      });
      await get().refreshDevices(false, false);
    } catch (err) {
      set({
        omtInstalling: false,
        omtInstallProgress: null,
        omtError: formatInvokeError(err, "Couldn't install OMT runtime."),
      });
    } finally {
      unlisten?.();
    }
  },

  setDetectionMode(detectionMode) {
    const autoLive = detectionMode === "auto_live";
    set({ detectionMode, autoLive });
    engine.setAutoLive(autoLive);
    persistPrefs({ ...get(), detectionMode });
  },

  setAutoLive(autoLive) {
    const detectionMode: DetectionMode = autoLive ? "auto_live" : "notify";
    set({ autoLive, detectionMode });
    engine.setAutoLive(autoLive);
    persistPrefs({ ...get(), detectionMode });
  },

  dismissNotification() {
    set({ notificationItem: null });
  },

  setFollowAlong(followAlong) {
    set({ followAlong });
    persistPrefs({ ...get(), followAlong });
  },

  setSearchModules(modules) {
    const clean = Array.from(new Set(modules.map((m) => m.trim()).filter(Boolean)));
    set({ searchModules: clean });
    persistPrefs({ ...get(), searchModules: clean });
  },

  async setSmartListen(smartListen) {
    set({ smartListen, error: null });
    persistPrefs({ ...get(), smartListen });
    const state = get();
    if (smartListen) {
      if (!state.listening) {
        await state.armStandbyIfEnabled();
      }
    } else if (!state.listening && !state.monitorEnabled && activeAudioSession) {
      const audio = activeAudioSession;
      activeAudioSession = null;
      activeAudioDeviceId = "";
      await audio.stop().catch(() => {});
      set({ standbyArmed: false, rmsLevel: 0 });
    } else if (!state.listening && state.monitorEnabled) {
      set({ standbyArmed: false });
    }
  },

  async armStandbyIfEnabled() {
    const state = get();
    if (!state.smartListen || state.listening || state.starting || activeAudioSession) {
      return;
    }
    try {
      await ensureAudioCaptureSession(true, (rmsLevel) => set({ rmsLevel }));
      await get().refreshDevices();
      set({ standbyArmed: true, error: null });
    } catch (err) {
      set({
        standbyArmed: false,
        rmsLevel: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async refreshDevices(requestPermission = false, forceProbe = false) {
    const [devicesRes, omtDiscoveryRes, omtStatusRes, ndiDiscoveryRes, ndiStatusRes] =
      await Promise.allSettled([
        listAudioInputs(requestPermission, forceProbe),
        api.omtDiscoverSources(),
        api.omtStatus(),
        api.ndiDiscoverSources(),
        api.ndiAudioStatus(),
      ]);

    set((s) => {
      const devices = devicesRes.status === "fulfilled" ? devicesRes.value : s.devices;
      const omtAvailable =
        omtStatusRes.status === "fulfilled"
          ? omtStatusRes.value.available
          : omtDiscoveryRes.status === "fulfilled"
            ? omtDiscoveryRes.value.available
            : s.omtAvailable;
      const omtDownloadSupported =
        omtStatusRes.status === "fulfilled"
          ? omtStatusRes.value.download_supported
          : s.omtDownloadSupported;
      const omtSources =
        omtDiscoveryRes.status === "fulfilled" ? omtDiscoveryRes.value.sources : s.omtSources;
      const omtError =
        omtDiscoveryRes.status === "fulfilled"
          ? omtDiscoveryRes.value.error
          : s.omtError;

      const ndiAvailable =
        ndiStatusRes.status === "fulfilled"
          ? ndiStatusRes.value.available
          : ndiDiscoveryRes.status === "fulfilled"
            ? ndiDiscoveryRes.value.available
            : s.ndiAvailable;
      const ndiSources =
        ndiDiscoveryRes.status === "fulfilled" ? ndiDiscoveryRes.value.sources : s.ndiSources;
      const ndiError =
        ndiDiscoveryRes.status === "fulfilled"
          ? ndiDiscoveryRes.value.error
          : s.ndiError;

      const selectedOmt = parseOmtDeviceAddress(s.deviceId);
      const selectedNdi = parseNdiDeviceAddress(s.deviceId);
      const keepSelected = selectedOmt
        ? omtSources.includes(selectedOmt) ||
          selectedOmt === s.omtManualAddress.trim() ||
          s.listening ||
          s.monitorEnabled
        : selectedNdi
          ? ndiSources.includes(selectedNdi) || s.listening || s.monitorEnabled
          : Boolean(s.deviceId && devices.some((d) => d.deviceId === s.deviceId));

      return {
        devices,
        omtAvailable,
        omtDownloadSupported,
        omtSources,
        omtError,
        ndiAvailable,
        ndiSources,
        ndiError,
        deviceId: keepSelected ? s.deviceId : "",
      };
    });
  },

  async refreshLocalSttStatus() {
    try {
      const [localSttStatus, localSermonMlStatus] = await Promise.all([
        api.getLocalSttStatus(),
        api.getLocalSermonMlStatus().catch(() => null),
      ]);
      set((s) => ({
        localSttStatus,
        localSermonMlStatus,
        error: localSttStatus.ready ? null : s.error,
      }));
      if (localSttStatus.moonshine_ready || localSttStatus.nemotron_ready) {
        void api.prewarmLocalStt().catch(() => {});
      }
    } catch {
      // Ignore in non-Tauri unit test environments.
    }
  },

  async downloadLocalModel(modelId) {
    const activeId = modelId ?? get().localSttStatus?.model_id ?? "moonshine-small-streaming-en";
    await runTrackedSttTask(
      activeId,
      "Starting download...",
      "Model download failed.",
      () => api.downloadLocalSttModel(modelId),
      get,
      set,
    );
    const updated = get().localSttStatus;
    if (updated?.moonshine_ready || updated?.nemotron_ready) {
      void api.prewarmLocalStt().catch(() => {});
    }
  },

  async updateMoonshineRuntime() {
    await runTrackedSttTask(
      "__runtime__",
      "Downloading Moonshine runtime...",
      "Moonshine runtime update failed.",
      () => api.updateLocalMoonshineRuntime(),
      get,
      set,
    );
  },

  async checkSermonMlUpdate() {
    if (get().checkingSermonMlUpdate || get().downloadingSermonMl) return;
    set({ checkingSermonMlUpdate: true, sermonMlUpdateNote: null });
    try {
      const [localSermonMlStatus, localSttStatus] = await Promise.all([
        api.checkLocalSermonMlUpdate(),
        api.getLocalSttStatus().catch(() => get().localSttStatus),
      ]);
      const note = localSermonMlStatus.update_available
        ? `Update available: v${localSermonMlStatus.latest_version}${
            localSermonMlStatus.download_approx_mb != null
              ? ` (~${localSermonMlStatus.download_approx_mb} MB download)`
              : ""
          }`
        : localSermonMlStatus.update_notes || "Offline sermon models are up to date.";
      set({
        localSermonMlStatus,
        localSttStatus,
        checkingSermonMlUpdate: false,
        sermonMlUpdateNote: note,
      });
    } catch (err) {
      set({
        checkingSermonMlUpdate: false,
        sermonMlUpdateNote: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async downloadSermonMlArtifacts() {
    if (get().downloadingSermonMl) return;
    set({ downloadingSermonMl: true, sermonMlUpdateNote: null, error: null });
    try {
      const localSermonMlStatus = await api.downloadLocalSermonMlArtifacts();
      set({
        localSermonMlStatus,
        downloadingSermonMl: false,
        sermonMlUpdateNote: localSermonMlStatus.installed_version
          ? `Installed Offline Sermon Pack v${localSermonMlStatus.installed_version}`
          : "Offline sermon models installed.",
      });
    } catch (err) {
      set({
        downloadingSermonMl: false,
        sermonMlUpdateNote: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async setLocalBinaryPath(path) {
    set({ error: null });
    try {
      const localSttStatus = await api.setLocalSttBinaryPath(path);
      set({ localSttStatus });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  async setLocalSidecarPath(path) {
    set({ error: null });
    try {
      const localSttStatus = await api.setLocalEngineSidecarPath(path);
      set({ localSttStatus });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  async start() {
    const state = get();
    if (state.listening || state.starting) return;
    set({ starting: true, error: null, providerNote: null, paused: false });
    engine.setSuppressed(false);
    engine.setAutoLive(state.autoLive);

    try {
      const hadWarmBacklog = Boolean(activeAudioSession && state.standbyArmed);
      const backlog = hadWarmBacklog ? activeAudioSession!.getRecentAudio(10_000) : new Int16Array(0);

      // Run mic capture initialization and STT connection concurrently so startup feels instant.
      const [stt] = await Promise.all([
        startSttController(state.sttMode, {
          onTranscript(chunk) {
            if (useLiveListenStore.getState().paused) return;
            if (chunk.isFinal) {
              const cleaned = normalizeTranscriptPunctuation(chunk.text);
              if (cleaned) {
                set((s) => ({
                  transcriptLines: [...s.transcriptLines.slice(-5), cleaned],
                  transcriptEntries: appendFinalChunkToEntries(s.transcriptEntries, cleaned),
                  interimText: "",
                }));
              } else {
                set({ interimText: "" });
              }
            } else {
              set({ interimText: chunk.text });
            }
            engine.ingestTranscript({
              text: chunk.text,
              isFinal: chunk.isFinal,
              skipAi: chunk.handlesDetectionExternally,
            });
          },
          onDetection(response) {
            if (useLiveListenStore.getState().paused) return;
            engine.ingestExternalDetection(response);
          },
          onProviderChange(provider, fallbackNote) {
            set({ activeProvider: provider, providerNote: fallbackNote ?? null });
          },
          onError(message) {
            set({ error: message });
          },
        }, state.localSttStatus).then((ctrl) => {
          activeSttController = ctrl;
          return ctrl;
        }),
        ensureAudioCaptureSession(false, (rmsLevel) => set({ rmsLevel })),
      ]);

      useAssistantDock.getState().openTab("listen");
      set({
        listening: true,
        starting: false,
        standbyArmed: false,
        panelOpen: true,
        activeProvider: stt.provider,
      });
      void get().refreshDevices();

      if (backlog.length > 0) {
        void replayBacklogIntoStt(stt, backlog);
      }
    } catch (err) {
      await activeSttController?.stop().catch(() => {});
      activeSttController = null;
      if ((get().smartListen || get().monitorEnabled) && activeAudioSession) {
        activeAudioSession.setStandby(true);
        set({
          listening: false,
          starting: false,
          standbyArmed: get().smartListen,
          activeProvider: null,
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        await activeAudioSession?.stop().catch(() => {});
        activeAudioSession = null;
        activeAudioDeviceId = "";
        set({
          listening: false,
          starting: false,
          standbyArmed: false,
          activeProvider: null,
          rmsLevel: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  },

  async stop() {
    clearClip10sTimer();
    const stt = activeSttController;
    activeSttController = null;
    await stt?.stop().catch(() => {});

    if ((get().smartListen || get().monitorEnabled) && activeAudioSession) {
      activeAudioSession.setPaused(false);
      activeAudioSession.setStandby(true);
      set({
        listening: false,
        starting: false,
        paused: false,
        standbyArmed: get().smartListen,
        recording10s: false,
        recording10sRemaining: 0,
        activeProvider: null,
        interimText: "",
      });
      return;
    }

    const audio = activeAudioSession;
    activeAudioSession = null;
    activeAudioDeviceId = "";
    await audio?.stop().catch(() => {});
    await activeAudioMonitor?.stop().catch(() => {});
    activeAudioMonitor = null;
    set({
      listening: false,
      starting: false,
      paused: false,
      standbyArmed: false,
      recording10s: false,
      recording10sRemaining: 0,
      activeProvider: null,
      rmsLevel: 0,
      interimText: "",
    });
  },

  async teardown() {
    clearClip10sTimer();
    const audio = activeAudioSession;
    const monitor = activeAudioMonitor;
    const stt = activeSttController;
    activeAudioSession = null;
    activeAudioDeviceId = "";
    activeAudioMonitor = null;
    activeSttController = null;
    await audio?.stop().catch(() => {});
    await monitor?.stop().catch(() => {});
    await stt?.stop().catch(() => {});
    set({
      listening: false,
      starting: false,
      paused: false,
      standbyArmed: false,
      monitorEnabled: false,
      recording10s: false,
      recording10sRemaining: 0,
      activeProvider: null,
      rmsLevel: 0,
      interimText: "",
    });
  },

  async capture10sAndSearch() {
    const flushAndSearch = async (stopAfter: boolean) => {
      clearClip10sTimer();
      set({ recording10s: false, recording10sRemaining: 0 });
      const stt = activeSttController;
      const audio = activeAudioSession;
      if (audio && stt) {
        if (stt.provider === "local" && !stt.streamsLivePcm) {
          const snapshot = audio.getRecentAudio(10_000);
          if (snapshot.length > 0) {
            const hint = engine.getTranscriptWindow().slice(-140);
            stt.pushSpeechSegment(snapshot, hint || undefined);
          }
        } else if (!stt.streamsLivePcm) {
          audio.flushVad(true);
        }
        stt.flushAi?.();
      }
      engine.forceAiSearch();
      if (stopAfter) {
        // Give active WS/STT a brief moment to emit final frames before tearing down.
        await new Promise((r) => setTimeout(r, 900));
        await get().stop();
      }
    };

    const s = get();
    if (s.recording10s) {
      await flushAndSearch(true);
      return;
    }
    if (s.listening) {
      await flushAndSearch(false);
      return;
    }

    await get().start();
    if (!get().listening) return;

    set({ recording10s: true, recording10sRemaining: 10 });
    clip10sTimer = setInterval(() => {
      const next = get().recording10sRemaining - 1;
      if (next <= 0) {
        void flushAndSearch(true);
      } else {
        set({ recording10sRemaining: next });
      }
    }, 1000);
  },

  togglePause() {
    const nextPaused = !get().paused;
    set({ paused: nextPaused, interimText: nextPaused ? "" : get().interimText });
    engine.setSuppressed(nextPaused);
    activeAudioSession?.setPaused(nextPaused);
  },

  clearDetections() {
    lastAutoPreviewKey = "";
    loadedFollowChapterKey = "";
    engine.reset();
    set({
      detections: [],
      notificationItem: null,
      strongsCue: null,
      lastAutoLiveRef: null,
      transcriptLines: [],
      transcriptEntries: [],
      interimText: "",
    });
  },

  simulateTranscript(text, isFinal = true) {
    const cleaned = normalizeTranscriptPunctuation(text);
    if (!cleaned) return;
    if (isFinal) {
      set((s) => ({
        transcriptLines: [...s.transcriptLines.slice(-5), cleaned],
        transcriptEntries: appendFinalChunkToEntries(s.transcriptEntries, cleaned),
        interimText: "",
      }));
    } else {
      set({ interimText: cleaned });
    }
    engine.ingestTranscript({ text: cleaned, isFinal });
  },

  syncContext(ctx) {
    if (ctx.moduleId) {
      primarySearchModule = ctx.moduleId;
    }
    const anchored = engine.getAnchoredChapterRef();
    const ctxChapter = ctx.chapterRef ?? (ctx.activeRef ? { book: ctx.activeRef.book, chapter: ctx.activeRef.chapter } : null);
    const anchoredElsewhere = Boolean(
      anchored &&
        ctxChapter &&
        (anchored.book !== ctxChapter.book || anchored.chapter !== ctxChapter.chapter),
    );
    if (!anchoredElsewhere && ctx.chapterVerses && ctxChapter) {
      loadedFollowChapterKey = `${primarySearchModule || "KJV"}|${ctxChapter.book}|${ctxChapter.chapter}`;
    }
    engine.setContext({
      activeRef: ctx.activeRef,
      queuedRefs: ctx.queuedRefs,
      ...(anchoredElsewhere ? {} : { chapterVerses: ctx.chapterVerses, chapterRef: ctxChapter }),
      splitParts: ctx.splitParts,
      currentPart: ctx.currentPart,
    });
    activeSttController?.sendContext?.({
      activeRef: ctx.activeRef,
      queuedRefs: ctx.queuedRefs,
    });
  },

  markManualNavigation() {
    lastManualInteractionMs = Date.now();
    engine.markManualNavigation(lastManualInteractionMs);
  },
}));
