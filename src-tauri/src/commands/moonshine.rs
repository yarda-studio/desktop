//! Native Rust FFI integration for Moonshine Voice (`libmoonshine` + ONNX Runtime).
//!
//! Dynamically loads `libmoonshine.dylib` (macOS) / `moonshine.dll` (Windows)
//! via `libloading` — mirroring `ndi/output.rs` so Yarda has zero compile-time
//! C++ build dependencies and can download Moonshine models & runtime libraries
//! on demand into `<app data>/stt/`.

use crate::types::AppError;
use libloading::Library;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ffi::{CStr, CString};
use std::io::{BufWriter, Read, Write};
use std::os::raw::{c_char, c_int};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const MOONSHINE_HEADER_VERSION: i32 = 30000;
const MOONSHINE_ERROR_NONE: i32 = 0;
pub const MOONSHINE_RUNTIME_VERSION: &str = "0.1.6";
const RUNTIME_VERSION_FILE: &str = "runtime_version.txt";

/// PyPI `moonshine-voice==0.1.6` wheel archives carrying prebuilt native libraries.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const MOONSHINE_WHEEL_URL: Option<&str> = Some(
    "https://files.pythonhosted.org/packages/25/ad/91ef5908f592faff47dd4e03073b3eb073ce88f984f6bc86031e02057a69/moonshine_voice-0.1.6-py3-none-macosx_15_0_arm64.whl",
);
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const MOONSHINE_WHEEL_URL: Option<&str> = Some(
    "https://files.pythonhosted.org/packages/7f/07/aafde753e2819bc5dca333b45a90f3dad475a41da2c97ddd60ccc6e37479/moonshine_voice-0.1.6-py3-none-win_amd64.whl",
);
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const MOONSHINE_WHEEL_URL: Option<&str> = Some(
    "https://files.pythonhosted.org/packages/54/47/20993e0676642cf05273b6b2fed13076a5b4028156c938dd86136bb71797/moonshine_voice-0.1.6-py3-none-manylinux_2_34_x86_64.whl",
);
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "x86_64")
)))]
const MOONSHINE_WHEEL_URL: Option<&str> = None;

pub const BIBLE_STREAM_KEYTERMS: &str =
    "Thou,Thee,Thy,Thine,Hast,Shalt,Saith,Virtuously,Whosoever,Believeth,Righteousness,Brethren,Scripture,\
Chapter,Verse,Verses,Psalm,Psalms,Proverbs,Ecclesiastes,Song of Solomon,\
Genesis,Exodus,Leviticus,Numbers,Deuteronomy,Joshua,Judges,Ruth,\
1 Samuel,2 Samuel,1 Kings,2 Kings,1 Chronicles,2 Chronicles,\
Ezra,Nehemiah,Esther,Job,Isaiah,Jeremiah,Lamentations,Ezekiel,Daniel,\
Hosea,Joel,Amos,Obadiah,Jonah,Micah,Nahum,Habakkuk,Zephaniah,Haggai,Zechariah,Malachi,\
Matthew,Mark,Luke,John,Acts,Romans,\
1 Corinthians,2 Corinthians,Galatians,Ephesians,Philippians,Colossians,\
1 Thessalonians,2 Thessalonians,1 Timothy,2 Timothy,Titus,Philemon,\
Hebrews,James,1 Peter,2 Peter,1 John,2 John,3 John,Jude,Revelation,\
Mephibosheth,Zacchaeus,Nebuchadnezzar,Melchizedek,Hezekiah,Jehoshaphat,Zerubbabel,\
Propitiation,Agape,Sanctification,Suffereth,Begotten,Iniquity";

#[derive(Debug, Clone, Copy)]
pub struct MoonshineModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub dir_name: &'static str,
    pub arch: u32,
    pub approx_mb: u32,
    pub base_url: &'static str,
    pub files: &'static [&'static str],
    pub marker_file: &'static str,
}

const QUANT_TINY_FILES: &[&str] = &[
    "encoder_model.ort",
    "decoder_model_merged.ort",
    "tokenizer.bin",
];
const STREAM_FILES: &[&str] = &[
    "adapter.ort",
    "cross_kv.ort",
    "decoder_kv.ort",
    "encoder.ort",
    "frontend.model.ort",
    "frontend.weights.ort",
    "streaming_config.json",
    "tokenizer.bin",
];

pub const MOONSHINE_MODELS: &[MoonshineModelSpec] = &[
    MoonshineModelSpec {
        id: "moonshine-small-streaming-en",
        label: "Moonshine Small Streaming",
        dir_name: "moonshine-small-streaming-en",
        arch: 4,
        approx_mb: 142,
        base_url: "https://download.moonshine.ai/model/small-streaming-en/quantized_26_11_02",
        files: STREAM_FILES,
        marker_file: "encoder.ort",
    },
    MoonshineModelSpec {
        id: "moonshine-medium-streaming-en",
        label: "Moonshine Medium Streaming",
        dir_name: "moonshine-medium-streaming-en",
        arch: 5,
        approx_mb: 257,
        base_url: "https://download.moonshine.ai/model/medium-streaming-en/quantized_26_11_02",
        files: STREAM_FILES,
        marker_file: "encoder.ort",
    },
    MoonshineModelSpec {
        id: "moonshine-tiny-streaming-en",
        label: "Moonshine Tiny Streaming",
        dir_name: "moonshine-tiny-streaming-en",
        arch: 2,
        approx_mb: 45,
        base_url: "https://download.moonshine.ai/model/tiny-streaming-en/quantized_26_11_02",
        files: STREAM_FILES,
        marker_file: "encoder.ort",
    },
    MoonshineModelSpec {
        id: "moonshine-base-en",
        label: "Moonshine Base",
        dir_name: "moonshine-base-en",
        arch: 1,
        approx_mb: 141,
        base_url: "https://download.moonshine.ai/model/base-en/quantized/base-en",
        files: QUANT_TINY_FILES,
        marker_file: "decoder_model_merged.ort",
    },
    MoonshineModelSpec {
        id: "moonshine-tiny-en",
        label: "Moonshine Tiny",
        dir_name: "moonshine-tiny-en",
        arch: 0,
        approx_mb: 44,
        base_url: "https://download.moonshine.ai/model/tiny-en/quantized/tiny-en",
        files: QUANT_TINY_FILES,
        marker_file: "decoder_model_merged.ort",
    },
];

pub fn moonshine_model_spec(id: &str) -> Option<&'static MoonshineModelSpec> {
    let trimmed = id.trim();
    MOONSHINE_MODELS
        .iter()
        .find(|m| m.id.eq_ignore_ascii_case(trimmed))
}

pub fn is_moonshine_model(id: &str) -> bool {
    moonshine_model_spec(id).is_some()
}

pub fn moonshine_platform_supported() -> bool {
    MOONSHINE_WHEEL_URL.is_some()
}

pub fn moonshine_runtime_dir(app: &AppHandle) -> std::result::Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))?
        .join("stt")
        .join("moonshine");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn moonshine_model_dir(
    app: &AppHandle,
    spec: &MoonshineModelSpec,
) -> std::result::Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))?
        .join("stt")
        .join("models")
        .join(spec.dir_name);
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn moonshine_model_cached_bytes(app: &AppHandle, spec: &MoonshineModelSpec) -> u64 {
    let Ok(dir) = app
        .path()
        .app_data_dir()
        .map(|d| d.join("stt").join("models").join(spec.dir_name))
    else {
        return 0;
    };
    if !dir.is_dir() {
        return 0;
    }
    let all_present = spec.files.iter().all(|f| {
        std::fs::metadata(dir.join(f))
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false)
    });
    if !all_present {
        return 0;
    }
    spec.files
        .iter()
        .filter_map(|f| std::fs::metadata(dir.join(f)).ok().map(|m| m.len()))
        .sum()
}

fn lib_filename() -> &'static str {
    if cfg!(target_os = "windows") {
        "moonshine.dll"
    } else if cfg!(target_os = "macos") {
        "libmoonshine.dylib"
    } else {
        "libmoonshine.so"
    }
}

pub fn find_moonshine_library(app: &AppHandle) -> Option<PathBuf> {
    let name = lib_filename();
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(rt) = moonshine_runtime_dir(app) {
        dirs.push(rt);
    }
    if let Ok(app_dir) = app.path().app_data_dir() {
        dirs.push(app_dir.join("stt").join("bin"));
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        dirs.push(res_dir.join("moonshine"));
        dirs.push(res_dir.join("bin"));
        dirs.push(res_dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("moonshine"));
        }
    }
    if cfg!(not(target_os = "windows")) {
        dirs.push(PathBuf::from("/opt/homebrew/lib"));
        dirs.push(PathBuf::from("/usr/local/lib"));
    }

    dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}

pub fn find_onnxruntime_library(app: &AppHandle) -> Option<PathBuf> {
    let candidates: &[&str] = if cfg!(target_os = "windows") {
        &["onnxruntime.dll"]
    } else if cfg!(target_os = "macos") {
        &["libonnxruntime.1.23.2.dylib", "libonnxruntime.dylib"]
    } else {
        &["libonnxruntime.so.1.23.2", "libonnxruntime.so"]
    };

    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(rt) = moonshine_runtime_dir(app) {
        dirs.push(rt);
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        dirs.push(res_dir.join("moonshine"));
        dirs.push(res_dir.join("bin"));
        dirs.push(res_dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("moonshine"));
        }
    }
    if cfg!(not(target_os = "windows")) {
        dirs.push(PathBuf::from("/opt/homebrew/lib"));
        dirs.push(PathBuf::from("/usr/local/lib"));
    }

    for dir in dirs {
        for name in candidates {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

pub fn moonshine_runtime_installed_version(app: &AppHandle) -> Option<String> {
    let dir = moonshine_runtime_dir(app).ok()?;
    let raw = std::fs::read_to_string(dir.join(RUNTIME_VERSION_FILE)).ok()?;
    let v = raw.trim().to_string();
    if v.is_empty() {
        None
    } else {
        Some(v)
    }
}

pub fn moonshine_runtime_needs_update(app: &AppHandle) -> bool {
    if MOONSHINE_WHEEL_URL.is_none() {
        return false;
    }
    let Some(lib) = find_moonshine_library(app) else {
        return false;
    };
    let Ok(rt_dir) = moonshine_runtime_dir(app) else {
        return false;
    };
    if !lib.starts_with(&rt_dir) {
        return false;
    }
    moonshine_runtime_installed_version(app).as_deref() != Some(MOONSHINE_RUNTIME_VERSION)
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalSttDownloadProgress {
    pub model_id: String,
    pub status: String,
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub file_index: u32,
    pub total_files: u32,
    pub error: Option<String>,
}

pub(crate) fn emit_stt_download_progress(app: &AppHandle, payload: LocalSttDownloadProgress) {
    let _ = app.emit("local-stt-download-progress", payload);
}

pub(crate) fn build_download_client(
    user_agent: &str,
) -> std::result::Result<reqwest::blocking::Client, AppError> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .user_agent(user_agent)
        .build()
        .map_err(|e| AppError::Network(e.to_string()))
}

pub(crate) fn download_to_file_with_progress<F>(
    client: &reqwest::blocking::Client,
    url: &str,
    dest: &Path,
    label: &str,
    min_bytes: u64,
    mut on_chunk: F,
) -> std::result::Result<u64, AppError>
where
    F: FnMut(u64, u64),
{
    let mut resp = client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| AppError::Network(format!("Failed to download {label}: {e}")))?;

    let content_length = resp.content_length().unwrap_or(0);
    let tmp = dest.with_extension(format!("tmp-{}", std::process::id()));
    let result = (|| -> std::result::Result<u64, AppError> {
        let file = std::fs::File::create(&tmp)?;
        let mut writer = BufWriter::new(file);
        let mut buf = vec![0u8; 65_536];
        let mut downloaded = 0u64;
        let mut last_emit = Instant::now() - Duration::from_millis(200);

        on_chunk(0, content_length);

        loop {
            let n = resp
                .read(&mut buf)
                .map_err(|e| AppError::Network(format!("Download stalled for {label}: {e}")))?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n])?;
            downloaded += n as u64;
            if last_emit.elapsed() >= Duration::from_millis(100) {
                on_chunk(downloaded, content_length);
                last_emit = Instant::now();
            }
        }
        writer.flush()?;
        drop(writer);

        if content_length > 0 && downloaded < content_length {
            return Err(AppError::Network(format!(
                "Download interrupted for {label} ({downloaded} of {content_length} bytes received)."
            )));
        }
        if downloaded < min_bytes {
            return Err(AppError::Network(format!(
                "Downloaded file for {label} was unexpectedly small ({downloaded} bytes)."
            )));
        }

        on_chunk(downloaded, content_length.max(downloaded));

        if let Err(e) = std::fs::rename(&tmp, dest) {
            return Err(AppError::Io(e));
        }
        Ok(downloaded)
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Ensures `libmoonshine` + `libonnxruntime` are present and up to date locally by
/// downloading the official PyPI `moonshine-voice` wheel archive (which contains the
/// native shared libs) and extracting shared libraries into `<app data>/stt/moonshine/`.
pub fn ensure_moonshine_runtime_installed(
    app: &AppHandle,
    progress_model_id: &str,
) -> std::result::Result<PathBuf, AppError> {
    let existing = find_moonshine_library(app);
    let needs_update = moonshine_runtime_needs_update(app);
    if let Some(ref path) = existing {
        if !needs_update {
            return Ok(path.clone());
        }
    }

    let Some(url) = MOONSHINE_WHEEL_URL else {
        if let Some(path) = existing {
            return Ok(path);
        }
        return Err(AppError::Other(
            "Prebuilt Moonshine runtime isn't available for this CPU architecture; use Whisper offline mode instead.".into(),
        ));
    };

    if let Ok(mut guard) = MOONSHINE_STATE.lock() {
        if guard.stream.is_some() {
            if let Some(path) = existing {
                return Ok(path);
            }
        }
        let taken_h = guard.transcriber_handle.take();
        if let (Some(api), Some(h)) = (&guard.api, taken_h) {
            api.free_transcriber(h);
        }
        guard.loaded_model_dir = None;
        guard.api = None;
        guard.lib_path = None;
    }

    let rt_dir = moonshine_runtime_dir(app)?;
    let wheel_dest = rt_dir.join("moonshine_runtime.whl");
    emit_stt_download_progress(
        app,
        LocalSttDownloadProgress {
            model_id: progress_model_id.into(),
            status: "downloading".into(),
            phase: "Downloading Moonshine runtime...".into(),
            downloaded_bytes: 0,
            total_bytes: 0,
            percent: 0,
            file_index: 1,
            total_files: 1,
            error: None,
        },
    );

    let client = build_download_client("Yarda/0.7 (Moonshine Runtime Installer)")?;
    if let Err(e) = download_to_file_with_progress(
        &client,
        url,
        &wheel_dest,
        "Moonshine runtime",
        1024 * 1024,
        |dl, total| {
            let pct = if total > 0 {
                ((dl as f64 / total as f64) * 100.0)
                    .round()
                    .clamp(0.0, 100.0) as u8
            } else {
                0
            };
            emit_stt_download_progress(
                app,
                LocalSttDownloadProgress {
                    model_id: progress_model_id.into(),
                    status: "downloading".into(),
                    phase: "Downloading Moonshine runtime...".into(),
                    downloaded_bytes: dl,
                    total_bytes: total,
                    percent: pct,
                    file_index: 1,
                    total_files: 1,
                    error: None,
                },
            );
        },
    ) {
        let _ = std::fs::remove_file(&wheel_dest);
        // Keep offline use working if an older runtime copy already exists on disk.
        if let Some(path) = existing {
            return Ok(path);
        }
        return Err(e);
    }

    emit_stt_download_progress(
        app,
        LocalSttDownloadProgress {
            model_id: progress_model_id.into(),
            status: "extracting".into(),
            phase: "Installing Moonshine runtime libraries...".into(),
            downloaded_bytes: 0,
            total_bytes: 0,
            percent: 100,
            file_index: 1,
            total_files: 1,
            error: None,
        },
    );

    let extract_res = (|| -> std::result::Result<bool, AppError> {
        let wheel_file = std::fs::File::open(&wheel_dest)?;
        let mut archive =
            zip::ZipArchive::new(wheel_file).map_err(|e| AppError::Other(e.to_string()))?;

        let mut extracted_any = false;
        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| AppError::Other(e.to_string()))?;
            let Some(fname) = entry
                .enclosed_name()
                .and_then(|p| p.file_name().map(|n| n.to_os_string()))
            else {
                continue;
            };
            let lower = fname.to_string_lossy().to_ascii_lowercase();
            let is_shared_lib =
                lower.ends_with(".dylib") || lower.ends_with(".dll") || lower.contains(".so");
            if !is_shared_lib || entry.is_dir() {
                continue;
            }
            let dest = rt_dir.join(&fname);
            let tmp = dest.with_extension(format!("tmp-{}", std::process::id()));
            let copy_res = (|| -> std::result::Result<(), AppError> {
                let mut out = std::fs::File::create(&tmp)?;
                std::io::copy(&mut entry, &mut out)?;
                drop(out);
                std::fs::rename(&tmp, &dest)?;
                Ok(())
            })();
            if let Err(e) = copy_res {
                let _ = std::fs::remove_file(&tmp);
                return Err(e);
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755));
            }
            extracted_any = true;
        }
        Ok(extracted_any)
    })();
    let _ = std::fs::remove_file(&wheel_dest);

    let extracted_any = extract_res?;
    if !extracted_any {
        return Err(AppError::Other(
            "Moonshine package did not contain expected native libraries.".into(),
        ));
    }

    let _ = std::fs::write(rt_dir.join(RUNTIME_VERSION_FILE), MOONSHINE_RUNTIME_VERSION);

    find_moonshine_library(app).ok_or_else(|| {
        AppError::Other("Moonshine shared library wasn't found after installation.".into())
    })
}

pub fn download_moonshine_model_sync(
    app: &AppHandle,
    spec: &MoonshineModelSpec,
) -> std::result::Result<(), AppError> {
    let dest_dir = moonshine_model_dir(app, spec)?;
    let total_files = spec.files.len() as u32;
    let approx_total = (spec.approx_mb as u64).saturating_mul(1_000_000);
    let mut completed_bytes: u64 = spec
        .files
        .iter()
        .filter_map(|filename| std::fs::metadata(dest_dir.join(filename)).ok())
        .filter(|m| m.is_file() && m.len() > 0)
        .map(|m| m.len())
        .sum();

    emit_stt_download_progress(
        app,
        LocalSttDownloadProgress {
            model_id: spec.id.into(),
            status: "downloading".into(),
            phase: format!("Connecting for {}...", spec.label),
            downloaded_bytes: completed_bytes,
            total_bytes: approx_total.max(completed_bytes),
            percent: if approx_total > 0 {
                ((completed_bytes as f64 / approx_total as f64) * 100.0)
                    .round()
                    .clamp(0.0, 99.0) as u8
            } else {
                0
            },
            file_index: 0,
            total_files,
            error: None,
        },
    );

    let client = build_download_client("Yarda/0.7 (Moonshine Model Downloader)")?;

    for (idx, filename) in spec.files.iter().enumerate() {
        let dest = dest_dir.join(filename);
        if std::fs::metadata(&dest)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false)
        {
            continue;
        }
        let url = format!("{}/{filename}", spec.base_url);
        let file_index = (idx + 1) as u32;
        let phase = format!("Downloading {filename} ({file_index}/{total_files})");
        let base_bytes = completed_bytes;

        let file_bytes = download_to_file_with_progress(
            &client,
            &url,
            &dest,
            filename,
            1,
            |file_dl, file_total| {
                let overall_dl = base_bytes.saturating_add(file_dl);
                let est_total =
                    approx_total.max(base_bytes.saturating_add(file_total.max(file_dl)));
                let pct = if est_total > 0 {
                    ((overall_dl as f64 / est_total as f64) * 100.0)
                        .round()
                        .clamp(0.0, 99.0) as u8
                } else {
                    0
                };
                emit_stt_download_progress(
                    app,
                    LocalSttDownloadProgress {
                        model_id: spec.id.into(),
                        status: "downloading".into(),
                        phase: phase.clone(),
                        downloaded_bytes: overall_dl,
                        total_bytes: est_total,
                        percent: pct,
                        file_index,
                        total_files,
                        error: None,
                    },
                );
            },
        )?;
        completed_bytes = completed_bytes.saturating_add(file_bytes);
    }

    emit_stt_download_progress(
        app,
        LocalSttDownloadProgress {
            model_id: spec.id.into(),
            status: "done".into(),
            phase: "Ready".into(),
            downloaded_bytes: completed_bytes,
            total_bytes: completed_bytes,
            percent: 100,
            file_index: total_files,
            total_files,
            error: None,
        },
    );
    Ok(())
}

// ── Exact `moonshine-c-api.h` ABI structs (validated against moonshine-voice 0.1.6) ──

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct TranscriptWordC {
    text: *const c_char,
    start: f32,
    end: f32,
    confidence: f32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct SpeakerSpanC {
    start_time: f32,
    duration: f32,
    speaker_id: u64,
    speaker_index: u32,
    start_char: u64,
    end_char: u64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct TranscriptLineC {
    text: *const c_char,
    audio_data: *const f32,
    audio_data_count: usize,
    start_time: f32,
    duration: f32,
    id: u64,
    is_complete: i8,
    is_updated: i8,
    is_new: i8,
    has_text_changed: i8,
    have_speakers_changed: i8,
    speaker_spans: *const SpeakerSpanC,
    speaker_span_count: u64,
    last_transcription_latency_ms: u32,
    words: *const TranscriptWordC,
    word_count: u64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct TranscriptC {
    lines: *const TranscriptLineC,
    line_count: u64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct TranscriberOptionC {
    name: *const c_char,
    value: *const c_char,
}

type FnErrorToString = unsafe extern "C" fn(c_int) -> *const c_char;
type FnLoadTranscriberFromFiles =
    unsafe extern "C" fn(*const c_char, u32, *const TranscriberOptionC, u64, i32) -> i32;
type FnFreeTranscriber = unsafe extern "C" fn(i32);
type FnTranscribeWithoutStreaming =
    unsafe extern "C" fn(i32, *const f32, u64, i32, u32, *mut *const TranscriptC) -> i32;
type FnCreateStream = unsafe extern "C" fn(i32, u32) -> i32;
type FnFreeStream = unsafe extern "C" fn(i32, i32) -> i32;
type FnStartStream = unsafe extern "C" fn(i32, i32) -> i32;
type FnStopStream = unsafe extern "C" fn(i32, i32) -> i32;
type FnAddAudioToStream = unsafe extern "C" fn(i32, i32, *const f32, u64, i32, u32) -> i32;
type FnTranscribeStream = unsafe extern "C" fn(i32, i32, u32, *mut *const TranscriptC) -> i32;
type FnSetKeyterms = unsafe extern "C" fn(i32, *const c_char) -> i32;

struct MoonshineApi {
    // Keep ONNX Runtime loaded ahead of `libmoonshine` so `@rpath` / Windows DLL resolution hits it.
    _ort_lib: Option<Library>,
    lib: Library,
}

// Library owns thread-safe OS symbol handles loaded once.
unsafe impl Send for MoonshineApi {}
unsafe impl Sync for MoonshineApi {}

impl MoonshineApi {
    fn load(lib_path: &Path, ort_path: Option<&Path>) -> std::result::Result<Self, AppError> {
        let ort_lib = if let Some(op) = ort_path {
            Some(unsafe { Library::new(op) }.map_err(|e| {
                AppError::Other(format!(
                    "Failed to load ONNX Runtime ({}): {e}",
                    op.display()
                ))
            })?)
        } else {
            None
        };
        let lib = unsafe { Library::new(lib_path) }.map_err(|e| {
            AppError::Other(format!(
                "Failed to load Moonshine library ({}): {e}",
                lib_path.display()
            ))
        })?;
        Ok(Self {
            _ort_lib: ort_lib,
            lib,
        })
    }

    fn err_str(&self, code: i32) -> String {
        unsafe {
            let Ok(sym) = self
                .lib
                .get::<FnErrorToString>(b"moonshine_error_to_string\0")
            else {
                return format!("code {code}");
            };
            let ptr = sym(code);
            if ptr.is_null() {
                format!("code {code}")
            } else {
                CStr::from_ptr(ptr).to_string_lossy().into_owned()
            }
        }
    }

    fn load_transcriber(&self, model_dir: &Path, arch: u32) -> std::result::Result<i32, AppError> {
        let dir_c = CString::new(model_dir.to_string_lossy().as_bytes())
            .map_err(|e| AppError::Other(e.to_string()))?;
        let opt_name = CString::new("max_tokens_per_second").unwrap();
        let opt_val = CString::new("6.5").unwrap();
        let opt = TranscriberOptionC {
            name: opt_name.as_ptr(),
            value: opt_val.as_ptr(),
        };
        unsafe {
            let sym = self
                .lib
                .get::<FnLoadTranscriberFromFiles>(b"moonshine_load_transcriber_from_files\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            let handle = sym(dir_c.as_ptr(), arch, &opt, 1, MOONSHINE_HEADER_VERSION);
            if handle < 0 {
                return Err(AppError::Other(format!(
                    "Moonshine failed to load model at {}: {}",
                    model_dir.display(),
                    self.err_str(handle)
                )));
            }
            if arch >= 2 {
                if let Ok(kt_sym) = self
                    .lib
                    .get::<FnSetKeyterms>(b"moonshine_transcriber_set_keyterms\0")
                {
                    if let Ok(terms_c) = CString::new(BIBLE_STREAM_KEYTERMS) {
                        let _ = kt_sym(handle, terms_c.as_ptr());
                    }
                }
            }
            Ok(handle)
        }
    }

    fn free_transcriber(&self, handle: i32) {
        unsafe {
            if let Ok(sym) = self
                .lib
                .get::<FnFreeTranscriber>(b"moonshine_free_transcriber\0")
            {
                sym(handle);
            }
        }
    }

    fn transcribe_batch(
        &self,
        handle: i32,
        audio_f32: &[f32],
        sample_rate: i32,
    ) -> std::result::Result<String, AppError> {
        let lines = self.transcribe_batch_lines(handle, audio_f32, sample_rate)?;
        Ok(lines
            .into_iter()
            .map(|l| l.text)
            .collect::<Vec<_>>()
            .join(" "))
    }

    fn transcribe_batch_lines(
        &self,
        handle: i32,
        audio_f32: &[f32],
        sample_rate: i32,
    ) -> std::result::Result<Vec<MoonshineTimedLine>, AppError> {
        let mut out_ptr: *const TranscriptC = std::ptr::null();
        unsafe {
            let sym = self
                .lib
                .get::<FnTranscribeWithoutStreaming>(b"moonshine_transcribe_without_streaming\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            let err = sym(
                handle,
                audio_f32.as_ptr(),
                audio_f32.len() as u64,
                sample_rate,
                0,
                &mut out_ptr,
            );
            if err != MOONSHINE_ERROR_NONE {
                return Err(AppError::Other(format!(
                    "Moonshine transcription failed: {}",
                    self.err_str(err)
                )));
            }
            Ok(collect_timed_lines(out_ptr))
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MoonshineTimedLine {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

unsafe fn collect_timed_lines(ptr: *const TranscriptC) -> Vec<MoonshineTimedLine> {
    if ptr.is_null() {
        return Vec::new();
    }
    let tr = &*ptr;
    if tr.lines.is_null() || tr.line_count == 0 {
        return Vec::new();
    }
    let lines = std::slice::from_raw_parts(tr.lines, tr.line_count as usize);
    lines
        .iter()
        .filter_map(|line| {
            if line.text.is_null() {
                return None;
            }
            let text = CStr::from_ptr(line.text)
                .to_string_lossy()
                .trim()
                .to_string();
            if text.is_empty() {
                return None;
            }
            let start_sec = f64::from(line.start_time.max(0.0));
            let end_sec = start_sec + f64::from(line.duration.max(0.05));
            Some(MoonshineTimedLine {
                start_sec,
                end_sec,
                text,
            })
        })
        .collect()
}

struct MoonshineState {
    api: Option<MoonshineApi>,
    lib_path: Option<PathBuf>,
    loaded_model_dir: Option<PathBuf>,
    loaded_arch: u32,
    transcriber_handle: Option<i32>,
    stream: Option<MoonshineStreamState>,
}

struct MoonshineStreamState {
    stream_handle: i32,
    stream_time_s: f64,
    last_update_time_s: f64,
    last_pass_s: f64,
    completed_ids: HashSet<u64>,
    last_interim: String,
}

static MOONSHINE_STATE: Lazy<Mutex<MoonshineState>> = Lazy::new(|| {
    Mutex::new(MoonshineState {
        api: None,
        lib_path: None,
        loaded_model_dir: None,
        loaded_arch: 0,
        transcriber_handle: None,
        stream: None,
    })
});

impl MoonshineState {
    fn ensure_api(
        &mut self,
        lib_path: &Path,
        ort_path: Option<&Path>,
    ) -> std::result::Result<&MoonshineApi, AppError> {
        if self.api.is_none() || self.lib_path.as_deref() != Some(lib_path) {
            if let (Some(api), Some(h)) = (&self.api, self.transcriber_handle.take()) {
                api.free_transcriber(h);
            }
            self.stream = None;
            self.loaded_model_dir = None;
            let api = MoonshineApi::load(lib_path, ort_path)?;
            self.api = Some(api);
            self.lib_path = Some(lib_path.to_path_buf());
        }
        Ok(self.api.as_ref().expect("api initialized"))
    }

    fn ensure_transcriber(
        &mut self,
        lib_path: &Path,
        ort_path: Option<&Path>,
        model_dir: &Path,
        arch: u32,
    ) -> std::result::Result<i32, AppError> {
        self.ensure_api(lib_path, ort_path)?;
        let matches = self.transcriber_handle.is_some()
            && self.loaded_model_dir.as_deref() == Some(model_dir)
            && self.loaded_arch == arch;
        if !matches {
            if let (Some(api), Some(old_h)) = (&self.api, self.transcriber_handle.take()) {
                if let Some(st) = self.stream.take() {
                    unsafe {
                        if let Ok(sym) = api.lib.get::<FnFreeStream>(b"moonshine_free_stream\0") {
                            let _ = sym(old_h, st.stream_handle);
                        }
                    }
                }
                api.free_transcriber(old_h);
            }
            let handle = self
                .api
                .as_ref()
                .expect("api initialized")
                .load_transcriber(model_dir, arch)?;
            self.transcriber_handle = Some(handle);
            self.loaded_model_dir = Some(model_dir.to_path_buf());
            self.loaded_arch = arch;
        }
        Ok(self.transcriber_handle.expect("handle loaded"))
    }
}

pub fn find_installed_moonshine_model(app: &AppHandle) -> Option<&'static MoonshineModelSpec> {
    find_moonshine_library(app)?;
    MOONSHINE_MODELS
        .iter()
        .find(|spec| moonshine_model_cached_bytes(app, spec) > 0)
}

pub fn transcribe_timed_lines_with_moonshine(
    app: &AppHandle,
    spec: &MoonshineModelSpec,
    audio_f32: &[f32],
    sample_rate: u32,
) -> std::result::Result<Vec<MoonshineTimedLine>, AppError> {
    let lib_path = find_moonshine_library(app)
        .ok_or_else(|| AppError::Other("Moonshine native library isn't installed yet.".into()))?;
    let ort_path = find_onnxruntime_library(app);
    let model_dir = moonshine_model_dir(app, spec)?;
    if !model_dir.join(spec.marker_file).is_file() {
        return Err(AppError::Other(format!(
            "Moonshine model {} isn't downloaded yet.",
            spec.id
        )));
    }
    let mut guard = MOONSHINE_STATE
        .lock()
        .map_err(|_| AppError::Other("Moonshine lock poisoned".into()))?;
    let handle = guard.ensure_transcriber(&lib_path, ort_path.as_deref(), &model_dir, spec.arch)?;
    let api = guard.api.as_ref().expect("api initialized");
    api.transcribe_batch_lines(handle, audio_f32, sample_rate as i32)
}

pub fn transcribe_pcm_with_moonshine(
    app: &AppHandle,
    spec: &MoonshineModelSpec,
    samples: &[i16],
    sample_rate: u32,
) -> std::result::Result<String, AppError> {
    let lib_path = find_moonshine_library(app)
        .ok_or_else(|| AppError::Other("Moonshine native library isn't installed yet.".into()))?;
    let ort_path = find_onnxruntime_library(app);
    let model_dir = moonshine_model_dir(app, spec)?;
    if !model_dir.join(spec.marker_file).is_file() {
        return Err(AppError::Other(format!(
            "Moonshine model {} isn't downloaded yet.",
            spec.id
        )));
    }

    let audio_f32: Vec<f32> = samples.iter().map(|&s| f32::from(s) / 32768.0).collect();
    let mut guard = MOONSHINE_STATE
        .lock()
        .map_err(|_| AppError::Other("Moonshine lock poisoned".into()))?;
    let handle = guard.ensure_transcriber(&lib_path, ort_path.as_deref(), &model_dir, spec.arch)?;
    let api = guard.api.as_ref().expect("api initialized");
    api.transcribe_batch(handle, &audio_f32, sample_rate as i32)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MoonshineTranscriptChunk {
    pub text: String,
    pub is_final: bool,
}

pub fn prewarm_moonshine_inner(
    app: &AppHandle,
    spec: &MoonshineModelSpec,
) -> std::result::Result<(), AppError> {
    let lib_path = find_moonshine_library(app)
        .ok_or_else(|| AppError::Other("Moonshine native library isn't installed yet.".into()))?;
    let ort_path = find_onnxruntime_library(app);
    let model_dir = moonshine_model_dir(app, spec)?;
    if !model_dir.join(spec.marker_file).is_file() {
        return Ok(());
    }
    let mut guard = MOONSHINE_STATE
        .lock()
        .map_err(|_| AppError::Other("Moonshine lock poisoned".into()))?;
    let _ = guard.ensure_transcriber(&lib_path, ort_path.as_deref(), &model_dir, spec.arch)?;
    Ok(())
}

pub fn start_moonshine_stream_inner(
    app: &AppHandle,
    spec: &MoonshineModelSpec,
) -> std::result::Result<(), AppError> {
    let lib_path = find_moonshine_library(app)
        .ok_or_else(|| AppError::Other("Moonshine native library isn't installed yet.".into()))?;
    let ort_path = find_onnxruntime_library(app);
    let model_dir = moonshine_model_dir(app, spec)?;
    if !model_dir.join(spec.marker_file).is_file() {
        return Err(AppError::Other(format!(
            "Moonshine model {} isn't downloaded yet.",
            spec.id
        )));
    }

    let mut guard = MOONSHINE_STATE
        .lock()
        .map_err(|_| AppError::Other("Moonshine lock poisoned".into()))?;
    let th = guard.ensure_transcriber(&lib_path, ort_path.as_deref(), &model_dir, spec.arch)?;
    if let Some(old) = guard.stream.take() {
        if let Some(api) = &guard.api {
            unsafe {
                if let Ok(stop_s) = api.lib.get::<FnStopStream>(b"moonshine_stop_stream\0") {
                    let _ = stop_s(th, old.stream_handle);
                }
                if let Ok(free_s) = api.lib.get::<FnFreeStream>(b"moonshine_free_stream\0") {
                    let _ = free_s(th, old.stream_handle);
                }
            }
        }
    }
    let api = guard.api.as_ref().expect("api initialized");

    let sh = unsafe {
        let create_s = api
            .lib
            .get::<FnCreateStream>(b"moonshine_create_stream\0")
            .map_err(|e| AppError::Other(e.to_string()))?;
        let sh = create_s(th, 0);
        if sh < 0 {
            return Err(AppError::Other(format!(
                "Couldn't create Moonshine stream: {}",
                api.err_str(sh)
            )));
        }
        let start_s = api
            .lib
            .get::<FnStartStream>(b"moonshine_start_stream\0")
            .map_err(|e| AppError::Other(e.to_string()))?;
        let err = start_s(th, sh);
        if err != MOONSHINE_ERROR_NONE {
            return Err(AppError::Other(format!(
                "Couldn't start Moonshine stream: {}",
                api.err_str(err)
            )));
        }
        sh
    };

    guard.stream = Some(MoonshineStreamState {
        stream_handle: sh,
        stream_time_s: 0.0,
        last_update_time_s: 0.0,
        last_pass_s: 0.0,
        completed_ids: HashSet::new(),
        last_interim: String::new(),
    });
    Ok(())
}

pub fn push_moonshine_audio_inner(
    app: &AppHandle,
    samples: &[i16],
    sample_rate: u32,
) -> std::result::Result<Vec<MoonshineTranscriptChunk>, AppError> {
    if samples.is_empty() {
        return Ok(Vec::new());
    }
    let audio_f32: Vec<f32> = samples.iter().map(|&s| f32::from(s) / 32768.0).collect();
    let mut guard = MOONSHINE_STATE
        .lock()
        .map_err(|_| AppError::Other("Moonshine lock poisoned".into()))?;
    let th = guard
        .transcriber_handle
        .ok_or_else(|| AppError::Other("Moonshine transcriber isn't started".into()))?;

    let api = guard
        .api
        .as_ref()
        .ok_or_else(|| AppError::Other("Moonshine runtime isn't loaded".into()))?;
    let sh = guard
        .stream
        .as_ref()
        .ok_or_else(|| AppError::Other("Moonshine stream isn't active".into()))?
        .stream_handle;

    unsafe {
        let add_s = api
            .lib
            .get::<FnAddAudioToStream>(b"moonshine_transcribe_add_audio_to_stream\0")
            .map_err(|e| AppError::Other(e.to_string()))?;
        let err = add_s(
            th,
            sh,
            audio_f32.as_ptr(),
            audio_f32.len() as u64,
            sample_rate as i32,
            0,
        );
        if err != MOONSHINE_ERROR_NONE {
            return Err(AppError::Other(format!(
                "Moonshine add_audio failed: {}",
                api.err_str(err)
            )));
        }
    }

    let delta_s = audio_f32.len() as f64 / f64::from(sample_rate.max(1));
    let should_transcribe = {
        let st = guard.stream.as_mut().expect("stream active");
        st.stream_time_s += delta_s;
        let needed = st.last_pass_s.clamp(0.32, 3.2);
        st.stream_time_s - st.last_update_time_s >= needed
    };
    if !should_transcribe {
        return Ok(Vec::new());
    }

    let t0 = Instant::now();
    let mut out_ptr: *const TranscriptC = std::ptr::null();
    let err = unsafe {
        let tr_s = guard
            .api
            .as_ref()
            .expect("api")
            .lib
            .get::<FnTranscribeStream>(b"moonshine_transcribe_stream\0")
            .map_err(|e| AppError::Other(e.to_string()))?;
        tr_s(th, sh, 0, &mut out_ptr)
    };
    let elapsed_s = t0.elapsed().as_secs_f64();
    if err != MOONSHINE_ERROR_NONE {
        let msg = guard.api.as_ref().expect("api").err_str(err);
        return Err(AppError::Other(format!("Moonshine stream error: {msg}")));
    }

    let st = guard.stream.as_mut().expect("stream active");
    st.last_update_time_s = st.stream_time_s;
    st.last_pass_s = elapsed_s;
    let chunks = unsafe { extract_stream_chunks(out_ptr, st, false) };
    for c in &chunks {
        let _ = app.emit("local-moonshine-transcript", c);
    }
    Ok(chunks)
}

pub fn stop_moonshine_stream_inner(
    app: &AppHandle,
) -> std::result::Result<Vec<MoonshineTranscriptChunk>, AppError> {
    let mut guard = MOONSHINE_STATE
        .lock()
        .map_err(|_| AppError::Other("Moonshine lock poisoned".into()))?;
    let Some(mut st) = guard.stream.take() else {
        return Ok(Vec::new());
    };
    let Some(th) = guard.transcriber_handle else {
        return Ok(Vec::new());
    };
    let Some(api) = &guard.api else {
        return Ok(Vec::new());
    };

    let mut chunks = Vec::new();
    unsafe {
        if let Ok(stop_s) = api.lib.get::<FnStopStream>(b"moonshine_stop_stream\0") {
            let _ = stop_s(th, st.stream_handle);
        }
        if let Ok(tr_s) = api
            .lib
            .get::<FnTranscribeStream>(b"moonshine_transcribe_stream\0")
        {
            let mut out_ptr: *const TranscriptC = std::ptr::null();
            if tr_s(th, st.stream_handle, 0, &mut out_ptr) == MOONSHINE_ERROR_NONE {
                chunks = extract_stream_chunks(out_ptr, &mut st, true);
            }
        }
        if let Ok(free_s) = api.lib.get::<FnFreeStream>(b"moonshine_free_stream\0") {
            let _ = free_s(th, st.stream_handle);
        }
    }

    for c in &chunks {
        let _ = app.emit("local-moonshine-transcript", c);
    }
    Ok(chunks)
}

unsafe fn extract_stream_chunks(
    ptr: *const TranscriptC,
    st: &mut MoonshineStreamState,
    flushing: bool,
) -> Vec<MoonshineTranscriptChunk> {
    if ptr.is_null() {
        return Vec::new();
    }
    let tr = &*ptr;
    if tr.lines.is_null() || tr.line_count == 0 {
        return Vec::new();
    }
    let lines = std::slice::from_raw_parts(tr.lines, tr.line_count as usize);
    let mut out = Vec::new();

    for line in lines {
        if line.text.is_null() {
            continue;
        }
        let text = CStr::from_ptr(line.text)
            .to_string_lossy()
            .trim()
            .to_string();
        if text.is_empty() {
            continue;
        }
        let complete = line.is_complete != 0 || flushing;
        if complete {
            if st.completed_ids.insert(line.id) {
                st.last_interim.clear();
                out.push(MoonshineTranscriptChunk {
                    text,
                    is_final: true,
                });
            }
        } else if (line.has_text_changed != 0 || text != st.last_interim) && text != st.last_interim
        {
            st.last_interim = text.clone();
            out.push(MoonshineTranscriptChunk {
                text,
                is_final: false,
            });
        }
    }
    out
}

/// Transcribes recordings outside the app, for the timing pack builder.
#[cfg(test)]
pub(super) struct BatchTranscriber {
    api: MoonshineApi,
    handle: i32,
}

#[cfg(test)]
impl BatchTranscriber {
    pub(super) fn open(stt_dir: &Path) -> Self {
        let spec = &MOONSHINE_MODELS[0];
        let lib_dir = stt_dir.join("moonshine");
        let ort = std::fs::read_dir(&lib_dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.to_string_lossy().contains("onnxruntime"));
        let api = MoonshineApi::load(&lib_dir.join("libmoonshine.dylib"), ort.as_deref()).unwrap();
        let handle = api
            .load_transcriber(&stt_dir.join("models").join(spec.dir_name), spec.arch)
            .unwrap();
        Self { api, handle }
    }

    pub(super) fn lines(
        &self,
        pcm_16k: &[f32],
    ) -> std::result::Result<Vec<MoonshineTimedLine>, AppError> {
        self.api
            .transcribe_batch_lines(self.handle, pcm_16k, 16_000)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn c_abi_struct_sizes_match_moonshine_c_header_on_64bit() {
        if std::mem::size_of::<usize>() == 8 {
            assert_eq!(std::mem::size_of::<TranscriptWordC>(), 24);
            assert_eq!(std::mem::size_of::<SpeakerSpanC>(), 40);
            assert_eq!(std::mem::size_of::<TranscriptLineC>(), 88);
            assert_eq!(std::mem::size_of::<TranscriptC>(), 16);
        }
    }

    #[test]
    fn moonshine_catalog_entries_are_valid() {
        assert!(is_moonshine_model("moonshine-base-en"));
        assert!(is_moonshine_model("moonshine-small-streaming-en"));
        assert!(is_moonshine_model("moonshine-medium-streaming-en"));
        assert!(!is_moonshine_model("tiny.en-q5_1"));
    }
}
