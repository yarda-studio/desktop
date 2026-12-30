import type { LiveSource } from "../lib/livePayload";
import { useAppStore } from "../store/app";
import { useOutputStore } from "../store/outputStore";

const NAMES: Record<LiveSource, string> = { scripture: "Scripture", song: "A song", slide: "A slide" };

/** The red "On air" mark in a tab's Live panel: only while this tab's content is what the audience sees. */
export function OnAir({ source }: { source: LiveSource }) {
  const on = useAppStore((s) => s.presentationActive && s.liveSource === source);
  const displayLost = useOutputStore((s) => s.displayLost);
  if (!on || displayLost) return null;
  return (
    <span className="flex items-center gap-1 font-body-ui font-medium text-[11.5px] text-error">
      <span className="w-1.5 h-1.5 rounded-full bg-error animate-pulse" />
      On air
    </span>
  );
}

/** The text of the cover hiding the live content, or null when it shows normally. */
export function useCoverText(): string | null {
  return useAppStore((s) =>
    s.liveEmergency ? "Standby screen is showing on the output."
    : s.liveBlack ? "Output is cut to black."
    : s.liveLogo ? "The logo is showing on the output."
    : s.liveTextHidden ? "The text is hidden on the output."
    : null);
}

/**
 * Says what the audience sees when it is not this panel's content: a cover, or
 * something live from another tab, with a button to put this content back up.
 */
export function LiveNotice({ source, hasContent = true }: { source: LiveSource; hasContent?: boolean }) {
  const cover = useCoverText();
  const live = useAppStore((s) => s.liveSource);
  const takeLive = useAppStore((s) => s.takeLive);
  const elsewhere = live !== source && hasContent;
  if (!cover && !elsewhere) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-2.5 py-1.5 text-center ctl rounded-lg font-body-ui text-[11.5px] text-on-surface-variant">
      {cover && <span>{cover}</span>}
      {elsewhere && (
        <>
          <span>{NAMES[live]} is on the output, not this.</span>
          <button onClick={() => takeLive(source)} className="font-bold text-primary hover:underline">Put this on screen</button>
        </>
      )}
    </div>
  );
}
