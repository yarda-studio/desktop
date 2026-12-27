//! Switching NDI output on and off, and saying how it is doing.

use crate::ndi::{self, capture, NdiAudioReceiver, Output};
use crate::omt::ChannelMode;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, State};

const DEFAULT_NAME: &str = "Yarda";
const MAX_NAME_CHARS: usize = 64;

/// The running output, with the name it announced. Nothing is kept when it is off.
#[derive(Default)]
pub struct NdiState(Mutex<Option<(String, Output)>>);

/// The active NDI audio receiver for Live Listen STT & monitor playback.
#[derive(Default)]
pub struct NdiAudioState(Mutex<Option<NdiAudioReceiver>>);

impl NdiAudioState {
    pub fn stop(&self) {
        let mut slot = self.0.lock().unwrap_or_else(|p| p.into_inner());
        *slot = None;
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct NdiAudioStatus {
    pub supported: bool,
    pub available: bool,
    pub active: bool,
    pub source: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub frames_received: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NdiDiscoveryResult {
    pub available: bool,
    pub sources: Vec<String>,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct NdiStatus {
    /// This build can capture the output window on this operating system.
    pub supported: bool,
    /// NDI Tools is installed, so the runtime could be loaded.
    pub available: bool,
    pub running: bool,
    pub name: String,
    pub connections: i32,
    pub frames: u64,
    pub error: Option<String>,
}

/// A source name people can see on the network: trimmed, no control
/// characters, not too long, and never empty.
pub(crate) fn clean_name(name: Option<&str>) -> String {
    let cleaned: String = name
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME_CHARS)
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        DEFAULT_NAME.into()
    } else {
        cleaned.into()
    }
}

fn status_of(state: &NdiState) -> NdiStatus {
    let supported = capture::SUPPORTED;
    let available = supported && ndi::runtime().is_ok();
    let slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
    match slot.as_ref() {
        Some((name, output)) => {
            let s = output.status();
            NdiStatus {
                supported,
                available,
                running: true,
                name: name.clone(),
                connections: s.connections,
                frames: s.frames,
                error: s.error,
            }
        }
        None => NdiStatus {
            supported,
            available,
            running: false,
            name: String::new(),
            connections: 0,
            frames: 0,
            error: None,
        },
    }
}

#[tauri::command]
pub async fn ndi_status(state: State<'_, NdiState>) -> Result<NdiStatus, String> {
    Ok(status_of(&state))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn not_open_error(app: &AppHandle) -> crate::types::AppError {
    use std::sync::atomic::Ordering;
    use tauri::Manager;

    let virtual_on = app
        .try_state::<super::presentation::VirtualOutputMode>()
        .is_some_and(|m| m.0.load(Ordering::Relaxed));
    crate::types::AppError::Other(if virtual_on {
        "Live output isn't active yet. Click LIVE in the top bar first.".into()
    } else {
        "The presentation window isn't open. Open it from the top bar first.".into()
    })
}

/// The presentation window's number, which is what the capture is asked for.
/// AppKit wants the window touched on the main thread, so it is read there.
#[cfg(target_os = "macos")]
fn presentation_window_number(app: &AppHandle) -> Result<u32, crate::types::AppError> {
    use crate::types::AppError;
    use tauri::Manager;

    let window = app
        .get_webview_window("presentation")
        .ok_or_else(|| not_open_error(app))?;
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let number = window.ns_window().ok().map(|ptr| {
            // SAFETY: Tauri hands out the window's own NSWindow, valid while the window is open.
            let ns_window = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
            ns_window.windowNumber()
        });
        let _ = tx.send(number);
    })
    .map_err(|e| AppError::Other(e.to_string()))?;
    match rx.recv_timeout(std::time::Duration::from_secs(2)) {
        Ok(Some(n)) if n > 0 => Ok(n as u32),
        _ => Err(AppError::Other(
            "The presentation window isn't ready to be captured.".into(),
        )),
    }
}

#[cfg(target_os = "macos")]
fn capture_hidden_presentation(
    app: &AppHandle,
) -> std::result::Result<capture::Frame, crate::types::AppError> {
    use crate::types::AppError;
    use tauri::Manager;

    let window = app
        .get_webview_window("presentation")
        .ok_or_else(|| not_open_error(app))?;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let tx_err = tx.clone();
    app.run_on_main_thread(move || {
        if window
            .with_webview(move |wv| unsafe {
                capture::snapshot_wk_webview(wv.inner(), tx);
            })
            .is_err()
        {
            let _ = tx_err.try_send(Err(AppError::Other(
                "The presentation webview can't be captured right now.".into(),
            )));
        }
    })
    .map_err(|e| AppError::Other(e.to_string()))?;

    match rx.recv_timeout(std::time::Duration::from_secs(2)) {
        Ok(res) => res,
        Err(_) => Err(AppError::Other(
            "Timed out waiting for a snapshot from the hidden presentation view.".into(),
        )),
    }
}

/// What the output thread calls for each frame. The window's number is looked
/// up again whenever a capture fails, so closing and reopening the window is survived.
/// When VirtualOutputMode is enabled on macOS, snapshots are pulled directly from
/// the hidden WKWebView instead of CGWindowListCreateImage.
#[cfg(target_os = "macos")]
pub(crate) fn grabber(app: AppHandle) -> ndi::output::Grab {
    use std::sync::atomic::Ordering;
    use tauri::Manager;

    let mut number: Option<u32> = None;
    Box::new(move || {
        if app
            .state::<super::presentation::VirtualOutputMode>()
            .0
            .load(Ordering::Relaxed)
        {
            number = None;
            return capture_hidden_presentation(&app);
        }
        let id = match number {
            Some(id) => id,
            None => {
                let id = presentation_window_number(&app)?;
                number = Some(id);
                id
            }
        };
        capture::capture_window(id).inspect_err(|_| number = None)
    })
}

#[cfg(target_os = "windows")]
fn presentation_window_hwnd(app: &AppHandle) -> Result<isize, crate::types::AppError> {
    use crate::types::AppError;
    use tauri::Manager;

    let window = app
        .get_webview_window("presentation")
        .ok_or_else(|| not_open_error(app))?;
    let hwnd = window.hwnd().map_err(|_| {
        AppError::Other("The presentation window isn't ready to be captured.".into())
    })?;
    let raw = hwnd.0 as isize;
    if raw == 0 {
        return Err(AppError::Other(
            "The presentation window isn't ready to be captured.".into(),
        ));
    }
    Ok(raw)
}

#[cfg(target_os = "windows")]
pub(crate) fn grabber(app: AppHandle) -> ndi::output::Grab {
    let mut cached_hwnd: Option<isize> = None;
    Box::new(move || {
        let hwnd = match cached_hwnd {
            Some(h) => h,
            None => {
                let h = presentation_window_hwnd(&app)?;
                cached_hwnd = Some(h);
                h
            }
        };
        capture::capture_window(hwnd).inspect_err(|_| cached_hwnd = None)
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn grabber(_app: AppHandle) -> ndi::output::Grab {
    Box::new(|| capture::capture_window(0))
}

/// Start sending the presentation window as an NDI source called `name`
/// (default "Yarda"). Already running under another name: it restarts under the new one.
#[tauri::command]
pub async fn ndi_start(
    name: Option<String>,
    app: AppHandle,
    state: State<'_, NdiState>,
) -> Result<NdiStatus, String> {
    if !capture::SUPPORTED {
        return Err("NDI output isn't available on this operating system yet.".into());
    }
    let name = clean_name(name.as_deref());
    // Stop the old one first: two sources with one name would confuse the receivers.
    let old = state.0.lock().unwrap_or_else(|p| p.into_inner()).take();
    drop(old);
    let output = Output::start(&name, grabber(app)).map_err(|e| e.to_string())?;
    *state.0.lock().unwrap_or_else(|p| p.into_inner()) = Some((name, output));
    Ok(status_of(&state))
}

#[tauri::command]
pub async fn ndi_stop(state: State<'_, NdiState>) -> Result<NdiStatus, String> {
    let old = state.0.lock().unwrap_or_else(|p| p.into_inner()).take();
    // Dropping waits for the frame in hand, outside the lock.
    drop(old);
    Ok(status_of(&state))
}

fn audio_status_of(state: &NdiAudioState) -> NdiAudioStatus {
    let available = ndi::runtime().is_ok();
    let slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
    match slot.as_ref() {
        Some(rx) => {
            let st = rx.status();
            NdiAudioStatus {
                supported: true,
                available,
                active: st.active,
                source: st.source,
                sample_rate: st.sample_rate,
                channels: st.channels,
                frames_received: st.frames_received,
                error: st.error,
            }
        }
        None => NdiAudioStatus {
            supported: true,
            available,
            active: false,
            source: String::new(),
            sample_rate: 0,
            channels: 0,
            frames_received: 0,
            error: None,
        },
    }
}

#[tauri::command]
pub async fn ndi_audio_status(state: State<'_, NdiAudioState>) -> Result<NdiAudioStatus, String> {
    Ok(audio_status_of(&state))
}

#[tauri::command]
pub async fn ndi_discover_sources() -> Result<NdiDiscoveryResult, String> {
    tokio::task::spawn_blocking(|| {
        if let Err(e) = ndi::runtime() {
            return NdiDiscoveryResult {
                available: false,
                sources: Vec::new(),
                error: Some(e.to_string()),
            };
        }
        match ndi::discover_sources() {
            Ok(sources) => NdiDiscoveryResult {
                available: true,
                sources: sources.into_iter().map(|s| s.name).collect(),
                error: None,
            },
            Err(e) => NdiDiscoveryResult {
                available: true,
                sources: Vec::new(),
                error: Some(e.to_string()),
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ndi_start_receive(
    address: String,
    channel_mode: Option<String>,
    monitor_enabled: Option<bool>,
    app: AppHandle,
    state: State<'_, NdiAudioState>,
) -> Result<NdiAudioStatus, String> {
    {
        let mut slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
        *slot = None;
    }

    let mode = ChannelMode::parse(channel_mode.as_deref());
    let monitor = monitor_enabled.unwrap_or(false);
    let receiver =
        tokio::task::spawn_blocking(move || NdiAudioReceiver::start(app, &address, mode, monitor))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;

    {
        let mut slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
        *slot = Some(receiver);
    }
    Ok(audio_status_of(&state))
}

#[tauri::command]
pub async fn ndi_stop_receive(state: State<'_, NdiAudioState>) -> Result<NdiAudioStatus, String> {
    let taken = {
        let mut slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
        slot.take()
    };
    if let Some(rx) = taken {
        let _ = tokio::task::spawn_blocking(move || drop(rx)).await;
    }
    Ok(audio_status_of(&state))
}

#[tauri::command]
pub async fn ndi_set_channel_mode(
    channel_mode: String,
    state: State<'_, NdiAudioState>,
) -> Result<(), String> {
    let mode = ChannelMode::parse(Some(&channel_mode));
    let slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref rx) = *slot {
        rx.set_channel_mode(mode);
    }
    Ok(())
}

#[tauri::command]
pub async fn ndi_set_monitor_enabled(
    enabled: bool,
    state: State<'_, NdiAudioState>,
) -> Result<(), String> {
    let slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref rx) = *slot {
        rx.set_monitor_enabled(enabled);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_tidied_and_never_empty() {
        assert_eq!(clean_name(None), "Yarda");
        assert_eq!(clean_name(Some("   ")), "Yarda");
        assert_eq!(clean_name(Some("  Sanctuary  ")), "Sanctuary");
        assert_eq!(clean_name(Some("A\nB\0C")), "ABC");
        assert_eq!(
            clean_name(Some(&"x".repeat(200))).chars().count(),
            MAX_NAME_CHARS
        );
    }

    #[test]
    fn nothing_running_reports_so() {
        let state = NdiState::default();
        let s = status_of(&state);
        assert!(!s.running);
        assert_eq!((s.frames, s.connections), (0, 0));
        assert_eq!(s.supported, capture::SUPPORTED);
    }
}
