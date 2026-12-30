import { useEffect, useMemo, useRef, useState } from "react";
import type { PresentationThemeInput } from "../../lib/tauri";
import {
  FRAME_H,
  FRAME_W,
  contrastingMutedColor,
  contrastingTextColor,
  fontFamilyCss,
  isLightBackground,
  resolveThemeBackgroundHex,
} from "../../lib/themeDraft";
import LyricText from "../../features/songs/LyricText";
import { liveSlidePayload } from "../../features/songs/useSongOutput";
import { useSongsLive } from "../../features/songs/liveStore";
import Dropdown from "../Dropdown";
import ThemeBackdrop from "../ThemeBackdrop";
import GridMenu from "./GridMenu";
import { activeLines, loadGridSettings, saveGridSettings, snapMove, snapResize, type GridSettings } from "./grids";
import { CanvasBox, GridOverlay, ToolButton } from "./ThemeCanvas";
import { ColorField, FieldLabel, InspectorSection, NumberField, RangeRow, Segmented, ToggleRow } from "./fields";
import { BackgroundSection, WEIGHTS } from "./ThemeInspector";
import { previewBackground } from "./themePreviewStyle";

const MIN_ZOOM = 40;
const MAX_ZOOM = 200;

const SAMPLE_SLIDE = {
  text: "Amazing grace, how sweet the sound\nThat saved a wretch like me\nI once was lost, but now am found\nWas blind, but now I see",
  copyright: "Public Domain · John Newton (1779)",
};

type BoxRect = { x: number; y: number; width: number; height: number };

const px = (pct: number, frame: number) => Math.round((pct / 100) * frame);
const pct = (value: number, frame: number) => Math.round((value / frame) * 10000) / 100;

function readLyricsBox(draft: PresentationThemeInput): BoxRect {
  return {
    x: draft.verse_box_x,
    y: draft.verse_box_y,
    width: draft.verse_box_width,
    height: draft.verse_box_height,
  };
}

function withLyricsBox(draft: PresentationThemeInput, box: BoxRect): PresentationThemeInput {
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    ...draft,
    verse_box_x: round(box.x),
    verse_box_y: round(box.y),
    verse_box_width: round(box.width),
    verse_box_height: round(box.height),
  };
}

export function SongThemeCanvas({
  draft,
  onChange,
  lockAspect,
  showCopyright,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onLyricSize,
}: {
  draft: PresentationThemeInput;
  onChange: (next: PresentationThemeInput) => void;
  lockAspect: boolean;
  showCopyright: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Reports the size the lyrics are really drawn at, in px on a 1920×1080 screen. */
  onLyricSize: (px: number) => void;
}) {
  // Design against the lyrics on air, so what fits here is what fits on the output.
  const slide = liveSlidePayload(useSongsLive((s) => s.live)) ?? SAMPLE_SLIDE;
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(100);
  const [stage, setStage] = useState({ w: 960, h: 540 });
  const [grid, setGrid] = useState<GridSettings>(loadGridSettings);
  const [gridMenuOpen, setGridMenuOpen] = useState(false);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const lines = useMemo(() => activeLines(grid.enabled, draft.safe_margin), [grid.enabled, draft.safe_margin]);

  useEffect(() => saveGridSettings(grid), [grid]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStage({ w: Math.round(rect.width), h: Math.round(rect.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [zoom]);

  function beginDrag(event: React.PointerEvent, resize: boolean) {
    event.preventDefault();
    event.stopPropagation();
    canvasRef.current?.focus({ preventScroll: true });
    const bounds = canvasRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const start = readLyricsBox(draft);
    const minWidth = 20;
    const minHeight = 16;
    const aspect = (start.width * FRAME_W) / (start.height * FRAME_H);
    const origin = { x: event.clientX, y: event.clientY };

    const move = (pointer: PointerEvent) => {
      const dx = ((pointer.clientX - origin.x) / bounds.width) * 100;
      const dy = ((pointer.clientY - origin.y) / bounds.height) * 100;
      const snapping = grid.snap && !pointer.altKey;
      let { x, y, width, height } = start;
      let guideX: number | null = null;
      let guideY: number | null = null;
      if (resize) {
        width = Math.max(minWidth, Math.min(100 - start.x, start.width + dx));
        height = Math.max(minHeight, Math.min(100 - start.y, start.height + dy));
        if (snapping) {
          const w = snapResize(start.x, width, lines.x);
          width = Math.max(minWidth, Math.min(100 - start.x, w.size));
          guideX = w.line;
          if (!lockAspect) {
            const h = snapResize(start.y, height, lines.y);
            height = Math.max(minHeight, Math.min(100 - start.y, h.size));
            guideY = h.line;
          }
        }
        if (lockAspect) {
          const byWidth = (width * FRAME_W) / aspect / FRAME_H;
          if (byWidth <= 100 - start.y && byWidth >= minHeight) height = byWidth;
          else width = (height * FRAME_H * aspect) / FRAME_W;
        }
      } else {
        x = start.x + dx;
        y = start.y + dy;
        if (snapping) {
          const sx = snapMove(x, width, lines.x);
          const sy = snapMove(y, height, lines.y);
          x = sx.start;
          y = sy.start;
          guideX = sx.line;
          guideY = sy.line;
        }
        x = Math.max(0, Math.min(100 - width, x));
        y = Math.max(0, Math.min(100 - height, y));
      }
      setGuides({ x: guideX, y: guideY });
      onChange(withLyricsBox(draft, { x, y, width, height }));
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      setGuides({ x: null, y: null });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const dir = arrows[e.key];
    if (!dir) return;
    e.preventDefault();
    const step = e.shiftKey ? 2 : 0.5;
    const box = readLyricsBox(draft);
    onChange(
      withLyricsBox(draft, {
        ...box,
        x: Math.max(0, Math.min(100 - box.width, box.x + dir[0] * step)),
        y: Math.max(0, Math.min(100 - box.height, box.y + dir[1] * step)),
      }),
    );
  }

  const effectiveBgHex = resolveThemeBackgroundHex(draft);
  const textColor = contrastingTextColor(effectiveBgHex, draft.text_color ?? "#ffffff");
  const mutedColor = contrastingMutedColor(effectiveBgHex);
  const lightBg = isLightBackground(effectiveBgHex);
  const lineHeight = 1 + draft.line_spacing;
  const letterSpacing = draft.letter_spacing * 0.1;

  return (
    <section
      className="panel rounded-3xl relative min-h-0 overflow-hidden flex flex-col"
      style={{ backgroundImage: "radial-gradient(rgb(var(--col-on-surface) / 0.13) 1px, transparent 1px)", backgroundSize: "18px 18px" }}
    >
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10 glass rounded-2xl px-2 py-1.5 flex items-center gap-1">
        <ToolButton icon="undo" title="Undo" disabled={!canUndo} onClick={onUndo} />
        <ToolButton icon="redo" title="Redo" disabled={!canRedo} onClick={onRedo} />
        <span className="w-px h-5 bg-outline-variant mx-1" />
        <div className="relative" data-grid-menu-trigger>
          <ToolButton
            icon={grid.snap ? "grid_goldenratio" : "grid_4x4"}
            title={grid.snap ? "Grids — snapping on" : "Grids and snapping"}
            active={grid.enabled.length > 0 || grid.snap || gridMenuOpen}
            onClick={() => setGridMenuOpen((v) => !v)}
          />
          {gridMenuOpen && <GridMenu settings={grid} onChange={setGrid} onClose={() => setGridMenuOpen(false)} />}
        </div>
        <span className="w-px h-5 bg-outline-variant mx-1" />
        <span className="px-2 font-body-ui text-[12px] font-medium text-on-surface-variant flex items-center gap-1.5">
          <span className="material-symbols-outlined text-[16px] text-primary">music_note</span>
          Lyrics box
        </span>
      </div>

      <div
        className="flex-1 min-h-0 overflow-auto flex px-10 pt-20 pb-24"
        onPointerDown={() => canvasRef.current?.focus()}
      >
        <div
          ref={canvasRef}
          tabIndex={0}
          onKeyDown={onKeyDown}
          aria-label="Songs theme canvas. Arrow keys move the lyrics box."
          className="m-auto aspect-video relative isolate overflow-hidden rounded-lg shadow-2xl outline-none focus-visible:ring-2 focus-visible:ring-primary/60 shrink-0"
          style={{ width: `${zoom}%`, ...previewBackground(draft) }}
        >
          <ThemeBackdrop video={draft.background_video} dim={draft.background_image_dim} />
          <GridOverlay enabled={grid.enabled} safeMargin={draft.safe_margin} guides={guides} />

          <CanvasBox
            label="Lyrics"
            selected
            style={{
              left: `${draft.verse_box_x}%`,
              top: `${draft.verse_box_y}%`,
              width: `${draft.verse_box_width}%`,
              height: `${draft.verse_box_height}%`,
              ...(draft.verse_box_fill ? { background: draft.verse_box_fill } : {}),
              // Same insets as the output, so lyrics wrap at the same place.
              padding: draft.verse_box_fill ? "0 1.2%" : 0,
            }}
            onPointerDown={(e) => beginDrag(e, false)}
            onResizePointerDown={(e) => beginDrag(e, true)}
          >
            <div className="h-full w-full flex items-center overflow-hidden">
              <LyricText
                text={slide.text}
                theme={draft}
                stageH={stage.h}
                onSize={(size) => onLyricSize((size * FRAME_H) / stage.h)}
                style={{
                  lineHeight,
                  letterSpacing: letterSpacing ? `${letterSpacing.toFixed(3)}em` : undefined,
                  textAlign: (draft.text_align as React.CSSProperties["textAlign"]) ?? "center",
                  color: textColor,
                  fontFamily: fontFamilyCss(draft.font_family),
                  fontWeight: draft.text_font_weight,
                  textShadow: draft.text_shadow && !lightBg ? "0 2px 12px rgba(0,0,0,.75)" : undefined,
                }}
              />
            </div>
          </CanvasBox>

          {showCopyright && slide.copyright && (
            <p
              className="absolute bottom-0 inset-x-0 m-0 truncate text-center pointer-events-none"
              style={{ fontSize: Math.max(10, stage.h * 0.022), padding: `${stage.h * 0.012}px ${stage.w * 0.03}px`, color: mutedColor }}
            >
              {slide.copyright}
            </p>
          )}
        </div>
      </div>

      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 glass rounded-2xl px-3 py-1.5 flex items-center gap-2">
        <ToolButton icon="zoom_out" title="Zoom out" onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 10))} />
        <input
          type="range"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={5}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          aria-label="Zoom"
          className="w-36 accent-primary"
        />
        <ToolButton icon="zoom_in" title="Zoom in" onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + 10))} />
        <button onClick={() => setZoom(100)} title="Fit to width" className="w-11 text-center font-metadata-mono text-[11px] text-on-surface-variant hover:text-on-surface">
          {zoom}%
        </button>
      </div>
    </section>
  );
}

export function SongThemeInspector({
  draft,
  onChange,
  sameAsScripture,
  lockAspect,
  onLockAspect,
  showCopyright,
  onShowCopyright,
  lyricSize,
}: {
  draft: PresentationThemeInput;
  onChange: (patch: Partial<PresentationThemeInput>) => void;
  sameAsScripture: boolean;
  lockAspect: boolean;
  onLockAspect: (locked: boolean) => void;
  showCopyright: boolean;
  onShowCopyright: (show: boolean) => void;
  /** The size the canvas is drawing the lyrics at, or null before it has measured. */
  lyricSize: number | null;
}) {
  const setSize = draft.font_size * (draft.font_scale ?? 1);
  const limitedTo = draft.auto_layout && lyricSize !== null && lyricSize < setSize - 2 ? Math.round(lyricSize) : null;
  const box = readLyricsBox(draft);
  const setBox = (next: Partial<BoxRect>) => {
    const merged = { ...box, ...next };
    const moving = next.x !== undefined || next.y !== undefined;
    const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
    const result = moving
      ? { x: clamp(merged.x, 0, 100 - box.width), y: clamp(merged.y, 0, 100 - box.height), width: box.width, height: box.height }
      : { x: box.x, y: box.y, width: clamp(merged.width, 1, 100 - box.x), height: clamp(merged.height, 1, 100 - box.y) };
    onChange({
      verse_box_x: result.x,
      verse_box_y: result.y,
      verse_box_width: result.width,
      verse_box_height: result.height,
    });
  };

  const setWidth = (widthPx: number) => {
    const width = pct(widthPx, FRAME_W);
    if (!lockAspect) return setBox({ width });
    const aspect = (box.width * FRAME_W) / (box.height * FRAME_H);
    setBox({ width, height: (width * FRAME_W) / aspect / FRAME_H });
  };

  const setHeight = (heightPx: number) => {
    const height = pct(heightPx, FRAME_H);
    if (!lockAspect) return setBox({ height });
    const aspect = (box.width * FRAME_W) / (box.height * FRAME_H);
    setBox({ height, width: (height * FRAME_H * aspect) / FRAME_W });
  };

  return (
    <aside className="panel rounded-3xl flex flex-col min-h-0 overflow-hidden">
      <div className="px-5 py-4 border-b border-outline-variant shrink-0 space-y-1.5">
        <p className="font-body-ui text-[15px] font-semibold text-on-surface flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px] text-primary">music_note</span>
          Songs theme
        </p>
        {sameAsScripture && (
          <p className="font-body-ui text-[12px] leading-snug text-on-surface-variant">
            Shared with Scriptures. Saving updates both until you use a separate theme.
          </p>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <InspectorSection title="Layout">
          <div>
            <FieldLabel>Alignment</FieldLabel>
            <Segmented
              value={(draft.text_align === "left" || draft.text_align === "right" ? draft.text_align : "center") as "left" | "center" | "right"}
              onChange={(text_align) => onChange({ text_align })}
              options={[
                { value: "left", icon: "format_align_left", title: "Align left" },
                { value: "center", icon: "format_align_center", title: "Align centre" },
                { value: "right", icon: "format_align_right", title: "Align right" },
              ]}
            />
          </div>

          <div>
            <FieldLabel>Position</FieldLabel>
            <div className="grid grid-cols-2 gap-2">
              <NumberField prefix="X" value={px(box.x, FRAME_W)} min={0} max={FRAME_W} onChange={(v) => setBox({ x: pct(v, FRAME_W) })} />
              <NumberField prefix="Y" value={px(box.y, FRAME_H)} min={0} max={FRAME_H} onChange={(v) => setBox({ y: pct(v, FRAME_H) })} />
            </div>
          </div>

          <div>
            <FieldLabel>Dimension</FieldLabel>
            <div className="grid grid-cols-2 gap-2">
              <NumberField prefix="W" value={px(box.width, FRAME_W)} min={1} max={FRAME_W} onChange={setWidth} />
              <NumberField prefix="H" value={px(box.height, FRAME_H)} min={1} max={FRAME_H} onChange={setHeight} />
            </div>
            <p className="mt-1.5 font-body-ui text-[12px] text-on-surface-variant">Measured on a {FRAME_W}×{FRAME_H} screen.</p>
          </div>

          <ToggleRow label="Lock aspect ratio" checked={lockAspect} onChange={onLockAspect} />
        </InspectorSection>

        <InspectorSection title="Lyrics text">
          <div>
            <FieldLabel>Font</FieldLabel>
            <Dropdown
              value={draft.font_family}
              onChange={(font_family) => onChange({ font_family })}
              ariaLabel="Lyrics font"
              options={[
                { value: "system", label: "Default" },
                { value: "serif", label: "Serif" },
                { value: "times", label: "Times" },
                { value: "mono", label: "Mono" },
              ]}
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <FieldLabel>Weight</FieldLabel>
              <Dropdown
                value={draft.text_font_weight}
                onChange={(text_font_weight) => onChange({ text_font_weight })}
                ariaLabel="Lyrics weight"
                options={WEIGHTS}
              />
            </div>
            <div>
              <FieldLabel>Size</FieldLabel>
              <NumberField
                suffix="px"
                value={Math.round(draft.font_size)}
                min={12}
                max={300}
                step={2}
                onChange={(font_size) => onChange({ font_size })}
              />
            </div>
          </div>
          {limitedTo !== null && (
            <p className="font-body-ui text-[12px] leading-snug text-on-surface-variant" role="status">
              These lyrics fill the box at about {limitedTo} px, so auto-fit stops there. For larger text, make the
              lyrics box bigger, put fewer lines on each slide, or turn off auto-fit.
            </p>
          )}

          <div>
            <FieldLabel>Color</FieldLabel>
            <ColorField value={draft.text_color} onChange={(text_color) => onChange({ text_color })} />
          </div>

          <RangeRow
            label="Line height"
            value={draft.line_spacing}
            min={0}
            max={1}
            step={0.05}
            format={(v) => `×${(1 + v).toFixed(2)}`}
            onChange={(line_spacing) => onChange({ line_spacing })}
          />

          <RangeRow
            label="Letter spacing"
            value={draft.letter_spacing}
            min={0}
            max={1}
            step={0.05}
            format={(v) => `${(v * 0.1).toFixed(2)}em`}
            onChange={(letter_spacing) => onChange({ letter_spacing })}
          />

          <ToggleRow
            label="Auto-fit long lyrics"
            hint="Shrink text to stay inside the lyrics box."
            checked={draft.auto_layout}
            onChange={(auto_layout) => onChange({ auto_layout })}
          />

          {draft.auto_layout && (
            <RangeRow
              label="Smallest auto-fit size"
              hint={`Shrinks down to ${Math.max(12, Math.round(draft.font_size * (draft.font_scale ?? 1) * draft.min_font_scale))} px.`}
              value={draft.min_font_scale}
              min={0.5}
              max={1}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(min_font_scale) => onChange({ min_font_scale })}
            />
          )}
        </InspectorSection>

        <InspectorSection title="Effects">
          <ToggleRow
            label="Drop shadow"
            hint="Soft shadow behind the lyric lines on dark backgrounds."
            checked={draft.text_shadow}
            onChange={(text_shadow) => onChange({ text_shadow })}
          />
          <ToggleRow
            label="Filled bar"
            hint="A solid band behind the lyrics — useful for lower thirds."
            checked={!!draft.verse_box_fill}
            onChange={(on) => onChange({ verse_box_fill: on ? "rgba(11, 18, 32, 0.92)" : null })}
          />
          {draft.verse_box_fill && (
            <div>
              <FieldLabel>Bar colour (any CSS colour, e.g. rgba)</FieldLabel>
              <ColorField value={draft.verse_box_fill} onChange={(verse_box_fill) => onChange({ verse_box_fill })} />
            </div>
          )}
          <ToggleRow
            label="Show copyright line"
            hint="Shown in the song editor and this preview."
            checked={showCopyright}
            onChange={onShowCopyright}
          />
        </InspectorSection>

        <InspectorSection title="Theme">
          <div>
            <FieldLabel>Name</FieldLabel>
            <input
              value={draft.name}
              onChange={(e) => onChange({ name: e.target.value })}
              className="field-input"
              placeholder="Sunday worship"
            />
          </div>
        </InspectorSection>

        <BackgroundSection draft={draft} onChange={onChange} />

        <InspectorSection title="Spacing" defaultOpen={false}>
          <RangeRow
            label="Safe margin"
            value={draft.safe_margin}
            min={2}
            max={15}
            step={1}
            format={(v) => `${v}%`}
            onChange={(safe_margin) => onChange({ safe_margin })}
          />
        </InspectorSection>
      </div>
    </aside>
  );
}
