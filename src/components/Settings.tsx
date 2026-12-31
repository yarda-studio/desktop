import { forPlatform } from "../lib/platform";
import SegmentedControl from "./SegmentedControl";
import { useBuiltinLexicons, isLexiconOn } from "../features/lexicons/builtinLexiconStore";
import { cleanLexiconLabel } from "../features/lexicons/lexiconUtils";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useShortcutStore } from "../lib/shortcuts";
import { useSearchFilterStore } from "../store/searchFilterStore";
import { createPortal } from "react-dom";
import { useAppStore, type DisplayPrefs } from "../store/app";
import { listen } from "@tauri-apps/api/event";
import { api, type AudioBookDownloadProgress, type Preferences } from "../lib/tauri";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import { errorReportsEnabled, setErrorReportsEnabled } from "../lib/errorReports";
import { usePresentationStage } from "../hooks/usePresentationStage";
import { liveVerseBox, verseFontPx } from "../lib/verseFit";
import { checkForUpdate, downloadAndInstall, getVersion } from "../lib/updater";
import type { Update } from "@tauri-apps/plugin-updater";
import { ACCENTS, isAccentId } from "../lib/accents";
import { CONSOLE_PRESET_OPTIONS, compactnessLabel, presetForCompactness } from "../lib/consoleDensity";
import { CONSOLE_MODULES, availableModuleIds } from "../lib/consoleLayout";
import { useDialogA11y } from "../hooks/useDialogA11y";
import AccountPanel from "./account/AccountPanel";
import TransferPanel from "../features/transfer/TransferPanel";
import { useAccountStore } from "../store/accountStore";
import { ProGate, useEntitlementStore } from "../features/entitlements";
import { BackupsPanel, SyncStatusPill } from "../features/sync";
import { TourReplayButtons } from "../features/onboarding";
import { formatAudioError, useAudioStore } from "../features/audio";
import { LiveListenSettings } from "../features/liveListen";
import NetworkOutputs from "../features/outputs/NetworkOutputs";
import ErrorBoundary from "./ErrorBoundary";

const EXIT_MS = 180;

const FONT_SIZE_PRESETS = [14, 16, 32, 48, 64, 72, 98];

const DEFAULT_PREFS: Preferences = {
  theme: "dark",
  font_size_reading: 18,
  show_strongs: true,
  show_morph: false,
  verse_display: "verse-per-line",
  default_commentary: null,
  show_commentary: true,
  show_notes: true,
  show_cross_refs: true,
  show_red_letter: true,
  font_family: "system",
  text_align: "left",
  margins: 0,
  line_spacing: 0.6,
  letter_spacing: 0,
  // 0 is a sentinel StrongsSheet resolves to half the viewport height —
  // see resolveHeight in StrongsSheet.tsx.
  strongs_sheet_height: 0,
  presentation_context: 1,
  default_lexicon_source: "ours",
  workspace: "study",
  split_long_verses: false,
  split_min_scale: 0.9,
  accent: "yarda",
};

const FONTS: { id: DisplayPrefs["fontFamily"]; label: string }[] = [
  { id: "system", label: "Default" },
  { id: "serif",  label: "Serif" },
  { id: "times",  label: "Times" },
  { id: "mono",   label: "Mono" },
];


export default function Settings() {
  const accountStatus = useAccountStore((s) => s.status);
  const planId = useAccountStore((s) => s.summary?.plan);
  const entitlementPlan = useEntitlementStore((s) => s.plan);
  const hasSync = useEntitlementStore((s) => s.has("sync"));
  const openPricing = useEntitlementStore((s) => s.openPricing);
  const [active, setActive] = useState("account");
  const [appVersion, setAppVersion] = useState("");
  const {
    settingsOpen, setSettingsOpen,
    setTheme, setAccent, setShowStrongs, setReadingFontSize,
    showCommentary, setShowCommentary,
    showNotes, setShowNotes,
    showCrossRefs, setShowCrossRefs,
    showRedLetter, setShowRedLetter,
    displayPrefs, setDisplayPrefs,
    workspace, setWorkspace, setView, setModulesModalOpen,
    consoleCompactness, setConsoleCompactness,
    splitConsoleColumns, setSplitConsoleColumns,
    consoleSlots, addConsoleModule, removeConsoleModule,
    consoleModuleFill, setConsoleModuleFill,
    consoleModuleAlign, setConsoleModuleAlign,
    consoleMergeAskListen, setConsoleMergeAskListen,
    consoleEditMode, setConsoleEditMode,
    resetConsoleLayout,
    ndiOmtMode, setNdiOmtMode,
  } = useAppStore();

  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFS);
  const builtinLexicons = useBuiltinLexicons((s) => s.entries);
  const [saving, setSaving] = useState(false);
  // `mounted` outlives `settingsOpen` by the exit duration so the close
  // animation can play; `visible` drives the CSS transition itself.
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [peekingApp, setPeekingApp] = useState(false);
  const audioStyle = useAudioStore((s) => s.style);
  const setAudioStyle = useAudioStore((s) => s.setStyle);
  const audioDeliveryMode = useAudioStore((s) => s.deliveryMode);
  const setAudioDeliveryMode = useAudioStore((s) => s.setDeliveryMode);
  const [audioCacheStats, setAudioCacheStats] = useState<{ file_count: number; total_bytes: number } | null>(null);
  const [clearingAudioCache, setClearingAudioCache] = useState(false);
  const [audioPackScope, setAudioPackScope] = useState<"ot" | "nt" | "all" | null>(null);
  const [audioPackProgress, setAudioPackProgress] = useState<AudioBookDownloadProgress | null>(null);
  const [audioPackError, setAudioPackError] = useState<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const backdropDownRef = useRef(false);

  useEffect(() => { getVersion().then(setAppVersion).catch(() => {}); }, []);
  const [sendErrorReports, setSendErrorReports] = useState(errorReportsEnabled);

  // Load saved preferences up front so the first open never flashes defaults.
  useEffect(() => { api.getPreferences().then(setPrefs).catch(() => {}); }, []);

  useEffect(() => {
    if (settingsOpen) {
      api.getPreferences().then(setPrefs).catch(() => {});
      if (workspace === "study") {
        api.getKjvAudioCacheStats().then(setAudioCacheStats).catch(() => {});
      }
      setMounted(true);
      // Two frames: the closed styles must be committed before flipping to
      // the open ones, or the browser skips the transition.
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = requestAnimationFrame(() => setVisible(true));
      });
      return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); };
    }
    setVisible(false);
    setPeekingApp(false);
    setOpenSections(new Set());
    const t = window.setTimeout(() => setMounted(false), EXIT_MS);
    return () => window.clearTimeout(t);
  }, [settingsOpen, workspace]);

  useEffect(() => {
    if (!audioPackScope) return;
    let active = true;
    const unlistenPromise = listen<AudioBookDownloadProgress>("kjv-audio-download-progress", (e) => {
      if (active) setAudioPackProgress(e.payload);
    });
    return () => {
      active = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [audioPackScope]);

  // Restore Settings automatically whenever the user releases the compactness slider.
  useEffect(() => {
    if (!peekingApp) return;
    const stop = () => setPeekingApp(false);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
    };
  }, [peekingApp]);

  useEffect(() => {
    if (!settingsOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setSettingsOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen, setSettingsOpen]);

  function toggleSection(id: string) {
    setOpenSections((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  async function save(update: Partial<Preferences>) {
    const next = { ...prefs, ...update };
    setPrefs(next);
    setSaving(true);
    try {
      await api.setPreferences(update);
      if (update.theme) setTheme(update.theme);
      if (update.accent && isAccentId(update.accent)) setAccent(update.accent);
      if (update.show_strongs !== undefined) setShowStrongs(update.show_strongs);
      if (update.font_size_reading !== undefined) setReadingFontSize(update.font_size_reading);
    } finally {
      setSaving(false);
    }
  }

  if (!mounted) return null;

  const isOpen = (id: string) => openSections.has(id);

  const nav = [
    { id: "account", icon: "account_circle", label: "Account", show: accountStatus !== "unavailable" },
    { id: "general", icon: "tune", label: "General", show: true },
    { id: "appearance", icon: "palette", label: "Appearance", show: true },
    { id: "study", icon: "school", label: "Study Tools", show: true },
    { id: "presentation", icon: "slideshow", label: "Presentation", show: true },
    { id: "live-listen", icon: "mic", label: "Live Listen", show: true },
    { id: "sync", icon: "sync", label: "Sync & Backup", show: true },
    { id: "help", icon: "help", label: "Help", show: true },
    { id: "about", icon: "info", label: "About", show: true },
  ].filter((n) => n.show);
  const current = nav.some((n) => n.id === active) ? active : nav[0].id;
  const currentLabel = nav.find((n) => n.id === current)?.label ?? "Settings";
  const effectivePlan = entitlementPlan || planId || "free";
  const planLabel = `${effectivePlan.charAt(0).toUpperCase()}${effectivePlan.slice(1)} Plan`;
  const isFreePlan = effectivePlan.toLowerCase() === "free";

  return createPortal(
    <ActiveSectionContext.Provider value={current}>
    <div
      className={`fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-6 transition-[opacity,background-color] ease-out motion-reduce:transition-none ${
        peekingApp ? "bg-transparent" : "bg-black/50"
      } ${
        visible ? "opacity-100 duration-200" : "opacity-0 duration-[180ms] pointer-events-none"
      }`}
      onMouseDown={(e) => { backdropDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        // Only close when the press began on the backdrop too, so releasing a
        // slider drag outside the dialog doesn't dismiss Settings.
        const startedOnBackdrop = backdropDownRef.current;
        backdropDownRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget) setSettingsOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className={`w-full max-w-[1000px] h-[min(700px,92vh)] sm:h-[min(700px,88vh)] rounded-3xl overflow-hidden flex flex-col md:flex-row will-change-transform transition-[opacity,transform,background-color,border-color,box-shadow] motion-reduce:transition-none ${
          peekingApp
            ? "!bg-transparent !border-transparent !shadow-none !backdrop-blur-none"
            : "glass glass-strong"
        } ${
          visible
            ? "opacity-100 translate-y-0 scale-100 duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
            : "opacity-0 translate-y-2 scale-[0.97] duration-[180ms] ease-in"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Section list */}
        <nav className={`md:w-[210px] lg:w-[230px] shrink-0 flex flex-col border-b md:border-b-0 md:border-r border-outline-variant bg-surface-container-lowest/40 transition-opacity duration-150 ${peekingApp ? "opacity-0 pointer-events-none" : "opacity-100"}`}>
          <div className="flex items-center justify-between px-4 sm:px-6 pt-3.5 pb-2 md:pt-6 md:pb-4">
            <h2 className="font-headline-sm text-headline-sm text-on-surface">Settings</h2>
            <button onClick={() => setSettingsOpen(false)} className="md:hidden text-secondary hover:text-primary transition-colors" aria-label="Close settings">
              <span className="material-symbols-outlined text-[22px]">close</span>
            </button>
          </div>
          <ul className="flex md:flex-col md:flex-1 md:min-h-0 overflow-x-auto md:overflow-x-visible md:overflow-y-auto px-3 pb-2.5 md:pb-0 gap-1 md:gap-0 md:space-y-0.5">
            {nav.map((n) => (
              <li key={n.id} className="shrink-0">
                <button
                  onClick={() => setActive(n.id)}
                  aria-current={current === n.id ? "page" : undefined}
                  className={`w-full flex items-center gap-2 md:gap-3 px-3 min-h-9 md:min-h-10 rounded-lg text-left font-body-ui text-[13px] md:text-[14px] whitespace-nowrap transition-colors ${
                    current === n.id ? "bg-surface-container-high text-on-surface font-semibold" : "text-on-surface-variant font-medium hover:bg-surface-container-low hover:text-on-surface"
                  }`}
                >
                  <span className="material-symbols-outlined text-[18px] md:text-[20px]" aria-hidden="true">{n.icon}</span>
                  {n.label}
                </button>
              </li>
            ))}
          </ul>
          <div className="hidden md:block p-4 space-y-2 border-t border-outline-variant">
            <button
              onClick={() => setActive("general")}
              className="w-full flex items-center gap-2 rounded-xl px-3 py-2 text-left font-body-ui text-[13px] font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface transition-colors"
              title="Replay the interactive tour"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">explore</span>
              Replay the tour
            </button>
            <div className="w-full flex items-center justify-between gap-2 rounded-2xl border border-outline-variant bg-surface-container-low/50 px-3 py-2">
              <button
                type="button"
                onClick={() => accountStatus !== "unavailable" && setActive("account")}
                className="text-left font-body-ui text-[13px] font-semibold text-on-surface hover:text-primary transition-colors truncate"
                title="View your plan"
              >
                {planLabel}
              </button>
              {isFreePlan && accountStatus !== "unavailable" && (
                <button
                  type="button"
                  onClick={openPricing}
                  className="rounded-full bg-on-surface text-surface px-3 py-1 font-body-ui text-[11px] font-bold hover:opacity-90 transition-opacity shrink-0"
                >
                  Upgrade
                </button>
              )}
            </div>
            {appVersion && <p className="text-center font-body-ui tabular-nums text-[12px] text-on-surface-variant">version {appVersion}</p>}
          </div>
        </nav>

        {/* Selected section */}
        <section className="flex-1 min-w-0 min-h-0 flex flex-col">
          <header className={`hidden md:flex items-center justify-between px-6 lg:px-8 py-5 border-b border-outline-variant shrink-0 transition-opacity duration-150 ${peekingApp ? "opacity-0 pointer-events-none" : "opacity-100"}`}>
            <h3 className="font-headline-sm text-headline-sm text-on-surface">{currentLabel}</h3>
            <div className="flex items-center gap-3">
              {saving && <span className="font-body-ui tabular-nums text-[12px] text-secondary">Saving…</span>}
              <button onClick={() => setSettingsOpen(false)} className="text-secondary hover:text-primary transition-colors" aria-label="Close settings">
                <span className="material-symbols-outlined text-[22px]">close</span>
              </button>
            </div>
          </header>

          <div className="flex-1 min-h-0 overflow-y-auto">

          {/* ── Workspace ────────────────────────────────────────────── */}
          {/* Kept outside the accordions, always visible — this is the one
              setting that changes what the whole app is set up to do, not a
              detail to dig for. Presentation tools (service queue, Live
              Show, presentation themes) genuinely don't exist in Study —
              switching here is what turns them on, not just reorders them. */}
          <Pane id="general">
          <div>
            <SubRow label="Workspace" description="Study keeps things focused on personal Bible study. Presentation switches to the dedicated live-show workspace — Scriptures, Slides, Songs, and Themes.">
              <div className="flex gap-1.5">
                <ChipButton
                  active={workspace === "study"}
                  onClick={() => {
                    if (workspace !== "study") setWorkspace("study");
                    setModulesModalOpen(false);
                    setView("reading");
                    setSettingsOpen(false);
                  }}
                >
                  <span className="material-symbols-outlined text-[14px] align-middle mr-1">menu_book</span>
                  Study
                </ChipButton>
                <ChipButton
                  active={workspace === "presentation"}
                  onClick={() => {
                    if (workspace !== "presentation") setWorkspace("presentation");
                    setModulesModalOpen(false);
                    if (useAppStore.getState().hasModules) setView("live");
                    setSettingsOpen(false);
                  }}
                >
                  <span className="material-symbols-outlined text-[14px] align-middle mr-1">live_tv</span>
                  Presentation
                </ChipButton>
              </div>
            </SubRow>
            {/* The presentation top bar and Live Show screens have no side nav, so
                Modules opens as an overlay there without leaving Live Show. */}
            <SubRow label="Modules" description="Install, update and remove Bibles, lexicons and other reference modules.">
              <ChipButton
                active={false}
                onClick={() => {
                  setSettingsOpen(false);
                  if (workspace === "presentation") {
                    setModulesModalOpen(true);
                  } else {
                    setView("modules");
                  }
                }}
              >
                <span className="material-symbols-outlined text-[14px] align-middle mr-1">extension</span>
                Open Modules
              </ChipButton>
            </SubRow>
            <SubRow label="Interactive tour" description={`Replay the hands-on walkthrough of the ${workspace === "presentation" ? "Presentation" : "Study"} workspace. Essentials covers the daily basics; the full tour covers every feature.`}>
              <TourReplayButtons onStart={() => setSettingsOpen(false)} />
            </SubRow>
          </div>
          </Pane>

          {/* ── Appearance ───────────────────────────────────────────── */}
          <Pane id="appearance">
            {/* Text Settings sub-section */}
            <AccordionSection
              id="text-settings" icon="format_size" label="Text Settings"
              open={isOpen("text-settings")} onToggle={() => toggleSection("text-settings")}
              nested
            >
              <p className="font-body-ui text-[13px] leading-relaxed text-on-surface-variant px-8 pb-3 -mt-1">
                These options style the text you read in the app. The live output has its own font, size and spacing — set them per theme in Themes.
              </p>
              {/* Font */}
              <SubRow label="Font">
                <div className="flex gap-1.5 flex-wrap">
                  {FONTS.map((f) => (
                    <ChipButton
                      key={f.id}
                      active={displayPrefs.fontFamily === f.id}
                      onClick={() => setDisplayPrefs({ fontFamily: f.id })}
                    >
                      {f.label}
                    </ChipButton>
                  ))}
                </div>
              </SubRow>

              {/* Alignment */}
              <SubRow label="Alignment">
                <SegmentedControl
                  ariaLabel="Text alignment"
                  value={displayPrefs.textAlign === "justify" ? "justify" : "left"}
                  onChange={(v) => setDisplayPrefs({ textAlign: v })}
                  options={[
                    { value: "left", title: "Left align", ariaLabel: "Left align", label: <span className="material-symbols-outlined text-[18px]">format_align_left</span> },
                    { value: "justify", title: "Justify", ariaLabel: "Justify", label: <span className="material-symbols-outlined text-[18px]">format_align_justify</span> },
                  ]}
                  className="gap-1.5"
                  itemClassName="p-1.5 rounded-md"
                />
              </SubRow>

              {/* Font size */}
              <SubRow label="Font size">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => save({ font_size_reading: Math.max(14, prefs.font_size_reading - 1) })}
                    className="w-7 h-7 rounded-md ctl flex items-center justify-center font-bold text-on-surface text-sm"
                  >−</button>
                  <span className="font-body-ui tabular-nums text-on-surface w-10 text-center text-sm">{prefs.font_size_reading}px</span>
                  <button
                    onClick={() => save({ font_size_reading: Math.min(98, prefs.font_size_reading + 1) })}
                    className="w-7 h-7 rounded-md ctl flex items-center justify-center font-bold text-on-surface text-sm"
                  >+</button>
                  <div className="flex gap-1 ml-1 flex-wrap">
                    {FONT_SIZE_PRESETS.map((s) => (
                      <ChipButton
                        key={s}
                        active={prefs.font_size_reading === s}
                        onClick={() => save({ font_size_reading: s })}
                        mono
                      >
                        {s}
                      </ChipButton>
                    ))}
                  </div>
                </div>
              </SubRow>

              {/* Margins */}
              <SliderRow
                label="Margins"
                value={displayPrefs.margins}
                min={0} max={20} step={1}
                format={(v) => `${v}%`}
                onChange={(v) => setDisplayPrefs({ margins: v })}
              />

              {/* Line spacing */}
              <SliderRow
                label="Line spacing"
                value={displayPrefs.lineSpacing}
                min={0} max={1} step={0.1}
                format={(v) => v.toFixed(1)}
                onChange={(v) => setDisplayPrefs({ lineSpacing: v })}
              />

              {/* Letter spacing */}
              <SliderRow
                label="Letter spacing"
                value={displayPrefs.letterSpacing}
                min={0} max={1} step={0.1}
                format={(v) => v.toFixed(1)}
                onChange={(v) => setDisplayPrefs({ letterSpacing: v })}
              />
            </AccordionSection>

            {/* Theme */}
            <SubRow label="Theme">
              <div className="flex gap-1.5">
                {(["light", "dark", "system"] as const).map((t) => (
                  <ChipButton key={t} active={prefs.theme === t} onClick={() => save({ theme: t })}>
                    {t === "light" ? "Light" : t === "dark" ? "Dark" : "System"}
                  </ChipButton>
                ))}
              </div>
            </SubRow>

            {/* Accent colour */}
            <SubRow label="Accent colour" description="The app's highlight colour — buttons, selections and links.">
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Accent colour">
                {ACCENTS.map((a) => {
                  const selected = prefs.accent === a.id;
                  return (
                    <button
                      key={a.id}
                      role="radio"
                      aria-checked={selected}
                      aria-label={a.label}
                      title={a.label}
                      onClick={() => save({ accent: a.id })}
                      className={`w-7 h-7 rounded-full flex items-center justify-center transition-transform hover:scale-110 ${
                        selected ? "ring-2 ring-offset-2 ring-offset-surface ring-on-surface/70" : "ring-1 ring-outline-variant"
                      }`}
                      style={{ background: a.swatch }}
                    >
                      {selected && <span className="material-symbols-outlined text-[16px] text-white">check</span>}
                    </button>
                  );
                })}
              </div>
            </SubRow>

            {/* Verse layout */}
            <SubRow label="Verse layout">
              <div className="flex gap-1.5">
                {(["verse-per-line", "paragraph"] as const).map((v) => (
                  <ChipButton key={v} active={prefs.verse_display === v} onClick={() => save({ verse_display: v })}>
                    {v === "verse-per-line" ? "Per line" : "Paragraph"}
                  </ChipButton>
                ))}
              </div>
            </SubRow>
          </Pane>

          {/* ── Study Tools ──────────────────────────────────────────── */}
          <Pane id="study">
            <SubRow label="Show Strong's numbers">
              <Toggle value={prefs.show_strongs} onChange={(v) => save({ show_strongs: v })} />
            </SubRow>
            <SubRow label="Show morphology tags">
              <Toggle value={prefs.show_morph} onChange={(v) => save({ show_morph: v })} />
            </SubRow>
            <SubRow label="Commentary" description="Matthew Henry icon on verse hover">
              <Toggle value={showCommentary} onChange={setShowCommentary} />
            </SubRow>
            <SubRow label="Notes" description="Notes icon on verse hover">
              <Toggle value={showNotes} onChange={setShowNotes} />
            </SubRow>
            <SubRow label="Cross-references" description="Requires TSK module (auto-installed)">
              <Toggle value={showCrossRefs} onChange={setShowCrossRefs} />
            </SubRow>
            <SubRow label="Red letter text" description="Words of Jesus in red (KJV, ASV…)">
              <Toggle value={showRedLetter} onChange={setShowRedLetter} />
            </SubRow>
            <SubRow label="Default Strong's source" description="The concordance sheet's own pill switcher can still change this per lookup">
              <div className="flex gap-1.5 flex-wrap">
                {[
                  { id: "ours", label: "Yarda", on: true },
                  // "rich" is Abbott-Smith for Greek and BDB for Hebrew, so it stays while either is on.
                  { id: "rich", label: "BDB / Abbott-Smith", on: isLexiconOn(builtinLexicons, "TBESG") || isLexiconOn(builtinLexicons, "TBESH") },
                  { id: "thayer", label: "Thayer", on: isLexiconOn(builtinLexicons, "THAYER") },
                  { id: "lsj", label: "Full LSJ", on: isLexiconOn(builtinLexicons, "TFLSJ") },
                  ...builtinLexicons
                    .filter((m) => !m.built_in && m.category === "Lexicon" && m.installed && m.id !== "StrongsGreek" && m.id !== "StrongsHebrew")
                    .map((m) => ({
                      id: m.id,
                      label: cleanLexiconLabel(m),
                      on: isLexiconOn(builtinLexicons, m.id),
                    })),
                ].filter((opt) => opt.on).map((opt) => (
                  <ChipButton
                    key={opt.id}
                    active={prefs.default_lexicon_source === opt.id}
                    onClick={() => save({ default_lexicon_source: opt.id })}
                  >
                    {opt.label}
                  </ChipButton>
                ))}
              </div>
            </SubRow>
            {workspace === "study" && (
              <ErrorBoundary
                fallback={(reset) => (
                  <SubRow
                    label="KJV Audio"
                    description="Audio settings couldn't be displayed right now."
                  >
                    <ChipButton active={false} onClick={reset}>
                      Retry
                    </ChipButton>
                  </SubRow>
                )}
              >
                <SubRow
                  label="KJV Audio edition"
                  description="Faith Comes By Hearing KJV — Normal (single voice) or Theatrical (dramatized with music & sound effects, as in Life Bible)."
                >
                  <div className="flex gap-1.5 flex-wrap items-center">
                    <ChipButton active={audioStyle === "normal"} onClick={() => setAudioStyle("normal")}>
                      Normal
                    </ChipButton>
                    <ChipButton active={audioStyle === "theatrical"} onClick={() => setAudioStyle("theatrical")}>
                      Theatrical
                    </ChipButton>
                  </div>
                </SubRow>
                <SubRow
                  label="KJV Audio playback mode"
                  description="Stream plays chapters directly without saving files. Download saves chapters locally for offline listening."
                >
                  <div className="flex gap-1.5 flex-wrap items-center">
                    <ChipButton active={audioDeliveryMode === "stream"} onClick={() => setAudioDeliveryMode("stream")}>
                      Stream
                    </ChipButton>
                    <ChipButton active={audioDeliveryMode === "download"} onClick={() => setAudioDeliveryMode("download")}>
                      Download (Offline)
                    </ChipButton>
                  </div>
                </SubRow>
                <SubRow
                  label="Offline KJV audio cache"
                  description={
                    audioPackScope && audioPackProgress
                      ? `Downloading ${audioPackProgress.book} (${audioPackProgress.completed}/${audioPackProgress.total} chapters · ${(audioPackProgress.bytes / (1024 * 1024)).toFixed(0)} MB)`
                      : audioPackError
                        ? audioPackError
                        : audioCacheStats && audioCacheStats.file_count > 0
                          ? `${audioCacheStats.file_count} chapter${audioCacheStats.file_count === 1 ? "" : "s"} saved (${(audioCacheStats.total_bytes / (1024 * 1024)).toFixed(1)} MB)`
                          : "No chapters downloaded yet. Exact verse alignment also runs automatically when Moonshine is installed."
                  }
                >
                  <div className="flex gap-1.5 flex-wrap items-center">
                    {(["ot", "nt", "all"] as const).map((scope) => (
                      <ChipButton
                        key={scope}
                        active={audioPackScope === scope}
                        onClick={async () => {
                          if (audioPackScope) return;
                          setAudioPackScope(scope);
                          setAudioPackProgress(null);
                          setAudioPackError(null);
                          try {
                            await api.downloadKjvAudioPack(audioStyle, scope);
                            setAudioCacheStats(await api.getKjvAudioCacheStats());
                          } catch (err) {
                            console.warn("[audio] pack download failed:", err);
                            setAudioPackError(
                              formatAudioError(err, { context: "download_pack" }) ??
                                "Audio download didn't complete. Please try again.",
                            );
                          } finally {
                            setAudioPackScope(null);
                          }
                        }}
                      >
                        {scope === "ot"
                          ? "Download OT"
                          : scope === "nt"
                            ? "Download NT"
                            : "Full Bible"}
                      </ChipButton>
                    ))}
                    {audioPackScope && (
                      <ChipButton
                        active={false}
                        onClick={() => void api.cancelKjvAudioPackDownload()}
                      >
                        Cancel
                      </ChipButton>
                    )}
                    <ChipButton
                      active={false}
                      onClick={async () => {
                        if (clearingAudioCache || audioPackScope || !audioCacheStats || audioCacheStats.file_count === 0) return;
                        setClearingAudioCache(true);
                        setAudioPackError(null);
                        try {
                          await api.clearKjvAudioCache();
                          const next = await api.getKjvAudioCacheStats();
                          setAudioCacheStats(next);
                        } catch (err) {
                          console.warn("[audio] clear cache failed:", err);
                          setAudioPackError(
                            formatAudioError(err, { context: "clear_cache" }) ??
                              "Couldn't clear the offline audio cache. Please try again.",
                          );
                        } finally {
                          setClearingAudioCache(false);
                        }
                      }}
                    >
                      {clearingAudioCache ? "Clearing…" : "Clear audio cache"}
                    </ChipButton>
                  </div>
                </SubRow>
              </ErrorBoundary>
            )}
          </Pane>

          {/* ── Presentation ─────────────────────────────────────────── */}
          <Pane id="presentation">
            <div className={`transition-opacity duration-150 ${peekingApp ? "opacity-0 pointer-events-none" : "opacity-100"}`}>
              <SubRow
                label="Console density"
                description={
                  presetForCompactness(consoleCompactness) === "custom"
                    ? `Custom compactness (${consoleCompactness}%) — drag the slider below to fine-tune.`
                    : CONSOLE_PRESET_OPTIONS.find((o) => o.id === presetForCompactness(consoleCompactness))?.description
                }
              >
                <div className="flex gap-1.5 flex-wrap items-center">
                  {CONSOLE_PRESET_OPTIONS.map((opt) => (
                    <ChipButton
                      key={opt.id}
                      active={consoleCompactness === opt.value}
                      onClick={() => setConsoleCompactness(opt.value)}
                    >
                      {opt.label}
                    </ChipButton>
                  ))}
                  {presetForCompactness(consoleCompactness) === "custom" && (
                    <span className="px-2.5 py-1 rounded-md text-[12px] font-body-ui font-semibold ctl-active">
                      Custom ({consoleCompactness}%)
                    </span>
                  )}
                </div>
              </SubRow>
            </div>

            <div
              className={`flex items-center gap-3 sm:gap-4 px-4 sm:px-6 lg:px-8 py-4 min-h-[64px] transition-all duration-150 ${
                peekingApp
                  ? "glass glass-strong rounded-2xl shadow-xl border border-outline-variant/80 mx-2"
                  : ""
              }`}
            >
              <div className="shrink-0 w-24 sm:w-32">
                <span className="set-title block">Custom compactness</span>
                <span className="font-body-ui text-[11px] text-on-surface-variant block">
                  {peekingApp ? "Release to return" : "Hold & drag to preview"}
                </span>
              </div>
              <input
                aria-label="Custom compactness"
                type="range"
                min={0}
                max={100}
                step={1}
                value={consoleCompactness}
                onPointerDown={() => setPeekingApp(true)}
                onChange={(e) => setConsoleCompactness(parseInt(e.target.value, 10))}
                className="range flex-1 min-w-0 cursor-pointer"
              />
              <span className="font-body-ui tabular-nums text-[12px] font-medium text-on-surface-variant w-24 text-right shrink-0">
                {compactnessLabel(consoleCompactness)}
              </span>
            </div>

            <div className={`divide-y divide-outline-variant transition-opacity duration-150 ${peekingApp ? "opacity-0 pointer-events-none" : "opacity-100"}`}>
            <SubRow
              label="Narrow-screen layout"
              description={splitConsoleColumns
                ? "Keeps console modules side-by-side down to 660px (great for split-screen)."
                : "Switches console modules into tabs below 880px so each pane has more width."}
            >
              <div className="flex gap-1.5 flex-wrap">
                <ChipButton
                  active={splitConsoleColumns}
                  onClick={() => setSplitConsoleColumns(true)}
                >
                  Side-by-side
                </ChipButton>
                <ChipButton
                  active={!splitConsoleColumns}
                  onClick={() => setSplitConsoleColumns(false)}
                >
                  Tabbed when narrow
                </ChipButton>
              </div>
            </SubRow>
            <SubRow
              label="Console module spacing"
              description={consoleModuleFill === "fill"
                ? "Active modules expand to fill empty slot space in each row."
                : "Active modules keep their slot widths and align within remaining space."}
            >
              <div className="flex gap-1.5 flex-wrap">
                <ChipButton
                  active={consoleModuleFill === "fill"}
                  onClick={() => setConsoleModuleFill("fill")}
                >
                  Fill space
                </ChipButton>
                <ChipButton
                  active={consoleModuleFill === "fixed"}
                  onClick={() => setConsoleModuleFill("fixed")}
                >
                  Fixed slots
                </ChipButton>
              </div>
            </SubRow>
            <SubRow
              label="Console module alignment"
              description={consoleModuleFill === "fill"
                ? "Applies when Fixed slots is selected."
                : "Aligns active modules inside open horizontal space."}
            >
              <SegmentedControl
                ariaLabel="Console module alignment"
                value={consoleModuleAlign}
                onChange={setConsoleModuleAlign}
                options={[
                  { value: "left", title: "Align left", ariaLabel: "Align left", label: <span className="material-symbols-outlined text-[18px]">format_align_left</span> },
                  { value: "center", title: "Align center", ariaLabel: "Align center", label: <span className="material-symbols-outlined text-[18px]">format_align_center</span> },
                  { value: "right", title: "Align right", ariaLabel: "Align right", label: <span className="material-symbols-outlined text-[18px]">format_align_right</span> },
                ]}
                className={`gap-1.5 ${consoleModuleFill === "fill" ? "opacity-50" : ""}`}
                itemClassName="p-1.5 rounded-md"
              />
            </SubRow>
            <SubRow
              label="Ask Scripture & Live Listen"
              description={consoleMergeAskListen
                ? "Combines Ask Scripture and Live Listen into one tabbed module slot."
                : "Places Ask Scripture and Live Listen in separate slots so both stay visible at once."}
            >
              <div className="flex gap-1.5 flex-wrap">
                <ChipButton
                  active={!consoleMergeAskListen}
                  onClick={() => setConsoleMergeAskListen(false)}
                >
                  Separated (2 slots)
                </ChipButton>
                <ChipButton
                  active={consoleMergeAskListen}
                  onClick={() => setConsoleMergeAskListen(true)}
                >
                  Merged (1 slot)
                </ChipButton>
              </div>
            </SubRow>
            <SubRow
              label="Edit console modules"
              description="Show drag handles and remove (×) buttons on Live Show modules so you can add, remove, and drag modules between the 6 slots (3 up, 3 down)."
            >
              <div className="flex items-center gap-2.5 flex-wrap">
                <Toggle value={consoleEditMode} onChange={setConsoleEditMode} />
                <ChipButton
                  active={false}
                  onClick={() => {
                    setConsoleEditMode(true);
                    setSettingsOpen(false);
                    if (workspace === "presentation") setView("live");
                  }}
                >
                  <span className="material-symbols-outlined text-[14px] align-middle mr-1">grid_view</span>
                  Arrange in Live Show
                </ChipButton>
              </div>
            </SubRow>
            <SubRow
              label="Console modules (6 slots)"
              description="Toggle which modules appear in the Live Show console. Enable Edit console modules above to drag and swap module positions directly."
            >
              <div className="flex gap-1.5 flex-wrap items-center">
                {availableModuleIds(consoleMergeAskListen).map((id) => {
                  const meta = CONSOLE_MODULES[id];
                  const active = consoleSlots.includes(id);
                  return (
                    <ChipButton
                      key={id}
                      active={active}
                      onClick={() => (active ? removeConsoleModule(id) : addConsoleModule(id))}
                    >
                      {meta.label}
                    </ChipButton>
                  );
                })}
                <ChipButton active={false} onClick={resetConsoleLayout}>
                  Reset 3×2
                </ChipButton>
              </div>
            </SubRow>
            <SubRow label="Verse context" description={forPlatform("Ctrl+1–4 to switch live. Controls how many verses appear on screen.")}>
              <div className="flex gap-1.5 flex-wrap">
                {([
                  { value: 1, label: "1 — Active" },
                  { value: 2, label: "2 — +Next" },
                  { value: 3, label: "3 — Prev+Next" },
                  { value: 4, label: "4 — Chapter" },
                ] as const).map((opt) => (
                  <ChipButton
                    key={opt.value}
                    active={displayPrefs.presentationContext === opt.value}
                    onClick={() => setDisplayPrefs({ presentationContext: opt.value })}
                  >
                    {opt.label}
                  </ChipButton>
                ))}
              </div>
            </SubRow>
            <SubRow
              label="Auto-split long verses"
              description={displayPrefs.splitLongVerses
                ? "A verse too long for the screen is split into labelled parts (a, b, c…) you send one at a time. This applies to every theme."
                : "A verse too long for the screen shrinks until all of it fits. This applies to every theme."}
            >
              <Toggle value={displayPrefs.splitLongVerses} onChange={(v) => setDisplayPrefs({ splitLongVerses: v })} />
            </SubRow>
            {displayPrefs.splitLongVerses && <SplitMeasurements />}
            {displayPrefs.splitLongVerses && (
              <SubRow
                label="Shrink before splitting"
                description="A verse only slightly too long shrinks down to this size to stay whole. Longer verses are split, with each part at full size. At 100%, verses never shrink first."
              >
                <div className="flex items-center gap-3">
                  <input
                    aria-label="Shrink before splitting"
                    type="range"
                    min={80} max={100} step={1}
                    value={Math.round(displayPrefs.splitMinScale * 100)}
                    onChange={(e) => setDisplayPrefs({ splitMinScale: Number(e.target.value) / 100 })}
                    className="range w-32 cursor-pointer"
                  />
                  <span className="font-body-ui tabular-nums text-[13px] text-on-surface-variant w-10 text-right">
                    {Math.round(displayPrefs.splitMinScale * 100)}%
                  </span>
                </div>
              </SubRow>
            )}
            <SubRow
              label="Use NDI / OMT mode (hide presentation window)"
              description={
                ndiOmtMode
                  ? "Closes the visible projector window and renders 1920×1080 invisibly for NDI and OMT capture on macOS and Windows."
                  : "Uses the normal open presentation window on a monitor for projection and capture."
              }
            >
              <Toggle value={ndiOmtMode} onChange={(v) => void setNdiOmtMode(v)} />
            </SubRow>
            <div className="px-4 sm:px-6 lg:px-8 py-4 space-y-3">
              <div>
                <span className="set-title block">Live broadcast outputs (OMT &amp; NDI)</span>
                <p className="set-desc mt-0.5">
                  {ndiOmtMode
                    ? "Streaming from the invisible 1920×1080 NDI/OMT surface (click LIVE in the top bar to go live)."
                    : "Stream your open presentation window over Wi-Fi or LAN to OBS, vMix, Wirecast, or other receivers on macOS and Windows."}
                </p>
              </div>
              <NetworkOutputs />
            </div>
            </div>
          </Pane>

          {/* ── Live Listen & Offline Speech ─────────────────────────── */}
          <Pane id="live-listen">
            <LiveListenSettings />
          </Pane>

          {/* ── Account ──────────────────────────────────────────────── */}
          <Pane id="account"><AccountPanel /></Pane>

          {/* ── Sync & Backup ────────────────────────────────────────── */}
          <Pane id="sync">
            {accountStatus === "signedIn" ? (
              hasSync ? (
                <>
                  <SubRow
                    label="Cloud sync"
                    description="Notes, bookmarks, themes, songs, and service plans sync automatically while signed in."
                  >
                    <SyncStatusPill />
                  </SubRow>
                  <div className="px-6 lg:px-8 py-4">
                    <BackupsPanel />
                  </div>
                </>
              ) : (
                <div className="px-6 lg:px-8 py-4 space-y-2">
                  <ProGate compact feature="sync">
                    {null}
                  </ProGate>
                  <p className="font-body-ui text-[12px] text-on-surface-variant">
                    Have a pilot license key? Activate it under{" "}
                    <button
                      type="button"
                      onClick={() => setActive("account")}
                      className="text-primary underline underline-offset-2 font-medium hover:opacity-85"
                    >
                      Account
                    </button>
                    .
                  </p>
                </div>
              )
            ) : accountStatus !== "unavailable" ? (
              <SubRow
                label="Cloud sync & backups"
                description="Sign in under Account to sync notes, bookmarks, themes, songs, and service plans across devices or store encrypted cloud backups."
              >
                <button
                  type="button"
                  onClick={() => setActive("account")}
                  className="px-2.5 py-1 rounded-md text-[12px] font-body-ui ctl text-on-surface-variant transition-colors shrink-0"
                >
                  Open Account
                </button>
              </SubRow>
            ) : null}
            <TransferPanel />
          </Pane>

          {/* ── Help ─────────────────────────────────────────────────── */}
          <Pane id="help">
            {/* Tutorial / Shortcuts */}
            <SubRow label="Interactive tour" description={`Walk through the ${workspace === "presentation" ? "Presentation" : "Study"} workspace again. Essentials covers the daily basics; the full tour covers every feature and shortcut.`}>
              <TourReplayButtons onStart={() => setSettingsOpen(false)} />
            </SubRow>
            <SubRow label="Keyboard shortcuts" description="Every shortcut in one list.">
              <button
                onClick={() => setShortcutsOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-body-ui ctl text-on-surface-variant transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">keyboard</span>
                View shortcuts
              </button>
            </SubRow>

            {/* FAQs — nested accordion */}
            <AccordionSection
              id="faqs" icon="quiz" label="FAQs"
              open={isOpen("faqs")} onToggle={() => toggleSection("faqs")}
              nested
            >
              <div className="px-8 py-3 space-y-3.5">
                {([
                  { q: "How do I install Bible modules?", a: "Go to the Modules view (bookshelf icon), search for a translation, and click Install." },
                  { q: "How do I start a presentation?", a: "Click the slideshow icon in the top bar to open the Presentation window, then navigate verses from the reading view. Press Ctrl+Q to add the current verse or selected verse range to the schedule, and Ctrl+Shift+Q to open the queue panel." },
                  { q: "What are Strong's numbers?", a: "Strong's numbers link each word to its original Hebrew or Greek dictionary entry. Enable them in Study Tools settings." },
                  { q: "How do I change the font or size?", a: "Open Settings → Appearance → Text Settings to change the text you read in the app. The live output is styled by its theme instead — open Themes and edit the font, size and spacing there." },
                  { q: "How do I use the presentation verse context shortcuts?", a: forPlatform("Press Ctrl+1–4 while presentation is active: 1 = active verse only, 2 = active + next, 3 = prev + active + next, 4 = full chapter scroll.") },
                  { q: "Can I use two Bible translations side by side?", a: "Yes — click the splitscreen icon in the top bar to enable Parallel Mode, then pick the second translation from the Study Library sidebar. Enable the sync icon to scroll both panes together." },
                ] as const).map(({ q, a }) => (
                  <details key={q} className="group">
                    <summary className="font-body-ui text-[12px] text-on-surface cursor-pointer list-none flex items-start justify-between gap-2">
                      <span>{q}</span>
                      <span className="material-symbols-outlined text-[13px] text-secondary shrink-0 mt-0.5 group-open:rotate-180 transition-transform">expand_more</span>
                    </summary>
                    <p className="font-body-ui text-[12px] text-on-surface-variant mt-1.5 leading-relaxed pl-1">{a}</p>
                  </details>
                ))}
              </div>
            </AccordionSection>

            <SubRow
              label="Send error reports"
              description="When something goes wrong, sends the error message, your app version and whether you use Mac or Windows, so it can be fixed. Your account, email address and folder names are left out."
            >
              <Toggle
                value={sendErrorReports}
                onChange={(v) => { setErrorReportsEnabled(v); setSendErrorReports(v); }}
              />
            </SubRow>

            {/* Email feedback */}
            <SubRow label="Send feedback" description="Report a bug or suggest a feature.">
              <button
                onClick={() => {
                  const version = appVersion || "unknown";
                  const subject = encodeURIComponent(`Feedback regarding Yarda v${version}`);
                  const body = encodeURIComponent(
                    `Hi,\n\nI have the following question or comment:\n\n\n\n---\nYarda v${version}`
                  );
                  shellOpen(`mailto:okkodann@gmail.com?subject=${subject}&body=${body}`).catch(() => {});
                }}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-body-ui ctl text-on-surface-variant transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">mail</span>
                Email us
              </button>
            </SubRow>
          </Pane>

          {/* ── About ────────────────────────────────────────────────── */}
          <Pane id="about">
            <div className="px-6 py-3 font-body-ui text-[13px] text-on-surface-variant space-y-1.5">
              <p>Yarda — open-source desktop Bible study</p>
              <p className="text-[12px] leading-relaxed text-on-surface-variant">
                SWORD module format is copyright The SWORD Project contributors.
                Public-domain texts are freely distributable.
              </p>
            </div>
            <SheetUpdateChecker />
          </Pane>

          </div>
        </section>
      </div>
      {shortcutsOpen && <ShortcutsOverlay onClose={() => setShortcutsOpen(false)} />}
    </div>
    </ActiveSectionContext.Provider>,
    document.body,
  );
}

// ── Section panes ─────────────────────────────────────────────────────────────

const ActiveSectionContext = createContext("");

/** One page of Settings: shown only while it's the section selected in the sidebar. */
/** What verses are being split against on this computer, so a screen that splits differently can be explained. */
function SplitMeasurements() {
  const presentationActive = useAppStore((s) => s.presentationActive);
  const theme = useAppStore((s) => s.activePresentationTheme);
  const displayPrefs = useAppStore((s) => s.displayPrefs);
  const parallel = useAppStore((s) => s.parallelMode && !!s.parallelModule);
  const stage = usePresentationStage(presentationActive);
  const box = liveVerseBox(theme, displayPrefs, stage, parallel);
  return (
    <SubRow
      label="Measured on this computer"
      description={`${presentationActive ? "Live screen" : "Screen"} ${stage.w} × ${stage.h} · ${theme?.name ?? "No theme"} · text ${Math.round(verseFontPx(theme, stage))} px · verse area ${Math.round(box.w)} × ${Math.round(box.h)}`}
    >
      {null}
    </SubRow>
  );
}

function Pane({ id, children }: { id: string; children: React.ReactNode }) {
  const active = useContext(ActiveSectionContext);
  if (active !== id) return null;
  return <div className="settings-pane-in divide-y divide-outline-variant">{children}</div>;
}

// ── Accordion section ─────────────────────────────────────────────────────────

function AccordionSection({
  icon, label, open, onToggle, children, nested,
}: {
  id?: string;
  icon: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
  nested?: boolean;
}) {
  return (
    <div className={nested ? "border-t border-outline-variant" : ""}>
      <button
        onClick={onToggle}
        className={`w-full flex items-center justify-between px-6 py-3 transition-colors hover:bg-surface-container-low text-left ${
          nested ? "pl-8 bg-surface-container-lowest" : ""
        }`}
      >
        <div className="flex items-center gap-2">
          <span className={`material-symbols-outlined text-secondary ${nested ? "text-[16px]" : "text-[18px]"}`}>{icon}</span>
          <span className={`text-on-surface font-medium ${nested ? "font-body-ui text-[13px]" : "font-body-ui text-body-ui"}`}>{label}</span>
        </div>
        <span
          className={`material-symbols-outlined text-secondary motion-chevron ${nested ? "text-[16px]" : "text-[18px]"}`}
          data-open={open}
          aria-hidden="true"
        >
          expand_more
        </span>
      </button>

      <div className="motion-collapse" data-open={open} aria-hidden={!open}>
        <div className={`motion-collapse-body divide-y divide-outline-variant ${nested ? "bg-surface-container-lowest" : "bg-surface"}`}>
          {children}
        </div>
      </div>
    </div>
  );
}

// ── Slider row ────────────────────────────────────────────────────────────────

function SliderRow({ label, value, min, max, step, format, onChange }: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-3 sm:gap-4 px-4 sm:px-6 lg:px-8 py-4 min-h-[64px]">
      <span className="set-title shrink-0 w-20 sm:w-28">{label}</span>
      <input
        aria-label={label}
        type="range"
        min={min} max={max} step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="range flex-1 min-w-0 cursor-pointer"
      />
      <span className="font-body-ui tabular-nums text-[13px] text-on-surface-variant w-10 text-right shrink-0">
        {format(value)}
      </span>
    </div>
  );
}

// ── Sub-row ───────────────────────────────────────────────────────────────────

type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "up-to-date" }
  | { phase: "available"; update: Update }
  | { phase: "downloading"; downloaded: number; total: number | null }
  | { phase: "error"; message: string };

function SheetUpdateChecker() {
  const [version, setVersion] = useState("");
  const [state, setState] = useState<UpdateState>({ phase: "idle" });

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  async function handleCheck() {
    setState({ phase: "checking" });
    try {
      const result = await checkForUpdate();
      setState(
        result.status === "available"
          ? { phase: "available", update: result.update }
          : { phase: "up-to-date" },
      );
    } catch (e) {
      setState({ phase: "error", message: e instanceof Error ? e.message : "Update check failed" });
    }
  }

  async function handleInstall(update: Update) {
    setState({ phase: "downloading", downloaded: 0, total: null });
    try {
      await downloadAndInstall(update, (downloaded, total) => {
        setState({ phase: "downloading", downloaded, total });
      });
    } catch (e) {
      setState({ phase: "error", message: e instanceof Error ? e.message : "Update failed" });
    }
  }

  return (
    <SubRow label="Version" description={version ? `Currently on v${version}` : undefined}>
      {state.phase === "idle" && (
        <button
          onClick={handleCheck}
          className="px-2.5 py-1 rounded-md text-[12px] font-body-ui ctl text-on-surface-variant transition-colors"
        >
          Check for updates
        </button>
      )}
      {state.phase === "checking" && (
        <span className="font-body-ui tabular-nums text-[12px] text-on-surface-variant">Checking…</span>
      )}
      {state.phase === "up-to-date" && (
        <span className="font-body-ui tabular-nums text-[12px] text-secondary">You're up to date</span>
      )}
      {state.phase === "available" && (
        <button
          onClick={() => handleInstall(state.update)}
          className="px-2.5 py-1 rounded-md text-[12px] font-body-ui btn-primary"
        >
          Download &amp; install v{state.update.version}
        </button>
      )}
      {state.phase === "downloading" && (
        <span className="font-body-ui tabular-nums text-[12px] text-on-surface-variant">
          {state.total
            ? `Downloading… ${Math.round((state.downloaded / state.total) * 100)}%`
            : "Downloading…"}
        </span>
      )}
      {state.phase === "error" && (
        <span className="font-body-ui tabular-nums text-[12px] text-error">{state.message}</span>
      )}
    </SubRow>
  );
}

// Lets a control inside a row (a Toggle) be named by the row's label.
const RowLabelContext = createContext<string | undefined>(undefined);

function SubRow({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
  const labelId = useId();
  return (
    <RowLabelContext.Provider value={labelId}>
      <div className="set-row">
        <div className="min-w-0 flex-1 basis-48 sm:basis-64">
          <span id={labelId} className="set-title block">{label}</span>
          {description && <p className="set-desc">{description}</p>}
        </div>
        {children}
      </div>
    </RowLabelContext.Provider>
  );
}

// ── Chip button ───────────────────────────────────────────────────────────────

function ChipButton({ active, onClick, children, mono }: { active: boolean; onClick: () => void; children: React.ReactNode; mono?: boolean }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`set-ctl ${mono ? "font-metadata-mono" : ""} ${
        active
          ? "btn-primary"
          : "ctl text-on-surface-variant"
      }`}
    >
      {children}
    </button>
  );
}

// ── Shortcuts overlay ─────────────────────────────────────────────────────────

export function ShortcutsOverlay({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, true, onClose);
  const [search, setSearch] = useState("");
  const [selectedGroup, setSelectedGroup] = useState<string>("all");

  const groups = useShortcutStore((s) => s.groups);
  const activeFilters = useSearchFilterStore((s) => s.count);
  const totalCount = useMemo(() => groups.reduce((acc, g) => acc + g.shortcuts.length, 0), [groups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups.map((group) => {
      if (selectedGroup !== "all" && group.label !== selectedGroup) return null;
      if (!q) return group;
      const matchesGroup = group.label.toLowerCase().includes(q);
      const matchingShortcuts = group.shortcuts.filter((s) => {
        if (matchesGroup) return true;
        if (s.description.toLowerCase().includes(q)) return true;
        if (s.note && s.note.toLowerCase().includes(q)) return true;
        if (s.keys.some((k) => k.toLowerCase().includes(q) || forPlatform(k).toLowerCase().includes(q))) return true;
        return false;
      });
      if (matchingShortcuts.length === 0) return null;
      return { ...group, shortcuts: matchingShortcuts };
    }).filter((g): g is NonNullable<typeof g> => g !== null);
  }, [groups, search, selectedGroup]);

  const matchingCount = useMemo(() => filteredGroups.reduce((acc, g) => acc + g.shortcuts.length, 0), [filteredGroups]);

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/50 flex items-center justify-center p-4 sm:p-6"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="w-full max-w-2xl max-h-[85vh] flex flex-col glass glass-strong rounded-3xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-outline-variant shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-[20px] text-secondary">keyboard</span>
            <h2 id="shortcuts-title" className="font-headline-sm text-headline-sm text-on-surface">Keyboard Shortcuts</h2>
            <span className="font-metadata-mono text-[11px] px-2 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant">
              {matchingCount} {matchingCount === 1 ? "shortcut" : "shortcuts"}
            </span>
            {activeFilters > 0 && (
              <span className="font-metadata-mono text-[11px] px-2 py-0.5 rounded-full bg-primary text-on-primary">
                {activeFilters} search {activeFilters === 1 ? "filter" : "filters"} active
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-lg text-secondary hover:text-on-surface hover:bg-surface-container-low transition-colors"
          >
            <span className="material-symbols-outlined text-[20px]" aria-hidden="true">close</span>
          </button>
        </div>

        {/* Search & Filter Toolbar */}
        <div className="px-6 pt-4 pb-2 border-b border-outline-variant/60 space-y-3 shrink-0">
          <div className="relative">
            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-secondary pointer-events-none">
              search
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search shortcuts by name, key, or function..."
              aria-label="Search shortcuts"
              className="field w-full pl-9 pr-8 py-2 rounded-xl text-[13px] font-body-ui text-on-surface placeholder:text-on-surface-variant/60 outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-secondary hover:text-on-surface rounded"
              >
                <span className="material-symbols-outlined text-[16px] leading-none">close</span>
              </button>
            )}
          </div>

          {/* Category Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-[12px] font-body-ui scrollbar-none">
            <button
              type="button"
              onClick={() => setSelectedGroup("all")}
              className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors ${
                selectedGroup === "all"
                  ? "ctl-active font-semibold"
                  : "ctl text-on-surface-variant hover:text-on-surface"
              }`}
            >
              All ({totalCount})
            </button>
            {groups.map((group) => (
              <button
                key={group.label}
                type="button"
                onClick={() => setSelectedGroup(group.label === selectedGroup ? "all" : group.label)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg shrink-0 transition-colors ${
                  selectedGroup === group.label
                    ? "ctl-active font-semibold"
                    : "ctl text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">{group.icon}</span>
                <span>{group.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 min-h-0 px-6 py-4 space-y-6">
          {filteredGroups.length === 0 ? (
            <div className="py-12 text-center text-on-surface-variant space-y-1">
              <span className="material-symbols-outlined text-[36px] text-secondary opacity-60">search_off</span>
              <p className="font-body-ui text-[14px]">No shortcuts found matching &ldquo;{search}&rdquo;</p>
              <button
                type="button"
                onClick={() => { setSearch(""); setSelectedGroup("all"); }}
                className="mt-2 text-[12px] text-primary hover:underline"
              >
                Clear filter
              </button>
            </div>
          ) : (
            filteredGroups.map((group) => (
              <div key={group.label} className="space-y-1.5">
                <div className="flex items-center gap-1.5 pb-1 border-b border-outline-variant/40">
                  <span className="material-symbols-outlined text-[15px] text-secondary">{group.icon}</span>
                  <span className="font-body-ui font-semibold text-[12px] uppercase tracking-wider text-on-surface-variant">{group.label}</span>
                </div>
                <div className="space-y-0.5">
                  {group.shortcuts.map((s, idx) => (
                    <div
                      key={(s.id || s.description) + idx}
                      className="flex items-center justify-between gap-4 py-2 px-2.5 rounded-lg hover:bg-surface-container-low/70 transition-colors"
                    >
                      <div className="min-w-0 pr-2">
                        <span className="font-body-ui text-[13px] text-on-surface">{s.description}</span>
                        {s.note && (
                          <span className="ml-2 font-body-ui text-[11px] text-on-surface-variant italic">{s.note}</span>
                        )}
                        {s.id === "search-clear-filters" && activeFilters > 0 && (
                          <span className="ml-2 font-metadata-mono text-[11px] px-1.5 py-0.5 rounded-full bg-primary text-on-primary">{activeFilters} active</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {s.keys.map((k, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center justify-center text-on-surface px-2 py-0.5 field rounded-md shadow-xs"
                          >
                            {(k === "splitscreen" || k === "sync")
                              ? <span className="material-symbols-outlined text-[14px] leading-none">{k}</span>
                              : <span className="font-metadata-mono text-[12px]">{s.literal ? k : forPlatform(k)}</span>
                            }
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ── Toggle ────────────────────────────────────────────────────────────────────

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const labelId = useContext(RowLabelContext);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-labelledby={labelId}
      onClick={() => onChange(!value)}
      className={`relative w-11 h-6 rounded-full shrink-0 transition-colors motion-reduce:transition-none ${value ? "bg-primary" : "bg-outline"}`}
    >
      <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface transition-transform duration-150 motion-reduce:transition-none ${value ? "translate-x-5" : "translate-x-0"}`} />
    </button>
  );
}
