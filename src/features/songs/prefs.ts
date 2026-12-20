import { useState } from "react";
import { DEFAULT_MAX_LINES, MAX_LINES, MIN_LINES } from "./slides";

/** A value kept in localStorage; falls back to `initial` if storage is unavailable. */
export function usePref<T>(key: string, initial: T, valid: (v: unknown) => v is T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => readPref(key, initial, valid));
  return [value, (v) => {
    setValue(v);
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* ignore */ }
  }];
}

export function readPref<T>(key: string, initial: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (valid(parsed)) return parsed;
    }
  } catch { /* storage unavailable or corrupt */ }
  return initial;
}

export const MAX_LINES_KEY = "scriptura.songs.maxLines";
export const DEFAULT_COLLECTION = "default";
const DEFAULT_COLLECTION_KEY = "scriptura.songs.defaultCollection";
const CUSTOM_COLLECTIONS_KEY = "scriptura.songs.customCollections";

export const isLines = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= MIN_LINES && v <= MAX_LINES;
export const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim().length > 0);

export const readMaxLines = () => readPref(MAX_LINES_KEY, DEFAULT_MAX_LINES, isLines);

export function readDefaultCollection(): string {
  const val = readPref(DEFAULT_COLLECTION_KEY, DEFAULT_COLLECTION, isNonEmptyString).trim();
  return val || DEFAULT_COLLECTION;
}

export function writeDefaultCollection(name: string): string {
  const clean = name.trim() || DEFAULT_COLLECTION;
  try {
    localStorage.setItem(DEFAULT_COLLECTION_KEY, JSON.stringify(clean));
  } catch { /* ignore */ }
  return clean;
}

export function readCustomCollections(): string[] {
  return readPref(CUSTOM_COLLECTIONS_KEY, [], isStringArray);
}

export function writeCustomCollections(names: string[]): string[] {
  const seen = new Set<string>([DEFAULT_COLLECTION.toLowerCase()]);
  const clean: string[] = [];
  for (const raw of names) {
    const t = raw.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      clean.push(t);
    }
  }
  try {
    localStorage.setItem(CUSTOM_COLLECTIONS_KEY, JSON.stringify(clean));
  } catch { /* ignore */ }
  return clean;
}
