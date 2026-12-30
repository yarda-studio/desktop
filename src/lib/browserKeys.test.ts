import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { isBrowserShortcut } from "./browserKeys.ts";

const press = (key: string, mods: Partial<Record<"ctrlKey" | "altKey" | "metaKey", boolean>> = {}) =>
  isBrowserShortcut({ key, ctrlKey: false, altKey: false, metaKey: false, ...mods });

describe("isBrowserShortcut", () => {
  test("catches reload, print and find", () => {
    assert.ok(press("F5"));
    for (const key of ["r", "R", "p", "f"]) assert.ok(press(key, { ctrlKey: true }), key);
  });

  test("leaves typing and editing keys alone", () => {
    for (const key of ["r", "p", "f", "Enter"]) assert.ok(!press(key), key);
    for (const key of ["c", "v", "x", "z", "y", "a"]) assert.ok(!press(key, { ctrlKey: true }), key);
    assert.ok(!press("s", { ctrlKey: true, altKey: true }), "AltGr types characters");
  });
});
