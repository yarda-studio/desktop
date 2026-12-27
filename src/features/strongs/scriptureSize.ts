import type { PresentationTheme } from "../../lib/tauri";
import type { DisplayPrefs } from "../../store/app";
import {
  liveDisplayPrefs,
  liveFontFamily,
  liveFontSize,
  relativeReferenceFontSize,
  relativeReferenceGap,
} from "../../lib/liveText.ts";
import { UNSPLIT_MIN_FONT_PX, fitFontSizeToContainer } from "../../hooks/useShrinkToFit.ts";

/** About as long as an ordinary verse (John 3:16), so a two-word verse doesn't blow the definition up. */
const TYPICAL_VERSE =
  "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.";

/** The box the output gives a verse — the same one PresentationView lays it out in. */
function scriptureBox(theme: PresentationTheme | null, base: DisplayPrefs, stage: { w: number; h: number }) {
  const ctx = base.presentationContext ?? 1;
  const safeW = stage.w * (1 - (2 * (theme?.safe_margin ?? 5)) / 100);
  if (ctx === 1 && theme) {
    return {
      w: (theme.verse_box_width / 100) * stage.w * (theme.verse_box_fill ? 0.976 : 1),
      h: (theme.verse_box_height / 100) * stage.h,
    };
  }
  if (ctx === 1) return { w: safeW, h: stage.h - 80 };
  if (ctx === 4) return { w: safeW * 0.94, h: stage.h * 0.75 };
  return { w: safeW, h: stage.h * (ctx === 3 ? 0.5 : 0.6) };
}

/**
 * The size scripture is really shown at. The theme's font size is only where a
 * verse starts: unless long verses are split into parts, the output shrinks it
 * until the verse fits its box. This runs the same fit, so a definition can be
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
  const max = liveFontSize(theme) * (theme?.font_scale ?? 1);
  if (!area && base.splitLongVerses) return max;
  const box = area ?? scriptureBox(theme, base, stage);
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
      return fitFontSizeToContainer(from, UNSPLIT_MIN_FONT_PX, (px) => {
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
