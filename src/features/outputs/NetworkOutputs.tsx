import { listen } from "@tauri-apps/api/event";
import { open as openLink } from "@tauri-apps/plugin-shell";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type OmtRuntimeDownloadProgress, type OmtSendStatus } from "../../lib/tauri";
import { useLiveListenStore } from "../liveListen/liveListenStore";
import { ndiApi } from "../ndi/api";
import { summarise, type NdiStatus } from "../ndi/ndiLogic";

const NDI_SITE = "https://ndi.video";
const TOOLS_URL = "https://ndi.video/tools/";
const OMT_NAME_KEY = "scriptura.omt.sourceName";
const NDI_NAME_KEY = "scriptura.ndi.sourceName";

function readSavedName(key: string): string {
  try {
    return localStorage.getItem(key)?.trim() || "Yarda";
  } catch {
    return "Yarda";
  }
}

function saveName(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore storage errors */
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === "string" ? e : "Something went wrong";
}

function summariseOmt(status: OmtSendStatus) {
  if (!status.supported) {
    return { phase: "unsupported" as const, line: "OMT output isn't available on this operating system yet.", problem: false };
  }
  if (!status.available) {
    return {
      phase: "missing" as const,
      line: status.download_supported
        ? "OMT runtime isn't installed yet. Install it in one click to stream over Wi-Fi or LAN."
        : "OMT runtime (libomt) isn't installed on this computer.",
      problem: false,
    };
  }
  if (!status.running) {
    return { phase: "off" as const, line: "Off. Start to stream the presentation window over OMT (Wi-Fi or LAN).", problem: false };
  }
  if (status.error) {
    return { phase: "running" as const, line: status.error, problem: true };
  }
  const n = status.connections;
  const watching = n === 0 ? "Waiting for receivers." : `${n} ${n === 1 ? "receiver" : "receivers"} connected.`;
  return { phase: "running" as const, line: `Sending "${status.name}". ${watching}`, problem: false };
}

interface StreamCardProps {
  title: string;
  subtitle: string;
  ariaLabelPrefix: string;
  supported: boolean;
  available: boolean;
  running: boolean;
  connections: number;
  statusLine: string;
  problem: boolean;
  extraAddress?: string;
  sourceName: string;
  onSourceNameChange: (v: string) => void;
  busy: boolean;
  onToggle: () => void;
  missingAction?: ReactNode;
  error: string | null;
  onOpenPresentation?: () => void;
  footer?: ReactNode;
}

function StreamCard({
  title,
  subtitle,
  ariaLabelPrefix,
  supported,
  available,
  running,
  connections,
  statusLine,
  problem,
  extraAddress,
  sourceName,
  onSourceNameChange,
  busy,
  onToggle,
  missingAction,
  error,
  onOpenPresentation,
  footer,
}: StreamCardProps) {
  const pill = !supported
    ? { label: "Unsupported", cls: "bg-surface-container text-on-surface-variant" }
    : !available
      ? { label: "Not installed", cls: "bg-surface-container text-on-surface-variant" }
      : running && problem
        ? { label: "Needs window", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" }
        : running
          ? {
              label: connections > 0 ? `Live · ${connections}` : "Live",
              cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
            }
          : { label: "Off", cls: "bg-surface-container text-on-surface-variant" };

  const needsWindow =
    running &&
    problem &&
    (statusLine.toLowerCase().includes("presentation window") ||
      statusLine.toLowerCase().includes("live output")) &&
    !!onOpenPresentation;

  return (
    <div className="rounded-xl border border-outline-variant/70 bg-surface-container-lowest/75 p-3 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-body-ui text-[13px] font-semibold text-on-surface">{title}</span>
            <span className={`px-2 py-0.5 rounded-full font-body-ui text-[10.5px] font-semibold ${pill.cls}`}>
              {pill.label}
            </span>
          </div>
          <p className="font-body-ui text-[11.5px] text-on-surface-variant mt-0.5">{subtitle}</p>
        </div>
      </div>

      {supported && !available && missingAction}

      {supported && available && (
        <div className="flex items-center gap-1.5">
          <input
            value={sourceName}
            onChange={(e) => onSourceNameChange(e.target.value)}
            disabled={busy}
            maxLength={64}
            placeholder="Yarda"
            aria-label={`${ariaLabelPrefix} source name`}
            className="field-input flex-1 min-w-0 !h-8 !text-[12.5px]"
          />
          <button
            type="button"
            onClick={onToggle}
            disabled={busy}
            className={`shrink-0 h-8 px-3 rounded-lg font-body-ui text-[12px] font-semibold transition-colors disabled:opacity-40 ${
              running
                ? "bg-error/12 text-error hover:bg-error/20 border border-error/25"
                : "btn-primary"
            }`}
          >
            {busy ? "Working…" : running ? `Stop ${ariaLabelPrefix}` : `Start ${ariaLabelPrefix}`}
          </button>
        </div>
      )}

      <div className="space-y-1">
        <p
          className={`font-body-ui text-[11.5px] leading-snug ${
            problem ? "text-amber-700 dark:text-amber-300" : "text-on-surface-variant"
          }`}
          role={problem ? "alert" : "status"}
        >
          {statusLine}
        </p>
        {running && !problem && extraAddress && (
          <p className="font-metadata-mono text-[11px] text-on-surface-variant truncate">
            {extraAddress}
          </p>
        )}
        {needsWindow && (
          <button
            type="button"
            onClick={onOpenPresentation}
            className="inline-flex items-center gap-1 text-[11.5px] font-body-ui font-semibold text-primary hover:underline"
          >
            <span className="material-symbols-outlined !text-[14px]">open_in_new</span>
            {statusLine.toLowerCase().includes("click live") ? "Go Live (invisible)" : "Open presentation window"}
          </button>
        )}
        {error && (
          <p className="font-body-ui text-[11.5px] text-error" role="alert">
            {error}
          </p>
        )}
      </div>

      {footer}
    </div>
  );
}

/**
 * Shared OMT + NDI network video output controls for both the top-bar Outputs
 * panel and Presentation Settings.
 */
export default function NetworkOutputs({
  onStatusChange,
  onOpenPresentation,
}: {
  onStatusChange?: (flags: { omtRunning: boolean; ndiRunning: boolean }) => void;
  onOpenPresentation?: () => void;
}) {
  const [omtStatus, setOmtStatus] = useState<OmtSendStatus | null>(null);
  const [ndiStatus, setNdiStatus] = useState<NdiStatus | null>(null);
  const [omtName, setOmtName] = useState(() => readSavedName(OMT_NAME_KEY));
  const [ndiName, setNdiName] = useState(() => readSavedName(NDI_NAME_KEY));
  const [omtBusy, setOmtBusy] = useState(false);
  const [ndiBusy, setNdiBusy] = useState(false);
  const [omtInstalling, setOmtInstalling] = useState(false);
  const [installProgress, setInstallProgress] = useState<OmtRuntimeDownloadProgress | null>(null);
  const [omtError, setOmtError] = useState<string | null>(null);
  const [ndiError, setNdiError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [omtRes, ndiRes] = await Promise.allSettled([api.omtSendStatus(), ndiApi.status()]);
    let nextOmt = omtStatus;
    let nextNdi = ndiStatus;
    if (omtRes.status === "fulfilled") {
      nextOmt = omtRes.value;
      setOmtStatus(omtRes.value);
    }
    if (ndiRes.status === "fulfilled") {
      nextNdi = ndiRes.value;
      setNdiStatus(ndiRes.value);
    }
    if (onStatusChange && (omtRes.status === "fulfilled" || ndiRes.status === "fulfilled")) {
      onStatusChange({
        omtRunning: !!nextOmt?.running,
        ndiRunning: !!nextNdi?.running,
      });
    }
  }, [onStatusChange]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listen<OmtRuntimeDownloadProgress>("omt-runtime-download-progress", (e) => {
      setInstallProgress(e.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  async function installOmt() {
    setOmtInstalling(true);
    setOmtError(null);
    setInstallProgress(null);
    try {
      await api.omtInstallRuntime();
      await Promise.all([refresh(), useLiveListenStore.getState().refreshDevices(false, false)]);
    } catch (e) {
      setOmtError(errMsg(e));
    } finally {
      setOmtInstalling(false);
    }
  }

  async function toggleOmt() {
    if (!omtStatus) return;
    setOmtBusy(true);
    setOmtError(null);
    try {
      const next = omtStatus.running ? await api.omtSendStop() : await api.omtSendStart(omtName);
      setOmtStatus(next);
      onStatusChange?.({ omtRunning: next.running, ndiRunning: !!ndiStatus?.running });
    } catch (e) {
      setOmtError(errMsg(e));
    } finally {
      setOmtBusy(false);
    }
  }

  async function toggleNdi() {
    if (!ndiStatus) return;
    setNdiBusy(true);
    setNdiError(null);
    try {
      const next = ndiStatus.running ? await ndiApi.stop() : await ndiApi.start(ndiName);
      setNdiStatus(next);
      onStatusChange?.({ omtRunning: !!omtStatus?.running, ndiRunning: next.running });
    } catch (e) {
      setNdiError(errMsg(e));
    } finally {
      setNdiBusy(false);
    }
  }

  const omtSummary = omtStatus ? summariseOmt(omtStatus) : null;
  const ndiSummary = ndiStatus ? summarise(ndiStatus) : null;

  return (
    <div className="space-y-2.5">
      {omtStatus && omtSummary && (
        <StreamCard
          title="OMT"
          subtitle="Open Media Transport (Wi-Fi or LAN)"
          ariaLabelPrefix="OMT"
          supported={omtStatus.supported}
          available={omtStatus.available}
          running={omtStatus.running}
          connections={omtStatus.connections}
          statusLine={omtSummary.line}
          problem={omtSummary.problem}
          extraAddress={omtStatus.address}
          sourceName={omtName}
          onSourceNameChange={(v) => {
            setOmtName(v);
            saveName(OMT_NAME_KEY, v);
          }}
          busy={omtBusy || omtInstalling}
          onToggle={() => void toggleOmt()}
          error={omtError}
          onOpenPresentation={onOpenPresentation}
          missingAction={
            omtStatus.download_supported ? (
              <div className="space-y-1.5">
                <button
                  type="button"
                  disabled={omtInstalling}
                  onClick={() => void installOmt()}
                  className="w-full h-8 rounded-lg btn-primary font-body-ui text-[12px] font-semibold disabled:opacity-50"
                >
                  {omtInstalling
                    ? `Installing OMT Runtime (${installProgress?.percent ?? 0}%)…`
                    : "Install OMT Runtime"}
                </button>
                {omtInstalling && installProgress && (
                  <div className="h-1.5 w-full rounded-full bg-surface-container overflow-hidden">
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-150"
                      style={{ width: `${Math.max(4, installProgress.percent)}%` }}
                    />
                  </div>
                )}
              </div>
            ) : null
          }
        />
      )}

      {ndiStatus && ndiSummary && (
        <StreamCard
          title="NDI®"
          subtitle="vMix, OBS, Wirecast, Studio Monitor"
          ariaLabelPrefix="NDI"
          supported={ndiStatus.supported}
          available={ndiStatus.available}
          running={ndiStatus.running}
          connections={ndiStatus.connections}
          statusLine={ndiSummary.line}
          problem={ndiSummary.problem}
          sourceName={ndiName}
          onSourceNameChange={(v) => {
            setNdiName(v);
            saveName(NDI_NAME_KEY, v);
          }}
          busy={ndiBusy}
          onToggle={() => void toggleNdi()}
          error={ndiError}
          onOpenPresentation={onOpenPresentation}
          missingAction={
            <button
              type="button"
              onClick={() => void openLink(TOOLS_URL).catch(() => {})}
              className="w-full h-8 rounded-lg ctl font-body-ui text-[12px] font-medium text-on-surface"
            >
              Get NDI Tools
            </button>
          }
          footer={
            <p className="font-body-ui text-[11px] text-on-surface-variant/85 leading-snug pt-0.5">
              NDI® is a registered trademark of Vizrt NDI AB.{" "}
              <button
                type="button"
                onClick={() => void openLink(NDI_SITE).catch(() => {})}
                className="underline hover:text-on-surface"
              >
                ndi.video
              </button>
            </p>
          }
        />
      )}
    </div>
  );
}
