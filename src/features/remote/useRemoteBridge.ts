import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "../../lib/tauri";
import { useAppStore } from "../../store/app";
import { useCountdown } from "../countdown/countdownStore";
import { useSlidesLive } from "../slides/liveStore";
import { pageText } from "../slides/pages";
import { useSongsLive } from "../songs/liveStore";
import { stripRichTags } from "../songs/richText";
import { remoteApi, type RemoteAction } from "./api";
import { runRemoteCommand } from "./commands";
import { useRemoteStore } from "./remoteStore";
import { phoneTarget, usePhoneTab } from "./target";

const ACTIONS: readonly string[] = [
  "next",
  "prev",
  "black",
  "clear",
  "standby",
  "timer-toggle",
  "timer-reset",
  "goto-live",
  "goto-songs",
  "goto-slides",
];

/** The text of the live scripture verse, for the phone to show. */
function useLiveVerseText(enabled: boolean): string {
  const ref = useAppStore((s) => s.currentRef);
  const module = useAppStore((s) => s.primaryModule);
  const [text, setText] = useState("");
  useEffect(() => {
    if (!enabled || !module) { setText(""); return; }
    let cancelled = false;
    api.getChapter(module, ref.book, ref.chapter)
      .then((ch) => {
        if (cancelled) return;
        const v = ch.verses.find((x) => x.verse === ref.verse);
        setText(v ? v.spans.filter((s) => !s.is_footnote && !s.is_title).map((s) => s.text).join("").replace(/\s+/g, " ").trim() : "");
      })
      .catch(() => { if (!cancelled) setText(""); });
    return () => { cancelled = true; };
  }, [enabled, module, ref.book, ref.chapter, ref.verse]);
  return text;
}

/**
 * Connects the app to the phone remote while the presentation workspace is
 * open: runs the commands the phone sends and publishes a summary of what is
 * live for the phone to show. Publishes nothing while the remote is off.
 */
export function useRemoteBridge() {
  const enabled = useRemoteStore((s) => s.status.enabled);
  const openView = useAppStore((s) => s.view);
  const source = useAppStore((s) => s.liveSource);
  const phoneTab = usePhoneTab((s) => s.tab);
  const view = phoneTarget(source, openView, phoneTab);
  const hidden = useAppStore((s) => s.liveTextHidden);
  const logo = useAppStore((s) => s.liveLogo);
  const black = useAppStore((s) => s.liveBlack);
  const emergency = useAppStore((s) => s.liveEmergency);
  const ref = useAppStore((s) => s.currentRef);
  const songLive = useSongsLive((s) => s.live);
  const slideLive = useSlidesLive((s) => s.live);
  const slideLivePage = useSlidesLive((s) => s.livePage);
  const timerStatus = useCountdown((s) => s.status);
  const timerTitle = useCountdown((s) => s.title);
  const timerEndsAt = useCountdown((s) => s.endsAt);
  const timerRemaining = useCountdown((s) => s.remainingMs);
  const verseText = useLiveVerseText(enabled && view === "live");

  useEffect(() => { void useRemoteStore.getState().refresh(); }, []);

  // Once the operator moves to another tab, the phone's own choice of tab is over.
  useEffect(() => { if (phoneTab && phoneTab !== openView) usePhoneTab.setState({ tab: null }); }, [phoneTab, openView]);

  useEffect(() => {
    const unlisten = listen<string>("remote-command", (e) => {
      if (ACTIONS.includes(e.payload)) runRemoteCommand(e.payload as RemoteAction);
    });
    return () => { unlisten.then((f) => f()); };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let tab = "other", label = "", text = "";
    if (view === "songs") {
      tab = "songs";
      const slide = songLive?.slides[songLive.index];
      if (songLive && slide) { label = `${songLive.title} — ${slide.label}`; text = stripRichTags(slide.text); }
    } else if (view === "slides") {
      tab = "slides";
      if (slideLive) {
        const pageCount = slideLive.pages.length;
        label = pageCount > 1 ? `${slideLive.title} — Page ${slideLivePage + 1} of ${pageCount}` : slideLive.title;
        text = pageText(slideLive.pages[slideLivePage]);
      }
    } else if (view === "live") {
      tab = "scriptures";
      label = `${ref.book} ${ref.chapter}:${ref.verse}`;
      text = verseText;
    }
    const snapshot = {
      tab, label, text, black, emergency, hidden, logo,
      timer: { status: timerStatus, title: timerTitle, endsAt: timerEndsAt, remainingMs: timerRemaining, configured: true },
    };
    const id = setTimeout(() => { remoteApi.publishState(JSON.stringify(snapshot)).catch(() => {}); }, 80);
    return () => clearTimeout(id);
  }, [enabled, view, black, emergency, hidden, logo, ref, songLive, slideLive, slideLivePage, timerStatus, timerTitle, timerEndsAt, timerRemaining, verseText]);
}
