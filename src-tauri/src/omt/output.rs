//! OMT live presentation video output thread.
//!
//! Captures BGRA frames of the presentation window (reusing `ndi::capture::Frame`)
//! and transmits them over LAN/Wi-Fi as an OMT source via `omt_send`.

use super::ffi::{
    OmtMediaFrame, OmtSend, OMT_CODEC_BGRA, OMT_COLOR_SPACE_UNDEFINED, OMT_FRAME_TYPE_VIDEO,
    OMT_QUALITY_DEFAULT, OMT_VIDEO_FLAGS_NONE,
};
use super::runtime::{runtime, Runtime};
use crate::ndi::capture::Frame;
use crate::ndi::output::Grab;
use crate::types::{AppError, Result};
use serde::Serialize;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int, c_void};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const RETRY: Duration = Duration::from_millis(250);
const FRAME_INTERVAL: Duration = Duration::from_millis(33); // ~30 fps
const CONNECTION_CHECK_EVERY: u64 = 30;
const ADDRESS_BUF_LEN: usize = 1024;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct OmtVideoStatus {
    pub frames: u64,
    pub connections: i32,
    pub address: String,
    pub error: Option<String>,
}

struct SendableOmtSend(OmtSend, Arc<Runtime>);
unsafe impl Send for SendableOmtSend {}

impl Drop for SendableOmtSend {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: exclusively owned by this sender until worker exits.
            unsafe { (self.1.send_destroy)(self.0) };
        }
    }
}

pub(crate) fn validate_bgra_frame(frame: &Frame) -> Result<(c_int, c_int, c_int, c_int)> {
    if frame.width < 2 || frame.height == 0 {
        return Err(AppError::Other(
            "The presentation window picture has no visible size.".into(),
        ));
    }
    // OMT silently sends nothing for an odd width, so the last column is left out.
    let width = c_int::try_from(frame.width & !1)
        .map_err(|_| AppError::Other("The presentation window is too wide for OMT.".into()))?;
    let height = c_int::try_from(frame.height)
        .map_err(|_| AppError::Other("The presentation window is too tall for OMT.".into()))?;
    let stride = c_int::try_from(frame.width)
        .ok()
        .and_then(|w| w.checked_mul(4))
        .ok_or_else(|| AppError::Other("The presentation window picture is too large.".into()))?;
    let needed = (stride as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| AppError::Other("The presentation window picture is too large.".into()))?;
    if frame.bgra.len() < needed {
        return Err(AppError::Other(
            "The presentation window picture is incomplete.".into(),
        ));
    }
    let data_len = c_int::try_from(needed)
        .map_err(|_| AppError::Other("The presentation window picture is too large.".into()))?;
    Ok((width, height, stride, data_len))
}

fn read_sender_address(rt: &Runtime, handle: OmtSend) -> String {
    let mut buf = vec![0u8; ADDRESS_BUF_LEN];
    // SAFETY: `buf` is valid writable storage of `ADDRESS_BUF_LEN` bytes.
    let len = unsafe {
        (rt.send_getaddress)(
            handle,
            buf.as_mut_ptr() as *mut c_char,
            ADDRESS_BUF_LEN as c_int,
        )
    };
    if len <= 0 {
        return String::new();
    }
    // SAFETY: `libomt` writes a NUL-terminated UTF-8 string on positive return.
    unsafe { CStr::from_ptr(buf.as_ptr() as *const c_char) }
        .to_string_lossy()
        .trim()
        .to_string()
}

pub struct OmtVideoSender {
    stop: Arc<AtomicBool>,
    status: Arc<Mutex<OmtVideoStatus>>,
    thread: Option<JoinHandle<()>>,
}

impl OmtVideoSender {
    pub fn start(name: &str, mut grab: Grab) -> Result<Self> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::Other("Provide an OMT source name first.".into()));
        }
        let rt = runtime()?;
        let c_name = CString::new(trimmed.replace('\0', ""))
            .map_err(|_| AppError::Other("Invalid OMT source name.".into()))?;

        // SAFETY: `c_name` is null-terminated; handle is owned by `SendableOmtSend`.
        let handle = unsafe { (rt.send_create)(c_name.as_ptr(), OMT_QUALITY_DEFAULT) };
        if handle.is_null() {
            return Err(AppError::Other(format!(
                "Could not start OMT sender \"{trimmed}\"."
            )));
        }

        let address = read_sender_address(&rt, handle);
        let wrapped = SendableOmtSend(handle, rt);
        let stop = Arc::new(AtomicBool::new(false));
        let status = Arc::new(Mutex::new(OmtVideoStatus {
            frames: 0,
            connections: 0,
            address,
            error: None,
        }));

        let thread = {
            let stop = stop.clone();
            let status = status.clone();
            std::thread::Builder::new()
                .name("omt-video-output".into())
                .spawn(move || {
                    let wrapped = wrapped;
                    let update = |f: &dyn Fn(&mut OmtVideoStatus)| {
                        f(&mut status.lock().unwrap_or_else(|p| p.into_inner()));
                    };
                    let mut sent = 0u64;
                    while !stop.load(Ordering::Relaxed) {
                        let started = Instant::now();
                        match grab().and_then(|frame| {
                            let (width, height, stride, data_length) = validate_bgra_frame(&frame)?;
                            let mut mf = OmtMediaFrame::zeroed();
                            mf.frame_type = OMT_FRAME_TYPE_VIDEO;
                            // Timestamp -1 lets libomt generate presentation timestamps and pace frames.
                            mf.timestamp = -1;
                            mf.codec = OMT_CODEC_BGRA;
                            mf.width = width;
                            mf.height = height;
                            mf.stride = stride;
                            mf.flags = OMT_VIDEO_FLAGS_NONE;
                            mf.frame_rate_n = 30;
                            mf.frame_rate_d = 1;
                            mf.aspect_ratio = (width as f32) / (height as f32);
                            mf.color_space = OMT_COLOR_SPACE_UNDEFINED;
                            mf.data = frame.bgra.as_ptr() as *mut c_void;
                            mf.data_length = data_length;
                            // SAFETY: `mf.data` points to `frame.bgra` which stays alive for this call.
                            unsafe {
                                (wrapped.1.send)(wrapped.0, &mut mf);
                            }
                            Ok(())
                        }) {
                            Ok(()) => {
                                sent += 1;
                                let connections = (sent % CONNECTION_CHECK_EVERY == 1)
                                    .then(|| unsafe { (wrapped.1.send_connections)(wrapped.0) });
                                update(&|s| {
                                    s.frames = sent;
                                    s.error = None;
                                    if let Some(c) = connections {
                                        s.connections = c;
                                    }
                                });
                                let elapsed = started.elapsed();
                                if elapsed < FRAME_INTERVAL {
                                    std::thread::sleep(FRAME_INTERVAL - elapsed);
                                }
                            }
                            Err(e) => {
                                let message = e.to_string();
                                update(&|s| s.error = Some(message.clone()));
                                std::thread::sleep(RETRY);
                            }
                        }
                    }
                })
                .map_err(|e| AppError::Other(e.to_string()))?
        };

        Ok(Self {
            stop,
            status,
            thread: Some(thread),
        })
    }

    pub fn status(&self) -> OmtVideoStatus {
        self.status
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }
}

impl Drop for OmtVideoSender {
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
    fn validate_bgra_frame_checks_dimensions_and_byte_length() {
        let valid = Frame {
            width: 16,
            height: 9,
            bgra: vec![0u8; 16 * 9 * 4],
        };
        assert_eq!(validate_bgra_frame(&valid).unwrap(), (16, 9, 64, 576));

        // A window can be any width; OMT only sends even ones.
        let odd = Frame {
            width: 17,
            height: 9,
            bgra: vec![0u8; 17 * 9 * 4],
        };
        assert_eq!(validate_bgra_frame(&odd).unwrap(), (16, 9, 68, 612));

        let short = Frame {
            width: 16,
            height: 9,
            bgra: vec![0u8; 100],
        };
        assert!(validate_bgra_frame(&short).is_err());

        let zero = Frame {
            width: 0,
            height: 9,
            bgra: Vec::new(),
        };
        assert!(validate_bgra_frame(&zero).is_err());
    }
}
