import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAppStore } from "./store/app";
import { api } from "./lib/tauri";
import { applyAccent, isAccentId } from "./lib/accents";
import { applyConsoleCompactness } from "./lib/consoleDensity";
import { useDisplayScale } from "./hooks/useDisplayScale";
import { useBuiltinLexicons } from "./features/lexicons/builtinLexiconStore";
import { importLegacyLocalStorageIfNeeded } from "./lib/legacyImport";
import { useDialogA11y } from "./hooks/useDialogA11y";
import TopBar from "./components/TopBar";
import SideNav, { SIDE_NAV_VIEWS, RAIL_WIDTH_PX } from "./components/SideNav";
import PresentationTopBar from "./components/PresentationTopBar";
import ReadingView from "./views/ReadingView";
import EmptyLibrary from "./views/EmptyLibrary";
import ServiceOrderPanel from "./components/ServiceOrderPanel";
import ErrorBoundary from "./components/ErrorBoundary";
import PlanController from "./features/plan/PlanController";
import { ResizeHandle, useResizable } from "./hooks/useResizable";
import { OnboardingHost } from "./features/onboarding";
import { initEntitlementSync } from "./features/entitlements";
import { startErrorReports } from "./lib/errorReports";
import { startSyncEngine, registerSyncParticipant, FirstDevicePrompt } from "./features/sync";
import { planSyncParticipant } from "./features/plan/planSync";
import { songsSyncParticipant } from "./features/songs/songsSync";
import { useSongsStore } from "./features/songs/songsStore";
import { syncOrgSongsToLocalCache } from "./features/songs/teamSongs";
import { useOrgStore } from "./features/orgs/orgStore";
import { useSharedLibraryStore } from "./features/sharedLibrary/sharedLibraryStore";
import { useEntitlementStore } from "./features/entitlements/entitlementStore";
import { FirstRunSetup } from "./features/firstRun";
import { useWebOutput } from "./features/remote/webOutput";
import { TeamScriptureNotificationHost, TeamShareModal } from "./features/teamShare";
import { AudioEngine, useAudioStore } from "./features/audio";
import PricingModal from "./components/account/PricingModal";

const ModuleManager = lazy(() => import("./views/ModuleManager"));
const SearchResults = lazy(() => import("./views/SearchResults"));
const SearchHistory = lazy(() => import("./views/SearchHistory"));
const BookmarksNotes = lazy(() => import("./views/BookmarksNotes"));
const SongsView = lazy(() => import("./features/songs/SongsView"));
const CustomizationStudio = lazy(() => import("./views/CustomizationStudio"));
const SlidesView = lazy(() => import("./features/slides/SlidesView"));
const LiveShowRunner = lazy(() => import("./views/LiveShowRunner"));

export default function App() {
  const {
    view, theme, setTheme, hasModules, setHasModules, setPrimaryModule, setCurrentRef, setView,
    setShowStrongs, setReadingFontSize, isFullscreen, serviceOrderOpen, setServiceOrderOpen,
    modulesModalOpen, setModulesModalOpen,
    hydrateDisplayPrefs, hydrateStudyTools, hydrateSearchHistory, hydrateServiceOrder, hydratePresentationThemes,
    hydrateWorkspace, workspace, accent, setAccent, setMarkerStrongs, consoleCompactness,
  } = useAppStore();
  const presenting = workspace === "presentation";
  useDisplayScale(presenting);
  const showSideNav = !presenting && !isFullscreen && SIDE_NAV_VIEWS.includes(view);
  // Set on a fresh install: the app is held behind a setup screen until the
  // KJV and Strong's lexicons have fully downloaded.
  const [firstRun, setFirstRun] = useState<{ required: string[]; installed: string[] } | null>(null);
  const finishFirstRun = useRef<() => void>(() => {});
  const queueDrawerW = useResizable({
    storageKey: "scriptura.queueDrawerWidth", initial: 324, min: 260, axis: "x", invert: true,
    max: () => Math.max(260, Math.round(window.innerWidth * 0.7)),
  });

  // Keep views strictly partitioned between Study and Presentation workspaces:
  // Presentation mode never exposes Study's sidebar or Study-only sections
  // (reading, search, history, bookmarks, notes), and Study mode never
  // exposes Presentation-only screens.
  useEffect(() => {
    if (!presenting && (view === "live" || view === "customize" || view === "songs" || view === "slides")) {
      setView("reading");
    }
    if (presenting) {
      useAudioStore.getState().closePlayer();
      if (
        view === "reading" ||
        view === "search" ||
        view === "history" ||
        view === "bookmarks" ||
        view === "notes" ||
        (view === "modules" && hasModules)
      ) {
        setView("live");
      }
    } else if (modulesModalOpen) {
      setModulesModalOpen(false);
    }
  }, [presenting, view, hasModules, modulesModalOpen, setView, setModulesModalOpen]);

  // Accent colour preset (ink = no attribute)
  useEffect(() => { applyAccent(accent); }, [accent]);

  // Console compactness CSS variables (smoothly adjusts spacing across Presentation views)
  useEffect(() => { applyConsoleCompactness(consoleCompactness); }, [consoleCompactness]);

  // Hydrate web output status on launch so OBS/browser outputs receive live state immediately even when no monitor window is open.
  useEffect(() => { void useWebOutput.getState().refresh(); }, []);

  // Synchronize entitlements across auth and window focus
  useEffect(() => { initEntitlementSync(); }, []);

  // The service plan and personal songs sync alongside the engine
  useEffect(() => registerSyncParticipant(planSyncParticipant), []);
  useEffect(() => registerSyncParticipant(songsSyncParticipant), []);

  // Send logged errors to the admin portal (Settings → Help has the switch)
  useEffect(() => startErrorReports(), []);

  // Background Cloud Sync engine
  useEffect(() => { return startSyncEngine(); }, []);

  // Auto-select the first org if none is chosen yet so team songs sync immediately
  const orgs = useEntitlementStore((s) => s.entitlements.orgs);
  const currentOrgId = useOrgStore((s) => s.currentOrgId);
  const setCurrentOrgId = useOrgStore((s) => s.setCurrentOrgId);
  useEffect(() => {
    if (!currentOrgId && orgs.length > 0) {
      setCurrentOrgId(orgs[0].id);
    }
  }, [currentOrgId, orgs, setCurrentOrgId]);

  // Keep active org's shared songs loaded, subscribed via Realtime, and cached in songs.db
  const hasSharedLibrary = useEntitlementStore((s) => s.has("shared_library"));
  const sharedResources = useSharedLibraryStore((s) => s.resources);
  useEffect(() => {
    if (!currentOrgId || !hasSharedLibrary) return;
    void useSharedLibraryStore.getState().loadResources(currentOrgId);
    const unsub = useSharedLibraryStore.getState().subscribeRealtime(currentOrgId);
    return () => unsub();
  }, [currentOrgId, hasSharedLibrary]);

  useEffect(() => {
    if (!currentOrgId) {
      void useSongsStore.getState().refresh();
      return;
    }
    void syncOrgSongsToLocalCache(currentOrgId, sharedResources)
      .then(() => useSongsStore.getState().refresh())
      .catch(() => {});
  }, [currentOrgId, sharedResources]);

  // Apply theme class to root element
  const themeAppliedOnce = useRef(false);
  useEffect(() => {
    const root = document.documentElement;
    const next = theme === "system"
      ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : theme;
    const other = next === "dark" ? "light" : "dark";
    if (root.classList.contains(next) && !root.classList.contains(other)) {
      themeAppliedOnce.current = true;
      return;
    }
    const swap = () => {
      root.classList.remove("light", "dark");
      root.classList.add(next);
    };
    // Cross-fade between palettes — but not on the very first paint, and not
    // for people who've asked their OS for reduced motion. The browser fades a
    // snapshot of the old screen into the new one on the GPU, so it stays
    // smooth even with the frosted-glass panels; animating every element's
    // colours (the earlier approach) repainted the blurred layers each frame
    // and stuttered. Without the API the theme simply switches instantly.
    const animate = themeAppliedOnce.current && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    themeAppliedOnce.current = true;
    const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
    if (animate && vt) vt.call(document, swap);
    else swap();
  }, [theme]);

  // On launch: import any pre-consolidation localStorage data (one-time, see
  // lib/legacyImport.ts), then load preferences + reading position + search
  // history + service order + check for installed modules. The import must
  // finish before the hydration fetches below run, so a device upgrading from
  // an older version sees its imported data immediately instead of only after
  // a second launch.
  useEffect(() => {
    async function init() {
      try {
        await importLegacyLocalStorageIfNeeded();

        const [modules, pos, prefs, searchHistory, serviceOrder, presentationThemes] = await Promise.all([
          api.listInstalledModules(),
          api.getReadingPosition(),
          api.getPreferences(),
          api.listSearchHistory(),
          api.listServiceOrder(),
          api.listPresentationThemes(),
        ]);

        setTheme(prefs.theme);
        if (isAccentId(prefs.accent)) setAccent(prefs.accent);
        setShowStrongs(prefs.show_strongs);
        setReadingFontSize(prefs.font_size_reading);
        hydrateDisplayPrefs(prefs);
        hydrateStudyTools(prefs);
        hydrateSearchHistory(searchHistory);
        hydrateServiceOrder(serviceOrder);
        hydratePresentationThemes(presentationThemes);
        hydrateWorkspace(prefs.workspace);

        // Auto-install reference modules silently — always, even on first
        // launch. On a fresh install with no Bible at all, also fetch the
        // KJV so the app opens to something readable instead of an empty
        // library. Install failures (offline, blocked) are logged, not
        // fatal — the Modules screen is still there to retry from.
        const installedIds = new Set(modules.map((m) => m.id));
        const hadBible = modules.some((m) => m.category === "Bible");
        const wanted = ["StrongsGreek", "StrongsHebrew", "TSK"];
        let modernSeeded = false;
        try {
          modernSeeded = window.localStorage?.getItem("scriptura.modernBiblesSeeded") === "1";
        } catch {
          modernSeeded = false;
        }
        const extraModern = hadBible && !modernSeeded ? ["BSB", "engweb2025peb"] : [];
        const missing = hadBible
          ? [...wanted, ...extraModern].filter((id) => !installedIds.has(id))
          : [];
        if (hadBible && !modernSeeded) {
          try {
            window.localStorage?.setItem("scriptura.modernBiblesSeeded", "1");
          } catch {
            // Ignore private-storage restrictions.
          }
        }
        const installsPromise = (async () => {
          for (const id of missing) {
            try {
              await api.installModule(id);
            } catch (e) {
              console.error(`[auto-install ${id}]`, e);
            }
          }
        })();

        // Grammatical markers (G3588, H853…) are left out of the clickable
        // Strong's tags. Look again once any lexicon installs settle.
        const loadMarkers = () => api.listMarkerStrongs().then(setMarkerStrongs).catch(() => {});
        loadMarkers();
        if (missing.length > 0) installsPromise.then(loadMarkers);

        // STEPBible-Data's richer companion lexicons (see the Strong's sheet's
        // pill switcher) aren't SWORD modules, so they don't go through
        // installModule — pre-fetch the two smaller ones now so the first
        // pill click doesn't have to wait on a multi-second download. The
        // full LSJ lexicon (~32MB, opt-in "deep dive" tier) stays lazy —
        // fetched on first actual use instead.
        // The built-in lexicons (these two, plus Thayer and the optional full LSJ) show in the module list.
        // Load their on/off state now, and again once the downloads land so they count as installed.
        void useBuiltinLexicons.getState().load();
        const refreshBuiltin = () => { void useBuiltinLexicons.getState().load(); };
        api.ensureStepBibleLexicon("TBESG").catch(() => {}).then(refreshBuiltin);
        api.ensureStepBibleLexicon("TBESH").catch(() => {}).then(refreshBuiltin);

        // Only a Bible can be the reading module. A library holding just
        // lexicons (StrongsGreek, TSK…) used to fall back to modules[0] and
        // try to read John 3 out of a dictionary.
        const start = (installed: typeof modules) => {
          const bible = installed.find((m) => m.category === "Bible");
          if (!bible) return false;
          setHasModules(true);
          setPrimaryModule(bible.id);
          // Presentation-mode operators land straight in the Live Show console
          // instead of the reading view — study mode keeps today's default.
          setView(prefs.workspace === "presentation" ? "live" : "reading");
          if (pos) {
            setCurrentRef({ book: pos.book, chapter: pos.chapter, verse: pos.verse });
          }
          // Rebuild FTS index for any module that wasn't indexed
          for (const m of installed) {
            if (!m.index_built) {
              api.rebuildSearchIndex(m.id).catch((e) => console.error("[fts rebuild]", m.id, e));
            }
          }
          return true;
        };

        if (!start(modules)) {
          setHasModules(false);
          setView("modules");
          // First launch: hold the app behind the setup screen until the KJV
          // and both Strong's lexicons are on disk, then open into reading.
          // TSK (cross-references) is not needed to read, so it installs
          // quietly afterwards.
          const required = ["KJV", "StrongsGreek", "StrongsHebrew"];
          finishFirstRun.current = async () => {
            const after = await api.listInstalledModules().catch(() => []);
            loadMarkers();
            start(after);
            setFirstRun(null);
            try {
              window.localStorage?.setItem("scriptura.modernBiblesSeeded", "1");
            } catch {
              // Ignore private-storage restrictions.
            }
            const afterIds = new Set(after.map((m) => m.id));
            void (async () => {
              for (const id of ["TSK", "BSB", "engweb2025peb"]) {
                if (afterIds.has(id)) continue;
                try {
                  await api.installModule(id);
                } catch (e) {
                  console.error(`[auto-install ${id}]`, e);
                }
              }
            })();
          };
          setFirstRun({ required, installed: required.filter((id) => installedIds.has(id)) });
        }
      } catch (err) {
        // Backend not yet available (dev mode without Tauri) — show modules view
        console.error("[startup] init failed", err);
        setView("modules");
      }
    }
    init();
  }, []);

  return (
    <div className="h-dvh flex flex-col overflow-hidden ambient text-on-background font-body-ui text-body-ui selection:bg-secondary-container selection:text-on-secondary-container">
      {!isFullscreen && (presenting ? <PresentationTopBar /> : <TopBar />)}

      {/* The service plan drives all three output tabs; each tab shows it at the top of its Schedule column.
          This does its loading and Shift+Page keys once for all of them. */}
      {!isFullscreen && presenting && (view === "live" || view === "songs" || view === "slides") && (
        <ErrorBoundary compact label="Service plan">
          <PlanController />
        </ErrorBoundary>
      )}

      <div className="relative flex flex-1 overflow-hidden">
        {/* One side navigation for every screen that has one: a slim icon rail that opens over the content on hover. */}
        {showSideNav && <SideNav />}
        <div className="motion-view flex flex-1 overflow-hidden" style={showSideNav ? { paddingLeft: RAIL_WIDTH_PX } : undefined}>
          {/* Each view gets its own boundary so a crash in one (e.g. Modules) can't
              take TopBar and the rest of the shell down with it — "Go back" just
              switches views, which unmounts the crashed tree instead of reloading. */}
          <Suspense fallback={null}>
            {!presenting && view === "reading" && (
              <ErrorBoundary label="Reading" onReset={() => setView("modules")} resetLabel="Go to Modules">
                {hasModules ? <ReadingView /> : <EmptyLibrary />}
              </ErrorBoundary>
            )}
            {(!presenting || !hasModules) && view === "modules" && (
              <ErrorBoundary label="Modules" onReset={() => setView(presenting ? "live" : "reading")} resetLabel={presenting ? "Back to Live Show" : "Go to Reading"}>
                <ModuleManager />
              </ErrorBoundary>
            )}
            {!presenting && view === "search" && (
              <ErrorBoundary label="Search" onReset={() => setView("reading")} resetLabel="Go to Reading">
                <SearchResults />
              </ErrorBoundary>
            )}
            {!presenting && view === "history" && (
              <ErrorBoundary label="History" onReset={() => setView("reading")} resetLabel="Go to Reading">
                <SearchHistory />
              </ErrorBoundary>
            )}
            {presenting && view === "customize" && (
              <ErrorBoundary label="Customization Studio" onReset={() => setView("live")} resetLabel="Back to Live Show">
                <CustomizationStudio />
              </ErrorBoundary>
            )}
            {presenting && view === "songs" && (
              <ErrorBoundary label="Songs" onReset={() => setView("live")} resetLabel="Back to Live Show">
                <SongsView />
              </ErrorBoundary>
            )}
            {presenting && view === "slides" && (
              <ErrorBoundary label="Slides" onReset={() => setView("live")} resetLabel="Back to Live Show">
                <SlidesView />
              </ErrorBoundary>
            )}
            {presenting && view === "live" && (
              <ErrorBoundary label="Live Show" onReset={() => setView("live")} resetLabel="Reload Live Show">
                <LiveShowRunner />
              </ErrorBoundary>
            )}
            {!presenting && (view === "bookmarks" || view === "notes") && (
              <ErrorBoundary key={view} label={view === "bookmarks" ? "Bookmarks" : "Notes"} onReset={() => setView("reading")} resetLabel="Go to Reading">
                <BookmarksNotes />
              </ErrorBoundary>
            )}
          </Suspense>
        </div>
        {!isFullscreen && presenting && (
          <div
            className={`absolute inset-0 z-20 flex justify-end transition-all duration-200 ${serviceOrderOpen ? "pointer-events-auto" : "pointer-events-none"}`}
            onClick={() => setServiceOrderOpen(false)}
          >
            <div
              style={{ width: queueDrawerW.size, maxWidth: "calc(100vw - 1.5rem)" }}
              className={`relative p-3 h-full ${queueDrawerW.dragging ? "" : "transition-transform duration-200 ease-in-out"} ${serviceOrderOpen ? "translate-x-0" : "translate-x-full"}`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="absolute left-0 top-0 bottom-0 z-10 flex items-center">
                <ResizeHandle axis="x" label="service queue" dragging={queueDrawerW.dragging} handleProps={queueDrawerW.handleProps} />
              </div>
              <ServiceOrderPanel />
            </div>
          </div>
        )}
      </div>
      {firstRun && (
        <FirstRunSetup
          required={firstRun.required}
          installed={firstRun.installed}
          onComplete={() => finishFirstRun.current()}
          onSkip={() => setFirstRun(null)}
        />
      )}
      <OnboardingHost />
      <FirstDevicePrompt />
      <TeamScriptureNotificationHost />
      <TeamShareModal />
      <PricingModal />
      {presenting && modulesModalOpen && (
        <ModulesModal onClose={() => setModulesModalOpen(false)} />
      )}
      {!presenting && (
        <ErrorBoundary fallback={null} onError={() => useAudioStore.getState()._reportEngineCrash()}>
          <AudioEngine />
        </ErrorBoundary>
      )}
    </div>
  );
}

/** Modal host for Module Library in Presentation mode so Live Show stays intact underneath. */
function ModulesModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, true, () => {
    if (dialogRef.current?.querySelector('[role="dialog"]')) return;
    onClose();
  });

  return createPortal(
    <div
      className="motion-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/55 backdrop-blur-sm p-2 sm:p-6"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Module Library"
        className="w-full max-w-[1140px] h-[88vh] rounded-3xl glass glass-strong overflow-hidden flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <ErrorBoundary label="Modules" onReset={onClose} resetLabel="Close">
          <Suspense fallback={null}>
            <ModuleManager onClose={onClose} />
          </Suspense>
        </ErrorBoundary>
      </div>
    </div>,
    document.body,
  );
}
