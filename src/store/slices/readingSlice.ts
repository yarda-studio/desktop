import type { LiveSource } from "../../lib/livePayload";
import type { StateCreator } from "zustand";
import type { AppState, VerseRef } from "../app";
import type { StrongsDocPayload } from "../../lib/presentation";
import type { StrongsVerse } from "../../features/strongs/strongsVerse";

/** How a lookup is drawn on the output: under its verse, or over the whole screen. */
export type StrongsOutputLayout = "verse" | "full";
const STRONGS_LAYOUT_KEY = "scriptura.live.strongsLayout";

function loadStrongsLayout(): StrongsOutputLayout {
  try {
    return localStorage.getItem(STRONGS_LAYOUT_KEY) === "full" ? "full" : "verse";
  } catch {
    return "verse";
  }
}

export interface ReadingSlice {
  currentRef: VerseRef;
  setCurrentRef: (ref: VerseRef) => void;

  primaryModule: string | null;
  parallelModule: string | null;
  setPrimaryModule: (id: string | null) => void;
  setParallelModule: (id: string | null) => void;
  parallelMode: boolean;
  setParallelMode: (v: boolean) => void;

  // Persisted to backend prefs via Settings/Ctrl+/-
  readingFontSize: number;
  setReadingFontSize: (n: number) => void;

  // Selected word for Strong's sheet
  selectedStrongs: string | null;
  /** Any new lookup (or closing the sheet) takes Strong's off the output screen. */
  setSelectedStrongs: (n: string | null) => void;

  /** The verse the word was looked up from; null when it didn't come from one. Cleared by setSelectedStrongs, so set it after. */
  strongsVerse: StrongsVerse | null;
  setStrongsVerse: (v: StrongsVerse | null) => void;
  /** Saved on this computer. */
  strongsLayout: StrongsOutputLayout;
  setStrongsLayout: (v: StrongsOutputLayout) => void;

  /**
   * Whether the Strong's lookup is on the output screen. A lookup is private to
   * the operator until they press "Show on output" — only then do
   * selectedStrongs/strongsGroup/strongsSource reach the output window.
   */
  strongsLive: boolean;
  setStrongsLive: (v: boolean) => void;
  /** What was on the output before the lookup covered it, so closing the lookup puts that back. */
  sourceBeforeStrongs: LiveSource | null;
  /** Which page (0-indexed) of the definition the output shows. */
  strongsPage: number;
  setStrongsPage: (n: number) => void;
  /**
   * The current lookup, formatted and paginated for the output by
   * StrongsSheet. Cleared with the selection; sent only while live.
   */
  strongsDoc: StrongsDocPayload | null;
  setStrongsDoc: (doc: StrongsDocPayload | null) => void;

  // Set when a phrase carries more than one Strong's number (e.g. a Hebrew
  // word tagged with both its content word and an untranslated grammatical
  // marker). StrongsSheet resolves all of these and picks the real content
  // word as the default view instead of guessing at the first number.
  strongsGroup: string[] | null;
  setStrongsGroup: (numbers: string[] | null) => void;

  // Which lexicon source is active in the Strongs sheet (synced to live window)
  strongsSource: string | null;
  setStrongsSource: (source: string | null) => void;
}

export const createReadingSlice: StateCreator<AppState, [], [], ReadingSlice> = (set, get) => ({
  currentRef: { book: "John", chapter: 3, verse: 16 },
  setCurrentRef: (currentRef) => set({ currentRef }),

  primaryModule: null,
  parallelModule: null,
  setPrimaryModule: (primaryModule) => set({ primaryModule }),
  setParallelModule: (parallelModule) => set({ parallelModule }),
  parallelMode: false,
  setParallelMode: (parallelMode) => set({ parallelMode }),

  readingFontSize: 18,
  setReadingFontSize: (readingFontSize) => set({ readingFontSize }),

  selectedStrongs: null,
  setSelectedStrongs: (selectedStrongs) => {
    get().setStrongsLive(false);
    set({ selectedStrongs, strongsPage: 0, strongsDoc: null, strongsVerse: null });
  },

  strongsVerse: null,
  setStrongsVerse: (strongsVerse) => set({ strongsVerse }),
  strongsLayout: loadStrongsLayout(),
  setStrongsLayout: (strongsLayout) => {
    try { localStorage.setItem(STRONGS_LAYOUT_KEY, strongsLayout); } catch { /* just won't persist */ }
    // The other layout cuts the text differently, so its pages start over.
    set({ strongsLayout, strongsPage: 0 });
  },

  strongsLive: false,
  sourceBeforeStrongs: null,
  setStrongsLive: (strongsLive) => {
    const s = get();
    if (strongsLive === s.strongsLive) return;
    if (strongsLive) {
      const before = s.liveSource;
      s.takeLive("scripture");
      set({ strongsLive, sourceBeforeStrongs: before });
    } else {
      set({ strongsLive, liveSource: s.sourceBeforeStrongs ?? s.liveSource, sourceBeforeStrongs: null });
    }
  },
  strongsPage: 0,
  setStrongsPage: (strongsPage) => set({ strongsPage: Math.max(0, strongsPage) }),
  strongsDoc: null,
  setStrongsDoc: (strongsDoc) => set({ strongsDoc }),

  strongsGroup: null,
  setStrongsGroup: (strongsGroup) => set({ strongsGroup }),

  strongsSource: null,
  // A different lexicon is different text, so its pages start over.
  setStrongsSource: (strongsSource) => set((st) => (st.strongsSource === strongsSource ? {} : { strongsSource, strongsPage: 0 })),
});
