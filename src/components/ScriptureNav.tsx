import { forPlatform } from "../lib/platform";
import { useState, KeyboardEvent } from "react";
import { useAppStore, type VerseRef } from "../store/app";
import { useScriptureInput } from "../hooks/useScriptureInput";
import ScriptureSuggestions from "./ScriptureSuggestions";

interface Props {
  inputRef: React.MutableRefObject<HTMLInputElement | null>;
  /**
   * The ref "vN" shorthand and the "book confirmed, chapter known" preview
   * jump from — defaults to the live currentRef (TopBar's usage). Callers
   * navigating something other than the live ref (e.g. LiveShowRunner's
   * preview) pass their own so "v5" or "c2v5" means "that verse of what I'm previewing,"
   * not of whatever happens to be live.
   */
  baseRef?: VerseRef;
  /** Called with the resolved ref instead of setCurrentRef + setView("reading")
   *  — callers that navigate a preview rather than the live ref pass this. */
  onNavigate?: (ref: VerseRef) => void;
  placeholder?: string;
}

export default function ScriptureNav({ inputRef, baseRef, onNavigate, placeholder }: Props) {
  const { setCurrentRef, setView, currentRef: liveRef } = useAppStore();
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);

  function goTo(ref: VerseRef) {
    if (onNavigate) {
      onNavigate(ref);
    } else {
      setCurrentRef(ref);
      setView("reading");
    }
  }

  const nav = useScriptureInput({ value, setValue, setOpen, inputRef, baseRef: baseRef ?? liveRef, goTo });

  function handleKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === " ") nav.handleSpace(e);
    else if (e.key === "Enter" && nav.canNavigate) { e.preventDefault(); nav.navigate(); }
    else if (e.key === "Escape") {
      nav.clearError();
      setValue("");
      setOpen(false);
    }
  }

  return (
    <div className="relative flex-1">
      <div
        className={`relative ${nav.shaking ? "motion-shake" : ""}`}
        onAnimationEnd={nav.clearShake}
      >
        <span className={`material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 !text-[16px] pointer-events-none select-none ${nav.hasError ? "text-error" : "text-on-surface-variant"}`}>
          auto_stories
        </span>
        <input
          ref={inputRef}
          aria-invalid={nav.hasError || undefined}
          className={`block w-full pl-9 pr-3 py-1 focus:outline-none text-[13px] font-body-ui transition-colors placeholder:text-on-surface-variant field ${nav.hasError ? "field-error" : ""} rounded-lg`}
          placeholder={placeholder ?? forPlatform("Go to… jn 3:16, v5 or c2v5  (Ctrl+L)")}
          value={value}
          onChange={(e) => { setValue(e.target.value); setOpen(true); }}
          onKeyDown={handleKey}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          spellCheck={false}
          autoComplete="off"
        />
      </div>

      {open && (
        <ScriptureSuggestions
          suggestions={nav.suggestions}
          previewText={nav.previewText}
          errorText={nav.errorText}
          showDropdown={nav.showDropdown}
          spaceAccepts={nav.spaceAccepts}
          onPick={nav.applyBook}
        />
      )}
    </div>
  );
}
