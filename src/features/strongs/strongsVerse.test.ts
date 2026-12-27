import test from "node:test";
import assert from "node:assert/strict";
import { buildStrongsVerse } from "./strongsVerse.ts";
import { strongsLayout } from "./pagination.ts";

const ref = { book: "John", chapter: 3, verse: 16 };
const none = new Set<string>();

test("marks the looked-up word and joins the rest", () => {
  const v = buildStrongsVerse(ref, "John 3:16", [
    { text: "For " }, { text: "God", strongs: ["G2316"] }, { text: " so " }, { text: "loved", strongs: ["G25"] }, { text: " the world" },
  ], ["G25"], none);
  assert.deepEqual(v?.segments, [{ text: "For God so " }, { text: "loved", hit: true }, { text: " the world" }]);
});

test("a phrase lookup only marks words carrying every number", () => {
  const v = buildStrongsVerse(ref, "x", [
    { text: "a", strongs: ["G1", "G2"] }, { text: "b", strongs: ["G1"] },
  ], ["G1", "G2"], none);
  assert.deepEqual(v?.segments, [{ text: "a", hit: true }, { text: "b" }]);
});

test("drops footnotes and headings, and an empty verse has no context", () => {
  const spans = [{ text: "A Psalm", is_title: true }, { text: "note", is_footnote: true }];
  assert.equal(buildStrongsVerse(ref, "x", spans, ["G1"], none), null);
  assert.deepEqual(buildStrongsVerse(ref, "x", [...spans, { text: "The Lord" }], ["G1"], none)?.segments, [{ text: "The Lord" }]);
});

test("verse and definition areas fit inside the output without overlapping", () => {
  for (const stage of [{ w: 1920, h: 1080 }, { w: 1280, h: 720 }, { w: 1024, h: 768 }]) {
    const l = strongsLayout(stage, true);
    const panel = 2 * l.panelPadY + l.headerH + l.bodyH + l.footerH;
    assert.ok(Math.abs(2 * l.padY + l.verseH + l.gap + panel - stage.h) < 0.01);
    assert.ok(l.bodyH > stage.h * 0.35);
  }
});
