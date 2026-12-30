import { useRef, useState } from "react";
import { useAppStore, itemEndVerse, serviceItemLabel, type ServiceItem } from "../store/app";
import type { PresentationItemOverride, PresentationTheme } from "../lib/tauri";
import Dropdown from "./Dropdown";

export default function ServiceOrderPanel() {
  const {
    serviceOrder,
    setServiceOrderOpen,
    removeFromServiceOrder,
    reorderServiceOrder,
    clearServiceOrder,
    requestPreview,
    setView,
    currentRef,
    presentationThemes,
    updateServiceItemOverride,
  } = useAppStore();

  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const [overrideOpenId, setOverrideOpenId] = useState<string | null>(null);
  const dragNodeRef = useRef<HTMLDivElement | null>(null);

  function navigateTo(item: ServiceItem) {
    // Only shown while presenting, where the current verse is the live one: preview it, never send it.
    requestPreview({ book: item.book, chapter: item.chapter, verse: item.verse });
    setView("live");
    setServiceOrderOpen(false);
  }

  // An item is "active" if the reader is currently on that exact verse+module (or within its range)
  function isActive(item: ServiceItem) {
    const end = itemEndVerse(item);
    return (
      item.book === currentRef.book &&
      item.chapter === currentRef.chapter &&
      currentRef.verse >= item.verse &&
      currentRef.verse <= end
    );
  }

  // ── Drag-to-reorder via pointer events ───────────────────────────────────
  function onDragHandlePointerDown(e: React.PointerEvent, idx: number) {
    e.preventDefault();
    setDragIdx(idx);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onItemPointerEnter(idx: number) {
    if (dragIdx !== null && idx !== dragIdx) setOverIdx(idx);
  }

  function onPointerUp() {
    if (dragIdx !== null && overIdx !== null && dragIdx !== overIdx) {
      reorderServiceOrder(dragIdx, overIdx);
    }
    setDragIdx(null);
    setOverIdx(null);
  }

  const empty = serviceOrder.length === 0;

  return (
    <aside className="w-full glass glass-strong rounded-3xl flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 shrink-0">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px] text-primary">queue_play_next</span>
          <span className="font-headline-sm text-headline-sm text-on-surface">Service Queue</span>
        </div>
        <div className="flex items-center gap-1">
          {!empty && (
            <button
              onClick={clearServiceOrder}
              className="p-1.5 rounded text-secondary hover:text-error hover:bg-error-container transition-colors"
              title="Clear all" aria-label="Clear all"
            >
              <span className="material-symbols-outlined text-[18px]">delete_sweep</span>
            </button>
          )}
          <button
            onClick={() => setServiceOrderOpen(false)}
            className="p-1.5 rounded text-secondary hover:bg-surface-container-low transition-colors"
            title="Close"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
      </div>

      {/* Item list */}
      <div
        className="flex-1 overflow-y-auto"
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        {empty ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
            <span className="material-symbols-outlined text-[40px] text-on-surface-variant opacity-40">
              queue_play_next
            </span>
            <p className="font-body-ui text-[13px] text-on-surface-variant leading-relaxed">
              Hover over any verse and click{" "}
              <span className="material-symbols-outlined text-[13px] align-middle">playlist_add</span>{" "}
              to add it to the service queue.
            </p>
          </div>
        ) : (
          <ul className="py-2">
            {serviceOrder.map((item, idx) => (
              <ServiceCard
                key={item.id}
                item={item}
                index={idx}
                active={isActive(item)}
                isDragging={dragIdx === idx}
                isOver={overIdx === idx}
                onNavigate={() => navigateTo(item)}
                onRemove={() => removeFromServiceOrder(item.id)}
                overrideOpen={overrideOpenId === item.id}
                onToggleOverride={() => setOverrideOpenId((open) => open === item.id ? null : item.id)}
                onUpdateOverride={(presentation_override) => updateServiceItemOverride(item.id, presentation_override)}
                presentationThemes={presentationThemes}
                onPointerEnter={() => onItemPointerEnter(idx)}
                onDragHandlePointerDown={(e) => onDragHandlePointerDown(e, idx)}
                dragNodeRef={dragIdx === idx ? dragNodeRef : undefined}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Footer */}
      <div className="shrink-0 px-4 py-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-metadata-mono text-[12px] text-on-surface-variant">
            {serviceOrder.length} {serviceOrder.length === 1 ? "verse" : "verses"}
          </span>
          {!empty && (
            <button
              className="px-1.5 py-1 -my-1 rounded-md font-metadata-mono text-[12px] text-secondary ghost"
              onClick={() => {
                const text = serviceOrder
                  .map((it) => `${serviceItemLabel(it)}  ${it.text}`)
                  .join("\n");
                navigator.clipboard.writeText(text).catch(() => {});
              }}
              title="Copy all to clipboard"
            >
              Copy list
            </button>
          )}
        </div>
        <button
          disabled={empty}
          onClick={() => { setView("live"); setServiceOrderOpen(false); }}
          title="Open the Live Show console with this queue"
          className={`w-full py-2.5 rounded-lg font-body-ui text-[13px] font-semibold transition-colors flex items-center justify-center gap-2 ${
            empty
              ? "field text-on-surface-variant cursor-not-allowed"
              : "btn-primary"
          }`}
        >
          <span className="material-symbols-outlined text-[18px]">slideshow</span>
          Present
        </button>
      </div>
    </aside>
  );
}

// ── Individual item card ──────────────────────────────────────────────────────

function ServiceCard({
  item,
  index,
  active,
  isDragging,
  isOver,
  onNavigate,
  onRemove,
  overrideOpen,
  onToggleOverride,
  onUpdateOverride,
  presentationThemes,
  onPointerEnter,
  onDragHandlePointerDown,
  dragNodeRef,
}: {
  item: ServiceItem;
  index: number;
  active: boolean;
  isDragging: boolean;
  isOver: boolean;
  onNavigate: () => void;
  onRemove: () => void;
  overrideOpen: boolean;
  onToggleOverride: () => void;
  onUpdateOverride: (presentation_override: PresentationItemOverride | null) => void;
  presentationThemes: PresentationTheme[];
  onPointerEnter: () => void;
  onDragHandlePointerDown: (e: React.PointerEvent) => void;
  dragNodeRef?: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <li
      ref={dragNodeRef as React.RefObject<HTMLLIElement> | undefined}
      onPointerEnter={onPointerEnter}
      className={`group relative mx-2 mb-1 rounded-md border border-transparent transition-all ${
        isDragging
          ? "opacity-40 row-selected"
          : isOver
          ? "row-selected"
          : active
          ? "row-selected"
          : "border-transparent bg-surface hover:bg-surface-container-low border-outline-variant/0 hover:border-outline-variant/50"
      }`}
    >
      {/* Drop indicator */}
      {isOver && !active && (
        <div className="absolute -top-0.5 left-3 right-3 h-0.5 bg-primary rounded-full" />
      )}

      <div className="flex items-start gap-2 px-2 py-2.5">
        {/* Drag handle */}
        <button
          className="mt-0.5 p-1 rounded text-on-surface-variant hover:text-on-surface-variant cursor-grab active:cursor-grabbing touch-none shrink-0"
          onPointerDown={onDragHandlePointerDown}
          title="Drag to reorder" aria-label="Drag to reorder"
        >
          <span className="material-symbols-outlined text-[16px]">drag_indicator</span>
        </button>

        {/* Content — clicking navigates */}
        <button
          className="flex-1 min-w-0 text-left"
          onClick={onNavigate}
          title="Go to verse"
        >
          <div className="flex items-baseline gap-1.5">
            <span className="font-metadata-mono text-[12px] text-on-surface-variant shrink-0">
              {index + 1}
            </span>
            <span className={`font-body-ui text-[13px] font-semibold leading-tight ${active ? "text-primary" : "text-on-surface"}`}>
              {serviceItemLabel(item)}
            </span>
            <span className="font-metadata-mono text-[12px] text-on-surface-variant truncate">
              {item.module}
            </span>
          </div>
          <p className="font-body-ui text-[12px] text-on-surface-variant leading-snug mt-0.5 line-clamp-2 text-left">
            {item.text}
          </p>
        </button>

        <button
          onClick={(event) => { event.stopPropagation(); onToggleOverride(); }}
          className={`mt-0.5 p-0.5 rounded transition-all shrink-0 ${item.presentation_override ? "text-primary opacity-100" : "text-secondary opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-surface-container"}`}
          title="Presentation overrides"
          aria-label="Presentation overrides"
        >
          <span className="material-symbols-outlined text-[16px]">tune</span>
        </button>

        {/* Remove */}
        <button
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          className="mt-0.5 p-0.5 rounded text-secondary/70 hover:text-error hover:bg-error-container transition-colors shrink-0"
          title="Delete from schedule"
          aria-label="Delete from schedule"
        >
          <span className="material-symbols-outlined text-[16px]">delete</span>
        </button>
      </div>
      {overrideOpen && <ItemOverrideEditor item={item} themes={presentationThemes} onChange={onUpdateOverride} />}
    </li>
  );
}

function ItemOverrideEditor({ item, themes, onChange }: { item: ServiceItem; themes: PresentationTheme[]; onChange: (value: PresentationItemOverride | null) => void }) {
  const value = item.presentation_override ?? {};
  const update = (patch: Partial<PresentationItemOverride>) => onChange({ ...value, ...patch });
  const customBoxes = value.verse_box_x !== undefined;
  const updateCustomBoxes = (enabled: boolean) => onChange(enabled
    ? { ...value, verse_box_x: 10, verse_box_y: 24, verse_box_width: 80, verse_box_height: 48, reference_box_x: 10, reference_box_y: 76, reference_box_width: 80, reference_box_height: 10 }
    : Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith("verse_box_") && !key.startsWith("reference_box_"))) as PresentationItemOverride);

  return <div className="border-t border-outline-variant bg-surface-container-low px-3 py-3 space-y-3">
    <div className="flex items-center justify-between gap-2"><p className="font-body-ui font-medium text-[12px] text-primary">Item presentation overrides</p><button onClick={() => onChange(null)} className="text-[12px] font-body-ui text-secondary hover:text-error">Clear overrides</button></div>
    <div className="block">
      <span className="field-label">Base theme</span>
      <Dropdown
        size="compact"
        value={value.theme_id ?? ""}
        onChange={(theme_id) => update({ theme_id: theme_id || undefined })}
        ariaLabel="Base theme"
        options={[
          { value: "", label: "Inherit active theme" },
          ...themes.map((theme) => ({ value: theme.id, label: theme.name })),
        ]}
      />
    </div>
    <OverrideRange label="Text scale" value={value.font_scale ?? 1} min={0.7} max={1.5} step={0.05} format={(number) => `${Math.round(number * 100)}%`} onChange={(font_scale) => update({ font_scale })} />
    <div className="block">
      <span className="field-label">Reference position</span>
      <Dropdown
        size="compact"
        value={value.reference_position ?? ""}
        onChange={(pos) => update({ reference_position: (pos || undefined) as PresentationItemOverride["reference_position"] })}
        ariaLabel="Reference position"
        options={[
          { value: "", label: "Inherit theme" },
          ...(["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"] as const).map((position) => ({
            value: position,
            label: position.replace("-", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
          })),
        ]}
      />
    </div>
    <div className="grid grid-cols-2 gap-2">
      <div className="block">
        <span className="field-label">Transition</span>
        <Dropdown
          size="compact"
          value={value.transition_type ?? ""}
          onChange={(t) => update({ transition_type: (t || undefined) as PresentationItemOverride["transition_type"] })}
          ariaLabel="Transition"
          options={[
            { value: "", label: "Inherit" },
            { value: "fade", label: "Fade" },
            { value: "slide", label: "Slide up" },
            { value: "none", label: "None" },
          ]}
        />
      </div>
      <OverrideRange label="Duration" value={value.transition_duration ?? 300} min={0} max={1200} step={50} format={(number) => number ? `${number}ms` : "Instant"} onChange={(transition_duration) => update({ transition_duration })} />
    </div>
    <label className="flex items-center justify-between gap-3 font-body-ui text-[12px] text-on-surface"><span>Auto-fit this verse</span><input type="checkbox" checked={value.auto_layout ?? true} onChange={(event) => update({ auto_layout: event.target.checked })} className="accent-primary" /></label>
    <label className="flex items-center justify-between gap-3 font-body-ui text-[12px] text-on-surface"><span>Custom text boxes</span><input type="checkbox" checked={customBoxes} onChange={(event) => updateCustomBoxes(event.target.checked)} className="accent-primary" /></label>
    {customBoxes && <div className="grid grid-cols-2 gap-x-3 gap-y-2"><OverrideRange label="Verse left" value={value.verse_box_x ?? 10} min={0} max={80} step={1} format={(number) => `${number}%`} onChange={(verse_box_x) => update({ verse_box_x })} /><OverrideRange label="Verse top" value={value.verse_box_y ?? 24} min={0} max={80} step={1} format={(number) => `${number}%`} onChange={(verse_box_y) => update({ verse_box_y })} /><OverrideRange label="Verse width" value={value.verse_box_width ?? 80} min={20} max={100} step={1} format={(number) => `${number}%`} onChange={(verse_box_width) => update({ verse_box_width })} /><OverrideRange label="Verse height" value={value.verse_box_height ?? 48} min={18} max={100} step={1} format={(number) => `${number}%`} onChange={(verse_box_height) => update({ verse_box_height })} /><OverrideRange label="Label left" value={value.reference_box_x ?? 10} min={0} max={80} step={1} format={(number) => `${number}%`} onChange={(reference_box_x) => update({ reference_box_x })} /><OverrideRange label="Label top" value={value.reference_box_y ?? 76} min={0} max={90} step={1} format={(number) => `${number}%`} onChange={(reference_box_y) => update({ reference_box_y })} /><OverrideRange label="Label width" value={value.reference_box_width ?? 80} min={16} max={100} step={1} format={(number) => `${number}%`} onChange={(reference_box_width) => update({ reference_box_width })} /><OverrideRange label="Label height" value={value.reference_box_height ?? 10} min={8} max={40} step={1} format={(number) => `${number}%`} onChange={(reference_box_height) => update({ reference_box_height })} /></div>}
    <p className="font-body-ui text-[12px] leading-relaxed text-on-surface-variant">Only values set here override the selected theme for {item.book} {item.chapter}:{item.verse}.</p>
  </div>;
}

function OverrideRange({ label, value, min, max, step, format, onChange }: { label: string; value: number; min: number; max: number; step: number; format: (value: number) => string; onChange: (value: number) => void }) {
  return <label className="block"><span className="field-label flex justify-between gap-2"><span>{label}</span><span>{format(value)}</span></span><input className="w-full accent-primary" type="range" value={value} min={min} max={max} step={step} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}
