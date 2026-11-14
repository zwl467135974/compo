//! The brush engine (PS semantics) — ported feature-by-feature from the
//! executable spec read in docs/photocraft-paint-study.md (photocraft
//! `crates/paint`, MIT/Apache-2.0, read as spec per AGENTS.md; attribution
//! in NOTICE.md).
//!
//! Decisions in force (docs/dev-plan-2026-11-14.md §6):
//! - **D1**: this is the ONE implementation — the editor consumes it via
//!   wasm/native shells; the TS `src/paint/stroke.ts` stays the frozen
//!   legacy engine for the existing round+hardness density semantics only.
//! - **D2**: two ink models, no silent migration — everything here is the
//!   coverage-with-cap family (`nv = c + v·(ceil−c)`); the legacy
//!   density-integration `../stroke.rs` semantics never change.
//!
//! Ticket order (study §8): rng → curve → tile → brush model → presets →
//! procedural tips → dynamics → render coverage → composite+live →
//! symmetry/outline → caches → retouch+mixer → .abr. Progress is tracked
//! in docs/paint-port-checklist.md.

pub mod brush;
pub mod curve;
pub mod dynamics;
pub mod mixer;
pub mod presets;
pub mod procedural;
pub mod render;
pub mod rng;
pub mod tile;

pub use brush::{
    BlendMode, BrushPreset, BrushSettings, ColorDynamics, Control, DualBrush, Dynamic, MaskMode, Pattern, PatternStyle, PresetCaptures, Scattering,
    SectionLocks, ShapeDynamics, Smoothing, Texture, TipShape, Transfer, MAX_BRUSH_SIZE, MAX_SCATTER,
};
pub use curve::ResponseCurve;
pub use mixer::MixerSettings;
pub use presets::{builtin as builtin_presets, find as find_preset, GROUPS as PRESET_GROUPS};
pub use tile::{GrayTile, StoredTile};

use serde::{Deserialize, Serialize};

/// A document coordinate (photocraft-geom's Point; f64 doc pixels).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
}

/// One input sample. Missing stylus data defaults to "mouse": full pressure,
/// no tilt/rotation (photocraft lib.rs; strokes-as-data item 36's channel
/// set — the manifest v13 stroke record rides this shape).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StrokePoint {
    pub x: f64,
    pub y: f64,
    /// 0..1, 1 for mouse.
    pub pressure: f32,
    /// Degrees -90..90 (W3C Pointer Events `tiltX`/`tiltY`).
    pub tilt_x: f32,
    pub tilt_y: f32,
    /// Barrel rotation in degrees 0..360.
    pub rotation: f32,
    /// Airbrush stylus wheel 0..1.
    pub wheel: f32,
    /// Timestamp in milliseconds (airbrush build-up and smoothing catch-up).
    pub time: f64,
}

impl Default for StrokePoint {
    fn default() -> Self {
        Self { x: 0.0, y: 0.0, pressure: 1.0, tilt_x: 0.0, tilt_y: 0.0, rotation: 0.0, wheel: 1.0, time: 0.0 }
    }
}

impl StrokePoint {
    pub fn new(x: f64, y: f64, pressure: f32) -> Self {
        Self { x, y, pressure, ..Default::default() }
    }
}

/// A stroke: the brush and its points (deterministic strokes as data —
/// jitter keys on the seed and the step/dab index only, so a recorded
/// stroke replays bit-identically; item 37).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Stroke {
    pub brush: BrushSettings,
    pub points: Vec<StrokePoint>,
}

/// A dab placed along the stroke (after dynamics).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Dab {
    pub center: Point,
    pub radius: f32,
    /// Flow: per-dab build-up amount.
    pub alpha: f32,
    /// Radians, counter-clockwise.
    pub angle: f32,
    pub roundness: f32,
    pub flip_x: bool,
    pub flip_y: bool,
    /// Opacity ceiling this dab builds up to (Transfer › Opacity).
    pub opacity: f32,
    /// Straight RGBA paint colour (Color Dynamics).
    pub color: [f32; 4],
    /// Texture depth for per-tip texturing.
    pub depth: f32,
    /// Position in the stroke (0 = first).
    pub index: u64,
    /// Brush Projection: direction (radians, counter-clockwise, y up) along
    /// which the tip is foreshortened, and the factor (1 = no projection).
    pub proj_angle: f32,
    pub proj_scale: f32,
    /// Mixer Brush multipliers of Wet and Mix (Transfer › Wetness/Mix
    /// Jitter), 1 = as set.
    pub wet: f32,
    pub mix: f32,
}

impl Dab {
    /// A plain round dab.
    pub fn round(center: Point, radius: f32, alpha: f32) -> Self {
        Self {
            center,
            radius,
            alpha,
            angle: 0.0,
            roundness: 1.0,
            flip_x: false,
            flip_y: false,
            opacity: 1.0,
            color: [0.0, 0.0, 0.0, 1.0],
            depth: 1.0,
            index: 0,
            proj_angle: 0.0,
            proj_scale: 1.0,
            wet: 1.0,
            mix: 1.0,
        }
    }
}
