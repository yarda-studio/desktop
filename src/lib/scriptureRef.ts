import { BIBLE_BOOKS, findBooks } from "../data/books.ts";

const ORDINALS: Record<string, string> = {
  first: "1", "1st": "1", second: "2", "2nd": "2", ii: "2", third: "3", "3rd": "3", iii: "3",
};
const NUMBERED_BOOKS = "samuel|kings|chronicles|corinthians|thessalonians|timothy|peter|john";
const SPOKEN_NUMBER = new RegExp(`^(${Object.keys(ORDINALS).join("|")})\\s+(?=(?:${NUMBERED_BOOKS})\\s*(?:\\d|$))`, "i");

/** Other ways to write a reference: "first corinthians 13", "revelations 3", "jn 3 16", "john 3 verse 16". */
function normalizeReference(input: string): string {
  return input
    .replace(SPOKEN_NUMBER, (_, n: string) => `${ORDINALS[n.toLowerCase()]} `)
    .replace(/^(?:song of songs|canticles)(?=\s*(?:\d|$))/i, "Song of Solomon")
    .replace(/^revelations(?=\s*(?:\d|$))/i, "Revelation")
    .replace(/([a-z]\.?\s+\d+)(?:\s*(?:verses?|vs?\.?|\.)\s*|\s+)(\d+)$/i, "$1:$2");
}

// Longest-first so "1 Corinthians" is tried before "1 Chronicles"
const BOOKS_BY_LENGTH = [...BIBLE_BOOKS].sort((a, b) => b.length - a.length);

function parseNum(part: string): number | null {
  const trimmed = part.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isNaN(n) ? null : n;
}

function parseRef(ref: string): { chapter: number | null; verse: number | null } {
  const s = ref.trim();
  if (!s) return { chapter: null, verse: null };
  const idx = s.indexOf(":");
  if (idx >= 0) {
    return {
      chapter: parseNum(s.slice(0, idx)),
      verse: parseNum(s.slice(idx + 1)),
    };
  }
  return { chapter: parseNum(s), verse: null };
}

export interface ParsedScriptureInput {
  bookPart: string;
  refPart: string;
  matchedBook: string | null;
  suggestions: string[];
  chapter: number | null;
  verse: number | null;
}

/** Reads typed text as "book [chapter[:verse]]": "jn 3:16", "1co 2", "gen". */
export function parseScriptureInput(raw: string): ParsedScriptureInput {
  const input = normalizeReference(raw.trimStart());
  if (!input) {
    return { bookPart: "", refPart: "", matchedBook: null, suggestions: [], chapter: null, verse: null };
  }

  // 1. Try to match a complete book name at the start (longest match wins)
  for (const book of BOOKS_BY_LENGTH) {
    if (input.toLowerCase().startsWith(book.toLowerCase())) {
      const after = input.slice(book.length).trimStart();
      if (!after || /^\d/.test(after)) {
        const { chapter, verse } = parseRef(after);
        return { bookPart: book, refPart: after, matchedBook: book, suggestions: [book], chapter, verse };
      }
    }
  }

  // 2. Partial: split at first "word(s) then space then digits" boundary
  //    handles "gen 1:2", "1 sam 3:5", "1co 2:3"
  const spaceRef = input.match(/^(.*?)\s+(\d[\d:]*)$/);
  const bookPart = spaceRef ? spaceRef[1] : input;
  const refPart = spaceRef ? spaceRef[2] : "";

  const suggestions = findBooks(bookPart);
  const { chapter, verse } = parseRef(refPart);
  return { bookPart, refPart, matchedBook: null, suggestions, chapter, verse };
}
