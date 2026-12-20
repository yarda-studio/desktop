import ErrorBoundary from "../../components/ErrorBoundary";
import SegmentedControl from "../../components/SegmentedControl";
import { useAppStore } from "../../store/app";
import { useAudioStore, type AudioDeliveryMode, type AudioStyle } from "./audioStore";
import { adjacentChapter, formatAudioTime } from "./verseTimings";

const STYLE_OPTIONS = [
  {
    value: "normal" as const,
    label: "Normal",
    title: "KJV Normal (single narrator — Faith Comes By Hearing)",
    ariaLabel: "Normal KJV audio",
  },
  {
    value: "theatrical" as const,
    label: "Theatrical",
    title: "KJV Theatrical (dramatized multi-voice & score — Life Bible style)",
    ariaLabel: "Theatrical KJV audio",
  },
];

const DELIVERY_MODE_OPTIONS = [
  {
    value: "stream" as const,
    label: "Stream",
    title: "Stream online without saving files to disk",
    ariaLabel: "Stream mode",
  },
  {
    value: "download" as const,
    label: "Download",
    title: "Download chapters locally for offline listening",
    ariaLabel: "Download offline mode",
  },
];

function AudioPlayerBarInner() {
  const { currentRef, setCurrentRef, primaryModule } = useAppStore();
  const {
    style,
    deliveryMode,
    playbackRate,
    autoAdvance,
    followVerse,
    activeRef,
    playingVerse,
    playing,
    loading,
    error,
    currentTime,
    duration,
    cached,
    savingChapter,
    downloadingBook,
    playChapter,
    togglePlayPause,
    seekToTime,
    setStyle,
    setDeliveryMode,
    saveCurrentChapterOffline,
    downloadBook,
    cyclePlaybackRate,
    setAutoAdvance,
    setFollowVerse,
    clearError,
    retryError,
    closePlayer,
  } = useAudioStore();

  const targetBook = activeRef?.book ?? currentRef.book;
  const targetChapter = activeRef?.chapter ?? currentRef.chapter;
  const prevChapter = adjacentChapter(targetBook, targetChapter, -1);
  const nextChapter = adjacentChapter(targetBook, targetChapter, 1);
  const isKjvText = Boolean(primaryModule?.toUpperCase().startsWith("KJV"));
  const verseSuffix = activeRef && playingVerse ? `:${playingVerse}` : "";
  const titleLabel = `${targetBook} ${targetChapter}${verseSuffix}`;
  const isDownloadingThisBook =
    downloadingBook !== null &&
    downloadingBook.book.toLowerCase() === targetBook.toLowerCase();

  function jumpChapter(target: { book: string; chapter: number } | null) {
    if (!target) return;
    setCurrentRef({ book: target.book, chapter: target.chapter, verse: 1 });
    playChapter(target.book, target.chapter, 1);
  }

  return (
    <div
      className="mx-3 md:mx-content-margin mb-3 px-3 py-2.5 rounded-2xl glass border border-outline-variant/60 shadow-lg flex flex-col gap-2 shrink-0 z-20"
      role="region"
      aria-label="KJV Audio Player"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Track identity + transport controls */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={!prevChapter || loading}
              onClick={() => jumpChapter(prevChapter)}
              title={prevChapter ? `Previous chapter (${prevChapter.book} ${prevChapter.chapter})` : "Start of Bible"}
              aria-label="Previous chapter"
              className="w-7 h-7 rounded-lg ghost text-secondary hover:text-primary disabled:opacity-35 flex items-center justify-center"
            >
              <span className="material-symbols-outlined text-[18px]">skip_previous</span>
            </button>

            <button
              type="button"
              onClick={() => togglePlayPause(targetBook, targetChapter)}
              disabled={loading}
              title={loading ? "Loading KJV audio…" : playing ? "Pause" : "Play"}
              aria-label={playing ? "Pause audio" : "Play audio"}
              className="w-8 h-8 rounded-full btn-primary flex items-center justify-center shrink-0 disabled:opacity-60"
            >
              {loading ? (
                <span className="w-4 h-4 rounded-full border-2 border-on-primary/30 border-t-on-primary animate-spin" />
              ) : (
                <span className="material-symbols-outlined text-[20px]">
                  {playing ? "pause" : "play_arrow"}
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={!nextChapter || loading}
              onClick={() => jumpChapter(nextChapter)}
              title={nextChapter ? `Next chapter (${nextChapter.book} ${nextChapter.chapter})` : "End of Bible"}
              aria-label="Next chapter"
              className="w-7 h-7 rounded-lg ghost text-secondary hover:text-primary disabled:opacity-35 flex items-center justify-center"
            >
              <span className="material-symbols-outlined text-[18px]">skip_next</span>
            </button>
          </div>

          <div className="min-w-0 flex items-center gap-1.5">
            <span className="font-body-ui font-semibold text-[13px] text-on-surface truncate">
              {titleLabel}
            </span>
            <span
              className="font-metadata-mono text-[11px] px-1.5 py-0.5 rounded bg-surface-container text-on-surface-variant shrink-0"
              title={isKjvText ? "King James Version audio" : `Playing KJV audio while reading ${primaryModule ?? ""}`}
            >
              {isKjvText ? "KJV" : "KJV Audio"}
            </span>
            {activeRef && (
              <span
                className={`hidden sm:inline-flex items-center gap-1 font-metadata-mono text-[11px] px-1.5 py-0.5 rounded shrink-0 ${
                  cached
                    ? "bg-tertiary-container text-on-tertiary-container"
                    : "bg-surface-container text-on-surface-variant"
                }`}
                title={cached ? "Saved on this device for offline listening" : "Streaming online"}
              >
                <span className="material-symbols-outlined text-[12px]">
                  {cached ? "offline_pin" : "podcasts"}
                </span>
                {cached ? "Offline" : "Streaming"}
              </span>
            )}
            {loading && (
              <span className="hidden md:inline font-body-ui text-[12px] text-on-surface-variant">
                {deliveryMode === "download" && !cached ? "Downloading chapter…" : "Buffering…"}
              </span>
            )}
          </div>
        </div>

        {/* Center/Right: Style + Stream/Download switchers + playback options */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <SegmentedControl<AudioStyle>
            ariaLabel="KJV audio style"
            variant="soft"
            value={style}
            onChange={setStyle}
            options={STYLE_OPTIONS}
            className="p-0.5 rounded-lg bg-surface-container/80 border border-outline-variant/50"
            itemClassName="px-2.5 py-1 rounded-md text-[12px] font-medium"
          />

          <SegmentedControl<AudioDeliveryMode>
            ariaLabel="Audio delivery mode"
            variant="soft"
            value={deliveryMode}
            onChange={setDeliveryMode}
            options={DELIVERY_MODE_OPTIONS}
            className="p-0.5 rounded-lg bg-surface-container/80 border border-outline-variant/50"
            itemClassName="px-2.5 py-1 rounded-md text-[12px] font-medium"
          />

          {activeRef && !cached && deliveryMode === "stream" && (
            <button
              type="button"
              disabled={savingChapter || loading}
              onClick={() => void saveCurrentChapterOffline()}
              title="Save this chapter for offline playback"
              aria-label="Save chapter offline"
              className="px-2 py-1 rounded-lg ctl font-body-ui text-[12px] text-secondary hover:text-primary flex items-center gap-1 disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[15px]">download</span>
              <span className="hidden xl:inline">{savingChapter ? "Saving…" : "Save ch."}</span>
            </button>
          )}

          {deliveryMode === "download" && (
            <button
              type="button"
              disabled={Boolean(downloadingBook)}
              onClick={() => void downloadBook(targetBook)}
              title={`Download all chapters of ${targetBook} (${style === "theatrical" ? "Theatrical" : "Normal"}) for offline playback`}
              className="px-2 py-1 rounded-lg ctl font-body-ui text-[12px] text-secondary hover:text-primary flex items-center gap-1 disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[15px]">download_for_offline</span>
              <span className="hidden lg:inline">
                {isDownloadingThisBook && downloadingBook.total > 0
                  ? `${downloadingBook.completed}/${downloadingBook.total}`
                  : isDownloadingThisBook
                    ? "Downloading…"
                    : `Save ${targetBook}`}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={cyclePlaybackRate}
            title="Playback speed"
            aria-label={`Playback speed ${playbackRate}x`}
            className="px-2 py-1 rounded-lg ctl font-metadata-mono text-[12px] text-on-surface hover:text-primary"
          >
            {playbackRate}×
          </button>

          <button
            type="button"
            onClick={() => setFollowVerse(!followVerse)}
            title={followVerse ? "Following spoken verse (click to turn off)" : "Follow spoken verse"}
            aria-pressed={followVerse}
            className={`px-2 py-1 rounded-lg text-[12px] font-body-ui flex items-center gap-1 transition-colors ${
              followVerse ? "ctl-active" : "ghost text-secondary hover:text-on-surface"
            }`}
          >
            <span className="material-symbols-outlined text-[15px]">subtitles</span>
            <span className="hidden xl:inline">Follow</span>
          </button>

          <button
            type="button"
            onClick={() => setAutoAdvance(!autoAdvance)}
            title={autoAdvance ? "Auto-advance to next chapter is on" : "Auto-advance to next chapter is off"}
            aria-pressed={autoAdvance}
            className={`px-2 py-1 rounded-lg text-[12px] font-body-ui flex items-center gap-1 transition-colors ${
              autoAdvance ? "ctl-active" : "ghost text-secondary hover:text-on-surface"
            }`}
          >
            <span className="material-symbols-outlined text-[15px]">playlist_play</span>
            <span className="hidden xl:inline">Continuous</span>
          </button>

          <button
            type="button"
            onClick={closePlayer}
            title="Close audio player"
            aria-label="Close audio player"
            className="w-7 h-7 rounded-lg ghost text-secondary hover:text-on-surface flex items-center justify-center"
          >
            <span className="material-symbols-outlined text-[17px]">close</span>
          </button>
        </div>
      </div>

      {/* Scrubber row */}
      <div className="flex items-center gap-2.5">
        <span className="font-metadata-mono text-[11px] tabular-nums text-on-surface-variant w-10 text-right shrink-0">
          {formatAudioTime(currentTime)}
        </span>
        <input
          type="range"
          min={0}
          max={duration > 0 ? duration : 100}
          step={0.05}
          value={duration > 0 ? Math.min(currentTime, duration) : 0}
          disabled={duration <= 0 || loading}
          onChange={(e) => seekToTime(Number(e.target.value))}
          aria-label="Audio progress"
          className="flex-1 h-1.5 accent-primary cursor-pointer disabled:opacity-40"
        />
        <span className="font-metadata-mono text-[11px] tabular-nums text-on-surface-variant w-10 shrink-0">
          {formatAudioTime(duration)}
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-error-container text-on-error-container text-[12px] font-body-ui"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className="material-symbols-outlined text-[15px] shrink-0">error_outline</span>
            <span className="leading-snug">{error}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => retryError(targetBook, targetChapter)}
              className="font-semibold underline hover:opacity-80"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={clearError}
              aria-label="Dismiss audio error"
              title="Dismiss"
              className="w-5 h-5 rounded hover:bg-on-error-container/10 flex items-center justify-center"
            >
              <span className="material-symbols-outlined text-[14px]">close</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AudioPlayerBar() {
  const playerOpen = useAudioStore((s) => s.playerOpen);
  const closePlayer = useAudioStore((s) => s.closePlayer);

  if (!playerOpen) return null;

  return (
    <ErrorBoundary
      fallback={(reset) => (
        <div
          role="alert"
          className="mx-3 md:mx-content-margin mb-3 px-3 py-2.5 rounded-2xl glass border border-outline-variant/60 shadow-lg flex items-center justify-between gap-3 shrink-0 z-20"
        >
          <div className="flex items-center gap-2 min-w-0 text-[12px] font-body-ui text-on-error-container">
            <span className="material-symbols-outlined text-[16px] text-error shrink-0">error_outline</span>
            <span className="leading-snug">Audio player couldn&apos;t be displayed right now.</span>
          </div>
          <div className="flex items-center gap-2 shrink-0 text-[12px] font-body-ui">
            <button
              type="button"
              onClick={reset}
              className="px-2.5 py-1 rounded-lg ctl font-semibold text-primary hover:opacity-80"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={closePlayer}
              aria-label="Close audio player"
              className="w-7 h-7 rounded-lg ghost text-secondary hover:text-on-surface flex items-center justify-center"
            >
              <span className="material-symbols-outlined text-[17px]">close</span>
            </button>
          </div>
        </div>
      )}
    >
      <AudioPlayerBarInner />
    </ErrorBoundary>
  );
}
