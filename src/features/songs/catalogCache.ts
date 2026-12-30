import type { CachedCatalog } from "./globalHymnsLogic.ts";

/** Where the catalog used to live; localStorage's ~5 MB limit is smaller than the full catalog. */
export const LEGACY_CACHE_KEY = "scriptura.songs.globalHymns.v1";

export interface CatalogFile {
  read: () => Promise<string | null>;
  write: (json: string) => Promise<void>;
}

type LegacyStorage = Pick<Storage, "getItem" | "removeItem">;

export function parseCatalogCache(raw: string | null): CachedCatalog | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedCatalog> | null;
    if (!parsed || typeof parsed.version !== "string" || !Array.isArray(parsed.hymns)) return null;
    return {
      version: parsed.version,
      generated_at: typeof parsed.generated_at === "string" ? parsed.generated_at : "",
      checked_at: typeof parsed.checked_at === "number" ? parsed.checked_at : 0,
      hymns: parsed.hymns,
    };
  } catch {
    return null; // corrupt: download again
  }
}

/**
 * The saved catalog, or the old localStorage copy the first time after updating.
 * `onDisk` is false when it still has to be written to the file.
 */
export async function loadCatalogCache(
  file: CatalogFile,
  legacy: LegacyStorage | null,
): Promise<{ cache: CachedCatalog | null; onDisk: boolean }> {
  try {
    const cache = parseCatalogCache(await file.read());
    if (cache) return { cache, onDisk: true };
  } catch (err) {
    console.warn("Could not read the saved hymn catalog", err);
  }
  let raw: string | null = null;
  try {
    raw = legacy?.getItem(LEGACY_CACHE_KEY) ?? null;
  } catch {
    // storage unavailable
  }
  return { cache: parseCatalogCache(raw), onDisk: false };
}

/** Save the catalog; the old copy is dropped only once the new one is safely written. */
export async function saveCatalogCache(
  file: CatalogFile,
  legacy: LegacyStorage | null,
  cache: CachedCatalog,
): Promise<boolean> {
  try {
    await file.write(JSON.stringify(cache));
  } catch (err) {
    console.warn("Could not save the hymn catalog for offline use", err);
    return false;
  }
  try {
    legacy?.removeItem(LEGACY_CACHE_KEY);
  } catch {
    // storage unavailable
  }
  return true;
}
