//! NDI source discovery and audio-only receiving worker thread.
//!
//! Subscribes to an NDI source on the LAN with `NDIlib_recv_bandwidth_audio_only`,
//! handles per-channel stride safely, applies channel selection (`Mix` / `Left` /
//! `Right`) and continuous DC blocking, and emits batched audio events matching
//! the OMT Live Listen payload shape (`ndi-audio-frame`).

use super::ffi::{
    AudioFrameV2, FindCreate, Instance, RecvCreateV3, Source, FRAME_TYPE_AUDIO,
    RECV_BANDWIDTH_AUDIO_ONLY, RECV_COLOR_BGRX_BGRA,
};
use super::runtime::{runtime, Runtime};
use crate::omt::audio::{
    compute_rms, downsample_to_16k_i16, extract_channel_fpa1, ChannelMode, DcBlocker,
};
use crate::types::{AppError, Result};
use base64::Engine;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::ffi::{CStr, CString};
use std::ptr::null;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const RECEIVE_TIMEOUT_MS: u32 = 50;
// Flush ~20 ms batches so 960-sample (vMix) and 1024-sample (OBS) 48 kHz frames
// go straight to the jitter buffer without holding an extra frame of latency.
const BATCH_TARGET_MS: u32 = 20;
const FIRST_DISCOVERY_WAIT: Duration = Duration::from_millis(1200);

#[derive(Debug, Clone, Serialize)]
pub struct NdiSourceInfo {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct NdiReceiverStatus {
    pub active: bool,
    pub source: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub frames_received: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NdiAudioFramePayload {
    pub source: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub rms: f32,
    pub pcm16_b64: String,
    pub monitor_f32_b64: Option<String>,
}

struct SendableFinder {
    instance: Instance,
    rt: Arc<Runtime>,
    primed: bool,
}
unsafe impl Send for SendableFinder {}

impl Drop for SendableFinder {
    fn drop(&mut self) {
        if !self.instance.is_null() {
            unsafe { (self.rt.find_destroy)(self.instance) };
        }
    }
}

struct SendableRecv(Instance, Arc<Runtime>);
unsafe impl Send for SendableRecv {}

impl Drop for SendableRecv {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { (self.1.recv_destroy)(self.0) };
        }
    }
}

/// Keep a warm NDI finder so mDNS discovery returns LAN sources quickly after
/// the first scan, and serialize `get_current_sources` pointer reads.
static FINDER: Lazy<Mutex<Option<SendableFinder>>> = Lazy::new(|| Mutex::new(None));

fn read_sources_locked(finder: &mut SendableFinder, wait_for_initial: bool) -> Vec<NdiSourceInfo> {
    if wait_for_initial && !finder.primed {
        let deadline = Instant::now() + FIRST_DISCOVERY_WAIT;
        while Instant::now() < deadline {
            unsafe { (finder.rt.find_wait)(finder.instance, 250) };
        }
        finder.primed = true;
    } else {
        // Brief non-blocking pump so newly appeared sources are picked up.
        unsafe { (finder.rt.find_wait)(finder.instance, 100) };
    }

    let mut count = 0u32;
    let ptr = unsafe { (finder.rt.find_sources)(finder.instance, &mut count) };
    if ptr.is_null() || count == 0 {
        return Vec::new();
    }

    let slice = unsafe { std::slice::from_raw_parts(ptr, count as usize) };
    let mut out = Vec::with_capacity(slice.len());
    for src in slice {
        if src.p_ndi_name.is_null() {
            continue;
        }
        let name = unsafe { CStr::from_ptr(src.p_ndi_name) }
            .to_string_lossy()
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let url = if src.p_url_address.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(src.p_url_address) }
                .to_string_lossy()
                .trim()
                .to_string()
        };
        if !out.iter().any(|s: &NdiSourceInfo| s.name == name) {
            out.push(NdiSourceInfo { name, url });
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}

fn ensure_finder(guard: &mut Option<SendableFinder>) -> Result<&mut SendableFinder> {
    if guard.is_none() {
        let rt = runtime()?;
        let instance = unsafe {
            (rt.find_create)(&FindCreate {
                show_local_sources: true,
                p_groups: null(),
                p_extra_ips: null(),
            })
        };
        if instance.is_null() {
            return Err(AppError::Other("Could not start NDI discovery.".into()));
        }
        *guard = Some(SendableFinder {
            instance,
            rt,
            primed: false,
        });
    }
    Ok(guard.as_mut().unwrap())
}

/// Discovers active NDI sources on the local network.
pub fn discover_sources() -> Result<Vec<NdiSourceInfo>> {
    let mut guard = FINDER.lock().unwrap_or_else(|p| p.into_inner());
    let finder = ensure_finder(&mut guard)?;
    Ok(read_sources_locked(finder, true))
}

fn resolve_source(target: &str) -> Result<(CString, Option<CString>)> {
    let trimmed = target.trim();
    let mut guard = FINDER.lock().unwrap_or_else(|p| p.into_inner());
    let finder = ensure_finder(&mut guard)?;
    let sources = read_sources_locked(finder, true);
    if let Some(found) = sources
        .iter()
        .find(|s| s.name == trimmed || (!s.url.is_empty() && s.url == trimmed))
    {
        let c_name = CString::new(found.name.replace('\0', ""))
            .map_err(|_| AppError::Other("Invalid NDI source name.".into()))?;
        let c_url = if found.url.is_empty() {
            None
        } else {
            CString::new(found.url.replace('\0', "")).ok()
        };
        return Ok((c_name, c_url));
    }
    // Allow direct source name or host:port fallback even if discovery hasn't seen it yet.
    let c_name = CString::new(trimmed.replace('\0', ""))
        .map_err(|_| AppError::Other("Invalid NDI source address.".into()))?;
    let looks_like_url = trimmed.contains(':') && !trimmed.contains(' ');
    let c_url = looks_like_url
        .then(|| CString::new(trimmed.replace('\0', "")).ok())
        .flatten();
    Ok((c_name, c_url))
}

/// Copies planar float32 samples from an `AudioFrameV2` honoring `channel_stride_in_bytes`
/// into a tightly packed planar buffer suitable for `extract_channel_fpa1`.
fn copy_ndi_planar_f32(frame: &AudioFrameV2, out: &mut Vec<f32>) -> Option<(usize, usize)> {
    if frame.p_data.is_null()
        || frame.sample_rate <= 0
        || frame.no_channels <= 0
        || frame.no_channels > 32
        || frame.no_samples <= 0
    {
        return None;
    }
    let ch = frame.no_channels as usize;
    let spc = frame.no_samples as usize;
    let min_stride = spc.checked_mul(std::mem::size_of::<f32>())?;
    let stride_bytes = if frame.channel_stride_in_bytes > 0 {
        frame.channel_stride_in_bytes as usize
    } else {
        min_stride
    };
    if stride_bytes < min_stride {
        return None;
    }
    let total = ch.checked_mul(spc)?;
    out.clear();
    out.reserve(total);
    let base = frame.p_data as *const u8;
    for c in 0..ch {
        // SAFETY: NDI guarantees `no_channels` planes separated by `channel_stride_in_bytes`,
        // each holding at least `no_samples` float32 values.
        let plane_ptr = unsafe { base.add(c * stride_bytes) as *const f32 };
        let plane = unsafe { std::slice::from_raw_parts(plane_ptr, spc) };
        out.extend_from_slice(plane);
    }
    Some((ch, spc))
}

pub struct NdiAudioReceiver {
    stop: Arc<AtomicBool>,
    channel_mode: Arc<AtomicU8>,
    monitor_enabled: Arc<AtomicBool>,
    status: Arc<Mutex<NdiReceiverStatus>>,
    thread: Option<JoinHandle<()>>,
}

impl NdiAudioReceiver {
    pub fn start(
        app: AppHandle,
        address: &str,
        initial_channel_mode: ChannelMode,
        initial_monitor_enabled: bool,
    ) -> Result<Self> {
        let trimmed = address.trim();
        if trimmed.is_empty() {
            return Err(AppError::Other("Select an NDI source first.".into()));
        }
        let rt = runtime()?;
        let (c_name, c_url) = resolve_source(trimmed)?;
        let recv_name = CString::new("Yarda Live Listen").unwrap();

        let handle = unsafe {
            (rt.recv_create)(&RecvCreateV3 {
                source_to_connect_to: Source {
                    p_ndi_name: c_name.as_ptr(),
                    p_url_address: c_url.as_ref().map_or(null(), |u| u.as_ptr()),
                },
                color_format: RECV_COLOR_BGRX_BGRA,
                bandwidth: RECV_BANDWIDTH_AUDIO_ONLY,
                allow_video_fields: false,
                p_ndi_recv_name: recv_name.as_ptr(),
            })
        };
        if handle.is_null() {
            return Err(AppError::Other(format!(
                "Could not connect to NDI source \"{trimmed}\"."
            )));
        }

        let stop = Arc::new(AtomicBool::new(false));
        let channel_mode = Arc::new(AtomicU8::new(initial_channel_mode.as_u8()));
        let monitor_enabled = Arc::new(AtomicBool::new(initial_monitor_enabled));
        let status = Arc::new(Mutex::new(NdiReceiverStatus {
            active: true,
            source: trimmed.to_string(),
            sample_rate: 0,
            channels: 0,
            frames_received: 0,
            error: None,
        }));

        let wrapped = SendableRecv(handle, rt);
        let source_name = trimmed.to_string();

        let thread = {
            let stop = stop.clone();
            let channel_mode = channel_mode.clone();
            let monitor_enabled = monitor_enabled.clone();
            let status = status.clone();

            std::thread::Builder::new()
                .name("ndi-audio-receive".into())
                .spawn(move || {
                    let wrapped = wrapped;
                    let mut planar_scratch: Vec<f32> = Vec::with_capacity(4096);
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
                                "ndi-audio-frame",
                                NdiAudioFramePayload {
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
                        let mut af = AudioFrameV2::empty();
                        let kind = unsafe {
                            (wrapped.1.recv_capture)(
                                wrapped.0,
                                std::ptr::null_mut(),
                                &mut af,
                                std::ptr::null_mut(),
                                RECEIVE_TIMEOUT_MS,
                            )
                        };
                        if kind != FRAME_TYPE_AUDIO {
                            continue;
                        }

                        if let Some((ch, spc)) = copy_ndi_planar_f32(&af, &mut planar_scratch) {
                            let sr = af.sample_rate as u32;
                            let mode = ChannelMode::from_u8(channel_mode.load(Ordering::Relaxed));
                            let mono = extract_channel_fpa1(&planar_scratch, ch, spc, mode);

                            if !batch.is_empty()
                                && (batch_rate != sr || batch_channels != ch as u32)
                            {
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

                            let target_samples =
                                ((sr as u64 * BATCH_TARGET_MS as u64) / 1000) as usize;
                            if batch.len() >= target_samples.max(256) {
                                flush_batch(&mut batch, batch_rate, batch_channels);
                            }
                        }

                        // Always release every audio frame returned by NDIlib_recv_capture_v2.
                        unsafe { (wrapped.1.recv_free_audio)(wrapped.0, &af) };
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

    pub fn status(&self) -> NdiReceiverStatus {
        self.status
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }
}

impl Drop for NdiAudioReceiver {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_ndi_planar_respects_channel_stride() {
        // 2 channels, 2 samples each, padded stride of 16 bytes (4 floats per plane)
        let buf = [0.5f32, 0.25, 99.0, 99.0, -0.5, -0.25, 88.0, 88.0];
        let af = AudioFrameV2 {
            sample_rate: 48_000,
            no_channels: 2,
            no_samples: 2,
            timecode: 0,
            p_data: buf.as_ptr() as *mut f32,
            channel_stride_in_bytes: 16,
            p_metadata: null(),
            timestamp: 0,
        };
        let mut out = Vec::new();
        assert_eq!(copy_ndi_planar_f32(&af, &mut out), Some((2, 2)));
        assert_eq!(out, vec![0.5, 0.25, -0.5, -0.25]);
    }
}
