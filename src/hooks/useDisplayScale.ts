import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { displayScaleFor } from "../lib/displayScale";

/**
 * Keeps the console's zoom matched to its window, including when it moves to another display.
 * Measures the native window rather than `innerWidth`, which itself changes with the zoom.
 * Only the main window uses this; the audience and stage outputs size themselves.
 * `forConsole` is whether the presentation console is showing, which also shrinks to fit a narrow window.
 */
export function useDisplayScale(forConsole: boolean): void {
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let stopped = false;
    let running = false;
    let again = false;
    let applied: number | null = null; // unknown until set: a reload keeps the previous zoom
    const unlisten: (() => void)[] = [];

    async function update() {
      if (running) { again = true; return; }
      running = true;
      try {
        do {
          again = false;
          const win = getCurrentWindow();
          const [size, factor] = await Promise.all([win.innerSize(), win.scaleFactor()]);
          if (stopped || size.width === 0 || size.height === 0) continue; // minimized
          const next = displayScaleFor(size.width / factor, size.height / factor, forConsole);
          if (next === applied) continue;
          await getCurrentWebview().setZoom(next);
          applied = next;
        } while (again && !stopped);
      } catch (e) {
        console.error("[display scale]", e);
      } finally {
        running = false;
      }
    }

    const keep = (off: () => void) => { if (stopped) off(); else unlisten.push(off); };
    const win = getCurrentWindow();
    win.onResized(() => void update()).then(keep).catch(() => {});
    win.onScaleChanged(() => void update()).then(keep).catch(() => {});
    void update();
    return () => {
      stopped = true;
      unlisten.forEach((off) => off());
    };
  }, [forConsole]);
}
