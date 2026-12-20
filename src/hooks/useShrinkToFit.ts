import { useLayoutEffect, useRef, useState } from "react";

const FONT_STEP = 2;
const FINE_FONT_STEP = 1;
const FINE_THRESHOLD_PX = 24;
const WIDTH_STEP = 15;
export const UNSPLIT_MIN_FONT_PX = 8;

export interface WidthRange {
  /** Starting width, as a percentage of the container's parent. */
  min: number;
  /** Widest the container is allowed to grow to, as a percentage. */
  max: number;
}

export function nextShrinkFontSize(currentSize: number, minSize: number): number {
  const step = currentSize > FINE_THRESHOLD_PX ? FONT_STEP : FINE_FONT_STEP;
  return Math.max(minSize, currentSize - step);
}

/**
 * Computes the font size that fits content within a placeholder box by trying
 * `maxSize` first and stepping down until `fits(size)` returns true or `minSize`
 * is reached.
 */
export function fitFontSizeToContainer(
  maxSize: number,
  minSize: number,
  fits: (size: number) => boolean,
): number {
  const floor = Math.min(maxSize, Math.max(1, minSize));
  let size = maxSize;
  while (size > floor && !fits(size)) {
    size = nextShrinkFontSize(size, floor);
  }
  return size;
}

/**
 * Fits long text into `containerRef`'s box (definite, CSS-bound height —
 * h-full against a definite ancestor, or a fixed/vh height, or there's
 * nothing to measure overflow against) in two phases, same idea presentation
 * software uses for long slide text:
 *
 *  1. Widen: if `widthRange` is given, grow the container's width toward
 *     `widthRange.max` first — more width means more characters per line,
 *     which often clears the overflow without touching font size at all.
 *  2. Shrink: only once at max width and still overflowing, step font-size
 *     down from `maxSize` until it fits or `minSize` is reached.
 */
export function useShrinkToFit({ text, maxSize, minSize = UNSPLIT_MIN_FONT_PX, widthRange, measureKey, onMeasureSize }: {
  text: string;
  maxSize: number;
  minSize?: number;
  widthRange?: WidthRange;
  measureKey?: string | number;
  onMeasureSize?: (size: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const onMeasureSizeRef = useRef(onMeasureSize);
  onMeasureSizeRef.current = onMeasureSize;
  const [fontSize, setFontSize] = useState(maxSize);
  const [widthPct, setWidthPct] = useState(widthRange?.min ?? 100);
  const [resizeTick, setResizeTick] = useState(0);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => setResizeTick((t) => t + 1));
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const el = textRef.current;
    if (!container || !el) return;
    const overflows = () => {
      if (container.clientHeight <= 0) return false;
      if (container.scrollHeight > container.clientHeight + 1) return true;
      if (container.scrollWidth > container.clientWidth + 1) return true;
      const child = container.firstElementChild as HTMLElement | null;
      if (child && child.offsetHeight > container.clientHeight + 1) return true;
      if (child && child.scrollWidth > container.clientWidth + 1) return true;
      return false;
    };

    let width = widthRange?.min ?? 100;
    if (widthRange) container.style.width = `${width}%`;

    const applySize = (s: number) => {
      el.style.fontSize = `${s}px`;
      onMeasureSizeRef.current?.(s);
    };

    applySize(maxSize);

    if (widthRange) {
      while (overflows() && width < widthRange.max) {
        width = Math.min(widthRange.max, width + WIDTH_STEP);
        container.style.width = `${width}%`;
      }
    }

    const size = fitFontSizeToContainer(maxSize, minSize, (candidate) => {
      applySize(candidate);
      return !overflows();
    });
    applySize(size);

    setFontSize(size);
    setWidthPct(width);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, maxSize, minSize, widthRange?.min, widthRange?.max, measureKey, resizeTick]);

  return { containerRef, textRef, fontSize, widthPct };
}
