/**
 * Shared WebSocket client for Yarda's external Sermon Speech-to-AI Engine.
 *
 * Connects using the exact same JSON + binary PCM protocol to either:
 *   1. The private Hosted Sermon Engine (`services/sermon-engine` via Supabase `engine-session`)
 *   2. The local loopback Engine Sidecar (`ws://127.0.0.1:<port>/ws/listen`)
 */

import { getSupabase } from "../../lib/supabase.ts";
import { api } from "../../lib/tauri.ts";
import type { DetectionConfidence, SermonAiResponse } from "./sermonEngine.ts";
import type { ActiveScriptureRef } from "./spokenRefParser.ts";

export interface EngineContextPayload {
  activeRef?: ActiveScriptureRef | null;
  queuedRefs?: ActiveScriptureRef[];
  recentRefs?: ActiveScriptureRef[];
}

export type EngineServerEvent =
  | { type: "ready"; provider: string; sttBackend: string }
  | { type: "transcript"; text: string; isFinal: boolean }
  | { type: "detection"; response: SermonAiResponse }
  | { type: "error"; message: string };

export interface EngineSessionGrant {
  ws_url: string;
  token: string;
  expires_in_seconds: number;
}

export function buildEngineContextMessage(ctx: EngineContextPayload): string {
  return JSON.stringify({
    type: "context",
    active_ref: ctx.activeRef ?? null,
    queued_refs: ctx.queuedRefs ?? [],
    recent_refs: ctx.recentRefs ?? [],
  });
}

export function parseEngineServerMessage(raw: string): EngineServerEvent | null {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const type = String(data.type ?? "");
    if (type === "ready") {
      return {
        type: "ready",
        provider: String(data.provider ?? "hosted"),
        sttBackend: String(data.stt_backend ?? ""),
      };
    }
    if (type === "transcript") {
      const text = String(data.text ?? "").trim();
      if (!text) return null;
      return { type: "transcript", text, isFinal: data.is_final !== false };
    }
    if (type === "detection") {
      const hitsRaw = Array.isArray(data.hits) ? data.hits : [];
      const hits: SermonAiResponse["hits"] = hitsRaw
        .map((h) => {
          const obj = h as Record<string, unknown>;
          const book = String(obj.book ?? "");
          const chapter = Number(obj.chapter ?? 0);
          const verse = Number(obj.verse ?? 0);
          const endVerse = obj.end_verse ? Number(obj.end_verse) : undefined;
          const conf: DetectionConfidence = obj.confidence === "match" ? "match" : "related";
          if (!book || !Number.isFinite(chapter) || !Number.isFinite(verse)) return null;
          return { book, chapter, verse, endVerse, confidence: conf };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (hits.length === 0) return null;
      const intent = String(data.intent ?? "reference") as SermonAiResponse["intent"];
      return {
        type: "detection",
        response: {
          intent,
          supersedesPrevious: Boolean(data.supersedes_previous),
          hintSummary: data.summary ? String(data.summary) : undefined,
          strongsQuery: data.strongs_query ? String(data.strongs_query) : undefined,
          hits,
        },
      };
    }
    if (type === "error") {
      return { type: "error", message: String(data.message ?? "Engine error.") };
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchHostedEngineGrant(): Promise<EngineSessionGrant> {
  const supabase = getSupabase();
  if (!supabase) {
    throw new Error("Sign in to use the Hosted Sermon Engine.");
  }
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) {
    throw new Error("Sign in to use the Hosted Sermon Engine.");
  }

  const { data, error } = await supabase.functions.invoke<EngineSessionGrant>("engine-session");
  if (error) {
    const maybeErr = error as { context?: Response; message?: string };
    let msg = maybeErr.message || "Hosted Sermon Engine is unavailable.";
    if (maybeErr.context && typeof maybeErr.context.json === "function") {
      try {
        const body = (await maybeErr.context.json()) as { message?: string };
        if (body?.message) msg = body.message;
      } catch {
        // Keep fallback message.
      }
    } else if (/failed to send a request to the edge function/i.test(msg)) {
      msg = "Hosted Sermon Engine isn't deployed on this Supabase project.";
    }
    throw new Error(msg);
  }
  if (!data?.ws_url || !data?.token) {
    throw new Error("Hosted Sermon Engine returned an invalid session.");
  }
  return data;
}

export async function startLocalEngineSidecarUrl(): Promise<string> {
  return api.startLocalEngineSidecar();
}

export interface EngineSocketCallbacks {
  onTranscript: (text: string, isFinal: boolean) => void;
  onDetection: (response: SermonAiResponse) => void;
  onError?: (message: string) => void;
}

export interface EngineSocketConnection {
  sendPcmFrame(pcm: Int16Array): void;
  sendContext(ctx: EngineContextPayload): void;
  flushAi(): void;
  stop(): Promise<void>;
}

export async function connectEngineWebSocket(
  wsUrl: string,
  token: string | undefined,
  callbacks: EngineSocketCallbacks,
): Promise<EngineSocketConnection> {
  const protocols = token ? ["token", token] : undefined;
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const socket = protocols ? new WebSocket(wsUrl, protocols) : new WebSocket(wsUrl);
    socket.binaryType = "arraybuffer";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.close();
      reject(new Error("Timed out connecting to Sermon Engine."));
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
      reject(new Error("Couldn't connect to Sermon Engine."));
    };
  });

  let closed = false;
  const keepAliveTimer = setInterval(() => {
    if (!closed && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ping" }));
    }
  }, 10_000);

  ws.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    const parsed = parseEngineServerMessage(event.data);
    if (!parsed) return;
    if (parsed.type === "transcript") {
      callbacks.onTranscript(parsed.text, parsed.isFinal);
    } else if (parsed.type === "detection") {
      callbacks.onDetection(parsed.response);
    } else if (parsed.type === "error") {
      callbacks.onError?.(parsed.message);
    }
  };

  ws.onerror = () => {
    if (!closed) callbacks.onError?.("Sermon Engine WebSocket interrupted.");
  };

  ws.onclose = (ev) => {
    clearInterval(keepAliveTimer);
    if (!closed && ev.code !== 1000 && ev.code !== 1005) {
      callbacks.onError?.("Sermon Engine connection closed unexpectedly.");
    }
  };

  return {
    sendPcmFrame(pcm) {
      if (!closed && ws.readyState === WebSocket.OPEN && pcm.length > 0) {
        const copy = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength).slice();
        ws.send(copy.buffer);
      }
    },
    sendContext(ctx) {
      if (!closed && ws.readyState === WebSocket.OPEN) {
        ws.send(buildEngineContextMessage(ctx));
      }
    },
    flushAi() {
      if (!closed && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "flush_ai" }));
      }
    },
    async stop() {
      if (closed) return;
      closed = true;
      clearInterval(keepAliveTimer);
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "close" }));
          ws.close(1000);
        }
      } catch {
        // Ignore close errors.
      }
    },
  };
}
