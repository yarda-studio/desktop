import { create } from "zustand";

export type AssistantMode = "ask" | "listen";

const MODE_KEY = "scriptura.live.assistantMode";

function readMode(): AssistantMode {
  try {
    return localStorage.getItem(MODE_KEY) === "listen" ? "listen" : "ask";
  } catch {
    return "ask";
  }
}

function persist(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore storage failures */
  }
}

interface AssistantDockState {
  /** Active tab inside the permanently visible Ask Scripture | Listen module. */
  mode: AssistantMode;
  setMode: (mode: AssistantMode) => void;
  openTab: (mode: AssistantMode) => void;
  toggleTab: (mode: AssistantMode) => void;
}

export const useAssistantDock = create<AssistantDockState>()((set, get) => ({
  mode: readMode(),

  setMode: (mode) => {
    persist(MODE_KEY, mode);
    set({ mode });
  },

  openTab: (mode) => {
    persist(MODE_KEY, mode);
    set({ mode });
  },

  toggleTab: (mode) => {
    const next = get().mode === mode ? (mode === "ask" ? "listen" : "ask") : mode;
    persist(MODE_KEY, next);
    set({ mode: next });
  },
}));
