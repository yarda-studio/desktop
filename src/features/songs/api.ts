import { invoke } from "@tauri-apps/api/core";
import type { CleanRecordKey, DirtySyncRecord, RemoteSyncRecord } from "../../lib/tauri";

export interface SongSection {
  key: string;
  label: string;
  lyrics: string;
}

export interface Song {
  id: number | null;
  title: string;
  author: string;
  copyright: string;
  ccli_number: string;
  key: string;
  tempo: string;
  tags: string[];
  notes: string;
  /** Section keys in playing order; empty means sections in stored order. */
  arrangement: string[];
  favourite: boolean;
  sections: SongSection[];
  updated_at: number;
  sync_uuid?: string | null;
  org_id?: string | null;
  remote_id?: string | null;
  remote_version?: number;
  source_hymn_id?: string | null;
  source_hymn_hash?: string | null;
}

export interface SongSummary {
  id: number;
  title: string;
  author: string;
  copyright: string;
  ccli_number: string;
  tags: string[];
  favourite: boolean;
  updated_at: number;
  org_id?: string | null;
  remote_id?: string | null;
  remote_version?: number;
  source_hymn_id?: string | null;
  source_hymn_hash?: string | null;
  /** How well it matched the search: 1 exact phrase, 2 repeated phrase, 3 all words, 4 typos; 0 when not searching. */
  match_rank?: number;
  /** Lyrics of a search result, to show the line that matched; empty when not searching. */
  match_sections?: SongSection[];
}

export interface RemoteTeamSongInput {
  remote_id: string;
  title: string;
  version: number;
  data: Record<string, unknown>;
  updated_at: number;
}

export interface ImportSummary {
  imported: SongSummary[];
  skipped: string[];
}

/** A song read from a file, with the file it came from. */
export interface ImportCandidateDto {
  source: string;
  song: Song;
}

export interface PathImport {
  candidates: ImportCandidateDto[];
  errors: string[];
}

export const songsApi = {
  /** Read songs from files and folders on disk (OpenSong, ProPresenter, EasyWorship, text, OpenLyrics). */
  parseImportPaths: (paths: string[]) => invoke<PathImport>("parse_song_import_paths", { paths }),
  list: (query?: string, orgId?: string | null) =>
    invoke<SongSummary[]>("list_songs", { query: query?.trim() || null, orgId: orgId || null }),
  get: (id: number) => invoke<Song>("get_song", { id }),
  save: (song: Song) => invoke<Song>("save_song", { song }),
  remove: (id: number) => invoke<void>("delete_song", { id }),
  parseImport: (fileName: string, content: string) =>
    invoke<Song[]>("parse_song_import", { fileName, content }),
  parsePptxBytes: (fileName: string, bytes: number[]) =>
    invoke<Song[]>("parse_pptx_song_bytes", { fileName, bytes }),
  importSongs: (songs: Song[]) => invoke<ImportSummary>("import_songs", { songs }),
  schedule: () => invoke<SongSummary[]>("get_song_schedule"),
  setSchedule: (ids: number[]) => invoke<void>("set_song_schedule", { ids }),
  syncGetCursor: () => invoke<number>("songs_sync_get_cursor"),
  syncPending: (limit: number) => invoke<DirtySyncRecord[]>("songs_sync_pending", { limit }),
  syncMarkClean: (items: CleanRecordKey[]) => invoke<void>("songs_sync_mark_clean", { items }),
  syncApplyRemote: (records: RemoteSyncRecord[]) =>
    invoke<boolean>("songs_sync_apply_remote", { records }),
  replaceOrgSongs: (orgId: string, items: RemoteTeamSongInput[]) =>
    invoke<boolean>("replace_org_songs", { orgId, items }),
};

export function emptySong(tags: string[] = ["default"]): Song {
  return {
    id: null, title: "", author: "", copyright: "", ccli_number: "", key: "", tempo: "",
    tags, notes: "", arrangement: [], favourite: false, sections: [], updated_at: 0,
    sync_uuid: null, org_id: null, remote_id: null, remote_version: 0,
    source_hymn_id: null, source_hymn_hash: null,
  };
}
