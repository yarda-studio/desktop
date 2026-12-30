import { columnLayoutClasses } from "../../lib/consoleDensity";
import { useAppStore } from "../../store/app";
import { LiveNotice, OnAir, useCoverText } from "../../components/LiveStatus";
import OutputPreview from "../../components/OutputPreview";
import GroupedSlideList from "./GroupedSlideList";
import { useSongsLive } from "./liveStore";
import OutputStrip from "./OutputStrip";
import { liveSlidePayload, useSongPresentState } from "./useSongOutput";

export default function LivePanel({ width, stage, className = "flex" }: { width: number; stage: { w: number; h: number }; className?: string }) {
  const { live, setLiveIndex, clearLive } = useSongsLive();
  const presentationActive = useAppStore((s) => s.presentationActive);
  const splitConsoleColumns = useAppStore((s) => s.splitConsoleColumns);
  const layout = columnLayoutClasses("live", splitConsoleColumns);
  const overridden = useCoverText() !== null;
  const outputState = useSongPresentState(liveSlidePayload(live));
  const slide = live?.slides[live.index];

  return (
    <section
      style={{ "--pane-w": `${width}px` } as React.CSSProperties}
      className={`${className} ${layout.liveSize} flex-col overflow-hidden panel rounded-[var(--c-radius,16px)]`}
    >
      <div className="shrink-0 flex items-center gap-2.5 px-[var(--c-hdr-px,14px)] py-[var(--c-hdr-py,8px)] border-b border-outline-variant">
        <h2 className="font-body-ui text-[length:var(--c-hdr-text,13px)] font-bold text-on-surface">Live</h2>
        <OnAir source="song" />
        <span className="flex-1" />
        {live && (
          <button onClick={clearLive} className="ghost px-1.5 py-0.5 rounded font-body-ui font-medium text-[11.5px] text-on-surface-variant" title="Clear this panel (the output keeps showing it; use BLACK to blank the screen)">
            Clear
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-[var(--c-list-pad,10px)] flex flex-col gap-[var(--c-list-gap,6px)]">
        <LiveNotice source="song" hasContent={!!live} />
        {!live && <p className="p-3 text-center font-body-ui text-[12px] text-on-surface-variant">Nothing live. Send a slide from Preview.</p>}
        {live && (
          <GroupedSlideList
            slides={live.slides}
            activeIndex={live.index}
            onSelect={setLiveIndex}
            dimmed={overridden}
          />
        )}
      </div>

      <OutputStrip
        title="Live Output"
        label={live ? `${live.title}${slide ? ` — ${slide.label}` : ""}` : "Nothing live"}
        slide={live?.index ?? 0}
        slides={live?.slides.length ?? 0}
        onSlide={setLiveIndex}
        stage={stage}
      >
        <OutputPreview state={outputState} chapter={null} parallelChapter={null} stage={stage} outputOpen={presentationActive} showCountdown />
      </OutputStrip>
    </section>
  );
}
