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

async function fetchDeepgramSessionToken(): Promise<SttTokenResponse> {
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

  const { data, error } = await supabase.functions.invoke<SttTokenResponse>("stt-token");
  if (error) {
    const maybeErr = error as { context?: Response; message?: string };
    let msg = maybeErr.message || "Couldn't start Cloud Speech-to-Text.";
    if (maybeErr.context && typeof maybeErr.context.json === "function") {
      try {
        const body = (await maybeErr.context.json()) as { message?: string };
        if (body?.message) msg = body.message;
      } catch {
        // Ignore body parse errors and keep fallback message.
      }
    }
    throw new Error(msg);
  }
  if (!data?.token) {
    throw new Error("Cloud Speech-to-Text didn't return an active token.");
  }
  return data;
}

async function startHostedEngineController(callbacks: SttClientCallbacks): Promise<SttController> {
  const grant = await fetchHostedEngineGrant();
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

async function startCloudDeepgramController(callbacks: SttClientCallbacks): Promise<SttController> {
  const { token, keyterms = [] } = await fetchDeepgramSessionToken();
  const url = buildDeepgramUrl(keyterms);

  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(url, ["token", token]);
    socket.binaryType = "arraybuffer";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.close();
      reject(new Error("Timed out connecting to Cloud Speech-to-Text."));
    }, 8_000);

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
  const hasMoonshine = Boolean(status.moonshine_ready);
  const hasSidecar = Boolean(status.sidecar_path);
  const hasBinary = Boolean(status.binary_path);
  const hasModel = Boolean(status.model_path);
  if (!hasMoonshine && !hasSidecar && !hasBinary && !hasModel) {
    return "Offline mode needs a downloaded Moonshine model (recommended) or whisper-cli.";
  }
  if (!hasMoonshine && !hasSidecar && !hasBinary) {
    return "Download a Moonshine offline model (recommended) or configure whisper-cli.";
  }
  return "Download an Offline Speech model (Moonshine or Whisper) first.";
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
  try {
    return await startHostedEngineController(callbacks);
  } catch (hostedErr) {
    const hostedReason = hostedErr instanceof Error ? hostedErr.message : "";
    try {
      return await startCloudDeepgramController(callbacks);
    } catch (dgErr) {
      const dgReason = dgErr instanceof Error ? dgErr.message : "Cloud Speech-to-Text unavailable.";
      throw new Error(hostedReason && !hostedReason.includes("not configured") ? hostedReason : dgReason);
    }
  }
}

async function startNativeMoonshineController(
  callbacks: SttClientCallbacks,
  status: LocalSttStatus,
): Promise<SttController> {
  if (!status.moonshine_ready) {
    throw new Error(localNotReadyMessage(status));
  }
  await api.startLocalMoonshineStream();

  let stopped = false;
  let flushInFlight = false;
  let activeDrain: Promise<void> | null = null;
  const pendingFrames: Int16Array[] = [];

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
    if ((!flushOnStop && stopped) || pendingFrames.length === 0) {
      return Promise.resolve();
    }
    flushInFlight = true;
    const run = (async () => {
      try {
        while ((!stopped || flushOnStop) && pendingFrames.length > 0) {
          const batch = pendingFrames.splice(0, pendingFrames.length);
          let totalLen = 0;
          for (const f of batch) totalLen += f.length;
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
        if (!stopped && pendingFrames.length > 0) {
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
      void drainFrames();
    },
    async pushSpeechSegment(pcm: Int16Array, hint?: string) {
      if (stopped || pcm.length === 0) return;
      try {
        const res = await api.transcribeLocalAudioPcm(Array.from(pcm), 16_000, hint);
        const cleaned = res.text.trim();
        if (cleaned) {
          callbacks.onTranscript({
            text: cleaned,
            isFinal: true,
            provider: "local",
          });
        }
      } catch (err) {
        if (!stopped) {
          callbacks.onError?.(err instanceof Error ? err.message : String(err));
        }
      }
    },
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

async function startBestLocalController(callbacks: SttClientCallbacks): Promise<SttController> {
  try {
    const status = await api.getLocalSttStatus();
    if (status.moonshine_ready) {
      return await startNativeMoonshineController(callbacks, status);
    }
  } catch {
    // Fall back to local sidecar or whisper-cli when Moonshine fails to initialize.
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
): Promise<SttController> {
  if (mode === "local") {
    return startBestLocalController(callbacks);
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
    const controller = await startBestLocalController(callbacks);
    const localStatus = await api.getLocalSttStatus().catch(() => null);
    const label =
      controller.provider === "engine_local"
        ? "Local Sidecar Engine"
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
