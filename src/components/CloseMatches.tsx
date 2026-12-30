import type { SearchResult } from "../lib/tauri";

/** True at the first result that is only a likely verse, where the label belongs. */
export function startsCloseMatches(results: SearchResult[], i: number): boolean {
  return !!results[i].close && !results[i - 1]?.close;
}

/** Heads the results that do not contain every word as typed. */
export function CloseMatchesLabel({ className = "" }: { className?: string }) {
  return (
    <p className={`font-body-ui text-[12px] text-on-surface-variant ${className}`}>
      Closest matches
    </p>
  );
}
