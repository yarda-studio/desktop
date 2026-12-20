/**
 * Unified Speech-to-Text & External Engine controller supporting:
 *   - Hosted Sermon Engine (`services/sermon-engine` via Supabase `engine-session`)
 *   - Cloud streaming STT fallback (Deepgram Nova-3 via private Supabase `stt-token`)
 *   - Local Offline Engine Sidecar (`ws://127.0.0.1:<port>/ws/listen`)
 *   - Local Offline Whisper STT fallback (`whisper-cli` + GGML model via Tauri)
 */

import { getSupabase } from "../../lib/supabase.ts";
import { api, type LocalSttStatus } from "../../lib/tauri.ts";
import {
  connectEngineWebSocket,
  fetchHostedEngineGrant,
  startLocalEngineSidecarUrl,
  type EngineContextPayload,
} from "./engineClient.ts";
import type { SermonAiResponse } from "./sermonEngine.ts";

export type SttMode = "auto" | "cloud" | "local";
export type ActiveSttProvider =
  | "engine_hosted"
  | "cloud"
  | "engine_local"
  | "local"
  | null;

export interface TranscriptChunk {
  text: string;
  isFinal: boolean;
  provider: Exclude<ActiveSttProvider, null>;
  /** True when the connected external engine already ran server/sidecar detection. */
  handlesDetectionExternally?: boolean;
}

export interface SttClientCallbacks {
  onTranscript: (chunk: TranscriptChunk) => void;
  onDetection?: (response: SermonAiResponse) => void;
  onProviderChange?: (provider: ActiveSttProvider, fallbackNote?: string) => void;
  onError?: (message: string) => void;
}

export interface SttController {
  readonly provider: Exclude<ActiveSttProvider, null>;
  readonly streamsLivePcm?: boolean;
  pushPcmFrame(pcm: Int16Array): void;
  pushSpeechSegment(pcm: Int16Array, promptHint?: string): void;
  sendContext?(ctx: EngineContextPayload): void;
  flushAi?(): void;
  stop(): Promise<void>;
}

interface SttTokenResponse {
  provider: string;
  token: string;
  expires_in_seconds: number;
  keyterms?: string[];
}

const DEEPGRAM_WS_ENDPOINT = "wss://api.deepgram.com/v1/listen";
const MAX_URL_KEYTERMS = 45;

export function deepgramAuthSubprotocol(token: string): "bearer" | "token" {
  // Deepgram `/v1/auth/grant` issues JWT access tokens (`header.payload.sig`), which
  // require the `bearer` WebSocket subprotocol, whereas raw API keys use `token`.
  return token.includes(".") ? "bearer" : "token";
}

export function buildDeepgramUrl(keyterms: readonly string[] = []): string {
  const params = new URLSearchParams({
    encoding: "linear16",
    sample_rate: "16000",
    channels: "1",
    model: "nova-3",
    language: "en",
    interim_results: "true",
    punctuate: "true",
    smart_format: "true",
    endpointing: "400",
  });
  for (const term of keyterms.slice(0, MAX_URL_KEYTERMS)) {
    const clean = term.trim();
    if (clean) params.append("keyterm", clean);
  }
  return `${DEEPGRAM_WS_ENDPOINT}?${params.toString()}`;
}

export function parseDeepgramMessage(raw: string): { text: string; isFinal: boolean } | null {
  try {
    const parsed = JSON.parse(raw) as {
      type?: string;
      is_final?: boolean;
      channel?: { alternatives?: Array<{ transcript?: string }> };
    };
    if (parsed.type && parsed.type !== "Results") return null;
    const text = parsed.channel?.alternatives?.[0]?.transcript?.trim() ?? "";
    if (!text) return null;
    return { text, isFinal: Boolean(parsed.is_final) };
  } catch {
    return null;
  }
}

let hostedEngineUnavailable = false;
let cachedDeepgramSession: {
  userId: string;
  expiresAtMs: number;
  data: SttTokenResponse;
} | null = null;

async function fetchDeepgramSessionToken(forceRefresh = false): Promise<SttTokenResponse> {
  const supabase = getSupabase();
  if (!supabase) {
    throw new Error("Sign in to use Cloud Speech-to-Text.");
  }
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) {
    throw new Error("Sign in to use Cloud Speech-to-Text.");
  }

  const userId = session.user?.id ?? "";
  if (
    !forceRefresh &&
    cachedDeepgramSession &&
    cachedDeepgramSession.userId === userId &&
    Date.now() < cachedDeepgramSession.expiresAtMs
  ) {
    return cachedDeepgramSession.data;
  }

  const { data, error } = await supabase.functions.invoke<SttTokenResponse>("stt-token");
  if (error) {
    cachedDeepgramSession = null;
    const maybeErr = error as { context?: Response; message?: string };
    let msg = maybeErr.message || "Couldn't start Cloud Speech-to-Text.";
    if (maybeErr.context && typeof maybeErr.context.json === "function") {
      try {
        const body = (await maybeErr.context.json()) as { message?: string };
        if (body?.message) msg = body.message;
      } catch {
        // Ignore body parse errors and keep fallback message.
      }
    } else if (/failed to send a request to the edge function/i.test(msg)) {
      msg = "Couldn't reach the Cloud Speech-to-Text function (stt-token). Check internet connection or Supabase deployment.";
    }
    throw new Error(msg);
  }
  if (!data?.token) {
    throw new Error("Cloud Speech-to-Text didn't return an active token.");
  }
  const ttlSec = Math.max(60, Number(data.expires_in_seconds ?? 300));
  cachedDeepgramSession = {
    userId,
    expiresAtMs: Date.now() + (ttlSec - 45) * 1000,
    data,
  };
  return data;
}

async function startHostedEngineController(
  callbacks: SttClientCallbacks,
  prefetchedGrant?: Awaited<ReturnType<typeof fetchHostedEngineGrant>>,
): Promise<SttController> {
  const grant = prefetchedGrant ?? (await fetchHostedEngineGrant());
  const conn = await connectEngineWebSocket(grant.ws_url, grant.token, {
    onTranscript(text, isFinal) {
      callbacks.onTranscript({
        text,
        isFinal,
        provider: "engine_hosted",
        handlesDetectionExternally: true,
      });
    },
    onDetection(response) {
      callbacks.onDetection?.(response);
    },
    onError: callbacks.onError,
  });

  callbacks.onProviderChange?.("engine_hosted");
  return {
    provider: "engine_hosted",
    pushPcmFrame(pcm) {
      conn.sendPcmFrame(pcm);
    },
    pushSpeechSegment() {},
    sendContext(ctx) {
      conn.sendContext(ctx);
    },
    flushAi() {
      conn.flushAi();
    },
    stop() {
      return conn.stop();
    },
  };
}

async function startLocalSidecarController(callbacks: SttClientCallbacks): Promise<SttController> {
  const wsUrl = await startLocalEngineSidecarUrl();
  const conn = await connectEngineWebSocket(wsUrl, undefined, {
    onTranscript(text, isFinal) {
      callbacks.onTranscript({
        text,
        isFinal,
        provider: "engine_local",
        handlesDetectionExternally: true,
      });
    },
    onDetection(response) {
      callbacks.onDetection?.(response);
    },
    onError: callbacks.onError,
  });

  callbacks.onProviderChange?.("engine_local");
  return {
    provider: "engine_local",
    pushPcmFrame(pcm) {
      conn.sendPcmFrame(pcm);
    },
    pushSpeechSegment() {},
    sendContext(ctx) {
      conn.sendContext(ctx);
    },
    flushAi() {
      conn.flushAi();
    },
    stop() {
      return conn.stop();
    },
  };
}

async function startCloudDeepgramController(
  callbacks: SttClientCallbacks,
  prefetchedToken?: SttTokenResponse,
): Promise<SttController> {
  const { token, keyterms = [] } = prefetchedToken ?? (await fetchDeepgramSessionToken());
  const url = buildDeepgramUrl(keyterms);

  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(url, [deepgramAuthSubprotocol(token), token]);
    socket.binaryType = "arraybuffer";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.close();
      reject(new Error("Timed out connecting to Cloud Speech-to-Text."));
    }, 5_000);

    socket.onopen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    };
    socket.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cachedDeepgramSession = null;
      reject(new Error("Couldn't connect to Cloud Speech-to-Text."));
    };
  });

  let closed = false;
  const keepAliveTimer = setInterval(() => {
    if (!closed && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "KeepAlive" }));
    }
  }, 8_000);

  ws.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    const parsed = parseDeepgramMessage(event.data);
    if (parsed) {
      callbacks.onTranscript({ ...parsed, provider: "cloud" });
    }
  };

  ws.onerror = () => {
    if (!closed) {
      callbacks.onError?.("Cloud Speech-to-Text connection interrupted.");
    }
  };

  ws.onclose = (ev) => {
    clearInterval(keepAliveTimer);
    if (!closed && ev.code !== 1000 && ev.code !== 1005) {
      callbacks.onError?.("Cloud Speech-to-Text stream closed unexpectedly.");
    }
  };

  callbacks.onProviderChange?.("cloud");

  return {
    provider: "cloud",
    pushPcmFrame(pcm) {
      if (!closed && ws.readyState === WebSocket.OPEN && pcm.length > 0) {
        const copy = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength).slice();
        ws.send(copy.buffer);
      }
    },
    pushSpeechSegment() {},
    async stop() {
      if (closed) return;
      closed = true;
      clearInterval(keepAliveTimer);
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "CloseStream" }));
          ws.close(1000);
        }
      } catch {
        // Ignore close errors.
      }
    },
  };
}

function localNotReadyMessage(status: LocalSttStatus): string {
  const hasNative = Boolean(status.moonshine_ready || status.nemotron_ready);
  const hasSidecar = Boolean(status.sidecar_path);
  const hasBinary = Boolean(status.binary_path);
  const hasModel = Boolean(status.model_path);
  if (!hasNative && !hasSidecar && !hasBinary && !hasModel) {
    return "Offline mode needs a downloaded Moonshine/Nemotron model or whisper-cli.";
  }
  if (!hasNative && !hasSidecar && !hasBinary) {
    return "Download a Moonshine/Nemotron offline model or configure whisper-cli.";
  }
  return "Download an Offline Speech model (Moonshine, Nemotron, or Whisper) first.";
}

async function startLocalWhisperController(callbacks: SttClientCallbacks): Promise<SttController> {
  const status = await api.getLocalSttStatus();
  if (!status.binary_path || !status.model_path) {
    throw new Error(localNotReadyMessage(status));
  }

  let stopped = false;
  let queue: Array<{ samples: number[]; hint?: string }> = [];
  let busy = false;

  const drain = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      while (!stopped && queue.length > 0) {
        if (queue.length > 2) {
          queue = queue.slice(-2);
        }
        const next = queue.shift()!;
        const result = await api.transcribeLocalAudioPcm(next.samples, 16_000, next.hint);
        const text = result.text.trim();
        if (!stopped && text) {
          callbacks.onTranscript({ text, isFinal: true, provider: "local" });
        }
      }
    } catch (err) {
      if (!stopped) {
        callbacks.onError?.(err instanceof Error ? err.message : String(err));
      }
    } finally {
      busy = false;
    }
  };

  callbacks.onProviderChange?.("local");

  return {
    provider: "local",
    pushPcmFrame() {},
    pushSpeechSegment(pcm, promptHint) {
      if (stopped || pcm.length === 0) return;
      queue.push({ samples: Array.from(pcm), hint: promptHint });
      void drain();
    },
    async stop() {
      stopped = true;
      queue = [];
    },
  };
}

async function startBestCloudController(callbacks: SttClientCallbacks): Promise<SttController> {
  if (hostedEngineUnavailable) {
    return await startCloudDeepgramController(callbacks);
  }

  // Probe hosted engine and mint Deepgram token concurrently so an undeployed `engine-session`
  // adds zero serial latency ahead of Deepgram.
  const [hostedRes, dgTokenRes] = await Promise.allSettled([
    fetchHostedEngineGrant(),
    fetchDeepgramSessionToken(),
  ]);

  let hostedReason = "";
  if (hostedRes.status === "fulfilled") {
    try {
      return await startHostedEngineController(callbacks, hostedRes.value);
    } catch (hostedErr) {
      hostedReason = hostedErr instanceof Error ? hostedErr.message : "";
    }
  } else {
    hostedReason = hostedRes.reason instanceof Error ? hostedRes.reason.message : "";
    if (
      hostedReason.includes("not configured") ||
      hostedReason.includes("isn't deployed") ||
      hostedReason.includes("Failed to send a request")
    ) {
      hostedEngineUnavailable = true;
    }
  }

  if (dgTokenRes.status === "fulfilled") {
    try {
      return await startCloudDeepgramController(callbacks, dgTokenRes.value);
    } catch (dgErr) {
      const dgReason = dgErr instanceof Error ? dgErr.message : "Cloud Speech-to-Text unavailable.";
      throw new Error(!hostedEngineUnavailable && hostedReason ? hostedReason : dgReason);
    }
  }

  const dgReason =
    dgTokenRes.reason instanceof Error
      ? dgTokenRes.reason.message
      : "Cloud Speech-to-Text unavailable.";
  throw new Error(!hostedEngineUnavailable && hostedReason ? hostedReason : dgReason);
}

async function startNativeMoonshineController(
  callbacks: SttClientCallbacks,
  status: LocalSttStatus,
): Promise<SttController> {
  if (!status.moonshine_ready && !status.nemotron_ready) {
    throw new Error(localNotReadyMessage(status));
  }

  const activeMeta =
    status.available_models.find((m) => m.id === status.model_id && m.downloaded) ??
    status.available_models.find(
      (m) => (m.kind === "moonshine" || m.kind === "nemotron") && m.downloaded,
    );
  const useStreaming = activeMeta?.streaming !== false;

  if (!useStreaming) {
    let stopped = false;
    let queue: Array<{ samples: number[]; hint?: string }> = [];
    let busy = false;

    const drainSegments = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        while (!stopped && queue.length > 0) {
          if (queue.length > 2) {
            queue = queue.slice(-2);
          }
          const next = queue.shift()!;
          const res = await api.transcribeLocalAudioPcm(next.samples, 16_000, next.hint);
          const cleaned = res.text.trim();
          if (!stopped && cleaned) {
            callbacks.onTranscript({
              text: cleaned,
              isFinal: true,
              provider: "local",
            });
          }
        }
      } catch (err) {
        if (!stopped) {
          callbacks.onError?.(err instanceof Error ? err.message : String(err));
        }
      } finally {
        busy = false;
      }
    };

    callbacks.onProviderChange?.("local");

    return {
      provider: "local",
      streamsLivePcm: false,
      pushPcmFrame() {},
      pushSpeechSegment(pcm: Int16Array, hint?: string) {
        if (stopped || pcm.length === 0) return;
        queue.push({ samples: Array.from(pcm), hint });
        void drainSegments();
      },
      async stop() {
        stopped = true;
        queue = [];
      },
    };
  }

  await api.startLocalMoonshineStream();
  callbacks.onProviderChange?.("local");

  let stopped = false;
  let flushInFlight = false;
  let activeDrain: Promise<void> | null = null;
  let pendingSamples = 0;
  const pendingFrames: Int16Array[] = [];
  // Batch at least ~80 ms of 16 kHz audio per IPC invoke to avoid 24 round-trips/sec,
  // and bound queued audio to 8 s if a heavier CPU model temporarily falls behind.
  const MIN_BATCH_SAMPLES = 1280;
  const MAX_PENDING_SAMPLES = 128_000;

  const emitChunks = (chunks: Array<{ text: string; is_final: boolean }>) => {
    for (const chunk of chunks) {
      const cleaned = chunk.text.trim();
      if (!cleaned) continue;
      callbacks.onTranscript({
        text: cleaned,
        isFinal: chunk.is_final,
        provider: "local",
      });
    }
  };

  const drainFrames = (flushOnStop = false): Promise<void> => {
    if (flushInFlight && activeDrain) return activeDrain;
    if ((!flushOnStop && (stopped || pendingSamples < MIN_BATCH_SAMPLES)) || pendingFrames.length === 0) {
      return Promise.resolve();
    }
    flushInFlight = true;
    const run = (async () => {
      try {
        while ((!stopped || flushOnStop) && pendingFrames.length > 0) {
          if (!flushOnStop && pendingSamples < MIN_BATCH_SAMPLES) break;
          const batch = pendingFrames.splice(0, pendingFrames.length);
          let totalLen = 0;
          for (const f of batch) totalLen += f.length;
          pendingSamples = Math.max(0, pendingSamples - totalLen);
          const merged = new Array<number>(totalLen);
          let offset = 0;
          for (const f of batch) {
            for (let i = 0; i < f.length; i += 1) {
              merged[offset + i] = f[i];
            }
            offset += f.length;
          }
          const chunks = await api.pushLocalMoonshineAudio(merged, 16_000);
          if (chunks.length > 0) {
            emitChunks(chunks);
          }
        }
      } catch (err) {
        if (!stopped) {
          callbacks.onError?.(err instanceof Error ? err.message : String(err));
        }
      } finally {
        flushInFlight = false;
        activeDrain = null;
        if (!stopped && pendingSamples >= MIN_BATCH_SAMPLES) {
          void drainFrames();
        }
      }
    })();
    activeDrain = run;
    return run;
  };

  return {
    provider: "local",
    streamsLivePcm: true,
    pushPcmFrame(pcm: Int16Array) {
      if (stopped || pcm.length === 0) return;
      pendingFrames.push(new Int16Array(pcm));
      pendingSamples += pcm.length;
      while (pendingSamples > MAX_PENDING_SAMPLES && pendingFrames.length > 1) {
        const dropped = pendingFrames.shift()!;
        pendingSamples = Math.max(0, pendingSamples - dropped.length);
      }
      if (pendingSamples >= MIN_BATCH_SAMPLES) {
        void drainFrames();
      }
    },
    pushSpeechSegment() {},
    async stop() {
      stopped = true;
      try {
        if (activeDrain) {
          await activeDrain;
        }
        if (pendingFrames.length > 0) {
          await drainFrames(true);
        }
        const tailChunks = await api.stopLocalMoonshineStream();
        if (tailChunks.length > 0) {
          emitChunks(tailChunks);
        }
      } catch {
        // Ignore stop errors if the stream was already closed.
      }
    },
  };
}

async function startBestLocalController(
  callbacks: SttClientCallbacks,
  cachedStatus?: LocalSttStatus | null,
): Promise<SttController> {
  try {
    const status =
      cachedStatus && (cachedStatus.moonshine_ready || cachedStatus.nemotron_ready)
        ? cachedStatus
        : await api.getLocalSttStatus();
    if (status.moonshine_ready || status.nemotron_ready) {
      return await startNativeMoonshineController(callbacks, status);
    }
  } catch {
    // Fall back to local sidecar or whisper-cli when Moonshine/Nemotron fails to initialize.
  }
  try {
    return await startLocalSidecarController(callbacks);
  } catch {
    return startLocalWhisperController(callbacks);
  }
}

export async function startSttController(
  mode: SttMode,
  callbacks: SttClientCallbacks,
  cachedLocalStatus?: LocalSttStatus | null,
): Promise<SttController> {
  if (mode === "local") {
    return startBestLocalController(callbacks, cachedLocalStatus);
  }
  if (mode === "cloud") {
    return startBestCloudController(callbacks);
  }

  let cloudReason = "";
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  if (online) {
    try {
      return await startBestCloudController(callbacks);
    } catch (err) {
      cloudReason = err instanceof Error ? err.message : "Cloud Speech-to-Text unavailable.";
    }
  } else {
    cloudReason = "You're offline.";
  }

  try {
    const controller = await startBestLocalController(callbacks, cachedLocalStatus);
    const localStatus =
      cachedLocalStatus ?? (await api.getLocalSttStatus().catch(() => null));
    const label =
      controller.provider === "engine_local"
        ? "Local Sidecar Engine"
        : localStatus?.nemotron_ready
          ? "Offline Nemotron"
          : localStatus?.moonshine_ready
            ? "Offline Moonshine"
            : "Offline Whisper";
    callbacks.onProviderChange?.(controller.provider, `${cloudReason} Using ${label} instead.`);
    return controller;
  } catch (localErr) {
    const localReason = localErr instanceof Error ? localErr.message : String(localErr);
    throw new Error(`${cloudReason} Offline fallback isn't ready: ${localReason}`);
  }
}
