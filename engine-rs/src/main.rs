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
    #[serde(rename = "flipX", default)]
    flip_x: bool,
    #[serde(rename = "flipY", default)]
    flip_y: bool,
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

/// Layer pixels by content sniff (decoders don't care about file names —
/// the TS stages the copyable set verbatim and replaceImage may leave a
/// stale extension): JPEG goes through the ported libjpeg-turbo decoder
/// (gate: byte-exact vs Skia, .probe/jpeg-cmp.cjs), everything else PNG.
pub fn decode_image(bytes: &[u8], what: &str) -> Rgba {
    if bytes.len() > 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let j = jpeg::decode_jpeg(bytes).unwrap_or_else(|e| fail(&format!("{what}: {e}")));
        let mut px = vec![0u8; j.rgb.len() / 3 * 4];
        for (i, p) in j.rgb.chunks_exact(3).enumerate() {
            px[i * 4..i * 4 + 3].copy_from_slice(p);
            px[i * 4 + 3] = 255;
        }
        return Rgba { w: j.width as u32, h: j.height as u32, px };
    }
    decode_png(bytes, what)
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

mod aaa;
mod apply;
mod gif;
mod jpeg;
mod stroke;
mod ops2;
mod patchfill;
mod heal;
mod liquify;
mod ml;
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
    if cmd == "cut-subject" {
        let dir = PathBuf::from(args.get(2).unwrap_or_else(|| fail("missing project dir")));
        let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned());
        cut_subject(&dir, flag("--layer").as_deref(), flag("--model").as_deref());
        return;
    }
    if cmd == "__jpeg" {
        // campaign probe: decode <in.jpg> → <out.rgba> raw (R2 jpeg parity)
        let bytes = fs::read(args.get(2).unwrap_or_else(|| fail("__jpeg <in> <out.rgba>")))
            .unwrap_or_else(|e| fail(&format!("read: {e}")));
        let j = jpeg::decode_jpeg(&bytes).unwrap_or_else(|e| fail(&e));
        let mut rgba = vec![255u8; j.rgb.len() / 3 * 4];
        for (i, px) in j.rgb.chunks_exact(3).enumerate() {
            rgba[i * 4..i * 4 + 3].copy_from_slice(px);
        }
        fs::write(args.get(3).unwrap_or_else(|| fail("__jpeg <in> <out.rgba>")), &rgba)
            .unwrap_or_else(|e| fail(&format!("write: {e}")));
        println!("{}x{}", j.width, j.height);
        return;
    }
    if cmd == "__aaa" {
        // campaign probe: dump AAA coverage for a shape over a canvas rect.
        //   __aaa oval <w> <h> <cx> <cy> <rx> <ry> <out.cov>
        //   __aaa quad <w> <h> <x0> <y0> <x1> <y1> <x2> <y2> <x3> <y3> <out.cov>
        // output: "l t bw" then the coverage bytes
        let kind = args.get(2).unwrap_or_else(|| fail("__aaa oval|quad ...")).clone();
        let w: i32 = args.get(3).unwrap_or_else(|| fail("w")).parse().unwrap();
        let h: i32 = args.get(4).unwrap_or_else(|| fail("h")).parse().unwrap();
        let (buf, l, t, bw) = if kind == "oval" {
            let v: Vec<f32> = args[5..9].iter().map(|s| s.parse().unwrap()).collect();
            aaa::aaa_oval_coverage(v[0], v[1], v[2], v[3], w, h)
        } else {
            let v: Vec<f32> = args[5..13].iter().map(|s| s.parse().unwrap()).collect();
            aaa::aaa_polygon_coverage(&[(v[0], v[1]), (v[2], v[3]), (v[4], v[5]), (v[6], v[7])], w, h)
        };
        let out = args.last().unwrap();
        fs::write(out, format!("{l} {t} {bw}\n").as_bytes()).unwrap();
        let mut f = fs::OpenOptions::new().append(true).open(out).unwrap();
        use std::io::Write;
        f.write_all(&buf).unwrap();
        println!("{} bytes", buf.len());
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
    // shows the reverse). The accumulator IS the Skia premul store; every
    // step is a measured u8 stage (see the SKIA_P/U/... tables). Anything
    // outside the ported surface refuses LOUDLY — mis-rendering silently
    // would poison the parity gate.
    let mut acc = vec![0u8; (w as usize) * (h as usize) * 4];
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
                // rotation / flips: the general affine draw (the TS draws the
                // layer and its mask through the same CTM)
                if let Some(t) = &layer.transform {
                    if t.rotation != 0.0 || t.flip_x || t.flip_y {
                        let rel = layer.image_file.as_deref().unwrap_or_else(|| fail(&format!("layer {}: image layer without imageFile", layer.id)));
                        let bytes = fs::read(safe_join(&dir, rel)).unwrap_or_else(|e| fail(&format!("{rel}: {e}")));
                        let src = decode_image(&bytes, rel);
                        let Some((rx0, ry0, rw, rh, mut surf)) = affine_surface(&src, t, w, h) else { continue; };
                        if let Some(mk) = layer.mask.as_ref() {
                            if mk.get("enabled") == Some(&serde_json::Value::Bool(true)) {
                                if mk.get("maskLinked") == Some(&serde_json::Value::Bool(false)) || mk.get("maskPlacement").is_some() {
                                    fail(&format!("layer {}: unlinked mask placement — transform path", layer.id));
                                }
                                let mf = mk.get("file").and_then(|v| v.as_str()).unwrap_or_else(|| fail(&format!("layer {}: mask without file", layer.id)));
                                let mbytes = fs::read(safe_join(&dir, mf)).unwrap_or_else(|e| fail(&format!("{mf}: {e}")));
                                let msrc = decode_png(&mbytes, mf);
                                if let Some((mx0, my0, mw, mh, mstore)) = affine_surface(&msrc, t, w, h) {
                                    // the mask surface shares the rect (same transform, same clamp)
                                    for y in 0..rh {
                                        for x in 0..rw {
                                            let (gx, gy) = (rx0 + x as i64 - mx0, ry0 + y as i64 - my0);
                                            let l = if gx >= 0 && gy >= 0 && (gx as usize) < mw && (gy as usize) < mh {
                                                let mi = ((gy as usize) * mw + gx as usize) * 4;
                                                let ma = mstore[mi + 3];
                                                let (r, g2, b2) = (sk_u(ma, mstore[mi]) as f64, sk_u(ma, mstore[mi + 1]) as f64, sk_u(ma, mstore[mi + 2]) as f64);
                                                ties_even_u8_f64(0.2126 * r + 0.7152 * g2 + 0.0722 * b2)
                                            } else { 0 };
                                            let si = (y * rw + x) * 4;
                                            let a = surf[si + 3];
                                            if l == 255 || a == 0 { continue; }
                                            let c = [sk_u(a, surf[si]), sk_u(a, surf[si + 1]), sk_u(a, surf[si + 2])];
                                            let a2 = ties_even_u8_f64(a as f64 * (l as f64) / 255.0);
                                            surf[si] = sk_p(c[0], a2); surf[si + 1] = sk_p(c[1], a2); surf[si + 2] = sk_p(c[2], a2);
                                            surf[si + 3] = a2;
                                        }
                                    }
                                }
                            }
                        }
                        let op = layer.opacity;
                        let blend: Option<Blend> = match layer.blend_mode.as_deref() {
                            None | Some("normal") | Some("source-over") => None,
                            Some("screen") => Some(Blend::Screen),
                            Some(other) => fail(&format!("layer {}: blend mode {other:?} — non-separable/remaining modes land in R4", other)),
                        };
                        let k = paint_byte(op);
                        for y in 0..rh {
                            for x in 0..rw {
                                let si = (y * rw + x) * 4;
                                if surf[si + 3] == 0 { continue; }
                                let di = (((ry0 + y as i64) * w as i64 + rx0 + x as i64) * 4) as usize;
                                sk_composite(&mut acc[di..di + 4], [surf[si], surf[si + 1], surf[si + 2], surf[si + 3]], k, blend);
                            }
                        }
                        continue;
                    }
                }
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
                let img = decode_image(&bytes, rel);
                let mut img = img;
                if let Some(t) = &layer.transform {
                    let dw = t.width.unwrap_or(img.w as f64);
                    let dh = t.height.unwrap_or(img.h as f64);
                    if dw != img.w as f64 || dh != img.h as f64 {
                        img = resample_high(&img, dw.round() as u32, dh.round() as u32);
                    } else {
                        // identity size: the surface store is P(c,a) per channel
                        for p in img.px.chunks_exact_mut(4) {
                            let a = p[3];
                            p[0] = sk_p(p[0], a); p[1] = sk_p(p[1], a); p[2] = sk_p(p[2], a);
                        }
                    }
                } else {
                    for p in img.px.chunks_exact_mut(4) {
                        let a = p[3];
                        p[0] = sk_p(p[0], a); p[1] = sk_p(p[1], a); p[2] = sk_p(p[2], a);
                    }
                }
                let op = layer.opacity;
                if !(0.0..=1.0).contains(&op) {
                    fail(&format!("layer {}: opacity {op} out of range", layer.id));
                }
                let mask_luma = mask_luma_of(layer.mask.as_ref(), &dir, img.w, img.h, &layer.id);
                if let Some(m) = &mask_luma {
                    // multiplyAlpha: getImageData (U) → a×=luma/255 (ties-even)
                    // → putImageData (P) — straight-space, alpha only
                    for (s, l) in img.px.chunks_exact_mut(4).zip(m.iter()) {
                        let a = s[3];
                        if *l == 255 || a == 0 { continue; }
                        let c = [sk_u(a, s[0]), sk_u(a, s[1]), sk_u(a, s[2])];
                        let a2 = ties_even_u8_f64(a as f64 * (*l as f64) / 255.0);
                        s[0] = sk_p(c[0], a2); s[1] = sk_p(c[1], a2); s[2] = sk_p(c[2], a2);
                        s[3] = a2;
                    }
                }
                let img = &img;
                let blend: Option<Blend> = match layer.blend_mode.as_deref() {
                    None | Some("normal") | Some("source-over") => None,
                    Some("screen") => Some(Blend::Screen),
                    Some(other) => fail(&format!("layer {}: blend mode {other:?} — non-separable/remaining modes land in R4", other)),
                };
                let k = paint_byte(op);
                for py in 0..h as i64 {
                    let sy = py - dy;
                    if sy < 0 || sy >= img.h as i64 { continue; }
                    for px in 0..w as i64 {
                        let sx = px - dx;
                        if sx < 0 || sx >= img.w as i64 { continue; }
                        let si = ((sy * img.w as i64 + sx) * 4) as usize;
                        let di = ((py * w as i64 + px) * 4) as usize;
                        if img.px[si + 3] == 0 { continue; }
                        sk_composite(
                            &mut acc[di..di + 4],
                            [img.px[si], img.px[si + 1], img.px[si + 2], img.px[si + 3]],
                            k,
                            blend,
                        );
                    }
                }
            }
            "adjustment" => {
                let adj = layer.adjustment.as_ref().unwrap_or_else(|| fail(&format!("layer {}: adjustment layer without adjustment", layer.id)));
                let lut = build_lut(adj).unwrap_or_else(|| fail(&format!("layer {}: adjustment kind {:?} — not ported yet", layer.id, adj.get("type").and_then(|v| v.as_str()).unwrap_or("?"))));
                // applyAdjustmentLayer: snapshot = getImageData (U), LUT at
                // full strength, mix orig↔adjusted by opacity × maskLuma
                // (colour only), putImageData (P) — alpha untouched
                let n = (w * h) as usize;
                let mut snap = vec![0u8; n * 4];
                for (d, s) in snap.chunks_exact_mut(4).zip(acc.chunks_exact(4)) {
                    let a = s[3];
                    d[3] = a;
                    d[0] = sk_u(a, s[0]); d[1] = sk_u(a, s[1]); d[2] = sk_u(a, s[2]);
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
                        let o = orig[p * 4 + c] as f64;
                        let a2 = snap[p * 4 + c] as f64;
                        snap[p * 4 + c] = ties_even_u8_f64(o + (a2 - o) * s);
                    }
                }
                for (d, s) in acc.chunks_exact_mut(4).zip(snap.chunks_exact(4)) {
                    let a = s[3];
                    d[3] = a;
                    d[0] = sk_p(s[0], a); d[1] = sk_p(s[1], a); d[2] = sk_p(s[2], a);
                }
            }
            other => fail(&format!("layer {}: kind {other:?} — not ported yet", layer.id)),
        }
    }

    // the PNG encoder un-premultiplies the store: U_enc
    let mut out_px = vec![0u8; acc.len()];
    for (o, d) in out_px.chunks_exact_mut(4).zip(acc.chunks_exact(4)) {
        let a = d[3];
        o[3] = a;
        o[0] = sk_uenc(a, d[0]);
        o[1] = sk_uenc(a, d[1]);
        o[2] = sk_uenc(a, d[2]);
    }
    encode_png(&out, w, h, &out_px);
    println!("{{\"rendered\":\"{}\",\"width\":{w},\"height\":{h}}}", out.display());
}

/// R3 — ML subject matte over the SAME onnxruntime.dll the TS engine loads
/// (onnxruntime-node 1.30, found next to the exe / COMPO_ORT / the dev
/// node_modules), the ml-matte-core pre/post port, and the mask lands
/// through the same setMask op the TS CLI runs (atomic + validated).
fn cut_subject(dir: &Path, wanted: Option<&str>, requested: Option<&str>) {
    use ort::session::builder::GraphOptimizationLevel;
    let dylib = {
        if let Ok(env) = std::env::var("COMPO_ORT") {
            PathBuf::from(env)
        } else if let Ok(exe) = std::env::current_exe() {
            let p = exe.parent().unwrap().join("onnxruntime.dll");
            if p.exists() { p } else { PathBuf::from("node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll") }
        } else {
            PathBuf::from("node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll")
        }
    };
    let models_root = std::env::var("COMPO_MODELS").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("models"));
    let model_id = match requested {
        Some(id) => {
            if !["u2net", "u2netp", "birefnet_lite"].contains(&id) || !models_root.join(format!("{id}.onnx")).exists() {
                fail(&format!("no usable model \"{}\" at {}", id, models_root.display()));
            }
            id.to_string()
        }
        None => ["u2net", "u2netp"].iter()
            .find(|id| models_root.join(format!("{id}.onnx")).exists())
            .map(|s| s.to_string())
            .unwrap_or_else(|| fail(&format!("no bundled model at {} — expected models/u2net.onnx or models/u2netp.onnx", models_root.display()))),
    };
    // the layer: explicit id, else the LAST image layer (the TS walk)
    let mpath = dir.join("manifest.json");
    let raw = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let m: Manifest = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let layer = match wanted {
        Some(id) => m.layers.iter().find(|l| &l.id == id)
            .unwrap_or_else(|| fail(&format!("no layer \"{id}\""))),
        None => m.layers.iter().rev()
            .find(|l| l.kind == "image" && !l.is_group && l.image_file.is_some())
            .unwrap_or_else(|| fail("no pixel layer to matte")),
    };
    if layer.kind != "image" || layer.image_file.is_none() {
        fail(&format!("layer \"{}\" is not a pixel layer", layer.id));
    }
    let image_file = layer.image_file.clone().unwrap_or_default();
    let layer_id = layer.id.clone();

    let bytes = fs::read(safe_join(dir, &image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = decode_image(&bytes, &image_file);
    canvas_boundary(&mut img.px, crate::SKIA_READ); // the TS reads via getImageData
    let (w, h) = (img.w as usize, img.h as usize);
    if w < 8 || h < 8 { fail("image too small to matte"); }

    let spec = ml::spec_for(&model_id);
    let chw = ml::ml_preprocess(&img.px, w, h, &spec);
    let env = ort::init_from(&dylib)
        .unwrap_or_else(|e| fail(&format!("onnxruntime at {}: {e}", dylib.display())))
        .build()
        .unwrap_or_else(|e| fail(&format!("onnxruntime environment: {e}")));
    let builder = ort::session::Session::builder(&env)
        .unwrap_or_else(|e| fail(&format!("onnxruntime session builder: {e}")));
    // onnxruntime-node's default graph optimization is ORT_ENABLE_ALL — note
    // ort's Level3 is ORT_ENABLE_LAYOUT (the 1.21+ level), a DIFFERENT thing:
    // only ALL runs the CPU NCHWc layout transform that reorders the fp16
    // models' conv sums (the raw tensors diverge at 1e-7 without it)
    let mut builder = builder.with_optimization_level(GraphOptimizationLevel::All)
        .unwrap_or_else(|e| fail(&format!("onnxruntime options: {e}")));
    let mut session = builder.commit_from_file(models_root.join(format!("{model_id}.onnx")))
        .unwrap_or_else(|e| fail(&format!("onnxruntime session: {e}")));
    let input_name = session.inputs().first()
        .map(|i| i.name().to_string())
        .unwrap_or_else(|| fail("model has no inputs"));
    let output_name = session.outputs().first()
        .map(|o| o.name().to_string())
        .unwrap_or_else(|| fail("model has no outputs"));
    let tensor = ort::value::Tensor::from_array(([1usize, 3, spec.input, spec.input], chw))
        .unwrap_or_else(|e| fail(&format!("input tensor: {e}")));
    let outputs = session.run(ort::inputs![input_name => tensor])
        .unwrap_or_else(|e| fail(&format!("inference: {e}")));
    let raw = outputs[output_name.as_str()]
        .try_extract_tensor::<f32>()
        .unwrap_or_else(|e| fail(&format!("output tensor: {e}")))
        .1
        .to_vec();
    let refined = ml::ml_postprocess(&raw, &img.px, w, h, &spec);

    // white × matte, alpha 255 — the mask PNG (alpha-255 rides the T_write boundary unchanged)
    let mut px = vec![0u8; w * h * 4];
    for i in 0..w * h {
        px[i * 4] = refined[i];
        px[i * 4 + 1] = refined[i];
        px[i * 4 + 2] = refined[i];
        px[i * 4 + 3] = 255;
    }
    let tmp = std::env::temp_dir().join(format!("compo-rs-matte-{}.png", std::process::id()));
    encode_png(&tmp, w as u32, h as u32, &px);
    let ops_file = std::env::temp_dir().join(format!("compo-rs-matte-{}.json", std::process::id()));
    fs::write(&ops_file, serde_json::to_string(&serde_json::json!([
        { "op": "setMask", "id": layer_id, "source": tmp.to_string_lossy() }
    ])).unwrap_or_else(|e| fail(&format!("ops json: {e}")))).unwrap_or_else(|e| fail(&format!("ops write: {e}")));
    apply_command(dir, &ops_file);
    let _ = fs::remove_file(&tmp);
    let _ = fs::remove_file(&ops_file);
    // report the mask path the way the TS does: read it back from the manifest
    let raw2 = fs::read(&mpath).unwrap_or_else(|e| fail(&format!("{}: {e}", mpath.display())));
    let m2: Manifest = serde_json::from_slice(&raw2).unwrap_or_else(|e| fail(&format!("manifest: {e}")));
    let mask = m2.layers.iter().find(|l| l.id == layer_id)
        .and_then(|l| l.mask.as_ref())
        .and_then(|mk| mk.get("file"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    println!("{{\"layer\":\"{layer_id}\",\"mask\":\"{mask}\",\"model\":\"{model_id}\"}}");
}


/// Skia 'high' quality = Mitchell cubic (B=C=1/3) in PREMULTIPLIED space;
/// the result un-premultiplies to the straight raster the composite chain
/// consumes (the layer canvas store semantics).
/// Skia's bicubic sampler, for a scale-at-origin draw (drawImage(img, 0, 0,
/// dw, dh) — the layer flatten translates in integer pixels around it).
/// Every piece below was pinned by brute force against the real canvas
/// (scripts/.bicubic-brute.mjs, the banded 256→128 draw — knife-edge ties
/// that random content never produces):
///   coords   r = mad(x + 0.5, 1/(dw/sw), 0)     (SkMatrix::invert of RectToRect)
///   t        = fract(r + 0.5)
///   weights  CubicResamplerMatrix(B=C=1/3) rows, Horner with fma:
///              w = mad(t, mad(t, mad(t, D, C), B), A)
///   taps     floor(r + k·0.5), k ∈ {−3,−1,+1,+3}, clamped to the image
///   texels   the premul store (P) × 1/255 in f32
///   accum    dr = fma(wx·wy, texel, dr) over 16 taps, y outer, x inner
///   gamut    alpha→[0,1], colour→[0,alpha] (the negative lobes overshoot)
///   store    v·255 rounded to the nearest integer, ties to EVEN — the
///            cvtps2dq conversion, same as the getImageData store; the
///            "+0.5 then truncate" form is wrong at every exact .5 (4330
///            channels on the banded fixture, all ties, all one direction)
/// Output: the premul STORE of the resampled surface.
fn resample_high(img: &Rgba, dw: u32, dh: u32) -> Rgba {
    let (sw, sh) = (img.w as usize, img.h as usize);
    let (dw, dh) = (dw as usize, dh as usize);
    let (b, c) = (1.0f32 / 3.0, 1.0f32 / 3.0);
    let rows: [[f32; 4]; 4] = [
        [(1.0f32 / 6.0) * b, -(3.0f32 / 6.0) * b - c, (3.0f32 / 6.0) * b + 2.0 * c, -(1.0f32 / 6.0) * b - c],
        [1.0 - (2.0f32 / 6.0) * b, 0.0, -3.0 + (12.0f32 / 6.0) * b + c, 2.0 - (9.0f32 / 6.0) * b - c],
        [(1.0f32 / 6.0) * b, (3.0f32 / 6.0) * b + c, 3.0 - (15.0f32 / 6.0) * b - 2.0 * c, -2.0 + (9.0f32 / 6.0) * b + c],
        [0.0, 0.0, -c, (1.0f32 / 6.0) * b + c],
    ];
    let inv255 = 1.0f32 / 255.0;
    let tex: Vec<[f32; 4]> = img.px.chunks_exact(4).map(|p| {
        let a = p[3];
        [sk_p(p[0], a) as f32 * inv255, sk_p(p[1], a) as f32 * inv255, sk_p(p[2], a) as f32 * inv255, a as f32 * inv255]
    }).collect();
    let inv_x = 1.0f32 / (dw as f32 / sw as f32);
    let inv_y = 1.0f32 / (dh as f32 / sh as f32);
    #[inline] fn wts(t: f32, row: &[f32; 4]) -> f32 { t.mul_add(t.mul_add(t.mul_add(row[3], row[2]), row[1]), row[0]) }
    #[inline] fn fract(v: f32) -> f32 { v - v.floor() }
    let tap = |coord: f32, k: f32, n: usize| -> usize { ((coord + k * 0.5).floor().max(0.0) as usize).min(n - 1) };
    let mut out = vec![0u8; dw * dh * 4];
    for dy in 0..dh {
        let g = (dy as f32 + 0.5).mul_add(inv_y, 0.0);
        let fy = fract(g + 0.5);
        let wy = [wts(fy, &rows[0]), wts(fy, &rows[1]), wts(fy, &rows[2]), wts(fy, &rows[3])];
        let ys = [tap(g, -3.0, sh), tap(g, -1.0, sh), tap(g, 1.0, sh), tap(g, 3.0, sh)];
        for dx in 0..dw {
            let r = (dx as f32 + 0.5).mul_add(inv_x, 0.0);
            let fx = fract(r + 0.5);
            let wx = [wts(fx, &rows[0]), wts(fx, &rows[1]), wts(fx, &rows[2]), wts(fx, &rows[3])];
            let xs = [tap(r, -3.0, sw), tap(r, -1.0, sw), tap(r, 1.0, sw), tap(r, 3.0, sw)];
            let mut acc = [0.0f32; 4];
            for j in 0..4 {
                for i in 0..4 {
                    let w = wx[i] * wy[j];
                    let t = &tex[ys[j] * sw + xs[i]];
                    for ch in 0..4 { acc[ch] = w.mul_add(t[ch], acc[ch]); }
                }
            }
            let o = (dy * dw + dx) * 4;
            let a = acc[3].clamp(0.0, 1.0);
            for ch in 0..4 {
                let v = if ch < 3 { acc[ch].clamp(0.0, a) } else { a };
                out[o + ch] = store255_rne(v);
            }
        }
    }
    Rgba { w: dw as u32, h: dh as u32, px: out }
}

/// A layer (or its mask) drawn through a general affine — rotation and/or
/// flips: the canvas CTM composed in f32 the way the canvas composes it
/// (translate(-rect) · translate(centre) · rotate · scale(flips) ·
/// [drawImage: translate(-w/2,-h/2) · scale(w/sw, h/sh)]), inverted per
/// SkMatrix::invert, every device pixel centre mapped back through it and
/// bicubic-sampled; the image quad's partial edge pixels carry the exact
/// polygon coverage (Skia's analytic AA on straight edges), applied in f32
/// before the store like the pipeline's coverage stage. Returns the
/// surface rect (canvas coords) and its premul STORE.
fn affine_surface(src: &Rgba, t: &Transform, cw: u32, ch: u32) -> Option<(i64, i64, usize, usize, Vec<u8>)> {
    let (sw, sh) = (src.w as f64, src.h as f64);
    let w = t.width.unwrap_or(sw);
    let h = t.height.unwrap_or(sh);
    let (cx, cy) = (t.x + w / 2.0, t.y + h / 2.0);
    let rad = t.rotation * std::f64::consts::PI / 180.0;
    let (cs, sn) = (rad.cos(), rad.sin());
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (px, py) in [(t.x, t.y), (t.x + w, t.y), (t.x, t.y + h), (t.x + w, t.y + h)] {
        let (dx, dy) = (px - cx, py - cy);
        let rx = cx + dx * cs - dy * sn;
        let ry = cy + dx * sn + dy * cs;
        x0 = x0.min(rx); y0 = y0.min(ry); x1 = x1.max(rx); y1 = y1.max(ry);
    }
    let rx0 = x0.floor().max(0.0) as i64;
    let ry0 = y0.floor().max(0.0) as i64;
    let rx1 = (x1.ceil()).min(cw as f64) as i64;
    let ry1 = (y1.ceil()).min(ch as f64) as i64;
    if rx1 <= rx0 || ry1 <= ry0 { return None; }
    let (rw, rh) = ((rx1 - rx0) as usize, (ry1 - ry0) as usize);

    // the CTM: [a b c d e f] with x' = a·x + c·y + e, y' = b·x + d·y + f
    fn translate(m: &mut [f32; 6], tx: f32, ty: f32) { m[4] = m[0] * tx + m[2] * ty + m[4]; m[5] = m[1] * tx + m[3] * ty + m[5]; }
    fn rotate(m: &mut [f32; 6], cs: f32, sn: f32) {
        let (a, b, c, d) = (m[0], m[1], m[2], m[3]);
        m[0] = a * cs + c * sn; m[1] = b * cs + d * sn;
        m[2] = -a * sn + c * cs; m[3] = -b * sn + d * cs;
    }
    fn scale(m: &mut [f32; 6], sx: f32, sy: f32) { m[0] *= sx; m[1] *= sx; m[2] *= sy; m[3] *= sy; }
    // SkMatrix::setRotate snaps near-zero sin/cos to exact zero
    fn snap(v: f32) -> f32 { if v.abs() <= 1.0 / 4096.0 { 0.0 } else { v } }
    let mut m = [1.0f32, 0.0, 0.0, 1.0, 0.0, 0.0];
    translate(&mut m, -(rx0 as f32), -(ry0 as f32));
    translate(&mut m, cx as f32, cy as f32);
    if t.rotation != 0.0 {
        let r32 = rad as f32;
        rotate(&mut m, snap(r32.cos()), snap(r32.sin()));
    }
    scale(&mut m, if t.flip_x { -1.0 } else { 1.0 }, if t.flip_y { -1.0 } else { 1.0 });
    translate(&mut m, -(w as f32) / 2.0, -(h as f32) / 2.0);
    scale(&mut m, w as f32 / sw as f32, h as f32 / sh as f32);
    let det = m[0] * m[3] - m[1] * m[2];
    if det == 0.0 || !det.is_finite() { return None; }
    let idet = 1.0f32 / det;
    let inv = [m[3] * idet, -m[1] * idet, -m[2] * idet, m[0] * idet,
               (m[2] * m[5] - m[3] * m[4]) * idet, (m[1] * m[4] - m[0] * m[5]) * idet];
    // the image quad in surface space — f32 exactly as Skia's path transform
    // maps the source rect (the draw becomes a path fill through the CTM)
    let quad: Vec<(f32, f32)> = [(0.0f32, 0.0), (sw as f32, 0.0), (sw as f32, sh as f32), (0.0, sh as f32)]
        .iter()
        .map(|&(x, y)| (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]))
        .collect();
    // Skia's analytic AA on the quad (the ported SkScan_AAAPath convex walk);
    // the interior is exact, vertex strips carry the fixed-point coverage
    let (aaa_cov, aaa_l, aaa_t, aaa_bw) = aaa::aaa_polygon_coverage(&quad, rw as i32, rh as i32);
    let aaa_h = if aaa_bw > 0 { aaa_cov.len() / aaa_bw as usize } else { 0 };
    // the bicubic sampler (same stages as resample_high, per-pixel weights)
    let (swi, shi) = (src.w as usize, src.h as usize);
    let (b, c) = (1.0f32 / 3.0, 1.0f32 / 3.0);
    let rows: [[f32; 4]; 4] = [
        [(1.0f32 / 6.0) * b, -(3.0f32 / 6.0) * b - c, (3.0f32 / 6.0) * b + 2.0 * c, -(1.0f32 / 6.0) * b - c],
        [1.0 - (2.0f32 / 6.0) * b, 0.0, -3.0 + (12.0f32 / 6.0) * b + c, 2.0 - (9.0f32 / 6.0) * b - c],
        [(1.0f32 / 6.0) * b, (3.0f32 / 6.0) * b + c, 3.0 - (15.0f32 / 6.0) * b - 2.0 * c, -2.0 + (9.0f32 / 6.0) * b + c],
        [0.0, 0.0, -c, (1.0f32 / 6.0) * b + c],
    ];
    let inv255 = 1.0f32 / 255.0;
    let tex: Vec<[f32; 4]> = src.px.chunks_exact(4).map(|p| {
        let a = p[3];
        [sk_p(p[0], a) as f32 * inv255, sk_p(p[1], a) as f32 * inv255, sk_p(p[2], a) as f32 * inv255, a as f32 * inv255]
    }).collect();
    #[inline] fn wts(t: f32, row: &[f32; 4]) -> f32 { t.mul_add(t.mul_add(t.mul_add(row[3], row[2]), row[1]), row[0]) }
    #[inline] fn fract(v: f32) -> f32 { v - v.floor() }
    let tap = |coord: f32, k: f32, n: usize| -> usize { ((coord + k * 0.5).floor().max(0.0) as usize).min(n - 1) };
    let mut out = vec![0u8; rw * rh * 4];
    // flips without scale/rotation keep smoothing OFF in the TS (nearest
    // copy); any resampling turns 'high' on
    let nearest = t.rotation == 0.0 && w == sw && h == sh;
    for dy in 0..rh {
        for dx in 0..rw {
            let (gx, gy) = (dx as i32 - aaa_l, dy as i32 - aaa_t);
            if gx < 0 || gy < 0 || gx >= aaa_bw || (gy as usize) >= aaa_h { continue; }
            let cov_byte = aaa_cov[gy as usize * aaa_bw as usize + gx as usize];
            if cov_byte == 0 { continue; }
            let (xx, yy) = (dx as f32 + 0.5, dy as f32 + 0.5);
            let r = xx.mul_add(inv[0], yy.mul_add(inv[2], inv[4]));
            let g = yy.mul_add(inv[3], xx.mul_add(inv[1], inv[5]));
            let covf = cov_byte as f32 * inv255; // the pipeline's coverage stage: from_byte
            let o = (dy * rw + dx) * 4;
            let mut acc = [0.0f32; 4];
            if nearest {
                let tx = (r.floor().max(0.0) as usize).min(swi - 1);
                let ty = (g.floor().max(0.0) as usize).min(shi - 1);
                acc = tex[ty * swi + tx];
            } else {
                let (fx, fy) = (fract(r + 0.5), fract(g + 0.5));
                let wx = [wts(fx, &rows[0]), wts(fx, &rows[1]), wts(fx, &rows[2]), wts(fx, &rows[3])];
                let wy = [wts(fy, &rows[0]), wts(fy, &rows[1]), wts(fy, &rows[2]), wts(fy, &rows[3])];
                let xs = [tap(r, -3.0, swi), tap(r, -1.0, swi), tap(r, 1.0, swi), tap(r, 3.0, swi)];
                let ys = [tap(g, -3.0, shi), tap(g, -1.0, shi), tap(g, 1.0, shi), tap(g, 3.0, shi)];
                for j in 0..4 {
                    for i in 0..4 {
                        let wgt = wx[i] * wy[j];
                        let tx = &tex[ys[j] * swi + xs[i]];
                        for ch in 0..4 { acc[ch] = wgt.mul_add(tx[ch], acc[ch]); }
                    }
                }
            }
            let a = acc[3].clamp(0.0, 1.0);
            for ch in 0..4 {
                let v = if ch < 3 { acc[ch].clamp(0.0, a) } else { a };
                out[o + ch] = store255_rne(v * covf);
            }
        }
    }
    Some((rx0, ry0, rw, rh, out))
}

/// The raster pipeline's u8 store: v·255 in f32, then cvtps2dq —
/// nearest integer, ties to even.
#[inline]
fn store255_rne(v: f32) -> u8 {
    let x = v * 255.0;
    let fl = x.floor();
    let d = x - fl;
    let r = if d > 0.5 { fl + 1.0 } else if d < 0.5 { fl } else if fl % 2.0 == 0.0 { fl } else { fl + 1.0 };
    r.clamp(0.0, 255.0) as u8
}

#[allow(dead_code)]
fn resample_high_legacy(img: &Rgba, dw: u32, dh: u32) -> Rgba {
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
            let o = (dy * dw + dx) * 4;
            // the raster pipeline stores half-up on the f32 accumulator
            for c in 0..4 {
                out[o + c] = (acc[c] + 0.5).min(255.0) as u8;
            }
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
    let mut img = decode_image(&bytes, mf);
    // the mask canvas: drawImage (store = P, or the Mitchell store when a
    // canvas-size mask on a transformed layer resamples to the layer frame),
    // then getImageData (U) and the f64 luma, ties-even into the plane
    if img.w != w || img.h != h {
        img = resample_high(&img, w, h);
    } else {
        for p in img.px.chunks_exact_mut(4) {
            let a = p[3];
            p[0] = sk_p(p[0], a); p[1] = sk_p(p[1], a); p[2] = sk_p(p[2], a);
        }
    }
    Some(img.px.chunks_exact(4)
        .map(|p| {
            let a = p[3];
            let (r, g, b) = (sk_u(a, p[0]) as f64, sk_u(a, p[1]) as f64, sk_u(a, p[2]) as f64);
            ties_even_u8_f64(0.2126 * r + 0.7152 * g + 0.0722 * b)
        })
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

// The compose path's stage functions, measured through canvas.data() (the
// raw premultiplied store) — scripts/skia-compose-tables.mjs. The Rust
// accumulator IS the Skia store (premul u8); every canvas operation
// compose.ts performs maps to one of these:
//   P(c,a)      drawImage / putImageData premultiply (identical, measured)
//   U(a,pm)     getImageData un-premultiply
//   U_enc(a,pm) the PNG encoder's un-premultiply
//   M(k,pm)     globalAlpha modulation of a colour channel (k = paint byte)
//   M_a(k,a)    the same for alpha
//   D(x,y)      div255(x·y) — the srcover dst term and the screen cross term
// source-over: c' = M(k,s_c) + D(255−M_a(k,s_a), d_c); a' likewise
// screen:      c' = s'_c + d_c − D(s'_c, d_c)           (verified 0/4096)
static SKIA_P: &[u8] = include_bytes!("../tables/skia-pdraw.bin");
static SKIA_U: &[u8] = include_bytes!("../tables/skia-u.bin");
static SKIA_UENC: &[u8] = include_bytes!("../tables/skia-uenc.bin");
static SKIA_MOD: &[u8] = include_bytes!("../tables/skia-mod.bin");
static SKIA_MODA: &[u8] = include_bytes!("../tables/skia-moda.bin");
static SKIA_DIV: &[u8] = include_bytes!("../tables/skia-div.bin");
#[inline] fn sk_p(c: u8, a: u8) -> u8 { SKIA_P[((a as usize) << 8) | c as usize] }
#[inline] fn sk_u(a: u8, pm: u8) -> u8 { if a == 0 { 0 } else { SKIA_U[((a as usize) << 8) | (pm.min(a)) as usize] } }
#[inline] fn sk_uenc(a: u8, pm: u8) -> u8 { if a == 0 { 0 } else { SKIA_UENC[((a as usize) << 8) | (pm.min(a)) as usize] } }
#[inline] fn sk_m(k: u8, pm: u8) -> u8 { SKIA_MOD[((k as usize) << 8) | pm as usize] }
#[inline] fn sk_ma(k: u8, a: u8) -> u8 { SKIA_MODA[((k as usize) << 8) | a as usize] }
#[inline] fn sk_d(x: u8, y: u8) -> u8 { SKIA_DIV[((x as usize) << 8) | y as usize] }

/// the paint alpha byte: Skia converts the f64 globalAlpha at F32 precision
/// (0.9f32·255 = 229.4999 → 229 where f64 gives 230)
#[inline] fn paint_byte(opacity: f64) -> u8 { ((opacity as f32) * 255.0).round() as u8 }

// the same stages for the op surface (apply.rs synthesizes canvases too)
pub fn sk_p_pub(c: u8, a: u8) -> u8 { sk_p(c, a) }
pub fn sk_d_pub(x: u8, y: u8) -> u8 { sk_d(x, y) }
pub fn sk_uenc_pub(a: u8, pm: u8) -> u8 { sk_uenc(a, pm) }
/// source-over of a premul src at paint alpha 1 (normal blend)
pub fn sk_composite_pub(acc: &mut [u8], s: [u8; 4]) { sk_composite(acc, s, 255, None) }

/// One layer surface pixel (premul store) composited into the accumulator.
#[inline]
fn sk_composite(acc: &mut [u8], s: [u8; 4], k: u8, blend: Option<Blend>) {
    let sa = sk_ma(k, s[3]);
    let sc = [sk_m(k, s[0]), sk_m(k, s[1]), sk_m(k, s[2])];
    match blend {
        None => {
            let inv = 255 - sa;
            for c in 0..3 { acc[c] = sc[c].wrapping_add(sk_d(inv, acc[c])); }
            acc[3] = sa.wrapping_add(sk_d(inv, acc[3]));
        }
        Some(Blend::Screen) => {
            for c in 0..3 { acc[c] = (sc[c] as u16 + acc[c] as u16 - sk_d(sc[c], acc[c]) as u16) as u8; }
            acc[3] = (sa as u16 + acc[3] as u16 - sk_d(sa, acc[3]) as u16) as u8;
        }
    }
}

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



