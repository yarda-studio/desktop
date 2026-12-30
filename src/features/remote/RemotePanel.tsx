import { useEffect, useRef, useState } from "react";
import type { RemoteAction } from "./api";
import { loadMidiBindings, saveMidiBindings, useMidiTriggers, type MidiBinding } from "./midiTriggers";
import { useRemoteStore } from "./remoteStore";

const TRIGGER_LABELS: Array<{ action: RemoteAction; label: string }> = [
  { action: "next", label: "Next" },
  { action: "prev", label: "Prev" },
  { action: "black", label: "Black" },
  { action: "clear", label: "Restore" },
  { action: "standby", label: "Standby" },
];

/** Dropdown from the top bar's Remote button: turn the phone remote on and pair a phone. */
export default function RemotePanel({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { status, busy, error, setEnabled, resetAccess } = useRemoteStore();
  const [showHardware, setShowHardware] = useState(false);
  const [learningAction, setLearningAction] = useState<RemoteAction | null>(null);
  const [midiBindings, setMidiBindings] = useState<MidiBinding[]>(() => loadMidiBindings());
  const midi = useMidiTriggers(learningAction, () => {
    setLearningAction(null);
    setMidiBindings(loadMidiBindings());
  });

  const triggerUrl = (action: RemoteAction): string | null => {
    if (!status.url) return null;
    try {
      const parsed = new URL(status.url);
      const token = parsed.searchParams.get("k") ?? "";
      return `${parsed.origin}/api/trigger?k=${token}&action=${action}`;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div ref={ref} role="dialog" aria-label="Phone remote" className="absolute right-0 top-full mt-1 z-50 glass rounded-xl w-[320px] max-w-[calc(100vw-1rem)] p-4 space-y-4">
      <label className="flex items-start gap-3 font-body-ui text-[13px] text-on-surface">
        <input type="checkbox" checked={status.enabled} disabled={busy} onChange={(e) => void setEnabled(e.target.checked)} className="accent-primary mt-0.5" />
        <span>
          Control from a phone on this network
          <span className="block text-[12px] text-on-surface-variant">Next / back, black, standby and the timer from a phone browser. Off until you turn it on.</span>
        </span>
      </label>

      {status.enabled && status.url && (
        <div className="space-y-3">
          {status.qr_svg && (
            <img
              src={`data:image/svg+xml;utf8,${encodeURIComponent(status.qr_svg)}`}
              alt="QR code that opens the remote on your phone"
              className="mx-auto h-[200px] w-[200px] rounded-lg bg-white"
            />
          )}
          <p className="font-body-ui text-[12px] text-on-surface-variant text-center">Scan with your phone's camera. It must be on the same Wi-Fi as this computer.</p>
          <input
            readOnly value={status.url} aria-label="Remote link"
            onFocus={(e) => e.currentTarget.select()}
            className="field-input font-metadata-mono !text-[11px]"
          />
          <p className="font-body-ui text-[12px] text-on-surface-variant leading-relaxed">
            Anyone with this link can control the screen, so don't share it. The connection isn't encrypted, so use a network you trust.
          </p>
          <button onClick={() => void resetAccess()} disabled={busy} className="w-full h-9 rounded-md ctl font-body-ui text-[13px] text-on-surface disabled:opacity-40">
            Reset link (signs out every phone)
          </button>

          <div className="pt-2 border-t border-outline-variant/50">
            <button
              type="button"
              onClick={() => setShowHardware((v) => !v)}
              className="text-[12px] font-body-ui font-semibold text-primary hover:underline"
            >
              {showHardware ? "Hide Stream Deck & MIDI triggers" : "Stream Deck / Companion / MIDI triggers"}
            </button>
            {showHardware && (
              <div className="mt-2 space-y-2 text-[11.5px] font-body-ui text-on-surface-variant">
                <p>
                  Copy any HTTP GET URL below into Elgato Stream Deck (Website) or Bitfocus Companion:
                </p>
                <div className="space-y-1">
                  {TRIGGER_LABELS.map(({ action, label }) => {
                    const url = triggerUrl(action);
                    if (!url) return null;
                    return (
                      <div key={action} className="flex items-center gap-1.5">
                        <span className="w-12 shrink-0 font-semibold text-on-surface">{label}</span>
                        <input
                          readOnly
                          value={url}
                          aria-label={`Stream Deck trigger URL for ${label}`}
                          onFocus={(e) => e.currentTarget.select()}
                          className="field-input font-metadata-mono !text-[10px] !py-1"
                        />
                      </div>
                    );
                  })}
                </div>
                {midi.supported ? (
                  <div className="pt-1.5 border-t border-outline-variant/40 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-on-surface">
                        MIDI Triggers {midi.devices.length > 0 ? `(${midi.devices[0]})` : ""}
                      </span>
                      {midiBindings.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            saveMidiBindings([]);
                            setMidiBindings([]);
                          }}
                          className="text-[10.5px] text-error hover:underline"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {TRIGGER_LABELS.map(({ action, label }) => {
                        const existing = midiBindings.find((b) => b.action === action);
                        const learning = learningAction === action;
                        return (
                          <button
                            key={action}
                            type="button"
                            onClick={() => setLearningAction(learning ? null : action)}
                            className={`px-2 py-0.5 rounded border text-[10.5px] font-metadata-mono ${
                              learning ? "border-primary bg-primary/15 text-primary" : "border-outline-variant ctl"
                            }`}
                          >
                            {learning ? `Press MIDI (${label})…` : existing ? `${label}: ${existing.label}` : `Learn ${label}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] opacity-80">
                    Use the HTTP trigger URLs above with Stream Deck or Companion on macOS.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {error && <p className="font-body-ui text-[12px] text-error" role="alert">{error}</p>}
    </div>
  );
}
