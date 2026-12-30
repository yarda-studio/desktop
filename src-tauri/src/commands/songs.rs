use crate::songs::{
    foreign, hymn_cache, import, ImportSummary, RemoteTeamSong, Song, SongStore, SongSummary,
};
use crate::types::{AppError, CleanRecordKey, DirtySyncRecord, RemoteSyncRecord};
use tauri::{AppHandle, Manager, State};

type Result<T> = std::result::Result<T, AppError>;

#[tauri::command]
pub fn list_songs(
    query: Option<String>,
    org_id: Option<String>,
    store: State<SongStore>,
) -> Result<Vec<SongSummary>> {
    store
        .db()?
        .list_with_org(query.as_deref(), org_id.as_deref())
}

#[tauri::command]
pub fn get_song(id: i64, store: State<SongStore>) -> Result<Song> {
    store.db()?.get(id)
}

#[tauri::command]
pub fn save_song(song: Song, store: State<SongStore>) -> Result<Song> {
    store.db()?.save(&song)
}

#[tauri::command]
pub fn delete_song(id: i64, store: State<SongStore>) -> Result<()> {
    store.db()?.delete(id)
}

/// Parse a file's text into songs without saving, so the UI can preview it.
#[tauri::command]
pub fn parse_song_import(file_name: String, content: String) -> Result<Vec<Song>> {
    import::parse_song_file(&file_name, &content)
}

/// Parse a PowerPoint (`.pptx`) file's bytes into a song without saving.
#[tauri::command]
pub fn parse_pptx_song_bytes(file_name: String, bytes: Vec<u8>) -> Result<Vec<Song>> {
    let stem = std::path::Path::new(&file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&file_name);
    foreign::pptx::parse_pptx_bytes(stem, &bytes)
}

/// Read songs from files and folders picked in the Import dialog (OpenSong,
/// ProPresenter, EasyWorship, OpenLyrics, text) without saving them. Heavy
/// databases are read here rather than sent through the webview.
#[tauri::command]
pub async fn parse_song_import_paths(paths: Vec<String>) -> Result<foreign::PathImport> {
    tauri::async_runtime::spawn_blocking(move || foreign::parse_paths(&paths))
        .await
        .map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
pub fn import_songs(songs: Vec<Song>, store: State<SongStore>) -> Result<ImportSummary> {
    store.db()?.import(&songs)
}

#[tauri::command]
pub fn get_song_schedule(store: State<SongStore>) -> Result<Vec<SongSummary>> {
    store.db()?.schedule()
}

#[tauri::command]
pub fn set_song_schedule(ids: Vec<i64>, store: State<SongStore>) -> Result<()> {
    store.db()?.set_schedule(&ids)
}

#[tauri::command]
pub fn songs_sync_get_cursor(store: State<SongStore>) -> Result<i64> {
    store.db()?.sync_get_cursor()
}

#[tauri::command]
pub fn songs_sync_pending(limit: usize, store: State<SongStore>) -> Result<Vec<DirtySyncRecord>> {
    store.db()?.sync_pending(limit)
}

#[tauri::command]
pub fn songs_sync_mark_clean(items: Vec<CleanRecordKey>, store: State<SongStore>) -> Result<()> {
    store.db()?.sync_mark_clean(&items)
}

#[tauri::command]
pub fn songs_sync_apply_remote(
    records: Vec<RemoteSyncRecord>,
    store: State<SongStore>,
) -> Result<bool> {
    store.db()?.sync_apply_remote(&records)
}

#[tauri::command]
pub fn replace_org_songs(
    org_id: String,
    items: Vec<RemoteTeamSong>,
    store: State<SongStore>,
) -> Result<bool> {
    store.db()?.replace_org_songs(&org_id, &items)
}

fn hymn_cache_path(app: &AppHandle) -> Result<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .map(|d| hymn_cache::cache_path(&d))
        .map_err(|e| AppError::Other(e.to_string()))
}

/// The saved global hymn catalog (JSON), or None before the first download.
#[tauri::command]
pub async fn read_hymn_cache(app: AppHandle) -> Result<Option<String>> {
    let path = hymn_cache_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || hymn_cache::read(&path))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn write_hymn_cache(app: AppHandle, json: String) -> Result<()> {
    let path = hymn_cache_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || hymn_cache::write(&path, &json))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}
