import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { getSupabase } from "../../lib/supabase.ts";
import type { Song } from "./api.ts";
import {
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
import { loadCatalogCache, saveCatalogCache, type CatalogFile } from "./catalogCache.ts";
import { readDefaultCollection } from "./prefs";

export {
  CHECK_INTERVAL_MS,
  formatGlobalAuthors,
  rankGlobalHymns,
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

function readManifestOverrideUrl(): string | null {
  const metaEnv =
    typeof import.meta !== "undefined"
      ? (import.meta as { env?: Record<string, string> }).env
      : undefined;
  const u = metaEnv?.VITE_HYMNS_MANIFEST_URL?.trim();
  return u || null;
}

const catalogFile: CatalogFile = {
  read: () => invoke<string | null>("read_hymn_cache"),
  write: (json) => invoke<void>("write_hymn_cache", { json }),
};

function legacyStorage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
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
  // The full saved copy, including withdrawn hymns; null until read from disk.
  let cached: CachedCatalog | null = null;
  let onDisk = false;
  let loaded = false;

  const show = (cache: CachedCatalog) => {
    const parts = splitCatalog(cache.hymns);
    scheduleWarmCache(parts.active);
    set({
      hymns: parts.active,
      withdrawn: parts.withdrawn,
      version: cache.version,
      lastCheckedAt: cache.checked_at,
    });
  };

  return {
    hymns: [],
    withdrawn: {},
    version: null,
    loading: false,
    error: null,
    lastCheckedAt: null,

    syncCatalog: async (force = false) => {
      if (get().loading) return;
      set({ loading: true, error: null });
      try {
        // Show the saved hymns first, so they are there offline and before the check ends.
        if (!loaded) {
          ({ cache: cached, onDisk } = await loadCatalogCache(catalogFile, legacyStorage()));
          loaded = true;
          if (cached) show(cached);
        }

        const transport = defaultTransport();
        if (!transport) {
          throw new Error("Global hymns are unavailable (no Supabase connection configured).");
        }
        const res = await syncCatalogWithTransport(transport, cached, { force });
        cached = res.cache;
        if (res.status === "updated") {
          onDisk = false;
          show(res.cache);
        }
        set({ loading: false, lastCheckedAt: res.cache.checked_at });
        if (!onDisk) onDisk = await saveCatalogCache(catalogFile, legacyStorage(), res.cache);
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : "Could not check global hymns",
        });
      }
    },
  };
});
