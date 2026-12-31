import type { DisplayPrefs } from "../store/app";
import type { PresentationTheme } from "./tauri";
import {
  FONT_FAMILY_CSS,
  liveDisplayPrefs,
  liveFontSize,
  liveSafeMargin,
  referenceReservedHeight,
  stageScale,
} from "./liveText.ts";
import { measureVersePartsDOM } from "./verseSplit.ts";

/**
 * How live verse text is fitted: the box it gets, the sizes it may use, and
 * when it has to be split. The output, the console and the Strong's screens all
 * read these, so they always agree on what is on screen.
 */

export interface VerseStage { w: number; h: number }

/** Share of the width taken by the verse-number column in the full-chapter layout. */
const SCROLL_GUTTER_PCT = 6;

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
  if (ctx === 1) return { w: columnW, h: stage.h - 80 };
  if (ctx === 4) return { w: columnW - (stage.w * SCROLL_GUTTER_PCT) / 100, h: stage.h * 0.75 };
  // The active row's 2rem padding and hairline borders come out of its height.
  return { w: columnW, h: stage.h * (ctx === 3 ? 0.5 : 0.6) - 66 };
}

/** The size (px) live verse text starts at on this screen: the theme's, scaled from its 1920×1080 frame. */
export function verseFontPx(theme: PresentationTheme | null, stage: VerseStage): number {
  return liveFontSize(theme) * (theme?.font_scale ?? 1) * stageScale(stage);
}

/**
 * The parts a long verse is shown in, each at the theme's full size. A verse that is only slightly
 * too long stays whole: the output shrinks it, down to Settings → "Shrink before splitting". That
 * limit is kept small, because half-size text fits four times the words and nothing would split.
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
  const px = verseFontPx(theme, stage);
  return measureVersePartsDOM(
    text.trim(),
    box.w,
    box.h - (followsVerse ? referenceReservedHeight(theme, box.h, stageScale(stage)) : 0),
    {
      fontFamily: FONT_FAMILY_CSS[prefs.fontFamily] ?? FONT_FAMILY_CSS.system,
      fontSizePx: px,
      lineHeight: 1 + prefs.lineSpacing,
      fontWeight: theme?.text_font_weight ?? 600,
      textAlign: prefs.textAlign,
      letterSpacing: `${prefs.letterSpacing * 0.1}em`,
    },
    // Absent from states sent by an older console.
    Math.min(1, Math.max(0.8, base.splitMinScale ?? 0.9)),
  );
}
