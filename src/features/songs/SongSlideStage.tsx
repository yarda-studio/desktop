import type { SongSlidePayload } from "../../lib/presentation";
import ThemeBackdrop from "../../components/ThemeBackdrop";
import RichLyricText from "./RichLyricText";
import {
  computeSongFontSize,
  contrastingMutedColor,
  contrastingTextColor,
  fontFamilyCss,
  isLightBackground,
  resolveThemeBackgroundHex,
} from "../../lib/themeDraft";
import type { PresentationTheme } from "../../lib/tauri";

/**
 * What the output screen shows for a song slide. Laid out against the stage's
 * CSS-pixel size (the real window, or the console thumbnail's virtual one),
 * positioned inside the theme's text box and sized from `font_size` / `font_scale`.
 */
export default function SongSlideStage({ slide, theme, stage }: {
  slide: SongSlidePayload;
  theme: PresentationTheme | null;
  stage: { w: number; h: number };
}) {
  const fontSize = computeSongFontSize(slide.text, theme, stage);
  const lineHeight = 1 + (theme?.line_spacing ?? 0.3);
  const letterSpacing = (theme?.letter_spacing ?? 0) * 0.1;

  const boxX = theme?.verse_box_x ?? 6;
  const boxY = theme?.verse_box_y ?? 10;
  const boxW = theme?.verse_box_width ?? 88;
  const boxH = theme?.verse_box_height ?? 78;

  const image = theme?.background_image;
  const dim = theme?.background_image_dim ?? 0;
  const effectiveBgHex = resolveThemeBackgroundHex(theme);
  const textColor = contrastingTextColor(effectiveBgHex, theme?.text_color ?? "#ffffff");
  const mutedColor = contrastingMutedColor(effectiveBgHex);
  const lightBg = isLightBackground(effectiveBgHex);
  const backdrop: React.CSSProperties = image
    ? {
        backgroundColor: theme?.background_color || "#000000",
        backgroundImage: `linear-gradient(rgba(0,0,0,${dim}), rgba(0,0,0,${dim})), url("${image}")`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }
    : { background: theme?.background_gradient || theme?.background_color || "#000000" };

  return (
    <div className="output-backdrop h-full w-full relative isolate overflow-hidden select-none" style={backdrop}>
      <ThemeBackdrop video={theme?.background_video} dim={dim} />
      <div
        className="absolute flex items-center overflow-hidden"
        style={{
          left: `${boxX}%`,
          top: `${boxY}%`,
          width: `${boxW}%`,
          height: `${boxH}%`,
          background: theme?.verse_box_fill || undefined,
          padding: theme?.verse_box_fill ? "0 1.2%" : undefined,
        }}
      >
        <p
          className="m-0 w-full whitespace-pre-wrap"
          style={{
            fontSize,
            lineHeight,
            letterSpacing: letterSpacing ? `${letterSpacing.toFixed(3)}em` : undefined,
            textAlign: (theme?.text_align as React.CSSProperties["textAlign"]) ?? "center",
            color: textColor,
            fontFamily: fontFamilyCss(theme?.font_family ?? "system"),
            fontWeight: theme?.text_font_weight ?? 700,
            textShadow: theme?.text_shadow && !lightBg ? "0 2px 12px rgba(0,0,0,.75)" : undefined,
          }}
        >
          <RichLyricText text={slide.text} />
        </p>
      </div>
      {slide.copyright && (
        <p
          className="absolute bottom-0 inset-x-0 m-0 truncate text-center"
          style={{ fontSize: Math.max(10, stage.h * 0.022), padding: `${stage.h * 0.012}px ${stage.w * 0.03}px`, color: mutedColor }}
        >
          {slide.copyright}
        </p>
      )}
    </div>
  );
}
