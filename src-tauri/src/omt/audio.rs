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

    // ChannelMode::Mix: average active channels. For >2-channel broadcast feeds
    // where auxiliary tracks (ch >= 2) are often dead silence, avoid attenuating
    // a stereo pair down by 1/N.
    let mix_channels = if channels > 2 {
        let extra_has_signal = (2..channels).any(|ch| {
            let plane = &planar[ch * samples_per_channel..(ch + 1) * samples_per_channel];
            plane.iter().any(|&s| s.abs() > 1e-6)
        });
        if extra_has_signal {
            channels
        } else {
            2
        }
    } else {
        channels
    };

    let mut out = vec![0.0f32; samples_per_channel];
    let inv = 1.0f32 / mix_channels as f32;
    for ch in 0..mix_channels {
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

/// Stateful 1-pole DC blocker (`y[n] = x[n] - x[n-1] + R * y[n-1]`) that removes
/// true DC bias continuously across packet boundaries without per-batch step clicks.
#[derive(Debug, Clone)]
pub struct DcBlocker {
    sample_rate: u32,
    r: f32,
    prev_x: f32,
    prev_y: f32,
}

impl Default for DcBlocker {
    fn default() -> Self {
        Self::new(48_000)
    }
}

impl DcBlocker {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(1);
        // ~15 Hz high-pass cutoff removes DC while keeping vocal fundamentals intact.
        let r = (-2.0 * std::f32::consts::PI * 15.0 / sr as f32)
            .exp()
            .clamp(0.9, 0.9999);
        Self {
            sample_rate: sr,
            r,
            prev_x: 0.0,
            prev_y: 0.0,
        }
    }

    pub fn process(&mut self, samples: &mut [f32], sample_rate: u32) {
        let sr = sample_rate.max(1);
        if sr != self.sample_rate {
            *self = Self::new(sr);
        }
        let r = self.r;
        let mut prev_x = self.prev_x;
        let mut prev_y = self.prev_y;
        for s in samples.iter_mut() {
            let x = *s;
            let y = x - prev_x + r * prev_y;
            prev_x = x;
            prev_y = y;
            *s = y;
        }
        self.prev_x = prev_x;
        self.prev_y = prev_y;
    }
}

/// Removes constant DC bias from mono audio when |mean| > 1e-4, matching `audioCapture.ts`.
#[allow(dead_code)]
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
    fn extract_channel_ignores_silent_extra_channels_on_multichannel_mix() {
        // 4 channels x 2 samples: L=0.8, R=0.4, aux1=0.0, aux2=0.0
        let planar = [0.8f32, 0.4, 0.4, 0.0, 0.0, 0.0, 0.0, 0.0];
        let mixed = extract_channel_fpa1(&planar, 4, 2, ChannelMode::Mix);
        assert!((mixed[0] - 0.6).abs() < 1e-6);
        assert!((mixed[1] - 0.2).abs() < 1e-6);
    }

    #[test]
    fn dc_blocker_attenuates_constant_bias_without_boundary_steps() {
        let mut blocker = DcBlocker::new(48_000);
        // Feed ~1s of DC + 100 Hz tone in 20 ms chunks.
        let mut chunk = vec![0.0f32; 960];
        let mut max_boundary_jump = 0.0f32;
        let mut last_out = 0.0f32;
        for c in 0..50 {
            for (i, s) in chunk.iter_mut().enumerate() {
                let n = (c * 960 + i) as f32;
                *s = 0.1 + 0.05 * (2.0 * std::f32::consts::PI * 100.0 * n / 48_000.0).sin();
            }
            blocker.process(&mut chunk, 48_000);
            if c > 0 {
                max_boundary_jump = max_boundary_jump.max((chunk[0] - last_out).abs());
            }
            last_out = *chunk.last().unwrap();
        }
        let mean: f32 = chunk.iter().sum::<f32>() / chunk.len() as f32;
        assert!(
            mean.abs() < 0.01,
            "expected DC to settle near 0, got {mean}"
        );
        assert!(
            max_boundary_jump < 0.01,
            "expected smooth chunk boundary, got jump {max_boundary_jump}"
        );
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
