import { useEffect, useRef } from "react";
import SlideCanvas from "./SlideCanvas";
import { sectionColor } from "./sections";
import type { Slide } from "./slides";

export default function SlidesPane({ slides, selected, onSelect, copyright }: {
  slides: Slide[]; selected: number; onSelect: (i: number) => void; copyright?: string;
}) {
  const selectedRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { selectedRef.current?.scrollIntoView({ block: "nearest" }); }, [selected]);

  if (slides.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center p-6 text-center">
        <p className="text-[12.5px] font-body-ui text-on-surface-variant">
          Slides appear here automatically as you add lyrics.
        </p>
      </div>
    );
  }
  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 content-start">
      {slides.map((s, i) => {
        const active = i === selected;
        const color = sectionColor(s.label);
        return (
          <button
            key={i}
            type="button"
            ref={active ? selectedRef : undefined}
            onClick={() => onSelect(i)}
            aria-current={active}
            className={`block w-full text-left rounded-xl overflow-hidden border transition-all ${
              active
                ? "border-primary ring-2 ring-primary/30 shadow-sm"
                : "border-outline-variant/80 hover:border-outline"
            }`}
          >
            <div className="flex items-center gap-2 px-2.5 py-1.5 bg-surface-container-low/80 border-b border-outline-variant/60 font-body-ui text-[12px]">
              <span className="font-metadata-mono text-[11px] text-on-surface-variant">{i + 1}</span>
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
              <span className="font-semibold text-on-surface truncate">
                {s.label}{s.parts > 1 ? ` · ${s.part}/${s.parts}` : ""}
              </span>
            </div>
            <SlideCanvas slide={s} copyright={copyright} />
          </button>
        );
      })}
    </div>
  );
}
