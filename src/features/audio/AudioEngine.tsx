import { useCallback, useEffect, useRef } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import ErrorBoundary from "../../components/ErrorBoundary";
import { api, type ChapterText } from "../../lib/tauri";
import { useAppStore } from "../../store/app";
import { formatAudioError } from "./audioErrors";
import { useAudioStore, type AudioStyle } from "./audioStore";
import {
  adjacentChapter,
  alignVerseTimingsFromEnvelope,
  estimateVerseTimings,
  verseAtTime,
  verseFractionAtTime,
  verseProgressSeekTime,
  verseSeekTime,
  type PlainVerseInput,
  type VerseTiming,
} from "./verseTimings";

function chapterToPlainVerses(chapter: ChapterText): PlainVerseInput[] {
  return chapter.verses.map((v) => ({
    verse: v.verse,
    text: v.spans
      .filter((s) => !s.is_footnote && !s.is_title)
      .map((s) => s.text)
      .join(""),
  }));
}

async function loadChapterPlainVerses(book: string, chapter: number): Promise<PlainVerseInput[]> {
  const { primaryModule } = useAppStore.getState();
  const candidates = primaryModule && primaryModule.toUpperCase().startsWith("KJV")
    ? [primaryModule]
    : ["KJV", ...(primaryModule ? [primaryModule] : [])];

  for (const modId of candidates) {
    try {
      const ch = await api.getChapter(modId, book, chapter);
      if (ch.verses.length > 0) return chapterToPlainVerses(ch);
    } catch {
      // Try next candidate
    }
  }
  return [];
}

/**
 * Headless `<audio>` controller mounted once in `App.tsx` so KJV playback
 * continues uninterrupted across view switches and fullscreen transitions.
 */
function AudioEngineInner() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const loadSeqRef = useRef(0);
  const timingsRef = useRef<VerseTiming[]>([]);
  const alignedCacheRef = useRef<Map<string, { timings: VerseTiming[]; exact: boolean }>>(new Map());
  // The recording being loaded, so timings can be redone if playback moves to another one.
  const timingTargetRef = useRef<{
    style: AudioStyle;
    book: string;
    chapter: number;
    verses: Promise<PlainVerseInput[]>;
    key: string;
  } | null>(null);
  const versesRef = useRef<PlainVerseInput[]>([]);
  const activeStyleRef = useRef<AudioStyle>("normal");
  const metadataLoadedRef = useRef(false);
  const isCachedRef = useRef(false);
  const activeAttemptUrlRef = useRef<string | null>(null);
  const pendingSeekRef = useRef<{
    verse: number | null;
    verseFraction?: number;
    autoPlay: boolean;
    initialSeekAtMs?: number;
    initialSeekSec?: number;
  } | null>(null);
  const refineTargetRef = useRef<{
    verse: number;
    verseFraction: number;
    requestedAtMs: number;
    initialSeekSec: number;
  } | null>(null);
  const streamUrlsRef = useRef<string[]>([]);
  const streamUrlIndexRef = useRef(0);
  const lastToggleNonceRef = useRef(0);
  const lastSeekIdRef = useRef(0);
  const lastStoreTickMsRef = useRef(0);

  const playerOpen = useAudioStore((s) => s.playerOpen);
  const playing = useAudioStore((s) => s.playing);
  const playbackRate = useAudioStore((s) => s.playbackRate);
  const playRequest = useAudioStore((s) => s.playRequest);
  const togglePlayNonce = useAudioStore((s) => s.togglePlayNonce);
  const seekRequest = useAudioStore((s) => s.seekRequest);
  const _setPlaybackState = useAudioStore((s) => s._setPlaybackState);

  const syncTimeAndVerse = useCallback(
    (forceStoreUpdate = false) => {
      try {
        const audio = audioRef.current;
        if (!audio) return;
        const currentTime = audio.currentTime;
        const timings = timingsRef.current;
        const nextVerse = verseAtTime(timings, currentTime);
        const prevState = useAudioStore.getState();

        const verseChanged = nextVerse !== null && nextVerse !== prevState.playingVerse;
        const now = performance.now();
        if (!forceStoreUpdate && !verseChanged && now - lastStoreTickMsRef.current < 32) {
          return;
        }
        lastStoreTickMsRef.current = now;

        const patch: { currentTime: number; playingVerse?: number | null } = { currentTime };
        if (verseChanged) {
          patch.playingVerse = nextVerse;

          if (prevState.followVerse && !audio.paused && prevState.activeRef) {
            const app = useAppStore.getState();
            if (
              app.view === "reading" &&
              app.currentRef.book.toLowerCase() === prevState.activeRef.book.toLowerCase() &&
              app.currentRef.chapter === prevState.activeRef.chapter &&
              app.currentRef.verse !== nextVerse
            ) {
              app.setCurrentRef({
                book: prevState.activeRef.book,
                chapter: prevState.activeRef.chapter,
                verse: nextVerse,
              });
            }
          }
        }
        _setPlaybackState(patch);
      } catch (err) {
        console.warn("[audio] failed to sync playback position:", err);
      }
    },
    [_setPlaybackState],
  );

  const applyAlignedTimings = useCallback(
    (key: string, timings: VerseTiming[], exact: boolean) => {
      if (timings.length === 0) return;
      // The quick pause-based result never replaces the exact one.
      if (!exact && alignedCacheRef.current.get(key)?.exact) return;
      // Kept even if the user has moved on, so coming back is exact at once.
      alignedCacheRef.current.set(key, { timings, exact });
      if (key !== timingTargetRef.current?.key || !metadataLoadedRef.current) return;

      timingsRef.current = timings;
      const el = audioRef.current;
      if (!el) return;

      // If metadata fired before alignment finished and we had jumped to an
      // estimated verse/style-swap target moments ago, snap once to the exact spot.
      const refine = refineTargetRef.current;
      refineTargetRef.current = null;
      if (refine && performance.now() - refine.requestedAtMs < 8000) {
        const refinedSec = verseProgressSeekTime(timings, refine.verse, refine.verseFraction);
        if (Math.abs(refinedSec - refine.initialSeekSec) > 1.0 && refinedSec < el.duration) {
          el.currentTime = refinedSec;
        }
      }
      syncTimeAndVerse(true);
    },
    [syncTimeAndVerse],
  );

  /**
   * Gets verse timings for the recording at `source` in the chapter's list of
   * URLs: a quick pause-based pass first, then exact word-matched timings.
   */
  const requestTimings = useCallback(
    (source: number) => {
      const target = timingTargetRef.current;
      if (!target) return;
      const { style, book, chapter, verses } = target;
      const key = `${style}:${book.toLowerCase()}:${chapter}:${source}`;
      target.key = key;
      const known = alignedCacheRef.current.get(key);
      if (known?.exact) return;

      const exact = verses
        .then((v) => (v.length > 0 ? api.getKjvAudioVerseTimings(style, book, chapter, v, source) : null))
        .then((found) => {
          if (found) applyAlignedTimings(key, found.timings, true);
          return found !== null;
        })
        .catch((err) => {
          console.warn("[audio] exact verse timings unavailable:", err);
          return false;
        });

      if (known) return;
      // Built-in and saved timings arrive at once; only then is the quick pass,
      // which downloads the whole chapter, not worth starting.
      const stillWaiting = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 400));
      const envelope = async () => api.getKjvAudioEnvelope(style, book, chapter, source).catch((err) => {
        console.warn("[audio] envelope alignment unavailable, retrying once:", err);
        return api.getKjvAudioEnvelope(style, book, chapter, source);
      });
      void Promise.race([exact, stillWaiting])
        .then(async (haveExact) => {
          if (haveExact) return;
          const [v, env] = await Promise.all([verses, envelope()]);
          applyAlignedTimings(key, alignVerseTimingsFromEnvelope(v, env, style), false);
        })
        .catch((err) => console.warn("[audio] envelope alignment fallback:", err));
    },
    [applyAlignedTimings],
  );

  const handlePlaybackFailure = useCallback(
    (err: unknown, seq: number, attemptUrl: string | null) => {
      if (seq !== loadSeqRef.current) return;
      if (!useAudioStore.getState().playerOpen) return;
      if (attemptUrl !== null && attemptUrl !== activeAttemptUrlRef.current) return;

      const el = audioRef.current;
      const mediaErrorCode = el?.error?.code ?? null;
      const friendly = formatAudioError(err ?? el?.error, {
        context: "playback",
        isCached: isCachedRef.current,
        mediaErrorCode,
      });

      if (friendly === null) {
        return;
      }

      const isNotAllowed =
        err !== null &&
        typeof err === "object" &&
        "name" in err &&
        (err as { name?: unknown }).name === "NotAllowedError";

      if (!isNotAllowed) {
        const nextIdx = streamUrlIndexRef.current + 1;
        if (nextIdx < streamUrlsRef.current.length && el) {
          const nextUrl = streamUrlsRef.current[nextIdx];
          streamUrlIndexRef.current = nextIdx;
          activeAttemptUrlRef.current = nextUrl;
          // A different recording, read at a different pace.
          metadataLoadedRef.current = false;
          timingsRef.current = [];
          requestTimings(nextIdx);
          el.src = nextUrl;
          el.playbackRate = useAudioStore.getState().playbackRate;
          el.load();
          el.play().catch((nextErr) => {
            handlePlaybackFailure(nextErr, seq, nextUrl);
          });
          return;
        }
      }

      console.warn("[audio] playback failure:", err ?? el?.error);
      _setPlaybackState({
        loading: false,
        playing: false,
        error: friendly,
        failedAction: "play",
        failedBook: null,
      });
    },
    [_setPlaybackState, requestTimings],
  );

  // Hydrate persisted audio style / delivery mode / speed / toggles once at startup
  useEffect(() => {
    void useAudioStore.getState().hydrateAudioPrefs();
  }, []);

  // Keep HTMLAudioElement playbackRate synced
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Stop playback and invalidate any in-flight loads when the user closes the audio bar
  useEffect(() => {
    if (!playerOpen) {
      loadSeqRef.current++;
      pendingSeekRef.current = null;
      activeAttemptUrlRef.current = null;
      if (audioRef.current) {
        audioRef.current.pause();
      }
    }
  }, [playerOpen]);

  // High-frequency rAF loop while playing so verse transitions & scrubber stay
  // tightly aligned (<16ms) instead of waiting on HTMLAudioElement's 250ms tick.
  useEffect(() => {
    if (!playing || !playerOpen) return;
    let raf = 0;
    const tick = () => {
      syncTimeAndVerse(false);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, playerOpen, syncTimeAndVerse]);

  // Handle playChapter / verse-seek / style hot-swap requests
  useEffect(() => {
    if (!playRequest) return;
    const audio = audioRef.current;
    if (!audio) return;

    const { activeRef, loadedStyle } = useAudioStore.getState();
    const isSameLoadedChapter =
      activeRef !== null &&
      activeRef.book.toLowerCase() === playRequest.book.toLowerCase() &&
      activeRef.chapter === playRequest.chapter &&
      loadedStyle === playRequest.style &&
      audio.src.length > 0 &&
      !audio.error &&
      Number.isFinite(audio.duration) &&
      audio.duration > 0;

    if (isSameLoadedChapter && !playRequest.preserveVersePosition) {
      if (playRequest.verse !== null) {
        const targetTime = verseSeekTime(timingsRef.current, playRequest.verse);
        audio.currentTime = targetTime;
        _setPlaybackState({
          currentTime: targetTime,
          playingVerse: playRequest.verse,
          error: null,
          failedAction: null,
          failedBook: null,
        });
      }
      if (playRequest.autoPlay) {
        const seq = loadSeqRef.current;
        const attemptUrl = activeAttemptUrlRef.current;
        audio.playbackRate = useAudioStore.getState().playbackRate;
        audio.play().catch((err) => {
          handlePlaybackFailure(err, seq, attemptUrl);
        });
      }
      return;
    }

    // Preserve intra-verse progress when hot-swapping Normal <-> Theatrical
    let preserveVerse: number | null = playRequest.verse;
    let preserveFraction: number | undefined;
    if (playRequest.preserveVersePosition && timingsRef.current.length > 0) {
      const vf = verseFractionAtTime(timingsRef.current, audio.currentTime);
      if (vf) {
        preserveVerse = vf.verse;
        preserveFraction = vf.fraction;
      }
    }

    const seq = ++loadSeqRef.current;
    activeStyleRef.current = playRequest.style;
    metadataLoadedRef.current = false;
    isCachedRef.current = false;
    activeAttemptUrlRef.current = null;
    pendingSeekRef.current = {
      verse: preserveVerse,
      verseFraction: preserveFraction,
      autoPlay: playRequest.autoPlay,
    };
    refineTargetRef.current = null;
    timingsRef.current = [];
    streamUrlsRef.current = [];
    streamUrlIndexRef.current = 0;

    _setPlaybackState({
      activeRef: { book: playRequest.book, chapter: playRequest.chapter },
      loading: true,
      error: null,
      failedAction: null,
      failedBook: null,
      playing: false,
      currentTime: 0,
      duration: 0,
      playingVerse: preserveVerse ?? 1,
    });

    const plainVersesPromise = loadChapterPlainVerses(playRequest.book, playRequest.chapter);
    timingTargetRef.current = {
      style: playRequest.style,
      book: playRequest.book,
      chapter: playRequest.chapter,
      verses: plainVersesPromise,
      key: "",
    };
    requestTimings(0);

    Promise.all([
      api.getKjvAudioChapter(
        playRequest.style,
        playRequest.book,
        playRequest.chapter,
        playRequest.mode,
      ),
      plainVersesPromise,
    ])
      .then(([res, plainVerses]) => {
        if (seq !== loadSeqRef.current) return;
        const el = audioRef.current;
        if (!el) return;

        try {
          versesRef.current = plainVerses;

          let srcUrl: string | null = null;
          if (res.file_path) {
            srcUrl = convertFileSrc(res.file_path);
            isCachedRef.current = true;
          } else if (res.stream_urls.length > 0) {
            streamUrlsRef.current = res.stream_urls;
            streamUrlIndexRef.current = 0;
            srcUrl = res.stream_urls[0];
            isCachedRef.current = false;
          }

          if (!srcUrl) {
            _setPlaybackState({
              loading: false,
              playing: false,
              error: formatAudioError(null, { context: "no_source" }),
              failedAction: "play",
              failedBook: null,
            });
            return;
          }

          _setPlaybackState({
            activeRef: { book: res.book, chapter: res.chapter },
            loadedStyle: res.style,
            cached: res.cached,
            loading: true,
          });

          activeAttemptUrlRef.current = srcUrl;
          el.src = srcUrl;
          el.playbackRate = useAudioStore.getState().playbackRate;
          el.load();
          const needsSeekBeforePlay =
            (preserveVerse !== null && preserveVerse > 1) ||
            (preserveFraction !== undefined && preserveFraction > 0);
          if (playRequest.autoPlay && !res.file_path && !needsSeekBeforePlay) {
            // Kick off stream buffering immediately while metadata arrives.
            const attemptUrl = srcUrl;
            el.play().catch((err) => {
              handlePlaybackFailure(err, seq, attemptUrl);
            });
          }
        } catch (err) {
          console.warn("[audio] failed to initialize chapter source:", err);
          _setPlaybackState({
            loading: false,
            playing: false,
            error:
              formatAudioError(err, { context: "playback" }) ??
              "Unable to play this chapter right now. Please try again.",
            failedAction: "play",
            failedBook: null,
          });
        }
      })
      .catch((err) => {
        if (seq !== loadSeqRef.current || !useAudioStore.getState().playerOpen) return;
        console.warn("[audio] chapter load failed:", err);
        _setPlaybackState({
          loading: false,
          playing: false,
          error:
            formatAudioError(err, { context: "playback" }) ??
            "Unable to play this chapter right now. Please try again.",
          failedAction: "play",
          failedBook: null,
        });
      });
  }, [playRequest, _setPlaybackState, requestTimings, handlePlaybackFailure]);

  // Handle Play/Pause toggle button
  useEffect(() => {
    if (togglePlayNonce === lastToggleNonceRef.current) return;
    lastToggleNonceRef.current = togglePlayNonce;
    const audio = audioRef.current;
    if (!audio || !audio.src || audio.error) {
      useAudioStore.getState().retryError();
      return;
    }

    if (audio.paused) {
      const seq = loadSeqRef.current;
      const attemptUrl = activeAttemptUrlRef.current;
      audio.playbackRate = useAudioStore.getState().playbackRate;
      audio.play().catch((err) => {
        handlePlaybackFailure(err, seq, attemptUrl);
      });
    } else {
      audio.pause();
    }
  }, [togglePlayNonce, handlePlaybackFailure]);

  // Handle scrubber seek
  useEffect(() => {
    if (!seekRequest || seekRequest.id === lastSeekIdRef.current) return;
    lastSeekIdRef.current = seekRequest.id;
    refineTargetRef.current = null;
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;

    const clamped = Math.min(audio.duration, Math.max(0, seekRequest.timeSec));
    audio.currentTime = clamped;
    const verse = verseAtTime(timingsRef.current, clamped);
    _setPlaybackState({ currentTime: clamped, playingVerse: verse });
    if (verse !== null) {
      const state = useAudioStore.getState();
      if (state.followVerse && state.activeRef) {
        const app = useAppStore.getState();
        if (
          app.view === "reading" &&
          app.currentRef.book.toLowerCase() === state.activeRef.book.toLowerCase() &&
          app.currentRef.chapter === state.activeRef.chapter &&
          app.currentRef.verse !== verse
        ) {
          app.setCurrentRef({
            book: state.activeRef.book,
            chapter: state.activeRef.chapter,
            verse,
          });
        }
      }
    }
  }, [seekRequest, _setPlaybackState]);

  function handleLoadedMetadata() {
    try {
      const audio = audioRef.current;
      if (!audio) return;
      metadataLoadedRef.current = true;
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      const style = activeStyleRef.current;
      const key = timingTargetRef.current?.key;
      let timings = key ? alignedCacheRef.current.get(key)?.timings : undefined;
      const isAligned = Boolean(timings && timings.length > 0);
      if (!timings || timings.length === 0) {
        timings = estimateVerseTimings(versesRef.current, duration, undefined, style);
      }
      timingsRef.current = timings;

      const pending = pendingSeekRef.current;
      pendingSeekRef.current = null;

      let startSec = 0;
      if (pending && pending.verse !== null) {
        if (pending.verseFraction !== undefined) {
          startSec = verseProgressSeekTime(timings, pending.verse, pending.verseFraction);
        } else {
          startSec = verseSeekTime(timings, pending.verse);
        }
        if (!isAligned && (pending.verse > 1 || (pending.verseFraction ?? 0) > 0)) {
          refineTargetRef.current = {
            verse: pending.verse,
            verseFraction: pending.verseFraction ?? 0,
            requestedAtMs: performance.now(),
            initialSeekSec: startSec,
          };
        }
      }

      if (startSec > 0 && duration > 0) {
        audio.currentTime = Math.min(duration - 0.1, startSec);
      }

      const startVerse = verseAtTime(timings, startSec) ?? pending?.verse ?? 1;
      _setPlaybackState({
        loading: false,
        duration,
        currentTime: startSec,
        playingVerse: startVerse,
      });

      if (pending?.autoPlay) {
        const seq = loadSeqRef.current;
        const attemptUrl = activeAttemptUrlRef.current;
        audio.playbackRate = useAudioStore.getState().playbackRate;
        audio.play().catch((err) => {
          handlePlaybackFailure(err, seq, attemptUrl);
        });
      }
    } catch (err) {
      console.warn("[audio] failed to process chapter metadata:", err);
      _setPlaybackState({
        loading: false,
        playing: false,
        error:
          formatAudioError(err, { context: "playback", isCached: isCachedRef.current }) ??
          "Unable to play this chapter right now. Please try again.",
        failedAction: "play",
        failedBook: null,
      });
    }
  }

  function handleTimeUpdate() {
    syncTimeAndVerse(true);
  }

  function handleEnded() {
    try {
      const state = useAudioStore.getState();
      if (state.autoAdvance && state.activeRef) {
        const next = adjacentChapter(state.activeRef.book, state.activeRef.chapter, 1);
        if (next) {
          const app = useAppStore.getState();
          if (
            app.view === "reading" &&
            app.currentRef.book.toLowerCase() === state.activeRef.book.toLowerCase() &&
            app.currentRef.chapter === state.activeRef.chapter
          ) {
            app.setCurrentRef({ book: next.book, chapter: next.chapter, verse: 1 });
          }
          state.playChapter(next.book, next.chapter, 1);
          return;
        }
      }
      _setPlaybackState({ playing: false, currentTime: state.duration });
    } catch (err) {
      console.warn("[audio] failed to advance after chapter end:", err);
      _setPlaybackState({ playing: false });
    }
  }

  function handleError() {
    const el = audioRef.current;
    if (!el || !el.getAttribute("src")) return;
    handlePlaybackFailure(el.error, loadSeqRef.current, activeAttemptUrlRef.current);
  }

  return (
    <audio
      ref={audioRef}
      preload="auto"
      onLoadedMetadata={handleLoadedMetadata}
      onTimeUpdate={handleTimeUpdate}
      onPlay={() => _setPlaybackState({ playing: true, loading: false, error: null, failedAction: null, failedBook: null })}
      onPause={() => _setPlaybackState({ playing: false })}
      onEnded={handleEnded}
      onError={handleError}
    />
  );
}

/**
 * Headless `<audio>` controller mounted once in `App.tsx`, wrapped in an
 * ErrorBoundary so an unexpected runtime failure never crashes the app shell.
 */
export default function AudioEngine() {
  const engineRecoveryKey = useAudioStore((s) => s.engineRecoveryKey);
  const reportCrash = useAudioStore((s) => s._reportEngineCrash);

  return (
    <ErrorBoundary key={engineRecoveryKey} fallback={null} onError={() => reportCrash()}>
      <AudioEngineInner />
    </ErrorBoundary>
  );
}
