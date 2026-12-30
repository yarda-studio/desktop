import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { DragGhost, useDropToSchedule, type DropZone } from "../../hooks/useDropToSchedule";
import { useOrgStore } from "../orgs/orgStore";
import { addSongToPlan } from "../plan/addToPlan";
import { songsApi, type SongSummary } from "./api";
import {
  formatGlobalAuthors,
  scoreTitleForQuery,
  rankGlobalHymns,
  useGlobalHymnsStore,
  type GlobalHymn,
} from "./globalHymns";
import { findSongMatch, hymnSearchExtras, type Range, type SongMatch } from "./searchMatch";
import { openHymnarySearch } from "./hymnary";
import { useSongsLive } from "./liveStore";
import { DEFAULT_COLLECTION } from "./prefs";
import { useSongsStore } from "./songsStore";
import { activeTeamCapabilities } from "./teamSongs";

type SortKey = "title" | "author" | "copyright";
type Source =
  | { kind: "all" }
  | { kind: "personal" }
  | { kind: "team" }
  | { kind: "global" }
  | { kind: "favourites" }
  | { kind: "tag"; tag: string };

type ListRow =
  | {
      rowKey: string;
      origin: "personal" | "team";
      title: string;
      author: string;
      copyright: string;
      favourite: boolean;
      song: SongSummary;
    }
  | {
      rowKey: string;
      origin: "global";
      title: string;
      author: string;
      copyright: string;
      favourite: false;
      hymn: GlobalHymn;
      matchRank: number;
      copied: boolean;
    };

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "title", label: "Title" },
  { key: "author", label: "Author" },
  { key: "copyright", label: "Copyright" },
];
const GRID = "grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,1.25fr)]";
const SEARCH_RENDER_LIMIT = 200;

export default function SongList({ onImport }: { onImport: () => void }) {
  const {
    songs,
    query,
    setQuery,
    loading,
    libraryError,
    selectedKey,
    defaultCollection,
    customCollections,
    selectRow,
    setDefaultCollection,
    createCollection,
    openEditor,
    openGlobalEditor,
    newSong,
    refresh,
    remove,
    removeMany,
    clearCollection,
    deleteCollection,
    toggleFavourite,
    saveGlobalHymn,
    shareToTeam,
    copyToPersonal,
  } = useSongsStore();

  const globalHymns = useGlobalHymnsStore((s) => s.hymns);
  const globalLoading = useGlobalHymnsStore((s) => s.loading);
  const globalError = useGlobalHymnsStore((s) => s.error);
  const currentOrgId = useOrgStore((s) => s.currentOrgId);
  const activeOrg = useOrgStore((s) => s.activeOrg);
  const teamCaps = activeTeamCapabilities();

  const [source, setSource] = useState<Source>({ kind: "all" });
  const [collectionsOpen, setCollectionsOpen] = useState(true);
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [showAllMatches, setShowAllMatches] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [confirmRowKey, setConfirmRowKey] = useState<string | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ row: ListRow; x: number; y: number } | null>(null);
  const [collectionDialog, setCollectionDialog] = useState<{
    name: string;
    total: number;
    deletable: number;
    readonlyTeam: number;
    multiCollection: number;
    loading: boolean;
    busy: boolean;
  } | null>(null);
  // null = server order (relevance while searching, title otherwise)
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const deferredQuery = useDeferredValue(query);
  const anchorKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setShowAllMatches(false);
    setSelectedKeys(new Set());
    setConfirmRowKey(null);
    setConfirmBulkDelete(false);
    setContextMenu(null);
  }, [deferredQuery, source]);

  useEffect(() => {
    void refresh();
  }, [refresh, currentOrgId]);

  useEffect(() => {
    if (
      (source.kind === "all" || source.kind === "global") &&
      globalHymns.length === 0 &&
      !globalLoading &&
      !globalError
    ) {
      void useGlobalHymnsStore.getState().syncCatalog(true);
    }
  }, [source.kind, globalHymns.length, globalLoading, globalError]);

  const collections = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    const ensure = (raw: string) => {
      const clean = raw.trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      if (!map.has(lower)) {
        map.set(lower, { name: clean, count: 0 });
      }
    };
    ensure(DEFAULT_COLLECTION);
    ensure(defaultCollection);
    for (const c of customCollections) ensure(c);
    for (const s of songs) {
      for (const t of s.tags) {
        const clean = t.trim();
        if (!clean) continue;
        const lower = clean.toLowerCase();
        const existing = map.get(lower);
        if (existing) existing.count += 1;
        else map.set(lower, { name: clean, count: 1 });
      }
    }
    const entries = [...map.values()];
    entries.sort((a, b) => {
      if (a.name.toLowerCase() === DEFAULT_COLLECTION) return -1;
      if (b.name.toLowerCase() === DEFAULT_COLLECTION) return 1;
      return a.name.localeCompare(b.name);
    });
    return entries;
  }, [songs, customCollections, defaultCollection]);

  const copiedHymnIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of songs) {
      if (s.source_hymn_id) set.add(s.source_hymn_id);
    }
    return set;
  }, [songs]);

  const uncopiedGlobalCount = useMemo(
    () => globalHymns.filter((h) => !copiedHymnIds.has(h.id)).length,
    [globalHymns, copiedHymnIds],
  );

  const filteredGlobal = useMemo(
    () => rankGlobalHymns(globalHymns, deferredQuery),
    [globalHymns, deferredQuery],
  );

  const rows = useMemo<ListRow[]>(() => {
    let localOut = songs;
    if (source.kind === "personal") localOut = localOut.filter((s) => !s.org_id);
    else if (source.kind === "team") localOut = localOut.filter((s) => s.org_id === currentOrgId);
    else if (source.kind === "favourites") localOut = localOut.filter((s) => s.favourite);
    else if (source.kind === "tag") {
      const target = source.tag.toLowerCase();
      localOut = localOut.filter((s) => s.tags.some((t) => t.toLowerCase() === target));
    } else if (source.kind === "global") {
      localOut = [];
    }

    const mappedLocal: ListRow[] = localOut.map((s) => ({
      rowKey: String(s.id),
      origin: s.org_id ? "team" : "personal",
      title: s.title,
      author: s.author,
      copyright: s.copyright,
      favourite: s.favourite,
      song: s,
    }));

    const includeGlobal = source.kind === "all" || source.kind === "global";
    const mappedGlobal: ListRow[] = includeGlobal
      ? filteredGlobal
          .filter(({ hymn: h }) => source.kind !== "all" || !copiedHymnIds.has(h.id))
          .map(({ hymn: h, matchRank }) => ({
            rowKey: `global:${h.id}`,
            origin: "global",
            title: h.title,
            author: formatGlobalAuthors(h.authors),
            copyright: h.copyright || "Public domain",
            favourite: false,
            hymn: h,
            matchRank,
            copied: copiedHymnIds.has(h.id),
          }))
      : [];

    let combined = [...mappedLocal, ...mappedGlobal];
    const hasQuery = deferredQuery.trim().length > 0;
    if (sort) {
      const { key, dir } = sort;
      combined = [...combined].sort(
        (a, b) => a[key].localeCompare(b[key], undefined, { sensitivity: "base" }) * dir,
      );
    } else if (includeGlobal && mappedLocal.length > 0 && mappedGlobal.length > 0) {
      if (hasQuery) {
        const order = new Map<string, number>();
        const titleScores = new Map<string, number>();
        const rankOf = (r: ListRow) =>
          r.origin === "global" ? r.matchRank : (r.song.match_rank ?? 0);
        for (let idx = 0; idx < combined.length; idx++) {
          const r = combined[idx];
          order.set(r.rowKey, idx);
          titleScores.set(r.rowKey, scoreTitleForQuery(r.title, deferredQuery));
        }
        combined.sort((a, b) => {
          const sa = titleScores.get(a.rowKey) ?? 0;
          const sb = titleScores.get(b.rowKey) ?? 0;
          if (sb !== sa) return sb - sa;
          // Found by lyrics or author: a real phrase match beats scattered words.
          if (sa === 0 && rankOf(a) !== rankOf(b)) return rankOf(a) - rankOf(b);
          return (order.get(a.rowKey) ?? 0) - (order.get(b.rowKey) ?? 0);
        });
      } else {
        combined.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
      }
    }
    return combined;
  }, [songs, filteredGlobal, copiedHymnIds, source, sort, currentOrgId, deferredQuery]);

  const hasDeferredQuery = deferredQuery.trim().length > 0;
  const visibleRows = useMemo(
    () =>
      hasDeferredQuery && !showAllMatches && rows.length > SEARCH_RENDER_LIMIT
        ? rows.slice(0, SEARCH_RENDER_LIMIT)
        : rows,
    [rows, hasDeferredQuery, showAllMatches],
  );

  function toggleSort(key: SortKey) {
    setSort((cur) => (cur?.key === key ? (cur.dir === 1 ? { key, dir: -1 } : null) : { key, dir: 1 }));
  }

  const canDeleteRow = useCallback(
    (row: ListRow) => {
      if (row.origin === "global") return false;
      if (row.origin === "team") {
        return teamCaps.canWrite && !!teamCaps.orgId && row.song.org_id === teamCaps.orgId && !!row.song.remote_id;
      }
      return true;
    },
    [teamCaps.canWrite, teamCaps.orgId],
  );

  const deletableSelectedIds = useMemo(() => {
    const keys = selectedKeys.size > 0 ? selectedKeys : selectedKey ? new Set([selectedKey]) : new Set<string>();
    const ids: number[] = [];
    for (const r of rows) {
      if (keys.has(r.rowKey) && r.origin !== "global" && canDeleteRow(r)) {
        ids.push(r.song.id);
      }
    }
    return ids;
  }, [rows, selectedKeys, selectedKey, canDeleteRow]);

  const handleSelectRow = useCallback(
    (row: ListRow, modifiers?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => {
      setConfirmRowKey(null);
      setConfirmBulkDelete(false);
      const toggle = Boolean(modifiers?.metaKey || modifiers?.ctrlKey);
      const range = Boolean(modifiers?.shiftKey);

      if (range && anchorKeyRef.current) {
        const a = rows.findIndex((r) => r.rowKey === anchorKeyRef.current);
        const b = rows.findIndex((r) => r.rowKey === row.rowKey);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          const next = new Set(rows.slice(lo, hi + 1).map((r) => r.rowKey));
          setSelectedKeys(next);
          if (row.origin === "global") {
            selectRow(null, row.rowKey);
            useSongsLive.getState().previewGlobal(row.hymn);
          } else {
            selectRow(row.song.id, row.rowKey);
            void useSongsLive.getState().preview(row.song.id);
          }
          return;
        }
      }

      if (toggle) {
        setSelectedKeys((prev) => {
          const base = prev.size > 0 ? new Set(prev) : selectedKey ? new Set([selectedKey]) : new Set<string>();
          if (base.has(row.rowKey)) base.delete(row.rowKey);
          else base.add(row.rowKey);
          return base;
        });
        anchorKeyRef.current = row.rowKey;
      } else {
        setSelectedKeys(new Set([row.rowKey]));
        anchorKeyRef.current = row.rowKey;
      }

      if (row.origin === "global") {
        selectRow(null, row.rowKey);
        useSongsLive.getState().previewGlobal(row.hymn);
      } else {
        selectRow(row.song.id, row.rowKey);
        void useSongsLive.getState().preview(row.song.id);
      }
    },
    [rows, selectedKey, selectRow],
  );

  const handleOpenRow = useCallback(
    (row: ListRow) => {
      if (row.origin === "global") {
        selectRow(null, row.rowKey);
        const live = useSongsLive.getState();
        live.previewGlobal(row.hymn);
        live.goLive(0);
      } else {
        selectRow(row.song.id, row.rowKey);
        void useSongsLive.getState().goLiveSong(row.song.id);
      }
    },
    [selectRow],
  );

  const addRowToSchedule = useCallback((row: ListRow) => {
    if (row.origin === "global") {
      void useSongsLive.getState().addGlobalToSchedule(row.hymn);
    } else {
      void useSongsLive.getState().addToSchedule(row.song.id);
    }
  }, []);

  const addRowToPlan = useCallback(
    (row: ListRow) => {
      if (row.origin === "global") {
        void saveGlobalHymn(row.hymn).then((saved) => {
          if (saved.id !== null) {
            void addSongToPlan({
              id: saved.id,
              title: saved.title,
              author: saved.author,
            });
          }
        });
      } else {
        void addSongToPlan(row.song);
      }
    },
    [saveGlobalHymn],
  );

  const handleDropRow = useCallback(
    (row: ListRow, zone: DropZone) => {
      if (zone === "plan") addRowToPlan(row);
      else addRowToSchedule(row);
    },
    [addRowToPlan, addRowToSchedule],
  );

  const songDrag = useDropToSchedule<ListRow>(handleDropRow);
  const { startDrag, suppressClickRef } = songDrag;
  const shouldSuppressClick = useCallback(() => suppressClickRef.current, [suppressClickRef]);
  const handleRowPointerDown = useCallback(
    (e: React.PointerEvent, row: ListRow) => {
      startDrag(e, { item: row, label: row.title, icon: "music_note" });
    },
    [startDrag],
  );

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, row: ListRow) => {
      e.preventDefault();
      setConfirmRowKey(null);
      setConfirmBulkDelete(false);
      // Keep multi-selection intact if the user right-clicks a row already inside it.
      if (!selectedKeys.has(row.rowKey)) {
        setSelectedKeys(new Set([row.rowKey]));
        anchorKeyRef.current = row.rowKey;
        if (row.origin === "global") {
          selectRow(null, row.rowKey);
          useSongsLive.getState().previewGlobal(row.hymn);
        } else {
          selectRow(row.song.id, row.rowKey);
          void useSongsLive.getState().preview(row.song.id);
        }
      }
      setContextMenu({ row, x: e.clientX, y: e.clientY });
    },
    [selectedKeys, selectRow],
  );

  function onKeyDown(e: React.KeyboardEvent) {
    if (rows.length === 0) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelectedKeys(new Set(rows.filter(canDeleteRow).map((r) => r.rowKey)));
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && deletableSelectedIds.length > 0) {
      e.preventDefault();
      setConfirmBulkDelete(true);
      return;
    }
    if (e.key === "Escape") {
      setConfirmRowKey(null);
      setConfirmBulkDelete(false);
      return;
    }
    const i = rows.findIndex((r) => r.rowKey === selectedKey);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      handleSelectRow(rows[Math.min(rows.length - 1, i + 1)]);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      handleSelectRow(rows[Math.max(0, i - 1)]);
    } else if (e.key === "Enter" && i >= 0) {
      e.preventDefault();
      handleOpenRow(rows[i]);
    }
  }

  const openCollectionDeleteDialog = useCallback(
    async (name: string) => {
      setCollectionDialog({
        name,
        total: 0,
        deletable: 0,
        readonlyTeam: 0,
        multiCollection: 0,
        loading: true,
        busy: false,
      });
      try {
        const all = await songsApi.list(undefined, currentOrgId);
        const target = name.trim().toLowerCase();
        const caps = activeTeamCapabilities();
        const matches = all.filter((s) => s.tags.some((t) => t.trim().toLowerCase() === target));
        let deletable = 0;
        let readonlyTeam = 0;
        let multiCollection = 0;
        for (const s of matches) {
          if (s.tags.filter((t) => t.trim()).length > 1) multiCollection++;
          if (s.org_id && (!caps.canWrite || caps.orgId !== s.org_id || !s.remote_id)) {
            readonlyTeam++;
          } else {
            deletable++;
          }
        }
        setCollectionDialog((cur) =>
          cur && cur.name === name
            ? { ...cur, total: matches.length, deletable, readonlyTeam, multiCollection, loading: false }
            : cur,
        );
      } catch {
        setCollectionDialog((cur) => (cur && cur.name === name ? { ...cur, loading: false } : cur));
      }
    },
    [currentOrgId],
  );

  const handleConfirmDeleteSelected = useCallback(async () => {
    if (deletableSelectedIds.length === 0) return;
    setConfirmBulkDelete(false);
    setConfirmRowKey(null);
    setSelectedKeys(new Set());
    if (deletableSelectedIds.length === 1) {
      await remove(deletableSelectedIds[0]);
    } else {
      await removeMany(deletableSelectedIds);
    }
  }, [deletableSelectedIds, remove, removeMany]);

  const handleRequestRowDelete = useCallback((row: ListRow) => {
    setConfirmBulkDelete(false);
    setConfirmRowKey((cur) => (cur === row.rowKey ? null : row.rowKey));
  }, []);

  const handleConfirmRowDelete = useCallback(
    async (row: ListRow) => {
      if (row.origin === "global") return;
      setConfirmRowKey(null);
      setSelectedKeys((prev) => {
        if (!prev.has(row.rowKey)) return prev;
        const next = new Set(prev);
        next.delete(row.rowKey);
        return next;
      });
      await remove(row.song.id);
    },
    [remove],
  );

  const selected = rows.find((r) => r.rowKey === selectedKey) ?? null;

  function handleNewSong() {
    const scope =
      source.kind === "team"
        ? "team"
        : source.kind === "personal"
          ? "personal"
          : undefined;
    const col = source.kind === "tag" ? source.tag : undefined;
    newSong(scope, col);
  }

  function handleCreateCollection(e: React.FormEvent) {
    e.preventDefault();
    const clean = newCollectionName.trim();
    if (!clean) return;
    const created = createCollection(clean, true);
    setNewCollectionName("");
    setCreatingCollection(false);
    setSource({ kind: "tag", tag: created });
  }

  const personalCount = useMemo(() => songs.filter((s) => !s.org_id).length, [songs]);
  const teamCount = useMemo(
    () => (currentOrgId ? songs.filter((s) => s.org_id === currentOrgId).length : 0),
    [songs, currentOrgId],
  );
  const teamLabel = activeOrg?.name ?? teamCaps.orgName ?? "Team";

  return (
    <div className="flex flex-1 min-w-0 min-h-0 flex-col">
      <div className="flex flex-1 min-h-0">
        {/* Sources (sidebar on md+, horizontal strip below md) */}
        <nav className="hidden md:block w-44 lg:w-52 shrink-0 border-r border-outline-variant bg-surface-container-lowest/40 overflow-y-auto py-1.5">
          <SourceHeading>Songs</SourceHeading>
          <SourceRow
            icon="library_music"
            active={source.kind === "all"}
            onClick={() => setSource({ kind: "all" })}
            count={songs.length + uncopiedGlobalCount}
          >
            All Songs
          </SourceRow>
          <SourceRow
            icon="person"
            active={source.kind === "personal"}
            onClick={() => setSource({ kind: "personal" })}
            count={personalCount}
          >
            My Songs
          </SourceRow>
          {teamCaps.canRead && currentOrgId && (
            <SourceRow
              icon="groups"
              active={source.kind === "team"}
              onClick={() => setSource({ kind: "team" })}
              count={teamCount}
            >
              {teamLabel}
            </SourceRow>
          )}
          <SourceRow
            icon="public"
            active={source.kind === "global"}
            onClick={() => setSource({ kind: "global" })}
            count={globalHymns.length}
          >
            Global Hymns
          </SourceRow>
          <SourceRow
            icon="star"
            active={source.kind === "favourites"}
            onClick={() => setSource({ kind: "favourites" })}
          >
            Favourites
          </SourceRow>

          <div className="flex items-center justify-between pr-2 pt-3 pb-1">
            <button
              onClick={() => setCollectionsOpen((o) => !o)}
              className="flex-1 flex items-center gap-1 px-3 text-left font-body-ui font-medium text-[12px] text-on-surface-variant"
              aria-expanded={collectionsOpen}
            >
              <span
                className={`material-symbols-outlined text-[16px] transition-transform ${
                  collectionsOpen ? "rotate-90" : ""
                }`}
              >
                chevron_right
              </span>
              Collections
            </button>
            <button
              type="button"
              onClick={() => {
                setCollectionsOpen(true);
                setCreatingCollection((c) => !c);
              }}
              title="Create collection"
              aria-label="Create collection"
              className="ghost p-0.5 rounded text-on-surface-variant hover:text-primary"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
            </button>
          </div>

          {collectionsOpen && (
            <>
              {creatingCollection && (
                <form onSubmit={handleCreateCollection} className="px-3 pb-2 space-y-1">
                  <input
                    autoFocus
                    value={newCollectionName}
                    onChange={(e) => setNewCollectionName(e.target.value)}
                    placeholder="Collection name"
                    className="field w-full rounded px-2 py-1 text-[12px] outline-none"
                  />
                  <div className="flex items-center gap-1">
                    <button
                      type="submit"
                      disabled={!newCollectionName.trim()}
                      className="btn-primary rounded px-2 py-0.5 text-[11px] disabled:opacity-40"
                    >
                      Save here
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCreatingCollection(false);
                        setNewCollectionName("");
                      }}
                      className="ghost rounded px-1.5 py-0.5 text-[11px] text-on-surface-variant"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
              {collections.map((c) => {
                const isSaveTarget =
                  c.name.toLowerCase() === defaultCollection.toLowerCase();
                return (
                  <div key={c.name} className="group flex items-center pr-1">
                    <SourceRow
                      icon="folder"
                      active={
                        source.kind === "tag" &&
                        source.tag.toLowerCase() === c.name.toLowerCase()
                      }
                      onClick={() => setSource({ kind: "tag", tag: c.name })}
                      count={c.count}
                    >
                      {c.name}
                    </SourceRow>
                    <button
                      type="button"
                      onClick={() => void openCollectionDeleteDialog(c.name)}
                      title={
                        c.name.toLowerCase() === DEFAULT_COLLECTION
                          ? `Clear songs in "${c.name}"`
                          : `Clear or delete "${c.name}"`
                      }
                      aria-label={
                        c.name.toLowerCase() === DEFAULT_COLLECTION
                          ? `Clear songs in ${c.name}`
                          : `Clear or delete collection ${c.name}`
                      }
                      className="p-1 rounded text-on-surface-variant opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-error transition-opacity shrink-0"
                    >
                      <span className="material-symbols-outlined text-[14px]">delete_sweep</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDefaultCollection(c.name)}
                      title={
                        isSaveTarget
                          ? "New songs save here automatically"
                          : `Save new songs to "${c.name}"`
                      }
                      aria-label={
                        isSaveTarget
                          ? `${c.name} is the default save collection`
                          : `Set ${c.name} as default save collection`
                      }
                      className={`p-1 rounded transition-opacity shrink-0 ${
                        isSaveTarget
                          ? "text-primary opacity-100"
                          : "text-on-surface-variant opacity-0 group-hover:opacity-100 hover:text-primary"
                      }`}
                    >
                      <span
                        className="material-symbols-outlined text-[14px]"
                        style={{
                          fontVariationSettings: isSaveTarget ? "'FILL' 1" : undefined,
                        }}
                      >
                        push_pin
                      </span>
                    </button>
                  </div>
                );
              })}
            </>
          )}
        </nav>

        {/* Table */}
        <div className="flex flex-1 min-w-0 flex-col">
          <div className="md:hidden flex items-center gap-1.5 overflow-x-auto px-3 pt-2.5 shrink-0">
            <button
              onClick={() => setSource({ kind: "all" })}
              className={`px-2.5 py-1 rounded-full text-[12px] font-body-ui font-medium whitespace-nowrap ${
                source.kind === "all" ? "btn-primary" : "ctl text-on-surface-variant"
              }`}
            >
              All Songs
            </button>
            <button
              onClick={() => setSource({ kind: "personal" })}
              className={`px-2.5 py-1 rounded-full text-[12px] font-body-ui font-medium whitespace-nowrap ${
                source.kind === "personal" ? "btn-primary" : "ctl text-on-surface-variant"
              }`}
            >
              My Songs
            </button>
            {teamCaps.canRead && currentOrgId && (
              <button
                onClick={() => setSource({ kind: "team" })}
                className={`px-2.5 py-1 rounded-full text-[12px] font-body-ui font-medium whitespace-nowrap ${
                  source.kind === "team" ? "btn-primary" : "ctl text-on-surface-variant"
                }`}
              >
                {teamLabel}
              </button>
            )}
            <button
              onClick={() => setSource({ kind: "global" })}
              className={`px-2.5 py-1 rounded-full text-[12px] font-body-ui font-medium whitespace-nowrap ${
                source.kind === "global" ? "btn-primary" : "ctl text-on-surface-variant"
              }`}
            >
              Global Hymns
            </button>
            <button
              onClick={() => setSource({ kind: "favourites" })}
              className={`px-2.5 py-1 rounded-full text-[12px] font-body-ui font-medium whitespace-nowrap ${
                source.kind === "favourites" ? "btn-primary" : "ctl text-on-surface-variant"
              }`}
            >
              Favourites
            </button>
            {collections.map((c) => (
              <button
                key={c.name}
                onClick={() => setSource({ kind: "tag", tag: c.name })}
                className={`px-2.5 py-1 rounded-full text-[12px] font-body-ui font-medium whitespace-nowrap ${
                  source.kind === "tag" &&
                  source.tag.toLowerCase() === c.name.toLowerCase()
                    ? "btn-primary"
                    : "ctl text-on-surface-variant"
                }`}
              >
                {c.name} ({c.count})
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 mx-[var(--c-search-mx,12px)] mt-[var(--c-search-mt,10px)] mb-[var(--c-search-mb,8px)] shrink-0">
            <label className="field flex flex-1 min-w-0 items-center gap-2 h-[var(--c-search-h,34px)] rounded-md px-2.5">
              <span className="material-symbols-outlined text-[17px] text-secondary">search</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search titles, authors and lyrics"
                className="flex-1 min-w-0 bg-transparent outline-none text-[12.5px] font-body-ui text-on-surface"
              />
            </label>
            {source.kind === "tag" && (
              <button
                type="button"
                onClick={() => void openCollectionDeleteDialog(source.tag)}
                title={
                  source.tag.toLowerCase() === DEFAULT_COLLECTION
                    ? `Clear all songs in "${source.tag}"`
                    : `Clear songs or delete "${source.tag}"`
                }
                className="ctl h-[var(--c-search-h,34px)] shrink-0 flex items-center gap-1 rounded-md px-2.5 font-body-ui text-[12px] text-on-surface-variant hover:text-error transition-colors"
              >
                <span className="material-symbols-outlined text-[16px]">delete_sweep</span>
                <span className="hidden sm:inline">
                  {source.tag.toLowerCase() === DEFAULT_COLLECTION ? "Clear" : "Clear / Delete"}
                </span>
              </button>
            )}
          </div>

          <div
            role="row"
            className={`${GRID} border-y border-outline-variant bg-surface-container-low/60 shrink-0`}
          >
            {COLUMNS.map((c) => (
              <button
                key={c.key}
                onClick={() => toggleSort(c.key)}
                className="flex items-center justify-between gap-1 px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] text-left font-body-ui text-on-surface border-r border-outline-variant last:border-r-0 hover:bg-surface-container-low"
              >
                {c.label}
                {sort?.key === c.key && (
                  <span className="material-symbols-outlined text-[16px] text-secondary">
                    {sort.dir === 1 ? "expand_less" : "expand_more"}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div
            role="grid"
            tabIndex={0}
            onKeyDown={onKeyDown}
            aria-label="Songs"
            className="flex-1 min-h-0 overflow-y-auto outline-none"
          >
            {libraryError && (
              <p className="m-4 text-[12px] text-error font-body-ui">{libraryError}</p>
            )}
            {globalError && (source.kind === "global" || (source.kind === "all" && globalHymns.length === 0)) && (
              <div className="mx-4 mt-3 mb-1 flex items-center justify-between gap-3 rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-[12px] font-body-ui text-error">
                <span className="min-w-0 truncate">Global hymns: {globalError}</span>
                <button
                  type="button"
                  onClick={() => void useGlobalHymnsStore.getState().syncCatalog(true)}
                  className="shrink-0 rounded px-2 py-0.5 text-[11px] font-medium ctl text-on-surface hover:bg-surface-container"
                >
                  Retry
                </button>
              </div>
            )}
            {!libraryError && rows.length === 0 && (loading || (globalLoading && (source.kind === "global" || source.kind === "all"))) && (
              <p className="m-4 text-[12px] text-on-surface-variant font-body-ui">
                Loading songs…
              </p>
            )}
            {!libraryError && rows.length === 0 && !loading && !globalLoading && (
              <div className="m-4 flex flex-wrap items-center gap-2 text-[12px] text-on-surface-variant font-body-ui leading-relaxed">
                <span>
                  {source.kind === "global"
                    ? globalHymns.length === 0
                      ? "No published global hymns loaded yet."
                      : "No global hymns match."
                    : query || source.kind !== "all"
                      ? "No songs match."
                      : "No songs yet. Use + to add one, or the gear to import from a file or pasted text."}
                </span>
                {(source.kind === "global" || source.kind === "all") && globalHymns.length === 0 && (
                  <button
                    type="button"
                    onClick={() => void useGlobalHymnsStore.getState().syncCatalog(true)}
                    className="rounded px-2 py-0.5 text-[11px] font-medium ctl text-on-surface hover:bg-surface-container"
                  >
                    Refresh global hymns
                  </button>
                )}
              </div>
            )}
            {visibleRows.map((r) => (
              <Row
                key={r.rowKey}
                row={r}
                query={hasDeferredQuery ? deferredQuery : ""}
                selected={selectedKeys.size > 0 ? selectedKeys.has(r.rowKey) : r.rowKey === selectedKey}
                canDelete={canDeleteRow(r)}
                confirmingDelete={confirmRowKey === r.rowKey}
                onSelect={handleSelectRow}
                onOpen={handleOpenRow}
                onRequestDelete={handleRequestRowDelete}
                onConfirmDelete={(row) => void handleConfirmRowDelete(row)}
                onCancelDelete={() => setConfirmRowKey(null)}
                onPointerDown={handleRowPointerDown}
                onContextMenu={handleRowContextMenu}
                shouldSuppressClick={shouldSuppressClick}
              />
            ))}
            {hasDeferredQuery && !showAllMatches && rows.length > SEARCH_RENDER_LIMIT && (
              <div className="px-3 py-2 flex items-center justify-between gap-2 text-[11.5px] font-body-ui text-on-surface-variant border-t border-outline-variant/60">
                <span>
                  Showing top {SEARCH_RENDER_LIMIT} of {rows.length} matches
                </span>
                <button
                  type="button"
                  onClick={() => setShowAllMatches(true)}
                  className="rounded px-2 py-0.5 text-[11px] font-medium ctl text-on-surface hover:bg-surface-container"
                >
                  Show all {rows.length}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <Footer
        count={rows.length}
        selected={selected}
        deletableCount={deletableSelectedIds.length}
        confirmBulkDelete={confirmBulkDelete}
        onSetConfirmBulkDelete={setConfirmBulkDelete}
        canShareToTeam={
          selected?.origin === "personal" && teamCaps.canWrite && !!teamCaps.orgId
        }
        teamName={teamLabel}
        defaultCollection={defaultCollection}
        onNew={handleNewSong}
        onHymnary={() => void openHymnarySearch(query)}
        onImport={onImport}
        onRefreshGlobal={() => void useGlobalHymnsStore.getState().syncCatalog(true)}
        onEdit={() => {
          if (!selected) return;
          if (selected.origin === "global") openGlobalEditor(selected.hymn);
          else void openEditor(selected.song.id);
        }}
        onSchedule={() => {
          if (selected) addRowToSchedule(selected);
        }}
        onPlan={() => {
          if (selected) addRowToPlan(selected);
        }}
        onFavourite={() => {
          if (selected && selected.origin !== "global") {
            void toggleFavourite(selected.song.id);
          }
        }}
        onShareToTeam={() => {
          if (selected?.origin === "personal") {
            void shareToTeam(selected.song.id);
          }
        }}
        onCopyToPersonal={() => {
          if (!selected) return;
          if (selected.origin === "global") {
            void saveGlobalHymn(selected.hymn, "personal");
          } else if (selected.origin === "team") {
            void copyToPersonal(selected.song.id);
          }
        }}
        onDelete={() => void handleConfirmDeleteSelected()}
      />
      {collectionDialog && (
        <CollectionDeleteDialog
          name={collectionDialog.name}
          isDefault={collectionDialog.name.trim().toLowerCase() === DEFAULT_COLLECTION}
          total={collectionDialog.total}
          deletable={collectionDialog.deletable}
          readonlyTeam={collectionDialog.readonlyTeam}
          multiCollection={collectionDialog.multiCollection}
          loading={collectionDialog.loading}
          busy={collectionDialog.busy}
          onClose={() => setCollectionDialog(null)}
          onClear={async () => {
            const name = collectionDialog.name;
            setCollectionDialog((cur) => (cur ? { ...cur, busy: true } : null));
            await clearCollection(name);
            setCollectionDialog(null);
          }}
          onDeleteCollection={async () => {
            const name = collectionDialog.name;
            setCollectionDialog((cur) => (cur ? { ...cur, busy: true } : null));
            await deleteCollection(name, collectionDialog.deletable > 0);
            if (source.kind === "tag" && source.tag.toLowerCase() === name.toLowerCase()) {
              setSource({ kind: "all" });
            }
            setCollectionDialog(null);
          }}
        />
      )}
      {contextMenu && (
        <SongContextMenu
          row={contextMenu.row}
          x={contextMenu.x}
          y={contextMenu.y}
          deletableCount={deletableSelectedIds.length}
          canDeleteRow={canDeleteRow(contextMenu.row)}
          canShareToTeam={
            contextMenu.row.origin === "personal" && teamCaps.canWrite && !!teamCaps.orgId
          }
          teamName={teamLabel}
          onClose={() => setContextMenu(null)}
          onPreview={() => {
            handleSelectRow(contextMenu.row);
            setContextMenu(null);
          }}
          onGoLive={() => {
            handleOpenRow(contextMenu.row);
            setContextMenu(null);
          }}
          onSchedule={() => {
            addRowToSchedule(contextMenu.row);
            setContextMenu(null);
          }}
          onPlan={() => {
            addRowToPlan(contextMenu.row);
            setContextMenu(null);
          }}
          onEdit={() => {
            const target = contextMenu.row;
            setContextMenu(null);
            if (target.origin === "global") openGlobalEditor(target.hymn);
            else void openEditor(target.song.id);
          }}
          onFavourite={() => {
            const target = contextMenu.row;
            setContextMenu(null);
            if (target.origin !== "global") void toggleFavourite(target.song.id);
          }}
          onShareToTeam={() => {
            const target = contextMenu.row;
            setContextMenu(null);
            if (target.origin === "personal") void shareToTeam(target.song.id);
          }}
          onCopyToPersonal={() => {
            const target = contextMenu.row;
            setContextMenu(null);
            if (target.origin === "global") void saveGlobalHymn(target.hymn, "personal");
            else if (target.origin === "team") void copyToPersonal(target.song.id);
          }}
          onDelete={() => {
            const target = contextMenu.row;
            setContextMenu(null);
            if (deletableSelectedIds.length > 1) {
              void handleConfirmDeleteSelected();
            } else {
              void handleConfirmRowDelete(target);
            }
          }}
        />
      )}
      <DragGhost drag={songDrag.drag} />
    </div>
  );
}

function matchForRow(row: ListRow, query: string): SongMatch | null {
  if (!query) return null;
  const { title, author } = row;
  if (row.origin === "global") {
    return findSongMatch(
      { title, author, sections: row.hymn.sections, extra: hymnSearchExtras(row.hymn) },
      query,
    );
  }
  const sections = (row.song.match_sections ?? []).map((s) => ({
    label: s.label,
    lines: s.lyrics.split("\n"),
  }));
  const extra = row.song.tags.map((text) => ({ label: "Collection", text }));
  return findSongMatch({ title, author, sections, extra }, query);
}

function Highlighted({ text, ranges }: { text: string; ranges: Range[] | undefined }) {
  if (!ranges?.length) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    parts.push(text.slice(at, start));
    parts.push(
      <mark key={start} className="rounded-sm bg-primary/20 text-inherit font-semibold">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

const Row = memo(function Row({
  row,
  query,
  selected,
  canDelete,
  confirmingDelete,
  onSelect,
  onOpen,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
  onPointerDown,
  onContextMenu,
  shouldSuppressClick,
}: {
  row: ListRow;
  query: string;
  selected: boolean;
  canDelete: boolean;
  confirmingDelete: boolean;
  onSelect: (row: ListRow, modifiers?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => void;
  onOpen: (row: ListRow) => void;
  onRequestDelete: (row: ListRow) => void;
  onConfirmDelete: (row: ListRow) => void;
  onCancelDelete: () => void;
  onPointerDown: (e: React.PointerEvent, row: ListRow) => void;
  onContextMenu: (e: React.MouseEvent, row: ListRow) => void;
  shouldSuppressClick: () => boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const match = useMemo(() => matchForRow(row, query), [row, query]);
  const snippet = match?.snippet;

  return (
    <div
      ref={ref}
      role="row"
      aria-selected={selected}
      onPointerDown={(e) => onPointerDown(e, row)}
      onContextMenu={(e) => onContextMenu(e, row)}
      onClick={(e) => {
        if (e.detail > 1 || shouldSuppressClick()) return;
        onSelect(row, { shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey });
      }}
      onDoubleClick={() => onOpen(row)}
      style={{ contentVisibility: "auto", containIntrinsicSize: snippet ? "auto 54px" : "auto 34px" }}
      title="Click to preview · Double-click to send live · Drag to schedule · Shift/⌘-click to multi-select"
      className={`${GRID} group relative cursor-default select-none ${
        selected ? "row-selected" : "hover:bg-surface-container-low"
      }`}
    >
      <span className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] font-body-ui text-on-surface truncate flex items-center gap-1.5">
        {row.favourite && (
          <span
            className="material-symbols-outlined text-[14px] text-primary shrink-0"
            style={{ fontVariationSettings: "'FILL' 1" }}
          >
            star
          </span>
        )}
        <span className="truncate">
          <Highlighted text={row.title} ranges={match?.title} />
        </span>
        {row.origin === "global" && (
          <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-surface-variant text-on-surface-variant">
            {row.copied ? "Global · Saved" : "Global"}
          </span>
        )}
        {row.origin === "team" && (
          <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-primary/15 text-primary font-medium">
            Team
          </span>
        )}
      </span>
      <span className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] font-body-ui text-on-surface-variant truncate">
        <Highlighted text={row.author} ranges={match?.author} />
      </span>
      <span className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] font-body-ui text-on-surface-variant truncate pr-10">
        {row.copyright}
      </span>
      {snippet && (
        <span className="col-span-full flex min-w-0 items-baseline gap-1.5 -mt-1 px-[var(--c-table-px,12px)] pb-[var(--c-table-py,8px)] pr-10 text-[12px] font-body-ui text-on-surface-variant">
          <span className="shrink-0 text-[11px] font-medium text-primary">{snippet.label}</span>
          <span className="truncate">
            <Highlighted text={snippet.text} ranges={snippet.ranges} />
          </span>
        </span>
      )}
      {canDelete && (
        <span
          data-no-drag="true"
          className={`absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 rounded-md bg-surface/95 shadow-sm transition-opacity ${
            confirmingDelete ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
          }`}
        >
          {confirmingDelete ? (
            <>
              <button
                type="button"
                onClick={() => onConfirmDelete(row)}
                className="rounded px-2 py-0.5 text-[11px] font-medium bg-error text-on-error"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={onCancelDelete}
                className="rounded px-1.5 py-0.5 text-[11px] ghost text-on-surface-variant"
              >
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onRequestDelete(row)}
              title={`Delete "${row.title}"`}
              aria-label={`Delete ${row.title}`}
              className="ghost p-1 rounded text-on-surface-variant hover:text-error"
            >
              <span className="material-symbols-outlined text-[15px]">delete</span>
            </button>
          )}
        </span>
      )}
    </div>
  );
});

function Footer({
  count,
  selected,
  deletableCount,
  confirmBulkDelete,
  onSetConfirmBulkDelete,
  canShareToTeam,
  teamName,
  defaultCollection,
  onNew,
  onHymnary,
  onImport,
  onRefreshGlobal,
  onEdit,
  onSchedule,
  onPlan,
  onFavourite,
  onShareToTeam,
  onCopyToPersonal,
  onDelete,
}: {
  count: number;
  selected: ListRow | null;
  deletableCount: number;
  confirmBulkDelete: boolean;
  onSetConfirmBulkDelete: (v: boolean) => void;
  canShareToTeam: boolean;
  teamName: string;
  defaultCollection: string;
  onNew: () => void;
  onHymnary: () => void;
  onImport: () => void;
  onRefreshGlobal: () => void;
  onEdit: () => void;
  onSchedule: () => void;
  onPlan: () => void;
  onFavourite: () => void;
  onShareToTeam: () => void;
  onCopyToPersonal: () => void;
  onDelete: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) {
        setMenu(false);
        setConfirm(false);
      }
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);

  const isLocalOrTeam = selected !== null && selected.origin !== "global";

  return (
    <div className="h-[var(--c-footer-h,44px)] px-[var(--c-footer-px,12px)] shrink-0 flex items-center gap-1 border-t border-outline-variant bg-surface-container-lowest/40">
      <button
        onClick={onNew}
        title={`New song (saves to "${defaultCollection}")`}
        aria-label="New song"
        className="ghost p-1.5 rounded-md text-on-surface"
      >
        <span className="material-symbols-outlined text-[20px]">add</span>
      </button>
      <button
        onClick={onEdit}
        disabled={!selected}
        title={selected?.origin === "global" ? "Copy & edit song" : "Edit song"}
        aria-label="Edit song"
        className="ghost p-1.5 rounded-md text-on-surface disabled:opacity-30 disabled:pointer-events-none"
      >
        <span className="material-symbols-outlined text-[20px]">edit</span>
      </button>
      <button
        onClick={onSchedule}
        disabled={!selected}
        title="Add to schedule"
        aria-label="Add to schedule"
        className="ghost p-1.5 rounded-md text-on-surface disabled:opacity-30 disabled:pointer-events-none"
      >
        <span className="material-symbols-outlined text-[20px]">playlist_add</span>
      </button>
      <button
        onClick={onPlan}
        disabled={!selected}
        title="Add to the service plan"
        aria-label="Add to the service plan"
        className="ghost p-1.5 rounded-md text-on-surface disabled:opacity-30 disabled:pointer-events-none"
      >
        <span className="material-symbols-outlined text-[20px]">playlist_add_check</span>
      </button>
      {confirmBulkDelete && deletableCount > 0 ? (
        <span className="flex items-center gap-1 px-1">
          <button
            type="button"
            onClick={onDelete}
            className="rounded-md bg-error px-2 py-1 font-body-ui text-[12px] font-medium text-on-error"
          >
            {deletableCount === 1 ? "Delete song" : `Delete ${deletableCount} songs`}
          </button>
          <button
            type="button"
            onClick={() => onSetConfirmBulkDelete(false)}
            className="ghost rounded-md px-2 py-1 font-body-ui text-[12px] text-on-surface"
          >
            Keep
          </button>
        </span>
      ) : (
        <button
          type="button"
          onClick={() => onSetConfirmBulkDelete(true)}
          disabled={deletableCount === 0}
          title={
            deletableCount === 0
              ? selected?.origin === "global"
                ? "Global hymns cannot be deleted"
                : "Select a song to delete"
              : deletableCount === 1
                ? "Delete selected song"
                : `Delete ${deletableCount} selected songs`
          }
          aria-label={deletableCount > 1 ? `Delete ${deletableCount} selected songs` : "Delete selected song"}
          className="ghost p-1.5 rounded-md text-on-surface hover:text-error disabled:opacity-30 disabled:pointer-events-none flex items-center gap-1"
        >
          <span className="material-symbols-outlined text-[20px]">delete</span>
          {deletableCount > 1 && (
            <span className="font-metadata-mono text-[11px] font-semibold">{deletableCount}</span>
          )}
        </button>
      )}
      <div ref={wrap} className="relative">
        <button
          onClick={() => {
            setMenu((m) => !m);
            setConfirm(false);
          }}
          title="More"
          aria-label="More actions"
          aria-expanded={menu}
          className="ghost p-1.5 rounded-md text-secondary flex items-center"
        >
          <span className="material-symbols-outlined text-[20px]">settings</span>
          <span className="material-symbols-outlined text-[16px]">expand_more</span>
        </button>
        {menu && (
          <div
            role="menu"
            className="absolute bottom-full left-0 mb-1 w-60 glass glass-strong rounded-xl py-1 z-10"
          >
            <MenuItem
              icon="upload_file"
              onClick={() => {
                setMenu(false);
                onImport();
              }}
            >
              Import songs…
            </MenuItem>
            <MenuItem
              icon="sync"
              onClick={() => {
                setMenu(false);
                onRefreshGlobal();
              }}
            >
              Refresh Global Hymns
            </MenuItem>
            <MenuItem
              icon="open_in_new"
              onClick={() => {
                setMenu(false);
                onHymnary();
              }}
            >
              Find lyrics on Hymnary…
            </MenuItem>
            <MenuItem
              icon="edit"
              disabled={!selected}
              onClick={() => {
                setMenu(false);
                onEdit();
              }}
            >
              {selected?.origin === "global" ? "Copy & edit selected" : "Edit selected"}
            </MenuItem>
            {canShareToTeam && (
              <MenuItem
                icon="groups"
                onClick={() => {
                  setMenu(false);
                  onShareToTeam();
                }}
              >
                Share to {teamName}
              </MenuItem>
            )}
            {(selected?.origin === "team" || selected?.origin === "global") && (
              <MenuItem
                icon="library_add"
                onClick={() => {
                  setMenu(false);
                  onCopyToPersonal();
                }}
              >
                Save copy to My Songs
              </MenuItem>
            )}
            <MenuItem
              icon="star"
              disabled={!isLocalOrTeam}
              onClick={() => {
                setMenu(false);
                onFavourite();
              }}
            >
              {isLocalOrTeam && selected.favourite
                ? "Remove favourite"
                : "Add to favourites"}
            </MenuItem>
            {confirm ? (
              <MenuItem
                icon="delete"
                danger
                disabled={deletableCount === 0}
                onClick={() => {
                  setMenu(false);
                  setConfirm(false);
                  onDelete();
                }}
              >
                {deletableCount > 1
                  ? `Click to confirm delete (${deletableCount})`
                  : "Click to confirm delete"}
              </MenuItem>
            ) : (
              <MenuItem
                icon="delete"
                disabled={deletableCount === 0}
                onClick={() => setConfirm(true)}
              >
                {deletableCount > 1 ? `Delete ${deletableCount} selected` : "Delete selected"}
              </MenuItem>
            )}
          </div>
        )}
      </div>
      <span className="flex-1 text-center font-body-ui text-[13px] text-on-surface-variant">
        {count} {count === 1 ? "song" : "songs"}
      </span>
    </div>
  );
}

function CollectionDeleteDialog({
  name,
  isDefault,
  total,
  deletable,
  readonlyTeam,
  multiCollection,
  loading,
  busy,
  onClose,
  onClear,
  onDeleteCollection,
}: {
  name: string;
  isDefault: boolean;
  total: number;
  deletable: number;
  readonlyTeam: number;
  multiCollection: number;
  loading: boolean;
  busy: boolean;
  onClose: () => void;
  onClear: () => void;
  onDeleteCollection: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Manage collection ${name}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="glass glass-strong w-full max-w-md rounded-2xl border border-outline-variant p-5 shadow-2xl space-y-4">
        <div className="flex items-start gap-3">
          <span className="material-symbols-outlined text-[22px] text-error shrink-0 mt-0.5">
            delete_sweep
          </span>
          <div className="min-w-0">
            <h2 className="font-body-ui text-[15px] font-bold text-on-surface">
              {isDefault ? `Clear "${name}"?` : `Clear or delete "${name}"?`}
            </h2>
            {loading ? (
              <p className="mt-1 font-body-ui text-[12.5px] text-on-surface-variant">
                Counting songs in this collection…
              </p>
            ) : total === 0 ? (
              <p className="mt-1 font-body-ui text-[12.5px] text-on-surface-variant leading-relaxed">
                This collection has no songs.
                {!isDefault && " You can delete the empty collection from your sidebar."}
              </p>
            ) : (
              <div className="mt-1 space-y-1.5 font-body-ui text-[12.5px] text-on-surface-variant leading-relaxed">
                <p>
                  This will permanently delete{" "}
                  <strong className="text-on-surface">
                    {deletable} {deletable === 1 ? "song" : "songs"}
                  </strong>{" "}
                  in <strong className="text-on-surface">{name}</strong>. Global hymns are never deleted.
                </p>
                {multiCollection > 0 && (
                  <p>
                    {multiCollection} {multiCollection === 1 ? "song is" : "songs are"} also in other collections and will be deleted everywhere.
                  </p>
                )}
                {readonlyTeam > 0 && (
                  <p className="text-error">
                    {readonlyTeam} read-only team {readonlyTeam === 1 ? "song" : "songs"} will be skipped.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="ctl rounded-lg px-3 py-1.5 font-body-ui text-[12.5px] text-on-surface disabled:opacity-40"
          >
            Cancel
          </button>
          {deletable > 0 && (
            <button
              type="button"
              disabled={loading || busy}
              onClick={onClear}
              className="rounded-lg bg-error px-3 py-1.5 font-body-ui text-[12.5px] font-medium text-on-error disabled:opacity-40"
            >
              {busy ? "Deleting…" : `Clear ${deletable} ${deletable === 1 ? "song" : "songs"}`}
            </button>
          )}
          {!isDefault && (
            <button
              type="button"
              disabled={loading || busy}
              onClick={onDeleteCollection}
              className="rounded-lg border border-error/50 bg-error/10 px-3 py-1.5 font-body-ui text-[12.5px] font-medium text-error hover:bg-error hover:text-on-error transition-colors disabled:opacity-40"
            >
              {deletable > 0 ? "Clear & delete collection" : "Delete collection"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SongContextMenu({
  row,
  x,
  y,
  deletableCount,
  canDeleteRow,
  canShareToTeam,
  teamName,
  onClose,
  onPreview,
  onGoLive,
  onSchedule,
  onPlan,
  onEdit,
  onFavourite,
  onShareToTeam,
  onCopyToPersonal,
  onDelete,
}: {
  row: ListRow;
  x: number;
  y: number;
  deletableCount: number;
  canDeleteRow: boolean;
  canShareToTeam: boolean;
  teamName: string;
  onClose: () => void;
  onPreview: () => void;
  onGoLive: () => void;
  onSchedule: () => void;
  onPlan: () => void;
  onEdit: () => void;
  onFavourite: () => void;
  onShareToTeam: () => void;
  onCopyToPersonal: () => void;
  onDelete: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Clamp inside viewport so the menu never clips past the right or bottom edge.
  const estW = 228;
  const estH = 340;
  const left = Math.max(8, Math.min(x, window.innerWidth - estW - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - estH - 8));

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onClose, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [onClose]);

  const isLocalOrTeam = row.origin !== "global";
  const deleteEnabled = deletableCount > 1 || canDeleteRow;
  const deleteLabel =
    deletableCount > 1 ? `Delete ${deletableCount} selected songs` : "Delete song";

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Actions for ${row.title}`}
      style={{ left, top, width: estW }}
      className="motion-pop fixed z-[85] glass glass-strong rounded-xl border border-outline-variant/80 shadow-2xl py-1"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="px-3 py-1.5 border-b border-outline-variant/50 mb-1">
        <p className="font-body-ui text-[12px] font-semibold text-on-surface truncate">
          {deletableCount > 1 ? `${deletableCount} songs selected` : row.title}
        </p>
        {deletableCount <= 1 && row.origin === "global" && (
          <p className="font-body-ui text-[11px] text-on-surface-variant">Global hymn</p>
        )}
      </div>

      <MenuItem icon="visibility" onClick={onPreview}>Preview</MenuItem>
      <MenuItem icon="play_arrow" onClick={onGoLive}>Send live</MenuItem>
      <MenuItem icon="playlist_add" onClick={onSchedule}>Add to schedule</MenuItem>
      <MenuItem icon="playlist_add_check" onClick={onPlan}>Add to service plan</MenuItem>

      <div className="my-1 border-t border-outline-variant/50" />

      <MenuItem icon="edit" onClick={onEdit}>
        {row.origin === "global" ? "Copy & edit song" : "Edit song"}
      </MenuItem>
      {isLocalOrTeam && (
        <MenuItem icon="star" onClick={onFavourite}>
          {row.favourite ? "Remove favourite" : "Add to favourites"}
        </MenuItem>
      )}
      {canShareToTeam && (
        <MenuItem icon="groups" onClick={onShareToTeam}>
          Share to {teamName}
        </MenuItem>
      )}
      {(row.origin === "team" || row.origin === "global") && (
        <MenuItem icon="library_add" onClick={onCopyToPersonal}>
          Save copy to My Songs
        </MenuItem>
      )}

      <div className="my-1 border-t border-outline-variant/50" />

      {confirmDelete && deleteEnabled ? (
        <MenuItem icon="delete" danger onClick={onDelete}>
          {deletableCount > 1
            ? `Click to confirm (${deletableCount})`
            : "Click to confirm delete"}
        </MenuItem>
      ) : (
        <MenuItem
          icon="delete"
          danger={deleteEnabled}
          disabled={!deleteEnabled}
          onClick={() => setConfirmDelete(true)}
        >
          {deleteEnabled ? deleteLabel : row.origin === "global" ? "Global hymns can't be deleted" : "Delete song"}
        </MenuItem>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  children,
  onClick,
  disabled,
  danger,
}: {
  icon: string;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className={`w-full flex items-center gap-2 px-3 py-1.5 text-left font-body-ui text-[13px] hover:bg-surface-container-low disabled:opacity-40 disabled:pointer-events-none ${
        danger ? "text-error" : "text-on-surface"
      }`}
    >
      <span className="material-symbols-outlined text-[16px]">{icon}</span>
      {children}
    </button>
  );
}

function SourceHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="px-3 pt-3 pb-1 font-body-ui font-medium text-[12px] text-on-surface-variant">
      {children}
    </h3>
  );
}

function SourceRow({
  icon,
  children,
  active,
  disabled,
  title,
  count,
  onClick,
}: {
  icon: string;
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  count?: number;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-current={active ? "true" : undefined}
      className={`w-full flex items-center gap-2 px-4 py-2 text-left font-body-ui text-[13px] disabled:opacity-40 disabled:cursor-not-allowed ${
        active
          ? "row-selected text-primary font-semibold"
          : "text-on-surface hover:bg-surface-container-low"
      }`}
    >
      <span className="material-symbols-outlined text-[18px]">{icon}</span>
      <span className="flex-1 truncate">{children}</span>
      {count !== undefined && (
        <span className="font-metadata-mono text-[12px] text-on-surface-variant">
          {count}
        </span>
      )}
    </button>
  );
}
