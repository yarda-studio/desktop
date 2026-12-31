import test, { describe } from "node:test";
import assert from "node:assert/strict";
import {
  liveReferenceFontSize,
  liveReferenceGap,
  referenceModuleFontSize,
  referenceReservedHeight,
  stageScale,
} from "./liveText.ts";
import { readabilityWarnings, STARTER_THEME } from "./themeDraft.ts";

describe("reference sizing and margin", () => {
  const themeBase = {
    ...STARTER_THEME,
    id: "t1",
    is_default: true,
    is_builtin: false,
    created_at: "",
    updated_at: "",
  };

  test("uses explicit reference_font_size when set and clamps to [10, 120]", () => {
    assert.equal(liveReferenceFontSize({ ...themeBase, reference_font_size: 28 }), 28);
    assert.equal(liveReferenceFontSize({ ...themeBase, reference_font_size: 4 }), 10);
    assert.equal(liveReferenceFontSize({ ...themeBase, reference_font_size: 250 }), 120);
  });

  test("falls back to legacy verse-based size when reference_font_size is null", () => {
    assert.equal(
      liveReferenceFontSize({ ...themeBase, font_size: 100, reference_font_scale: 1, reference_font_size: null }),
      28,
    );
    assert.equal(
      liveReferenceFontSize({ ...themeBase, font_size: 100, reference_font_scale: 1.5, reference_font_size: null }),
      42,
    );
  });

  test("clamps reference_gap to [0, 120] and defaults to 16", () => {
    assert.equal(liveReferenceGap({ reference_gap: 24 }), 24);
    assert.equal(liveReferenceGap({ reference_gap: -10 }), 0);
    assert.equal(liveReferenceGap({ reference_gap: 200 }), 120);
    assert.equal(liveReferenceGap(null), 16);
  });

  test("always reserves height for the attached reference and its margin", () => {
    const reserved = referenceReservedHeight({ ...themeBase, reference_font_size: 24, reference_gap: 20 }, 500);
    assert.equal(reserved, Math.ceil(24 * 1.5) + 2 + 20);
    const capped = referenceReservedHeight({ ...themeBase, reference_font_size: 120, reference_gap: 120 }, 300);
    assert.equal(capped, 300 * 0.45);
  });

  test("reserves room for the reference at the size it is drawn on this screen", () => {
    const theme = { ...themeBase, reference_font_size: 24, reference_gap: 20 };
    assert.equal(referenceReservedHeight(theme, 1000, 2), 24 * 2 * 1.5 + 2 + 20 * 2);
  });

  test("translation badge stays smaller than the reference", () => {
    assert.ok(Math.abs(referenceModuleFontSize(50) - 41) < 0.01);
  });
});

describe("stageScale", () => {
  test("follows the tighter side of the screen, from a 1920×1080 frame", () => {
    assert.equal(stageScale({ w: 1920, h: 1080 }), 1);
    assert.equal(stageScale({ w: 3840, h: 2160 }), 2);
    assert.equal(stageScale({ w: 1920, h: 540 }), 0.5);
    assert.equal(stageScale({ w: 1080, h: 1920 }), 1080 / 1920);
    assert.equal(stageScale({ w: 0, h: 0 }), 1);
  });
});

describe("readabilityWarnings without draggable reference box", () => {
  test("never warns about verse/reference box overlap", () => {
    const overlapping = {
      ...STARTER_THEME,
      verse_box_x: 10,
      verse_box_y: 20,
      verse_box_width: 80,
      verse_box_height: 50,
      reference_box_x: 10,
      reference_box_y: 30,
      reference_box_width: 80,
      reference_box_height: 10,
    };
    assert.ok(!readabilityWarnings({ ...overlapping, reference_follow_verse: false }).some((w) => w.includes("overlap")));
    assert.ok(!readabilityWarnings({ ...overlapping, reference_follow_verse: true }).some((w) => w.includes("overlap")));
  });
});
