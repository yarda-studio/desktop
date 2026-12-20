import { fetchRemoteSyncCollection, pushSyncBatch } from "../sync/api";
import type { SyncParticipant } from "../sync/syncEngine";
import { songsApi } from "./api";
import { useSongsStore } from "./songsStore";

const COLLECTION = "songs";

/**
 * Syncs the user's personal song library (`songs.db` rows where `org_id IS NULL`)
 * with Supabase `sync_records` (collection `"songs"`).
 */
export const songsSyncParticipant: SyncParticipant = {
  name: "songs",
  sync: async () => {
    let anyChanged = false;

    // 1. Pull remote personal song changes after cursor
    let hasMoreRemote = true;
    while (hasMoreRemote) {
      const cursor = await songsApi.syncGetCursor();
      const remote = await fetchRemoteSyncCollection(COLLECTION, cursor);
      if (remote.length === 0) {
        hasMoreRemote = false;
        break;
      }
      const changed = await songsApi.syncApplyRemote(remote);
      if (changed) anyChanged = true;
      if (remote.length < 500) {
        hasMoreRemote = false;
      }
    }

    // 2. Push local dirty personal songs in batches of <= 200
    let hasMoreDirty = true;
    while (hasMoreDirty) {
      const dirty = await songsApi.syncPending(200);
      if (dirty.length === 0) {
        hasMoreDirty = false;
        break;
      }
      const result = await pushSyncBatch(dirty);
      await songsApi.syncMarkClean(
        dirty.map((r) => ({
          collection: r.collection,
          record_id: r.record_id,
          client_updated_at: r.client_updated_at,
        })),
      );
      if (dirty.length < 200 || result.accepted === 0) {
        hasMoreDirty = false;
      }
    }

    if (anyChanged) {
      await useSongsStore.getState().refresh();
    }
  },
};
