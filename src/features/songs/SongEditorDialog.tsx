import { useMemo, useRef, useState } from "react";
import Dropdown from "../../components/Dropdown";
import { useDialogA11y } from "../../hooks/useDialogA11y";
import DetailsPane from "./DetailsPane";
import PasteLyrics from "./PasteLyrics";
import SlideCanvas from "./SlideCanvas";
import SlidesPane from "./SlidesPane";
import WordsPane from "./WordsPane";
import { isBool, isLines, MAX_LINES_KEY, usePref } from "./prefs";
import { buildSlides, DEFAULT_MAX_LINES, MAX_LINES, MIN_LINES } from "./slides";
import { selectDirty, useSongsStore } from "./songsStore";

export default function SongEditorDialog() {
  const draft = useSongsStore((s) => s.draft);
  const dirty = useSongsStore(selectDirty);
  const saving = useSongsStore((s) => s.saving);
  const saveError = useSongsStore((s) => s.saveError);
  const { update, apply, ok, cancel } = useSongsStore.getState();

  const [leftTab, setLeftTab] = useState<"words" | "slides">("words");
  const [rightTab, setRightTab] = useState<"details" | "slide">("details");
  const [view, setView] = useState<"left" | "preview" | "right">("left");
  const [pasting, setPasting] = useState(false);
  const [selected, setSelected] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [maxLines, setMaxLines] = usePref(MAX_LINES_KEY, DEFAULT_MAX_LINES, isLines);
  const [showCopyright, setShowCopyright] = usePref("scriptura.songs.showCopyright", true, isBool);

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

  if (!draft) return null;

  const firstSlideOf = (key: string) => Math.max(0, slides.findIndex((s) => s.sectionKey === key));

  return (
    <div className="motion-backdrop fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-0 sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && requestCancel()}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Song Editor" className="w-screen h-dvh sm:w-[min(1280px,96vw)] sm:h-[min(820px,94dvh)] flex flex-col glass glass-strong rounded-none sm:rounded-3xl overflow-hidden">
        {/* Header */}
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 sm:px-4 py-3 border-b border-outline-variant shrink-0">
          <input
            value={draft.title}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="Song title"
            autoFocus={draft.id === null}
            aria-label="Song title"
            className="field order-1 flex-1 min-w-[140px] lg:flex-none lg:w-80 lg:max-w-[40%] rounded-md h-9 px-3 font-body-ui text-[14px] text-on-surface outline-none"
          />
          <button
            onClick={() => update({ favourite: !draft.favourite })}
            aria-pressed={draft.favourite}
            title={draft.favourite ? "Remove from favourites" : "Add to favourites"}
            className="ghost p-1.5 rounded-md text-secondary"
          >
            <span className={`material-symbols-outlined text-[22px] ${draft.favourite ? "text-primary" : ""}`} style={{ fontVariationSettings: `'FILL' ${draft.favourite ? 1 : 0}` }}>star</span>
          </button>
          <button
            onClick={() => { setLeftTab("words"); setPasting((p) => !p); }}
            aria-pressed={pasting}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-body-ui ${pasting ? "ctl-active" : "ctl text-on-surface-variant"}`}
          >
            <span className="material-symbols-outlined text-[16px]">content_paste</span>Paste lyrics
          </button>
          <span className="hidden lg:block flex-1" />
          <h2 className="order-2 lg:order-none font-body-ui text-[13px] text-on-surface-variant">Song Editor{dirty ? " — unsaved" : ""}</h2>
        </header>

        {/* Mobile / tablet view switcher */}
        <div role="tablist" aria-label="Editor section" className="lg:hidden flex shrink-0 border-b border-outline-variant">
          {([["left", "Lyrics"], ["preview", "Preview"], ["right", "Details"]] as const).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`flex-1 py-2 font-body-ui text-[13px] border-b-2 ${view === id ? "border-primary text-primary font-semibold" : "border-transparent text-on-surface-variant"}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-1 min-h-0">
          {/* Words / Slides */}
          <section className={`${view === "left" ? "flex" : "hidden"} lg:flex w-full lg:w-[320px] xl:w-[360px] lg:shrink-0 flex-col lg:border-r border-outline-variant min-h-0`}>
            <Tabs value={leftTab} onChange={setLeftTab} tabs={[["words", "Words"], ["slides", "Slides"]]} />
            {leftTab === "words" ? (
              pasting
                ? <PasteLyrics song={draft} onChange={update} onDone={() => setPasting(false)} />
                : <WordsPane song={draft} onChange={update} onFocusSection={(k) => setSelected(firstSlideOf(k))} />
            ) : (
              <SlidesPane slides={slides} selected={index} onSelect={setSelected} copyright={showCopyright ? draft.copyright : undefined} />
            )}
          </section>

          {/* Preview */}
          <section className={`${view === "preview" ? "flex" : "hidden"} lg:flex flex-1 min-w-0 flex-col items-center justify-center gap-3 p-4 lg:p-6 bg-surface-container-lowest/30 overflow-y-auto`}>
            <div className="w-full max-w-[780px] rounded-sm overflow-hidden shadow-lg ring-1 ring-outline-variant">
              <SlideCanvas slide={slide} copyright={showCopyright ? draft.copyright : undefined} />
            </div>
            <div className="flex items-center gap-2 font-body-ui text-[12px] text-on-surface-variant">
              <button onClick={() => setSelected(Math.max(0, index - 1))} disabled={index <= 0} aria-label="Previous slide" className="ghost p-1 rounded-md disabled:opacity-30">
                <span className="material-symbols-outlined text-[20px]">chevron_left</span>
              </button>
              <span>{slides.length ? `Slide ${index + 1} of ${slides.length}${slide ? ` · ${slide.label}` : ""}` : "No slides"}</span>
              <button onClick={() => setSelected(Math.min(slides.length - 1, index + 1))} disabled={index >= slides.length - 1} aria-label="Next slide" className="ghost p-1 rounded-md disabled:opacity-30">
                <span className="material-symbols-outlined text-[20px]">chevron_right</span>
              </button>
            </div>
          </section>

          {/* Details / Slide settings */}
          <section className={`${view === "right" ? "flex" : "hidden"} lg:flex w-full lg:w-[280px] xl:w-[320px] lg:shrink-0 flex-col lg:border-l border-outline-variant min-h-0`}>
            <Tabs value={rightTab} onChange={setRightTab} tabs={[["details", "Details"], ["slide", "Slide"]]} />
            {rightTab === "details" ? (
              <DetailsPane song={draft} onChange={update} />
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-5">
                <div className="block">
                  <span className="field-label">Max lines per slide</span>
                  <Dropdown
                    value={maxLines}
                    onChange={setMaxLines}
                    ariaLabel="Max lines per slide"
                    options={Array.from({ length: MAX_LINES - MIN_LINES + 1 }, (_, i) => {
                      const n = MIN_LINES + i;
                      return { value: n, label: String(n) };
                    })}
                  />
                  <span className="block mt-1.5 text-[12px] font-body-ui text-on-surface-variant leading-relaxed">
                    Longer sections split into evenly sized slides. A blank line in the lyrics always starts a new slide.
                  </span>
                </div>
                <label className="flex items-center gap-2 font-body-ui text-[13px] text-on-surface">
                  <input type="checkbox" checked={showCopyright} onChange={(e) => setShowCopyright(e.target.checked)} className="accent-primary" />
                  Show copyright line
                </label>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-end gap-2 sm:gap-3 px-3 sm:px-4 py-3 border-t border-outline-variant shrink-0">
          <p className={`basis-full sm:basis-0 sm:flex-1 min-w-0 truncate empty:hidden font-body-ui text-[12px] ${saveError ? "text-error" : "text-on-surface-variant"}`}>
            {saveError ?? (confirmDiscard ? "Discard your changes?" : "")}
          </p>
          {confirmDiscard ? (
            <>
              <button onClick={cancel} className="rounded-md px-4 py-1.5 text-[13px] font-body-ui bg-error text-on-error">Discard</button>
              <button onClick={() => setConfirmDiscard(false)} className="ctl rounded-md px-4 py-1.5 text-[13px] font-body-ui text-on-surface">Keep editing</button>
            </>
          ) : (
            <>
              <button onClick={() => void apply()} disabled={saving || !dirty} className="ctl rounded-md px-4 py-1.5 text-[13px] font-body-ui text-on-surface disabled:opacity-40">Apply</button>
              <button onClick={() => void ok()} disabled={saving} className="btn-primary rounded-md px-4 py-1.5 text-[13px] font-body-ui disabled:opacity-40">OK</button>
              <button onClick={requestCancel} className="ctl rounded-md px-4 py-1.5 text-[13px] font-body-ui text-on-surface">Cancel</button>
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
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={`flex-1 py-2.5 font-body-ui text-[14px] border-b-2 transition-colors ${value === id ? "border-primary text-primary font-semibold" : "border-transparent text-on-surface-variant hover:text-on-surface"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
