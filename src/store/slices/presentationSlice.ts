import type { StateCreator } from "zustand";
import { api } from "../../lib/tauri";
import type { AppState } from "../app";

const NDI_OMT_MODE_KEY = "scriptura.outputs.ndiOmtMode";

function readNdiOmtMode(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(NDI_OMT_MODE_KEY) === "1";
  } catch {
    return false;
  }
}

export interface PresentationSlice {
  presentationActive: boolean;
  setPresentationActive: (v: boolean) => void;
  /**
   * When true, "presentation" runs invisibly at 1920x1080 for NDI/OMT
   * capture instead of opening a visible window on screen.
   */
  ndiOmtMode: boolean;
  setNdiOmtMode: (enabled: boolean) => Promise<void>;
  /** 0-indexed part of the active verse to display (0 = "a", 1 = "b", …). */
  versePart: number;
  setVersePart: (n: number) => void;
}

export const createPresentationSlice: StateCreator<AppState, [], [], PresentationSlice> = (set, get) => ({
  presentationActive: false,
  setPresentationActive: (presentationActive) => set({ presentationActive }),
  ndiOmtMode: readNdiOmtMode(),
  setNdiOmtMode: async (enabled) => {
    const prev = get().ndiOmtMode;
    try {
      localStorage.setItem(NDI_OMT_MODE_KEY, enabled ? "1" : "0");
    } catch {
      /* ignore storage errors */
    }
    set({ ndiOmtMode: enabled });
    if (prev !== enabled && get().presentationActive) {
      set({ presentationActive: false });
    }
    await api.setVirtualOutputMode(enabled).catch(() => {});
  },
  versePart: 0,
  setVersePart: (versePart) => set({ versePart }),
});
