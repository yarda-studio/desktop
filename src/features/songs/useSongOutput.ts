import { useAppStore } from "../../store/app";
import { selectEffectiveSongTheme } from "../../store/slices/presentationThemeSlice";
import { useOutputState } from "../../hooks/useOutputState";
import type { PresentState, SongSlidePayload } from "../../lib/presentation";
import { useSongsLive } from "./liveStore";

/** A full output state carrying `slide`, with the rest filled from the app's current presentation settings. */
export function useSongPresentState(slide: SongSlidePayload | null, next?: PresentState["next"]): PresentState {
  const songTheme = useAppStore(selectEffectiveSongTheme);
  return useOutputState({ slide: slide ?? { text: "", label: "" }, presentationTheme: songTheme, next });
}

/** The slide after the live one, for the stage display. */
export function liveNext(live: ReturnType<typeof useSongsLive.getState>["live"]): PresentState["next"] {
  const n = live?.slides[live.index + 1];
  return live && n ? { label: `${live.title} — ${n.label}`, text: n.text } : undefined;
}

export function liveSlidePayload(live: ReturnType<typeof useSongsLive.getState>["live"]): SongSlidePayload | null {
  if (!live) return null;
  const slide = live.slides[live.index];
  if (!slide) return null;
  return {
    text: slide.text,
    label: `${live.title} — ${slide.label}`,
    copyright: live.copyright || undefined,
  };
}

/** The output state for the live song slide, or null when no song is live. */
export function useLiveSongState(): PresentState | null {
  const live = useSongsLive((s) => s.live);
  const state = useSongPresentState(liveSlidePayload(live), liveNext(live));
  return live ? state : null;
}
