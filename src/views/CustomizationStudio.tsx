import SegmentedControl from "../components/SegmentedControl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type PresentationTheme, type PresentationThemeInput } from "../lib/tauri";
import { emitPresentation } from "../lib/presentation";
import { useWebOutput } from "../features/remote/webOutput";
import { isBool, usePref } from "../features/songs/prefs";
import { useAppStore } from "../store/app";
import { selectEffectiveSongTheme } from "../store/slices/presentationThemeSlice";
import { STARTER_THEME, toInput, type ThemeElement, type ThemePreset } from "../lib/themeDraft";
import ThemeLibrary from "../components/themeDesigner/ThemeLibrary";
import ThemeCanvas from "../components/themeDesigner/ThemeCanvas";
import ThemeInspector from "../components/themeDesigner/ThemeInspector";
import { SongThemeCanvas, SongThemeInspector } from "../components/themeDesigner/SongThemeEditor";
import { useDraftHistory } from "../components/themeDesigner/useDraftHistory";

type DesignerMode = "scriptures" | "songs";

/**
 * Theme designer: library (left) · canvas (centre) · inspector (right).
 * This view owns the draft and the save/default/delete flows; the three panes
 * are presentational and only talk to it through props.
 */
export default function CustomizationStudio() {
  const {
    presentationThemes, activePresentationTheme, hydratePresentationThemes, setActivePresentationTheme,
    songThemeSameAsScripture, songThemeId, setSongThemeSameAsScripture, setActiveSongTheme,
    setView,
    presentationActive, primaryModule, currentRef, parallelModule, parallelMode, selectedStrongs,
    strongsGroup, strongsSource, displayPrefs, readingFontSize,
  } = useAppStore();

  const effectiveSongTheme = useMemo(
    () => selectEffectiveSongTheme({ presentationThemes, activePresentationTheme, songThemeSameAsScripture, songThemeId }),
    [presentationThemes, activePresentationTheme, songThemeSameAsScripture, songThemeId],
  );

  const [mode, setMode] = useState<DesignerMode>("scriptures");
  const [showCopyright, setShowCopyright] = usePref("scriptura.songs.showCopyright", true, isBool);
  const { draft, set: setDraft, reset: resetDraft, undo, redo, canUndo, canRedo } = useDraftHistory<PresentationThemeInput>(STARTER_THEME);
  const [baseline, setBaseline] = useState<PresentationThemeInput>(STARTER_THEME);
  const [selectedId, setSelectedId] = useState<string | null>(activePresentationTheme?.id ?? null);
  const [newTheme, setNewTheme] = useState(false);
  const [element, setElement] = useState<ThemeElement>("verse");
  const [lockAspect, setLockAspect] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const selectedTheme = useMemo(
    () => presentationThemes.find((theme) => theme.id === selectedId) ?? null,
    [presentationThemes, selectedId],
  );

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(baseline), [draft, baseline]);

  useEffect(() => {
    if (presentationThemes.length === 0) {
      api.listPresentationThemes().then(hydratePresentationThemes).catch(() => {});
    }
  }, [presentationThemes.length, hydratePresentationThemes]);

  // Land on the active (or first) theme once the list has loaded, and re-sync
  // the draft whenever the saved copy changes (after a save or a refresh).
  useEffect(() => {
    if (newTheme) return;
    if (!selectedTheme) {
      const fallback = (mode === "songs" ? effectiveSongTheme : activePresentationTheme) ?? presentationThemes[0];
      if (fallback) setSelectedId(fallback.id);
      return;
    }
    const input = toInput(selectedTheme);
    resetDraft(input);
    setBaseline(input);
  }, [selectedTheme?.id, selectedTheme?.updated_at, newTheme]); // eslint-disable-line react-hooks/exhaustive-deps

  const webOutputEnabled = useWebOutput((s) => s.status.enabled);

  // ReadingView normally broadcasts live state. The designer is a separate view,
  // so it also broadcasts while it is open — otherwise “Use live” would not take
  // effect until the operator returned to the console.
  useEffect(() => {
    if ((!presentationActive && !webOutputEnabled) || !primaryModule) return;
    emitPresentation({
      book: currentRef.book,
      chapter: currentRef.chapter,
      verse: currentRef.verse,
      primaryModule,
      parallelModule,
      parallelMode,
      selectedStrongs,
      strongsGroup,
      strongsSource,
      displayPrefs,
      readingFontSize,
      presentationTheme: activePresentationTheme,
    });
  }, [presentationActive, webOutputEnabled, primaryModule, currentRef, parallelModule, parallelMode, selectedStrongs, strongsGroup, strongsSource, displayPrefs, readingFontSize, activePresentationTheme]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (!(e.ctrlKey || e.metaKey) || e.code !== "KeyZ") return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo]);

  const patchDraft = useCallback((patch: Partial<PresentationThemeInput>) => setDraft({ ...draft, ...patch }), [draft, setDraft]);

  function switchMode(next: DesignerMode) {
    setMode(next);
    setMessage(null);
    if (dirty || newTheme) return;
    const target = next === "songs" ? effectiveSongTheme : activePresentationTheme;
    if (target) chooseTheme(target);
  }

  function chooseTheme(theme: PresentationTheme) {
    setSelectedId(theme.id);
    setNewTheme(false);
    const input = toInput(theme);
    resetDraft(input);
    setBaseline(input);
    setMessage(null);
  }

  function beginNewTheme(from: ThemePreset | "copy") {
    const base = mode === "songs" ? effectiveSongTheme : activePresentationTheme;
    const input: PresentationThemeInput = from === "copy"
      ? {
          ...STARTER_THEME,
          ...(base ? toInput(base) : {}),
          name: `Copy of ${base?.name ?? (mode === "songs" ? "Songs Theme" : "Scripture Theme")}`,
        }
      : { ...from.theme };
    setSelectedId(null);
    setNewTheme(true);
    setElement("verse");
    resetDraft(input);
    // A brand-new theme is always unsaved, so make the baseline differ.
    setBaseline({ ...input, name: "" });
    setMessage(null);
  }

  async function refresh(activeId?: string, target: DesignerMode = mode, activateSong = false) {
    const prevScriptureId = activePresentationTheme?.id;
    const themes = await api.listPresentationThemes();
    hydratePresentationThemes(themes);
    const fallback = themes.find((theme) => theme.is_default) ?? themes[0] ?? null;
    if (target === "songs") {
      const nextScripture = themes.find((theme) => theme.id === prevScriptureId) ?? fallback;
      setActivePresentationTheme(nextScripture);
      const nextSong = themes.find((theme) => theme.id === activeId) ?? null;
      if (activateSong && nextSong) setActiveSongTheme(nextSong);
      if (nextSong) setSelectedId(nextSong.id);
      else if (nextScripture) setSelectedId(nextScripture.id);
    } else {
      const next = themes.find((theme) => theme.id === activeId) ?? fallback;
      setActivePresentationTheme(next);
      if (next) setSelectedId(next.id);
    }
  }

  async function save() {
    if (!draft.name.trim()) {
      setMessage("Give this theme a name before saving.");
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const input = { ...draft, name: draft.name.trim() };
      const theme = newTheme
        ? await api.createPresentationTheme(input)
        : await api.updatePresentationTheme(selectedTheme!.id, input);
      const activateSong = mode === "songs" && (newTheme || !songThemeSameAsScripture);
      setNewTheme(false);
      await refresh(theme.id, mode, activateSong);
      if (mode === "songs") {
        setMessage(
          activateSong
            ? "Saved. Songs now use this theme."
            : "Saved. Both Scriptures and Songs share this theme.",
        );
      } else {
        setMessage("Saved. The live output now uses this theme.");
      }
    } catch (error) {
      setMessage(String(error));
    } finally {
      setSaving(false);
    }
  }

  async function makeDefault(theme: PresentationTheme) {
    setSaving(true);
    try {
      const updated = await api.setDefaultPresentationTheme(theme.id);
      await refresh(updated.id, "scriptures");
      setMessage(`“${theme.name}” is now the default Scripture theme.`);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setSaving(false);
    }
  }

  async function remove(theme: PresentationTheme) {
    if (theme.is_builtin) return;
    setSaving(true);
    try {
      await api.deletePresentationTheme(theme.id);
      if (theme.id === selectedId) setSelectedId(null);
      await refresh(undefined, "scriptures");
      setNewTheme(false);
      setMessage("Theme deleted.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setSaving(false);
    }
  }

  function useLive(theme: PresentationTheme) {
    if (mode === "songs") {
      setActiveSongTheme(theme);
      setMessage(`Songs now use “${theme.name}”.`);
    } else {
      setActivePresentationTheme(theme);
      setMessage(`“${theme.name}” is live.`);
    }
  }

  function mergeSongsWithScripture() {
    setSongThemeSameAsScripture(true);
    if (activePresentationTheme && (!dirty || newTheme)) {
      chooseTheme(activePresentationTheme);
    }
    setMessage("Songs now use the same theme as Scriptures.");
  }

  function separateSongsTheme() {
    const hasDedicated =
      songThemeId !== null &&
      songThemeId !== activePresentationTheme?.id &&
      presentationThemes.some((t) => t.id === songThemeId);
    setSongThemeSameAsScripture(false);
    if (hasDedicated) {
      const dedicated = presentationThemes.find((t) => t.id === songThemeId)!;
      chooseTheme(dedicated);
      setMessage(`Songs now use “${dedicated.name}”.`);
      return;
    }
    const base = activePresentationTheme;
    const input: PresentationThemeInput = {
      ...STARTER_THEME,
      ...(base ? toInput(base) : {}),
      name: `${base?.name ?? "Scripture Theme"} (Songs)`,
    };
    setSelectedId(null);
    setNewTheme(true);
    resetDraft(input);
    setBaseline({ ...input, name: "" });
    setMessage("Created a separate Songs draft. Customize it and click Save changes.");
  }

  function applySongThemeToScripture() {
    if (!effectiveSongTheme) return;
    setActivePresentationTheme(effectiveSongTheme);
    setMessage(`Scriptures now use “${effectiveSongTheme.name}”.`);
  }

  const [pane, setPane] = useState<"library" | "canvas" | "inspector">("canvas");
  const canSave = (dirty || newTheme) && !saving;
  const liveThemeId = mode === "songs" ? (effectiveSongTheme?.id ?? null) : (activePresentationTheme?.id ?? null);

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      <main className="flex-1 min-w-0 flex flex-col overflow-hidden p-3 gap-3">
        <header className="glass rounded-3xl shrink-0 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 lg:px-6 py-3">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <h1 className="font-headline-md text-headline-md font-bold text-on-surface shrink-0">Theme Designer</h1>
            <SegmentedControl
              ariaLabel="Theme target"
              value={mode}
              onChange={switchMode}
              options={[
                { value: "scriptures", label: "Scriptures" },
                { value: "songs", label: "Songs" },
              ]}
              className="rounded-xl panel p-1 gap-1 shrink-0"
              itemClassName="px-3 py-1 rounded-lg text-[13px] font-semibold"
              indicatorClassName="rounded-lg bg-primary shadow-xs"
            />
            {dirty && <span className="font-body-ui font-medium text-[12px] text-primary">Unsaved changes</span>}
          </div>
          <div className="flex items-center gap-2 min-w-0">
            {message && <p className="font-body-ui text-[12px] text-on-surface-variant truncate max-w-[360px]" role="status">{message}</p>}
            <button
              onClick={save}
              disabled={!canSave}
              className="h-9 px-4 rounded-xl btn-primary font-body-ui text-[13px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
            <button onClick={() => setView("live")} className="h-9 px-3.5 rounded-xl ctl font-body-ui text-[13px] text-on-surface flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[18px]">close</span>
              Close
            </button>
          </div>
        </header>

        {mode === "songs" && (
          <div className="panel rounded-2xl shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className={`material-symbols-outlined text-[18px] shrink-0 ${songThemeSameAsScripture ? "text-primary" : "text-on-surface-variant"}`}>
                {songThemeSameAsScripture ? "link" : "link_off"}
              </span>
              <p className="font-body-ui text-[13px] text-on-surface min-w-0">
                {songThemeSameAsScripture ? (
                  <>
                    <span className="font-semibold">Same as Scriptures theme</span>
                    <span className="text-on-surface-variant">
                      {" "}— Songs use “{activePresentationTheme?.name ?? "Default"}”.
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold">Separate Songs theme</span>
                    <span className="text-on-surface-variant">
                      {" "}— Songs use “{effectiveSongTheme?.name ?? "Default"}” while Scriptures use “{activePresentationTheme?.name ?? "Default"}”.
                    </span>
                  </>
                )}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {songThemeSameAsScripture ? (
                <button
                  type="button"
                  onClick={separateSongsTheme}
                  className="h-8 px-3 rounded-lg ctl font-body-ui text-[12.5px] font-medium text-on-surface"
                >
                  Use separate theme
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={applySongThemeToScripture}
                    disabled={!effectiveSongTheme || effectiveSongTheme.id === activePresentationTheme?.id}
                    className="h-8 px-3 rounded-lg ctl font-body-ui text-[12.5px] font-medium text-on-surface disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Apply to Scriptures
                  </button>
                  <button
                    type="button"
                    onClick={mergeSongsWithScripture}
                    className="h-8 px-3 rounded-lg btn-primary font-body-ui text-[12.5px] font-semibold flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined text-[15px]">link</span>
                    Merge with Scriptures theme
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* Below lg the three panels do not fit side by side: show one at a time. */}
        <SegmentedControl
          ariaLabel="Theme designer section"
          value={pane}
          onChange={setPane}
          stretch
          options={[
            { value: "library", label: "Themes" },
            { value: "canvas", label: "Canvas" },
            { value: "inspector", label: "Settings" },
          ]}
          className="lg:hidden shrink-0 rounded-xl panel p-1 gap-1"
          itemClassName="py-1.5 rounded-lg text-[13px] font-semibold"
          indicatorClassName="rounded-lg bg-primary shadow-xs"
        />

        <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[240px_minmax(0,1fr)_300px] xl:grid-cols-[280px_minmax(0,1fr)_340px] gap-3 overflow-hidden">
          <div className={`${pane === "library" ? "flex" : "hidden"} lg:contents flex-1 min-h-0 flex-col [&>*]:flex-1`}>
          <ThemeLibrary
            themes={presentationThemes}
            selectedId={selectedId}
            liveThemeId={liveThemeId}
            creatingNew={newTheme}
            busy={saving}
            onSelect={chooseTheme}
            onNew={beginNewTheme}
            onUseLive={useLive}
            onMakeDefault={makeDefault}
            onDelete={remove}
          />
          </div>
          <div className={`${pane === "canvas" ? "flex" : "hidden"} lg:contents flex-1 min-h-0 flex-col [&>*]:flex-1`}>
          {mode === "songs" ? (
            <SongThemeCanvas
              draft={draft}
              onChange={setDraft}
              lockAspect={lockAspect}
              showCopyright={showCopyright}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={undo}
              onRedo={redo}
            />
          ) : (
            <ThemeCanvas
              draft={draft}
              onChange={setDraft}
              selected={element}
              onSelect={setElement}
              lockAspect={lockAspect}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={undo}
              onRedo={redo}
            />
          )}
          </div>
          <div className={`${pane === "inspector" ? "flex" : "hidden"} lg:contents flex-1 min-h-0 flex-col [&>*]:flex-1`}>
          {mode === "songs" ? (
            <SongThemeInspector
              draft={draft}
              onChange={patchDraft}
              sameAsScripture={songThemeSameAsScripture}
              lockAspect={lockAspect}
              onLockAspect={setLockAspect}
              showCopyright={showCopyright}
              onShowCopyright={setShowCopyright}
            />
          ) : (
            <ThemeInspector
              draft={draft}
              onChange={patchDraft}
              selected={element}
              onSelect={setElement}
              lockAspect={lockAspect}
              onLockAspect={setLockAspect}
            />
          )}
          </div>
        </div>
      </main>
    </div>
  );
}
