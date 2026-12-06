import { useEffect } from "react";
import type { VerseRef } from "../../store/app";
import { useAiSearchStore } from "../../store/aiSearchStore";
import { useAccountStore } from "../../store/accountStore";
import { ResizeHandle, useResizable } from "../../hooks/useResizable";
import { LiveListenPanel, useLiveListenStore, type DetectedPassage } from "../../features/liveListen";
import ErrorBoundary from "../ErrorBoundary";
import AiSearchPanel from "./AiSearchPanel";
import { useAssistantDock, type AssistantMode } from "./assistantDockStore";

interface Props {
  onNavigate: (ref: VerseRef) => void;
  activeRef: VerseRef;
  onPreviewListen: (item: DetectedPassage) => void;
  onGoLiveListen: (item: DetectedPassage) => void;
  onUndoLive?: () => void;
  canUndoLive?: boolean;
  onOpenStrongsNumber?: (strongsNum: string) => void;
}

/**
 * Permanent, resizable side module merging "Ask Scripture" and "Listen" beside
 * the verse pane (styled identically to the Plan | Schedule switcher).
 */
export default function AssistantDock({
  onNavigate,
  activeRef,
  onPreviewListen,
  onGoLiveListen,
  onUndoLive,
  canUndoLive,
  onOpenStrongsNumber,
}: Props) {
  const mode = useAssistantDock((s) => s.mode);
  const setMode = useAssistantDock((s) => s.setMode);

  const accountStatus = useAccountStore((s) => s.status);
  const email = useAccountStore((s) => s.email);
  const openAccountModal = useAccountStore((s) => s.openModal);

  const listening = useLiveListenStore((s) => s.listening);
  const paused = useLiveListenStore((s) => s.paused);
  const standbyArmed = useLiveListenStore((s) => s.standbyArmed);

  const width = useResizable({
    storageKey: "scriptura.live.assistantWidth",
    initial: 350,
    min: 250,
    axis: "x",
    invert: true,
    max: () => Math.max(260, Math.round(window.innerWidth * 0.52)),
  });

  // Ctrl/Cmd+Shift+K switches between Ask Scripture and Listen.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        useAiSearchStore.getState().toggle();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const tab = (id: AssistantMode, label: string, icon: string) => {
    const on = mode === id;
    return (
      <button
        type="button"
        role="tab"
        data-tour={id === "ask" ? "live-ask" : "live-listen-tab"}
        aria-selected={on}
        onClick={() => setMode(id)}
        className={`seg-tab relative z-10 flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 font-bold transition-colors duration-200 active:scale-[0.97] ${
          on ? "text-on-surface" : "text-on-surface-variant hover:text-on-surface"
        }`}
      >
        <span className="seg-ico material-symbols-outlined !text-[15px] shrink-0" aria-hidden="true">
          {icon}
        </span>
        <span className="truncate">{label}</span>
        {id === "listen" && (listening || standbyArmed) && (
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              listening && !paused
                ? "bg-red-500 animate-pulse"
                : listening && paused
                  ? "bg-amber-500"
                  : "bg-emerald-500"
            }`}
            aria-hidden="true"
          />
        )}
      </button>
    );
  };

  return (
    <>
      <div className="flex shrink-0">
        <ResizeHandle
          spaced
          axis="x"
          label="Ask Scripture and Listen"
          dragging={width.dragging}
          handleProps={width.handleProps}
        />
      </div>

      <aside
        data-tour="ai-panel"
        style={{ "--assistant-w": `${width.size}px` } as React.CSSProperties}
        className="flex w-[clamp(210px,var(--assistant-w),55%)] shrink-0 h-full min-h-0 flex-col overflow-hidden panel rounded-[var(--c-radius,16px)]"
      >
        {/* Segmented header matching Plan | Schedule (permanent, non-closeable) */}
        <div className="shrink-0 flex items-center gap-1.5 px-[var(--c-plan-px,12px)] pt-[var(--c-plan-pt,10px)] pb-2 border-b border-outline-variant/60 font-body-ui text-[12px]">
          <div className="seg min-w-0 flex-1">
            <div
              role="tablist"
              aria-label="Ask Scripture or Listen"
              className="seg-tabs relative w-full items-center gap-0.5 rounded-lg bg-surface-container p-0.5"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0.5 left-0.5 top-0.5 w-[calc(50%-3px)] rounded-md bg-surface shadow-sm transition-transform duration-[340ms] ease-[cubic-bezier(0.4,0.05,0.15,1)] motion-reduce:transition-none"
                style={{ transform: mode === "ask" ? "translateX(0)" : "translateX(calc(100% + 2px))" }}
              />
              {tab("ask", "Ask Scripture", "auto_awesome")}
              {tab("listen", "Listen", "mic")}
            </div>
          </div>

          {mode === "ask" && accountStatus === "signedIn" && (
            <button
              type="button"
              onClick={openAccountModal}
              className="hidden sm:flex items-center gap-1 px-2 py-0.5 min-h-6 rounded-full text-[11.5px] font-body-ui ctl text-on-surface-variant max-w-[110px] truncate shrink-0"
              title={`Signed in as ${email}. Click to view account.`}
            >
              <span className="material-symbols-outlined text-[13px] shrink-0">account_circle</span>
              <span className="truncate">{email?.split("@")[0]}</span>
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {mode === "ask" ? (
            <ErrorBoundary compact label="Ask Scripture">
              <AiSearchPanel
                embedded
                onNavigate={onNavigate}
                activeRef={activeRef}
                onClose={() => {}}
              />
            </ErrorBoundary>
          ) : (
            <ErrorBoundary compact label="Live Listen">
              <LiveListenPanel
                embedded
                onPreview={onPreviewListen}
                onGoLive={onGoLiveListen}
                onUndoLive={onUndoLive}
                canUndoLive={canUndoLive}
                onOpenStrongsNumber={onOpenStrongsNumber}
                onAskStrongsTerm={(question) => {
                  void useAiSearchStore.getState().ask(question);
                }}
              />
            </ErrorBoundary>
          )}
        </div>
      </aside>
    </>
  );
}
