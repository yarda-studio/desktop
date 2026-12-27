import test from "node:test";
import assert from "node:assert/strict";
import {
  computePcm16Rms,
  computeRms,
  createRollingAudioBuffer,
  createVadAccumulator,
  decodeBase64Float32,
  decodeBase64Int16,
  DEFAULT_MAX_RECORDING_MS,
  downsampleTo16kPcm,
  extractChannel,
  formatNdiDeviceId,
  formatOmtDeviceId,
  isNdiDeviceId,
  isOmtDeviceId,
  parseNdiDeviceAddress,
  parseOmtDeviceAddress,
  removeDcOffset,
  splitPcmFrames,
  TARGET_SAMPLE_RATE,
} from "./audioCapture.ts";
import { createAudioMonitorBuffer, resampleFloatPcm } from "./audioMonitor.ts";
import {
  buildDeepgramUrl,
  deepgramAuthSubprotocol,
  parseDeepgramMessage,
} from "./sttClient.ts";
import { buildEngineContextMessage, parseEngineServerMessage } from "./engineClient.ts";
import {
  filterQuoteSearchResults,
  loadSavedLiveListenPrefs,
  resolveQuoteSearchModules,
} from "./liveListenStore.ts";

test("extractChannel picks left, right, or mono mix cleanly", () => {
  const left = new Float32Array([0.75, 0.5]);
  const right = new Float32Array([0.25, 0.0]);

  assert.deepEqual(Array.from(extractChannel(left, right, "left")), [0.75, 0.5]);
  assert.deepEqual(Array.from(extractChannel(left, right, "right")), [0.25, 0.0]);
  const mixed = Array.from(extractChannel(left, right, "mix"));
  assert.ok(Math.abs(mixed[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(mixed[1] - 0.25) < 1e-6);
});

test("removeDcOffset strips constant bias without changing AC signal", () => {
  const biased = new Float32Array([0.06, 0.04, 0.06, 0.04]);
  const clean = removeDcOffset(biased);
  assert.ok(Math.abs(computeRms(clean) - 0.01) < 1e-6);
  const zeroMean = new Float32Array([0.02, -0.02, 0.02, -0.02]);
  assert.equal(removeDcOffset(zeroMean), zeroMean);
});

test("downsampleTo16kPcm converts 48kHz buffers at 3:1 ratio", () => {
  const src = new Float32Array(480);
  src.fill(0.5);
  const pcm = downsampleTo16kPcm(src, 48_000);
  assert.equal(pcm.length, 160);
  assert.ok(pcm[0] > 16000 && pcm[0] <= 16500);
  assert.ok(computeRms(src) > 0.49);
});

test("createVadAccumulator buffers speech with pre-roll and flushes on silence", () => {
  const segments: Int16Array[] = [];
  const vad = createVadAccumulator({
    sampleRate: TARGET_SAMPLE_RATE,
    speechThreshold: 0.02,
    preRollMs: 50,
    minSegmentMs: 100,
    maxSegmentMs: 400,
    silenceMs: 80,
    onSegment: (seg) => segments.push(seg),
  });

  // 800 samples = 50ms silence pre-roll
  vad.push(new Int16Array(800), 0.002);
  // 2400 samples = 150ms speech
  vad.push(new Int16Array(2400).fill(5000), 0.1);
  // 1600 samples = 100ms silence -> triggers flush
  vad.push(new Int16Array(1600), 0.002);

  assert.equal(segments.length, 1);
  // Includes pre-roll + speech + trailing silence
  assert.ok(segments[0].length >= 2400);
});

test("buildDeepgramUrl sets Nova-3 parameters and caps keyterms", () => {
  assert.equal(deepgramAuthSubprotocol("eyJhbGciOi.payload.sig"), "bearer");
  assert.equal(deepgramAuthSubprotocol("dg_raw_api_key_hex"), "token");
  const url = buildDeepgramUrl(["John", "Habakkuk", "Song of Solomon"]);
  const parsed = new URL(url);
  assert.equal(parsed.protocol, "wss:");
  assert.equal(parsed.searchParams.get("model"), "nova-3");
  assert.equal(parsed.searchParams.get("sample_rate"), "16000");
  assert.deepEqual(parsed.searchParams.getAll("keyterm"), [
    "John",
    "Habakkuk",
    "Song of Solomon",
  ]);
});

test("parseDeepgramMessage extracts final and interim transcripts", () => {
  const raw = JSON.stringify({
    type: "Results",
    is_final: true,
    channel: { alternatives: [{ transcript: "Open to Romans chapter 8" }] },
  });
  assert.deepEqual(parseDeepgramMessage(raw), {
    text: "Open to Romans chapter 8",
    isFinal: true,
  });
  assert.equal(parseDeepgramMessage(JSON.stringify({ type: "Metadata" })), null);
});

test("filterQuoteSearchResults requires at least 4 overlapping content words", () => {
  const hits = filterQuoteSearchResults(
    "for God so loved the world that he gave his only begotten son",
    [
      {
        module_id: "KJV",
        book: "John",
        chapter: 3,
        verse: 16,
        text: "For God so loved the world, that he gave his only begotten Son, that whosoever believeth...",
        highlights: [],
      },
      {
        module_id: "KJV",
        book: "1 John",
        chapter: 4,
        verse: 9,
        text: "In this was manifested the love of God toward us...",
        highlights: [],
      },
    ],
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].book, "John");
  assert.equal(hits[0].verse, 16);

  // Also matches unique rare KJV phrase despite STT accent drift ("Dar" for "Thou")
  const proverbHits = filterQuoteSearchResults('Yeah He says, "Dar has done virtuously."', [
    {
      module_id: "KJV",
      book: "Proverbs",
      chapter: 31,
      verse: 29,
      text: "Many daughters have done virtuously, but thou excellest them all.",
      highlights: [],
    },
  ]);
  assert.equal(proverbHits.length, 1);
  assert.equal(proverbHits[0].book, "Proverbs");

  // Uncued casual speech with 1 rare overlapping word must not fire a false quote match
  const casualHits = filterQuoteSearchResults(
    "And then sister we have discussed this",
    [
      {
        module_id: "KJV",
        book: "Luke",
        chapter: 24,
        verse: 14,
        text: "And they discussed together all things.",
        highlights: [],
      },
    ],
    false,
  );
  assert.equal(casualHits.length, 0);
  assert.equal(proverbHits[0].verse, 29);
});

test("parseEngineServerMessage handles transcript and verified detection events", () => {
  const ctx = JSON.parse(
    buildEngineContextMessage({
      activeRef: { book: "Romans", chapter: 8, verse: 28 },
      queuedRefs: [{ book: "John", chapter: 3, verse: 16 }],
    }),
  );
  assert.equal(ctx.type, "context");
  assert.equal(ctx.active_ref.book, "Romans");
  assert.equal(ctx.queued_refs.length, 1);

  const det = parseEngineServerMessage(
    JSON.stringify({
      type: "detection",
      intent: "hint",
      supersedes_previous: true,
      summary: "God's plans for peace",
      hits: [{ book: "Jeremiah", chapter: 29, verse: 11, confidence: "match" }],
    }),
  );
  assert.ok(det && det.type === "detection");
  assert.equal(det.response.supersedesPrevious, true);
  assert.equal(det.response.hits[0].book, "Jeremiah");
  assert.equal(det.response.hits[0].verse, 11);
});

test("createRollingAudioBuffer keeps up to 10s of chronological PCM and loads safe prefs", () => {
  assert.equal(DEFAULT_MAX_RECORDING_MS, 10_000);
  const ring = createRollingAudioBuffer(1000, 10); // max 10 samples
  ring.push(new Int16Array([1, 2, 3, 4]));
  ring.push(new Int16Array([5, 6, 7, 8]));
  ring.push(new Int16Array([9, 10, 11, 12]));
  assert.deepEqual(Array.from(ring.snapshot()), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(Array.from(ring.snapshot(400)), [9, 10, 11, 12]);

  const prefs = loadSavedLiveListenPrefs();
  assert.equal(prefs.sttMode, "auto");
  assert.equal(prefs.channelMode, "mix");
  assert.equal(prefs.followAlong, true);
  assert.equal(prefs.smartListen, false);
  assert.equal(prefs.detectionMode, "notify");
  assert.deepEqual(prefs.searchModules, []);
  assert.equal(prefs.omtManualAddress, "");
  assert.equal(prefs.monitorVolume, 0.8);

  assert.deepEqual(resolveQuoteSearchModules("KJV", []), ["KJV"]);
  assert.deepEqual(resolveQuoteSearchModules("NIV", ["KJV", "NIV", "WEB", "KJV"]), ["NIV", "KJV", "WEB"]);

  const crossBibleHits = filterQuoteSearchResults("for God so loved the world that he gave his only", [
    { module_id: "KJV", book: "John", chapter: 3, verse: 16, text: "For God so loved the world, that he gave his only begotten Son", highlights: [] },
    { module_id: "WEB", book: "John", chapter: 3, verse: 16, text: "For God so loved the world, that he gave his one and only Son", highlights: [] },
  ]);
  assert.equal(crossBibleHits.length, 1);
  assert.equal(crossBibleHits[0].book, "John");

  const backlog = new Int16Array(10_000).fill(4000);
  assert.ok(computePcm16Rms(backlog) > 0.1);
  assert.equal(computePcm16Rms(new Int16Array(100)), 0);
  const slices = splitPcmFrames(backlog, 4096);
  assert.equal(slices.length, 3);
  assert.equal(slices[0].length, 4096);
  assert.equal(slices[2].length, 10_000 - 8192);
});

test("OMT device ID helpers, base64 PCM decoding, and audio monitor buffer work", () => {
  const id = formatOmtDeviceId("STUDIO-PC (Mix)");
  assert.equal(id, "omt:STUDIO-PC (Mix)");
  assert.equal(isOmtDeviceId(id), true);
  assert.equal(isOmtDeviceId("default"), false);
  assert.equal(parseOmtDeviceAddress(id), "STUDIO-PC (Mix)");
  assert.equal(parseOmtDeviceAddress("omt:   "), null);

  const ndiId = formatNdiDeviceId("DESKTOP (vMix Audio - Master)");
  assert.equal(ndiId, "ndi:DESKTOP (vMix Audio - Master)");
  assert.equal(isNdiDeviceId(ndiId), true);
  assert.equal(isNdiDeviceId(id), false);
  assert.equal(parseNdiDeviceAddress(ndiId), "DESKTOP (vMix Audio - Master)");
  assert.equal(parseNdiDeviceAddress("ndi:   "), null);

  // Little-endian Int16 [1000, -1000]
  const i16Bytes = new Uint8Array(4);
  new DataView(i16Bytes.buffer).setInt16(0, 1000, true);
  new DataView(i16Bytes.buffer).setInt16(2, -1000, true);
  const i16B64 = Buffer.from(i16Bytes).toString("base64");
  assert.deepEqual(Array.from(decodeBase64Int16(i16B64)), [1000, -1000]);

  // Little-endian Float32 [0.25, -0.5]
  const f32Bytes = new Uint8Array(8);
  new DataView(f32Bytes.buffer).setFloat32(0, 0.25, true);
  new DataView(f32Bytes.buffer).setFloat32(4, -0.5, true);
  const f32B64 = Buffer.from(f32Bytes).toString("base64");
  const decodedF32 = decodeBase64Float32(f32B64);
  assert.ok(Math.abs(decodedF32[0] - 0.25) < 1e-6);
  assert.ok(Math.abs(decodedF32[1] + 0.5) < 1e-6);

  // Resample 44.1kHz -> 48kHz preserves approximate length ratio
  const src = new Float32Array(441).fill(0.5);
  const resampled = resampleFloatPcm(src, 44_100, 48_000);
  assert.equal(resampled.length, 480);

  // Monitor ring buffer prebuffers, plays, and caps overflow latency
  const buf = createAudioMonitorBuffer(1000, {
    prebufferMs: 20, // 20 samples
    targetBufferMs: 40, // 40 samples
    maxBufferMs: 80, // 80 samples
  });
  buf.push(new Float32Array(10).fill(0.5), 1000);
  const out = new Float32Array(15);
  assert.equal(buf.read(out), 0); // Not primed yet (< 20 samples)

  buf.push(new Float32Array(20).fill(0.5), 1000);
  assert.equal(buf.read(out), 15);
  assert.ok(Math.abs(out[0] - 0.5) < 1e-6);

  // Pushing more than maxBufferMs trims down to targetBufferMs
  buf.push(new Float32Array(100).fill(0.25), 1000);
  assert.ok(buf.bufferedSamples() <= 80);

  // Continuous resampling across chunk boundaries (48 kHz -> 44.1 kHz) stays smooth
  const rbuf = createAudioMonitorBuffer(44_100, {
    prebufferMs: 20,
    targetBufferMs: 100,
    maxBufferMs: 300,
  });
  let phase = 0;
  const freq = 440;
  for (let c = 0; c < 4; c += 1) {
    const chunk = new Float32Array(960);
    for (let i = 0; i < chunk.length; i += 1) {
      chunk[i] = 0.5 * Math.sin((2 * Math.PI * freq * phase) / 48_000);
      phase += 1;
    }
    rbuf.push(chunk, 48_000);
  }
  const rout = new Float32Array(3000);
  const taken = rbuf.read(rout);
  assert.equal(taken, 3000);
  let maxDelta = 0;
  for (let i = 1; i < taken; i += 1) {
    maxDelta = Math.max(maxDelta, Math.abs(rout[i] - rout[i - 1]));
  }
  // Max per-sample delta of a 440 Hz, 0.5-amp sine at 44.1 kHz is ~0.0313
  assert.ok(maxDelta < 0.04, `expected smooth resampled sine, got maxDelta=${maxDelta}`);
});
