import type { DisplayPrefs } from "../store/app";
import type { PresentationTheme } from "./tauri";

/** What the live output uses when no theme is loaded yet — fixed, so the
 * output never depends on the user's reading-text Settings. */
const FALLBACK = {
  fontSize: 56,
  fontFamily: "system",
  textAlign: "center",
  lineSpacing: 0.3,
  letterSpacing: 0,
  safeMargin: 5,
} as const;

export const FONT_FAMILY_CSS: Record<string, string> = {
  system: `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`,
  serif:  `Georgia, "Palatino Linotype", Palatino, serif`,
  times:  `"Times New Roman", Times, serif`,
  mono:   `"Courier New", Courier, monospace`,
};

/** CSS font-family the live output uses for text, given the active theme. */
export function liveFontFamily(base: DisplayPrefs, theme: PresentationTheme | null | undefined): string {
  return FONT_FAMILY_CSS[liveDisplayPrefs(base, theme).fontFamily] ?? FONT_FAMILY_CSS.system;
}

/**
 * Theme sizes are measured on a 1920×1080 screen. This is what to multiply them by on another
 * one, so text keeps its size relative to its box and a verse splits in the same place everywhere.
 */
export function stageScale(stage: { w: number; h: number }): number {
  const scale = Math.min(stage.w / 1920, stage.h / 1080);
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/** Base font size (px on a 1920×1080 frame) for live verse text. */
export function liveFontSize(theme: Pick<PresentationTheme, "font_size"> | null | undefined): number {
  return theme?.font_size ?? FALLBACK.fontSize;
}

export const DEFAULT_REFERENCE_GAP = 16;
export const MIN_REFERENCE_FONT_SIZE = 10;
export const MAX_REFERENCE_FONT_SIZE = 120;

export function liveSafeMargin(theme: PresentationTheme | null | undefined): number {
  return theme?.safe_margin ?? FALLBACK.safeMargin;
}

/** Margin (px on a 1920×1080 frame) between the verse text and the reference label. */
export function liveReferenceGap(
  theme: Pick<PresentationTheme, "reference_gap"> | null | undefined,
): number {
  const raw = theme?.reference_gap;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_REFERENCE_GAP;
  return Math.max(0, Math.min(120, Math.round(raw)));
}

/** Reference font size (px on a 1920×1080 frame). Uses explicit `reference_font_size` when set. */
export function liveReferenceFontSize(
  theme: Pick<PresentationTheme, "reference_font_size" | "font_size" | "reference_font_scale"> | null | undefined,
): number {
  const explicit = theme?.reference_font_size;
  if (typeof explicit === "number" && Number.isFinite(explicit)) {
    return Math.max(MIN_REFERENCE_FONT_SIZE, Math.min(MAX_REFERENCE_FONT_SIZE, Math.round(explicit)));
  }
  const base = Math.max(12, Math.round(liveFontSize(theme) * 0.28));
  return Math.max(
    MIN_REFERENCE_FONT_SIZE,
    Math.min(MAX_REFERENCE_FONT_SIZE, Math.round(base * (theme?.reference_font_scale ?? 1))),
  );
}

/** Translation badge font size (px) next to the reference label. */
export function referenceModuleFontSize(refFontSizePx: number): number {
  return refFontSizePx * 0.82;
}

/**
 * Height (px) reserved inside a verse box for the reference label and its margin,
 * so split-long-verses measurements leave room for it.
 */
export function referenceReservedHeight(
  theme: Pick<PresentationTheme, "reference_gap" | "reference_font_size" | "font_size" | "reference_font_scale"> | null | undefined,
  boxHeightPx: number,
  scale = 1,
): number {
  const refPx = liveReferenceFontSize(theme) * scale;
  const gapPx = liveReferenceGap(theme) * scale;
  const reserved = Math.ceil(refPx * 1.5) + 2 + gapPx;
  return Math.max(0, Math.min(boxHeightPx * 0.45, reserved));
}

/**
 * Display prefs as the live output should see them: the typography fields come
 * from the theme, everything else (presentation context, split-long-verses…)
 * passes through. Settings → Text only styles reading text now, so the output
 * window and the operator-side split maths both go through this instead of
 * reading font/spacing/alignment straight from the user's preferences.
 */
export function liveDisplayPrefs(base: DisplayPrefs, theme: PresentationTheme | null | undefined): DisplayPrefs {
  return {
    ...base,
    fontFamily: (theme?.font_family ?? FALLBACK.fontFamily) as DisplayPrefs["fontFamily"],
    textAlign: (theme?.text_align ?? FALLBACK.textAlign) as DisplayPrefs["textAlign"],
    lineSpacing: theme?.line_spacing ?? FALLBACK.lineSpacing,
    letterSpacing: theme?.letter_spacing ?? FALLBACK.letterSpacing,
    // Theme safe_margin is the per-side % of the frame; DisplayPrefs.margins
    // is the *total* % (applied as half each side) over a 5% baseline.
    margins: ((theme?.safe_margin ?? FALLBACK.safeMargin) - 5) * 2,
  };
}
