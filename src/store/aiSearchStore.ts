import { shouldTabAskListen } from "../lib/consoleLayout";
import { create } from "zustand";
import {
  searchViaAccount, errorMessage, sanitizeHits,
  extractLocalFtsQuery, findActiveModuleQuoteHits, mergeAiAndQuoteHits,
  AiSearchError, type AiHit, type Quota, type SearchTranslation,
} from "../lib/aiSearch";
import { api } from "../lib/tauri";
import { useAppStore } from "./app";
import { useAccountStore } from "./accountStore";
import { useAssistantDock } from "../components/aiSearch/assistantDockStore";

type Phase = "idle" | "loading" | "done" | "error";

interface AiSearchState {
  open: boolean;
  query: string;
  phase: Phase;
  hits: AiHit[];
  error: string | null;
  quota: Quota | null;

  setOpen: (open: boolean) => void;
  toggle: () => void;
  /** Opens the panel and runs `query` (or just opens it when empty). */
  ask: (query: string) => void;
  /** Inits account store; safe to call repeatedly. */
  ensureReady: () => Promise<void>;
  /** Forget results and errors. */
  reset: () => void;
}

// Only the newest question may write results; an older, slower answer is dropped.
let latest = 0;
let readyPromise: Promise<void> | null = null;

/**
 * A question asked before signing in waits in the prompt box.
 * Called once sign-in succeeds, to run the pending question immediately.
 */
export function resumePendingQuestion() {
  const { query, phase, hits, ask } = useAiSearchStore.getState();
  if (query && phase === "idle" && hits.length === 0) ask(query);
}

export const useAiSearchStore = create<AiSearchState>()((set, get) => ({
  open: useAssistantDock.getState().mode === "ask",
  query: "",
  phase: "idle",
  hits: [],
  error: null,
  quota: null,

  setOpen: (open) => {
    const app = useAppStore.getState();
    if (open) {
      app.addConsoleModule(app.consoleMergeAskListen ? "assistant" : "ask");
      useAssistantDock.getState().openTab("ask");
      set({ open: true });
    } else {
      useAssistantDock.getState().openTab("listen");
      set({ open: false });
    }
  },
  toggle: () => {
    const app = useAppStore.getState();
    const tabbed = !app.consoleEditMode && shouldTabAskListen(app.consoleSlots, window.innerWidth);
    if (app.consoleMergeAskListen || tabbed) {
      if (!tabbed && !app.consoleSlots.includes("assistant")) {
        app.addConsoleModule("assistant");
        useAssistantDock.getState().openTab("ask");
        set({ open: true });
        return;
      }
      const nextMode = useAssistantDock.getState().mode === "ask" ? "listen" : "ask";
      useAssistantDock.getState().openTab(nextMode);
      set({ open: nextMode === "ask" });
      return;
    }

    const isAskVisible = app.consoleSlots.includes("ask");
    if (isAskVisible) {
      app.removeConsoleModule("ask");
      useAssistantDock.getState().openTab("listen");
      set({ open: false });
    } else {
      app.addConsoleModule("ask");
      useAssistantDock.getState().openTab("ask");
      set({ open: true });
    }
  },

  ask: (raw) => {
    const query = raw.trim();
    const app = useAppStore.getState();
    app.addConsoleModule(app.consoleMergeAskListen ? "assistant" : "ask");
    useAssistantDock.getState().openTab("ask");
    set({ open: true });
    if (!query) return;

    const id = ++latest;
    set({ query, phase: "idle", error: null });

    void (async () => {
      await get().ensureReady();
      if (id !== latest) return;

      const accountStatus = useAccountStore.getState().status;
      if (accountStatus !== "signedIn") {
        // Not signed in: keep question in prompt box, panel shows sign-in form
        return;
      }

      set({ phase: "loading" });
      try {
        const primaryModule = useAppStore.getState().primaryModule;
        let translation: SearchTranslation | undefined;
        if (primaryModule) {
          const mods = await api.listInstalledModules().catch(() => []);
          const activeMod = mods.find((m) => m.id === primaryModule);
          translation = {
            module: primaryModule,
            name: activeMod?.name,
            language: activeMod?.language,
          };
        }

        const ftsQuery = primaryModule ? extractLocalFtsQuery(query) : null;
        const localPromise = primaryModule && ftsQuery
          ? api.search(ftsQuery, { modules: [primaryModule], page_size: 8 }).catch(() => [])
          : Promise.resolve([]);

        const [{ hits, quota }, localResults] = await Promise.all([
          searchViaAccount(query, 10, translation),
          localPromise,
        ]);
        if (id !== latest) return;

        const cloudHits = sanitizeHits(hits);
        const quoteHits = primaryModule
          ? findActiveModuleQuoteHits(query, localResults, cloudHits)
          : [];
        set({
          phase: "done",
          hits: mergeAiAndQuoteHits(cloudHits, quoteHits),
          quota: quota ?? get().quota,
        });
      } catch (e) {
        if (id !== latest) return;
        set({
          phase: "error",
          error: errorMessage(e),
          hits: [],
          quota: e instanceof AiSearchError && e.quota ? e.quota : get().quota,
        });
      }
    })();
  },

  ensureReady: () => {
    readyPromise ??= (async () => {
      await useAccountStore.getState().init();
    })();
    return readyPromise;
  },

  reset: () => {
    latest++;
    set({ phase: "idle", hits: [], error: null, query: "", quota: null });
  },
}));

useAssistantDock.subscribe((dock) => {
  const nextOpen = dock.mode === "ask";
  if (useAiSearchStore.getState().open !== nextOpen) {
    useAiSearchStore.setState({ open: nextOpen });
  }
});
