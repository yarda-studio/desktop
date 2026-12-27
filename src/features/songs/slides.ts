import type { Song, SongSection } from "./api";
import { normalizeRichLines, stripRichTags } from "./richText.ts";

export interface Slide {
  sectionKey: string;
  label: string;
  /** 1-based position within the section when it spans several slides. */
  part: number;
  parts: number;
  text: string;
}

export const MIN_LINES = 1;
export const MAX_LINES = 10;
export const DEFAULT_MAX_LINES = 4;

/** The order sections are played in: the arrangement, or stored order if none. */
export function playOrder(song: Pick<Song, "sections" | "arrangement">): SongSection[] {
  if (song.arrangement.length === 0) return song.sections;
  const byKey = new Map(song.sections.map((s) => [s.key, s]));
  return song.arrangement.map((k) => byKey.get(k)).filter((s): s is SongSection => !!s);
}

/**
 * Split lines into slides of at most `max` lines, as evenly as possible (a 5-line
 * block at max 4 becomes 3 + 2, not 4 + 1) and preferring an even count so
 * couplets stay together.
 */
export function chunkLines(lines: string[], max: number): string[][] {
  const cap = Math.min(MAX_LINES, Math.max(MIN_LINES, Math.floor(max)));
  if (lines.length <= cap) return lines.length ? [lines] : [];
  const parts = Math.ceil(lines.length / cap);
  let size = Math.ceil(lines.length / parts);
  // Round odd sizes up to keep couplets together, unless that strands a lone last line.
  if (size % 2 === 1 && size + 1 <= cap && Math.ceil(lines.length / (size + 1)) === parts) {
    const rest = lines.length % (size + 1);
    if (rest === 0 || rest >= 2) size += 1;
  }
  const out: string[][] = [];
  for (let i = 0; i < lines.length; i += size) out.push(lines.slice(i, i + size));
  return out;
}

/**
 * One section -> slides. A blank line inside the lyrics is an explicit slide
 * break; every resulting block is then split further if it exceeds `maxLines`.
 */
export function sectionSlides(section: SongSection, maxLines: number): Slide[] {
  const blocks = normalizeRichLines(section.lyrics)
    .split(/\n\s*\n/)
    .map((b) => b.split("\n").map((l) => l.trimEnd()).filter((l) => stripRichTags(l).trim() !== ""))
    .filter((b) => b.length > 0);
  const chunks = blocks.flatMap((b) => chunkLines(b, maxLines));
  return chunks.map((lines, i) => ({
    sectionKey: section.key,
    label: section.label,
    part: i + 1,
    parts: chunks.length,
    text: lines.join("\n"),
  }));
}

/** The full slide sequence for a song, following its arrangement. */
export function buildSlides(song: Pick<Song, "sections" | "arrangement">, maxLines: number): Slide[] {
  return playOrder(song).flatMap((s) => sectionSlides(s, maxLines));
}

export interface SlideGroup {
  sectionKey: string;
  label: string;
  slides: { slide: Slide; index: number }[];
}

/**
 * Group consecutive slides belonging to the same section occurrence so multi-slide
 * verses stay visually joined together in Preview and Live lists.
 */
export function groupSlides(slides: Slide[]): SlideGroup[] {
  const groups: SlideGroup[] = [];
  for (let index = 0; index < slides.length; index++) {
    const slide = slides[index];
    const last = groups[groups.length - 1];
    if (last && last.sectionKey === slide.sectionKey && slide.part > 1) {
      last.slides.push({ slide, index });
    } else {
      groups.push({ sectionKey: slide.sectionKey, label: slide.label, slides: [{ slide, index }] });
    }
  }
  return groups;
}

/** Index in `buildSlides(song, maxLines)` for block `blockIndex` of `sectionKey`. */
export function slideIndexForBlock(
  song: Pick<Song, "sections" | "arrangement">,
  sectionKey: string,
  blockIndex: number,
  maxLines: number,
): number {
  const ordered = playOrder(song);
  let idx = 0;
  for (const sec of ordered) {
    if (sec.key === sectionKey) {
      const blocks = sec.lyrics.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/);
      for (let b = 0; b < Math.min(blockIndex, blocks.length); b++) {
        const lines = blocks[b].split("\n").map((l) => l.trimEnd()).filter((l) => stripRichTags(l).trim() !== "");
        if (lines.length > 0) idx += chunkLines(lines, maxLines).length;
      }
      return idx;
    }
    idx += sectionSlides(sec, maxLines).length;
  }
  return 0;
}
