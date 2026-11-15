//! The brush model: tip shape plus Photoshop-style dynamics sections, all
//! plain serde data.
//!
//! Every section is optional (an `enabled` flag, or a neutral default), so a
//! partial JSON object such as `{"size": 40, "scattering": {"enabled": true,
//! "scatter": {"jitter": 2.0}}}` deserialises onto the defaults. Field names
//! are camelCase in JSON, matching the command parameters.
//!
//! Units: sizes are pixels, angles are degrees, every percentage is a 0..1
//! fraction (scatter and texture scale may exceed 1, like Photoshop's
//! 1000 % scatter).
//!
//! Ported from the executable spec (docs/photocraft-paint-study.md §3;
//! photocraft `crates/paint/src/brush.rs`, MIT/Apache-2.0 — see NOTICE.md).
//! The blend-mode serde rides compo's own manifest vocabulary
//! (`crate::blend::parse`), not photocraft's camelCase mode strings.

use serde::{Deserialize, Serialize};

use super::curve::ResponseCurve;
use super::mixer::MixerSettings;
use super::tile::{GrayTile, StoredTile};
use crate::blend::{self, Mode};

/// Largest brush diameter accepted by the rasterizer and brush controls.
pub const MAX_BRUSH_SIZE: f32 = 5000.0;

/// Largest Scatter amount (primary and Dual Brush): 10 = 1000 %, the Brush
/// Settings slider's top. Beyond it a dab could land arbitrarily far away,
/// and an unbounded amount overflowed the dab centre to infinity (#977).
pub const MAX_SCATTER: f32 = 10.0;

/// The brush blend mode: compo's own 27-mode set, serialised in the
/// manifest's vocabulary (`normal`, `color-burn`, `darker-color`, …).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BlendMode(pub Mode);

impl Default for BlendMode {
    fn default() -> Self {
        Self(Mode::Normal)
    }
}

fn mode_name(m: Mode) -> &'static str {
    match m {
        Mode::Normal => "normal",
        Mode::Multiply => "multiply",
        Mode::Screen => "screen",
        Mode::Overlay => "overlay",
        Mode::Darken => "darken",
        Mode::Lighten => "lighten",
        Mode::Difference => "difference",
        Mode::Exclusion => "exclusion",
        Mode::HardLight => "hard-light",
        Mode::ColorDodge => "color-dodge",
        Mode::ColorBurn => "color-burn",
        Mode::SoftLight => "soft-light",
        Mode::Hue => "hue",
        Mode::Saturation => "saturation",
        Mode::ColorMode => "color",
        Mode::Luminosity => "luminosity",
        Mode::LinearBurn => "linear-burn",
        Mode::LinearDodge => "linear-dodge",
        Mode::VividLight => "vivid-light",
        Mode::LinearLight => "linear-light",
        Mode::PinLight => "pin-light",
        Mode::HardMix => "hard-mix",
        Mode::Subtract => "subtract",
        Mode::Divide => "divide",
        Mode::Dissolve => "dissolve",
        Mode::DarkerColor => "darker-color",
        Mode::LighterColor => "lighter-color",
    }
}

impl Serialize for BlendMode {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(mode_name(self.0))
    }
}

impl<'de> Deserialize<'de> for BlendMode {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let name = String::deserialize(d)?;
        blend::parse(&name).map(BlendMode).ok_or_else(|| serde::de::Error::custom(format!("unknown blend mode {name:?}")))
    }
}

/// What drives a dynamic parameter (Photoshop's "Control" pop-ups).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Control {
    #[default]
    Off,
    /// Ramp over `fadeSteps` spacing steps (from full to the minimum).
    Fade,
    PenPressure,
    PenTilt,
    StylusWheel,
    /// Barrel rotation of the stylus.
    Rotation,
    /// Angle only: the direction of the first stroke segment.
    InitialDirection,
    /// Angle only: the current stroke direction.
    Direction,
}

/// One dynamic parameter: random jitter plus a controller with a floor.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Dynamic {
    /// 0..1 random variation per dab (for scatter: the amount, may exceed 1).
    pub jitter: f32,
    pub control: Control,
    /// Steps for [`Control::Fade`].
    pub fade_steps: u32,
    /// 0..1 floor the control/jitter may reduce the value to (minimum
    /// diameter, roundness, depth…).
    pub minimum: f32,
    /// This dynamic's own response to its control (Fade, Pen Pressure, Pen
    /// Tilt, Stylus Wheel, Rotation), applied after the global pen curve.
    /// Linear by default. Always written to JSON, so a brush patch can set
    /// it back to linear. Angle Jitter's controls ignore it.
    pub curve: ResponseCurve,
}

impl Default for Dynamic {
    fn default() -> Self {
        Self { jitter: 0.0, control: Control::Off, fade_steps: 25, minimum: 0.0, curve: ResponseCurve::LINEAR }
    }
}

impl Dynamic {
    pub const fn controlled(control: Control) -> Self {
        Self { jitter: 0.0, control, fade_steps: 25, minimum: 0.0, curve: ResponseCurve::LINEAR }
    }
    pub const fn jitter(jitter: f32) -> Self {
        Self { jitter, control: Control::Off, fade_steps: 25, minimum: 0.0, curve: ResponseCurve::LINEAR }
    }
    pub fn is_active(&self) -> bool {
        self.jitter > 0.0 || self.control != Control::Off
    }
}

/// The brush tip bitmap source.
///
/// A loaded [`TipShape::Stored`] tip serialises as `sampled` (its full
/// bitmap), so tool presets, recorded actions and brush reads see the same
/// JSON as for an embedded tip.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TipShape {
    /// Computed round/elliptical tip (hardness, angle, roundness).
    #[default]
    Round,
    /// Sampled tip: grayscale bitmap where 1 = full paint. Scaled so its
    /// larger side equals `size`.
    Sampled(GrayTile),
    /// A sampled tip its owner (the preset store) keeps outside the settings
    /// and loads on demand.
    Stored(StoredTile),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum TipShapeOut<'a> {
    Round,
    Sampled(&'a GrayTile),
    Stored(&'a StoredTile),
}

impl Serialize for TipShape {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            TipShape::Round => TipShapeOut::Round,
            TipShape::Sampled(g) => TipShapeOut::Sampled(g),
            TipShape::Stored(r) => match r.full.as_deref() {
                Some(g) => TipShapeOut::Sampled(g),
                None => TipShapeOut::Stored(r),
            },
        }
        .serialize(s)
    }
}

impl TipShape {
    /// The bitmap a sampled tip paints with (a stored tip's full bitmap, or
    /// its preview while it isn't loaded); `None` for a computed tip.
    pub fn bitmap(&self) -> Option<&GrayTile> {
        match self {
            TipShape::Round => None,
            TipShape::Sampled(g) => Some(g),
            TipShape::Stored(r) => Some(r.bitmap()),
        }
    }
    /// The tip's real pixel size (a stored tip's, not its preview's); `None`
    /// for a computed tip.
    pub fn bitmap_size(&self) -> Option<(u32, u32)> {
        match self {
            TipShape::Round => None,
            TipShape::Sampled(g) => Some((g.width, g.height)),
            TipShape::Stored(r) => Some((r.width, r.height)),
        }
    }
}

/// Shape Dynamics.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ShapeDynamics {
    pub enabled: bool,
    /// Size jitter / control; `minimum` is Photoshop's Minimum Diameter.
    pub size: Dynamic,
    /// Tilt Scale, 0..2 (0–200 %): with the size control on Pen Tilt, how
    /// much a tilted pen squashes the tip's height (before the tip angle is
    /// applied). At full tilt the height is scaled by `1 − tiltScale / 2`,
    /// so 0 leaves the tip alone and 200 % flattens it.
    pub tilt_scale: f32,
    /// Angle jitter (fraction of ±180°) / control.
    pub angle: Dynamic,
    /// Roundness jitter / control; `minimum` is Minimum Roundness.
    pub roundness: Dynamic,
    pub flip_x_jitter: bool,
    pub flip_y_jitter: bool,
    /// Brush Projection: the pen's tilt and barrel rotation are applied to
    /// the tip as a projection (the tip is foreshortened along the tilt
    /// direction and turns with the pen).
    pub brush_projection: bool,
}

/// Scattering.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Scattering {
    pub enabled: bool,
    /// `jitter` = scatter amount (1.0 = 100 %: up to one radius of
    /// displacement); control scales it.
    pub scatter: Dynamic,
    /// Scatter radially instead of only perpendicular to the stroke.
    pub both_axes: bool,
    /// Dabs per spacing step (1..16).
    pub count: u32,
    /// Count jitter / control (reduces the count towards 1).
    pub count_jitter: Dynamic,
}

impl Default for Scattering {
    fn default() -> Self {
        Self { enabled: false, scatter: Dynamic::default(), both_axes: false, count: 1, count_jitter: Dynamic::default() }
    }
}

/// How a grayscale mask (texture or dual tip) combines with the brush
/// coverage.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaskMode {
    #[default]
    Multiply,
    Subtract,
    Darken,
    Overlay,
    ColorDodge,
    ColorBurn,
    LinearBurn,
    HardMix,
    LinearHeight,
    Height,
}

/// Procedural pattern styles (generated deterministically; no bundled
/// pattern files).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PatternStyle {
    /// Smooth value noise.
    #[default]
    Noise,
    /// Woven canvas.
    Canvas,
    /// Fibrous paper tooth.
    Paper,
    /// Halftone-like dots.
    Dots,
}

/// A texture pattern: a procedural generator or an explicit grayscale tile
/// (tiled infinitely). A loaded [`Pattern::Stored`] tile serialises as
/// `tile`, like [`TipShape::Stored`].
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pattern {
    Procedural {
        style: PatternStyle,
        size: u32,
        seed: u32,
    },
    Tile(GrayTile),
    /// A tile its owner (the preset store) keeps outside the settings and
    /// loads on demand.
    Stored(StoredTile),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum PatternOut<'a> {
    Procedural { style: PatternStyle, size: u32, seed: u32 },
    Tile(&'a GrayTile),
    Stored(&'a StoredTile),
}

impl Serialize for Pattern {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Pattern::Procedural { style, size, seed } => PatternOut::Procedural { style: *style, size: *size, seed: *seed },
            Pattern::Tile(g) => PatternOut::Tile(g),
            Pattern::Stored(r) => match r.full.as_deref() {
                Some(g) => PatternOut::Tile(g),
                None => PatternOut::Stored(r),
            },
        }
        .serialize(s)
    }
}

impl Pattern {
    /// The tile a bitmap pattern textures with (a stored tile's full bitmap,
    /// or its preview while it isn't loaded); `None` for a procedural
    /// pattern.
    pub fn bitmap(&self) -> Option<&GrayTile> {
        match self {
            Pattern::Procedural { .. } => None,
            Pattern::Tile(g) => Some(g),
            Pattern::Stored(r) => Some(r.bitmap()),
        }
    }
}

impl Default for Pattern {
    fn default() -> Self {
        Pattern::Procedural { style: PatternStyle::Paper, size: 128, seed: 1 }
    }
}

/// Texture.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Texture {
    pub enabled: bool,
    pub pattern: Pattern,
    pub invert: bool,
    /// Pattern scale (1 = 100 %).
    pub scale: f32,
    /// -1..1 (Photoshop's -150..150 mapped to ±1).
    pub brightness: f32,
    /// -1..1: Photoshop's -50..0 mapped to -1..0 and its 0..100 to 0..1.
    pub contrast: f32,
    /// Apply the texture to every dab (enables depth jitter) instead of once
    /// to the stroke.
    pub each_tip: bool,
    pub mode: MaskMode,
    /// 0..1.
    pub depth: f32,
    /// Depth jitter / control (per tip only); `minimum` is Minimum Depth.
    pub depth_jitter: Dynamic,
}

impl Texture {
    /// A pattern value (0..1) after Brightness, Contrast and Invert: the
    /// value the mode combines with the brush. Measured against Photoshop
    /// (#3340): Brightness shifts the pattern by `brightness / 255` (±150
    /// moves it 150 levels of 255, not all the way to white or black);
    /// positive Contrast steepens it around mid-grey by `1 / (1 − c/100)`
    /// after the shift (100 is a threshold), negative Contrast flattens it
    /// by `1 + c/100` before the shift; Invert is last.
    pub fn level(&self, v: f32) -> f32 {
        let b = if self.brightness.is_finite() { self.brightness.clamp(-1.0, 1.0) * (150.0 / 255.0) } else { 0.0 };
        let c = if self.contrast.is_finite() { self.contrast.clamp(-1.0, 1.0) } else { 0.0 };
        let x = if c >= 0.0 { (v + b - 0.5) / (1.0 - c).max(1e-4) + 0.5 } else { (v - 0.5) * (1.0 + c / 2.0) + 0.5 + b };
        let x = if x.is_finite() { x.clamp(0.0, 1.0) } else { 0.5 };
        if self.invert { 1.0 - x } else { x }
    }
}

impl Default for Texture {
    fn default() -> Self {
        Self {
            enabled: false,
            pattern: Pattern::default(),
            invert: false,
            scale: 1.0,
            brightness: 0.0,
            contrast: 0.0,
            each_tip: false,
            mode: MaskMode::Multiply,
            depth: 1.0,
            depth_jitter: Dynamic::default(),
        }
    }
}

/// Dual Brush: a second tip stroked along the same path; the stroke is
/// masked by it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DualBrush {
    pub enabled: bool,
    pub mode: MaskMode,
    pub tip: TipShape,
    pub size: f32,
    pub hardness: f32,
    pub roundness: f32,
    pub angle: f32,
    pub spacing: f32,
    pub scatter: f32,
    pub both_axes: bool,
    pub count: u32,
    pub flip: bool,
}

impl Default for DualBrush {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: MaskMode::Multiply,
            tip: TipShape::Round,
            size: 20.0,
            hardness: 1.0,
            roundness: 1.0,
            angle: 0.0,
            spacing: 0.25,
            scatter: 0.0,
            both_axes: false,
            count: 1,
            flip: false,
        }
    }
}

/// Color Dynamics.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ColorDynamics {
    pub enabled: bool,
    /// Vary every dab (true) or once per stroke (false).
    pub per_tip: bool,
    /// Foreground/background mix jitter / control.
    pub fg_bg: Dynamic,
    /// 0..1 fraction of ±half the hue wheel.
    pub hue_jitter: f32,
    pub saturation_jitter: f32,
    pub brightness_jitter: f32,
    /// -1 (fully desaturated) .. 1 (fully saturated).
    pub purity: f32,
}

impl Default for ColorDynamics {
    fn default() -> Self {
        Self { enabled: false, per_tip: true, fg_bg: Dynamic::default(), hue_jitter: 0.0, saturation_jitter: 0.0, brightness_jitter: 0.0, purity: 0.0 }
    }
}

/// Transfer: per-dab opacity ceiling and flow, plus the Mixer Brush's
/// wetness and mix.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Transfer {
    pub enabled: bool,
    pub opacity: Dynamic,
    pub flow: Dynamic,
    /// Wetness Jitter / control (Mixer Brush only): scales the Wet setting
    /// per dab.
    pub wetness: Dynamic,
    /// Mix Jitter / control (Mixer Brush only): scales the Mix setting per
    /// dab.
    pub mix: Dynamic,
}

/// The sections a lock can hold (the lock icons in Photoshop's Brush
/// Settings list): a locked section keeps its settings when another brush
/// preset is picked.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SectionLocks {
    pub shape_dynamics: bool,
    pub scattering: bool,
    pub texture: bool,
    pub dual_brush: bool,
    pub color_dynamics: bool,
    pub transfer: bool,
    pub pose: bool,
    pub noise: bool,
    pub wet_edges: bool,
    pub build_up: bool,
    pub smoothing: bool,
    pub protect_texture: bool,
}

/// Brush Pose: fixed values used for the selected stylus-component
/// overrides.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(from = "PoseWire", into = "PoseWire")]
pub struct Pose {
    pub enabled: bool,
    /// Degrees, -90..90 (W3C Pointer Events convention).
    pub tilt_x: f32,
    pub tilt_y: f32,
    /// Degrees 0..360.
    pub rotation: f32,
    /// 0..1.
    pub pressure: f32,
    pub override_tilt_x: bool,
    pub override_tilt_y: bool,
    pub override_rotation: bool,
    pub override_pressure: bool,
}

impl Default for Pose {
    fn default() -> Self {
        Self {
            enabled: false,
            tilt_x: 0.0,
            tilt_y: 0.0,
            rotation: 0.0,
            pressure: 1.0,
            override_tilt_x: false,
            override_tilt_y: false,
            override_rotation: false,
            override_pressure: false,
        }
    }
}

// Old presets used one combined flag. Keep that JSON input and readback
// while the model has only the two independent sources of truth. Explicit
// axis fields win.
#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PoseWire {
    enabled: bool,
    tilt_x: f32,
    tilt_y: f32,
    rotation: f32,
    pressure: f32,
    override_tilt: bool,
    #[serde(default, deserialize_with = "pose_axis_bool")]
    override_tilt_x: Option<bool>,
    #[serde(default, deserialize_with = "pose_axis_bool")]
    override_tilt_y: Option<bool>,
    override_rotation: bool,
    override_pressure: bool,
}

// Missing axis keys migrate from the old flag; a present null/non-boolean is
// an error.
fn pose_axis_bool<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<bool>, D::Error> {
    bool::deserialize(d).map(Some)
}

impl Default for PoseWire {
    fn default() -> Self {
        Self {
            enabled: false,
            tilt_x: 0.0,
            tilt_y: 0.0,
            rotation: 0.0,
            pressure: 1.0,
            override_tilt: false,
            override_tilt_x: None,
            override_tilt_y: None,
            override_rotation: false,
            override_pressure: false,
        }
    }
}

impl From<PoseWire> for Pose {
    fn from(p: PoseWire) -> Self {
        Self {
            enabled: p.enabled,
            tilt_x: p.tilt_x,
            tilt_y: p.tilt_y,
            rotation: p.rotation,
            pressure: p.pressure,
            override_tilt_x: p.override_tilt_x.unwrap_or(p.override_tilt),
            override_tilt_y: p.override_tilt_y.unwrap_or(p.override_tilt),
            override_rotation: p.override_rotation,
            override_pressure: p.override_pressure,
        }
    }
}

impl From<Pose> for PoseWire {
    fn from(p: Pose) -> Self {
        Self {
            enabled: p.enabled,
            tilt_x: p.tilt_x,
            tilt_y: p.tilt_y,
            rotation: p.rotation,
            pressure: p.pressure,
            override_tilt: p.override_tilt_x && p.override_tilt_y,
            override_tilt_x: Some(p.override_tilt_x),
            override_tilt_y: Some(p.override_tilt_y),
            override_rotation: p.override_rotation,
            override_pressure: p.override_pressure,
        }
    }
}

/// Stroke smoothing (Photoshop's Smoothing % and its options).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Smoothing {
    /// Switch smoothing off without discarding its amount or mode. Old
    /// presets remain enabled.
    pub enabled: bool,
    /// 0..1.
    pub amount: f32,
    /// Lazy-mouse: paint only when the pointer pulls a string of
    /// `amount × 100 px` taut.
    pub pulled_string: bool,
    /// One-Euro adaptive filter (the checklist's self-built "+ One-Euro"
    /// option, T13): the low-pass cutoff rises with pointer speed, so slow
    /// micro-jitter gets heavily smoothed while fast strokes pass through
    /// nearly untouched. `amount` sets the base cutoff (stronger smoothing
    /// = lower Hz); `beta` scales the speed term. Wins over the exponential
    /// mode when set; `pulled_string` still wins over both (the modes are
    /// distinct in the UI).
    pub one_euro: bool,
    /// Speed coefficient of the One-Euro cutoff (document px/s per Hz; the
    /// classic paper's default is 0.007, ours a touch livelier).
    pub beta: f32,
    /// Keep catching up with the pointer while it pauses (uses point
    /// timestamps).
    pub catch_up: bool,
    /// Finish the stroke at the last pointer position.
    pub catch_up_on_end: bool,
    /// Divide the string length by the view zoom (the command's `zoom`
    /// param).
    pub adjust_for_zoom: bool,
}

impl Default for Smoothing {
    fn default() -> Self {
        Self { enabled: true, amount: 0.0, pulled_string: false, one_euro: false, beta: 0.01, catch_up: true, catch_up_on_end: false, adjust_for_zoom: true }
    }
}

/// A complete brush: tip shape, dynamics, and stroke-level options.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BrushSettings {
    /// Diameter in pixels.
    pub size: f32,
    /// 0 (soft) ..1 (hard). Computed tips only.
    pub hardness: f32,
    /// Spacing between dabs as a fraction of the diameter.
    pub spacing: f32,
    /// Photoshop's Spacing checkbox. Off: the pointer's speed sets the
    /// spacing (one dab every `SPEED_SPACING_MS` of stroke time; without
    /// timestamps, by distance).
    pub spacing_enabled: bool,
    /// Maximum coverage for the whole stroke.
    pub opacity: f32,
    /// Per-dab coverage.
    pub flow: f32,
    /// Shortcut for Shape Dynamics › Size › Pen Pressure (the options-bar
    /// button).
    #[serde(alias = "pressure_size")]
    pub pressure_size: bool,
    /// Shortcut for Transfer › Opacity › Pen Pressure.
    #[serde(alias = "pressure_opacity")]
    pub pressure_opacity: bool,
    /// 对数空间间距 (T19, self-built — paint-direction's libmypaint reading):
    /// spacing counts RADII instead of diameters, halving the stamp count on
    /// large tips (dabs-per-radius). Off = the legacy diameter semantics.
    #[serde(default)]
    pub spacing_in_radii: bool,
    /// Straight RGBA colour (display RGB). Commands fill it from the
    /// foreground colour.
    pub color: [f32; 4],
    /// The inks `color` was picked as (its sRGB colour, the CMYK values),
    /// for a CMYK target: the stroke paints exactly these, since an sRGB
    /// round trip does not give them back (#4344). Only valid while `color`
    /// is that sRGB colour; ignored with Color Dynamics. compo's targets are
    /// RGB today — the field stays for the spec-shaped model and goes unused
    /// until a native-channel painting target exists (dev-plan §5).
    #[serde(skip)]
    pub color_cmyk: Option<([f32; 3], [f32; 4])>,
    /// Background colour for Color Dynamics' foreground/background jitter.
    pub background: [f32; 4],
    /// Erase instead of paint.
    pub erase: bool,
    /// Paint beneath existing pixels; opaque pixels and transparency-locked
    /// layers are unchanged.
    pub behind: bool,
    /// Brush blend mode (Normal, Multiply, Dissolve…).
    pub mode: BlendMode,
    // --- Brush Tip Shape ---
    pub tip: TipShape,
    /// Degrees, counter-clockwise.
    pub angle: f32,
    /// 0..1 (1 = circle).
    pub roundness: f32,
    pub flip_x: bool,
    pub flip_y: bool,
    /// Pencil: no anti-aliasing (coverage is 0 or 1).
    pub aliased: bool,
    /// With `aliased`, a square tip: every pixel of the dab's whole-pixel
    /// square, whatever its angle or roundness. The Eraser's Block mode.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub square: bool,
    // --- dynamics sections ---
    pub shape_dynamics: ShapeDynamics,
    pub scattering: Scattering,
    pub texture: Texture,
    pub dual_brush: DualBrush,
    pub color_dynamics: ColorDynamics,
    pub transfer: Transfer,
    pub pose: Pose,
    /// Add grain to the soft parts of the tip.
    pub noise: bool,
    /// Watercolour look: lighter interior, darker rims; overlapping dabs
    /// don't build up.
    pub wet_edges: bool,
    /// Airbrush: keep depositing dabs over time while the pointer lingers.
    pub build_up: bool,
    /// Build-up rate in dabs per second.
    pub build_up_rate: f32,
    pub smoothing: Smoothing,
    /// Keep the current texture (pattern + scale) when switching to another
    /// textured preset.
    pub protect_texture: bool,
    /// Sections whose settings stay when another preset is picked (tool
    /// state, like Photoshop's locks).
    pub locks: SectionLocks,
    /// Mixer Brush options (Wet, Load, Mix, Flow, Sample All Layers).
    pub mixer: MixerSettings,
    /// Random seed for jitters (commands derive it from the stroke when not
    /// given), so strokes replay.
    pub seed: u64,
}

impl Default for BrushSettings {
    fn default() -> Self {
        Self {
            size: 20.0,
            hardness: 1.0,
            spacing: 0.1,
            spacing_enabled: true,
            opacity: 1.0,
            flow: 1.0,
            // Off, as the reference application leaves it after Reset Tool (#11809).
            pressure_size: false,
            pressure_opacity: false,
            spacing_in_radii: false,
            color: [0.0, 0.0, 0.0, 1.0],
            color_cmyk: None,
            background: [1.0, 1.0, 1.0, 1.0],
            erase: false,
            behind: false,
            mode: BlendMode::default(),
            tip: TipShape::Round,
            angle: 0.0,
            roundness: 1.0,
            flip_x: false,
            flip_y: false,
            aliased: false,
            square: false,
            shape_dynamics: ShapeDynamics::default(),
            scattering: Scattering::default(),
            texture: Texture::default(),
            dual_brush: DualBrush::default(),
            color_dynamics: ColorDynamics::default(),
            transfer: Transfer::default(),
            pose: Pose::default(),
            noise: false,
            wet_edges: false,
            build_up: false,
            // About ten dabs a second while held still, Photoshop's Airbrush
            // rate (#11886).
            build_up_rate: 10.0,
            smoothing: Smoothing::default(),
            protect_texture: false,
            locks: SectionLocks::default(),
            mixer: MixerSettings::default(),
            seed: 0,
        }
    }
}

impl BrushSettings {
    /// Resize the primary tip and keep an enabled Dual Brush tip at the same
    /// relative size. An explicit Dual Brush size edit should bypass this
    /// and retain the requested diameter.
    ///
    /// As in Photoshop, the dual diameter is multiplied by the size ratio
    /// unrounded and only capped at the top ([`MAX_BRUSH_SIZE`]): a 100 px
    /// brush with a 20 px dual tip shrunk to 1 px has a 0.2 px dual tip and
    /// grows back to exactly 20 px. A sub-pixel floor here would lose the
    /// proportion on the way back up (#4809); rendering bounds the diameter
    /// itself ([`Self::bounded_for_render`]).
    pub fn resize_with_dual_brush(&mut self, new_size: f32) {
        if self.dual_brush.enabled && self.size.is_finite() && self.size > 0.0 && new_size.is_finite() && new_size > 0.0 {
            let scaled = self.dual_brush.size * (new_size / self.size);
            // NaN fails the comparison; infinity is capped.
            if scaled > 0.0 {
                self.dual_brush.size = scaled.min(MAX_BRUSH_SIZE);
            }
        }
        self.size = new_size;
    }

    /// Copy the settings with the primary and dual diameters and Scatter
    /// amounts constrained for rasterization.
    ///
    /// Engine commands reject out-of-range values; this is a final guard for
    /// direct users of the infallible paint API, which must not turn
    /// malformed brush dimensions into giant allocations, nor a huge Scatter
    /// amount into non-finite dab centres (#977).
    pub fn bounded_for_render(&self) -> Self {
        let safe_size = |size: f32| {
            if size.is_finite() { size.clamp(0.5, MAX_BRUSH_SIZE) } else { 0.5 }
        };
        // NaN scatters nothing (as before: it never passed the `> 0` check);
        // infinity is the maximum.
        let safe_scatter = |amount: f32| if amount.is_nan() { 0.0 } else { amount.clamp(0.0, MAX_SCATTER) };
        let mut brush = self.clone();
        brush.size = safe_size(brush.size);
        brush.dual_brush.size = safe_size(brush.dual_brush.size);
        brush.scattering.scatter.jitter = safe_scatter(brush.scattering.scatter.jitter);
        brush.dual_brush.scatter = safe_scatter(brush.dual_brush.scatter);
        // A NaN here would paint fully opaque (`f32::min` returns the other
        // operand) or not at all; it falls back to the default (the values of
        // `BrushSettings::default` and `DualBrush::default`). Every other
        // value, infinities included, is left to the clamps downstream.
        let nan_or = |v: f32, d: f32| if v.is_nan() { d } else { v };
        brush.opacity = nan_or(brush.opacity, 1.0);
        brush.flow = nan_or(brush.flow, 1.0);
        brush.hardness = nan_or(brush.hardness, 1.0);
        brush.spacing = nan_or(brush.spacing, 0.1);
        brush.dual_brush.hardness = nan_or(brush.dual_brush.hardness, 1.0);
        brush.dual_brush.spacing = nan_or(brush.dual_brush.spacing, 0.25);
        brush
    }

    /// This brush (a preset) picked while `current` is the tool's brush:
    /// Smoothing is a tool option, so it stays the tool's (Photoshop), a
    /// protected texture stays too, and so does every section `current` has
    /// locked (the locks themselves are tool state and carry over).
    pub fn picked_over(self, current: &BrushSettings) -> Self {
        let mut b = self.with_protected_texture(current);
        b.smoothing = current.smoothing.clone();
        let l = &current.locks;
        if l.shape_dynamics {
            b.shape_dynamics = current.shape_dynamics.clone();
        }
        if l.scattering {
            b.scattering = current.scattering.clone();
        }
        if l.texture {
            b.texture = current.texture.clone();
        }
        if l.dual_brush {
            b.dual_brush = current.dual_brush.clone();
        }
        if l.color_dynamics {
            b.color_dynamics = current.color_dynamics.clone();
        }
        if l.transfer {
            b.transfer = current.transfer.clone();
        }
        if l.pose {
            b.pose = current.pose.clone();
        }
        if l.noise {
            b.noise = current.noise;
        }
        if l.wet_edges {
            b.wet_edges = current.wet_edges;
        }
        if l.build_up {
            b.build_up = current.build_up;
            b.build_up_rate = current.build_up_rate;
        }
        if l.protect_texture {
            b.protect_texture = current.protect_texture;
        }
        b.locks = current.locks.clone();
        b
    }

    /// Apply Protect Texture: if `current` protects its texture, a newly
    /// chosen brush with a texture keeps `current`'s pattern and scale.
    pub fn with_protected_texture(mut self, current: &BrushSettings) -> Self {
        if current.protect_texture && current.texture.enabled && self.texture.enabled {
            self.texture.pattern = current.texture.pattern.clone();
            self.texture.scale = current.texture.scale;
            self.protect_texture = true;
        }
        self
    }
}

/// A named brush preset (session tool state; serde round-trips).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BrushPreset {
    pub name: String,
    pub brush: BrushSettings,
    /// Shipped with the app (built-ins can be deleted from a session but are
    /// regenerated on reset).
    #[serde(default)]
    pub builtin: bool,
    /// Preset group (folder) in the Brushes panel, e.g. "General" or an
    /// imported file's name.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub group: String,
    /// Folders inside `group`, outermost first (empty = directly in the
    /// group), like the nested folders of Photoshop's Brushes panel; e.g. an
    /// imported `.abr` file's own folders.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folder: Vec<String>,
    /// What picking the preset brings besides the tip and its sections: the
    /// New Brush Preset dialog's boxes.
    #[serde(default, skip_serializing_if = "PresetCaptures::is_default")]
    pub captures: PresetCaptures,
}

/// The New Brush Preset dialog's boxes, kept with the preset. The default is
/// a preset made without the dialog (a built-in, an import, an older save):
/// picking it brings its size and tool settings, as it always did, and
/// leaves the foreground colour alone.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PresetCaptures {
    /// Capture Brush Size in Preset. Off: picking the preset keeps the
    /// tool's size.
    pub size: bool,
    /// Include Tool Settings: the options bar's mode, opacity, flow and
    /// pressure buttons. Off: picking the preset keeps the tool's.
    pub tool_settings: bool,
    /// Include Color: picking the preset sets the foreground colour to the
    /// brush's `color`.
    pub color: bool,
}

impl Default for PresetCaptures {
    fn default() -> Self {
        Self { size: true, tool_settings: true, color: false }
    }
}

impl PresetCaptures {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

impl BrushPreset {
    /// The tool's brush once this preset is picked while `current` is the
    /// tool's brush: the preset's brush ([`BrushSettings::picked_over`]),
    /// with the size and tool settings it didn't capture left as they were.
    pub fn picked_over(&self, current: &BrushSettings) -> BrushSettings {
        let mut b = self.brush.clone().picked_over(current);
        if !self.captures.size {
            b.resize_with_dual_brush(current.size);
        }
        if !self.captures.tool_settings {
            b.mode = current.mode;
            b.opacity = current.opacity;
            b.flow = current.flow;
            b.pressure_size = current.pressure_size;
            b.pressure_opacity = current.pressure_opacity;
        }
        b
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint::tile::PREVIEW_SIDE;
    use std::sync::Arc;

    #[test]
    fn defaults_match_the_spec() {
        let b = BrushSettings::default();
        assert_eq!((b.size, b.hardness, b.spacing, b.opacity, b.flow), (20.0, 1.0, 0.1, 1.0, 1.0));
        assert!(b.spacing_enabled);
        assert!(!b.pressure_size && !b.pressure_opacity, "Reset Tool leaves the pressure shortcuts off (#11809)");
        assert_eq!(b.build_up_rate, 10.0, "about ten dabs a second (#11886)");
        assert!(b.smoothing.enabled && b.smoothing.amount == 0.0 && b.smoothing.catch_up && !b.smoothing.catch_up_on_end && b.smoothing.adjust_for_zoom);
        assert_eq!(b.mode, BlendMode::default());
        assert_eq!(serde_json::to_value(b.mode).unwrap(), "normal");
    }

    #[test]
    fn partial_json_lands_on_defaults_and_scatter_may_exceed_one() {
        let b: BrushSettings = serde_json::from_str(r#"{"size":40,"scattering":{"enabled":true,"scatter":{"jitter":2.0}}}"#).unwrap();
        assert_eq!(b.size, 40.0);
        assert!(b.scattering.enabled);
        assert_eq!(b.scattering.scatter.jitter, 2.0);
        assert_eq!(b.hardness, 1.0, "the untouched fields ride the defaults");
        // camelCase field names everywhere; the pressure aliases read too
        let b2: BrushSettings = serde_json::from_str(r#"{"pressureSize":true,"flow":0.4}"#).unwrap();
        assert!(b2.pressure_size && b2.flow == 0.4);
        let b3: BrushSettings = serde_json::from_str(r#"{"pressure_size":true}"#).unwrap();
        assert!(b3.pressure_size);
    }

    #[test]
    fn bounded_for_render_constrains_the_dangerous_fields() {
        let mut b = BrushSettings::default();
        b.size = f32::NAN;
        b.dual_brush.size = f32::INFINITY; // infinite size falls to the floor (spec: !is_finite -> 0.5)
        b.scattering.scatter.jitter = f32::NAN;
        b.dual_brush.scatter = 99.0;
        b.opacity = f32::NAN;
        b.flow = f32::INFINITY;
        b.hardness = -3.0;
        b.spacing = f32::NAN;
        let c = b.bounded_for_render();
        assert_eq!(c.size, 0.5, "NaN size falls to the floor");
        assert_eq!(c.dual_brush.size, 0.5, "infinite size is not finite -> the floor");
        assert_eq!(c.scattering.scatter.jitter, 0.0, "NaN scatters nothing");
        assert_eq!(c.dual_brush.scatter, MAX_SCATTER, "infinity is the maximum scatter");
        assert_eq!((c.opacity, c.flow, c.hardness, c.spacing), (1.0, f32::INFINITY, -3.0, 0.1),
            "NaN falls back to the default; infinities ride the downstream clamps");
        b.size = -2.0;
        assert_eq!(b.bounded_for_render().size, 0.5);
    }

    #[test]
    fn resize_keeps_the_dual_ratio_unrounded_with_only_a_top_cap() {
        let mut b = BrushSettings::default();
        b.size = 100.0;
        b.dual_brush.enabled = true;
        b.dual_brush.size = 20.0;
        b.resize_with_dual_brush(1.0);
        assert_eq!(b.size, 1.0);
        assert!((b.dual_brush.size - 0.2).abs() < 1e-6, "no sub-pixel floor (#4809)");
        b.resize_with_dual_brush(100.0);
        assert!((b.dual_brush.size - 20.0).abs() < 1e-3, "the proportion survives the way back up");
        b.resize_with_dual_brush(f32::INFINITY);
        assert_eq!(b.size, f32::INFINITY, "the size takes the raw new value");
        assert!((b.dual_brush.size - 20.0).abs() < 1e-3, "an infinite new size skips the ratio (needs finite)");
        b.resize_with_dual_brush(50.0);
        let mut off = BrushSettings::default();
        off.dual_brush.size = 20.0;
        off.resize_with_dual_brush(10.0);
        assert_eq!(off.dual_brush.size, 20.0, "a disabled dual brush keeps its size");
    }

    #[test]
    fn texture_level_matches_the_measured_photoshop_curves() {
        let mut t = Texture::default();
        assert_eq!(t.level(0.5), 0.5, "neutral texture passes through");
        t.brightness = 1.0; // ±150 of 255 → 150/255
        assert!((t.level(0.0) - 150.0 / 255.0).abs() < 1e-6, "brightness shifts, not slams");
        t.brightness = -1.0;
        assert!((t.level(1.0) - (1.0 - 150.0 / 255.0)).abs() < 1e-6);
        t.brightness = 0.0;
        t.contrast = 1.0; // +100 = a threshold
        assert_eq!(t.level(0.49), 0.0);
        assert_eq!(t.level(0.51), 1.0);
        t.contrast = -1.0; // -100 compresses by (1 + c/2) around mid
        assert_eq!(t.level(0.0), 0.25);
        assert_eq!(t.level(1.0), 0.75);
        t.contrast = 0.0;
        t.invert = true;
        assert!((t.level(0.25) - 0.75).abs() < 1e-6, "invert is last");
        t.invert = false;
        t.brightness = f32::NAN;
        t.contrast = f32::NAN;
        assert_eq!(t.level(0.5), 0.5, "NaN levels degrade to neutral");
    }

    #[test]
    fn pose_wire_migrates_the_legacy_combined_flag_both_ways() {
        // legacy: one combined flag, no axis keys
        let p: Pose = serde_json::from_str(r#"{"overrideTilt":true}"#).unwrap();
        assert!(p.override_tilt_x && p.override_tilt_y, "missing axis keys migrate from the old flag");
        // explicit axis fields win
        let p2: Pose = serde_json::from_str(r#"{"overrideTilt":true,"overrideTiltX":false}"#).unwrap();
        assert!(!p2.override_tilt_x && p2.override_tilt_y);
        // readback carries both the combined flag and the axes
        let j = serde_json::to_value(&p).unwrap();
        assert_eq!(j["overrideTilt"], true);
        assert_eq!(j["overrideTiltX"], true);
        let back: Pose = serde_json::from_value(j).unwrap();
        assert_eq!(back, p);
        // pressure defaults to 1, not 0
        assert_eq!(Pose::default().pressure, 1.0);
    }

    #[test]
    fn picked_over_keeps_tool_state_and_locked_sections() {
        let mut preset = BrushSettings::default();
        preset.size = 90.0;
        preset.shape_dynamics.enabled = true;
        preset.shape_dynamics.size = Dynamic::controlled(Control::PenPressure);
        preset.smoothing.amount = 0.7;
        preset.noise = true;
        preset.wet_edges = true;
        let mut current = BrushSettings::default();
        current.smoothing.amount = 0.3;
        current.locks.shape_dynamics = true;
        current.locks.noise = true;
        let picked = preset.picked_over(&current);
        assert_eq!(picked.size, 90.0, "unlocked fields come from the preset");
        assert!(!picked.shape_dynamics.enabled, "the locked section stays the tool's (the tool's is default-off)");
        assert!(!picked.shape_dynamics.size.is_active());
        assert_eq!(picked.smoothing.amount, 0.3, "smoothing is a tool option, always the tool's");
        assert!(!picked.noise, "locked noise stays");
        assert!(picked.wet_edges, "unlocked wet edges comes from the preset");
        assert_eq!(picked.locks, current.locks, "the locks themselves are tool state");
        // protect texture: the current texture rides when both are textured
        let mut textured = BrushSettings::default();
        textured.texture.enabled = true;
        textured.texture.scale = 3.0;
        let mut keeper = BrushSettings::default();
        keeper.texture.enabled = true;
        keeper.texture.pattern = Pattern::Procedural { style: PatternStyle::Canvas, size: 64, seed: 9 };
        keeper.texture.scale = 5.0;
        keeper.protect_texture = true;
        let kept = textured.with_protected_texture(&keeper);
        assert_eq!(kept.texture.pattern, keeper.texture.pattern);
        assert_eq!(kept.texture.scale, 5.0);
        assert!(kept.protect_texture);
    }

    #[test]
    fn preset_captures_decide_what_picking_brings() {
        let mut preset_brush = BrushSettings::default();
        preset_brush.size = 90.0;
        preset_brush.opacity = 0.4;
        preset_brush.flow = 0.6;
        let mut current = BrushSettings::default();
        current.size = 33.0;
        current.opacity = 1.0;
        current.flow = 1.0;
        let captures = PresetCaptures { size: false, tool_settings: false, color: false };
        let preset = BrushPreset { name: "p".into(), brush: preset_brush, builtin: false, group: String::new(), folder: vec![], captures };
        let picked = preset.picked_over(&current);
        assert_eq!(picked.size, 33.0, "size not captured → the tool's size stays");
        assert_eq!(picked.opacity, 1.0, "tool settings not captured → they stay");
        assert_eq!(picked.flow, 1.0);
        // default captures (no JSON key) bring size and tool settings
        let default_preset = BrushPreset { name: "d".into(), brush: BrushSettings { size: 90.0, ..Default::default() }, builtin: false, group: String::new(), folder: vec![], captures: PresetCaptures::default() };
        let picked2 = default_preset.picked_over(&current);
        assert_eq!(picked2.size, 90.0);
        // default captures skip serialising
        let j = serde_json::to_value(&default_preset).unwrap();
        assert!(j.get("captures").is_none());
    }

    #[test]
    fn stored_tips_and_patterns_serialise_loaded_as_bitmaps() {
        let full = GrayTile::from_fn(300, 200, |x, y| ((x + y) % 7) as f32 / 7.0);
        let stored = StoredTile { key: "abc".into(), width: 300, height: 200, preview: Arc::new(full.preview(PREVIEW_SIDE)), full: None };
        // unloaded: the small reference reads back as one
        let j = serde_json::to_value(TipShape::Stored(stored.clone())).unwrap();
        assert_eq!(j["stored"]["key"], "abc");
        assert_eq!(serde_json::from_value::<TipShape>(j).unwrap(), TipShape::Stored(stored.clone()));
        // loaded: the SAME JSON as an embedded bitmap (both directions)
        let loaded = StoredTile { full: Some(Arc::new(full.clone())), ..stored.clone() };
        assert_eq!(serde_json::to_value(TipShape::Stored(loaded.clone())).unwrap(), serde_json::to_value(TipShape::Sampled(full.clone())).unwrap());
        assert_eq!(TipShape::Stored(stored.clone()).bitmap_size(), Some((300, 200)), "a stored tip's real size, not its preview's");
        assert_eq!(serde_json::to_value(Pattern::Stored(loaded.clone())).unwrap(), serde_json::to_value(Pattern::Tile(full.clone())).unwrap());
        assert_eq!(serde_json::to_value(Pattern::Stored(stored)).unwrap()["stored"]["width"], 300);
    }

    #[test]
    fn blend_mode_rides_compos_manifest_vocabulary() {
        let m: BlendMode = serde_json::from_str("\"color-burn\"").unwrap();
        assert_eq!(m.0, Mode::ColorBurn);
        assert_eq!(serde_json::to_value(m).unwrap(), serde_json::json!("color-burn"));
        assert!(serde_json::from_str::<BlendMode>("\"reflect\"").is_err(), "the paint.net extras are not compo's set");
        assert!(serde_json::from_str::<BlendMode>("\"nonsense\"").is_err());
    }

    #[test]
    fn settings_clone_shares_the_tip_samples() {
        let t = GrayTile::from_fn(64, 32, |x, y| ((x + y) % 7) as f32 / 6.0);
        let b = BrushSettings { tip: TipShape::Sampled(t.clone()), ..Default::default() };
        let copy = b.clone();
        let TipShape::Sampled(ct) = &copy.tip else { panic!("sampled") };
        assert!(Arc::ptr_eq(&t.data, &ct.data), "the settings' clone shares the tip (#4534)");
    }
}
