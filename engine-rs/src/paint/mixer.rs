//! Mixer Brush settings (the engine lands with T9 — this file carries the
//! settings the brush model references so presets round-trip from T3 on).
//!
//! Ported from the executable spec (docs/photocraft-paint-study.md §3;
//! photocraft `crates/paint/src/mixer.rs`, MIT/Apache-2.0 — see NOTICE.md).

use serde::{Deserialize, Serialize};

/// The Mixer Brush's options (Wet, Load, Mix, Flow, and their behavior
/// toggles), carried by the brush so presets capture them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MixerSettings {
    /// 0..1 — how much the stroke picks the canvas up.
    pub wet: f32,
    /// 0..1 — how much paint the reservoir carries.
    pub load: f32,
    /// 0..1 — how much canvas colour mixes into the deposit.
    pub mix: f32,
    /// 0..1 — per-dab deposit strength.
    pub flow: f32,
    /// Sample the composite below instead of the layer (PS's Use All Layers).
    pub sample_all_layers: bool,
    /// Reload the reservoir from the colour after each stroke (alias for the
    /// older `reloadAfterStroke` JSON key).
    #[serde(alias = "reloadAfterStroke")]
    pub load_after_stroke: bool,
    /// Clean the reservoir after each stroke.
    pub clean_after_stroke: bool,
    /// Reservoir loads solid colours only, ignoring canvas texture (#11952).
    pub solid_colors_only: bool,
}

impl Default for MixerSettings {
    fn default() -> Self {
        Self {
            wet: 0.5,
            load: 0.5,
            mix: 0.5,
            flow: 1.0,
            sample_all_layers: false,
            load_after_stroke: true,
            clean_after_stroke: true,
            solid_colors_only: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_partial_json() {
        let m = MixerSettings::default();
        assert_eq!((m.wet, m.load, m.mix, m.flow), (0.5, 0.5, 0.5, 1.0));
        assert!(m.load_after_stroke && m.clean_after_stroke && !m.sample_all_layers);
        // a partial JSON patch lands on the defaults, and the legacy alias reads
        let m2: MixerSettings = serde_json::from_str(r#"{"wet":0.9,"reloadAfterStroke":false}"#).unwrap();
        assert_eq!(m2.wet, 0.9);
        assert!(!m2.load_after_stroke);
        assert!(m2.clean_after_stroke && !m2.sample_all_layers && m2.load == 0.5);
    }
}
