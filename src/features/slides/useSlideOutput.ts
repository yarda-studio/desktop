import { useOutputState } from "../../hooks/useOutputState";
import type { PresentState } from "../../lib/presentation";
import { toPayload, type SlideDoc } from "./api";
import { useSlidesLive } from "./liveStore";
import { pageText } from "./pages";

/** A full output state carrying page `page` of `slide`, with the rest filled from the app's current presentation settings. */
export function useSlidePresentState(slide: SlideDoc | null, page: number, next?: PresentState["next"]): PresentState {
  return useOutputState(slide ? { slideDoc: toPayload(slide, page), next } : { slide: { text: "", label: "" } });
}

/**
 * What the stage display should list as coming next: the live slide's next
 * page, or once it is on its last page, the next scheduled slide's title.
 */
function upNext(live: SlideDoc | null, livePage: number, schedule: { id: number; title: string }[]): PresentState["next"] {
  if (!live) return undefined;
  const nextPage = live.pages[livePage + 1];
  if (nextPage) return { label: "Next page", text: pageText(nextPage) || `Page ${livePage + 2}` };
  const at = live.id != null ? schedule.findIndex((s) => s.id === live.id) : -1;
  const upcoming = at >= 0 ? schedule[at + 1] : undefined;
  return upcoming ? { label: "Next slide", text: upcoming.title } : undefined;
}

/** The output state for the live slide, or null when no slide is live. */
export function useLiveSlideState(): PresentState | null {
  const live = useSlidesLive((s) => s.live);
  const livePage = useSlidesLive((s) => s.livePage);
  const schedule = useSlidesLive((s) => s.schedule);
  const state = useSlidePresentState(live, livePage, upNext(live, livePage, schedule));
  return live ? state : null;
}
