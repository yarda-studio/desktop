import { create } from "zustand";
import { useOrgStore } from "../orgs/orgStore";
import { scheduleSync } from "../sync/syncEngine";
import { emptySong, songsApi, type Song, type SongSummary } from "./api";
import { globalHymnToSong, type GlobalHymn } from "./globalHymns";
import {
  emptyHistory,
  mapHistory,
  record,
  redo as redoStep,
  undo as undoStep,
  type History,
} from "../slides/history";
import {
  DEFAULT_COLLECTION,
  readCustomCollections,
  readDefaultCollection,
  writeCustomCollections,
  writeDefaultCollection,
} from "./prefs";
import { newSection, SECTION_KINDS } from "./sections";
import {
  activeTeamCapabilities,
  deleteSongFromTeam,
  deleteSongsFromTeam,
  saveSongToTeam,
} from "./teamSongs";

function msg(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === "string" ? e : "Something went wrong";
}

interface SongsState {
  songs: SongSummary[];
  query: string;
  loading: boolean;
  /** Set when the library itself can't be read (e.g. songs.db failed to open). */
  libraryError: string | null;
  /** Row highlighted in the list (numeric id for personal/team, or "global:<id>" for global hymns). */
  selectedKey: string | null;
  /** Convenience numeric id when a personal/team song is selected, else null. */
  selectedId: number | null;

  /** Automatic save target collection ("default" unless changed by user). */
  defaultCollection: string;
  /** User-created collections (persisted so empty collections remain selectable). */
  customCollections: string[];

  /** The song open in the editor dialog, edited in memory until Apply / OK. */
  editing: boolean;
  draft: Song | null;
  /** JSON of the last saved/loaded draft; the editor is dirty when it differs. */
  baseline: string;
  /** Changes whenever a different song is opened, so the editor remounts fresh. */
  draftKey: number;
  saving: boolean;
  saveError: string | null;
  /** Undo and redo snapshots for the open draft. */
  history: History<Song>;

  refresh: () => Promise<void>;
  setQuery: (q: string) => void;
  selectRow: (id: number | null, key?: string | null) => void;
  setDefaultCollection: (name: string) => void;
  createCollection: (name: string, setAsDefault?: boolean) => string;
  openEditor: (id: number) => Promise<void>;
  openGlobalEditor: (hymn: GlobalHymn) => void;
  newSong: (targetScope?: "personal" | "team", collectionOverride?: string) => void;
  update: (patch: Partial<Song>, undoKey?: string | null) => void;
  undo: () => void;
  redo: () => void;
  /** Save and keep the editor open. Returns false if it couldn't be saved. */
  apply: () => Promise<boolean>;
  /** Save and close. */
  ok: () => Promise<void>;
  /** Close without saving. */
  cancel: () => void;
  remove: (id: number) => Promise<void>;
  removeMany: (ids: number[]) => Promise<{ deleted: number; skipped: number }>;
  clearCollection: (collection: string) => Promise<{ deleted: number; skipped: number }>;
  deleteCollection: (
    collection: string,
    alsoDeleteSongs: boolean,
  ) => Promise<{ deleted: number; skipped: number }>;
  toggleFavourite: (id: number) => Promise<void>;
  saveGlobalHymn: (hymn: GlobalHymn, targetScope?: "personal" | "team") => Promise<Song>;
  shareToTeam: (id: number) => Promise<void>;
  copyToPersonal: (id: number) => Promise<void>;
  afterImport: (firstId?: number) => Promise<void>;
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
// Stops a slow response for an older query overwriting a newer one.
let listSeq = 0;

function ensureTags(tags: string[], fallback: string): string[] {
  const clean = tags.map((t) => t.trim()).filter(Boolean);
  return clean.length > 0 ? clean : [fallback || DEFAULT_COLLECTION];
}

export const useSongsStore = create<SongsState>((set, get) => ({
  songs: [],
  query: "",
  loading: false,
  libraryError: null,
  selectedKey: null,
  selectedId: null,
  defaultCollection: typeof window !== "undefined" ? readDefaultCollection() : DEFAULT_COLLECTION,
  customCollections: typeof window !== "undefined" ? readCustomCollections() : [],
  editing: false,
  draft: null,
  baseline: "",
  draftKey: 0,
  saving: false,
  saveError: null,
  history: emptyHistory(),

  refresh: async () => {
    const seq = ++listSeq;
    set({ loading: true });
    try {
      const orgId = useOrgStore.getState().currentOrgId;
      const songs = await songsApi.list(get().query, orgId);
      if (seq === listSeq) set({ songs, libraryError: null, loading: false });
    } catch (e) {
      if (seq === listSeq) set({ libraryError: msg(e), loading: false });
    }
  },

  setQuery: (query) => {
    set({ query });
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void get().refresh(), 150);
  },

  selectRow: (selectedId, key) =>
    set({
      selectedId,
      selectedKey: key !== undefined ? key : selectedId !== null ? String(selectedId) : null,
    }),

  setDefaultCollection: (name) => {
    const clean = writeDefaultCollection(name);
    set({ defaultCollection: clean });
  },

  createCollection: (name, setAsDefault = true) => {
    const clean = name.trim();
    if (!clean) return get().defaultCollection;
    const nextCustom = writeCustomCollections([...get().customCollections, clean]);
    if (setAsDefault) {
      const def = writeDefaultCollection(clean);
      set({ customCollections: nextCustom, defaultCollection: def });
      return def;
    }
    set({ customCollections: nextCustom });
    return clean;
  },

  openEditor: async (id) => {
    try {
      const song = await songsApi.get(id);
      set({
        editing: true,
        draft: song,
        baseline: JSON.stringify(song),
        draftKey: get().draftKey + 1,
        saveError: null,
        selectedId: id,
        selectedKey: String(id),
        history: emptyHistory(),
      });
    } catch (e) {
      set({ saveError: msg(e) });
    }
  },

  openGlobalEditor: (hymn) => {
    const caps = activeTeamCapabilities();
    const song = globalHymnToSong(hymn, get().defaultCollection);
    if (caps.autoShareSongs && caps.orgId) {
      song.org_id = caps.orgId;
    }
    set({
      editing: true,
      draft: song,
      baseline: JSON.stringify(song),
      draftKey: get().draftKey + 1,
      saveError: null,
      history: emptyHistory(),
    });
  },

  newSong: (targetScope, collectionOverride) => {
    const caps = activeTeamCapabilities();
    const useTeam =
      targetScope === "team"
        ? caps.canWrite && !!caps.orgId
        : targetScope === "personal"
          ? false
          : caps.autoShareSongs && !!caps.orgId;
    const collection = collectionOverride?.trim() || get().defaultCollection || DEFAULT_COLLECTION;
    // A new song always starts with an empty first verse to type into.
    const song: Song = {
      ...emptySong([collection]),
      org_id: useTeam ? caps.orgId : null,
      sections: [newSection(SECTION_KINDS[0], [])],
    };
    set({
      editing: true,
      draft: song,
      baseline: JSON.stringify(song),
      draftKey: get().draftKey + 1,
      saveError: null,
      history: emptyHistory(),
    });
  },

  update: (patch, undoKey = null) => {
    const { draft, history } = get();
    if (!draft) return;
    const next: Song = { ...draft, ...patch };
    if (JSON.stringify(next) === JSON.stringify(draft)) return;
    set({
      draft: next,
      history: record(history, draft, undoKey, Date.now()),
    });
  },

  undo: () => {
    const { draft, history } = get();
    if (!draft) return;
    const step = undoStep(history, draft);
    if (step) set({ draft: step.state, history: step.history, saveError: null });
  },

  redo: () => {
    const { draft, history } = get();
    if (!draft) return;
    const step = redoStep(history, draft);
    if (step) set({ draft: step.state, history: step.history, saveError: null });
  },

  apply: async () => {
    const { draft, saving, defaultCollection } = get();
    if (!draft || saving) return false;
    if (!draft.title.trim()) {
      set({ saveError: "Give the song a title first" });
      return false;
    }
    set({ saving: true, saveError: null });
    const normalized: Song = {
      ...draft,
      tags: ensureTags(draft.tags, defaultCollection),
    };
    try {
      let saved: Song;
      if (normalized.org_id) {
        const caps = activeTeamCapabilities();
        if (!caps.canWrite || caps.orgId !== normalized.org_id) {
          throw new Error("You don't have permission to save songs to this team library.");
        }
        const { remoteId, version } = await saveSongToTeam(normalized.org_id, normalized);
        await get().refresh();
        const cached = get().songs.find(
          (s) => s.org_id === normalized.org_id && s.remote_id === remoteId,
        );
        saved = cached
          ? await songsApi.get(cached.id)
          : { ...normalized, remote_id: remoteId, remote_version: version };
      } else {
        saved = await songsApi.save(normalized);
        await get().refresh();
        scheduleSync(1000);
      }

      const current = get().draft;
      const syncMeta = (snap: Song): Song => ({
        ...snap,
        id: saved.id,
        updated_at: saved.updated_at,
        remote_id: saved.remote_id,
        remote_version: saved.remote_version,
        sync_uuid: saved.sync_uuid,
      });
      if (current === draft) {
        set((s) => ({
          draft: saved,
          baseline: JSON.stringify(saved),
          selectedId: saved.id,
          selectedKey: saved.id !== null ? String(saved.id) : null,
          history: mapHistory(s.history, syncMeta),
        }));
      } else if (current) {
        set((s) => ({
          draft: syncMeta(current),
          baseline: JSON.stringify(syncMeta(normalized)),
          selectedId: saved.id,
          selectedKey: saved.id !== null ? String(saved.id) : null,
          history: mapHistory(s.history, syncMeta),
        }));
      }
      return true;
    } catch (e) {
      set({ saveError: msg(e) });
      return false;
    } finally {
      set({ saving: false });
    }
  },

  ok: async () => {
    if (await get().apply()) set({ editing: false, draft: null, history: emptyHistory() });
  },

  cancel: () => set({ editing: false, draft: null, saveError: null, history: emptyHistory() }),

  remove: async (id) => {
    try {
      const target = get().songs.find((s) => s.id === id);
      if (target?.org_id) {
        const caps = activeTeamCapabilities();
        if (!caps.canWrite || caps.orgId !== target.org_id || !target.remote_id) {
          throw new Error("You don't have permission to delete songs from this team library.");
        }
        await deleteSongFromTeam(target.org_id, target.remote_id);
      } else {
        await songsApi.remove(id);
        scheduleSync(1000);
      }
      if (get().selectedId === id) set({ selectedId: null, selectedKey: null });
      await get().refresh();
    } catch (e) {
      set({ libraryError: msg(e) });
    }
  },

  removeMany: async (ids) => {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return { deleted: 0, skipped: 0 };
    try {
      const caps = activeTeamCapabilities();
      const orgId = useOrgStore.getState().currentOrgId;
      // Load full list if any target ID isn't in the currently filtered view.
      const byId = new Map(get().songs.map((s) => [s.id, s]));
      if (uniqueIds.some((id) => !byId.has(id))) {
        const all = await songsApi.list(undefined, orgId);
        for (const s of all) byId.set(s.id, s);
      }

      const personalIds: number[] = [];
      const teamRemoteIds: string[] = [];
      let skipped = 0;

      for (const id of uniqueIds) {
        const song = byId.get(id);
        if (!song) {
          skipped++;
          continue;
        }
        if (song.org_id) {
          if (caps.canWrite && caps.orgId === song.org_id && song.remote_id) {
            teamRemoteIds.push(song.remote_id);
          } else {
            skipped++;
          }
        } else {
          personalIds.push(song.id);
        }
      }

      for (const id of personalIds) {
        await songsApi.remove(id);
      }
      if (personalIds.length > 0) {
        scheduleSync(1000);
      }
      if (teamRemoteIds.length > 0 && caps.orgId) {
        await deleteSongsFromTeam(caps.orgId, teamRemoteIds);
      }

      const deletedSet = new Set(uniqueIds);
      const selId = get().selectedId;
      if (selId !== null && deletedSet.has(selId)) {
        set({ selectedId: null, selectedKey: null });
      }
      await get().refresh();
      return { deleted: personalIds.length + teamRemoteIds.length, skipped };
    } catch (e) {
      set({ libraryError: msg(e) });
      return { deleted: 0, skipped: uniqueIds.length };
    }
  },

  clearCollection: async (collection) => {
    const target = collection.trim().toLowerCase();
    if (!target) return { deleted: 0, skipped: 0 };
    try {
      const orgId = useOrgStore.getState().currentOrgId;
      const all = await songsApi.list(undefined, orgId);
      const matchingIds = all
        .filter((s) => s.tags.some((t) => t.trim().toLowerCase() === target))
        .map((s) => s.id);
      return get().removeMany(matchingIds);
    } catch (e) {
      set({ libraryError: msg(e) });
      return { deleted: 0, skipped: 0 };
    }
  },

  deleteCollection: async (collection, alsoDeleteSongs) => {
    const target = collection.trim().toLowerCase();
    if (!target || target === DEFAULT_COLLECTION) return { deleted: 0, skipped: 0 };
    const result = alsoDeleteSongs ? await get().clearCollection(collection) : { deleted: 0, skipped: 0 };
    const nextCustom = writeCustomCollections(
      get().customCollections.filter((c) => c.trim().toLowerCase() !== target),
    );
    const resetDefault = get().defaultCollection.trim().toLowerCase() === target;
    if (resetDefault) {
      const def = writeDefaultCollection(DEFAULT_COLLECTION);
      set({ customCollections: nextCustom, defaultCollection: def });
    } else {
      set({ customCollections: nextCustom });
    }
    return result;
  },

  toggleFavourite: async (id) => {
    try {
      const song = await songsApi.get(id);
      const next: Song = { ...song, favourite: !song.favourite };
      if (next.org_id && next.remote_id) {
        await saveSongToTeam(next.org_id, next);
      } else {
        await songsApi.save(next);
        scheduleSync(1000);
      }
      await get().refresh();
    } catch (e) {
      set({ libraryError: msg(e) });
    }
  },

  saveGlobalHymn: async (hymn, targetScope) => {
    const caps = activeTeamCapabilities();
    const useTeam =
      targetScope === "team"
        ? caps.canWrite && !!caps.orgId
        : targetScope === "personal"
          ? false
          : caps.autoShareSongs && !!caps.orgId;

    const existing = get().songs.find(
      (s) =>
        s.source_hymn_id === hymn.id &&
        (useTeam ? s.org_id === caps.orgId : !s.org_id),
    );
    if (existing) {
      return songsApi.get(existing.id);
    }

    const draft = globalHymnToSong(hymn, get().defaultCollection);
    if (useTeam && caps.orgId) {
      draft.org_id = caps.orgId;
      const { remoteId } = await saveSongToTeam(caps.orgId, draft);
      await get().refresh();
      const cached = get().songs.find(
        (s) => s.org_id === caps.orgId && s.remote_id === remoteId,
      );
      if (!cached) {
        throw new Error("Saved to team library, but could not load local copy.");
      }
      return songsApi.get(cached.id);
    }

    const saved = await songsApi.save(draft);
    await get().refresh();
    scheduleSync(1000);
    return saved;
  },

  shareToTeam: async (id) => {
    try {
      const caps = activeTeamCapabilities();
      if (!caps.canWrite || !caps.orgId) {
        throw new Error("Join an active Team plan organization to share songs.");
      }
      const song = await songsApi.get(id);
      const teamCopy: Song = {
        ...song,
        id: null,
        sync_uuid: null,
        org_id: caps.orgId,
        remote_id: null,
        remote_version: 0,
      };
      await saveSongToTeam(caps.orgId, teamCopy);
      await get().refresh();
    } catch (e) {
      set({ libraryError: msg(e) });
    }
  },

  copyToPersonal: async (id) => {
    try {
      const song = await songsApi.get(id);
      const personalCopy: Song = {
        ...song,
        id: null,
        sync_uuid: null,
        org_id: null,
        remote_id: null,
        remote_version: 0,
      };
      const saved = await songsApi.save(personalCopy);
      await get().refresh();
      scheduleSync(1000);
      if (saved.id !== null) {
        set({ selectedId: saved.id, selectedKey: String(saved.id) });
      }
    } catch (e) {
      set({ libraryError: msg(e) });
    }
  },

  afterImport: async (firstId) => {
    await get().refresh();
    if (firstId !== undefined) {
      set({ selectedId: firstId, selectedKey: String(firstId) });
    }
    scheduleSync(1000);
  },
}));

export const selectCanUndo = (s: Pick<SongsState, "history">) => s.history.past.length > 0;
export const selectCanRedo = (s: Pick<SongsState, "history">) => s.history.future.length > 0;

/** True when the open draft differs from what's stored. */
export function selectDirty(s: Pick<SongsState, "draft" | "baseline">): boolean {
  return !!s.draft && JSON.stringify(s.draft) !== s.baseline;
}
