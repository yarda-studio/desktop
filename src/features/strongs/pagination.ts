import type { PresentationTheme, StrongsEntry } from "../../lib/tauri";
import type { DisplayPrefs } from "../../store/app";
import type { StrongsDocPayload, StrongsVersePayload } from "../../lib/presentation";
import { liveDisplayPrefs, liveFontFamily } from "../../lib/liveText.ts";
import { scriptureFontPx } from "./scriptureSize.ts";

export interface StrongsStage { w: number; h: number }

/**
 * Geometry of the audience's Strong's screen, all derived from the output's
 * size (1u = 1px on a 1080p frame). The output renders with these exact
 * numbers and the console paginates with them, so a page that fits here fits
 * there. With a verse, the verse keeps the top of the screen and the definition
 * gets a panel below it; without one, the definition has the whole screen.
 */
export function strongsLayout(stage: StrongsStage, withVerse: boolean) {
  const u = stage.h / 1080;
  const padX = 96 * u;
  const padY = (withVerse ? 56 : 72) * u;
  const verseH = withVerse ? 320 * u : 0;
  const gap = withVerse ? 32 * u : 0;
  const panelPadX = withVerse ? 48 * u : 0;
  const panelPadY = withVerse ? 32 * u : 0;
  const headerH = (withVerse ? 96 : 256) * u;
  const footerH = withVerse ? 0 : 48 * u;
  return {
    u, padX, padY, verseH, gap, panelPadX, panelPadY, headerH, footerH,
    bodyW: Math.max(1, stage.w - 2 * padX - 2 * panelPadX),
    bodyH: Math.max(1, stage.h - 2 * padY - verseH - gap - 2 * panelPadY - headerH - footerH),
  };
}

/** The verse text's own area above the definition: its row less the reference line under it. */
export function strongsVerseArea(stage: StrongsStage) {
  const l = strongsLayout(stage, true);
  return { w: stage.w - 2 * l.padX, h: l.verseH - 52 * l.u };
}

/** Beside a verse the definition is the supporting text, so it is set a little smaller than the verse. */
const WITH_VERSE_SCALE = 0.85;

export interface StrongsType {
  fontFamily: string;
  fontPx: number;
  lineHeight: number;
  letterSpacing: string;
}

/**
 * The body type. Family, line spacing and tracking come from the live theme, and
 * the size is the one scripture is really shown at (see scriptureFontPx), so the
 * definition matches the verse on screen. Floors keep it readable and guarantee
 * a page holds a few lines.
 */
export function strongsType(
  theme: PresentationTheme | null,
  base: DisplayPrefs,
  stage: StrongsStage,
  withVerse: boolean,
  verseText: string | null,
): StrongsType {
  const prefs = liveDisplayPrefs(base, theme);
  const l = strongsLayout(stage, withVerse);
  const lineHeight = Math.max(1.2, 1 + prefs.lineSpacing);
  const scripture = scriptureFontPx(theme, base, stage, verseText, withVerse ? strongsVerseArea(stage) : undefined);
  const wanted = scripture * (withVerse ? WITH_VERSE_SCALE : 1);
  const fontPx = Math.min(Math.max(wanted, 24 * l.u, 14), l.bodyH / (lineHeight * 3));
  return {
    fontFamily: liveFontFamily(base, theme),
    fontPx,
    lineHeight,
    letterSpacing: `${prefs.letterSpacing * 0.1}em`,
  };
}

// ── Markup → word tokens ─────────────────────────────────────────────────────

/** One word (or paragraph gap) of the definition, with its formatting baked in as HTML. */
interface Token {
  h: string;
  /** Whitespace separated this from the previous word in the source. */
  sp: boolean;
  gap?: boolean;
  /** Outline depth of the line this word is on (0 = left edge). */
  depth?: number;
}

/** Between paragraphs (a blank line in the source). */
const GAP_HTML = `<span style="display:block;height:0.4em"></span>`;
/** Between lines of one outline: Thayer puts every numbered sense on its own line, so these stay close. */
const LINE_HTML = `<span style="display:block;height:0.12em"></span>`;
/** Lexicons nest an outline with two leading spaces a level; the output steps each level in by this much. */
const SPACES_PER_LEVEL = 2;
const INDENT_EM = 0.6;
const MAX_DEPTH = 3;
const BLOCK_TAGS = new Set(["BR", "P", "DIV", "LI", "UL", "OL", "TR"]);

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface Fmt { b: boolean; i: boolean; ref: boolean }

/**
 * Lexicon markup (<b>, <i>, <ref>, line breaks) as word tokens. Bold, italic
 * and scripture references survive; every other tag is dropped and everything
 * is re-escaped, so the result is safe to inject as HTML. A newline starts a new
 * line just below; a blank line becomes a paragraph gap.
 */
function tokenize(markup: string): Token[] {
  const tokens: Token[] = [];
  let pendingSpace = false;
  let depth = 0;
  let lineStart = false; // just after a newline, where leading spaces mean nesting

  const pushGap = (paragraph: boolean) => {
    depth = 0;
    const last = tokens[tokens.length - 1];
    if (!last) return; // no leading gap
    if (last.gap) { // never doubled: the larger one wins
      if (paragraph) last.h = GAP_HTML;
      return;
    }
    tokens.push({ h: paragraph ? GAP_HTML : LINE_HTML, sp: false, gap: true });
    pendingSpace = false;
  };

  const walk = (node: Node, fmt: Fmt) => {
    if (node.nodeType === Node.TEXT_NODE) {
      for (const piece of (node.textContent ?? "").split(/(\n+)/)) {
        if (!piece) continue;
        if (piece.startsWith("\n")) { pushGap(piece.length > 1); lineStart = true; continue; }
        for (const chunk of piece.split(/(\s+)/)) {
          if (!chunk) continue;
          if (/^\s+$/.test(chunk)) {
            if (lineStart) depth = Math.min(MAX_DEPTH, Math.floor(chunk.length / SPACES_PER_LEVEL));
            pendingSpace = true;
            continue;
          }
          lineStart = false;
          let h = esc(chunk);
          if (fmt.ref) h = `<span class="sref">${h}</span>`;
          if (fmt.i) h = `<i>${h}</i>`;
          if (fmt.b) h = `<b>${h}</b>`;
          tokens.push({ h, sp: pendingSpace, depth });
          pendingSpace = false;
        }
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (tag === "SCRIPT" || tag === "STYLE") return;
    const block = BLOCK_TAGS.has(tag);
    const paragraph = tag === "P" || tag === "DIV";
    if (block) pushGap(paragraph);
    const next: Fmt = {
      b: fmt.b || tag === "B" || tag === "STRONG",
      i: fmt.i || tag === "I" || tag === "EM",
      ref: fmt.ref || tag === "REF",
    };
    el.childNodes.forEach((child) => walk(child, next));
    if (block) pushGap(paragraph);
  };

  try {
    const doc = new DOMParser().parseFromString(`<body>${markup}</body>`, "text/html");
    doc.body.childNodes.forEach((child) => walk(child, { b: false, i: false, ref: false }));
  } catch {
    // Unparseable markup: fall back to its raw words rather than dropping the entry.
    for (const w of markup.split(/\s+/).filter(Boolean)) tokens.push({ h: esc(w), sp: true });
  }
  while (tokens.length && tokens[tokens.length - 1].gap) tokens.pop();
  return tokens;
}

/** The definition the audience reads: the entry's full text, then any extra content words in the phrase. */
function definitionTokens(entry: StrongsEntry, extras: StrongsEntry[]): Token[] {
  const tokens = tokenize(entry.long_def || entry.short_def || "");
  for (const extra of extras) {
    const more = tokenize(`<b>${esc(extra.lemma)}</b> (${esc(extra.number)}): ${extra.short_def ?? ""}`);
    if (more.length === 0) continue;
    if (tokens.length) tokens.push({ h: GAP_HTML, sp: false, gap: true });
    tokens.push(...more);
  }
  return tokens;
}

function render(tokens: Token[], from: number, to: number): string {
  let out = "";
  let indented = false;
  for (let k = from; k < to; k++) {
    const t = tokens[k];
    if (t.gap) {
      if (indented) out += "</span>";
      indented = false;
      out += t.h;
      continue;
    }
    // Every page opens its own indent, so a sub-point carried over stays at its depth.
    if (t.depth && !indented) {
      out += `<span style="display:block;padding-left:${t.depth * INDENT_EM}em">`;
      indented = true;
    } else if (k > from && t.sp) out += " ";
    out += t.h;
  }
  return indented ? `${out}</span>` : out;
}

/** Applies the body type to an element — shared by the measuring probe and the output. */
export function applyBodyType(style: CSSStyleDeclaration, type: StrongsType) {
  style.fontFamily = type.fontFamily;
  style.fontSize = `${type.fontPx}px`;
  style.lineHeight = String(type.lineHeight);
  style.letterSpacing = type.letterSpacing;
  style.fontWeight = "400";
  style.textAlign = "left";
  style.overflowWrap = "anywhere";
  style.whiteSpace = "normal";
}

const MAX_PAGES = 300;

/**
 * Splits the definition into pages that each fill, but never overflow, the
 * output's body box — measured with real browser layout in the exact type the
 * output uses, so bold/italic and paragraph gaps are accounted for. Always at
 * least one page; formatting is kept as sanitized HTML.
 */
export function paginateStrongs(
  entry: StrongsEntry | null,
  extras: StrongsEntry[],
  stage: StrongsStage,
  type: StrongsType,
  withVerse: boolean,
): string[] {
  if (!entry) return [];
  const tokens = definitionTokens(entry, extras);
  if (tokens.length === 0) return [""];

  const l = strongsLayout(stage, withVerse);
  const probe = document.createElement("div");
  Object.assign(probe.style, {
    position: "fixed",
    top: "-99999px",
    left: "-99999px",
    width: `${l.bodyW}px`,
    boxSizing: "border-box",
    padding: "0",
    margin: "0",
    visibility: "hidden",
    pointerEvents: "none",
  });
  applyBodyType(probe.style, type);
  document.body.appendChild(probe);

  const fits = (from: number, to: number) => {
    probe.innerHTML = render(tokens, from, to);
    return probe.offsetHeight <= l.bodyH + 0.5;
  };

  try {
    const n = tokens.length;
    const pages: string[] = [];
    let start = 0;

    while (start < n) {
      while (start < n && tokens[start].gap) start++;
      if (start >= n) break;

      if (pages.length >= MAX_PAGES - 1 || fits(start, n)) {
        pages.push(render(tokens, start, n));
        break;
      }

      // Grow the window geometrically to bracket the break, then bisect.
      let end = start + 1; // a page always takes at least one word
      if (fits(start, end)) {
        let lo = end;
        let hi = n - 1;
        let probeAt = start + 16;
        while (probeAt < n) {
          if (fits(start, probeAt)) { lo = probeAt; probeAt = start + (probeAt - start) * 2; }
          else { hi = probeAt - 1; break; }
        }
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (fits(start, mid)) lo = mid; else hi = mid - 1;
        }
        end = lo;
      }
      // Don't strand punctuation at the top of the next page or end on a gap.
      while (end > start + 1 && end < n && !tokens[end].sp && !tokens[end].gap) end--;
      while (end > start + 1 && tokens[end - 1].gap) end--;

      pages.push(render(tokens, start, end));
      start = end;
    }
    return pages.length > 0 ? pages : [""];
  } finally {
    document.body.removeChild(probe);
  }
}

const textLength = (html: string) => html.replace(/<[^>]*>/g, "").length;

/**
 * Pages for the output, avoiding a last page with only a few words on it: when
 * that happens the type is set up to 18% smaller if that saves the page.
 */
export function fitStrongsPages(
  entry: StrongsEntry | null,
  extras: StrongsEntry[],
  stage: StrongsStage,
  type: StrongsType,
  withVerse: boolean,
): { pages: string[]; type: StrongsType } {
  const pages = paginateStrongs(entry, extras, stage, type, withVerse);
  const n = pages.length;
  if (n > 1 && textLength(pages[n - 1]) < textLength(pages[n - 2]) * 0.3) {
    for (const scale of [0.94, 0.88, 0.82]) {
      const smaller = { ...type, fontPx: type.fontPx * scale };
      const fewer = paginateStrongs(entry, extras, stage, smaller, withVerse);
      if (fewer.length < n) return { pages: fewer, type: smaller };
    }
  }
  return { pages, type };
}

export function buildStrongsDoc(
  entry: StrongsEntry,
  etymology: { number: string; lemma: string } | null,
  pages: string[],
  type: StrongsType,
  verse: StrongsVersePayload | null,
  stage: StrongsStage,
): StrongsDocPayload {
  return {
    number: entry.number,
    lemma: entry.lemma,
    transliteration: entry.transliteration ?? "",
    partOfSpeech: entry.part_of_speech ?? "",
    etymology,
    verse,
    pages,
    stage: { w: stage.w, h: stage.h },
    ...type,
  };
}
