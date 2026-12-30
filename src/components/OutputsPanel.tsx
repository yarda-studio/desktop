import { useEffect, useRef, useState } from "react";
import { ndiApi } from "../features/ndi/api";
import NetworkOutputs from "../features/outputs/NetworkOutputs";
import { useWebOutput } from "../features/remote/webOutput";
import type { useStageWindow } from "../features/stage/useStageWindow";
import type { usePresentationOutput } from "../hooks/usePresentationOutput";
import { fileToBackgroundDataUrl } from "../lib/imageToDataUrl";
import { findDisplay, pickOutputDisplay } from "../lib/outputDisplay";
import { useAppStore } from "../store/app";
import { api } from "../lib/tauri";

interface Props {
  output: ReturnType<typeof usePresentationOutput>;
  stage: ReturnType<typeof useStageWindow>;
  onClose: () => void;
}

type OutputTab = "displays" | "broadcast" | "web";

/**
 * Redesigned Outputs popover opened from the top bar's Outputs button.
 * Groups Displays, OMT & NDI network video streams, and Web & QR links into
 * three uncluttered tabs with live status indicators.
 */
export default function OutputsPanel({ output, stage, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const { presentationActive, monitors, saved, current, windowed, setWindowed, open, close } = output;
  const ndiOmtMode = useAppStore((s) => s.ndiOmtMode);
  const setNdiOmtMode = useAppStore((s) => s.setNdiOmtMode);
  const web = useWebOutput();

  const [tab, setTab] = useState<OutputTab>("displays");
  const [netFlags, setNetFlags] = useState({ omtRunning: false, ndiRunning: false });

  useEffect(() => {
    void web.refresh();
    Promise.allSettled([api.omtSendStatus(), ndiApi.status()]).then(([omtRes, ndiRes]) => {
      setNetFlags({
        omtRunning: omtRes.status === "fulfilled" && omtRes.value.running,
        ndiRunning: ndiRes.status === "fulfilled" && ndiRes.value.running,
      });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const activeLabels: string[] = [];
  if (presentationActive) activeLabels.push(ndiOmtMode ? "Virtual" : "Screen");
  if (stage.active) activeLabels.push("Stage");
  if (netFlags.omtRunning) activeLabels.push("OMT");
  if (netFlags.ndiRunning) activeLabels.push("NDI");
  if (web.status.enabled) activeLabels.push("Web");

  const target = presentationActive ? findDisplay(monitors, current) : pickOutputDisplay(monitors, saved);

  return (
    <div
      ref={ref}
      className="motion-pop absolute right-0 top-full mt-1.5 z-50 w-[min(410px,92vw)] max-h-[min(82vh,640px)] flex flex-col glass glass-strong rounded-2xl border border-outline-variant/80 shadow-2xl overflow-hidden"
    >
      {/* Header with active output pills */}
      <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-outline-variant bg-surface-container-low/45">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px] text-primary">cast</span>
          <span className="font-body-ui text-[13.5px] font-bold text-on-surface">Outputs</span>
        </div>
        <div className="flex items-center gap-1 flex-wrap justify-end">
          {activeLabels.length === 0 ? (
            <span className="font-body-ui text-[11px] text-on-surface-variant">All off</span>
          ) : (
            activeLabels.map((lbl) => (
              <span
                key={lbl}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-body-ui text-[10.5px] font-semibold"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                {lbl}
              </span>
            ))
          )}
        </div>
      </div>

      {/* Mode tabs */}
      <div role="tablist" aria-label="Output categories" className="shrink-0 grid grid-cols-3 border-b border-outline-variant bg-surface-container-low/25">
        {(
          [
            { id: "displays", label: "Displays", icon: "monitor", live: presentationActive || stage.active },
            { id: "broadcast", label: "OMT & NDI", icon: "cast_connected", live: netFlags.omtRunning || netFlags.ndiRunning },
            { id: "web", label: "Web & QR", icon: "public", live: web.status.enabled },
          ] as { id: OutputTab; label: string; icon: string; live: boolean }[]
        ).map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`flex items-center justify-center gap-1.5 py-2 font-body-ui text-[12px] border-b-2 transition-colors ${
                active
                  ? "border-primary text-primary font-semibold bg-surface/50"
                  : "border-transparent text-on-surface-variant hover:text-on-surface"
              }`}
            >
              <span className="material-symbols-outlined !text-[16px]">{t.icon}</span>
              <span>{t.label}</span>
              {t.live && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <div key={tab} className="motion-fade flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3">
        {tab === "displays" && (
          <>
            {ndiOmtMode ? (
              <div className="rounded-xl border border-outline-variant/70 bg-surface-container-lowest/75 p-3 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-body-ui text-[12.5px] font-semibold text-on-surface">
                        Presentation screen
                      </span>
                      <span className="px-1.5 py-0.5 rounded-full bg-primary/12 text-primary font-body-ui text-[10px] font-semibold">
                        Hidden · NDI/OMT mode
                      </span>
                    </div>
                    <p className="font-body-ui text-[11.5px] text-on-surface-variant mt-0.5 leading-snug">
                      Monitor output is paused while NDI/OMT mode runs the invisible 1920×1080 capture surface.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => (presentationActive ? void close() : void open())}
                    className={`px-3 py-1 rounded-lg font-body-ui text-[11.5px] font-semibold transition-colors ${
                      presentationActive
                        ? "bg-error/12 text-error hover:bg-error/20"
                        : "btn-primary"
                    }`}
                  >
                    {presentationActive ? "Stop virtual live" : "Go Live (invisible)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void setNdiOmtMode(false)}
                    className="px-3 py-1 rounded-lg ctl font-body-ui text-[11.5px] font-medium text-on-surface"
                  >
                    Switch to screen window
                  </button>
                </div>
              </div>
            ) : (
              <>
              <DisplayCard
                title="Presentation screen"
                subtitle="Main projector or congregation display"
                active={presentationActive}
                closeLabel="Stop"
                onClose={() => void close()}
                monitors={monitors}
                isSelected={(m) => m.index === target?.index}
                onPick={(m) => void open(m.index)}
              />
              <label className="flex items-start justify-between gap-3 rounded-xl border border-outline-variant/70 bg-surface-container-lowest/75 px-3 py-2.5 cursor-pointer">
                <span>
                  <span className="block font-body-ui text-[12.5px] font-semibold text-on-surface">Fill the whole display</span>
                  <span className="block font-body-ui text-[11px] text-on-surface-variant mt-0.5 leading-snug">
                    Turn off to use an ordinary window, for example to capture it in OBS. The display this console is on always gets a window.
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={!windowed}
                  onChange={(e) => setWindowed(!e.target.checked)}
                  className="accent-primary mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
                />
              </label>
              </>
            )}
            <DisplayCard
              title="Stage display"
              subtitle="Confidence monitor for the worship team"
              active={stage.active}
              closeLabel="Close"
              onClose={() => void stage.close()}
              monitors={monitors}
              isSelected={() => false}
              onPick={(m) => void stage.open(m.index)}
            />
            <LogoCard />
          </>
        )}

        {tab === "broadcast" && (
          <>
            <label className="flex items-start justify-between gap-3 rounded-xl border border-outline-variant/70 bg-surface-container-lowest/75 px-3 py-2.5 cursor-pointer">
              <div>
                <span className="block font-body-ui text-[12.5px] font-semibold text-on-surface">
                  Use NDI / OMT mode (invisible output)
                </span>
                <span className="block font-body-ui text-[11px] text-on-surface-variant mt-0.5 leading-snug">
                  Stops the visible presentation window and captures 1920×1080 invisibly in the background.
                </span>
              </div>
              <input
                type="checkbox"
                checked={ndiOmtMode}
                onChange={(e) => void setNdiOmtMode(e.target.checked)}
                className="accent-primary mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
              />
            </label>
            <NetworkOutputs
              onStatusChange={setNetFlags}
              onOpenPresentation={() => open()}
            />
          </>
        )}

        {tab === "web" && (
          <div className="rounded-xl border border-outline-variant/70 bg-surface-container-lowest/75 p-3 space-y-3">
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <div>
                <span className="block font-body-ui text-[13px] font-semibold text-on-surface">
                  Serve output as a web page
                </span>
                <span className="block font-body-ui text-[11.5px] text-on-surface-variant mt-0.5">
                  Browser Source for OBS/vMix (1920×1080) and phone follow-along QR.
                </span>
              </div>
              <input
                type="checkbox"
                checked={web.status.enabled}
                disabled={web.busy}
                onChange={(e) => void web.setEnabled(e.target.checked)}
                className="accent-primary mt-1 h-4 w-4 shrink-0 cursor-pointer"
              />
            </label>

            {web.status.enabled && (
              <div className="space-y-2.5 pt-2 border-t border-outline-variant/50">
                <LinkRow label="Output" url={web.status.output_url} />
                <LinkRow
                  label="Transparent overlay"
                  url={web.status.alpha_url}
                  hint="Text only, for keying over live camera video."
                />
                <LinkRow label="Stage display" url={web.status.stage_url} />
                <LinkRow
                  label="Member Follow-Along (QR)"
                  url={web.status.companion_url}
                  hint="Read-only link for congregants on sanctuary Wi-Fi."
                />
                {web.status.companion_qr_svg && (
                  <div className="flex justify-center pt-1">
                    <img
                      src={`data:image/svg+xml;utf8,${encodeURIComponent(web.status.companion_qr_svg)}`}
                      alt="QR code for Member Follow-Along"
                      className="h-28 w-28 rounded-lg bg-white p-1.5 border border-outline-variant/60"
                    />
                  </div>
                )}
                <p className="font-body-ui text-[11px] text-on-surface-variant leading-relaxed">
                  Unencrypted local link — use on a trusted network. Use <code className="font-metadata-mono">localhost</code> if OBS runs on this same PC.
                </p>
                <button
                  type="button"
                  onClick={() => void web.resetAccess()}
                  disabled={web.busy}
                  className="w-full h-8 rounded-lg ctl font-body-ui text-[12px] font-medium text-on-surface disabled:opacity-40"
                >
                  Reset access links
                </button>
              </div>
            )}
            {web.error && (
              <p className="font-body-ui text-[12px] text-error" role="alert">
                {web.error}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Monitor picker card shared by Presentation screen and Stage display. */
function DisplayCard({
  title,
  subtitle,
  active,
  closeLabel,
  onClose,
  monitors,
  isSelected,
  onPick,
}: {
  title: string;
  subtitle: string;
  active: boolean;
  closeLabel: string;
  onClose: () => void;
  monitors: Props["output"]["monitors"];
  isSelected: (m: Props["output"]["monitors"][number]) => boolean;
  onPick: (m: Props["output"]["monitors"][number]) => void;
}) {
  return (
    <div className="rounded-xl border border-outline-variant/70 bg-surface-container-lowest/75 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-outline-variant/50 bg-surface-container-low/40">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-body-ui text-[12.5px] font-semibold text-on-surface">{title}</span>
            <span
              className={`px-1.5 py-0.5 rounded-full font-body-ui text-[10px] font-semibold ${
                active
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-surface-container text-on-surface-variant"
              }`}
            >
              {active ? "Open" : "Closed"}
            </span>
          </div>
          <p className="font-body-ui text-[11px] text-on-surface-variant">{subtitle}</p>
        </div>
        {active && (
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 rounded-lg bg-error/12 text-error hover:bg-error/20 font-body-ui text-[11.5px] font-semibold shrink-0 transition-colors"
          >
            {closeLabel}
          </button>
        )}
      </div>

      {monitors.length === 0 ? (
        <div className="px-3 py-2.5 font-body-ui text-[12px] text-on-surface-variant">No displays detected</div>
      ) : (
        <div className="divide-y divide-outline-variant/40">
          {monitors.map((m) => {
            const selected = isSelected(m);
            return (
              <button
                key={m.index}
                type="button"
                onClick={() => onPick(m)}
                className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 font-body-ui text-[12.5px] transition-colors ${
                  selected ? "bg-primary/8 text-primary font-semibold" : "text-on-surface hover:bg-surface-container-low"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${selected ? "bg-emerald-500" : "bg-outline-variant"}`} />
                  <span className="truncate">{m.name ?? `Display ${m.index + 1}`}</span>
                </span>
                <span className="flex items-center gap-1.5 shrink-0 font-metadata-mono text-[11px] text-on-surface-variant">
                  {m.is_console && (
                    <span className="px-1.5 py-0.5 rounded bg-surface-container font-body-ui text-[10px] font-medium">
                      This screen
                    </span>
                  )}
                  <span>{m.width}×{m.height}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Chooses the picture the LOGO button shows. */
function LogoCard() {
  const logoImage = useAppStore((s) => s.logoImage);
  const setLogoImage = useAppStore((s) => s.setLogoImage);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function choose(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      // Saved on this computer beside other settings, which have limited room.
      const image = await fileToBackgroundDataUrl(file, 1280, 600_000);
      if (!setLogoImage(image)) setError("The logo could not be saved. Try a smaller picture.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That picture could not be read.");
    }
  }

  return (
    <div className="rounded-xl border border-outline-variant/70 bg-surface-container-lowest/75 px-3 py-2.5">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-[71px] shrink-0 items-center justify-center rounded bg-black p-1">
          {logoImage && <img src={logoImage} alt="Your logo" className="max-h-full max-w-full object-contain" />}
        </div>
        <div className="min-w-0 flex-1">
          <span className="block font-body-ui text-[12.5px] font-semibold text-on-surface">Logo</span>
          <span className="block font-body-ui text-[11px] text-on-surface-variant">Shown on black by the LOGO button</span>
        </div>
        {logoImage && (
          <button type="button" onClick={() => setLogoImage(null)} className="ghost shrink-0 rounded-lg px-2 py-1 font-body-ui text-[11.5px] text-on-surface-variant">Remove</button>
        )}
        <button type="button" onClick={() => input.current?.click()} className="ctl shrink-0 rounded-lg px-2.5 py-1 font-body-ui text-[11.5px] font-medium text-on-surface">
          {logoImage ? "Change" : "Choose"}
        </button>
        <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      {error && <p role="alert" className="mt-1.5 font-body-ui text-[11.5px] text-error">{error}</p>}
    </div>
  );
}

/** A link that selects itself on focus, with a Copy button. */
function LinkRow({ label, url, hint }: { label: string; url: string | null; hint?: string }) {
  const [copied, setCopied] = useState(false);
  if (!url) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url!);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: the field is still selectable */
    }
  }
  return (
    <div>
      <span className="field-label">{label}</span>
      <div className="flex gap-1.5">
        <input
          readOnly
          value={url}
          aria-label={`${label} link`}
          onFocus={(e) => e.currentTarget.select()}
          className="field-input font-metadata-mono !text-[11px] min-w-0 flex-1 !h-8"
        />
        <button
          type="button"
          onClick={() => void copy()}
          className="shrink-0 px-2.5 h-8 rounded-lg ctl font-body-ui text-[11.5px] font-medium text-on-surface"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {hint && <p className="mt-0.5 font-body-ui text-[11px] text-on-surface-variant">{hint}</p>}
    </div>
  );
}
