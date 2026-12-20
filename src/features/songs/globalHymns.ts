import { create } from "zustand";
import { getSupabase } from "../../lib/supabase.ts";
import type { Song } from "./api.ts";
import {
  CHECK_INTERVAL_MS,
  globalHymnToSong as toSong,
  splitCatalog,
  syncCatalogWithTransport,
  warmGlobalHymnsSearchCache,
  type CachedCatalog,
  type CatalogManifest,
  type CatalogPayload,
  type CatalogTransport,
  type GlobalHymn,
} from "./globalHymnsLogic.ts";
import { readDefaultCollection } from "./prefs";

export {
  CHECK_INTERVAL_MS,
  formatGlobalAuthors,
  scoreGlobalHymn,
  scoreTitleForQuery,
  searchGlobalHymns,
  splitCatalog,
  syncCatalogWithTransport,
  warmGlobalHymnsSearchCache,
  type CachedCatalog,
  type CatalogManifest,
  type CatalogPayload,
  type CatalogTransport,
  type GlobalHymn,
  type GlobalHymnAuthor,
  type GlobalHymnSection,
} from "./globalHymnsLogic.ts";

const CACHE_KEY = "scriptura.songs.globalHymns.v1";

function readManifestOverrideUrl(): string | null {
  const metaEnv =
    typeof import.meta !== "undefined"
      ? (import.meta as { env?: Record<string, string> }).env
      : undefined;
  const u = metaEnv?.VITE_HYMNS_MANIFEST_URL?.trim();
  return u || null;
}

function readCache(): CachedCatalog | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCatalog>;
    if (typeof parsed.version === "string" && Array.isArray(parsed.hymns)) {
      return {
        version: parsed.version,
        generated_at: typeof parsed.generated_at === "string" ? parsed.generated_at : "",
        checked_at: typeof parsed.checked_at === "number" ? parsed.checked_at : 0,
        hymns: parsed.hymns,
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function writeCache(cache: CachedCatalog): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage quota errors
  }
}

export function globalHymnToSong(
  hymn: GlobalHymn,
  collection = readDefaultCollection(),
): Song {
  return toSong(hymn, collection);
}

interface GlobalHymnsState {
  hymns: GlobalHymn[];
  withdrawn: Record<string, GlobalHymn>;
  version: string | null;
  loading: boolean;
  error: string | null;
  lastCheckedAt: number | null;

  hydrate: () => void;
  syncCatalog: (force?: boolean) => Promise<void>;
}

function defaultTransport(): CatalogTransport | null {
  const overrideUrl = readManifestOverrideUrl();
  if (overrideUrl) {
    return {
      async fetchManifest() {
        const res = await fetch(overrideUrl, { cache: "no-cache" });
        if (!res.ok) throw new Error(`Global hymns unavailable (HTTP ${res.status})`);
        return (await res.json()) as CatalogManifest;
      },
      async fetchCatalog(manifest) {
        const catalogUrl = new URL(manifest.catalog || "catalog.json", overrideUrl).toString();
        const res = await fetch(catalogUrl, { cache: "no-cache" });
        if (!res.ok) throw new Error(`Could not download hymn catalog (HTTP ${res.status})`);
        return (await res.json()) as CatalogPayload;
      },
    };
  }

  const supabase = getSupabase();
  if (!supabase) return null;

  return {
    async fetchManifest() {
      const { data, error } = await supabase.rpc("global_hymns_manifest");
      if (error) throw new Error(error.message || "Global hymns unavailable");
      return data as CatalogManifest;
    },
    async fetchCatalog() {
      const { data, error } = await supabase.rpc("global_hymns_catalog");
      if (error) throw new Error(error.message || "Could not download hymn catalog");
      return data as CatalogPayload;
    },
  };
}

function scheduleWarmCache(hymns: GlobalHymn[]): void {
  if (hymns.length === 0 || typeof setTimeout === "undefined") return;
  setTimeout(() => warmGlobalHymnsSearchCache(hymns), 0);
}

export const useGlobalHymnsStore = create<GlobalHymnsState>((set, get) => {
  const initial = typeof window !== "undefined" ? readCache() : null;
  const split = splitCatalog(initial?.hymns ?? []);
  scheduleWarmCache(split.active);

  return {
    hymns: split.active,
    withdrawn: split.withdrawn,
    version: initial?.version ?? null,
    loading: false,
    error: null,
    lastCheckedAt: initial?.checked_at ?? null,

    hydrate: () => {
      const cached = readCache();
      if (!cached) return;
      const parts = splitCatalog(cached.hymns);
      scheduleWarmCache(parts.active);
      set({
        hymns: parts.active,
        withdrawn: parts.withdrawn,
        version: cached.version,
        lastCheckedAt: cached.checked_at,
      });
    },

    syncCatalog: async (force = false) => {
      if (get().loading) return;
      const transport = defaultTransport();
      if (!transport) {
        set({ error: "Global hymns are unavailable (no Supabase connection configured)." });
        return;
      }

      const cached = readCache();
      const now = Date.now();
      if (!force && cached && cached.hymns.length > 0 && now - cached.checked_at < CHECK_INTERVAL_MS) {
        return;
      }

      set({ loading: true, error: null });
      try {
        const res = await syncCatalogWithTransport(transport, cached, { force, now });
        if (res.status === "skipped") {
          set({ loading: false });
          return;
        }
        writeCache(res.cache);
        if (res.status === "unchanged") {
          set({ loading: false, lastCheckedAt: res.cache.checked_at, error: null });
          return;
        }
        const parts = splitCatalog(res.cache.hymns);
        scheduleWarmCache(parts.active);
        set({
          hymns: parts.active,
          withdrawn: parts.withdrawn,
          version: res.cache.version,
          loading: false,
          error: null,
          lastCheckedAt: res.cache.checked_at,
        });
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : "Could not check global hymns",
        });
      }
    },
  };
});
