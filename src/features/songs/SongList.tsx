import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useOrgStore } from "../orgs/orgStore";
import { addSongToPlan } from "../plan/addToPlan";
import type { SongSummary } from "./api";
import {
  formatGlobalAuthors,
  scoreTitleForQuery,
  searchGlobalHymns,
  useGlobalHymnsStore,
  type GlobalHymn,
} from "./globalHymns";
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
  // null = server order (relevance while searching, title otherwise)
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    setShowAllMatches(false);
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
    () => searchGlobalHymns(globalHymns, deferredQuery),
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
          .filter((h) => source.kind !== "all" || !copiedHymnIds.has(h.id))
          .map((h) => ({
            rowKey: `global:${h.id}`,
            origin: "global",
            title: h.title,
            author: formatGlobalAuthors(h.authors),
            copyright: h.copyright || "Public domain",
            favourite: false,
            hymn: h,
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
        for (let idx = 0; idx < combined.length; idx++) {
          const r = combined[idx];
          order.set(r.rowKey, idx);
          titleScores.set(r.rowKey, scoreTitleForQuery(r.title, deferredQuery));
        }
        combined.sort((a, b) => {
          const sa = titleScores.get(a.rowKey) ?? 0;
          const sb = titleScores.get(b.rowKey) ?? 0;
          if (sb !== sa) return sb - sa;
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

  const handleSelectRow = useCallback(
    (row: ListRow) => {
      if (row.origin === "global") {
        selectRow(null, row.rowKey);
        useSongsLive.getState().previewGlobal(row.hymn);
      } else {
        selectRow(row.song.id, row.rowKey);
      }
    },
    [selectRow],
  );

  const handleOpenRow = useCallback((row: ListRow) => {
    if (row.origin === "global") {
      void useSongsLive.getState().addGlobalToSchedule(row.hymn);
    } else {
      void useSongsLive.getState().addToSchedule(row.song.id);
    }
  }, []);

  function onKeyDown(e: React.KeyboardEvent) {
    if (rows.length === 0) return;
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

          <label className="field flex items-center gap-2 mx-[var(--c-search-mx,12px)] mt-[var(--c-search-mt,10px)] mb-[var(--c-search-mb,8px)] h-[var(--c-search-h,34px)] rounded-md px-2.5 shrink-0">
            <span className="material-symbols-outlined text-[17px] text-secondary">search</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search titles, authors and lyrics"
              className="flex-1 min-w-0 bg-transparent outline-none text-[12.5px] font-body-ui text-on-surface"
            />
          </label>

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
                selected={r.rowKey === selectedKey}
                onSelect={handleSelectRow}
                onOpen={handleOpenRow}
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
        onPlan={() => {
          if (!selected) return;
          if (selected.origin === "global") {
            void saveGlobalHymn(selected.hymn).then((saved) => {
              if (saved.id !== null) {
                void addSongToPlan({
                  id: saved.id,
                  title: saved.title,
                  author: saved.author,
                });
              }
            });
          } else {
            void addSongToPlan(selected.song);
          }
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
        onDelete={() => {
          if (selected && selected.origin !== "global") {
            void remove(selected.song.id);
          }
        }}
      />
    </div>
  );
}

const Row = memo(function Row({
  row,
  selected,
  onSelect,
  onOpen,
}: {
  row: ListRow;
  selected: boolean;
  onSelect: (row: ListRow) => void;
  onOpen: (row: ListRow) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  return (
    <div
      ref={ref}
      role="row"
      aria-selected={selected}
      onClick={() => onSelect(row)}
      onDoubleClick={() => onOpen(row)}
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 34px" }}
      title={
        row.origin === "global"
          ? "Click to preview · Double-click to copy & add to schedule"
          : "Double-click to add to the schedule"
      }
      className={`${GRID} cursor-default select-none ${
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
        <span className="truncate">{row.title}</span>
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
        {row.author}
      </span>
      <span className="px-[var(--c-table-px,12px)] py-[var(--c-table-py,8px)] text-[length:var(--c-table-text,13px)] font-body-ui text-on-surface-variant truncate">
        {row.copyright}
      </span>
    </div>
  );
});

function Footer({
  count,
  selected,
  canShareToTeam,
  teamName,
  defaultCollection,
  onNew,
  onHymnary,
  onImport,
  onRefreshGlobal,
  onEdit,
  onPlan,
  onFavourite,
  onShareToTeam,
  onCopyToPersonal,
  onDelete,
}: {
  count: number;
  selected: ListRow | null;
  canShareToTeam: boolean;
  teamName: string;
  defaultCollection: string;
  onNew: () => void;
  onHymnary: () => void;
  onImport: () => void;
  onRefreshGlobal: () => void;
  onEdit: () => void;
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
        onClick={onPlan}
        disabled={!selected}
        title="Add to the service plan"
        aria-label="Add to the service plan"
        className="ghost p-1.5 rounded-md text-on-surface disabled:opacity-30 disabled:pointer-events-none"
      >
        <span className="material-symbols-outlined text-[20px]">playlist_add_check</span>
      </button>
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
                disabled={!isLocalOrTeam}
                onClick={() => {
                  setMenu(false);
                  setConfirm(false);
                  onDelete();
                }}
              >
                Click to confirm delete
              </MenuItem>
            ) : (
              <MenuItem
                icon="delete"
                disabled={!isLocalOrTeam}
                onClick={() => setConfirm(true)}
              >
                Delete selected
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
