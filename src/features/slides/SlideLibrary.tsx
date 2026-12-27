import { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { DragGhost, useDropToSchedule, type DropZone } from "../../hooks/useDropToSchedule";
import { useAppStore } from "../../store/app";
import { addSlideToPlan } from "../plan/addToPlan";
import type { SlideKind, SlideSummary } from "./api";
import { importDeckFilePath } from "./deckImport";
import { useSlidesLive } from "./liveStore";
import SlideThumb from "./SlideThumb";
import { useSlidesStore } from "./slidesStore";

const KINDS: Record<SlideKind, { label: string; icon: string }> = {
  announcement: { label: "Announcement", icon: "campaign" },
  freeform: { label: "Free-form", icon: "dashboard_customize" },
};
const GRID = "grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]";

export default function SlideLibrary() {
  const { slides, query, setQuery, loading, libraryError, selectedId, select, openEditor, newSlide, refresh, remove } = useSlidesStore();
  const compactness = useAppStore((s) => s.consoleCompactness);
  const thumbWidth = Math.round(70 - (compactness / 100) * 18);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [importingStatus, setImportingStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  async function handleImportDeck() {
    setImportError(null);
    let picked: string | string[] | null;
    try {
      picked = await openDialog({
        multiple: true,
        filters: [{ name: "PowerPoint or PDF", extensions: ["pptx", "pdf"] }],
      });
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
      return;
    }
    const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    if (paths.length === 0) return;
    setImportingStatus("Starting import…");
    try {
      let lastId: number | null = null;
      for (const p of paths) {
        const doc = await importDeckFilePath(p, setImportingStatus);
        if (doc.id !== null) lastId = doc.id;
      }
      await refresh();
      if (lastId !== null) select(lastId);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      setImportingStatus(null);
    }
  }

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { setConfirmDelete(false); }, [selectedId]);

  const selected = slides.find((s) => s.id === selectedId) ?? null;

  const slideDrag = useDropToSchedule<SlideSummary>((slide, zone: DropZone) => {
    if (zone === "plan") void addSlideToPlan(slide);
    else void useSlidesLive.getState().addToSchedule(slide.id);
  });

  function selectAndPreview(id: number) {
    select(id);
    void useSlidesLive.getState().preview(id);
  }

  function openLive(id: number) {
    select(id);
    void useSlidesLive.getState().goLive(id);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (slides.length === 0) return;
    const i = slides.findIndex((r) => r.id === selectedId);
    if (e.key === "ArrowDown") { e.preventDefault(); selectAndPreview(slides[Math.min(slides.length - 1, i + 1)].id); }
    else if (e.key === "ArrowUp") { e.preventDefault(); selectAndPreview(slides[Math.max(0, i - 1)].id); }
    else if (e.key === "Enter" && selectedId !== null) { e.preventDefault(); openLive(selectedId); }
  }

  return (
    <div className="flex flex-1 min-w-0 min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 px-[var(--c-search-mx,12px)] pt-[var(--c-search-mt,10px)] pb-[var(--c-search-mb,8px)] shrink-0">
        <label className="field flex flex-1 min-w-[160px] items-center gap-2 rounded-md px-2.5 h-[var(--c-search-h,34px)]">
          <span className="material-symbols-outlined text-[17px] text-secondary" aria-hidden="true">search</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search slide titles"
            aria-label="Search slide titles"
            className="flex-1 min-w-0 bg-transparent outline-none text-[12.5px] font-body-ui text-on-surface"
          />
        </label>
        <button onClick={() => newSlide("announcement")} className="flex items-center gap-1.5 h-[var(--c-search-h,34px)] px-2.5 rounded-md ctl font-body-ui text-[12px] text-on-surface shrink-0">
          <span className="material-symbols-outlined text-[17px]" aria-hidden="true">campaign</span>
          <span className="hidden sm:inline">New announcement</span>
          <span className="sm:hidden">Announce</span>
        </button>
        <button onClick={() => newSlide("freeform")} className="flex items-center gap-1.5 h-[var(--c-search-h,34px)] px-2.5 rounded-md ctl font-body-ui text-[12px] text-on-surface shrink-0">
          <span className="material-symbols-outlined text-[17px]" aria-hidden="true">dashboard_customize</span>
          <span className="hidden sm:inline">New free-form</span>
          <span className="sm:hidden">Free-form</span>
        </button>
        <button
          onClick={() => void handleImportDeck()}
          disabled={Boolean(importingStatus)}
          title="Import a .pptx or .pdf presentation into Slides"
          className="flex items-center gap-1.5 h-[var(--c-search-h,34px)] px-2.5 rounded-md ctl font-body-ui text-[12px] text-on-surface shrink-0 disabled:opacity-50"
        >
          <span className="material-symbols-outlined text-[17px]" aria-hidden="true">upload_file</span>
          <span className="hidden md:inline">{importingStatus ?? "Import PPTX / PDF"}</span>
          <span className="md:hidden">{importingStatus ? "Importing…" : "Import"}</span>
        </button>
      </div>
      {importError && (
        <p className="px-[var(--c-search-mx,12px)] pb-2 text-[12px] text-error font-body-ui">{importError}</p>
      )}

      <div role="row" className={`${GRID} border-y border-outline-variant bg-surface-container-low/60 shrink-0`}>
        {["Title", "Type", "Modified"].map((h) => (
          <span key={h} className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] font-body-ui text-on-surface border-r border-outline-variant last:border-r-0">{h}</span>
        ))}
      </div>

      <div role="grid" tabIndex={0} onKeyDown={onKeyDown} aria-label="Slides" className="flex-1 min-h-0 overflow-y-auto outline-none">
        {libraryError && <p className="m-4 text-[12px] text-error font-body-ui">{libraryError}</p>}
        {!libraryError && slides.length === 0 && !loading && (
          <p className="m-4 text-[12px] text-on-surface-variant font-body-ui leading-relaxed">
            {query ? "No slides match." : "No slides yet. Create an announcement or a free-form slide above."}
          </p>
        )}
        {slides.map((s) => (
          <Row
            key={s.id}
            slide={s}
            selected={s.id === selectedId}
            thumbWidth={thumbWidth}
            onSelect={() => selectAndPreview(s.id)}
            onOpen={() => openLive(s.id)}
            onPointerDown={(e) => slideDrag.startDrag(e, { item: s, label: s.title, icon: KINDS[s.kind].icon })}
            shouldSuppressClick={() => slideDrag.suppressClickRef.current}
          />
        ))}
      </div>

      <div className="min-h-[var(--c-footer-h,44px)] px-[var(--c-footer-px,12px)] shrink-0 flex flex-wrap items-center gap-1 py-1 border-t border-outline-variant bg-surface-container-lowest/40">
        <button onClick={() => selected && void openEditor(selected.id)} disabled={!selected} title="Edit" className="flex items-center gap-1 px-2 py-1 rounded-md ghost font-body-ui text-[13px] text-on-surface disabled:opacity-30 disabled:pointer-events-none">
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">edit</span><span className="hidden sm:inline">Edit</span>
        </button>
        <button onClick={() => selected && void useSlidesLive.getState().addToSchedule(selected.id)} disabled={!selected} title="Add to schedule" className="flex items-center gap-1 px-2 py-1 rounded-md ghost font-body-ui text-[13px] text-on-surface disabled:opacity-30 disabled:pointer-events-none">
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">playlist_add</span><span className="hidden md:inline">Add to schedule</span>
        </button>
        <button onClick={() => selected && void addSlideToPlan(selected)} disabled={!selected} className="flex items-center gap-1 px-2 py-1 rounded-md ghost font-body-ui text-[13px] text-on-surface disabled:opacity-30 disabled:pointer-events-none" title="Add to the service plan">
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">playlist_add_check</span><span className="hidden md:inline">Add to plan</span>
        </button>
        {confirmDelete ? (
          <>
            <button onClick={() => { if (selected) void remove(selected.id); setConfirmDelete(false); }} className="px-2 py-1 rounded-md font-body-ui text-[13px] bg-error text-on-error">Delete slide</button>
            <button onClick={() => setConfirmDelete(false)} className="px-2 py-1 rounded-md ghost font-body-ui text-[13px] text-on-surface">Keep</button>
          </>
        ) : (
          <button onClick={() => setConfirmDelete(true)} disabled={!selected} title="Delete" className="flex items-center gap-1 px-2 py-1 rounded-md ghost font-body-ui text-[13px] text-on-surface disabled:opacity-30 disabled:pointer-events-none">
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">delete</span><span className="hidden sm:inline">Delete</span>
          </button>
        )}
        <span className="ml-auto sm:flex-1 text-right sm:text-center font-body-ui text-[12px] sm:text-[13px] text-on-surface-variant whitespace-nowrap">
          {slides.length} {slides.length === 1 ? "slide" : "slides"}
        </span>
      </div>
      <DragGhost drag={slideDrag.drag} />
    </div>
  );
}

function Row({
  slide,
  selected,
  thumbWidth,
  onSelect,
  onOpen,
  onPointerDown,
  shouldSuppressClick,
}: {
  slide: SlideSummary;
  selected: boolean;
  thumbWidth: number;
  onSelect: () => void;
  onOpen: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
  shouldSuppressClick: () => boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selected) ref.current?.scrollIntoView({ block: "nearest" }); }, [selected]);
  const kind = KINDS[slide.kind];
  return (
    <div
      ref={ref}
      role="row"
      aria-selected={selected}
      onPointerDown={onPointerDown}
      onClick={(e) => {
        if (e.detail > 1 || shouldSuppressClick()) return;
        onSelect();
      }}
      onDoubleClick={onOpen}
      title="Click to preview · Double-click to send live · Drag to schedule"
      className={`${GRID} cursor-default select-none ${selected ? "row-selected" : "hover:bg-surface-container-low"}`}
    >
      <span className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] flex items-center gap-2 min-w-0">
        <SlideThumb id={slide.id} updatedAt={slide.updated_at} width={thumbWidth} />
        <span className="font-body-ui text-on-surface truncate">{slide.title}</span>
      </span>
      <span className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] font-body-ui text-on-surface-variant truncate flex items-center gap-1.5">
        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">{kind.icon}</span>{kind.label}
      </span>
      <span className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] font-body-ui text-on-surface-variant truncate">{new Date(slide.updated_at).toLocaleDateString()}</span>
    </div>
  );
}
