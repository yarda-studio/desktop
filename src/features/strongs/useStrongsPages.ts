import { useMemo } from "react";
import { useStrongsEntry, type StrongsEntryData } from "../../hooks/useStrongsEntry";
import type { StrongsDocPayload, StrongsVersePayload } from "../../lib/presentation";
import type { PresentationTheme } from "../../lib/tauri";
import type { DisplayPrefs } from "../../store/app";
import { buildStrongsDoc, fitStrongsPages, strongsType, type StrongsStage } from "./pagination";

const NO_PAGES: string[] = [];

export interface StrongsPagesData extends StrongsEntryData {
  /** The definition split for the output screen (sanitized HTML); empty until an entry has loaded (or no stage is known). */
  pages: string[];
  /** Everything the output needs to draw the lookup, or null until it is ready. */
  doc: StrongsDocPayload | null;
}

/**
 * useStrongsEntry plus pagination sized from the output's stage and the live
 * theme's font. The operator runs this and ships the result to the output, so
 * "page 2" is literally the same words on both screens.
 */
export function useStrongsPages(
  numbers: string[],
  source: string,
  primaryModule: string | null | undefined,
  stage: StrongsStage | null,
  theme: PresentationTheme | null,
  displayPrefs: DisplayPrefs,
  /** The verse the word came from: the definition is sized to match it. Must be a stable object. */
  sourceVerse: StrongsVersePayload | null,
  /** Keep that verse on the output above the definition, rather than giving the definition the whole screen. */
  keepVerse: boolean,
): StrongsPagesData {
  const data = useStrongsEntry(numbers, source, primaryModule);
  const { entry, extraContentEntries, etymology } = data;

  const verse = keepVerse ? sourceVerse : null;
  const withVerse = verse !== null;
  // Measures the DOM, so only when something it depends on changes.
  const type = useMemo(
    () => (stage ? strongsType(theme, displayPrefs, stage, withVerse, sourceVerse?.segments.map((s) => s.text).join("").trim() ?? null) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theme, displayPrefs, stage?.w, stage?.h, withVerse, sourceVerse],
  );
  const { fontFamily, fontPx, lineHeight, letterSpacing } = type ?? {};

  const fitted = useMemo(
    () => (entry && stage && type ? fitStrongsPages(entry, extraContentEntries, stage, type, withVerse) : null),
    // Only `type`'s fields matter: an equal type must not cut the pages again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entry, extraContentEntries, stage?.w, stage?.h, fontFamily, fontPx, lineHeight, letterSpacing, withVerse],
  );

  const pages = fitted?.pages ?? NO_PAGES;

  const doc = useMemo(
    () => (entry && fitted && stage ? buildStrongsDoc(entry, etymology, fitted.pages, fitted.type, verse && { label: verse.label, segments: verse.segments }, stage) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entry, etymology, fitted, verse, stage?.w, stage?.h],
  );

  return { ...data, pages, doc };
}
