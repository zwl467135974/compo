//! psd/convert.rs — psd.ts's conversion, 1:1: the ag-psd-shaped document
//! tree becomes a compo manifest + staged PNG assets. Asset bytes pass the
//! measured Skia write boundary (putImageData → PNG encode, the same chain
//! canvas.toDataURL runs on the TS side), so files land bit-identical.

use super::model::*;
use super::reader::Pixels;
use super::info::blnm;
use crate::fail;
use serde_json::{json, Map, Value};
use std::path::Path;

pub struct Converted {
    pub manifest: Value,
    /// (project-relative asset path, RGBA8 straight pixels, w, h)
    pub assets: Vec<(String, Vec<u8>, u32, u32)>,
    /// R7: 32-bit RGB layers staged as 16-bit PNGs (format v5)
    pub deep_assets: Vec<(String, Vec<u16>, u32, u32)>,
    pub notes: Vec<String>,
    pub layers_created: usize,
    pub groups_created: usize,
    pub masks_imported: usize,
}

pub fn cmyk_to_rgb_naive_u8(c: u8, m: u8, y: u8, k: u8) -> (u8, u8, u8) {
    // helpers.js cmykToRgb on the RAW stored bytes (PS stores CMYK inverted:
    // white = 255,255,255,255 → r = c·k/255 = 255): no ink-space inversion
    (
        ((c as u32 * k as u32) / 255) as u8,
        ((m as u32 * k as u32) / 255) as u8,
        ((y as u32 * k as u32) / 255) as u8,
    )
}

/// psd.ts BLEND_MAP.
fn blend_map(name: &str) -> Option<&'static str> {
    Some(match name {
        "normal" => "normal",
        "multiply" => "multiply",
        "screen" => "screen",
        "overlay" => "overlay",
        "darken" => "darken",
        "lighten" => "lighten",
        "difference" => "difference",
        "exclusion" => "exclusion",
        "color dodge" => "color-dodge",
        "color burn" => "color-burn",
        "linear dodge" => "linear-dodge",
        "linear burn" => "linear-burn",
        "soft light" => "soft-light",
        "hard light" => "hard-light",
        "vivid light" => "vivid-light",
        "linear light" => "linear-light",
        "pin light" => "pin-light",
        "hard mix" => "hard-mix",
        "subtract" => "subtract",
        "divide" => "divide",
        "hue" => "hue",
        "saturation" => "saturation",
        "color" => "color",
        "luminosity" => "luminosity",
        _ => return None,
    })
}

/// Maps PSD blending ranges onto compo's `layer.blendIf` when non-default
/// (mirrors src/psd.ts `mapBlendingRanges`).
fn map_blending_ranges(child: &PsdLayer) -> Option<Value> {
    let br = child.blending_ranges.as_ref()?;
    let is_default = |r: [u8; 4]| r[0] == 0 && r[1] == 0 && r[2] == 255 && r[3] == 255;
    let to_range = |r: [u8; 4]| -> Option<Value> {
        if is_default(r) {
            return None;
        }
        let b0 = r[0].min(250);
        let b1 = r[1].max(b0);
        let w1 = r[3].max(5);
        let w0 = r[2].min(w1);
        let feather = b1.saturating_sub(b0).max(w1.saturating_sub(w0));
        let mut m = Map::new();
        if b0 > 0 {
            m.insert("black".into(), json!(b0));
        }
        if w1 < 255 {
            m.insert("white".into(), json!(w1));
        }
        if feather > 0 {
            m.insert("feather".into(), json!(feather));
        }
        if m.is_empty() { None } else { Some(Value::Object(m)) }
    };
    let g_this = to_range(br.gray_src);
    let g_under = to_range(br.gray_dst);
    if g_this.is_some() || g_under.is_some() {
        let mut out = Map::new();
        if let Some(v) = g_this { out.insert("this".into(), v); }
        if let Some(v) = g_under { out.insert("under".into(), v); }
        return Some(Value::Object(out));
    }
    let ch_names = ["red", "green", "blue"];
    for (i, &name) in ch_names.iter().enumerate() {
        if let Some(&(sr, dr)) = br.channels.get(i) {
            let c_this = to_range(sr);
            let c_under = to_range(dr);
            if c_this.is_some() || c_under.is_some() {
                let mut out = Map::new();
                out.insert("channel".into(), json!(name));
                if let Some(v) = c_this { out.insert("this".into(), v); }
                if let Some(v) = c_under { out.insert("under".into(), v); }
                return Some(Value::Object(out));
            }
        }
    }
    None
}

/// psd.ts's TEXT_COVERAGE alpha remap (unstyled text composites).
const TEXT_COVERAGE: [(u8, f64); 17] = [
    (0, 0.0), (16, 0.039), (32, 0.082), (48, 0.125), (64, 0.169), (80, 0.216),
    (96, 0.263), (112, 0.310), (128, 0.361), (144, 0.414), (160, 0.473),
    (176, 0.531), (192, 0.598), (208, 0.673), (224, 0.757), (240, 0.861), (255, 1.0),
];

fn remap_text_coverage(px: &mut [u8]) {
    for p in (0..px.len()).step_by(4) {
        let a = px[p + 3];
        if a == 0 || a == 255 {
            continue;
        }
        let mut j = 1;
        while j < TEXT_COVERAGE.len() - 1 && TEXT_COVERAGE[j].0 < a {
            j += 1;
        }
        let (a0, f0) = TEXT_COVERAGE[j - 1];
        let (a1, f1) = TEXT_COVERAGE[j];
        let t = (a - a0) as f64 / (a1 - a0).max(1) as f64;
        px[p + 3] = ((f0 + (f1 - f0) * t) * 255.0).round() as u8;
    }
}

/// Pixels → straight RGBA8 (the ag-psd canvas form), applying the depth
/// downconversions of helpers.imageDataToCanvas. `styled_text` skips the
/// coverage remap (styled text composites through PS's layer-style
/// pipeline, where the stored grid alpha already matches).
fn pixels_to_rgba8(px: &Pixels, is_text: bool, styled_text: bool) -> (Vec<u8>, u32, u32) {
    let (w, h) = px.dims();
    let mut out = match px {
        Pixels::U8 { data, .. } => data.clone(),
        Pixels::U16 { data, .. } => data.iter().map(|v| (*v >> 8) as u8).collect(),
        Pixels::F32 { data, .. } => {
            let mut o = Vec::with_capacity(data.len());
            for (i, v) in data.iter().enumerate() {
                o.push(if i % 4 == 3 {
                    (v * 255.0).round().clamp(0.0, 255.0) as u8
                } else {
                    // the 32-bit convention: sRGB-encoded linear (the corpus
                    // rgb32 fit — PS's stored composite is sRGB-encoded)
                    (crate::deep::srgb_encoded((*v).clamp(0.0, 1.0) as f64) * 255.0).round().clamp(0.0, 255.0) as u8
                });
            }
            o
        }
    };
    if is_text && !styled_text {
        remap_text_coverage(&mut out);
    }
    (out, w as u32, h as u32)
}

/// 32-bit RGB planes → 16-bit RGBA (the deep staging). The float samples are
/// linear; the 16-bit PNG stores the ENCODED value with the same powf(1/2.2)
/// convention the 8-bit staging has always used (it matches the composite
/// view — the rgb32 baseline file pins it). Values outside 0..1 clamp here;
/// the render-side float kernels reintroduce the out-of-range results.
fn pixels_to_rgba16(px: &Pixels) -> (Vec<u16>, u32, u32) {
    let (w, h) = px.dims();
    let out = match px {
        Pixels::U8 { data, .. } => data.iter().map(|&v| (v as u16) * 257).collect(),
        Pixels::U16 { data, .. } => data.clone(),
        Pixels::F32 { data, .. } => data
            .iter()
            .enumerate()
            .map(|(i, v)| {
                if i % 4 == 3 {
                    (*v * 65535.0).round().clamp(0.0, 65535.0) as u16
                } else {
                    (crate::deep::srgb_encoded(f64::from(*v).clamp(0.0, 1.0)) * 65535.0)
                        .round()
                        .clamp(0.0, 65535.0) as u16
                }
            })
            .collect(),
    };
    (out, w as u32, h as u32)
}

struct Ctx {
    assets: Vec<(String, Vec<u8>, u32, u32)>,
    /// R7: 32-bit RGB documents stage their layers as 16-bit PNGs (format v5)
    deep_assets: Vec<(String, Vec<u16>, u32, u32)>,
    /// the document takes the deep stage (the float-kernel kinds only)
    deep32: bool,
    notes: Vec<String>,
    layers_created: usize,
    groups_created: usize,
    masks_imported: usize,
    counter: usize,
    /// PS clipping resolves on the flattened stack (psd.ts clipScope)
    clip_base: Option<String>,
    dropped_effects: usize,
    current_layer: String,
    has_group_mask: bool,
}

impl Ctx {
    fn next_id(&mut self) -> String {
        let id = format!("psd{:03}", self.counter);
        self.counter += 1;
        id
    }
    fn push_asset(&mut self, name: String, rgba: Vec<u8>, w: u32, h: u32) {
        self.assets.push((name, rgba, w, h));
    }
    fn push_deep_asset(&mut self, name: String, rgba: Vec<u16>, w: u32, h: u32) {
        self.deep_assets.push((name, rgba, w, h));
    }
}

/// Lab documents: Photoshop evaluates adjustments on the document's OWN
/// channels — bake onto the bottom pixel layer and consume the adjustment
/// (the same single-layer tree the oracle's native-bake emits). Kernels
/// verbatim from psd-oracle.ts: invert/threshold/posterize (stored values),
/// levels/curves per-channel Lab records, BC on L only, gradient map driven
/// by stored L over Lab stops, and the corpus-fitted colorize.
fn lab_native_bake(psd: &Psd) -> Option<Vec<PsdLayer>> {
    const KINDS: [&str; 8] = ["invert", "threshold", "posterize", "levels", "curves", "brightness/contrast", "gradient map", "photo filter"];
    let adj_layer = psd.children.iter().find(|l| {
        l.adjustment.as_ref().is_some_and(|a| {
            KINDS.contains(&a.kind.as_str())
                || (a.kind == "hue/saturation" && a.master.map(|m| m[0]).unwrap_or(0) == 256)
        })
    })?;
    let adj = adj_layer.adjustment.as_ref().unwrap();
    let bg = psd.children.iter().find(|l| l.canvas.is_some() && l.adjustment.is_none())?;
    let planes = bg.planes.as_ref()?;
    if std::env::var("COMPO_PSD_DBG").is_ok() {
        for (i, p) in planes.iter().enumerate() {
            let mn = p.iter().cloned().fold(f32::MAX, f32::min);
            let mx = p.iter().cloned().fold(f32::MIN, f32::max);
            eprintln!("bake '{}': plane{i} min={mn} max={mx} n={} (children={} bg='{}')", adj.kind, p.len(), psd.children.len(), bg.name);
        }
    }
    let n = planes[0].len();
    let mut pl: Vec<Vec<f32>> = planes.iter().map(|p| p.to_vec()).collect();
    // byte LUT the tone ops read on the stored byte (the oracle's toneLut)
    let apply_lut = |plane: &mut Vec<f32>, lut: &[u8]| {
        for v in plane.iter_mut() {
            let idx = ((*v * 255.0).round() as i64).clamp(0, 255) as usize;
            *v = (f64::from(lut[idx]) / 255.0) as f32;
        }
    };
    match adj.kind.as_str() {
        "invert" => {
            for p in pl.iter_mut() {
                for v in p.iter_mut() {
                    *v = 1.0 - *v;
                }
            }
        }
        "posterize" => {
            let levels = (adj.levels as usize).max(2);
            let band = 255.0 / (levels - 1) as f64;
            for p in pl.iter_mut() {
                for v in p.iter_mut() {
                    let b256 = (f64::from(*v) * 255.0).round() as u32;
                    *v = ((f64::from((b256 * levels as u32) / 256) * band).round() / 255.0) as f32;
                }
            }
        }
        "threshold" => {
            let lvl = f64::from(adj.level);
            for i in 0..n {
                let white = f64::from(pl[0][i]) >= lvl / 255.0;
                pl[0][i] = if white { 1.0 } else { 0.0 };
                pl[1][i] = 0.5;
                pl[2][i] = 0.5;
            }
        }
        // levels/curves: per-channel Lab records (channel 0 = L, 1 = a, 2 = b;
        // no composite record — the master is ignored), stored byte domain
        "levels" => {
            let recs = [adj.red, adj.green, adj.blue];
            for (ch, rec) in recs.iter().enumerate() {
                let Some(rec) = rec else { continue };
                let json = serde_json::json!({
                    "type": "levels",
                    "inBlack": rec.shadow_input.clamp(0, 254),
                    "inWhite": rec.highlight_input.max(rec.shadow_input + 1).clamp(1, 255),
                    "gamma": rec.midtone_input.clamp(0.01, 10.0),
                    "outBlack": rec.shadow_output.clamp(0, 255),
                    "outWhite": rec.highlight_output.clamp(0, 255),
                });
                if let Some(lut) = crate::adjustments::tone_lut(&json) {
                    apply_lut(&mut pl[ch], &lut);
                }
            }
        }
        "curves" => {
            let recs = [adj.curve_red.as_deref(), adj.curve_green.as_deref(), adj.curve_blue.as_deref()];
            for (ch, rec) in recs.iter().enumerate() {
                let Some(rec) = rec else { continue };
                if rec.len() < 2 {
                    continue;
                }
                let mut pts: Vec<(i32, i32)> = rec.to_vec();
                pts.sort_by_key(|p| (p.0, p.1));
                pts.dedup_by_key(|p| p.0);
                if pts.len() < 2 {
                    continue;
                }
                let json = serde_json::json!({
                    "type": "curves",
                    "points": pts.iter().map(|(x, y)| serde_json::json!({"x": (*x).clamp(0, 255), "y": (*y).clamp(0, 255)})).collect::<Vec<_>>(),
                });
                if let Some(lut) = crate::adjustments::tone_lut(&json) {
                    apply_lut(&mut pl[ch], &lut);
                }
            }
        }
        // BC (legacy and modern): the tone curve on L only
        "brightness/contrast" => {
            let json = serde_json::json!({
                "type": "brightness-contrast",
                "brightness": adj.brightness,
                "contrast": adj.contrast,
                "legacy": adj.use_legacy,
            });
            if let Some(lut) = crate::adjustments::tone_lut(&json) {
                apply_lut(&mut pl[0], &lut);
            }
        }
        // gradient map: the stops are LAB colours (l 0..1, a/b −1..1 signed);
        // the ramp is driven by the stored L and interpolated along the Lab
        // channels ('classic' = lerp + midpoint ease + the smoothness spline)
        "gradient map" => {
            let mut stops: Vec<crate::adjustments::Stop> = adj.color_stops.iter().filter_map(|s| {
                match s.color? {
                    crate::psd::model::PsColor::Lab { l, a, b } => Some(crate::adjustments::Stop {
                        pos: s.location.clamp(0.0, 1.0),
                        // plane units ×255 (sample_gradient scales by 255)
                        color: [l * 255.0, (a * 127.0 + 128.0) / 255.0 * 255.0, (b * 127.0 + 128.0) / 255.0 * 255.0],
                    }),
                    _ => None,
                }
            }).collect();
            stops.sort_by(|x, y| x.pos.partial_cmp(&y.pos).unwrap_or(std::cmp::Ordering::Equal));
            let mids: Vec<f64> = adj.color_stops.iter().map(|s| s.midpoint).collect();
            let opts = crate::adjustments::GradientOptions {
                midpoints: if mids.len() > 1 { Some(mids[..mids.len() - 1].to_vec()) } else { None },
                smoothness: Some(adj.smoothness),
                method: Some("classic".into()),
            };
            for i in 0..n {
                let t = if adj.reverse { 1.0 - f64::from(pl[0][i]) } else { f64::from(pl[0][i]) };
                let t = t.clamp(0.0, 1.0);
                for ch in 0..3 {
                    // the stored result quantizes on the document's grids: L
                    // floors on the byte grid (8-bit) or the 32768 grid
                    // (16-bit); a/b floor on the RAW integer grid (16-bit Lab
                    // a/b is integer-based) — collapsing to the byte grid at
                    // 8-bit
                    let v = crate::adjustments::sample_gradient(&stops, t, &opts)[ch] / 255.0;
                    pl[ch][i] = if ch == 0 {
                        if psd.bits_per_channel == 16 {
                            (v * 32768.0).floor() / 32768.0
                        } else {
                            (v * 255.0).floor() / 255.0
                        }
                    } else if psd.bits_per_channel == 16 {
                        ((v * 255.0 - 128.0).floor().clamp(-128.0, 127.0) + 128.0) / 255.0
                    } else {
                        (v * 255.0).floor() / 255.0
                    } as f32;
                }
            }
        }
        // corpus-fitted constants (the 16-bit file pins them to 4 decimals):
        // angle = hue+40°, radius = sat·1.166 raw; the byte file rounds the
        // constant to the byte grid
        "hue/saturation" => {
            let m = adj.master.unwrap_or([0; 7]);
            let (hue, sat, light) = (f64::from(m[1]), f64::from(m[2]), f64::from(m[3]));
            let mag = sat * 1.166;
            let th = (hue + 40.0) * std::f64::consts::PI / 180.0;
            let q = |v: f64| if psd.bits_per_channel == 16 { v / 255.0 } else { (v.round()) / 255.0 };
            let a_const = q(128.0 + mag * th.cos());
            let b_const = q(128.0 + mag * th.sin());
            for i in 0..n {
                let l = f64::from(pl[0][i]);
                // the byte-shift floors on the document's grid (byte at 8-bit,
                // 32768 at 16-bit — the shift ×128 lands on the 15-bit+1 grid)
                pl[0][i] = if psd.bits_per_channel == 16 {
                    (l + (2.55 * light * (1.0 - l) * 128.0).floor() / 32768.0) as f32
                } else {
                    (l + (2.55 * light * (1.0 - l)).floor() / 255.0) as f32
                };
                pl[1][i] = a_const as f32;
                pl[2][i] = b_const as f32;
            }
        }
        // photo filter: pure XYZ-domain chroma scaling —
        // out_XYZ = diag(1−d+d·F_xyz/white)·in_XYZ with L preserved LITERALLY
        // (the corpus shows mean(comp−bg) = 0.00 exactly); no RGB roundtrip
        "photo filter" => {
            let (fl, fa, fb) = match adj.ph_color {
                Some(crate::psd::model::PsColor::Lab { l, a, b }) => (l * 100.0, a * 127.0, b * 127.0),
                _ => (67.19, 0.2609448818897638 * 127.0, 0.5731496062992126 * 127.0),
            };
            let lab_to_xyz = |l: f64, aa: f64, bb: f64| -> [f64; 3] {
                let fy = (l + 16.0) / 116.0;
                let fx = fy + aa / 500.0;
                let fz = fy - bb / 200.0;
                let finv = |t: f64| if t * t * t > 0.008856 { t * t * t } else { (t - 16.0 / 116.0) / 7.787 };
                [finv(fx) * 0.9642, finv(fy), finv(fz) * 0.8251]
            };
            let fxyz = lab_to_xyz(fl, fa, fb);
            // the file carries percent (40 = 40%); ag-psd normalizes to 0..1
            let den = if adj.density > 1.0 { adj.density / 100.0 } else { adj.density };
            let white = [0.9642, 1.0, 0.8251];
            let sv = [0.0, 1.0, 2.0].map(|i| 1.0 - den + den * fxyz[i as usize] / white[i as usize]);
            let f2 = |t: f64| if t > 0.008856 { t.cbrt() } else { 7.787 * t + 16.0 / 116.0 };
            for i in 0..n {
                let (l, a, b) = (f64::from(pl[0][i]), f64::from(pl[1][i]), f64::from(pl[2][i]));
                let xyz = lab_to_xyz(l * 100.0, a * 255.0 - 128.0, b * 255.0 - 128.0);
                let out = [xyz[0] * sv[0], xyz[1] * sv[1], xyz[2] * sv[2]];
                let fx = f2(out[0] / 0.9642);
                let fy = f2(out[1] / 1.0);
                let fz = f2(out[2] / 0.8251);
                let a2 = 500.0 * (fx - fy);
                let b2 = 200.0 * (fy - fz);
                let a_out = (a2 + 128.0) / 255.0;
                let b_out = (b2 + 128.0) / 255.0;
                // the stored chroma rounds on the document's grid (byte at
                // 8-bit, 32768 at 16-bit — corpus: round → mean 0.005/0.31;
                // floor → 0.6)
                let sixteen = psd.bits_per_channel == 16;
                let q = |v: f64| if sixteen { (v * 32768.0).round() / 32768.0 } else { (v * 255.0).round() / 255.0 };
                pl[1][i] = q(a_out) as f32;
                pl[2][i] = q(b_out) as f32;
            }
        }
        _ => unreachable!(),
    }
    let w = psd.width;
    let h = psd.height;
    let mut data = vec![0u8; w * h * 4];
    for i in 0..w * h {
        let (r, g, b) = crate::psd::lab_plane_to_srgb(pl[0][i] as f64, pl[1][i] as f64, pl[2][i] as f64);
        data[i * 4] = (r * 255.0).round().clamp(0.0, 255.0) as u8;
        data[i * 4 + 1] = (g * 255.0).round().clamp(0.0, 255.0) as u8;
        data[i * 4 + 2] = (b * 255.0).round().clamp(0.0, 255.0) as u8;
        data[i * 4 + 3] = 255;
    }
    let mut layer = PsdLayer::default();
    layer.name = format!("native-baked {}", adj.kind);
    layer.blend_mode = "normal".into();
    layer.opacity = 1.0;
    layer.canvas = Some(Pixels::U8 { w, h, data });
    Some(vec![layer])
}

pub fn convert(psd: &Psd) -> Converted {
    let children_baked;
    let children: &Vec<PsdLayer> = if psd.color_mode == 9 {
        children_baked = lab_native_bake(psd).unwrap_or_else(|| psd.children.clone());
        &children_baked
    } else if psd.color_mode == 4 {
        children_baked = match crate::psd::cmyk::cmyk_native_bake(psd) {
            Some(baked) => baked,
            None if psd.bits_per_channel == 16 => {
                // the walker fallback carries no adjustment records (the TS
                // oracle's cmyk16Tree — the honest gap): pixel layers only
                psd.children.iter().filter(|l| l.adjustment.is_none()).cloned().collect()
            }
            None => psd.children.clone(),
        };
        &children_baked
    } else {
        &psd.children
    };
    // R7: 32-bit RGB documents stage deep ONLY when their adjustment is one
    // of the float-kernel kinds — those render better in the float walk; the
    // other adjustments are corpus-exact through the 8-bit stage and keep it
    let deep32 = psd.color_mode == 3
        && psd.bits_per_channel == 32
        && psd.children.iter().any(|l| {
            l.adjustment.as_ref().map(|a| matches!(a.kind.as_str(), "hue/saturation" | "selective color" | "black & white" | "photo filter")).unwrap_or(false)
        });
    let mut ctx = Ctx {
        assets: vec![], notes: vec![], layers_created: 0, groups_created: 0,
        masks_imported: 0, counter: 0, clip_base: None, dropped_effects: 0, current_layer: String::new(),
        has_group_mask: false, deep_assets: vec![], deep32,
    };
    let mut layers: Vec<Value> = Vec::new();
    walk_children(psd, children, None, &mut layers, &mut ctx, false);
    if ctx.dropped_effects > 0 {
        ctx.notes.push(format!("{} 处图层样式（图案叠加/渐变描边等）暂不支持，已跳过", ctx.dropped_effects));
    }
    let needs_v3 = ctx.has_group_mask;
    let mut canvas = json!({ "width": psd.width, "height": psd.height });
    if psd.bits_per_channel == 32 {
        canvas["linear"] = json!(true);
    }
    if psd.color_mode == 1 {
        canvas["gray"] = json!(true);
    }
    let mut manifest = json!({
        "format": "compo-project",
        "version": if !ctx.deep_assets.is_empty() { 5 } else if needs_v3 { 3 } else { 2 },
        "canvas": canvas,
        "layers": layers,
    });
    // spot channels: the composite's extra planes preserved as gray assets
    // (v1 keeps the data — the composite does not paint spot inks yet)
    let mut assets = ctx.assets;
    if !psd.spot_planes.is_empty() {
        let mut sc = Vec::new();
        for (i, plane) in psd.spot_planes.iter().enumerate() {
            let mut rgba = vec![0u8; plane.len() * 4];
            for (p, g) in plane.iter().enumerate() {
                rgba[p * 4] = *g;
                rgba[p * 4 + 1] = *g;
                rgba[p * 4 + 2] = *g;
                rgba[p * 4 + 3] = 255;
            }
            let file = format!("images/spot-{}.png", i + 1);
            let name = psd.spot_names.get(i).cloned().unwrap_or_else(|| format!("Spot {}", i + 1));
            assets.push((file.clone(), rgba, psd.width as u32, psd.height as u32));
            // the ink paints black until a color is set (matches the TS import)
            sc.push(json!({ "name": name, "file": file, "color": [0, 0, 0] }));
        }
        manifest["spotChannels"] = json!(sc);
    }
    Converted {
        manifest,
        assets,
        deep_assets: ctx.deep_assets,
        notes: ctx.notes,
        layers_created: ctx.layers_created,
        groups_created: ctx.groups_created,
        masks_imported: ctx.masks_imported,
    }
}

fn walk_children(psd: &Psd, children: &[PsdLayer], parent: Option<&str>, out: &mut Vec<Value>, ctx: &mut Ctx, parent_hidden: bool) {
    // psd.ts keeps ag-psd's bottom-first order verbatim
    for child in children {
        crate::cancel_checkpoint();
        ctx.current_layer = child.name.clone();
        let id = ctx.next_id();
        if child.children.is_some() && child.divider_type != 3 {
            let mut layer = Map::new();
            layer.insert("id".into(), json!(id));
            layer.insert("name".into(), json!(if child.name.is_empty() { format!("组 {id}") } else { child.name.clone() }));
            layer.insert("kind".into(), json!("image"));
            layer.insert("isGroup".into(), json!(true));
            if let Some(p) = parent {
                layer.insert("parentId".into(), json!(p));
            }
            layer.insert("visible".into(), json!(!(child.hidden || parent_hidden)));
            layer.insert("opacity".into(), json!(child.opacity));
            out.push(Value::Object(layer));
            ctx.groups_created += 1;
            // group pixel masks bake to the canvas (compo composites a masked
            // group on a scratch surface — the exact analogue)
            attach_pixel_mask(psd, child, &id, true, out.last_mut().unwrap(), ctx);
            attach_vector_mask(psd, child, &id, out.last_mut().unwrap(), ctx);
            walk_children(psd, child.children.as_ref().unwrap(), Some(&id), out, ctx, parent_hidden || child.hidden);
            continue;
        }
        if child.divider_type == 3 {
            continue; // bounding divider records never convert
        }
        // adjustment layers
        if let Some(adj) = &child.adjustment {
            let gray_doc = psd.color_mode == 1;
            match map_adjustment(adj, &child.name, &mut ctx.notes, gray_doc) {
                Some(mapped) => {
                    let mut layer = Map::new();
                    layer.insert("id".into(), json!(id));
                    layer.insert("name".into(), json!(if child.name.is_empty() { format!("调整 {id}") } else { child.name.clone() }));
                    layer.insert("kind".into(), json!("adjustment"));
                    layer.insert("adjustment".into(), mapped);
                    layer.insert("visible".into(), json!(!(child.hidden || parent_hidden)));
                    layer.insert("opacity".into(), json!(child.opacity));
                    if let Some(f) = fill_opacity_of(child) {
                        layer.insert("fillOpacity".into(), json!(f));
                    }
                    if let Some(p) = parent {
                        layer.insert("parentId".into(), json!(p));
                    }
                    let adj_blend = blend_map(&child.blend_mode);
                    if let Some(b) = adj_blend {
                        if b != "normal" {
                            layer.insert("blendMode".into(), json!(b));
                        }
                    } else if !child.blend_mode.is_empty() && child.blend_mode != "normal" {
                        ctx.notes.push(format!("调整层 \"{}\" 的混合模式 \"{}\" 映射为 normal", child.name, child.blend_mode));
                    }
                    if let Some(m) = &child.mask {
                        if !m.disabled && m.canvas.is_some() {
                            // bake to the canvas (adjustment masks stretch at composite time)
                            let name = format!("images/{id}.mask.png");
                            if bake_mask_asset(psd, child, psd.width, psd.height, 0, 0, &name, ctx) {
                                layer.insert("mask".into(), json!({
                                    "file": name, "enabled": true, "linked": true
                                }));
                                ctx.masks_imported += 1;
                            }
                        }
                    }
                    out.push(Value::Object(layer));
                    ctx.layers_created += 1;
                    attach_vector_mask(psd, child, &id, out.last_mut().unwrap(), ctx);
                    note_clip(child, &id, ctx, out.last_mut().unwrap(), false);
                    continue;
                }
                None => {
                    ctx.notes.push(format!("跳过调整层 \"{}\"（类型 \"{}\" 无对应调整）", child.name, adj.kind));
                    continue;
                }
            }
        }
        // fill layers (SoCo/GdFl/PtFl)
        if let Some(vf) = &child.vector_fill {
            if handle_fill_layer(psd, child, vf, &id, parent, out, ctx, parent_hidden) {
                continue;
            }
        }
        // raster layers
        let Some(canvas_px) = &child.canvas else {
            ctx.notes.push(format!("跳过空图层 \"{}\"", child.name));
            continue;
        };
        let styled_text = child.effects.as_ref().map(effects_enabled).unwrap_or(false)
            || child.blend_mode != "normal"
            || child.opacity < 1.0;
        let deep32 = ctx.deep32;
        let (mut rgba, mut w, mut h) = pixels_to_rgba8(canvas_px, child.text.is_some(), styled_text);
        let mut mask_rgba: Option<(Vec<u8>, u32, u32)> = None;
        if let Some(m) = &child.mask {
            if !m.disabled {
                if let Some(mc) = &m.canvas {
                    mask_rgba = Some(pixels_to_rgba8(mc, false, false));
                }
            }
        }
        // B2: a placed smart object with a custom warp — the mesh bakes on
        // import (the layer image = the warp result at its DOC-px bounds;
        // the transform becomes that rect), mirroring psd.ts's raw-fallback
        // bridge. Before canvas_boundary: the TS bake reads the raw planes.
        let mut warp_rect: Option<(i64, i64, usize, usize)> = None;
        if let Some(sold) = &child.sold {
            if let Some(mesh) = crate::psd::warp::parse_warp_mesh(sold) {
                if mesh.style == "warpCustom" {
                    let (baked, bw, bh, bl, bt) = crate::psd::warp::bake_warp_mesh(&rgba, w as usize, h as usize, &mesh);
                    rgba = baked;
                    w = bw as u32;
                    h = bh as u32;
                    warp_rect = Some((bl, bt, bw, bh));
                    ctx.notes.push(format!("智能对象 \"{}\" 的变形网格（{}）已烘焙（warpCustom）", child.name, mesh.style));
                }
            }
        }
        crate::canvas_boundary(&mut rgba, crate::SKIA_WRITE);
        if let Some((mr, _, _)) = mask_rgba.as_mut() {
            crate::canvas_boundary(mr, crate::SKIA_WRITE);
        }
        let mut layer = Map::new();
        layer.insert("id".into(), json!(id));
        layer.insert("name".into(), json!(if child.name.is_empty() { format!("图层 {id}") } else { child.name.clone() }));
        layer.insert("kind".into(), json!("image"));
        layer.insert("imageFile".into(), json!(format!("images/{id}.png")));
        layer.insert("visible".into(), json!(!(child.hidden || parent_hidden)));
        layer.insert("opacity".into(), json!(child.opacity));
        if let Some(f) = fill_opacity_of(child) {
            layer.insert("fillOpacity".into(), json!(f));
        }
        if let Some(p) = parent {
            layer.insert("parentId".into(), json!(p));
        }
        if let Some(b) = blend_map(&child.blend_mode) {
            if b != "normal" {
                layer.insert("blendMode".into(), json!(b));
            }
        } else if !child.blend_mode.is_empty() && child.blend_mode != "normal" {
            ctx.notes.push(format!("图层 \"{}\" 的混合模式 \"{}\" 映射为 normal", child.name, child.blend_mode));
        }
        let fx = map_effects(child, ctx);
        let has_fx = fx.is_some();
        if let Some(f) = fx {
            layer.insert("effects".into(), f);
        }
        if !has_fx {
            if let Some(bi) = map_blending_ranges(child) {
                layer.insert("blendIf".into(), bi);
            }
        }
        let (left, top): (i64, i64) = warp_rect.map(|(l, t, _, _)| (l, t)).unwrap_or((child.left as i64, child.top as i64));
        if warp_rect.is_some() || left != 0 || top != 0 || w != psd.width as u32 || h != psd.height as u32 {
            layer.insert("transform".into(), json!({ "x": left, "y": top, "width": w, "height": h }));
        }
        // masks bake to the layer rect with the defaultColor surround
        if let Some((mr, mw, mh)) = mask_rgba {
            let m = child.mask.as_ref().unwrap();
            let name = format!("images/{id}.mask.png");
            if bake_mask_from(&mr, mw, mh, m, w, h, (m.left - left as i32, m.top - top as i32), &name, ctx) {
                layer.insert("mask".into(), json!({ "file": name, "enabled": true, "linked": true }));
                ctx.masks_imported += 1;
            }
        }
        // text layers keep their spec
        if let Some(td) = &child.text {
            layer.insert("text".into(), json!({
                "content": td.text,
                "font": match &td.font_name {
                    Some(n) => format!("\"{n}\", system-ui, sans-serif"),
                    None => "\"Microsoft YaHei\", system-ui, sans-serif".to_string(),
                },
                "size": (td.font_size.unwrap_or(48.0).round() as i32).clamp(1, 1000),
                "color": match td.fill_color {
                    Some(c) => [c[0].round() as i64, c[1].round() as i64, c[2].round() as i64],
                    None => [0, 0, 0],
                },
                "align": "left",
                "originX": td.left.round() as i64,
                "originY": td.top.round() as i64,
            }));
            ctx.notes.push(format!("文本层 \"{}\" 已映射为可编辑 TextSpec", child.name));
        }
        if deep32 {
            let (rgba16, w16, h16) = pixels_to_rgba16(canvas_px);
            ctx.push_deep_asset(format!("images/{id}.png"), rgba16, w16, h16);
        } else {
            ctx.push_asset(format!("images/{id}.png"), rgba, w, h);
        }
        out.push(Value::Object(layer));
        ctx.layers_created += 1;
        attach_pattern_overlay(psd, child, out.last_mut().unwrap(), &id, ctx);
        attach_vector_mask(psd, child, &id, out.last_mut().unwrap(), ctx);
        note_clip(child, &id, ctx, out.last_mut().unwrap(), true);
    }
}

/// psd.ts attachPatternOverlay: the effect's pattern id → the document's
/// decoded pattern pixels, saved as one small asset per using layer. The
/// rows flip once at the asset (ag-psd's pattern decode quirk — measured);
/// the v11 phase folds into layer-local coords (doc phase − layer origin).
fn attach_pattern_overlay(psd: &Psd, child: &PsdLayer, layer: &mut Value, id: &str, ctx: &mut Ctx) {
    let Some(e) = child.effects.as_ref().and_then(|f| f.pattern_overlay.as_ref()) else { return };
    if !e.enabled { return; }
    let Some(info) = psd.patterns.iter().find(|p| p.id == e.pattern_id) else {
        ctx.notes.push(format!("图层 \"{}\" 的图案叠加缺少图案像素，已跳过", child.name));
        return;
    };
    let pw = info.right.saturating_sub(info.left).max(1) as usize;
    let ph = info.bottom.saturating_sub(info.top).max(1) as usize;
    if info.data.len() < pw * ph * 4 { return; }
    // NO row flip: the raw decode = the orientation Photoshop tiles (measured
    // against psd-tools' own panel for this very pattern — their composite
    // sits at 0.13 from PS's re-save; the flipped asset inverted the waves)
    ctx.push_asset(format!("images/{id}.pattern.png"), info.data.clone(), pw as u32, ph as u32);
    let mut po = serde_json::Map::new();
    po.insert("patternFile".into(), json!(format!("images/{id}.pattern.png")));
    po.insert("scale".into(), json!(((e.scale * 100.0).round() as i64).clamp(1, 1000)));
    po.insert("opacity".into(), json!(e.opacity));
    let blend = blnm(&e.blend_mode).unwrap_or("normal");
    if blend != "normal" {
        po.insert("blend".into(), json!(blend));
    }
    po.insert("phase".into(), json!([e.phase.0 - child.left as f64, e.phase.1 - child.top as f64]));
    let obj = layer.as_object_mut().expect("layer object");
    let fx = obj.entry("effects").or_insert_with(|| json!({}));
    if let Some(m) = fx.as_object_mut() {
        m.insert("patternOverlay".into(), Value::Object(po));
    }
}

/// psd.ts's fill-layer arms (SoCo shape / GdFl shape+overlay / PtFl tile /
/// rasterized gradient). Returns false when the fill falls through to pixels.
fn handle_fill_layer(psd: &Psd, child: &PsdLayer, vf: &VectorFill, id: &str, parent: Option<&str>, out: &mut Vec<Value>, ctx: &mut Ctx, parent_hidden: bool) -> bool {
    let left = child.left;
    let top = child.top;
    // a path-backed shape (vmsk knots present) keeps its own bounds — the
    // vector mask clips the fill to the path, and enlarging to the canvas
    // would shift the gradient axis off Photoshop's layer-bounds mapping
    let path_backed = child.vector_mask.as_ref().map(|m| !m.paths.is_empty()).unwrap_or(false);
    let (w, h) = if path_backed {
        (((child.right - left).max(1)) as u32, ((child.bottom - top).max(1)) as u32)
    } else {
        (((child.right - left).max(1)).max(psd.width as i32) as u32, ((child.bottom - top).max(1)).max(psd.height as i32) as u32)
    };
    match vf {
        VectorFill::Color { color } => {
            let (r, g, b) = color_and_rgb(color);
            let mut layer = base_fill_layer(child, id, parent, w, h, parent_hidden);
            // geometry-aware (ISSUES #9): classify the path-backed outline —
            // 4 curved anchors = ellipse, 8 mixed = roundrect, else rect —
            // and BAKE the path silhouette into the raster (solid rect
            // assets painted ellipses as rectangles)
            let kind = if path_backed {
                child.vector_mask.as_ref().and_then(|m| crate::psd::classify_shape_geometry(&m.paths)).unwrap_or("rect")
            } else {
                "rect"
            };
            layer.insert("shape".into(), json!({ "kind": kind, "x0": 0, "y0": 0, "x1": w, "y1": h, "color": [r, g, b] }));
            let mut rgba = if path_backed && kind != "rect" {
                let mut shifted = child.vector_mask.as_ref().unwrap().paths.clone();
                for p in shifted.iter_mut() {
                    for k in p.knots.iter_mut() {
                        for pt in k.points.iter_mut() {
                            pt.0 -= f64::from(left);
                            pt.1 -= f64::from(top);
                        }
                    }
                }
                let mut px = solid_rgba(r, g, b, w, h);
                if let Some(sil) = crate::psd::rasterize_vector_mask(&shifted, w as usize, h as usize) {
                    for (i, b) in px.iter_mut().enumerate() {
                        if i % 4 == 3 {
                            *b = (*b as u32 * sil[(i / 4) * 4 + 3] as u32 / 255).min(255) as u8;
                        }
                    }
                }
                px
            } else {
                solid_rgba(r, g, b, w, h)
            };
            crate::canvas_boundary(&mut rgba, crate::SKIA_WRITE);
            ctx.push_asset(format!("images/{id}.png"), rgba, w, h);
            ctx.notes.push(format!("填充层 \"{}\" → 可编辑形状图层", child.name));
            out.push(Value::Object(layer));
            ctx.layers_created += 1;
            let last = out.last_mut().unwrap();
            if let Some(f) = map_effects(child, ctx) {
                last["effects"] = f;
            }
            attach_pattern_overlay(psd, child, last, id, ctx);
            attach_pixel_mask(psd, child, id, false, last, ctx);
            attach_vector_mask(psd, child, id, last, ctx);
            note_clip(child, id, ctx, last, true);
            true
        }
        VectorFill::Gradient { angle, reverse, stops, .. } => {
            let mut mapped: Vec<(f64, [u8; 3])> = stops.iter().filter_map(|s| {
                s.color.map(|c| {
                    let (r, g, b) = color_and_rgb(&Some(c));
                    (s.location, [r, g, b])
                })
            }).collect();
            mapped.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            if *reverse {
                mapped.reverse();
            }
            if mapped.len() < 2 {
                return false; // rasterized-pixel fallback (also a no-op here → skip)
            }
            let stops_json: Vec<Value> = mapped.iter().map(|(p, c)| json!({ "pos": p, "color": c })).collect();
            let base = mapped[0].1;
            let mut layer = base_fill_layer(child, id, parent, w, h, parent_hidden);
            layer.insert("shape".into(), json!({ "kind": "rect", "x0": 0, "y0": 0, "x1": w, "y1": h, "color": base }));
            let mut rgba = solid_rgba(base[0], base[1], base[2], w, h);
            crate::canvas_boundary(&mut rgba, crate::SKIA_WRITE);
            ctx.push_asset(format!("images/{id}.png"), rgba, w, h);
            ctx.notes.push(format!("填充层 \"{}\" → 渐变填充 → 可编辑形状 + 渐变叠加", child.name));
            layer.insert("effects".into(), json!({
                "gradientOverlay": { "angle": (*angle).round(), "stops": stops_json, "opacity": 1 }
            }));
            out.push(Value::Object(layer));
            ctx.layers_created += 1;
            let last = out.last_mut().unwrap();
            if let Some(f) = map_effects(child, ctx) {
                let mut merged = last.get("effects").cloned().unwrap_or(json!({}));
                if let (Some(m), Some(f)) = (merged.as_object_mut(), f.as_object()) {
                    for (k, v) in f {
                        m.insert(k.clone(), v.clone());
                    }
                }
                last["effects"] = merged;
            }
            attach_pattern_overlay(psd, child, last, id, ctx);
            attach_pixel_mask(psd, child, id, false, last, ctx);
            attach_vector_mask(psd, child, id, last, ctx);
            note_clip(child, id, ctx, last, true);
            true
        }
        VectorFill::Pattern { .. } => false,
    }
}

fn base_fill_layer(child: &PsdLayer, id: &str, parent: Option<&str>, w: u32, h: u32, parent_hidden: bool) -> Map<String, Value> {
    let mut layer = Map::new();
    layer.insert("id".into(), json!(id));
    layer.insert("name".into(), json!(if child.name.is_empty() { format!("填充 {id}") } else { child.name.clone() }));
    layer.insert("kind".into(), json!("image"));
    layer.insert("imageFile".into(), json!(format!("images/{id}.png")));
    layer.insert("visible".into(), json!(!(child.hidden || parent_hidden)));
    layer.insert("opacity".into(), json!(child.opacity));
    if let Some(f) = fill_opacity_of(child) {
        layer.insert("fillOpacity".into(), json!(f));
    }
    layer.insert("transform".into(), json!({ "x": child.left, "y": child.top, "width": w, "height": h }));
    if let Some(p) = parent {
        layer.insert("parentId".into(), json!(p));
    }
    layer
}

fn solid_rgba(r: u8, g: u8, b: u8, w: u32, h: u32) -> Vec<u8> {
    let mut rgba = vec![0u8; (w * h * 4) as usize];
    for p in (0..rgba.len()).step_by(4) {
        rgba[p] = r;
        rgba[p + 1] = g;
        rgba[p + 2] = b;
        rgba[p + 3] = 255;
    }
    rgba
}

fn color_and_rgb(color: &Option<PsColor>) -> (u8, u8, u8) {
    match color {
        Some(PsColor::Rgb { r, g, b }) => (
            r.round().clamp(0.0, 255.0) as u8,
            g.round().clamp(0.0, 255.0) as u8,
            b.round().clamp(0.0, 255.0) as u8,
        ),
        Some(PsColor::Gray { k }) => {
            let v = (255.0 - k).round().clamp(0.0, 255.0) as u8;
            (v, v, v)
        }
        _ => (0, 0, 0),
    }
}

fn fill_opacity_of(child: &PsdLayer) -> Option<f64> {
    let f = child.fill_opacity?;
    (f < 1.0).then(|| f.max(0.0))
}

fn effects_enabled(e: &Effects) -> bool {
    let shadow_on = |v: &Option<Vec<ShadowEffect>>| v.as_ref().map(|s| s.iter().any(|x| x.enabled)).unwrap_or(false);
    shadow_on(&e.drop_shadow) || shadow_on(&e.inner_shadow)
        || e.outer_glow.as_ref().map(|g| g.enabled).unwrap_or(false)
        || e.inner_glow.as_ref().map(|g| g.enabled).unwrap_or(false)
        || e.bevel.as_ref().map(|b| b.enabled).unwrap_or(false)
        || e.solid_fill.as_ref().map(|s| s.iter().any(|x| x.enabled)).unwrap_or(false)
        || e.pattern_overlay.as_ref().map(|p| p.enabled).unwrap_or(false)
        || e.gradient_overlay.as_ref().map(|g| g.iter().any(|x| x.enabled)).unwrap_or(false)
        || e.satin.as_ref().map(|s| s.enabled).unwrap_or(false)
        || e.stroke.as_ref().map(|s| s.iter().any(|x| x.enabled)).unwrap_or(false)
}

fn note_clip(child: &PsdLayer, id: &str, ctx: &mut Ctx, layer: &mut Value, can_be_base: bool) {
    if child.clipping {
        if let Some(base) = &ctx.clip_base {
            layer["clipTo"] = json!(base);
            // PSD clips fold the child into the base's source (the child's
            // ink replaces the base color inside the base's own alpha) — see
            // tree.rs; the plain alpha multiply dilutes the ink where the
            // base carries under-effects (corpus 我超勇猛 text fringe).
            layer["clipFold"] = json!(true);
        } else {
            ctx.notes.push(format!("图层 \"{}\" 的剪贴蒙版基底不支持，已忽略", child.name));
        }
    } else {
        ctx.clip_base = if can_be_base { Some(id.to_string()) } else { None };
    }
}

/// psd.ts attachPixelMask: undecoded/uniform-contradictory folder masks are
/// dropped; image masks bake to the layer rect with the defaultColor fill.
fn attach_pixel_mask(psd: &Psd, child: &PsdLayer, id: &str, is_group: bool, layer: &mut Value, ctx: &mut Ctx) {
    let Some(m) = &child.mask else { return };
    if m.disabled {
        return;
    }
    let Some(mc) = &m.canvas else { return };
    let (mr, mw, mh) = pixels_to_rgba8(mc, false, false);
    // maskIsUndecoded: a fully transparent canvas, or a FOLDER mask that is
    // uniform and disagrees with the record's defaultColor
    {
        let mut opaque = false;
        let mut first: i32 = -1;
        let mut uniform = true;
        for p in (0..mr.len()).step_by(4) {
            if mr[p + 3] > 0 {
                opaque = true;
            }
            if first < 0 {
                first = mr[p] as i32;
            } else if mr[p] as i32 != first {
                uniform = false;
            }
        }
        if !opaque || (is_group && uniform && first != m.default_color as i32) {
            ctx.notes.push(format!("图层 \"{}\" 的蒙版数据无法解码，已按无蒙版导入", child.name));
            return;
        }
    }
    let (lw, lh): (u32, u32) = if is_group {
        (psd.width as u32, psd.height as u32)
    } else {
        ((child.right - child.left).max(0) as u32, (child.bottom - child.top).max(0) as u32)
    };
    let name = format!("images/{id}.mask.png");
    let dx = if is_group { 0 } else { m.left - child.left };
    let dy = if is_group { 0 } else { m.top - child.top };
    if lw > 0 && lh > 0 && bake_mask_from(&mr, mw, mh, m, lw, lh, (dx, dy), &name, ctx) {
        layer["mask"] = json!({ "file": name, "enabled": true, "linked": true });
        ctx.masks_imported += 1;
        if is_group {
            ctx.has_group_mask = true;
        }
    }
}

/// bakedMaskDataUrl: the mask pasted at (dx,dy) into a w×h canvas filled
/// with the mask's defaultColor (the surround ships inside the asset).
fn bake_mask_asset(psd: &Psd, child: &PsdLayer, w: usize, h: usize, dx: i32, dy: i32, name: &str, ctx: &mut Ctx) -> bool {
    let Some(m) = &child.mask else { return false };
    let Some(mc) = &m.canvas else { return false };
    let (src, mw, mh) = pixels_to_rgba8(mc, false, false);
    bake_mask_from(&src, mw, mh, m, w as u32, h as u32, (dx, dy), name, ctx)
}

fn bake_mask_from(src: &[u8], mw: u32, mh: u32, m: &LayerMask, w: u32, h: u32, d: (i32, i32), name: &str, ctx: &mut Ctx) -> bool {
    if w == 0 || h == 0 || mw == 0 || mh == 0 {
        return false;
    }
    let fill = m.default_color;
    let mut out = vec![0u8; (w * h * 4) as usize];
    for p in (0..out.len()).step_by(4) {
        out[p] = fill;
        out[p + 1] = fill;
        out[p + 2] = fill;
        out[p + 3] = 255;
    }
    let (dx, dy) = d;
    let x0 = dx.max(0) as u32;
    let y0 = dy.max(0) as u32;
    let x1 = w.min((dx + mw as i32).max(0) as u32);
    let y1 = h.min((dy + mh as i32).max(0) as u32);
    for y in y0..y1 {
        for x in x0..x1 {
            let s = (((y as i32 - dy) as u32 * mw + (x - dx as u32) * 0 + ((x as i32 - dx) as u32)) * 4) as usize;
            let t = ((y * w + x) * 4) as usize;
            if s + 2 < src.len() && t + 2 < out.len() {
                out[t] = src[s];
                out[t + 1] = src[s + 1];
                out[t + 2] = src[s + 2];
            }
        }
    }
    crate::canvas_boundary(&mut out, crate::SKIA_WRITE);
    ctx.push_asset(name.to_string(), out, w, h);
    true
}

/// psd.ts attachVectorMask — a whole-canvas raster is "reveal all" (no-op).
fn attach_vector_mask(psd: &Psd, child: &PsdLayer, id: &str, layer: &mut Value, ctx: &mut Ctx) {
    let Some(vm) = &child.vector_mask else { return };
    if vm.disable || vm.paths.is_empty() {
        return;
    }
    match crate::psd::rasterize_vector_mask(&vm.paths, psd.width, psd.height) {
        Some(mut rgba) => {
            crate::canvas_boundary(&mut rgba, crate::SKIA_WRITE);
            let mut covered = 0usize;
            for p in (0..rgba.len()).step_by(4) {
                if rgba[p] > 8 {
                    covered += 1;
                }
            }
            if covered >= psd.width * psd.height * 999 / 1000 {
                return;
            }
            let name = format!("images/{id}.mask.png");
            if layer.get("mask").is_some() {
                ctx.notes.push(format!("图层 \"{}\" 同时带有像素与矢量蒙版，仅导入像素蒙版", child.name));
                return;
            }
            ctx.push_asset(name.clone(), rgba, psd.width as u32, psd.height as u32);
            layer["mask"] = json!({
                "file": name, "enabled": true, "linked": true,
                "maskLinked": false,
                "maskPlacement": { "x": 0, "y": 0, "width": psd.width, "height": psd.height },
            });
            ctx.masks_imported += 1;
        }
        None => {
            ctx.notes.push(format!("图层 \"{}\" 的矢量蒙版未导入（路径栅格化待接入）", child.name));
        }
    }
}

// ------------------------------------------------------------- effects map

/// psd.ts mapEffects → compo LayerEffects JSON.
fn map_effects(child: &PsdLayer, ctx: &mut Ctx) -> Option<Value> {
    let e = child.effects.as_ref()?;
    let mut out = Map::new();
    let rgb = |c: &Option<PsColor>| -> [i64; 3] { let (r, g, b) = color_and_rgb(c); [r as i64, g as i64, b as i64] };
    let clamp = |v: f64, lo: f64, hi: f64| v.max(lo).min(hi);
    let insert_shadow = |list: &Option<Vec<ShadowEffect>>, kind: &str, out: &mut Map<String, Value>| {
        if let Some(l) = list {
            if let Some(s) = l.iter().find(|s| s.enabled).or_else(|| l.first()) {
                if s.enabled && (s.size > 0.0 || s.distance > 0.0) {
                    out.insert(kind.to_string(), json!({
                        "angle": s.angle.round(),
                        "distance": clamp(s.distance, 0.0, 5000.0),
                        "blur": clamp(s.size, 0.0, 5000.0),
                        "color": rgb(&s.color),
                        "opacity": s.opacity,
                    }));
                }
            }
        }
    };
    insert_shadow(&e.drop_shadow, "shadow", &mut out);
    insert_shadow(&e.inner_shadow, "innerShadow", &mut out);
    if let Some(list) = &e.stroke {
        let st = list.iter().find(|s| s.enabled).or_else(|| list.first());
        if let Some(st) = st {
            if st.enabled && st.size > 0.0 {
                let grad = st.gradient.as_ref().filter(|_| st.fill_type == "gradient");
                if st.fill_type != "color" && grad.is_none() {
                    ctx.dropped_effects += 1;
                    ctx.notes.push(format!("描边样式 '{}' fill_type={} size={} 已跳过", ctx.current_layer, st.fill_type, st.size));
                }
                let mut stroke_obj = Map::new();
                stroke_obj.insert("size".into(), json!(clamp(st.size, 0.0, 500.0)));
                stroke_obj.insert("color".into(), json!(rgb(&st.color)));
                stroke_obj.insert("opacity".into(), json!(st.opacity));
                stroke_obj.insert("inside".into(), json!(st.position == "inside"));
                stroke_obj.insert("position".into(), json!(st.position));
                // PSD strokes composite their beside half the way Photoshop
                // does: band + layer share the boundary pixel by union, not
                // plain-under (see effects.rs; corpus 我超勇猛 text fringe).
                stroke_obj.insert("union".into(), json!(true));
                if let Some(g) = grad {
                    // the ring paints the gradient along the layer bounds
                    // (gradientOverlay's axis); Rvrs reverses the stop order
                    let mut stops: Vec<&(f64, Option<PsColor>)> = g.stops.iter().collect();
                    if st.gradient_reverse {
                        stops.reverse();
                    }
                    let stop_json: Vec<Value> = stops.iter().map(|(loc, c)| json!({
                        "pos": clamp(*loc, 0.0, 1.0),
                        "color": json!(rgb(c)),
                    })).collect();
                    stroke_obj.insert("gradient".into(), json!({
                        "angle": st.gradient_angle,
                        "stops": stop_json,
                    }));
                }
                out.insert("stroke".into(), Value::Object(stroke_obj));
            }
        }
    }
    if let Some(fills) = &e.solid_fill {
        // multiple overlays fold into one equivalent (psd.ts's measured blend)
        let active: Vec<&SolidFillEffect> = fills.iter().filter(|f| f.enabled && f.color.is_some()).collect();
        if !active.is_empty() {
            let mut color = rgb(&active[0].color);
            let mut op = active[0].opacity;
            for f in &active[1..] {
                let o = f.opacity;
                let c = rgb(&f.color);
                let next_op = o + op * (1.0 - o);
                if next_op > 0.0 {
                    for k in 0..3 {
                        color[k] = ((c[k] as f64 * o + color[k] as f64 * op * (1.0 - o)) / next_op).round() as i64;
                    }
                    op = next_op;
                }
            }
            out.insert("colorOverlay".into(), json!({ "color": color, "opacity": op }));
        }
    }
    let curve_of = |c: &Option<ContourCurve>| -> Option<Value> {
        let mut pts: Vec<(i64, i64)> = c.as_ref()?.iter()
            .map(|(x, y)| ((*x).round().clamp(0.0, 255.0) as i64, (*y).round().clamp(0.0, 255.0) as i64))
            .collect();
        pts.sort();
        pts.dedup_by_key(|p| p.0);
        if pts.len() < 2 {
            return None;
        }
        if pts.len() == 2 && pts[0] == (0, 0) && pts[1] == (255, 255) {
            return None;
        }
        Some(json!(pts.iter().map(|(x, y)| json!({ "x": x, "y": y })).collect::<Vec<_>>()))
    };
    let glow_of = |g: &GlowEffect, kind: &str, out: &mut Map<String, Value>| {
        if !g.enabled || g.size <= 0.0 {
            return;
        }
        let mut v = json!({
            "size": clamp(g.size, 0.0, 500.0),
            "color": rgb(&g.color),
            "opacity": g.opacity,
            "technique": if g.technique.as_deref() == Some("precise") { "precise" } else { "softer" },
            "spread": clamp(g.choke.unwrap_or(0.0) / 100.0, 0.0, 1.0),
            "range": clamp(g.range.unwrap_or(0.5), 0.01, 1.0),
            "blend": if g.blend_mode == "normal" { "normal" } else { "screen" },
        });
        if let Some(c) = curve_of(&g.contour) {
            v["contour"] = c;
        }
        if let Some(grad) = &g.gradient {
            let mut stops: Vec<(f64, [i64; 3])> = grad.stops.iter().map(|(p, c)| (*p, rgb(c))).collect();
            stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            if stops.len() >= 2 {
                v["gradient"] = json!({ "stops": stops.iter().map(|(p, c)| json!({ "pos": p, "color": c })).collect::<Vec<_>>() });
            }
        }
        if kind == "innerGlow" {
            v["source"] = json!(if g.source.as_deref() == Some("center") { "center" } else { "edge" });
        }
        out.insert(kind.to_string(), v);
    };
    if let Some(g) = &e.outer_glow {
        glow_of(g, "outerGlow", &mut out);
    }
    if let Some(g) = &e.inner_glow {
        glow_of(g, "innerGlow", &mut out);
    }
    if let Some(list) = &e.gradient_overlay {
        let go = list.iter().find(|g| g.enabled).or_else(|| list.first());
        if let Some(go) = go {
            if go.enabled && go.stops.len() >= 2 {
                let mut stops: Vec<(f64, [i64; 3])> = go.stops.iter().map(|(p, c, _)| (*p, rgb(c))).collect();
                stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                out.insert("gradientOverlay".into(), json!({
                    "angle": go.angle.round(),
                    "stops": stops.iter().map(|(p, c)| json!({ "pos": p, "color": c })).collect::<Vec<_>>(),
                    "opacity": go.opacity,
                }));
            }
        }
    }
    if let Some(s) = &e.satin {
        if s.enabled && s.color.is_some() {
            let mut v = json!({
                "color": rgb(&s.color),
                "opacity": s.opacity,
                "angle": s.angle.round(),
                "distance": clamp(s.distance, 0.0, 5000.0),
                "blur": clamp(s.size, 0.0, 5000.0),
                "blend": if s.blend_mode == "screen" { "screen" } else if s.blend_mode == "normal" { "normal" } else { "multiply" },
            });
            if s.invert {
                v["invert"] = json!(true);
            }
            if let Some(c) = curve_of(&s.contour) {
                v["contour"] = c;
            }
            out.insert("satin".into(), v);
        }
    }
    if let Some(b) = &e.bevel {
        if b.enabled {
            let curve = curve_of(&b.contour.clone().or_else(|| b.gloss_contour.clone()));
            let hi_blend = blend_map(&b.highlight_blend_mode).unwrap_or("screen");
            let sh_blend = blend_map(&b.shadow_blend_mode).unwrap_or("multiply");
            let mut v = json!({
                "style": match b.style.as_str() {
                    "outer bevel" => "outer",
                    "pillow emboss" => "pillow",
                    "stroke emboss" => "stroke",
                    "emboss" => "emboss",
                    _ => "inner",
                },
                "size": clamp(b.size, 0.0, 500.0),
                "depth": clamp(b.strength * 100.0, 0.0, 1000.0),
                "angle": b.angle.round(),
                "altitude": b.altitude.unwrap_or(30.0).clamp(0.0, 90.0),
                "technique": match b.technique.as_deref() {
                    Some("chisel hard") => "chiselHard",
                    Some("chisel soft") => "chiselSoft",
                    _ => "smooth",
                },
                "direction": if b.direction == "down" { "down" } else { "up" },
                "soften": clamp(b.soften.unwrap_or(0.0), 0.0, 100.0),
                "highlightColor": rgb(&b.highlight_color),
                "shadowColor": rgb(&b.shadow_color),
                "opacity": b.highlight_opacity.unwrap_or(1.0).max(b.shadow_opacity.unwrap_or(1.0)),
            });
            if let Some(ho) = b.highlight_opacity {
                v["highlightOpacity"] = json!(ho);
            }
            if let Some(so) = b.shadow_opacity {
                v["shadowOpacity"] = json!(so);
            }
            if b.use_shape {
                if let Some(c) = curve {
                    v["contour"] = c;
                }
                if let Some(r) = b.contour_range {
                    if r != 0.5 {
                        v["contourRange"] = json!(r.clamp(0.01, 1.0));
                    }
                }
                // the Gloss Contour element rides alongside the Contour
                // element when both are on (TrnS is already in
                // b.gloss_contour; the identity line drops out in curve_of)
                if let Some(gc) = curve_of(&b.gloss_contour) {
                    v["glossContour"] = gc;
                }
            } else if let Some(c) = curve {
                v["glossContour"] = c;
            }
            if hi_blend != "screen" {
                v["highlightBlend"] = json!(hi_blend);
            }
            if sh_blend != "multiply" {
                v["shadowBlend"] = json!(sh_blend);
            }
            out.insert("bevelEmboss".into(), v);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Object(out))
    }
}

// ---------------------------------------------------------- adjustments map

/// psd.ts mapPsdAdjustment → compo Adjustment JSON.
pub fn map_adjustment(adj: &Adjustment, name: &str, notes: &mut Vec<String>, gray_doc: bool) -> Option<Value> {
    let clampf = |v: f64, lo: f64, hi: f64| v.max(lo).min(hi);
    match adj.kind.as_str() {
        "levels" => {
            let ch = if gray_doc { adj.red.or(adj.rgb) } else { adj.rgb.or(adj.red) }?;
            if !gray_doc && (adj.red.is_some() || adj.green.is_some() || adj.blue.is_some()) {
                notes.push(format!("调整层 \"{name}\"：色阶的逐通道设置未导入（仅 RGB 主通道）"));
            }
            Some(json!({
                "type": "levels",
                "inBlack": ch.shadow_input.clamp(0, 254),
                "inWhite": ch.shadow_input.max(1).max(ch.highlight_input).min(255),
                "gamma": clampf(if ch.midtone_input == 0.0 { 1.0 } else { ch.midtone_input }, 0.01, 10.0),
                "outBlack": ch.shadow_output.clamp(0, 255),
                "outWhite": ch.highlight_output.clamp(0, 255),
            }))
        }
        "curves" => {
            let norm = |ch: &Option<Vec<(i32, i32)>>| -> Option<Vec<(i64, i64)>> {
                let mut pts: Vec<(i64, i64)> = ch.as_ref()?.iter()
                    .map(|(i, o)| ((*i).clamp(0, 255) as i64, (*o).clamp(0, 255) as i64))
                    .collect();
                pts.sort();
                pts.dedup_by_key(|p| p.0);
                if pts.len() < 2 {
                    return None;
                }
                pts.truncate(32);
                Some(pts)
            };
            let red_pick = if gray_doc { &adj.curve_red } else { &adj.curve_rgb };
            let master = norm(red_pick);
            let channels = if gray_doc {
                None
            } else {
                let r = norm(&adj.curve_red);
                let g = norm(&adj.curve_green);
                let b = norm(&adj.curve_blue);
                if r.is_none() && g.is_none() && b.is_none() {
                    None
                } else {
                    let mut m = Map::new();
                    let put = |m: &mut Map<String, Value>, k: &str, c: Option<Vec<(i64, i64)>>| {
                        if let Some(c) = c {
                            m.insert(k.to_string(), json!(c.iter().map(|(x, y)| json!({ "x": x, "y": y })).collect::<Vec<_>>()));
                        }
                    };
                    put(&mut m, "red", r);
                    put(&mut m, "green", g);
                    put(&mut m, "blue", b);
                    Some(m)
                }
            };
            let has_channels = channels.is_some();
            let master = master.unwrap_or_else(|| vec![(0, 0), (255, 255)]);
            let mut v = json!({
                "type": "curves",
                "points": master.iter().map(|(x, y)| json!({ "x": x, "y": y })).collect::<Vec<_>>(),
            });
            if has_channels {
                v["channels"] = Value::Object(channels.unwrap());
            }
            Some(v)
        }
        "exposure" => Some(json!({
            "type": "exposure",
            "exposure": clampf(adj.exposure.unwrap_or(0.0), -10.0, 10.0),
            "offset": adj.offset.filter(|o| *o != 0.0).map(|o| clampf(o, -0.5, 0.5)),
            "gamma": adj.gamma.filter(|g| *g != 1.0).map(|g| clampf(g, 0.1, 9.99)),
        })),
        "invert" => Some(json!({ "type": "invert" })),
        "hue/saturation" => {
            let m = adj.master?;
            if m[0] == 256 {
                // colorize: Photoshop parks the flag in master.a (=256) and
                // the params in b/c/d — the H/S/L fields stay at zero
                return Some(json!({
                    "type": "hue-saturation",
                    "hue": clampf(m[1] as f64, -180.0, 180.0),
                    "saturation": clampf(m[2] as f64, -100.0, 100.0),
                    "lightness": clampf(m[3] as f64, -100.0, 100.0),
                    "colorize": true,
                }));
            }
            if adj.reds.is_some() || adj.yellows.is_some() || adj.greens.is_some() || adj.cyans.is_some() || adj.blues.is_some() || adj.magentas.is_some() {
                notes.push(format!("调整层 \"{name}\"：色相/饱和度的按色相范围设置未导入（仅主通道）"));
            }
            Some(json!({
                "type": "hue-saturation",
                "hue": clampf(m[4] as f64, -180.0, 180.0),
                "saturation": clampf(m[5] as f64, -100.0, 100.0),
                "lightness": clampf(m[6] as f64, -100.0, 100.0),
            }))
        }
        "color balance" => Some(json!({
            "type": "color-balance",
            "shadow": adj.shadows.unwrap_or([0; 3]).map(|v| v as i64),
            "mid": adj.midtones.unwrap_or([0; 3]).map(|v| v as i64),
            "highlight": adj.highlights.unwrap_or([0; 3]).map(|v| v as i64),
            "preserveLuminosity": adj.preserve_luminosity,
        })),
        "black & white" => {
            let mut v = json!({
                "type": "black-white",
                "red": adj.bw_reds.unwrap_or(40.0) / 100.0,
                "green": adj.bw_greens.unwrap_or(60.0) / 100.0,
                "blue": adj.bw_blues.unwrap_or(20.0) / 100.0,
                "reds": adj.bw_reds.map(|v| v as i64),
                "yellows": adj.bw_yellows.map(|v| v as i64),
                "greens": adj.bw_greens.map(|v| v as i64),
                "cyans": adj.bw_cyans.map(|v| v as i64),
                "blues": adj.bw_blues.map(|v| v as i64),
                "magentas": adj.bw_magentas.map(|v| v as i64),
            });
            if adj.use_tint {
                if let Some(t) = adj.tint_color {
                    v["tintColor"] = json!([t[0].round() as i64, t[1].round() as i64, t[2].round() as i64]);
                }
            }
            Some(v)
        }
        "selective color" => {
            let ranges = adj.selc.as_ref()?;
            let keys = ["reds", "yellows", "greens", "cyans", "blues", "magentas", "whites", "neutrals", "blacks"];
            let mut m = Map::new();
            for (k, r) in keys.iter().zip(ranges) {
                m.insert(k.to_string(), json!([r[0], r[1], r[2], r[3]]));
            }
            Some(json!({
                "type": "selective-color",
                "relative": !adj.selc_absolute,
                "ranges": Value::Object(m),
            }))
        }
        "threshold" => Some(json!({ "type": "threshold", "level": adj.level.clamp(1, 255) })),
        "posterize" => Some(json!({ "type": "posterize", "levels": adj.levels.clamp(2, 255) })),
        "channel mixer" => {
            let row = |c: &Option<MixrChannel>| -> Option<Value> {
                c.map(|c| json!({ "red": c.red, "green": c.green, "blue": c.blue, "const": c.constant }))
            };
            let mut v = json!({ "type": "channel-mixer" });
            if adj.monochrome {
                v["monochrome"] = json!(true);
            }
            if let Some(r) = row(&adj.mix_red) { v["red"] = r; }
            if let Some(g) = row(&adj.mix_green) { v["green"] = g; }
            if let Some(b) = row(&adj.mix_blue) { v["blue"] = b; }
            if let Some(g) = row(&adj.mix_gray) { v["gray"] = g; }
            Some(v)
        }
        "photo filter" => {
            let rgb: Option<[i64; 3]> = match adj.ph_color {
                Some(PsColor::Rgb { r, g, b }) => Some([r.round() as i64, g.round() as i64, b.round() as i64]),
                Some(PsColor::Lab { l, a, b }) => {
                    // psd.ts: the a/b pair recovers by ×127 (the ag-psd reader
                    // divides by 12700, not 10000) — verified on a corpus file
                    let (r, g, b2) = lab_d50_to_srgb(l * 100.0, a * 127.0, b * 127.0);
                    Some([(r * 255.0).round() as i64, (g * 255.0).round() as i64, (b2 * 255.0).round() as i64])
                }
                _ => None,
            };
            let rgb = rgb?;
            let density = adj.density;
            Some(json!({
                "type": "photo-filter",
                "color": rgb,
                "density": clampf(if density <= 1.0 { density * 100.0 } else { density }, 0.0, 100.0),
                "preserveLuminosity": adj.preserve_luminosity,
            }))
        }
        "vibrance" => Some(json!({
            "type": "vibrance",
            "vibrance": clampf(adj.vibrance.unwrap_or(0.0), -100.0, 100.0),
            "saturation": adj.saturation.map(|s| clampf(s, -100.0, 100.0)),
        })),
        "brightness/contrast" => Some(json!({
            "type": "brightness-contrast",
            "brightness": adj.brightness.clamp(-255, 255),
            "contrast": adj.contrast.clamp(-100, 100),
            "legacy": adj.use_legacy.then_some(true),
        })),
        "gradient map" => {
            if adj.gradient_type == "noise" {
                notes.push(format!("调整层 \"{name}\"：杂色渐变映射未导入（仅实色渐变）"));
                return None;
            }
            let mut stops: Vec<(f64, [i64; 3])> = adj.color_stops.iter().filter_map(|s| {
                match s.color? {
                    PsColor::Rgb { r, g, b } => Some((s.location.clamp(0.0, 1.0), [r.round() as i64, g.round() as i64, b.round() as i64])),
                    PsColor::Gray { k } => {
                        let v = (255.0 - k).round() as i64;
                        Some((s.location.clamp(0.0, 1.0), [v, v, v]))
                    }
                    _ => None,
                }
            }).collect();
            stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            stops.dedup_by_key(|s| (s.0 * 1e6) as i64);
            if stops.len() < 2 {
                return None;
            }
            let mut midpoints: Vec<f64> = adj.color_stops.iter().map(|s| s.midpoint.clamp(0.0, 1.0)).collect();
            midpoints.pop();
            let smoothness = adj.smoothness.clamp(0.0, 1.0);
            let method = adj.method.clone().unwrap_or_else(|| "classic".into());
            let interpolation = smoothness > 0.0 || method != "classic" || midpoints.iter().any(|m| (m - 0.5).abs() > 1e-3);
            let mut v = json!({
                "type": "gradient-map",
                "stops": stops.iter().map(|(p, c)| json!({ "pos": p, "color": c })).collect::<Vec<_>>(),
            });
            if adj.reverse {
                v["reversed"] = json!(true);
            }
            if interpolation {
                v["midpoints"] = json!(midpoints);
                v["smoothness"] = json!(smoothness);
                v["method"] = json!(method);
            }
            Some(v)
        }
        _ => None,
    }
}

/// src/cmyk.ts labD50ToSrgb (D50 → D65 Bradford + sRGB matrix + gamma).
pub fn lab_d50_to_srgb(l: f64, a: f64, b: f64) -> (f64, f64, f64) {
    let fy = (l + 16.0) / 116.0;
    let fx = fy + a / 500.0;
    let fz = fy - b / 200.0;
    let inv = |t: f64| {
        let t3 = t * t * t;
        if t3 > 0.008856 {
            t3
        } else {
            (t - 4.0 / 29.0) * (108.0 / 841.0)
        }
    };
    let xr = inv(fx);
    let yr = if l > 8.0 { fy.powi(3) } else { l * (27.0 / 24389.0) };
    let zr = inv(fz);
    let x = xr * 0.9642;
    let y = yr;
    let z = zr * 0.8251;
    let m = [
        [0.9555766, -0.0230393, 0.0631636],
        [-0.0282895, 1.0099416, 0.0210077],
        [0.0122982, -0.0204830, 1.3299098],
    ];
    let (x65, y65, z65) = (
        m[0][0] * x + m[0][1] * y + m[0][2] * z,
        m[1][0] * x + m[1][1] * y + m[1][2] * z,
        m[2][0] * x + m[2][1] * y + m[2][2] * z,
    );
    let rl = 3.2404542 * x65 - 1.5371385 * y65 - 0.4985314 * z65;
    let gl = -0.9692660 * x65 + 1.8760108 * y65 + 0.0415560 * z65;
    let bl = 0.0556434 * x65 - 0.2040259 * y65 + 1.0572252 * z65;
    let gam = |v: f64| {
        if v <= 0.0031308 {
            12.92 * v
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        }
    };
    (gam(rl).clamp(0.0, 1.0), gam(gl).clamp(0.0, 1.0), gam(bl).clamp(0.0, 1.0))
}

/// Writes the converted project to disk (manifest + PNG assets).
pub fn write_project(root: &Path, c: &Converted) {
    std::fs::create_dir_all(root.join("images")).unwrap_or_else(|e| fail(&format!("images/: {e}")));
    for (name, rgba, w, h) in &c.assets {
        crate::encode_png(&root.join(name), *w, *h, rgba);
    }
    for (name, rgba, w, h) in &c.deep_assets {
        let bytes = crate::png16::encode_png16(rgba, *w, *h);
        std::fs::write(root.join(name), &bytes).unwrap_or_else(|e| fail(&format!("{}: {e}", root.join(name).display())));
    }
    let out = serde_json::to_string_pretty(&c.manifest).unwrap_or_else(|e| fail(&format!("serialize: {e}"))) + "\n";
    let tmp = root.join("manifest.json.tmp");
    std::fs::write(&tmp, out).unwrap_or_else(|e| fail(&format!("write: {e}")));
    std::fs::rename(&tmp, root.join("manifest.json")).unwrap_or_else(|e| fail(&format!("rename: {e}")));
    let report = json!({
        "layersCreated": c.layers_created,
        "groupsCreated": c.groups_created,
        "masksImported": c.masks_imported,
        "notes": c.notes,
    });
    println!("{report}");
}
