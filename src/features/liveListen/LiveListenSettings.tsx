import { useEffect, useRef, useState } from "react";
import { api, type InstalledModule, type LocalSttDownloadProgress, type LocalSttModelSummary } from "../../lib/tauri.ts";
import { useAppStore } from "../../store/app.ts";
import {
  formatNdiDeviceId,
  formatOmtDeviceId,
  isNdiDeviceId,
  isOmtDeviceId,
  subscribeAudioDeviceChanges,
  type ChannelMode,
} from "./audioCapture.ts";
import { useLiveListenStore, type DetectionMode } from "./liveListenStore.ts";
import type { SttMode } from "./sttClient.ts";

type ModelFamilyTab = "streaming" | "normal";

interface ModelPresentation {
  name: string;
  summary: string;
  badge?: string;
}

const MODEL_COPY: Record<string, ModelPresentation> = {
  "moonshine-small-streaming-en": {
    name: "Moonshine Small Streaming",
    summary: "Best balance of word-by-word speed, accuracy, and CPU load",
    badge: "Recommended",
  },
  "moonshine-medium-streaming-en": {
    name: "Moonshine Medium Streaming",
    summary: "Highest live streaming accuracy (~6.65% WER) for faster CPUs",
    badge: "Best Accuracy",
  },
  "moonshine-tiny-streaming-en": {
    name: "Moonshine Tiny Streaming",
    summary: "Ultra-lightweight live word-by-word captions for older laptops",
    badge: "Lightest",
  },
  "moonshine-base-en": {
    name: "Moonshine Base",
    summary: "Accurate sentence-level transcription & KJV chapter alignment",
    badge: "Recommended",
  },
  "moonshine-tiny-en": {
    name: "Moonshine Tiny",
    summary: "Minimal footprint sentence transcription for low-spec hardware",
    badge: "Compact",
  },
  "nemotron-speech-streaming-en-0.6b-560ms": {
    name: "NVIDIA Nemotron Streaming 0.6B",
    summary: "600M-parameter FastConformer-RNNT streaming model via Sherpa-ONNX (560ms chunks)",
    badge: "High Capacity",
  },
  "tiny.en-q5_1": {
    name: "Whisper Tiny (EN)",
    summary: "Fastest Whisper CLI fallback for unsupported CPUs",
  },
  "base.en-q5_1": {
    name: "Whisper Base (EN)",
    summary: "Balanced Whisper CLI fallback",
  },
  "small.en-q5_1": {
    name: "Whisper Small (EN)",
    summary: "Balanced offline Whisper CLI accuracy",
  },
  "large-v3-turbo-q5_0": {
    name: "Whisper Large-v3 Turbo",
    summary: "Highest offline accuracy for accents & church audio (requires whisper-cli)",
    badge: "Best Accuracy",
  },
};

function formatBytesMb(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDecimalMb(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function ModelDownloadFeedback({
  downloading,
  progress,
  error,
  formatTotal,
}: {
  downloading: boolean;
  progress: LocalSttDownloadProgress | null;
  error: string | null;
  formatTotal: (bytes: number) => string;
}) {
  const pct = progress?.percent ?? 0;
  return (
    <>
      {downloading && (
        <div className="flex flex-col gap-1 pt-0.5">
          <div className="flex items-center justify-between gap-2 text-[11px] font-body-ui text-on-surface-variant">
            <span className="truncate">{progress?.phase ?? "Downloading..."}</span>
            <span className="font-metadata-mono shrink-0">
              {progress && progress.total_bytes > 0
                ? `${formatTotal(progress.downloaded_bytes)} / ${formatTotal(progress.total_bytes)} · ${pct}%`
                : progress && progress.downloaded_bytes > 0
                  ? formatTotal(progress.downloaded_bytes)
                  : "Connecting..."}
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-surface-container overflow-hidden">
            <div
              className={`h-full rounded-full bg-primary transition-[width] duration-150 ${
                !progress || progress.total_bytes === 0 ? "animate-pulse w-1/3" : ""
              }`}
              style={
                progress && progress.total_bytes > 0
                  ? { width: `${Math.max(4, pct)}%` }
                  : undefined
              }
            />
          </div>
        </div>
      )}

      {error && (
        <p className="text-[11.5px] font-body-ui text-red-700 dark:text-red-300 leading-snug">
          Download failed: {error}
        </p>
      )}
    </>
  );
}

function OfflineModelCard({
  model,
  copy,
  isActive,
  downloadingModel,
  downloadingModelId,
  downloadProgress,
  downloadErrorModelId,
  error,
  onSelectOrDownload,
  formatTotal,
  variant = "primary",
  tabIndex,
}: {
  model: LocalSttModelSummary;
  copy: ModelPresentation | undefined;
  isActive: boolean;
  downloadingModel: boolean;
  downloadingModelId: string | null;
  downloadProgress: LocalSttDownloadProgress | null;
  downloadErrorModelId: string | null;
  error: string | null;
  onSelectOrDownload: (modelId: string) => void;
  formatTotal: (bytes: number) => string;
  variant?: "primary" | "advanced";
  tabIndex?: number;
}) {
  const isThisDownloading = downloadingModel && downloadingModelId === model.id;
  const activeProgress =
    isThisDownloading && downloadProgress?.model_id === model.id ? downloadProgress : null;
  const cardError = !downloadingModel && downloadErrorModelId === model.id ? error : null;
  const pct = activeProgress?.percent ?? 0;

  return (
    <div
      className={`flex flex-col gap-2 px-3.5 ${
        variant === "primary" ? "py-2.5" : "py-2"
      } rounded-xl border transition-colors ${
        cardError
          ? "border-red-500/45 bg-red-500/5"
          : isActive && model.downloaded
            ? "border-primary/40 bg-primary/5"
            : variant === "primary"
              ? "border-outline-variant/70 bg-surface-container-lowest"
              : "border-outline-variant/60 bg-surface-container-lowest"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`font-body-ui ${
                variant === "primary" ? "text-[13px]" : "text-[12.5px]"
              } font-semibold text-on-surface`}
            >
              {copy?.name ?? model.label}
            </span>
            {copy?.badge && (
              <span className="px-1.5 py-0.5 rounded bg-surface-container text-on-surface-variant font-body-ui text-[10.5px] font-semibold">
                {copy.badge}
              </span>
            )}
            {isActive && model.downloaded && (
              <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary font-body-ui text-[10.5px] font-bold">
                Active
              </span>
            )}
            {model.downloaded && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-body-ui text-[10.5px] font-semibold">
                Downloaded ({formatTotal(model.bytes)})
              </span>
            )}
          </div>
          <p
            className={`font-body-ui ${
              variant === "primary" ? "text-[12px]" : "text-[11.5px]"
            } text-on-surface-variant mt-0.5`}
          >
            {copy?.summary ?? model.id} ·{" "}
            <span className="font-metadata-mono text-[11px]">~{model.approx_mb} MB</span>
          </p>
        </div>

        <button
          type="button"
          tabIndex={tabIndex}
          disabled={downloadingModel}
          onClick={() => onSelectOrDownload(model.id)}
          className={`set-ctl shrink-0 disabled:opacity-50 ${
            model.downloaded && isActive
              ? "ctl text-on-surface-variant"
              : model.downloaded
                ? "ctl text-primary border border-primary/40"
                : variant === "primary"
                  ? "btn-primary"
                  : "ctl text-on-surface"
          }`}
        >
          {isThisDownloading
            ? activeProgress?.status === "extracting"
              ? "Installing..."
              : activeProgress && activeProgress.total_bytes > 0
                ? `${pct}%`
                : "Starting..."
            : cardError
              ? "Retry"
              : model.downloaded
                ? isActive
                  ? "Ready"
                  : "Use Model"
                : "Download"}
        </button>
      </div>

      <ModelDownloadFeedback
        downloading={isThisDownloading}
        progress={activeProgress}
        error={cardError}
        formatTotal={formatTotal}
      />
    </div>
  );
}

export function LiveListenSettings() {
  const sttMode = useLiveListenStore((s) => s.sttMode);
  const deviceId = useLiveListenStore((s) => s.deviceId);
  const devices = useLiveListenStore((s) => s.devices);
  const channelMode = useLiveListenStore((s) => s.channelMode);
  const omtAvailable = useLiveListenStore((s) => s.omtAvailable);
  const omtDownloadSupported = useLiveListenStore((s) => s.omtDownloadSupported);
  const omtInstalling = useLiveListenStore((s) => s.omtInstalling);
  const omtInstallProgress = useLiveListenStore((s) => s.omtInstallProgress);
  const omtSources = useLiveListenStore((s) => s.omtSources);
  const omtManualAddress = useLiveListenStore((s) => s.omtManualAddress);
  const omtError = useLiveListenStore((s) => s.omtError);
  const ndiSources = useLiveListenStore((s) => s.ndiSources);
  const monitorEnabled = useLiveListenStore((s) => s.monitorEnabled);
  const monitorVolume = useLiveListenStore((s) => s.monitorVolume);
  const rmsLevel = useLiveListenStore((s) => s.rmsLevel);
  const detectionMode = useLiveListenStore((s) => s.detectionMode);
  const smartListen = useLiveListenStore((s) => s.smartListen);
  const standbyArmed = useLiveListenStore((s) => s.standbyArmed);
  const listening = useLiveListenStore((s) => s.listening);
  const localSttStatus = useLiveListenStore((s) => s.localSttStatus);
  const localSermonMlStatus = useLiveListenStore((s) => s.localSermonMlStatus);
  const downloadingModel = useLiveListenStore((s) => s.downloadingModel);
  const downloadingModelId = useLiveListenStore((s) => s.downloadingModelId);
  const downloadProgress = useLiveListenStore((s) => s.downloadProgress);
  const downloadErrorModelId = useLiveListenStore((s) => s.downloadErrorModelId);
  const checkingSermonMlUpdate = useLiveListenStore((s) => s.checkingSermonMlUpdate);
  const downloadingSermonMl = useLiveListenStore((s) => s.downloadingSermonMl);
  const sermonMlUpdateNote = useLiveListenStore((s) => s.sermonMlUpdateNote);
  const error = useLiveListenStore((s) => s.error);

  const setSttMode = useLiveListenStore((s) => s.setSttMode);
  const setDeviceId = useLiveListenStore((s) => s.setDeviceId);
  const setChannelMode = useLiveListenStore((s) => s.setChannelMode);
  const setOmtManualAddress = useLiveListenStore((s) => s.setOmtManualAddress);
  const setMonitorEnabled = useLiveListenStore((s) => s.setMonitorEnabled);
  const setMonitorVolume = useLiveListenStore((s) => s.setMonitorVolume);
  const installOmtRuntime = useLiveListenStore((s) => s.installOmtRuntime);
  const refreshDevices = useLiveListenStore((s) => s.refreshDevices);
  const setDetectionMode = useLiveListenStore((s) => s.setDetectionMode);
  const setSmartListen = useLiveListenStore((s) => s.setSmartListen);
  const searchModules = useLiveListenStore((s) => s.searchModules);
  const setSearchModules = useLiveListenStore((s) => s.setSearchModules);
  const primaryModule = useAppStore((s) => s.primaryModule) || "KJV";
  const refreshLocalSttStatus = useLiveListenStore((s) => s.refreshLocalSttStatus);
  const downloadLocalModel = useLiveListenStore((s) => s.downloadLocalModel);
  const updateMoonshineRuntime = useLiveListenStore((s) => s.updateMoonshineRuntime);
  const checkSermonMlUpdate = useLiveListenStore((s) => s.checkSermonMlUpdate);
  const downloadSermonMlArtifacts = useLiveListenStore((s) => s.downloadSermonMlArtifacts);
  const setLocalBinaryPath = useLiveListenStore((s) => s.setLocalBinaryPath);

  const [binaryDraft, setBinaryDraft] = useState("");
  const [omtAddressDraft, setOmtAddressDraft] = useState(omtManualAddress);
  const [installedBibles, setInstalledBibles] = useState<InstalledModule[]>([]);
  const [clearingCache, setClearingCache] = useState(false);
  const [modelTab, setModelTab] = useState<ModelFamilyTab>("streaming");
  const [tabInitialized, setTabInitialized] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedSectionRef = useRef<HTMLDivElement>(null);
  const preAdvancedScrollRef = useRef<number | null>(null);
  const scrollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
    };
  }, []);

  function toggleAdvanced() {
    const next = !advancedOpen;
    const container = advancedSectionRef.current;
    const scroller = container?.closest(".overflow-y-auto") as HTMLElement | null;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";

    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }

    if (next && scroller) {
      preAdvancedScrollRef.current = scroller.scrollTop;
    }

    setAdvancedOpen(next);

    if (!scroller || !container) return;

    if (next) {
      // Wait for the 200ms height expand to settle so scrollHeight includes the full Advanced body.
      scrollTimerRef.current = window.setTimeout(() => {
        container.scrollIntoView({ behavior, block: "end" });
      }, reducedMotion ? 0 : 180);
    } else {
      const targetTop = preAdvancedScrollRef.current ?? Math.max(0, scroller.scrollTop - 220);
      scroller.scrollTo({ top: targetTop, behavior });
    }
  }

  useEffect(() => {
    void refreshDevices(true);
    void refreshLocalSttStatus();
    void api
      .listInstalledModules()
      .then((mods) => setInstalledBibles(mods.filter((m) => m.category === "Bible")))
      .catch(() => {});
    return subscribeAudioDeviceChanges(() => {
      void useLiveListenStore.getState().refreshDevices(true);
    });
  }, [refreshDevices, refreshLocalSttStatus]);

  useEffect(() => {
    setOmtAddressDraft(omtManualAddress);
  }, [omtManualAddress]);

  useEffect(() => {
    if (localSttStatus?.binary_path) {
      setBinaryDraft(localSttStatus.binary_path);
    }
  }, [localSttStatus?.binary_path]);

  const allModels = localSttStatus?.available_models ?? [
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

  const moonshineModels = allModels.filter((m) => m.kind === "moonshine" || m.id.startsWith("moonshine-"));
  const streamingModels = moonshineModels.filter((m) => m.streaming);
  const normalModels = moonshineModels.filter((m) => !m.streaming);
  const nemotronModels = allModels.filter((m) => m.kind === "nemotron" || m.id.startsWith("nemotron-"));
  const whisperModels = allModels.filter(
    (m) =>
      m.kind !== "moonshine" &&
      m.kind !== "nemotron" &&
      !m.id.startsWith("moonshine-") &&
      !m.id.startsWith("nemotron-"),
  );

  // Snap the initial tab once to match whichever Moonshine model the user already has active/downloaded.
  useEffect(() => {
    if (tabInitialized || !localSttStatus) return;
    const active = moonshineModels.find((m) => m.id === localSttStatus.model_id && m.downloaded);
    const anyDownloaded = active ?? moonshineModels.find((m) => m.downloaded);
    if (anyDownloaded) {
      setModelTab(anyDownloaded.streaming ? "streaming" : "normal");
    }
    if (
      localSttStatus.moonshine_platform_supported === false ||
      localSttStatus.binary_path ||
      whisperModels.some((m) => m.downloaded) ||
      nemotronModels.some((m) => m.downloaded)
    ) {
      setAdvancedOpen(true);
    }
    setTabInitialized(true);
  }, [tabInitialized, localSttStatus, moonshineModels, whisperModels, nemotronModels]);

  const downloadedBytes = allModels.reduce(
    (sum, m) => sum + (m.downloaded ? m.bytes : 0),
    0,
  );

  const visibleMoonshine = modelTab === "streaming" ? streamingModels : normalModels;
  const hasStreamingReady = streamingModels.some((m) => m.downloaded);
  const hasNormalReady = normalModels.some((m) => m.downloaded);
  const extraBibles = installedBibles.filter((b) => b.id !== primaryModule);
  const extraSelectedSet = new Set(searchModules);

  function toggleExtraBible(moduleId: string) {
    if (extraSelectedSet.has(moduleId)) {
      setSearchModules(searchModules.filter((m) => m !== moduleId));
    } else {
      setSearchModules([...searchModules, moduleId]);
    }
  }

  return (
    <div className="divide-y divide-outline-variant">
      {/* ── Mode & Smart Listen ── */}
      <div className="set-row">
        <div className="min-w-0 flex-1 basis-48 sm:basis-64">
          <span className="set-title block">Speech recognition mode</span>
          <p className="set-desc">
            Auto uses the hosted Sermon Engine / Cloud streaming when online and switches to your offline speech module automatically when offline.
          </p>
        </div>
        <div className="flex gap-1.5 flex-wrap items-center shrink-0">
          {([
            { id: "auto", label: "Auto" },
            { id: "cloud", label: "Cloud / Hosted" },
            { id: "local", label: "Offline Only" },
          ] as { id: SttMode; label: string }[]).map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={listening}
              aria-pressed={sttMode === opt.id}
              onClick={() => setSttMode(opt.id)}
              className={`set-ctl disabled:opacity-50 ${
                sttMode === opt.id ? "btn-primary" : "ctl text-on-surface-variant"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="set-row">
        <div className="min-w-0 flex-1 basis-48 sm:basis-64">
          <span className="set-title block">Audio input &amp; channel (Mic, OMT, or NDI LAN)</span>
          <p className="set-desc">
            Select a microphone, soundboard, OMT, or NDI network audio source for Live Listen. Click Refresh to re-scan USB mics and LAN senders.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0 max-w-full">
          <select
            aria-label="Audio input device"
            value={deviceId}
            disabled={listening}
            onChange={(e) => setDeviceId(e.target.value)}
            title={listening ? "Stop listening to switch audio input" : "Select microphone or OMT LAN source"}
            className="h-8 min-w-[180px] max-w-[260px] px-2.5 rounded-lg border border-outline-variant/60 bg-surface text-on-surface font-body-ui text-[12px] truncate disabled:opacity-60"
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

          <select
            aria-label="Soundboard channel"
            value={channelMode}
            onChange={(e) => setChannelMode(e.target.value as ChannelMode)}
            className="h-8 px-2 rounded-lg border border-outline-variant/60 bg-surface text-on-surface font-body-ui text-[12px]"
            title="Stereo split: pick Mix, Left, or Right channel"
          >
            <option value="mix">Mix</option>
            <option value="left">Ch L</option>
            <option value="right">Ch R</option>
          </select>

          <button
            type="button"
            disabled={listening}
            onClick={() => void refreshDevices(true, true)}
            className="set-ctl ctl text-on-surface-variant flex items-center gap-1 disabled:opacity-50"
            title="Refresh connected microphones and OMT LAN sources"
            aria-label="Refresh connected audio inputs"
          >
            <span className="material-symbols-outlined !text-[15px]">refresh</span>
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="set-row">
        <div className="min-w-0 flex-1 basis-48 sm:basis-64">
          <span className="set-title block">Audio monitoring</span>
          <p className="set-desc">
            Play the selected{" "}
            {isOmtDeviceId(deviceId)
              ? "OMT LAN feed"
              : isNdiDeviceId(deviceId)
                ? "NDI LAN feed"
                : "audio input"}{" "}
            through your local speakers or headphones independently of Speech-to-Text.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {(monitorEnabled || listening) && (
            <div
              className="w-16 h-2 rounded-full bg-surface-container-highest overflow-hidden border border-outline-variant/40"
              title="Live input level"
            >
              <div
                className="h-full bg-emerald-500 transition-[width] duration-75"
                style={{ width: `${Math.min(100, Math.round(rmsLevel * 450))}%` }}
              />
            </div>
          )}

          <label className="flex items-center gap-1.5 font-body-ui text-[12px] text-on-surface-variant">
            <span className="material-symbols-outlined !text-[16px]">volume_up</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(monitorVolume * 100)}
              onChange={(e) => setMonitorVolume(Number(e.target.value) / 100)}
              aria-label="Audio monitor volume"
              className="w-24 accent-primary cursor-pointer"
            />
            <span className="w-8 text-right tabular-nums text-[11px]">
              {Math.round(monitorVolume * 100)}%
            </span>
          </label>

          <button
            type="button"
            aria-pressed={monitorEnabled}
            onClick={() => void setMonitorEnabled(!monitorEnabled)}
            className={`set-ctl flex items-center gap-1.5 ${
              monitorEnabled ? "btn-primary" : "ctl text-on-surface-variant"
            }`}
          >
            <span className="material-symbols-outlined !text-[15px]">
              {monitorEnabled ? "headphones" : "headset_off"}
            </span>
            <span>{monitorEnabled ? "Monitoring ON" : "Monitor"}</span>
          </button>
        </div>
      </div>

      <div className="px-4 sm:px-6 lg:px-8 py-4 flex flex-col gap-2.5 border-b border-outline-variant/50">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 basis-56">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="set-title">OMT Network Audio (LAN)</span>
              <span
                className={`px-2 py-0.5 rounded font-body-ui text-[11px] font-semibold ${
                  omtAvailable
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "bg-surface-container-highest text-on-surface-variant"
                }`}
              >
                {omtAvailable
                  ? `${omtSources.length} source${omtSources.length === 1 ? "" : "s"} found`
                  : "Runtime not installed"}
              </span>
            </div>
            <p className="set-desc mt-0.5">
              Receive low-latency audio from OBS, vMix, or another OMT sender on your LAN for Speech-to-Text and headphone monitoring.
            </p>
          </div>
          {!omtAvailable && omtDownloadSupported && (
            <button
              type="button"
              disabled={omtInstalling}
              onClick={() => void installOmtRuntime()}
              className="set-ctl btn-primary shrink-0 disabled:opacity-50"
            >
              {omtInstalling
                ? `Installing (${omtInstallProgress?.percent ?? 0}%)...`
                : "Install OMT Runtime"}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            value={omtAddressDraft}
            onChange={(e) => setOmtAddressDraft(e.target.value)}
            placeholder="Optional direct URL: omt://192.168.1.50:6400"
            aria-label="Direct OMT sender URL"
            disabled={listening}
            className="h-8 flex-1 min-w-[210px] px-2.5 rounded-lg border border-outline-variant/60 bg-surface text-on-surface font-body-ui text-[12px] disabled:opacity-60"
          />
          <button
            type="button"
            disabled={listening}
            onClick={() => setOmtManualAddress(omtAddressDraft)}
            className="set-ctl ctl text-on-surface-variant disabled:opacity-50"
          >
            {omtAddressDraft.trim() ? "Use OMT URL" : "Clear URL"}
          </button>
        </div>

        {omtError && !omtAvailable && (
          <p className="font-body-ui text-[11.5px] text-on-surface-variant leading-snug">
            {omtError}
          </p>
        )}
      </div>

      <div className="set-row">
        <div className="min-w-0 flex-1 basis-48 sm:basis-64">
          <span className="set-title block">When a verse is detected</span>
          <p className="set-desc">
            Notification First shows an alert without changing your screen. Preview First opens Preview automatically. Auto-Live sends verified matches straight to output.
          </p>
        </div>
        <div className="flex gap-1.5 flex-wrap items-center shrink-0">
          {([
            { id: "notify", label: "Notification First" },
            { id: "preview", label: "Preview First" },
            { id: "auto_live", label: "Auto-Live" },
          ] as { id: DetectionMode; label: string }[]).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={detectionMode === opt.id}
              onClick={() => setDetectionMode(opt.id)}
              className={`set-ctl ${
                detectionMode === opt.id ? "btn-primary" : "ctl text-on-surface-variant"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="set-row">
        <div className="min-w-0 flex-1 basis-48 sm:basis-64">
          <span className="set-title block">Smart Listen (10s Pre-Buffer)</span>
          <p className="set-desc">
            Keeps a silent 10-second rolling audio buffer in memory while Live Show is open (0 cloud cost in sleep mode) so clicking Listen immediately catches what was just spoken.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {standbyArmed && !listening && (
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-body-ui text-[11px] font-semibold">
              10s Ready
            </span>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={smartListen}
            onClick={() => void setSmartListen(!smartListen)}
            className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer ${
              smartListen ? "bg-primary" : "bg-surface-container-highest border border-outline-variant"
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                smartListen ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>
      </div>

      {/* ── Selectable Bible Quote Search Scope ── */}
      <div className="px-4 sm:px-6 lg:px-8 py-4 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 basis-56">
            <span className="set-title block">Bible Quote Search Scope</span>
            <p className="set-desc mt-0.5">
              Defaults to your active primary Bible (<span className="font-semibold text-on-surface">{primaryModule}</span>). Select extra installed Bibles below when a speaker reads from multiple translations — detected verses still display in {primaryModule}.
            </p>
          </div>
          {extraBibles.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setSearchModules(
                  searchModules.length >= extraBibles.length ? [] : extraBibles.map((b) => b.id),
                )
              }
              className="set-ctl ctl text-on-surface-variant shrink-0"
            >
              {searchModules.length >= extraBibles.length
                ? "Primary only"
                : `Search all (${extraBibles.length + 1})`}
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-primary/40 bg-primary/10 text-primary font-body-ui text-[12px] font-semibold">
            <span>{primaryModule}</span>
            <span className="text-[10.5px] opacity-80">Primary</span>
          </span>
          {extraBibles.map((bible) => {
            const active = extraSelectedSet.has(bible.id);
            return (
              <button
                key={bible.id}
                type="button"
                aria-pressed={active}
                onClick={() => toggleExtraBible(bible.id)}
                title={bible.name}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-body-ui text-[12px] transition-colors cursor-pointer ${
                  active
                    ? "border-primary bg-primary text-white font-semibold"
                    : "border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <span>{bible.id}</span>
                {bible.name && bible.name !== bible.id && (
                  <span className="text-[10.5px] opacity-75 truncate max-w-[140px]">{bible.name}</span>
                )}
              </button>
            );
          })}
          {extraBibles.length === 0 && (
            <span className="font-body-ui text-[11.5px] text-on-surface-variant">
              Install additional Bible modules to search across translations.
            </span>
          )}
        </div>
      </div>

      {/* ── Step 1: Built-in Moonshine Speech Models ── */}
      <div className="px-4 sm:px-6 lg:px-8 py-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="set-title">Offline Speech Model</span>
              <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary font-body-ui text-[11px] font-semibold">
                Pick 1 model
              </span>
            </div>
            <p className="set-desc mt-1">
              Download <strong>one</strong> built-in Moonshine model to transcribe sermons offline and align KJV audio verses. Only the model marked <strong>Active</strong> runs.
            </p>
          </div>
          {downloadedBytes > 0 && (
            <button
              type="button"
              disabled={clearingCache || downloadingModel}
              onClick={async () => {
                setClearingCache(true);
                try {
                  await api.clearLocalSttCache();
                  await refreshLocalSttStatus();
                } finally {
                  setClearingCache(false);
                }
              }}
              className="set-ctl ctl text-on-surface-variant shrink-0 disabled:opacity-50"
            >
              {clearingCache ? "Clearing..." : `Clear cache (${formatBytesMb(downloadedBytes)})`}
            </button>
          )}
        </div>

        {/* Streaming vs Normal segmented switch */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="seg w-full sm:w-[360px]">
            <div
              role="tablist"
              aria-label="Speech model type"
              className="seg-tabs relative w-full items-center gap-0.5 rounded-lg bg-surface-container p-0.5 font-body-ui text-[12px]"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0.5 left-0.5 top-0.5 w-[calc(50%-3px)] rounded-md bg-surface shadow-sm transition-transform duration-[280ms] ease-[cubic-bezier(0.4,0.05,0.15,1)] motion-reduce:transition-none"
                style={{ transform: modelTab === "streaming" ? "translateX(0)" : "translateX(calc(100% + 2px))" }}
              />
              <button
                type="button"
                role="tab"
                aria-selected={modelTab === "streaming"}
                onClick={() => setModelTab("streaming")}
                className={`seg-tab relative z-10 flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 font-semibold transition-colors ${
                  modelTab === "streaming" ? "text-on-surface" : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <span className="material-symbols-outlined !text-[15px]">graphic_eq</span>
                <span>Streaming</span>
                {hasStreamingReady && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={modelTab === "normal"}
                onClick={() => setModelTab("normal")}
                className={`seg-tab relative z-10 flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 font-semibold transition-colors ${
                  modelTab === "normal" ? "text-on-surface" : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                <span className="material-symbols-outlined !text-[15px]">subtitles</span>
                <span>Normal</span>
                {hasNormalReady && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />}
              </button>
            </div>
          </div>

          <p className="font-body-ui text-[11.5px] text-on-surface-variant">
            {modelTab === "streaming"
              ? "Live word-by-word captions during continuous preaching."
              : "Sentence-level transcription after pauses & KJV audio chapter sync."}
          </p>
        </div>

        {error && (
          <div className="text-[12px] font-body-ui px-3 py-2 rounded-lg border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="grid gap-2">
          {visibleMoonshine.map((model) => (
            <OfflineModelCard
              key={model.id}
              model={model}
              copy={MODEL_COPY[model.id]}
              isActive={localSttStatus?.model_id === model.id}
              downloadingModel={downloadingModel}
              downloadingModelId={downloadingModelId}
              downloadProgress={downloadProgress}
              downloadErrorModelId={downloadErrorModelId}
              error={error}
              onSelectOrDownload={(id) => void downloadLocalModel(id)}
              formatTotal={formatDecimalMb}
              variant="primary"
            />
          ))}
        </div>

        {/* ── Step 2: Optional Paraphrase Add-On ── */}
        <div className="mt-1 px-3.5 py-3 rounded-xl border border-outline-variant/60 bg-surface-container-low flex flex-col gap-2 text-[12px] font-body-ui">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-on-surface">
                  Offline Paraphrase Pack
                </span>
                <span className="px-1.5 py-0.5 rounded bg-surface-container text-on-surface-variant text-[10.5px] font-medium">
                  Optional add-on
                </span>
                {localSermonMlStatus?.installed_version && (
                  <span className="px-1.5 py-0.5 rounded bg-surface-container text-on-surface-variant font-metadata-mono text-[10px]">
                    v{localSermonMlStatus.installed_version}
                  </span>
                )}
                {localSttStatus?.moonshine_runtime_version && (
                  <span className="px-1.5 py-0.5 rounded bg-surface-container text-on-surface-variant font-metadata-mono text-[10px]">
                    Runtime v{localSttStatus.moonshine_runtime_version}
                  </span>
                )}
                {localSermonMlStatus?.ready && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold shrink-0">
                    Offline Ready
                  </span>
                )}
              </div>
              <p className="text-on-surface-variant mt-0.5">
                {localSermonMlStatus?.ready
                  ? `Active alongside your speech model (${localSermonMlStatus.neural_loaded ? "Intent Gate + BM25/Phonetic + Bi-Encoder ONNX" : "Intent Gate + BM25/Phonetic — ONNX installs with Moonshine"})`
                  : `Pairs with your speech model above so Yarda matches paraphrased verses and hints offline (~${localSermonMlStatus?.download_approx_mb ?? 67} MB).`}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
              {localSttStatus?.moonshine_runtime_update_available && (
                <button
                  type="button"
                  disabled={downloadingModel}
                  onClick={() => void updateMoonshineRuntime()}
                  className="set-ctl btn-primary disabled:opacity-50"
                >
                  {downloadingModel && downloadingModelId === "__runtime__"
                    ? "Updating..."
                    : "Update Runtime"}
                </button>
              )}
              <button
                type="button"
                disabled={checkingSermonMlUpdate || downloadingSermonMl}
                onClick={() => void checkSermonMlUpdate()}
                className="set-ctl ctl text-on-surface-variant disabled:opacity-50"
              >
                {checkingSermonMlUpdate ? "Checking..." : "Check Updates"}
              </button>
              {(!localSermonMlStatus?.ready || localSermonMlStatus?.update_available) && (
                <button
                  type="button"
                  disabled={downloadingSermonMl}
                  onClick={() => void downloadSermonMlArtifacts()}
                  className="set-ctl btn-primary disabled:opacity-50"
                >
                  {downloadingSermonMl
                    ? "Installing..."
                    : localSermonMlStatus?.update_available && localSermonMlStatus.latest_version
                      ? `Update v${localSermonMlStatus.latest_version}`
                      : "Download Pack"}
                </button>
              )}
            </div>
          </div>

          {sermonMlUpdateNote && (
            <p className="font-metadata-mono text-[11px] text-on-surface-variant">
              {sermonMlUpdateNote}
            </p>
          )}
        </div>
      </div>

      {/* ── Advanced: NVIDIA Nemotron & External Whisper CLI Fallbacks ── */}
      <div ref={advancedSectionRef} className="px-4 sm:px-6 lg:px-8 py-3">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={toggleAdvanced}
          className="w-full flex items-center justify-between gap-2 py-1 text-left font-body-ui text-[12.5px] font-semibold text-on-surface-variant hover:text-on-surface transition-colors"
        >
          <span>Advanced: NVIDIA Nemotron Streaming &amp; Whisper fallback models</span>
          <span
            className="material-symbols-outlined text-[18px] shrink-0 motion-chevron"
            data-open={advancedOpen}
            aria-hidden="true"
          >
            expand_more
          </span>
        </button>

        <div
          className="motion-collapse"
          data-open={advancedOpen}
          aria-hidden={!advancedOpen}
        >
          <div className="motion-collapse-body">
            <div className="pt-3 space-y-4">
              {nemotronModels.length > 0 && (
                <div className="space-y-2">
                  <div>
                    <span className="font-body-ui text-[12px] font-semibold text-on-surface block">
                      NVIDIA Nemotron Streaming (Experimental · Desktop CPU)
                    </span>
                    <p className="font-body-ui text-[11.5px] text-on-surface-variant">
                      Higher-parameter streaming transducer (~662 MB INT8 via Sherpa-ONNX). Heavier on CPU &amp; RAM than Moonshine.
                    </p>
                  </div>
                  <div className="grid gap-2">
                    {nemotronModels.map((model) => (
                      <OfflineModelCard
                        key={model.id}
                        model={model}
                        copy={MODEL_COPY[model.id]}
                        isActive={localSttStatus?.model_id === model.id}
                        downloadingModel={downloadingModel}
                        downloadingModelId={downloadingModelId}
                        downloadProgress={downloadProgress}
                        downloadErrorModelId={downloadErrorModelId}
                        error={error}
                        onSelectOrDownload={(id) => void downloadLocalModel(id)}
                        formatTotal={formatDecimalMb}
                        variant="advanced"
                        tabIndex={advancedOpen ? 0 : -1}
                      />
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <span className="font-body-ui text-[12px] font-semibold text-on-surface block">
                  External Whisper fallback models (<code className="font-metadata-mono">whisper-cli</code>)
                </span>
                <div className="grid gap-2">
                  {whisperModels.map((model) => (
                    <OfflineModelCard
                      key={model.id}
                      model={model}
                      copy={MODEL_COPY[model.id]}
                      isActive={localSttStatus?.model_id === model.id}
                      downloadingModel={downloadingModel}
                      downloadingModelId={downloadingModelId}
                      downloadProgress={downloadProgress}
                      downloadErrorModelId={downloadErrorModelId}
                      error={error}
                      onSelectOrDownload={(id) => void downloadLocalModel(id)}
                      formatTotal={formatBytesMb}
                      variant="advanced"
                      tabIndex={advancedOpen ? 0 : -1}
                    />
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="min-w-0 flex-1 basis-48">
                  <span className="font-body-ui text-[12.5px] font-semibold text-on-surface block">
                    External Whisper runner (<code className="font-metadata-mono">whisper-cli</code>)
                  </span>
                  <p className="font-body-ui text-[11.5px] text-on-surface-variant">
                    {localSttStatus?.binary_path ? (
                      <>Detected: {localSttStatus.binary_path}</>
                    ) : (
                      <>
                        Not required when using Moonshine. Only needed for Whisper (<code className="font-metadata-mono">brew install whisper-cpp</code> on Mac).
                      </>
                    )}
                  </p>
                </div>
                <form
                  className="flex items-center gap-1.5 flex-wrap"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void setLocalBinaryPath(binaryDraft);
                  }}
                >
                  <input
                    type="text"
                    tabIndex={advancedOpen ? 0 : -1}
                    value={binaryDraft}
                    onChange={(e) => setBinaryDraft(e.target.value)}
                    placeholder="/opt/homebrew/bin/whisper-cli"
                    className="h-8 px-2.5 rounded-md border border-outline-variant bg-surface text-on-surface font-metadata-mono text-[11.5px] w-56 sm:w-64"
                  />
                  <button
                    type="submit"
                    tabIndex={advancedOpen ? 0 : -1}
                    className="set-ctl btn-primary"
                  >
                    Save
                  </button>
                </form>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
