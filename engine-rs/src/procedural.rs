//! Procedural asset paints — the bit-exact mirror of src/procedural.ts
//! (Genesis gap 3). The math is transcendental-free on purpose: integer hash
//! via wrapping_mul, IEEE f64 + - * / and sqrt, polynomial smoothsteps — no
//! libm sin/cos/exp/pow anywhere, so TS and Rust land on identical bytes.

use crate::fail;
use std::fs;
use std::path::Path;

#[derive(Clone, Copy)]
pub struct Color {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
}

fn fallback(kind: &str) -> Color {
    match kind {
        "A" => Color { r: 0.0, g: 0.0, b: 0.0, a: 1.0 },
        _ => Color { r: 255.0, g: 255.0, b: 255.0, a: 1.0 },
    }
}

fn parse_color(v: Option<&serde_json::Value>, fb: &str) -> Color {
    let arr = match v.and_then(|c| c.as_array()) {
        Some(a) if a.len() == 3 || a.len() == 4 => a,
        Some(_) => fail("paintProcedural: colors must be [r,g,b] or [r,g,b,a]"),
        None => return fallback(fb),
    };
    let ch = |i: usize| -> f64 {
        let x = arr[i].as_f64().unwrap_or_else(|| fail("paintProcedural: channels must be 0..255"));
        if !(0.0..=255.0).contains(&x) { fail("paintProcedural: channels must be 0..255"); }
        x
    };
    let a = if arr.len() == 4 {
        let x = arr[3].as_f64().unwrap_or_else(|| fail("paintProcedural: alpha must be 0..1"));
        if !(0.0..=1.0).contains(&x) { fail("paintProcedural: alpha must be 0..1"); }
        x
    } else { 1.0 };
    Color { r: ch(0), g: ch(1), b: ch(2), a }
}

/// The u32 xorshift-ish mix — same bits as Math.imul + `>>>` shifts.
pub fn hash2(ix: i32, iy: i32, seed: i32) -> f64 {
    let mut h = ix
        .wrapping_mul(374761393)
        .wrapping_add(iy.wrapping_mul(668265263))
        // 2246822519 overflows i32 — Math.imul sees it as this bit pattern
        .wrapping_add(seed.wrapping_mul(2246822519u32 as i32));
    h = (h ^ (((h as u32) >> 13) as i32)).wrapping_mul(1274126177);
    h ^= ((h as u32) >> 16) as i32;
    (h as u32) as f64 / 4294967296.0
}

fn smooth(u: f64) -> f64 {
    u * u * (3.0 - 2.0 * u)
}

fn clamp01(u: f64) -> f64 {
    u.clamp(0.0, 1.0)
}

/// value noise: bilinear over hashed lattice corners with smoothstep fade
fn vnoise(fx: f64, fy: f64, seed: i32) -> f64 {
    let x0 = fx.floor();
    let y0 = fy.floor();
    let su = smooth(fx - x0);
    let sv = smooth(fy - y0);
    let a = hash2(x0 as i32, y0 as i32, seed);
    let b = hash2(x0 as i32 + 1, y0 as i32, seed);
    let c = hash2(x0 as i32, y0 as i32 + 1, seed);
    let d = hash2(x0 as i32 + 1, y0 as i32 + 1, seed);
    let top = a + (b - a) * su;
    let bot = c + (d - c) * su;
    top + (bot - top) * sv
}

#[allow(clippy::too_many_arguments)]
fn ramp_channel(d: &mut [u8], i: usize, a: f64, b: f64, v: f64) {
    // JS Math.round = floor(v + 0.5); values here >= 0
    d[i] = (a + (b - a) * v + 0.5).floor().clamp(0.0, 255.0) as u8;
}

/// The [0,1) field each kind reduces to, sampled per pixel center —
/// straight port of procedural.ts field().
fn field_value(
    kind: &str, seed: i32, scale: f64, octaves: i32, direction: &str,
    cx: f64, cy: f64, w: f64, h: f64, x: f64, y: f64,
) -> f64 {
    match kind {
        "grain" => hash2(x as i32, y as i32, seed),
        "clouds" => {
            let fx = (x + 0.5) / scale;
            let fy = (y + 0.5) / scale;
            let mut amp = 1.0f64;
            let mut norm = 0.0f64;
            let mut sum = 0.0f64;
            let mut f = 1.0f64;
            for o in 0..octaves {
                sum += vnoise(fx * f, fy * f, seed.wrapping_add((o as i32).wrapping_mul(101))) * amp;
                norm += amp;
                amp *= 0.5;
                f *= 2.0;
            }
            sum / norm
        }
        "checker" => {
            let c = ((x + 0.5) / scale).floor() + ((y + 0.5) / scale).floor();
            let m = ((c as i64) % 2 + 2) % 2;
            m as f64
        }
        "stripes" => {
            let c = if direction == "y" { ((y + 0.5) / scale).floor() } else { ((x + 0.5) / scale).floor() };
            let m = ((c as i64) % 2 + 2) % 2;
            m as f64
        }
        "dots" => {
            let inner = scale * 0.28;
            let outer = scale * 0.36;
            let ccx = (((x + 0.5) / scale).floor() + 0.5) * scale;
            let ccy = (((y + 0.5) / scale).floor() + 0.5) * scale;
            let dx = x + 0.5 - ccx;
            let dy = y + 0.5 - ccy;
            let d = (dx * dx + dy * dy).sqrt();
            smooth(clamp01((d - inner) / (outer - inner)))
        }
        "glow" => {
            let _ = (w, h);
            let dx = x + 0.5 - cx;
            let dy = y + 0.5 - cy;
            let d = (dx * dx + dy * dy).sqrt();
            smooth(clamp01(d / scale.max(2.0)))
        }
        _ => fail("paintProcedural: unknown kind"),
    }
}

/// The paintProcedural op — same constraints and file write-back as
/// op_paint_gradient (ops2.rs).
pub fn op_paint_procedural(
    m: &serde_json::Value, root: &Path, op: &serde_json::Value,
    layer: &serde_json::Value, image_file: &str,
) {
    if layer.get("locked").and_then(|v| v.as_bool()).unwrap_or(false) {
        fail("paintProcedural: layer is locked");
    }
    let bytes = fs::read(root.join(image_file)).unwrap_or_else(|e| fail(&format!("{image_file}: {e}")));
    let mut img = crate::decode_png(&bytes, image_file);
    crate::canvas_boundary(&mut img.px, crate::SKIA_READ); // TS: getImageData
    let (nw, nh) = (img.w as usize, img.h as usize);
    let t = layer.get("transform");
    let gt = |k: &str| t.and_then(|tt| tt.get(k)).and_then(|v| v.as_f64());
    let sx = gt("width").unwrap_or(nw as f64) / nw as f64;
    let sy = gt("height").unwrap_or(nh as f64) / nh as f64;
    if (sx - sy).abs() > 1e-6 { fail("paintProcedural: anisotropic transform — not paint-targetable"); }
    if gt("rotation").map(|v| v != 0.0).unwrap_or(false) { fail("paintProcedural: rotated layers are not paint-targetable"); }

    let kind = op.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if !["grain", "clouds", "checker", "stripes", "dots", "glow"].contains(&kind.as_str()) {
        fail("paintProcedural: kind must be one of grain/clouds/checker/stripes/dots/glow");
    }
    let seed = op.get("seed").and_then(|v| v.as_i64()).unwrap_or(0);
    if !(-2147483648..=2147483647).contains(&seed) { fail("paintProcedural: seed must be an integer within ±2^31-1"); }
    let scale = op.get("scale").and_then(|v| v.as_f64()).unwrap_or(64.0);
    if !(2.0..=4096.0).contains(&scale) { fail("paintProcedural: scale must be 2..4096 (px)"); }
    let octaves = op.get("octaves").and_then(|v| v.as_i64()).unwrap_or(4);
    if !(1..=8).contains(&octaves) { fail("paintProcedural: octaves must be an integer 1..8"); }
    let direction = op.get("direction").and_then(|v| v.as_str()).unwrap_or("x").to_string();
    if direction != "x" && direction != "y" { fail("paintProcedural: direction must be \"x\" or \"y\""); }
    let ca = parse_color(op.get("colorA"), "A");
    let cb = parse_color(op.get("colorB"), "B");
    let cx = op.get("cx").and_then(|v| v.as_f64()).unwrap_or(nw as f64 / 2.0);
    let cy = op.get("cy").and_then(|v| v.as_f64()).unwrap_or(nh as f64 / 2.0);
    let blend = op.get("blend").and_then(|v| v.as_str()).unwrap_or("paint").to_string();
    if blend != "paint" && blend != "replace" { fail("paintProcedural: blend must be \"paint\" or \"replace\""); }

    let (rx, ry, rw, rh) = match op.get("rect") {
        Some(r) => {
            let gx = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let x0 = ((gx("x") / sx).floor() as i64).max(0) as usize;
            let y0 = ((gx("y") / sy).floor() as i64).max(0) as usize;
            let w0 = ((gx("w") / sx).ceil() as i64).min(nw as i64 - x0 as i64).max(0) as usize;
            let h0 = ((gx("h") / sy).ceil() as i64).min(nh as i64 - y0 as i64).max(0) as usize;
            (x0, y0, w0, h0)
        }
        None => (0, 0, nw, nh),
    };
    if rw == 0 || rh == 0 { fail("paintProcedural: rect is empty after mapping into the layer"); }

    let d = &mut img.px;
    let paint = |d: &mut [u8], di: usize, v: f64| {
        // ramp channels (the gradient-tool rounding, values ≥ 0)
        let ch = |a: f64, b: f64| -> u8 { (a + (b - a) * v + 0.5).floor().clamp(0.0, 255.0) as u8 };
        // TS rampAlpha: round((a + (b-a)·v) · 255) — lerp first, THEN ×255
        let pa = ca.a + (cb.a - ca.a) * v;
        if blend == "paint" {
            // straight-space source-over (procedural.ts compositeInto)
            let da = d[di + 3] as f64 / 255.0;
            let oa = pa + (1.0 - pa) * da;
            if oa <= 0.0 {
                d[di] = 0; d[di + 1] = 0; d[di + 2] = 0; d[di + 3] = 0;
                return;
            }
            for (k, (ac, bc)) in [(0usize, (ca.r, cb.r)), (1, (ca.g, cb.g)), (2, (ca.b, cb.b))] {
                let pc = (ac + (bc - ac) * v) / 255.0;
                let dc = d[di + k] as f64 / 255.0;
                let oc = (pc * pa + dc * da * (1.0 - pa)) / oa;
                d[di + k] = (oc * 255.0 + 0.5).floor().clamp(0.0, 255.0) as u8;
            }
            d[di + 3] = (oa * 255.0 + 0.5).floor().clamp(0.0, 255.0) as u8;
        } else {
            d[di] = ch(ca.r, cb.r);
            d[di + 1] = ch(ca.g, cb.g);
            d[di + 2] = ch(ca.b, cb.b);
            d[di + 3] = (pa * 255.0 + 0.5).floor().clamp(0.0, 255.0) as u8;
        }
    };
    for y in 0..rh {
        for x in 0..rw {
            let v = field_value(
                &kind, seed as i32, scale, octaves as i32, &direction, cx, cy,
                nw as f64, nh as f64, x as f64, y as f64,
            );
            let di = ((y + ry) * nw + (x + rx)) * 4;
            paint(d, di, v);
        }
    }
    crate::canvas_boundary(&mut img.px, crate::SKIA_WRITE); // TS: putImageData + encode
    crate::encode_png(&root.join(image_file), nw as u32, nh as u32, &img.px);
}
