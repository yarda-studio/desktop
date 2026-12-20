export interface ChapterVersePlain {
  verse: number;
  text: string;
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "had", "has", "have",
  "he", "her", "him", "his", "i", "in", "into", "is", "it", "its", "me", "my", "not", "of", "on",
  "or", "our", "out", "shall", "she", "so", "that", "the", "thee", "their", "them", "then",
  "there", "they", "thine", "this", "thou", "thy", "to", "unto", "up", "upon", "us", "was", "we",
  "were", "what", "when", "which", "who", "will", "with", "ye", "you", "your",
]);

function stemToken(word: string): string {
  if (word.length <= 4) return word;
  if (word.endsWith("eth")) return word.slice(0, -3);
  if (word.endsWith("est")) return word.slice(0, -3);
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export function tokenizeContentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .map(stemToken);
}

function scoreVersesWindow(
  spoken: readonly string[],
  verses: readonly ChapterVersePlain[],
  currentVerse: number,
  wideChapter: boolean,
): { verse: number; score: number; text: string } | null {
  if (spoken.length < 3) return null;

  const spokenSet = new Set(spoken);
  const spokenBigrams = new Set<string>();
  for (let i = 0; i + 1 < spoken.length; i++) {
    spokenBigrams.add(`${spoken[i]}_${spoken[i + 1]}`);
  }

  let bestVerse: number | null = null;
  let bestText = "";
  let bestScore = 0;

  for (const v of verses) {
    const inNearWindow = v.verse >= currentVerse - 2 && v.verse <= currentVerse + 6;
    if (!wideChapter && !inNearWindow) continue;
    if (wideChapter && inNearWindow) continue;

    const vTokens = tokenizeContentWords(v.text);
    if (vTokens.length === 0) continue;

    const vSet = new Set(vTokens);
    let hits = 0;
    for (const w of spokenSet) {
      if (vSet.has(w)) hits++;
    }
    if (hits < 2) continue;

    let bigramHits = 0;
    for (let i = 0; i + 1 < vTokens.length; i++) {
      if (spokenBigrams.has(`${vTokens[i]}_${vTokens[i + 1]}`)) {
        bigramHits++;
      }
    }
    if (wideChapter && hits < 3 && bigramHits === 0) continue;

    const coverage = hits / Math.min(spokenSet.size, Math.max(vSet.size, 3));
    const forwardBonus = !wideChapter
      ? v.verse === currentVerse + 1
        ? 0.12
        : v.verse === currentVerse
          ? 0.05
          : 0
      : 0;
    const score = coverage * 0.65 + Math.min(1, bigramHits / 2) * 0.35 + forwardBonus;

    if (score > bestScore) {
      bestScore = score;
      bestVerse = v.verse;
      bestText = v.text;
    }
  }

  const threshold = wideChapter ? 0.5 : 0.45;
  if (bestVerse === null || bestScore < threshold) return null;
  return { verse: bestVerse, score: Math.round(bestScore * 1000) / 1000, text: bestText };
}

/**
 * Scores recent spoken words against verses near `currentVerse` (with whole-chapter
 * fallback after commentary or verse jumps) so Live Show follows reading at <10ms.
 */
export function matchFollowAlongVerse(
  recentTranscript: string,
  verses: readonly ChapterVersePlain[],
  currentVerse: number,
): { verse: number; score: number; verseText?: string } | null {
  if (verses.length === 0) return null;

  const clauses = recentTranscript
    .split(/[.!?\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const lastClause = clauses.length > 0 ? clauses[clauses.length - 1] : recentTranscript;
  const clauseTokens = tokenizeContentWords(lastClause).slice(-14);
  const tailTokens = tokenizeContentWords(recentTranscript).slice(-14);

  const candidates =
    clauseTokens.length >= 3 && clauseTokens.join(" ") !== tailTokens.join(" ")
      ? [clauseTokens, tailTokens]
      : [tailTokens];

  let bestNear: { verse: number; score: number; text: string } | null = null;
  for (const tokens of candidates) {
    const hit = scoreVersesWindow(tokens, verses, currentVerse, false);
    if (hit && (!bestNear || hit.score > bestNear.score)) {
      bestNear = hit;
    }
  }
  if (bestNear) {
    return { verse: bestNear.verse, score: bestNear.score, verseText: bestNear.text };
  }

  let bestWide: { verse: number; score: number; text: string } | null = null;
  for (const tokens of candidates) {
    const hit = scoreVersesWindow(tokens, verses, currentVerse, true);
    if (hit && (!bestWide || hit.score > bestWide.score)) {
      bestWide = hit;
    }
  }
  return bestWide ? { verse: bestWide.verse, score: bestWide.score, verseText: bestWide.text } : null;
}

/**
 * When a long verse is split into parts (a, b, c…), detects when the speaker
 * has progressed into a later split part of the same verse.
 */
export function matchFollowAlongSplitPart(
  recentTranscript: string,
  parts: readonly string[],
  currentPart: number,
): number | null {
  if (parts.length <= 1) return null;
  const spoken = tokenizeContentWords(recentTranscript).slice(-10);
  if (spoken.length < 3) return null;
  const spokenSet = new Set(spoken);

  let bestPart = currentPart;
  let bestScore = 0;
  for (let i = 0; i < parts.length; i++) {
    const pTokens = new Set(tokenizeContentWords(parts[i]));
    if (pTokens.size === 0) continue;
    let hits = 0;
    for (const w of spokenSet) {
      if (pTokens.has(w)) hits++;
    }
    if (hits < 2) continue;
    const score = hits / Math.min(spokenSet.size, Math.max(pTokens.size, 2));
    if (score > bestScore) {
      bestScore = score;
      bestPart = i;
    }
  }

  return bestScore >= 0.4 && bestPart !== currentPart ? bestPart : null;
}
