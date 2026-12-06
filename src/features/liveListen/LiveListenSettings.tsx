import { useEffect, useRef, useState } from "react";
import { api, type LocalSttDownloadProgress } from "../../lib/tauri.ts";
import { useLiveListenStore } from "./liveListenStore.ts";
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
    summary: "Highest accuracy Whisper CLI fallback",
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

export function LiveListenSettings() {
  const sttMode = useLiveListenStore((s) => s.sttMode);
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
  const setSmartListen = useLiveListenStore((s) => s.setSmartListen);
  const refreshLocalSttStatus = useLiveListenStore((s) => s.refreshLocalSttStatus);
  const downloadLocalModel = useLiveListenStore((s) => s.downloadLocalModel);
  const updateMoonshineRuntime = useLiveListenStore((s) => s.updateMoonshineRuntime);
  const checkSermonMlUpdate = useLiveListenStore((s) => s.checkSermonMlUpdate);
  const downloadSermonMlArtifacts = useLiveListenStore((s) => s.downloadSermonMlArtifacts);
  const setLocalBinaryPath = useLiveListenStore((s) => s.setLocalBinaryPath);

  const [binaryDraft, setBinaryDraft] = useState("");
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
    void refreshLocalSttStatus();
  }, [refreshLocalSttStatus]);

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
    { id: "tiny.en-q5_1", label: "Whisper Tiny", approx_mb: 32, downloaded: false, bytes: 0, kind: "whisper", streaming: false },
    { id: "base.en-q5_1", label: "Whisper Base", approx_mb: 60, downloaded: false, bytes: 0, kind: "whisper", streaming: false },
    { id: "small.en-q5_1", label: "Whisper Small", approx_mb: 190, downloaded: false, bytes: 0, kind: "whisper", streaming: false },
  ];

  const moonshineModels = allModels.filter((m) => m.kind === "moonshine" || m.id.startsWith("moonshine-"));
  const streamingModels = moonshineModels.filter((m) => m.streaming);
  const normalModels = moonshineModels.filter((m) => !m.streaming);
  const whisperModels = allModels.filter((m) => m.kind !== "moonshine" && !m.id.startsWith("moonshine-"));

  // Snap the initial tab once to match whichever Moonshine model the user already has active/downloaded.
  useEffect(() => {
    if (tabInitialized || !localSttStatus) return;
    const active = moonshineModels.find((m) => m.id === localSttStatus.model_id && m.downloaded);
    const anyDownloaded = active ?? moonshineModels.find((m) => m.downloaded);
    if (anyDownloaded) {
      setModelTab(anyDownloaded.streaming ? "streaming" : "normal");
    }
    if (localSttStatus.moonshine_platform_supported === false || localSttStatus.binary_path || whisperModels.some((m) => m.downloaded)) {
      setAdvancedOpen(true);
    }
    setTabInitialized(true);
  }, [tabInitialized, localSttStatus, moonshineModels, whisperModels]);

  const downloadedBytes = allModels.reduce(
    (sum, m) => sum + (m.downloaded ? m.bytes : 0),
    0,
  );

  const visibleMoonshine = modelTab === "streaming" ? streamingModels : normalModels;
  const hasStreamingReady = streamingModels.some((m) => m.downloaded);
  const hasNormalReady = normalModels.some((m) => m.downloaded);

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
          {visibleMoonshine.map((model) => {
            const copy = MODEL_COPY[model.id];
            const isActive = localSttStatus?.model_id === model.id;
            const isThisDownloading = downloadingModel && downloadingModelId === model.id;
            const activeProgress = isThisDownloading && downloadProgress?.model_id === model.id ? downloadProgress : null;
            const cardError = !downloadingModel && downloadErrorModelId === model.id ? error : null;
            const title = copy?.name ?? model.label;
            const summary = copy?.summary ?? model.id;
            const pct = activeProgress?.percent ?? 0;
            return (
              <div
                key={model.id}
                className={`flex flex-col gap-2 px-3.5 py-2.5 rounded-xl border transition-colors ${
                  cardError
                    ? "border-red-500/45 bg-red-500/5"
                    : isActive && model.downloaded
                      ? "border-primary/40 bg-primary/5"
                      : "border-outline-variant/70 bg-surface-container-lowest"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-body-ui text-[13px] font-semibold text-on-surface">
                        {title}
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
                          Downloaded ({formatBytesMb(model.bytes)})
                        </span>
                      )}
                    </div>
                    <p className="font-body-ui text-[12px] text-on-surface-variant mt-0.5">
                      {summary} · <span className="font-metadata-mono text-[11px]">~{model.approx_mb} MB</span>
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={downloadingModel}
                    onClick={() => void downloadLocalModel(model.id)}
                    className={`set-ctl shrink-0 disabled:opacity-50 ${
                      model.downloaded && isActive
                        ? "ctl text-on-surface-variant"
                        : model.downloaded
                          ? "ctl text-primary border border-primary/40"
                          : "btn-primary"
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
                  formatTotal={formatDecimalMb}
                />
              </div>
            );
          })}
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

      {/* ── Advanced: Optional External Whisper CLI Fallback (Smooth Transition) ── */}
      <div ref={advancedSectionRef} className="px-4 sm:px-6 lg:px-8 py-3">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={toggleAdvanced}
          className="w-full flex items-center justify-between gap-2 py-1 text-left font-body-ui text-[12.5px] font-semibold text-on-surface-variant hover:text-on-surface transition-colors"
        >
          <span>Advanced: External Whisper fallback models (only if Moonshine is unsupported)</span>
          <span
            className={`material-symbols-outlined text-[18px] shrink-0 transition-transform duration-200 ease-out ${
              advancedOpen ? "rotate-180" : ""
            }`}
            aria-hidden="true"
          >
            expand_more
          </span>
        </button>

        <div
          className="grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none"
          style={{
            gridTemplateRows: advancedOpen ? "1fr" : "0fr",
            opacity: advancedOpen ? 1 : 0,
          }}
          aria-hidden={!advancedOpen}
        >
          <div className="overflow-hidden min-h-0">
            <div className="pt-3 space-y-3">
              <div className="grid gap-2">
                {whisperModels.map((model) => {
                  const copy = MODEL_COPY[model.id];
                  const isActive = localSttStatus?.model_id === model.id;
                  const isThisDownloading = downloadingModel && downloadingModelId === model.id;
                  const activeProgress =
                    isThisDownloading && downloadProgress?.model_id === model.id ? downloadProgress : null;
                  const cardError = !downloadingModel && downloadErrorModelId === model.id ? error : null;
                  const pct = activeProgress?.percent ?? 0;
                  return (
                    <div
                      key={model.id}
                      className={`flex flex-col gap-2 px-3.5 py-2 rounded-xl border ${
                        cardError
                          ? "border-red-500/45 bg-red-500/5"
                          : "border-outline-variant/60 bg-surface-container-lowest"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-body-ui text-[12.5px] font-semibold text-on-surface">
                              {copy?.name ?? model.label}
                            </span>
                            {isActive && model.downloaded && (
                              <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary font-body-ui text-[10.5px] font-bold">
                                Active
                              </span>
                            )}
                            {model.downloaded && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-body-ui text-[10.5px] font-semibold">
                                Downloaded ({formatBytesMb(model.bytes)})
                              </span>
                            )}
                          </div>
                          <p className="font-body-ui text-[11.5px] text-on-surface-variant mt-0.5">
                            {copy?.summary ?? model.id} · <span className="font-metadata-mono text-[10.5px]">~{model.approx_mb} MB</span>
                          </p>
                        </div>

                        <button
                          type="button"
                          tabIndex={advancedOpen ? 0 : -1}
                          disabled={downloadingModel}
                          onClick={() => void downloadLocalModel(model.id)}
                          className={`set-ctl shrink-0 disabled:opacity-50 ${
                            model.downloaded && isActive
                              ? "ctl text-on-surface-variant"
                              : model.downloaded
                                ? "ctl text-primary border border-primary/40"
                                : "ctl text-on-surface"
                          }`}
                        >
                          {isThisDownloading
                            ? activeProgress && activeProgress.total_bytes > 0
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
                        formatTotal={formatBytesMb}
                      />
                    </div>
                  );
                })}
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
