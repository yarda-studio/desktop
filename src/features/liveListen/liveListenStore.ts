import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { useAssistantDock } from "../../components/aiSearch/assistantDockStore.ts";
import { getSupabase } from "../../lib/supabase.ts";
import {
  api,
  type LocalSttDownloadProgress,
  type LocalSttStatus,
  type SearchResult,
} from "../../lib/tauri.ts";
import {
  computePcm16Rms,
  listAudioInputs,
  splitPcmFrames,
  startAudioCapture,
  type AudioCaptureSession,
  type AudioInputDevice,
  type ChannelMode,
} from "./audioCapture.ts";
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

export interface LiveListenHandlers {
  onPreview?: (item: DetectedPassage) => void;
  onGoLive?: (item: DetectedPassage) => void;
  onFollowStep?: (step: { verse?: number; part?: number }) => void;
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

export function filterQuoteSearchResults(
  phrase: string,
  results: SearchResult[],
): Array<{ book: string; chapter: number; verse: number; text: string }> {
  const spokenTokens = extractContentTokens(phrase);
  if (spokenTokens.length === 0) return [];
  const spokenSet = new Set(spokenTokens);

  const scored: Array<{
    overlap: number;
    maxMatchedLen: number;
    item: { book: string; chapter: number; verse: number; text: string };
  }> = [];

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
    // Also accept unique rare biblical hits when filler/accent noise dropped a few words
    // (e.g. "Dar has done virtuously" -> "done" + "virtuously" matching only Proverbs 31:29).
    const rarePhraseHit = results.length <= 3 && overlap >= 2 && maxMatchedLen >= 6;
    const uniqueRareWordHit = results.length <= 2 && overlap >= 1 && maxMatchedLen >= 8;
    if (strongOverlap || rarePhraseHit || uniqueRareWordHit) {
      scored.push({
        overlap,
        maxMatchedLen,
        item: { book: r.book, chapter: r.chapter, verse: r.verse, text: r.text },
      });
    }
  }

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
}

export function loadSavedLiveListenPrefs(): LiveListenPrefs {
  const defaults: LiveListenPrefs = {
    sttMode: "auto",
    deviceId: "",
    channelMode: "mix",
    followAlong: true,
    smartListen: false,
  };
  try {
    if (typeof window === "undefined" || !window.localStorage) return defaults;
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<LiveListenPrefs>;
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
let activeSttController: SttController | null = null;
let hostHandlers: LiveListenHandlers = {};
let primarySearchModule = "KJV";
let lastAutoPreviewKey = "";
let lastManualInteractionMs = 0;
let clip10sTimer: ReturnType<typeof setInterval> | null = null;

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
  autoLive: boolean;
  followAlong: boolean;
  rmsLevel: number;
  transcriptLines: string[];
  transcriptEntries: TranscriptEntry[];
  interimText: string;
  detections: DetectedPassage[];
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
  setAutoLive: (enabled: boolean) => void;
  setFollowAlong: (enabled: boolean) => void;
  setSmartListen: (enabled: boolean) => Promise<void>;
  armStandbyIfEnabled: () => Promise<void>;
  refreshDevices: () => Promise<void>;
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
  async localQuoteSearch(phrase) {
    const tokens = extractContentTokens(phrase);
    if (tokens.length === 0) return [];
    const opts = {
      modules: [primarySearchModule || "KJV"],
      page: 0,
      page_size: 8,
    };

    const byLen = [...tokens].sort((a, b) => b.length - a.length);
    const queries: string[] = [];
    if (tokens.length >= 2) {
      queries.push(tokens.slice(0, 6).join(" "));
    }
    if (byLen.length >= 4) {
      queries.push(byLen.slice(0, 4).join(" "));
    }
    if (byLen.length >= 2) {
      queries.push(byLen.slice(0, 2).join(" "));
    }
    if (byLen[0] && byLen[0].length >= 8) {
      queries.push(byLen[0]);
    }

    const seenQueries = new Set<string>();
    for (const q of queries) {
      if (!q || seenQueries.has(q)) continue;
      seenQueries.add(q);
      const results = await api.search(q, opts);
      const hits = filterQuoteSearchResults(phrase, results);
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

  onDetections(items) {
    useLiveListenStore.setState((s) => ({
      detections: items,
      transcriptEntries: attachDetectionsToEntries(s.transcriptEntries, items),
    }));
    const primary = items[0];
    const state = useLiveListenStore.getState();
    // Preview-first: automatically stage high-confidence matches into Preview when Auto-Live is off,
    // provided the operator isn't actively navigating elsewhere.
    if (
      primary &&
      primary.confidence === "match" &&
      !state.autoLive &&
      Date.now() - lastManualInteractionMs >= 2_500
    ) {
      const key = refKey(primary);
      if (key !== lastAutoPreviewKey) {
        lastAutoPreviewKey = key;
        hostHandlers.onPreview?.(primary);
      }
    }
  },

  onFollowStep(step) {
    if (!useLiveListenStore.getState().followAlong) return;
    hostHandlers.onFollowStep?.(step);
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

function persistPrefs(s: Pick<LiveListenState, "sttMode" | "deviceId" | "channelMode" | "followAlong" | "smartListen">) {
  saveLiveListenPrefs({
    sttMode: s.sttMode,
    deviceId: s.deviceId,
    channelMode: s.channelMode,
    followAlong: s.followAlong,
    smartListen: s.smartListen,
  });
}

async function ensureAudioCaptureSession(
  standby: boolean,
  setRms: (rmsLevel: number) => void,
): Promise<AudioCaptureSession> {
  if (activeAudioSession) {
    activeAudioSession.setStandby(standby);
    activeAudioSession.setPaused(false);
    return activeAudioSession;
  }
  const s = useLiveListenStore.getState();
  const audio = await startAudioCapture({
    deviceId: s.deviceId || undefined,
    channelMode: s.channelMode,
    paused: false,
    standby,
    onLevel: setRms,
    onPcmFrame(pcm) {
      activeSttController?.pushPcmFrame(pcm);
    },
    onSpeechSegment(segment) {
      const hint = engine.getTranscriptWindow().slice(-140);
      activeSttController?.pushSpeechSegment(segment, hint || undefined);
    },
  });
  activeAudioSession = audio;
  return audio;
}

async function replayBacklogIntoStt(stt: SttController, backlog: Int16Array): Promise<void> {
  if (backlog.length === 0 || computePcm16Rms(backlog) < 0.008) return;
  if (stt.provider === "local") {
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
  autoLive: false,
  followAlong: initialPrefs.followAlong,
  rmsLevel: 0,
  transcriptLines: [],
  transcriptEntries: [],
  interimText: "",
  detections: [],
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
    set({ deviceId });
    persistPrefs({ ...get(), deviceId });
    // If Smart Listen standby is warm on the old device, re-arm onto the selected device.
    if (get().standbyArmed && !get().listening && activeAudioSession) {
      const old = activeAudioSession;
      activeAudioSession = null;
      void old.stop().catch(() => {}).then(() => get().armStandbyIfEnabled());
    }
  },

  setChannelMode(channelMode) {
    set({ channelMode });
    activeAudioSession?.setChannelMode(channelMode);
    persistPrefs({ ...get(), channelMode });
  },

  setAutoLive(autoLive) {
    set({ autoLive });
    engine.setAutoLive(autoLive);
  },

  setFollowAlong(followAlong) {
    set({ followAlong });
    persistPrefs({ ...get(), followAlong });
  },

  async setSmartListen(smartListen) {
    set({ smartListen, error: null });
    persistPrefs({ ...get(), smartListen });
    const state = get();
    if (smartListen) {
      if (!state.listening) {
        await state.armStandbyIfEnabled();
      }
    } else if (!state.listening && activeAudioSession) {
      const audio = activeAudioSession;
      activeAudioSession = null;
      await audio.stop().catch(() => {});
      set({ standbyArmed: false, rmsLevel: 0 });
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

  async refreshDevices() {
    try {
      const devices = await listAudioInputs();
      set((s) => ({
        devices,
        deviceId: s.deviceId && devices.some((d) => d.deviceId === s.deviceId) ? s.deviceId : "",
      }));
    } catch {
      // Ignore enumerate failure when permissions have not yet been granted.
    }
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
      const stt = await startSttController(state.sttMode, {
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
      });
      activeSttController = stt;

      const hadWarmBacklog = Boolean(activeAudioSession && state.standbyArmed);
      const backlog = hadWarmBacklog ? activeAudioSession!.getRecentAudio(10_000) : new Int16Array(0);
      await ensureAudioCaptureSession(false, (rmsLevel) => set({ rmsLevel }));

      await get().refreshDevices();
      useAssistantDock.getState().openTab("listen");
      set({
        listening: true,
        starting: false,
        standbyArmed: false,
        panelOpen: true,
        activeProvider: stt.provider,
      });

      if (backlog.length > 0) {
        void replayBacklogIntoStt(stt, backlog);
      }
    } catch (err) {
      await activeSttController?.stop().catch(() => {});
      activeSttController = null;
      if (get().smartListen && activeAudioSession) {
        activeAudioSession.setStandby(true);
        set({
          listening: false,
          starting: false,
          standbyArmed: true,
          activeProvider: null,
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        await activeAudioSession?.stop().catch(() => {});
        activeAudioSession = null;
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

    if (get().smartListen && activeAudioSession) {
      activeAudioSession.setPaused(false);
      activeAudioSession.setStandby(true);
      set({
        listening: false,
        starting: false,
        paused: false,
        standbyArmed: true,
        recording10s: false,
        recording10sRemaining: 0,
        activeProvider: null,
        interimText: "",
      });
      return;
    }

    const audio = activeAudioSession;
    activeAudioSession = null;
    await audio?.stop().catch(() => {});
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
    const stt = activeSttController;
    activeAudioSession = null;
    activeSttController = null;
    await audio?.stop().catch(() => {});
    await stt?.stop().catch(() => {});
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
    engine.reset();
    set({
      detections: [],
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
    engine.setContext({
      activeRef: ctx.activeRef,
      queuedRefs: ctx.queuedRefs,
      chapterVerses: ctx.chapterVerses,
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
