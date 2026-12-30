import assert from "node:assert/strict";
import { test } from "node:test";
import { describeDisplay, findDisplay, pickOutputDisplay } from "./outputDisplay.ts";
import type { MonitorInfo } from "./tauri.ts";

const monitor = (index: number, name: string, extra: Partial<MonitorInfo> = {}): MonitorInfo => ({
  index, name, x: index * 1920, y: 0, width: 1920, height: 1080, scale_factor: 1, is_primary: false, is_console: false, ...extra,
});
const laptop = monitor(0, "Laptop", { is_primary: true, is_console: true });
const projector = monitor(1, "Projector");
const tv = monitor(2, "TV");

test("with no choice made, LIVE opens on the other display", () => {
  assert.equal(pickOutputDisplay([laptop, projector], null), projector);
});

test("the console on the second display still leaves the output off it", () => {
  const console2 = { ...projector, is_console: true };
  const primary = { ...laptop, is_console: false };
  assert.equal(pickOutputDisplay([primary, console2], null), primary);
});

test("the remembered display is used, even at a new index", () => {
  assert.equal(pickOutputDisplay([laptop, projector, tv], describeDisplay(tv)), tv);
  const moved = { ...tv, index: 1 };
  assert.equal(pickOutputDisplay([laptop, moved], describeDisplay(tv)), moved);
});

test("a remembered display the console is now on is not covered", () => {
  assert.equal(pickOutputDisplay([laptop, projector], describeDisplay(laptop)), projector);
});

test("a remembered display that is gone falls back to another, then to the only one", () => {
  assert.equal(pickOutputDisplay([laptop, projector], describeDisplay(tv)), projector);
  assert.equal(pickOutputDisplay([laptop], describeDisplay(tv)), laptop);
  assert.equal(pickOutputDisplay([], null), undefined);
});

test("two displays with one name are told apart by position", () => {
  const left = monitor(1, "Projector"), right = monitor(2, "Projector");
  assert.equal(findDisplay([left, right], describeDisplay(right)), right);
  assert.equal(findDisplay([left, { ...right, x: 9999 }], describeDisplay(right)), undefined);
});
