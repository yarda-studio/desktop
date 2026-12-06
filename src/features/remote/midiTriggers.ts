import { useEffect, useState } from "react";
import type { RemoteAction } from "./api";
import { runRemoteCommand } from "./commands";

export interface MidiBinding {
  key: string; // "<channel>:<note>"
  label: string;
  action: RemoteAction;
}

const STORAGE_KEY = "scriptura.midiTriggers.v1";

export function webMidiSupported(): boolean {
  return typeof navigator !== "undefined" && typeof (navigator as Navigator & { requestMIDIAccess?: unknown }).requestMIDIAccess === "function";
}

export function loadMidiBindings(): MidiBinding[] {
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMidiBindings(bindings: MidiBinding[]): void {
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // Ignore private storage limits.
  }
}

export function formatMidiNote(statusByte: number, data1: number): { key: string; label: string } | null {
  const kind = statusByte & 0xf0;
  const ch = (statusByte & 0x0f) + 1;
  if (kind === 0x90) {
    // Note On (ignore velocity 0 note-off inside handler)
    return { key: `note:${ch}:${data1}`, label: `Ch ${ch} · Note ${data1}` };
  }
  if (kind === 0xb0) {
    return { key: `cc:${ch}:${data1}`, label: `Ch ${ch} · CC ${data1}` };
  }
  return null;
}

/**
 * Listens for configured Web MIDI Note-On / Control-Change hardware triggers
 * (foot pedals, Stream Deck MIDI plugins, worship DAWs) when supported by the OS WebView.
 */
export function useMidiTriggers(learningAction: RemoteAction | null, onLearned: (binding: MidiBinding) => void) {
  const [devices, setDevices] = useState<string[]>([]);

  useEffect(() => {
    if (!webMidiSupported()) return;
    let cancelled = false;
    let accessRef: MIDIAccess | null = null;

    const attachInputs = (access: MIDIAccess) => {
      const names: string[] = [];
      access.inputs.forEach((input) => {
        if (input.name) names.push(input.name);
        input.onmidimessage = (msg) => {
          const d = msg.data;
          if (!d || d.length < 3) return;
          const [status, data1, data2] = d;
          const kind = status & 0xf0;
          if (kind === 0x90 && data2 === 0) return; // Note-On velocity 0 = Note-Off
          if (kind === 0xb0 && data2 < 64) return;   // Ignore CC release < 64
          const parsed = formatMidiNote(status, data1);
          if (!parsed) return;

          if (learningAction) {
            const next: MidiBinding = { key: parsed.key, label: parsed.label, action: learningAction };
            const existing = loadMidiBindings().filter((b) => b.action !== learningAction && b.key !== parsed.key);
            const merged = [...existing, next];
            saveMidiBindings(merged);
            onLearned(next);
            return;
          }

          const hit = loadMidiBindings().find((b) => b.key === parsed.key);
          if (hit) {
            runRemoteCommand(hit.action);
          }
        };
      });
      if (!cancelled) setDevices(names);
    };

    const req = (navigator as Navigator & { requestMIDIAccess: () => Promise<MIDIAccess> }).requestMIDIAccess();
    req.then((access) => {
      if (cancelled) return;
      accessRef = access;
      attachInputs(access);
      access.onstatechange = () => attachInputs(access);
    }).catch(() => {});

    return () => {
      cancelled = true;
      if (accessRef) {
        accessRef.inputs.forEach((input) => { input.onmidimessage = null; });
        accessRef.onstatechange = null;
      }
    };
  }, [learningAction, onLearned]);

  return { supported: webMidiSupported(), devices };
}
