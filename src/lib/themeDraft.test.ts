import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  computeSongFontSize,
  contrastingMutedColor,
  contrastingTextColor,
  isLightBackground,
  resolveThemeBackgroundHex,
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

describe("computeSongFontSize", () => {
  const base = {
    font_size: 72,
    font_scale: 1,
    line_spacing: 0.3,
    auto_layout: true,
    min_font_scale: 0.6,
    verse_box_width: 80,
    verse_box_height: 50,
  };

  test("scales proportionally with font_size on a 1920x1080 stage", () => {
    const small = computeSongFontSize("Praise the Lord", { ...base, font_size: 48 }, { w: 1920, h: 1080 });
    const large = computeSongFontSize("Praise the Lord", { ...base, font_size: 96 }, { w: 1920, h: 1080 });
    assert.equal(Math.round(small), 48);
    assert.equal(Math.round(large), 96);
  });

  test("respects auto_layout toggle when text is larger than the box", () => {
    const text = "Amazing grace, how sweet the sound\nThat saved a wretch like me\nI once was lost, but now am found\nWas blind, but now I see";
    const fitted = computeSongFontSize(text, { ...base, font_size: 120, auto_layout: true }, { w: 1920, h: 1080 });
    const exact = computeSongFontSize(text, { ...base, font_size: 120, auto_layout: false }, { w: 1920, h: 1080 });
    assert.ok(fitted < exact);
    assert.equal(Math.round(exact), 120);
  });
});
