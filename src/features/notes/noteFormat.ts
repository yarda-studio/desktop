import { BIBLE_BOOKS } from "../../data/books.ts";
import type { Note } from "../../lib/tauri.ts";

export interface ScriptureRefMatch {
  book: string;
  chapter: number;
  verse: number;
  endVerse?: number;
  raw: string;
}

export type InlineSegment =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "italic"; text: string }
  | { kind: "ref"; ref: ScriptureRefMatch };

export type NoteBlock =
  | { kind: "h1" | "h2" | "bullet" | "paragraph"; segments: InlineSegment[] };

const BOOK_ALIASES: Record<string, string> = {
  gen: "Genesis",
  ex: "Exodus",
  exod: "Exodus",
  lev: "Leviticus",
  num: "Numbers",
  deut: "Deuteronomy",
  josh: "Joshua",
  judg: "Judges",
  "1 sam": "1 Samuel",
  "1sam": "1 Samuel",
  "2 sam": "2 Samuel",
  "2sam": "2 Samuel",
  "1 kgs": "1 Kings",
  "1kgs": "1 Kings",
  "2 kgs": "2 Kings",
  "2kgs": "2 Kings",
  "1 chr": "1 Chronicles",
  "1chr": "1 Chronicles",
  "2 chr": "2 Chronicles",
  "2chr": "2 Chronicles",
  neh: "Nehemiah",
  ps: "Psalms",
  psa: "Psalms",
  psalm: "Psalms",
  prov: "Proverbs",
  eccl: "Ecclesiastes",
  isa: "Isaiah",
  jer: "Jeremiah",
  lam: "Lamentations",
  ezek: "Ezekiel",
  dan: "Daniel",
  hos: "Hosea",
  hab: "Habakkuk",
  zeph: "Zephaniah",
  zech: "Zechariah",
  mal: "Malachi",
  matt: "Matthew",
  mk: "Mark",
  lk: "Luke",
  jn: "John",
  rom: "Romans",
  "1 cor": "1 Corinthians",
  "1cor": "1 Corinthians",
  "2 cor": "2 Corinthians",
  "2cor": "2 Corinthians",
  gal: "Galatians",
  eph: "Ephesians",
  phil: "Philippians",
  col: "Colossians",
  "1 thess": "1 Thessalonians",
  "1thess": "1 Thessalonians",
  "2 thess": "2 Thessalonians",
  "2thess": "2 Thessalonians",
  "1 tim": "1 Timothy",
  "1tim": "1 Timothy",
  "2 tim": "2 Timothy",
  "2tim": "2 Timothy",
  tit: "Titus",
  phlm: "Philemon",
  heb: "Hebrews",
  jas: "James",
  "1 pet": "1 Peter",
  "1pet": "1 Peter",
  "2 pet": "2 Peter",
  "2pet": "2 Peter",
  "1 jn": "1 John",
  "1jn": "1 John",
  "2 jn": "2 John",
  "2jn": "2 John",
  "3 jn": "3 John",
  "3jn": "3 John",
  rev: "Revelation",
};

function normalizeBookName(raw: string): string | null {
  const clean = raw.replace(/\./g, "").replace(/\s+/g, " ").trim();
  const lower = clean.toLowerCase();
  if (BOOK_ALIASES[lower]) return BOOK_ALIASES[lower];
  for (const b of BIBLE_BOOKS) {
    if (b.toLowerCase() === lower) return b;
  }
  return null;
}

const TOKEN_RE =
  /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|\b(?:[1-3]\s*)?[A-Za-z]{2,15}(?:\s+of\s+[A-Za-z]+)?\.?\s+\d{1,3}:\d{1,3}(?:[\-\u2013]\d{1,3})?\b)/g;

export function parseInlineSegments(line: string): InlineSegment[] {
  const out: InlineSegment[] = [];
  let cursor = 0;

  for (const m of line.matchAll(TOKEN_RE)) {
    const idx = m.index ?? 0;
    const raw = m[0];
    if (idx > cursor) {
      out.push({ kind: "text", text: line.slice(cursor, idx) });
    }

    if (raw.startsWith("**") && raw.endsWith("**") && raw.length > 4) {
      out.push({ kind: "bold", text: raw.slice(2, -2) });
    } else if (raw.startsWith("*") && raw.endsWith("*") && raw.length > 2) {
      out.push({ kind: "italic", text: raw.slice(1, -1) });
    } else {
      const refMatch = raw.match(/^(.+?)\s+(\d{1,3}):(\d{1,3})(?:[\-\u2013](\d{1,3}))?$/);
      const book = refMatch ? normalizeBookName(refMatch[1]) : null;
      if (refMatch && book) {
        const chapter = Number(refMatch[2]);
        const verse = Number(refMatch[3]);
        const endVerse = refMatch[4] ? Number(refMatch[4]) : undefined;
        out.push({
          kind: "ref",
          ref: { book, chapter, verse, endVerse, raw },
        });
      } else {
        out.push({ kind: "text", text: raw });
      }
    }
    cursor = idx + raw.length;
  }

  if (cursor < line.length) {
    out.push({ kind: "text", text: line.slice(cursor) });
  }
  return out;
}

export function parseNoteBlocks(content: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("## ")) {
      blocks.push({ kind: "h2", segments: parseInlineSegments(trimmed.slice(3)) });
    } else if (trimmed.startsWith("# ")) {
      blocks.push({ kind: "h1", segments: parseInlineSegments(trimmed.slice(2)) });
    } else if (/^[-*]\s+/.test(trimmed)) {
      blocks.push({ kind: "bullet", segments: parseInlineSegments(trimmed.replace(/^[-*]\s+/, "")) });
    } else {
      blocks.push({ kind: "paragraph", segments: parseInlineSegments(trimmed) });
    }
  }
  return blocks;
}

export function applyMarkdownFormat(
  value: string,
  start: number,
  end: number,
  kind: "bold" | "italic" | "h2" | "bullet",
): { nextValue: string; nextCursor: number } {
  const before = value.slice(0, start);
  const selected = value.slice(start, end);
  const after = value.slice(end);

  if (kind === "bold" || kind === "italic") {
    const marker = kind === "bold" ? "**" : "*";
    const inner = selected || (kind === "bold" ? "key point" : "emphasis");
    const inserted = `${marker}${inner}${marker}`;
    return {
      nextValue: `${before}${inserted}${after}`,
      nextCursor: before.length + inserted.length,
    };
  }

  const linePrefix = kind === "h2" ? "## " : "- ";
  const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const linePrefixText = value.slice(0, lineStart);
  const rest = value.slice(lineStart);
  const inserted = `${linePrefix}${rest}`;
  return {
    nextValue: `${linePrefixText}${inserted}`,
    nextCursor: start + linePrefix.length,
  };
}

export function exportNotesAsMarkdown(notes: Note[]): string {
  return notes
    .map((n) => {
      const refLabel = `${n.book} ${n.chapter}${n.verse != null ? `:${n.verse}` : ""}`;
      return `## ${refLabel} (${n.module_id})\n_${n.updated_at}_\n\n${n.content.trim()}`;
    })
    .join("\n\n---\n\n");
}
