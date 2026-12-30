import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { songFontRange, type SongFontTheme } from "../../lib/themeDraft";
import { largestFit } from "../slides/fitSize";
import RichLyricText from "./RichLyricText";

/**
 * A song slide's lyrics, drawn at the theme's size. With auto-fit on, the size only drops when the
 * lyrics, wrapped as they really are, don't fit the parent box. Measured in the page rather than
 * estimated, and shared by the output and the theme designer so the two always agree.
 *
 * The parent must have a definite height and clip its overflow.
 */
export default function LyricText({ text, theme, stageH, style, onSize }: {
  text: string;
  theme: SongFontTheme | null;
  stageH: number;
  style: CSSProperties;
  /** Reports the size drawn, in stage pixels. */
  onSize?: (px: number) => void;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const { target, min } = songFontRange(theme, stageH);
  const [size, setSize] = useState(target);
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;
  // Everything besides size and text that changes how the lyrics wrap.
  const fitKey = [style.fontFamily, style.fontWeight, style.lineHeight, style.letterSpacing].join("|");

  useLayoutEffect(() => {
    const p = ref.current;
    const box = p?.parentElement;
    if (!p || !box) return;
    const fit = () => {
      const fits = (px: number) => {
        p.style.fontSize = `${px}px`;
        // 0.5px of slack: scroll sizes are rounded.
        return p.scrollHeight <= box.clientHeight + 0.5 && p.scrollWidth <= p.clientWidth + 0.5;
      };
      const best = min < target ? largestFit(fits, min, target) : target;
      // Leave the page showing the answer, whether or not React needs to write it.
      p.style.fontSize = `${best}px`;
      setSize(best);
      onSizeRef.current?.(best);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [text, target, min, fitKey]);

  return (
    <p ref={ref} className="m-0 w-full whitespace-pre-wrap" style={{ ...style, fontSize: size }}>
      <RichLyricText text={text} />
    </p>
  );
}
