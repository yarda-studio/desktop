import type { TextSpan } from "../../lib/tauri";
import type { StrongsVersePayload } from "../../lib/presentation";
import { contentStrongs } from "../../lib/strongsMarkers.ts";

/** The verse a word was looked up from, so the lookup can be shown with it instead of over it. */
export interface StrongsVerse extends StrongsVersePayload {
  ref: { book: string; chapter: number; verse: number };
  /** The Strong's number(s) that were clicked. */
  numbers: string[];
}

/** True when a word carries every number that was looked up (so a phrase only matches the same phrase). */
export function isLookedUpWord(span: TextSpan, numbers: readonly string[], markers: ReadonlySet<string>): boolean {
  if (numbers.length === 0 || !span.strongs?.length) return false;
  const own = contentStrongs(span.strongs, markers);
  return numbers.every((n) => own.includes(n));
}

/**
 * The verse as plain runs of text with the looked-up word marked. Footnotes and
 * section headings are left out (a heading stays if the word is in it), and
 * neighbouring unmarked words are joined to keep the payload small.
 */
export function buildStrongsVerse(
  ref: StrongsVerse["ref"],
  label: string,
  spans: readonly TextSpan[],
  numbers: string[],
  markers: ReadonlySet<string>,
): StrongsVerse | null {
  const segments: StrongsVersePayload["segments"] = [];
  for (const span of spans) {
    const hit = isLookedUpWord(span, numbers, markers);
    if (span.is_footnote || (span.is_title && !hit) || !span.text) continue;
    const last = segments[segments.length - 1];
    if (!hit && last && !last.hit) last.text += span.text;
    else segments.push(hit ? { text: span.text, hit } : { text: span.text });
  }
  return segments.some((s) => s.text.trim()) ? { ref, label, numbers, segments } : null;
}
