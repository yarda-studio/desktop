import { useCallback, useEffect, useMemo, useRef } from "react";
import { reportVerseParts, verseKey } from "../features/plan/verseParts";
import { registerScriptureStepper } from "../features/remote/registry";
import { useWebOutput } from "../features/remote/webOutput";
import { useLiveSlideState } from "../features/slides/useSlideOutput";
import { useLiveSongState } from "../features/songs/useSongOutput";
import { useStageStore } from "../features/stage/stageStore";
import { buildLivePayload, samePayload } from "../lib/livePayload";
import { emitPresentation, lastPresentation, type PresentState } from "../lib/presentation";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/app";
import { useOutputStore } from "../store/outputStore";
import { selectEffectiveSongTheme } from "../store/slices/presentationThemeSlice";
import { useChapterData } from "./useChapterData";
import { usePresentationStage } from "./usePresentationStage";
import { useVerseSplitter } from "./useVerseSplitter";

/**
 * The only sender to the output in the presentation workspace. Mounted once,
 * whichever tab is open, and sends whatever `liveSource` says is live, so
 * switching tabs cannot change the screen and black, standby, hidden text and
 * logo always apply.
 */
export function useLiveOutput() {
  const source = useAppStore((s) => s.liveSource);
  const presentationActive = useAppStore((s) => s.presentationActive);
  const opening = useOutputStore((s) => s.opening);
  const stageActive = useStageStore((s) => s.active);
  const webOutputEnabled = useWebOutput((s) => s.status.enabled);
  // Sending starts while the window is opening, so it never comes up on what was live last time.
  const outputActive = presentationActive || opening || stageActive || webOutputEnabled;

  const scripture = useLiveScriptureState();
  const song = useLiveSongState();
  const slide = useLiveSlideState();

  const displayPrefs = useAppStore((s) => s.displayPrefs);
  const theme = useAppStore((s) => s.activePresentationTheme);
  const songTheme = useAppStore(selectEffectiveSongTheme);
  const black = useAppStore((s) => s.liveBlack);
  const emergency = useAppStore((s) => s.liveEmergency);
  const hideText = useAppStore((s) => s.liveTextHidden);
  const logoOn = useAppStore((s) => s.liveLogo);
  const logoImage = useAppStore((s) => s.logoImage);

  const payload = buildLivePayload({
    source, scripture, song, slide,
    last: lastPresentation(),
    look: { displayPrefs, theme, songTheme },
    covers: { black, emergency, hideText, logo: logoOn ? { image: logoImage } : null },
  });

  // The states are rebuilt on every render, so this checks each one and sends only real changes.
  const sent = useRef<PresentState | null>(null);
  useEffect(() => {
    if (!outputActive || !payload) { sent.current = null; return; }
    if (sent.current && samePayload(sent.current, payload)) return;
    sent.current = payload;
    emitPresentation(payload)
      .then(() => { if (sent.current === payload) useOutputStore.getState().setRelayFailed(false); })
      .catch((e) => {
        console.error("[output] could not update the output", e);
        if (sent.current === payload) useOutputStore.getState().setRelayFailed(true);
      });
  });
}

/** The live verse as an output state. Also reports its parts to the plan and steps it for the phone remote. */
function useLiveScriptureState(): PresentState | null {
  const {
    currentRef, primaryModule, parallelModule, parallelMode, displayPrefs, readingFontSize, activePresentationTheme,
    selectedStrongs, strongsGroup, strongsSource, strongsLive, strongsPage, strongsDoc, versePart, presentationActive,
  } = useAppStore();
  const stage = usePresentationStage(presentationActive);
  const split = useVerseSplitter(stage);
  const { chapter } = useChapterData(primaryModule, currentRef.book, currentRef.chapter, false, null);
  const loaded = chapter?.book === currentRef.book && chapter.chapter === currentRef.chapter ? chapter : null;

  const text = loaded?.verses.find((v) => v.verse === currentRef.verse)?.spans.map((s) => s.text).join("") ?? "";
  const parts = useMemo(() => (displayPrefs.splitLongVerses ? split(text) : [text]), [displayPrefs.splitLongVerses, split, text]);

  // The plan steps through the parts too. Only once this verse's own chapter is here: before that the count is the last verse's.
  useEffect(() => {
    if (loaded) reportVerseParts(verseKey(currentRef), parts.length);
  }, [currentRef, parts.length, loaded]);

  // Through the split parts first, then to the neighbouring verse, crossing into the next chapter at either end.
  const step = useCallback(async (delta: 1 | -1) => {
    const app = useAppStore.getState();
    const ref = app.currentRef;
    const go = (to: typeof ref) => {
      app.takeLive("scripture");
      app.pushLiveHistory(ref);
      app.setCurrentRef(to);
      app.setVersePart(0);
    };
    if (!loaded || !primaryModule) return;
    if (parts[app.versePart + delta] !== undefined) {
      app.takeLive("scripture");
      app.setVersePart(app.versePart + delta);
      return;
    }
    const at = loaded.verses.findIndex((v) => v.verse === ref.verse);
    const target = at >= 0 ? loaded.verses[at + delta] : undefined;
    if (target) return go({ ...ref, verse: target.verse });
    const chapterNum = ref.chapter + delta;
    if (chapterNum < 1) return;
    try {
      const next = await api.getChapter(primaryModule, ref.book, chapterNum);
      // Something else went live while that loaded: leave it alone.
      if (next.verses.length === 0 || useAppStore.getState().currentRef !== ref) return;
      go({ book: ref.book, chapter: chapterNum, verse: next.verses[delta > 0 ? 0 : next.verses.length - 1].verse });
    } catch {
      // Past the start or end of the book: nothing to step into.
    }
  }, [loaded, parts, primaryModule]);
  useEffect(() => registerScriptureStepper(step), [step]);

  if (!primaryModule) return null;
  return {
    book: currentRef.book,
    chapter: currentRef.chapter,
    verse: currentRef.verse,
    primaryModule,
    parallelModule,
    parallelMode,
    selectedStrongs: strongsLive ? selectedStrongs : null,
    strongsGroup: strongsLive ? strongsGroup : null,
    strongsSource: strongsLive ? strongsSource : null,
    strongsPage: strongsLive ? strongsPage : undefined,
    strongsDoc: strongsLive ? strongsDoc : null,
    displayPrefs,
    readingFontSize,
    presentationTheme: activePresentationTheme,
    versePart: displayPrefs.splitLongVerses ? versePart : undefined,
    // The output shows exactly these parts, so it can never split a verse differently from the console.
    verseParts: displayPrefs.splitLongVerses && loaded ? parts : undefined,
  };
}
