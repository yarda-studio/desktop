import { create } from "zustand";
import { describeDisplay, findDisplay, pickOutputDisplay, type SavedDisplay } from "../lib/outputDisplay";
import { api, type MonitorInfo } from "../lib/tauri";
import { useAppStore } from "./app";

const DISPLAY_KEY = "scriptura.output.display";
const WINDOWED_KEY = "scriptura.output.windowed";

function readSaved(): SavedDisplay | null {
  try {
    const raw = JSON.parse(localStorage.getItem(DISPLAY_KEY) ?? "null");
    return raw && typeof raw === "object" ? raw as SavedDisplay : null;
  } catch {
    return null;
  }
}

function save(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* just won't be remembered */ }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface OutputState {
  monitors: MonitorInfo[];
  /** The display chosen for the output, remembered on this computer. */
  saved: SavedDisplay | null;
  /** The display the open output window was put on. */
  current: SavedDisplay | null;
  /** Keep the output in an ordinary window, for programs that capture windows. */
  windowed: boolean;
  setWindowed: (windowed: boolean) => void;
  /** The window has been asked for but is not confirmed open yet. */
  opening: boolean;
  /** Why the output could not be opened or closed. */
  error: string | null;
  /** The output's display was unplugged; its window waits, hidden, for it to come back. */
  displayLost: boolean;
  /** The last change could not be delivered, so the output may show something old. */
  relayFailed: boolean;
  setRelayFailed: (failed: boolean) => void;
  setDisplayLost: (lost: boolean) => void;

  refreshMonitors: () => Promise<MonitorInfo[]>;
  /** Open the output, on `monitorIndex` when the operator picked a display. */
  open: (monitorIndex?: number) => Promise<void>;
  close: () => Promise<void>;
  /** The window went away. `unexpected` when nobody asked for that. */
  closed: (unexpected?: boolean) => void;
  dismissError: () => void;
}

/**
 * The one owner of the output window's state. `presentationActive` (what the
 * LIVE light follows) becomes true only once the window is confirmed open.
 */
export const useOutputStore = create<OutputState>((set, get) => ({
  monitors: [],
  saved: readSaved(),
  current: null,
  windowed: (() => { try { return localStorage.getItem(WINDOWED_KEY) === "1"; } catch { return false; } })(),
  setWindowed: (windowed) => {
    save(WINDOWED_KEY, windowed ? "1" : "0");
    set({ windowed });
    const { monitors, current } = get();
    const on = findDisplay(monitors, current);
    if (useAppStore.getState().presentationActive && on) void get().open(on.index);
  },
  opening: false,
  error: null,
  displayLost: false,
  relayFailed: false,
  setRelayFailed: (relayFailed) => { if (get().relayFailed !== relayFailed) set({ relayFailed }); },
  setDisplayLost: (displayLost) => set({ displayLost }),

  refreshMonitors: async () => {
    const monitors = await api.listMonitors().catch(() => get().monitors);
    if (JSON.stringify(monitors) !== JSON.stringify(get().monitors)) set({ monitors });
    return monitors;
  },

  open: async (monitorIndex) => {
    if (get().opening) return;
    set({ opening: true, error: null });
    const app = useAppStore.getState();
    try {
      let target: MonitorInfo | undefined;
      if (app.ndiOmtMode) {
        await api.setVirtualOutputMode(true);
      } else {
        const monitors = await get().refreshMonitors();
        target = monitors.find((m) => m.index === monitorIndex) ?? pickOutputDisplay(monitors, get().saved);
        if (target && monitorIndex !== undefined) {
          const saved = describeDisplay(target);
          save(DISPLAY_KEY, JSON.stringify(saved));
          set({ saved });
        }
      }
      // Covering the operator's own display would hide the console, so there it stays a window.
      const fullscreen = !!target && !target.is_console && !get().windowed;
      await api.openPresentationWindow(target?.index, fullscreen);
      if (!(await api.getPresentationWindowSize())) throw new Error("the window closed again straight away");
      set({ opening: false, displayLost: false, current: target ? describeDisplay(target) : null });
      app.setPresentationActive(true);
    } catch (e) {
      console.error("[output] could not open", e);
      set({ opening: false, error: `The output could not be opened (${message(e)}). Nothing is showing on the screen.` });
      app.setPresentationActive(false);
    }
  },

  close: async () => {
    try {
      await api.closePresentationWindow();
      get().closed();
    } catch (e) {
      set({ error: `The output could not be closed (${message(e)}). It may still be showing.` });
    }
  },

  closed: (unexpected) => {
    useAppStore.getState().setPresentationActive(false);
    set({
      displayLost: false,
      current: null,
      ...(unexpected ? { error: "The output window closed unexpectedly. Press LIVE to open it again." } : {}),
    });
  },

  dismissError: () => set({ error: null }),
}));
