import type { StateCreator } from "zustand";
import type { AppState, Theme } from "../app";
import type { AccentId } from "../../lib/accents";
import {
  clampCompactness,
  readConsoleCompactness,
  readSplitConsoleColumns,
  writeConsoleCompactness,
  writeSplitConsoleColumns,
} from "../../lib/consoleDensity";
import {
  DEFAULT_CONSOLE_MODULE_ALIGN,
  DEFAULT_CONSOLE_MODULE_FILL,
  DEFAULT_CONSOLE_SLOTS,
  DEFAULT_CONSOLE_WEIGHTS,
  addModuleToSlots,
  assignSlotModule,
  mergeSlotsAskListen,
  normalizeSlots,
  normalizeWeights,
  readConsoleMergeAskListen,
  readConsoleModuleAlign,
  readConsoleModuleFill,
  readConsoleSlots,
  readConsoleWeights,
  removeModuleFromSlots,
  removeSlotFromSlots,
  swapConsoleSlots as swapSlotsInLayout,
  writeConsoleMergeAskListen,
  writeConsoleModuleAlign,
  writeConsoleModuleFill,
  writeConsoleSlots,
  writeConsoleWeights,
  type ConsoleModuleAlign,
  type ConsoleModuleFill,
  type ConsoleModuleId,
  type ConsoleModuleWeights,
  type ConsoleSlots,
} from "../../lib/consoleLayout";

export interface UiSlice {
  theme: Theme;
  setTheme: (t: Theme) => void;
  accent: AccentId;
  setAccent: (a: AccentId) => void;
  isFullscreen: boolean;
  setIsFullscreen: (v: boolean) => void;
  settingsOpen: boolean;
  setSettingsOpen: (v: boolean) => void;
  modulesModalOpen: boolean;
  setModulesModalOpen: (v: boolean) => void;
  consoleCompactness: number;
  setConsoleCompactness: (value: number) => void;
  splitConsoleColumns: boolean;
  setSplitConsoleColumns: (v: boolean) => void;
  consoleMergeAskListen: boolean;
  setConsoleMergeAskListen: (merge: boolean) => void;
  consoleEditMode: boolean;
  setConsoleEditMode: (editing: boolean) => void;
  consoleSlots: ConsoleSlots;
  setConsoleSlots: (slots: ConsoleSlots) => void;
  swapConsoleSlots: (slotA: number, slotB: number) => void;
  assignConsoleSlot: (slotIndex: number, moduleId: ConsoleModuleId | null) => void;
  addConsoleModule: (moduleId: ConsoleModuleId, preferredSlot?: number) => void;
  removeConsoleModule: (moduleId: ConsoleModuleId) => void;
  removeConsoleSlot: (slotIndex: number) => void;
  consoleModuleFill: ConsoleModuleFill;
  setConsoleModuleFill: (fill: ConsoleModuleFill) => void;
  consoleModuleAlign: ConsoleModuleAlign;
  setConsoleModuleAlign: (align: ConsoleModuleAlign) => void;
  consoleModuleWeights: ConsoleModuleWeights;
  setConsoleModuleWeights: (weights: ConsoleModuleWeights) => void;
  resetConsoleLayout: () => void;
}

const initialMergeAskListen = readConsoleMergeAskListen();

export const createUiSlice: StateCreator<AppState, [], [], UiSlice> = (set, get) => ({
  theme: "dark",
  setTheme: (theme) => set({ theme }),
  accent: "yarda",
  setAccent: (accent) => set({ accent }),
  isFullscreen: false,
  setIsFullscreen: (isFullscreen) => set({ isFullscreen }),
  settingsOpen: false,
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  modulesModalOpen: false,
  setModulesModalOpen: (modulesModalOpen) => set({ modulesModalOpen }),
  consoleCompactness: readConsoleCompactness(),
  setConsoleCompactness: (value) => {
    const consoleCompactness = clampCompactness(value);
    writeConsoleCompactness(consoleCompactness);
    set({ consoleCompactness });
  },
  splitConsoleColumns: readSplitConsoleColumns(),
  setSplitConsoleColumns: (splitConsoleColumns) => {
    writeSplitConsoleColumns(splitConsoleColumns);
    set({ splitConsoleColumns });
  },
  consoleMergeAskListen: initialMergeAskListen,
  setConsoleMergeAskListen: (consoleMergeAskListen) => {
    const consoleSlots = mergeSlotsAskListen(get().consoleSlots, consoleMergeAskListen);
    writeConsoleMergeAskListen(consoleMergeAskListen);
    writeConsoleSlots(consoleSlots);
    set({ consoleMergeAskListen, consoleSlots });
  },
  consoleEditMode: false,
  setConsoleEditMode: (consoleEditMode) => set({ consoleEditMode }),
  consoleSlots: readConsoleSlots(undefined, initialMergeAskListen),
  setConsoleSlots: (slots) => {
    const consoleSlots = mergeSlotsAskListen(normalizeSlots(slots), get().consoleMergeAskListen);
    writeConsoleSlots(consoleSlots);
    set({ consoleSlots });
  },
  swapConsoleSlots: (slotA, slotB) => {
    const consoleSlots = swapSlotsInLayout(get().consoleSlots, slotA, slotB);
    writeConsoleSlots(consoleSlots);
    set({ consoleSlots });
  },
  assignConsoleSlot: (slotIndex, moduleId) => {
    const consoleSlots = assignSlotModule(get().consoleSlots, slotIndex, moduleId);
    writeConsoleSlots(consoleSlots);
    set({ consoleSlots });
  },
  addConsoleModule: (moduleId, preferredSlot) => {
    const consoleSlots = addModuleToSlots(get().consoleSlots, moduleId, preferredSlot);
    writeConsoleSlots(consoleSlots);
    set({ consoleSlots });
  },
  removeConsoleModule: (moduleId) => {
    const consoleSlots = removeModuleFromSlots(get().consoleSlots, moduleId);
    writeConsoleSlots(consoleSlots);
    set({ consoleSlots });
  },
  removeConsoleSlot: (slotIndex) => {
    const consoleSlots = removeSlotFromSlots(get().consoleSlots, slotIndex);
    writeConsoleSlots(consoleSlots);
    set({ consoleSlots });
  },
  consoleModuleFill: readConsoleModuleFill(),
  setConsoleModuleFill: (consoleModuleFill) => {
    writeConsoleModuleFill(consoleModuleFill);
    set({ consoleModuleFill });
  },
  consoleModuleAlign: readConsoleModuleAlign(),
  setConsoleModuleAlign: (consoleModuleAlign) => {
    writeConsoleModuleAlign(consoleModuleAlign);
    set({ consoleModuleAlign });
  },
  consoleModuleWeights: readConsoleWeights(),
  setConsoleModuleWeights: (weights) => {
    const consoleModuleWeights = normalizeWeights(weights);
    writeConsoleWeights(consoleModuleWeights);
    set({ consoleModuleWeights });
  },
  resetConsoleLayout: () => {
    const consoleSlots = mergeSlotsAskListen(DEFAULT_CONSOLE_SLOTS, get().consoleMergeAskListen);
    const consoleModuleWeights = { ...DEFAULT_CONSOLE_WEIGHTS };
    writeConsoleSlots(consoleSlots);
    writeConsoleModuleFill(DEFAULT_CONSOLE_MODULE_FILL);
    writeConsoleModuleAlign(DEFAULT_CONSOLE_MODULE_ALIGN);
    writeConsoleWeights(consoleModuleWeights);
    set({
      consoleSlots,
      consoleModuleFill: DEFAULT_CONSOLE_MODULE_FILL,
      consoleModuleAlign: DEFAULT_CONSOLE_MODULE_ALIGN,
      consoleModuleWeights,
    });
  },
});
