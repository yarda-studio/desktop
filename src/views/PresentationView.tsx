import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { listenPresentation, type PresentState } from "../lib/presentation";
import { api, type ChapterText, type PresentationTheme } from "../lib/tauri";
import StrongsLive from "../features/strongs/StrongsLive";
import { UNSPLIT_MIN_FONT_PX, useShrinkToFit } from "../hooks/useShrinkToFit";
import { useAppStore, type DisplayPrefs } from "../store/app";
import {
  FONT_FAMILY_CSS,
  liveDisplayPrefs,
  liveFontSize,
  liveSafeMargin,
  referenceModuleFontSize,
  relativeReferenceFontSize,
  relativeReferenceGap,
  relativeReferenceReservedHeight,
} from "../lib/liveText";
import SongSlideStage from "../features/songs/SongSlideStage";
import ThemeBackdrop from "../components/ThemeBackdrop";
import SlideStage from "../features/slides/SlideStage";
import CountdownStage from "../features/countdown/CountdownStage";
import { listenCountdown } from "../features/countdown/relay";
import type { CountdownPayload } from "../features/countdown/model";
import { PART_LABELS, measureVersePartsDOM, type MeasureTextStyle } from "../lib/verseSplit";
import {
  contrastingTextColor,
  isLightBackground,
  resolveThemeBackgroundHex,
} from "../lib/themeDraft";

interface TextStyle {
  fontSize: string;
  fontFamily: string;
  lineHeight: number;
  letterSpacing: string;
  color: string;
  textAlign: "left" | "center" | "right" | "justify";
  fontWeight: number;
  textShadow?: string;
}

const PresentationThemeContext = createContext<PresentationTheme | null>(null);

/**
 * The size, in CSS pixels, of the screen this output is laid out for. In the
 * real output window it follows the window; the console's Main Output preview
 * supplies the real window's size instead so the miniature wraps text and
 * splits verses exactly like the live feed. Everything that used to read
 * window.innerWidth/innerHeight or vh units goes through this.
 */
export interface StageSize { w: number; h: number }
export const StageSizeContext = createContext<StageSize>({ w: window.innerWidth, h: window.innerHeight });
function useStage() { return useContext(StageSizeContext); }

function makeTextStyle(prefs: DisplayPrefs, fontSize: number, theme: PresentationTheme | null): TextStyle {
  const bgHex = resolveThemeBackgroundHex(theme);
  const lightBg = isLightBackground(bgHex);
  return {
    fontSize: `${fontSize * (theme?.font_scale ?? 1)}px`,
    fontFamily: FONT_FAMILY_CSS[theme?.font_family ?? prefs.fontFamily] ?? FONT_FAMILY_CSS.system,
    lineHeight: 1 + prefs.lineSpacing,
    letterSpacing: `${prefs.letterSpacing * 0.1}em`,
    color: contrastingTextColor(bgHex, theme?.text_color ?? "#ffffff"),
    textAlign: (theme?.text_align as TextStyle["textAlign"] | undefined) ?? prefs.textAlign,
    fontWeight: theme?.text_font_weight ?? 600,
    textShadow: theme?.text_shadow && !lightBg ? "0 2px 12px rgba(0,0,0,.75)" : undefined,
  };
}

/** Returns a MeasureTextStyle whose values exactly match makeTextStyle(), for use
 *  with measureVersePartsDOM so the split decision uses the real rendered font. */
function measureStyle(prefs: DisplayPrefs, fontSize: number, theme: PresentationTheme | null): MeasureTextStyle {
  return {
    fontFamily: FONT_FAMILY_CSS[theme?.font_family ?? prefs.fontFamily] ?? FONT_FAMILY_CSS.system,
    fontSizePx: fontSize * (theme?.font_scale ?? 1),
    lineHeight: 1 + prefs.lineSpacing,
    fontWeight: theme?.text_font_weight ?? 600,
    textAlign: (theme?.text_align ?? prefs.textAlign) as string,
    letterSpacing: `${prefs.letterSpacing * 0.1}em`,
  };
}

function referenceStyle(theme: PresentationTheme | null, fontSize: number, followVerse = false): React.CSSProperties {
  const bgHex = resolveThemeBackgroundHex(theme);
  return {
    color: contrastingTextColor(bgHex, theme?.reference_color ?? "#b8c4d8"),
    fontSize: `${followVerse ? fontSize : fontSize * (theme?.reference_font_scale ?? 1)}px`,
    fontWeight: theme?.reference_font_weight ?? 500,
  };
}

function referenceIsTop(theme: PresentationTheme | null) {
  return (theme?.reference_position ?? "bottom-center").startsWith("top-");
}

function referenceAlignment(theme: PresentationTheme | null) {
  const position = theme?.reference_position ?? "bottom-center";
  return position.endsWith("-left") ? "justify-start" : position.endsWith("-right") ? "justify-end" : "justify-center";
}

function ReferenceLabel({ label, module, fontSize, followVerse = false, rowRef, labelRef, badgeRef }: {
  label: string;
  module: string;
  fontSize: number;
  followVerse?: boolean;
  rowRef?: React.Ref<HTMLDivElement>;
  labelRef?: React.Ref<HTMLSpanElement>;
  badgeRef?: React.Ref<HTMLSpanElement>;
}) {
  const presentationTheme = useContext(PresentationThemeContext);
  const badgeFontSize = referenceModuleFontSize(fontSize, followVerse);
  return (
    <div
      ref={rowRef}
      className={`flex items-center shrink-0 w-full ${followVerse ? "" : "gap-3"} ${referenceAlignment(presentationTheme)}`}
      style={followVerse ? { gap: "0.45em", fontSize: `${fontSize}px` } : undefined}
    >
      <span ref={labelRef} className="font-metadata-mono text-white/60" style={referenceStyle(presentationTheme, fontSize, followVerse)}>{label}</span>
      <span
        ref={badgeRef}
        className={`font-metadata-mono text-white/30 border border-white/20 rounded ${followVerse ? "" : "px-2 py-0.5"}`}
        style={{
          ...referenceStyle(presentationTheme, badgeFontSize, followVerse),
          ...(followVerse ? { padding: "0.1em 0.45em" } : undefined),
        }}
      >
        {module}
      </span>
    </div>
  );
}

export default function PresentationView() {
  const [state, setState] = useState<PresentState | null>(null);
  const [chapter, setChapter] = useState<ChapterText | null>(null);
  const [parallelChapter, setParallelChapter] = useState<ChapterText | null>(null);
  const [countdown, setCountdown] = useState<CountdownPayload | null>(null);

  const { setDisplayPrefs, setPrimaryModule, setReadingFontSize, setIsFullscreen } = useAppStore();

  // Presentation window is always dark
  useEffect(() => {
    document.documentElement.classList.remove("light", "dark");
    document.documentElement.classList.add("dark");
    setIsFullscreen(true);
  }, []);

  useEffect(() => {
    return listenPresentation((s) => {
      setState(s);
      setDisplayPrefs(s.displayPrefs);
      setPrimaryModule(s.primaryModule);
      setReadingFontSize(s.readingFontSize);
    });
  }, []);

  useEffect(() => listenCountdown(setCountdown), []);

  useEffect(() => {
    if (!state) return;
    api.getChapter(state.primaryModule, state.book, state.chapter)
      .then(setChapter)
      .catch(() => setChapter(null));
  }, [state?.primaryModule, state?.book, state?.chapter]);

  useEffect(() => {
    if (!state?.parallelMode || !state.parallelModule) {
      setParallelChapter(null);
      return;
    }
    api.getChapter(state.parallelModule, state.book, state.chapter)
      .then(setParallelChapter)
      .catch(() => setParallelChapter(null));
  }, [state?.parallelMode, state?.parallelModule, state?.book, state?.chapter]);

  const [stageSize, setStageSize] = useState<StageSize>({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setStageSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return (
    <StageSizeContext.Provider value={stageSize}>
      <div className="h-screen w-screen overflow-hidden">
        <PresentationStage state={state} chapter={chapter} parallelChapter={parallelChapter} countdown={countdown} />
      </div>
    </StageSizeContext.Provider>
  );
}

/**
 * Renders what the output screen shows for `state` — used by the real output
 * window and, scaled down inside a StageSizeContext, by the console's Main
 * Output preview. Fills its parent (no viewport units).
 */
export function PresentationStage({ state, chapter, parallelChapter, countdown }: {
  state: PresentState | null;
  /** A running timer that takes over the screen (unless black / standby is active). */
  countdown?: CountdownPayload | null;
  chapter: ChapterText | null;
  parallelChapter: ChapterText | null;
}) {
  const stage = useStage();
  // Emergency overrides everything (including black) — a fixed, theme-independent
  // screen so it stays reliable even if a theme or chapter fetch is broken. Checked
  // before the "waiting for state" fallback too: an operator hitting emergency
  // before the window has ever received a real state should still see it.
  if (state?.emergency) {
    return (
      <div className="h-full bg-black flex flex-col items-center justify-center gap-3">
        <span className="material-symbols-outlined text-[40px] text-white/25">pause_circle</span>
        <p className="font-body-ui text-[15px] text-white/35 tracking-wide">One moment please</p>
      </div>
    );
  }

  // The countdown covers whatever content is up, but yields to black.
  if (countdown?.show && !state?.black) {
    return <CountdownStage countdown={countdown} theme={state?.presentationTheme ?? null} stage={stage} />;
  }

  // An announcement / free-form slide replaces scripture the same way.
  if (state?.slideDoc) {
    return state.black
      ? <div className="h-full bg-black output-black" />
      : <SlideStage slide={state.slideDoc} theme={state.presentationTheme} stage={stage} />;
  }

  // A song slide replaces scripture entirely, so it doesn't wait on a chapter.
  if (state?.slide) {
    return state.black
      ? <div className="h-full bg-black output-black" />
      : <SongSlideStage slide={state.slide} theme={state.presentationTheme} stage={stage} />;
  }

  // A Strong's lookup doesn't depend on the chapter, so it still shows if the
  // chapter is slow or failed to load.
  if (state?.strongsDoc && !chapter && !state.black) {
    const bgHex = resolveThemeBackgroundHex(state.presentationTheme);
    return (
      <div className="relative h-full bg-black output-backdrop overflow-hidden">
        <StrongsLive
          doc={state.strongsDoc}
          page={state.strongsPage ?? 0}
          stage={stage}
          textStyle={{ color: contrastingTextColor(bgHex, state.presentationTheme?.text_color ?? "#ffffff") }}
          accent={contrastingTextColor(bgHex, state.presentationTheme?.reference_color ?? "#b8c4d8")}
        />
      </div>
    );
  }

  if (!state || !chapter) {
    return (
      <div className="h-full bg-black output-waiting flex flex-col items-center justify-center gap-4">
        <span className="material-symbols-outlined text-[48px] text-white/20">slideshow</span>
        <p className="font-body-ui text-[15px] text-white/30 tracking-wide">
          Waiting for operator console…
        </p>
      </div>
    );
  }

  if (state.black) {
    return <div className="h-full bg-black output-black" />;
  }

  const ctx = state.displayPrefs.presentationContext ?? 1;
  const presentationTheme = state.presentationTheme;
  // Live text styling comes from the theme alone — Settings → Text only styles
  // reading text, so font, size, spacing, alignment and margins are read from
  // the theme here rather than from the synced display preferences.
  const fontSize = liveFontSize(presentationTheme);
  const prefs = liveDisplayPrefs(state.displayPrefs, presentationTheme);
  const hPadPct = liveSafeMargin(presentationTheme);
  const hPad = `${hPadPct}%`;
  const image = presentationTheme?.background_image;
  const dim = presentationTheme?.background_image_dim ?? 0;
  const backdrop: React.CSSProperties = image
    ? {
        backgroundColor: presentationTheme?.background_color || "#000000",
        backgroundImage: `linear-gradient(rgba(0,0,0,${dim}), rgba(0,0,0,${dim})), url("${image}")`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }
    : { background: presentationTheme?.background_gradient || presentationTheme?.background_color || "#000000" };
  const effectiveBgHex = resolveThemeBackgroundHex(presentationTheme);
  const effectiveTextColor = contrastingTextColor(effectiveBgHex, presentationTheme?.text_color ?? "#ffffff");
  const effectiveRefColor = contrastingTextColor(effectiveBgHex, presentationTheme?.reference_color ?? "#b8c4d8");
  const lightBg = isLightBackground(effectiveBgHex);
  const themeStyle: React.CSSProperties = {
    ...backdrop,
    "--presentation-text": effectiveTextColor,
    "--presentation-reference": effectiveRefColor,
    "--presentation-shadow": presentationTheme?.text_shadow && !lightBg ? "0 2px 12px rgba(0,0,0,.75)" : "none",
    "--presentation-transition-duration": `${presentationTheme?.transition_duration ?? 0}ms`,
  } as React.CSSProperties;

  // Scroll layout (ctx=4) must NOT remount on verse change — that resets the
  // scroll position to the top before scrollIntoView can run. Only remount
  // when book/chapter/module change (where a full re-render is correct).
  // Ctx 1-3 do include verse in the key so CSS transition animations fire.
  const layoutKey = ctx === 4
    ? `${state.book}-${state.chapter}-${state.primaryModule}`
    : `${state.book}-${state.chapter}-${state.verse}-${state.primaryModule}`;

  return (
    <PresentationThemeContext.Provider value={presentationTheme}>
      <div className="presentation-output output-backdrop relative isolate h-full flex flex-col overflow-hidden select-none" style={themeStyle}>
        <ThemeBackdrop video={presentationTheme?.background_video} dim={dim} />
        <div key={layoutKey} className={`flex-1 overflow-hidden presentation-transition presentation-transition-${presentationTheme?.transition_type ?? "none"}`}>
          {ctx === 4 ? (
            <ScrollLayout
              state={state}
              chapter={chapter}
              parallelChapter={parallelChapter}
              fontSize={fontSize}
              prefs={prefs}
              hPad={hPad}
              hPadPct={hPadPct}
            />
          ) : (
            <ContextLayout
              ctx={ctx}
              state={state}
              chapter={chapter}
              parallelChapter={parallelChapter}
              fontSize={fontSize}
              prefs={prefs}
              hPad={hPad}
              hPadPct={hPadPct}
            />
          )}
        </div>
        {state.strongsDoc && (
          <StrongsLive
            doc={state.strongsDoc}
            page={state.strongsPage ?? 0}
            stage={stage}
            textStyle={{ color: effectiveTextColor, textShadow: presentationTheme?.text_shadow && !lightBg ? "0 2px 12px rgba(0,0,0,.75)" : undefined }}
            accent={effectiveRefColor}
          />
        )}
      </div>
    </PresentationThemeContext.Provider>
  );
}

// ── Context layout (1, 2, or 3 verses) ───────────────────────────────────────

function ContextLayout({ ctx, state, chapter, parallelChapter, fontSize, prefs, hPad, hPadPct }: {
  ctx: 1 | 2 | 3;
  state: PresentState;
  chapter: ChapterText;
  parallelChapter: ChapterText | null;
  fontSize: number;
  prefs: DisplayPrefs;
  hPad: string;
  hPadPct: number;
}) {
  const presentationTheme = useContext(PresentationThemeContext);
  const stage = useStage();
  const idx = chapter.verses.findIndex((v) => v.verse === state.verse);
  const prev = ctx === 3 && idx > 0 ? chapter.verses[idx - 1] : null;
  const active = chapter.verses[idx] ?? null;
  const next = ctx >= 2 && idx < chapter.verses.length - 1 ? chapter.verses[idx + 1] : null;

  function verseText(v: typeof active) {
    return v?.spans.map((s) => s.text).join("") ?? "";
  }
  function parallelText(v: typeof active) {
    if (!v || !parallelChapter) return "";
    return parallelChapter.verses.find((pv) => pv.verse === v.verse)?.spans.map((s) => s.text).join("") ?? "";
  }

  const rawActiveText = verseText(active);
  const parallelOn = state.parallelMode && !!parallelChapter;
  // Measure whether the verse fits by actually rendering it in a hidden element
  // sized to match this context's real presentation box — no hardcoded ratios.
  const activeParts = useMemo(() => {
    if (!state.displayPrefs.splitLongVerses) return [rawActiveText];
    // The console already split this verse against this window's real size: show its parts verbatim.
    const sent = state.verseParts;
    if (sent && sent.length > 0 && sent.join(" ").replace(/\s+/g, " ") === rawActiveText.trim().replace(/\s+/g, " ")) return sent;
    const style = measureStyle(prefs, fontSize, presentationTheme);
    if (parallelOn) {
      // Two columns: half the safe width each, less the gap (grid-gap 16 / 12 rem units below).
      const gap = ctx === 1 ? 64 : 48;
      const w = (stage.w * (100 - 2 * hPadPct) / 100 - gap) / 2;
      const h = ctx === 1 ? stage.h - 80 : stage.h * (ctx === 3 ? 0.5 : 0.6);
      return measureVersePartsDOM(rawActiveText.trim(), w, h, style);
    }
    if (ctx === 1 && presentationTheme) {
      // Freeform layout: box is absolutely positioned at the theme percentages.
      const w = (presentationTheme.verse_box_width / 100) * stage.w * (presentationTheme.verse_box_fill ? 0.976 : 1);
      const rawH = (presentationTheme.verse_box_height / 100) * stage.h;
      const h = rawH - relativeReferenceReservedHeight(presentationTheme, rawH);
      return measureVersePartsDOM(rawActiveText.trim(), w, h, style);
    }
    // ctx 1 no-theme, ctx 2, ctx 3 — centred column or stacked rows.
    // Active row takes 60vh (ctx 2) or 50vh (ctx 3); no-theme ctx 1 = full height.
    const activeVh = ctx === 3 ? 50 : ctx === 2 ? 60 : 100;
    const w = stage.w * (100 - 2 * hPadPct) / 100;
    const h = stage.h * activeVh / 100;
    return measureVersePartsDOM(rawActiveText.trim(), w, h, style);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawActiveText, state.verseParts, ctx, presentationTheme, fontSize, prefs.lineSpacing, prefs.fontFamily, prefs.textAlign, hPadPct, state.displayPrefs.splitLongVerses, stage.w, stage.h, parallelOn]);
  const isSplitVerse = activeParts.length > 1;
  const partIdx = state.versePart ?? 0;
  const activeDisplayText = isSplitVerse ? (activeParts[partIdx] ?? activeParts[0]) : rawActiveText;
  const suffix = isSplitVerse ? (PART_LABELS[partIdx] ?? String.fromCharCode(97 + partIdx)) : "";
  const ref = `${state.book} ${state.chapter}:${state.verse}${suffix}`;
  // Context verses (prev/next) render at 68% of the active size
  const contextStyle = makeTextStyle(prefs, Math.round(fontSize * 0.68), presentationTheme);
  const refSize = Math.max(12, Math.round(fontSize * 0.28));

  // Single verse — vertically centred, shrunk to fit if it's long
  if (ctx === 1) {
    if (!state.parallelMode && presentationTheme) {
      return <FreeformVerseLayout text={activeDisplayText} reference={ref} module={state.primaryModule} prefs={prefs} maxFontSize={fontSize} refSize={refSize} theme={presentationTheme} noShrink={isSplitVerse} />;
    }
    return (
      <div className="h-full flex items-center justify-center" style={{ paddingLeft: hPad, paddingRight: hPad }}>
        {state.parallelMode && parallelChapter ? (
          <div className="w-full h-full py-10 grid grid-cols-2 gap-16">
            <VerseColumn text={activeDisplayText} reference={ref} module={state.primaryModule} prefs={prefs} maxFontSize={fontSize} refSize={refSize} noShrink={isSplitVerse} />
            <VerseColumn text={parallelText(active)} reference={ref} module={state.parallelModule ?? ""} prefs={prefs} maxFontSize={fontSize} refSize={refSize} dim />
          </div>
        ) : (
          <div className="w-full h-full py-10 text-center">
            <VerseColumn text={activeDisplayText} reference={ref} module={state.primaryModule} prefs={prefs} maxFontSize={fontSize} refSize={refSize} centered widen noShrink={isSplitVerse} />
          </div>
        )}
      </div>
    );
  }

  // 2 or 3 verses — stacked, active highlighted
  const rows: Array<{ v: typeof active; label: string; role: "prev" | "active" | "next" }> = [];
  if (prev) rows.push({ v: prev, label: `${state.book} ${state.chapter}:${prev.verse}`, role: "prev" });
  if (active) rows.push({ v: active, label: ref, role: "active" });
  if (next) rows.push({ v: next, label: `${state.book} ${state.chapter}:${next.verse}`, role: "next" });

  // Keep state changes instantaneous: macOS can defer CSS animation frames for
  // an unfocused presentation WKWebView.

  // The active row gets a definite (vh, not %) height budget to shrink text
  // against — prev/next stay at their fixed context size since they're already
  // small and typically short.
  const activeRowHeight = `${stage.h * (ctx === 3 ? 0.5 : 0.6)}px`;

  return (
    <div className="h-full flex flex-col justify-center gap-0 py-10" style={{ paddingLeft: hPad, paddingRight: hPad }}>
      {rows.map(({ v, label, role }) => {
        const isActive = role === "active";
        const opacity = isActive ? "opacity-100" : role === "prev" ? "opacity-25" : "opacity-50";
        return (
          <div
            key={role}
            className={`${opacity} ${isActive ? "py-8 border-y border-white/10 box-border" : "py-5"}`}
            style={isActive ? { height: activeRowHeight } : undefined}
          >
            {state.parallelMode && parallelChapter ? (
              <div className="grid grid-cols-2 gap-12 h-full">
                <ContextVerseBlock text={isActive ? activeDisplayText : verseText(v)} label={label} module={state.primaryModule} prefs={prefs} maxFontSize={fontSize} contextStyle={contextStyle} refSize={refSize} active={isActive} noShrink={isActive && isSplitVerse} />
                <ContextVerseBlock text={parallelText(v)} label={label} module={state.parallelModule ?? ""} prefs={prefs} maxFontSize={fontSize} contextStyle={contextStyle} refSize={refSize} active={isActive} dim />
              </div>
            ) : (
              <ContextVerseBlock text={isActive ? activeDisplayText : verseText(v)} label={label} module={state.primaryModule} prefs={prefs} maxFontSize={fontSize} contextStyle={contextStyle} refSize={refSize} active={isActive} noShrink={isActive && isSplitVerse} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function ContextVerseBlock({ text, label, module, prefs, maxFontSize, contextStyle, refSize, active, dim, noShrink }: {
  text: string;
  label: string;
  module: string;
  prefs: DisplayPrefs;
  maxFontSize: number;
  contextStyle: TextStyle;
  refSize: number;
  active: boolean;
  dim?: boolean;
  noShrink?: boolean;
}) {
  const presentationTheme = useContext(PresentationThemeContext);
  if (!active) {
    return (
      <div className={`flex flex-col gap-3 ${dim ? "opacity-60" : ""}`}>
        <p className="text-white" style={contextStyle}>{text}</p>
      </div>
    );
  }

  if (presentationTheme?.reference_follow_verse) {
    return (
      <div className={`flex flex-col h-full ${dim ? "opacity-60" : ""}`}>
        <ShrinkingVerseText
          text={text}
          maxFontSize={maxFontSize}
          prefs={prefs}
          noShrink={noShrink}
          attachedReference={{
            label,
            module,
            ratio: presentationTheme.reference_verse_ratio,
            top: referenceIsTop(presentationTheme),
            position: presentationTheme.reference_position,
          }}
        />
      </div>
    );
  }

  return (
    <div className={`flex flex-col gap-3 h-full ${dim ? "opacity-60" : ""}`}>
      {referenceIsTop(presentationTheme) && <ReferenceLabel label={label} module={module} fontSize={refSize} />}
      <ShrinkingVerseText text={text} maxFontSize={maxFontSize} prefs={prefs} noShrink={noShrink} />
      {!referenceIsTop(presentationTheme) && <ReferenceLabel label={label} module={module} fontSize={refSize} />}
    </div>
  );
}

// Shrinks its text to fit the vertical space its (definite-height) parent
// gives it — used for the active verse in every context mode, since that's
// always rendered at the large, operator-configured font size and is the one
// that can overflow on a long verse.
// Single verse gets to grow up to full width before its font shrinks — a short
// verse still reads as an intentional, narrower centered block.
const SINGLE_VERSE_WIDTH_RANGE = { min: 55, max: 100 };

interface AttachedReferenceSpec {
  label: string;
  module: string;
  ratio: number;
  top: boolean;
  position: string;
}

function ShrinkingVerseText({ text, maxFontSize, prefs, centered, widen, maxHeightVh, noShrink, attachedReference }: {
  text: string;
  maxFontSize: number;
  prefs: DisplayPrefs;
  centered?: boolean;
  widen?: boolean;
  /**
   * ScrollLayout's active verse (ctx=4) needs a different sizing strategy
   * than ctx 1-3: those give this a definite h-full parent to always fill,
   * but here the block sits inline in a scrolling list of other (dimmed)
   * verses — forcing it to always occupy a fixed height would push those
   * away even when the verse already fits fine. `max-height` + overflow
   * only clamps (and only then triggers the shrink loop) when the verse is
   * actually taller than the budget, e.g. Esther 9:8's ten-name list.
   */
  maxHeightVh?: number;
  /** When true the font stays locked at maxFontSize — used when split mode is
   *  on so each part renders at the user's configured size, not a shrunk one. */
  noShrink?: boolean;
  /** When set, renders the reference label inside the same vertical stack and
   *  updates its size & gap in lockstep with the shrunk verse font size. */
  attachedReference?: AttachedReferenceSpec;
}) {
  const presentationTheme = useContext(PresentationThemeContext);
  const stage = useStage();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const refRowRef = useRef<HTMLDivElement | null>(null);
  const refLabelRef = useRef<HTMLSpanElement | null>(null);
  const refBadgeRef = useRef<HTMLSpanElement | null>(null);

  // The text is drawn at maxFontSize x font_scale, so the fit loop has to work in those same pixels.
  const scale = presentationTheme?.font_scale ?? 1;
  const maxPx = maxFontSize * scale;
  // When split mode is ON (`noShrink`), keep parts near the configured font size with a generous
  // safety floor. When split mode is OFF (`!noShrink`), keep shrinking as far as needed so even
  // the longest verses (e.g. Esther 8:9) fit inside the placeholder without clipping.
  const minSize = noShrink
    ? Math.max(14, maxPx * 0.6)
    : UNSPLIT_MIN_FONT_PX;

  const measureKey = attachedReference
    ? `${attachedReference.label}|${attachedReference.module}|${attachedReference.ratio}|${attachedReference.top}|${attachedReference.position}`
    : "";

  const { containerRef, textRef, fontSize, widthPct } = useShrinkToFit({
    text,
    maxSize: maxPx,
    minSize,
    widthRange: widen ? SINGLE_VERSE_WIDTH_RANGE : undefined,
    measureKey,
    onMeasureSize: attachedReference
      ? (versePx) => {
          const refPx = relativeReferenceFontSize(versePx, attachedReference.ratio);
          const badgePx = referenceModuleFontSize(refPx, true);
          const gapPx = relativeReferenceGap(versePx);
          if (contentRef.current) contentRef.current.style.gap = `${gapPx}px`;
          if (refRowRef.current) refRowRef.current.style.fontSize = `${refPx}px`;
          if (refLabelRef.current) refLabelRef.current.style.fontSize = `${refPx}px`;
          if (refBadgeRef.current) refBadgeRef.current.style.fontSize = `${badgePx}px`;
        }
      : undefined,
  });
  const style = { ...makeTextStyle(prefs, maxFontSize, presentationTheme), fontSize: `${fontSize}px` };
  const containerStyle: React.CSSProperties = {
    ...(widen ? { width: `${widthPct}%` } : undefined),
    ...(maxHeightVh ? { maxHeight: `${(stage.h * maxHeightVh) / 100}px` } : undefined),
  };

  if (attachedReference) {
    const refPx = relativeReferenceFontSize(fontSize, attachedReference.ratio);
    const gapPx = relativeReferenceGap(fontSize);
    const labelEl = (
      <ReferenceLabel
        label={attachedReference.label}
        module={attachedReference.module}
        fontSize={refPx}
        followVerse
        rowRef={refRowRef}
        labelRef={refLabelRef}
        badgeRef={refBadgeRef}
      />
    );
    return (
      <div
        ref={containerRef}
        className={maxHeightVh
          ? "flex-1 min-w-0 flex flex-col overflow-hidden"
          : "flex-1 min-h-0 flex flex-col overflow-hidden"}
        style={containerStyle}
      >
        <div ref={contentRef} className="my-auto shrink-0 flex flex-col w-full" style={{ gap: `${gapPx}px` }}>
          {attachedReference.top && labelEl}
          <p ref={textRef} className={`text-white ${centered ? "text-center" : ""}`} style={style}>{text}</p>
          {!attachedReference.top && labelEl}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={maxHeightVh
        ? "flex-1 min-w-0 flex flex-col justify-center overflow-hidden"
        : "flex-1 min-h-0 flex flex-col justify-center overflow-hidden"}
      style={containerStyle}
    >
      <p ref={textRef} className={`text-white ${centered ? "text-center" : ""}`} style={style}>{text}</p>
    </div>
  );
}

// Freeform boxes are intentionally used for the single-verse layout, where an
// operator expects a slide-like canvas. Context and chapter modes stay in their
// structured reading layouts so adjacent verses retain their visual hierarchy.
function FreeformVerseLayout({ text, reference, module, prefs, maxFontSize, refSize, theme, noShrink }: {
  text: string;
  reference: string;
  module: string;
  prefs: DisplayPrefs;
  maxFontSize: number;
  refSize: number;
  theme: PresentationTheme;
  noShrink?: boolean;
}) {
  const verseBox: React.CSSProperties = {
    left: `${theme.verse_box_x}%`, top: `${theme.verse_box_y}%`,
    width: `${theme.verse_box_width}%`, height: `${theme.verse_box_height}%`,
  };
  const referenceBox: React.CSSProperties = {
    left: `${theme.reference_box_x}%`, top: `${theme.reference_box_y}%`,
    width: `${theme.reference_box_width}%`, height: `${theme.reference_box_height}%`,
  };
  const followVerse = theme.reference_follow_verse;
  return (
    <div className="relative h-full overflow-hidden">
      {/* flex-col so ShrinkingVerseText's flex-1 gets a definite height equal
          to the frame — items-center on a row-flex parent leaves height
          content-determined, so scrollHeight never exceeds clientHeight and
          the shrink loop never fires. */}
      <div className="absolute flex flex-col overflow-hidden" style={{ ...verseBox, background: theme.verse_box_fill || undefined, padding: theme.verse_box_fill ? "0 1.2%" : undefined }}>
        <ShrinkingVerseText
          text={text}
          maxFontSize={maxFontSize}
          prefs={prefs}
          centered={theme.text_align === "center"}
          widen={false}
          noShrink={noShrink}
          attachedReference={followVerse
            ? {
                label: reference,
                module,
                ratio: theme.reference_verse_ratio,
                top: referenceIsTop(theme),
                position: theme.reference_position,
              }
            : undefined}
        />
      </div>
      {!followVerse && (
        <div className={`absolute flex items-center ${referenceAlignment(theme)}`} style={referenceBox}>
          <ReferenceLabel label={reference} module={module} fontSize={refSize} />
        </div>
      )}
    </div>
  );
}

// ── Scroll layout (full chapter, active verse highlighted) ───────────────────

function ScrollLayout({ state, chapter, parallelChapter, fontSize, prefs, hPad, hPadPct }: {
  state: PresentState;
  chapter: ChapterText;
  parallelChapter: ChapterText | null;
  fontSize: number;
  prefs: DisplayPrefs;
  hPad: string;
  hPadPct: number;
}) {
  const presentationTheme = useContext(PresentationThemeContext);
  const stage = useStage();
  const activeRef = useRef<HTMLDivElement | null>(null);
  // Small fixed deduction for the verse-number gutter column so the split
  // capacity box isn't overestimated relative to the text's real width.
  const SCROLL_GUTTER_PCT = 6;
  // Reusable style for DOM measurement; gutter deducted from width.
  const scrollMeasureStyle = measureStyle(prefs, fontSize, presentationTheme);
  const scrollBoxW = stage.w * (100 - 2 * hPadPct - SCROLL_GUTTER_PCT) / 100;
  const scrollBoxH = stage.h * 0.75; // matches ACTIVE_VERSE_MAX_HEIGHT_VH

  useEffect(() => {
    activeRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [state.book, state.chapter, state.verse, state.versePart, chapter]);

  const ref = `${state.book} ${state.chapter}`;
  const textStyle = makeTextStyle(prefs, fontSize, presentationTheme);
  const followVerse = presentationTheme?.reference_follow_verse ?? false;
  const verseNumSize = followVerse && presentationTheme
    ? relativeReferenceFontSize(fontSize * (presentationTheme.font_scale ?? 1), presentationTheme.reference_verse_ratio)
    : Math.max(10, Math.round(fontSize * 0.28));

  return (
    <div className="h-full overflow-y-auto" style={{ paddingTop: presentationTheme?.scroll_v_padding ?? 32, paddingBottom: presentationTheme?.scroll_v_padding ?? 32, paddingLeft: hPad, paddingRight: hPad }}>
      <p
        className="font-metadata-mono text-white/40 mb-8 tracking-widest uppercase"
        style={referenceStyle(presentationTheme, verseNumSize, followVerse)}
      >
        {ref} · {state.primaryModule}
        {state.parallelMode && state.parallelModule && (
          <span className="ml-3 text-white/25">/ {state.parallelModule}</span>
        )}
      </p>

      <div className="space-y-6">
        {chapter.verses.map((v) => {
          const isActive = v.verse === state.verse;
          const rawText = v.spans.map((s) => s.text).join("");
          const parallelRawText = parallelChapter?.verses
            .find((pv) => pv.verse === v.verse)
            ?.spans.map((s) => s.text).join("") ?? "";

          // When split mode is on and this is a split active verse, render each
          // part as its own block so the scroll target is just the active part.
          if (isActive && state.displayPrefs.splitLongVerses) {
            const parts = measureVersePartsDOM(rawText.trim(), scrollBoxW, scrollBoxH, scrollMeasureStyle);
            if (parts.length > 1) {
              const activePartIdx = state.versePart ?? 0;
              return (
                <div key={v.verse} className="space-y-6">
                  {parts.map((part, pi) => {
                    const isActivePart = pi === activePartIdx;
                    const label = PART_LABELS[pi] ?? String.fromCharCode(97 + pi);
                    return (
                      <div
                        key={pi}
                        ref={isActivePart ? activeRef : null}
                        className={isActivePart ? "opacity-100" : "opacity-30"}
                      >
                        {state.parallelMode && parallelChapter ? (
                          <div className="grid grid-cols-2 gap-12">
                            <ScrollVerseBlock verseLabel={`${v.verse}${label}`} text={part} active={isActivePart} textStyle={textStyle} verseNumSize={verseNumSize} fontSize={fontSize} prefs={prefs} />
                            <ScrollVerseBlock verseLabel={`${v.verse}${label}`} text={parallelRawText} active={isActivePart} textStyle={textStyle} verseNumSize={verseNumSize} fontSize={fontSize} prefs={prefs} dim />
                          </div>
                        ) : (
                          <ScrollVerseBlock verseLabel={`${v.verse}${label}`} text={part} active={isActivePart} textStyle={textStyle} verseNumSize={verseNumSize} fontSize={fontSize} prefs={prefs} />
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            }
          }

          return (
            <div
              key={v.verse}
              ref={isActive ? activeRef : null}
              className={isActive ? "opacity-100" : "opacity-30"}
            >
              {state.parallelMode && parallelChapter ? (
                <div className="grid grid-cols-2 gap-12">
                  <ScrollVerseBlock verseLabel={String(v.verse)} text={rawText} active={isActive} textStyle={textStyle} verseNumSize={verseNumSize} fontSize={fontSize} prefs={prefs} />
                  <ScrollVerseBlock verseLabel={String(v.verse)} text={parallelRawText} active={isActive} textStyle={textStyle} verseNumSize={verseNumSize} fontSize={fontSize} prefs={prefs} dim />
                </div>
              ) : (
                <ScrollVerseBlock verseLabel={String(v.verse)} text={rawText} active={isActive} textStyle={textStyle} verseNumSize={verseNumSize} fontSize={fontSize} prefs={prefs} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Full-chapter scroll mode still scrolls verse-to-verse as normal, but the
// active verse itself shouldn't require *additional* scrolling within the
// presentation screen to read in full — a long verse (e.g. Esther 9:8's
// ten-name list) can be taller than the viewport even after being centered.
const ACTIVE_VERSE_MAX_HEIGHT_VH = 75;

function ScrollVerseBlock({ verseLabel, text, active, textStyle, verseNumSize, dim, fontSize, prefs }: {
  verseLabel: string;
  text: string;
  active: boolean;
  textStyle: TextStyle;
  verseNumSize: number;
  dim?: boolean;
  fontSize: number;
  prefs: DisplayPrefs;
}) {
  const presentationTheme = useContext(PresentationThemeContext);
  return (
    // items-start matters here, not just cosmetics: without it, the active
    // verse's shrink-to-fit container (a flex row sibling with only
    // max-height, no explicit height) gets pulled into this row's default
    // stretch behavior, and its clientHeight reads as 0 mid-measurement —
    // found via direct browser testing of this exact layout.
    <div className={`flex items-start gap-4 ${dim ? "opacity-60" : ""}`}>
      <span
        className={`font-metadata-mono shrink-0 mt-1 ${active ? "text-white/60" : "text-white/20"}`}
        style={referenceStyle(presentationTheme, verseNumSize, presentationTheme?.reference_follow_verse ?? false)}
      >
        {verseLabel}
      </span>
      {active ? (
        <ShrinkingVerseText text={text} maxFontSize={fontSize} prefs={prefs} maxHeightVh={ACTIVE_VERSE_MAX_HEIGHT_VH} />
      ) : (
        <p className="text-white" style={textStyle}>{text}</p>
      )}
    </div>
  );
}

function VerseColumn({ text, reference, module, prefs, maxFontSize, refSize, dim, centered, widen, noShrink }: {
  text: string;
  reference: string;
  module: string;
  prefs: DisplayPrefs;
  maxFontSize: number;
  refSize: number;
  dim?: boolean;
  centered?: boolean;
  widen?: boolean;
  noShrink?: boolean;
}) {
  const presentationTheme = useContext(PresentationThemeContext);
  if (presentationTheme?.reference_follow_verse) {
    return (
      <div className={`flex flex-col h-full ${centered ? "items-center" : ""} ${dim ? "opacity-60" : ""}`}>
        <ShrinkingVerseText
          text={text}
          maxFontSize={maxFontSize}
          prefs={prefs}
          centered={centered}
          widen={widen}
          noShrink={noShrink}
          attachedReference={{
            label: reference,
            module,
            ratio: presentationTheme.reference_verse_ratio,
            top: referenceIsTop(presentationTheme),
            position: presentationTheme.reference_position,
          }}
        />
      </div>
    );
  }
  return (
    <div className={`flex flex-col gap-6 h-full ${centered ? "items-center" : ""} ${dim ? "opacity-60" : ""}`}>
      {referenceIsTop(presentationTheme) && <ReferenceLabel label={reference} module={module} fontSize={refSize} />}
      <ShrinkingVerseText text={text} maxFontSize={maxFontSize} prefs={prefs} centered={centered} widen={widen} noShrink={noShrink} />
      {!referenceIsTop(presentationTheme) && <ReferenceLabel label={reference} module={module} fontSize={refSize} />}
    </div>
  );
}
