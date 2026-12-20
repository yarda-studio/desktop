import { BIBLE_BOOKS, normalizeBookName } from "../../data/books.ts";
import { adjacentChapter, CHAPTER_COUNTS } from "../audio/verseTimings.ts";

export interface ActiveScriptureRef {
  book: string;
  chapter: number;
  verse: number;
}

export interface ParsedSpokenResult {
  ref: {
    book: string;
    chapter: number;
    verse: number;
    endVerse?: number;
  } | null;
  mentionedBook?: string | null;
  isCorrection: boolean;
  strongsQuery: string | null;
  kind: "absolute" | "relative" | "none";
  matchedText?: string;
  matchStart?: number;
  matchEnd?: number;
}

const SINGLE_CHAPTER_BOOKS = new Set<string>(
  BIBLE_BOOKS.filter((_, idx) => CHAPTER_COUNTS[idx] === 1),
);

const ORDINAL_PREFIX: Record<string, string> = {
  first: "1",
  "1st": "1",
  one: "1",
  won: "1",
  second: "2",
  "2nd": "2",
  two: "2",
  // "to"/"too" are deliberately absent: "turn to Peter 1:3" is a preposition, not "2 Peter".
  third: "3",
  "3rd": "3",
  three: "3",
};

const BOOK_SOUNDALIKES: Record<string, string> = {
  psalm: "Psalms",
  psalms: "Psalms",
  "song of songs": "Song of Solomon",
  "songs of solomon": "Song of Solomon",
  canticles: "Song of Solomon",
  revelations: "Revelation",
  "acts of the apostles": "Acts",
  "2 currents": "2 Corinthians",
  "1 currents": "1 Corinthians",
  "2 corinthian": "2 Corinthians",
  "1 corinthian": "1 Corinthians",
  "1 tim": "1 Timothy",
  "2 tim": "2 Timothy",
  "1 thes": "1 Thessalonians",
  "2 thes": "2 Thessalonians",
  "1 thess": "1 Thessalonians",
  "2 thess": "2 Thessalonians",
  "have a cook": "Habakkuk",
  habakuk: "Habakkuk",
  phillipians: "Philippians",
  philipians: "Philippians",
  galations: "Galatians",
  ephesian: "Ephesians",
  colossian: "Colossians",
  ecclesiaste: "Ecclesiastes",
};

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9,
  tenth: 10, eleventh: 11, twelfth: 12,
};

const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function parseSpokenNumberTokens(tokens: string[]): { value: number; consumed: number } | null {
  if (tokens.length === 0) return null;
  const first = tokens[0];
  if (/^\d{1,3}$/.test(first)) {
    const n = Number(first);
    return n >= 1 && n <= 176 ? { value: n, consumed: 1 } : null;
  }

  // "one nineteen" -> 119 (Psalm 119), "three sixteen" -> handled as separate tokens by caller
  if (first === "one" && tokens[1] === "hundred") {
    let idx = 2;
    if (tokens[idx] === "and") idx++;
    if (idx < tokens.length) {
      const rest = parseSpokenNumberTokens(tokens.slice(idx));
      if (rest && rest.value < 100) {
        return { value: 100 + rest.value, consumed: idx + rest.consumed };
      }
    }
    return { value: 100, consumed: 2 };
  }

  if (TENS[first] !== undefined) {
    const base = TENS[first];
    const next = tokens[1];
    if (next && UNITS[next] !== undefined && UNITS[next] < 10) {
      return { value: base + UNITS[next], consumed: 2 };
    }
    return { value: base, consumed: 1 };
  }

  if (UNITS[first] !== undefined && UNITS[first] >= 1) {
    // Handle spoken "one nineteen" -> 119 only when second token >= 10
    if (first === "one" && tokens[1]) {
      const secondTen = TENS[tokens[1]];
      if (secondTen !== undefined) {
        const thirdUnit = tokens[2] ? UNITS[tokens[2]] : undefined;
        if (thirdUnit !== undefined && thirdUnit < 10) {
          return { value: 100 + secondTen + thirdUnit, consumed: 3 };
        }
        return { value: 100 + secondTen, consumed: 2 };
      }
      if (UNITS[tokens[1]] !== undefined && UNITS[tokens[1]] >= 10) {
        return { value: 100 + UNITS[tokens[1]], consumed: 2 };
      }
    }
    return { value: UNITS[first], consumed: 1 };
  }

  return null;
}

interface SpannedToken {
  text: string;
  start: number;
  end: number;
}

function tokenizeWithSpans(raw: string): SpannedToken[] {
  const out: SpannedToken[] = [];
  const re = /[A-Za-z0-9'’]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const clean = m[0].toLowerCase().replace(/['’]/g, "");
    if (!clean) continue;
    out.push({
      text: clean === "tree" ? "three" : clean,
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return out;
}

function sliceSpan(transcript: string, spanned: SpannedToken[], startIdx: number, endIdx: number) {
  const first = spanned[startIdx];
  const last = spanned[Math.max(startIdx, Math.min(endIdx, spanned.length - 1))];
  if (!first || !last) return {};
  return {
    matchStart: first.start,
    matchEnd: last.end,
    matchedText: transcript.slice(first.start, last.end),
  };
}

function findTokenPairIndex(tokens: string[], first: string[], second: string): number {
  for (let idx = tokens.length - 2; idx >= 0; idx--) {
    if (first.includes(tokens[idx]) && tokens[idx + 1] === second) {
      return idx;
    }
  }
  return -1;
}

const CORRECTION_RE =
  /\b(wait no|no wait|sorry i meant|actually turn to|not [a-z]+,? (?:but |turn to )?)\b/i;

const STRONGS_CUE_RE =
  /\b(?:greek|hebrew|original)\s+(?:word|term)\s+(?:is\s+|there\s+is\s+)?["']?([a-z]{3,24})["']?|\bstrong'?s?\s+([gh]\d{1,5})\b/i;

const EXACT_BOOK_NAMES = new Map<string, string>(
  BIBLE_BOOKS.map((b) => [b.toLowerCase(), b]),
);

const STOPWORD_BOOK_ABBR = new Set([
  "in", "on", "at", "to", "for", "and", "of", "the", "a", "an", "is", "am",
  "so", "he", "we", "me", "my", "by", "as", "if", "it", "or", "no", "go", "do",
  "up", "us", "ex", "act", "mat", "mar", "jam", "num", "rev", "pro", "tit", "rom",
  "gal", "dan", "est", "hos", "mic", "nah", "zep", "hag", "zec", "mal", "son", "gen",
  "deu", "jos", "jdg", "rut", "ezr", "neh", "psa", "ecc", "lam", "eze", "oba",
]);

function resolveBookAt(tokens: string[], start: number, allowAbbrev = true): { book: string; consumed: number } | null {
  for (let len = Math.min(4, tokens.length - start); len >= 1; len--) {
    const slice = tokens.slice(start, start + len);
    const joined = slice.join(" ");
    if (BOOK_SOUNDALIKES[joined]) {
      return { book: BOOK_SOUNDALIKES[joined], consumed: len };
    }
    if (EXACT_BOOK_NAMES.has(joined)) {
      return { book: EXACT_BOOK_NAMES.get(joined)!, consumed: len };
    }
    if (len >= 2 && ORDINAL_PREFIX[slice[0]]) {
      const withDigit = `${ORDINAL_PREFIX[slice[0]]} ${slice.slice(1).join(" ")}`;
      if (BOOK_SOUNDALIKES[withDigit]) {
        return { book: BOOK_SOUNDALIKES[withDigit], consumed: len };
      }
      if (EXACT_BOOK_NAMES.has(withDigit)) {
        return { book: EXACT_BOOK_NAMES.get(withDigit)!, consumed: len };
      }
      if (allowAbbrev) {
        const normDigit = normalizeBookName(withDigit);
        if (normDigit && BIBLE_BOOKS.includes(normDigit)) {
          return { book: normDigit, consumed: len };
        }
      }
    }
    if (!allowAbbrev) continue;
    // Avoid prefix-matching common English words (e.g. "is" -> Isaiah, "am" -> Amos, "act" -> Acts)
    if (len === 1 && (/^\d+$/.test(joined) || joined.length < 3 || STOPWORD_BOOK_ABBR.has(joined))) {
      continue;
    }
    const norm = normalizeBookName(joined);
    if (norm && BIBLE_BOOKS.includes(norm)) {
      return { book: norm, consumed: len };
    }
  }
  return null;
}

function clampRef(book: string, chapter: number, verse: number, endVerse?: number) {
  const idx = BIBLE_BOOKS.indexOf(book);
  if (idx === -1) return null;
  const maxCh = CHAPTER_COUNTS[idx];
  if (chapter < 1 || chapter > maxCh) return null;
  const v = Math.max(1, Math.min(176, verse));
  const ev = endVerse && endVerse > v ? Math.min(176, endVerse) : undefined;
  return { book, chapter, verse: v, endVerse: ev };
}

const AMBIGUOUS_SINGLE_BOOK_TOKENS = new Set([
  "job", "mark", "acts", "ruth", "luke", "john", "james", "peter", "jude",
  "kings", "judges", "numbers", "proverbs", "song", "titus",
]);

const MAX_FILLER_LOOKAHEAD = 7;

function findFillerRefStart(
  tokens: string[],
  afterBookIdx: number,
  book: string,
): { start: number; verseOnly: boolean } | null {
  const limit = Math.min(tokens.length, afterBookIdx + MAX_FILLER_LOOKAHEAD);
  const singleChapter = SINGLE_CHAPTER_BOOKS.has(book);
  for (let k = afterBookIdx; k < limit; k++) {
    if (k > afterBookIdx && resolveBookAt(tokens, k)) {
      return null;
    }
    if (tokens[k] === "chapter") {
      return { start: k + 1, verseOnly: false };
    }
    if (singleChapter && (tokens[k] === "verse" || tokens[k] === "verses")) {
      return { start: k + 1, verseOnly: true };
    }
  }
  return null;
}

const PERSON_TITLE_TOKENS = new Set([
  "brother",
  "bro",
  "sister",
  "sis",
  "pastor",
  "elder",
  "deacon",
  "bishop",
  "minister",
  "evangelist",
  "mr",
  "mrs",
  "ms",
  "dr",
]);

function hasPersonTitleBefore(tokens: string[], bookIdx: number): boolean {
  const prev1 = tokens[bookIdx - 1];
  return Boolean(prev1 && PERSON_TITLE_TOKENS.has(prev1));
}

function hasBookCueBefore(tokens: string[], bookIdx: number): boolean {
  const prev1 = tokens[bookIdx - 1];
  const prev2 = tokens[bookIdx - 2];
  if (prev2 === "book" && prev1 === "of") return true;
  if (prev1 === "to" && (prev2 === "turn" || prev2 === "turning" || prev2 === "open" || prev2 === "opening" || prev2 === "go" || prev2 === "going")) {
    return true;
  }
  if (prev1 === "from" && (prev2 === "read" || prev2 === "reading")) return true;
  if (prev1 === "at" && (prev2 === "look" || prev2 === "looking")) return true;
  if (prev1 === "read" || prev1 === "epistle") return true;
  return false;
}

function extractMentionedBookCue(tokens: string[]): string | null {
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (hasPersonTitleBefore(tokens, i)) continue;
    const hit = resolveBookAt(tokens, i, false);
    if (!hit) continue;
    if (hit.consumed >= 2 || hasBookCueBefore(tokens, i) || !AMBIGUOUS_SINGLE_BOOK_TOKENS.has(tokens[i])) {
      return hit.book;
    }
  }
  return null;
}

/**
 * Parses spoken scripture references, accent/STT soundalikes, relative verse jumps,
 * self-corrections, and spoken Strong's/original-language mentions.
 */
export function parseSpokenScripture(
  transcript: string,
  activeRef?: ActiveScriptureRef | null,
  history?: readonly ActiveScriptureRef[],
): ParsedSpokenResult {
  const isCorrection = CORRECTION_RE.test(transcript);
  const strongsMatch = STRONGS_CUE_RE.exec(transcript);
  const strongsQuery = strongsMatch ? (strongsMatch[2] ?? strongsMatch[1]).trim() : null;

  const spanned = tokenizeWithSpans(transcript);
  if (spanned.length === 0) {
    return { ref: null, isCorrection, strongsQuery, kind: "none" };
  }
  const tokens = spanned.map((t) => t.text);

  // Walk right-to-left so if a preacher self-corrects ("not Isaiah, Jeremiah 29:11"),
  // the newest spoken book reference wins.
  for (let i = tokens.length - 1; i >= 0; i--) {
    const bookHit = resolveBookAt(tokens, i);
    if (!bookHit) continue;

    let start = i + bookHit.consumed;
    let verseOnly = false;
    if (tokens[start] === "chapter") {
      start++;
    } else if (SINGLE_CHAPTER_BOOKS.has(bookHit.book) && (tokens[start] === "verse" || tokens[start] === "verses")) {
      start++;
      verseOnly = true;
    }
    let first = parseSpokenNumberTokens(tokens.slice(start));
    if (!first) {
      const filler = findFillerRefStart(tokens, i + bookHit.consumed, bookHit.book);
      if (filler) {
        start = filler.start;
        verseOnly = filler.verseOnly;
        first = parseSpokenNumberTokens(tokens.slice(start));
      }
    }
    if (!first) continue;

    // "one sixteen" is ambiguous: chapter 116 (Psalm) or chapter 1 verse 16 (John 1:16). Try the
    // greedy reading first, then fall back to a bare "one" so it can't swallow the verse.
    const chapterReadings = [first];
    if (!verseOnly && tokens[start] === "one" && first.consumed > 1 && tokens[start + 1] !== "hundred") {
      chapterReadings.push({ value: 1, consumed: 1 });
    }

    for (const num1 of chapterReadings) {
      let cursor = start + num1.consumed;
      if (verseOnly) {
        let lastIdx = cursor - 1;
        let endVerse: number | undefined;
        if (tokens[cursor] === "to" || tokens[cursor] === "through" || tokens[cursor] === "and") {
          const num3 = parseSpokenNumberTokens(tokens.slice(cursor + 1));
          if (num3 && num3.value > num1.value) {
            endVerse = num3.value;
            lastIdx = cursor + num3.consumed;
          }
        }
        const ref = clampRef(bookHit.book, 1, num1.value, endVerse);
        if (ref) {
          return {
            ref,
            isCorrection,
            strongsQuery,
            kind: "absolute",
            ...sliceSpan(transcript, spanned, i, lastIdx),
          };
        }
      }

      if (tokens[cursor] === "verse" || tokens[cursor] === "verses") cursor++;
      const num2 = parseSpokenNumberTokens(tokens.slice(cursor));

      if (SINGLE_CHAPTER_BOOKS.has(bookHit.book) && !num2) {
        let lastIdx = start + num1.consumed - 1;
        let endVerse: number | undefined;
        const afterNum1 = start + num1.consumed;
        if (tokens[afterNum1] === "to" || tokens[afterNum1] === "through" || tokens[afterNum1] === "and") {
          const num3 = parseSpokenNumberTokens(tokens.slice(afterNum1 + 1));
          if (num3 && num3.value > num1.value) {
            endVerse = num3.value;
            lastIdx = afterNum1 + num3.consumed;
          }
        }
        const ref = clampRef(bookHit.book, 1, num1.value, endVerse);
        if (ref) {
          return {
            ref,
            isCorrection,
            strongsQuery,
            kind: "absolute",
            ...sliceSpan(transcript, spanned, i, lastIdx),
          };
        }
      }

      const chapter = num1.value;
      const verse = num2 ? num2.value : 1;
      let lastIdx = start + num1.consumed - 1;
      let endVerse: number | undefined;
      if (num2) {
        lastIdx = cursor + num2.consumed - 1;
        cursor += num2.consumed;
        if (tokens[cursor] === "to" || tokens[cursor] === "through" || tokens[cursor] === "and") {
          const num3 = parseSpokenNumberTokens(tokens.slice(cursor + 1));
          if (num3 && num3.value > verse) {
            endVerse = num3.value;
            lastIdx = cursor + num3.consumed;
          }
        }
      }

      const ref = clampRef(bookHit.book, chapter, verse, endVerse);
      if (ref) {
        return {
          ref,
          isCorrection,
          strongsQuery,
          kind: "absolute",
          ...sliceSpan(transcript, spanned, i, lastIdx),
        };
      }
    }
  }

const HISTORY_RETURN_RE =
  /\b(?:(?:let'?s\s+)?(?:go\s+back(?:\s+to)?|back\s+to|return(?:\s+to)?)\s+(?:the\s+)?(?:previous|last|earlier|former|first)\s+(?:verse|scripture|passage|chapter|reading|text|one)|(?:let'?s\s+)?(?:go\s+back(?:\s+to\s+(?:where\s+we\s+were|that|the\s+verse\s+before|what\s+we\s+read(?:\s+before)?))?|return\s+to\s+(?:where\s+we\s+were|what\s+we\s+read(?:\s+before)?))\s*[.!?]?)\b/i;

function isRelativeVerseCue(tokens: string[], idx: number): boolean {
  const t = tokens[idx];
  if (t === "verse" || t === "verses" || t === "vs" || t === "v") return true;
  if (t === "first") {
    const prev = tokens[idx - 1];
    return prev === "to" || prev === "at" || prev === "in" || prev === "read" || prev === "look";
  }
  return false;
}

function findHistoryReturnTarget(
  history: readonly ActiveScriptureRef[] | undefined,
  activeRef?: ActiveScriptureRef | null,
): ActiveScriptureRef | null {
  if (!history || history.length === 0) return null;
  for (const h of history) {
    if (
      !activeRef ||
      h.book !== activeRef.book ||
      h.chapter !== activeRef.chapter ||
      h.verse !== activeRef.verse
    ) {
      return h;
    }
  }
  return null;
}

function findHistoryReturn(
  transcript: string,
  activeRef?: ActiveScriptureRef | null,
  history?: readonly ActiveScriptureRef[],
): { ref: ActiveScriptureRef; matchedText: string; matchStart: number; matchEnd: number } | null {
  const target = findHistoryReturnTarget(history, activeRef);
  if (!target) return null;
  const m = HISTORY_RETURN_RE.exec(transcript);
  if (!m || m.index === undefined) return null;
  return {
    ref: target,
    matchedText: m[0].trim(),
    matchStart: m.index,
    matchEnd: m.index + m[0].length,
  };
}

// Relative references resolved against activeRef (or passage history when returning)
  if (history && history.length > 0) {
    const histHit = findHistoryReturn(transcript, activeRef, history);
    if (histHit) {
      return {
        ref: { ...histHit.ref },
        isCorrection,
        strongsQuery,
        kind: "relative",
        matchedText: histHit.matchedText,
        matchStart: histHit.matchStart,
        matchEnd: histHit.matchEnd,
      };
    }
  }

  if (activeRef) {
    const nextChIdx = findTokenPairIndex(tokens, ["next"], "chapter");
    if (nextChIdx !== -1) {
      const next = adjacentChapter(activeRef.book, activeRef.chapter, 1);
      if (next) {
        return {
          ref: { ...next, verse: 1 },
          isCorrection,
          strongsQuery,
          kind: "relative",
          ...sliceSpan(transcript, spanned, nextChIdx, nextChIdx + 1),
        };
      }
    }
    const prevChIdx = findTokenPairIndex(tokens, ["previous", "last"], "chapter");
    if (prevChIdx !== -1) {
      const prev = adjacentChapter(activeRef.book, activeRef.chapter, -1);
      if (prev) {
        return {
          ref: { ...prev, verse: 1 },
          isCorrection,
          strongsQuery,
          kind: "relative",
          ...sliceSpan(transcript, spanned, prevChIdx, prevChIdx + 1),
        };
      }
    }
    const nextVIdx = findTokenPairIndex(tokens, ["next"], "verse");
    if (nextVIdx !== -1) {
      return {
        ref: { book: activeRef.book, chapter: activeRef.chapter, verse: activeRef.verse + 1 },
        isCorrection,
        strongsQuery,
        kind: "relative",
        ...sliceSpan(transcript, spanned, nextVIdx, nextVIdx + 1),
      };
    }
    const prevVIdx = findTokenPairIndex(tokens, ["previous", "last"], "verse");
    if (prevVIdx !== -1) {
      return {
        ref: {
          book: activeRef.book,
          chapter: activeRef.chapter,
          verse: Math.max(1, activeRef.verse - 1),
        },
        isCorrection,
        strongsQuery,
        kind: "relative",
        ...sliceSpan(transcript, spanned, prevVIdx, prevVIdx + 1),
      };
    }

    const backIdx = tokens.findIndex((t, idx) => t === "back" && tokens[idx + 1] === "up");
    if (backIdx !== -1) {
      const n = parseSpokenNumberTokens(tokens.slice(backIdx + 2));
      if (n) {
        return {
          ref: {
            book: activeRef.book,
            chapter: activeRef.chapter,
            verse: Math.max(1, activeRef.verse - n.value),
          },
          isCorrection,
          strongsQuery,
          kind: "relative",
          ...sliceSpan(transcript, spanned, backIdx, backIdx + 1 + n.consumed),
        };
      }
    }

    for (let i = tokens.length - 1; i >= 0; i--) {
      if (tokens[i] === "chapter") {
        const chNum = parseSpokenNumberTokens(tokens.slice(i + 1));
        if (chNum) {
          const afterCh = i + 1 + chNum.consumed;
          let verse = 1;
          let endVerse: number | undefined;
          let lastIdx = afterCh - 1;
          if (isRelativeVerseCue(tokens, afterCh)) {
            const vNum = parseSpokenNumberTokens(tokens.slice(afterCh + 1));
            if (vNum) {
              verse = vNum.value;
              const afterV = afterCh + 1 + vNum.consumed;
              lastIdx = afterV - 1;
              if (tokens[afterV] === "to" || tokens[afterV] === "through") {
                const vEnd = parseSpokenNumberTokens(tokens.slice(afterV + 1));
                if (vEnd && vEnd.value > verse) {
                  endVerse = vEnd.value;
                  lastIdx = afterV + vEnd.consumed;
                }
              }
            }
          }
          const ref = clampRef(activeRef.book, chNum.value, verse, endVerse);
          if (ref) {
            return {
              ref,
              isCorrection,
              strongsQuery,
              kind: "relative",
              ...sliceSpan(transcript, spanned, i, lastIdx),
            };
          }
        }
      }
    }

    for (let i = tokens.length - 1; i >= 0; i--) {
      if (isRelativeVerseCue(tokens, i)) {
        const n1 = parseSpokenNumberTokens(tokens.slice(i + 1));
        if (n1) {
          const after = i + 1 + n1.consumed;
          let lastIdx = after - 1;
          let endVerse: number | undefined;
          if (tokens[after] === "to" || tokens[after] === "through") {
            const n2 = parseSpokenNumberTokens(tokens.slice(after + 1));
            if (n2 && n2.value > n1.value) {
              endVerse = n2.value;
              lastIdx = after + n2.consumed;
            }
          }
          const ref = clampRef(activeRef.book, activeRef.chapter, n1.value, endVerse);
          if (ref) {
            return {
              ref,
              isCorrection,
              strongsQuery,
              kind: "relative",
              ...sliceSpan(transcript, spanned, i, lastIdx),
            };
          }
        }
      }
    }
  }

  return {
    ref: null,
    mentionedBook: extractMentionedBookCue(tokens),
    isCorrection,
    strongsQuery,
    kind: "none",
  };
}
