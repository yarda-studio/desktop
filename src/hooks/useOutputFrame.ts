import { useEffect, useState } from "react";
import { createFrameLoader, type OutputFrame } from "../lib/outputFrame";
import { listenPresentation, type PresentState } from "../lib/presentation";
import { api } from "../lib/tauri";

/** What an output screen should draw right now: the relayed state with its own text. */
export function useOutputFrame(onState?: (state: PresentState) => void): OutputFrame | null {
  const [frame, setFrame] = useState<OutputFrame | null>(null);
  useEffect(() => {
    const loader = createFrameLoader(api.getChapter, setFrame);
    const unlisten = listenPresentation((state) => {
      loader.receive(state);
      onState?.(state);
    });
    return () => { unlisten(); loader.stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return frame;
}
