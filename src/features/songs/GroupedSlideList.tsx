import RichLyricText from "./RichLyricText";
import { sectionColor } from "./sections";
import { groupSlides, type Slide } from "./slides";

/**
 * Renders slides grouped by section occurrence so multi-slide verses appear
 * joined inside one continuous section card while each slide stays clickable.
 */
export default function GroupedSlideList({
  slides,
  activeIndex,
  onSelect,
  onDoubleClick,
  itemTitle,
  dimmed = false,
}: {
  slides: Slide[];
  activeIndex: number;
  onSelect: (index: number) => void;
  onDoubleClick?: (index: number) => void;
  itemTitle?: string;
  dimmed?: boolean;
}) {
  return (
    <>
      {groupSlides(slides).map((group, gi) => {
        const color = sectionColor(group.label);
        const grouped = group.slides.length > 1;
        return (
          <div
            key={`${group.sectionKey}-${gi}`}
            className={`shrink-0 rounded-lg border border-outline-variant/50 overflow-hidden bg-surface-container-lowest/40 ${dimmed ? "opacity-50" : ""}`}
            style={{ borderLeftWidth: "3px", borderLeftColor: color }}
          >
            {grouped && (
              <div className="flex items-center justify-between gap-2 px-[var(--c-card-px,12px)] py-1 border-b border-outline-variant/40 bg-surface-container-low/45">
                <span className="font-body-ui text-[length:var(--c-card-title,12px)] font-bold text-on-surface flex items-center gap-1.5 min-w-0 truncate">
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />
                  <span className="truncate">{group.label}</span>
                </span>
                <span className="font-body-ui text-[10.5px] font-medium text-on-surface-variant shrink-0">
                  {group.slides.length} slides
                </span>
              </div>
            )}
            {group.slides.map(({ slide: s, index: i }, si) => {
              const active = i === activeIndex;
              return (
                <div
                  key={i}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelect(i)}
                  onDoubleClick={onDoubleClick ? () => onDoubleClick(i) : undefined}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(i); } }}
                  title={itemTitle}
                  className={`flex items-start gap-[var(--c-card-gap,10px)] px-[var(--c-card-px,12px)] py-[var(--c-card-py,8px)] transition-colors cursor-pointer select-none ${
                    si > 0 ? "border-t border-dashed border-outline-variant/50" : ""
                  } ${active ? "row-selected" : "hover:bg-surface-container-low"}`}
                >
                  <span className={`font-metadata-mono text-[11px] shrink-0 mt-0.5 ${active ? "text-primary font-bold" : "text-on-surface-variant"}`}>
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className={`font-body-ui ${grouped ? "text-[11px] font-semibold" : "text-[length:var(--c-card-title,12px)] font-bold"} ${active ? "text-primary" : grouped ? "text-on-surface-variant" : "text-on-surface"}`}>
                      {grouped ? `Slide ${s.part} of ${s.parts}` : s.label}
                    </p>
                    <p className="font-body-ui text-[length:var(--c-card-text,13px)] leading-snug text-on-surface mt-0.5 whitespace-pre-line">
                      <RichLyricText text={s.text} />
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
