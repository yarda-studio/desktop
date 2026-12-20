//! Native Rust FFI integration for NVIDIA Nemotron Speech Streaming 0.6B via `sherpa-onnx` C-API.
//!
//! Dynamically loads prebuilt `libsherpa-onnx-c-api` (+ ONNX Runtime) via `libloading`
//! so Yarda has zero compile-time C++ build dependencies and can download the runtime
//! and INT8 model on demand into `<app data>/stt/sherpa-onnx/`.

use crate::commands::moonshine::{
    build_download_client, download_to_file_with_progress, emit_stt_download_progress,
    LocalSttDownloadProgress, MoonshineTranscriptChunk,
};
use crate::types::AppError;
use bzip2::read::BzDecoder;
use libloading::Library;
use once_cell::sync::Lazy;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_void};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

pub const NEMOTRON_RUNTIME_VERSION: &str = "2.0.3";
const RUNTIME_VERSION_FILE: &str = "runtime_version.txt";

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const SHERPA_LIB_URL: Option<&str> = Some(
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-osx-arm64-shared-no-tts-lib.tar.bz2",
);
#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
const SHERPA_LIB_URL: Option<&str> = Some(
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-osx-x64-shared-no-tts-lib.tar.bz2",
);
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const SHERPA_LIB_URL: Option<&str> = Some(
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-win-x64-shared-MD-Release-no-tts-lib.tar.bz2",
);
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const SHERPA_LIB_URL: Option<&str> = Some(
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-linux-x64-shared-no-tts-lib.tar.bz2",
);
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "macos", target_arch = "x86_64"),
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "linux", target_arch = "x86_64")
)))]
const SHERPA_LIB_URL: Option<&str> = None;

#[derive(Debug, Clone, Copy)]
pub struct NemotronModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub dir_name: &'static str,
    pub approx_mb: u32,
    pub base_url: &'static str,
    pub files: &'static [&'static str],
    pub marker_file: &'static str,
}

const NEMOTRON_INT8_FILES: &[&str] = &[
    "encoder.int8.onnx",
    "decoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
];

pub const NEMOTRON_MODELS: &[NemotronModelSpec] = &[NemotronModelSpec {
    id: "nemotron-speech-streaming-en-0.6b-560ms",
    label: "NVIDIA Nemotron Streaming 0.6B (560ms)",
    dir_name: "nemotron-speech-streaming-en-0.6b-560ms",
    approx_mb: 662,
    base_url: "https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25/resolve/main",
    files: NEMOTRON_INT8_FILES,
    marker_file: "encoder.int8.onnx",
}];

pub fn nemotron_model_spec(id: &str) -> Option<&'static NemotronModelSpec> {
    let trimmed = id.trim();
    NEMOTRON_MODELS
        .iter()
        .find(|m| m.id.eq_ignore_ascii_case(trimmed))
}

pub fn is_nemotron_model(id: &str) -> bool {
    nemotron_model_spec(id).is_some()
}

pub fn nemotron_platform_supported() -> bool {
    SHERPA_LIB_URL.is_some()
}

pub fn nemotron_runtime_dir(app: &AppHandle) -> std::result::Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))?
        .join("stt")
        .join("sherpa-onnx")
        .join("runtime");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn nemotron_models_root(app: &AppHandle) -> std::result::Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(e.to_string()))?
        .join("stt")
        .join("sherpa-onnx")
        .join("models");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn nemotron_model_dir(
    app: &AppHandle,
    spec: &NemotronModelSpec,
) -> std::result::Result<PathBuf, AppError> {
    let dir = nemotron_models_root(app)?.join(spec.dir_name);
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn nemotron_model_cached_bytes(app: &AppHandle, spec: &NemotronModelSpec) -> u64 {
    let Ok(dir) = nemotron_model_dir(app, spec) else {
        return 0;
    };
    if !dir.join(spec.marker_file).is_file() || !dir.join("tokens.txt").is_file() {
        return 0;
    }
    spec.files
        .iter()
        .filter_map(|f| std::fs::metadata(dir.join(f)).ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

fn sherpa_lib_filename() -> &'static str {
    if cfg!(target_os = "windows") {
        "sherpa-onnx-c-api.dll"
    } else if cfg!(target_os = "macos") {
        "libsherpa-onnx-c-api.dylib"
    } else {
        "libsherpa-onnx-c-api.so"
    }
}

pub fn find_nemotron_library(app: &AppHandle) -> Option<PathBuf> {
    let fname = sherpa_lib_filename();
    if let Ok(rt) = nemotron_runtime_dir(app) {
        let p = rt.join(fname);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let p = parent.join(fname);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

pub fn find_installed_nemotron_model(app: &AppHandle) -> Option<&'static NemotronModelSpec> {
    find_nemotron_library(app)?;
    NEMOTRON_MODELS
        .iter()
        .find(|spec| nemotron_model_cached_bytes(app, spec) > 0)
}

pub fn clear_nemotron_cache(app: &AppHandle) -> std::result::Result<(), AppError> {
    let _ = stop_nemotron_stream_inner(app);
    if let Ok(root) = nemotron_models_root(app) {
        if root.exists() {
            let _ = std::fs::remove_dir_all(&root);
        }
    }
    Ok(())
}

pub fn ensure_nemotron_runtime_installed(
    app: &AppHandle,
    progress_model_id: &str,
) -> std::result::Result<PathBuf, AppError> {
    if let Some(path) = find_nemotron_library(app) {
        let rt_dir = nemotron_runtime_dir(app)?;
        let installed_ver = std::fs::read_to_string(rt_dir.join(RUNTIME_VERSION_FILE))
            .ok()
            .map(|s| s.trim().to_string());
        if installed_ver.as_deref() == Some(NEMOTRON_RUNTIME_VERSION) {
            return Ok(path);
        }
    }

    let url = SHERPA_LIB_URL.ok_or_else(|| {
        AppError::Other(
            "Nemotron native streaming runtime is not packaged for this platform.".into(),
        )
    })?;

    let rt_dir = nemotron_runtime_dir(app)?;
    let archive_dest = rt_dir.join("sherpa-onnx-runtime.tar.bz2");
    let client = build_download_client("Yarda/0.7 (Sherpa-ONNX Nemotron Downloader)")?;

    emit_stt_download_progress(
        app,
        LocalSttDownloadProgress {
            model_id: progress_model_id.into(),
            status: "downloading".into(),
            phase: "Downloading Sherpa-ONNX streaming runtime...".into(),
            downloaded_bytes: 0,
            total_bytes: 9_000_000,
            percent: 0,
            file_index: 1,
            total_files: 1,
            error: None,
        },
    );

    download_to_file_with_progress(
        &client,
        url,
        &archive_dest,
        "sherpa-onnx runtime",
        100_000,
        |dl, total| {
            let est_total = total.max(dl).max(9_000_000);
            let pct = ((dl as f64 / est_total as f64) * 100.0)
                .round()
                .clamp(0.0, 99.0) as u8;
            emit_stt_download_progress(
                app,
                LocalSttDownloadProgress {
                    model_id: progress_model_id.into(),
                    status: "downloading".into(),
                    phase: "Downloading Sherpa-ONNX streaming runtime...".into(),
                    downloaded_bytes: dl,
                    total_bytes: est_total,
                    percent: pct,
                    file_index: 1,
                    total_files: 1,
                    error: None,
                },
            );
        },
    )?;

    emit_stt_download_progress(
        app,
        LocalSttDownloadProgress {
            model_id: progress_model_id.into(),
            status: "extracting".into(),
            phase: "Installing Sherpa-ONNX native libraries...".into(),
            downloaded_bytes: 0,
            total_bytes: 0,
            percent: 100,
            file_index: 1,
            total_files: 1,
            error: None,
        },
    );

    let extract_res = (|| -> std::result::Result<bool, AppError> {
        let file = std::fs::File::open(&archive_dest)?;
        let bz = BzDecoder::new(file);
        let mut archive = tar::Archive::new(bz);
        let entries = archive
            .entries()
            .map_err(|e| AppError::Other(format!("Failed to read sherpa-onnx archive: {e}")))?;

        let mut extracted_any = false;
        for entry_res in entries {
            let mut entry = entry_res
                .map_err(|e| AppError::Other(format!("Corrupt sherpa-onnx entry: {e}")))?;
            if entry.header().entry_type().is_dir() {
                continue;
            }
            let Ok(path) = entry.path() else {
                continue;
            };
            let Some(fname) = path.file_name().map(|n| n.to_os_string()) else {
                continue;
            };
            let lower = fname.to_string_lossy().to_ascii_lowercase();
            let is_shared_lib =
                lower.ends_with(".dylib") || lower.ends_with(".dll") || lower.contains(".so");
            if !is_shared_lib {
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
    let _ = std::fs::remove_file(&archive_dest);

    if !extract_res? {
        return Err(AppError::Other(
            "Sherpa-ONNX package did not contain expected native libraries.".into(),
        ));
    }

    let _ = std::fs::write(rt_dir.join(RUNTIME_VERSION_FILE), NEMOTRON_RUNTIME_VERSION);

    find_nemotron_library(app).ok_or_else(|| {
        AppError::Other("Sherpa-ONNX shared library wasn't found after installation.".into())
    })
}

pub fn download_nemotron_model_sync(
    app: &AppHandle,
    spec: &NemotronModelSpec,
) -> std::result::Result<(), AppError> {
    let dest_dir = nemotron_model_dir(app, spec)?;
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

    let client = build_download_client("Yarda/0.7 (Nemotron Model Downloader)")?;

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

// ---------------------------------------------------------------------------
// Sherpa-ONNX C-API v2.0.3 FFI structs & dynamic loader
// ---------------------------------------------------------------------------

#[repr(C)]
struct SherpaOnnxOnlineTransducerModelConfig {
    encoder: *const c_char,
    decoder: *const c_char,
    joiner: *const c_char,
}

#[repr(C)]
struct SherpaOnnxOnlineParaformerModelConfig {
    encoder: *const c_char,
    decoder: *const c_char,
}

#[repr(C)]
struct SherpaOnnxOnlineZipformer2CtcModelConfig {
    model: *const c_char,
}

#[repr(C)]
struct SherpaOnnxOnlineNemoCtcModelConfig {
    model: *const c_char,
}

#[repr(C)]
struct SherpaOnnxOnlineToneCtcModelConfig {
    model: *const c_char,
}

#[repr(C)]
struct SherpaOnnxOnlineModelConfig {
    transducer: SherpaOnnxOnlineTransducerModelConfig,
    paraformer: SherpaOnnxOnlineParaformerModelConfig,
    zipformer2_ctc: SherpaOnnxOnlineZipformer2CtcModelConfig,
    tokens: *const c_char,
    num_threads: i32,
    provider: *const c_char,
    debug: i32,
    model_type: *const c_char,
    modeling_unit: *const c_char,
    bpe_vocab: *const c_char,
    tokens_buf: *const c_char,
    tokens_buf_size: i32,
    nemo_ctc: SherpaOnnxOnlineNemoCtcModelConfig,
    t_one_ctc: SherpaOnnxOnlineToneCtcModelConfig,
}

#[repr(C)]
struct SherpaOnnxFeatureConfig {
    sample_rate: i32,
    feature_dim: i32,
}

#[repr(C)]
struct SherpaOnnxOnlineCtcFstDecoderConfig {
    graph: *const c_char,
    max_active: i32,
}

#[repr(C)]
struct SherpaOnnxHomophoneReplacerConfig {
    dict_dir: *const c_char,
    lexicon: *const c_char,
    rule_fsts: *const c_char,
}

#[repr(C)]
struct SherpaOnnxOnlineRecognizerConfig {
    feat_config: SherpaOnnxFeatureConfig,
    model_config: SherpaOnnxOnlineModelConfig,
    decoding_method: *const c_char,
    max_active_paths: i32,
    enable_endpoint: i32,
    rule1_min_trailing_silence: f32,
    rule2_min_trailing_silence: f32,
    rule3_min_utterance_length: f32,
    hotwords_file: *const c_char,
    hotwords_score: f32,
    ctc_fst_decoder_config: SherpaOnnxOnlineCtcFstDecoderConfig,
    rule_fsts: *const c_char,
    rule_fars: *const c_char,
    blank_penalty: f32,
    hotwords_buf: *const c_char,
    hotwords_buf_size: i32,
    hr: SherpaOnnxHomophoneReplacerConfig,
}

#[repr(C)]
struct SherpaOnnxOnlineRecognizerResult {
    text: *const c_char,
    tokens: *const c_char,
    tokens_arr: *const *const c_char,
    timestamps: *mut f32,
    count: i32,
    json: *const c_char,
}

type FnCreateOnlineRecognizer =
    unsafe extern "C" fn(*const SherpaOnnxOnlineRecognizerConfig) -> *const c_void;
type FnDestroyOnlineRecognizer = unsafe extern "C" fn(*const c_void);
type FnCreateOnlineStream = unsafe extern "C" fn(*const c_void) -> *const c_void;
type FnDestroyOnlineStream = unsafe extern "C" fn(*const c_void);
type FnAcceptWaveform = unsafe extern "C" fn(*const c_void, i32, *const f32, i32);
type FnIsStreamReady = unsafe extern "C" fn(*const c_void, *const c_void) -> i32;
type FnDecodeStream = unsafe extern "C" fn(*const c_void, *const c_void);
type FnGetStreamResult =
    unsafe extern "C" fn(*const c_void, *const c_void) -> *const SherpaOnnxOnlineRecognizerResult;
type FnDestroyResult = unsafe extern "C" fn(*const SherpaOnnxOnlineRecognizerResult);
type FnStreamReset = unsafe extern "C" fn(*const c_void, *const c_void);
type FnStreamInputFinished = unsafe extern "C" fn(*const c_void);
type FnStreamIsEndpoint = unsafe extern "C" fn(*const c_void, *const c_void) -> i32;

struct SherpaOnnxApi {
    // Keep companion runtime libraries (libonnxruntime, libsherpa-onnx-cxx-api) loaded first.
    _dep_libs: Vec<Library>,
    lib: Library,
}

unsafe impl Send for SherpaOnnxApi {}
unsafe impl Sync for SherpaOnnxApi {}

impl SherpaOnnxApi {
    fn load(lib_path: &Path) -> std::result::Result<Self, AppError> {
        let mut dep_libs = Vec::new();
        if let Some(dir) = lib_path.parent() {
            if let Ok(entries) = std::fs::read_dir(dir) {
                let mut paths: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.is_file() && p != lib_path)
                    .collect();
                // Load onnxruntime before c-api/cxx-api companions.
                paths.sort_by_key(|p| {
                    let name = p
                        .file_name()
                        .map(|n| n.to_string_lossy().to_ascii_lowercase())
                        .unwrap_or_default();
                    if name.contains("onnxruntime") {
                        0
                    } else if name.contains("cxx-api") {
                        1
                    } else {
                        2
                    }
                });
                for p in paths {
                    let name = p
                        .file_name()
                        .map(|n| n.to_string_lossy().to_ascii_lowercase())
                        .unwrap_or_default();
                    let is_shared =
                        name.ends_with(".dylib") || name.ends_with(".dll") || name.contains(".so");
                    if !is_shared {
                        continue;
                    }
                    if let Ok(dep) = unsafe { Library::new(&p) } {
                        dep_libs.push(dep);
                    }
                }
            }
        }

        let lib = unsafe { Library::new(lib_path) }.map_err(|e| {
            AppError::Other(format!(
                "Failed to load Sherpa-ONNX library ({}): {e}",
                lib_path.display()
            ))
        })?;
        Ok(Self {
            _dep_libs: dep_libs,
            lib,
        })
    }

    fn create_recognizer(&self, model_dir: &Path) -> std::result::Result<*const c_void, AppError> {
        let encoder_c = path_cstr(&model_dir.join("encoder.int8.onnx"))?;
        let decoder_c = path_cstr(&model_dir.join("decoder.int8.onnx"))?;
        let joiner_c = path_cstr(&model_dir.join("joiner.int8.onnx"))?;
        let tokens_c = path_cstr(&model_dir.join("tokens.txt"))?;
        let provider_c = CString::new("cpu").unwrap();
        let model_type_c = CString::new("nemotron").unwrap();
        let decoding_c = CString::new("greedy_search").unwrap();
        let empty_c = CString::new("").unwrap();

        let num_threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 4) as i32)
            .unwrap_or(2);

        let config = SherpaOnnxOnlineRecognizerConfig {
            feat_config: SherpaOnnxFeatureConfig {
                sample_rate: 16000,
                feature_dim: 128,
            },
            model_config: SherpaOnnxOnlineModelConfig {
                transducer: SherpaOnnxOnlineTransducerModelConfig {
                    encoder: encoder_c.as_ptr(),
                    decoder: decoder_c.as_ptr(),
                    joiner: joiner_c.as_ptr(),
                },
                paraformer: SherpaOnnxOnlineParaformerModelConfig {
                    encoder: std::ptr::null(),
                    decoder: std::ptr::null(),
                },
                zipformer2_ctc: SherpaOnnxOnlineZipformer2CtcModelConfig {
                    model: std::ptr::null(),
                },
                tokens: tokens_c.as_ptr(),
                num_threads,
                provider: provider_c.as_ptr(),
                debug: 0,
                model_type: model_type_c.as_ptr(),
                modeling_unit: empty_c.as_ptr(),
                bpe_vocab: empty_c.as_ptr(),
                tokens_buf: std::ptr::null(),
                tokens_buf_size: 0,
                nemo_ctc: SherpaOnnxOnlineNemoCtcModelConfig {
                    model: std::ptr::null(),
                },
                t_one_ctc: SherpaOnnxOnlineToneCtcModelConfig {
                    model: std::ptr::null(),
                },
            },
            decoding_method: decoding_c.as_ptr(),
            max_active_paths: 4,
            enable_endpoint: 1,
            rule1_min_trailing_silence: 1.6,
            rule2_min_trailing_silence: 0.8,
            rule3_min_utterance_length: 20.0,
            hotwords_file: empty_c.as_ptr(),
            hotwords_score: 1.5,
            ctc_fst_decoder_config: SherpaOnnxOnlineCtcFstDecoderConfig {
                graph: empty_c.as_ptr(),
                max_active: 3000,
            },
            rule_fsts: empty_c.as_ptr(),
            rule_fars: empty_c.as_ptr(),
            blank_penalty: 0.0,
            hotwords_buf: std::ptr::null(),
            hotwords_buf_size: 0,
            hr: SherpaOnnxHomophoneReplacerConfig {
                dict_dir: empty_c.as_ptr(),
                lexicon: empty_c.as_ptr(),
                rule_fsts: empty_c.as_ptr(),
            },
        };

        let ptr = unsafe {
            let sym = self
                .lib
                .get::<FnCreateOnlineRecognizer>(b"SherpaOnnxCreateOnlineRecognizer\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            sym(&config)
        };
        if ptr.is_null() {
            return Err(AppError::Other(format!(
                "Sherpa-ONNX failed to load Nemotron model from {}",
                model_dir.display()
            )));
        }
        Ok(ptr)
    }

    fn destroy_recognizer(&self, recognizer: *const c_void) {
        if recognizer.is_null() {
            return;
        }
        unsafe {
            if let Ok(sym) = self
                .lib
                .get::<FnDestroyOnlineRecognizer>(b"SherpaOnnxDestroyOnlineRecognizer\0")
            {
                sym(recognizer);
            }
        }
    }

    fn create_stream(
        &self,
        recognizer: *const c_void,
    ) -> std::result::Result<*const c_void, AppError> {
        let ptr = unsafe {
            let sym = self
                .lib
                .get::<FnCreateOnlineStream>(b"SherpaOnnxCreateOnlineStream\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            sym(recognizer)
        };
        if ptr.is_null() {
            return Err(AppError::Other("Failed to create Nemotron stream.".into()));
        }
        Ok(ptr)
    }

    fn destroy_stream(&self, stream: *const c_void) {
        if stream.is_null() {
            return;
        }
        unsafe {
            if let Ok(sym) = self
                .lib
                .get::<FnDestroyOnlineStream>(b"SherpaOnnxDestroyOnlineStream\0")
            {
                sym(stream);
            }
        }
    }

    fn decode_available(
        &self,
        recognizer: *const c_void,
        stream: *const c_void,
    ) -> std::result::Result<(), AppError> {
        unsafe {
            let is_ready = self
                .lib
                .get::<FnIsStreamReady>(b"SherpaOnnxIsOnlineStreamReady\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            let decode = self
                .lib
                .get::<FnDecodeStream>(b"SherpaOnnxDecodeOnlineStream\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            while is_ready(recognizer, stream) != 0 {
                decode(recognizer, stream);
            }
        }
        Ok(())
    }

    fn get_text(
        &self,
        recognizer: *const c_void,
        stream: *const c_void,
    ) -> std::result::Result<String, AppError> {
        unsafe {
            let get_res = self
                .lib
                .get::<FnGetStreamResult>(b"SherpaOnnxGetOnlineStreamResult\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            let destroy_res = self
                .lib
                .get::<FnDestroyResult>(b"SherpaOnnxDestroyOnlineRecognizerResult\0")
                .map_err(|e| AppError::Other(e.to_string()))?;

            let res_ptr = get_res(recognizer, stream);
            if res_ptr.is_null() {
                return Ok(String::new());
            }
            let text = if (*res_ptr).text.is_null() {
                String::new()
            } else {
                CStr::from_ptr((*res_ptr).text)
                    .to_string_lossy()
                    .trim()
                    .to_string()
            };
            destroy_res(res_ptr);
            Ok(text)
        }
    }
}

fn path_cstr(p: &Path) -> std::result::Result<CString, AppError> {
    CString::new(p.to_string_lossy().as_bytes()).map_err(|e| AppError::Other(e.to_string()))
}

struct NemotronStreamState {
    stream: *const c_void,
    last_interim: String,
}

#[derive(Default)]
struct NemotronRuntimeState {
    api: Option<SherpaOnnxApi>,
    lib_path: Option<PathBuf>,
    recognizer: Option<*const c_void>,
    loaded_model_dir: Option<PathBuf>,
    stream: Option<NemotronStreamState>,
}

// SherpaOnnx pointers are only accessed inside this Mutex.
unsafe impl Send for NemotronRuntimeState {}

static NEMOTRON_STATE: Lazy<Mutex<NemotronRuntimeState>> =
    Lazy::new(|| Mutex::new(NemotronRuntimeState::default()));

impl NemotronRuntimeState {
    fn ensure_recognizer(
        &mut self,
        lib_path: &Path,
        model_dir: &Path,
    ) -> std::result::Result<*const c_void, AppError> {
        if self.api.is_none() || self.lib_path.as_deref() != Some(lib_path) {
            if let (Some(api), Some(st)) = (&self.api, self.stream.take()) {
                api.destroy_stream(st.stream);
            }
            if let (Some(api), Some(rec)) = (&self.api, self.recognizer.take()) {
                api.destroy_recognizer(rec);
            }
            self.loaded_model_dir = None;
            let api = SherpaOnnxApi::load(lib_path)?;
            self.api = Some(api);
            self.lib_path = Some(lib_path.to_path_buf());
        }

        let matches =
            self.recognizer.is_some() && self.loaded_model_dir.as_deref() == Some(model_dir);
        if !matches {
            if let (Some(api), Some(st)) = (&self.api, self.stream.take()) {
                api.destroy_stream(st.stream);
            }
            if let (Some(api), Some(rec)) = (&self.api, self.recognizer.take()) {
                api.destroy_recognizer(rec);
            }
            let api = self.api.as_ref().expect("api initialized");
            let rec = api.create_recognizer(model_dir)?;
            self.recognizer = Some(rec);
            self.loaded_model_dir = Some(model_dir.to_path_buf());
        }

        Ok(self.recognizer.expect("recognizer loaded"))
    }
}

pub fn has_active_nemotron_stream() -> bool {
    NEMOTRON_STATE
        .lock()
        .map(|g| g.stream.is_some())
        .unwrap_or(false)
}

pub fn resample_i16_to_16k_f32(samples: &[i16], sample_rate: u32) -> Vec<f32> {
    if samples.is_empty() {
        return Vec::new();
    }
    if sample_rate == 16_000 || sample_rate == 0 {
        return samples.iter().map(|&s| f32::from(s) / 32768.0).collect();
    }
    let ratio = 16_000.0_f64 / f64::from(sample_rate);
    let out_len = ((samples.len() as f64) * ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let src_pos = (i as f64) / ratio;
        let idx = (src_pos.floor() as usize).min(samples.len() - 1);
        let next = (idx + 1).min(samples.len() - 1);
        let frac = (src_pos - idx as f64) as f32;
        let a = f32::from(samples[idx]) / 32768.0;
        let b = f32::from(samples[next]) / 32768.0;
        out.push(a + (b - a) * frac);
    }
    out
}

pub fn prewarm_nemotron_inner(
    app: &AppHandle,
    spec: &NemotronModelSpec,
) -> std::result::Result<(), AppError> {
    let lib_path = find_nemotron_library(app)
        .ok_or_else(|| AppError::Other("Sherpa-ONNX native library isn't installed yet.".into()))?;
    let model_dir = nemotron_model_dir(app, spec)?;
    if !model_dir.join(spec.marker_file).is_file() {
        return Ok(());
    }
    let mut guard = NEMOTRON_STATE
        .lock()
        .map_err(|_| AppError::Other("Nemotron lock poisoned".into()))?;
    let _ = guard.ensure_recognizer(&lib_path, &model_dir)?;
    Ok(())
}

pub fn start_nemotron_stream_inner(
    app: &AppHandle,
    spec: &NemotronModelSpec,
) -> std::result::Result<(), AppError> {
    let lib_path = find_nemotron_library(app)
        .ok_or_else(|| AppError::Other("Sherpa-ONNX native library isn't installed yet.".into()))?;
    let model_dir = nemotron_model_dir(app, spec)?;
    if !model_dir.join(spec.marker_file).is_file() {
        return Err(AppError::Other(format!(
            "Nemotron model {} isn't downloaded yet.",
            spec.id
        )));
    }

    let mut guard = NEMOTRON_STATE
        .lock()
        .map_err(|_| AppError::Other("Nemotron lock poisoned".into()))?;
    let rec = guard.ensure_recognizer(&lib_path, &model_dir)?;
    if let Some(old) = guard.stream.take() {
        if let Some(api) = &guard.api {
            api.destroy_stream(old.stream);
        }
    }
    let stream = guard
        .api
        .as_ref()
        .expect("api initialized")
        .create_stream(rec)?;
    guard.stream = Some(NemotronStreamState {
        stream,
        last_interim: String::new(),
    });
    Ok(())
}

pub fn push_nemotron_audio_inner(
    app: &AppHandle,
    samples: &[i16],
    sample_rate: u32,
) -> std::result::Result<Vec<MoonshineTranscriptChunk>, AppError> {
    if samples.is_empty() {
        return Ok(Vec::new());
    }
    let audio_16k = resample_i16_to_16k_f32(samples, sample_rate);
    let mut guard = NEMOTRON_STATE
        .lock()
        .map_err(|_| AppError::Other("Nemotron lock poisoned".into()))?;
    let rec = guard
        .recognizer
        .ok_or_else(|| AppError::Other("Nemotron recognizer isn't started".into()))?;
    let stream_ptr = guard
        .stream
        .as_ref()
        .ok_or_else(|| AppError::Other("Nemotron stream isn't active".into()))?
        .stream;

    let (text, is_endpoint) = {
        let api = guard
            .api
            .as_ref()
            .ok_or_else(|| AppError::Other("Sherpa-ONNX runtime isn't loaded".into()))?;
        unsafe {
            let accept = api
                .lib
                .get::<FnAcceptWaveform>(b"SherpaOnnxOnlineStreamAcceptWaveform\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            accept(
                stream_ptr,
                16_000,
                audio_16k.as_ptr(),
                audio_16k.len() as i32,
            );
        }
        api.decode_available(rec, stream_ptr)?;
        let text = api.get_text(rec, stream_ptr)?;
        let is_endpoint = unsafe {
            let ep = api
                .lib
                .get::<FnStreamIsEndpoint>(b"SherpaOnnxOnlineStreamIsEndpoint\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            ep(rec, stream_ptr) != 0
        };
        if is_endpoint {
            unsafe {
                if let Ok(reset) = api
                    .lib
                    .get::<FnStreamReset>(b"SherpaOnnxOnlineStreamReset\0")
                {
                    reset(rec, stream_ptr);
                }
            }
        }
        (text, is_endpoint)
    };

    let mut chunks = Vec::new();
    let st = guard.stream.as_mut().expect("stream active");
    if is_endpoint {
        let final_text = if text.is_empty() {
            std::mem::take(&mut st.last_interim)
        } else {
            st.last_interim.clear();
            text
        };
        if !final_text.is_empty() {
            chunks.push(MoonshineTranscriptChunk {
                text: final_text,
                is_final: true,
            });
        }
    } else if !text.is_empty() && text != st.last_interim {
        st.last_interim = text.clone();
        chunks.push(MoonshineTranscriptChunk {
            text,
            is_final: false,
        });
    }

    for c in &chunks {
        let _ = app.emit("local-moonshine-transcript", c);
    }
    Ok(chunks)
}

pub fn stop_nemotron_stream_inner(
    app: &AppHandle,
) -> std::result::Result<Vec<MoonshineTranscriptChunk>, AppError> {
    let mut guard = NEMOTRON_STATE
        .lock()
        .map_err(|_| AppError::Other("Nemotron lock poisoned".into()))?;
    let Some(st) = guard.stream.take() else {
        return Ok(Vec::new());
    };
    let (Some(api), Some(rec)) = (&guard.api, guard.recognizer) else {
        return Ok(Vec::new());
    };

    unsafe {
        if let Ok(fin) = api
            .lib
            .get::<FnStreamInputFinished>(b"SherpaOnnxOnlineStreamInputFinished\0")
        {
            fin(st.stream);
        }
    }
    let _ = api.decode_available(rec, st.stream);
    let final_text = api.get_text(rec, st.stream).unwrap_or_default();
    api.destroy_stream(st.stream);

    let text = if final_text.is_empty() {
        st.last_interim
    } else {
        final_text
    };
    let chunks = if text.is_empty() {
        Vec::new()
    } else {
        vec![MoonshineTranscriptChunk {
            text,
            is_final: true,
        }]
    };
    for c in &chunks {
        let _ = app.emit("local-moonshine-transcript", c);
    }
    Ok(chunks)
}

pub fn transcribe_pcm_with_nemotron(
    app: &AppHandle,
    spec: &NemotronModelSpec,
    samples: &[i16],
    sample_rate: u32,
) -> std::result::Result<String, AppError> {
    let lib_path = find_nemotron_library(app)
        .ok_or_else(|| AppError::Other("Sherpa-ONNX native library isn't installed yet.".into()))?;
    let model_dir = nemotron_model_dir(app, spec)?;
    if !model_dir.join(spec.marker_file).is_file() {
        return Err(AppError::Other(format!(
            "Nemotron model {} isn't downloaded yet.",
            spec.id
        )));
    }

    let audio_16k = resample_i16_to_16k_f32(samples, sample_rate);
    let mut guard = NEMOTRON_STATE
        .lock()
        .map_err(|_| AppError::Other("Nemotron lock poisoned".into()))?;
    let rec = guard.ensure_recognizer(&lib_path, &model_dir)?;
    let api = guard.api.as_ref().expect("api initialized");
    let stream = api.create_stream(rec)?;

    let res = (|| -> std::result::Result<String, AppError> {
        unsafe {
            let accept = api
                .lib
                .get::<FnAcceptWaveform>(b"SherpaOnnxOnlineStreamAcceptWaveform\0")
                .map_err(|e| AppError::Other(e.to_string()))?;
            accept(stream, 16_000, audio_16k.as_ptr(), audio_16k.len() as i32);
            if let Ok(fin) = api
                .lib
                .get::<FnStreamInputFinished>(b"SherpaOnnxOnlineStreamInputFinished\0")
            {
                fin(stream);
            }
        }
        api.decode_available(rec, stream)?;
        api.get_text(rec, stream)
    })();

    api.destroy_stream(stream);
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resamples_48k_to_16k_count() {
        let samples = vec![0i16; 4800];
        let out = resample_i16_to_16k_f32(&samples, 48000);
        assert_eq!(out.len(), 1600);
    }

    #[test]
    fn nemotron_spec_lookup_works() {
        assert!(is_nemotron_model("nemotron-speech-streaming-en-0.6b-560ms"));
        assert!(!is_nemotron_model("moonshine-small-streaming-en"));
    }
}
