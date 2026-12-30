import type { MonitorInfo } from "./tauri.ts";

/** Enough about a display to recognise it next time; its index changes when screens are plugged in and out. */
export interface SavedDisplay {
  name: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function describeDisplay(m: MonitorInfo): SavedDisplay {
  return { name: m.name, x: m.x, y: m.y, width: m.width, height: m.height };
}

/** The remembered display among those connected: same place and size, else the only one with the same name. */
export function findDisplay(monitors: MonitorInfo[], saved: SavedDisplay | null): MonitorInfo | undefined {
  if (!saved) return undefined;
  const sameName = monitors.filter((m) => m.name !== null && m.name === saved.name);
  return sameName.find((m) => m.x === saved.x && m.y === saved.y)
    ?? (sameName.length === 1 ? sameName[0] : undefined);
}

/**
 * Where LIVE should open. Never the operator's own display while there is
 * another one, even if that is what was remembered: the console would vanish
 * behind the output. Undefined only when no display is known.
 */
export function pickOutputDisplay(monitors: MonitorInfo[], saved: SavedDisplay | null): MonitorInfo | undefined {
  const others = monitors.filter((m) => !m.is_console);
  return findDisplay(others, saved) ?? others.find((m) => !m.is_primary) ?? others[0] ?? monitors[0];
}
