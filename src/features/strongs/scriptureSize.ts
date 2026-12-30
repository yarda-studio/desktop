import type { PresentationTheme } from "../../lib/tauri";
import type { DisplayPrefs } from "../../store/app";
import {
  liveDisplayPrefs,
  liveFontFamily,
  relativeReferenceFontSize,
  relativeReferenceGap,
} from "../../lib/liveText.ts";
import { liveVerseBox, splitLiveVerse, verseFontRange } from "../../lib/verseFit.ts";
import { UNSPLIT_MIN_FONT_PX, fitFontSizeToContainer } from "../../hooks/useShrinkToFit.ts";

/** About as long as an ordinary verse (John 3:16), so a two-word verse doesn't blow the definition up. */
const TYPICAL_VERSE =
  "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.";

/**
 * The size scripture is really shown at. The theme's font size is only where a
 * verse starts: the output shrinks it until the verse fits its box. With long
 * verses split into parts it stops at the theme's smallest auto-fit size, and
 * the parts of a longer verse are drawn at the full size. This runs the same fit, so a definition can be
 * set to match the verse on screen instead of the raw setting.
 *
 * `area` replaces the theme's verse box when the verse is drawn somewhere else
 * (above the definition), where it always shrinks to fit.
 */
export function scriptureFontPx(
  theme: PresentationTheme | null,
  base: DisplayPrefs,
  stage: { w: number; h: number },
  verseText: string | null,
  area?: { w: number; h: number },
): number {
  const { max, min } = verseFontRange(theme);
  const splits = !area && base.splitLongVerses;
  if (splits && verseText && splitLiveVerse(verseText, theme, base, stage, false).length > 1) return max;
  const floor = splits ? min : UNSPLIT_MIN_FONT_PX;
  const box = area ?? liveVerseBox(theme, base, stage, false);
  const prefs = liveDisplayPrefs(base, theme);
  const sharesBox = !area && !!theme?.reference_follow_verse;

  const probe = document.createElement("div");
  Object.assign(probe.style, {
    position: "fixed", top: "-99999px", left: "-99999px", width: `${box.w}px`,
    boxSizing: "border-box", padding: "0", margin: "0", visibility: "hidden", pointerEvents: "none",
    fontFamily: liveFontFamily(base, theme),
    fontWeight: String(theme?.text_font_weight ?? 600),
    lineHeight: String(1 + prefs.lineSpacing),
    letterSpacing: `${prefs.letterSpacing * 0.1}em`,
  });
  document.body.appendChild(probe);
  try {
    const fit = (text: string, from: number) => {
      probe.textContent = text;
      return fitFontSizeToContainer(from, floor, (px) => {
        probe.style.fontSize = `${px}px`;
        const reference = sharesBox
          ? relativeReferenceFontSize(px, theme?.reference_verse_ratio) * 1.5 + relativeReferenceGap(px)
          : 0;
        return probe.offsetHeight + reference <= box.h + 1 && probe.scrollWidth <= box.w + 1;
      });
    };
    const typical = fit(TYPICAL_VERSE, max);
    return verseText ? fit(verseText, typical) : typical;
  } finally {
    probe.remove();
  }
}
