import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  UNSPLIT_MIN_FONT_PX,
  fitFontSizeToContainer,
  nextShrinkFontSize,
} from "./useShrinkToFit.ts";

const ESTHER_8_9_KJV =
  "Then were the king's scribes called at that time in the third month, that is, the month Sivan, on the three and twentieth day thereof; and it was written according to all that Mordecai commanded unto the Jews, and to the lieutenants, and the deputies and rulers of the provinces which are from India unto Ethiopia, an hundred twenty and seven provinces, unto every province according to the writing thereof, and unto every people after their language, and to the Jews according to their writing, and according to their language.";

function estimateTextHeightPx(text: string, fontSizePx: number, boxWidthPx: number, lineHeight = 1.4): number {
  const avgCharWidth = fontSizePx * 0.54;
  const charsPerLine = Math.max(1, Math.floor(boxWidthPx / avgCharWidth));
  const words = text.split(/\s+/);
  let lines = 1;
  let lineLen = 0;
  for (const w of words) {
    const add = lineLen === 0 ? w.length : w.length + 1;
    if (lineLen + add > charsPerLine) {
      lines += 1;
      lineLen = w.length;
    } else {
      lineLen += add;
    }
  }
  return lines * fontSizePx * lineHeight;
}

describe("useShrinkToFit sizing helpers", () => {
  it("steps by 2px above 24px and 1px at or below 24px", () => {
    assert.equal(nextShrinkFontSize(64, UNSPLIT_MIN_FONT_PX), 62);
    assert.equal(nextShrinkFontSize(26, UNSPLIT_MIN_FONT_PX), 24);
    assert.equal(nextShrinkFontSize(24, UNSPLIT_MIN_FONT_PX), 23);
    assert.equal(nextShrinkFontSize(9, UNSPLIT_MIN_FONT_PX), 8);
    assert.equal(nextShrinkFontSize(8, UNSPLIT_MIN_FONT_PX), 8);
  });

  it("keeps shrinking unsplit Esther 8:9 past legacy 24px/65% limits until the full verse fits the placeholder", () => {
    const boxW = 1920 * 0.8; // 1536px
    const standardBoxH = 1080 * 0.42; // ~454px
    const lowerThirdBoxH = 1080 * 0.17; // ~184px (Lower Third)

    // Standard theme box (64px starting font): previously stopped at 64 * 0.65 = 41.6px and clipped Esther 8:9.
    const standardFitted = fitFontSizeToContainer(64, UNSPLIT_MIN_FONT_PX, (size) => {
      return estimateTextHeightPx(ESTHER_8_9_KJV, size, boxW) <= standardBoxH;
    });
    assert.ok(standardFitted < 41.6, `expected ${standardFitted}px < 41.6px so Esther 8:9 fits`);
    assert.ok(estimateTextHeightPx(ESTHER_8_9_KJV, standardFitted, boxW) <= standardBoxH);

    // Compact / Lower Third placeholder on a 1280x720 stage: must shrink below 24px so all of Esther 8:9 fits.
    const lowerThirdW = 1280 * 0.8;
    const lowerThirdH = 720 * 0.17;
    const lowerThirdFitted = fitFontSizeToContainer(56, UNSPLIT_MIN_FONT_PX, (size) => {
      return estimateTextHeightPx(ESTHER_8_9_KJV, size, lowerThirdW) <= lowerThirdH;
    });
    assert.ok(lowerThirdFitted < 24, `expected ${lowerThirdFitted}px < 24px for Lower Third Esther 8:9`);
    assert.ok(lowerThirdFitted >= UNSPLIT_MIN_FONT_PX);
    assert.ok(estimateTextHeightPx(ESTHER_8_9_KJV, lowerThirdFitted, lowerThirdW) <= lowerThirdH);
  });
});
