import { ALL_BOOKS } from "../../lib/books.ts";

export interface VerseTiming {
  verse: number;
  startSec: number;
  endSec: number;
}

export interface PlainVerseInput {
  verse: number;
  text: string;
}

export interface AudioEnvelopeInput {
  duration_sec: number;
  step_sec: number;
  rms: readonly number[];
}

export interface SpeechPause {
  startSec: number;
  endSec: number;
  durationSec: number;
  depth: number;
}

/** Chapter counts in canonical `ALL_BOOKS` order (Genesis .. Revelation). */
export const CHAPTER_COUNTS: readonly number[] = [
  // OT
  50, 40, 27, 36, 34, 24, 21, 4, 31, 24, 22, 25, 29, 36, 10, 13, 10, 42, 150, 31, 12, 8, 66, 52,
  5, 48, 12, 14, 3, 9, 1, 4, 7, 3, 3, 3, 2, 14, 4,
  // NT
  28, 16, 24, 21, 28, 16, 16, 13, 6, 6, 4, 4, 5, 3, 6, 4, 3, 1, 13, 5, 5, 3, 5, 1, 1, 1, 22,
];

function spokenWeight(text: string): number {
  const clean = text.replace(/\s+/g, " ").trim();
  let punct = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === "," || ch === ";" || ch === ":") punct += 2.5;
    else if (ch === "." || ch === "!" || ch === "?") punct += 5.0;
  }
  return Math.max(12, clean.length + punct + 8);
}

/**
 * Estimates per-verse `[startSec, endSec]` spans across a chapter MP3 when
 * the real speech-band audio envelope has not yet loaded (or in non-Tauri web preview).
 */
export function estimateVerseTimings(
  verses: readonly PlainVerseInput[],
  durationSec: number,
  introSec?: number,
  style: "normal" | "theatrical" = "normal",
): VerseTiming[] {
  if (verses.length === 0 || !Number.isFinite(durationSec) || durationSec <= 0) {
    return [];
  }

  const isTheatrical = style === "theatrical";
  const leadIn =
    introSec !== undefined
      ? introSec
      : Math.min(isTheatrical ? 5.2 : 4.2, durationSec * (isTheatrical ? 0.1 : 0.08));
  const tailOut =
    introSec !== undefined || durationSec <= 20
      ? 0
      : Math.min(isTheatrical ? 2.4 : 1.2, durationSec * (isTheatrical ? 0.04 : 0.02));
  const bodyDuration = Math.max(0.1, durationSec - leadIn - tailOut);

  const weights = verses.map((v) => spokenWeight(v.text));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);

  const timings: VerseTiming[] = [];
  let cursor = leadIn;
  for (let i = 0; i < verses.length; i++) {
    const span = (weights[i] / totalWeight) * bodyDuration;
    const startSec = i === 0 ? leadIn : cursor;
    const endSec = i === verses.length - 1 ? durationSec : cursor + span;
    timings.push({ verse: verses[i].verse, startSec, endSec });
    cursor = endSec;
  }
  return timings;
}

/**
 * Extracts speech pauses/valleys from a 300–3400 Hz speech-band RMS envelope.
 * For Theatrical audio, combines RMS level with 50 ms syllable-modulation flux
 * so sustained orchestral music beds during inter-verse pauses do not mask pauses,
 * and uses a local 80th-percentile baseline so loud SFX do not create false dips.
 */
export function findSpeechPauses(
  rms: readonly number[],
  stepSec: number,
  style: "normal" | "theatrical",
): SpeechPause[] {
  const n = rms.length;
  if (n === 0 || stepSec <= 0) return [];

  const isTheatrical = style === "theatrical";
  const flux = new Float64Array(n);
  if (isTheatrical) {
    for (let i = 1; i < n; i++) {
      flux[i] = Math.abs(rms[i] - rms[i - 1]);
    }
  }

  const halfR = Math.max(0, Math.floor(0.15 / stepSec / 2));
  const halfF = Math.max(1, Math.floor(0.3 / stepSec / 2));
  const act = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const loR = Math.max(0, i - halfR);
    const hiR = Math.min(n - 1, i + halfR);
    let sumR = 0;
    for (let k = loR; k <= hiR; k++) sumR += rms[k];
    const avgR = sumR / (hiR - loR + 1);

    if (!isTheatrical) {
      act[i] = avgR;
    } else {
      const loF = Math.max(0, i - halfF);
      const hiF = Math.min(n - 1, i + halfF);
      let sumF = 0;
      for (let k = loF; k <= hiF; k++) sumF += flux[k];
      const avgF = sumF / (hiF - loF + 1);
      act[i] = 0.5 * avgR + 0.5 * 2.0 * avgF;
    }
  }

  const locRadius = Math.max(1, Math.round(3.0 / stepSec));
  const ratio = new Float64Array(n);
  const scratch: number[] = [];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - locRadius);
    const hi = Math.min(n - 1, i + locRadius);
    scratch.length = 0;
    for (let k = lo; k <= hi; k++) scratch.push(act[k]);
    scratch.sort((a, b) => a - b);
    const ref = Math.max(1e-6, scratch[Math.floor(scratch.length * 0.8)]);
    ratio[i] = act[i] / ref;
  }

  const thresh = isTheatrical ? 0.4 : 0.22;
  const minPauseSec = 0.25;
  const pauses: SpeechPause[] = [];

  let i = 0;
  while (i < n) {
    if (ratio[i] < thresh) {
      let j = i;
      let minR = ratio[i];
      while (j < n && ratio[j] < thresh) {
        if (ratio[j] < minR) minR = ratio[j];
        j++;
      }
      const durationSec = (j - i) * stepSec;
      if (durationSec >= minPauseSec) {
        pauses.push({
          startSec: i * stepSec,
          endSec: j * stepSec,
          durationSec,
          depth: Math.max(0, 1 - minR),
        });
      }
      i = j + 1;
    } else {
      i++;
    }
  }
  return pauses;
}

/**
 * Aligns chapter verses to real audio using 2D Dynamic Programming over
 * detected speech pauses, jointly selecting intro end (`t0`), outro start (`tN`),
 * and each inter-verse boundary so verse switches track the actual voice.
 */
export function alignVerseTimingsFromEnvelope(
  verses: readonly PlainVerseInput[],
  envelope: AudioEnvelopeInput,
  style: "normal" | "theatrical",
): VerseTiming[] {
  const dur = envelope.duration_sec;
  if (verses.length === 0 || !Number.isFinite(dur) || dur <= 0) {
    return [];
  }
  const N = verses.length;
  const pauses = findSpeechPauses(envelope.rms, envelope.step_sec, style);
  if (pauses.length === 0) {
    return estimateVerseTimings(verses, dur, undefined, style);
  }

  const isTheatrical = style === "theatrical";
  const weights = verses.map((v) => spokenWeight(v.text));
  const totalW = weights.reduce((a, b) => a + b, 0);
  const cumW = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) cumW[i + 1] = cumW[i] + weights[i];

  const introTarget = isTheatrical ? 5.2 : 4.5;
  const outroTarget = isTheatrical ? 2.2 : 1.2;

  let starts = pauses.filter((p) => p.endSec >= 1.4 && p.endSec <= Math.min(20, dur * 0.3));
  if (starts.length === 0) {
    starts = [{ startSec: 0, endSec: introTarget, durationSec: 0.5, depth: 0.8 }];
  } else if (starts.length > 8) {
    starts = [...starts]
      .sort(
        (a, b) =>
          (Math.abs(a.endSec - introTarget) - a.durationSec * a.depth * 1.5) -
          (Math.abs(b.endSec - introTarget) - b.durationSec * b.depth * 1.5),
      )
      .slice(0, 8);
  }

  let ends = pauses.filter((p) => p.startSec >= Math.max(dur * 0.65, dur - 25) && p.startSec <= dur);
  if (ends.length === 0) {
    ends = [{ startSec: Math.max(0.5, dur - outroTarget), endSec: dur, durationSec: outroTarget, depth: 0.8 }];
  } else if (ends.length > 8) {
    ends = [...ends]
      .sort(
        (a, b) =>
          (Math.abs(dur - a.startSec - outroTarget) - a.durationSec * a.depth * 1.5) -
          (Math.abs(dur - b.startSec - outroTarget) - b.durationSec * b.depth * 1.5),
      )
      .slice(0, 8);
  }

  if (N === 1) {
    const t0 = Math.min(starts[0].endSec, dur * 0.4);
    return [{ verse: verses[0].verse, startSec: t0, endSec: dur }];
  }

  let bestScore = Infinity;
  let bestPath: number[] | null = null;

  for (const ps0 of starts) {
    const t0 = ps0.endSec;
    for (const psN of ends) {
      const tN = psN.startSec;
      const body = tN - t0;
      if (body < N * 0.5) continue;
      const rate = totalW / body;
      if (rate < 6 || rate > 50) continue;

      const introPen =
        (t0 - introTarget) ** 2 * 0.08 - Math.min(2.2, ps0.durationSec) * ps0.depth * 1.2;
      const outroPen =
        (dur - tN - outroTarget) ** 2 * 0.1 - Math.min(2.2, psN.durationSec) * psN.depth * 1.2;

      const validP = pauses.filter((p) => p.endSec > t0 + 0.3 && p.endSec < tN - 0.3);
      type Cand = { t: number; bonus: number };
      const cands: Cand[][] = [[{ t: t0, bonus: 0 }]];
      const win = Math.max(8.0, body * 0.12);

      for (let i = 1; i < N; i++) {
        const expTi = t0 + (cumW[i] / totalW) * body;
        const local: Cand[] = [];
        for (const p of validP) {
          if (p.endSec >= expTi - win && p.endSec <= expTi + win) {
            const bonus = Math.min(3.2, Math.max(0.1, (p.durationSec - 0.15) * 2.8)) * p.depth;
            local.push({ t: p.endSec, bonus });
          }
        }
        local.push({ t: expTi, bonus: -1.4 });
        local.sort((a, b) => a.t - b.t);
        cands.push(local);
      }
      cands.push([{ t: tN, bonus: 0 }]);

      const dp: Float64Array[] = cands.map((c) => new Float64Array(c.length).fill(1e12));
      const back: Int32Array[] = cands.map((c) => new Int32Array(c.length));
      dp[0][0] = introPen + outroPen;

      for (let i = 1; i <= N; i++) {
        const expDur = weights[i - 1] / rate;
        const minSeg = Math.max(0.45, expDur * 0.4);
        const maxSeg = Math.max(8.0, expDur * 2.5);
        const expCumT = t0 + (cumW[i] / totalW) * body;
        const curCands = cands[i];
        const prevCands = cands[i - 1];
        const prevDp = dp[i - 1];

        for (let j = 0; j < curCands.length; j++) {
          const { t: tCur, bonus } = curCands[j];
          let bestC = 1e12;
          let bestK = 0;
          for (let k = 0; k < prevCands.length; k++) {
            const seg = tCur - prevCands[k].t;
            if (seg < minSeg || seg > maxSeg) continue;
            const relErr = ((seg - expDur) / Math.max(1, expDur)) ** 2 * 4.0;
            const drift = (tCur - expCumT) ** 2 * 0.015;
            const cost = prevDp[k] + relErr + drift - bonus;
            if (cost < bestC) {
              bestC = cost;
              bestK = k;
            }
          }
          dp[i][j] = bestC;
          back[i][j] = bestK;
        }
      }

      if (dp[N][0] < bestScore) {
        bestScore = dp[N][0];
        const path = new Array<number>(N + 1);
        let idx = 0;
        for (let i = N; i >= 0; i--) {
          path[i] = cands[i][idx].t;
          idx = back[i][idx];
        }
        bestPath = path;
      }
    }
  }

  if (!bestPath) {
    return estimateVerseTimings(verses, dur, undefined, style);
  }

  // Compensate slightly (~120ms) for smoothing onset smear and audio output buffer
  // latency so verse transitions occur as the spoken phrase is heard, never ahead of it.
  const LATENCY_COMP_SEC = 0.12;
  for (let i = 1; i < N; i++) {
    const maxSafe = bestPath[i + 1] - 0.25;
    bestPath[i] = Math.min(maxSafe, bestPath[i] + LATENCY_COMP_SEC);
  }

  const timings: VerseTiming[] = [];
  for (let i = 0; i < N; i++) {
    timings.push({
      verse: verses[i].verse,
      startSec: bestPath[i],
      endSec: i === N - 1 ? dur : bestPath[i + 1],
    });
  }
  return timings;
}

/**
 * Target playback timestamp when starting from a specific verse.
 * Verse 1 starts at 0 so the listener hears the chapter opening cleanly.
 */
export function verseSeekTime(timings: readonly VerseTiming[], verse: number): number {
  if (verse <= 1 || timings.length === 0) return 0;
  const hit = timings.find((t) => t.verse === verse);
  if (hit) return hit.startSec;
  const after = timings.find((t) => t.verse > verse);
  return after ? after.startSec : 0;
}

/**
 * Returns the verse number and intra-verse fraction `[0..1)` at `currentTimeSec`,
 * used so hot-swapping Normal <-> Theatrical resumes at the exact same verse phrase.
 */
export function verseFractionAtTime(
  timings: readonly VerseTiming[],
  currentTimeSec: number,
): { verse: number; fraction: number } | null {
  if (timings.length === 0) return null;
  for (let i = 0; i < timings.length; i++) {
    const t = timings[i];
    if (i === timings.length - 1 || currentTimeSec < t.endSec) {
      const span = Math.max(0.1, t.endSec - t.startSec);
      const frac = Math.min(0.98, Math.max(0, (currentTimeSec - t.startSec) / span));
      return { verse: t.verse, fraction: frac };
    }
  }
  return null;
}

/** Computes a target seek timestamp from a verse number and intra-verse fraction `[0..1)`. */
export function verseProgressSeekTime(
  timings: readonly VerseTiming[],
  verse: number,
  fraction = 0,
): number {
  if (timings.length === 0) return 0;
  const hit = timings.find((t) => t.verse === verse) ?? timings[0];
  const clampedFrac = Math.min(0.98, Math.max(0, fraction));
  if (verse <= 1 && clampedFrac === 0) return 0;
  return hit.startSec + clampedFrac * Math.max(0, hit.endSec - hit.startSec);
}

/** Returns the verse number corresponding to `currentTimeSec`, or null if empty. */
export function verseAtTime(timings: readonly VerseTiming[], currentTimeSec: number): number | null {
  if (timings.length === 0) return null;
  if (currentTimeSec <= timings[0].endSec) return timings[0].verse;
  for (let i = 1; i < timings.length; i++) {
    if (currentTimeSec < timings[i].endSec) {
      return timings[i].verse;
    }
  }
  return timings[timings.length - 1].verse;
}

/** Moves to the previous or next chapter across book boundaries, or null at Genesis 1 / Rev 22. */
export function adjacentChapter(
  book: string,
  chapter: number,
  delta: -1 | 1,
): { book: string; chapter: number } | null {
  const idx = ALL_BOOKS.findIndex((b) => b.toLowerCase() === book.toLowerCase());
  if (idx === -1) return null;
  const maxChapter = CHAPTER_COUNTS[idx];
  const nextChapter = chapter + delta;
  if (nextChapter >= 1 && nextChapter <= maxChapter) {
    return { book: ALL_BOOKS[idx], chapter: nextChapter };
  }
  const nextBookIdx = idx + delta;
  if (nextBookIdx < 0 || nextBookIdx >= ALL_BOOKS.length) return null;
  return {
    book: ALL_BOOKS[nextBookIdx],
    chapter: delta > 0 ? 1 : CHAPTER_COUNTS[nextBookIdx],
  };
}

/** Formats seconds as `m:ss` (or `h:mm:ss` for long chapters like Psalm 119). */
export function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}
