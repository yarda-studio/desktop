import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONSOLE_MODULE_ALIGN,
  DEFAULT_CONSOLE_MODULE_FILL,
  DEFAULT_CONSOLE_SLOTS,
  DEFAULT_CONSOLE_WEIGHTS,
  MERGE_ASK_LISTEN_STORAGE_KEY,
  MODULE_ALIGN_STORAGE_KEY,
  MODULE_FILL_STORAGE_KEY,
  SLOTS_STORAGE_KEY,
  activeModulesInRow,
  addModuleToSlots,
  assignSlotModule,
  availableModuleIds,
  computeRowModuleLayouts,
  mergeSlotsAskListen,
  missingModules,
  normalizeSlots,
  readConsoleMergeAskListen,
  readConsoleModuleAlign,
  readConsoleModuleFill,
  readConsoleSlots,
  readConsoleWeights,
  removeModuleFromSlots,
  removeSlotFromSlots,
  resetRowWeights,
  resizeAdjacentModules,
  rowJustifyClass,
  shouldTabAskListen,
  slotPositionLabel,
  swapConsoleSlots,
  writeConsoleMergeAskListen,
  writeConsoleModuleAlign,
  writeConsoleModuleFill,
  writeConsoleSlots,
  writeConsoleWeights,
  type ConsoleSlots,
} from "./consoleLayout.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("consoleLayout", () => {
  it("normalizes slots cleanly without duplicates or invalid IDs", () => {
    assert.deepEqual(normalizeSlots(null), DEFAULT_CONSOLE_SLOTS);
    assert.deepEqual(
      normalizeSlots(["schedule", "schedule", "bogus", null, "ask"]),
      ["schedule", null, null, null, "ask", null],
    );
  });

  it("supports removing, adding, and swapping modules across 6 slots (3 up, 3 down)", () => {
    let slots: ConsoleSlots = [...DEFAULT_CONSOLE_SLOTS];
    assert.equal(missingModules(slots).length, 0);

    // Remove listen and schedule
    slots = removeModuleFromSlots(slots, "listen");
    slots = removeSlotFromSlots(slots, 0);
    assert.deepEqual(slots, [null, "preview", "live", "library", "ask", null]);
    assert.deepEqual(missingModules(slots), ["schedule", "listen"]);

    // Swap preview (slot 1) with library (slot 3) across rows
    slots = swapConsoleSlots(slots, 1, 3);
    assert.deepEqual(slots, [null, "library", "live", "preview", "ask", null]);

    // Move live (slot 2) into empty slot 0
    slots = swapConsoleSlots(slots, 2, 0);
    assert.deepEqual(slots, ["live", "library", null, "preview", "ask", null]);

    // Add schedule back (default slot 0 is taken by live, so takes empty slot 2 in top row)
    slots = addModuleToSlots(slots, "schedule");
    assert.deepEqual(slots, ["live", "library", "schedule", "preview", "ask", null]);

    // Add listen back to preferred slot 5
    slots = addModuleToSlots(slots, "listen", 5);
    assert.deepEqual(slots, ["live", "library", "schedule", "preview", "ask", "listen"]);
    assert.equal(missingModules(slots).length, 0);
  });

  it("swaps without duplicating when assigning an already-placed module to another slot", () => {
    const slots = assignSlotModule(DEFAULT_CONSOLE_SLOTS, 0, "listen");
    assert.deepEqual(slots, ["listen", "preview", "live", "library", "ask", "schedule"]);
    assert.equal(missingModules(slots).length, 0);
  });

  it("splits active modules cleanly into top (3 up) and bottom (3 down) rows", () => {
    const slots: ConsoleSlots = ["schedule", null, "live", null, "library", null];
    assert.deepEqual(activeModulesInRow(slots, "top"), [
      { slotIndex: 0, moduleId: "schedule" },
      { slotIndex: 2, moduleId: "live" },
    ]);
    assert.deepEqual(activeModulesInRow(slots, "bottom"), [
      { slotIndex: 4, moduleId: "library" },
    ]);
  });

  it("computes fill vs fixed row layouts and alignment classes", () => {
    const fillSingle = computeRowModuleLayouts(["preview"], DEFAULT_CONSOLE_WEIGHTS, "fill");
    assert.equal(fillSingle[0].flexGrow, 50);
    assert.equal(fillSingle[0].flexBasis, "0%");

    const fixedSingle = computeRowModuleLayouts(["schedule"], DEFAULT_CONSOLE_WEIGHTS, "fixed");
    assert.equal(fixedSingle[0].flexGrow, 0);
    assert.equal(fixedSingle[0].widthPct, 22);
    assert.equal(fixedSingle[0].flexBasis, "22%");

    // Overflowing row in fixed mode normalizes to <= 100% and accounts for dividers
    const fixedHeavy = computeRowModuleLayouts(["preview", "library", "live"], DEFAULT_CONSOLE_WEIGHTS, "fixed");
    const totalPct = fixedHeavy.reduce((s, l) => s + l.widthPct, 0);
    assert.ok(totalPct > 99.9 && totalPct <= 100.05);
    assert.ok(fixedHeavy[0].flexBasis.includes("calc("));

    assert.equal(rowJustifyClass("left", "fixed"), "justify-start");
    assert.equal(rowJustifyClass("center", "fixed"), "justify-center");
    assert.equal(rowJustifyClass("right", "fixed"), "justify-end");
    assert.equal(rowJustifyClass("right", "fill"), "justify-stretch");
  });

  it("resizes adjacent modules within min bounds and resets row weights", () => {
    const next = resizeAdjacentModules(DEFAULT_CONSOLE_WEIGHTS, "schedule", "preview", 10);
    assert.equal(next.schedule, 32);
    assert.equal(next.preview, 40);

    // Clamps so right module never goes below its minWeight (22)
    const clamped = resizeAdjacentModules(DEFAULT_CONSOLE_WEIGHTS, "schedule", "preview", 999);
    assert.equal(clamped.preview, 22);
    assert.equal(clamped.schedule, 50);

    const reset = resetRowWeights(clamped, ["schedule", "preview", "live"]);
    assert.deepEqual(reset, DEFAULT_CONSOLE_WEIGHTS);
  });

  it("persists slots, fill mode, alignment, and weights safely", () => {
    const store = memoryStorage();
    assert.deepEqual(readConsoleSlots(store), DEFAULT_CONSOLE_SLOTS);
    assert.equal(readConsoleModuleFill(store), DEFAULT_CONSOLE_MODULE_FILL);
    assert.equal(readConsoleModuleAlign(store), DEFAULT_CONSOLE_MODULE_ALIGN);

    const customSlots: ConsoleSlots = ["live", "preview", null, "library", null, "listen"];
    writeConsoleSlots(customSlots, store);
    writeConsoleModuleFill("fixed", store);
    writeConsoleModuleAlign("right", store);
    writeConsoleWeights({ ...DEFAULT_CONSOLE_WEIGHTS, preview: 60 }, store);

    assert.deepEqual(readConsoleSlots(store), customSlots);
    assert.equal(readConsoleModuleFill(store), "fixed");
    assert.equal(readConsoleModuleAlign(store), "right");
    assert.equal(readConsoleWeights(store).preview, 60);
    assert.equal(store.getItem(MODULE_FILL_STORAGE_KEY), "fixed");
    assert.equal(store.getItem(MODULE_ALIGN_STORAGE_KEY), "right");
    assert.ok(store.getItem(SLOTS_STORAGE_KEY));
    assert.equal(slotPositionLabel(0), "Top · Left");
    assert.equal(slotPositionLabel(5), "Bottom · Right");
  });

  it("merges and separates Ask & Listen modules across the 6 slots cleanly", () => {
    assert.equal(availableModuleIds(false).length, 6);
    assert.equal(availableModuleIds(true).length, 5);

    // Default separated -> merged keeps Ask's slot as assistant and frees Listen's slot
    const merged = mergeSlotsAskListen(DEFAULT_CONSOLE_SLOTS, true);
    assert.deepEqual(merged, ["schedule", "preview", "live", "library", "assistant", null]);
    assert.deepEqual(missingModules(merged, true), []);

    // Removing assistant reports only assistant missing when merged
    const hiddenMerged = removeModuleFromSlots(merged, "assistant");
    assert.deepEqual(missingModules(hiddenMerged, true), ["assistant"]);

    // Unmerging assistant restores ask + listen into the row
    const customMerged: ConsoleSlots = ["schedule", "assistant", "live", "library", "preview", null];
    const separated = mergeSlotsAskListen(customMerged, false);
    assert.deepEqual(separated, ["schedule", "ask", "live", "library", "preview", "listen"]);

    const store = memoryStorage();
    assert.equal(readConsoleMergeAskListen(store), false);
    writeConsoleMergeAskListen(true, store);
    assert.equal(readConsoleMergeAskListen(store), true);
    assert.equal(store.getItem(MERGE_ASK_LISTEN_STORAGE_KEY), "true");
    assert.deepEqual(readConsoleSlots(store, true), ["schedule", "preview", "live", "library", "assistant", null]);
  });

  it("shares one tabbed panel between Ask and Listen only in narrow windows, when both sit in one row", () => {
    assert.equal(shouldTabAskListen(DEFAULT_CONSOLE_SLOTS, 960), true);
    assert.equal(shouldTabAskListen(DEFAULT_CONSOLE_SLOTS, 1200), false);
    assert.equal(shouldTabAskListen(["ask", "preview", "live", "library", "schedule", "listen"], 768), false);
    assert.equal(shouldTabAskListen(removeModuleFromSlots(DEFAULT_CONSOLE_SLOTS, "listen"), 768), false);
  });

  it("keeps a full row of module minimum widths within the row", () => {
    for (const row of [["schedule", "preview", "live"], ["library", "ask", "listen"]] as const) {
      const layouts = computeRowModuleLayouts(row, DEFAULT_CONSOLE_WEIGHTS, "fill");
      const pct = layouts.reduce((sum, l) => sum + Number(/(\d+)%/.exec(l.minWidth)?.[1]), 0);
      assert.ok(pct <= 95);
    }
  });
});
