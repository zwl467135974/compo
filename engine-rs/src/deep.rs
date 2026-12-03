//! deep — the float compositor (src/deepcore.ts + src/deepcompose.ts
//! verbatim): the layer walk for documents carrying deep pixels (16-bit
//! PNG / EXR layers). The 8-bit canvas path (tree.rs) is untouched; deep
//! documents never touch it — every plane here is RGBA Float32,
//! PREMULTIPLIED, sRGB-encoded, nominal 0..1 with HDR highlights above 1.
//!
//! Semantics mirror renderSubtree: groups are pass-through (a masked group
//! isolates onto a scratch first), clipping chains contribute coverage,
//! live masks gate alpha, adjustment layers remap color with opacity ×
//! mask luma strength. Differences by design (ports of Compositor's deep
//! model): adjustments over deep data run through the probe trick (run8)
//! at ~16-bit precision; exposure is exact in linear light and HDR planes
//! run normalize → op → restore; layer effects render on the dithered
//! 8-bit copy and come back as float; transforms resample with
//! Catmull-Rom bicubic in straight-alpha float.

use crate::{adjustments, affine_surface, crt, pblur, resample_high, sk_p, sk_u, Layer, Rgba};
use std::collections::HashMap;
use std::path::Path;

/// A layer's source pixels: straight alpha, sRGB-encoded float (HDR >1).
pub struct DeepAsset {
    pub w: usize,
    pub h: usize,
    pub rgba: Vec<f32>,
}

/// JS Math.round: half toward +∞ (f64::round goes half away from zero).
#[inline]
fn jsr(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Math.imul: wrapping u32 multiply.
#[inline]
fn imul(a: u32, b: u32) -> u32 {
    a.wrapping_mul(b)
}

/* ---------- deepcore ---------- */

/// Deterministic pixel/channel hash, 0..1 (deep_noise in DeepPixels.c).
fn hash_noise(x: usize, y: usize, channel: usize) -> f64 {
    let mut h = imul(x as u32, 0x9e37_79b1) ^ imul(y as u32, 0x85eb_ca77) ^ imul(channel as u32 + 1, 0xc2b2_ae3d);
    h ^= h >> 15;
    h = imul(h, 0x2c1b_3c6d);
    h ^= h >> 12;
    h = imul(h, 0x297a_2d39);
    h ^= h >> 15;
    (h >> 8) as f64 / 16777216.0
}

/// Deep plane (premultiplied, sRGB-encoded) → straight-alpha 8-bit bytes.
/// Triangular noise (sum of two uniforms − 1, centered on the half step)
/// breaks the steps a deep band would quantize onto; the same input always
/// dithers identically on every target.
pub fn dither_quantize(plane: &[f32], width: usize, height: usize) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 4];
    for y in 0..height {
        for x in 0..width {
            let p = (y * width + x) * 4;
            let alpha = jsr(plane[p + 3] as f64 * 255.0).min(255.0) as u8;
            out[p + 3] = alpha;
            if alpha == 0 {
                continue;
            }
            let alpha_f = alpha as f64;
            for c in 0..3 {
                let premult = plane[p + c] as f64 * 255.0;
                // a tone already on an 8-bit level (8-bit content promoted
                // into a deep document) is left exactly as it is — noise can
                // never move it (the reference caps its noise under half a
                // level for the same guarantee)
                let exact = jsr(premult);
                let mut rounded;
                if (premult - exact).abs() <= 1.0 / 1024.0 {
                    rounded = exact;
                } else {
                    let value = premult + hash_noise(x, y, c) + hash_noise(x, y, c + 3) - 1.0;
                    rounded = jsr(value);
                }
                if rounded < 0.0 {
                    rounded = 0.0;
                }
                if rounded > alpha_f {
                    rounded = alpha_f;
                }
                // back to straight color, clamped like a PNG would
                out[p + c] = jsr(rounded * 255.0 / alpha_f).min(255.0) as u8;
            }
        }
    }
    out
}

/// A channel's probe base: one step below its dither-rounded 8-bit value
/// (so probes sit 0..2 steps above it), in the STRAIGHT 0..255 domain.
fn probe_low(straight8: f64, x: usize, y: usize, channel: usize) -> i32 {
    let low = (straight8 + hash_noise(x, y, channel)).floor() as i32 - 1;
    low.clamp(0, 255)
}

/// How an input channel moves an output one — the LSQ line through the
/// low/+1/+2/+4 probe results, evaluated `past` steps above low; bends (any
/// run >1 off the line) fall back to piecewise interpolation between the
/// steps the value lies between. Port of deep_change; `offset` reports where
/// low's own result lies against its run.
struct Change {
    change: f64,
    offset: f64,
    fitted: bool,
}

fn deep_change(l: f64, s1: f64, s2: f64, s4: f64, past: f64, room: f64) -> Change {
    if room <= 0.0 {
        return Change { change: 0.0, offset: 0.0, fitted: false };
    }
    let steps = Change {
        change: if room == 1.0 || past < 1.0 {
            (s1 - l) * past.min(1.0)
        } else {
            s1 - l + (s2 - s1) * (past - 1.0)
        },
        offset: 0.0,
        fitted: false,
    };
    // too near the top for the far probes to exist
    if room < 4.0 {
        return steps;
    }
    // least squares through (0,l),(1,s1),(2,s2),(4,s4): mean 1.75, spread 8.75
    let mean = (l + s1 + s2 + s4) / 4.0;
    let slope = (-1.75 * l - 0.75 * s1 + 0.25 * s2 + 2.25 * s4) / 8.75;
    let start = mean - slope * 1.75;
    let off = (l - start)
        .abs()
        .max((s1 - start - slope).abs())
        .max((s2 - start - 2.0 * slope).abs())
        .max((s4 - start - 4.0 * slope).abs());
    if off > 1.0 {
        return steps;
    }
    Change { change: slope * past, offset: start - l, fitted: true }
}

/// Adjustments whose output channels mix input channels — they probe each
/// input channel separately (10 runs instead of 4).
const MIXING: [&str; 9] = [
    "black-white",
    "gradient-map",
    "color-balance",
    "hue-saturation",
    "calibration",
    "defringe",
    "tonal-contrast",
    "dither",
    "scanlines",
];

/// Builds one straight-alpha 8-bit probe image: every channel at
/// low(+step for `channel`, or all when −1).
fn build_probe(plane: &[f32], lows: &[i32], step: i32, channel: i32) -> Vec<u8> {
    let mut probe = vec![0u8; plane.len()];
    for (p, chunk) in probe.chunks_exact_mut(4).enumerate() {
        for c in 0..3 {
            let mut v = lows[p * 3 + c] + if channel < 0 || channel == c as i32 { step } else { 0 };
            if v > 255 {
                v = 255;
            }
            chunk[c] = v as u8;
        }
        chunk[3] = jsr(plane[p * 4 + 3] as f64 * 255.0).min(255.0) as u8;
    }
    probe
}

/// Runs an 8-bit adjustment over a deep plane in place. Non-mixing ops: four
/// probes (all channels stepped together); mixing ops: a base probe plus
/// three stepped runs per input channel, contributions summed.
fn run8(plane: &mut [f32], width: usize, height: usize, adj: &serde_json::Value, linear: bool) {
    let n = width * height;
    // probe domain is STRAIGHT color (how adjustments.ts treats ImageData) —
    // unpremultiply first, re-premultiply when writing back
    let mut straight = vec![0f32; n * 3];
    let mut lows = vec![0i32; n * 3];
    for i in 0..n {
        let p = i * 4;
        let x = i % width;
        let y = i / width;
        let alpha = plane[p + 3] as f64;
        for c in 0..3 {
            let s8 = if alpha > 0.0 { (plane[p + c] as f64 / alpha) * 255.0 } else { 0.0 };
            straight[i * 3 + c] = s8 as f32;
            lows[i * 3 + c] = probe_low(s8, x, y, c);
        }
    }
    let run_op = |probe: &[u8]| -> Vec<u8> {
        let mut copy = probe.to_vec();
        adjustments::apply_adjustment(&mut copy, adj, 1.0, width, height, linear, false);
        copy
    };
    let mixing = MIXING.contains(&adj.get("type").and_then(|v| v.as_str()).unwrap_or(""));
    let base = run_op(&build_probe(plane, &lows, 0, -1));
    let mut near: Vec<Vec<u8>> = Vec::new();
    let mut mid: Vec<Vec<u8>> = Vec::new();
    let mut far: Vec<Vec<u8>> = Vec::new();
    if mixing {
        for k in 0..3 {
            near.push(run_op(&build_probe(plane, &lows, 1, k)));
            mid.push(run_op(&build_probe(plane, &lows, 2, k)));
            far.push(run_op(&build_probe(plane, &lows, 4, k)));
        }
    } else {
        near.push(run_op(&build_probe(plane, &lows, 1, -1)));
        mid.push(run_op(&build_probe(plane, &lows, 2, -1)));
        far.push(run_op(&build_probe(plane, &lows, 4, -1)));
    }
    for i in 0..n {
        let p = i * 4;
        let x = i % width;
        let y = i / width;
        for c in 0..3 {
            let l = base[p + c] as f64;
            let mut value = l;
            let mut offset = 0.0;
            let mut fits = 0.0;
            let (first_k, last_k) = if mixing { (0usize, 3usize) } else { (c, c + 1) };
            for k in first_k..last_k {
                let r = if mixing { k } else { 0 };
                let past = (straight[i * 3 + k] as f64 - lows[i * 3 + k] as f64).clamp(0.0, 2.0);
                let room = (255 - lows[i * 3 + k]) as f64;
                let change = deep_change(
                    l,
                    near[r][p + c] as f64,
                    mid[r][p + c] as f64,
                    far[r][p + c] as f64,
                    past,
                    room,
                );
                value += change.change;
                if change.fitted {
                    offset += change.offset;
                    fits += 1.0;
                }
            }
            if fits > 0.0 {
                value += offset / fits;
            }
            plane[p + c] = (value / 255.0).clamp(0.0, 1.0) as f32 * plane[p + 3];
        }
    }
}

/* ---- extended sRGB (sign-mirrored, unclamped past white) ---- */

/// The deep float kernels' transfer pair, per document depth: the 32-bit
/// convention is the sRGB piecewise (the corpus rgb32 fit — PS's stored
/// composite is sRGB-encoded linear), 8/16-bit keep the corpus-validated
/// 2.2 power.
fn d_decode(v: f64, linear: bool) -> f64 {
    if linear {
        srgb_linear(v)
    } else {
        crate::adjustments::view_to_lin(v)
    }
}

fn d_encode(c: f64, linear: bool) -> f64 {
    if linear {
        srgb_encoded(c)
    } else {
        crate::adjustments::lin_to_view(c)
    }
}

pub fn srgb_linear(encoded: f64) -> f64 {
    let magnitude = encoded.abs();
    let linear = if magnitude <= 0.04045 {
        magnitude / 12.92
    } else {
        ((magnitude + 0.055) / 1.055).powf(2.4)
    };
    if encoded < 0.0 {
        -linear
    } else {
        linear
    }
}

pub fn srgb_encoded(linear: f64) -> f64 {
    let magnitude = linear.abs();
    let encoded = if magnitude <= 0.0031308 {
        magnitude * 12.92
    } else {
        1.055 * magnitude.powf(1.0 / 2.4) - 0.055
    };
    if linear < 0.0 {
        -encoded
    } else {
        encoded
    }
}

/// Exposure on a deep plane, exact through linear light (deep_hdr_exposure):
/// linear·2^stops, re-encoded — highlights above white scale in proportion
/// and are never clipped to it.
fn apply_exposure_deep(plane: &mut [f32], stops: f64) {
    let k = 2.0f64.powf(stops);
    for p in plane.chunks_exact_mut(4) {
        let alpha = p[3] as f64;
        if !(alpha > 0.0) {
            continue;
        }
        for c in 0..3 {
            let linear = srgb_linear(p[c] as f64 / alpha).max(0.0) * k;
            p[c] = (srgb_encoded(linear) * alpha) as f32;
        }
    }
}

/// Per-pixel scale = brightest channel (≥1) of the unpremultiplied color.
/// `scales` is returned for restore(); normalize writes colors ≤ 1 so 0..1
/// bound kernels (the probe trick) can run, then restore multiplies back —
/// a Levels pulling white down pulls HDR highlights down in proportion.
fn hdr_normalize(plane: &mut [f32], w: usize, h: usize) -> Vec<f32> {
    let mut scales = vec![0f32; w * h];
    for (i, s) in scales.iter_mut().enumerate() {
        let p = i * 4;
        let alpha = plane[p + 3].clamp(0.0, 1.0) as f64;
        let mut brightest = 0.0f64;
        for c in 0..3 {
            let v = if alpha > 0.0 { (plane[p + c] as f64).max(0.0) / alpha } else { 0.0 };
            if v > brightest && v.is_finite() {
                brightest = v;
            }
        }
        let scale = if brightest > 1.0 { brightest } else { 1.0 };
        *s = scale as f32;
        for c in 0..3 {
            plane[p + c] = ((plane[p + c] as f64).max(0.0) / scale).min(1.0) as f32;
        }
        plane[p + 3] = alpha as f32;
    }
    scales
}

fn hdr_restore(plane: &mut [f32], w: usize, h: usize, scales: &[f32]) {
    for i in 0..w * h {
        let p = i * 4;
        let scale = scales[i] as f64;
        if scale == 1.0 {
            continue;
        }
        for c in 0..3 {
            plane[p + c] = (plane[p + c] as f64 * scale) as f32;
        }
    }
}

/// Does this plane hold values above white (extended-sRGB HDR)?
fn plane_is_hdr(plane: &[f32]) -> bool {
    for p in plane.chunks_exact(4) {
        if p[3] <= 0.0 {
            continue;
        }
        for c in 0..3 {
            let v = p[c] as f64 / p[3] as f64;
            if v > 1.001 && v.is_finite() {
                return true;
            }
        }
    }
    false
}

/* ---------- deepcompose ---------- */

/// 8-bit drawable → DeepAsset (the drawImage→getImageData roundtrip the TS
/// promote does: PNG straight → Skia premul store → getImageData straight).
pub fn promote_rgba(px: &[u8]) -> Vec<f32> {
    let mut rgba = vec![0f32; px.len()];
    for (d, s) in rgba.chunks_exact_mut(4).zip(px.chunks_exact(4)) {
        let a = s[3];
        d[0] = sk_u(a, sk_p(s[0], a)) as f32 / 255.0;
        d[1] = sk_u(a, sk_p(s[1], a)) as f32 / 255.0;
        d[2] = sk_u(a, sk_p(s[2], a)) as f32 / 255.0;
        d[3] = a as f32 / 255.0;
    }
    rgba
}

pub struct DeepCtx<'a> {
    pub layers: &'a [Layer],
    pub dir: &'a Path,
    pub w: usize,
    pub h: usize,
    /// 8-bit drawables (masks, patterns, promoted layers), straight RGBA
    pub assets: &'a HashMap<String, Rgba>,
    /// deep layer planes by imageFile
    pub deep_assets: &'a HashMap<String, DeepAsset>,
    /// the 8-bit drawables promoted to float (the promoteDrawable cache)
    pub promoted: &'a HashMap<String, DeepAsset>,
    /// the document's samples are LINEAR (32-bit sources): the byte kernels
    /// are sRGB-domain, so run8 wraps them with encode/decode
    pub linear: bool,
}

fn layer_asset<'a>(layer: &Layer, ctx: &'a DeepCtx) -> Option<&'a DeepAsset> {
    if layer.kind != "image" {
        return None;
    }
    let file = layer.image_file.as_deref()?;
    ctx.deep_assets.get(file).or_else(|| ctx.promoted.get(file))
}

/* ---------- Catmull-Rom resampling ---------- */

fn cr_sample(src: &[f32], sw: usize, sh: usize, x: f64, y: f64, ch: usize) -> f64 {
    // bicubic (a = -0.5); outside the source = transparent black
    let x0 = x.floor() as i64 - 1;
    let y0 = y.floor() as i64 - 1;
    let fx = x - (x0 + 1) as f64;
    let fy = y - (y0 + 1) as f64;
    let wx = [cr_tap(fx + 1.0), cr_tap(fx), cr_tap(1.0 - fx), cr_tap(2.0 - fx)];
    let wy = [cr_tap(fy + 1.0), cr_tap(fy), cr_tap(1.0 - fy), cr_tap(2.0 - fy)];
    let mut acc = 0.0;
    for j in 0..4 {
        let sy = y0 + j as i64;
        if sy < 0 || sy >= sh as i64 {
            continue;
        }
        let mut row = 0.0;
        for i in 0..4 {
            let sx = x0 + i as i64;
            if sx < 0 || sx >= sw as i64 {
                continue;
            }
            row += wx[i] * src[(sy as usize * sw + sx as usize) * 4 + ch] as f64;
        }
        acc += wy[j] * row;
    }
    acc
}

fn cr_tap(t: f64) -> f64 {
    let at = t.abs();
    if at <= 1.0 {
        1.5 * at * at * at - 2.5 * at * at + 1.0
    } else if at < 2.0 {
        -0.5 * at * at * at + 2.5 * at * at - 4.0 * at + 2.0
    } else {
        0.0
    }
}

fn flatten_solid_deep(layer: &Layer, ctx: &DeepCtx) -> Option<Vec<f32>> {
    let (w, h) = (ctx.w, ctx.h);
    let colour = crate::solid_rgb_f64(layer);
    let t = layer.transform.as_ref();
    let lw = t.and_then(|t| t.width).unwrap_or(w as f64);
    let lh = t.and_then(|t| t.height).unwrap_or(h as f64);
    let cx = t.map(|t| t.x).unwrap_or(0.0) + lw / 2.0;
    let cy = t.map(|t| t.y).unwrap_or(0.0) + lh / 2.0;
    let rot = (t.map(|t| t.rotation).unwrap_or(0.0)) * std::f64::consts::PI / 180.0;
    let (cos, sin) = ((-rot).cos(), (-rot).sin());
    let fx = if t.map(|t| t.flip_x).unwrap_or(false) { -1.0 } else { 1.0 };
    let fy = if t.map(|t| t.flip_y).unwrap_or(false) { -1.0 } else { 1.0 };
    let corners = [(-lw / 2.0, -lh / 2.0), (lw / 2.0, -lh / 2.0), (lw / 2.0, lh / 2.0), (-lw / 2.0, lh / 2.0)];
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let (rc, rs) = (rot.cos(), rot.sin());
    for (ux, uy) in corners {
        let (dx, dy) = (ux * rc - uy * rs, ux * rs + uy * rc);
        let (px, py) = (cx + dx, cy + dy);
        min_x = min_x.min(px);
        max_x = max_x.max(px);
        min_y = min_y.min(py);
        max_y = max_y.max(py);
    }
    let mut plane = vec![0f32; w * h * 4];
    let x_start = min_x.floor().max(0.0) as i64;
    let x_end = max_x.ceil().min(w as f64 - 1.0) as i64;
    let y_start = min_y.floor().max(0.0) as i64;
    let y_end = max_y.ceil().min(h as f64 - 1.0) as i64;
    if x_end < x_start || y_end < y_start {
        return Some(plane);
    }
    let r = (colour[0] / 255.0) as f32;
    let g = (colour[1] / 255.0) as f32;
    let b = (colour[2] / 255.0) as f32;
    for y in y_start..=y_end {
        for x in x_start..=x_end {
            let (dx, dy) = (x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            let lx = (dx * cos - dy * sin) * fx / lw + 0.5;
            let ly = (dx * sin + dy * cos) * fy / lh + 0.5;
            if lx < 0.0 || ly < 0.0 || lx > 1.0 || ly > 1.0 {
                continue;
            }
            let p = (y as usize * w + x as usize) * 4;
            plane[p] = r;
            plane[p + 1] = g;
            plane[p + 2] = b;
            plane[p + 3] = 1.0;
        }
    }
    Some(plane)
}

/// Renders a layer's straight-alpha float pixels into a document-size
/// premultiplied plane (None when the layer has no pixels).
fn flatten_layer_deep(layer: &Layer, ctx: &DeepCtx) -> Option<Vec<f32>> {
    if layer.kind == "solid" {
        return flatten_solid_deep(layer, ctx);
    }
    let asset = layer_asset(layer, ctx)?;
    let (w, h) = (ctx.w, ctx.h);
    let t = layer.transform.as_ref();
    let lw = t.and_then(|t| t.width).unwrap_or(asset.w as f64);
    let lh = t.and_then(|t| t.height).unwrap_or(asset.h as f64);
    let plane = vec![0f32; w * h * 4];
    let rot = (t.map(|t| t.rotation).unwrap_or(0.0)) * std::f64::consts::PI / 180.0;
    let (cos, sin) = ((-rot).cos(), (-rot).sin()); // inverse rotation
    let fx = if t.map(|t| t.flip_x).unwrap_or(false) { -1.0 } else { 1.0 };
    let fy = if t.map(|t| t.flip_y).unwrap_or(false) { -1.0 } else { 1.0 };
    let cx = t.map(|t| t.x).unwrap_or(0.0) + lw / 2.0;
    let cy = t.map(|t| t.y).unwrap_or(0.0) + lh / 2.0;

    // dest bounding box of the rotated rect (clamped to canvas)
    let corners = [(-lw / 2.0, -lh / 2.0), (lw / 2.0, -lh / 2.0), (lw / 2.0, lh / 2.0), (-lw / 2.0, lh / 2.0)];
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let (rc, rs) = (rot.cos(), rot.sin());
    for (ux, uy) in corners {
        let (dx, dy) = (ux * rc - uy * rs, ux * rs + uy * rc);
        let (px, py) = (cx + dx, cy + dy);
        min_x = min_x.min(px);
        max_x = max_x.max(px);
        min_y = min_y.min(py);
        max_y = max_y.max(py);
    }
    let x_start = min_x.floor().max(0.0) as i64;
    let x_end = max_x.ceil().min(w as f64 - 1.0) as i64;
    let y_start = min_y.floor().max(0.0) as i64;
    let y_end = max_y.ceil().min(h as f64 - 1.0) as i64;
    let mut plane = plane;
    if x_end < x_start || y_end < y_start {
        return Some(plane);
    }

    let tx = t.map(|t| t.x).unwrap_or(0.0);
    let ty = t.map(|t| t.y).unwrap_or(0.0);
    let identity = lw == asset.w as f64
        && lh == asset.h as f64
        && rot == 0.0
        && fx == 1.0
        && fy == 1.0
        && tx.fract() == 0.0
        && tx.is_finite()
        && ty.fract() == 0.0
        && ty.is_finite();
    for y in y_start..=y_end {
        for x in x_start..=x_end {
            // dest → layer-local unit square → source pixels (inverse transform)
            let (x, y) = (x as usize, y as usize);
            let (dx, dy) = (x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            let lx = (dx * cos - dy * sin) * fx / lw + 0.5;
            let ly = (dx * sin + dy * cos) * fy / lh + 0.5;
            if lx < 0.0 || ly < 0.0 || lx > 1.0 || ly > 1.0 {
                continue;
            }
            let p = (y * w + x) * 4;
            if identity {
                let sx = ((lx * asset.w as f64).floor() as usize).min(asset.w - 1);
                let sy = ((ly * asset.h as f64).floor() as usize).min(asset.h - 1);
                let s = (sy * asset.w + sx) * 4;
                let a = asset.rgba[s + 3];
                plane[p] = asset.rgba[s] * a;
                plane[p + 1] = asset.rgba[s + 1] * a;
                plane[p + 2] = asset.rgba[s + 2] * a;
                plane[p + 3] = a;
            } else {
                let (sx, sy) = (lx * asset.w as f64 - 0.5, ly * asset.h as f64 - 0.5);
                let a = cr_sample(&asset.rgba, asset.w, asset.h, sx, sy, 3);
                if a <= 0.0 {
                    continue;
                }
                plane[p] = (cr_sample(&asset.rgba, asset.w, asset.h, sx, sy, 0).max(0.0) * a) as f32;
                plane[p + 1] = (cr_sample(&asset.rgba, asset.w, asset.h, sx, sy, 1).max(0.0) * a) as f32;
                plane[p + 2] = (cr_sample(&asset.rgba, asset.w, asset.h, sx, sy, 2).max(0.0) * a) as f32;
                plane[p + 3] = a.min(1.0) as f32;
            }
        }
    }
    Some(plane)
}

/* ---------- blending (W3C, all 24 modes, straight domain) ---------- */

fn color_dodge(d: f64, s: f64) -> f64 {
    if s >= 1.0 {
        1.0
    } else {
        (d / (1.0 - s)).min(1.0)
    }
}
fn color_burn(d: f64, s: f64) -> f64 {
    if s <= 0.0 {
        0.0
    } else {
        1.0 - ((1.0 - d) / s).min(1.0)
    }
}

fn blend_channel(mode: &str, d: f64, s: f64) -> Option<f64> {
    Some(match mode {
        "normal" => s,
        "multiply" => d * s,
        "screen" => d + s - d * s,
        "darken" => d.min(s),
        "lighten" => d.max(s),
        "difference" => (d - s).abs(),
        "exclusion" => d + s - 2.0 * d * s,
        "overlay" => {
            if d <= 0.5 {
                2.0 * d * s
            } else {
                1.0 - 2.0 * (1.0 - d) * (1.0 - s)
            }
        }
        "hard-light" => {
            if s <= 0.5 {
                2.0 * d * s
            } else {
                1.0 - 2.0 * (1.0 - d) * (1.0 - s)
            }
        }
        "soft-light" => {
            if d <= 0.5 {
                d - (1.0 - 2.0 * s) * d * (1.0 - d)
            } else {
                let base = if d <= 0.25 { ((16.0 * d - 12.0) * d + 4.0) * d } else { d.sqrt() };
                d + (2.0 * s - 1.0) * (base - d)
            }
        }
        "color-dodge" => color_dodge(d, s),
        "color-burn" => color_burn(d, s),
        "linear-burn" => (s + d - 1.0).max(0.0),
        "linear-dodge" => (s + d).min(1.0),
        "vivid-light" => {
            if s <= 0.5 {
                color_burn(d, 2.0 * s)
            } else {
                color_dodge(d, 2.0 * s - 1.0)
            }
        }
        "linear-light" => (2.0 * s + d - 1.0).clamp(0.0, 1.0), // PS/W3C: Cb + 2·Cs − 1
        "pin-light" => {
            if s <= 0.5 {
                d.min(2.0 * s)
            } else {
                d.max(2.0 * s - 1.0)
            }
        }
        "hard-mix" => {
            if (if s <= 0.5 { color_burn(d, 2.0 * s) } else { color_dodge(d, 2.0 * s - 1.0) }) >= 0.5 {
                1.0
            } else {
                0.0
            }
        }
        "subtract" => (d - s).max(0.0),
        "divide" => {
            if s >= 1.0 {
                if d > 0.0 {
                    1.0
                } else {
                    0.0
                }
            } else {
                (d / (1.0 - s)).min(1.0)
            }
        }
        _ => return None, // non-separable handled by the caller
    })
}

/* W3C non-separable blend helpers (Rec.601 luma, per the compositing spec) */
fn lum(r: f64, g: f64, b: f64) -> f64 {
    0.3 * r + 0.59 * g + 0.11 * b
}
fn clip_color(mut r: f64, mut g: f64, mut b: f64) -> [f64; 3] {
    let l = lum(r, g, b);
    let n = r.min(g).min(b);
    let c = r.max(g).max(b);
    if n < 0.0 {
        r = l + ((r - l) * l) / (l - n);
        g = l + ((g - l) * l) / (l - n);
        b = l + ((b - l) * l) / (l - n);
    }
    if c > 1.0 && c > l {
        r = l + ((r - l) * (1.0 - l)) / (c - l);
        g = l + ((g - l) * (1.0 - l)) / (c - l);
        b = l + ((b - l) * (1.0 - l)) / (c - l);
    }
    [r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]
}
fn set_lum(r: f64, g: f64, b: f64, l: f64) -> [f64; 3] {
    let d = l - lum(r, g, b);
    clip_color(r + d, g + d, b + d)
}
fn sat(r: f64, g: f64, b: f64) -> f64 {
    r.max(g).max(b) - r.min(g).min(b)
}
fn set_sat(mut r: f64, mut g: f64, mut b: f64, s: f64) -> [f64; 3] {
    // JS sorts [0,1,2] by the channel values (Array.sort, ties keep order)
    let mut idx = [0usize, 1, 2];
    let vals = [r, g, b];
    idx.sort_by(|&a, &b2| vals[a].partial_cmp(&vals[b2]).unwrap_or(std::cmp::Ordering::Equal));
    let (min, mid, max) = (idx[0], idx[1], idx[2]);
    let mut out = [r, g, b];
    if out[max] > out[min] {
        out[mid] = ((out[mid] - out[min]) * s) / (out[max] - out[min]);
        out[max] = s;
    } else {
        out[mid] = 0.0;
        out[max] = 0.0;
    }
    out[min] = 0.0;
    [out[0], out[1], out[2]]
}

fn is_non_separable(mode: &str) -> bool {
    matches!(mode, "hue" | "saturation" | "color" | "luminosity")
}

/// Composites `src` over `dst` (premultiplied planes) with mode and opacity.
fn blend_deep(dst: &mut [f32], src: &[f32], mode: &str, opacity: f64, w: usize) {
    let non_sep = is_non_separable(mode);
    let whole = mode == "dissolve" || mode == "darker-color" || mode == "lighter-color";
    for (pi, (dp, sp)) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)).enumerate() {
        let (ds, db) = (sp[3] as f64 * opacity, dp[3] as f64);
        let ao = ds + db * (1.0 - ds);
        if ao <= 0.0 {
            dp[0] = 0.0;
            dp[1] = 0.0;
            dp[2] = 0.0;
            dp[3] = 0.0;
            continue;
        }
        if whole {
            // dissolve dithers the effective alpha at the doc-coordinate
            // hash; darker/lighter pick the whole color by channel sums
            let (cs0, cs1, cs2) = if sp[3] > 0.0 { (sp[0] / sp[3], sp[1] / sp[3], sp[2] / sp[3]) } else { (0.0, 0.0, 0.0) };
            let (cb0, cb1, cb2) = if dp[3] > 0.0 { (dp[0] / dp[3], dp[1] / dp[3], dp[2] / dp[3]) } else { (0.0, 0.0, 0.0) };
            let keep = if mode == "dissolve" {
                crate::blend::dissolve_noise((pi % w) as i64, (pi / w) as i64) < ds
            } else {
                let sum_s = cs0 + cs1 + cs2;
                let sum_b = cb0 + cb1 + cb2;
                if mode == "darker-color" { sum_s < sum_b } else { sum_s > sum_b }
            };
            let (as2, col) = if keep { (1.0, [cs0, cs1, cs2]) } else { (0.0, [cb0, cb1, cb2]) };
            let ao2 = as2 + dp[3] * (1.0 - as2);
            dp[0] = col[0] * ao2;
            dp[1] = col[1] * ao2;
            dp[2] = col[2] * ao2;
            dp[3] = ao2;
            continue;
        }
        if non_sep {
            // unpremultiply by the SOURCE'S OWN alpha (opacity scales coverage,
            // not color), blend in straight space, re-premultiply
            let sa = sp[3] as f64;
            let cs = [
                if sa > 0.0 { sp[0] as f64 / sa } else { 0.0 },
                if sa > 0.0 { sp[1] as f64 / sa } else { 0.0 },
                if sa > 0.0 { sp[2] as f64 / sa } else { 0.0 },
            ];
            let cb = [
                if db > 0.0 { dp[0] as f64 / db } else { 0.0 },
                if db > 0.0 { dp[1] as f64 / db } else { 0.0 },
                if db > 0.0 { dp[2] as f64 / db } else { 0.0 },
            ];
            let mixed = match mode {
                "hue" => {
                    let [r, g, b] = set_sat(cs[0], cs[1], cs[2], sat(cb[0], cb[1], cb[2]));
                    set_lum(r, g, b, lum(cb[0], cb[1], cb[2]))
                }
                "saturation" => {
                    let [r, g, b] = set_sat(cb[0], cb[1], cb[2], sat(cs[0], cs[1], cs[2]));
                    set_lum(r, g, b, lum(cb[0], cb[1], cb[2]))
                }
                "color" => set_lum(cs[0], cs[1], cs[2], lum(cb[0], cb[1], cb[2])),
                _ => set_lum(cb[0], cb[1], cb[2], lum(cs[0], cs[1], cs[2])),
            };
            for ch in 0..3 {
                let straight = ((1.0 - db) * ds * cs[ch] + (1.0 - ds) * db * cb[ch] + ds * db * mixed[ch]) / ao;
                dp[ch] = (straight * ao) as f32;
            }
        } else {
            let sa = sp[3] as f64;
            for ch in 0..3 {
                let cs = if sa > 0.0 { sp[ch] as f64 / sa } else { 0.0 };
                let cb = if db > 0.0 { dp[ch] as f64 / db } else { 0.0 };
                let b = blend_channel(mode, cb, cs).unwrap_or(cb);
                let straight = ((1.0 - db) * ds * cs + (1.0 - ds) * db * cb + ds * db * b) / ao;
                dp[ch] = (straight * ao) as f32;
            }
        }
        dp[3] = ao as f32;
    }
}

/* ---------- alpha planes (masks, clipping, live masks) ---------- */

/// A mask Rgba (PM store, e.g. from resample_high) scattered into a
/// document-size luma plane at (px, py, pw, ph).
fn luma_plane_of(img: &Rgba, px: i64, py: i64, pw: i64, ph: i64, w: usize, h: usize) -> Vec<f32> {
    let mut plane = vec![0f32; w * h];
    let x0 = px.max(0);
    let y0 = py.max(0);
    let x1 = (px + pw).min(w as i64);
    let y1 = (py + ph).min(h as i64);
    if x1 > x0 && y1 > y0 {
        for y in 0..(y1 - y0) {
            for x in 0..(x1 - x0) {
                let si = ((y as usize) * img.w as usize + x as usize) * 4;
                let a = img.px[si + 3];
                let (r, g, b) = (
                    sk_u(a, img.px[si]) as f64,
                    sk_u(a, img.px[si + 1]) as f64,
                    sk_u(a, img.px[si + 2]) as f64,
                );
                plane[((y0 + y) as usize) * w + (x0 + x) as usize] =
                    ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0) as f32;
            }
        }
    }
    plane
}

/// A stretched-to-canvas mask (drawImage 0,0,W,H, smoothing when the size
/// differs) as a document-size luma plane.
fn mask_luma_stretched(mask: &serde_json::Value, ctx: &DeepCtx) -> Option<Vec<f32>> {
    let mf = mask.get("file").and_then(|v| v.as_str())?;
    let img = ctx.assets.get(mf)?;
    let stretched = if img.w as usize != ctx.w || img.h as usize != ctx.h {
        resample_high(img, ctx.w as u32, ctx.h as u32)
    } else {
        let mut px = img.px.clone();
        for p in px.chunks_exact_mut(4) {
            let a = p[3];
            p[0] = sk_p(p[0], a);
            p[1] = sk_p(p[1], a);
            p[2] = sk_p(p[2], a);
        }
        Rgba { w: img.w, h: img.h, px }
    };
    let mut plane = vec![0f32; ctx.w * ctx.h];
    for (d, s) in plane.iter_mut().zip(stretched.px.chunks_exact(4)) {
        let a = s[3];
        let (r, g, b) = (sk_u(a, s[0]) as f64, sk_u(a, s[1]) as f64, sk_u(a, s[2]) as f64);
        *d = ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0) as f32;
    }
    Some(plane)
}

/// The layer's raster mask as a coverage plane (white = reveal).
fn mask_coverage(layer: &Layer, ctx: &DeepCtx) -> Option<Vec<f32>> {
    let mask = layer.mask.as_ref()?;
    if mask.get("enabled") != Some(&serde_json::Value::Bool(true)) {
        return None;
    }
    let mf = mask.get("file").and_then(|v| v.as_str())?;
    let mimg = ctx.assets.get(mf)?;
    if mask.get("maskLinked") == Some(&serde_json::Value::Bool(false)) {
        if let Some(mp) = mask.get("maskPlacement") {
            let g = |k: &str| mp.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (px, py, pw, ph) = (g("x") as i64, g("y") as i64, g("width") as i64, g("height") as i64);
            if pw <= 0 || ph <= 0 {
                return Some(vec![0f32; ctx.w * ctx.h]);
            }
            // drawImage with a dest rect: smoothing iff the size differs
            let placed = if mimg.w as i64 != pw || mimg.h as i64 != ph {
                resample_high(mimg, pw.max(0) as u32, ph.max(0) as u32)
            } else {
                let mut pxv = mimg.px.clone();
                for p in pxv.chunks_exact_mut(4) {
                    let a = p[3];
                    p[0] = sk_p(p[0], a);
                    p[1] = sk_p(p[1], a);
                    p[2] = sk_p(p[2], a);
                }
                Rgba { w: mimg.w, h: mimg.h, px: pxv }
            };
            return Some(luma_plane_of(&placed, px, py, pw, ph, ctx.w, ctx.h));
        }
    }
    // linked: the mask drawn through the layer's own transform (drawWithTransform
    // with no transform = native size at the origin, smoothing off)
    let identity_t = crate::Transform {
        x: 0.0,
        y: 0.0,
        width: None,
        height: None,
        rotation: 0.0,
        flip_x: false,
        flip_y: false,
    };
    match affine_surface(mimg, layer.transform.as_ref().unwrap_or(&identity_t), ctx.w as u32, ctx.h as u32) {
        Some((ax, ay, aw, ah, store)) => {
            let surf = Rgba { w: aw as u32, h: ah as u32, px: store };
            let mut plane = vec![0f32; ctx.w * ctx.h];
            // scatter the rect's luma into the document plane
            let rect = luma_plane_of(&surf, 0, 0, aw as i64, ah as i64, aw as usize, ah as usize);
            for y in 0..ah {
                for x in 0..aw {
                    let gx = ax + x as i64;
                    let gy = ay + y as i64;
                    if gx < 0 || gy < 0 || gx >= ctx.w as i64 || gy >= ctx.h as i64 {
                        continue;
                    }
                    plane[(gy as usize) * ctx.w + gx as usize] = rect[y * aw + x];
                }
            }
            Some(plane)
        }
        None => Some(vec![0f32; ctx.w * ctx.h]),
    }
}

/// Multiplies a plane's premultiplied pixels by a 0..1 coverage plane.
fn multiply_alpha_plane(plane: &mut [f32], coverage: &[f32]) {
    for (p, &cover) in plane.chunks_exact_mut(4).zip(coverage.iter()) {
        for c in 0..4 {
            p[c] *= cover;
        }
    }
}

fn pattern_pixels_deep<'a>(
    effects: Option<&serde_json::Value>,
    ctx: &DeepCtx<'a>,
) -> Option<crate::effects::PatternPx> {
    let fx = effects?;
    let file = fx.get("patternOverlay").and_then(|p| p.get("patternFile")).and_then(|v| v.as_str())?;
    if fx.get("patternOverlay").and_then(|p| p.get("enabled")).and_then(|v| v.as_bool()) == Some(false) {
        return None;
    }
    let draw = ctx.assets.get(file)?;
    // patternPixels: drawImage at native size (store P) then getImageData (U)
    let mut px = vec![0u8; draw.px.len()];
    for (d, s) in px.chunks_exact_mut(4).zip(draw.px.chunks_exact(4)) {
        let a = s[3];
        d[0] = sk_u(a, sk_p(s[0], a));
        d[1] = sk_u(a, sk_p(s[1], a));
        d[2] = sk_u(a, sk_p(s[2], a));
        d[3] = a;
    }
    Some(crate::effects::PatternPx { data: px, w: draw.w as usize, h: draw.h as usize })
}

/* ---------- effects (8-bit pass-through, then back to float) ---------- */

fn apply_effects_to_plane(plane: &mut [f32], layer: &Layer, ctx: &DeepCtx) {
    let Some(effects) = layer.effects.as_ref() else {
        return;
    };
    let (w, h) = (ctx.w, ctx.h);
    let dithered = dither_quantize(plane, w, h);
    let pattern = pattern_pixels_deep(Some(effects), ctx);
    let with_fx = crate::effects::apply_effects_split(&dithered, w, h, effects, pattern.as_ref()).base;
    for (p, s) in plane.chunks_exact_mut(4).zip(with_fx.chunks_exact(4)) {
        let a = s[3] as f64 / 255.0;
        p[3] = a as f32;
        for c in 0..3 {
            p[c] = (s[c] as f64 / 255.0 * a) as f32;
        }
    }
}

/* ---------- adjustment layers ---------- */

/// Applies an adjustment layer to the accumulator plane (alpha untouched).
/// `opacity` overrides the layer's own (group opacity folded in, as the TS
/// spread {...layer, opacity: eff} does).
fn apply_adjustment_layer_deep(acc: &mut [f32], layer: &Layer, ctx: &DeepCtx, opacity: f64) {
    let Some(adj) = layer.adjustment.as_ref() else {
        return;
    };
    if layer.kind != "adjustment" {
        return;
    }
    if opacity <= 0.0 {
        return;
    }
    let (w, h) = (ctx.w, ctx.h);

    let mut mask_luma: Option<Vec<f32>> = None;
    if let Some(mask) = layer.mask.as_ref() {
        if mask.get("enabled") == Some(&serde_json::Value::Bool(true)) && mask.get("file").and_then(|v| v.as_str()).is_some() {
            mask_luma = mask_luma_stretched(mask, ctx);
        }
    }

    let mut adjusted = acc.to_vec(); // snapshot
    let ty = adj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if ty == "progressive-blur" {
        // spatial: the masked variable blur runs on the premultiplied plane
        // directly — full float precision, no 8-bit probe round-trip (the
        // probe trick only reconstructs pointwise kernels)
        pblur::progressive_blur_plane(&mut adjusted, w, h, adj);
    } else if ty == "wave" {
        // displacement at float — a remap, naturally float
        pblur::wave_plane(&mut adjusted, w, h, adj);
    } else if ty == "vignette" || ty == "lens-vignette" || ty == "defringe" || ty == "dither" || ty == "scanlines" || ty == "tonal-contrast" || ty == "bloom" || ty == "denoise" || ty == "halftone" || ty == "grain" || ty == "add-noise" || ty == "lens-correction" || ty == "chromatic-aberration" || ty == "rgb-split" {
        // the pointwise remainder at float (see pointwise_float's contract)
        pointwise_float(&mut adjusted, w, h, adj);
    } else if ty == "gaussian-blur" || ty == "motion-blur" || ty == "sharpen" {
        // the runsAtSixteenBits class (the reference's own classification):
        // spatial kernels that are naturally float, run straight on the
        // premultiplied plane — no 8-bit probe round-trip. All three are
        // linear, so HDR planes need no normalize/restore wrap; sharpen's
        // RGB clamps to the pixel's alpha (the premultiplied invariant)
        if ty == "gaussian-blur" {
            let r = adj.get("radius").and_then(|v| v.as_f64()).unwrap_or(0.0);
            pblur::box_blur3_plane(&mut adjusted, w, h, r);
        } else if ty == "motion-blur" {
            let angle = adj.get("angle").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let distance = adj.get("distance").and_then(|v| v.as_f64()).unwrap_or(0.0);
            pblur::motion_blur_plane(&mut adjusted, w, h, angle, distance);
        } else {
            let radius = adj.get("radius").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let amount = adj.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
            pblur::sharpen_plane(&mut adjusted, w, h, radius, amount);
        }
    } else if ty == "denoise-nlm" {
        // the NLM machinery at float — strength sets h, the mix is the
        // layer opacity, preserveDetails damps h on structure, colorNoise
        // scales the chroma pass
        let sn = adj.get("strength").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if sn > 0.0 {
            let pd = adj.get("preserveDetails").and_then(|v| v.as_f64()).unwrap_or(50.0).clamp(0.0, 100.0);
            let cn = adj.get("colorNoise").and_then(|v| v.as_f64()).unwrap_or(50.0).clamp(0.0, 100.0);
            let hn = 2.0 + sn;
            nlm_denoise_f(&mut adjusted, w, h, hn, if cn > 0.0 { hn * (0.4 + 2.6 * (cn / 100.0)) } else { 0.0 }, 1.0 - 0.9 * (pd / 100.0));
        }
    } else if ty == "exposure" {
        let stops = adj.get("exposure").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if ctx.linear {
            // the document declares its samples linear (32-bit import): the
            // exposure multiplies the 2.2-decoded value (the corpus rgb32
            // exposure pins the pair; matches the tree path's linear LUTs)
            let k = 2.0f64.powf(stops);
            for px in adjusted.chunks_exact_mut(4) {
                let a = px[3];
                if !(a > 0.0) {
                    continue;
                }
                for c in 0..3 {
                    let lin = srgb_linear(f64::from(px[c]) / f64::from(a)) * k;
                    px[c] = (srgb_encoded(lin) * f64::from(a)) as f32;
                }
            }
        } else {
            apply_exposure_deep(&mut adjusted, stops);
        }
    } else if ty == "camera-raw" {
        // the composed measured-table LUT evaluated at float coordinates — the
        // same 33³ bytes the 8-bit path reads, at full precision; HDR wraps in
        // normalize → LUT → restore so >1 ratios survive the 0..255 tables.
        // Shadows runs as its own adaptive pass between the stages (1.5.3)
        let n = w * h;
        let mut straight = vec![0f64; n * 4];
        for i in 0..n {
            let p = i * 4;
            let a = adjusted[p + 3] as f64;
            for c in 0..3 {
                straight[p + c] = if a > 0.0 { (adjusted[p + c] as f64 / a) * 255.0 } else { 0.0 };
            }
            straight[p + 3] = a * 255.0;
        }
        // Float32Array stores on the TS side
        for v in straight.iter_mut() {
            *v = *v as f32 as f64;
        }
        let stats = crt::crt_statistics_f64(&straight);
        let amount = adj.get("shadows").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let scales = if plane_is_hdr(&adjusted) {
            Some(hdr_normalize(&mut adjusted, w, h))
        } else {
            None
        };
        let lut_plane = |adjusted: &mut [f32], which: &[u8]| {
            for i in 0..n {
                let p = i * 4;
                let a = adjusted[p + 3] as f64;
                if !(a > 0.0) {
                    continue;
                }
                let rgb = crt::crt_lookup(
                    which,
                    (adjusted[p] as f64 / a) * 255.0,
                    (adjusted[p + 1] as f64 / a) * 255.0,
                    (adjusted[p + 2] as f64 / a) * 255.0,
                );
                adjusted[p] = (rgb[0] / 255.0 * a) as f32;
                adjusted[p + 1] = (rgb[1] / 255.0 * a) as f32;
                adjusted[p + 2] = (rgb[2] / 255.0 * a) as f32;
            }
        };
        let lut = crt::compose_crt_lut(crt::tables(), &crt::crt_stages(adj, &stats, if amount != 0.0 { Some(true) } else { None }));
        lut_plane(&mut adjusted, &lut);
        if amount != 0.0 {
            crt::crt_shadows_apply_float(amount, &mut adjusted, w, h);
            let after = crt::compose_crt_lut(crt::tables(), &crt::crt_stages(adj, &stats, Some(false)));
            lut_plane(&mut adjusted, &after);
        }
        if let Some(scales) = scales {
            hdr_restore(&mut adjusted, w, h, &scales);
        }
    } else if matches!(ty, "hue-saturation" | "selective-color" | "black-white" | "photo-filter") {
        // R7: true float kernels — the probe trick quantizes HDR samples at
        // 255 before these colour maths read them
        deep_color_op(&mut adjusted, w, h, adj, ctx.linear);
    } else if let Some(ev) = crate::adjustments::point_float_fn(adj) {
        // depth-preserving: the point kinds evaluate their closed forms at
        // float straight values — no 8-bit probe round-trip (HDR wraps in
        // normalize → kernel → restore)
        let scales = if plane_is_hdr(&adjusted) {
            Some(hdr_normalize(&mut adjusted, w, h))
        } else {
            None
        };
        for px in adjusted.chunks_exact_mut(4) {
            let a = px[3] as f64;
            if !(a > 0.0) {
                continue;
            }
            let [nr, ng, nb] = ev(
                px[0] as f64 / a as f64 * 255.0,
                px[1] as f64 / a as f64 * 255.0,
                px[2] as f64 / a as f64 * 255.0,
            );
            px[0] = (nr / 255.0 * a) as f32;
            px[1] = (ng / 255.0 * a) as f32;
            px[2] = (nb / 255.0 * a) as f32;
        }
        if let Some(scales) = scales {
            hdr_restore(&mut adjusted, w, h, &scales);
        }
    } else {
        let hdr = plane_is_hdr(&adjusted);
        let scales = if hdr { Some(hdr_normalize(&mut adjusted, w, h)) } else { None };
        run8(&mut adjusted, w, h, adj, ctx.linear);
        if let Some(scales) = scales {
            hdr_restore(&mut adjusted, w, h, &scales);
        }
    }

    for (q, ap) in acc.chunks_exact_mut(4).enumerate() {
        let s = opacity * mask_luma.as_ref().map(|m| m[q] as f64).unwrap_or(1.0);
        // alpha follows the adjusted result (blur family redistributes
        // coverage) exactly as the 8-bit path's putImageData does; pointwise
        // ops never touch alpha so this is a no-op for them
        let a0 = [ap[0] as f64, ap[1] as f64, ap[2] as f64, ap[3] as f64];
        let a1 = [adjusted[q * 4] as f64, adjusted[q * 4 + 1] as f64, adjusted[q * 4 + 2] as f64, adjusted[q * 4 + 3] as f64];
        if s >= 1.0 {
            ap[0] = a1[0] as f32;
            ap[1] = a1[1] as f32;
            ap[2] = a1[2] as f32;
            ap[3] = a1[3] as f32;
            continue;
        }
        for ch in 0..4 {
            ap[ch] = (a0[ch] + (a1[ch] - a0[ch]) * s) as f32;
        }
    }
}

/* ---------- the walk ---------- */

struct Walk<'a> {
    ctx: &'a DeepCtx<'a>,
    by_id: HashMap<&'a str, &'a Layer>,
    memo: HashMap<String, Option<Vec<f32>>>,
}

impl<'a> Walk<'a> {
    /// Flattens a layer including effects and clipping chain (memoized).
    fn flatten_with_deps_deep(&mut self, layer: &'a Layer, depth: usize) -> Option<Vec<f32>> {
        if depth > 256 {
            return None;
        }
        if let Some(hit) = self.memo.get(&layer.id) {
            return hit.clone();
        }
        self.memo.insert(layer.id.clone(), None); // cycle guard; replaced below

        let mut out: Option<Vec<f32>> = None;
        if let Some(mut base) = self.ctx_plane(layer) {
            self.apply_effects(&mut base, layer);
            if let Some(clip_id) = &layer.clip_to {
                let src: Option<&'a Layer> = self.by_id.get(clip_id.as_str()).copied();
                if let Some(src) = src {
                    if crate::has_pixels(src) {
                        let src_opacity = src.opacity;
                        if let Some(src_plane) = self.flatten_with_deps_deep(src, depth + 1) {
                            for i in (3..base.len()).step_by(4) {
                                let cover = src_plane[i] as f64 * src_opacity;
                                base[i] = (base[i] as f64 * cover) as f32;
                                base[i - 1] = (base[i - 1] as f64 * cover) as f32;
                                base[i - 2] = (base[i - 2] as f64 * cover) as f32;
                                base[i - 3] = (base[i - 3] as f64 * cover) as f32;
                            }
                        }
                    }
                }
            }
            if let Some(ms) = &layer.mask_source_id {
                let src: Option<&'a Layer> = self.by_id.get(ms.as_str()).copied();
                if let Some(src) = src {
                    if crate::has_pixels(src) && src.id != layer.id {
                        if let Some(src_plane) = self.flatten_with_deps_deep(src, depth + 1) {
                            // premultiplied luma of the source gates alpha (white = reveal)
                            for p in (0..base.len()).step_by(4) {
                                let gate = (0.2126 * src_plane[p] as f64
                                    + 0.7152 * src_plane[p + 1] as f64
                                    + 0.0722 * src_plane[p + 2] as f64)
                                    * src_plane[p + 3] as f64;
                                for c in 0..4 {
                                    base[p + c] = (base[p + c] as f64 * gate) as f32;
                                }
                            }
                        }
                    }
                }
            }
            if let Some(coverage) = mask_coverage(layer, self.ctx) {
                multiply_alpha_plane(&mut base, &coverage);
            }
            out = Some(base);
        }
        self.memo.insert(layer.id.clone(), out.clone());
        out
    }

    fn ctx_plane(&self, layer: &Layer) -> Option<Vec<f32>> {
        flatten_layer_deep(layer, self.ctx)
    }

    fn apply_effects(&self, base: &mut [f32], layer: &Layer) {
        apply_effects_to_plane(base, layer, self.ctx);
    }

    fn render_subtree_deep(&mut self, acc: &mut [f32], parent: Option<&'a str>, inherited: f64, depth: usize) {
        if depth > 64 {
            return;
        }
        for layer in self.ctx.layers.iter() {
            if layer.visible == Some(false) {
                continue;
            }
            if layer.parent_id.as_deref() != parent {
                continue;
            }
            if layer.is_group {
                let group_opacity = inherited * layer.opacity;
                let has_mask = layer
                    .mask
                    .as_ref()
                    .filter(|m| m.get("enabled") == Some(&serde_json::Value::Bool(true)))
                    .and_then(|m| m.get("file").and_then(|v| v.as_str()))
                    .and_then(|f| self.ctx.assets.get(f));
                let Some(mimg) = has_mask else {
                    self.render_subtree_deep(acc, Some(&layer.id), group_opacity, depth + 1);
                    continue;
                };
                let mut scratch = vec![0f32; self.ctx.w * self.ctx.h * 4];
                self.render_subtree_deep(&mut scratch, Some(&layer.id), 1.0, depth + 1);
                // a masked group's mask stretches over the whole canvas
                let stretched = {
                    let stretched_img = if mimg.w as usize != self.ctx.w || mimg.h as usize != self.ctx.h {
                        resample_high(mimg, self.ctx.w as u32, self.ctx.h as u32)
                    } else {
                        let mut px = mimg.px.clone();
                        for p in px.chunks_exact_mut(4) {
                            let a = p[3];
                            p[0] = sk_p(p[0], a);
                            p[1] = sk_p(p[1], a);
                            p[2] = sk_p(p[2], a);
                        }
                        Rgba { w: mimg.w, h: mimg.h, px }
                    };
                    let mut plane = vec![0f32; self.ctx.w * self.ctx.h];
                    for (d, s) in plane.iter_mut().zip(stretched_img.px.chunks_exact(4)) {
                        let a = s[3];
                        let (r, g, b) = (sk_u(a, s[0]) as f64, sk_u(a, s[1]) as f64, sk_u(a, s[2]) as f64);
                        *d = ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0) as f32;
                    }
                    plane
                };
                multiply_alpha_plane(&mut scratch, &stretched);
                blend_deep(acc, &scratch, "normal", group_opacity, self.ctx.w);
                continue;
            }
            if layer.kind == "adjustment" {
                let eff = inherited * layer.opacity;
                if eff <= 0.0 {
                    continue;
                }
                let mode = layer.blend_mode.as_deref().unwrap_or("normal");
                if mode == "normal" {
                    apply_adjustment_layer_deep(acc, layer, self.ctx, eff);
                    continue;
                }
                // blended adjustment (PS): adjust a snapshot, blend it back
                // through the mode — same model as the 8-bit path, opacity
                // already baked in
                let mut backdrop = acc.to_vec();
                apply_adjustment_layer_deep(acc, layer, self.ctx, eff);
                blend_deep(&mut backdrop, acc, mode, 1.0, self.ctx.w);
                acc.copy_from_slice(&backdrop);
                continue;
            }
            let flat = self.flatten_with_deps_deep(layer, depth);
            if flat.is_none() {
                continue;
            }
            blend_deep(acc, flat.as_ref().unwrap(), layer.blend_mode.as_deref().unwrap_or("normal"), inherited * layer.opacity, self.ctx.w);
        }
    }
}

/// Composites a deep document to a premultiplied float plane.
pub fn compose_deep(
    manifest: &crate::Manifest,
    assets: &HashMap<String, Rgba>,
    deep_assets: &HashMap<String, DeepAsset>,
    promoted: &HashMap<String, DeepAsset>,
    dir: &Path,
) -> Vec<f32> {
    let ctx = DeepCtx {
        layers: &manifest.layers,
        dir,
        w: manifest.canvas.width as usize,
        h: manifest.canvas.height as usize,
        assets,
        deep_assets,
        promoted,
        linear: manifest.canvas.linear,
    };
    let mut by_id: HashMap<&str, &Layer> = HashMap::new();
    for l in manifest.layers.iter() {
        by_id.insert(l.id.as_str(), l);
    }
    let mut walk = Walk { ctx: &ctx, by_id, memo: HashMap::new() };
    let mut acc = vec![0f32; ctx.w * ctx.h * 4];
    walk.render_subtree_deep(&mut acc, None, 1.0, 0);
    acc
}

/// Deep plane → straight-alpha uint16 (PNG-16 container; HDR clips to white).
pub fn plane_to_uint16(plane: &[f32]) -> Vec<u16> {
    let mut out = vec![0u16; plane.len()];
    for (p, o) in plane.chunks_exact(4).zip(out.chunks_exact_mut(4)) {
        let a = (p[3] as f64).min(1.0);
        o[3] = jsr(a * 65535.0) as u16;
        for c in 0..3 {
            let straight = if a > 0.0 {
                ((p[c] as f64 / a).clamp(0.0, 1.0)) * 65535.0
            } else {
                0.0
            };
            o[c] = jsr(straight) as u16;
        }
    }
    out
}

/// Deep plane → straight-alpha linear-light float (EXR container).
pub fn plane_to_linear_float(plane: &[f32]) -> Vec<f32> {
    let mut out = vec![0f32; plane.len()];
    for (p, o) in plane.chunks_exact(4).zip(out.chunks_exact_mut(4)) {
        let a = (p[3] as f64).min(1.0);
        o[3] = a as f32;
        for c in 0..3 {
            o[c] = srgb_linear(if a > 0.0 { p[c] as f64 / a } else { 0.0 }) as f32;
        }
    }
    out
}

/* ---------- R7: the 32-bit colour ops as true float kernels ----------
 * run8 probes the kernel at 8-bit points, which quantizes HDR samples at
 * 255 before the colour math reads them — the hue rotation's weights, the
 * selective-colour inks and the photo-filter matrix all read the clamped
 * values. These five ops run directly on the straight float values instead
 * (kernels adapted from photocraft's measured float semantics; the
 * Photoshop composites of the corpus's rgb32 fixtures are the gate). */

/// Hue/Saturation's 32-bit saturation factor: lowering cuts to 1/256 steps,
/// raising takes 255/(255−steps) to 1/256 and stops at 32767/256.
fn hdr_saturation_factor(s: f64) -> f64 {
    let s = s.clamp(-1.0, 1.0);
    if s <= 0.0 {
        return 1.0 - (-s * 256.0 + 1e-4).floor() / 256.0;
    }
    let steps = (s * 254.0 + 1e-4).floor() as i64;
    let denom = (255 - steps).max(1);
    ((65280 / denom).min(32767)) as f64 / 256.0
}

fn rgb_to_hsl_f(c: [f64; 3]) -> (f64, f64, f64) {
    let max = c[0].max(c[1]).max(c[2]);
    let min = c[0].min(c[1]).min(c[2]);
    let l = (max + min) / 2.0;
    if (max - min).abs() < 1e-7 {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 { d / (2.0 - max - min) } else { d / (max + min) };
    let h = if max == c[0] {
        ((c[1] - c[2]) / d).rem_euclid(6.0)
    } else if max == c[1] {
        (c[2] - c[0]) / d + 2.0
    } else {
        (c[0] - c[1]) / d + 4.0
    };
    (h / 6.0, s, l)
}

/// The colour of hue `h` (0..1) with its smallest channel at `p`, largest at `q`.
fn hue_rgb_f(h: f64, p: f64, q: f64) -> [f64; 3] {
    let f = |mut t: f64| {
        t = t.rem_euclid(1.0);
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    [f(h + 1.0 / 3.0), f(h), f(h - 1.0 / 3.0)]
}

fn hsl_to_rgb_f(h: f64, s: f64, l: f64) -> [f64; 3] {
    if s <= 0.0 {
        return [l, l, l];
    }
    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    hue_rgb_f(h, 2.0 * l - q, q)
}

fn hs_float(c_enc: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    // the kernels evaluate on the document's LINEAR samples (Photoshop's
    // 32-bit domain; photocraft's buffers are linear there too) — the planes
    // are sRGB-encoded → decode, math, encode
    let c = [d_decode(c_enc[0], linear), d_decode(c_enc[1], linear), d_decode(c_enc[2], linear)];
    let hue = adj.get("hue").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let ds = adj.get("saturation").and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0;
    let dl = adj.get("lightness").and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0;
    let colorize = adj.get("colorize").and_then(|v| v.as_bool()).unwrap_or(false);
    let lighten = |v: f64| if dl > 0.0 { v + (1.0 - v) * dl } else { v * (1.0 + dl) };
    if colorize {
        // 32-bit colorize builds its colour at the saturation times
        // (1 − |lightness|) — corpus rgb32: Saturation 40, Lightness +5
        // carries 0.95 of the chroma at every lightness
        let s = ds.clamp(-1.0, 1.0) * (1.0 - dl.abs().min(1.0));
        let (_, _, ll) = rgb_to_hsl_f(c);
        let h2 = (((hue % 360.0) + 360.0) % 360.0) / 360.0;
        let o = hsl_to_rgb_f(h2, s.abs().min(1.0), lighten(ll));
        return [d_encode(o[0], linear), d_encode(o[1], linear), d_encode(o[2], linear)];
    }
    // Lightness first, then the hue rotates and the CHROMA (not the HSL s,
    // whose divisor breaks at lightness ≥ 1) scales around the lightness —
    // saturated colours leave 0..1 and hues at lightness ≥ 1 survive.
    let lc = [lighten(c[0]), lighten(c[1]), lighten(c[2])];
    let (hh, _, ll) = rgb_to_hsl_f(lc);
    let hh = ((hh + hue / 360.0) % 1.0 + 1.0) % 1.0;
    let d = (lc[0].max(lc[1]).max(lc[2]) - lc[0].min(lc[1]).min(lc[2])) * hdr_saturation_factor(ds);
    let o = hue_rgb_f(hh, ll - d / 2.0, ll + d / 2.0);
    [d_encode(o[0], linear), d_encode(o[1], linear), d_encode(o[2], linear)]
}

fn selective_float(c_enc: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    let c = c_enc;
    let relative = adj.get("relative").and_then(|v| v.as_bool()).unwrap_or(true);
    let ranges = adj.get("ranges").cloned().unwrap_or_default();
    let names = ["reds", "yellows", "greens", "cyans", "blues", "magentas", "whites", "neutrals", "blacks"];
    let max = c[0].max(c[1]).max(c[2]);
    let min = c[0].min(c[1]).min(c[2]);
    let mid = c[0] + c[1] + c[2] - max - min;
    let top = |i: usize| if c[i] >= max { max - mid } else { 0.0 };
    let bottom = |i: usize| if c[i] <= min { mid - min } else { 0.0 };
    let weights = [
        top(0), bottom(2), top(1), bottom(0), top(2), bottom(1),
        ((min - 0.5) * 2.0).max(0.0),
        (1.0 - (max - 0.5).abs() - (min - 0.5).abs()).clamp(0.0, 1.0),
        ((0.5 - max) * 2.0).max(0.0),
    ];
    let mut delta = [0.0f64; 3];
    for (r, wr) in weights.iter().enumerate() {
        if *wr <= 0.0 {
            continue;
        }
        let rr = ranges.get(names[r]).cloned().unwrap_or_default();
        let a = [
            rr.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0,
            rr.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0,
            rr.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0,
            rr.get(3).and_then(|v| v.as_f64()).unwrap_or(0.0) / 100.0,
        ];
        for i in 0..3 {
            let ink = 1.0 - c[i];
            let d = a[i] + a[3];
            let d = if relative {
                d * ink
            } else if d > 0.0 {
                d * (2.0 * (1.0 - ink)).min(1.0)
            } else {
                d * (2.0 * ink).min(1.0)
            };
            delta[i] += d * wr;
        }
    }
    [(c[0] - delta[0]).clamp(0.0, 1.0), (c[1] - delta[1]).clamp(0.0, 1.0), (c[2] - delta[2]).clamp(0.0, 1.0)]
}

fn bw_float(c_enc: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    let c = [d_decode(c_enc[0], linear), d_decode(c_enc[1], linear), d_decode(c_enc[2], linear)];
    let w = |name: &str, dflt: f64| adj.get(name).and_then(|v| v.as_f64()).unwrap_or(dflt);
    let weights = [
        w("reds", 40.0), w("yellows", 60.0), w("greens", 40.0), w("cyans", 60.0), w("blues", 20.0), w("magentas", 80.0),
    ];
    let (r, g, b) = (c[0], c[1], c[2]);
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let mid = r + g + b - max - min;
    let primary = if r >= g && r >= b { 0 } else if g >= b { 2 } else { 4 };
    let secondary = if b <= r && b <= g { 1 } else if r <= g { 3 } else { 5 };
    // 32-bit greys keep their superwhites (capped at 16; negatives to 0)
    let grey = (min + (mid - min) * weights[secondary] / 100.0 + (max - mid) * weights[primary] / 100.0).clamp(0.0, 16.0);
    let tint = adj.get("tintColor").and_then(|v| v.as_array()).map(|a| [0, 1, 2].map(|i| a.get(i).and_then(|v| v.as_f64()).unwrap_or(0.0) / 255.0));
    match tint {
        // the tint works like the Color blend — its hue/saturation at the
        // grey's luminosity, ClipColor UNclipped in 32-bit (white tints to
        // 1.05, 1.00, 0.87 in Photoshop's own composite)
        Some(t) => {
            let lum = 0.3 * t[0] + 0.59 * t[1] + 0.11 * t[2];
            let shifted = [t[0] + grey - lum, t[1] + grey - lum, t[2] + grey - lum];
            // ClipColor toward the luminance with no ceiling
            let n = shifted[0].min(shifted[1]).min(shifted[2]);
            let x = shifted[0].max(shifted[1]).max(shifted[2]);
            let mut out = shifted;
            if n < 0.0 {
                let dd = lum - n;
                for k in 0..3 {
                    out[k] = if lum > 0.0 && dd > 0.0 { lum + ((out[k] - lum) * lum) / dd } else { lum };
                }
            }
            [d_encode(out[0], linear), d_encode(out[1], linear), d_encode(out[2], linear)]
        }
        None => {
            let o = [grey, grey, grey];
            [d_encode(o[0], linear), d_encode(o[1], linear), d_encode(o[2], linear)]
        }
    }
}

fn pf_float(c_enc: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    let c = [d_decode(c_enc[0], linear), d_decode(c_enc[1], linear), d_decode(c_enc[2], linear)];
    // the RGB filter colour's linear-light matrix (32-bit Preserve
    // Luminosity normalizes Y); the result is unclipped — white filters to
    // 1.19 red in Photoshop's own composite. The Lab-direct XYZ variant
    // measured 34.6 and the encoded-tint variant 26 — the RGB colour and
    // the encoded-domain tint are the corpus verdicts.
    let color = adj.get("color").and_then(|v| v.as_array()).map(|a| [0, 1, 2].map(|i| a.get(i).and_then(|v| v.as_f64()).unwrap_or(0.0))).unwrap_or([255.0, 200.0, 0.0]);
    let density = adj.get("density").and_then(|v| v.as_f64()).unwrap_or(25.0) / 100.0;
    let preserve = adj.get("preserveLuminosity").and_then(|v| v.as_bool()).unwrap_or(true);
    let m = crate::adjustments::photo_filter_matrix([color[0] / 255.0, color[1] / 255.0, color[2] / 255.0], density, preserve);
    let o = [0, 1, 2].map(|r| m[r][0] * c[0] + m[r][1] * c[1] + m[r][2] * c[2]);
    [d_encode(o[0], linear), d_encode(o[1], linear), d_encode(o[2], linear)]
}

/// The float-kernel dispatcher (run8 bypass for the five colour ops).
/// The folded per-channel Levels (black/white/gamma) at float — the 8-bit
/// kernel's closed form, float coordinates.
fn cb_float(c: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    let tones = [
        {
            let t = crate::adjustments::json_triple(adj.get("shadow"));
            [t[0].clamp(-100.0, 100.0), t[1].clamp(-100.0, 100.0), t[2].clamp(-100.0, 100.0)]
        },
        {
            let t = crate::adjustments::json_triple(adj.get("mid"));
            [t[0].clamp(-100.0, 100.0), t[1].clamp(-100.0, 100.0), t[2].clamp(-100.0, 100.0)]
        },
        {
            let t = crate::adjustments::json_triple(adj.get("highlight"));
            [t[0].clamp(-100.0, 100.0), t[1].clamp(-100.0, 100.0), t[2].clamp(-100.0, 100.0)]
        },
    ];
    let pl = adj.get("preserveLuminosity").and_then(|v| v.as_bool()).unwrap_or(false);
    let (sh, md, hl) = (tones[0], tones[1], tones[2]);
    let own = |t: [f64; 3], ch: usize| t.get(ch).copied().unwrap_or(0.0);
    let max_of = |t: [f64; 3]| t[0].max(t[1]).max(t[2]);
    let min_of = |t: [f64; 3]| t[0].min(t[1]).min(t[2]);
    let mut out = [0.0f64; 3];
    for ch in 0..3 {
        let black = if pl { max_of(sh) - own(sh, ch) } else { (-own(sh, ch)).max(0.0) };
        let white = if pl { own(hl, ch) - min_of(hl) } else { own(hl, ch).max(0.0) };
        let m = if pl {
            own(md, ch) - (max_of(md) + min_of(md)) / 2.0
        } else {
            own(md, ch) + (own(sh, ch) + own(hl, ch)) / 2.0
        };
        let b = black / 255.0;
        let w = 1.0 - white / 255.0;
        let gamma = 2.0f64.powf(m / 100.0);
        let v = c[ch];
        let mapped = if v >= w {
            1.0
        } else if v <= b {
            0.0
        } else {
            crate::adjustments::balance_gamma_at((v - b) / (w - b).max(1e-6), gamma)
        };
        out[ch] = mapped.clamp(0.0, 1.0);
    }
    out
}

/// The ramp sampled at the FLOAT luma — the 8-bit kernel rounds to the
/// 256-level index; the deep walk keeps the fraction (the reference's
/// sixteenBitLookup smooth-cube behaviour for exactly this kind).
fn gm_float(c: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    let mut stops: Vec<crate::adjustments::Stop> = adj
        .get("stops")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|st| {
                    Some(crate::adjustments::Stop {
                        pos: st.get("pos")?.as_f64()?,
                        color: crate::adjustments::json_color(st.get("color")),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    stops.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    let opts = crate::adjustments::GradientOptions {
        midpoints: adj.get("midpoints").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_f64()).collect()),
        smoothness: adj.get("smoothness").and_then(|v| v.as_f64()),
        method: adj.get("method").and_then(|v| v.as_str()).map(String::from),
    };
    let t = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]).clamp(0.0, 1.0);
    let reversed = adj.get("reversed").and_then(|v| v.as_bool()).unwrap_or(false);
    let [r, g, b] = crate::adjustments::sample_gradient(&stops, if reversed { 1.0 - t } else { t }, &opts);
    [r / 255.0, g / 255.0, b / 255.0]
}

/// Both sliders work in linear light (the 8-bit kernel decodes first) — the
/// same shape at float, encoded back through the mirrored curve.
fn vib_float(c: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    let f = |k: &str| adj.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let v = (f("vibrance") / 100.0).clamp(-1.0, 1.0);
    let sat = (f("saturation") / 100.0).clamp(-1.0, 1.0);
    let mut l = [
        d_decode(c[0], linear),
        d_decode(c[1], linear),
        d_decode(c[2], linear),
    ];
    if v != 0.0 {
        l = crate::adjustments::vibrance_lin(&l, v);
    }
    if sat != 0.0 {
        let g = 0.288 * l[0] + 0.712 * l[1];
        for ch in 0..3 {
            l[ch] = (g + (1.0 + sat) * (l[ch] - g)).clamp(0.0, 1.0);
        }
    }
    [
        d_encode(l[0], linear),
        d_encode(l[1], linear),
        d_encode(l[2], linear),
    ]
}

/// The pointwise remainder (vignette / lens-vignette / defringe / dither /
/// scanlines / tonal-contrast) at float — deepcompose.ts pointwiseFloat,
/// verbatim: gain-raising ops clamp RGB to the pixel's alpha (the
/// premultiplied invariant), pure shrinks clamp nothing, lens-vignette is
/// a correction unclipped like exposure, dither's perturbation rides the
/// plane's own 0..1 scale.
fn pointwise_float(plane: &mut [f32], w: usize, h: usize, adj: &serde_json::Value) {
    let n = w * h;
    let f = |k: &str| adj.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let ty = adj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match ty {
        "vignette" => {
            let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
            // Math.sqrt(dx*dx + dy*dy) — NOT js_hypot (the 8-bit vignette
            // kernel sqrt's the sum of squares; hypot is a different f64)
            let max_r = (cx * cx + cy * cy).sqrt();
            let inner = (1.0 - f("feather")) * max_r;
            for y in 0..h {
                crate::cancel_checkpoint();
                for x in 0..w {
                    let p = (y * w + x) * 4;
                    let dx = x as f64 + 0.5 - cx;
                    let dy = y as f64 + 0.5 - cy;
                    let r = (dx * dx + dy * dy).sqrt();
                    let t = if r <= inner { 0.0 } else { ((r - inner) / (max_r - inner).max(1.0)).min(1.0) };
                    let k = 1.0 - t * t * f("amount");
                    for ch in 0..3 {
                        plane[p + ch] = ((plane[p + ch] as f64) * k) as f32;
                    }
                }
            }
        }
        "lens-vignette" => {
            let amount = f("amount");
            if amount == 0.0 || w < 1 || h < 1 {
                return;
            }
            let (hw, hh) = (w as f64 / 2.0, h as f64 / 2.0);
            let half_diag = crate::js_hypot(hw, hh);
            let reach = 1.0 + (50.0 - f("midpoint")) / 100.0;
            let mag = (amount.abs() / 100.0).powf(1.15) * 1.98;
            let sign = if amount > 0.0 { 1.0 } else { -1.0 };
            for y in 0..h {
                crate::cancel_checkpoint();
                let dy = y as f64 + 0.5 - hh;
                for x in 0..w {
                    let dx = x as f64 + 0.5 - hw;
                    let distance = crate::js_hypot(dx, dy) / half_diag * reach;
                    let k = 2.0f64.powf(sign * mag * distance.powf(4.3));
                    let p = (y * w + x) * 4;
                    for ch in 0..3 {
                        plane[p + ch] = ((plane[p + ch] as f64) * k) as f32;
                    }
                }
            }
        }
        "defringe" => {
            let p_amt = f("purpleAmount") / 100.0;
            let g_amt = f("greenAmount") / 100.0;
            if p_amt <= 0.0 && g_amt <= 0.0 {
                return;
            }
            let (pl_lo, pl_hi) = (f("purpleHueLow"), f("purpleHueHigh"));
            let (gl_lo, gl_hi) = (f("greenHueLow"), f("greenHueHigh"));
            for i in 0..n {
                let p = i * 4;
                let a = plane[p + 3] as f64;
                if !(a > 0.0) {
                    continue;
                }
                let rn = plane[p] as f64 / a;
                let gn = plane[p + 1] as f64 / a;
                let bn = plane[p + 2] as f64 / a;
                let max = rn.max(gn).max(bn);
                let chroma = max - rn.min(gn).min(bn);
                if chroma < 1e-6 {
                    continue;
                }
                let hue = crate::adjustments::pixel_hue_deg(rn, gn, bn);
                let mut reduce = 0.0f64;
                if p_amt > 0.0 && crate::adjustments::hue_in_range(hue, pl_lo, pl_hi) {
                    reduce = reduce.max(p_amt);
                }
                if g_amt > 0.0 && crate::adjustments::hue_in_range(hue, gl_lo, gl_hi) {
                    reduce = reduce.max(g_amt);
                }
                if reduce <= 0.0 {
                    continue;
                }
                let lum = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
                let factor = 1.0 - reduce * (chroma / max);
                for ch in 0..3 {
                    let v = plane[p + ch] as f64 / a;
                    let o = lum + (v - lum) * factor;
                    plane[p + ch] = (if o < 0.0 { 0.0 } else if o > 1.0 { 1.0 } else { o } * a) as f32;
                }
            }
        }
        "dither" => {
            let matrix = adj.get("matrix").and_then(|v| v.as_str()).unwrap_or("");
            let d: i64 = if matrix == "bayer2" { 2 } else if matrix == "bayer4" { 4 } else { 8 };
            fn bayer(size: i64) -> Vec<i64> {
                if size == 1 {
                    return vec![0];
                }
                let sub = bayer(size / 2);
                let mut out = Vec::new();
                for y in 0..size {
                    for x in 0..size {
                        let q = sub[(y % (size / 2) * (size / 2) + x % (size / 2)) as usize] * 4;
                        let ox = if x < size / 2 { 0 } else { 1 };
                        let oy = if y < size / 2 { 0 } else { 1 };
                        let v = oy * 2 + ox;
                        out.push(q + if v == 0 { 0 } else if v == 3 { 3 } else if v == 1 { 2 } else { 1 });
                    }
                }
                out
            }
            let mat = bayer(d);
            let strength = f("strength");
            for y in 0..h as i64 {
                crate::cancel_checkpoint();
                for x in 0..w as i64 {
                    let p = ((y * w as i64 + x) * 4) as usize;
                    let t = ((mat[((y % d) * d + (x % d)) as usize] as f64 + 0.5) / ((d * d) as f64) - 0.5);
                    for ch in 0..3 {
                        plane[p + ch] = ((plane[p + ch] as f64) + t * strength) as f32;
                    }
                }
            }
        }
        "scanlines" => {
            let spacing = f("spacing") as i64;
            let thickness = f("thickness") as i64;
            let k = 1.0 - f("opacity"); // stays f64 — the TS store rounds once
            for y in 0..h as i64 {
                if y % spacing >= thickness {
                    continue;
                }
                crate::cancel_checkpoint();
                for x in 0..w {
                    let p = (y as usize * w + x) * 4;
                    for ch in 0..3 {
                        plane[p + ch] = ((plane[p + ch] as f64) * k) as f32;
                    }
                }
            }
        }
        "tonal-contrast" => {
            let (hi, mid, sh) = (f("highlight"), f("mid"), f("shadow"));
            for i in 0..n {
                let p = i * 4;
                let a = plane[p + 3] as f64;
                if !(a > 0.0) {
                    continue;
                }
                let luma = (0.2126 * (plane[p] as f64 / a) + 0.7152 * (plane[p + 1] as f64 / a) + 0.0722 * (plane[p + 2] as f64 / a)) * 255.0;
                let wh = if luma < 85.0 { (85.0 - luma) / 85.0 } else { 0.0 };
                let wm_raw = 1.0 - (luma - 128.0).abs() / 85.0;
                let wm = if wm_raw > 0.0 { wm_raw } else { 0.0 };
                let ws = if luma > 170.0 { (luma - 170.0) / 85.0 } else { 0.0 };
                let gain = 1.0 + (hi / 100.0) * wh + (mid / 100.0) * wm + (sh / 100.0) * ws;
                for ch in 0..3 {
                    let v = (plane[p + ch] as f64 / a) * gain;
                    plane[p + ch] = (if v < 0.0 { 0.0 } else if v > 1.0 { 1.0 } else { v } * a) as f32;
                }
            }
        }
        "bloom" => {
            // bright-pass (straight luma >= threshold) -> the float box blur
            // -> screen-add; halo clamps to the pixel's alpha
            let threshold = f("threshold");
            let intensity = f("intensity");
            let mut bright = vec![0.0f32; plane.len()];
            for i in 0..n {
                let p = i * 4;
                let a = plane[p + 3] as f64;
                let luma = if a > 0.0 {
                    (0.2126 * (plane[p] as f64 / a) + 0.7152 * (plane[p + 1] as f64 / a) + 0.0722 * (plane[p + 2] as f64 / a)) * 255.0
                } else {
                    0.0
                };
                if luma >= threshold {
                    bright[p] = plane[p]; bright[p + 1] = plane[p + 1]; bright[p + 2] = plane[p + 2]; bright[p + 3] = plane[p + 3];
                }
            }
            pblur::box_blur3_plane(&mut bright, w, h, f("size"));
            for i in 0..n {
                let p = i * 4;
                let a = plane[p + 3] as f64;
                for ch in 0..3 {
                    let screen = 1.0 - (1.0 - plane[p + ch] as f64) * (1.0 - bright[p + ch] as f64);
                    let v = plane[p + ch] as f64 + (screen - plane[p + ch] as f64) * intensity;
                    plane[p + ch] = (if v < 0.0 { 0.0 } else if v > a { a } else { v }) as f32;
                }
            }
        }
        "denoise" => {
            // 3x3 per-channel median on the plane itself (rank filter on the
            // premultiplied values)
            let src = plane.to_vec();
            let mut win = [0.0f32; 9];
            for y in 0..h {
                crate::cancel_checkpoint();
                for x in 0..w {
                    let p = (y * w + x) * 4;
                    if !(plane[p + 3] > 0.0) {
                        continue;
                    }
                    for ch in 0..3 {
                        let mut m = 0usize;
                        for dyy in -1i64..=1 {
                            let sy = (y as i64 + dyy).clamp(0, h as i64 - 1) as usize;
                            for dxx in -1i64..=1 {
                                let sx = (x as i64 + dxx).clamp(0, w as i64 - 1) as usize;
                                win[m] = src[(sy * w + sx) * 4 + ch];
                                m += 1;
                            }
                        }
                        for j in 1..9usize {
                            let v = win[j];
                            let mut k2 = j as i64 - 1;
                            while k2 >= 0 && win[k2 as usize] > v {
                                win[(k2 + 1) as usize] = win[k2 as usize];
                                k2 -= 1;
                            }
                            win[(k2 + 1) as usize] = v;
                        }
                        plane[p + ch] = win[4];
                    }
                }
            }
        }
        "halftone" => {
            // the generator: cell mean luma off a snapshot, RGB overwritten
            // with color/background, alpha untouched
            let size = (f("size").round() as i64).max(1) as usize;
            let contrast = 1.0 + ((f("contrast")) / 100.0).clamp(-1.0, 1.0);
            let color = adj.get("color").and_then(|v| v.as_array()).map(|a| [a.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0) / 255.0, a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0) / 255.0, a.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0) / 255.0]).unwrap_or([0.0, 0.0, 0.0]);
            let background = adj.get("background").and_then(|v| v.as_array()).map(|a| [a.get(0).and_then(|v| v.as_f64()).unwrap_or(255.0) / 255.0, a.get(1).and_then(|v| v.as_f64()).unwrap_or(255.0) / 255.0, a.get(2).and_then(|v| v.as_f64()).unwrap_or(255.0) / 255.0]).unwrap_or([1.0, 1.0, 1.0]);
            let cols = ((w as f64 / size as f64).ceil()) as usize;
            let rows = ((h as f64 / size as f64).ceil()) as usize;
            let mut luma = vec![0.0f32; cols * rows];
            let src = plane.to_vec();
            for cy in 0..rows {
                for cx in 0..cols {
                    let mut sum = 0.0f64;
                    let mut m = 0usize;
                    for y in (cy * size)..((cy + 1) * size).min(h) {
                        for x in (cx * size)..((cx + 1) * size).min(w) {
                            let p = (y * w + x) * 4;
                            let a = src[p + 3] as f64;
                            let (s0, s1, s2) = if a > 0.0 {
                                (src[p] as f64 / a, src[p + 1] as f64 / a, src[p + 2] as f64 / a)
                            } else {
                                (0.0, 0.0, 0.0)
                            };
                            sum += 0.2126 * s0 + 0.7152 * s1 + 0.0722 * s2;
                            m += 1;
                        }
                    }
                    let l = if m > 0 { sum / m as f64 } else { 1.0 };
                    luma[cy * cols + cx] = ((l - 0.5) * contrast + 0.5).clamp(0.0, 1.0) as f32;
                }
            }
            let shape = adj.get("shape").and_then(|v| v.as_str()).unwrap_or("circle").to_string();
            for y in 0..h {
                crate::cancel_checkpoint();
                let cy = (y as f64 / size as f64).floor() as usize;
                for x in 0..w {
                    let cx = (x as f64 / size as f64).floor() as usize;
                    let l = luma[cy * cols + cx] as f64;
                    let p = (y * w + x) * 4;
                    for ch in 0..3 {
                        let v: f64;
                        if shape == "line" {
                            let t = l * size as f64;
                            let dyy = y as f64 - cy as f64 * size as f64 - size as f64 / 2.0;
                            v = if dyy.abs() * 2.0 <= t { 1.0 } else { 0.0 };
                        } else if shape == "dot" {
                            let side = l * size as f64;
                            let dxx = x as f64 - cx as f64 * size as f64 - size as f64 / 2.0;
                            let dyy = y as f64 - cy as f64 * size as f64 - size as f64 / 2.0;
                            v = if dxx.abs() * 2.0 <= side && dyy.abs() * 2.0 <= side { 1.0 } else { 0.0 };
                        } else {
                            let r = (l * size as f64) / 2.0;
                            let dxx = x as f64 - cx as f64 * size as f64 - (size as f64 - 1.0) / 2.0;
                            let dyy = y as f64 - cy as f64 * size as f64 - (size as f64 - 1.0) / 2.0;
                            v = if dxx * dxx + dyy * dyy <= r * r { 1.0 } else { 0.0 };
                        }
                        plane[p + ch] = if v == 1.0 { color[ch] as f32 } else { background[ch] as f32 };
                    }
                }
            }
        }
        "grain" => {
            // the mulberry32 sequence is seed-deterministic and identical per
            // engine; the byte-scale swing rides the plane's own 0..1
            let mut state = adj.get("seed").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
            let size = (f("size").round() as i64).max(1) as usize;
            let amt = ((f("amount") / 100.0) * 128.0) / 255.0;
            let cols = ((w as f64 / size as f64).ceil()) as usize;
            let mut cells = vec![0.0f64; cols * ((h as f64 / size as f64).ceil()) as usize];
            for c in cells.iter_mut() {
                *c = (crate::adjustments::prng_next(&mut state) * 2.0 - 1.0) * amt;
            }
            for y in 0..h {
                crate::cancel_checkpoint();
                let cy = (y as f64 / size as f64).floor() as usize;
                for x in 0..w {
                    let p = (y * w + x) * 4;
                    let a = plane[p + 3] as f64;
                    let nv = cells[cy * cols + (x as f64 / size as f64).floor() as usize];
                    for ch in 0..3 {
                        let v = plane[p + ch] as f64 + nv;
                        plane[p + ch] = (if v < 0.0 { 0.0 } else if v > a { a } else { v }) as f32;
                    }
                }
            }
        }
        "add-noise" => {
            let mut state = adj.get("seed").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
            let amt = ((f("amount") / 100.0) * 128.0) / 255.0;
            let mono = adj.get("monochromatic").and_then(|v| v.as_bool()).unwrap_or(false);
            for i in 0..n {
                let p = i * 4;
                let a = plane[p + 3] as f64;
                if mono {
                    let nz = (crate::adjustments::prng_next(&mut state) * 2.0 - 1.0) * amt;
                    for ch in 0..3 {
                        let v = plane[p + ch] as f64 + nz;
                        plane[p + ch] = (if v < 0.0 { 0.0 } else if v > a { a } else { v }) as f32;
                    }
                } else {
                    for ch in 0..3 {
                        let nz = (crate::adjustments::prng_next(&mut state) * 2.0 - 1.0) * amt;
                        let v = plane[p + ch] as f64 + nz;
                        plane[p + ch] = (if v < 0.0 { 0.0 } else if v > a { a } else { v }) as f32;
                    }
                }
            }
        }
        "lens-correction" => {
            // the radial distortion remap — a bilinear resample of the
            // premultiplied plane
            let k = f("distortion") / 100.0 * 0.35;
            if k == 0.0 || w < 2 || h < 2 {
                return;
            }
            let src = plane.to_vec();
            let (cx, cy) = (w as f64 * 0.5, h as f64 * 0.5);
            let hd2 = cx * cx + cy * cy;
            for y in 0..h {
                crate::cancel_checkpoint();
                let dy = y as f64 + 0.5 - cy;
                for x in 0..w {
                    let dx = x as f64 + 0.5 - cx;
                    let scale = 1.0 - (k * (dx * dx + dy * dy)) / hd2;
                    let sx = cx + dx * scale - 0.5;
                    let sy = cy + dy * scale - 0.5;
                    let x0 = sx.floor();
                    let y0 = sy.floor();
                    let fx = sx - x0;
                    let fy = sy - y0;
                    let mut sums = [0.0f64; 4];
                    for j in 0..2i64 {
                        let row = y0 as i64 + j;
                        if row < 0 || row >= h as i64 {
                            continue;
                        }
                        let wy = if j != 0 { fy } else { 1.0 - fy };
                        if wy == 0.0 {
                            continue;
                        }
                        for i2 in 0..2i64 {
                            let column = x0 as i64 + i2;
                            if column < 0 || column >= w as i64 {
                                continue;
                            }
                            let weight = wy * (if i2 != 0 { fx } else { 1.0 - fx });
                            if weight == 0.0 {
                                continue;
                            }
                            let si = ((row as usize) * w + column as usize) * 4;
                            for c in 0..4 {
                                sums[c] += weight * src[si + c] as f64;
                            }
                        }
                    }
                    let di = (y * w + x) * 4;
                    for c in 0..4 {
                        plane[di + c] = sums[c] as f32;
                    }
                }
            }
        }
        "chromatic-aberration" => {
            // red samples radially inward, blue outward, green untouched
            let strength = f("amount") / 100.0 * 0.45;
            if strength <= 0.0 || w < 2 || h < 2 {
                return;
            }
            let src = plane.to_vec();
            let (cx, cy) = (w as f64 * 0.5, h as f64 * 0.5);
            let max_r = crate::js_hypot(cx, cy);
            for y in 0..h {
                crate::cancel_checkpoint();
                let dy = y as f64 + 0.5 - cy;
                for x in 0..w {
                    let dx = x as f64 + 0.5 - cx;
                    let radial = crate::js_hypot(dx, dy) / max_r;
                    let shift = strength * radial * radial * 2.5;
                    if shift < 0.5 {
                        continue;
                    }
                    let p = (y * w + x) * 4;
                    let rx = ((x as f64 - shift).round() as i64).clamp(0, w as i64 - 1) as usize;
                    let bx = ((x as f64 + shift).round() as i64).clamp(0, w as i64 - 1) as usize;
                    plane[p] = src[(y * w + rx) * 4];
                    plane[p + 2] = src[(y * w + bx) * 4 + 2];
                }
            }
        }
        "rgb-split" => {
            // the spectral dispersion march — the 8-bit kernel already
            // accumulates premultiplied-style, so the plane's own values
            // are the samples; n=14 spectral, m=9 streak taps
            let amount = f("amount");
            let blur = f("blur");
            if amount <= 0.0 && blur <= 0.0 {
                return;
            }
            let src = plane.to_vec();
            let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
            let reach = ((w.min(h) as f64) / 2.0).max(1.0);
            let n_s = 14.0f64;
            let m_s = if blur > 0.0 { 9.0f64 } else { 1.0 };
            let smoothstep = |aa: f64, bb: f64, x: f64| -> f64 {
                let t = ((x - aa) / (bb - aa)).clamp(0.0, 1.0);
                t * t * (3.0 - 2.0 * t)
            };
            for y in 0..h {
                crate::cancel_checkpoint();
                for x in 0..w {
                    let jitter = ((x as f64 * 12.9898 + y as f64 * 78.233).sin() * 43758.5453) % 1.0;
                    let jitter = (jitter + 1.0) % 1.0;
                    let (mut ax, mut ay) = (1.0f64, 0.0f64);
                    if adj.get("radial").and_then(|v| v.as_bool()).unwrap_or(false) {
                        ax = (x as f64 - cx) / reach;
                        ay = (y as f64 - cy) / reach;
                    }
                    let sx = ax * amount;
                    let sy = ay * amount;
                    let kx = ax * blur;
                    let ky = ay * blur;
                    let (mut cr, mut cg, mut cb2) = (0.0f64, 0.0f64, 0.0f64);
                    let (mut ar, mut ag, mut ab) = (0.0f64, 0.0f64, 0.0f64);
                    let (mut tr, mut tg, mut tb) = (0.0f64, 0.0f64, 0.0f64);
                    for i2 in 0..n_s as i64 {
                        let t = ((i2 as f64 + jitter) / n_s) * 2.0 - 1.0;
                        let wr = smoothstep(-0.3, 1.0, t);
                        let wg = 1.0 - smoothstep(0.0, 1.0, t.abs()) + 0.05;
                        let wb = smoothstep(-0.3, 1.0, -t);
                        for j in 0..m_s as i64 {
                            let u = if m_s == 1.0 { 0.0 } else { (j as f64 + jitter) / m_s - 0.5 };
                            let xi = x as f64 - sx * t - kx * u;
                            let yi = y as f64 - sy * t - ky * u;
                            let xc = if xi < 0.0 { 0usize } else if xi >= w as f64 { w - 1 } else { xi as usize };
                            let yc = if yi < 0.0 { 0usize } else if yi >= h as f64 { h - 1 } else { yi as usize };
                            let p = (yc * w + xc) * 4;
                            cr += wr * src[p] as f64;
                            cg += wg * src[p + 1] as f64;
                            cb2 += wb * src[p + 2] as f64;
                            ar += wr * src[p + 3] as f64;
                            ag += wg * src[p + 3] as f64;
                            ab += wb * src[p + 3] as f64;
                            tr += wr; tg += wg; tb += wb;
                        }
                    }
                    cr /= tr; cg /= tg; cb2 /= tb; ar /= tr; ag /= tg; ab /= tb;
                    let alpha = ar.max(ag).max(ab);
                    let o = (y * w + x) * 4;
                    plane[o] = cr.min(alpha) as f32;
                    plane[o + 1] = cg.min(alpha) as f32;
                    plane[o + 2] = cb2.min(alpha) as f32;
                    plane[o + 3] = alpha as f32;
                }
            }
        }
        _ => {}
    }
}

/// channel-mixer at the 32-bit domain: rows are percent of the LINEAR
/// sample (a 100 row is identity), the constant is percent of half the
/// linear range (const/200 at 0..1 — corpus-fitted on channel-mixer.psd),
/// unclipped; absent rows are identity.
fn cm_float(c: [f64; 3], adj: &serde_json::Value, linear: bool) -> [f64; 3] {
    let row = |k: &str, ident: [f64; 4]| -> [f64; 4] {
        match adj.get(k).and_then(|v| v.as_object()) {
            Some(o) => {
                let g = |n: &str| o.get(n).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let m = [g("red"), g("green"), g("blue"), g("const")];
                if m.iter().any(|v| *v != 0.0) { m } else { ident }
            }
            None => ident,
        }
    };
    let rr = row("red", [100.0, 0.0, 0.0, 0.0]);
    let gg = row("green", [0.0, 100.0, 0.0, 0.0]);
    let bb = row("blue", [0.0, 0.0, 100.0, 0.0]);
    let gy = row("gray", [100.0, 0.0, 0.0, 0.0]);
    let mix = |m: [f64; 4]| -> f64 {
        d_decode(c[0], linear) * (m[0] / 100.0)
            + d_decode(c[1], linear) * (m[1] / 100.0)
            + d_decode(c[2], linear) * (m[2] / 100.0)
            + m[3] / 200.0
    };
    let mono = adj.get("monochrome").and_then(|v| v.as_bool()).unwrap_or(false);
    if mono {
        let y = d_encode(mix(gy), linear);
        return [y, y, y];
    }
    [
        d_encode(mix(rr), linear),
        d_encode(mix(gg), linear),
        d_encode(mix(bb), linear),
    ]
}

/// denoise-nlm at float — the 8-bit kernel's machinery (planes carry the
/// byte-scale straightened samples, h² scales ×1e6 identically, the
/// shift-(0,0) weight keeps accW alive); the strength mix folds post-arm.
fn nlm_denoise_f(plane: &mut [f32], w: usize, h: usize, h_y: f64, h_c: f64, detail: f64) {
    let n = w * h;
    let mut yp = vec![0.0f64; n];
    let mut cbp = vec![0.0f64; n];
    let mut crp = vec![0.0f64; n];
    for p in 0..n {
        if p & 8191 == 0 {
            crate::cancel_checkpoint();
        }
        let i = p * 4;
        let a = plane[i + 3] as f64;
        let (r, g, b) = if a > 0.0 {
            (plane[i] as f64 / a * 255.0, plane[i + 1] as f64 / a * 255.0, plane[i + 2] as f64 / a * 255.0)
        } else {
            (0.0, 0.0, 0.0)
        };
        let y = 299.0 * r + 587.0 * g + 114.0 * b;
        yp[p] = y;
        cbp[p] = 1000.0 * b - y;
        crp[p] = 1000.0 * r - y;
    }
    let yo = &crate::adjustments::nlm_pass(&[&yp], w, h, h_y * h_y * 1e6 * detail)[0];
    let (cbo, cro): (Vec<f64>, Vec<f64>) = if h_c > 0.0 {
        {
            let co = crate::adjustments::nlm_pass(&[&cbp, &crp], w, h, h_c * h_c * 1e6 * detail);
            (co[0].clone(), co[1].clone())
        }
    } else {
        (cbp.clone(), crp.clone())
    };
    for p in 0..n {
        let i = p * 4;
        let a = plane[i + 3] as f64;
        if !(a > 0.0) {
            continue;
        }
        let (y, cb, cr) = (yo[p], cbo[p], cro[p]); // owned Vecs after the borrow fix
        let r = ((y + cr) / 1000.0).clamp(0.0, 255.0);
        let b = ((y + cb) / 1000.0).clamp(0.0, 255.0);
        let g = ((587.0 * y - 299.0 * cr - 114.0 * cb) / 587000.0).clamp(0.0, 255.0);
        plane[i] = (r / 255.0 * a) as f32;
        plane[i + 1] = (g / 255.0 * a) as f32;
        plane[i + 2] = (b / 255.0 * a) as f32;
    }
}

fn deep_color_op(plane: &mut [f32], w: usize, h: usize, adj: &serde_json::Value, linear: bool) {
    let ty = adj.get("type").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let n = w * h;
    for i in 0..n {
        let p = i * 4;
        let a = plane[p + 3];
        if !(a > 0.0) {
            continue;
        }
        let c = [(plane[p] / a) as f64, (plane[p + 1] / a) as f64, (plane[p + 2] / a) as f64];
        let out = match ty.as_str() {
            "hue-saturation" => hs_float(c, adj, linear),
            "selective-color" => selective_float(c, adj, linear),
            "black-white" => bw_float(c, adj, linear),
            "photo-filter" => pf_float(c, adj, linear),
            "color-balance" => cb_float(c, adj, linear),
            "gradient-map" => gm_float(c, adj, linear),
            "vibrance" => vib_float(c, adj, linear),
            "channel-mixer" => cm_float(c, adj, linear),
            _ => c,
        };
        for k in 0..3 {
            plane[p + k] = (out[k] * f64::from(a)) as f32;
        }
    }
}
