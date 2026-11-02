// Progressive Blur (R4.2) — a verbatim port of src/pblur.ts: one blur pass
// whose per-pixel radius ramps along a line (or outwards from a point),
// three box passes (H+V) at radius/√3 with per-pixel window widths from a
// radius map, gathered from prefix sums (Float64Array in the TS — f64
// accumulators here). Operates on a premultiplied RGBA f32 plane in place.

fn clamp01(v: f64) -> f64 {
    if v < 0.0 {
        0.0
    } else if v > 1.0 {
        1.0
    } else {
        v
    }
}

/// Blurs `plane` (premultiplied RGBA, alpha included) in place.
pub fn progressive_blur_plane(plane: &mut [f32], w: usize, h: usize, spec: &serde_json::Value) {
    let mut from = spec.get("from").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let mut to = spec.get("to").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if spec.get("inverted").and_then(|v| v.as_bool()).unwrap_or(false) {
        std::mem::swap(&mut from, &mut to);
    }
    let strongest = from.max(to);
    if strongest <= 0.0 {
        return;
    }
    let f = |k: &str, d: f64| spec.get(k).and_then(|v| v.as_f64()).unwrap_or(d);
    let sx = f("startX", w as f64 / 2.0);
    let sy = f("startY", h as f64 * 0.35);
    let mut ex = f("endX", w as f64 / 2.0);
    let mut ey = f("endY", h as f64);
    // a degenerate line (<1 px) becomes a 1 px line pointing down
    if crate::js_hypot(ex - sx, ey - sy) < 1.0 {
        ex = sx;
        ey = sy + 1.0;
    }
    let (dx, dy) = (ex - sx, ey - sy);
    let radial = spec.get("radial").and_then(|v| v.as_bool()).unwrap_or(false);

    let len2 = dx * dx + dy * dy;
    let span = len2.sqrt();
    let mut rad = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let t = if radial {
                clamp01(crate::js_hypot(x as f64 - sx, y as f64 - sy) / span)
            } else {
                clamp01(((x as f64 - sx) * dx + (y as f64 - sy) * dy) / len2)
            };
            rad[y * w + x] = (from + (to - from) * t) as f32;
        }
    }

    let n = plane.len();
    let mut tmp = vec![0.0f32; n];
    let inv = 1.0f64 / 3.0f64.sqrt();
    let mut pref = vec![0.0f64; (w.max(h) + 1) * 4];
    for _pass in 0..3 {
        // horizontal: plane → tmp
        for y in 0..h {
            let row = y * w;
            pref[0] = 0.0;
            pref[1] = 0.0;
            pref[2] = 0.0;
            pref[3] = 0.0;
            for x in 0..w {
                let p = (row + x) * 4;
                pref[(x + 1) * 4] = pref[x * 4] + plane[p] as f64;
                pref[(x + 1) * 4 + 1] = pref[x * 4 + 1] + plane[p + 1] as f64;
                pref[(x + 1) * 4 + 2] = pref[x * 4 + 2] + plane[p + 2] as f64;
                pref[(x + 1) * 4 + 3] = pref[x * 4 + 3] + plane[p + 3] as f64;
            }
            for x in 0..w {
                let rr = rad[row + x] as f64 * inv;
                let a = ((x as f64 - rr).round().max(0.0)) as usize;
                let b = ((x as f64 + rr).round().min(w as f64 - 1.0)) as usize;
                let k = 1.0 / (b - a + 1) as f64;
                let o = (row + x) * 4;
                tmp[o] = ((pref[(b + 1) * 4] - pref[a * 4]) * k) as f32;
                tmp[o + 1] = ((pref[(b + 1) * 4 + 1] - pref[a * 4 + 1]) * k) as f32;
                tmp[o + 2] = ((pref[(b + 1) * 4 + 2] - pref[a * 4 + 2]) * k) as f32;
                tmp[o + 3] = ((pref[(b + 1) * 4 + 3] - pref[a * 4 + 3]) * k) as f32;
            }
        }
        // vertical: tmp → plane
        for x in 0..w {
            pref[0] = 0.0;
            pref[1] = 0.0;
            pref[2] = 0.0;
            pref[3] = 0.0;
            for y in 0..h {
                let p = (y * w + x) * 4;
                pref[(y + 1) * 4] = pref[y * 4] + tmp[p] as f64;
                pref[(y + 1) * 4 + 1] = pref[y * 4 + 1] + tmp[p + 1] as f64;
                pref[(y + 1) * 4 + 2] = pref[y * 4 + 2] + tmp[p + 2] as f64;
                pref[(y + 1) * 4 + 3] = pref[y * 4 + 3] + tmp[p + 3] as f64;
            }
            for y in 0..h {
                let rr = rad[y * w + x] as f64 * inv;
                let a = ((y as f64 - rr).round().max(0.0)) as usize;
                let b = ((y as f64 + rr).round().min(h as f64 - 1.0)) as usize;
                let k = 1.0 / (b - a + 1) as f64;
                let o = (y * w + x) * 4;
                plane[o] = ((pref[(b + 1) * 4] - pref[a * 4]) * k) as f32;
                plane[o + 1] = ((pref[(b + 1) * 4 + 1] - pref[a * 4 + 1]) * k) as f32;
                plane[o + 2] = ((pref[(b + 1) * 4 + 2] - pref[a * 4 + 2]) * k) as f32;
                plane[o + 3] = ((pref[(b + 1) * 4 + 3] - pref[a * 4 + 3]) * k) as f32;
            }
        }
    }
}
