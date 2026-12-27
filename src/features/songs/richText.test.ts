import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeRichLines,
  parseRichText,
  richTextToEditableHtml,
  serializeRuns,
  sliceRichByPlainOffsets,
  stripRichTags,
  toggleStyleInRange,
} from "./richText.ts";

describe("song richText helpers", () => {
  it("parses italic, underline, and nested tags while keeping literal angle brackets", () => {
    const runs = parseRichText("Praise <i>the <u>Lord</u></i> <all>");
    assert.deepEqual(runs, [
      { text: "Praise " },
      { text: "the ", italic: true },
      { text: "Lord", italic: true, underline: true },
      { text: " <all>" },
    ]);
    assert.equal(stripRichTags("Praise <i>the <u>Lord</u></i> <all>"), "Praise the Lord <all>");
  });

  it("normalizes multi-line spans so every line has balanced tags", () => {
    const normalized = normalizeRichLines("<i>Line one\nLine two</i>\n\n<u>Line three</u>");
    assert.equal(normalized, "<i>Line one</i>\n<i>Line two</i>\n\n<u>Line three</u>");
  });

  it("merges adjacent runs with matching formatting", () => {
    assert.equal(
      serializeRuns([
        { text: "Amazing ", italic: true },
        { text: "grace", italic: true },
      ]),
      "<i>Amazing grace</i>",
    );
  });

  it("splits formatted blocks at plain-text offsets without breaking tags", () => {
    const { before, after } = sliceRichByPlainOffsets("<i>Amazing grace</i>", 7, 8);
    assert.equal(before, "<i>Amazing</i>");
    assert.equal(after, "<i>grace</i>");
  });

  it("toggles italic and underline over plain-text selections", () => {
    const italicized = toggleStyleInRange("Amazing grace", 0, 7, "italic");
    assert.equal(italicized, "<i>Amazing</i> grace");

    const both = toggleStyleInRange(italicized, 0, 7, "underline");
    assert.equal(both, "<i><u>Amazing</u></i> grace");

    const unitalicized = toggleStyleInRange(both, 0, 7, "italic");
    assert.equal(unitalicized, "<u>Amazing</u> grace");
  });

  it("renders per-line div HTML safely for contentEditable", () => {
    assert.equal(
      richTextToEditableHtml("<i>Line 1</i>\n<u><script></u>"),
      "<div><i>Line 1</i></div><div><u>&lt;script&gt;</u></div>",
    );
    assert.equal(richTextToEditableHtml(""), "<div><br></div>");
  });
});
