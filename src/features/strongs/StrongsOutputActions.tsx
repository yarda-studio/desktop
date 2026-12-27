import { useAppStore } from "../../store/app";
import { useWebOutput } from "../remote/webOutput";

/** Show / clear the open lookup, and whether its verse goes with it. Sits in the Preview Output strip, beside the picture of what it sends. */
export default function StrongsOutputActions() {
  const live = useAppStore((s) => s.strongsLive);
  const setLive = useAppStore((s) => s.setStrongsLive);
  const ready = useAppStore((s) => s.strongsDoc !== null);
  const hasVerse = useAppStore((s) => s.strongsVerse !== null);
  const withVerse = useAppStore((s) => s.strongsLayout === "verse");
  const setLayout = useAppStore((s) => s.setStrongsLayout);
  const presentationActive = useAppStore((s) => s.presentationActive);
  const webOutput = useWebOutput((s) => s.status.enabled);
  const outputActive = presentationActive || webOutput;

  return (
    <>
      <button
        type="button"
        disabled={!live && (!outputActive || !ready)}
        onClick={() => setLive(!live)}
        className={`h-7 !min-h-0 px-2.5 flex items-center gap-1 rounded-md font-body-ui !text-[12px] font-bold whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${live ? "ctl-active" : "btn-primary"}`}
        aria-label={live ? "Clear the lookup from the output" : "Show the lookup on the output"}
        title={live ? "Take the lookup off the output" : outputActive ? "Show this lookup on the output (PageUp / PageDown step its pages)" : "Open the output window or enable web output first"}
      >
        <span className="material-symbols-outlined !text-[15px]" aria-hidden="true">{live ? "cancel_presentation" : "cast"}</span>
        {live ? "Clear" : "Show"}
      </button>
      {hasVerse && (
        <button
          type="button"
          onClick={() => setLayout(withVerse ? "full" : "verse")}
          aria-pressed={withVerse}
          aria-label="Keep the verse on the output above the definition"
          className={`h-7 !min-h-0 px-1.5 flex items-center gap-1 rounded-md font-body-ui text-[12px] font-medium whitespace-nowrap ${withVerse ? "ctl-active" : "ctl text-on-surface-variant"}`}
          title={withVerse ? "With verse: the verse stays above the definition. Click for the definition only" : "Definition only. Click to keep the verse above it"}
        >
          <span className="material-symbols-outlined !text-[16px]" aria-hidden="true">splitscreen</span>
          <span className="strip-wide">With verse</span>
        </button>
      )}
    </>
  );
}
