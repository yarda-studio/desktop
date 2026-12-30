import { invoke } from "@tauri-apps/api/core";
import type { DisplayPrefs } from "../store/app";
import type { PresentationTheme } from "./tauri";

/** The verse a Strong's lookup came from, shown above its definition with the word marked. */
export interface StrongsVersePayload {
  label: string;
  segments: { text: string; hit?: boolean }[];
}

/** A Strong's lookup, fully prepared by the operator: the output only draws it. */
export interface StrongsDocPayload {
  number: string;
  lemma: string;
  transliteration: string;
  partOfSpeech: string;
  etymology: { number: string; lemma: string } | null;
  /** The verse to keep on screen above the definition; null/absent shows the definition full screen. */
  verse?: StrongsVersePayload | null;
  /** The definition, one sanitized-HTML string per page (bold / italic / references kept). */
  pages: string[];
  /** The screen size the pages were cut for; a screen of another size scales the type to match. */
  stage?: { w: number; h: number };
  /** The type the pages were cut for, so the output wraps identically. */
  fontFamily: string;
  fontPx: number;
  lineHeight: number;
  letterSpacing: string;
}

export interface PresentState {
  book: string;
  chapter: number;
  verse: number;
  primaryModule: string;
  parallelModule: string | null;
  parallelMode: boolean;
  selectedStrongs: string | null;
  strongsGroup: string[] | null;
  strongsSource: string | null;
  /** Which page of the Strong's definition is on screen. Selection fields are null unless it is live. */
  strongsPage?: number;
  /** The Strong's lookup to show, with its verse or full screen. Null/absent unless it is live. */
  strongsDoc?: StrongsDocPayload | null;
  displayPrefs: DisplayPrefs;
  readingFontSize: number;
  presentationTheme: PresentationTheme | null;
  /** Cut to a plain black screen — verse content keeps its place underneath. */
  black?: boolean;
  /** A dedicated "something's wrong" screen, overriding black and live content alike. */
  emergency?: boolean;
  /** Hide the words but keep the background. */
  hideText?: boolean;
  /** Cover the content with the church logo; null when it is off. */
  logo?: { image: string | null } | null;
  /**
   * Which part of a split verse is currently displayed (0 = part a, 1 = part b, …).
   * Only meaningful when displayPrefs.splitLongVerses is true and the verse splits into
   * more than one part at the active font size.
   */
  versePart?: number;
  /**
   * The parts of the live verse, as the operator console split them against the
   * output window's real size. The output shows these exactly instead of splitting
   * again on its own, so the two screens can never disagree about where a verse cuts.
   */
  verseParts?: string[];
  /**
   * A song slide to show instead of scripture. When set, the output renders
   * this text (styled by the active theme) and ignores the verse fields.
   */
  slide?: SongSlidePayload;
  /** An announcement / free-form slide to show instead of scripture. Takes priority over `slide`. */
  slideDoc?: SlideDocPayload;
  /** What comes after the live content — shown on the stage display only. */
  next?: { label: string; text: string };
}

export interface SlideElementData {
  id: string;
  kind: "text" | "image";
  /** Position and size, as % of the slide. */
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  /** px on a 1080p frame. */
  font_size: number;
  color: string;
  align: "left" | "center" | "right";
  bold: boolean;
  /** Text only: shrink the text until it fits the box; `font_size` is then its largest size. Absent on slides from before this existed. */
  auto_fit?: boolean;
  /** A saved picture's file name in the media folder, or an image data URL (just added, or saved by an older version). */
  image: string | null;
}

export interface SlideDocPayload {
  title: string;
  /** "theme", "black" or "#rrggbb". */
  background: string;
  elements: SlideElementData[];
}

export interface SongSlidePayload {
  text: string;
  label: string;
  copyright?: string;
}

declare global {
  interface Window {
    __scripturaApplyPresentation?: (state: PresentState) => void;
    __scripturaApplyCountdown?: (state: unknown) => void;
    __scripturaTick?: (now: number) => void;
  }
}

let lastState: PresentState | null = null;

/** What was last sent to the output, so a screen without its own content can keep it up. */
export function lastPresentation(): PresentState | null {
  return lastState;
}

// Route through the Rust backend. The backend stores the latest state and pushes
// it into the presentation window via WebviewWindow::eval — see relay_presentation
// in src-tauri/src/commands/mod.rs for why (macOS throttles JS timers/events in
// unfocused WKWebViews, but an externally-driven eval() call is not throttled).
export function emitPresentation(state: PresentState): Promise<void> {
  lastState = state;
  return invoke<void>("relay_presentation", { payload: state });
}

// Installs a global hook that the Rust backend calls directly via eval() whenever
// state changes, plus an initial pull on mount to avoid missing the first update.
export function listenPresentation(cb: (state: PresentState) => void): () => void {
  window.__scripturaApplyPresentation = cb;

  invoke<PresentState | null>("get_presentation_state")
    .then((s) => { if (s) cb(s); })
    .catch(() => {});

  return () => {
    if (window.__scripturaApplyPresentation === cb) {
      delete window.__scripturaApplyPresentation;
    }
  };
}
