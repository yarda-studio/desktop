import type { PresentState } from "./presentation.ts";
import type { ChapterText } from "./tauri.ts";

/** A state together with the text it needs, so a reference is never drawn with another verse's words. */
export interface OutputFrame {
  state: PresentState;
  chapter: ChapterText | null;
  parallelChapter: ChapterText | null;
}

type LoadChapter = (module: string, book: string, chapter: number) => Promise<ChapterText>;

const MAX_CHAPTERS = 8;

/**
 * Turns the states an output receives into frames to draw. A new verse replaces
 * the old one only when its own chapter has loaded; until then the old frame
 * stays up. Loads that finish after something newer arrived are ignored. Black,
 * standby, hidden text and logo never wait for a load.
 */
export function createFrameLoader(load: LoadChapter, show: (frame: OutputFrame) => void) {
  const chapters = new Map<string, ChapterText>();
  /** Chapters that would not load; tried again on the next send. */
  const failed = new Set<string>();
  let shown: OutputFrame | null = null;
  let latest: PresentState | null = null;
  let stopped = false;

  const keyOf = (module: string, s: PresentState) => `${module}|${s.book}|${s.chapter}`;

  function keep(key: string, chapter: ChapterText) {
    chapters.delete(key);
    chapters.set(key, chapter);
    if (chapters.size > MAX_CHAPTERS) chapters.delete(chapters.keys().next().value!);
  }

  function draw(frame: OutputFrame) {
    shown = frame;
    show(frame);
  }

  /** Draw `latest` if all of its text is here. */
  function tryDraw(): boolean {
    const s = latest!;
    if (s.slide || s.slideDoc) {
      draw({ state: s, chapter: null, parallelChapter: null });
      return true;
    }
    const chapter = chapters.get(keyOf(s.primaryModule, s));
    const wantsParallel = s.parallelMode && s.parallelModule;
    const parallelChapter = wantsParallel ? chapters.get(keyOf(s.parallelModule!, s)) : null;
    if (!chapter || parallelChapter === undefined) return false;
    draw({ state: s, chapter, parallelChapter });
    return true;
  }

  async function fetchInto(module: string, s: PresentState) {
    const key = keyOf(module, s);
    if (chapters.has(key)) return;
    try {
      const chapter = await load(module, s.book, s.chapter);
      keep(key, chapter);
    } catch {
      // No text: the reference is shown on its own, which is better than the wrong words.
      if (stopped || !latest || keyOf(module, latest) !== key) return;
      chapters.set(key, { module_id: module, book: s.book, chapter: s.chapter, verses: [] });
      failed.add(key);
    }
  }

  return {
    receive(state: PresentState) {
      latest = state;
      for (const key of failed) chapters.delete(key);
      failed.clear();
      if (tryDraw()) return;
      if (shown) {
        const { black, emergency, hideText, logo } = state;
        draw({ ...shown, state: { ...shown.state, black, emergency, hideText, logo } });
      }
      const loads = [fetchInto(state.primaryModule, state)];
      if (state.parallelMode && state.parallelModule) loads.push(fetchInto(state.parallelModule, state));
      void Promise.all(loads).then(() => {
        if (!stopped && latest === state) tryDraw();
      });
    },
    stop() {
      stopped = true;
    },
  };
}
