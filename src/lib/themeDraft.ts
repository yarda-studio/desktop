import type { PresentationTheme, PresentationThemeInput } from "./tauri";
import { stripRichTags } from "../features/songs/richText.ts";

/** Reference frame the designer shows positions/sizes in — same 1920×1080 frame
 * the split logic treats the output as. Boxes are stored as % of the screen. */
export const FRAME_W = 1920;
export const FRAME_H = 1080;

export const STARTER_THEME: PresentationThemeInput = {
  name: "New Scripture Theme",
  background_color: "#101827",
  background_gradient: "linear-gradient(145deg, #172554 0%, #101827 55%, #065f46 100%)",
  text_color: "#ffffff",
  reference_color: "#b8c4d8",
  font_family: "system",
  text_align: "center",
  font_scale: 1,
  text_font_weight: 600,
  reference_font_scale: 1,
  reference_font_weight: 500,
  safe_margin: 5,
  text_shadow: true,
  reference_position: "bottom-center",
  verse_box_x: 10,
  verse_box_y: 24,
  verse_box_width: 80,
  verse_box_height: 48,
  reference_box_x: 10,
  reference_box_y: 76,
  reference_box_width: 80,
  reference_box_height: 10,
  auto_layout: true,
  min_font_scale: 0.65,
  transition_type: "fade",
  transition_duration: 300,
  scroll_v_padding: 32,
  font_size: 56,
  line_spacing: 0.3,
  letter_spacing: 0,
  background_image: null,
  background_image_dim: 0.35,
  background_video: null,
  verse_box_fill: null,
  reference_follow_verse: false,
  reference_verse_ratio: 0.35,
};

export function toInput(theme: PresentationTheme): PresentationThemeInput {
  const { id: _id, is_default: _d, is_builtin: _b, created_at: _c, updated_at: _u, ...input } = theme;
  return input;
}

export type ThemeElement = "verse" | "reference";

export function boxKey(element: ThemeElement) {
  return element === "verse" ? "verse_box" : "reference_box";
}

export function fontFamilyCss(font: string) {
  return ({
    system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
    serif: "Georgia, 'Palatino Linotype', serif",
    times: "'Times New Roman', Times, serif",
    mono: "'Courier New', monospace",
  } as Record<string, string>)[font] ?? "system-ui, sans-serif";
}

/**
 * Compute rendered song lyric font size in stage CSS pixels from the theme's
 * `font_size` (measured on 1920×1080), `font_scale`, box dimensions, and
 * auto-fit settings. Shared by the Songs theme canvas and live output stage.
 */
export function computeSongFontSize(
  text: string,
  theme: Pick<
    PresentationThemeInput,
    "font_size" | "font_scale" | "line_spacing" | "auto_layout" | "min_font_scale" | "verse_box_width" | "verse_box_height"
  > | null | undefined,
  stage: { w: number; h: number },
): number {
  const lines = stripRichTags(text).split("\n");
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 1);
  const count = Math.max(lines.length, 1);
  const boxW = ((theme?.verse_box_width ?? 88) / 100) * stage.w;
  const boxH = ((theme?.verse_box_height ?? 78) / 100) * stage.h;
  const lineHeight = 1 + (theme?.line_spacing ?? 0.3);
  const scaleFactor = stage.h / FRAME_H;
  const targetPx = (theme?.font_size ?? 72) * (theme?.font_scale ?? 1) * scaleFactor;
  const minFloor = stage.h >= 300 ? 12 : 6;

  if (theme?.auto_layout === false) {
    return Math.max(minFloor, targetPx);
  }
  const minScale = Math.min(1, Math.max(0.25, theme?.min_font_scale ?? 0.6));
  const fitHeight = (boxH * 0.92) / (count * lineHeight);
  const fitWidth = (boxW * 0.94) / Math.max(longest * 0.54, 1);
  const fitted = Math.min(targetPx, fitHeight, fitWidth);
  return Math.max(minFloor, Math.max(targetPx * minScale, fitted));
}

export function boxesOverlap(theme: PresentationThemeInput) {
  return theme.verse_box_x < theme.reference_box_x + theme.reference_box_width
    && theme.verse_box_x + theme.verse_box_width > theme.reference_box_x
    && theme.verse_box_y < theme.reference_box_y + theme.reference_box_height
    && theme.verse_box_y + theme.verse_box_height > theme.reference_box_y;
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const match = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const raw = match[1].length === 3 ? match[1].split("").map((part) => part + part).join("") : match[1];
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ];
}

export function relativeLuminance(hex: string): number | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const channels = rgb
    .map((v) => v / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastRatio(a: string, b: string) {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return first === null || second === null ? null : (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** True when a hex background colour is light enough that black text reads best. */
export function isLightBackground(bgHex: string): boolean {
  const lum = relativeLuminance(bgHex);
  return lum !== null && lum > 0.179;
}

/**
 * Derive a representative hex colour for a presentation theme's backdrop,
 * factoring in gradient stops and image/video dim overlay toward black.
 */
export function resolveThemeBackgroundHex(theme: {
  background_color?: string | null;
  background_gradient?: string | null;
  background_image?: string | null;
  background_video?: string | null;
  background_image_dim?: number | null;
} | null | undefined): string {
  let base = theme?.background_color?.trim() || "#000000";
  const grad = theme?.background_gradient?.trim();
  if (grad) {
    const stops = grad.match(/#(?:[\da-f]{6}|[\da-f]{3})\b/gi) ?? [];
    const rgbs = stops.map(parseHexRgb).filter((c): c is [number, number, number] => c !== null);
    if (rgbs.length > 0) {
      const avg = rgbs.reduce<[number, number, number]>(
        (acc, [r, g, b]) => [acc[0] + r / rgbs.length, acc[1] + g / rgbs.length, acc[2] + b / rgbs.length],
        [0, 0, 0],
      );
      base = `#${avg.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
    }
  }
  const hasMedia = Boolean(theme?.background_image || theme?.background_video);
  const dim = Math.min(1, Math.max(0, theme?.background_image_dim ?? 0));
  if (hasMedia && dim > 0) {
    const rgb = parseHexRgb(base);
    if (rgb) {
      const darkened = rgb.map((c) => Math.round(c * (1 - dim)).toString(16).padStart(2, "0")).join("");
      return `#${darkened}`;
    }
  }
  return parseHexRgb(base) ? base : "#000000";
}

/**
 * Pick a readable text colour for `bgHex`: preserves `preferred` if it meets
 * `minRatio` contrast, otherwise returns `#000000` on light or `#ffffff` on dark.
 */
export function contrastingTextColor(
  bgHex: string,
  preferred?: string | null,
  minRatio = 3,
): string {
  const auto = isLightBackground(bgHex) ? "#000000" : "#ffffff";
  if (preferred) {
    const ratio = contrastRatio(preferred, bgHex);
    if (ratio !== null && ratio >= minRatio) {
      return preferred;
    }
  }
  return auto;
}

export function contrastingMutedColor(bgHex: string): string {
  return isLightBackground(bgHex) ? "rgba(0,0,0,0.65)" : "rgba(255,255,255,0.65)";
}

/** Readability warnings shown under the inspector — pure, so it's testable. */
export function readabilityWarnings(theme: PresentationThemeInput): string[] {
  const warnings: string[] = [];
  const textContrast = contrastRatio(theme.text_color, theme.background_color);
  const referenceContrast = contrastRatio(theme.reference_color, theme.background_color);
  if (textContrast !== null && textContrast < 4.5) warnings.push(`Scripture text contrast is ${textContrast.toFixed(1)}:1; aim for 4.5:1 or higher.`);
  if (referenceContrast !== null && referenceContrast < 3) warnings.push(`Reference contrast is ${referenceContrast.toFixed(1)}:1; aim for 3:1 or higher.`);
  if (theme.background_video) warnings.push("A video background is in use; contrast is checked against the base colour only, so check the text is legible over the moving picture.");
  if (theme.background_image) warnings.push("A picture background is in use; contrast is checked against the base colour only, so check the text is legible over the photo.");
  if (theme.background_gradient) warnings.push("Gradient is enabled; contrast is checked against the base background colour only.");
  if (theme.safe_margin < 4) warnings.push("Safe margin is below 4%; edge-mounted projectors may crop content.");
  if (!theme.reference_follow_verse && boxesOverlap(theme)) warnings.push("Verse and reference text boxes overlap.");
  if (theme.auto_layout && theme.min_font_scale < 0.6) warnings.push("Auto-layout can shrink below 60%, which may be hard to read from the back of a room.");
  if (theme.transition_duration > 800) warnings.push("A transition over 800ms may make fast verse changes feel sluggish.");
  return warnings;
}

export interface ThemePreset {
  id: string;
  label: string;
  description: string;
  icon: string;
  theme: PresentationThemeInput;
}

/** Starting points offered by "New theme". Each is a complete theme the user
 * then tweaks — they are templates, not stored rows. */
export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "plain",
    label: "Plain background",
    description: "One solid colour, centred text. Quiet and easy to read.",
    icon: "crop_square",
    theme: {
      ...STARTER_THEME,
      name: "Plain background",
      background_color: "#000000",
      background_gradient: null,
      text_shadow: false,
      font_size: 64,
    },
  },
  {
    id: "lower-third",
    label: "Lower third",
    description: "A bar along the bottom with the reference above it, for overlaying video. Chroma-key green background.",
    icon: "bottom_panel_open",
    theme: {
      ...STARTER_THEME,
      name: "Lower third",
      background_color: "#00b140",
      background_gradient: null,
      text_align: "left",
      text_shadow: false,
      text_font_weight: 700,
      font_size: 44,
      safe_margin: 4,
      reference_position: "top-left",
      reference_color: "#ffffff",
      reference_font_weight: 700,
      reference_font_scale: 0.9,
      verse_box_x: 4,
      verse_box_y: 78,
      verse_box_width: 92,
      verse_box_height: 16,
      verse_box_fill: "rgba(11, 18, 32, 0.92)",
      reference_box_x: 4,
      reference_box_y: 71,
      reference_box_width: 34,
      reference_box_height: 6,
      min_font_scale: 0.6,
    },
  },
  {
    id: "picture",
    label: "Picture background",
    description: "Your own photo behind the text, darkened so it stays readable.",
    icon: "image",
    theme: {
      ...STARTER_THEME,
      name: "Picture background",
      background_color: "#000000",
      background_gradient: null,
      background_image: null,
      background_image_dim: 0.4,
      text_font_weight: 700,
      font_size: 64,
    },
  },
];
