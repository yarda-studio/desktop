import { useEffect, useMemo, useRef, useState } from "react";
import Dropdown from "../../components/Dropdown";
import { useDialogA11y } from "../../hooks/useDialogA11y";
import { forPlatform } from "../../lib/platform";
import DetailsPane, { PlayOrderPane } from "./DetailsPane";
import PasteLyrics from "./PasteLyrics";
import SlideCanvas from "./SlideCanvas";
import WordsPane, { type WordsPaneHandle } from "./WordsPane";
import { isBool, isLines, MAX_LINES_KEY, usePref } from "./prefs";
import { sectionColor } from "./sections";
import { buildSlides, DEFAULT_MAX_LINES, MAX_LINES, MIN_LINES, slideIndexForBlock } from "./slides";
import { selectCanRedo, selectCanUndo, selectDirty, useSongsStore } from "./songsStore";
import { activeTeamCapabilities } from "./teamSongs";

type EditorTab = "words" | "paste";
type InspectorTab = "details" | "order" | "slide";

export default function SongEditorDialog() {
  const draft = useSongsStore((s) => s.draft);
  const dirty = useSongsStore(selectDirty);
  const canUndo = useSongsStore(selectCanUndo);
  const canRedo = useSongsStore(selectCanRedo);
  const saving = useSongsStore((s) => s.saving);
  const saveError = useSongsStore((s) => s.saveError);
  const { update, undo, redo, apply, ok, cancel } = useSongsStore.getState();
  const teamCaps = activeTeamCapabilities();

  const [leftTab, setLeftTab] = useState<EditorTab>("words");
  const [rightTab, setRightTab] = useState<InspectorTab>("details");
  const [mobilePane, setMobilePane] = useState<"editor" | "inspector">("editor");
  const [selected, setSelected] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [maxLines, setMaxLines] = usePref(MAX_LINES_KEY, DEFAULT_MAX_LINES, isLines);
  const [showCopyright, setShowCopyright] = usePref("scriptura.songs.showCopyright", true, isBool);
  const [activeFormats, setActiveFormats] = useState({ italic: false, underline: false });
  const wordsRef = useRef<WordsPaneHandle>(null);

  const slides = useMemo(
    () => (draft ? buildSlides(draft, maxLines) : []),
    [draft?.sections, draft?.arrangement, maxLines], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const index = Math.min(selected, Math.max(0, slides.length - 1));
  const slide = slides[index] ?? null;

  function requestCancel() {
    if (dirty) setConfirmDiscard(true);
    else cancel();
  }

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, !!draft, requestCancel);

  // Intercept Cmd/Ctrl+Z (undo) and Cmd/Ctrl+Y or Cmd/Ctrl+Shift+Z (redo) at the
  // window capture phase so controlled inputs, slide splits, and deleted sections undo cleanly.
  useEffect(() => {
    if (!draft || confirmDiscard) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-local-undo="true"]')) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        undo();
      } else if ((key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        redo();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [draft, confirmDiscard, undo, redo]);

  if (!draft) return null;

  const isNew = draft.id === null;

  return (
    <div
      className="motion-backdrop fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-0 sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && requestCancel()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Song Editor"
        className="w-screen h-dvh sm:w-[min(1180px,95vw)] sm:h-[min(820px,93dvh)] flex flex-col glass glass-strong rounded-none sm:rounded-3xl overflow-hidden"
      >
        {/* Header: Title prominent on left, status/scope & close on right */}
        <header className="flex flex-wrap items-center gap-2.5 px-4 sm:px-5 py-3 border-b border-outline-variant shrink-0">
          <div className="flex items-center gap-2 flex-1 min-w-[200px] max-w-lg">
            <span className="material-symbols-outlined text-[20px] text-primary shrink-0">music_note</span>
            <input
              value={draft.title}
              onChange={(e) => update({ title: e.target.value }, "title")}
              placeholder="Song title"
              autoFocus={isNew}
              aria-label="Song title"
              className="field flex-1 min-w-0 rounded-lg h-9 px-3 font-body-ui text-[14.5px] font-medium text-on-surface outline-none"
            />
            <button
              type="button"
              onClick={() => update({ favourite: !draft.favourite })}
              aria-pressed={draft.favourite}
              title={draft.favourite ? "Remove from favourites" : "Add to favourites"}
              className="ghost p-1.5 rounded-lg text-secondary shrink-0"
            >
              <span
                className={`material-symbols-outlined text-[21px] ${draft.favourite ? "text-primary" : ""}`}
                style={{ fontVariationSettings: `'FILL' ${draft.favourite ? 1 : 0}` }}
              >
                star
              </span>
            </button>
          </div>

          <div className="ml-auto flex items-center gap-2 shrink-0">
            {dirty && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-300 font-body-ui text-[11px] font-semibold">
                Unsaved
              </span>
            )}

            <div role="group" aria-label="Undo and redo" className="flex ctl rounded-lg overflow-hidden shrink-0">
              <button
                type="button"
                onClick={undo}
                disabled={!canUndo}
                title={forPlatform("Undo (Ctrl+Z)")}
                aria-label="Undo"
                className="px-2 py-1 hover:bg-on-surface/10 disabled:pointer-events-none disabled:opacity-30"
              >
                <span className="material-symbols-outlined !text-[18px]" aria-hidden="true">undo</span>
              </button>
              <button
                type="button"
                onClick={redo}
                disabled={!canRedo}
                title={forPlatform("Redo (Ctrl+Y)")}
                aria-label="Redo"
                className="px-2 py-1 hover:bg-on-surface/10 disabled:pointer-events-none disabled:opacity-30"
              >
                <span className="material-symbols-outlined !text-[18px]" aria-hidden="true">redo</span>
              </button>
            </div>

            {teamCaps.canWrite && teamCaps.orgId && isNew && (
              <div className="flex items-center rounded-lg border border-outline-variant overflow-hidden text-[12px] font-body-ui">
                <button
                  type="button"
                  onClick={() => update({ org_id: null })}
                  className={`px-2.5 py-1 transition-colors ${!draft.org_id ? "btn-primary" : "text-on-surface-variant hover:bg-surface-container-low"}`}
                >
                  Personal
                </button>
                <button
                  type="button"
                  onClick={() => update({ org_id: teamCaps.orgId })}
                  className={`px-2.5 py-1 transition-colors flex items-center gap-1 ${draft.org_id ? "btn-primary" : "text-on-surface-variant hover:bg-surface-container-low"}`}
                >
                  <span className="material-symbols-outlined text-[14px]">groups</span>
                  {teamCaps.orgName ?? "Team"}
                </button>
              </div>
            )}

            {draft.org_id && !isNew && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-primary/10 text-primary text-[11.5px] font-body-ui font-semibold">
                <span className="material-symbols-outlined text-[13px]">groups</span>
                {teamCaps.orgName ?? "Team"}
              </span>
            )}

            <button
              type="button"
              onClick={requestCancel}
              aria-label="Close"
              className="p-1.5 rounded-lg text-secondary hover:text-primary transition-colors"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>
        </header>

        {/* Mobile / tablet pane switcher */}
        <div role="tablist" aria-label="Editor view" className="lg:hidden flex shrink-0 border-b border-outline-variant">
          {([
            ["editor", "Lyrics & Slides"],
            ["inspector", "Preview & Details"],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mobilePane === id}
              onClick={() => setMobilePane(id)}
              className={`flex-1 py-2 font-body-ui text-[13px] border-b-2 transition-colors ${
                mobilePane === id ? "border-primary text-primary font-semibold" : "border-transparent text-on-surface-variant"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Main 2-column workspace: Wide Lyrics Editor (left) + Live Preview & Inspector (right) */}
        <div className="flex flex-1 min-h-0">
          {/* Left: Lyrics / Slides / Paste */}
          <section className={`${mobilePane === "editor" ? "flex" : "hidden"} lg:flex flex-1 min-w-0 flex-col min-h-0`}>
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-outline-variant bg-surface-container-low/35">
              <div role="tablist" aria-label="Song content mode" className="inline-flex p-0.5 rounded-xl bg-surface-container border border-outline-variant/60">
                {([
                  { id: "words", label: "Lyrics", icon: "edit_note" },
                  { id: "paste", label: "Paste full song", icon: "content_paste" },
                ] as { id: EditorTab; label: string; icon: string }[]).map((t) => {
                  const active = leftTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setLeftTab(t.id)}
                      className={`flex items-center gap-1.5 px-3 py-1 rounded-lg font-body-ui text-[12.5px] font-semibold transition-colors ${
                        active
                          ? "bg-surface text-on-surface shadow-xs"
                          : "text-on-surface-variant hover:text-on-surface"
                      }`}
                    >
                      <span className="material-symbols-outlined !text-[16px]">{t.icon}</span>
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>

              {leftTab === "words" && (
                <div className="flex items-center gap-2.5">
                  <div role="group" aria-label="Text formatting" className="flex ctl rounded-lg overflow-hidden">
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => wordsRef.current?.applyFormat("italic")}
                      aria-pressed={activeFormats.italic}
                      title={forPlatform("Italic (Ctrl+I)")}
                      aria-label="Italic"
                      className={`px-2 py-1 transition-colors ${activeFormats.italic ? "ctl-active text-primary" : "hover:bg-on-surface/10"}`}
                    >
                      <span className="material-symbols-outlined !text-[17px] leading-none block">format_italic</span>
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => wordsRef.current?.applyFormat("underline")}
                      aria-pressed={activeFormats.underline}
                      title={forPlatform("Underline (Ctrl+U)")}
                      aria-label="Underline"
                      className={`px-2 py-1 transition-colors border-l border-outline-variant/60 ${activeFormats.underline ? "ctl-active text-primary" : "hover:bg-on-surface/10"}`}
                    >
                      <span className="material-symbols-outlined !text-[17px] leading-none block">format_underlined</span>
                    </button>
                  </div>
                  <span className="hidden xl:inline font-body-ui text-[11.5px] text-on-surface-variant">
                    Blank line = new slide
                  </span>
                </div>
              )}
            </div>

            <div key={leftTab} className="motion-fade flex-1 min-h-0 flex flex-col">
              {leftTab === "words" && (
                <WordsPane
                  ref={wordsRef}
                  song={draft}
                  onChange={update}
                  maxLines={maxLines}
                  onFocusSection={(k, bi = 0) => setSelected(slideIndexForBlock(draft, k, bi, maxLines))}
                  onFormatsChange={setActiveFormats}
                  onPasteTab={() => setLeftTab("paste")}
                />
              )}
              {leftTab === "paste" && (
                <PasteLyrics
                  song={draft}
                  onChange={update}
                  onDone={() => setLeftTab("words")}
                />
              )}
            </div>
          </section>

          {/* Right: Pinned Live Preview + Details / Play Order / Slide Settings */}
          <section className={`${mobilePane === "inspector" ? "flex" : "hidden"} lg:flex w-full lg:w-[370px] xl:w-[410px] lg:shrink-0 flex-col lg:border-l border-outline-variant min-h-0 bg-surface-container-lowest/25`}>
            {/* Compact always-visible Live Preview */}
            <div className="shrink-0 p-3.5 border-b border-outline-variant space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-body-ui text-[11.5px] font-semibold uppercase tracking-wider text-on-surface-variant">
                  Slide preview
                </span>
                {slide && (
                  <span className="inline-flex items-center gap-1.5 font-body-ui text-[11.5px] font-semibold text-on-surface">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: sectionColor(slide.label) }} />
                    <span>{slide.label}{slide.parts > 1 ? ` (${slide.part}/${slide.parts})` : ""}</span>
                  </span>
                )}
              </div>

              <div className="w-full rounded-xl overflow-hidden shadow-md ring-1 ring-outline-variant bg-black">
                <SlideCanvas
                  slide={slide}
                  copyright={showCopyright ? draft.copyright : undefined}
                  emptyHint="Type lyrics on the left to preview slides"
                />
              </div>

              <div className="flex items-center justify-between font-body-ui text-[12px] text-on-surface-variant">
                <button
                  type="button"
                  onClick={() => setSelected(Math.max(0, index - 1))}
                  disabled={index <= 0}
                  aria-label="Previous slide"
                  className="ctl rounded-md px-2 py-0.5 flex items-center gap-0.5 disabled:opacity-35"
                >
                  <span className="material-symbols-outlined !text-[16px]">chevron_left</span>
                  <span>Prev</span>
                </button>
                <span className="tabular-nums">
                  {slides.length ? `Slide ${index + 1} of ${slides.length}` : "No slides yet"}
                </span>
                <button
                  type="button"
                  onClick={() => setSelected(Math.min(slides.length - 1, index + 1))}
                  disabled={index >= slides.length - 1}
                  aria-label="Next slide"
                  className="ctl rounded-md px-2 py-0.5 flex items-center gap-0.5 disabled:opacity-35"
                >
                  <span>Next</span>
                  <span className="material-symbols-outlined !text-[16px]">chevron_right</span>
                </button>
              </div>
            </div>

            {/* Inspector Tabs */}
            <Tabs
              value={rightTab}
              onChange={setRightTab}
              tabs={[
                ["details", "Details"],
                ["order", `Play order${draft.arrangement.length ? ` (${draft.arrangement.length})` : ""}`],
                ["slide", "Slide"],
              ]}
            />

            <div key={rightTab} className="motion-fade flex-1 min-h-0 flex flex-col">
              {rightTab === "details" && <DetailsPane song={draft} onChange={update} />}
              {rightTab === "order" && <PlayOrderPane song={draft} onChange={update} />}
              {rightTab === "slide" && (
                <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
                  <div className="block">
                    <span className="field-label">Max lines per slide</span>
                    <Dropdown
                      value={maxLines}
                      onChange={setMaxLines}
                      ariaLabel="Max lines per slide"
                      options={Array.from({ length: MAX_LINES - MIN_LINES + 1 }, (_, i) => {
                        const n = MIN_LINES + i;
                        return { value: n, label: `${n} lines` };
                      })}
                    />
                    <span className="block mt-1.5 text-[12px] font-body-ui text-on-surface-variant leading-relaxed">
                      Longer sections automatically split into balanced slides. A blank line always starts a new slide.
                    </span>
                  </div>
                  <label className="flex items-center gap-2 font-body-ui text-[13px] text-on-surface cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showCopyright}
                      onChange={(e) => setShowCopyright(e.target.checked)}
                      className="accent-primary"
                    />
                    Show copyright line on slides
                  </label>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-end gap-2 sm:gap-2.5 px-4 sm:px-5 py-3 border-t border-outline-variant shrink-0">
          <p className={`basis-full sm:basis-0 sm:flex-1 min-w-0 truncate empty:hidden font-body-ui text-[12px] ${saveError ? "text-error" : "text-on-surface-variant"}`}>
            {saveError ?? (confirmDiscard ? "Discard your unsaved changes?" : "")}
          </p>
          {confirmDiscard ? (
            <>
              <button type="button" onClick={cancel} className="rounded-lg px-4 py-1.5 text-[13px] font-body-ui font-semibold bg-error text-on-error">
                Discard
              </button>
              <button type="button" onClick={() => setConfirmDiscard(false)} className="ctl rounded-lg px-4 py-1.5 text-[13px] font-body-ui font-medium text-on-surface">
                Keep editing
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={requestCancel} className="ctl rounded-lg px-3.5 py-1.5 text-[13px] font-body-ui font-medium text-on-surface-variant">
                Cancel
              </button>
              <button type="button" onClick={() => void apply()} disabled={saving || !dirty} className="ctl rounded-lg px-3.5 py-1.5 text-[13px] font-body-ui font-medium text-on-surface disabled:opacity-40">
                Apply
              </button>
              <button type="button" onClick={() => void ok()} disabled={saving} className="btn-primary rounded-lg px-4 py-1.5 text-[13px] font-body-ui font-semibold disabled:opacity-40">
                {saving ? "Saving…" : "Save"}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: [T, string][] }) {
  return (
    <div role="tablist" className="flex shrink-0 border-b border-outline-variant">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={`flex-1 py-2 font-body-ui text-[12.5px] border-b-2 transition-colors ${
            value === id
              ? "border-primary text-primary font-semibold"
              : "border-transparent text-on-surface-variant hover:text-on-surface"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
