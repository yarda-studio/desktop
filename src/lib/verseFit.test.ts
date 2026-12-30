import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { DisplayPrefs } from "../store/app";
import type { PresentationTheme } from "./tauri";
import { liveVerseBox, splitLiveVerse, verseFontRange } from "./verseFit.ts";
import { STARTER_THEME } from "./themeDraft.ts";

const theme = (patch: Partial<PresentationTheme> = {}) =>
  ({ ...STARTER_THEME, font_size: 96, font_scale: 1, auto_layout: true, min_font_scale: 0.5, ...patch }) as PresentationTheme;
const prefs = (presentationContext: number) => ({ presentationContext }) as DisplayPrefs;
const stage = { w: 1920, h: 1080 };

describe("verseFontRange", () => {
  test("stops shrinking at the theme's percentage", () => {
    assert.deepEqual(verseFontRange(theme()), { max: 96, min: 48 });
    assert.deepEqual(verseFontRange(theme({ min_font_scale: 0.75 })), { max: 96, min: 72 });
    assert.deepEqual(verseFontRange(theme({ font_scale: 2 })), { max: 192, min: 96 });
  });

  test("does not shrink at 100% or with auto-fit off", () => {
    assert.deepEqual(verseFontRange(theme({ min_font_scale: 1 })), { max: 96, min: 96 });
    assert.deepEqual(verseFontRange(theme({ auto_layout: false })), { max: 96, min: 96 });
  });

  test("never sets a minimum above the verse's own size", () => {
    const { max, min } = verseFontRange(theme({ font_size: 12 }));
    assert.equal(min, max);
  });
});

describe("liveVerseBox", () => {
  test("uses the theme's box for a single verse, less a filled bar's padding", () => {
    const box = { verse_box_width: 80, verse_box_height: 50 };
    assert.deepEqual(liveVerseBox(theme({ ...box, verse_box_fill: null }), prefs(1), stage, false), { w: 1536, h: 540 });
    assert.ok(Math.abs(liveVerseBox(theme({ ...box, verse_box_fill: "#000" }), prefs(1), stage, false).w - 1489.92) < 0.01);
  });

  test("halves the width for parallel translations in every layout", () => {
    for (const ctx of [1, 2, 3, 4]) {
      const single = liveVerseBox(theme({ verse_box_width: 90, safe_margin: 5 }), prefs(ctx), stage, false);
      const parallel = liveVerseBox(theme({ verse_box_width: 90, safe_margin: 5 }), prefs(ctx), stage, true);
      assert.ok(parallel.w < single.w / 2, `layout ${ctx}`);
    }
  });

  test("leaves room for a label that shares the row", () => {
    assert.ok(liveVerseBox(theme({ reference_follow_verse: false }), prefs(3), stage, false).h < 540 - 66);
  });
});

describe("splitLiveVerse", () => {
  /** Stands in for browser layout: characters are half the font size wide. */
  function withFakeLayout(run: () => void) {
    const element = () => {
      const style: Record<string, string> = {};
      return {
        style,
        textContent: "",
        get clientHeight() { return Math.min(this.scrollHeight, parseFloat(style.maxHeight)); },
        get scrollHeight() {
          const px = parseFloat(style.fontSize);
          const perLine = Math.floor(parseFloat(style.width) / (px * 0.5));
          return Math.ceil(this.textContent.length / perLine) * px * Number(style.lineHeight);
        },
      };
    };
    const global = globalThis as { document?: unknown };
    const before = global.document;
    global.document = { createElement: element, body: { appendChild() {}, removeChild() {} } };
    try { run(); } finally { global.document = before; }
  }
  const live = { presentationContext: 1, fontFamily: "system", lineSpacing: 0.3, letterSpacing: 0, textAlign: "center" } as DisplayPrefs;
  const box = { verse_box_width: 88.8, verse_box_height: 66.7, reference_follow_verse: false };
  const long = "And the king commanded them saying ".repeat(12).trim();

  test("splits a verse that only fits when shrunk, whatever the smallest auto-fit size", () => {
    withFakeLayout(() => {
      const at = (min_font_scale: number) => splitLiveVerse(long, theme({ ...box, min_font_scale }), live, stage, false);
      assert.ok(at(0.5).length > 1);
      assert.deepEqual(at(0.5), at(1));
      assert.equal(at(0.5).join(" "), long);
    });
  });

  test("leaves a verse that fits whole", () => {
    withFakeLayout(() => assert.deepEqual(splitLiveVerse("Jesus wept.", theme(box), live, stage, false), ["Jesus wept."]));
  });
});
