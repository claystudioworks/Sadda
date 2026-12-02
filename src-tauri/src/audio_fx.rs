//! Audio FX: loudness normalization + 10-band EQ + spectrum config.
//!
//! Sonora-port P8 (webview-compatible subset).
//! Full in-process `engine.rs`/`audio.rs`/`sink.rs` (rodio + symphonia +
//! cpal, sample-joined gapless) is a 1-2 week player-IPC rewrite and stays
//! out of scope for this phase. What IS portable today without moving decode
//! in-process:
//!   1. Per-track loudness gain from stream metadata (`loudness_db` vs
//!      `REFERENCE_LUFS = -14.0`, headroom-capped so clipping is never
//!      introduced) — frontend applies via WebAudio GainNode.
//!   2. 10-band EQ (31.25 Hz–16 kHz, ±12 dB, Q=√2 RBJ peaking) + 12 presets
//!      including Loudness — frontend applies via BiquadFilter chain.
//!   3. 32-band spectrum config (100 Hz–6 kHz log-spaced, Hann 2048, rustfft)
//!      — frontend AnalyserNode renders the same visualizer shape.
//!
//! Sonora refs: `music/src/engine.rs::normalisation()`,
//! `music/src/equalizer.rs`, `music/src/spectrum.rs`.

use serde::{Deserialize, Serialize};

/// Sonora `REFERENCE_LUFS = -14.0`, `BOOST_CAP = 4.0` (~12 dB).
pub const REFERENCE_LUFS: f32 = -14.0;
pub const BOOST_CAP: f32 = 4.0;

/// 10 one-octave bands, Hz (Sonora `equalizer.rs`).
pub const EQ_FREQS: [f32; 10] = [
    31.25, 62.5, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];
pub const EQ_Q: f32 = std::f32::consts::SQRT_2;
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub const EQ_DB_MIN: f32 = -12.0;
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub const EQ_DB_MAX: f32 = 12.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EqPreset {
    pub name: String,
    pub gains_db: [f32; 10],
}

/// 12 Sonora presets verbatim (`equalizer.rs::Preset::gains`) + Sadda-extra
/// Hip-Hop kept as a 13th bonus (no Sonora counterpart).
/// Order: [31.25, 62.5, 125, 250, 500, 1K, 2K, 4K, 8K, 16K] Hz.
pub fn eq_presets() -> Vec<EqPreset> {
    vec![
        EqPreset {
            name: "Flat".into(),
            gains_db: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        },
        EqPreset {
            name: "Bass Boost".into(),
            gains_db: [6.0, 5.0, 4.0, 2.5, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        },
        EqPreset {
            name: "Bass Reducer".into(),
            gains_db: [-6.0, -5.0, -4.0, -2.5, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        },
        EqPreset {
            name: "Treble Boost".into(),
            gains_db: [0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 2.5, 4.0, 5.0, 6.0],
        },
        EqPreset {
            name: "Vocal".into(),
            gains_db: [-2.0, -3.0, -3.0, 1.0, 4.0, 4.0, 3.0, 1.5, 0.0, -1.5],
        },
        EqPreset {
            name: "Rock".into(),
            gains_db: [5.0, 4.0, 3.0, 1.0, -0.5, -1.0, 0.5, 2.5, 3.5, 4.5],
        },
        EqPreset {
            name: "Pop".into(),
            gains_db: [-1.5, -1.0, 0.0, 2.0, 4.0, 4.0, 2.0, 0.0, -1.0, -1.5],
        },
        EqPreset {
            name: "Jazz".into(),
            gains_db: [4.0, 3.0, 1.5, 2.0, -1.5, -1.5, 0.0, 1.5, 3.0, 4.0],
        },
        EqPreset {
            name: "Classical".into(),
            gains_db: [4.5, 3.5, 3.0, 2.5, -1.5, -1.5, 0.0, 2.5, 3.5, 4.0],
        },
        EqPreset {
            name: "Electronic".into(),
            gains_db: [4.5, 4.0, 1.0, 0.0, -2.0, 2.0, 1.0, 1.5, 4.0, 5.0],
        },
        EqPreset {
            name: "Acoustic".into(),
            gains_db: [5.0, 4.5, 3.5, 1.0, 2.0, 1.5, 3.5, 4.0, 3.5, 2.0],
        },
        EqPreset {
            name: "Loudness".into(),
            gains_db: [6.0, 4.0, 0.0, 0.0, -2.0, 0.0, -1.0, -5.0, 5.0, 1.0],
        },
        // Sadda extra (no Sonora counterpart).
        EqPreset {
            name: "Hip-Hop".into(),
            gains_db: [5.0, 4.0, 3.0, 1.0, 0.0, 0.0, 1.0, 2.0, 3.0, 4.0],
        },
    ]
}

/// Sonora `Preset::matching`: gains within 0.05 dB per band.
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn matching_preset(gains: &[f32; 10]) -> Option<String> {
    eq_presets()
        .into_iter()
        .find(|p| {
            p.gains_db
                .iter()
                .zip(gains.iter())
                .all(|(w, h)| (w - h).abs() < 0.05)
        })
        .map(|p| p.name)
}

/// Per-track gain from loudness metadata, at the Normal (-14 LUFS) level.
///
/// `loudness_db` is YouTube's per-format `loudnessDb`, which is RELATIVE to
/// its -14 LUFS reference (`loudnessDb = perceptualLoudnessDb - (-14)`), not
/// an absolute LUFS value. A `+6` track measures -8 LUFS and needs -6 dB.
/// `gain = min(10^((target - (-14 + loudness_db))/20), headroom)`, headroom
/// clamped to `[1, BOOST_CAP]` from peak (1.0 when unknown → never boosts
/// without headroom proof). Mirror of `src/lib/loudness.ts::normalizationGain`.
pub fn loudness_gain(loudness_db: Option<f32>, peak: Option<f32>) -> f32 {
    let rel = match loudness_db {
        Some(v) if v.is_finite() => v,
        _ => return 1.0,
    };
    let track_lufs = REFERENCE_LUFS + rel;
    let peak = peak.filter(|p| p.is_finite() && *p > 0.0).unwrap_or(1.0);
    let headroom = (1.0 / peak).clamp(1.0, BOOST_CAP);
    let gain = 10_f32.powf((REFERENCE_LUFS - track_lufs) / 20.0);
    gain.min(headroom).max(0.0)
}

/// Clamp user EQ slider to ±12 dB (Sonora chain skips when flat).
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn clamp_eq_db(db: f32) -> f32 {
    db.clamp(EQ_DB_MIN, EQ_DB_MAX)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpectrumConfig {
    pub bands: usize,
    pub f_min_hz: f32,
    pub f_max_hz: f32,
    pub fft_size: usize,
}

pub fn spectrum_config() -> SpectrumConfig {
    SpectrumConfig {
        bands: 32,
        f_min_hz: 100.0,
        f_max_hz: 6000.0,
        fft_size: 2048,
    }
}

/// Log-spaced band edges (frontend builds the same 32 bars as Sonora).
pub fn spectrum_edges() -> Vec<f32> {
    let cfg = spectrum_config();
    let mut edges = Vec::with_capacity(cfg.bands + 1);
    let lo = cfg.f_min_hz.ln();
    let hi = cfg.f_max_hz.ln();
    for i in 0..=cfg.bands {
        edges.push((lo + (hi - lo) * i as f32 / cfg.bands as f32).exp());
    }
    edges
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db(g: f32) -> f32 {
        20.0 * g.log10()
    }

    #[test]
    fn loudness_db_is_relative_to_reference() {
        // +6 above -14 LUFS → -6 dB, not -20 dB.
        assert!((db(loudness_gain(Some(6.0), None)) + 6.0).abs() < 1e-4);
        assert!((loudness_gain(Some(0.0), None) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn quiet_tracks_boost_only_into_headroom() {
        assert_eq!(loudness_gain(Some(-4.5), None), 1.0);
        assert!((db(loudness_gain(Some(-4.5), Some(0.5))) - 4.5).abs() < 1e-4);
    }

    #[test]
    fn unknown_loudness_is_unity() {
        assert_eq!(loudness_gain(None, None), 1.0);
        assert_eq!(loudness_gain(Some(f32::NAN), None), 1.0);
    }
}
