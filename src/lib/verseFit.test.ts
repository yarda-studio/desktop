import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { DisplayPrefs } from "../store/app";
import type { PresentationTheme } from "./tauri";
import { liveVerseBox, splitLiveVerse, verseFontPx } from "./verseFit.ts";
import { STARTER_THEME } from "./themeDraft.ts";
import { evenOutLastPart } from "./verseSplit.ts";

const theme = (patch: Partial<PresentationTheme> = {}) =>
  ({ ...STARTER_THEME, font_size: 96, font_scale: 1, auto_layout: true, min_font_scale: 0.5, ...patch }) as PresentationTheme;
const prefs = (presentationContext: number) => ({ presentationContext }) as DisplayPrefs;
const stage = { w: 1920, h: 1080 };

describe("verseFontPx", () => {
  test("keeps the theme's size relative to the screen", () => {
    assert.equal(verseFontPx(theme(), stage), 96);
    assert.equal(verseFontPx(theme({ font_scale: 1.5 }), stage), 144);
    assert.equal(verseFontPx(theme(), { w: 3840, h: 2160 }), 192);
    assert.equal(verseFontPx(theme(), { w: 1280, h: 720 }), 64);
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

  test("returns the active row height minus padding (reference is reserved during split)", () => {
    assert.equal(liveVerseBox(theme({ reference_follow_verse: true }), prefs(3), stage, false).h, 540 - 66);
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

  const words = (n: number) => Array.from({ length: n }, () => "king").join(" ");
  const parts = (text: string, patch: Partial<DisplayPrefs> = {}, at = stage, themePatch: Partial<PresentationTheme> = {}) =>
    splitLiveVerse(text, theme({ ...box, ...themePatch }), { ...live, ...patch }, at, false);
  /** The most words that stay whole. */
  const limit = (patch: Partial<DisplayPrefs>, at = stage) => {
    let n = 1;
    while (parts(words(n + 1), patch, at).length === 1) n++;
    return n;
  };

  test("a long verse still splits when its box is too short for one line at full size", () => {
    withFakeLayout(() => {
      const short = { verse_box_height: 16 };
      const split = parts(long, { splitMinScale: 1 }, stage, short);
      assert.ok(split.length > 1);
      assert.equal(split.join(" "), long);
      assert.deepEqual(parts(long, { splitMinScale: 1 }, { w: 3840, h: 2160 }, short), split);
      assert.equal(parts("Jesus wept.", {}, stage, short).length, 1);
    });
  });

  test("a long verse splits, whatever the theme's own auto-fit says", () => {
    withFakeLayout(() => {
      const split = parts(long);
      assert.ok(split.length > 1);
      assert.equal(split.join(" "), long);
      assert.deepEqual(parts(long, {}, stage, { min_font_scale: 0.5 }), parts(long, {}, stage, { auto_layout: false }));
    });
  });

  test("a verse slightly too long stays whole, and one well past that splits", () => {
    withFakeLayout(() => {
      const atFullSize = limit({ splitMinScale: 1 });
      assert.equal(parts(words(atFullSize + 1), { splitMinScale: 1 }).length, 2);
      assert.equal(parts(words(atFullSize + 1), { splitMinScale: 0.9 }).length, 1);
      assert.ok(limit({ splitMinScale: 0.9 }) < atFullSize * 1.5);
    });
  });

  test("a setting below 80% is held at 80%, and a missing one is 90%", () => {
    withFakeLayout(() => {
      assert.equal(limit({ splitMinScale: 0.3 }), limit({ splitMinScale: 0.8 }));
      assert.equal(limit({}), limit({ splitMinScale: 0.9 }));
    });
  });

  test("splits in the same place on every 16:9 screen", () => {
    withFakeLayout(() => {
      for (const at of [{ w: 1280, h: 720 }, { w: 2560, h: 1440 }, { w: 3840, h: 2160 }]) {
        assert.ok(parts(long, {}, at).length === parts(long).length, `${at.w}`);
      }
    });
  });

  test("leaves a verse that fits whole", () => {
    withFakeLayout(() => assert.deepEqual(splitLiveVerse("Jesus wept.", theme(box), live, stage, false), ["Jesus wept."]));
  });
});

describe("evenOutLastPart", () => {
  const always = () => true;
  test("shares the words when the last part is only a few", () => {
    const [a, b] = evenOutLastPart(["one two three four five six seven eight", "nine ten"], always);
    assert.equal(`${a} ${b}`, "one two three four five six seven eight nine ten");
    assert.ok(Math.abs(a.length - b.length) <= 6);
  });
  test("leaves earlier parts and a reasonable last part alone", () => {
    assert.deepEqual(evenOutLastPart(["aa bb cc", "dd ee"], always), ["aa bb cc", "dd ee"]);
    assert.equal(evenOutLastPart(["first part here", "one two three four five six", "end"], always)[0], "first part here");
    assert.deepEqual(evenOutLastPart(["whole"], always), ["whole"]);
  });
  test("keeps the original split when the longer last part would not fit", () => {
    const parts = ["one two three four five six seven eight", "nine"];
    assert.deepEqual(evenOutLastPart(parts, () => false), parts);
  });
});
