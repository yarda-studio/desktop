import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  api,
  type AudioBookDownloadProgress,
  type AudioDeliveryMode,
  type AudioPreferences,
} from "../../lib/tauri";
import { formatAudioError } from "./audioErrors";

export type AudioStyle = "normal" | "theatrical";
export type AudioFailedAction = "play" | "save_chapter" | "download_book";
export type { AudioDeliveryMode };

export interface AudioChapterRef {
  book: string;
  chapter: number;
}

export const AUDIO_SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;

interface AudioState {
  playerOpen: boolean;
  style: AudioStyle;
  deliveryMode: AudioDeliveryMode;
  playbackRate: number;
  autoAdvance: boolean;
  followVerse: boolean;

  activeRef: AudioChapterRef | null;
  loadedStyle: AudioStyle | null;
  playingVerse: number | null;
  playing: boolean;
  loading: boolean;
  error: string | null;
  failedAction: AudioFailedAction | null;
  failedBook: string | null;
  engineRecoveryKey: number;
  engineCrashed: boolean;
  currentTime: number;
  duration: number;
  cached: boolean;
  savingChapter: boolean;
  downloadingBook: {
    book: string;
    style: AudioStyle;
    completed: number;
    total: number;
  } | null;

  /** Imperative command nonce consumed by AudioEngine to load/seek/play/pause. */
  playRequest: {
    id: number;
    book: string;
    chapter: number;
    verse: number | null;
    style: AudioStyle;
    mode: AudioDeliveryMode;
    autoPlay: boolean;
    /** When true (Normal <-> Theatrical hot-swap), AudioEngine preserves intra-verse position. */
    preserveVersePosition?: boolean;
  } | null;
  togglePlayNonce: number;
  seekRequest: { id: number; timeSec: number } | null;

  hydrateAudioPrefs: () => Promise<void>;
  openPlayer: () => void;
  closePlayer: () => void;
  playChapter: (book: string, chapter: number, verse?: number | null) => void;
  togglePlayPause: (fallbackBook?: string, fallbackChapter?: number) => void;
  seekToTime: (timeSec: number) => void;
  setStyle: (style: AudioStyle) => void;
  setDeliveryMode: (mode: AudioDeliveryMode) => void;
  saveCurrentChapterOffline: () => Promise<void>;
  downloadBook: (book: string) => Promise<void>;
  cyclePlaybackRate: () => void;
  setPlaybackRate: (rate: number) => void;
  setAutoAdvance: (v: boolean) => void;
  setFollowVerse: (v: boolean) => void;
  clearError: () => void;
  retryError: (fallbackBook?: string, fallbackChapter?: number) => void;

  // Engine internal state updaters
  _setPlaybackState: (patch: Partial<Pick<
    AudioState,
    "activeRef" | "loadedStyle" | "playingVerse" | "playing" | "loading" | "error" | "failedAction" | "failedBook" | "currentTime" | "duration" | "cached"
  >>) => void;
  _reportEngineCrash: () => void;
}

let nextReqId = 1;

function persistPrefs(
  state: Pick<AudioState, "style" | "deliveryMode" | "playbackRate" | "autoAdvance" | "followVerse">,
) {
  const payload: AudioPreferences = {
    style: state.style,
    delivery_mode: state.deliveryMode,
    playback_rate: state.playbackRate,
    auto_advance: state.autoAdvance,
    follow_verse: state.followVerse,
  };
  api.setAudioPreferences(payload).catch((e) => console.error("[audio] failed to persist prefs", e));
}

export const useAudioStore = create<AudioState>((set, get) => ({
  playerOpen: false,
  style: "normal",
  deliveryMode: "stream",
  playbackRate: 1,
  autoAdvance: true,
  followVerse: true,

  activeRef: null,
  loadedStyle: null,
  playingVerse: null,
  playing: false,
  loading: false,
  error: null,
  failedAction: null,
  failedBook: null,
  engineRecoveryKey: 0,
  engineCrashed: false,
  currentTime: 0,
  duration: 0,
  cached: false,
  savingChapter: false,
  downloadingBook: null,

  playRequest: null,
  togglePlayNonce: 0,
  seekRequest: null,

  hydrateAudioPrefs: async () => {
    try {
      const prefs = await api.getAudioPreferences();
      set({
        style: prefs.style === "theatrical" ? "theatrical" : "normal",
        deliveryMode: prefs.delivery_mode === "download" ? "download" : "stream",
        playbackRate: prefs.playback_rate || 1,
        autoAdvance: prefs.auto_advance,
        followVerse: prefs.follow_verse,
      });
    } catch {
      // Running without Tauri backend (e.g. web preview) — keep defaults.
    }
  },

  openPlayer: () => set({ playerOpen: true }),

  closePlayer: () =>
    set({
      playerOpen: false,
      playing: false,
      loading: false,
      error: null,
      failedAction: null,
      failedBook: null,
      playRequest: null,
    }),

  playChapter: (book, chapter, verse = null) => {
    const { style, deliveryMode, engineCrashed, engineRecoveryKey } = get();
    set({
      playerOpen: true,
      error: null,
      failedAction: null,
      failedBook: null,
      ...(engineCrashed
        ? { engineCrashed: false, engineRecoveryKey: engineRecoveryKey + 1 }
        : {}),
      playRequest: {
        id: nextReqId++,
        book,
        chapter,
        verse,
        style,
        mode: deliveryMode,
        autoPlay: true,
      },
    });
  },

  togglePlayPause: (fallbackBook, fallbackChapter) => {
    const { activeRef, loadedStyle, style, error, duration, loading, playingVerse } = get();
    if (!loading && (error !== null || duration <= 0 || !activeRef || loadedStyle !== style)) {
      const targetBook = activeRef?.book ?? fallbackBook;
      const targetChapter = activeRef?.chapter ?? fallbackChapter;
      if (targetBook && targetChapter) {
        get().playChapter(targetBook, targetChapter, playingVerse ?? 1);
      }
      return;
    }
    set((s) => ({ playerOpen: true, togglePlayNonce: s.togglePlayNonce + 1 }));
  },

  seekToTime: (timeSec) => {
    set({ seekRequest: { id: nextReqId++, timeSec: Math.max(0, timeSec) } });
  },

  setStyle: (style) => {
    const prev = get();
    if (prev.style === style && prev.loadedStyle === style) return;
    set({ style, error: null, failedAction: null, failedBook: null });
    persistPrefs({ ...prev, style });

    if (prev.activeRef) {
      set({
        playRequest: {
          id: nextReqId++,
          book: prev.activeRef.book,
          chapter: prev.activeRef.chapter,
          verse: prev.playingVerse ?? 1,
          style,
          mode: prev.deliveryMode,
          autoPlay: prev.playing || prev.loading,
          preserveVersePosition: true,
        },
      });
    }
  },

  setDeliveryMode: (deliveryMode) => {
    const prev = get();
    if (prev.deliveryMode === deliveryMode) return;
    set({ deliveryMode, error: null, failedAction: null, failedBook: null });
    persistPrefs({ ...prev, deliveryMode });

    // If the user switches to Download mode while actively streaming a chapter,
    // immediately save the current chapter offline in the background.
    if (deliveryMode === "download" && prev.activeRef && !prev.cached) {
      void get().saveCurrentChapterOffline();
    }
  },

  saveCurrentChapterOffline: async () => {
    const { activeRef, loadedStyle, style, savingChapter } = get();
    if (!activeRef || savingChapter) return;
    const targetStyle = loadedStyle ?? style;
    const targetBook = activeRef.book;
    const targetChapter = activeRef.chapter;
    set({ savingChapter: true, error: null, failedAction: null, failedBook: null });
    try {
      await api.getKjvAudioChapter(targetStyle, targetBook, targetChapter, "download");
      const cur = get();
      if (
        cur.activeRef?.book === targetBook &&
        cur.activeRef?.chapter === targetChapter &&
        (cur.loadedStyle ?? cur.style) === targetStyle
      ) {
        set({ cached: true });
      }
    } catch (err) {
      console.warn("[audio] save chapter offline failed:", err);
      set({
        error:
          formatAudioError(err, { context: "save_chapter" }) ??
          "Couldn't save this chapter offline. Please try again.",
        failedAction: "save_chapter",
        failedBook: null,
      });
    } finally {
      set({ savingChapter: false });
    }
  },

  downloadBook: async (book) => {
    const { style, downloadingBook } = get();
    if (downloadingBook) return;
    set({
      downloadingBook: { book, style, completed: 0, total: 0 },
      error: null,
      failedAction: null,
      failedBook: null,
    });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<AudioBookDownloadProgress>("kjv-audio-download-progress", (e) => {
        const p = e.payload;
        if (p.book === book && p.style === style) {
          set({
            downloadingBook: {
              book: p.book,
              style: p.style,
              completed: p.completed,
              total: p.total,
            },
          });
        }
      });
      await api.downloadKjvAudioBook(style, book);
      const cur = get();
      if (
        cur.activeRef?.book.toLowerCase() === book.toLowerCase() &&
        (cur.loadedStyle ?? cur.style) === style
      ) {
        set({ cached: true });
      }
    } catch (err) {
      console.warn("[audio] download book failed:", err);
      set({
        error:
          formatAudioError(err, { context: "download_book" }) ??
          "Couldn't download this book's audio. Please try again.",
        failedAction: "download_book",
        failedBook: book,
      });
    } finally {
      unlisten?.();
      set({ downloadingBook: null });
    }
  },

  cyclePlaybackRate: () => {
    const curr = get().playbackRate;
    const idx = AUDIO_SPEED_OPTIONS.findIndex((r) => Math.abs(r - curr) < 0.01);
    const next = AUDIO_SPEED_OPTIONS[(idx + 1) % AUDIO_SPEED_OPTIONS.length];
    get().setPlaybackRate(next);
  },

  setPlaybackRate: (playbackRate) => {
    const state = get();
    set({ playbackRate });
    persistPrefs({ ...state, playbackRate });
  },

  setAutoAdvance: (autoAdvance) => {
    const state = get();
    set({ autoAdvance });
    persistPrefs({ ...state, autoAdvance });
  },

  setFollowVerse: (followVerse) => {
    const state = get();
    set({ followVerse });
    persistPrefs({ ...state, followVerse });
  },

  clearError: () => set({ error: null, failedAction: null, failedBook: null }),

  retryError: (fallbackBook, fallbackChapter) => {
    const { failedAction, failedBook, activeRef, playingVerse } = get();
    if (failedAction === "save_chapter") {
      set({ error: null, failedAction: null, failedBook: null });
      void get().saveCurrentChapterOffline();
      return;
    }
    if (failedAction === "download_book") {
      const book = failedBook ?? activeRef?.book ?? fallbackBook;
      if (book) {
        set({ error: null, failedAction: null, failedBook: null });
        void get().downloadBook(book);
        return;
      }
    }
    const book = activeRef?.book ?? fallbackBook;
    const chapter = activeRef?.chapter ?? fallbackChapter;
    if (book && chapter) {
      get().playChapter(book, chapter, playingVerse ?? 1);
    }
  },

  _setPlaybackState: (patch) => set(patch),

  _reportEngineCrash: () =>
    set({
      playing: false,
      loading: false,
      engineCrashed: true,
      error: formatAudioError(null, { context: "engine_crash" }),
      failedAction: "play",
      failedBook: null,
    }),
}));
