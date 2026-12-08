//! psd/model.rs — the parsed document model, mirroring ag-psd's Psd/PsdLayer
//! surface exactly as far as src/psd.ts's conversion consumes it.

use super::reader::{ChannelData, Pixels};

#[derive(Clone, Default)]
pub struct LayerMask {
    pub top: i32,
    pub left: i32,
    pub bottom: i32,
    pub right: i32,
    pub default_color: u8,
    pub disabled: bool,
    pub canvas: Option<Pixels>,
}

/// ag-psd Adjustment — the fields the conversion maps (psd.ts mapPsdAdjustment).
#[derive(Clone, Default, Debug)]
pub struct Adjustment {
    pub kind: String,
    // levels
    pub rgb: Option<LevelsChannel>,
    pub red: Option<LevelsChannel>,
    pub green: Option<LevelsChannel>,
    pub blue: Option<LevelsChannel>,
    // curves
    pub curve_rgb: Option<Vec<(i32, i32)>>,
    pub curve_red: Option<Vec<(i32, i32)>>,
    pub curve_green: Option<Vec<(i32, i32)>>,
    pub curve_blue: Option<Vec<(i32, i32)>>,
    // exposure
    pub exposure: Option<f64>,
    pub offset: Option<f64>,
    pub gamma: Option<f64>,
    // hue/saturation: 7-tuple channels (a,b,c,d,hue,sat,light)
    pub master: Option<HueChannel>,
    pub reds: Option<HueChannel>,
    pub yellows: Option<HueChannel>,
    pub greens: Option<HueChannel>,
    pub cyans: Option<HueChannel>,
    pub blues: Option<HueChannel>,
    pub magentas: Option<HueChannel>,
    // color balance
    pub shadows: Option<[i16; 3]>,
    pub midtones: Option<[i16; 3]>,
    pub highlights: Option<[i16; 3]>,
    pub preserve_luminosity: bool,
    // black & white
    pub bw_reds: Option<f64>,
    pub bw_yellows: Option<f64>,
    pub bw_greens: Option<f64>,
    pub bw_cyans: Option<f64>,
    pub bw_blues: Option<f64>,
    pub bw_magentas: Option<f64>,
    pub use_tint: bool,
    pub tint_color: Option<[f64; 3]>,
    // selective color: mode + 9 ranges × [c,m,y,k]
    pub selc_absolute: bool,
    pub selc: Option<Vec<[f64; 4]>>, // reds..blacks in ag-psd order
    // threshold / posterize
    pub level: u16,
    pub levels: u16,
    // channel mixer
    pub monochrome: bool,
    pub mix_red: Option<MixrChannel>,
    pub mix_green: Option<MixrChannel>,
    pub mix_blue: Option<MixrChannel>,
    pub mix_gray: Option<MixrChannel>,
    // photo filter
    pub ph_color: Option<PsColor>,
    pub density: f64,
    // vibrance
    pub vibrance: Option<f64>,
    pub saturation: Option<f64>,
    // brightness/contrast
    pub brightness: i32,
    pub contrast: i32,
    pub use_legacy: bool,
    // gradient map
    pub reverse: bool,
    pub method: Option<String>,
    pub color_stops: Vec<GradientStop>,
    pub smoothness: f64,
    pub gradient_type: String,
}

#[derive(Clone, Copy, Default, Debug)]
pub struct LevelsChannel {
    pub shadow_input: i32,
    pub highlight_input: i32,
    pub shadow_output: i32,
    pub highlight_output: i32,
    pub midtone_input: f64,
}

pub type HueChannel = [i16; 7];

#[derive(Clone, Copy, Default, Debug)]
pub struct MixrChannel {
    pub red: i16,
    pub green: i16,
    pub blue: i16,
    pub constant: i16,
}

/// ag-psd's readColor union.
#[derive(Clone, Copy, Debug)]
pub enum PsColor {
    Rgb { r: f64, g: f64, b: f64 },
    Hsb { h: f64, s: f64, b: f64 },
    Cmyk { c: f64, m: f64, y: f64, k: f64 },
    Lab { l: f64, a: f64, b: f64 },
    Gray { k: f64 },
}

#[derive(Clone, Debug)]
pub struct GradientStop {
    pub location: f64,
    pub midpoint: f64,
    pub color: Option<PsColor>,
}

/// ag-psd Layer.effects — what mapEffects consumes.
#[derive(Clone, Default, Debug)]
pub struct Effects {
    pub drop_shadow: Option<Vec<ShadowEffect>>,
    pub inner_shadow: Option<Vec<ShadowEffect>>,
    pub outer_glow: Option<GlowEffect>,
    pub inner_glow: Option<GlowEffect>,
    pub bevel: Option<BevelEffect>,
    pub solid_fill: Option<Vec<SolidFillEffect>>,
    pub pattern_overlay: Option<PatternOverlayEffect>,
    pub gradient_overlay: Option<Vec<GradientOverlayEffect>>,
    pub satin: Option<SatinEffect>,
    pub stroke: Option<Vec<StrokeEffect>>,
    pub scale: Option<f64>,
    pub disabled: bool,
}

#[derive(Clone, Debug)]
pub struct ShadowEffect {
    pub size: f64,
    pub distance: f64,
    pub angle: f64,
    pub color: Option<PsColor>,
    pub blend_mode: String,
    pub enabled: bool,
    pub use_global_light: bool,
    pub opacity: f64,
    // descriptor-only extras
    pub noise: Option<f64>,
    pub choke: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct GlowEffect {
    pub size: f64,
    pub color: Option<PsColor>,
    pub blend_mode: String,
    pub enabled: bool,
    pub opacity: f64,
    pub choke: Option<f64>,
    pub range: Option<f64>,
    pub technique: Option<String>,
    pub noise: Option<f64>,
    pub contour: Option<ContourCurve>,
    pub gradient: Option<GradientStops>,
    pub source: Option<String>,
}

pub type ContourCurve = Vec<(f64, f64)>;

#[derive(Clone, Debug)]
pub struct GradientStops {
    pub stops: Vec<(f64, Option<PsColor>)>,
    /// smoothness/method from the effect gradient (corpus behavior)
    pub method: Option<String>,
}

#[derive(Clone, Debug)]
pub struct BevelEffect {
    pub size: f64,
    pub angle: f64,
    pub strength: f64,
    pub highlight_blend_mode: String,
    pub shadow_blend_mode: String,
    pub highlight_color: Option<PsColor>,
    pub shadow_color: Option<PsColor>,
    pub style: String,
    pub highlight_opacity: Option<f64>,
    pub shadow_opacity: Option<f64>,
    pub enabled: bool,
    pub use_global_light: bool,
    pub direction: String,
    pub altitude: Option<f64>,
    pub technique: Option<String>,
    pub soften: Option<f64>,
    pub contour: Option<ContourCurve>,
    pub contour_range: Option<f64>,
    pub gloss_contour: Option<ContourCurve>,
    pub use_shape: bool,
}

#[derive(Clone, Debug)]
pub struct SolidFillEffect {
    pub blend_mode: String,
    pub color: Option<PsColor>,
    pub opacity: f64,
    pub enabled: bool,
}

#[derive(Clone, Debug)]
pub struct PatternOverlayEffect {
    pub enabled: bool,
    pub blend_mode: String,
    pub opacity: f64,
    pub scale: f64,
    pub pattern_id: String,
    pub pattern_name: String,
    /// align to the document origin (PS "对齐图层"); the phase is the
    /// accumulated fractional offset PS stores alongside
    pub align: bool,
    pub phase: (f64, f64),
}

#[derive(Clone, Debug)]
pub struct GradientOverlayEffect {
    pub enabled: bool,
    pub angle: f64,
    pub opacity: f64,
    pub reverse: bool,
    pub stops: Vec<(f64, Option<PsColor>, f64)>, // (location 0..1, color, midpoint)
    pub method: Option<String>,
}

#[derive(Clone, Debug)]
pub struct SatinEffect {
    pub enabled: bool,
    pub color: Option<PsColor>,
    pub opacity: f64,
    pub angle: f64,
    pub distance: f64,
    pub size: f64,
    pub invert: bool,
    pub blend_mode: String,
    pub contour: Option<ContourCurve>,
}

#[derive(Clone, Debug)]
pub struct StrokeEffect {
    pub enabled: bool,
    pub position: String,
    pub fill_type: String,
    pub blend_mode: String,
    pub opacity: f64,
    pub size: f64,
    pub color: Option<PsColor>,
    /// PntT gradient fill ('Grad'/'Angl'/'Rvrs' — the ring paints the
    /// gradient along the layer bounds, Rvrs baked into the stop order)
    pub gradient: Option<GradientStops>,
    pub gradient_angle: f64,
    pub gradient_reverse: bool,
}

/// The text subset the conversion reads (psd.ts's `td`).
#[derive(Clone, Default)]
pub struct TextLayer {
    pub transform: [f64; 6],
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub text: String,
    pub font_name: Option<String>,
    pub font_size: Option<f64>,
    pub fill_color: Option<[f64; 3]>,
}

/// vectorFill union: color / gradient / pattern.
#[derive(Clone)]
pub enum VectorFill {
    Color { color: Option<PsColor> },
    Gradient {
        angle: f64,
        reverse: bool,
        stops: Vec<GradientStop>,
        /// ag-psd parseGradientContent: type 'linear'/'radial'/'angle'…
        pub_style: String,
    },
    Pattern { pattern_id: String, scale: f64 },
}

#[derive(Clone, Default)]
pub struct VectorMask {
    pub invert: bool,
    pub disable: bool,
    pub paths: Vec<BezierPath>,
}

/// PS vector stroke settings ('vstk') + paint ('vscg').
#[derive(Clone)]
pub struct VectorStroke {
    pub enabled: bool,
    pub fill_enabled: bool,
    /// stroke width in px (Points read as px at the file's 72dpi baseline)
    pub width: f64,
    /// "inside" | "center" | "outside"
    pub alignment: &'static str,
    /// the ring's paint (solid / gradient / pattern)
    pub content: Option<VectorFill>,
    pub opacity: f64,
}

#[derive(Clone)]
pub struct BezierPath {
    pub open: bool,
    pub operation: Option<&'static str>,
    pub fill_rule: &'static str,
    pub knots: Vec<BezierKnot>,
}

#[derive(Clone, Copy)]
pub struct BezierKnot {
    pub linked: bool,
    /// pre, anchor, next — canvas-space (x, y)
    pub points: [(f64, f64); 3],
}

#[derive(Clone, Default)]
pub struct PlacedLayer {
    pub id: String,
    /// the smart object GUID — the key the file-level FEid filter masks use
    pub placed: String,
    pub transform: [f64; 8],
    pub filter_mask_enabled: bool,
}

/// psd-planes.ts FilterEffectMask — a smart filter's mask plane from a
/// file-level 'FEid' block (255 = the filter applies).
#[derive(Clone)]
pub struct FilterMask {
    pub uuid: String,
    pub left: i32,
    pub top: i32,
    pub width: usize,
    pub height: usize,
    pub plane: Vec<u8>,
}

#[derive(Clone)]
pub struct LinkedFile {
    pub id: String,
    pub name: String,
    pub kind: String, // liFD / liFE / liFA
    pub file_type: String,
    pub data: Vec<u8>,
    pub version: i32,
}

#[derive(Clone)]
pub struct Pattern {
    pub id: String,
    pub name: String,
    pub color_mode: u32,
    pub top: u32,
    pub left: u32,
    pub bottom: u32,
    pub right: u32,
    /// RGBA8 rows (ag-psd pattern decode), file order (bottom-up quirk kept)
    pub data: Vec<u8>,
}

#[derive(Default, Clone)]
pub struct PsdLayer {
    pub name: String,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub blend_mode: String,
    pub opacity: f64,
    pub hidden: bool,
    pub clipping: bool,
    /// group state: None = pixel layer, Some(opened) = group
    pub children: Option<Vec<PsdLayer>>,
    pub opened: bool,
    /// lsct divider type: 0 none, 1 open folder, 2 closed folder, 3 bounding
    pub divider_type: u32,
    pub mask: Option<LayerMask>,
    pub canvas: Option<Pixels>,
    /// normalized channel planes (0..1) for color modes whose adjustments
    /// evaluate in channel space (Lab native bake)
    pub planes: Option<Vec<Vec<f32>>>,
    pub adjustment: Option<Adjustment>,
    pub text: Option<TextLayer>,
    pub vector_fill: Option<VectorFill>,
    /// the vscg-carried shape fill, staged until the vector mask has been
    /// read (the block order varies) — resolved by classify_shape_geometry
    /// at the end of the info walk (ISSUES #9)
    pub pending_shape_fill: Option<VectorFill>,
    pub vector_mask: Option<VectorMask>,
    /// PS vector stroke ('vstk'/'vscg'): the live ring a shape layer renders
    /// around its path — the layer's cached raster predates the last vector
    /// edit, so the stroke is re-rendered at import (see convert.rs).
    pub vector_stroke: Option<VectorStroke>,
    pub effects: Option<Effects>,
    pub fill_opacity: Option<f64>,
    pub placed_layer: Option<PlacedLayer>,

    /// the layer's SoLd/SoLE tagged block bytes (smart-object placement
    /// descriptor: transform, warp mesh) — None unless the block exists
    pub sold: Option<Vec<u8>>,
    /// PSD layer blending ranges (composite gray + optional R/G/B pairs),
    /// each `[b0, b1, w0, w1]` for source and destination.
    pub blending_ranges: Option<BlendingRanges>,
}

#[derive(Clone, Default)]
pub struct BlendingRanges {
    pub gray_src: [u8; 4],
    pub gray_dst: [u8; 4],
    pub channels: Vec<([u8; 4], [u8; 4])>,
}

#[derive(Default)]
pub struct Psd {
    pub large: bool,
    pub width: usize,
    pub height: usize,
    pub channels: usize,
    pub bits_per_channel: u16,
    pub color_mode: u16,
    pub children: Vec<PsdLayer>,
    pub canvas: Option<Pixels>,
    pub linked_files: Vec<LinkedFile>,
    pub patterns: Vec<Pattern>,
    /// the embedded ICC profile (image resource 1039) — the document's own
    /// separation truth; the CMYK colorize/photo-filter bakes re-separate
    /// through it
    pub icc_profile: Option<Vec<u8>>,
    /// spot channels (resource 1077 names in id order + the composite's
    /// extra planes at the 255 scale); empty unless the file carries extras
    pub spot_names: Vec<String>,
    pub spot_planes: Vec<Vec<u8>>,
}

pub struct RawLayer {
    pub record: PsdLayer,
    pub channels: Vec<ChannelData>,
}
