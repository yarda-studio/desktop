/** The window size (in logical pixels) the interface is drawn for at 100%. */
const DESIGN_WIDTH = 1600;
const DESIGN_HEIGHT = 900;
const MAX_SCALE = 2;
const STEP = 0.05;

/**
 * How much to enlarge the interface for a window of this logical size. Windows up to the design
 * size stay at 100%; bigger ones grow text, icons and panels together instead of only stretching
 * the panels. The tighter side decides, so a wide but short window isn't enlarged past its height.
 */
export function displayScaleFor(width: number, height: number): number {
  const fit = Math.min(width / DESIGN_WIDTH, height / DESIGN_HEIGHT);
  if (!Number.isFinite(fit)) return 1;
  // Whole steps, so dragging the window edge doesn't redraw at a new scale on every pixel.
  const stepped = Math.floor(fit / STEP + 1e-6) * STEP;
  return Math.round(Math.min(MAX_SCALE, Math.max(1, stepped)) * 100) / 100;
}
