import type { DisplayPrefs } from "../store/app";
import type { PresentationTheme } from "./tauri";
import {
  FONT_FAMILY_CSS,
  liveDisplayPrefs,
  liveFontSize,
  liveSafeMargin,
  relativeReferenceReservedHeight,
} from "./liveText.ts";
import { measureVersePartsDOM, minFontFor } from "./verseSplit.ts";

/**
 * How live verse text is fitted: the box it gets, the sizes it may use, and
 * when it has to be split. The output, the console and the Strong's screens all
 * read these, so they always agree on what is on screen.
 */

export interface VerseStage { w: number; h: number }

/** Share of the width taken by the verse-number column in the full-chapter layout. */
const SCROLL_GUTTER_PCT = 6;

/** The font size (px) of a verse's own reference label, before the theme's label scale. */
export function verseLabelSize(fontSize: number): number {
  return Math.max(12, Math.round(fontSize * 0.28));
}

/** Height (px) of a reference label stacked with the verse, including the gap between them. */
function stackedLabelHeight(theme: PresentationTheme | null, gap: number): number {
  // A label that follows the verse is reserved at the verse's drawn size instead.
  if (theme?.reference_follow_verse) return 0;
  const px = verseLabelSize(liveFontSize(theme)) * (theme?.reference_font_scale ?? 1);
  return Math.ceil(px * 1.5) + 6 + gap;
}

/** The box (px) PresentationView gives the active verse's text. */
export function liveVerseBox(
  theme: PresentationTheme | null,
  base: DisplayPrefs,
  stage: VerseStage,
  parallel: boolean,
): VerseStage {
  const ctx = base.presentationContext ?? 1;
  const safeW = (stage.w * (100 - 2 * liveSafeMargin(theme))) / 100;
  if (ctx === 1 && theme && !parallel) {
    return {
      // A filled box has 1.2% of the screen as padding on each side.
      w: (theme.verse_box_width / 100) * stage.w - (theme.verse_box_fill ? 0.024 * stage.w : 0),
      h: (theme.verse_box_height / 100) * stage.h,
    };
  }
  const columnW = parallel ? (safeW - (ctx === 1 ? 64 : 48)) / 2 : safeW;
  if (ctx === 1) return { w: columnW, h: stage.h - 80 - stackedLabelHeight(theme, 24) };
  if (ctx === 4) return { w: columnW - (stage.w * SCROLL_GUTTER_PCT) / 100, h: stage.h * 0.75 };
  // The active row's 2rem padding and hairline borders come out of its height.
  return { w: columnW, h: stage.h * (ctx === 3 ? 0.5 : 0.6) - 66 - stackedLabelHeight(theme, 12) };
}

/** The theme's verse size and the smallest size auto-fit may use, in px. Equal when auto-fit is off. */
export function verseFontRange(theme: PresentationTheme | null): { max: number; min: number } {
  const max = liveFontSize(theme) * (theme?.font_scale ?? 1);
  return { max, min: theme ? Math.min(max, minFontFor(theme, max)) : max };
}

/**
 * The parts a long verse is shown in. A verse that fits at the theme's smallest
 * auto-fit size stays whole (the output shrinks it); a longer one is split into
 * parts at the full size.
 */
export function splitLiveVerse(
  text: string,
  theme: PresentationTheme | null,
  base: DisplayPrefs,
  stage: VerseStage,
  parallel: boolean,
): string[] {
  const prefs = liveDisplayPrefs(base, theme);
  const box = liveVerseBox(theme, base, stage, parallel);
  const followsVerse = (base.presentationContext ?? 1) !== 4;
  const partsAt = (px: number) =>
    measureVersePartsDOM(
      text.trim(),
      box.w,
      box.h - (followsVerse ? relativeReferenceReservedHeight(theme, box.h, px) : 0),
      {
        fontFamily: FONT_FAMILY_CSS[prefs.fontFamily] ?? FONT_FAMILY_CSS.system,
        fontSizePx: px,
        lineHeight: 1 + prefs.lineSpacing,
        fontWeight: theme?.text_font_weight ?? 600,
        textAlign: prefs.textAlign,
        letterSpacing: `${prefs.letterSpacing * 0.1}em`,
      },
    );
  const { max, min } = verseFontRange(theme);
  if (min < max) {
    const whole = partsAt(min);
    if (whole.length === 1) return whole;
  }
  return partsAt(max);
}
