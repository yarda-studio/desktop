import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { getSupabase } from "./supabase.ts";

/**
 * Sends the errors the app logs to the admin portal, so problems can be fixed without
 * waiting for someone to write in.
 *
 * Every window queues its errors in the Rust side (error_reports.rs), next to Rust's own
 * warnings; the main window empties that queue once a minute, strips personal details and
 * sends it. No account or device id goes with it.
 */

interface ErrorReport {
  source: "app" | "native";
  level: "error" | "warning";
  message: string;
  examples: string[];
  stack: string | null;
  count: number;
}

const OFF_KEY = "yarda.errorReports.off";
const FIRST_SEND_MS = 15_000;
const SEND_EVERY_MS = 60_000;

export function errorReportsEnabled(): boolean {
  try { return localStorage.getItem(OFF_KEY) !== "1"; } catch { return false; }
}

export function setErrorReportsEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(OFF_KEY);
    else localStorage.setItem(OFF_KEY, "1");
  } catch { /* storage unavailable: errorReportsEnabled() then says off */ }
}

/** Removes what could identify a person or church, or grant access to something. */
export function scrub(text: string): string {
  return text
    // Files in someone's home folder: keep only the file type.
    .replace(/(?:file:\/\/)?(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]+Users[\\/]+)[^"'`\n:)]+/g, (path) => {
      const ext = /\.[A-Za-z0-9]{1,8}\s*$/.exec(path);
      return `<home>/…${ext ? ext[0].trim() : ""}`;
    })
    .replace(/[^\s"'<>()=,;:]+@[^\s"'<>()=,;:]+\.[A-Za-z]{2,}/g, "<email>")
    .replace(/\beyJ[\w-]+(?:\.[\w-]+)*/g, "<token>")
    .replace(/\b(Bearer\s+)\S+/gi, "$1<token>")
    .replace(/(https?:\/\/[^\s"'?#)]+)[?#][^\s"')]*/g, "$1")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b[0-9a-f]{24,}\b/gi, "<token>");
}

function messageOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  // Supabase and Tauri reject with plain objects. Only the message is taken: the rest of
  // an object could be the user's own content.
  const message = (value as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : null;
}

/** What to report for one console.error(...) call. */
export function describeError(args: unknown[]): { message: string; stack: string | null } | null {
  const message = args.map(messageOf).filter(Boolean).join(" ").trim();
  if (!message) return null;
  const error = args.find((a): a is Error => a instanceof Error);
  return { message: message.slice(0, 500), stack: error?.stack?.slice(0, 4000) ?? null };
}

/** Queue everything this window logs with console.error or fails to catch. */
export function captureErrors(): void {
  if (import.meta.env.DEV) return;
  const seen = new WeakSet<object>(); // React logs an error that ErrorBoundary logs again
  const record = (args: unknown[]) => {
    const error = args.find((a) => a instanceof Error) as Error | undefined;
    if (error) {
      if (seen.has(error)) return;
      seen.add(error);
    }
    const described = describeError(args);
    if (described) invoke("record_client_error", { error: described }).catch(() => {});
  };
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    original(...args);
    record(args);
  };
  window.addEventListener("error", (e) => record([e.error ?? e.message]));
  window.addEventListener("unhandledrejection", (e) => record(["Unhandled:", e.reason]));
}

function platform(): "macos" | "windows" | "linux" {
  if (/Mac/.test(navigator.userAgent)) return "macos";
  return /Windows/.test(navigator.userAgent) ? "windows" : "linux";
}

export function prepare(reports: ErrorReport[]): ErrorReport[] {
  return reports.map((r) => ({
    ...r,
    message: scrub(r.message),
    examples: r.examples.map(scrub),
    stack: r.stack && scrub(r.stack),
  }));
}

/** Main window only. Returns a stop function. */
export function startErrorReports(): () => void {
  const supabase = import.meta.env.DEV ? null : getSupabase();
  if (!supabase) return () => {};
  let unsent: ErrorReport[] = [];
  let busy = false;

  const send = async () => {
    if (busy) return;
    busy = true;
    try {
      if (!errorReportsEnabled()) {
        // Drop what was queued, so turning reports back on never sends it.
        unsent = [];
        await invoke("take_error_reports");
        return;
      }
      if (!navigator.onLine) return; // the queue is bounded and keeps until we're back
      if (unsent.length === 0) unsent = prepare(await invoke<ErrorReport[]>("take_error_reports"));
      if (unsent.length === 0) return;
      const { error } = await supabase.rpc("report_app_errors", {
        p_version: await getVersion(),
        p_platform: platform(),
        p_reports: unsent,
      });
      // The server's refusal won't change on a retry; a lost connection might.
      if (!error || error.code) unsent = [];
    } catch {
      // Never log here: a failure to report would report itself.
    } finally {
      busy = false;
    }
  };

  const first = window.setTimeout(send, FIRST_SEND_MS);
  const every = window.setInterval(send, SEND_EVERY_MS);
  return () => {
    window.clearTimeout(first);
    window.clearInterval(every);
  };
}
