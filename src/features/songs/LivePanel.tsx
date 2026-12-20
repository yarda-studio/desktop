import { columnLayoutClasses } from "../../lib/consoleDensity";
import { useAppStore } from "../../store/app";
import OutputPreview from "../../components/OutputPreview";
import GroupedSlideList from "./GroupedSlideList";
import { useSongsLive } from "./liveStore";
import OutputStrip from "./OutputStrip";
import { liveSlidePayload, useSongPresentState } from "./useSongOutput";

export default function LivePanel({ width, stage, className = "flex" }: { width: number; stage: { w: number; h: number }; className?: string }) {
  const { live, setLiveIndex, clearLive } = useSongsLive();
  const presentationActive = useAppStore((s) => s.presentationActive);
  const liveBlack = useAppStore((s) => s.liveBlack);
  const liveEmergency = useAppStore((s) => s.liveEmergency);
  const splitConsoleColumns = useAppStore((s) => s.splitConsoleColumns);
  const layout = columnLayoutClasses("live", splitConsoleColumns);
  const overridden = liveBlack || liveEmergency;
  const outputState = useSongPresentState(liveSlidePayload(live));
  const slide = live?.slides[live.index];

  return (
    <section
      style={{ "--pane-w": `${width}px` } as React.CSSProperties}
      className={`${className} ${layout.liveSize} flex-col overflow-hidden panel rounded-[var(--c-radius,16px)]`}
    >
      <div className="shrink-0 flex items-center gap-2.5 px-[var(--c-hdr-px,14px)] py-[var(--c-hdr-py,8px)] border-b border-outline-variant">
        <h2 className="font-body-ui text-[length:var(--c-hdr-text,13px)] font-bold text-on-surface">Live</h2>
        {presentationActive && (
          <span className="flex items-center gap-1 font-body-ui font-medium text-[11.5px] text-error">
            <span className="w-1.5 h-1.5 rounded-full bg-error animate-pulse" />
            On air
          </span>
        )}
        <span className="flex-1" />
        {live && (
          <button onClick={clearLive} className="ghost px-1.5 py-0.5 rounded font-body-ui font-medium text-[11.5px] text-on-surface-variant" title="Clear this panel (use BLACK in the top bar to blank the screen)">
            Clear
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-[var(--c-list-pad,10px)] flex flex-col gap-[var(--c-list-gap,6px)]">
        {overridden && (
          <div className="px-2.5 py-1.5 text-center ctl rounded-lg">
            <p className="font-body-ui text-[11.5px] text-on-surface-variant">
              {liveEmergency ? "Standby screen is showing on the output." : "Output is cut to black."}
            </p>
          </div>
        )}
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
