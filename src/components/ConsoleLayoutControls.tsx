import { useEffect, useRef, useState } from "react";
import {
  BOTTOM_SLOT_INDICES,
  CONSOLE_MODULES,
  TOP_SLOT_INDICES,
  availableModuleIds,
  missingModules,
  slotPositionLabel,
  type ConsoleModuleAlign,
  type ConsoleModuleFill,
  type ConsoleModuleId,
  type ConsoleSlots,
} from "../lib/consoleLayout";

export function ModuleDragGrip({
  label,
  onPointerDown,
}: {
  label: string;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <button
      type="button"
      onPointerDown={onPointerDown}
      title={`Drag ${label} to switch slot position`}
      aria-label={`Drag ${label} to switch position`}
      className="p-0.5 -ml-0.5 rounded text-on-surface-variant/75 hover:text-primary hover:bg-primary/10 touch-none select-none cursor-grab active:cursor-grabbing shrink-0 transition-colors"
    >
      <span className="material-symbols-outlined !text-[15px] leading-none block" aria-hidden="true">
        drag_indicator
      </span>
    </button>
  );
}

export function ModuleRemoveButton({
  label,
  onRemove,
}: {
  label: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onRemove}
      title={`Remove ${label} module`}
      aria-label={`Remove ${label} module`}
      className="p-0.5 rounded-md ghost text-on-surface-variant/75 hover:text-error hover:bg-error/10 shrink-0 transition-colors"
    >
      <span className="material-symbols-outlined !text-[15px] leading-none block" aria-hidden="true">
        close
      </span>
    </button>
  );
}

interface EmptySlotProps {
  slotIndex: number;
  missing: ConsoleModuleId[];
  mergeAskListen: boolean;
  isDropTarget: boolean;
  onAssign: (moduleId: ConsoleModuleId) => void;
}

export function ConsoleEmptySlotCard({
  slotIndex,
  missing,
  mergeAskListen,
  isDropTarget,
  onAssign,
}: EmptySlotProps) {
  const pool = availableModuleIds(mergeAskListen);
  return (
    <div
      data-console-slot={slotIndex}
      className={`flex-1 min-w-0 h-full min-h-[112px] rounded-[var(--c-radius,16px)] border-2 border-dashed p-3 flex flex-col items-center justify-center gap-2 transition-colors ${
        isDropTarget
          ? "border-primary bg-primary/15 ring-2 ring-primary/40"
          : "border-outline-variant/60 bg-surface-container-low/40"
      }`}
    >
      <div className="text-center">
        <p className="font-metadata-mono text-[11px] uppercase tracking-wider text-on-surface-variant">
          Slot {slotIndex + 1} · {slotPositionLabel(slotIndex)}
        </p>
        <p className="font-body-ui text-[12px] text-on-surface-variant/80 mt-0.5">
          {isDropTarget ? "Drop module here" : "Empty slot — drop a module or add one"}
        </p>
      </div>

      {missing.length > 0 ? (
        <div className="flex flex-wrap items-center justify-center gap-1.5 max-w-full">
          {missing.map((id) => {
            const meta = CONSOLE_MODULES[id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => onAssign(id)}
                className="flex items-center gap-1 px-2 py-1 rounded-lg ctl text-[11.5px] font-body-ui font-medium text-on-surface hover:text-primary hover:border-primary/40 transition-colors"
                title={`Add ${meta.label} to ${slotPositionLabel(slotIndex)}`}
              >
                <span className="material-symbols-outlined !text-[14px] text-primary" aria-hidden="true">
                  add
                </span>
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex items-center gap-1.5">
          <select
            aria-label={`Move a module into ${slotPositionLabel(slotIndex)}`}
            defaultValue=""
            onChange={(e) => {
              const val = e.target.value as ConsoleModuleId | "";
              if (val) {
                onAssign(val);
                e.target.value = "";
              }
            }}
            className="field rounded-lg px-2 py-1 text-[11.5px] font-body-ui text-on-surface bg-surface"
          >
            <option value="" disabled>
              Move module here…
            </option>
            {pool.map((id) => (
              <option key={id} value={id}>
                {CONSOLE_MODULES[id].label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

interface ToolbarProps {
  slots: ConsoleSlots;
  fillMode: ConsoleModuleFill;
  align: ConsoleModuleAlign;
  mergeAskListen: boolean;
  editLayout: boolean;
  onToggleEditLayout: () => void;
  onAddModule: (id: ConsoleModuleId, preferredSlot?: number) => void;
  onRemoveSlot: (slotIndex: number) => void;
  onSwapSlots: (slotA: number, slotB: number) => void;
  onAssignSlot: (slotIndex: number, moduleId: ConsoleModuleId | null) => void;
  onSetFillMode: (fill: ConsoleModuleFill) => void;
  onSetAlign: (align: ConsoleModuleAlign) => void;
  onSetMergeAskListen: (merge: boolean) => void;
  onResetLayout: () => void;
  // Narrow-screen module tabs
  narrowModules: { slotIndex: number; moduleId: ConsoleModuleId }[];
  narrowActiveModule: ConsoleModuleId;
  onSelectNarrowModule: (id: ConsoleModuleId) => void;
  narrowTabsHideClass: string;
}

export function ConsoleLayoutBar({
  slots,
  fillMode,
  align,
  mergeAskListen,
  editLayout,
  onToggleEditLayout,
  onAddModule,
  onRemoveSlot,
  onSwapSlots,
  onAssignSlot,
  onSetFillMode,
  onSetAlign,
  onSetMergeAskListen,
  onResetLayout,
  narrowModules,
  narrowActiveModule,
  onSelectNarrowModule,
  narrowTabsHideClass,
}: ToolbarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null);
  const [dragSlot, setDragSlot] = useState<number | null>(null);
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const pool = availableModuleIds(mergeAskListen);
  const missing = missingModules(slots, mergeAskListen);
  const activeCount = pool.length - missing.length;

  useEffect(() => {
    if (!popoverOpen) {
      setSelectedSlot(null);
      return;
    }
    function onDown(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setPopoverOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [popoverOpen]);

  function handleTileClick(slotIndex: number) {
    if (selectedSlot === null) {
      setSelectedSlot(slotIndex);
      return;
    }
    if (selectedSlot !== slotIndex) {
      onSwapSlots(selectedSlot, slotIndex);
    }
    setSelectedSlot(null);
  }

  function renderSlotTile(slotIndex: number) {
    const modId = slots[slotIndex];
    const meta = modId ? CONSOLE_MODULES[modId] : null;
    const isSelected = selectedSlot === slotIndex;
    const isDropTarget = hoverSlot === slotIndex && dragSlot !== null && dragSlot !== slotIndex;

    return (
      <div
        key={slotIndex}
        draggable={!!modId}
        onDragStart={(e) => {
          setDragSlot(slotIndex);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", String(slotIndex));
        }}
        onDragEnd={() => {
          setDragSlot(null);
          setHoverSlot(null);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (hoverSlot !== slotIndex) setHoverSlot(slotIndex);
        }}
        onDragLeave={() => {
          if (hoverSlot === slotIndex) setHoverSlot(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const fromRaw = dragSlot ?? Number(e.dataTransfer.getData("text/plain"));
          if (Number.isInteger(fromRaw) && fromRaw >= 0 && fromRaw < 6 && fromRaw !== slotIndex) {
            onSwapSlots(fromRaw, slotIndex);
          }
          setDragSlot(null);
          setHoverSlot(null);
          setSelectedSlot(null);
        }}
        className={`relative rounded-xl border p-2 transition-all flex flex-col gap-1.5 select-none ${
          isDropTarget
            ? "border-primary bg-primary/15 ring-2 ring-primary/40"
            : isSelected
              ? "border-primary bg-primary/10 ring-2 ring-primary/35"
              : meta
                ? "border-outline-variant/70 bg-surface-container-low hover:border-primary/40"
                : "border-dashed border-outline-variant/60 bg-surface/40"
        }`}
      >
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={() => handleTileClick(slotIndex)}
            className="min-w-0 flex-1 flex items-center gap-1.5 text-left"
            title={
              selectedSlot === null
                ? "Click to select this slot, then click another slot to swap"
                : selectedSlot === slotIndex
                  ? "Cancel selection"
                  : `Swap ${slotPositionLabel(selectedSlot)} with ${slotPositionLabel(slotIndex)}`
            }
          >
            <span
              className={`material-symbols-outlined !text-[15px] shrink-0 ${
                meta ? "text-primary" : "text-on-surface-variant/50"
              }`}
              aria-hidden="true"
            >
              {meta ? meta.icon : "add_box"}
            </span>
            <span className={`font-body-ui text-[12px] font-semibold truncate ${meta ? "text-on-surface" : "text-on-surface-variant"}`}>
              {meta ? meta.label : "Empty"}
            </span>
          </button>

          {meta && (
            <button
              type="button"
              onClick={() => {
                onRemoveSlot(slotIndex);
                if (selectedSlot === slotIndex) setSelectedSlot(null);
              }}
              title={`Remove ${meta.label}`}
              aria-label={`Remove ${meta.label} from ${slotPositionLabel(slotIndex)}`}
              className="p-0.5 rounded text-on-surface-variant hover:text-error hover:bg-error/10 transition-colors shrink-0"
            >
              <span className="material-symbols-outlined !text-[14px] leading-none block">close</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-1">
          <span className="font-metadata-mono text-[10px] text-on-surface-variant/80">
            {slotPositionLabel(slotIndex)}
          </span>
          <select
            aria-label={`Choose module for ${slotPositionLabel(slotIndex)}`}
            value={modId ?? ""}
            onChange={(e) => {
              const val = e.target.value as ConsoleModuleId | "";
              onAssignSlot(slotIndex, val === "" ? null : val);
              setSelectedSlot(null);
            }}
            className="max-w-[92px] rounded px-1 py-0.5 text-[10.5px] font-body-ui bg-surface border border-outline-variant/60 text-on-surface-variant hover:text-on-surface truncate"
          >
            <option value="">Empty</option>
            {pool.map((id) => (
              <option key={id} value={id}>
                {CONSOLE_MODULES[id].label}
              </option>
            ))}
          </select>
        </div>
      </div>
    );
  }

  if (!editLayout) {
    if (narrowModules.length <= 1) return null;
    return (
      <div className={`${narrowTabsHideClass} shrink-0 flex items-center gap-1 overflow-x-auto rounded-xl panel p-1`}>
        {narrowModules.map(({ moduleId }) => {
          const meta = CONSOLE_MODULES[moduleId];
          const active = narrowActiveModule === moduleId;
          return (
            <button
              key={moduleId}
              type="button"
              onClick={() => onSelectNarrowModule(moduleId)}
              className={`flex-1 min-w-[72px] flex items-center justify-center gap-1 px-2 py-1 rounded-lg font-body-ui text-[11.5px] font-semibold whitespace-nowrap transition-colors ${
                active ? "bg-primary text-on-primary shadow-xs" : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              <span className="material-symbols-outlined !text-[14px]" aria-hidden="true">
                {meta.icon}
              </span>
              <span className="truncate">{meta.shortLabel}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="shrink-0 flex items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 rounded-xl panel border border-primary/30">
      {/* Edit-mode hint + quick restore chips */}
      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
        {missing.length > 0 ? (
          <>
            <span className="font-body-ui text-[11px] font-semibold text-primary shrink-0">
              Add removed:
            </span>
            {missing.map((id) => {
              const meta = CONSOLE_MODULES[id];
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onAddModule(id)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded-md ctl text-[11px] font-body-ui font-medium text-on-surface hover:text-primary transition-colors"
                  title={`Add ${meta.label} back to the console`}
                >
                  <span className="material-symbols-outlined !text-[13px] text-primary" aria-hidden="true">
                    add
                  </span>
                  <span>{meta.label}</span>
                </button>
              );
            })}
          </>
        ) : (
          <span className="font-body-ui text-[11.5px] text-on-surface-variant">
            <strong className="text-primary font-semibold">Editing slots ({activeCount}/{pool.length}):</strong> Drag a module header onto another slot to swap positions, or click × to remove.
          </span>
        )}
      </div>

      {/* Right: quick Merge/Separate + Fill/Fixed + Alignment + Layout Popover + Done */}
      <div className="flex items-center gap-1.5 ml-auto shrink-0">
        {/* Merge vs Separate Ask & Listen quick toggle */}
        <button
          type="button"
          onClick={() => onSetMergeAskListen(!mergeAskListen)}
          aria-pressed={mergeAskListen}
          title={mergeAskListen
            ? "Ask Scripture & Live Listen are merged in 1 slot. Click to separate into 2 modules."
            : "Ask Scripture & Live Listen are separate modules. Click to merge into 1 tabbed module."}
          className={`hidden md:flex items-center gap-1 px-2 py-1 rounded-lg border font-body-ui text-[11px] font-semibold transition-colors ${
            mergeAskListen
              ? "border-primary/45 bg-primary/10 text-primary"
              : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
          }`}
        >
          <span className="material-symbols-outlined !text-[14px]" aria-hidden="true">
            {mergeAskListen ? "call_split" : "call_merge"}
          </span>
          <span>{mergeAskListen ? "Merged Ask/Listen" : "Separate Ask/Listen"}</span>
        </button>

        {/* Spacing mode toggle */}
        <div
          role="group"
          aria-label="Module spacing mode"
          className="hidden sm:flex items-center p-0.5 rounded-lg bg-surface-container-low border border-outline-variant/60"
        >
          <button
            type="button"
            onClick={() => onSetFillMode("fill")}
            aria-pressed={fillMode === "fill"}
            title="Expand active modules to fill available row space"
            className={`px-2 py-0.5 rounded-md font-body-ui text-[11px] font-semibold transition-colors ${
              fillMode === "fill"
                ? "bg-primary text-on-primary shadow-xs"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            Fill
          </button>
          <button
            type="button"
            onClick={() => onSetFillMode("fixed")}
            aria-pressed={fillMode === "fixed"}
            title="Keep slot widths and align modules left, center, or right"
            className={`px-2 py-0.5 rounded-md font-body-ui text-[11px] font-semibold transition-colors ${
              fillMode === "fixed"
                ? "bg-primary text-on-primary shadow-xs"
                : "text-on-surface-variant hover:text-on-surface"
            }`}
          >
            Fixed
          </button>
        </div>

        {/* Alignment controls (shown when Fixed slot width is active) */}
        {fillMode === "fixed" && (
          <div
            role="group"
            aria-label="Module alignment"
            className="hidden sm:flex items-center p-0.5 rounded-lg bg-surface-container-low border border-outline-variant/60"
          >
            {(
              [
                { id: "left", icon: "format_align_left", label: "Align left" },
                { id: "center", icon: "format_align_center", label: "Align center" },
                { id: "right", icon: "format_align_right", label: "Align right" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSetAlign(opt.id)}
                aria-pressed={align === opt.id}
                title={opt.label}
                aria-label={opt.label}
                className={`p-1 rounded-md transition-colors ${
                  align === opt.id
                    ? "bg-primary text-on-primary shadow-xs"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <span className="material-symbols-outlined !text-[14px] leading-none block" aria-hidden="true">
                  {opt.icon}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Layout Popover trigger */}
        <div ref={popoverRef} className="relative">
          <button
            type="button"
            onClick={() => setPopoverOpen((v) => !v)}
            aria-expanded={popoverOpen}
            title="Configure 6-slot layout, spacing, and alignment"
            className={`flex items-center gap-1 px-2 py-1 rounded-lg border font-body-ui text-[11px] font-semibold transition-colors ${
              popoverOpen
                ? "border-primary/50 bg-primary/15 text-primary"
                : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
            }`}
          >
            <span className="material-symbols-outlined !text-[14px]" aria-hidden="true">
              dashboard_customize
            </span>
            <span>6-Slot Map</span>
          </button>

          {popoverOpen && (
            <div className="absolute right-0 top-full mt-1.5 z-50 w-[min(430px,calc(100vw-2rem))] glass glass-strong rounded-2xl border border-outline-variant/80 shadow-2xl p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-body-ui text-[13px] font-bold text-on-surface">
                    Console Layout · 6 Slots
                  </h3>
                  <p className="font-body-ui text-[11px] text-on-surface-variant">
                    {selectedSlot !== null
                      ? `Selected ${slotPositionLabel(selectedSlot)} — click another slot to swap`
                      : "Drag tiles, click two slots to swap, or use the dropdowns"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onResetLayout();
                    setSelectedSlot(null);
                  }}
                  className="px-2 py-1 rounded-lg ctl text-[11px] font-body-ui font-semibold text-on-surface-variant hover:text-primary shrink-0"
                  title="Restore default 3-up / 3-down layout"
                >
                  Reset
                </button>
              </div>

              {/* 3 Up */}
              <div className="space-y-1.5">
                <p className="font-metadata-mono text-[10px] uppercase tracking-wider text-on-surface-variant">
                  Top Row (3 up)
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {TOP_SLOT_INDICES.map(renderSlotTile)}
                </div>
              </div>

              {/* 3 Down */}
              <div className="space-y-1.5">
                <p className="font-metadata-mono text-[10px] uppercase tracking-wider text-on-surface-variant">
                  Bottom Row (3 down)
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {BOTTOM_SLOT_INDICES.map(renderSlotTile)}
                </div>
              </div>

              {/* Quick Add for removed modules */}
              {missing.length > 0 && (
                <div className="pt-2 border-t border-outline-variant/60 space-y-1.5">
                  <p className="font-body-ui text-[11px] font-semibold text-on-surface-variant">
                    Add removed module
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {missing.map((id) => {
                      const meta = CONSOLE_MODULES[id];
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => onAddModule(id)}
                          className="flex items-center gap-1 px-2 py-1 rounded-lg ctl text-[11.5px] font-body-ui font-medium text-on-surface hover:text-primary"
                        >
                          <span className="material-symbols-outlined !text-[14px] text-primary" aria-hidden="true">
                            add
                          </span>
                          <span>{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Spacing, Alignment & Ask/Listen mode settings */}
              <div className="pt-2 border-t border-outline-variant/60 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-body-ui text-[12px] font-semibold text-on-surface block">
                      Ask &amp; Listen
                    </span>
                    <span className="font-body-ui text-[10.5px] text-on-surface-variant">
                      {mergeAskListen ? "Combined in one tabbed slot" : "Two separate slots"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onSetMergeAskListen(false)}
                      className={`px-2.5 py-1 rounded-md text-[11.5px] font-body-ui font-semibold transition-colors ${
                        !mergeAskListen ? "btn-primary" : "ctl text-on-surface-variant hover:text-on-surface"
                      }`}
                    >
                      Separated
                    </button>
                    <button
                      type="button"
                      onClick={() => onSetMergeAskListen(true)}
                      className={`px-2.5 py-1 rounded-md text-[11.5px] font-body-ui font-semibold transition-colors ${
                        mergeAskListen ? "btn-primary" : "ctl text-on-surface-variant hover:text-on-surface"
                      }`}
                    >
                      Merged
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="font-body-ui text-[12px] font-semibold text-on-surface">
                    Module spacing
                  </span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: "fill", label: "Fill space" },
                        { id: "fixed", label: "Fixed slots" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSetFillMode(opt.id)}
                        className={`px-2.5 py-1 rounded-md text-[11.5px] font-body-ui font-semibold transition-colors ${
                          fillMode === opt.id ? "btn-primary" : "ctl text-on-surface-variant hover:text-on-surface"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-body-ui text-[12px] font-semibold text-on-surface block">
                      Alignment
                    </span>
                    <span className="font-body-ui text-[10.5px] text-on-surface-variant">
                      {fillMode === "fill" ? "Switch to Fixed slots to align open space" : "Places modules within open row space"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: "left", icon: "format_align_left", label: "Left" },
                        { id: "center", icon: "format_align_center", label: "Center" },
                        { id: "right", icon: "format_align_right", label: "Right" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={fillMode === "fill"}
                        onClick={() => onSetAlign(opt.id)}
                        title={opt.label}
                        aria-label={`Align ${opt.label}`}
                        className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] font-body-ui font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                          align === opt.id && fillMode === "fixed"
                            ? "btn-primary"
                            : "ctl text-on-surface-variant hover:text-on-surface"
                        }`}
                      >
                        <span className="material-symbols-outlined !text-[14px]" aria-hidden="true">
                          {opt.icon}
                        </span>
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleEditLayout}
          title="Finish editing console modules"
          className="flex items-center gap-1 px-2.5 py-1 rounded-lg btn-primary font-body-ui text-[11px] font-bold shrink-0"
        >
          <span className="material-symbols-outlined !text-[14px]" aria-hidden="true">
            check
          </span>
          <span>Done</span>
        </button>
      </div>
    </div>
  );
}
