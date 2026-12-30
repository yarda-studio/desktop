import type { PresentState } from "./presentation.ts";

/** Which kind of content the output is showing. */
export type LiveSource = "scripture" | "song" | "slide";

/** The operator's covers over the live content. They apply whatever the content is. */
export interface LiveCovers {
  black: boolean;
  emergency: boolean;
  hideText: boolean;
  /** Null when the logo is off. */
  logo: { image: string | null } | null;
}

/** What a Preview shows: the content as it would go out, whatever is covering the output now. */
export const UNCOVERED: LiveCovers = { black: false, emergency: false, hideText: false, logo: null };

/**
 * The one state to send to the output. `song` and `slide` are null when that
 * tab has nothing live (its panel was cleared, say): the output then keeps what
 * it was last sent, but the covers and the look still update, so BLACK always
 * works. Null means there is nothing to send yet.
 */
export function buildLivePayload(input: {
  source: LiveSource;
  scripture: PresentState | null;
  song: PresentState | null;
  slide: PresentState | null;
  /** What was last sent. */
  last: PresentState | null;
  /** The current look, for content that is only being kept up. */
  look: Pick<PresentState, "displayPrefs"> & { songTheme: PresentState["presentationTheme"]; theme: PresentState["presentationTheme"] };
  covers: LiveCovers;
}): PresentState | null {
  const { source, last, look, covers } = input;
  const own = input[source];
  const held: PresentState | null = last
    ? { ...last, displayPrefs: look.displayPrefs, presentationTheme: last.slide ? look.songTheme : look.theme }
    : null;
  const content = own ?? held;
  return content ? { ...content, ...covers } : null;
}

/** Fields rebuilt on every render, so they are compared by what they contain. */
const BY_CONTENT = new Set(["slide", "slideDoc", "next", "logo", "verseParts"]);

/** Whether two states would look the same on the output, so nothing needs sending. */
export function samePayload(a: PresentState, b: PresentState): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof PresentState>;
  for (const key of keys) {
    if (Object.is(a[key], b[key])) continue;
    if (!BY_CONTENT.has(key) || JSON.stringify(a[key]) !== JSON.stringify(b[key])) return false;
  }
  return true;
}
