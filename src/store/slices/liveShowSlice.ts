import type { StateCreator } from "zustand";
import type { AppState, VerseRef } from "../app";
import { useCountdown } from "../../features/countdown/countdownStore";
import type { LiveSource } from "../../lib/livePayload";

const MAX_LIVE_HISTORY = 20;
const LOGO_KEY = "scriptura.output.logo";

function loadLogo(): string | null {
  try { return localStorage.getItem(LOGO_KEY); } catch { return null; }
}

/**
 * State for the dedicated Live Show console — kept separate from the plain
 * "browse the Bible, and if presenting, whatever I browse goes out live"
 * flow that ReadingView's own Go Live button already offers. That flow is
 * intentionally left alone: it's the simple path for one person reading
 * with no queue. This slice backs the deliberate preview → Go → live
 * workflow for running a real service off the queue, where the operator
 * needs to be able to look ahead without whatever they're looking at
 * appearing on the screen behind them.
 *
 * None of this is persisted — it's live-session state, meaningless once
 * the show is over.
 */
export interface LiveShowSlice {
  /**
   * Which kind of content is on the output. Only a deliberate "put this on
   * screen" action changes it (through takeLive); opening a tab never does.
   */
  liveSource: LiveSource;
  /** Put `source` on the output. Also takes down a countdown that has already run out. */
  takeLive: (source: LiveSource) => void;

  /** Hide the words but keep the background up. */
  liveTextHidden: boolean;
  setLiveTextHidden: (v: boolean) => void;

  /** Cover the content with the church logo. */
  liveLogo: boolean;
  setLiveLogo: (v: boolean) => void;
  /** The logo picture (data URL), saved on this computer. */
  logoImage: string | null;
  /** False when the picture could not be saved. */
  setLogoImage: (image: string | null) => boolean;

  /** Lift black, standby, hidden text and logo: the live content shows normally again. */
  restoreOutput: () => void;

  /** A verse another panel wants the console to preview (never sent live by itself). */
  previewRequest: VerseRef | null;
  requestPreview: (ref: VerseRef | null) => void;

  /** Cut the live output to a plain black screen without losing liveRef's position. */
  liveBlack: boolean;
  setLiveBlack: (v: boolean) => void;

  /** A dedicated "something's wrong" screen that overrides black and live content alike. */
  liveEmergency: boolean;
  setLiveEmergency: (v: boolean) => void;

  /** Refs bumped off `currentRef` by Go, most recent first — what Back steps through. */
  liveHistory: VerseRef[];
  pushLiveHistory: (ref: VerseRef) => void;
  /** Removes and returns the most recent entry, or undefined if the stack is empty. */
  popLiveHistory: () => VerseRef | undefined;
}

export const createLiveShowSlice: StateCreator<AppState, [], [], LiveShowSlice> = (set, get) => ({
  liveSource: "scripture",
  takeLive: (liveSource) => {
    set(liveSource === "scripture"
      ? { liveSource, sourceBeforeStrongs: null }
      : { liveSource, sourceBeforeStrongs: null, strongsLive: false });
    // A timer left at 0:00 would otherwise cover whatever was just sent.
    const countdown = useCountdown.getState();
    if (countdown.status === "finished") countdown.reset();
  },

  liveTextHidden: false,
  setLiveTextHidden: (liveTextHidden) => set({ liveTextHidden }),

  liveLogo: false,
  setLiveLogo: (liveLogo) => set({ liveLogo }),
  logoImage: loadLogo(),
  setLogoImage: (logoImage) => {
    try {
      if (logoImage) localStorage.setItem(LOGO_KEY, logoImage);
      else localStorage.removeItem(LOGO_KEY);
    } catch {
      return false;
    }
    set(logoImage ? { logoImage } : { logoImage, liveLogo: false });
    return true;
  },

  restoreOutput: () => set({ liveBlack: false, liveEmergency: false, liveTextHidden: false, liveLogo: false }),

  previewRequest: null,
  requestPreview: (previewRequest) => set({ previewRequest }),

  liveBlack: false,
  setLiveBlack: (liveBlack) => set({ liveBlack }),

  liveEmergency: false,
  setLiveEmergency: (liveEmergency) => set({ liveEmergency }),

  liveHistory: [],
  pushLiveHistory: (ref) =>
    set((s) => ({ liveHistory: [ref, ...s.liveHistory].slice(0, MAX_LIVE_HISTORY) })),
  popLiveHistory: () => {
    const [top, ...rest] = get().liveHistory;
    if (top) set({ liveHistory: rest });
    return top;
  },
});
