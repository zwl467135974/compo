// R2.5 — the remaining op families: the pen-path fill kernel, the gradient
// ramp, and the paintGradient / cleanMatte / setLayerAnimation /
// setMaskSource / addPath / updatePath / deletePath / pathToMask arms.
// Ported formula-for-formula from src/paint/pathfill.ts, src/paint/ramp.ts
// and src/ops.ts.

use crate::{fail, js_hypot, muldiv255round, ties_even_u8, ties_even_u8_f64, Rgba};
use std::fs;
use std::path::Path;

// ---- the pen-path fill kernel (pathfill.ts, verbatim) ----------------------

pub(crate) type Pt = (f64, f64);

fn flatten_cubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, tol: f64, out: &mut Vec<Pt>, depth: u32) {
    // pathfill.ts: `Math.hypot(...) || 1` — only a ZERO chord becomes 1
    let chord = { let c = js_hypot(p3.0 - p0.0, p3.1 - p0.1); if c == 0.0 { 1.0 } else { c } };
    let d1 = ((p1.0 - p0.0) * (p3.1 - p0.1) - (p1.1 - p0.1) * (p3.0 - p0.0)).abs() / chord;
    let d2 = ((p2.0 - p0.0) * (p3.1 - p0.1) - (p2.1 - p0.1) * (p3.0 - p0.0)).abs() / chord;
    if depth >= 16 || (d1 <= tol && d2 <= tol) {
        out.push(p3);
        return;
    }
    let mid = |a: Pt, b: Pt| ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
    let m01 = mid(p0, p1);
    let m12 = mid(p1, p2);
    let m23 = mid(p2, p3);
    let m012 = mid(m01, m12);
    let m123 = mid(m12, m23);
    let m = mid(m012, m123);
    flatten_cubic(p0, m01, m012, m, tol, out, depth + 1);
    flatten_cubic(m, m123, m23, p3, tol, out, depth + 1);
}

/// anchors: [{x, y, h1?: {x,y}, h2?: {x,y}}] — handles make cubics
pub(crate) fn flatten_path_anchors(anchors: &[serde_json::Value]) -> Vec<Pt> {
    let get = |a: &serde_json::Value, k: &str| -> Option<Pt> {
        a.get(k).and_then(|h| Some((h.get("x")?.as_f64()?, h.get("y")?.as_f64()?)))
    };
    let pt = |a: &serde_json::Value| -> Pt {
        (a.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0), a.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0))
    };
    if anchors.len() < 2 {
        return anchors.iter().map(|a| pt(a)).collect();
    }
    let mut out = vec![pt(&anchors[0])];
    let n = anchors.len();
    for i in 1..=n {
        let a = &anchors[i - 1];
        let b = &anchors[i % n];
        let c1 = get(a, "h2").unwrap_or_else(|| pt(a));
        let c2 = get(b, "h1").unwrap_or_else(|| pt(b));
        let a0 = pt(a);
        let b0 = pt(b);
        if c1 == a0 && c2 == b0 {
            out.push(b0);
        } else {
            flatten_cubic(a0, c1, c2, b0, 0.25, &mut out, 0);
        }
    }
    out
}

fn fill_poly(poly: &[Pt], w: usize, h: usize, cov: &mut [f32]) {
    if poly.len() < 3 { return; }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in poly {
        min_x = min_x.min(p.0); max_x = max_x.max(p.0);
        min_y = min_y.min(p.1); max_y = max_y.max(p.1);
    }
    // TS: minX = max(0, floor); maxX = min(W-1, ceil) — INCLUSIVE bounds
    let min_x = (min_x.floor().max(0.0)) as usize;
    let max_x = ((max_x.ceil() as usize).min(w.saturating_sub(1))) as usize;
    let min_y = (min_y.floor().max(0.0)) as usize;
    let max_y = ((max_y.ceil() as usize).min(h.saturating_sub(1))) as usize;
    let mut xs: Vec<f64> = Vec::new();
    for y in min_y..=max_y {
        let sy = y as f64 + 0.5;
        xs.clear();
        for i in 0..poly.len() {
            let a = poly[i];
            let b = poly[(i + 1) % poly.len()];
            let lo = a.1.min(b.1);
            let hi = a.1.max(b.1);
            if sy < lo || sy >= hi { continue; }
            let t = (sy - a.1) / (b.1 - a.1);
            xs.push(a.0 + t * (b.0 - a.0));
        }
        xs.sort_by(|p, q| p.total_cmp(q));
        let mut k = 0;
        while k + 1 < xs.len() {
            let from = (xs[k] - 0.5).ceil().max(min_x as f64) as i64;
            let to = (xs[k + 1] - 0.5).floor().min(max_x as f64) as i64;
            let mut x = from;
            while x <= to {
                if x >= 0 { cov[y * w + x as usize] = 1.0; }
                x += 1;
            }
            k += 2;
        }
    }
}

/// Even-odd scanline coverage composed by per-subpath op (first = combine).
pub fn rasterize_subpaths_coverage(subs: &[serde_json::Value], w: usize, h: usize) -> Option<Vec<f32>> {
    if w < 1 || h < 1 || subs.is_empty() { return None; }
    let mut acc = vec![0.0f32; w * h];
    let mut cov = vec![0.0f32; w * h];
    let mut drew = false;
    for (s, sub) in subs.iter().enumerate() {
        let points = sub.get("points").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        if points.len() < 3 { continue; }
        cov.fill(0.0);
        fill_poly(&flatten_path_anchors(&points), w, h, &mut cov);
        if !cov.iter().any(|c| *c > 0.0) { continue; }
        drew = true;
        let op_str = if s == 0 { "combine" } else { sub.get("op").and_then(|v| v.as_str()).unwrap_or("combine") };
        for i in 0..acc.len() {
            acc[i] = match op_str {
                "subtract" => acc[i] * (1.0 - cov[i]),
                "intersect" => acc[i] * cov[i],
                "exclude" => acc[i] * (1.0 - cov[i]) + cov[i] * (1.0 - acc[i]),
                _ => acc[i].max(cov[i]),
            };
        }
    }
    if drew { Some(acc) } else { None }
}

// ---- the gradient ramp (ramp.ts, verbatim) ---------------------------------

pub fn eval_ramp(stops: &[(f64, [f64; 3], f64)], t: f64) -> [u8; 4] {
    if stops.is_empty() { return [0, 0, 0, 255]; }
    let tt = t.clamp(0.0, 1.0);
    let round = |v: f64| -> u8 { (v + 0.5).floor().clamp(0.0, 255.0) as u8 };
    if tt <= stops[0].0 {
        let s = stops[0];
        return [round(s.1[0]), round(s.1[1]), round(s.1[2]), round((s.2) * 255.0)];
    }
    for i in 1..stops.len() {
        if tt <= stops[i].0 {
            let a = stops[i - 1];
            let b = stops[i];
            let span = if b.0 - a.0 == 0.0 { 1.0 } else { b.0 - a.0 };
            let k = (tt - a.0) / span;
            return [
                round(a.1[0] + (b.1[0] - a.1[0]) * k),
                round(a.1[1] + (b.1[1] - a.1[1]) * k),
                round(a.1[2] + (b.1[2] - a.1[2]) * k),
                round((a.2 + (b.2 - a.2) * k) * 255.0),
            ];
        }
    }
    let s = stops[stops.len() - 1];
    [round(s.1[0]), round(s.1[1]), round(s.1[2]), round(s.2 * 255.0)]
}

// ---- op arms ---------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub fn op_paint_gradient(m: &serde_json::Value, root: &Path, op: &serde_json::Value,
                         layer: &serde_json::Value, image_file: &str) {
    if layer.get("locked").and_then(|v| v.as_bool()).unwrap_or(false) {
        fail("paintGradient: layer is locked");
    }
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = crate::decode_png(&bytes, image_file);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
    let (nw, nh) = (img.w as usize, img.h as usize);
    let t = layer.get("transform");
    let gt = |k: &str| t.and_then(|tt| tt.get(k)).and_then(|v| v.as_f64());
    let sx = gt("width").unwrap_or(nw as f64) / nw as f64;
    let sy = gt("height").unwrap_or(nh as f64) / nh as f64;
    if (sx - sy).abs() > 1e-6 { fail("paintGradient: anisotropic transform — not paint-targetable"); }
    if gt("rotation").map(|v| v != 0.0).unwrap_or(false) { fail("paintGradient: rotated layers are not paint-targetable"); }
    let to_local = |p: &serde_json::Value| -> (f64, f64) {
        let px = p.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let py = p.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let mut lx = (px - gt("x").unwrap_or(0.0)) / sx;
        let mut ly = (py - gt("y").unwrap_or(0.0)) / sy;
        if t.and_then(|tt| tt.get("flipX")).and_then(|v| v.as_bool()).unwrap_or(false) { lx = nw as f64 - lx; }
        if t.and_then(|tt| tt.get("flipY")).and_then(|v| v.as_bool()).unwrap_or(false) { ly = nh as f64 - ly; }
        (lx, ly)
    };
    let a = to_local(op.get("from").unwrap_or(&serde_json::Value::Null));
    let b = to_local(op.get("to").unwrap_or(&serde_json::Value::Null));
    let dx = b.0 - a.0;
    let dy = b.1 - a.1;
    let len2 = if dx * dx + dy * dy == 0.0 { 1.0 } else { dx * dx + dy * dy };
    let rlen = len2.sqrt();
    let radial = op.get("type").and_then(|v| v.as_str()) == Some("radial");
    let rev = op.get("reverse").and_then(|v| v.as_bool()).unwrap_or(false);
    let c0 = op.get("colors").and_then(|v| v.get(0)).map(|c| [
        c.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0),
        c.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0),
        c.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0)]).unwrap_or([0.0, 0.0, 0.0]);
    let c1 = op.get("colors").and_then(|v| v.get(1)).map(|c| [
        c.get(0).and_then(|v| v.as_f64()).unwrap_or(255.0),
        c.get(1).and_then(|v| v.as_f64()).unwrap_or(255.0),
        c.get(2).and_then(|v| v.as_f64()).unwrap_or(255.0)]).unwrap_or([255.0, 255.0, 255.0]);
    let stops: Option<Vec<(f64, [f64; 3], f64)>> = op.get("stops").and_then(|v| v.as_array()).filter(|s| !s.is_empty()).map(|arr| {
        let mut v: Vec<(f64, [f64; 3], f64)> = arr.iter().map(|st| {
            let pos = st.get("pos").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if !(0.0..=1.0).contains(&pos) { fail("paintGradient stops: pos must be in 0..1"); }
            let col = st.get("color").and_then(|c| c.as_array()).map(|ca| [
                ca.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0),
                ca.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0),
                ca.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0)]).unwrap_or([0.0, 0.0, 0.0]);
            let alpha = st.get("alpha").and_then(|v| v.as_f64()).unwrap_or(1.0);
            (pos, col, alpha)
        }).collect();
        v.sort_by(|x, y| x.0.total_cmp(&y.0));
        v
    });
    for y in 0..nh {
        for x in 0..nw {
            let i = (y * nw + x) * 4;
            let tt = if radial {
                (js_hypot(x as f64 + 0.5 - a.0, y as f64 + 0.5 - a.1) / rlen).clamp(0.0, 1.0)
            } else {
                (((x as f64 + 0.5 - a.0) * dx + (y as f64 + 0.5 - a.1) * dy) / len2).clamp(0.0, 1.0)
            };
            let tt = if rev { 1.0 - tt } else { tt };
            match &stops {
                Some(st) => {
                    let [rr, gg, bb, aa] = eval_ramp(st, tt);
                    img.px[i] = rr; img.px[i + 1] = gg; img.px[i + 2] = bb; img.px[i + 3] = aa;
                }
                None => {
                    // JS Math.round = half-away-from-zero; values here >= 0
                    img.px[i] = (c0[0] + (c1[0] - c0[0]) * tt + 0.5).floor().clamp(0.0, 255.0) as u8;
                    img.px[i + 1] = (c0[1] + (c1[1] - c0[1]) * tt + 0.5).floor().clamp(0.0, 255.0) as u8;
                    img.px[i + 2] = (c0[2] + (c1[2] - c0[2]) * tt + 0.5).floor().clamp(0.0, 255.0) as u8;
                    if img.px[i + 3] == 0 { img.px[i + 3] = 255; }
                }
            }
        }
    }
    crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE); // TS: putImageData + encode
    crate::hygiene::encode_png_kept(root, &root.join(image_file), nw as u32, nh as u32, &img.px);
}

pub fn op_clean_matte(root: &Path, op: &serde_json::Value, image_file: &str) {
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = crate::decode_png(&bytes, image_file);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
    let (w, h) = (img.w as usize, img.h as usize);
    let min_sat = op.get("minSaturation").and_then(|v| v.as_f64()).unwrap_or(0.25);
    let max_lum = op.get("maxLuminance").and_then(|v| v.as_f64()).unwrap_or(0.45);
    let radius = (op.get("radius").and_then(|v| v.as_f64()).unwrap_or(3.0).max(1.0)) as i64;
    let d = &mut img.px;
    let sat_at = |dv: &[u8], i: usize| -> f64 {
        let mx = dv[i].max(dv[i + 1]).max(dv[i + 2]) as f64;
        let mn = dv[i].min(dv[i + 1]).min(dv[i + 2]) as f64;
        if mx > 0.0 { (mx - mn) / mx } else { 0.0 }
    };
    for i in (0..d.len()).step_by(4) {
        let lum = (d[i] as f64 * 0.299 + d[i + 1] as f64 * 0.587 + d[i + 2] as f64 * 0.114) / 255.0;
        if d[i + 3] > 8 && d[i + 3] <= 200 && sat_at(d, i) < min_sat && lum < max_lum {
            d[i + 3] = 0;
        }
    }
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 4;
            if d[i + 3] > 8 && d[i + 3] <= 200 {
                let mut found: Option<usize> = None;
                'search: for r in 1..=radius {
                    for dy in -r..=r {
                        for dx in -r..=r {
                            let nx = x as i64 + dx;
                            let ny = y as i64 + dy;
                            if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 { continue; }
                            let j = ((ny as usize) * w + nx as usize) * 4;
                            if d[j + 3] > 200 { found = Some(j); break 'search; }
                        }
                    }
                }
                if let Some(j) = found {
                    d[i] = d[j]; d[i + 1] = d[j + 1]; d[i + 2] = d[j + 2];
                }
            }
        }
    }
    crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE); // TS: putImageData + encode
    crate::hygiene::encode_png_kept(root, &root.join(image_file), w as u32, h as u32, &img.px);
}

/// frequencySeparate — PS Frequency Separation, formula-for-formula with
/// src/ops.ts: low = boxBlur3(orig, radius); high = (orig − low)/2 + 128 per
/// channel (ties-even, like Uint8ClampedArray) with the ORIGINAL alpha on
/// both layers. Linear Light (d + 2s − 1) reconstructs orig to ±1/255.
pub fn op_frequency_separate(root: &Path, layer_id: &str, image_file: &str, radius: f64) -> (String, String) {
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = crate::decode_png(&bytes, image_file);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
    let (w, h) = (img.w as usize, img.h as usize);
    let orig = img.px.clone();
    let mut low = orig.clone();
    crate::adjustments::box_blur3(&mut low, w, h, radius);
    let mut high = orig.clone();
    for i in (0..orig.len()).step_by(4) {
        for c in 0..3 {
            high[i + c] = ties_even_u8_f64((orig[i + c] as f64 - low[i + c] as f64) / 2.0 + 128.0);
        }
        // high[i + 3] = orig alpha (already cloned)
    }
    let low_rel = format!("images/{layer_id}-low.png");
    let high_rel = format!("images/{layer_id}-high.png");
    {
        let mut lo = low;
        crate::canvas_boundary(&mut lo, crate::SKIA_WRITE);
        crate::hygiene::encode_png_kept(root, &root.join(&low_rel), w as u32, h as u32, &lo);
    }
    crate::canvas_boundary(&mut high, crate::SKIA_WRITE);
    crate::hygiene::encode_png_kept(root, &root.join(&high_rel), w as u32, h as u32, &high);
    (low_rel, high_rel)
}

// ---- channels.ts, verbatim — the Calculations/Apply-Image machinery ----

fn channel_plane(px: &[u8], w: usize, h: usize, channel: &str) -> Vec<u8> {
    let n = w * h;
    let mut out = vec![0u8; n];
    for p in 0..n {
        let i = p * 4;
        out[p] = match channel {
            "red" => px[i],
            "green" => px[i + 1],
            "blue" => px[i + 2],
            "alpha" => px[i + 3],
            _ => (0.2126 * px[i] as f64 + 0.7152 * px[i + 1] as f64 + 0.0722 * px[i + 2] as f64).round() as u8,
        };
    }
    out
}

fn gray_blend(mode: &str, d: f64, s: f64) -> f64 {
    let dd = d / 255.0;
    let ss = s / 255.0;
    let out = match mode {
        "normal" => ss,
        "multiply" => dd * ss,
        "screen" => dd + ss - dd * ss,
        "add" => dd + ss,
        "subtract" => dd - ss,
        "darker" => dd.min(ss),
        "lighter" => dd.max(ss),
        "difference" => (dd - ss).abs(),
        "overlay" => if dd <= 0.5 { 2.0 * dd * ss } else { 1.0 - 2.0 * (1.0 - dd) * (1.0 - ss) },
        "hard-light" => if ss <= 0.5 { 2.0 * dd * ss } else { 1.0 - 2.0 * (1.0 - dd) * (1.0 - ss) },
        "soft-light" => if dd <= 0.5 {
            dd - (1.0 - 2.0 * ss) * dd * (1.0 - dd)
        } else {
            dd + (2.0 * ss - 1.0) * ((if dd <= 0.25 { ((16.0 * dd - 12.0) * dd + 4.0) * dd } else { dd.sqrt() }) - dd)
        },
        _ => fail(&format!("gray blend: unknown mode {mode}")),
    };
    out * 255.0
}

fn decode_layer_plane(root: &Path, file: &str, w: usize, h: usize, channel: &str) -> Vec<u8> {
    let bytes = fs::read(root.join(file)).unwrap_or_else(|e| fail(&format!("{file}: {e}")));
    let img = crate::decode_png(&bytes, file);
    if img.w as usize != w || img.h as usize != h {
        fail(&format!("source size {}×{} must match the target's {}×{}", img.w, img.h, w, h));
    }
    channel_plane(&img.px, w, h, channel)
}

/// Apply Image / Calculations (v1) — the shared mask bake: source channel
/// planes blend into the layer's mask through the grayscale mode
/// (src/ops.ts verbatim). `source_files` = (channel, file, invert) per
/// source, resolved by the apply.rs arm from the manifest.
pub fn op_apply_image_or_calculations(
    root: &Path, id: &str, image_file: &str,
    source_files: &[(String, String, bool)],
    blend_mode: &str, opacity: f64,
    existing_mask: Option<&str>,
) {
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let img = crate::decode_png(&bytes, image_file);
    let (w, h) = (img.w as usize, img.h as usize);
    let mut planes: Vec<Vec<u8>> = Vec::new();
    for (channel, file, _inv) in source_files {
        planes.push(decode_layer_plane(root, file, w, h, channel));
    }
    let mut out = vec![0u8; w * h];
    if let Some(mf) = existing_mask {
        let mbytes = fs::read(root.join(mf)).unwrap_or_else(|e| fail(&format!("{mf}: {e}")));
        let mimg = crate::decode_png(&mbytes, mf);
        if mimg.w as usize != w || mimg.h as usize != h { fail("the existing mask size must match the layer"); }
        for q in 0..w * h { out[q] = mimg.px[q * 4]; }
    }
    let has_dst = existing_mask.is_some();
    for (k, plane) in planes.iter().enumerate() {
        let inv = source_files.get(k).map(|t| t.2).unwrap_or(false);
        let dst_ready = has_dst || k > 0;
        for q in 0..w * h {
            let src_v = if inv { 255.0 - plane[q] as f64 } else { plane[q] as f64 };
            if !dst_ready {
                out[q] = src_v.round() as u8;
                continue;
            }
            let dst_v = out[q] as f64;
            let blended = gray_blend(blend_mode, dst_v, src_v);
            out[q] = (dst_v + (blended - dst_v) * opacity).round() as u8;
        }
    }
    let mut mid = vec![0u8; w * h * 4];
    for (q, v) in out.iter().enumerate() {
        mid[q * 4] = *v;
        mid[q * 4 + 1] = *v;
        mid[q * 4 + 2] = *v;
        mid[q * 4 + 3] = 255;
    }
    let rel = format!("images/{id}.mask.png");
    crate::hygiene::encode_png_kept(root, &root.join(&rel), w as u32, h as u32, &mid);
}

pub fn color_range_mask(
    abs: &Path, root: &Path, image_file: &str,
    color: Option<[f64; 3]>, sample_at: Option<(i64, i64)>,
    fuzziness: f64, invert: bool,
) {
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = crate::decode_png(&bytes, image_file);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ);
    let (w, h) = (img.w as usize, img.h as usize);
    let px = &img.px;
    let sample: [f64; 3] = match (color, sample_at) {
        (Some(c), _) => c,
        (None, Some((sx, sy))) => {
            if sx < 0 || sy < 0 || sx >= w as i64 || sy >= h as i64 {
                fail(&format!("setMask colorRange: sampleAt ({sx}, {sy}) is outside the {w}×{h} layer"));
            }
            let si = ((sy as usize) * w + sx as usize) * 4;
            [px[si] as f64, px[si + 1] as f64, px[si + 2] as f64]
        }
        _ => fail("setMask colorRange: give exactly one of color / sampleAt"),
    };
    let band = (fuzziness * 2.55 * 1.5).max(1.0);
    let mut mid = vec![0u8; w * h * 4];
    for (q, chunk) in mid.chunks_exact_mut(4).enumerate() {
        let i = q * 4;
        let dr = px[i] as f64 - sample[0];
        let dg = px[i + 1] as f64 - sample[1];
        let db = px[i + 2] as f64 - sample[2];
        let d = ((dr * dr + dg * dg + db * db) / 3.0).sqrt();
        let raw = if d <= band { 255.0 } else if d < band * 2.0 { 255.0 * (1.0 - (d - band) / band) } else { 0.0 };
        let v = if invert { 255.0 - raw } else { raw };
        chunk[0] = v.round() as u8;
        chunk[1] = v.round() as u8;
        chunk[2] = v.round() as u8;
        chunk[3] = 255;
    }
    img.px = mid;
    crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE);
    crate::hygiene::encode_png_kept(root, abs, w as u32, h as u32, &img.px);
}

/// luminosityMask — the ⌘⌥2 semantic, formula-for-formula with
/// src/paint/luminosity.ts: the layer's own luma is the reveal strength,
/// black/white bound the band, feather softens both edges.
pub fn op_luminosity_mask(root: &Path, image_file: &str, op: &serde_json::Value) {
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = crate::decode_png(&bytes, image_file);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ);
    let (w, h) = (img.w as usize, img.h as usize);
    let lum = op.get("luminosity").cloned().unwrap_or(serde_json::Value::Null);
    let get = |k: &str, d: f64| lum.get(k).and_then(|v| v.as_f64()).unwrap_or(d);
    let black = get("black", 0.0).clamp(0.0, 255.0);
    let white = get("white", 255.0).clamp(0.0, 255.0);
    let feather = get("feather", 0.0).clamp(0.0, 100.0);
    let invert = op.get("invert").and_then(|v| v.as_bool()).unwrap_or(false);
    let ramp = |v: f64, a: f64, b: f64| -> f64 {
        if b <= a { if v >= b { 1.0 } else { 0.0 } } else { ((v - a) / (b - a)).clamp(0.0, 1.0) }
    };
    let mask: Vec<u8> = (0..w * h)
        .map(|p| {
            let i = p * 4;
            let l = 0.2126 * img.px[i] as f64 + 0.7152 * img.px[i + 1] as f64 + 0.0722 * img.px[i + 2] as f64;
            let win = ramp(l, black, black + feather) * (1.0 - ramp(l, white - feather, white));
            let v = (l / 255.0) * win * 255.0;
            let v = if invert { 255.0 - v } else { v };
            v.round().clamp(0.0, 255.0) as u8
        })
        .collect();
    let mut mid = vec![0u8; w * h * 4];
    for (p, v) in mask.iter().enumerate() {
        mid[p * 4] = *v;
        mid[p * 4 + 1] = *v;
        mid[p * 4 + 2] = *v;
        mid[p * 4 + 3] = 255;
    }
    img.px = mid;
    crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE);
    let rel = format!("images/{}.mask.png", op.get("id").and_then(|v| v.as_str()).unwrap_or("layer"));
    crate::hygiene::encode_png_kept(root, &root.join(&rel), w as u32, h as u32, &img.px);
}

pub fn op_path_to_mask(m: &serde_json::Value, op: &serde_json::Value) -> (Vec<u8>, u32, u32) {
    let path_id = op.get("pathId").and_then(|v| v.as_str()).unwrap_or("");
    let path = m.get("paths").and_then(|v| v.as_array()).and_then(|arr|
        arr.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(path_id)).cloned());
    let path = path.unwrap_or_else(|| fail(&format!("pathToMask: no path \"{path_id}\"")));
    let cw = m.get("canvas").and_then(|c| c.get("width")).and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let ch = m.get("canvas").and_then(|c| c.get("height")).and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let subs = path.get("subpaths").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let cov = rasterize_subpaths_coverage(&subs, cw, ch)
        .unwrap_or_else(|| fail(&format!("pathToMask: path \"{path_id}\" paints no area")));
    let invert = op.get("invert").and_then(|v| v.as_bool()).unwrap_or(false);
    let mut px = vec![0u8; cw * ch * 4];
    for (p, c) in cov.iter().enumerate() {
        let v = if invert { 255 - (c * 255.0).round() as u8 } else { (c * 255.0).round() as u8 };
        px[p * 4] = v; px[p * 4 + 1] = v; px[p * 4 + 2] = v; px[p * 4 + 3] = 255;
    }
    (px, cw as u32, ch as u32)
}

// ---- the four-corner warp (editor/src/distort.ts, verbatim) ----------------

type M3 = [f64; 9];

fn tri_area(a: Pt, b: Pt, c: Pt) -> f64 {
    (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0)
}

fn is_usable(c: &[Pt; 4]) -> bool {
    if c.iter().any(|p| !p.0.is_finite() || !p.1.is_finite() || p.0.abs() > 1e6 || p.1.abs() > 1e6) {
        return false;
    }
    tri_area(c[0], c[1], c[2]).abs() > 0.01 && tri_area(c[0], c[2], c[3]).abs() > 0.01
}

fn is_convex(c: &[Pt; 4]) -> bool {
    if !is_usable(c) { return false; }
    let mut sign = 0i32;
    for i in 0..4 {
        let a = c[i];
        let b = c[(i + 1) % 4];
        let d2 = c[(i + 2) % 4];
        let cross = (b.0 - a.0) * (d2.1 - b.1) - (b.1 - a.1) * (d2.0 - b.0);
        if cross.abs() <= 0.01 { return false; }
        if sign == 0 { sign = if cross < 0.0 { -1 } else { 1 }; }
        else if (cross < 0.0) != (sign < 0) { return false; }
    }
    true
}

fn invert3(m: &M3) -> Option<M3> {
    let (a, b, c, d, e, f, g, h, i) = (m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    let ma = e * i - f * h;
    let mb = c * h - b * i;
    let mc = b * f - c * e;
    let md = f * g - d * i;
    let me = a * i - c * g;
    let mf = c * d - a * f;
    let mg = d * h - e * g;
    let mh = b * g - a * h;
    let mi = a * e - b * d;
    let det = a * ma + b * md + c * mg;
    if det.abs() < 1e-12 { return None; }
    Some([ma / det, mb / det, mc / det, md / det, me / det, mf / det, mg / det, mh / det, mi / det])
}

fn homography(c: &[Pt; 4]) -> M3 {
    let sx = c[0].0 - c[1].0 + c[2].0 - c[3].0;
    let sy = c[0].1 - c[1].1 + c[2].1 - c[3].1;
    let mut g = 0.0;
    let mut h = 0.0;
    if sx.abs() > 1e-9 || sy.abs() > 1e-9 {
        let dx1 = c[1].0 - c[2].0;
        let dx2 = c[3].0 - c[2].0;
        let dy1 = c[1].1 - c[2].1;
        let dy2 = c[3].1 - c[2].1;
        let den = dx1 * dy2 - dx2 * dy1;
        if den.abs() > 1e-12 {
            g = (sx * dy2 - dx2 * sy) / den;
            h = (dx1 * sy - sx * dy1) / den;
        }
    }
    let a = c[1].0 - c[0].0 + g * c[1].0;
    let b = c[3].0 - c[0].0 + h * c[3].0;
    let d = c[1].1 - c[0].1 + g * c[1].1;
    let e = c[3].1 - c[0].1 + h * c[3].1;
    [a, b, c[0].0, d, e, c[0].1, g, h, 1.0]
}

fn apply3(m: &M3, x: f64, y: f64) -> Pt {
    let w = m[6] * x + m[7] * y + m[8];
    ((m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w)
}

fn affine_from3(src: &[Pt; 3], dst: &[Pt; 3]) -> Option<[f64; 6]> {
    let (ux, uy) = (src[1].0 - src[0].0, src[1].1 - src[0].1);
    let (vx, vy) = (src[2].0 - src[0].0, src[2].1 - src[0].1);
    let (uux, uuy) = (dst[1].0 - dst[0].0, dst[1].1 - dst[0].1);
    let (vvx, vvy) = (dst[2].0 - dst[0].0, dst[2].1 - dst[0].1);
    let det = ux * vy - vx * uy;
    if det.abs() < 1e-9 { return None; }
    let a = (uux * vy - vvx * uy) / det;
    let c = (vvx * ux - uux * vx) / det;
    let b = (uuy * vy - vvy * uy) / det;
    let d = (vvy * ux - uuy * vx) / det;
    Some([a, c, dst[0].0 - (a * src[0].0 + c * src[0].1), b, d, dst[0].1 - (b * src[0].0 + d * src[0].1)])
}

fn sample_bilinear(src: &[u8], sw: usize, sh: usize, px: f64, py: f64, out: &mut [u8], di: usize) {
    let gx = px - 0.5;
    let gy = py - 0.5;
    if gx < -0.5 || gy < -0.5 || gx > sw as f64 - 0.5 || gy > sh as f64 - 0.5 {
        out[di] = 0; out[di + 1] = 0; out[di + 2] = 0; out[di + 3] = 0;
        return;
    }
    let cx = gx.clamp(0.0, (sw - 1) as f64);
    let cy = gy.clamp(0.0, (sh - 1) as f64);
    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let x1 = (x0 + 1).min(sw - 1);
    let y1 = (y0 + 1).min(sh - 1);
    let fx = cx - x0 as f64;
    let fy = cy - y0 as f64;
    for c in 0..4 {
        let a00 = src[(y0 * sw + x0) * 4 + c] as f64;
        let a10 = src[(y0 * sw + x1) * 4 + c] as f64;
        let a01 = src[(y1 * sw + x0) * 4 + c] as f64;
        let a11 = src[(y1 * sw + x1) * 4 + c] as f64;
        let v = (a00 * (1.0 - fx) + a10 * fx) * (1.0 - fy) + (a01 * (1.0 - fx) + a11 * fx) * fy;
        // Uint8ClampedArray assignment: f64 straight to the ties-even store
        out[di + c] = ties_even_u8_f64(v);
    }
}

pub struct Warped { pub rgba: Vec<u8>, pub x: i64, pub y: i64, pub w: usize, pub h: usize }

pub fn warp_pixels(src: &[u8], sw: usize, sh: usize, corners: &[Pt; 4], flip_x: bool, flip_y: bool) -> Option<Warped> {
    if !is_usable(corners) { return None; }
    let min_x = corners.iter().map(|p| p.0).fold(f64::INFINITY, f64::min).floor() as i64;
    let min_y = corners.iter().map(|p| p.1).fold(f64::INFINITY, f64::min).floor() as i64;
    let max_x = corners.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max).ceil() as i64;
    let max_y = corners.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max).ceil() as i64;
    let w = (max_x - min_x).max(1) as usize;
    let h = (max_y - min_y).max(1) as usize;
    let mut out = vec![0u8; w * h * 4];
    // imageCorners: a flipped layer shows its pixels mirrored
    let pick = |x: usize, y: usize| -> Pt {
        let u = if flip_x { 1 - x } else { x };
        let v = if flip_y { 1 - y } else { y };
        corners[[0usize, 1, 3, 2][v * 2 + u]]
    };
    let target = [pick(0, 0), pick(1, 0), pick(1, 1), pick(0, 1)];
    let convex = is_convex(corners);
    let inv = if convex { invert3(&homography(corners)) } else { None };
    let src_c: [Pt; 4] = [(0.0, 0.0), (sw as f64, 0.0), (sw as f64, sh as f64), (0.0, sh as f64)];
    let halves: [([Pt; 3], [Pt; 3]); 2] = [
        ([src_c[0], src_c[1], src_c[2]], [target[0], target[1], target[2]]),
        ([src_c[0], src_c[2], src_c[3]], [target[0], target[2], target[3]]),
    ];
    let affines: [Option<[f64; 6]>; 2] = [
        affine_from3(&halves[0].1, &halves[0].0),
        affine_from3(&halves[1].1, &halves[1].0),
    ];
    for y in 0..h {
        for x in 0..w {
            let dx = min_x as f64 + x as f64 + 0.5;
            let dy = min_y as f64 + y as f64 + 0.5;
            let di = (y * w + x) * 4;
            if convex {
                if let Some(inv) = &inv {
                    let p = apply3(inv, dx, dy);
                    sample_bilinear(src, sw, sh, p.0 * sw as f64, p.1 * sh as f64, &mut out, di);
                }
            } else {
                let mut done = false;
                for t in 0..2 {
                    if done { break; }
                    let (a, b, c) = (halves[t].1[0], halves[t].1[1], halves[t].1[2]);
                    let d1 = tri_area(a, b, (dx, dy));
                    let d2 = tri_area(b, c, (dx, dy));
                    let d3 = tri_area(c, a, (dx, dy));
                    let neg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
                    let pos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
                    if neg && pos { continue; }
                    if let Some(m) = &affines[t] {
                        sample_bilinear(src, sw, sh, m[0] * dx + m[1] * dy + m[2], m[3] * dx + m[4] * dy + m[5], &mut out, di);
                        done = true;
                    }
                }
            }
        }
    }
    Some(Warped { rgba: out, x: min_x, y: min_y, w, h })
}

// ---- the mask tracer (paint/trace.ts, verbatim) ----------------------------

fn trace_loop(sx: i64, sy: i64, inside: &impl Fn(i64, i64) -> bool, visited: &mut std::collections::HashSet<(i64, i64)>, max_steps: u64) -> Vec<Pt> {
    let edge_ok = |x: i64, y: i64, dx: i64, dy: i64| -> bool {
        if dx == 1 { inside(x, y) && !inside(x, y - 1) }
        else if dx == -1 { inside(x - 1, y - 1) && !inside(x - 1, y) }
        else if dy == 1 { inside(x - 1, y) && !inside(x, y) }
        else { inside(x, y - 1) && !inside(x - 1, y - 1) }
    };
    let mut pts = vec![(sx as f64, sy as f64)];
    let (mut px, mut py) = (sx + 1, sy);
    let (mut dx, mut dy) = (1i64, 0i64);
    visited.insert((sx, sy));
    for _ in 0..max_steps {
        if px == sx && py == sy { break; }
        let (mut ndx, mut ndy) = (-dy, dx);
        if !edge_ok(px, py, ndx, ndy) {
            if edge_ok(px, py, dx, dy) { ndx = dx; ndy = dy; }
            else { ndx = dy; ndy = -dx; }
        }
        if ndx != dx || ndy != dy { pts.push((px as f64, py as f64)); }
        dx = ndx; dy = ndy;
        if dx == 1 { visited.insert((px, py)); }
        px += dx; py += dy;
    }
    pts
}

fn simplify_dp(pts: Vec<Pt>, tol: f64) -> Vec<Pt> {
    let n = pts.len();
    if n <= 4 || tol <= 0.0 { return pts; }
    let mut far = 1usize;
    let mut far_d = -1.0f64;
    for i in 1..n {
        let d = (pts[i].0 - pts[0].0).powi(2) + (pts[i].1 - pts[0].1).powi(2);
        if d > far_d { far_d = d; far = i; }
    }
    // the TS recursion, order-exact: out=[0], span(0,far), push(far), span(far,0)
    fn dp_span(pts: &[Pt], a: usize, b: usize, tol: f64, out: &mut Vec<Pt>) {
        let n = pts.len();
        let count = (b + n - a) % n;
        if count <= 1 { return; }
        let (ax, ay) = pts[a];
        let vx = pts[b].0 - ax;
        let vy = pts[b].1 - ay;
        let l2 = vx * vx + vy * vy;
        let l2 = if l2 == 0.0 { 1.0 } else { l2 };
        let mut worst_i: isize = -1;
        let mut worst_d = tol * tol;
        for k in 1..count {
            let i = (a + k) % n;
            let qx = pts[i].0 - ax;
            let qy = pts[i].1 - ay;
            let d = (qx * vy - qy * vx).powi(2) / l2;
            if d > worst_d { worst_d = d; worst_i = i as isize; }
        }
        if worst_i >= 0 {
            let wi = worst_i as usize;
            dp_span(pts, a, wi, tol, out);
            out.push(pts[wi]);
            dp_span(pts, wi, b, tol, out);
        }
    }
    let mut out = vec![pts[0]];
    dp_span(&pts, 0, far, tol, &mut out);
    out.push(pts[far]);
    dp_span(&pts, far, 0, tol, &mut out);
    out
}

fn decorate(pts: Vec<Pt>, corner_deg: f64) -> Vec<serde_json::Value> {
    // crack-lattice coordinates are integers in JS — whole f64s serialize
    // as ints so the manifests stay byte-comparable
    let jn = |v: f64| -> serde_json::Value {
        if v.fract() == 0.0 && v.abs() < 9e15 { serde_json::Value::from(v as i64) } else { serde_json::Value::from(v) }
    };
    let n = pts.len();
    let mut out = Vec::new();
    for i in 0..n {
        let prev = pts[(i + n - 1) % n];
        let cur = pts[i];
        let next = pts[(i + 1) % n];
        // trace.ts: `Math.hypot(...) || 1` — only a zero length becomes 1
        let l1 = { let l = js_hypot(cur.0 - prev.0, cur.1 - prev.1); if l == 0.0 { 1.0 } else { l } };
        let l2 = { let l = js_hypot(next.0 - cur.0, next.1 - cur.1); if l == 0.0 { 1.0 } else { l } };
        let cos = (((cur.0 - prev.0) * (next.0 - cur.0) + (cur.1 - prev.1) * (next.1 - cur.1)) / (l1 * l2)).clamp(-1.0, 1.0);
        let turn = cos.acos().to_degrees();
        if turn > corner_deg {
            out.push(serde_json::json!({ "x": jn(cur.0), "y": jn(cur.1) }));
        } else {
            let tx = (next.0 - prev.0) / 6.0;
            let ty = (next.1 - prev.1) / 6.0;
            out.push(serde_json::json!({
                "x": jn(cur.0), "y": jn(cur.1),
                "h1": { "x": jn(cur.0 - tx), "y": jn(cur.1 - ty) },
                "h2": { "x": jn(cur.0 + tx), "y": jn(cur.1 + ty) }
            }));
        }
    }
    out
}

/// Trace a coverage mask to bezier subpaths (holes wind against the majority).
pub fn trace_mask_to_subpaths(mask: &[u8], w: usize, h: usize, threshold: u8, tolerance: f64) -> Vec<serde_json::Value> {
    let inside = |x: i64, y: i64| -> bool {
        x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h
            && mask[(y as usize) * w + x as usize] >= threshold
    };
    let mut visited = std::collections::HashSet::new();
    let mut loops: Vec<(Vec<Pt>, f64)> = Vec::new();
    let max_steps = 4 * ((w + 1) * (h + 1)) as u64 + 8;
    for y in 0..h as i64 {
        for x in 0..w as i64 {
            if !inside(x, y) || inside(x, y - 1) || visited.contains(&(x, y)) { continue; }
            let pts = trace_loop(x, y, &inside, &mut visited, max_steps);
            if pts.len() >= 4 {
                let mut area = 0.0f64;
                for i in 0..pts.len() {
                    let p = pts[i];
                    let q = pts[(i + 1) % pts.len()];
                    area += p.0 * q.1 - q.0 * p.1;
                }
                loops.push((pts, area / 2.0));
            }
        }
    }
    if loops.is_empty() { return vec![]; }
    let best = loops.iter().fold(0.0f64, |b, l| if l.1.abs() > b.abs() { l.1 } else { b });
    let ref_sign = if best >= 0.0 { 1.0 } else { -1.0 };
    let mut subs = Vec::new();
    for (pts, area) in &loops {
        let simple = simplify_dp(pts.clone(), tolerance);
        if simple.len() < 3 { continue; }
        let op = if area.signum() == ref_sign { "combine" } else { "subtract" };
        subs.push(serde_json::json!({ "op": op, "points": decorate(simple, 60.0) }));
    }
    subs
}

// ---- the lens profile (lensfun.ts, verbatim; the DB embeds as JSON) --------

/// One liquify stroke in replayable form (liquify.ts LiquifyStroke).
pub struct LiquifyStrokeData {
    pub tool: String,
    pub size: f64,
    pub pressure: f64,
    pub rate: Option<f64>,
    pub density: Option<f64>,
    pub amount: Option<f64>,
    pub points: Vec<(f64, f64, f64)>, // x, y, per-point pressure (default 1)
}

const LENS_DB_JSON: &str = include_str!("../lens-data.json");

pub fn find_lens(query: &str, maker: Option<&str>) -> Vec<serde_json::Value> {
    let db: serde_json::Value = serde_json::from_str(LENS_DB_JSON).expect("lens db");
    let q = query.trim().to_lowercase();
    let mk = maker.map(|m| m.trim().to_lowercase());
    db.get("lenses").and_then(|v| v.as_array()).cloned().unwrap_or_default().into_iter()
        .filter(|l| {
            let m = l.get("m").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let n = l.get("n").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            if let Some(mk) = &mk { if !m.contains(mk.as_str()) { return false; } }
            n == q || n.contains(&q) || q.contains(&n)
        })
        .collect()
}

pub fn interp_at(rows: Option<&Vec<serde_json::Value>>, focal: f64) -> Option<Vec<f64>> {
    let rows = rows?;
    let rows: Vec<Vec<f64>> = rows.iter().map(|r|
        r.as_array().map(|a| a.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect()).unwrap_or_default()
    ).collect();
    if rows.is_empty() { return None; }
    if rows.len() == 1 { return Some(rows[0][1..].to_vec()); }
    if focal <= rows[0][0] { return Some(rows[0][1..].to_vec()); }
    let last = rows.len() - 1;
    if focal >= rows[last][0] { return Some(rows[last][1..].to_vec()); }
    for i in 1..rows.len() {
        if focal <= rows[i][0] {
            let a = &rows[i - 1];
            let b = &rows[i];
            let t = (focal - a[0]) / (b[0] - a[0]);
            return Some(a[1..].iter().enumerate().map(|(k, v)| v + (b[k + 1] - v) * t).collect());
        }
    }
    Some(rows[last][1..].to_vec())
}

fn eval_distortion(coeffs: &[f64], r: f64) -> f64 {
    let model = coeffs[0];
    if model == 0.0 { coeffs[1] * r.powi(3) + coeffs[2] * r.powi(2) + coeffs[3] * r + 1.0 }
    else if model == 1.0 { 1.0 + coeffs[1] * r.powi(3) }
    else { 1.0 + coeffs[1] * r.powi(2) + coeffs[2] * r.powi(4) }
}

fn bilinear_at(d: &[u8], w: usize, h: usize, x: f64, y: f64, ch: usize) -> f64 {
    let x0 = x.floor();
    let y0 = y.floor();
    let fx = x - x0;
    let fy = y - y0;
    let at = |xx: i64, yy: i64| -> f64 {
        // clamp both sides: a negative i64 cast straight to usize wraps to
        // the far edge (the 156/255 class on left/top edge pixels)
        let cx = (xx.max(0) as usize).min(w - 1);
        let cy = (yy.max(0) as usize).min(h - 1);
        d[(cy * w + cx) * 4 + ch] as f64
    };
    let x0 = x0 as i64;
    let y0 = y0 as i64;
    (at(x0, y0) * (1.0 - fx) + at(x0 + 1, y0) * fx) * (1.0 - fy)
        + (at(x0, y0 + 1) * (1.0 - fx) + at(x0 + 1, y0 + 1) * fx) * fy
}

pub fn apply_lens_profile_rgba(data: &mut [u8], w: usize, h: usize, profile: &serde_json::Value,
                               parts: Option<&serde_json::Value>) {
    let want = |k: &str| parts.and_then(|p| p.get(k)).and_then(|v| v.as_bool()).unwrap_or(true);
    let cx = w as f64 / 2.0;
    let cy = h as f64 / 2.0;
    let half_diag = js_hypot(cx, cy);
    if want("vignette") {
        if let Some(v) = profile.get("vignette").and_then(|v| v.as_array()) {
            let k: Vec<f64> = v.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect();
            for y in 0..h {
                for x in 0..w {
                    let r = js_hypot(x as f64 + 0.5 - cx, y as f64 + 0.5 - cy) / half_diag;
                    let f = 1.0 + k[0] * r * r + k[1] * r.powi(4) + k[2] * r.powi(6);
                    let g = if f > 0.05 { 1.0 / f } else { 20.0 };
                    let i = (y * w + x) * 4;
                    for c in 0..3 {
                        // Uint8ClampedArray multiply-assign: pure f64, ties-even
                        data[i + c] = ties_even_u8_f64(data[i + c] as f64 * g);
                    }
                }
            }
        }
    }
    if want("distortion") {
        if let Some(co) = profile.get("distortion").and_then(|v| v.as_array()) {
            let co: Vec<f64> = co.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect();
            let src = data.to_vec();
            for y in 0..h {
                let dy = y as f64 + 0.5 - cy;
                for x in 0..w {
                    let dx = x as f64 + 0.5 - cx;
                    let r = js_hypot(dx, dy) / half_diag;
                    let rd = if eval_distortion(&co, r) != 0.0 { eval_distortion(&co, r) } else { 1.0 };
                    let s = rd / if r == 0.0 { 1.0 } else { r };
                    let i = (y * w + x) * 4;
                    for c in 0..3 {
                        // Uint8ClampedArray store, not a truncating cast
                        data[i + c] = ties_even_u8_f64(bilinear_at(&src, w, h, cx + dx * s - 0.5, cy + dy * s - 0.5, c));
                    }
                }
            }
        }
    }
    if want("tca") {
        if let Some(t) = profile.get("tca").and_then(|v| v.as_array()) {
            let t: Vec<f64> = t.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect();
            let (vr, vb, br, bb) = (t[0], t[1], t[2], t[3]);
            let src = data.to_vec();
            for y in 0..h {
                let dy = y as f64 + 0.5 - cy;
                for x in 0..w {
                    let dx = x as f64 + 0.5 - cx;
                    let r = js_hypot(dx, dy) / half_diag;
                    let r3 = r * r * r;
                    let sr = (vr * r + br * r3) / if r == 0.0 { 1.0 } else { r };
                    let sb = (vb * r + bb * r3) / if r == 0.0 { 1.0 } else { r };
                    let i = (y * w + x) * 4;
                    data[i] = ties_even_u8_f64(bilinear_at(&src, w, h, cx + dx * sr - 0.5, cy + dy * sr - 0.5, 0));
                    data[i + 2] = ties_even_u8_f64(bilinear_at(&src, w, h, cx + dx * sb - 0.5, cy + dy * sb - 0.5, 2));
                }
            }
        }
    }
}

// ---- Genesis gap 4: layout + swatches helpers ----------------------------

/// PNG IHDR natural size — the TS side reads the same header (png16.ts
/// pngInfo), so align/distribute bounds agree exactly.
pub(crate) fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 33 || bytes[0] != 0x89 || bytes[1] != 0x50 || bytes[2] != 0x4e || bytes[3] != 0x47 {
        return None;
    }
    if &bytes[12..16] != b"IHDR" {
        return None;
    }
    let be32 = |o: usize| -> u32 {
        ((bytes[o] as u32) << 24) | ((bytes[o + 1] as u32) << 16) | ((bytes[o + 2] as u32) << 8) | (bytes[o + 3] as u32)
    };
    Some((be32(16), be32(20)))
}

pub(crate) struct FrameBounds {
    pub x0: f64,
    pub y0: f64,
    pub w: f64,
    pub h: f64,
}

/// The transform-frame bounds of an image layer (natural size from the PNG
/// header when the transform doesn't override) — the TS align/distribute
/// boundsOf, verbatim.
pub(crate) fn layer_bounds(root: &Path, layer: &serde_json::Value) -> FrameBounds {
    if layer.get("kind").and_then(|v| v.as_str()) != Some("image") {
        fail("align/distribute: the layer must be an image layer with pixels");
    }
    let image_file = layer.get("imageFile").and_then(|v| v.as_str()).unwrap_or("");
    if image_file.is_empty() {
        fail("align/distribute: the layer must be an image layer with pixels");
    }
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let (nw, nh) = png_size(&bytes).unwrap_or_else(|| fail(&format!("{image_file}: unreadable PNG")));
    let t = layer.get("transform");
    let gt = |k: &str| t.and_then(|tt| tt.get(k)).and_then(|v| v.as_f64());
    FrameBounds {
        x0: gt("x").unwrap_or(0.0),
        y0: gt("y").unwrap_or(0.0),
        w: gt("width").unwrap_or(nw as f64),
        h: gt("height").unwrap_or(nh as f64),
    }
}

pub(crate) fn hex_to_rgb(hex: &str) -> [u8; 3] {
    let h = hex.trim_start_matches('#');
    let full: String = if h.len() == 3 {
        h.chars().flat_map(|c| [c, c]).collect()
    } else {
        h.to_string()
    };
    let byte = |s: &str| u8::from_str_radix(s, 16).unwrap_or(0);
    [byte(&full[0..2]), byte(&full[2..4]), byte(&full[4..6])]
}

// ---------------------------------------------------------------------------
// 延时摄影 (T21 slice 1, self-built): replay a paint layer's stroke records
// progressively — frame k renders the first ⌈total·(k+1)/frames⌉ points of
// the global point sequence (strokes-as-data replayed incrementally), GIF
// encoded through the same encoder the timeline export uses.

/// The strokes of one layer, parsed and seed-pinned, in painting order.
struct TimelapseStroke {
    brush: crate::paint::BrushSettings,
    pts: Vec<crate::paint::StrokePoint>,
}

fn timelapse_strokes(m: &serde_json::Value, layer_id: &str) -> Result<(Vec<TimelapseStroke>, usize, usize, String), String> {
    let layer = m
        .get("layers")
        .and_then(|l| l.as_array())
        .and_then(|ls| ls.iter().find(|l| l.get("id").and_then(|v| v.as_str()) == Some(layer_id)))
        .ok_or_else(|| format!("timelapse: no layer {layer_id:?}"))?;
    if layer.get("kind").and_then(|v| v.as_str()) != Some("image") {
        return Err("timelapse: needs an image layer".into());
    }
    let file = layer
        .get("imageFile")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "timelapse: layer has no imageFile".to_string())?;
    let strokes = layer
        .get("strokes")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "timelapse: the layer carries no strokes (strokePath with record:true first)".to_string())?;
    if strokes.is_empty() {
        return Err("timelapse: no recorded strokes".into());
    }
    let mut recs: Vec<TimelapseStroke> = Vec::with_capacity(strokes.len());
    let mut total = 0usize;
    for (i, rec) in strokes.iter().enumerate() {
        let mut brush: crate::paint::BrushSettings = serde_json::from_value(rec.get("brush").cloned().unwrap_or(serde_json::Value::Null))
            .map_err(|e| format!("timelapse: strokes[{i}].brush: {e}"))?;
        let pts = crate::paint_v2::parse_points(rec.get("points").unwrap_or(&serde_json::Value::Null))
            .map_err(|e| format!("timelapse: strokes[{i}].points: {e}"))?;
        if pts.is_empty() {
            return Err(format!("timelapse: strokes[{i}] carries no points"));
        }
        brush.seed = rec.get("seed").and_then(|v| v.as_u64()).unwrap_or(0);
        total += pts.len();
        recs.push(TimelapseStroke { brush, pts });
    }
    if total == 0 {
        return Err("timelapse: strokes carry no points".into());
    }
    Ok((recs, total, 0, file.to_string()))
}

/// Render the time-lapse frames: `(width, height, straight-RGBA frames)`.
/// Frame 0 carries the first fraction of the painting; the last frame equals
/// a full replay of every stroke (the layer raster by strokes-as-data).
pub fn timelapse_frames(
    m: &serde_json::Value,
    root: &Path,
    layer_id: &str,
    frames: usize,
) -> Result<(usize, usize, Vec<Vec<u8>>), String> {
    let frames = frames.clamp(2, 600);
    let (recs, total, _unused, file) = timelapse_strokes(m, layer_id)?;
    let img = crate::decode_png_cached(&root.join(file), "timelapse layer");
    let (nw, nh) = (img.w as usize, img.h as usize);
    let mut out: Vec<Vec<u8>> = Vec::with_capacity(frames);
    let mut done = 0usize;
    let mut rec_i = 0usize;
    let mut cut = 0usize;
    for k in 0..frames {
        let target = (((total as u64) * (k as u64 + 1)) / frames as u64) as usize;
        while done < target && rec_i < recs.len() {
            let remain = recs[rec_i].pts.len() - cut;
            let take = remain.min(target - done);
            cut += take;
            done += take;
            if cut >= recs[rec_i].pts.len() {
                rec_i += 1;
                cut = 0;
                if rec_i >= recs.len() {
                    break;
                }
            }
            if done >= target {
                break;
            }
        }
        // render the prefix: strokes [0, rec_i) whole + rec_i's first `cut`
        let mut px = vec![0u8; nw * nh * 4];
        for r in recs.iter().take(rec_i) {
            crate::paint_v2::stroke_v2_core(&mut px, nw as i32, nh as i32, &r.brush, &r.pts, None);
        }
        if rec_i < recs.len() && cut > 0 {
            crate::paint_v2::stroke_v2_core(&mut px, nw as i32, nh as i32, &recs[rec_i].brush, &recs[rec_i].pts[..cut], None);
        }
        out.push(px);
    }
    Ok((nw, nh, out))
}
