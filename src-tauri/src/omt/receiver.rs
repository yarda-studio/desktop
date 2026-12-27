//! OMT discovery and audio-only receiving worker thread.
//!
//! Subscribes to an OMT source on the LAN with `OMTFrameType_Audio`, applies
//! channel selection (`Mix` / `Left` / `Right`) and DC offset removal, and
//! emits batched audio events containing both 16 kHz Int16 PCM (for STT) and
//! native-rate float32 PCM (for low-latency Web Audio monitoring).

use super::audio::{
    compute_rms, downsample_to_16k_i16, extract_channel_fpa1, ChannelMode, DcBlocker,
};
use super::ffi::{
    OmtReceive, OMT_CODEC_FPA1, OMT_FRAME_TYPE_AUDIO, OMT_PREFERRED_VIDEO_FORMAT_UYVY,
    OMT_RECEIVE_FLAGS_NONE,
};
use super::runtime::{runtime, Runtime};
use crate::types::{AppError, Result};
use base64::Engine;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::ffi::{CStr, CString};
use std::os::raw::c_int;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use tauri::{AppHandle, Emitter};

/// Guard `omt_discovery_getaddresses`, whose returned pointer array is only
/// valid until the next call to `omt_discovery_getaddresses`.
static DISCOVERY_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

const RECEIVE_TIMEOUT_MS: c_int = 50;
// Flush ~20 ms batches so 960-sample (vMix) and 1024-sample (OBS) 48 kHz frames
// go straight to the jitter buffer without holding an extra frame of latency.
const BATCH_TARGET_MS: u32 = 20;

#[derive(Debug, Clone, Default, Serialize)]
pub struct ReceiverStatus {
    pub active: bool,
    pub source: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub frames_received: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OmtAudioFramePayload {
    pub source: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub rms: f32,
    pub pcm16_b64: String,
    pub monitor_f32_b64: Option<String>,
}

/// Discovers active OMT sources on the local network via DNS-SD / Discovery Server.
pub fn discover_sources() -> Result<Vec<String>> {
    let rt = runtime()?;
    let _guard = DISCOVERY_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut count: c_int = 0;
    // SAFETY: `count` is a valid out-pointer; the returned array stays valid until the
    // next call, which is serialized by `DISCOVERY_LOCK`.
    let ptrs = unsafe { (rt.discovery_getaddresses)(&mut count) };
    if ptrs.is_null() || count <= 0 {
        return Ok(Vec::new());
    }
    let slice = unsafe { std::slice::from_raw_parts(ptrs, count as usize) };
    let mut sources = Vec::with_capacity(slice.len());
    for &p in slice {
        if p.is_null() {
            continue;
        }
        let s = unsafe { CStr::from_ptr(p) }
            .to_string_lossy()
            .trim()
            .to_string();
        if !s.is_empty() && !sources.contains(&s) {
            sources.push(s);
        }
    }
    Ok(sources)
}

struct SendableReceive(OmtReceive, Arc<Runtime>);
unsafe impl Send for SendableReceive {}

impl Drop for SendableReceive {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { (self.1.receive_destroy)(self.0) };
        }
    }
}

pub struct OmtAudioReceiver {
    stop: Arc<AtomicBool>,
    channel_mode: Arc<AtomicU8>,
    monitor_enabled: Arc<AtomicBool>,
    status: Arc<Mutex<ReceiverStatus>>,
    thread: Option<JoinHandle<()>>,
}

impl OmtAudioReceiver {
    pub fn start(
        app: AppHandle,
        address: &str,
        initial_channel_mode: ChannelMode,
        initial_monitor_enabled: bool,
    ) -> Result<Self> {
        let trimmed = address.trim();
        if trimmed.is_empty() {
            return Err(AppError::Other("Select an OMT source first.".into()));
        }
        let rt = runtime()?;
        let c_addr = CString::new(trimmed.replace('\0', ""))
            .map_err(|_| AppError::Other("Invalid OMT source address.".into()))?;

        // SAFETY: `c_addr` is null-terminated and outlives `omt_receive_create`.
        let handle = unsafe {
            (rt.receive_create)(
                c_addr.as_ptr(),
                OMT_FRAME_TYPE_AUDIO,
                OMT_PREFERRED_VIDEO_FORMAT_UYVY,
                OMT_RECEIVE_FLAGS_NONE,
            )
        };
        if handle.is_null() {
            return Err(AppError::Other(format!(
                "Could not connect to OMT source \"{trimmed}\"."
            )));
        }

        let stop = Arc::new(AtomicBool::new(false));
        let channel_mode = Arc::new(AtomicU8::new(initial_channel_mode.as_u8()));
        let monitor_enabled = Arc::new(AtomicBool::new(initial_monitor_enabled));
        let status = Arc::new(Mutex::new(ReceiverStatus {
            active: true,
            source: trimmed.to_string(),
            sample_rate: 0,
            channels: 0,
            frames_received: 0,
            error: None,
        }));

        let wrapped = SendableReceive(handle, rt.clone());
        let source_name = trimmed.to_string();

        let thread = {
            let stop = stop.clone();
            let channel_mode = channel_mode.clone();
            let monitor_enabled = monitor_enabled.clone();
            let status = status.clone();

            std::thread::Builder::new()
                .name("omt-audio-receive".into())
                .spawn(move || {
                    let wrapped = wrapped;
                    let mut batch: Vec<f32> = Vec::with_capacity(4096);
                    let mut batch_rate: u32 = 0;
                    let mut batch_channels: u32 = 0;
                    let mut frames_count: u64 = 0;
                    let mut dc_blocker = DcBlocker::default();

                    let mut flush_batch =
                        |batch: &mut Vec<f32>, sample_rate: u32, channels: u32| {
                            if batch.is_empty() || sample_rate == 0 {
                                batch.clear();
                                return;
                            }
                            dc_blocker.process(batch, sample_rate);
                            let rms = compute_rms(batch);
                            let pcm16 = downsample_to_16k_i16(batch, sample_rate);

                            let mut pcm_bytes = Vec::with_capacity(pcm16.len() * 2);
                            for s in &pcm16 {
                                pcm_bytes.extend_from_slice(&s.to_le_bytes());
                            }
                            let pcm16_b64 =
                                base64::engine::general_purpose::STANDARD.encode(&pcm_bytes);

                            let monitor_f32_b64 = if monitor_enabled.load(Ordering::Relaxed) {
                                let mut f32_bytes = Vec::with_capacity(batch.len() * 4);
                                for &s in batch.iter() {
                                    f32_bytes.extend_from_slice(&s.to_le_bytes());
                                }
                                Some(base64::engine::general_purpose::STANDARD.encode(&f32_bytes))
                            } else {
                                None
                            };

                            let _ = app.emit(
                                "omt-audio-frame",
                                OmtAudioFramePayload {
                                    source: source_name.clone(),
                                    sample_rate,
                                    channels,
                                    rms,
                                    pcm16_b64,
                                    monitor_f32_b64,
                                },
                            );
                            batch.clear();
                        };

                    while !stop.load(Ordering::Relaxed) {
                        // SAFETY: `wrapped.0` is exclusively owned by this thread until drop.
                        let frame_ptr = unsafe {
                            (wrapped.1.receive)(wrapped.0, OMT_FRAME_TYPE_AUDIO, RECEIVE_TIMEOUT_MS)
                        };
                        if frame_ptr.is_null() {
                            continue;
                        }
                        let frame = unsafe { &*frame_ptr };
                        if frame.frame_type != OMT_FRAME_TYPE_AUDIO || frame.codec != OMT_CODEC_FPA1
                        {
                            continue;
                        }
                        if frame.sample_rate <= 0
                            || frame.channels <= 0
                            || frame.channels > 32
                            || frame.samples_per_channel <= 0
                            || frame.data.is_null()
                        {
                            continue;
                        }

                        let sr = frame.sample_rate as u32;
                        let ch = frame.channels as usize;
                        let spc = frame.samples_per_channel as usize;
                        let needed_floats = match ch.checked_mul(spc) {
                            Some(n) => n,
                            None => continue,
                        };
                        let needed_bytes = match needed_floats.checked_mul(4) {
                            Some(b) => b,
                            None => continue,
                        };
                        if (frame.data_length as usize) < needed_bytes {
                            continue;
                        }

                        let planar = unsafe {
                            std::slice::from_raw_parts(frame.data as *const f32, needed_floats)
                        };
                        let mode = ChannelMode::from_u8(channel_mode.load(Ordering::Relaxed));
                        let mono = extract_channel_fpa1(planar, ch, spc, mode);

                        if !batch.is_empty() && (batch_rate != sr || batch_channels != ch as u32) {
                            flush_batch(&mut batch, batch_rate, batch_channels);
                        }
                        batch_rate = sr;
                        batch_channels = ch as u32;
                        batch.extend_from_slice(&mono);

                        frames_count += 1;
                        if frames_count == 1 || frames_count.is_multiple_of(25) {
                            let mut st = status.lock().unwrap_or_else(|p| p.into_inner());
                            st.sample_rate = sr;
                            st.channels = ch as u32;
                            st.frames_received = frames_count;
                            st.error = None;
                        }

                        let target_samples = ((sr as u64 * BATCH_TARGET_MS as u64) / 1000) as usize;
                        if batch.len() >= target_samples.max(256) {
                            flush_batch(&mut batch, batch_rate, batch_channels);
                        }
                    }

                    flush_batch(&mut batch, batch_rate, batch_channels);
                    let mut st = status.lock().unwrap_or_else(|p| p.into_inner());
                    st.active = false;
                })
                .map_err(|e| AppError::Other(e.to_string()))?
        };

        Ok(Self {
            stop,
            channel_mode,
            monitor_enabled,
            status,
            thread: Some(thread),
        })
    }

    pub fn set_channel_mode(&self, mode: ChannelMode) {
        self.channel_mode.store(mode.as_u8(), Ordering::Relaxed);
    }

    pub fn set_monitor_enabled(&self, enabled: bool) {
        self.monitor_enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn status(&self) -> ReceiverStatus {
        self.status
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }
}

impl Drop for OmtAudioReceiver {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
