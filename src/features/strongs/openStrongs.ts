import type { TextSpan } from "../../lib/tauri";
import { useAppStore } from "../../store/app";
import { buildStrongsVerse, type StrongsVerse } from "./strongsVerse";

/** Opens a lookup for a clicked word, keeping the verse it was clicked in. */
export function openStrongs(numbers: string[], from: { ref: StrongsVerse["ref"]; label: string; spans: readonly TextSpan[] }) {
  const s = useAppStore.getState();
  s.setSelectedStrongs(numbers[0] ?? null);
  s.setStrongsGroup(numbers.length > 1 ? numbers : null);
  if (numbers.length > 0) s.setStrongsVerse(buildStrongsVerse(from.ref, from.label, from.spans, numbers, s.markerStrongs));
}
