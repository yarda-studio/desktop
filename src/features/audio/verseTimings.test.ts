import test from "node:test";
import assert from "node:assert/strict";
import {
  adjacentChapter,
  alignVerseTimingsFromEnvelope,
  CHAPTER_COUNTS,
  estimateVerseTimings,
  findSpeechPauses,
  formatAudioTime,
  verseAtTime,
  verseFractionAtTime,
  verseProgressSeekTime,
  verseSeekTime,
} from "./verseTimings.ts";
import { ALL_BOOKS } from "../../lib/books.ts";

test("CHAPTER_COUNTS covers all 66 canonical books (1189 chapters total)", () => {
  assert.equal(CHAPTER_COUNTS.length, ALL_BOOKS.length);
  const total = CHAPTER_COUNTS.reduce((a, b) => a + b, 0);
  assert.equal(total, 1189);
});

test("estimateVerseTimings partitions chapter duration monotonically", () => {
  const verses = [
    { verse: 1, text: "In the beginning God created the heaven and the earth." },
    { verse: 2, text: "And the earth was without form, and void; and darkness was upon the face of the deep." },
    { verse: 3, text: "And God said, Let there be light: and there was light." },
  ];
  const timings = estimateVerseTimings(verses, 60, 3);
  assert.equal(timings.length, 3);
  assert.equal(timings[0].startSec, 3);
  assert.equal(timings[2].endSec, 60);
  assert.ok(timings[0].endSec === timings[1].startSec);
  assert.ok(timings[1].endSec === timings[2].startSec);
  // Longer verse 2 gets a larger window than verse 1
  assert.ok(timings[1].endSec - timings[1].startSec > timings[0].endSec - timings[0].startSec);
});

test("alignVerseTimingsFromEnvelope snaps Normal and Theatrical boundaries to speech pauses", () => {
  const step = 0.05;
  const dur = 30.0;
  const n = Math.round(dur / step);
  // Simulate Theatrical track: 0..4.8s announcement+music, 4.8..10.2s v1, pause 10.2..11.2s,
  // 11.2..20.5s v2, pause 20.5..21.4s, 21.4..27.0s v3, 27.0..30.0s music outro
  const rms = new Array<number>(n).fill(0.06); // music bed
  const fillSpeech = (startSec: number, endSec: number, amp = 0.45) => {
    const lo = Math.round(startSec / step);
    const hi = Math.min(n, Math.round(endSec / step));
    for (let i = lo; i < hi; i++) rms[i] = amp;
  };
  fillSpeech(0.5, 2.2, 0.38); // Chapter announcement
  fillSpeech(4.8, 10.2); // v1
  fillSpeech(11.2, 20.5); // v2
  fillSpeech(21.4, 27.0); // v3

  const verses = [
    { verse: 1, text: "First verse spoken at moderate pace here." },
    { verse: 2, text: "Second verse is noticeably longer than the first and third verses combined in phrasing." },
    { verse: 3, text: "Third verse closes the chapter." },
  ];

  const pauses = findSpeechPauses(rms, step, "theatrical");
  assert.ok(pauses.length >= 3);

  const aligned = alignVerseTimingsFromEnvelope(
    verses,
    { duration_sec: dur, step_sec: step, rms },
    "theatrical",
  );
  assert.equal(aligned.length, 3);
  assert.ok(Math.abs(aligned[0].startSec - 4.8) <= 0.25, `v1 start ${aligned[0].startSec}`);
  assert.ok(Math.abs(aligned[1].startSec - 11.2) <= 0.25, `v2 start ${aligned[1].startSec}`);
  assert.ok(Math.abs(aligned[2].startSec - 21.4) <= 0.25, `v3 start ${aligned[2].startSec}`);
  assert.equal(aligned[2].endSec, dur);
});

test("findSpeechPauses and alignVerseTimingsFromEnvelope separate speech from steady Theatrical music beds", () => {
  const step = 0.05;
  const dur = 32.0;
  const n = Math.round(dur / step);
  // Steady orchestral music bed sits at ~0.18 during pauses (~38% of speech avg)
  const rms = new Array<number>(n).fill(0.18);
  const fillModulatedSpeech = (startSec: number, endSec: number) => {
    const lo = Math.round(startSec / step);
    const hi = Math.min(n, Math.round(endSec / step));
    for (let i = lo; i < hi; i++) {
      rms[i] = 0.48 + 0.26 * Math.sin(i * 1.9);
    }
  };
  fillModulatedSpeech(0.5, 2.2); // Chapter title
  fillModulatedSpeech(5.2, 11.0); // v1
  fillModulatedSpeech(12.2, 22.0); // v2
  fillModulatedSpeech(23.1, 29.0); // v3

  const verses = [
    { verse: 1, text: "First theatrical verse over steady score." },
    { verse: 2, text: "Second theatrical verse is roughly twice as long as the first verse here." },
    { verse: 3, text: "Third theatrical verse finishes." },
  ];

  const pauses = findSpeechPauses(rms, step, "theatrical");
  assert.ok(pauses.some((p) => p.endSec >= 5.0 && p.endSec <= 5.5));
  assert.ok(pauses.some((p) => p.endSec >= 12.0 && p.endSec <= 12.5));
  assert.ok(pauses.some((p) => p.endSec >= 22.9 && p.endSec <= 23.4));

  const aligned = alignVerseTimingsFromEnvelope(
    verses,
    { duration_sec: dur, step_sec: step, rms },
    "theatrical",
  );
  assert.ok(Math.abs(aligned[0].startSec - 5.2) <= 0.3, `v1 start ${aligned[0].startSec}`);
  assert.ok(Math.abs(aligned[1].startSec - 12.2) <= 0.3, `v2 start ${aligned[1].startSec}`);
  assert.ok(Math.abs(aligned[2].startSec - 23.1) <= 0.3, `v3 start ${aligned[2].startSec}`);
});

test("verseFractionAtTime and verseProgressSeekTime preserve intra-verse position across styles", () => {
  const normalTimings = [
    { verse: 1, startSec: 4.5, endSec: 8.5 },
    { verse: 2, startSec: 8.5, endSec: 16.5 },
  ];
  const theatricalTimings = [
    { verse: 1, startSec: 6.0, endSec: 11.0 },
    { verse: 2, startSec: 11.0, endSec: 21.0 },
  ];
  const vf = verseFractionAtTime(normalTimings, 12.5); // halfway through v2 (8.5..16.5)
  assert.deepEqual(vf, { verse: 2, fraction: 0.5 });
  const target = verseProgressSeekTime(theatricalTimings, vf!.verse, vf!.fraction);
  assert.equal(target, 16.0); // halfway through theatrical v2 (11.0..21.0)
});

test("verseSeekTime and verseAtTime round-trip cleanly", () => {
  const timings = estimateVerseTimings(
    [
      { verse: 1, text: "First verse text here." },
      { verse: 2, text: "Second verse text here, a bit longer than the first." },
      { verse: 3, text: "Third verse text." },
    ],
    40,
    2,
  );
  assert.equal(verseSeekTime(timings, 1), 0);
  assert.equal(verseSeekTime(timings, 2), timings[1].startSec);
  assert.equal(verseAtTime(timings, 0.5), 1);
  assert.equal(verseAtTime(timings, timings[1].startSec + 0.1), 2);
  assert.equal(verseAtTime(timings, 39.9), 3);
});

test("adjacentChapter crosses book boundaries and stops at ends", () => {
  assert.equal(adjacentChapter("Genesis", 1, -1), null);
  assert.deepEqual(adjacentChapter("Genesis", 50, 1), { book: "Exodus", chapter: 1 });
  assert.deepEqual(adjacentChapter("Exodus", 1, -1), { book: "Genesis", chapter: 50 });
  assert.equal(adjacentChapter("Revelation", 22, 1), null);
});

test("formatAudioTime formats mm:ss and h:mm:ss", () => {
  assert.equal(formatAudioTime(0), "0:00");
  assert.equal(formatAudioTime(65), "1:05");
  assert.equal(formatAudioTime(3661), "1:01:01");
});
