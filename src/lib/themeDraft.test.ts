import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  contrastingMutedColor,
  contrastingTextColor,
  isLightBackground,
  resolveThemeBackgroundHex,
  songFontRange,
} from "./themeDraft.ts";

describe("themeDraft auto-contrast helpers", () => {
  test("picks white on dark backgrounds and black on light backgrounds", () => {
    assert.equal(isLightBackground("#000000"), false);
    assert.equal(isLightBackground("#102030"), false);
    assert.equal(isLightBackground("#ffffff"), true);
    assert.equal(isLightBackground("#f5efe6"), true);

    assert.equal(contrastingTextColor("#000000", "#000000"), "#ffffff");
    assert.equal(contrastingTextColor("#ffffff", "#ffffff"), "#000000");
    assert.equal(contrastingTextColor("#f5efe6", "#ffffff"), "#000000");
    assert.equal(contrastingTextColor("#102030", "#fbbf24"), "#fbbf24");
  });

  test("contrastingMutedColor matches background brightness", () => {
    assert.equal(contrastingMutedColor("#ffffff"), "rgba(0,0,0,0.65)");
    assert.equal(contrastingMutedColor("#111827"), "rgba(255,255,255,0.65)");
  });

  test("resolveThemeBackgroundHex handles gradients and media dimming", () => {
    assert.equal(
      resolveThemeBackgroundHex({
        background_color: "#000000",
        background_gradient: "linear-gradient(135deg, #ffffff 0%, #e5e7eb 100%)",
      }),
      "#f2f3f5",
    );
    assert.equal(
      resolveThemeBackgroundHex({
        background_color: "#ffffff",
        background_image: "bg.jpg",
        background_image_dim: 0.75,
      }),
      "#404040",
    );
  });
});

describe("songFontRange", () => {
  const base = { font_size: 72, font_scale: 1, auto_layout: true, min_font_scale: 0.6 };

  test("follows font_size, scaled to the stage", () => {
    assert.equal(songFontRange({ ...base, font_size: 48 }, 1080).target, 48);
    assert.equal(songFontRange({ ...base, font_size: 96 }, 1080).target, 96);
    assert.equal(songFontRange({ ...base, font_size: 96 }, 540).target, 48);
  });

  test("lets auto-fit shrink to the theme's smallest size, and not at all when it is off", () => {
    assert.deepEqual(songFontRange({ ...base, font_size: 100 }, 1080), { target: 100, min: 60 });
    assert.deepEqual(songFontRange({ ...base, font_size: 100, auto_layout: false }, 1080), { target: 100, min: 100 });
  });

  test("falls back to a readable size without a theme", () => {
    assert.equal(songFontRange(null, 1080).target, 72);
  });
});
