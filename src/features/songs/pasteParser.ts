import type { SongSection } from "./api";

const HEADER_RE =
  /^\s*[\[(]?\s*(?:verse|v|chorus|refrain|ref|ch|c|r|pre-?chorus|post-?chorus|pre|pc|p|bridge|b|tag|t|intro|i|outro|ending|end|e|o|interlude|instrumental|n)\s*\d*\s*(?:[\])]|[:\-–—/|].*[\])]|[\])]?\s*(?::.*)?)$/i;

const SINGLE_LETTER_BARE_RE = /^\s*[a-z]\s*:?\s*$/i;
const NUMBERED_START_RE = /^\s*1(?:[.):]\s*|\s+)\S/;
const NUMBERED_NEXT_RE = /^\s*2(?:[.):]\s*|\s+)\S/;

function isSectionHeaderLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (SINGLE_LETTER_BARE_RE.test(t)) return false;
  // "Refrain: lyrics" or "Verse 1" or "[Chorus]"
  const beforeColon = t.includes(":") ? t.slice(0, t.indexOf(":")).trim() : t;
  if (SINGLE_LETTER_BARE_RE.test(beforeColon) && !t.startsWith("[") && !t.startsWith("(")) {
    return false;
  }
  return HEADER_RE.test(beforeColon) || HEADER_RE.test(t);
}

/**
 * Remove wrapping straight or curly double quotes around pasted lyrics,
 * including a stray opening quote directly in front of a section header (`"Verse 1`).
 */
export function stripOuterQuotes(raw: string): string {
  let s = raw.trim();
  for (;;) {
    const first = s[0];
    const last = s[s.length - 1];
    const isOpen = first === '"' || first === "\u201C";
    const isClose = last === '"' || last === "\u201D";
    if (isOpen && isClose && s.length >= 2) {
      s = s.slice(1, -1).trim();
    } else {
      break;
    }
  }
  if (s.startsWith('"') || s.startsWith("\u201C")) {
    const rest = s.slice(1);
    const firstLine = rest.split(/\r?\n/, 1)[0] ?? "";
    if (isSectionHeaderLine(firstLine)) {
      s = rest.trimStart();
    }
  }
  if ((s.endsWith('"') || s.endsWith("\u201D")) && s.length > 1) {
    const before = s.slice(0, -1);
    if (!before.includes('"') && !before.includes("\u201C")) {
      s = before.trimEnd();
    }
  }
  return s;
}

/**
 * True when pasted text inside a section editor should be parsed into sections
 * (and strip any leading section header like "Verse 1") rather than pasted raw.
 */
export function shouldAutoSplitPaste(
  rawPasted: string,
  currentSectionLyrics: string,
  isAllSelected: boolean,
): boolean {
  const cleaned = stripOuterQuotes(rawPasted);
  if (!cleaned) return false;
  const lines = cleaned.replace(/\r\n?/g, "\n").split("\n");

  if (lines.some((line) => isSectionHeaderLine(line))) {
    return true;
  }
  if (lines.some((l) => NUMBERED_START_RE.test(l)) && lines.some((l) => NUMBERED_NEXT_RE.test(l))) {
    return true;
  }

  const replacingEmptyOrAll = currentSectionLyrics.trim() === "" || isAllSelected;
  if (!replacingEmptyOrAll) return false;

  const blocks = cleaned
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n+/)
    .filter((b) => b.trim() !== "");

  return blocks.length >= 2 || /CCLI\s*Song\s*#?\s*\d+/i.test(cleaned);
}

/**
 * Replace `existing[targetIndex]` with `parsed`, keeping unique section keys
 * and preserving `existing[targetIndex].key` for the first parsed section when
 * its label matches (e.g. pasting "Verse 1\n..." into an empty "Verse 1" block).
 */
export function mergePastedSections(
  existing: SongSection[],
  targetIndex: number,
  parsed: SongSection[],
  existingArrangement: string[],
  parsedArrangement: string[],
): { sections: SongSection[]; arrangement: string[] } {
  if (parsed.length === 0) {
    return { sections: existing, arrangement: existingArrangement };
  }

  const target = existing[targetIndex];
  const others = existing.filter((_, j) => j !== targetIndex);
  const usedKeys = new Set(others.map((s) => s.key));
  const keyMap = new Map<string, string>();

  const mappedSections: SongSection[] = parsed.map((sec, idx) => {
    let key = sec.key;
    if (
      idx === 0 &&
      target &&
      sec.label.trim().toLowerCase() === target.label.trim().toLowerCase() &&
      !usedKeys.has(target.key)
    ) {
      key = target.key;
    } else if (usedKeys.has(key)) {
      const base = key;
      let n = 2;
      while (usedKeys.has(`${base}_${n}`)) n += 1;
      key = `${base}_${n}`;
    }
    usedKeys.add(key);
    keyMap.set(sec.key, key);
    return { ...sec, key };
  });

  const nextSections = [...existing];
  nextSections.splice(targetIndex, 1, ...mappedSections);

  const mappedParsedOrder = (
    parsedArrangement.length > 0 ? parsedArrangement : parsed.map((s) => s.key)
  ).map((k) => keyMap.get(k) ?? k);

  let nextArrangement: string[];
  if (existing.length <= 1 && existingArrangement.length === 0) {
    nextArrangement = parsedArrangement.length > 0 ? mappedParsedOrder : [];
  } else if (existingArrangement.length > 0 && target) {
    nextArrangement = existingArrangement.flatMap((k) =>
      k === target.key ? mappedParsedOrder : [k],
    );
  } else {
    nextArrangement = [];
  }

  return { sections: nextSections, arrangement: nextArrangement };
}
