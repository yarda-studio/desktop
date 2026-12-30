//! Local offline Whisper STT runner and model manager.
//!
//! Avoids C++/CMake compile-time build dependencies by invoking an installed or
//! user-configured `whisper-cli` (`whisper.cpp`) binary against an on-demand
//! downloaded GGML English model cached in `<app data>/stt/models/`.

use crate::commands::moonshine::{
    build_download_client, download_moonshine_model_sync, download_to_file_with_progress,
    emit_stt_download_progress, ensure_moonshine_runtime_installed, find_moonshine_library,
    is_moonshine_model, moonshine_model_cached_bytes, moonshine_model_spec,
    moonshine_platform_supported, moonshine_runtime_installed_version,
    moonshine_runtime_needs_update, prewarm_moonshine_inner, push_moonshine_audio_inner,
    start_moonshine_stream_inner, stop_moonshine_stream_inner, transcribe_pcm_with_moonshine,
    LocalSttDownloadProgress, MoonshineTranscriptChunk, MOONSHINE_MODELS,
};
use crate::commands::nemotron::{
    clear_nemotron_cache, download_nemotron_model_sync, ensure_nemotron_runtime_installed,
    find_installed_nemotron_model, find_nemotron_library, has_active_nemotron_stream,
    is_nemotron_model, nemotron_model_cached_bytes, nemotron_model_dir, nemotron_model_spec,
    nemotron_platform_supported, prewarm_nemotron_inner, push_nemotron_audio_inner,
    start_nemotron_stream_inner, stop_nemotron_stream_inner, transcribe_pcm_with_nemotron,
    NemotronModelSpec, NEMOTRON_MODELS,
};
use crate::db::Database;
use crate::types::AppError;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

const BINARY_PATH_META_KEY: &str = "local_stt_binary_path";
const SIDECAR_PATH_META_KEY: &str = "local_engine_sidecar_path";
const SELECTED_MODEL_META_KEY: &str = "local_stt_model_id";
const DEFAULT_WHISPER_MODEL_ID: &str = "tiny.en-q5_1";
const DEFAULT_MOONSHINE_MODEL_ID: &str = "moonshine-base-en";
const BASE_BIBLICAL_PROMPT: &str =
  "Scripture reading, sermon, King James Version: Thou shalt, saith the Lord, hast done virtuously, brethren, tabernacle, parable, prophecy, Genesis, Exodus, Psalms, Proverbs, Isaiah, Jeremiah, Ezekiel, Habakkuk, Malachi, Matthew, Mark, Luke, John, Acts, Romans, First Corinthians, Second Corinthians, Galatians, Ephesians, Philippians, Colossians, First Thessalonians, Timothy, Hebrews, James, Peter, Jude, Revelation.";

static NEXT_WAV_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize)]
pub struct LocalSttModelInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub filename: &'static str,
    pub approx_mb: u32,
    pub url: &'static str,
}

const MODELS: &[LocalSttModelInfo] = &[
    LocalSttModelInfo {
        id: "tiny.en-q5_1",
        label: "Tiny English (Fast · ~32 MB)",
        filename: "ggml-tiny.en-q5_1.bin",
        approx_mb: 32,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en-q5_1.bin",
    },
    LocalSttModelInfo {
        id: "base.en-q5_1",
        label: "Base English (Balanced · ~60 MB)",
        filename: "ggml-base.en-q5_1.bin",
        approx_mb: 60,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin",
    },
    LocalSttModelInfo {
        id: "small.en-q5_1",
        label: "Small English (~190 MB)",
        filename: "ggml-small.en-q5_1.bin",
        approx_mb: 190,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin",
    },
    LocalSttModelInfo {
        id: "large-v3-turbo-q5_0",
        label: "Large-v3 Turbo (Best Offline Accuracy · ~574 MB)",
        filename: "ggml-large-v3-turbo-q5_0.bin",
        approx_mb: 574,
        url:
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    },
];

struct SidecarHandle {
    child: Child,
    port: u16,
}

static SIDECAR_PROCESS: Lazy<Mutex<Option<SidecarHandle>>> = Lazy::new(|| Mutex::new(None));
static BINARY_SCAN_MISSES: Lazy<Mutex<HashSet<String>>> = Lazy::new(|| Mutex::new(HashSet::new()));

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSttStatus {
    pub ready: bool,
    pub moonshine_ready: bool,
    pub nemotron_ready: bool,
    pub moonshine_lib_path: Option<String>,
    pub moonshine_platform_supported: bool,
    pub moonshine_runtime_version: Option<String>,
    pub moonshine_runtime_update_available: bool,
    pub binary_path: Option<String>,
    pub model_id: String,
    pub model_path: Option<String>,
    pub model_bytes: u64,
    pub available_models: Vec<LocalSttModelSummary>,
    pub sidecar_path: Option<String>,
    pub sidecar_running: bool,
    pub sidecar_ws_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalSttModelSummary {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub streaming: bool,
    pub approx_mb: u32,
    pub downloaded: bool,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalTranscriptResult {
    pub text: String,
    pub elapsed_ms: u64,
}

fn model_spec(id: &str) -> std::result::Result<&'static LocalSttModelInfo, AppError> {
    MODELS
        .iter()
        .find(|m| m.id.eq_ignore_ascii_case(id.trim()))
        .ok_or_else(|| AppError::Other(format!("Unknown local Whisper model: {id}")))
}

fn validate_any_model_id(id: &str) -> std::result::Result<String, AppError> {
    if let Some(ms) = moonshine_model_spec(id) {
        return Ok(ms.id.to_string());
    }
    if let Some(ns) = nemotron_model_spec(id) {
        return Ok(ns.id.to_string());
    }
    Ok(model_spec(id)?.id.to_string())
}

fn stt_root_dir(app: &AppHandle) -> std::result::Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))?
        .join("stt");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn models_dir(app: &AppHandle) -> std::result::Result<PathBuf, AppError> {
    let dir = stt_root_dir(app)?.join("models");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn discover_and_persist_binary(
    app: &AppHandle,
    db: &Database,
    meta_key: &str,
    exe_names: &[&str],
    extra_dirs: &[PathBuf],
) -> Option<PathBuf> {
    if let Ok(Some(saved)) = db.get_meta(meta_key) {
        let p = PathBuf::from(saved.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if BINARY_SCAN_MISSES
        .lock()
        .map(|s| s.contains(meta_key))
        .unwrap_or(false)
    {
        return None;
    }

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(root) = stt_root_dir(app) {
        search_dirs.push(root.join("bin"));
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        search_dirs.push(res_dir.join("bin"));
        search_dirs.push(res_dir);
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            search_dirs.push(parent.to_path_buf());
            search_dirs.push(parent.join("bin"));
        }
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let h = PathBuf::from(home);
        search_dirs.push(h.join(".local").join("bin"));
        search_dirs.push(h.join("whisper.cpp").join("build").join("bin"));
    }
    search_dirs.extend(extra_dirs.iter().cloned());
    if let Some(paths) = std::env::var_os("PATH") {
        search_dirs.extend(std::env::split_paths(&paths));
    }

    for dir in search_dirs {
        for name in exe_names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                let _ = db.set_meta(meta_key, &candidate.to_string_lossy());
                return Some(candidate);
            }
        }
    }

    if let Ok(mut misses) = BINARY_SCAN_MISSES.lock() {
        misses.insert(meta_key.to_string());
    }
    None
}

fn find_whisper_binary(app: &AppHandle, db: &Database) -> Option<PathBuf> {
    let exe_names: &[&str] = if cfg!(target_os = "windows") {
        &["whisper-cli.exe", "whisper.exe", "main.exe"]
    } else {
        &["whisper-cli", "whisper-cpp", "main"]
    };
    let mut extra_dirs: Vec<PathBuf> = Vec::new();
    if cfg!(not(target_os = "windows")) {
        extra_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        extra_dirs.push(PathBuf::from("/opt/homebrew/opt/whisper-cpp/bin"));
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
        extra_dirs.push(PathBuf::from("/usr/local/opt/whisper-cpp/bin"));
        extra_dirs.push(PathBuf::from("/usr/bin"));
    } else {
        if let Some(local_app) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local_app);
            extra_dirs.push(base.join("Programs").join("whisper.cpp"));
            extra_dirs.push(base.join("Microsoft").join("WinGet").join("Links"));
        }
        extra_dirs.push(PathBuf::from(r"C:\whisper.cpp"));
    }

    discover_and_persist_binary(app, db, BINARY_PATH_META_KEY, exe_names, &extra_dirs)
}

fn find_sidecar_binary(app: &AppHandle, db: &Database) -> Option<PathBuf> {
    let exe_names: &[&str] = if cfg!(target_os = "windows") {
        &["yarda-sermon-engine.exe", "sermon-engine.exe"]
    } else {
        &["yarda-sermon-engine", "sermon-engine"]
    };
    let mut extra_dirs: Vec<PathBuf> = Vec::new();
    if cfg!(not(target_os = "windows")) {
        extra_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        extra_dirs.push(PathBuf::from("/usr/local/bin"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        extra_dirs.push(cwd.join("services").join("sermon-engine").join("dist"));
        extra_dirs.push(
            cwd.join("..")
                .join("services")
                .join("sermon-engine")
                .join("dist"),
        );
    }

    discover_and_persist_binary(app, db, SIDECAR_PATH_META_KEY, exe_names, &extra_dirs)
}

fn ensure_whisper_binary_installed(app: &AppHandle, db: &Database) {
    if find_whisper_binary(app, db).is_some() {
        return;
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(root) = stt_root_dir(app) {
            let bin_dir = root.join("bin");
            if std::fs::create_dir_all(&bin_dir).is_ok() {
                if let Ok(client) = reqwest::blocking::Client::builder()
                    .timeout(std::time::Duration::from_secs(120))
                    .user_agent("Yarda/0.7 (Offline Whisper Installer)")
                    .build()
                {
                    if let Ok(resp) = client
                        .get("https://github.com/ggml-org/whisper.cpp/releases/latest/download/whisper-bin-x64.zip")
                        .send()
                        .and_then(|r| r.error_for_status())
                    {
                        if let Ok(bytes) = resp.bytes() {
                            if let Ok(mut archive) = zip::ZipArchive::new(std::io::Cursor::new(bytes)) {
                                for i in 0..archive.len() {
                                    if let Ok(mut entry) = archive.by_index(i) {
                                        if let Some(file_name) = entry.enclosed_name().and_then(|p| p.file_name().map(|n| n.to_os_string())) {
                                            let lower = file_name.to_string_lossy().to_ascii_lowercase();
                                            if lower.ends_with(".exe") || lower.ends_with(".dll") {
                                                let out_path = bin_dir.join(file_name);
                                                if let Ok(mut out_file) = std::fs::File::create(&out_path) {
                                                    let _ = std::io::copy(&mut entry, &mut out_file);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for brew in ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"] {
            if Path::new(brew).is_file() {
                let _ = Command::new(brew)
                    .args(["install", "whisper-cpp"])
                    .env("HOMEBREW_NO_AUTO_UPDATE", "1")
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                break;
            }
        }
    }

    // The search above noted it as missing, which would hide what was just installed until a restart.
    if let Ok(mut misses) = BINARY_SCAN_MISSES.lock() {
        misses.remove(BINARY_PATH_META_KEY);
    }
    let _ = find_whisper_binary(app, db);
}

fn active_sidecar_ws_url() -> Option<String> {
    let mut guard = SIDECAR_PROCESS.lock().ok()?;
    let handle = guard.as_mut()?;
    match handle.child.try_wait() {
        Ok(None) => Some(format!("ws://127.0.0.1:{}/ws/listen", handle.port)),
        _ => {
            *guard = None;
            None
        }
    }
}

fn reserve_loopback_port() -> std::result::Result<u16, AppError> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    Ok(listener.local_addr()?.port())
}

fn selected_model_id(db: &Database) -> String {
    db.get_meta(SELECTED_MODEL_META_KEY)
        .ok()
        .flatten()
        .and_then(|id| validate_any_model_id(&id).ok())
        .unwrap_or_else(|| {
            if moonshine_platform_supported() {
                DEFAULT_MOONSHINE_MODEL_ID.to_string()
            } else {
                DEFAULT_WHISPER_MODEL_ID.to_string()
            }
        })
}

fn cached_model_size(path: &Path) -> u64 {
    std::fs::metadata(path)
        .ok()
        .filter(|m| m.is_file() && m.len() > 1024 * 1024)
        .map(|m| m.len())
        .unwrap_or(0)
}

/// Encodes mono 16-bit signed PCM samples into an in-memory RIFF/WAV byte buffer.
pub fn encode_wav_pcm16(
    samples: &[i16],
    sample_rate: u32,
) -> std::result::Result<Vec<u8>, AppError> {
    if samples.is_empty() {
        return Err(AppError::Other("Audio segment is empty.".into()));
    }
    if !(8000..=48000).contains(&sample_rate) {
        return Err(AppError::Other(format!(
            "Unsupported sample rate: {sample_rate}"
        )));
    }
    let data_bytes = (samples.len() as u32)
        .checked_mul(2)
        .ok_or_else(|| AppError::Other("Audio segment is too large.".into()))?;
    let riff_size = 36u32
        .checked_add(data_bytes)
        .ok_or_else(|| AppError::Other("Audio segment is too large.".into()))?;
    let byte_rate = sample_rate * 2;

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    Ok(out)
}

/// Strips whisper non-speech annotations (`[BLANK_AUDIO]`, `[MUSIC]`, `(applause)`).
pub fn clean_whisper_stdout(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut bracket_depth = 0u32;
    let mut paren_depth = 0u32;
    for ch in raw.chars() {
        match ch {
            '[' => bracket_depth += 1,
            ']' if bracket_depth > 0 => bracket_depth -= 1,
            '(' => paren_depth += 1,
            ')' if paren_depth > 0 => paren_depth -= 1,
            _ if bracket_depth == 0 && paren_depth == 0 => cleaned.push(ch),
            _ => {}
        }
    }
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

struct TempFileGuard(PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[tauri::command]
pub fn get_local_stt_status(
    app: AppHandle,
    db: State<Arc<Database>>,
) -> std::result::Result<LocalSttStatus, AppError> {
    let m_dir = models_dir(&app)?;
    let bin = find_whisper_binary(&app, &db);
    let moon_lib = find_moonshine_library(&app);
    let nem_lib = find_nemotron_library(&app);
    let model_id = selected_model_id(&db);

    let mut available_models: Vec<LocalSttModelSummary> = Vec::new();
    let mut active_path: Option<PathBuf> = None;
    let mut active_bytes = 0_u64;
    let mut any_moonshine_downloaded = false;
    let mut any_nemotron_downloaded = false;

    for ms in MOONSHINE_MODELS {
        let bytes = moonshine_model_cached_bytes(&app, ms);
        if bytes > 0 {
            any_moonshine_downloaded = true;
        }
        if ms.id == model_id && bytes > 0 {
            active_bytes = bytes;
            active_path = crate::commands::moonshine::moonshine_model_dir(&app, ms).ok();
        }
        if moonshine_platform_supported() || bytes > 0 {
            available_models.push(LocalSttModelSummary {
                id: ms.id.to_string(),
                label: ms.label.to_string(),
                kind: "moonshine".into(),
                streaming: ms.arch >= 2,
                approx_mb: ms.approx_mb,
                downloaded: bytes > 0,
                bytes,
            });
        }
    }

    for ns in NEMOTRON_MODELS {
        let bytes = nemotron_model_cached_bytes(&app, ns);
        if bytes > 0 {
            any_nemotron_downloaded = true;
        }
        if ns.id == model_id && bytes > 0 {
            active_bytes = bytes;
            active_path = nemotron_model_dir(&app, ns).ok();
        }
        if nemotron_platform_supported() || bytes > 0 {
            available_models.push(LocalSttModelSummary {
                id: ns.id.to_string(),
                label: ns.label.to_string(),
                kind: "nemotron".into(),
                streaming: true,
                approx_mb: ns.approx_mb,
                downloaded: bytes > 0,
                bytes,
            });
        }
    }

    for wm in MODELS {
        let p = m_dir.join(wm.filename);
        let bytes = cached_model_size(&p);
        if wm.id == model_id && bytes > 0 {
            active_bytes = bytes;
            active_path = Some(p);
        }
        available_models.push(LocalSttModelSummary {
            id: wm.id.to_string(),
            label: wm.label.to_string(),
            kind: "whisper".into(),
            streaming: false,
            approx_mb: wm.approx_mb,
            downloaded: bytes > 0,
            bytes,
        });
    }

    let sidecar_bin = find_sidecar_binary(&app, &db);
    let sidecar_ws_url = active_sidecar_ws_url();
    let whisper_selected = !is_moonshine_model(&model_id) && !is_nemotron_model(&model_id);
    let whisper_ready = bin.is_some() && whisper_selected && active_bytes > 0;
    let moonshine_selected_ready =
        moon_lib.is_some() && is_moonshine_model(&model_id) && active_bytes > 0;
    let nemotron_selected_ready =
        nem_lib.is_some() && is_nemotron_model(&model_id) && active_bytes > 0;

    let fallback_moonshine = moon_lib.is_some()
        && !whisper_ready
        && !nemotron_selected_ready
        && any_moonshine_downloaded;
    let fallback_nemotron = nem_lib.is_some()
        && !whisper_ready
        && !moonshine_selected_ready
        && !fallback_moonshine
        && any_nemotron_downloaded;

    let moonshine_ready = moonshine_selected_ready || fallback_moonshine;
    let nemotron_ready = nemotron_selected_ready || fallback_nemotron;

    Ok(LocalSttStatus {
        ready: moonshine_ready || nemotron_ready || whisper_ready || sidecar_bin.is_some(),
        moonshine_ready,
        nemotron_ready,
        moonshine_lib_path: moon_lib.map(|p| p.to_string_lossy().into_owned()),
        moonshine_platform_supported: moonshine_platform_supported(),
        moonshine_runtime_version: moonshine_runtime_installed_version(&app),
        moonshine_runtime_update_available: moonshine_runtime_needs_update(&app),
        binary_path: bin.map(|p| p.to_string_lossy().into_owned()),
        model_id,
        model_path: active_path.map(|p| p.to_string_lossy().into_owned()),
        model_bytes: active_bytes,
        available_models,
        sidecar_path: sidecar_bin.map(|p| p.to_string_lossy().into_owned()),
        sidecar_running: sidecar_ws_url.is_some(),
        sidecar_ws_url,
    })
}

#[tauri::command]
pub fn set_local_engine_sidecar_path(
    app: AppHandle,
    db: State<Arc<Database>>,
    path: String,
) -> std::result::Result<LocalSttStatus, AppError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        db.set_meta(SIDECAR_PATH_META_KEY, "")?;
    } else {
        let p = Path::new(trimmed);
        if !p.is_file() {
            return Err(AppError::Other(format!(
                "Local engine sidecar not found at {trimmed}"
            )));
        }
        db.set_meta(SIDECAR_PATH_META_KEY, trimmed)?;
    }
    get_local_stt_status(app, db)
}

#[tauri::command]
pub async fn start_local_engine_sidecar(
    app: AppHandle,
    db: State<'_, Arc<Database>>,
) -> std::result::Result<String, AppError> {
    if let Some(url) = active_sidecar_ws_url() {
        return Ok(url);
    }
    let bin = find_sidecar_binary(&app, &db).ok_or_else(|| {
        AppError::Other(
            "Local Speech-to-AI engine sidecar wasn't found yet. Install the sidecar or use Offline Whisper / Hosted Engine."
                .into(),
        )
    })?;

    let port = reserve_loopback_port()?;
    let mut cmd = Command::new(&bin);
    cmd.arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .env("ASR_BACKEND", "moonshine")
        .env("ENGINE_PROVIDER_KIND", "local_sidecar")
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| AppError::Other(format!("Couldn't start local engine sidecar: {e}")))?;

    if let Ok(mut guard) = SIDECAR_PROCESS.lock() {
        if let Some(mut old) = guard.take() {
            let _ = old.child.kill();
            let _ = old.child.wait();
        }
        *guard = Some(SidecarHandle { child, port });
    }

    // Wait briefly for the loopback WebSocket listener to accept connections.
    for _ in 0..40 {
        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return Ok(format!("ws://127.0.0.1:{port}/ws/listen"));
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }

    Err(AppError::Other(
        "Local engine sidecar started, but its WebSocket port didn't respond in time.".into(),
    ))
}

#[tauri::command]
pub fn stop_local_engine_sidecar() {
    if let Ok(mut guard) = SIDECAR_PROCESS.lock() {
        if let Some(mut old) = guard.take() {
            let _ = old.child.kill();
            let _ = old.child.wait();
        }
    }
}

#[tauri::command]
pub async fn download_local_stt_model(
    app: AppHandle,
    db: State<'_, Arc<Database>>,
    model_id: Option<String>,
) -> std::result::Result<LocalSttStatus, AppError> {
    let target_id = model_id.unwrap_or_else(|| selected_model_id(&db));
    if let Some(mspec) = moonshine_model_spec(&target_id) {
        db.set_meta(SELECTED_MODEL_META_KEY, mspec.id)?;
        let app_for_dl = app.clone();
        let res = tokio::task::spawn_blocking(move || -> std::result::Result<(), AppError> {
            ensure_moonshine_runtime_installed(&app_for_dl, mspec.id)?;
            download_moonshine_model_sync(&app_for_dl, mspec)?;
            Ok(())
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()));

        match res {
            Ok(Ok(())) => return get_local_stt_status(app, db),
            Ok(Err(e)) | Err(e) => {
                emit_stt_download_progress(
                    &app,
                    LocalSttDownloadProgress {
                        model_id: mspec.id.into(),
                        status: "error".into(),
                        phase: "Download failed".into(),
                        downloaded_bytes: 0,
                        total_bytes: 0,
                        percent: 0,
                        file_index: 0,
                        total_files: mspec.files.len() as u32,
                        error: Some(e.to_string()),
                    },
                );
                return Err(e);
            }
        }
    }

    if let Some(nspec) = nemotron_model_spec(&target_id) {
        db.set_meta(SELECTED_MODEL_META_KEY, nspec.id)?;
        let app_for_dl = app.clone();
        let res = tokio::task::spawn_blocking(move || -> std::result::Result<(), AppError> {
            ensure_nemotron_runtime_installed(&app_for_dl, nspec.id)?;
            download_nemotron_model_sync(&app_for_dl, nspec)?;
            Ok(())
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()));

        match res {
            Ok(Ok(())) => return get_local_stt_status(app, db),
            Ok(Err(e)) | Err(e) => {
                emit_stt_download_progress(
                    &app,
                    LocalSttDownloadProgress {
                        model_id: nspec.id.into(),
                        status: "error".into(),
                        phase: "Download failed".into(),
                        downloaded_bytes: 0,
                        total_bytes: 0,
                        percent: 0,
                        file_index: 0,
                        total_files: nspec.files.len() as u32,
                        error: Some(e.to_string()),
                    },
                );
                return Err(e);
            }
        }
    }

    let spec = model_spec(&target_id)?;
    let m_dir = models_dir(&app)?;
    let dest = m_dir.join(spec.filename);
    db.set_meta(SELECTED_MODEL_META_KEY, spec.id)?;

    if cached_model_size(&dest) == 0 {
        let app_for_emit = app.clone();
        let res = tokio::task::spawn_blocking(move || -> std::result::Result<(), AppError> {
            emit_stt_download_progress(
                &app_for_emit,
                LocalSttDownloadProgress {
                    model_id: spec.id.into(),
                    status: "downloading".into(),
                    phase: format!("Connecting for {}...", spec.filename),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 0,
                    file_index: 1,
                    total_files: 1,
                    error: None,
                },
            );
            let client = build_download_client("Yarda/0.7 (Offline Whisper Model Downloader)")?;
            let bytes_dl = download_to_file_with_progress(
                &client,
                spec.url,
                &dest,
                spec.filename,
                1024 * 1024,
                |dl, total| {
                    let pct = if total > 0 {
                        ((dl as f64 / total as f64) * 100.0)
                            .round()
                            .clamp(0.0, 99.0) as u8
                    } else {
                        0
                    };
                    emit_stt_download_progress(
                        &app_for_emit,
                        LocalSttDownloadProgress {
                            model_id: spec.id.into(),
                            status: "downloading".into(),
                            phase: format!("Downloading {}", spec.filename),
                            downloaded_bytes: dl,
                            total_bytes: total,
                            percent: pct,
                            file_index: 1,
                            total_files: 1,
                            error: None,
                        },
                    );
                },
            )?;
            emit_stt_download_progress(
                &app_for_emit,
                LocalSttDownloadProgress {
                    model_id: spec.id.into(),
                    status: "done".into(),
                    phase: "Ready".into(),
                    downloaded_bytes: bytes_dl,
                    total_bytes: bytes_dl,
                    percent: 100,
                    file_index: 1,
                    total_files: 1,
                    error: None,
                },
            );
            Ok(())
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()));

        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) | Err(e) => {
                emit_stt_download_progress(
                    &app,
                    LocalSttDownloadProgress {
                        model_id: spec.id.into(),
                        status: "error".into(),
                        phase: "Download failed".into(),
                        downloaded_bytes: 0,
                        total_bytes: 0,
                        percent: 0,
                        file_index: 1,
                        total_files: 1,
                        error: Some(e.to_string()),
                    },
                );
                return Err(e);
            }
        }
    }

    // Auto-install / auto-discover whisper-cli & sidecar paths and save them automatically.
    let app_for_bin = app.clone();
    let db_for_bin = db.inner().clone();
    let _ = tokio::task::spawn_blocking(move || {
        ensure_whisper_binary_installed(&app_for_bin, &db_for_bin);
        let _ = find_sidecar_binary(&app_for_bin, &db_for_bin);
    })
    .await;

    get_local_stt_status(app, db)
}

#[tauri::command]
pub async fn update_local_moonshine_runtime(
    app: AppHandle,
    db: State<'_, Arc<Database>>,
) -> std::result::Result<LocalSttStatus, AppError> {
    let app_for_dl = app.clone();
    let res = tokio::task::spawn_blocking(move || {
        ensure_moonshine_runtime_installed(&app_for_dl, "__runtime__")
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()));

    match res {
        Ok(Ok(_)) => {
            emit_stt_download_progress(
                &app,
                LocalSttDownloadProgress {
                    model_id: "__runtime__".into(),
                    status: "done".into(),
                    phase: "Ready".into(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 100,
                    file_index: 1,
                    total_files: 1,
                    error: None,
                },
            );
            get_local_stt_status(app, db)
        }
        Ok(Err(e)) | Err(e) => {
            emit_stt_download_progress(
                &app,
                LocalSttDownloadProgress {
                    model_id: "__runtime__".into(),
                    status: "error".into(),
                    phase: "Runtime update failed".into(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 0,
                    file_index: 1,
                    total_files: 1,
                    error: Some(e.to_string()),
                },
            );
            Err(e)
        }
    }
}

#[tauri::command]
pub fn set_local_stt_binary_path(
    app: AppHandle,
    db: State<Arc<Database>>,
    path: String,
) -> std::result::Result<LocalSttStatus, AppError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        db.set_meta(BINARY_PATH_META_KEY, "")?;
    } else {
        let p = Path::new(trimmed);
        if !p.is_file() {
            return Err(AppError::Other(format!(
                "Whisper executable not found at {}",
                p.display()
            )));
        }
        db.set_meta(BINARY_PATH_META_KEY, trimmed)?;
    }
    get_local_stt_status(app, db)
}

#[tauri::command]
pub fn clear_local_stt_cache(app: AppHandle) -> std::result::Result<(), AppError> {
    let _ = stop_moonshine_stream_inner(&app);
    let _ = clear_nemotron_cache(&app);
    let dir = models_dir(&app)?;
    if dir.exists() {
        std::fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

fn active_nemotron_spec(app: &AppHandle, db: &Database) -> Option<&'static NemotronModelSpec> {
    let id = selected_model_id(db);
    if !is_nemotron_model(&id) {
        // Respect explicitly selected & installed Moonshine or Whisper over fallback Nemotron.
        if is_moonshine_model(&id) {
            if let Some(ms) = moonshine_model_spec(&id) {
                if find_moonshine_library(app).is_some()
                    && moonshine_model_cached_bytes(app, ms) > 0
                {
                    return None;
                }
            }
        } else if let Ok(wm) = model_spec(&id) {
            if let Ok(m_dir) = models_dir(app) {
                if find_whisper_binary(app, db).is_some()
                    && cached_model_size(&m_dir.join(wm.filename)) > 0
                {
                    return None;
                }
            }
        }
    }
    find_nemotron_library(app)?;
    if let Some(spec) = nemotron_model_spec(&id) {
        if nemotron_model_cached_bytes(app, spec) > 0 {
            return Some(spec);
        }
    }
    find_installed_nemotron_model(app)
}

fn active_moonshine_spec(
    app: &AppHandle,
    db: &Database,
) -> Option<&'static crate::commands::moonshine::MoonshineModelSpec> {
    let id = selected_model_id(db);
    if is_nemotron_model(&id) && active_nemotron_spec(app, db).is_some() {
        return None;
    }
    if !is_moonshine_model(&id) {
        if let Ok(wm) = model_spec(&id) {
            if let Ok(m_dir) = models_dir(app) {
                if find_whisper_binary(app, db).is_some()
                    && cached_model_size(&m_dir.join(wm.filename)) > 0
                {
                    return None;
                }
            }
        }
    }
    find_moonshine_library(app)?;
    if let Some(spec) = moonshine_model_spec(&id) {
        if moonshine_model_cached_bytes(app, spec) > 0 {
            return Some(spec);
        }
    }
    MOONSHINE_MODELS
        .iter()
        .find(|m| moonshine_model_cached_bytes(app, m) > 0)
}

#[tauri::command]
pub async fn prewarm_local_stt(
    app: AppHandle,
    db: State<'_, Arc<Database>>,
) -> std::result::Result<(), AppError> {
    if let Some(nspec) = active_nemotron_spec(&app, &db) {
        return tokio::task::spawn_blocking(move || prewarm_nemotron_inner(&app, nspec))
            .await
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    if let Some(mspec) = active_moonshine_spec(&app, &db) {
        return tokio::task::spawn_blocking(move || prewarm_moonshine_inner(&app, mspec))
            .await
            .map_err(|e| AppError::Other(e.to_string()))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn start_local_moonshine_stream(
    app: AppHandle,
    db: State<'_, Arc<Database>>,
) -> std::result::Result<(), AppError> {
    let id = selected_model_id(&db);
    if let Some(nspec) = nemotron_model_spec(&id)
        .filter(|s| nemotron_model_cached_bytes(&app, s) > 0)
        .filter(|_| find_nemotron_library(&app).is_some())
    {
        return tokio::task::spawn_blocking(move || {
            let _ = stop_moonshine_stream_inner(&app);
            start_nemotron_stream_inner(&app, nspec)
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    if let Some(spec) = moonshine_model_spec(&id)
        .filter(|s| moonshine_model_cached_bytes(&app, s) > 0)
        .filter(|_| find_moonshine_library(&app).is_some())
        .or_else(|| {
            find_moonshine_library(&app)?;
            MOONSHINE_MODELS
                .iter()
                .find(|m| moonshine_model_cached_bytes(&app, m) > 0)
        })
    {
        return tokio::task::spawn_blocking(move || {
            let _ = stop_nemotron_stream_inner(&app);
            start_moonshine_stream_inner(&app, spec)
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    if let Some(nspec) = find_installed_nemotron_model(&app) {
        return tokio::task::spawn_blocking(move || {
            let _ = stop_moonshine_stream_inner(&app);
            start_nemotron_stream_inner(&app, nspec)
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    Err(AppError::Other(
        "Download a Moonshine or Nemotron speech model first.".into(),
    ))
}

#[tauri::command]
pub async fn push_local_moonshine_audio(
    app: AppHandle,
    samples: Vec<i16>,
    sample_rate: u32,
) -> std::result::Result<Vec<MoonshineTranscriptChunk>, AppError> {
    tokio::task::spawn_blocking(move || {
        if has_active_nemotron_stream() {
            push_nemotron_audio_inner(&app, &samples, sample_rate)
        } else {
            push_moonshine_audio_inner(&app, &samples, sample_rate)
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn stop_local_moonshine_stream(
    app: AppHandle,
) -> std::result::Result<Vec<MoonshineTranscriptChunk>, AppError> {
    tokio::task::spawn_blocking(move || {
        if has_active_nemotron_stream() {
            stop_nemotron_stream_inner(&app)
        } else {
            stop_moonshine_stream_inner(&app)
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn transcribe_local_audio_pcm(
    app: AppHandle,
    db: State<'_, Arc<Database>>,
    samples: Vec<i16>,
    sample_rate: u32,
    prompt_hint: Option<String>,
) -> std::result::Result<LocalTranscriptResult, AppError> {
    if samples.is_empty() {
        return Err(AppError::Other("Audio segment is empty.".into()));
    }
    if !(8000..=48000).contains(&sample_rate) {
        return Err(AppError::Other(format!(
            "Unsupported sample rate: {sample_rate}"
        )));
    }

    if let Some(nspec) = active_nemotron_spec(&app, &db) {
        let app_clone = app.clone();
        return tokio::task::spawn_blocking(move || {
            let start = std::time::Instant::now();
            let text = transcribe_pcm_with_nemotron(&app_clone, nspec, &samples, sample_rate)?;
            Ok(LocalTranscriptResult {
                text,
                elapsed_ms: start.elapsed().as_millis() as u64,
            })
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    if let Some(mspec) = active_moonshine_spec(&app, &db) {
        let app_clone = app.clone();
        return tokio::task::spawn_blocking(move || {
            let start = std::time::Instant::now();
            let text = transcribe_pcm_with_moonshine(&app_clone, mspec, &samples, sample_rate)?;
            Ok(LocalTranscriptResult {
                text,
                elapsed_ms: start.elapsed().as_millis() as u64,
            })
        })
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    }

    let bin = find_whisper_binary(&app, &db).ok_or_else(|| {
        AppError::Other(
            "Download a Moonshine model or install `whisper-cli` for offline speech recognition."
                .into(),
        )
    })?;
    let model_id = selected_model_id(&db);
    let spec = model_spec(&model_id)?;
    let model_path = models_dir(&app)?.join(spec.filename);
    if cached_model_size(&model_path) == 0 {
        return Err(AppError::Other(format!(
            "Offline Whisper model '{model_id}' is not downloaded yet."
        )));
    }

    let wav_bytes = encode_wav_pcm16(&samples, sample_rate)?;
    let seq = NEXT_WAV_SEQ.fetch_add(1, Ordering::Relaxed);
    let wav_path = std::env::temp_dir().join(format!("yarda-stt-{}-{seq}.wav", std::process::id()));

    let prompt = match prompt_hint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(extra) => format!("{BASE_BIBLICAL_PROMPT} {extra}"),
        None => BASE_BIBLICAL_PROMPT.to_string(),
    };

    tokio::task::spawn_blocking(move || {
        let start = std::time::Instant::now();
        let _guard = TempFileGuard(wav_path.clone());
        std::fs::write(&wav_path, &wav_bytes)?;

        let mut cmd = Command::new(&bin);
        cmd.arg("-m")
            .arg(&model_path)
            .arg("-f")
            .arg(&wav_path)
            .arg("-l")
            .arg("en")
            .arg("--no-timestamps")
            .arg("--no-prints")
            .arg("--prompt")
            .arg(&prompt);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd.output().map_err(|e| {
            AppError::Other(format!(
                "Failed to run local Whisper ({}): {e}",
                bin.display()
            ))
        })?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(AppError::Other(format!(
                "Local Whisper failed: {}",
                stderr.trim()
            )));
        }
        let raw = String::from_utf8_lossy(&output.stdout);
        let text = clean_whisper_stdout(&raw);
        Ok(LocalTranscriptResult {
            text,
            elapsed_ms: start.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_valid_16khz_mono_wav_header() {
        let samples = vec![0i16, 1000, -1000, 32767];
        let wav = encode_wav_pcm16(&samples, 16000).unwrap();
        assert_eq!(wav.len(), 44 + 8);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 8);
    }

    #[test]
    fn rejects_empty_or_bad_sample_rate() {
        assert!(encode_wav_pcm16(&[], 16000).is_err());
        assert!(encode_wav_pcm16(&[1, 2], 1000).is_err());
    }

    #[test]
    fn cleans_whisper_non_speech_tokens() {
        let raw = "  [BLANK_AUDIO]  Turn with me  (soft music)  to Romans 8:28 [INAUDIBLE] \n";
        assert_eq!(clean_whisper_stdout(raw), "Turn with me to Romans 8:28");
    }

    #[test]
    fn validates_known_models() {
        assert!(model_spec("tiny.en-q5_1").is_ok());
        assert!(model_spec("base.en-q5_1").is_ok());
        assert!(model_spec("small.en-q5_1").is_ok());
        assert!(model_spec("missing").is_err());
    }
}
