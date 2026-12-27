import { forPlatform, IS_MAC, MAC_WINDOW_BUTTONS_WIDTH } from "../lib/platform";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../store/app";
import { api, type InstalledModule, type MonitorInfo, type PresentationTheme, type VerseText } from "../lib/tauri";
import BookNavigator from "../components/BookNavigator";
import StrongsSheet from "../components/StrongsSheet";
import { openStrongs } from "../features/strongs/openStrongs";
import CrossRefSheet from "../components/CrossRefSheet";
import CompareSheet from "../components/CompareSheet";
import CommentarySheet from "../components/CommentarySheet";
import NotesSheet from "../components/NotesSheet";
import FullscreenSearchPalette from "../components/FullscreenSearchPalette";
import ScriptureNav from "../components/ScriptureNav";
import ServiceOrderPanel from "../components/ServiceOrderPanel";
import VerseSplitPanel from "../components/VerseSplitPanel";
import ErrorBoundary from "../components/ErrorBoundary";
import { PrimaryPane, ParallelPane, FONT_FAMILY_CSS } from "../components/VersePanes";
import { useReadingShortcuts } from "../hooks/useReadingShortcuts";
import { useScrollSync } from "../hooks/useScrollSync";
import { useChapterData } from "../hooks/useChapterData";
import { usePresentationSync } from "../hooks/usePresentationSync";
import { usePresentationCloseSync } from "../hooks/usePresentationCloseSync";
import { useReadingPositionPersistence } from "../hooks/useReadingPositionPersistence";
import { measureVersePartsDOM } from "../lib/verseSplit";
import { liveDisplayPrefs, liveFontSize, liveSafeMargin, relativeReferenceReservedHeight } from "../lib/liveText";
import { usePresentationStage } from "../hooks/usePresentationStage";
import { AudioPlayerBar, useAudioStore } from "../features/audio";
import { useTeamShareStore } from "../features/teamShare";

export default function ReadingView() {
  const {
    currentRef, setCurrentRef, primaryModule, parallelModule, parallelMode,
    setParallelMode, setParallelModule,
    showStrongs, showCrossRefs, showRedLetter, showCommentary, showNotes,
    strongsGroup, strongsSource, isFullscreen, setIsFullscreen,
    currentSearchResults, searchResultIndex, setSearchResultIndex, setCurrentRef: navTo,
    setView, readingFontSize, setReadingFontSize, setLastHistoryRef,
    displayPrefs, setDisplayPrefs, addToServiceOrder,
    presentationActive, setPresentationActive, selectedStrongs,
    activePresentationTheme, presentationThemes, serviceOrder,
    serviceOrderOpen, setServiceOrderOpen,
    liveBlack, liveEmergency, workspace,
    versePart, setVersePart,
  } = useAppStore();
  const presenting = workspace === "presentation";
  const splitActive = presenting && displayPrefs.splitLongVerses;

  // Reset to part "a" whenever the verse reference changes
  useEffect(() => { setVersePart(0); }, [currentRef.book, currentRef.chapter, currentRef.verse]);

  type VerseRefLocal = { book: string; chapter: number; verse: number };
  const [crossRefVerse, setCrossRefVerse] = useState<VerseRefLocal | null>(null);
  const [compareVerse, setCompareVerse] = useState<VerseRefLocal | null>(null);
  const [commentaryVerse, setCommentaryVerse] = useState<VerseRefLocal | null>(null);
  const [notesVerse, setNotesVerse] = useState<VerseRefLocal | null>(null);
  const [bookNavOpen, setBookNavOpen] = useState(false);
  const [fsSearchOpen, setFsSearchOpen] = useState(false);
  const fsSearchOpenRef = useRef(false);
  fsSearchOpenRef.current = fsSearchOpen;
  const fsScriptureRef = useRef<HTMLInputElement>(null);
  const [bibleModules, setBibleModules] = useState<InstalledModule[]>([]);
  const [showFsParallelPicker, setShowFsParallelPicker] = useState(false);
  const fsParallelPickerRef = useRef<HTMLDivElement>(null);
  const [syncScroll, setSyncScroll] = useState(false);
  const primaryScrollRef = useRef<HTMLDivElement>(null);
  const parallelScrollRef = useRef<HTMLDivElement>(null);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [showMonitorPicker, setShowMonitorPicker] = useState(false);
  const monitorPickerRef = useRef<HTMLDivElement>(null);
  // The output window's real CSS-pixel size (or the primary monitor's logical
  // size while it's closed) — what verse splits must be measured against.
  const stage = usePresentationStage(presentationActive);

  const openCrossRef = useCallback((verse: number) => {
    setCrossRefVerse({ book: currentRef.book, chapter: currentRef.chapter, verse });
  }, [currentRef.book, currentRef.chapter]);

  const openCompare = useCallback((verse: number) => {
    setCompareVerse({ book: currentRef.book, chapter: currentRef.chapter, verse });
  }, [currentRef.book, currentRef.chapter]);

  const openCommentary = useCallback((verse: number) => {
    setCommentaryVerse({ book: currentRef.book, chapter: currentRef.chapter, verse });
  }, [currentRef.book, currentRef.chapter]);

  const openNotes = useCallback((verse: number) => {
    setNotesVerse({ book: currentRef.book, chapter: currentRef.chapter, verse });
  }, [currentRef.book, currentRef.chapter]);

  useEffect(() => {
    api.listInstalledModules()
      .then((mods) => setBibleModules(mods.filter((m) => m.category === "Bible")))
      .catch(() => {});
  }, []);

  useEffect(() => {
    api.listMonitors().then(setMonitors).catch(() => {});
  }, []);

  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (fsParallelPickerRef.current && !fsParallelPickerRef.current.contains(e.target as Node)) {
        setShowFsParallelPicker(false);
      }
      if (monitorPickerRef.current && !monitorPickerRef.current.contains(e.target as Node)) {
        setShowMonitorPicker(false);
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);

  const { chapter, parallelChapter, loading, error } = useChapterData(
    primaryModule, currentRef.book, currentRef.chapter, parallelMode, parallelModule,
  );

  useScrollSync(syncScroll, primaryScrollRef, parallelScrollRef, parallelChapter);

  useReadingPositionPersistence(primaryModule, currentRef);

  // A queued service item may point at another saved theme and then layer only
  // the properties that need a one-off adjustment. Normal Bible navigation
  // remains on the active global theme.
  const effectivePresentationTheme = useMemo(() => {
    const item = serviceOrder.find((candidate) => candidate.book === currentRef.book
      && candidate.chapter === currentRef.chapter && candidate.verse === currentRef.verse
      && candidate.module === primaryModule);
    const override = item?.presentation_override;
    if (!override) return activePresentationTheme;
    const base = override.theme_id
      ? presentationThemes.find((theme) => theme.id === override.theme_id) ?? activePresentationTheme
      : activePresentationTheme;
    if (!base) return null;
    const { theme_id: _themeId, ...properties } = override;
    return { ...base, ...properties } as PresentationTheme;
  }, [activePresentationTheme, currentRef.book, currentRef.chapter, currentRef.verse, presentationThemes, primaryModule, serviceOrder]);

  // Compute split parts for the active verse by measuring text against the
  // actual presentation box dimensions — same approach as PresentationView.tsx
  // so the operator console always agrees with the output screen.
  const activeVerseParts = useMemo(() => {
    if (!splitActive || !chapter) return [];
    const v = chapter.verses.find((vv) => vv.verse === currentRef.verse);
    if (!v) return [];
    const text = v.spans.map((s) => s.text).join("").trim();

    const ctx = displayPrefs.presentationContext ?? 1;
    const theme = effectivePresentationTheme;
    const hPadPct = liveSafeMargin(theme);
    const live = liveDisplayPrefs(displayPrefs, theme);

    const screenW = stage.w;
    const screenH = stage.h;

    let boxW: number;
    let boxH: number;
    if (ctx === 1 && theme) {
      boxW = (theme.verse_box_width / 100) * screenW * (theme.verse_box_fill ? 0.976 : 1);
      const rawH = (theme.verse_box_height / 100) * screenH;
      boxH = rawH - relativeReferenceReservedHeight(theme, rawH);
    } else if (ctx === 2 || ctx === 3) {
      boxW = ((100 - 2 * hPadPct) / 100) * screenW;
      boxH = screenH * (ctx === 3 ? 0.5 : 0.6);
    } else { // ctx 4
      boxW = ((100 - 2 * hPadPct - 6) / 100) * screenW;
      boxH = screenH * 0.75;
    }

    // Font style must mirror PresentationView's makeTextStyle exactly.
    const fontFamily = FONT_FAMILY_CSS[live.fontFamily] ?? FONT_FAMILY_CSS.system;
    return measureVersePartsDOM(text, boxW, boxH, {
      fontFamily,
      fontSizePx: liveFontSize(theme) * (theme?.font_scale ?? 1),
      lineHeight: 1 + live.lineSpacing,
      fontWeight: theme?.text_font_weight ?? 600,
      textAlign: live.textAlign,
    });
  }, [
    displayPrefs, splitActive, chapter, currentRef.verse, effectivePresentationTheme, stage.w, stage.h,
  ]);

  // black/emergency are set from the Live Show console, but broadcast from
  // wherever presentationActive happens to be true — otherwise switching
  // back to this view while either is engaged would silently clear it on
  // this effect's next fire, since it wouldn't know to keep sending it.
  usePresentationSync({
    presentationActive, primaryModule, currentRef, parallelModule,
    parallelMode, selectedStrongs, strongsGroup, strongsSource, displayPrefs,
    readingFontSize, presentationTheme: effectivePresentationTheme,
    black: liveBlack, emergency: liveEmergency,
    versePart: splitActive ? versePart : undefined,
  });
  usePresentationCloseSync(setPresentationActive);

  useReadingShortcuts({
    isFullscreen, setIsFullscreen, fsSearchOpenRef, setFsSearchOpen, fsScriptureRef,
    readingFontSize, setReadingFontSize, currentRef, setCurrentRef,
    currentSearchResults, searchResultIndex, setSearchResultIndex, navTo, setLastHistoryRef,
    setView, serviceOrderOpen, setServiceOrderOpen, presentationActive, setDisplayPrefs,
    addCurrentVerseToQueue: () => handleAddToService(currentRef.verse),
    workspace, chapter,
  });

  function handleStrongsClick(numbers: string[], v: VerseText, moduleId = primaryModule) {
    const ref = { book: currentRef.book, chapter: v.chapter, verse: v.verse };
    openStrongs(numbers, { ref, label: `${ref.book} ${ref.chapter}:${ref.verse}${moduleId ? ` (${moduleId})` : ""}`, spans: v.spans });
  }

  function handleVerseClick(verse: number) {
    setCurrentRef({ book: currentRef.book, chapter: currentRef.chapter, verse });
  }

  const audioPlayerOpen = useAudioStore((s) => s.playerOpen);
  const audioPlaying = useAudioStore((s) => s.playing);
  const audioStyle = useAudioStore((s) => s.style);
  const audioActiveRef = useAudioStore((s) => s.activeRef);
  const audioPlayingVerseRaw = useAudioStore((s) => s.playingVerse);
  const playAudioChapter = useAudioStore((s) => s.playChapter);
  const closeAudioPlayer = useAudioStore((s) => s.closePlayer);

  const audioMatchesChapter =
    audioActiveRef !== null &&
    audioActiveRef.book.toLowerCase() === currentRef.book.toLowerCase() &&
    audioActiveRef.chapter === currentRef.chapter;
  const audioPlayingVerse = !presenting && audioPlayerOpen && audioMatchesChapter && audioPlaying
    ? audioPlayingVerseRaw
    : null;

  const handlePlayVerseAudio = useCallback(
    (verse: number) => {
      playAudioChapter(currentRef.book, currentRef.chapter, verse);
    },
    [playAudioChapter, currentRef.book, currentRef.chapter],
  );

  function handleToolbarAudioToggle() {
    if (audioPlayerOpen) {
      if (audioMatchesChapter) {
        closeAudioPlayer();
      } else {
        playAudioChapter(currentRef.book, currentRef.chapter, 1);
      }
    } else {
      playAudioChapter(currentRef.book, currentRef.chapter, 1);
    }
  }

  function handleAddToService(verse: number) {
    if (!primaryModule || !chapter) return;
    const verseData = chapter.verses.find((v) => v.verse === verse);
    if (!verseData) return;
    const text = verseData.spans.map((s) => s.text).join("").trim();
    addToServiceOrder({
      book: currentRef.book,
      chapter: currentRef.chapter,
      verse,
      text,
      module: primaryModule,
    });
  }

  function handleSendVerseToTeam(verse: number) {
    if (!chapter) return;
    const verseData = chapter.verses.find((v) => v.verse === verse);
    if (!verseData) return;
    const text = verseData.spans
      .filter((s) => !s.is_footnote && !s.is_title)
      .map((s) => s.text)
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    void useTeamShareStore.getState().sendVerse({
      ref: { book: currentRef.book, chapter: currentRef.chapter, verse },
      text,
    });
  }

  // Shared bottom sheets — rendered once, fixed-positioned, always above any overlay.
  // Each gets its own error boundary so a crash in one (e.g. cross-references) can't
  // blank the whole reading view — see ErrorBoundary.tsx. Keyed on isOpen + the verse
  // reference so closing and reopening (even to the same verse) remounts a fresh,
  // un-errored instance rather than staying stuck showing the fallback forever.
  const sheets = (
    <>
      <ErrorBoundary compact label="Search">
        <FullscreenSearchPalette isOpen={fsSearchOpen} onClose={() => setFsSearchOpen(false)} />
      </ErrorBoundary>
      <ErrorBoundary compact label="Strong's lookup" key={`strongs-${selectedStrongs ?? "closed"}`}>
        <StrongsSheet output={{ stage, theme: effectivePresentationTheme }} />
      </ErrorBoundary>
      <ErrorBoundary
        compact
        label="Cross-references"
        key={`crossref-${showCrossRefs && crossRefVerse !== null}-${crossRefVerse?.book}-${crossRefVerse?.chapter}-${crossRefVerse?.verse}`}
      >
        <CrossRefSheet
          isOpen={showCrossRefs && crossRefVerse !== null}
          book={crossRefVerse?.book ?? ""}
          chapter={crossRefVerse?.chapter ?? 1}
          verse={crossRefVerse?.verse ?? 1}
          onClose={() => setCrossRefVerse(null)}
        />
      </ErrorBoundary>
      <ErrorBoundary
        compact
        label="Compare translations"
        key={`compare-${compareVerse !== null}-${compareVerse?.book}-${compareVerse?.chapter}-${compareVerse?.verse}`}
      >
        <CompareSheet
          isOpen={compareVerse !== null}
          book={compareVerse?.book ?? ""}
          chapter={compareVerse?.chapter ?? 1}
          verse={compareVerse?.verse ?? 1}
          fontSize={readingFontSize}
          onClose={() => setCompareVerse(null)}
        />
      </ErrorBoundary>
      <ErrorBoundary
        compact
        label="Commentary"
        key={`commentary-${showCommentary && commentaryVerse !== null}-${commentaryVerse?.book}-${commentaryVerse?.chapter}-${commentaryVerse?.verse}`}
      >
        <CommentarySheet
          isOpen={showCommentary && commentaryVerse !== null}
          book={commentaryVerse?.book ?? ""}
          chapter={commentaryVerse?.chapter ?? 1}
          verse={commentaryVerse?.verse ?? 1}
          onClose={() => setCommentaryVerse(null)}
        />
      </ErrorBoundary>
      <ErrorBoundary
        compact
        label="Notes"
        key={`notes-${showNotes && notesVerse !== null}-${notesVerse?.book}-${notesVerse?.chapter}-${notesVerse?.verse}`}
      >
        <NotesSheet
          isOpen={showNotes && notesVerse !== null}
          book={notesVerse?.book ?? ""}
          chapter={notesVerse?.chapter ?? 1}
          verse={notesVerse?.verse ?? 1}
          onClose={() => setNotesVerse(null)}
        />
      </ErrorBoundary>
    </>
  );

  if (isFullscreen) {
    return (
      <>
        <div className="fixed inset-0 z-30 bg-surface flex flex-col overflow-hidden">
          {/* Minimal fullscreen toolbar. This covers the whole window, so on a Mac it must start clear of the red/yellow/green
              buttons (the normal top bar does the same), and its empty space drags the window like the normal bar. */}
          <div
            data-tauri-drag-region
            className="flex flex-wrap items-center gap-2 sm:gap-3 px-3 md:px-6 py-2 border-b border-outline-variant/40 shrink-0"
            style={IS_MAC ? { paddingLeft: MAC_WINDOW_BUTTONS_WIDTH } : undefined}
          >
            {/* Scripture nav */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                className="p-1 rounded text-secondary hover:bg-surface-container-low transition-colors"
                title={forPlatform("Previous chapter (Ctrl+P)")}
                onClick={() => currentRef.chapter > 1 && setCurrentRef({ ...currentRef, chapter: currentRef.chapter - 1, verse: 1 })}
              >
                <span className="material-symbols-outlined text-[18px]">chevron_left</span>
              </button>
              <ScriptureNav inputRef={fsScriptureRef} />
              <button
                className="p-1 rounded text-secondary hover:bg-surface-container-low transition-colors"
                title={forPlatform("Next chapter (Ctrl+N)")}
                onClick={() => setCurrentRef({ ...currentRef, chapter: currentRef.chapter + 1, verse: 1 })}
              >
                <span className="material-symbols-outlined text-[18px]">chevron_right</span>
              </button>
            </div>

            <div data-tauri-drag-region className="flex-1 self-stretch" />

            {/* Parallel module picker */}
            <div ref={fsParallelPickerRef} className="relative flex items-center gap-1">
              <button
                onClick={() => {
                  const next = !parallelMode;
                  setParallelMode(next);
                  if (next && !parallelModule) setShowFsParallelPicker(true);
                }}
                title="Toggle parallel view"
                className={`p-1.5 rounded transition-colors ${
                  parallelMode ? "bg-secondary-container text-on-secondary-container" : "text-secondary hover:bg-surface-container-low"
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">splitscreen</span>
              </button>
              {parallelMode && (
                <button
                  onClick={() => setShowFsParallelPicker((v) => !v)}
                  className="flex items-center gap-0.5 px-2 py-1 rounded text-secondary hover:bg-surface-container-low transition-colors max-w-[120px]"
                  title="Switch parallel translation"
                >
                  <span className="font-metadata-mono text-[12px] truncate">
                    {parallelModule ?? "Pick…"}
                  </span>
                  <span className="material-symbols-outlined text-[12px] shrink-0">expand_more</span>
                </button>
              )}
              {showFsParallelPicker && bibleModules.length > 0 && (
                <div className="absolute right-0 top-full mt-1 z-50 glass rounded-xl min-w-[160px] max-h-48 overflow-y-auto">
                  {parallelModule && (
                    <button
                      onClick={() => { setParallelModule(null); setShowFsParallelPicker(false); }}
                      className="w-full text-left px-3 py-2 font-body-ui text-body-ui text-secondary hover:bg-surface-container-high"
                    >
                      — None
                    </button>
                  )}
                  {bibleModules.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => { setParallelModule(m.id); setShowFsParallelPicker(false); }}
                      className={`w-full text-left px-3 py-2 font-body-ui text-body-ui transition-colors ${
                        m.id === parallelModule
                          ? "bg-secondary-container text-on-secondary-container font-medium"
                          : "hover:bg-surface-container-high text-on-surface"
                      }`}
                    >
                      {m.id}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Sync scroll toggle (fullscreen, only when parallel is on) */}
            {parallelMode && (
              <button
                title={syncScroll ? "Unsync scroll" : "Sync scroll between panes"}
                onClick={() => setSyncScroll((v) => !v)}
                className={`p-1.5 rounded transition-colors ${
                  syncScroll ? "bg-secondary-container text-on-secondary-container" : "text-secondary hover:bg-surface-container-low"
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">sync</span>
              </button>
            )}

            {/* Word search */}
            <button
              onClick={() => setFsSearchOpen(true)}
              title={forPlatform("Word search (Ctrl+K)")}
              className="flex items-center gap-1.5 px-3 py-1.5 transition-colors text-on-surface-variant ctl rounded-xl"
            >
              <span className="material-symbols-outlined text-[16px]">search</span>
              <span className="font-body-ui text-[13px] hidden sm:inline">Search</span>
              <kbd className="hidden md:inline font-metadata-mono text-[12px] px-1 py-0.5 ml-1 field rounded-md">{forPlatform("Ctrl+K")}</kbd>
            </button>

            {/* KJV Audio toggle (Study workspace only) */}
            {!presenting && (
              <button
                onClick={handleToolbarAudioToggle}
                title={`Listen to KJV Audio (${audioStyle === "theatrical" ? "Theatrical" : "Normal"})`}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl transition-colors ${
                  audioPlayerOpen ? "ctl-active" : "text-secondary hover:bg-surface-container-low"
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">
                  {audioPlaying ? "graphic_eq" : "headphones"}
                </span>
                <span className="font-body-ui text-[13px] hidden sm:inline">
                  {audioStyle === "theatrical" ? "Theatrical" : "Listen"}
                </span>
              </button>
            )}

            {/* All presenting UI is Presentation-workspace only — see
                Preferences.workspace. Study mode has no path to open the
                output window at all, so presentationActive can't become
                true there; nothing here needs its own separate guard. */}
            {presenting && (
              <>
                {/* Set from the Live Show console — surfaced here too so reading
                    normally never hides that the actual output is overridden. */}
                {presentationActive && (liveEmergency || liveBlack) && (
                  <span
                    className="badge-live"
                    title={liveEmergency ? "The output window is showing the emergency standby screen" : "The output window is blacked out"}
                  >
                    {liveEmergency ? "Emergency" : "Black"}
                  </span>
                )}

                {/* Go Live / Stop */}
                <div ref={monitorPickerRef} className="relative flex items-center">
                  <button
                    onClick={async () => {
                      if (presentationActive) {
                        await api.closePresentationWindow().catch(() => {});
                        setPresentationActive(false);
                      } else if (monitors.length > 1) {
                        setShowMonitorPicker((v) => !v);
                      } else {
                        await api.openPresentationWindow(monitors[0]?.index).catch(() => {});
                        setPresentationActive(true);
                      }
                    }}
                    title={presentationActive ? "Stop presentation" : "Go live — open presentation window"}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] font-body-ui font-semibold transition-colors ${
                      presentationActive
                        ? "bg-error text-on-error hover:bg-error/90"
                        : "btn-primary hover:bg-primary/90"
                    }`}
                  >
                    <span className="material-symbols-outlined text-[16px]">
                      {presentationActive ? "stop_circle" : "slideshow"}
                    </span>
                    {presentationActive ? "● LIVE" : "Go Live"}
                    {!presentationActive && monitors.length > 1 && (
                      <span className="material-symbols-outlined text-[14px]">expand_more</span>
                    )}
                  </button>
                  {showMonitorPicker && monitors.length > 1 && (
                    <div className="absolute right-0 top-full mt-1 z-50 glass rounded-xl min-w-[220px] overflow-hidden">
                      <div className="px-3 py-1.5 bg-surface-container-low border-b border-outline-variant">
                        <span className="font-body-ui font-medium text-[12px] text-on-surface-variant ">
                          Present on…
                        </span>
                      </div>
                      {monitors.map((m) => (
                        <button
                          key={m.index}
                          onClick={async () => {
                            setShowMonitorPicker(false);
                            await api.openPresentationWindow(m.index).catch(() => {});
                            setPresentationActive(true);
                          }}
                          className="w-full flex items-center justify-between gap-2 text-left px-3 py-2 font-body-ui text-body-ui text-on-surface hover:bg-surface-container-high transition-colors"
                        >
                          <span>{m.name ?? `Display ${m.index + 1}`}</span>
                          <span className="font-metadata-mono text-[12px] text-on-surface-variant shrink-0">
                            {m.is_primary ? "Primary · " : ""}{m.width}×{m.height}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Exit fullscreen */}
            <button
              className="p-1.5 rounded text-secondary hover:bg-surface-container-low transition-colors"
              title={forPlatform("Exit fullscreen (Esc or Ctrl+F)")}
              onClick={() => setIsFullscreen(false)}
            >
              <span className="material-symbols-outlined text-[18px]">fullscreen_exit</span>
            </button>
          </div>

          <div className="relative flex-1 flex overflow-hidden">
            <PrimaryPane
              chapter={chapter}
              loading={loading}
              error={error}
              currentVerse={currentRef.verse}
              onStrongsClick={handleStrongsClick}
              onVerseClick={handleVerseClick}
              onPlayAudioClick={!presenting ? handlePlayVerseAudio : undefined}
              audioPlayingVerse={audioPlayingVerse}
              onCrossRefClick={openCrossRef}
              onCompareClick={openCompare}
              onCommentaryClick={openCommentary}
              onNotesClick={openNotes}
              onAddToServiceClick={presenting ? handleAddToService : undefined}
              onSendToTeamClick={presenting ? handleSendVerseToTeam : undefined}
              showBorder={parallelMode}
              showStrongs={showStrongs}
              showCrossRefs={showCrossRefs}
              showRedLetter={showRedLetter}
              showCommentary={showCommentary}
              showNotes={showNotes}
              readingFontSize={readingFontSize}
              displayPrefs={displayPrefs}
              presentationTheme={effectivePresentationTheme}
              fullscreen
              scrollContainerRef={primaryScrollRef}
              splitLongVerses={splitActive}
              currentPart={splitActive ? versePart : undefined}
              onPartClick={splitActive ? setVersePart : undefined}
              activeVerseParts={splitActive ? activeVerseParts : undefined}
            />
            {parallelMode && (
              <>
                <div className="w-px bg-outline-variant shrink-0" />
                {parallelChapter ? (
                  <ParallelPane chapter={parallelChapter} onStrongsClick={(numbers, v) => handleStrongsClick(numbers, v, parallelChapter.module_id)} showStrongs={showStrongs} readingFontSize={readingFontSize} displayPrefs={displayPrefs} scrollContainerRef={parallelScrollRef} />
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center gap-3 text-on-surface-variant px-8">
                    <span className="material-symbols-outlined text-[40px] opacity-40">splitscreen</span>
                    <p className="font-body-ui text-body-ui text-center opacity-60">
                      Select a parallel translation using the splitscreen button above.
                    </p>
                  </div>
                )}
              </>
            )}
            {presenting && (
              <div
                className={`absolute inset-0 z-20 flex justify-end transition-all duration-200 ${serviceOrderOpen ? "pointer-events-auto" : "pointer-events-none"}`}
                onClick={() => setServiceOrderOpen(false)}
              >
                <div
                  className={`w-[min(324px,calc(100vw-1.5rem))] p-3 h-full transition-transform duration-200 ease-in-out ${serviceOrderOpen ? "translate-x-0" : "translate-x-full"}`}
                  onClick={(e) => e.stopPropagation()}
                >
                  <ServiceOrderPanel />
                </div>
              </div>
            )}
          </div>
          {!presenting && <AudioPlayerBar />}
        </div>
        {presenting && presentationActive && activeVerseParts.length > 1 && (
          <VerseSplitPanel
            parts={activeVerseParts}
            currentPart={versePart}
            onPartClick={setVersePart}
            scrollContainerRef={primaryScrollRef}
            verseNumber={currentRef.verse}
            leftOffset={4}
          />
        )}
        {sheets}
      </>
    );
  }

  return (
    <div className="flex flex-1 overflow-hidden">
      <main className="flex flex-1 min-w-0 overflow-hidden">
        <BookNavigator open={bookNavOpen} onClose={() => setBookNavOpen(false)} />

        {/* Center reading pane(s) */}
        <section data-tour="reading-text" className="flex-1 min-w-0 bg-surface flex flex-col h-full overflow-hidden">
          {/* Reading toolbar */}
          <div className="sticky top-0 px-4 md:px-content-margin pt-4 pb-2 flex items-center justify-between gap-2 z-10 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setBookNavOpen(true)}
                className="md:hidden p-1.5 rounded-md ctl text-on-surface-variant hover:text-on-surface shrink-0"
                aria-label="Open books"
                title="Books & translations"
              >
                <span className="material-symbols-outlined text-[18px]">menu_book</span>
              </button>
              <h1 className="font-display-lg text-[22px] sm:text-[26px] md:text-display-lg text-on-surface truncate">
                {currentRef.book} {currentRef.chapter}
              </h1>
            </div>
            <div data-tour="chapter-nav" className="flex items-center gap-2.5">
              <button
                title={forPlatform("Previous chapter (Ctrl+P)")}
                onClick={() => currentRef.chapter > 1 && setCurrentRef({ ...currentRef, chapter: currentRef.chapter - 1, verse: 1 })}
                className="p-1.5 rounded-md ghost text-secondary"
              >
                <span className="material-symbols-outlined text-[18px]">chevron_left</span>
              </button>
              <button
                title={forPlatform("Next chapter (Ctrl+N)")}
                onClick={() => setCurrentRef({ ...currentRef, chapter: currentRef.chapter + 1, verse: 1 })}
                className="p-1.5 rounded-md ghost text-secondary"
              >
                <span className="material-symbols-outlined text-[18px]">chevron_right</span>
              </button>
              {parallelMode && (
                <button
                  title={syncScroll ? "Unsync scroll" : "Sync scroll between panes"}
                  onClick={() => setSyncScroll((v) => !v)}
                  className={`p-1.5 rounded-md ${syncScroll ? "ctl-active" : "ghost text-secondary"}`}
                >
                  <span className="material-symbols-outlined text-[18px]">sync</span>
                </button>
              )}
              {!presenting && (
                <button
                  onClick={handleToolbarAudioToggle}
                  title={`Listen to KJV Audio (${audioStyle === "theatrical" ? "Theatrical" : "Normal"})`}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] font-body-ui transition-colors ${
                    audioPlayerOpen ? "ctl-active" : "ghost text-secondary hover:text-primary"
                  }`}
                >
                  <span className="material-symbols-outlined text-[18px]">
                    {audioPlaying ? "graphic_eq" : "headphones"}
                  </span>
                  <span className="hidden sm:inline">
                    {audioStyle === "theatrical" ? "Theatrical" : "Audio"}
                  </span>
                </button>
              )}
              <button
                title={forPlatform("Focus mode (Ctrl+F)")}
                onClick={() => setIsFullscreen(true)}
                className="p-1.5 rounded-md ghost text-secondary"
              >
                <span className="material-symbols-outlined text-[18px]">fullscreen</span>
              </button>
            </div>
          </div>

          <div className="flex flex-1 overflow-hidden">
            <PrimaryPane
              chapter={chapter}
              loading={loading}
              error={error}
              currentVerse={currentRef.verse}
              onStrongsClick={handleStrongsClick}
              onVerseClick={handleVerseClick}
              onPlayAudioClick={!presenting ? handlePlayVerseAudio : undefined}
              audioPlayingVerse={audioPlayingVerse}
              onCrossRefClick={openCrossRef}
              onCompareClick={openCompare}
              onCommentaryClick={openCommentary}
              onNotesClick={openNotes}
              onAddToServiceClick={presenting ? handleAddToService : undefined}
              onSendToTeamClick={presenting ? handleSendVerseToTeam : undefined}
              showBorder={parallelMode}
              showStrongs={showStrongs}
              showCrossRefs={showCrossRefs}
              showRedLetter={showRedLetter}
              showCommentary={showCommentary}
              showNotes={showNotes}
              readingFontSize={readingFontSize}
              displayPrefs={displayPrefs}
              presentationTheme={effectivePresentationTheme}
              scrollContainerRef={primaryScrollRef}
              splitLongVerses={splitActive}
              currentPart={splitActive ? versePart : undefined}
              onPartClick={splitActive ? setVersePart : undefined}
              activeVerseParts={splitActive ? activeVerseParts : undefined}
            />

            {parallelMode && (
              <>
                <div className="w-px bg-outline-variant shrink-0" />
                {parallelChapter ? (
                  <ParallelPane chapter={parallelChapter} onStrongsClick={(numbers, v) => handleStrongsClick(numbers, v, parallelChapter.module_id)} showStrongs={showStrongs} readingFontSize={readingFontSize} displayPrefs={displayPrefs} scrollContainerRef={parallelScrollRef} />
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center gap-3 text-on-surface-variant px-8">
                    <span className="material-symbols-outlined text-[40px] opacity-40">splitscreen</span>
                    <p className="font-body-ui text-body-ui text-center opacity-60">
                      Select a parallel translation from the Study Library sidebar.
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
          {!presenting && <AudioPlayerBar />}
        </section>
      </main>

      {presenting && presentationActive && activeVerseParts.length > 1 && (
        <VerseSplitPanel
          parts={activeVerseParts}
          currentPart={versePart}
          onPartClick={setVersePart}
          scrollContainerRef={primaryScrollRef}
          verseNumber={currentRef.verse}
          leftOffset={64}
        />
      )}
      {sheets}
    </div>
  );
}
