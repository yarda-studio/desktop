import { test } from "node:test";
import * as assert from "node:assert/strict";
import { LEGACY_CACHE_KEY, loadCatalogCache, saveCatalogCache } from "./catalogCache.ts";
import type { CachedCatalog } from "./globalHymnsLogic.ts";

const cache = (version: string): CachedCatalog => ({ version, generated_at: "", checked_at: 1, hymns: [] });

function setup(saved: string | null, old: string | null) {
  const store = new Map<string, string>(old ? [[LEGACY_CACHE_KEY, old]] : []);
  const state = { saved, failWrites: false };
  return {
    state,
    store,
    file: {
      read: async () => state.saved,
      write: async (json: string) => {
        if (state.failWrites) throw new Error("disk full");
        state.saved = json;
      },
    },
    legacy: { getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => void store.delete(k) },
  };
}

test("the old localStorage catalog is used once, then moved to the file", async () => {
  const s = setup(null, JSON.stringify(cache("old")));
  const first = await loadCatalogCache(s.file, s.legacy);
  assert.equal(first.cache?.version, "old");
  assert.equal(first.onDisk, false);

  s.state.failWrites = true;
  assert.equal(await saveCatalogCache(s.file, s.legacy, cache("new")), false);
  assert.ok(s.store.has(LEGACY_CACHE_KEY), "a failed save keeps the old copy");

  s.state.failWrites = false;
  assert.equal(await saveCatalogCache(s.file, s.legacy, cache("new")), true);
  assert.equal(s.store.size, 0);
  const next = await loadCatalogCache(s.file, s.legacy);
  assert.deepEqual([next.cache?.version, next.onDisk], ["new", true]);
});

test("a corrupt or missing catalog file loads as nothing", async () => {
  for (const saved of [null, "{half a fi", "null"]) {
    const s = setup(saved, null);
    assert.equal((await loadCatalogCache(s.file, s.legacy)).cache, null);
  }
});
