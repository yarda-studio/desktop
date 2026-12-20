//! Minimal C ABI definitions for Open Media Transport (`libomt`), matching
//! `libomt.h` from `openmediatransport/libomt`.

use std::os::raw::{c_int, c_void};

/// Opaque OMT receiver handle (`omt_receive_t*`).
pub type OmtReceive = *mut c_void;

pub const OMT_FRAME_TYPE_AUDIO: c_int = 4;

/// Planar 32-bit floating-point audio (`'FPA1'`).
pub const OMT_CODEC_FPA1: c_int = 0x31415046;

pub const OMT_PREFERRED_VIDEO_FORMAT_UYVY: c_int = 0;
pub const OMT_RECEIVE_FLAGS_NONE: c_int = 0;

/// Exact C layout of `OMTMediaFrame` in `libomt.h`.
#[repr(C)]
pub struct OmtMediaFrame {
    pub frame_type: c_int,
    pub timestamp: i64,
    pub codec: c_int,
    pub width: c_int,
    pub height: c_int,
    pub stride: c_int,
    pub flags: c_int,
    pub frame_rate_n: c_int,
    pub frame_rate_d: c_int,
    pub aspect_ratio: f32,
    pub color_space: c_int,
    pub sample_rate: c_int,
    pub channels: c_int,
    pub samples_per_channel: c_int,
    pub data: *mut c_void,
    pub data_length: c_int,
    pub compressed_data: *mut c_void,
    pub compressed_length: c_int,
    pub frame_metadata: *mut c_void,
    pub frame_metadata_length: c_int,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{align_of, offset_of, size_of};

    #[test]
    fn media_frame_layout_matches_c_abi() {
        assert_eq!(offset_of!(OmtMediaFrame, frame_type), 0);
        assert_eq!(offset_of!(OmtMediaFrame, timestamp), 8);
        assert_eq!(offset_of!(OmtMediaFrame, codec), 16);
        assert_eq!(offset_of!(OmtMediaFrame, sample_rate), 52);
        assert_eq!(offset_of!(OmtMediaFrame, channels), 56);
        assert_eq!(offset_of!(OmtMediaFrame, samples_per_channel), 60);
        assert_eq!(offset_of!(OmtMediaFrame, data), 64);
        assert_eq!(align_of::<OmtMediaFrame>(), align_of::<*mut c_void>());
        assert!(size_of::<OmtMediaFrame>() >= 104);
    }
}
