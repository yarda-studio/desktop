import assert from "node:assert/strict";
import { test } from "node:test";
import { phoneTarget } from "./target.ts";

test("the phone steps what is live, not the tab the operator is looking at", () => {
  assert.equal(phoneTarget("scripture", "songs", null), "live");
  assert.equal(phoneTarget("song", "customize", null), "songs");
});

test("a tab the phone opened itself is the one it steps", () => {
  assert.equal(phoneTarget("scripture", "songs", "songs"), "songs");
  assert.equal(phoneTarget("scripture", "slides", "songs"), "live");
});
