//! Tauri commands for discovering OMT LAN sources, managing the OMT runtime,
//! and receiving audio for Live Listen speech-to-text and audio monitoring.

use crate::omt::{self, ChannelMode, OmtAudioReceiver};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct OmtState(Mutex<Option<OmtAudioReceiver>>);

impl OmtState {
    pub fn stop(&self) {
        let mut slot = self.0.lock().unwrap_or_else(|p| p.into_inner());
        *slot = None;
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct OmtStatus {
    pub supported: bool,
    pub available: bool,
    pub download_supported: bool,
    pub runtime_path: Option<String>,
    pub active: bool,
    pub source: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub frames_received: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OmtDiscoveryResult {
    pub available: bool,
    pub sources: Vec<String>,
    pub error: Option<String>,
}

fn build_status(state: &OmtState) -> OmtStatus {
    let loaded_rt = omt::runtime();
    let runtime_path = loaded_rt
        .as_ref()
        .ok()
        .map(|rt| rt.path.display().to_string())
        .or_else(|| omt::find_runtime_path().map(|p| p.display().to_string()));
    let available = loaded_rt.is_ok();
    let slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
    match slot.as_ref() {
        Some(rx) => {
            let st = rx.status();
            OmtStatus {
                supported: true,
                available,
                download_supported: omt::download_supported(),
                runtime_path,
                active: st.active,
                source: st.source,
                sample_rate: st.sample_rate,
                channels: st.channels,
                frames_received: st.frames_received,
                error: st.error,
            }
        }
        None => OmtStatus {
            supported: true,
            available,
            download_supported: omt::download_supported(),
            runtime_path,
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
pub async fn omt_status(state: State<'_, OmtState>) -> Result<OmtStatus, String> {
    Ok(build_status(&state))
}

#[tauri::command]
pub async fn omt_discover_sources() -> Result<OmtDiscoveryResult, String> {
    tokio::task::spawn_blocking(|| {
        if let Err(e) = omt::runtime() {
            return OmtDiscoveryResult {
                available: false,
                sources: Vec::new(),
                error: Some(e.to_string()),
            };
        }
        match omt::discover_sources() {
            Ok(sources) => OmtDiscoveryResult {
                available: true,
                sources,
                error: None,
            },
            Err(e) => OmtDiscoveryResult {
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
pub async fn omt_install_runtime(
    app: AppHandle,
    state: State<'_, OmtState>,
) -> Result<OmtStatus, String> {
    let target_dir = app
        .path()
        .app_data_dir()
        .map(|d| d.join("omt"))
        .map_err(|e| e.to_string())?;
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || omt::install_runtime(&app_clone, &target_dir))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(build_status(&state))
}

#[tauri::command]
pub async fn omt_start_receive(
    address: String,
    channel_mode: Option<String>,
    monitor_enabled: Option<bool>,
    app: AppHandle,
    state: State<'_, OmtState>,
) -> Result<OmtStatus, String> {
    // Drop any previous receiver before opening a new stream on the same source.
    {
        let mut slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
        *slot = None;
    }

    let mode = ChannelMode::parse(channel_mode.as_deref());
    let monitor = monitor_enabled.unwrap_or(false);
    let receiver = tokio::task::spawn_blocking(move || {
        OmtAudioReceiver::start(app, &address, mode, monitor)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    {
        let mut slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
        *slot = Some(receiver);
    }
    Ok(build_status(&state))
}

#[tauri::command]
pub async fn omt_stop_receive(state: State<'_, OmtState>) -> Result<OmtStatus, String> {
    let taken = {
        let mut slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
        slot.take()
    };
    if let Some(rx) = taken {
        let _ = tokio::task::spawn_blocking(move || drop(rx)).await;
    }
    Ok(build_status(&state))
}

#[tauri::command]
pub async fn omt_set_channel_mode(
    channel_mode: String,
    state: State<'_, OmtState>,
) -> Result<(), String> {
    let mode = ChannelMode::parse(Some(&channel_mode));
    let slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref rx) = *slot {
        rx.set_channel_mode(mode);
    }
    Ok(())
}

#[tauri::command]
pub async fn omt_set_monitor_enabled(
    enabled: bool,
    state: State<'_, OmtState>,
) -> Result<(), String> {
    let slot = state.0.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref rx) = *slot {
        rx.set_monitor_enabled(enabled);
    }
    Ok(())
}
