import { useEffect, useRef, useState } from "react";
import type { ChapterText } from "../lib/tauri";
import type { PresentState } from "../lib/presentation";
import { PresentationStage, StageSizeContext, type StageSize } from "../views/PresentationView";
import { useCountdown } from "../features/countdown/countdownStore";

interface Props {
  state: PresentState;
  chapter: ChapterText | null;
  parallelChapter: ChapterText | null;
  stage: StageSize;
  /** False while the output window is closed — the preview then shows what would go out. */
  outputOpen: boolean;
  /** Show the countdown timer when it has taken over the output (Live previews only). */
  showCountdown?: boolean;
}

/**
 * A miniature of the real output screen: the same PresentationStage the
 * output window renders, laid out at the output's actual size and scaled down
 * to fit, so wrapping, shrinking and verse parts match the live feed exactly.
 */
export default function OutputPreview({ state, chapter, parallelChapter, stage, outputOpen, showCountdown }: Props) {
  const timer = useCountdown();
  const countdown = showCountdown ? { show: timer.show && timer.status !== "idle", status: timer.status, title: timer.title, endsAt: timer.endsAt, remainingMs: timer.remainingMs } : null;
  const hostRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => setAvail({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = avail.w && avail.h ? Math.min(avail.w / stage.w, avail.h / stage.h) : 0;
  const thumbW = stage.w * scale;
  const closedLabel = thumbW < 82 ? "Closed" : "Output closed";
  const closedBadgeSize =
    thumbW < 96
      ? "text-[8.5px] px-1.5 py-0.5"
      : thumbW < 118
        ? "text-[9.5px] px-1.5 py-0.5"
        : "text-[10.5px] px-2 py-0.5";

  return (
    <div ref={hostRef} className="w-full h-full flex items-center justify-center">
      {scale > 0 && (
        <div
          className="relative overflow-hidden rounded-lg bg-black shrink-0"
          style={{ width: thumbW, height: stage.h * scale }}
          aria-label="Live output preview"
        >
          <div
            className="absolute top-0 left-0 pointer-events-none select-none"
            style={{ width: stage.w, height: stage.h, transform: `scale(${scale})`, transformOrigin: "top left" }}
            aria-hidden
          >
            <StageSizeContext.Provider value={stage}>
              <PresentationStage state={state} chapter={chapter} parallelChapter={parallelChapter} countdown={countdown} />
            </StageSizeContext.Provider>
          </div>
          {!outputOpen && (
            <div className="pointer-events-none absolute inset-x-1 bottom-1 flex justify-center">
              <span
                className={`whitespace-nowrap leading-none font-body-ui font-medium text-white/80 bg-black/75 border border-white/10 rounded ${closedBadgeSize}`}
              >
                {closedLabel}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
