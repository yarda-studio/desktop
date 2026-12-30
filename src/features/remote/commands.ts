import { useAppStore } from "../../store/app";
import { useCountdown } from "../countdown/countdownStore";
import { planOwnsView } from "../plan/planLogic";
import { usePlan } from "../plan/planStore";
import { useSlidesLive } from "../slides/liveStore";
import { useSongsLive } from "../songs/liveStore";
import type { RemoteAction } from "./api";
import { stepScripture } from "./registry";
import { phoneTarget, usePhoneTab } from "./target";

/** Move the live content one step. */
function step(delta: 1 | -1) {
  const app = useAppStore.getState();
  const view = phoneTarget(app.liveSource, app.view, usePhoneTab.getState().tab);
  // A running service plan steps the whole running order, across tabs.
  const plan = usePlan.getState();
  if (planOwnsView(plan.items[plan.activeIndex], view)) {
    void plan.step(delta);
    return;
  }
  if (view === "songs") {
    const songs = useSongsLive.getState();
    if (!songs.live) { if (delta > 0) songs.goLive(0); }
    else songs.stepLive(delta);
  } else if (view === "slides") {
    const slides = useSlidesLive.getState();
    if (!slides.live) { if (delta > 0) void slides.goLive(); }
    else void slides.stepLive(delta);
  } else if (view === "live") {
    void stepScripture(delta);
  }
}

function goTo(tab: "live" | "songs" | "slides") {
  usePhoneTab.setState({ tab });
  useAppStore.getState().setView(tab);
}

/** Do what a button press on the phone asks for, using the same state the on-screen buttons change. */
export function runRemoteCommand(action: RemoteAction) {
  const app = useAppStore.getState();
  switch (action) {
    case "next": return step(1);
    case "prev": return step(-1);
    case "black": return app.setLiveBlack(!app.liveBlack);
    case "standby": return app.setLiveEmergency(!app.liveEmergency);
    case "clear":
      return app.restoreOutput();
    case "timer-toggle": {
      const c = useCountdown.getState();
      if (c.status === "running") c.pause();
      else if (c.status === "paused") c.resume();
      else c.start();
      return;
    }
    case "timer-reset": return useCountdown.getState().reset();
    case "goto-live": return goTo("live");
    case "goto-songs": return goTo("songs");
    case "goto-slides": return goTo("slides");
  }
}
