const DEFAULT_DURATION_MS = 280;

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export interface AnimateScrollOptions {
  durationMs?: number;
  easing?: "out" | "inOut";
}

/**
 * Scrolls `el` by `delta` px with a smooth ease, returning a cancel
 * function. Driven by requestAnimationFrame rather than `behavior: "smooth"`,
 * with a timer fallback that lands on the final position: macOS withholds
 * animation frames from an unfocused WKWebView, and the target must still be
 * reached when that happens. A long distance first jumps most of the way so
 * the animation only covers the last stretch instead of racing past rows.
 */
export function animateScrollBy(
  el: HTMLElement,
  delta: number,
  options?: AnimateScrollOptions,
): () => void {
  const durationMs = options?.durationMs ?? DEFAULT_DURATION_MS;
  const ease = options?.easing === "inOut" ? easeInOutCubic : easeOutCubic;

  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
  const clampedTarget = Math.min(maxScroll, Math.max(0, el.scrollTop + delta));
  let clampedDelta = clampedTarget - el.scrollTop;
  if (Math.abs(clampedDelta) < 0.5) {
    el.scrollTop = clampedTarget;
    return () => {};
  }

  const maxTravel = el.clientHeight * 1.5;
  if (Math.abs(clampedDelta) > maxTravel) {
    const jump = clampedDelta - Math.sign(clampedDelta) * maxTravel;
    el.scrollTop += jump;
    clampedDelta -= jump;
  }

  const start = el.scrollTop;
  const target = start + clampedDelta;
  const t0 = performance.now();
  let raf = 0;
  let done = false;

  const finish = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    clearTimeout(fallback);
    el.scrollTop = target;
  };
  const fallback = window.setTimeout(finish, durationMs + 120);

  const step = (now: number) => {
    if (done) return;
    const t = Math.min(1, (now - t0) / durationMs);
    if (t >= 1) { finish(); return; }
    el.scrollTop = start + clampedDelta * ease(t);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);

  // Stop fighting the user if they take over mid-glide.
  const cancel = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    clearTimeout(fallback);
  };
  el.addEventListener("wheel", cancel, { once: true, passive: true });
  el.addEventListener("pointerdown", cancel, { once: true });
  return cancel;
}
