// compo-rs — the native engine (R1 skeleton). Renders a compo project to
// PNG with the SAME pixel semantics as the TS engine (src/compose.ts);
// parity with that engine is the gate for every following phase.
//
// v0 scope: manifest load + validation, PNG decode, the flatten walk for
// plain image layers (opacity + mask luma + normal blend, bottom-up),
// PNG encode. Adjustments/effects/text/shape come in R2/R4 — v0 refuses
// them loudly rather than silently mis-rendering.
use png::ColorType;
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct Manifest {
    #[allow(dead_code)]
    format: String,
    #[allow(dead_code)]
    version: u32,
    canvas: Canvas,
    layers: Vec<Layer>,
    // unknown manifest fields are ignored on purpose: the TS engine evolves
    // additively and the loader must read every older/newer file it can
}

#[derive(Deserialize)]
struct Canvas {
    width: u32,
    height: u32,
}

#[derive(Deserialize)]
struct Layer {
    id: String,
    kind: String,
    #[serde(rename = "imageFile")]
    image_file: Option<String>,
    #[serde(default = "default_opacity")]
    opacity: f64,
    #[serde(rename = "isGroup", default)]
    is_group: bool,
    mask: Option<serde_json::Value>,
    #[serde(rename = "clipTo", default)]
    clip_to: Option<String>,
    #[serde(default)]
    text: Option<serde_json::Value>,
    #[serde(default)]
    shape: Option<serde_json::Value>,
    #[serde(default)]
    adjustment: Option<serde_json::Value>,
    #[serde(default)]
    effects: Option<serde_json::Value>,
    #[serde(default)]
    transform: Option<Transform>,
    #[serde(rename = "blendMode", default)]
    blend_mode: Option<String>,
    /// format: `visible` (default true); compose.ts skips `visible === false`
    #[serde(default)]
    visible: Option<bool>,
}

#[derive(Deserialize)]
struct Transform {
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
    #[serde(default)]
    rotation: f64,
}

/// The three pointwise tone kernels the parity corpora need (levels /
/// curves / exposure), as 256-entry u8 LUTs built with JS storage semantics
/// (Uint8ClampedArray: clamp + ties-to-even).
fn build_lut(adj: &serde_json::Value) -> Option<[u8; 256]> {
    let ty = adj.get("type")?.as_str()?;
    let mut lut = [0u8; 256];
    match ty {
        "levels" => {
            let g = |k: &str| adj.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (ib, iw, ga, ob, ow) = (g("inBlack"), g("inWhite"), g("gamma"), g("outBlack"), g("outWhite"));
            let range = iw - ib;
            let out_range = ow - ob;
            for (i, v) in lut.iter_mut().enumerate() {
                let t = ((i as f64 - ib) / range).clamp(0.0, 1.0);
                *v = ties_even_u8((ob + t.powf(1.0 / ga) * out_range) as f32);
            }
            Some(lut)
        }
        "exposure" => {
            if adj.get("offset").is_some() || adj.get("gamma").is_some() {
                fail("adjustment exposure with offset/gamma — not needed by the corpora yet");
            }
            let k = 2.0f64.powf(adj.get("exposure")?.as_f64()?);
            for (i, v) in lut.iter_mut().enumerate() {
                *v = ties_even_u8((i as f64 * k) as f32);
            }
            Some(lut)
        }
        "curves" => {
            if adj.get("channels").is_some() {
                fail("per-channel curves — not needed by the corpora yet");
            }
            let pts: Vec<(f64, f64)> = adj.get("points")?
                .as_array()?
                .iter()
                .filter_map(|p| Some((p.get("x")?.as_f64()?, p.get("y")?.as_f64()?)))
                .collect();
            let at = curve_at(pts);
            for (i, v) in lut.iter_mut().enumerate() {
                *v = ties_even_u8(at(i as f64) as f32);
            }
            Some(lut)
        }
        _ => None,
    }
}

/// The TS natural cubic spline (adjustments.ts curveAt): second derivatives
/// by tridiagonal solve, clamped ends, monotone segment cursor.
fn curve_at(mut pts: Vec<(f64, f64)>) -> impl Fn(f64) -> f64 {
    pts.sort_by(|a, b| a.0.total_cmp(&b.0));
    let n = pts.len();
    let mut m2 = vec![0.0f64; n];
    if n > 2 {
        let mut c = vec![0.0f64; n];
        let mut d = vec![0.0f64; n];
        for i in 1..n - 1 {
            let h0 = pts[i].0 - pts[i - 1].0;
            let h1 = pts[i + 1].0 - pts[i].0;
            let rhs = (pts[i + 1].1 - pts[i].1) / h1 - (pts[i].1 - pts[i - 1].1) / h0;
            let denom = (h0 + h1) / 3.0 - (h0 / 6.0) * c[i - 1];
            c[i] = (h1 / 6.0) / denom;
            d[i] = (rhs - (h0 / 6.0) * d[i - 1]) / denom;
        }
        for i in (1..n - 1).rev() {
            m2[i] = d[i] - c[i] * m2[i + 1];
        }
    }
    move |i: f64| -> f64 {
        if i <= pts[0].0 { return pts[0].1.clamp(0.0, 255.0); }
        if i >= pts[n - 1].0 { return pts[n - 1].1.clamp(0.0, 255.0); }
        // monotone scan: LUTs walk i ascending, a cursor is faithful
        let mut j = 0usize;
        while j < n - 2 && pts[j + 1].0 < i { j += 1; }
        let (x0, y0) = pts[j];
        let (x1, y1) = pts[j + 1];
        let h = x1 - x0;
        let a = (x1 - i) / h;
        let b = (i - x0) / h;
        let y = a * y0 + b * y1 + ((a * a * a - a) * m2[j] + (b * b * b - b) * m2[j + 1]) * h * h / 6.0;
        y.clamp(0.0, 255.0)
    }
}

fn default_opacity() -> f64 {
    1.0
}

struct Rgba {
    w: u32,
    h: u32,
    /// straight (un-premultiplied) RGBA8, rows top-down
    px: Vec<u8>,
}

pub fn fail(msg: &str) -> ! {
    eprintln!("compo-rs: {msg}");
    std::process::exit(1);
}

pub fn decode_png(bytes: &[u8], what: &str) -> Rgba {
    let decoder = png::Decoder::new(bytes);
    let mut reader = decoder.read_info().unwrap_or_else(|e| fail(&format!("{what}: {e}")));
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).unwrap_or_else(|e| fail(&format!("{what}: {e}")));
    match info.color_type {
        ColorType::Rgba => {}
        ColorType::Rgb => {
            // expand to RGBA with alpha 255 in place
            let (w, h) = (info.width, info.height);
            let mut rgba = Vec::with_capacity((w * h * 4) as usize);
            for px in buf[..(w * h * 3) as usize].chunks_exact(3) {
                rgba.extend_from_slice(px);
                rgba.push(255);
            }
            return Rgba { w, h, px: rgba };
        }
        ct => fail(&format!("{what}: unsupported colour type {ct:?} — convert to 8-bit RGBA first")),
    }
    Rgba { w: info.width, h: info.height, px: buf[..info.buffer_size()].to_vec() }
}

/// Straight-alpha src-over in f32, the compositor's core op. Kept in f32 and
/// rounded once at the end — u8 intermediate rounding is the classic source
/// of off-by-one parity drift against Skia.
fn src_over(dst: &mut [f32], src: &[f32]) {
    let sa = src[3];
    let da = dst[3];
    let oa = sa + da * (1.0 - sa);
    if oa <= 0.0 {
        dst.fill(0.0);
        return;
    }
    for c in 0..3 {
        dst[c] = (src[c] * sa + dst[c] * da * (1.0 - sa)) / oa;
    }
    dst[3] = oa;
}

/// Skia's MulDiv255Round — the exact integer the CPU blend pipeline uses.
pub fn muldiv255round(a: u32, b: u32) -> u32 {
    ((a * b + 128) * 257) >> 16
}

/// The blend composite in Skia's premultiplied integer domain: the canvas
/// store and the kScreen kernel both run there, so a straight-f32 screen is
/// ±1 off wherever the PM rounding lands differently. Chain: decode
/// premultiply (c·a_masked) → paint-alpha modulation (·opacity) → the mode
/// kernel in PM → src-over alpha → un-premultiply. Normal blends are proven
/// identical in straight space (4 fixtures, 0 delta) — only blend modes go
/// through this chain.
fn blend_over_pm(dst: &mut [f32], c255: [u32; 3], a_masked: u32, paint_alpha: f64, mode: Blend) {
    let paint_alpha = ((paint_alpha as f32 * 255.0).round() as u32) as f64 / 255.0;
    // the decode premultiplies in INTEGER; the paint alpha multiplies in
    // FLOAT (the raster pipeline keeps it float) — mixing those up costs
    // ±1 on every semi pixel
    let spm = [
        muldiv255round(c255[0], a_masked) as f64 * paint_alpha,
        muldiv255round(c255[1], a_masked) as f64 * paint_alpha,
        muldiv255round(c255[2], a_masked) as f64 * paint_alpha,
    ];
    let sa_f = a_masked as f64 / 255.0 * paint_alpha;
    let da255 = (dst[3] * 255.0).round() as u32;
    let dpm = [
        muldiv255round((dst[0] * 255.0).round() as u32, da255) as f64,
        muldiv255round((dst[1] * 255.0).round() as u32, da255) as f64,
        muldiv255round((dst[2] * 255.0).round() as u32, da255) as f64,
    ];
    let opa_f = sa_f * 255.0 + da255 as f64 * (1.0 - sa_f);
    let opa = ties_even_u8_f64(opa_f) as u32;
    if opa == 0 {
        dst.fill(0.0);
        return;
    }
    for c in 0..3 {
        let opm = match mode {
            Blend::Screen => spm[c] + dpm[c] - spm[c] * dpm[c] / 255.0,
        };
        let opm = ties_even_u8_f64(opm) as u32;
        dst[c] = ((opm * 255 + opa / 2) / opa) as f32 / 255.0;
    }
    dst[3] = opa as f32 / 255.0;
}

/// Normal blend through the Skia PM chain: the PNG decode premultiplies in
/// INTEGER (the swizzler rounds c·a/255), the paint alpha (opacity) is a
/// FLOAT multiply, the store rounds once, un-premultiply divides. This is
/// why texture-alpha layers need the chain while pure paint-alpha layers
/// (the float path) match the straight f32 form exactly.
fn over_pm(dst: &mut [f32], c255: [u32; 3], a_masked: u32, paint_alpha: f32) {
    // the paint alpha byte converts at F32 precision: 0.9f32*255 = 229.4999
    // -> 229, while f64 0.9*255 = 229.5 -> 230 (the captured 44-channel class)
    let paint_alpha = (paint_alpha * 255.0).round() as u32 as f32 / 255.0;
    let spm_i = [
        muldiv255round(c255[0], a_masked),
        muldiv255round(c255[1], a_masked),
        muldiv255round(c255[2], a_masked),
    ];
    let sa_f = a_masked as f32 / 255.0 * paint_alpha;
    let da = (dst[3] * 255.0).round() as u32;
    let dpm = [
        muldiv255round((dst[0] * 255.0).round() as u32, da),
        muldiv255round((dst[1] * 255.0).round() as u32, da),
        muldiv255round((dst[2] * 255.0).round() as u32, da),
    ];
    let opa_f = (sa_f * 255.0) + da as f32 * (1.0 - sa_f);
    let opa = ties_even_u8(opa_f) as u32;
    if opa == 0 {
        dst.fill(0.0);
        return;
    }
    for c in 0..3 {
        let v = spm_i[c] as f32 * paint_alpha + dpm[c] as f32 * (1.0 - sa_f);
        let opm = ties_even_u8(v) as u32;
        dst[c] = ((opm * 255 + opa / 2) / opa) as f32 / 255.0;
    }
    dst[3] = opa as f32 / 255.0;
}

#[derive(Clone, Copy)]
enum Blend {
    Screen,
}

mod apply;
mod stroke;
mod ops2;
mod patchfill;
mod heal;
use apply::apply_command;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(String::as_str).unwrap_or_else(|| fail("usage: compo-rs render <dir> -o <out.png> | apply <dir> <ops.json>"));
    if cmd == "apply" {
        apply_command(
            &PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir"))),
            &PathBuf::from(args.get(3).unwrap_or_else(|| fail("missing ops file"))),
        );
        return;
    }
    if cmd != "render" {
        fail(&format!("unknown command {cmd:?}"));
    }
    let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
    let oi = args.iter().position(|a| a == "-o").unwrap_or_else(|| fail("missing -o <out.png>"));
    let out = PathBuf::from(args.get(oi + 1).unwrap_or_else(|| fail("missing output path")));

    let mpath = dir.join("manifest.json");
    let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let m: Manifest = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let (w, h) = (m.canvas.width, m.canvas.height);

    // The flatten walk, bottom-up (manifest order = bottom first, PS panel
    // shows the reverse). v0 honours plain image layers (translate-only
    // transforms + linked canvas-size masks) and the three pointwise
    // adjustments the parity corpora use; anything else refuses LOUDLY —
    // mis-rendering silently would poison the parity gate.
    let mut acc = vec![0.0f32; (w as usize) * (h as usize) * 4];
    for layer in &m.layers {
        if layer.visible == Some(false) {
            continue;
        }
        if layer.is_group || layer.clip_to.is_some() || layer.text.is_some() || layer.shape.is_some() || layer.effects.is_some() {
            fail(&format!("layer {}: groups/clip/text/shape/effects — not ported yet", layer.id));
        }
        match layer.kind.as_str() {
            "image" => {
                if layer.adjustment.is_some() {
                    fail(&format!("layer {}: image layer with adjustment field", layer.id));
                }
                // transform: translation only. Skia resamples on any size or
                // rotation change — that filter-alignment is its own increment.
                let (dx, dy) = match &layer.transform {
                    None => (0i64, 0i64),
                    Some(t) => {
                        if t.rotation != 0.0 {
                            fail(&format!("layer {}: rotation — resample increment", layer.id));
                        }
                        if (t.x.fract() != 0.0) || (t.y.fract() != 0.0) {
                            fail(&format!("layer {}: non-integer offset — subpixel placement lands with resampling", layer.id));
                        }
                        (t.x as i64, t.y as i64)
                    }
                };
                let rel = layer.image_file.as_deref().unwrap_or_else(|| fail(&format!("layer {}: image layer without imageFile", layer.id)));
                let bytes = fs::read(safe_join(&dir, rel)).unwrap_or_else(|e| fail(&format!("{rel}: {e}")));
                let img = decode_png(&bytes, rel);
                let mut img = img;
                if let Some(t) = &layer.transform {
                    let dw = t.width.unwrap_or(img.w as f64);
                    let dh = t.height.unwrap_or(img.h as f64);
                    if dw != img.w as f64 || dh != img.h as f64 {
                        img = resample_high(&img, dw.round() as u32, dh.round() as u32);
                    }
                }
                let img = &img;
                let op = layer.opacity;
                if !(0.0..=1.0).contains(&op) {
                    fail(&format!("layer {}: opacity {op} out of range", layer.id));
                }
                let mask_luma = mask_luma_of(layer.mask.as_ref(), &dir, img.w, img.h, &layer.id);
                let blend: Option<Blend> = match layer.blend_mode.as_deref() {
                    None | Some("normal") | Some("source-over") => None,
                    Some("screen") => Some(Blend::Screen),
                    Some(other) => fail(&format!("layer {}: blend mode {other:?} — non-separable/remaining modes land in R4", other)),
                };
                let paint_alpha = (op * 255.0).round() as u32;
                for py in 0..h as i64 {
                    let sy = py - dy;
                    if sy < 0 || sy >= img.h as i64 { continue; }
                    for px in 0..w as i64 {
                        let sx = px - dx;
                        if sx < 0 || sx >= img.w as i64 { continue; }
                        let si = ((sy * img.w as i64 + sx) * 4) as usize;
                        let di = ((py * w as i64 + px) * 4) as usize;
                        // the mask plane lives in the LAYER raster frame
                        let mp = (sy * img.w as i64 + sx) as usize;
                        // multiplyAlpha runs in u8 (ties-even) inside the TS
                        // flatten; opacity modulates as the paint alpha
                        let a_masked: u32 = match &mask_luma {
                            None => img.px[si + 3] as u32,
                            Some(m) => ties_even_u8(img.px[si + 3] as f32 * m[mp] as f32 / 255.0) as u32,
                        };
                        match blend {
                            None => over_pm(
                                &mut acc[di..di + 4],
                                [img.px[si] as u32, img.px[si + 1] as u32, img.px[si + 2] as u32],
                                a_masked,
                                op as f32,
                            ),
                            Some(mode) => blend_over_pm(
                                &mut acc[di..di + 4],
                                [img.px[si] as u32, img.px[si + 1] as u32, img.px[si + 2] as u32],
                                a_masked,
                                op as f64,
                                mode,
                            ),
                        }
                    }
                }
            }
            "adjustment" => {
                let adj = layer.adjustment.as_ref().unwrap_or_else(|| fail(&format!("layer {}: adjustment layer without adjustment", layer.id)));
                let lut = build_lut(adj).unwrap_or_else(|| fail(&format!("layer {}: adjustment kind {:?} — not ported yet", layer.id, adj.get("type").and_then(|v| v.as_str()).unwrap_or("?"))));
                // applyAdjustmentLayer: snapshot the composite, apply the LUT
                // full-strength, then mix orig↔adjusted by
                // opacity × maskLuma (colour mix only, alpha untouched)
                let n = (w * h) as usize;
                let mut snap = vec![0u8; n * 4];
                for (d, s) in snap.chunks_exact_mut(4).zip(acc.chunks_exact(4)) {
                    d[0] = round255(s[0]); d[1] = round255(s[1]); d[2] = round255(s[2]); d[3] = round255(s[3]);
                }
                // getImageData reads the PREMULTIPLIED store: premul -> unpm
                // (two roundings on semi pixels — the straight acc skipped
                // them and drifted 1-2/255 under every later op)
                for d in snap.chunks_exact_mut(4) {
                    let a = d[3] as u32;
                    if a > 0 {
                        for c in 0..3 {
                            let pm = muldiv255round(d[c] as u32, a);
                            d[c] = ((pm * 255 + a / 2) / a) as u8;
                        }
                    } else { d[0] = 0; d[1] = 0; d[2] = 0; }
                }
                let orig = snap.clone();
                for px in snap.chunks_exact_mut(4) {
                    px[0] = lut[px[0] as usize];
                    px[1] = lut[px[1] as usize];
                    px[2] = lut[px[2] as usize];
                }
                let mask_luma = mask_luma_of(layer.mask.as_ref(), &dir, w, h, &layer.id);
                for p in 0..n {
                    let s = layer.opacity as f64
                        * mask_luma.as_ref().map(|m| m[p] as f64 / 255.0).unwrap_or(1.0);
                    if s >= 1.0 { continue; }
                    for c in 0..3 {
                        let o = orig[p * 4 + c] as f32;
                        let a = snap[p * 4 + c] as f32;
                        snap[p * 4 + c] = ties_even_u8_f64(o as f64 + (a as f64 - o as f64) * s as f64);
                    }
                }
                for (d, s) in acc.chunks_exact_mut(4).zip(snap.chunks_exact(4)) {
                    d[0] = s[0] as f32 / 255.0;
                    d[1] = s[1] as f32 / 255.0;
                    d[2] = s[2] as f32 / 255.0;
                    d[3] = s[3] as f32 / 255.0;
                }
            }
            other => fail(&format!("layer {}: kind {other:?} — not ported yet", layer.id)),
        }
    }

    // straight-alpha encode — the canvas PM store premultiplies on write
    // and the PNG encode un-premultiplies: the roundtrip darkens low-alpha
    // RGB (Skia's own loss), zero at alpha 0
    let mut out_px = vec![0u8; acc.len()];
    for (o, d) in out_px.chunks_exact_mut(4).zip(acc.chunks_exact(4)) {
        let a = round255(d[3]) as u32;
        o[3] = a as u8;
        if a == 0 {
            o[0] = 0; o[1] = 0; o[2] = 0;
        } else {
            for c in 0..3 {
                let pm = muldiv255round(round255(d[c]) as u32, a);
                o[c] = ((pm * 255 + a / 2) / a) as u8;
            }
        }
    }
    encode_png(&out, w, h, &out_px);
    println!("{{\"rendered\":\"{}\",\"width\":{w},\"height\":{h}}}", out.display());
}


/// Skia 'high' quality = Mitchell cubic (B=C=1/3) in PREMULTIPLIED space;
/// the result un-premultiplies to the straight raster the composite chain
/// consumes (the layer canvas store semantics).
fn resample_high(img: &Rgba, dw: u32, dh: u32) -> Rgba {
    // Skia's SkCubicResampler::Mitchell runs the whole filter in F32 — the
    // weights, the products and the accumulator; f64 drifts 1-3/255 on the
    // downscale path (f32 keeps the upscale bit-exact too)
    #[inline] fn mitchell(x: f32) -> f32 {
        let (b, c) = (1.0f32 / 3.0, 1.0f32 / 3.0);
        let x = x.abs();
        if x < 1.0 {
            ((12.0 - 9.0 * b - 6.0 * c) * x * x * x + (-18.0 + 12.0 * b + 6.0 * c) * x * x + (6.0 - 2.0 * b)) / 6.0
        } else if x < 2.0 {
            ((-b - 6.0 * c) * x * x * x + (6.0 * b + 30.0 * c) * x * x + (-12.0 * b - 48.0 * c) * x + (8.0 * b + 24.0 * c)) / 6.0
        } else { 0.0 }
    }
    let (sw, sh) = (img.w as usize, img.h as usize);
    let (dw, dh) = (dw as usize, dh as usize);
    let mut pm = vec![0.0f32; sw * sh * 4];
    for (d, s) in pm.chunks_exact_mut(4).zip(img.px.chunks_exact(4)) {
        let a = s[3] as f32 / 255.0;
        d[0] = s[0] as f32 * a; d[1] = s[1] as f32 * a; d[2] = s[2] as f32 * a; d[3] = s[3] as f32;
    }
    let mut out = vec![0u8; dw * dh * 4];
    let xr = sw as f32 / dw as f32;
    let yr = sh as f32 / dh as f32;
    for dy in 0..dh {
        let sy = (dy as f32 + 0.5) * yr - 0.5;
        let y0 = sy.floor() as i64 - 1;
        let fy = sy - sy.floor();
        let mut wy = [0.0f32; 4];
        for (k, w) in wy.iter_mut().enumerate() { *w = mitchell(fy - k as f32 + 1.0); }
        for dx in 0..dw {
            let sx = (dx as f32 + 0.5) * xr - 0.5;
            let x0 = sx.floor() as i64 - 1;
            let fx = sx - sx.floor();
            let mut wx = [0.0f32; 4];
            for (k, w) in wx.iter_mut().enumerate() { *w = mitchell(fx - k as f32 + 1.0); }
            let mut acc = [0.0f32; 4];
            for j in 0..4 {
                let yy = (y0 + j as i64).clamp(0, sh as i64 - 1) as usize;
                for i in 0..4 {
                    let xx = (x0 + i as i64).clamp(0, sw as i64 - 1) as usize;
                    let wgt = wy[j] * wx[i];
                    for c in 0..4 { acc[c] += pm[(yy * sw + xx) * 4 + c] * wgt; }
                }
            }
            let a = acc[3].clamp(0.0, 255.0);
            let o = (dy * dw + dx) * 4;
            for c in 0..3 {
                out[o + c] = if a > 0.0 { ties_even_u8(acc[c] * 255.0 / a) } else { 0 };
            }
            out[o + 3] = ties_even_u8(a);
        }
    }
    Rgba { w: dw as u32, h: dh as u32, px: out }
}

fn round255(v: f32) -> u8 {
    (v * 255.0 + 0.5).min(255.0) as u8
}

/// JS Uint8ClampedArray assignment: clamp 0..255, round ties to EVEN.
pub fn ties_even_u8(v: f32) -> u8 {
    if v <= 0.0 { return 0; }
    if v >= 255.0 { return 255; }
    v.round_ties_even() as u8
}

/// JS arithmetic is f64; the strength mix must be too — f32 perturbs exact
/// .5 ties (44-channel class of drift on the vignette).
pub fn ties_even_u8_f64(v: f64) -> u8 {
    if v <= 0.0 { return 0; }
    if v >= 255.0 { return 255; }
    v.round_ties_even() as u8
}

/// V8's Math.hypot (builtins/math.tq MathHypot), two-argument form:
/// normalize by the larger magnitude, Kahan-sum the squares, scale back.
/// Not sqrt(a²+b²) — the last bits differ, and the ported kernels feed the
/// result into tie-sensitive stores.
pub fn js_hypot(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        if a.is_infinite() || b.is_infinite() { return f64::INFINITY; }
        return f64::NAN;
    }
    let (aa, ab) = (a.abs(), b.abs());
    let max = aa.max(ab);
    if max == f64::INFINITY { return f64::INFINITY; }
    if max == 0.0 { return 0.0; }
    let mut sum = 0.0f64;
    let mut compensation = 0.0f64;
    for v in [aa, ab] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// A linked, canvas-size mask's luma plane (white = reveal). Unlinked
/// placements and non-1:1 masks need the transform path — refuse loudly.
fn mask_luma_of(mask: Option<&serde_json::Value>, dir: &Path, w: u32, h: u32, id: &str) -> Option<Vec<u8>> {
    let m = mask?;
    if m.get("enabled") != Some(&serde_json::Value::Bool(true)) {
        return None;
    }
    if m.get("maskLinked") == Some(&serde_json::Value::Bool(false)) || m.get("maskPlacement").is_some() {
        fail(&format!("layer {id}: unlinked mask placement — transform path"));
    }
    let mf = m.get("file").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("layer {id}: mask without file")));
    let bytes = fs::read(safe_join(dir, mf)).unwrap_or_else(|e| fail(&format!("{mf}: {e}")));
    let mut img = decode_png(&bytes, mf);
    // linked masks sample through the layer transform: a canvas-size mask
    // on a transformed layer resamples to the layer raster's own frame
    // (drawImage 'high' = the same Mitchell path the pixels take)
    if img.w != w || img.h != h {
        img = resample_high(&img, w, h);
    }
    Some(img.px.chunks_exact(4)
        .map(|p| ties_even_u8(0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32))
        .collect())
}

/// The loader's path jail: project-relative, no escapes.
fn safe_join(root: &Path, rel: &str) -> PathBuf {
    if rel.contains("..") || rel.starts_with('/') || rel.contains('\\') && rel.contains("..") {
        fail(&format!("path jail: {rel:?} escapes the project"));
    }
    let p = root.join(rel);
    if p.starts_with(root) { p } else { fail(&format!("path jail: {rel:?}")) }
}

pub fn encode_png(out: &Path, w: u32, h: u32, px: &[u8]) {
    let file = fs::File::create(out).unwrap_or_else(|e| fail(&format!("{}: {e}", out.display())));
    let mut enc = png::Encoder::new(file, w, h);
    enc.set_color(ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut writer = enc.write_header().unwrap_or_else(|e| fail(&format!("png header: {e}")));
    writer.write_image_data(px).unwrap_or_else(|e| fail(&format!("png write: {e}")));
}

// The measured Skia canvas boundary transforms (scripts/skia-tables.mjs).
// The TS engine's pixel ops read their layer file through
// loadImage -> drawImage -> getImageData and write it back through
// putImageData -> encodeSync — premul/unpremul roundtrips that cost low
// alpha its RGB (32640/65536 entries non-identity each). Embedding the
// measured tables makes the Rust op path bit-identical BY CONSTRUCTION —
// Skia's f32 pipeline defies closed-form fits (best fround model: 191
// residual mismatches). Regenerate on any @napi-rs/canvas bump.
pub static SKIA_READ: &[u8] = include_bytes!("../tables/skia-read.bin");
pub static SKIA_WRITE: &[u8] = include_bytes!("../tables/skia-write.bin");

/// One canvas boundary pass over straight RGBA (RGB only; alpha rides).
pub fn canvas_boundary(px: &mut [u8], table: &[u8]) {
    for p in px.chunks_exact_mut(4) {
        let a = p[3] as usize;
        if a >= 255 { continue; } // identity at full alpha
        p[0] = table[(a << 8) | p[0] as usize];
        p[1] = table[(a << 8) | p[1] as usize];
        p[2] = table[(a << 8) | p[2] as usize];
    }
}


