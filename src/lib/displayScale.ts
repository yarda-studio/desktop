/** The window size (in logical pixels) the interface is drawn for at 100%. */
const DESIGN_WIDTH = 1600;
const DESIGN_HEIGHT = 900;
const MAX_SCALE = 2;
const STEP = 0.05;
/** The narrowest console, in logical pixels, that is comfortable at 100%. Half of a 1920-wide screen is under it. */
const CONSOLE_COMFORT_WIDTH = 1120;
/** Below this, labels get too small to read at a glance. */
const MIN_SCALE = 0.8;

/**
 * How much to enlarge the interface for a window of this logical size. Windows up to the design
 * size stay at 100%; bigger ones grow text, icons and panels together instead of only stretching
 * the panels. The tighter side decides, so a wide but short window isn't enlarged past its height.
 *
 * With `forConsole`, a window sharing the screen with another app shrinks everything together, down to
 * 80%, so the console keeps its room. Reading views have one column and stay at 100%.
 */
export function displayScaleFor(width: number, height: number, forConsole = false): number {
  let fit = Math.min(width / DESIGN_WIDTH, height / DESIGN_HEIGHT);
  if (!Number.isFinite(fit) || fit <= 0) return 1;
  let min = 1;
  if (forConsole && width < CONSOLE_COMFORT_WIDTH) {
    fit = width / CONSOLE_COMFORT_WIDTH;
    min = MIN_SCALE;
  }
  // Whole steps, so dragging the window edge doesn't redraw at a new scale on every pixel.
  const stepped = Math.floor(fit / STEP + 1e-6) * STEP;
  return Math.round(Math.min(MAX_SCALE, Math.max(min, stepped)) * 100) / 100;
}
