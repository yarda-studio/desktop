import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  mergePastedSections,
  shouldAutoSplitPaste,
  stripOuterQuotes,
} from "./pasteParser.ts";

describe("pasteLyrics", () => {
  test("stripOuterQuotes removes wrapping straight and curly quotes", () => {
    const pasted = `"Verse 1
Amazing grace how sweet the sound,
That saved a wretch like me;

Verse 2
T'was grace that taught my heart to fear
"`;
    const cleaned = stripOuterQuotes(pasted);
    assert.ok(cleaned.startsWith("Verse 1\nAmazing grace"));
    assert.ok(cleaned.endsWith("taught my heart to fear"));
    assert.ok(!cleaned.includes('"'));

    const curly = "\u201CVerse 1\n'Twas grace\n\u201D";
    assert.equal(stripOuterQuotes(curly), "Verse 1\n'Twas grace");
  });

  test("shouldAutoSplitPaste detects multi-verse and header-prefixed pastes", () => {
    assert.equal(
      shouldAutoSplitPaste('"Verse 1\nAmazing grace\n\nVerse 2\nTwas grace"', "", false),
      true,
    );
    assert.equal(
      shouldAutoSplitPaste("Verse 1\nAmazing grace", "", false),
      true,
    );
    assert.equal(
      shouldAutoSplitPaste("Line 1\nLine 2\n\nLine 3\nLine 4", "", false),
      true,
    );
    assert.equal(
      shouldAutoSplitPaste("Just one line of lyrics", "Existing line", false),
      false,
    );
  });

  test("mergePastedSections replaces empty Verse 1 with parsed verses cleanly", () => {
    const existing = [{ key: "v1", label: "Verse 1", lyrics: "" }];
    const parsed = [
      { key: "v1", label: "Verse 1", lyrics: "Amazing grace" },
      { key: "v2", label: "Verse 2", lyrics: "T'was grace" },
      { key: "v3", label: "Verse 3", lyrics: "Through many dangers" },
      { key: "v4", label: "Verse 4", lyrics: "When we've been there" },
    ];
    const res = mergePastedSections(existing, 0, parsed, [], []);
    assert.equal(res.sections.length, 4);
    assert.deepEqual(
      res.sections.map((s) => s.label),
      ["Verse 1", "Verse 2", "Verse 3", "Verse 4"],
    );
    assert.equal(res.sections[0].lyrics, "Amazing grace");
    assert.deepEqual(res.arrangement, []);
  });

  test("mergePastedSections avoids key collisions with surrounding sections", () => {
    const existing = [
      { key: "v1", label: "Verse 1", lyrics: "First" },
      { key: "v2", label: "Verse 2", lyrics: "" },
    ];
    const parsed = [
      { key: "v1", label: "Verse 1", lyrics: "Pasted A" },
      { key: "c", label: "Chorus", lyrics: "Pasted C" },
    ];
    const res = mergePastedSections(existing, 1, parsed, ["v1", "v2"], ["v1", "c", "v1"]);
    assert.deepEqual(
      res.sections.map((s) => s.key),
      ["v1", "v1_2", "c"],
    );
    assert.deepEqual(res.arrangement, ["v1", "v1_2", "c", "v1_2"]);
  });
});
