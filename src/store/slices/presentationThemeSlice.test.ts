import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import type { PresentationTheme } from "../../lib/tauri.ts";
import { selectEffectiveSongTheme } from "./presentationThemeSlice.ts";

function makeTheme(id: string, name: string): PresentationTheme {
  return {
    id,
    name,
    is_builtin: false,
    is_default: id === "a",
    background_color: "#000000",
    background_gradient: null,
    background_image: null,
    background_image_dim: 0,
    background_video: null,
    font_family: "system",
    text_align: "center",
    text_color: "#ffffff",
    text_font_weight: 700,
    font_size: 64,
    font_scale: 1,
    line_spacing: 0.2,
    letter_spacing: 0,
    text_shadow: true,
    auto_layout: true,
    min_font_scale: 0.6,
    safe_margin: 5,
    scroll_v_padding: 24,
    verse_box_x: 5,
    verse_box_y: 10,
    verse_box_width: 90,
    verse_box_height: 70,
    verse_box_fill: null,
    reference_box_x: 5,
    reference_box_y: 82,
    reference_box_width: 90,
    reference_box_height: 10,
    reference_position: "bottom-center",
    reference_color: "#cccccc",
    reference_font_weight: 600,
    reference_font_scale: 1,
    reference_follow_verse: true,
    reference_verse_ratio: 0.35,
    reference_gap: 16,
    reference_font_size: 20,
    transition_type: "fade",
    transition_duration: 250,
    created_at: "",
    updated_at: "",
  };
}

describe("selectEffectiveSongTheme", () => {
  const scripture = makeTheme("a", "Scripture");
  const song = makeTheme("b", "Song");

  it("returns the active scripture theme when merged", () => {
    assert.equal(
      selectEffectiveSongTheme({
        presentationThemes: [scripture, song],
        activePresentationTheme: scripture,
        songThemeSameAsScripture: true,
        songThemeId: "b",
      })?.id,
      "a",
    );
  });

  it("returns the dedicated song theme when separated", () => {
    assert.equal(
      selectEffectiveSongTheme({
        presentationThemes: [scripture, song],
        activePresentationTheme: scripture,
        songThemeSameAsScripture: false,
        songThemeId: "b",
      })?.id,
      "b",
    );
  });

  it("falls back to the active scripture theme if the song theme id is missing", () => {
    assert.equal(
      selectEffectiveSongTheme({
        presentationThemes: [scripture],
        activePresentationTheme: scripture,
        songThemeSameAsScripture: false,
        songThemeId: "deleted",
      })?.id,
      "a",
    );
  });
});
