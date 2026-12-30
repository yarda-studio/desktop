import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useStageStore } from "../features/stage/stageStore";
import { useWebOutput } from "../features/remote/webOutput";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/app";
import { useOutputStore } from "../store/outputStore";
import { usePresentationCloseSync } from "./usePresentationCloseSync";

const CHECK_MS = 2000;

/**
 * Keeps the output store true to the real window. Mounted once by the
 * presentation top bar: it notices displays being plugged in or out and a
 * window that has gone away, and keeps the computer awake while anything is
 * being shown.
 */
export function usePresentationOutput() {
  const presentationActive = useAppStore((s) => s.presentationActive);
  const ndiOmtMode = useAppStore((s) => s.ndiOmtMode);
  const output = useOutputStore();
  const stageActive = useStageStore((s) => s.active);
  const webOutput = useWebOutput((s) => s.status.enabled);

  usePresentationCloseSync(() => useOutputStore.getState().closed());

  useEffect(() => {
    api.setVirtualOutputMode(ndiOmtMode).catch(() => {});
    const unlisten = listen<boolean>("presentation-display", (e) => useOutputStore.getState().setDisplayLost(!e.payload));
    return () => { unlisten.then((f) => f()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void useOutputStore.getState().refreshMonitors();
    const timer = setInterval(() => void useOutputStore.getState().refreshMonitors(), CHECK_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!presentationActive) return;
    let missing = 0;
    const timer = setInterval(async () => {
      const size = await api.getPresentationWindowSize().catch(() => undefined);
      if (size === undefined || useOutputStore.getState().opening) return; // could not ask, or it is being replaced
      missing = size ? 0 : missing + 1;
      // Twice in a row, so closing it on purpose is never reported as a fault.
      if (missing >= 2 && useAppStore.getState().presentationActive) useOutputStore.getState().closed(true);
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [presentationActive]);

  const inUse = presentationActive || stageActive || webOutput;
  useEffect(() => {
    if (!inUse) return;
    api.setKeepAwake(true).catch((e) => console.error("[output] could not keep the computer awake", e));
    return () => { api.setKeepAwake(false).catch(() => {}); };
  }, [inUse]);

  return {
    ...output,
    presentationActive,
    toggle: () => (presentationActive ? output.close() : output.open()),
  };
}
