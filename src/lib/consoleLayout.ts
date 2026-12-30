export type ConsoleModuleId = "schedule" | "preview" | "live" | "library" | "ask" | "listen" | "assistant";

export type ConsoleSlotValue = ConsoleModuleId | null;
export type ConsoleSlots = [
  ConsoleSlotValue,
  ConsoleSlotValue,
  ConsoleSlotValue,
  ConsoleSlotValue,
  ConsoleSlotValue,
  ConsoleSlotValue,
];

export type ConsoleRow = "top" | "bottom";
export type ConsoleModuleFill = "fill" | "fixed";
export type ConsoleModuleAlign = "left" | "center" | "right";
export type ConsoleModuleWeights = Record<ConsoleModuleId, number>;

export interface ConsoleModuleMeta {
  id: ConsoleModuleId;
  label: string;
  shortLabel: string;
  icon: string;
  description: string;
  defaultSlot: number;
  defaultWeight: number;
  minWeight: number;
  /** Narrowest width, in px, that keeps the module's controls whole. */
  minWidthPx: number;
}

export const SEPARATED_MODULE_IDS: readonly ConsoleModuleId[] = [
  "schedule",
  "preview",
  "live",
  "library",
  "ask",
  "listen",
];

export const MERGED_MODULE_IDS: readonly ConsoleModuleId[] = [
  "schedule",
  "preview",
  "live",
  "library",
  "assistant",
];

export const CONSOLE_MODULE_IDS: readonly ConsoleModuleId[] = [
  ...SEPARATED_MODULE_IDS,
  "assistant",
];

export function availableModuleIds(mergeAskListen: boolean): readonly ConsoleModuleId[] {
  return mergeAskListen ? MERGED_MODULE_IDS : SEPARATED_MODULE_IDS;
}

export const CONSOLE_MODULES: Record<ConsoleModuleId, ConsoleModuleMeta> = {
  schedule: {
    id: "schedule",
    label: "Schedule",
    shortLabel: "Schedule",
    icon: "queue_music",
    description: "Service plan and queued scripture passages",
    defaultSlot: 0,
    defaultWeight: 22,
    minWeight: 14,
    minWidthPx: 190,
  },
  preview: {
    id: "preview",
    label: "Preview",
    shortLabel: "Preview",
    icon: "preview",
    description: "Stage slides, inspect Strong's, and send live",
    defaultSlot: 1,
    defaultWeight: 50,
    minWeight: 22,
    minWidthPx: 300,
  },
  live: {
    id: "live",
    label: "Live",
    shortLabel: "Live",
    icon: "live_tv",
    description: "On-air slides and live projection monitor",
    defaultSlot: 2,
    defaultWeight: 28,
    minWeight: 16,
    minWidthPx: 190,
  },
  library: {
    id: "library",
    label: "Library",
    shortLabel: "Library",
    icon: "menu_book",
    description: "Translation switcher, search bar, and chapter verses",
    defaultSlot: 3,
    defaultWeight: 52,
    minWeight: 24,
    minWidthPx: 300,
  },
  ask: {
    id: "ask",
    label: "Ask Scripture",
    shortLabel: "Ask",
    icon: "auto_awesome",
    description: "Natural-language scripture finder",
    defaultSlot: 4,
    defaultWeight: 24,
    minWeight: 16,
    minWidthPx: 200,
  },
  listen: {
    id: "listen",
    label: "Live Listen",
    shortLabel: "Listen",
    icon: "mic",
    description: "Speech-to-verse detection and transcript",
    defaultSlot: 5,
    defaultWeight: 24,
    minWeight: 16,
    minWidthPx: 200,
  },
  assistant: {
    id: "assistant",
    label: "Ask & Listen",
    shortLabel: "Ask/Listen",
    icon: "auto_awesome",
    description: "Combined Ask Scripture and Live Listen tabs",
    defaultSlot: 4,
    defaultWeight: 48,
    minWeight: 20,
    minWidthPx: 240,
  },
};

export const SLOT_COUNT = 6;
export const TOP_SLOT_INDICES = [0, 1, 2] as const;
export const BOTTOM_SLOT_INDICES = [3, 4, 5] as const;

export const DEFAULT_CONSOLE_SLOTS: ConsoleSlots = [
  "schedule",
  "preview",
  "live",
  "library",
  "ask",
  "listen",
];

export const DEFAULT_CONSOLE_MODULE_FILL: ConsoleModuleFill = "fill";
export const DEFAULT_CONSOLE_MODULE_ALIGN: ConsoleModuleAlign = "center";
export const DEFAULT_CONSOLE_MERGE_ASK_LISTEN = false;

export const DEFAULT_CONSOLE_WEIGHTS: ConsoleModuleWeights = {
  schedule: 22,
  preview: 50,
  live: 28,
  library: 52,
  ask: 24,
  listen: 24,
  assistant: 48,
};

export const SLOTS_STORAGE_KEY = "scriptura.console.slots";
export const MODULE_FILL_STORAGE_KEY = "scriptura.console.moduleFill";
export const MODULE_ALIGN_STORAGE_KEY = "scriptura.console.moduleAlign";
export const MODULE_WEIGHTS_STORAGE_KEY = "scriptura.console.moduleWeights";
export const MERGE_ASK_LISTEN_STORAGE_KEY = "scriptura.console.mergeAskListen";

const VALID_MODULES = new Set<string>(CONSOLE_MODULE_IDS);

export function isConsoleModuleId(value: unknown): value is ConsoleModuleId {
  return typeof value === "string" && VALID_MODULES.has(value);
}

/**
 * Normalizes an arbitrary value into a valid 6-slot tuple with no duplicate
 * module IDs (keeping the earliest slot when duplicates appear).
 */
export function normalizeSlots(raw: unknown): ConsoleSlots {
  if (!Array.isArray(raw)) return [...DEFAULT_CONSOLE_SLOTS];
  const seen = new Set<ConsoleModuleId>();
  const out: ConsoleSlotValue[] = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    const val = raw[i];
    if (isConsoleModuleId(val) && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    } else {
      out.push(null);
    }
  }
  return out as ConsoleSlots;
}

export function normalizeWeights(raw: unknown): ConsoleModuleWeights {
  const out: ConsoleModuleWeights = { ...DEFAULT_CONSOLE_WEIGHTS };
  if (!raw || typeof raw !== "object") return out;
  const record = raw as Record<string, unknown>;
  for (const id of CONSOLE_MODULE_IDS) {
    const val = Number(record[id]);
    if (Number.isFinite(val)) {
      out[id] = Math.min(85, Math.max(CONSOLE_MODULES[id].minWeight, Math.round(val * 100) / 100));
    }
  }
  return out;
}

export function findModuleSlot(slots: readonly ConsoleSlotValue[], id: ConsoleModuleId): number {
  return slots.indexOf(id);
}

export function rowIndices(row: ConsoleRow): readonly number[] {
  return row === "top" ? TOP_SLOT_INDICES : BOTTOM_SLOT_INDICES;
}

export function activeModulesInRow(
  slots: readonly ConsoleSlotValue[],
  row: ConsoleRow,
): { slotIndex: number; moduleId: ConsoleModuleId }[] {
  const result: { slotIndex: number; moduleId: ConsoleModuleId }[] = [];
  for (const slotIndex of rowIndices(row)) {
    const moduleId = slots[slotIndex];
    if (moduleId) result.push({ slotIndex, moduleId });
  }
  return result;
}

export function activeModules(slots: readonly ConsoleSlotValue[]): { slotIndex: number; moduleId: ConsoleModuleId; row: ConsoleRow }[] {
  return [
    ...activeModulesInRow(slots, "top").map((entry) => ({ ...entry, row: "top" as const })),
    ...activeModulesInRow(slots, "bottom").map((entry) => ({ ...entry, row: "bottom" as const })),
  ];
}

export function missingModules(slots: readonly ConsoleSlotValue[], mergeAskListen = false): ConsoleModuleId[] {
  const present = new Set(slots.filter((s): s is ConsoleModuleId => s !== null));
  return availableModuleIds(mergeAskListen).filter((id) => !present.has(id));
}

/**
 * Transitions slots between merged ("assistant") and separated ("ask" + "listen") modes
 * while preserving the user's existing slot positions as closely as possible.
 */
export function mergeSlotsAskListen(slots: readonly ConsoleSlotValue[], merge: boolean): ConsoleSlots {
  const next = normalizeSlots(slots);
  if (merge) {
    const assistantIdx = findModuleSlot(next, "assistant");
    const askIdx = findModuleSlot(next, "ask");
    const listenIdx = findModuleSlot(next, "listen");
    if (assistantIdx >= 0) {
      if (askIdx >= 0) next[askIdx] = null;
      if (listenIdx >= 0) next[listenIdx] = null;
      return next;
    }
    const targetIdx = askIdx >= 0 ? askIdx : listenIdx;
    if (targetIdx >= 0) {
      next[targetIdx] = "assistant";
      if (askIdx >= 0 && askIdx !== targetIdx) next[askIdx] = null;
      if (listenIdx >= 0 && listenIdx !== targetIdx) next[listenIdx] = null;
    }
    return next;
  }

  const assistantIdx = findModuleSlot(next, "assistant");
  if (assistantIdx >= 0) {
    next[assistantIdx] = "ask";
    const preferredListenSlot = assistantIdx < 3
      ? TOP_SLOT_INDICES.find((i) => next[i] === null)
      : (next[5] === null ? 5 : BOTTOM_SLOT_INDICES.find((i) => next[i] === null));
    const fallbackSlot = preferredListenSlot ?? next.findIndex((s) => s === null);
    if (fallbackSlot >= 0) {
      next[fallbackSlot] = "listen";
    }
  }
  return next;
}

/**
 * Below this width, Ask Scripture and Live Listen are too narrow side by side. In CSS px, so it is
 * above what half a 1920-wide screen comes to once the console has been scaled down (displayScale.ts).
 */
export const TAB_ASK_LISTEN_BELOW = 1200;

/**
 * Whether Ask Scripture and Live Listen should share one tabbed panel because the window is narrow.
 * Only affects what is drawn: the saved slots stay separate and return when the window widens.
 */
export function shouldTabAskListen(slots: readonly ConsoleSlotValue[], windowWidth: number): boolean {
  if (windowWidth >= TAB_ASK_LISTEN_BELOW) return false;
  const ask = findModuleSlot(slots, "ask");
  const listen = findModuleSlot(slots, "listen");
  return ask >= 0 && listen >= 0 && (ask < 3) === (listen < 3);
}

/**
 * Adds a module to the 6-slot layout.
 * If already placed and `preferredSlot` is provided, moves/swaps it there.
 * Otherwise picks `preferredSlot` (if empty), its `defaultSlot` (if empty),
 * another empty slot in its default row, or the first empty slot.
 */
export function addModuleToSlots(
  slots: readonly ConsoleSlotValue[],
  moduleId: ConsoleModuleId,
  preferredSlot?: number,
): ConsoleSlots {
  const next = normalizeSlots(slots);
  const existing = findModuleSlot(next, moduleId);

  if (preferredSlot !== undefined && preferredSlot >= 0 && preferredSlot < SLOT_COUNT) {
    if (existing === preferredSlot) return next;
    if (existing >= 0) {
      return swapConsoleSlots(next, existing, preferredSlot);
    }
    if (next[preferredSlot] === null) {
      next[preferredSlot] = moduleId;
      return next;
    }
    // Displace the existing occupant of preferredSlot to an empty slot if possible, else swap.
    const empty = next.findIndex((s) => s === null);
    if (empty >= 0) {
      next[empty] = next[preferredSlot];
      next[preferredSlot] = moduleId;
      return next;
    }
    next[preferredSlot] = moduleId;
    return next;
  }

  if (existing >= 0) return next;

  const defSlot = CONSOLE_MODULES[moduleId].defaultSlot;
  if (next[defSlot] === null) {
    next[defSlot] = moduleId;
    return next;
  }

  const sameRow = defSlot < 3 ? TOP_SLOT_INDICES : BOTTOM_SLOT_INDICES;
  for (const idx of sameRow) {
    if (next[idx] === null) {
      next[idx] = moduleId;
      return next;
    }
  }

  const anyEmpty = next.findIndex((s) => s === null);
  if (anyEmpty >= 0) {
    next[anyEmpty] = moduleId;
  }
  return next;
}

export function removeModuleFromSlots(slots: readonly ConsoleSlotValue[], moduleId: ConsoleModuleId): ConsoleSlots {
  const next = normalizeSlots(slots);
  const idx = findModuleSlot(next, moduleId);
  if (idx >= 0) next[idx] = null;
  return next;
}

export function removeSlotFromSlots(slots: readonly ConsoleSlotValue[], slotIndex: number): ConsoleSlots {
  const next = normalizeSlots(slots);
  if (slotIndex >= 0 && slotIndex < SLOT_COUNT) next[slotIndex] = null;
  return next;
}

export function swapConsoleSlots(slots: readonly ConsoleSlotValue[], slotA: number, slotB: number): ConsoleSlots {
  const next = normalizeSlots(slots);
  if (
    slotA < 0 || slotA >= SLOT_COUNT ||
    slotB < 0 || slotB >= SLOT_COUNT ||
    slotA === slotB
  ) {
    return next;
  }
  const tmp = next[slotA];
  next[slotA] = next[slotB];
  next[slotB] = tmp;
  return next;
}

/**
 * Assigns `moduleId` (or `null` to clear) into `slotIndex`.
 * If `moduleId` is already placed in another slot, swaps the two slots so no module is lost.
 */
export function assignSlotModule(
  slots: readonly ConsoleSlotValue[],
  slotIndex: number,
  moduleId: ConsoleModuleId | null,
): ConsoleSlots {
  const next = normalizeSlots(slots);
  if (slotIndex < 0 || slotIndex >= SLOT_COUNT) return next;
  if (moduleId === null) {
    next[slotIndex] = null;
    return next;
  }
  const existing = findModuleSlot(next, moduleId);
  if (existing >= 0) {
    return swapConsoleSlots(next, existing, slotIndex);
  }
  next[slotIndex] = moduleId;
  return next;
}

export interface RowModuleLayout {
  moduleId: ConsoleModuleId;
  flexGrow: number;
  flexShrink: number;
  flexBasis: string;
  widthPct: number;
  minWidth: string;
}

const DIVIDER_PX = 8;

/** The module's minimum width, capped at its fair share so a full row of minimums can never overflow. */
function moduleMinWidth(moduleId: ConsoleModuleId, moduleIds: readonly ConsoleModuleId[]): string {
  const total = moduleIds.reduce((sum, id) => sum + CONSOLE_MODULES[id].minWidthPx, 0);
  const own = CONSOLE_MODULES[moduleId].minWidthPx;
  // 95 leaves room for the dividers.
  return `min(${own}px, ${Math.floor((own / total) * 95)}%)`;
}

/**
 * Computes CSS flex sizing for active modules in a row based on `fillMode` and `weights`:
 * - `"fill"`: modules expand proportionally (`flexGrow: weight`, `flexBasis: 0%`) to occupy 100% of the row.
 * - `"fixed"`: modules keep their proportional slot widths (`widthPct` capped so sum <= 100%, accounting
 *   for ResizeHandle divider widths) so open space remains for Left / Center / Right alignment.
 */
export function computeRowModuleLayouts(
  moduleIds: readonly ConsoleModuleId[],
  weights: ConsoleModuleWeights,
  fillMode: ConsoleModuleFill,
): RowModuleLayout[] {
  if (moduleIds.length === 0) return [];

  const totalWeight = moduleIds.reduce((sum, id) => sum + weights[id], 0);
  const safeTotal = totalWeight > 0 ? totalWeight : moduleIds.length;
  const dividerCount = Math.max(0, moduleIds.length - 1);
  const totalDividerPx = dividerCount * DIVIDER_PX;

  if (fillMode === "fill") {
    return moduleIds.map((moduleId) => {
      const w = weights[moduleId] > 0 ? weights[moduleId] : 1;
      return {
        moduleId,
        flexGrow: w,
        flexShrink: 1,
        flexBasis: "0%",
        widthPct: Math.round((w / safeTotal) * 10000) / 100,
        minWidth: moduleMinWidth(moduleId, moduleIds),
      };
    });
  }

  const scale = totalWeight > 100 ? 100 / totalWeight : 1;
  return moduleIds.map((moduleId) => {
    const pct = Math.round(weights[moduleId] * scale * 100) / 100;
    const gutterOffset = Math.round((totalDividerPx * (pct / 100)) * 100) / 100;
    return {
      moduleId,
      flexGrow: 0,
      flexShrink: 1,
      flexBasis: gutterOffset > 0 ? `calc(${pct}% - ${gutterOffset}px)` : `${pct}%`,
      widthPct: pct,
      minWidth: moduleMinWidth(moduleId, moduleIds),
    };
  });
}

export function rowJustifyClass(align: ConsoleModuleAlign, fillMode: ConsoleModuleFill): string {
  if (fillMode === "fill") return "justify-stretch";
  switch (align) {
    case "left":
      return "justify-start";
    case "right":
      return "justify-end";
    case "center":
    default:
      return "justify-center";
  }
}

/**
 * Transfers weight between two adjacent modules in a row during divider drag,
 * clamping both to their configured minimum weights.
 */
export function resizeAdjacentModules(
  weights: ConsoleModuleWeights,
  leftId: ConsoleModuleId,
  rightId: ConsoleModuleId,
  deltaWeight: number,
): ConsoleModuleWeights {
  if (!Number.isFinite(deltaWeight) || deltaWeight === 0) return weights;
  const leftMin = CONSOLE_MODULES[leftId].minWeight;
  const rightMin = CONSOLE_MODULES[rightId].minWeight;
  const combined = weights[leftId] + weights[rightId];
  if (combined <= leftMin + rightMin) return weights;

  const nextLeft = Math.min(combined - rightMin, Math.max(leftMin, weights[leftId] + deltaWeight));
  const nextRight = combined - nextLeft;

  return {
    ...weights,
    [leftId]: Math.round(nextLeft * 100) / 100,
    [rightId]: Math.round(nextRight * 100) / 100,
  };
}

export function resetRowWeights(
  weights: ConsoleModuleWeights,
  rowModuleIds: readonly ConsoleModuleId[],
): ConsoleModuleWeights {
  const next = { ...weights };
  for (const id of rowModuleIds) {
    next[id] = DEFAULT_CONSOLE_WEIGHTS[id];
  }
  return next;
}

export function slotPositionLabel(slotIndex: number): string {
  if (slotIndex < 0 || slotIndex >= SLOT_COUNT) return "";
  const row = slotIndex < 3 ? "Top" : "Bottom";
  const col = ["Left", "Center", "Right"][slotIndex % 3];
  return `${row} · ${col}`;
}

// ── Persistence ──────────────────────────────────────────────────────────

type ReadStorage = Pick<Storage, "getItem">;
type WriteStorage = Pick<Storage, "setItem">;

export function readConsoleSlots(storage?: ReadStorage, mergeAskListen?: boolean): ConsoleSlots {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = store?.getItem(SLOTS_STORAGE_KEY);
    const base = raw ? normalizeSlots(JSON.parse(raw)) : [...DEFAULT_CONSOLE_SLOTS] as ConsoleSlots;
    return mergeAskListen === undefined ? base : mergeSlotsAskListen(base, mergeAskListen);
  } catch {
    return mergeAskListen === undefined
      ? [...DEFAULT_CONSOLE_SLOTS]
      : mergeSlotsAskListen(DEFAULT_CONSOLE_SLOTS, mergeAskListen);
  }
}

export function readConsoleMergeAskListen(storage?: ReadStorage): boolean {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    return store?.getItem(MERGE_ASK_LISTEN_STORAGE_KEY) === "true";
  } catch {
    return DEFAULT_CONSOLE_MERGE_ASK_LISTEN;
  }
}

export function writeConsoleMergeAskListen(merge: boolean, storage?: WriteStorage): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(MERGE_ASK_LISTEN_STORAGE_KEY, String(merge));
  } catch {
    // ignore
  }
}

export function writeConsoleSlots(slots: ConsoleSlots, storage?: WriteStorage): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(SLOTS_STORAGE_KEY, JSON.stringify(normalizeSlots(slots)));
  } catch {
    // ignore storage errors
  }
}

export function readConsoleModuleFill(storage?: ReadStorage): ConsoleModuleFill {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = store?.getItem(MODULE_FILL_STORAGE_KEY);
    return raw === "fixed" ? "fixed" : "fill";
  } catch {
    return DEFAULT_CONSOLE_MODULE_FILL;
  }
}

export function writeConsoleModuleFill(fill: ConsoleModuleFill, storage?: WriteStorage): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(MODULE_FILL_STORAGE_KEY, fill);
  } catch {
    // ignore
  }
}

export function readConsoleModuleAlign(storage?: ReadStorage): ConsoleModuleAlign {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = store?.getItem(MODULE_ALIGN_STORAGE_KEY);
    if (raw === "left" || raw === "center" || raw === "right") return raw;
    return DEFAULT_CONSOLE_MODULE_ALIGN;
  } catch {
    return DEFAULT_CONSOLE_MODULE_ALIGN;
  }
}

export function writeConsoleModuleAlign(align: ConsoleModuleAlign, storage?: WriteStorage): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(MODULE_ALIGN_STORAGE_KEY, align);
  } catch {
    // ignore
  }
}

export function readConsoleWeights(storage?: ReadStorage): ConsoleModuleWeights {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = store?.getItem(MODULE_WEIGHTS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONSOLE_WEIGHTS };
    return normalizeWeights(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CONSOLE_WEIGHTS };
  }
}

export function writeConsoleWeights(weights: ConsoleModuleWeights, storage?: WriteStorage): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(MODULE_WEIGHTS_STORAGE_KEY, JSON.stringify(normalizeWeights(weights)));
  } catch {
    // ignore
  }
}
