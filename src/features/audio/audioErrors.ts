export type AudioErrorContext =
  | "playback"
  | "no_source"
  | "save_chapter"
  | "download_book"
  | "download_pack"
  | "clear_cache"
  | "engine_crash";

export interface FormatAudioErrorOptions {
  context?: AudioErrorContext;
  isCached?: boolean;
  mediaErrorCode?: number | null;
  isOnline?: boolean;
}

const DEFAULT_MESSAGES: Record<AudioErrorContext, string> = {
  playback: "Unable to play this chapter right now. Please try again.",
  no_source: "Audio isn't available for this chapter right now.",
  save_chapter: "Couldn't save this chapter offline. Please try again.",
  download_book: "Couldn't download this book's audio. Please try again.",
  download_pack: "Audio download didn't complete. Please try again.",
  clear_cache: "Couldn't clear the offline audio cache. Please try again.",
  engine_crash: "The audio player ran into an unexpected issue. Press Retry to reload it.",
};

function isDownloadContext(context: AudioErrorContext): boolean {
  return (
    context === "save_chapter" ||
    context === "download_book" ||
    context === "download_pack"
  );
}

function readErrorDetails(err: unknown): {
  name: string;
  code: number | null;
  text: string;
} {
  if (err && typeof err === "object") {
    const obj = err as { name?: unknown; message?: unknown; code?: unknown };
    const name = typeof obj.name === "string" ? obj.name : "";
    const message = typeof obj.message === "string" ? obj.message : "";
    const code = typeof obj.code === "number" ? obj.code : null;
    const text = `${name} ${message}`.trim().toLowerCase();
    return { name, code, text };
  }
  const str = typeof err === "string" ? err : err == null ? "" : String(err);
  return { name: "", code: null, text: str.toLowerCase() };
}

/**
 * Maps any browser `DOMException`, `MediaError`, Tauri backend `AppError`, or
 * runtime error into a safe, user-facing frontend message.
 *
 * Returns `null` for benign playback/load interruptions (`AbortError` /
 * `MEDIA_ERR_ABORTED`) so callers avoid flashing spurious error banners.
 * Never returns raw backend strings, URLs, OS errors, or stack traces.
 */
export function formatAudioError(
  err: unknown,
  options: FormatAudioErrorOptions = {},
): string | null {
  const context: AudioErrorContext = options.context ?? "playback";
  const { name, code, text } = readErrorDetails(err);
  const mediaCode = options.mediaErrorCode ?? code;

  if (context === "engine_crash") {
    return DEFAULT_MESSAGES.engine_crash;
  }

  // Benign interruptions when switching chapters, seeking, or closing the player.
  if (
    name === "AbortError" ||
    text.includes("aborterror") ||
    text.includes("play() request was interrupted") ||
    mediaCode === 1
  ) {
    return null;
  }

  // Cancelled offline pack download.
  if (text.includes("cancelled") || text.includes("canceled")) {
    return "Audio download was cancelled.";
  }

  // Autoplay blocked by WebView / browser policy.
  if (
    name === "NotAllowedError" ||
    text.includes("notallowederror") ||
    text.includes("user didn't interact") ||
    text.includes("user gesture")
  ) {
    return "Press Play to start audio playback.";
  }

  if (context === "no_source") {
    return DEFAULT_MESSAGES.no_source;
  }

  const offline =
    options.isOnline === false ||
    (options.isOnline === undefined &&
      typeof navigator !== "undefined" &&
      navigator.onLine === false);

  if (offline && !options.isCached && context !== "clear_cache") {
    return isDownloadContext(context)
      ? "You're offline. Connect to the internet to download audio."
      : "You're offline. Connect to the internet or play a saved offline chapter.";
  }

  // Storage quota / disk space errors.
  if (
    text.includes("no space") ||
    text.includes("enospc") ||
    text.includes("disk full") ||
    text.includes("os error 28") ||
    text.includes("quota")
  ) {
    return "Not enough storage space to save audio offline.";
  }

  // Local filesystem / permission errors.
  if (
    text.includes("io error") ||
    text.includes("permission") ||
    text.includes("eacces") ||
    text.includes("eperm") ||
    text.includes("read-only") ||
    text.includes("os error 13")
  ) {
    return context === "clear_cache"
      ? "Couldn't clear saved audio files. Check device permissions and try again."
      : "Couldn't access audio storage on this device. Check permissions and try again.";
  }

  // Network / timeout / upstream mirror errors.
  if (
    mediaCode === 2 ||
    text.includes("network error") ||
    text.includes("timed out") ||
    text.includes("timeout") ||
    text.includes("failed to fetch") ||
    text.includes("error sending request") ||
    text.includes("dns") ||
    text.includes("connection") ||
    text.includes("unreachable") ||
    text.includes("non-audio") ||
    text.includes("too small") ||
    text.includes("status") ||
    text.includes("reqwest") ||
    text.includes("404") ||
    text.includes("429") ||
    text.includes("500") ||
    text.includes("502") ||
    text.includes("503") ||
    text.includes("504")
  ) {
    return isDownloadContext(context)
      ? "Couldn't download the audio right now. Check your internet connection and try again."
      : "Couldn't reach the audio service. Check your connection and try again, or try Download mode.";
  }

  // Media decode / unsupported source errors (e.g. WebKit NotSupportedError).
  if (
    name === "NotSupportedError" ||
    mediaCode === 3 ||
    mediaCode === 4 ||
    text.includes("notsupportederror") ||
    text.includes("not supported") ||
    text.includes("no supported source") ||
    text.includes("decode") ||
    text.includes("mp3")
  ) {
    if (options.isCached) {
      return "This saved audio file couldn't be played. Try playing again or re-downloading it.";
    }
    if (isDownloadContext(context)) {
      return "This chapter's audio isn't available to download right now. Please try again later.";
    }
    return "Unable to load this chapter audio right now. Check your connection and try again, or try Download mode.";
  }

  // Invalid chapter/book metadata or non-Tauri web preview environment.
  if (
    text.includes("unknown bible book") ||
    text.includes("only has") ||
    text.includes("unknown kjv audio")
  ) {
    return "Audio isn't available for the selected chapter.";
  }

  if (text.includes("__tauri_internals__") || text.includes("invoke")) {
    return "Audio playback is only available in the desktop app.";
  }

  return DEFAULT_MESSAGES[context];
}
