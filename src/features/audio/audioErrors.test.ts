import test from "node:test";
import assert from "node:assert/strict";
import { formatAudioError } from "./audioErrors.ts";

test("formatAudioError ignores benign AbortError and MEDIA_ERR_ABORTED", () => {
  const abortDom = Object.assign(new Error("The play() request was interrupted"), {
    name: "AbortError",
  });
  assert.equal(formatAudioError(abortDom), null);
  assert.equal(formatAudioError("AbortError: The operation was aborted."), null);
  assert.equal(formatAudioError(null, { mediaErrorCode: 1 }), null);
});

test("formatAudioError hides NotSupportedError and browser internals behind user-friendly text", () => {
  const domErr = Object.assign(new Error("The operation is not supported."), {
    name: "NotSupportedError",
  });
  const msg = formatAudioError(domErr, { context: "playback", isOnline: true });
  assert.ok(msg);
  assert.ok(!msg.includes("NotSupportedError"));
  assert.ok(!msg.includes("operation is not supported"));

  const cachedMsg = formatAudioError(domErr, {
    context: "playback",
    isCached: true,
    isOnline: true,
  });
  assert.ok(cachedMsg);
  assert.ok(cachedMsg.toLowerCase().includes("saved audio file"));

  const mediaDecodeMsg = formatAudioError(null, {
    context: "playback",
    mediaErrorCode: 3,
    isOnline: true,
  });
  assert.ok(mediaDecodeMsg);
  assert.ok(!mediaDecodeMsg.includes("MEDIA_ERR"));
});

test("formatAudioError strips backend URLs, OS errors, and database errors", () => {
  const netMsg = formatAudioError(
    "Network error: https://archive.org/download/kjvaudiodramatized1/A02___06_Exodus______ENGKJVO2DA.mp3: error sending request",
    { context: "playback", isOnline: true },
  );
  assert.ok(netMsg);
  assert.ok(!netMsg.includes("archive.org"));
  assert.ok(!netMsg.includes("Network error:"));
  assert.ok(!netMsg.includes("reqwest"));

  const netDownloadMsg = formatAudioError("Network error: Unexpected non-audio response from https://example.com/a.mp3", {
    context: "save_chapter",
    isOnline: true,
  });
  assert.ok(netDownloadMsg);
  assert.ok(!netDownloadMsg.includes("example.com"));
  assert.ok(netDownloadMsg.toLowerCase().includes("download"));

  const diskMsg = formatAudioError("IO error: No space left on device (os error 28)", {
    context: "download_pack",
    isOnline: true,
  });
  assert.equal(diskMsg, "Not enough storage space to save audio offline.");

  const permMsg = formatAudioError("IO error: Permission denied (os error 13)", {
    context: "clear_cache",
    isOnline: true,
  });
  assert.ok(permMsg);
  assert.ok(!permMsg.includes("os error 13"));
  assert.ok(!permMsg.includes("IO error"));

  const unknownBackend = formatAudioError("Database error: SQLITE_BUSY at page 4", {
    context: "playback",
    isOnline: true,
  });
  assert.equal(unknownBackend, "Unable to play this chapter right now. Please try again.");
});

test("formatAudioError handles offline, autoplay blocked, cancellation, no_source, and engine crash", () => {
  const offlinePlay = formatAudioError(new Error("failed"), {
    context: "playback",
    isOnline: false,
  });
  assert.ok(offlinePlay?.toLowerCase().includes("offline"));

  const offlineDownload = formatAudioError(new Error("failed"), {
    context: "download_book",
    isOnline: false,
  });
  assert.ok(offlineDownload?.toLowerCase().includes("offline"));

  const offlineCachedPlay = formatAudioError(null, {
    context: "playback",
    isCached: true,
    mediaErrorCode: 4,
    isOnline: false,
  });
  assert.ok(offlineCachedPlay?.toLowerCase().includes("saved audio file"));

  const notAllowed = Object.assign(new Error("play() failed because user didn't interact"), {
    name: "NotAllowedError",
  });
  assert.equal(formatAudioError(notAllowed, { isOnline: true }), "Press Play to start audio playback.");

  assert.equal(
    formatAudioError("Audio pack download cancelled.", { context: "download_pack", isOnline: true }),
    "Audio download was cancelled.",
  );

  assert.equal(
    formatAudioError(null, { context: "no_source", isOnline: true }),
    "Audio isn't available for this chapter right now.",
  );

  const crashMsg = formatAudioError(new Error("TypeError: undefined is not an object"), {
    context: "engine_crash",
  });
  assert.ok(crashMsg);
  assert.ok(!crashMsg.includes("TypeError"));
});
