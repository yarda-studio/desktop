import { useEffect, useMemo, useRef, useState } from "react";
import { useAssistantDock } from "../../components/aiSearch/assistantDockStore.ts";
import {
  useLiveListenStore,
  type DetectionMode,
  type TranscriptHighlight,
} from "./liveListenStore.ts";
import { parseSpokenScripture } from "./spokenRefParser.ts";
import type { DetectedPassage } from "./sermonEngine.ts";
import {
  formatNdiDeviceId,
  formatOmtDeviceId,
  isNdiDeviceId,
  isOmtDeviceId,
  subscribeAudioDeviceChanges,
  type ChannelMode,
} from "./audioCapture.ts";
import type { SttMode } from "./sttClient.ts";

const COMMON_STRONGS_CUE_MAP: Record<string, string> = {
  agape: "G26",
  phileo: "G5368",
  eros: "G204",
  logos: "G3056",
  rhema: "G4487",
  charis: "G5485",
  pistis: "G4102",
  pneuma: "G4151",
  kairos: "G2540",
  chronos: "G5550",
  dunamis: "G1411",
  kenosis: "G2758",
  metanoia: "G3341",
  sozo: "G4982",
  chesed: "H2617",
  hesed: "H2617",
  shalom: "H7965",
  ruach: "H7307",
  kavod: "H3519",
  emunah: "H530",
  torah: "H8451",
  elohim: "H430",
  yahweh: "H3068",
  adonai: "H136",
};

function formatRef(d: DetectedPassage): string {
  return d.endVerse && d.endVerse > d.verse
    ? `${d.book} ${d.chapter}:${d.verse}–${d.endVerse}`
    : `${d.book} ${d.chapter}:${d.verse}`;
}

function sourceLabel(d: DetectedPassage): string {
  switch (d.source) {
    case "spoken_ref":
      return d.supersedesPrevious ? "Correction" : "Spoken";
    case "local_quote":
      return "Quote";
    case "follow_along":
      return "Following";
    case "sermon_ai":
      return d.confidence === "match" ? "Match" : "Related";
  }
}

const FALLBACK_LOCAL_MODELS = [
  { id: "moonshine-small-streaming-en", label: "Moonshine Small Streaming", approx_mb: 142, downloaded: false, bytes: 0, kind: "moonshine", streaming: true },
  { id: "moonshine-medium-streaming-en", label: "Moonshine Medium Streaming", approx_mb: 257, downloaded: false, bytes: 0, kind: "moonshine", streaming: true },
  { id: "moonshine-tiny-streaming-en", label: "Moonshine Tiny Streaming", approx_mb: 45, downloaded: false, bytes: 0, kind: "moonshine", streaming: true },
  { id: "moonshine-base-en", label: "Moonshine Base", approx_mb: 141, downloaded: false, bytes: 0, kind: "moonshine", streaming: false },
  { id: "moonshine-tiny-en", label: "Moonshine Tiny", approx_mb: 44, downloaded: false, bytes: 0, kind: "moonshine", streaming: false },
  { id: "nemotron-speech-streaming-en-0.6b-560ms", label: "NVIDIA Nemotron Streaming 0.6B (560ms)", approx_mb: 662, downloaded: false, bytes: 0, kind: "nemotron", streaming: true },
  { id: "tiny.en-q5_1", label: "Whisper Tiny", approx_mb: 32, downloaded: false, bytes: 0, kind: "whisper", streaming: false },
  { id: "base.en-q5_1", label: "Whisper Base", approx_mb: 60, downloaded: false, bytes: 0, kind: "whisper", streaming: false },
  { id: "small.en-q5_1", label: "Whisper Small", approx_mb: 190, downloaded: false, bytes: 0, kind: "whisper", streaming: false },
  { id: "large-v3-turbo-q5_0", label: "Whisper Large-v3 Turbo", approx_mb: 574, downloaded: false, bytes: 0, kind: "whisper", streaming: false },
];

export function LiveListenToggleButton() {
  const dockMode = useAssistantDock((s) => s.mode);
  const panelOpen = dockMode === "listen";
  const listening = useLiveListenStore((s) => s.listening);
  const standbyArmed = useLiveListenStore((s) => s.standbyArmed);
  const paused = useLiveListenStore((s) => s.paused);
  const rmsLevel = useLiveListenStore((s) => s.rmsLevel);

  const meterPct = Math.min(100, Math.round(rmsLevel * 450));

  return (
    <button
      type="button"
      aria-pressed={panelOpen}
      onClick={() => useAssistantDock.getState().toggleTab("listen")}
      className={`shrink-0 flex items-center gap-1.5 px-2.5 h-8 rounded-lg border text-[12px] font-body-ui font-semibold transition-colors ${
        listening && !paused
          ? "border-primary/50 bg-primary/10 text-primary"
          : listening && paused
            ? "border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400"
            : standbyArmed
              ? "border-emerald-500/45 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : panelOpen
                ? "border-primary/40 bg-surface-container text-on-surface"
                : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
      }`}
      title={
        standbyArmed && !listening
          ? "Smart Listen armed: buffering last 10s in sleep mode for instant catch-up when you click Listen"
          : "Listen to the sermon and detect scriptures automatically"
      }
    >
      <span className="relative flex items-center justify-center">
        <span className="material-symbols-outlined text-[16px]">
          {listening && paused ? "mic_off" : "mic"}
        </span>
        {listening && !paused && (
          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-red-500 animate-pulse" />
        )}
        {!listening && standbyArmed && (
          <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500" />
        )}
      </span>
      <span className="hidden sm:inline">
        {listening ? (paused ? "Muted" : "Listening") : standbyArmed ? "Smart" : "Listen"}
      </span>
      {(listening || standbyArmed) && !paused && (
        <span className="hidden md:inline-flex w-6 h-1.5 rounded-full bg-surface-container-highest overflow-hidden">
          <span
            className={`h-full transition-[width] duration-75 ${standbyArmed && !listening ? "bg-emerald-500" : "bg-primary"}`}
            style={{ width: `${meterPct}%` }}
          />
        </span>
      )}
    </button>
  );
}

interface LiveListenPanelProps {
  embedded?: boolean;
  onPreview: (item: DetectedPassage) => void;
  onGoLive: (item: DetectedPassage) => void;
  onUndoLive?: () => void;
  canUndoLive?: boolean;
  onOpenStrongsNumber?: (strongsNum: string) => void;
  onAskStrongsTerm?: (term: string) => void;
}

export function LiveListenPanel({
  embedded = false,
  onPreview,
  onGoLive,
  onUndoLive,
  canUndoLive,
  onOpenStrongsNumber,
  onAskStrongsTerm,
}: LiveListenPanelProps) {
  const panelOpen = useLiveListenStore((s) => s.panelOpen);
  const listening = useLiveListenStore((s) => s.listening);
  const starting = useLiveListenStore((s) => s.starting);
  const paused = useLiveListenStore((s) => s.paused);
  const smartListen = useLiveListenStore((s) => s.smartListen);
  const standbyArmed = useLiveListenStore((s) => s.standbyArmed);
  const recording10s = useLiveListenStore((s) => s.recording10s);
  const recording10sRemaining = useLiveListenStore((s) => s.recording10sRemaining);
  const sttMode = useLiveListenStore((s) => s.sttMode);
  const activeProvider = useLiveListenStore((s) => s.activeProvider);
  const providerNote = useLiveListenStore((s) => s.providerNote);
  const deviceId = useLiveListenStore((s) => s.deviceId);
  const devices = useLiveListenStore((s) => s.devices);
  const channelMode = useLiveListenStore((s) => s.channelMode);
  const omtAvailable = useLiveListenStore((s) => s.omtAvailable);
  const omtDownloadSupported = useLiveListenStore((s) => s.omtDownloadSupported);
  const omtInstalling = useLiveListenStore((s) => s.omtInstalling);
  const omtInstallProgress = useLiveListenStore((s) => s.omtInstallProgress);
  const omtSources = useLiveListenStore((s) => s.omtSources);
  const omtManualAddress = useLiveListenStore((s) => s.omtManualAddress);
  const ndiSources = useLiveListenStore((s) => s.ndiSources);
  const monitorEnabled = useLiveListenStore((s) => s.monitorEnabled);
  const monitorVolume = useLiveListenStore((s) => s.monitorVolume);
  const detectionMode = useLiveListenStore((s) => s.detectionMode);
  const followAlong = useLiveListenStore((s) => s.followAlong);
  const rmsLevel = useLiveListenStore((s) => s.rmsLevel);
  const transcriptEntries = useLiveListenStore((s) => s.transcriptEntries);
  const interimText = useLiveListenStore((s) => s.interimText);
  const notificationItem = useLiveListenStore((s) => s.notificationItem);
  const strongsCue = useLiveListenStore((s) => s.strongsCue);
  const localSttStatus = useLiveListenStore((s) => s.localSttStatus);
  const downloadingModel = useLiveListenStore((s) => s.downloadingModel);
  const downloadingModelId = useLiveListenStore((s) => s.downloadingModelId);
  const downloadProgress = useLiveListenStore((s) => s.downloadProgress);
  const error = useLiveListenStore((s) => s.error);

  const setPanelOpen = useLiveListenStore((s) => s.setPanelOpen);
  const setSttMode = useLiveListenStore((s) => s.setSttMode);
  const setDeviceId = useLiveListenStore((s) => s.setDeviceId);
  const setChannelMode = useLiveListenStore((s) => s.setChannelMode);
  const setMonitorEnabled = useLiveListenStore((s) => s.setMonitorEnabled);
  const setMonitorVolume = useLiveListenStore((s) => s.setMonitorVolume);
  const installOmtRuntime = useLiveListenStore((s) => s.installOmtRuntime);
  const setDetectionMode = useLiveListenStore((s) => s.setDetectionMode);
  const dismissNotification = useLiveListenStore((s) => s.dismissNotification);
  const setFollowAlong = useLiveListenStore((s) => s.setFollowAlong);
  const setSmartListen = useLiveListenStore((s) => s.setSmartListen);
  const start = useLiveListenStore((s) => s.start);
  const stop = useLiveListenStore((s) => s.stop);
  const capture10sAndSearch = useLiveListenStore((s) => s.capture10sAndSearch);
  const togglePause = useLiveListenStore((s) => s.togglePause);
  const clearDetections = useLiveListenStore((s) => s.clearDetections);
  const refreshDevices = useLiveListenStore((s) => s.refreshDevices);
  const downloadLocalModel = useLiveListenStore((s) => s.downloadLocalModel);

  useEffect(() => {
    const st = useLiveListenStore.getState();
    if (embedded) {
      void st.refreshDevices(true);
      void st.refreshLocalSttStatus();
      void st.armStandbyIfEnabled();
    }
    return subscribeAudioDeviceChanges(() => {
      void useLiveListenStore.getState().refreshDevices(true);
    });
  }, [embedded]);

  if (!embedded && !panelOpen) return null;

  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const [clickedHighlights, setClickedHighlights] = useState<Record<string, "preview" | "live">>({});
  const [showControls, setShowControls] = useState(false);

  // Automatically collapse settings drawer when starting live listening so the transcript stays visible.
  useEffect(() => {
    if (listening) {
      setShowControls(false);
    }
  }, [listening]);

  const meterPct = Math.min(100, Math.round(rmsLevel * 450));
  const activeEngineLabel =
    activeProvider === "engine_hosted"
      ? "Engine"
      : activeProvider === "cloud"
        ? "Cloud"
        : activeProvider === "engine_local"
          ? "Local Engine"
          : localSttStatus?.nemotron_ready &&
              localSttStatus?.model_id === "nemotron-speech-streaming-en-0.6b-560ms"
            ? "Nemotron"
            : localSttStatus?.moonshine_ready
              ? "Moonshine"
              : localSttStatus?.nemotron_ready
                ? "Nemotron"
                : activeProvider
                  ? "Whisper"
                  : null;
  const showLocalSetup =
    localSttStatus &&
    !localSttStatus.ready &&
    (sttMode === "local" || (!activeProvider && error));

  const interimHighlights = useMemo<TranscriptHighlight[]>(() => {
    const trimmed = interimText.trim();
    if (!trimmed) return [];
    const parsed = parseSpokenScripture(trimmed);
    if (!parsed.ref || parsed.matchStart === undefined || parsed.matchEnd === undefined) {
      return [];
    }
    const leadOffset = interimText.indexOf(trimmed);
    const start = leadOffset >= 0 ? parsed.matchStart + leadOffset : parsed.matchStart;
    const end = leadOffset >= 0 ? parsed.matchEnd + leadOffset : parsed.matchEnd;
    if (end <= start || end > interimText.length) return [];
    return [
      {
        id: `interim-${parsed.ref.book}-${parsed.ref.chapter}-${parsed.ref.verse}`,
        start,
        end,
        passage: {
          id: `interim-${parsed.ref.book}-${parsed.ref.chapter}-${parsed.ref.verse}`,
          book: parsed.ref.book,
          chapter: parsed.ref.chapter,
          verse: parsed.ref.verse,
          endVerse: parsed.ref.endVerse,
          source: "spoken_ref",
          confidence: "related",
          supersedesPrevious: parsed.isCorrection,
          detectedAtMs: Date.now(),
          matchedText: parsed.matchedText,
          matchStart: start,
          matchEnd: end,
          sourceUtteranceText: interimText,
        },
      },
    ];
  }, [interimText]);

  const hasHighlights =
    transcriptEntries.some((entry) => entry.highlights.length > 0) || interimHighlights.length > 0;

  useEffect(() => {
    const el = transcriptScrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [transcriptEntries, interimText]);

  const markHighlightAction = (highlightId: string, action: "preview" | "live") => {
    setClickedHighlights((prev) =>
      prev[highlightId] === action ? prev : { ...prev, [highlightId]: action },
    );
  };

  const renderHighlightedSegments = (
    text: string,
    highlights: TranscriptHighlight[],
    isInterim = false,
  ) => {
    if (highlights.length === 0) {
      return <span className={isInterim ? "italic opacity-75" : undefined}>{text}</span>;
    }

    const nodes: React.ReactNode[] = [];
    let cursor = 0;

    for (const h of highlights) {
      if (h.start > cursor) {
        nodes.push(
          <span key={`plain-${cursor}`} className={isInterim ? "italic opacity-75" : undefined}>
            {text.slice(cursor, h.start)}
          </span>,
        );
      }

      const slice = text.slice(h.start, h.end);
      const refLabel = formatRef(h.passage);
      const badge = sourceLabel(h.passage);
      const isSpokenRef = h.passage.source === "spoken_ref";
      const clickedAction = clickedHighlights[h.id];

      nodes.push(
        <span
          key={h.id}
          role="button"
          tabIndex={0}
          onClick={(e) => {
            if (e.detail === 1) {
              markHighlightAction(h.id, "preview");
              onPreview(h.passage);
            }
          }}
          onDoubleClick={() => {
            markHighlightAction(h.id, "live");
            onGoLive(h.passage);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              if (e.shiftKey) {
                markHighlightAction(h.id, "live");
                onGoLive(h.passage);
              } else {
                markHighlightAction(h.id, "preview");
                onPreview(h.passage);
              }
            }
          }}
          title={`${refLabel} (${badge}) — Click once for Preview · Double-click for Live`}
          className={`inline cursor-pointer select-none rounded transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 ${
            isSpokenRef
              ? `${isInterim ? "italic " : ""}border-b border-dotted border-primary/65 text-primary hover:bg-primary/10 px-0.5`
              : "italic hover:underline decoration-on-surface-variant/60 underline-offset-2"
          }${clickedAction === "live" ? " font-semibold underline decoration-primary" : clickedAction === "preview" ? " underline decoration-primary/70" : ""}`}
        >
          {slice}
        </span>,
      );

      cursor = Math.max(cursor, h.end);
    }

    if (cursor < text.length) {
      nodes.push(
        <span key={`plain-tail-${cursor}`} className={isInterim ? "italic opacity-75" : undefined}>
          {text.slice(cursor)}
        </span>,
      );
    }

    return nodes;
  };

  const handleStrongsClick = () => {
    if (!strongsCue) return;
    const mapped = COMMON_STRONGS_CUE_MAP[strongsCue.toLowerCase()];
    if (mapped && onOpenStrongsNumber) {
      onOpenStrongsNumber(mapped);
    } else if (onAskStrongsTerm) {
      onAskStrongsTerm(`What does the biblical word "${strongsCue}" mean in Scripture?`);
    }
  };

  const hasStatusStrip =
    listening ||
    standbyArmed ||
    monitorEnabled ||
    isOmtDeviceId(deviceId) ||
    isNdiDeviceId(deviceId);

  return (
    <div
      className={
        embedded
          ? "ll-wrap flex-1 min-h-0 overflow-hidden px-[var(--c-list-pad,12px)] py-[var(--c-list-pad,12px)] flex flex-col gap-[var(--c-list-gap,8px)]"
          : "ll-wrap shrink-0 border-b border-outline-variant/50 bg-surface-container-low/90 px-3 py-2 flex flex-col gap-1.5"
      }
    >
      {/* ── Primary Compact Bar ── */}
      <div className="ll-bar shrink-0">
        <div className="ll-primary">
          <button
            type="button"
            onClick={() => (listening ? void stop() : void start())}
            disabled={starting}
            className={`ll-start-btn flex items-center gap-1.5 px-2.5 h-7 !min-h-0 rounded-md font-body-ui !text-[12px] font-bold whitespace-nowrap transition-colors disabled:opacity-50 shrink-0 ${
              listening
                ? "bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/40 hover:bg-red-500/20"
                : "btn-primary"
            }`}
          >
            <span className="material-symbols-outlined text-[15px]">
              {listening ? "stop_circle" : "mic"}
            </span>
            <span>{starting ? "Connecting..." : listening ? "Stop" : "Start Listening"}</span>
          </button>

          {(!listening || recording10s) && (
            <button
              type="button"
              onClick={() => void capture10sAndSearch()}
              disabled={starting}
              className={`flex items-center gap-1 px-2 h-7 rounded-md border font-body-ui text-[11.5px] font-semibold whitespace-nowrap transition-colors disabled:opacity-50 shrink-0 ${
                recording10s
                  ? "border-primary/60 bg-primary/15 text-primary animate-pulse"
                  : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
              }`}
              title="Listen for up to 10 seconds (or check the last 10 seconds) to quickly find a verse"
            >
              <span className="material-symbols-outlined text-[14px]">
                {recording10s ? "manage_search" : "timer_10"}
              </span>
              <span>{recording10s ? `Find (${recording10sRemaining}s)` : "10s"}</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => void setMonitorEnabled(!monitorEnabled)}
          className={`ll-monitor flex items-center justify-center gap-1 h-7 rounded-md border font-body-ui text-[11.5px] font-semibold whitespace-nowrap transition-colors shrink-0 ${
            monitorEnabled
              ? "border-primary/50 bg-primary/12 text-primary"
              : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
          }`}
          aria-pressed={monitorEnabled}
          aria-label={monitorEnabled ? "Mute audio monitoring" : "Monitor incoming audio"}
          title={
            monitorEnabled
              ? "Audio monitoring ON — click to mute local playback"
              : "Monitor incoming audio through your speakers or headphones"
          }
        >
          <span className="material-symbols-outlined text-[14px]">
            {monitorEnabled ? "headphones" : "headset_off"}
          </span>
          <span className="ll-monitor-label">Monitor</span>
        </button>

        <div className="ll-utils shrink-0">
          {canUndoLive && onUndoLive && (
            <button
              type="button"
              onClick={onUndoLive}
              aria-label="Revert the previous Live verse"
              className="flex items-center justify-center gap-1 min-w-7 px-1.5 h-7 rounded-md border border-outline-variant/60 ctl text-on-surface font-body-ui text-[11px] font-semibold whitespace-nowrap"
              title="Revert the previous Live verse"
            >
              <span className="material-symbols-outlined text-[14px]">undo</span>
              <span className="ll-undo-label">Undo</span>
            </button>
          )}
          {(transcriptEntries.length > 0 || strongsCue) && (
            <button
              type="button"
              aria-label="Clear live transcript and highlights"
              onClick={() => {
                setClickedHighlights({});
                clearDetections();
              }}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
              title="Clear live transcript and highlights"
            >
              <span className="material-symbols-outlined text-[15px]">cleaning_services</span>
            </button>
          )}
          <button
            type="button"
            aria-expanded={showControls}
            aria-label={showControls ? "Hide listen settings" : "Show listen settings"}
            onClick={() => {
              const next = !showControls;
              setShowControls(next);
              if (next) void refreshDevices(true);
            }}
            className={`w-7 h-7 flex items-center justify-center rounded-md border transition-colors ${
              showControls
                ? "border-primary/45 bg-primary/10 text-primary"
                : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
            }`}
            title={showControls ? "Hide listen settings" : "Show listen settings"}
          >
            <span className="material-symbols-outlined text-[15px]">tune</span>
          </button>
          {!embedded && (
            <button
              type="button"
              aria-label="Collapse Live Listen panel"
              onClick={() => setPanelOpen(false)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
              title="Collapse Live Listen panel"
            >
              <span className="material-symbols-outlined text-[15px]">close</span>
            </button>
          )}
        </div>
      </div>

      {/* ── Live Signal & Source Status Strip ── */}
      {hasStatusStrip && (
        <div className="shrink-0 flex items-center gap-2 min-h-[18px]">
          {(listening || standbyArmed || monitorEnabled) && (
            <div
              className="flex-1 min-w-[48px] h-1.5 rounded-full bg-surface-container-highest overflow-hidden border border-outline-variant/40"
              title={
                monitorEnabled && !listening
                  ? "Audio monitor signal level"
                  : standbyArmed && !listening
                    ? "Smart Listen sleep buffer level (active locally, 0 data sent until you click Listen)"
                    : paused
                      ? "Muted"
                      : isOmtDeviceId(deviceId)
                        ? "OMT LAN input level"
                        : isNdiDeviceId(deviceId)
                          ? "NDI LAN input level"
                          : "Microphone input level"
              }
            >
              <div
                className={`h-full transition-[width] duration-75 ${
                  paused && !monitorEnabled ? "bg-amber-500/50" : "bg-emerald-500"
                }`}
                style={{ width: `${!paused || monitorEnabled ? meterPct : 0}%` }}
              />
            </div>
          )}

          <div className="ml-auto flex items-center gap-1 shrink-0">
            {isOmtDeviceId(deviceId) && (
              <span
                className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-metadata-mono text-[10px] font-semibold uppercase shrink-0"
                title="Receiving audio over LAN via Open Media Transport (OMT)"
              >
                OMT
              </span>
            )}

            {isNdiDeviceId(deviceId) && (
              <span
                className="px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-700 dark:text-sky-300 font-metadata-mono text-[10px] font-semibold uppercase shrink-0"
                title="Receiving audio over LAN via NDI"
              >
                NDI
              </span>
            )}

            {listening && activeEngineLabel && (
              <span
                className="px-1.5 py-0.5 rounded bg-primary/10 text-primary font-metadata-mono text-[10px] font-semibold uppercase shrink-0"
                title={`Active speech engine: ${activeEngineLabel}`}
              >
                {activeEngineLabel}
              </span>
            )}
          </div>
        </div>
      )}

      {/* ── Collapsible Settings & Audio Controls ── */}
      <div
        className="shrink-0 motion-collapse"
        data-open={showControls}
        aria-hidden={!showControls}
      >
        <div className="motion-collapse-body">
          <div className="pt-1.5 pb-1 border-t border-outline-variant/50 max-h-[45vh] overflow-y-auto flex flex-wrap items-center gap-1.5">
            {listening && !recording10s && (
              <button
                type="button"
                tabIndex={showControls ? 0 : -1}
                onClick={() => void capture10sAndSearch()}
                disabled={starting}
                className="flex items-center gap-1 px-2 h-7 rounded-md border border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface font-body-ui text-[11.5px] font-semibold transition-colors disabled:opacity-50"
                title="Search the last 10 seconds to quickly find a verse"
              >
                <span className="material-symbols-outlined text-[14px]">timer_10</span>
                <span>Search Last 10s</span>
              </button>
            )}

            {listening && (
              <button
                type="button"
                tabIndex={showControls ? 0 : -1}
                onClick={togglePause}
                className={`flex items-center gap-1 px-2 h-7 rounded-md border font-body-ui text-[11.5px] font-semibold transition-colors ${
                  paused
                    ? "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
                }`}
                title="Mute detection during worship songs without losing your connection"
              >
                <span className="material-symbols-outlined text-[14px]">
                  {paused ? "music_off" : "music_note"}
                </span>
                <span>{paused ? "Resume" : "Worship Mute"}</span>
              </button>
            )}

            <button
              type="button"
              tabIndex={showControls ? 0 : -1}
              onClick={() => void setSmartListen(!smartListen)}
              className={`flex items-center gap-1 px-2 h-7 rounded-md border font-body-ui text-[11.5px] font-semibold transition-colors ${
                smartListen
                  ? "border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                  : "border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface"
              }`}
              title="Smart Listen: silently records a rolling 10-second sleep buffer on-device (nothing leaves your device until you click Start Listening) so it catches what was just said before you clicked."
            >
              <span className="material-symbols-outlined text-[14px]">history</span>
              <span>
                {smartListen && standbyArmed && !listening ? "Smart · 10s Ready" : "Smart Listen"}
              </span>
            </button>

            <select
              aria-label="Speech recognition engine"
              tabIndex={showControls ? 0 : -1}
              value={sttMode}
              disabled={listening}
              onChange={(e) => setSttMode(e.target.value as SttMode)}
              className="h-7 min-w-0 max-w-full flex-1 basis-36 px-2 rounded-md border border-outline-variant/60 bg-surface text-on-surface font-body-ui text-[11.5px] disabled:opacity-60"
            >
              <option value="auto">Auto (Engine + Offline)</option>
              <option value="cloud">Hosted Engine / Cloud</option>
              <option value="local">Offline Moonshine / Whisper</option>
            </select>

            {activeProvider && (
              <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary font-metadata-mono text-[10.5px] font-semibold uppercase">
                {activeProvider === "engine_hosted"
                  ? "Engine"
                  : activeProvider === "cloud"
                    ? "Cloud"
                    : activeProvider === "engine_local"
                      ? "Local Engine"
                      : localSttStatus?.nemotron_ready
                        ? "Nemotron"
                        : localSttStatus?.moonshine_ready
                          ? "Moonshine"
                          : "Whisper"}
              </span>
            )}

            <select
              aria-label="Audio input device"
              tabIndex={showControls ? 0 : -1}
              value={deviceId}
              disabled={listening}
              onChange={(e) => setDeviceId(e.target.value)}
              className="h-7 min-w-0 max-w-full flex-1 basis-32 px-2 rounded-md border border-outline-variant/60 bg-surface text-on-surface font-body-ui text-[11.5px] truncate disabled:opacity-60"
            >
              <option value="">Default Input</option>
              {devices.length > 0 && (
                <optgroup label="Microphones &amp; Soundboard">
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {(omtSources.length > 0 || omtManualAddress) && (
                <optgroup label="OMT Network Audio (LAN)">
                  {omtSources.map((src) => (
                    <option key={`omt:${src}`} value={formatOmtDeviceId(src)}>
                      OMT: {src}
                    </option>
                  ))}
                  {omtManualAddress && !omtSources.includes(omtManualAddress) && (
                    <option value={formatOmtDeviceId(omtManualAddress)}>
                      OMT: {omtManualAddress}
                    </option>
                  )}
                </optgroup>
              )}
              {ndiSources.length > 0 && (
                <optgroup label="NDI Network Audio (LAN)">
                  {ndiSources.map((src) => (
                    <option key={`ndi:${src}`} value={formatNdiDeviceId(src)}>
                      NDI: {src}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <button
              type="button"
              tabIndex={showControls ? 0 : -1}
              disabled={listening}
              onClick={() => void refreshDevices(true, true)}
              className="w-7 h-7 flex items-center justify-center rounded-md border border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface disabled:opacity-50 shrink-0"
              title="Refresh microphones, OMT, and NDI LAN audio sources"
              aria-label="Refresh audio inputs"
            >
              <span className="material-symbols-outlined text-[15px]">refresh</span>
            </button>

            {!omtAvailable && omtDownloadSupported && (
              <button
                type="button"
                tabIndex={showControls ? 0 : -1}
                disabled={omtInstalling}
                onClick={() => void installOmtRuntime()}
                className="flex items-center gap-1 px-2 h-7 rounded-md border border-outline-variant/60 ctl text-on-surface-variant hover:text-on-surface font-body-ui text-[11px] font-semibold disabled:opacity-50 shrink-0"
                title="Download and enable Open Media Transport (OMT) LAN audio receiving"
              >
                <span className="material-symbols-outlined text-[14px]">lan</span>
                <span>
                  {omtInstalling
                    ? `OMT ${omtInstallProgress?.percent ?? 0}%`
                    : "Enable OMT"}
                </span>
              </button>
            )}

            <label
              className="flex items-center gap-1.5 px-2 h-7 rounded-md border border-outline-variant/60 bg-surface text-on-surface-variant font-body-ui text-[11px] shrink-0"
              title="Audio monitor playback volume"
            >
              <span className="material-symbols-outlined text-[14px]">volume_up</span>
              <input
                type="range"
                tabIndex={showControls ? 0 : -1}
                min={0}
                max={100}
                value={Math.round(monitorVolume * 100)}
                onChange={(e) => setMonitorVolume(Number(e.target.value) / 100)}
                aria-label="Monitor volume"
                className="w-16 accent-primary cursor-pointer"
              />
            </label>

            <select
              aria-label="Soundboard channel"
              tabIndex={showControls ? 0 : -1}
              value={channelMode}
              onChange={(e) => setChannelMode(e.target.value as ChannelMode)}
              className="h-7 px-1.5 rounded-md border border-outline-variant/60 bg-surface text-on-surface font-body-ui text-[11.5px]"
              title="Soundboard stereo split: pick Mix, Left, or Right channel"
            >
              <option value="mix">Mix</option>
              <option value="left">Ch L</option>
              <option value="right">Ch R</option>
            </select>

            <button
              type="button"
              tabIndex={showControls ? 0 : -1}
              onClick={() => setFollowAlong(!followAlong)}
              className={`px-2 h-7 rounded-md border font-body-ui text-[11.5px] font-semibold transition-colors ${
                followAlong
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-outline-variant/60 ctl text-on-surface-variant"
              }`}
              title="Step split parts and verses automatically as the preacher reads"
            >
              Follow
            </button>

            <select
              aria-label="Verse detection action"
              tabIndex={showControls ? 0 : -1}
              value={detectionMode}
              onChange={(e) => setDetectionMode(e.target.value as DetectionMode)}
              className="h-7 px-2 rounded-md border border-outline-variant/60 bg-surface text-on-surface font-body-ui text-[11.5px]"
              title="Notification First shows an alert without moving screens. Preview First stages matches in Preview. Auto-Live sends verified matches live."
            >
              <option value="notify">Notify First</option>
              <option value="preview">Preview First</option>
              <option value="auto_live">Auto-Live ON</option>
            </select>
          </div>
        </div>
      </div>

      {providerNote && !error && (
        <p className="shrink-0 text-[11px] font-body-ui text-on-surface-variant leading-snug px-0.5">
          {providerNote}
        </p>
      )}

      {/* ── Error Banner ── */}
      {error && (
        <div className="shrink-0 text-[11.5px] font-body-ui px-2.5 py-1.5 rounded-md border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300">
          <span className="break-words leading-snug">{error}</span>
        </div>
      )}

      {showLocalSetup && localSttStatus && (() => {
        const models = localSttStatus.available_models.length > 0
          ? localSttStatus.available_models
          : FALLBACK_LOCAL_MODELS;
        const supportsMoonshine = localSttStatus.moonshine_platform_supported !== false;
        const visibleModels = supportsMoonshine
          ? models.filter((m) => m.kind === "moonshine" || m.id.startsWith("moonshine-"))
          : models.filter((m) => m.kind !== "moonshine" && !m.id.startsWith("moonshine-"));
        return (
          <div className="text-[11.5px] font-body-ui px-2.5 py-2 rounded-md border border-outline-variant/60 bg-surface flex flex-col gap-1.5">
            <span className="text-on-surface-variant leading-snug">
              {supportsMoonshine
                ? "Pick ONE offline Moonshine model (recommended: Small Streaming ~142 MB for live word-by-word preaching):"
                : localSttStatus.binary_path
                  ? "Pick ONE offline Whisper model to transcribe without internet:"
                  : "Pick ONE offline Whisper model and configure whisper-cli in Settings → Live Listen:"}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {visibleModels.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={downloadingModel || m.downloaded}
                  onClick={() => void downloadLocalModel(m.id)}
                  className="px-2 py-0.5 rounded border border-primary/40 bg-primary/10 text-primary font-semibold disabled:opacity-50"
                >
                  {downloadingModel && downloadingModelId === m.id
                    ? downloadProgress?.model_id === m.id && downloadProgress.total_bytes > 0
                      ? `Downloading ${downloadProgress.percent}%`
                      : "Downloading..."
                    : m.downloaded
                      ? `${m.label} ready`
                      : `Download ${m.label} (${m.approx_mb} MB)`}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-on-surface-variant">
              Only one speech model runs at a time. Optional Paraphrase Pack (~67 MB) is in Settings → Live Listen.
            </span>
          </div>
        );
      })()}

      {/* ── Non-intrusive Scripture Notification Banner (Notification-First default) ── */}
      {notificationItem && detectionMode === "notify" && (
        <div className="shrink-0 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-primary/40 bg-primary/10 text-on-surface font-body-ui text-[12px]">
          <div className="min-w-0 flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[15px] text-primary shrink-0">
              notifications_active
            </span>
            <span className="font-bold truncate">{formatRef(notificationItem)}</span>
            <span className="px-1.5 py-px rounded bg-surface/80 text-on-surface-variant text-[10.5px] font-medium shrink-0">
              {sourceLabel(notificationItem)}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                onPreview(notificationItem);
                dismissNotification();
              }}
              className="px-2 py-0.5 rounded bg-surface border border-outline-variant/70 hover:border-primary/60 text-[11px] font-semibold text-on-surface"
            >
              Preview
            </button>
            <button
              type="button"
              onClick={() => {
                onGoLive(notificationItem);
                dismissNotification();
              }}
              className="px-2 py-0.5 rounded btn-primary text-[11px] font-semibold"
            >
              Go Live
            </button>
            <button
              type="button"
              aria-label="Dismiss verse notification"
              onClick={dismissNotification}
              className="p-0.5 rounded text-on-surface-variant hover:text-on-surface"
            >
              <span className="material-symbols-outlined text-[14px]">close</span>
            </button>
          </div>
        </div>
      )}

      {/* ── Live Transcript with Italics for Read Scripture ── */}
      {(embedded || listening || transcriptEntries.length > 0 || interimText || strongsCue) && (
        <div className={embedded ? "flex-1 min-h-0 flex flex-col gap-1.5" : "flex flex-col gap-1.5"}>
          <div
            ref={transcriptScrollRef}
            className={
              embedded
                ? "flex-1 min-h-0 overflow-y-auto px-3 py-2.5 rounded-lg border border-outline-variant/60 bg-surface space-y-2"
                : "max-h-36 overflow-y-auto px-3 py-2 rounded-lg border border-outline-variant/60 bg-surface space-y-2"
            }
          >
            {transcriptEntries.length === 0 && !interimText ? (
              <p className="text-[12.5px] font-body-reading italic text-on-surface-variant/75">
                {listening
                  ? "Listening for speech… Read Scripture appears in italics here."
                  : "Press Start Listening to transcribe speech and italicize read Scripture."}
              </p>
            ) : (
              <>
                {transcriptEntries.map((entry, idx) => {
                  const isLast = idx === transcriptEntries.length - 1;
                  const lastEndsSentence = /[.!?]["'”)]*$/.test(entry.text);
                  const inlineInterim = isLast && !lastEndsSentence && Boolean(interimText);
                  return (
                    <p
                      key={entry.id}
                      className="text-[13px] font-body-reading text-on-surface leading-relaxed break-words"
                    >
                      {renderHighlightedSegments(entry.text, entry.highlights, false)}
                      {inlineInterim && (
                        <>
                          {" "}
                          {renderHighlightedSegments(interimText, interimHighlights, true)}
                        </>
                      )}
                    </p>
                  );
                })}
                {interimText &&
                  (transcriptEntries.length === 0 ||
                    /[.!?]["'”)]*$/.test(transcriptEntries[transcriptEntries.length - 1].text)) && (
                    <p className="text-[13px] font-body-reading text-on-surface-variant leading-relaxed break-words">
                      {renderHighlightedSegments(interimText, interimHighlights, true)}
                    </p>
                  )}
              </>
            )}
          </div>

          {(hasHighlights || strongsCue) && (
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              {hasHighlights ? (
                <span className="text-[11px] font-body-ui text-on-surface-variant">
                  Click highlight → Preview · Double-click → Live
                </span>
              ) : (
                <span />
              )}

              {strongsCue && (
                <button
                  type="button"
                  onClick={handleStrongsClick}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-outline-variant/60 bg-surface hover:border-primary/50 text-[11.5px] font-body-ui text-on-surface"
                  title="Open lexicon note for this spoken Greek/Hebrew term"
                >
                  <span className="material-symbols-outlined text-[13px] text-primary">
                    menu_book
                  </span>
                  <span>Word study: &ldquo;{strongsCue}&rdquo;</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
