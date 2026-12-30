import { useCallback } from "react";
import { splitLiveVerse } from "../lib/verseFit";
import { useAppStore } from "../store/app";
import type { StageSize } from "../views/PresentationView";

/** Splits verse text into the parts that fit the output, measured against its real size and theme. */
export function useVerseSplitter(stage: StageSize): (text: string) => string[] {
  const displayPrefs = useAppStore((s) => s.displayPrefs);
  const theme = useAppStore((s) => s.activePresentationTheme);
  const parallel = useAppStore((s) => s.parallelMode && !!s.parallelModule);
  const { w, h } = stage;

  return useCallback(
    (text: string) => splitLiveVerse(text, theme, displayPrefs, { w, h }, parallel),
    [theme, displayPrefs, w, h, parallel],
  );
}
