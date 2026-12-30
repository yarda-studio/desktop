import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../../lib/tauri";
import { useStageStore } from "./stageStore";

/**
 * Opens and closes the stage display window and keeps `active` right when the
 * operator closes it with its own close button.
 */
export function useStageWindow() {
  const active = useStageStore((s) => s.active);
  const setActive = useStageStore((s) => s.setActive);
  const error = useStageStore((s) => s.error);
  const setError = useStageStore((s) => s.setError);

  useEffect(() => {
    const unlisten = listen("stage-closed", () => setActive(false));
    return () => { unlisten.then((f) => f()); };
  }, [setActive]);

  async function open(monitorIndex?: number) {
    setError(null);
    try {
      await api.openStageWindow(monitorIndex);
      setActive(true);
    } catch (e) {
      setError(`The stage display could not be opened (${String(e)}).`);
    }
  }

  async function close() {
    setError(null);
    try {
      await api.closeStageWindow();
      setActive(false);
    } catch (e) {
      setError(`The stage display could not be closed (${String(e)}).`);
    }
  }

  return { active, error, open, close };
}
