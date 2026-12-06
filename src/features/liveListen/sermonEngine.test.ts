import test from "node:test";
import assert from "node:assert/strict";
import {
  SermonEngine,
  findQuoteSpanInTranscript,
  pickMatchingSentenceSpan,
  type DetectedPassage,
} from "./sermonEngine.ts";
import { appendFinalChunkToEntries, attachDetectionsToEntries } from "./liveListenStore.ts";

test("detects spoken references immediately and gates autoLive behind manual guard", () => {
  let detections: DetectedPassage[] = [];
  const autoLiveCalls: DetectedPassage[] = [];

  const engine = new SermonEngine({
    onDetections: (d) => {
      detections = d;
    },
    onAutoLive: (item) => {
      autoLiveCalls.push(item);
    },
  });

  engine.setAutoLive(true);
  engine.markManualNavigation(10_000);

  // Within manual guard (3s), autoLive does not hijack operator
  engine.ingestTranscript({
    text: "Turn to Romans 8:28",
    isFinal: true,
    nowMs: 11_000,
  });
  assert.equal(detections.length, 1);
  assert.equal(detections[0].book, "Romans");
  assert.equal(detections[0].verse, 28);
  assert.equal(autoLiveCalls.length, 0);

  // After manual guard expires, verified match triggers autoLive
  engine.ingestTranscript({
    text: "Look at John 3:16",
    isFinal: true,
    nowMs: 15_000,
  });
  assert.equal(autoLiveCalls.length, 1);
  assert.equal(autoLiveCalls[0].book, "John");
  assert.equal(autoLiveCalls[0].verse, 16);
});

test("uses rolling transcript window for vague hints and replaces superseded guesses", async () => {
  let latestDetections: DetectedPassage[] = [];
  let capturedWindow = "";

  const engine = new SermonEngine({
    onDetections: (d) => {
      latestDetections = d;
    },
    async sermonAiDetect(req) {
      capturedWindow = req.transcriptWindow;
      return {
        intent: "correction",
        supersedesPrevious: true,
        hintSummary: "Jeremiah 29:11 correction",
        hits: [{ book: "Jeremiah", chapter: 29, verse: 11, confidence: "match" }],
      };
    },
  });

  engine.ingestTranscript({ text: "Turn to Isaiah 40", isFinal: true, nowMs: 1_000 });
  engine.ingestTranscript({
    text: "Wait no, sorry I meant the plans I have for you to give you a future and hope",
    isFinal: true,
    nowMs: 6_000,
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.match(capturedWindow, /Turn to Isaiah 40/);
  assert.equal(latestDetections.length, 1);
  assert.equal(latestDetections[0].book, "Jeremiah");
  assert.equal(latestDetections[0].supersedesPrevious, true);
});

test("steps follow-along locally when preacher reads the next verse", () => {
  const steps: Array<{ verse?: number; part?: number }> = [];
  const engine = new SermonEngine({
    onDetections: () => {},
    onFollowStep: (s) => steps.push(s),
  });

  engine.setContext({
    activeRef: { book: "Psalms", chapter: 23, verse: 1 },
    chapterVerses: [
      { verse: 1, text: "The LORD is my shepherd; I shall not want." },
      { verse: 2, text: "He maketh me to lie down in green pastures: he leadeth me beside the still waters." },
    ],
  });

  engine.ingestTranscript({
    text: "He makes me lie down in green pastures and leads me beside the still waters",
    isFinal: true,
    nowMs: 5_000,
  });

  assert.deepEqual(steps, [{ verse: 2 }]);
});

test("forceAiSearch classifies short 10s clip context immediately", async () => {
  let called = 0;
  const detections: Array<{ book: string; verse: number }> = [];
  const engine = new SermonEngine({
    sermonAiDetect: async () => {
      called += 1;
      return {
        intent: "hint",
        supersedesPrevious: false,
        hintSummary: "No condemnation in Christ",
        hits: [{ book: "Romans", chapter: 8, verse: 1, confidence: "match" }],
      };
    },
    onDetections: (items) => {
      for (const item of items) detections.push({ book: item.book, verse: item.verse });
    },
  });

  engine.ingestTranscript({ text: "no condemnation", isFinal: true, nowMs: 1_000, skipAi: true });
  assert.equal(called, 0);
  assert.equal(engine.forceAiSearch(1_200), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(called, 1);
  assert.deepEqual(detections, [{ book: "Romans", verse: 1 }]);
});

test("highlights exact quote phrase and sentence spans on transcript entries", () => {
  const quote = findQuoteSpanInTranscript(
    "Good evening church, for God so loved the world that he gave his only begotten Son tonight",
    "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish",
  );
  assert.equal(quote?.text, "for God so loved the world that he gave his only begotten Son");

  const sentence = pickMatchingSentenceSpan(
    "Let's welcome everyone. Remember how the apostle Paul spoke about no condemnation in Christ.",
    "No condemnation in Christ Jesus",
  );
  assert.equal(
    sentence?.text,
    "Remember how the apostle Paul spoke about no condemnation in Christ.",
  );

  const entries = [
    {
      id: "tx-1",
      text: "Please open your Bibles to Romans 8:28 this morning.",
      timestampMs: 1_000,
      highlights: [],
    },
  ];
  const updated = attachDetectionsToEntries(entries, [
    {
      id: "det-1",
      book: "Romans",
      chapter: 8,
      verse: 28,
      source: "spoken_ref",
      confidence: "match",
      detectedAtMs: 1_000,
      matchedText: "Romans 8:28",
      matchStart: 27,
      matchEnd: 38,
      sourceUtteranceText: "Please open your Bibles to Romans 8:28 this morning.",
    },
    {
      id: "det-2",
      book: "Romans",
      chapter: 8,
      verse: 29,
      source: "sermon_ai",
      confidence: "related",
      detectedAtMs: 1_000,
      matchedText: "Romans 8:28",
      matchStart: 27,
      matchEnd: 38,
      sourceUtteranceText: "Please open your Bibles to Romans 8:28 this morning.",
    },
  ]);

  assert.equal(updated[0].highlights.length, 1);
  assert.equal(
    updated[0].text.slice(updated[0].highlights[0].start, updated[0].highlights[0].end),
    "Romans 8:28",
  );
  assert.equal(updated[0].highlights[0].passage.verse, 28);
});

test("merges mid-sentence chunks into smooth paragraphs and detects split spoken refs", () => {
  let entries = appendFinalChunkToEntries([], "Turn with me to John chapter 3", 1_000);
  entries = appendFinalChunkToEntries(entries, "verse 16 today.", 2_200);
  entries = appendFinalChunkToEntries(entries, "Let's read it together.", 6_000);

  assert.equal(entries.length, 2);
  assert.equal(entries[0].text, "Turn with me to John chapter 3 verse 16 today.");
  assert.equal(entries[1].text, "Let's read it together.");

  let detections: DetectedPassage[] = [];
  const engine = new SermonEngine({
    onDetections: (d) => {
      detections = d;
    },
  });
  engine.ingestTranscript({ text: "Turn with me to John", isFinal: true, nowMs: 1_000 });
  engine.ingestTranscript({ text: "chapter 3 verse 16", isFinal: true, nowMs: 2_000 });
  assert.equal(detections[0]?.book, "John");
  assert.equal(detections[0]?.chapter, 3);
  assert.equal(detections[0]?.verse, 16);
  assert.equal(detections[0]?.matchedText, "John chapter 3 verse 16");
});

test("focuses search from scripture cues and keeps searching consecutive paraphrased verses", async () => {
  const aiWindows: string[] = [];
  const quoteQueries: string[] = [];
  let latest: DetectedPassage[] = [];

  const engine = new SermonEngine({
    localQuoteSearch: async (phrase) => {
      quoteQueries.push(phrase);
      if (/virtuously/i.test(phrase)) {
        return [
          {
            book: "Proverbs",
            chapter: 31,
            verse: 29,
            text: "Many daughters have done virtuously, but thou excellest them all.",
          },
        ];
      }
      return [];
    },
    sermonAiDetect: async (req) => {
      aiWindows.push(req.transcriptWindow);
      if (/daughters/i.test(req.transcriptWindow)) {
        return {
          intent: "hint",
          supersedesPrevious: false,
          hintSummary: "Daughters verse",
          hits: [{ book: "Jeremiah", chapter: 16, verse: 2, confidence: "related" }],
        };
      }
      return { intent: "none", supersedesPrevious: false, hits: [] };
    },
    onDetections: (items) => {
      latest = items;
    },
  });

  engine.ingestTranscript({
    text: "They say the Bible tells, there's a verse that talks about the daughters.",
    isFinal: true,
    nowMs: 1_000,
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(aiWindows.length, 1);
  assert.match(aiWindows[0], /^there's a verse|^talks about the daughters/);

  engine.ingestTranscript({
    text: 'Yeah He says, "Dar has done virtuously."',
    isFinal: true,
    nowMs: 2_000,
  });
  await new Promise((r) => setTimeout(r, 10));

  assert.ok(quoteQueries.some((q) => q === '"Dar has done virtuously."' || q === 'Dar has done virtuously.'));
  assert.equal(latest[0]?.book, "Proverbs");
  assert.equal(latest[0]?.chapter, 31);
  assert.equal(latest[0]?.verse, 29);
});
