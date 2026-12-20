//! Pure Rust audio DSP helpers for OMT FPA1 planar 32-bit float frames:
//! channel extraction (Mix / Left / Right), DC offset removal, RMS metering,
//! and 16 kHz mono Int16 downsampling for speech-to-text.

use serde::{Deserialize, Serialize};

pub const TARGET_STT_SAMPLE_RATE: u32 = 16_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ChannelMode {
    #[default]
    Mix,
    Left,
    Right,
}

impl ChannelMode {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.unwrap_or("").trim().to_ascii_lowercase().as_str() {
            "left" | "l" => Self::Left,
            "right" | "r" => Self::Right,
            _ => Self::Mix,
        }
    }

    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Left,
            2 => Self::Right,
            _ => Self::Mix,
        }
    }

    pub fn as_u8(self) -> u8 {
        match self {
            Self::Mix => 0,
            Self::Left => 1,
            Self::Right => 2,
        }
    }
}

/// Extracts a mono `f32` buffer from OMT `FPA1` planar 32-bit floating-point audio.
///
/// In `FPA1`, each channel occupies a contiguous slice of `samples_per_channel` floats:
/// channel 0 at `[0..N)`, channel 1 at `[N..2N)`, etc.
pub fn extract_channel_fpa1(
    planar: &[f32],
    channels: usize,
    samples_per_channel: usize,
    mode: ChannelMode,
) -> Vec<f32> {
    if channels == 0 || samples_per_channel == 0 {
        return Vec::new();
    }
    let needed = channels.saturating_mul(samples_per_channel);
    if planar.len() < needed {
        return Vec::new();
    }

    if channels == 1 || mode == ChannelMode::Left {
        return planar[..samples_per_channel].to_vec();
    }

    if mode == ChannelMode::Right {
        let start = samples_per_channel;
        let end = start + samples_per_channel;
        return planar[start..end].to_vec();
    }

    // ChannelMode::Mix: average across channels (0.5 * (L + R) for stereo).
    let mut out = vec![0.0f32; samples_per_channel];
    let inv = 1.0f32 / channels as f32;
    for ch in 0..channels {
        let plane = &planar[ch * samples_per_channel..(ch + 1) * samples_per_channel];
        for (dst, &src) in out.iter_mut().zip(plane.iter()) {
            *dst += src;
        }
    }
    for sample in &mut out {
        *sample *= inv;
    }
    out
}

/// Removes constant DC bias from mono audio when |mean| > 1e-4, matching `audioCapture.ts`.
pub fn remove_dc_offset(samples: &mut [f32]) {
    if samples.is_empty() {
        return;
    }
    let sum: f64 = samples.iter().map(|&s| s as f64).sum();
    let mean = (sum / samples.len() as f64) as f32;
    if mean.abs() <= 1e-4 {
        return;
    }
    for s in samples.iter_mut() {
        *s -= mean;
    }
}

pub fn compute_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples.iter().map(|&s| (s as f64) * (s as f64)).sum();
    (sum_sq / samples.len() as f64).sqrt() as f32
}

#[inline]
fn float_to_i16(sample: f32) -> i16 {
    let clamped = sample.clamp(-1.0, 1.0);
    if clamped < 0.0 {
        (clamped * 32768.0).round().clamp(-32768.0, 32767.0) as i16
    } else {
        (clamped * 32767.0).round().clamp(-32768.0, 32767.0) as i16
    }
}

/// Downsamples mono `f32` audio at `input_sample_rate` to 16 kHz signed 16-bit PCM
/// using box-averaged decimation (or linear interpolation if upsampling).
pub fn downsample_to_16k_i16(samples: &[f32], input_sample_rate: u32) -> Vec<i16> {
    if samples.is_empty() || input_sample_rate == 0 {
        return Vec::new();
    }
    if input_sample_rate == TARGET_STT_SAMPLE_RATE {
        return samples.iter().copied().map(float_to_i16).collect();
    }

    let ratio = input_sample_rate as f64 / TARGET_STT_SAMPLE_RATE as f64;
    let out_len = ((samples.len() as f64) / ratio).floor().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);

    if ratio > 1.0 {
        for i in 0..out_len {
            let start = (i as f64 * ratio).floor() as usize;
            let end = (((i + 1) as f64 * ratio).floor() as usize)
                .max(start + 1)
                .min(samples.len());
            let slice = &samples[start.min(samples.len() - 1)..end];
            let acc: f64 = slice.iter().map(|&s| s as f64).sum();
            let avg = (acc / slice.len().max(1) as f64) as f32;
            out.push(float_to_i16(avg));
        }
    } else {
        for i in 0..out_len {
            let pos = i as f64 * ratio;
            let idx = (pos.floor() as usize).min(samples.len() - 1);
            let frac = (pos - idx as f64) as f32;
            let a = samples[idx];
            let b = samples[(idx + 1).min(samples.len() - 1)];
            out.push(float_to_i16(a + (b - a) * frac));
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_channel_handles_planar_mix_left_right() {
        // Planar FPA1: 2 channels x 3 samples => [L0, L1, L2, R0, R1, R2]
        let planar = [0.8f32, 0.4, -0.2, 0.2, 0.0, 0.6];
        assert_eq!(
            extract_channel_fpa1(&planar, 2, 3, ChannelMode::Left),
            vec![0.8, 0.4, -0.2]
        );
        assert_eq!(
            extract_channel_fpa1(&planar, 2, 3, ChannelMode::Right),
            vec![0.2, 0.0, 0.6]
        );
        let mixed = extract_channel_fpa1(&planar, 2, 3, ChannelMode::Mix);
        assert!((mixed[0] - 0.5).abs() < 1e-6);
        assert!((mixed[1] - 0.2).abs() < 1e-6);
        assert!((mixed[2] - 0.2).abs() < 1e-6);
    }

    #[test]
    fn remove_dc_offset_strips_constant_bias() {
        let mut samples = [0.06f32, 0.04, 0.06, 0.04];
        remove_dc_offset(&mut samples);
        assert!((compute_rms(&samples) - 0.01).abs() < 1e-5);
    }

    #[test]
    fn downsample_48k_to_16k_produces_3_to_1() {
        let src = vec![0.5f32; 480];
        let pcm = downsample_to_16k_i16(&src, 48_000);
        assert_eq!(pcm.len(), 160);
        assert!(pcm[0] > 16000 && pcm[0] <= 16500);
    }

    #[test]
    fn downsample_44100_to_16k_scales_proportionally() {
        let src = vec![0.25f32; 4410];
        let pcm = downsample_to_16k_i16(&src, 44_100);
        assert_eq!(pcm.len(), 1600);
        assert!(pcm[0] > 8000 && pcm[0] < 8300);
    }
}
