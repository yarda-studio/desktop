//! Dynamic discovery and loading of the Open Media Transport (`libomt`) shared library,
//! plus optional one-click download of the official prebuilt binaries into app data.

use super::ffi::{OmtMediaFrame, OmtReceive, OmtSend};
use crate::types::{AppError, Result};
use libloading::Library;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::io::{BufWriter, Read, Write};
use std::os::raw::{c_char, c_int};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

pub const OMT_BINARIES_URL: &str = "https://github.com/openmediatransport/libomtnet/releases/download/v1.0.0.19/OpenMediaTransport.Binaries.Release.v1.0.0.19.zip";

type DiscoveryGetAddressesFn = unsafe extern "C" fn(*mut c_int) -> *mut *const c_char;
type ReceiveCreateFn = unsafe extern "C" fn(*const c_char, c_int, c_int, c_int) -> OmtReceive;
type ReceiveDestroyFn = unsafe extern "C" fn(OmtReceive);
type ReceiveFn = unsafe extern "C" fn(OmtReceive, c_int, c_int) -> *mut OmtMediaFrame;
type SendCreateFn = unsafe extern "C" fn(*const c_char, c_int) -> OmtSend;
type SendDestroyFn = unsafe extern "C" fn(OmtSend);
type SendFn = unsafe extern "C" fn(OmtSend, *mut OmtMediaFrame) -> c_int;
type SendConnectionsFn = unsafe extern "C" fn(OmtSend) -> c_int;
type SendGetAddressFn = unsafe extern "C" fn(OmtSend, *mut c_char, c_int) -> c_int;
type SetLoggingFilenameFn = unsafe extern "C" fn(*const c_char);

/// `libomt`'s functions: `receive_*` for audio input, `send_*` for the live video output.
pub struct Runtime {
    /// Kept loaded after `libomt` is unloaded on exit; `libvmx` is pre-loaded on
    /// Windows/macOS when sitting beside `libomt` in the app-data runtime folder.
    #[allow(dead_code)]
    lib: Library,
    #[allow(dead_code)]
    vmx_lib: Option<Library>,
    pub path: PathBuf,
    pub(super) discovery_getaddresses: DiscoveryGetAddressesFn,
    pub(super) receive_create: ReceiveCreateFn,
    pub(super) receive_destroy: ReceiveDestroyFn,
    pub(super) receive: ReceiveFn,
    pub(super) send_create: SendCreateFn,
    pub(super) send_destroy: SendDestroyFn,
    pub(super) send: SendFn,
    pub(super) send_connections: SendConnectionsFn,
    pub(super) send_getaddress: SendGetAddressFn,
}

// `libomt` exports thread-safe C functions (with caller synchronization around
// discovery array reads and per-instance receiver threads).
unsafe impl Send for Runtime {}
unsafe impl Sync for Runtime {}

static APP_RUNTIME_DIR: Lazy<Mutex<Option<PathBuf>>> = Lazy::new(|| Mutex::new(None));
static RUNTIME_CACHE: Lazy<Mutex<Option<Arc<Runtime>>>> = Lazy::new(|| Mutex::new(None));

#[derive(Debug, Clone, Serialize)]
pub struct OmtRuntimeDownloadProgress {
    pub status: String,
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

pub fn set_runtime_dir(dir: PathBuf) {
    let mut guard = APP_RUNTIME_DIR.lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(dir);
}

pub fn configured_runtime_dir() -> Option<PathBuf> {
    APP_RUNTIME_DIR
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
}

pub fn download_supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

fn lib_filename() -> &'static str {
    if cfg!(target_os = "macos") {
        "libomt.dylib"
    } else if cfg!(target_os = "windows") {
        "libomt.dll"
    } else {
        "libomt.so"
    }
}

fn vmx_filename() -> &'static str {
    if cfg!(target_os = "macos") {
        "libvmx.dylib"
    } else if cfg!(target_os = "windows") {
        "libvmx.dll"
    } else {
        "libvmx.so"
    }
}

fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = configured_runtime_dir() {
        dirs.push(dir);
    }
    if let Some(env_dir) = std::env::var_os("OMT_RUNTIME_DIR") {
        dirs.push(PathBuf::from(env_dir));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("omt"));
        }
    }
    if cfg!(target_os = "macos") {
        dirs.push(PathBuf::from("/opt/homebrew/lib"));
        dirs.push(PathBuf::from("/usr/local/lib"));
    } else if cfg!(target_os = "windows") {
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(base) = std::env::var_os(var) {
                let b = PathBuf::from(base);
                dirs.push(b.join("Open Media Transport"));
                dirs.push(b.join("OMT"));
            }
        }
    } else {
        dirs.push(PathBuf::from("/usr/local/lib"));
        dirs.push(PathBuf::from("/usr/lib"));
    }
    dirs
}

pub fn find_runtime_path() -> Option<PathBuf> {
    let name = lib_filename();
    candidate_dirs()
        .into_iter()
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

const NOT_INSTALLED: &str = "The OMT runtime (libomt) isn't installed yet. Install it from Live Listen settings or place libomt in the app's omt folder.";

impl Runtime {
    fn load() -> Result<Self> {
        let name = lib_filename();
        let mut attempts: Vec<PathBuf> = candidate_dirs()
            .into_iter()
            .map(|d| d.join(name))
            .filter(|p| p.is_file())
            .collect();
        attempts.push(PathBuf::from(name));

        let mut last_error = None;
        for path in attempts {
            let vmx_lib = path
                .parent()
                .map(|dir| dir.join(vmx_filename()))
                .filter(|p| p.is_file())
                .and_then(|vmx_path| unsafe { Library::new(&vmx_path) }.ok());

            match unsafe { Library::new(&path) } {
                Ok(lib) => return Self::from_library(lib, vmx_lib, path),
                Err(e) => last_error = Some(e.to_string()),
            }
        }

        log::info!(
            "[omt] runtime not found ({})",
            last_error.unwrap_or_default()
        );
        Err(AppError::Other(NOT_INSTALLED.into()))
    }

    fn from_library(lib: Library, vmx_lib: Option<Library>, path: PathBuf) -> Result<Self> {
        unsafe {
            if let Ok(set_log) =
                Self::find::<SetLoggingFilenameFn>(&lib, b"omt_setloggingfilename\0")
            {
                // Keep OMT from creating unsolicited ~/.OMT/logs files unless the user enables them.
                set_log(std::ptr::null());
            }
            Ok(Self {
                discovery_getaddresses: Self::find(&lib, b"omt_discovery_getaddresses\0")?,
                receive_create: Self::find(&lib, b"omt_receive_create\0")?,
                receive_destroy: Self::find(&lib, b"omt_receive_destroy\0")?,
                receive: Self::find(&lib, b"omt_receive\0")?,
                send_create: Self::find(&lib, b"omt_send_create\0")?,
                send_destroy: Self::find(&lib, b"omt_send_destroy\0")?,
                send: Self::find(&lib, b"omt_send\0")?,
                send_connections: Self::find(&lib, b"omt_send_connections\0")?,
                send_getaddress: Self::find(&lib, b"omt_send_getaddress\0")?,
                lib,
                vmx_lib,
                path,
            })
        }
    }

    unsafe fn find<T: Copy>(lib: &Library, symbol: &[u8]) -> Result<T> {
        lib.get::<T>(symbol).map(|sym| *sym).map_err(|e| {
            AppError::Other(format!("The installed OMT runtime is incompatible ({e})."))
        })
    }
}

pub fn runtime() -> Result<Arc<Runtime>> {
    let mut cache = RUNTIME_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref rt) = *cache {
        return Ok(rt.clone());
    }
    let rt = Arc::new(Runtime::load()?);
    *cache = Some(rt.clone());
    Ok(rt)
}

pub fn clear_cached_runtime() {
    let mut cache = RUNTIME_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    *cache = None;
}

fn zip_entries_for_platform() -> Option<(&'static str, &'static str)> {
    #[cfg(target_os = "macos")]
    {
        Some((
            "Libraries/MacOS/libomt.dylib",
            "Libraries/MacOS/libvmx.dylib",
        ))
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        Some(("Libraries/Winx64/libomt.dll", "Libraries/Winx64/libvmx.dll"))
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        Some((
            "Libraries/Winarm64/libomt.dll",
            "Libraries/Winarm64/libvmx.dll",
        ))
    }
    #[cfg(not(any(
        target_os = "macos",
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
    )))]
    {
        None
    }
}

fn emit_progress(app: &AppHandle, progress: OmtRuntimeDownloadProgress) {
    let _ = app.emit("omt-runtime-download-progress", progress);
}

fn extract_zip_entry(
    archive: &mut zip::ZipArchive<std::fs::File>,
    entry_name: &str,
    dest_path: &Path,
) -> Result<()> {
    let mut entry = archive
        .by_name(entry_name)
        .map_err(|e| AppError::Other(format!("OMT archive missing {entry_name}: {e}")))?;
    let tmp = dest_path.with_extension("tmp");
    {
        let out_file = std::fs::File::create(&tmp)?;
        let mut writer = BufWriter::new(out_file);
        std::io::copy(&mut entry, &mut writer)?;
        writer.flush()?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    std::fs::rename(&tmp, dest_path)?;
    Ok(())
}

/// Downloads and installs the official prebuilt `libomt` + `libvmx` binaries into
/// `<app_data_dir>/omt/`.
pub fn install_runtime(app: &AppHandle, target_dir: &Path) -> Result<PathBuf> {
    let Some((omt_entry, vmx_entry)) = zip_entries_for_platform() else {
        return Err(AppError::Other(
            "Prebuilt OMT binaries aren't available for this platform. Place libomt in /usr/local/lib or set OMT_RUNTIME_DIR.".into(),
        ));
    };

    std::fs::create_dir_all(target_dir)?;
    let zip_path = target_dir.join("omt_binaries.zip");
    let zip_tmp = target_dir.join("omt_binaries.zip.tmp");

    emit_progress(
        app,
        OmtRuntimeDownloadProgress {
            status: "downloading".into(),
            phase: "Downloading OMT runtime...".into(),
            downloaded_bytes: 0,
            total_bytes: 0,
            percent: 0,
        },
    );

    let client = reqwest::blocking::Client::builder()
        .user_agent("Yarda/0.7 (OMT Runtime Installer)")
        .connect_timeout(std::time::Duration::from_secs(20))
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| AppError::Network(e.to_string()))?;

    let mut resp = client
        .get(OMT_BINARIES_URL)
        .send()
        .map_err(|e| AppError::Network(format!("Couldn't download OMT runtime: {e}")))?;

    if !resp.status().is_success() {
        return Err(AppError::Network(format!(
            "OMT runtime download failed (HTTP {}).",
            resp.status()
        )));
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let mut downloaded = 0u64;
    let mut last_pct = 0u8;

    let download_res: Result<()> = (|| {
        let file = std::fs::File::create(&zip_tmp)?;
        let mut writer = BufWriter::new(file);
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = resp
                .read(&mut buf)
                .map_err(|e| AppError::Network(e.to_string()))?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n])?;
            downloaded += n as u64;
            let pct = if let Some(p) = downloaded.saturating_mul(90).checked_div(total_bytes) {
                p.min(90) as u8
            } else {
                0
            };
            if pct >= last_pct.saturating_add(4) {
                last_pct = pct;
                emit_progress(
                    app,
                    OmtRuntimeDownloadProgress {
                        status: "downloading".into(),
                        phase: "Downloading OMT runtime...".into(),
                        downloaded_bytes: downloaded,
                        total_bytes,
                        percent: pct,
                    },
                );
            }
        }
        writer.flush()?;
        if total_bytes > 0 && downloaded < total_bytes {
            return Err(AppError::Network(
                "OMT runtime download was interrupted.".into(),
            ));
        }
        std::fs::rename(&zip_tmp, &zip_path)?;
        Ok(())
    })();

    if let Err(e) = download_res {
        let _ = std::fs::remove_file(&zip_tmp);
        let _ = std::fs::remove_file(&zip_path);
        return Err(e);
    }

    emit_progress(
        app,
        OmtRuntimeDownloadProgress {
            status: "extracting".into(),
            phase: "Extracting OMT libraries...".into(),
            downloaded_bytes: downloaded,
            total_bytes,
            percent: 94,
        },
    );

    let extract_res: Result<PathBuf> = (|| {
        let file = std::fs::File::open(&zip_path)?;
        let mut archive = zip::ZipArchive::new(file)?;
        let vmx_dest = target_dir.join(vmx_filename());
        let omt_dest = target_dir.join(lib_filename());
        extract_zip_entry(&mut archive, vmx_entry, &vmx_dest)?;
        extract_zip_entry(&mut archive, omt_entry, &omt_dest)?;
        Ok(omt_dest)
    })();

    let _ = std::fs::remove_file(&zip_path);
    let omt_dest = extract_res?;

    clear_cached_runtime();
    set_runtime_dir(target_dir.to_path_buf());
    runtime()?;

    emit_progress(
        app,
        OmtRuntimeDownloadProgress {
            status: "ready".into(),
            phase: "OMT runtime ready".into(),
            downloaded_bytes: downloaded,
            total_bytes,
            percent: 100,
        },
    );

    Ok(omt_dest)
}
