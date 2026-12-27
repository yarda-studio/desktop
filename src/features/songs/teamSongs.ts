import { useEntitlementStore } from "../entitlements/entitlementStore";
import { useOrgStore } from "../orgs/orgStore";
import { type OrgResource } from "../sharedLibrary/api";
import { useSharedLibraryStore } from "../sharedLibrary/sharedLibraryStore";
import { songsApi, type RemoteTeamSongInput, type Song } from "./api";
import { DEFAULT_COLLECTION, readDefaultCollection } from "./prefs";

export function activeTeamCapabilities(): {
  orgId: string | null;
  orgName: string | null;
  canRead: boolean;
  canWrite: boolean;
  autoShareSongs: boolean;
} {
  const orgId = useOrgStore.getState().currentOrgId;
  if (!orgId) {
    return { orgId: null, orgName: null, canRead: false, canWrite: false, autoShareSongs: false };
  }

  const ent = useEntitlementStore.getState();
  const orgSummary = ent.orgs.find((o) => o.id === orgId);
  const activeOrg = useOrgStore.getState().activeOrg;
  const orgName = activeOrg?.id === orgId ? activeOrg.name : orgSummary?.name ?? null;
  const role = orgSummary?.role;
  const status = activeOrg?.id === orgId ? activeOrg.status : orgSummary?.status;
  const canRead = Boolean(orgSummary);
  const canWrite =
    ent.has("shared_library") &&
    (status === "active" || status === "grace") &&
    (role === "owner" || role === "admin" || role === "member");
  const autoShareSongs =
    canWrite &&
    Boolean(
      activeOrg?.id === orgId
        ? activeOrg.auto_share_songs
        : orgSummary?.auto_share_songs,
    );

  return { orgId, orgName, canRead, canWrite, autoShareSongs };
}

export function songToTeamPayload(song: Song): Record<string, unknown> {
  const tags = song.tags.map((t) => t.trim()).filter(Boolean);
  return {
    author: song.author,
    copyright: song.copyright,
    ccli_number: song.ccli_number,
    key: song.key,
    tempo: song.tempo,
    tags: tags.length > 0 ? tags : [readDefaultCollection() || DEFAULT_COLLECTION],
    notes: song.notes,
    arrangement: song.arrangement,
    favourite: song.favourite,
    sections: song.sections,
    source_hymn_id: song.source_hymn_id ?? null,
    source_hymn_hash: song.source_hymn_hash ?? null,
  };
}

export function teamResourcesToInputs(
  orgId: string,
  resources: Record<string, OrgResource>,
): RemoteTeamSongInput[] {
  const list: RemoteTeamSongInput[] = [];
  for (const r of Object.values(resources)) {
    if (r.org_id !== orgId || r.kind !== "song" || r.deleted) continue;
    const ms = Date.parse(r.updated_at);
    list.push({
      remote_id: r.id,
      title: r.title,
      version: r.version,
      data: r.data ?? {},
      updated_at: Number.isFinite(ms) ? ms : 0,
    });
  }
  return list;
}

/**
 * Mirror team songs from `sharedLibraryStore` (`org_resources` where `kind = "song"`)
 * into local `songs.db` so search, schedules, plans, and offline presentation work seamlessly.
 */
export async function syncOrgSongsToLocalCache(
  orgId: string,
  resources: Record<string, OrgResource>,
): Promise<boolean> {
  const items = teamResourcesToInputs(orgId, resources);
  return songsApi.replaceOrgSongs(orgId, items);
}

/** Save a song to the org's `org_resources` table and update local cache + store. */
export async function saveSongToTeam(orgId: string, song: Song): Promise<{
  remoteId: string;
  version: number;
}> {
  const title = song.title.trim();
  if (!title) throw new Error("Give the song a title first");
  const data = songToTeamPayload(song);
  const expectedVersion = song.remote_id ? song.remote_version || 1 : 0;

  await useSharedLibraryStore
    .getState()
    .saveResource(orgId, song.remote_id ?? null, "song", title, data, expectedVersion);

  const conflict = useSharedLibraryStore.getState().conflict;
  if (conflict) {
    useSharedLibraryStore.getState().clearConflict();
    throw new Error(
      "This team song was modified by a teammate. Reload and try again.",
    );
  }

  const all = useSharedLibraryStore.getState().resources;
  // Find the saved resource (by existing remote_id or latest matching title)
  const matched = song.remote_id
    ? all[song.remote_id]
    : Object.values(all)
        .filter((r) => r.org_id === orgId && r.kind === "song" && r.title === title)
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];

  await syncOrgSongsToLocalCache(orgId, all);

  return {
    remoteId: matched?.id ?? song.remote_id ?? "",
    version: matched?.version ?? (expectedVersion + 1 || 1),
  };
}

/** Delete a song from the org's `org_resources` table and update local cache. */
export async function deleteSongFromTeam(orgId: string, remoteId: string): Promise<void> {
  await useSharedLibraryStore.getState().deleteResource(orgId, remoteId);
  await syncOrgSongsToLocalCache(orgId, useSharedLibraryStore.getState().resources);
}

/** Delete multiple songs from the org's `org_resources` table and refresh local cache once. */
export async function deleteSongsFromTeam(orgId: string, remoteIds: string[]): Promise<void> {
  const store = useSharedLibraryStore.getState();
  for (const remoteId of remoteIds) {
    await store.deleteResource(orgId, remoteId);
  }
  await syncOrgSongsToLocalCache(orgId, useSharedLibraryStore.getState().resources);
}

/**
 * Keep the active organization's shared songs mirrored into local `songs.db`
 * in real time so teammates see new/edited songs immediately.
 */
export async function refreshTeamSongsCache(orgId: string): Promise<boolean> {
  const resources = useSharedLibraryStore.getState().resources;
  return syncOrgSongsToLocalCache(orgId, resources);
}
