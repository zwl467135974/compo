// Variable-radius blurs — a verbatim port of src/pblur.ts: one blur pass
// whose per-pixel window width comes from a radius map, three box passes
// (H+V) at radius/√3, gathered from prefix sums (Float64Array in the TS —
// f64 accumulators here). Premultiplied RGBA f32 plane in place. The map
// builders: the progressive ramp, Field Blur's inverse-distance weighting
// over the pins, Tilt-Shift's piecewise sharp band, and the classic Radial
// sampler — mirrors, same expressions, same order.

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

    variable_blur_plane(plane, w, h, &rad);
}

/// The shared core (src/pblur.ts variableBlurPlane): three box passes at
/// radius/√3 with per-pixel windows from the radius map.
pub fn variable_blur_plane(plane: &mut [f32], w: usize, h: usize, rad: &[f32]) {
    let n = plane.len();
    let mut tmp = vec![0.0f32; n];
    let inv = 1.0f64 / 3.0f64.sqrt();
    let mut pref = vec![0.0f64; (w.max(h) + 1) * 4];
    for _pass in 0..3 {
        // horizontal: plane → tmp
        for y in 0..h {
            crate::cancel_checkpoint();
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
            crate::cancel_checkpoint();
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

fn optf(spec: &serde_json::Value, k: &str, d: f64) -> f64 {
    spec.get(k).and_then(|v| v.as_f64()).unwrap_or(d)
}

/// Field Blur: the radius map is the inverse-distance-squared weighting over
/// the pins' amounts — one pin blurs uniformly.
pub fn field_blur_plane(plane: &mut [f32], w: usize, h: usize, spec: &serde_json::Value) {
    let pins = match spec.get("pins").and_then(|v| v.as_array()) {
        Some(a) if !a.is_empty() => a,
        _ => return,
    };
    let amounts: Vec<f64> = pins.iter().map(|p| p.get("blur").and_then(|v| v.as_f64()).unwrap_or(0.0)).collect();
    let strongest = amounts.iter().cloned().fold(0.0f64, f64::max);
    if strongest <= 0.0 {
        return;
    }
    let px: Vec<f64> = pins.iter().map(|p| p.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0)).collect();
    let py: Vec<f64> = pins.iter().map(|p| p.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0)).collect();
    let mut rad = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let mut wsum = 0.0f64;
            let mut vsum = 0.0f64;
            let mut exact = false;
            for i in 0..pins.len() {
                let dx = x as f64 - px[i];
                let dy = y as f64 - py[i];
                let d2 = dx * dx + dy * dy;
                if d2 < 1.0 {
                    wsum = 1.0;
                    vsum = amounts[i];
                    exact = true;
                    continue;
                }
                let wt = 1.0 / d2;
                wsum += wt;
                vsum += wt * amounts[i];
            }
            rad[y * w + x] = if exact { vsum as f32 } else { (vsum / wsum) as f32 };
        }
    }
    variable_blur_plane(plane, w, h, &rad);
}

/// Tilt-Shift: a fully sharp band across the rotated axis; the radius ramps
/// linearly from the band's edges out to the falloff distance, where it
/// reaches `blur`.
pub fn tilt_shift_plane(plane: &mut [f32], w: usize, h: usize, spec: &serde_json::Value) {
    let blur = optf(spec, "blur", 0.0).max(0.0);
    if blur <= 0.0 {
        return;
    }
    let angle = optf(spec, "angle", 0.0) * std::f64::consts::PI / 180.0;
    let center = clamp01(optf(spec, "center", 0.5));
    let band = clamp01(optf(spec, "band", 0.2));
    let falloff = clamp01(optf(spec, "falloff", 0.3));
    let cx = w as f64 / 2.0;
    let cy = h as f64 / 2.0;
    // angle 0 = a horizontal band (the falloff runs vertically) — mirrors
    // the TS
    let ax = angle.sin();
    let ay = angle.cos();
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for (px, py) in [(0.0, 0.0), (w as f64, 0.0), (0.0, h as f64), (w as f64, h as f64)] {
        let t = (px - cx) * ax + (py - cy) * ay;
        if t < lo {
            lo = t;
        }
        if t > hi {
            hi = t;
        }
    }
    let span = (hi - lo).max(1.0);
    let mid = lo + span * center;
    let half = band.max(0.0) * span / 2.0;
    let fall = (falloff * span).max(1.0);
    let mut rad = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let t = (x as f64 - cx) * ax + (y as f64 - cy) * ay;
            let dist = (t - mid).abs();
            let d = if dist <= half { 0.0 } else { dist - half };
            rad[y * w + x] = (blur * clamp01(d / fall)) as f32;
        }
    }
    variable_blur_plane(plane, w, h, &rad);
}

/// The classic Radial Blur: 16 samples averaged — Spin samples rotations
/// across the arc, Zoom samples radial scales across the spread. Nearest
/// sampling: the streaking is the point. The exact center stays sharp
/// under Spin.
pub fn radial_blur_plane(plane: &mut [f32], w: usize, h: usize, spec: &serde_json::Value) {
    const N: usize = 16;
    let amount = optf(spec, "amount", 0.0).max(0.0);
    if amount <= 0.0 {
        return;
    }
    let spin = spec.get("mode").and_then(|v| v.as_str()) == Some("spin");
    let cx = optf(spec, "centerX", w as f64 / 2.0);
    let cy = optf(spec, "centerY", h as f64 / 2.0);
    let mut acc = vec![0.0f64; plane.len()];
    for k in 0..N {
        crate::cancel_checkpoint();
        let t = k as f64 / (N as f64 - 1.0) - 0.5;
        for y in 0..h {
            for x in 0..w {
                let o = (y * w + x) * 4;
                let (sx, sy): (f64, f64);
                if spin {
                    let a = t * amount * std::f64::consts::PI / 180.0;
                    let dx = x as f64 - cx;
                    let dy = y as f64 - cy;
                    sx = cx + dx * a.cos() - dy * a.sin();
                    sy = cy + dx * a.sin() + dy * a.cos();
                } else {
                    let sc = 1.0 + t * (amount / 100.0);
                    sx = cx + (x as f64 - cx) / sc;
                    sy = cy + (y as f64 - cy) / sc;
                }
                let xi = ((sx.round() as i64).clamp(0, w as i64 - 1)) as usize;
                let yi = ((sy.round() as i64).clamp(0, h as i64 - 1)) as usize;
                let si = (yi * w + xi) * 4;
                for ch in 0..4 {
                    acc[o + ch] += plane[si + ch] as f64;
                }
            }
        }
    }
    for (i, a) in acc.iter().enumerate() {
        plane[i] = (a / N as f64) as f32;
    }
}

// ---- fixed-radius kernels (the deep walk's runsAtSixteenBits class) -------
// pblur.ts's boxBlur3Plane / motionBlurPlane / sharpenPlane, verbatim —
// f64 sliding sums, f32 stores once.

fn clamp_i(v: i64, lo: i64, hi: i64) -> i64 { if v < lo { lo } else if v > hi { hi } else { v } }

/// gaussian-blur: the same 3 box passes at round(radius/√3), sliding window
/// sums, clamp-to-edge.
pub fn box_blur3_plane(plane: &mut [f32], w: usize, h: usize, r: f64) {
    if r < 1.0 { return; }
    let n = w * h;
    let mut tmp = vec![0.0f32; n * 4];
    let passes = 3;
    let rr = ((r / (passes as f64).sqrt()).round() as i64).max(1);
    let win = (2 * rr + 1) as f64;
    for _pass in 0..passes {
        // horizontal: plane -> tmp
        for y in 0..h as i64 {
            crate::cancel_checkpoint();
            let row = y * w as i64;
            let (mut sr, mut sg, mut sb, mut sa) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
            for x in -rr..=rr {
                let i = ((row + clamp_i(x, 0, w as i64 - 1)) * 4) as usize;
                sr += plane[i] as f64; sg += plane[i + 1] as f64; sb += plane[i + 2] as f64; sa += plane[i + 3] as f64;
            }
            for x in 0..w as i64 {
                let o = ((row + x) * 4) as usize;
                tmp[o] = (sr / win) as f32; tmp[o + 1] = (sg / win) as f32; tmp[o + 2] = (sb / win) as f32; tmp[o + 3] = (sa / win) as f32;
                let i_add = ((row + (w as i64 - 1).min(x + rr + 1)) * 4) as usize;
                let i_sub = ((row + 0i64.max(x - rr)) * 4) as usize;
                sr += plane[i_add] as f64 - plane[i_sub] as f64;
                sg += plane[i_add + 1] as f64 - plane[i_sub + 1] as f64;
                sb += plane[i_add + 2] as f64 - plane[i_sub + 2] as f64;
                sa += plane[i_add + 3] as f64 - plane[i_sub + 3] as f64;
            }
        }
        // vertical: tmp -> plane
        for x in 0..w as i64 {
            crate::cancel_checkpoint();
            let (mut sr, mut sg, mut sb, mut sa) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
            for y in -rr..=rr {
                let i = ((clamp_i(y, 0, h as i64 - 1) * w as i64 + x) * 4) as usize;
                sr += tmp[i] as f64; sg += tmp[i + 1] as f64; sb += tmp[i + 2] as f64; sa += tmp[i + 3] as f64;
            }
            for y in 0..h as i64 {
                let o = ((y * w as i64 + x) * 4) as usize;
                plane[o] = (sr / win) as f32; plane[o + 1] = (sg / win) as f32; plane[o + 2] = (sb / win) as f32; plane[o + 3] = (sa / win) as f32;
                let i_add = (((h as i64 - 1).min(y + rr + 1) * w as i64 + x) * 4) as usize;
                let i_sub = ((0i64.max(y - rr) * w as i64 + x) * 4) as usize;
                sr += tmp[i_add] as f64 - tmp[i_sub] as f64;
                sg += tmp[i_add + 1] as f64 - tmp[i_sub + 1] as f64;
                sb += tmp[i_add + 2] as f64 - tmp[i_sub + 2] as f64;
                sa += tmp[i_add + 3] as f64 - tmp[i_sub + 3] as f64;
            }
        }
    }
}

/// motion-blur: the same shifted-copies sum (steps at 1px, edge clamp).
pub fn motion_blur_plane(plane: &mut [f32], w: usize, h: usize, angle: f64, distance: f64) {
    let rad = angle * std::f64::consts::PI / 180.0;
    let dx = rad.cos();
    let dy = -rad.sin(); // screen y grows downward
    let steps = (distance.round() as i64).max(1);
    let mut acc = vec![0.0f32; w * h * 4];
    let wt = 1.0 / steps as f64;
    for s in 0..steps {
        let t = s as f64 - (steps - 1) as f64 / 2.0;
        // JS Math.round: half toward +infinity (dx*t / dy*t go negative at
        // steep angles; f64::round would take the other half)
        let ox = crate::stroke::js_round(dx * t);
        let oy = crate::stroke::js_round(dy * t);
        for y in 0..h as i64 {
            crate::cancel_checkpoint();
            let sy = clamp_i(y + oy as i64, 0, h as i64 - 1);
            for x in 0..w as i64 {
                let sx = clamp_i(x + ox as i64, 0, w as i64 - 1);
                let si = ((sy * w as i64 + sx) * 4) as usize;
                let o = ((y * w as i64 + x) * 4) as usize;
                acc[o] += ((plane[si] as f64) * wt) as f32;
                acc[o + 1] += ((plane[si + 1] as f64) * wt) as f32;
                acc[o + 2] += ((plane[si + 2] as f64) * wt) as f32;
                acc[o + 3] += ((plane[si + 3] as f64) * wt) as f32;
            }
        }
    }
    plane.copy_from_slice(&acc);
}

/// unsharp mask: orig + amount·(orig − blurred); RGB clamps to the pixel's
/// alpha (the premultiplied invariant — the 8-bit path's 0..255 clamp).
pub fn sharpen_plane(plane: &mut [f32], w: usize, h: usize, radius: f64, amount: f64) {
    let mut blurred = plane.to_vec();
    box_blur3_plane(&mut blurred, w, h, (radius.round() as f64).max(1.0));
    let k = amount / 100.0;
    let n = w * h;
    for p in 0..n {
        let i = p * 4;
        let a = plane[i + 3] as f64;
        for c in 0..3 {
            let v = plane[i + c] as f64 + ((plane[i + c] as f64) - blurred[i + c] as f64) * k;
            plane[i + c] = (if v < 0.0 { 0.0 } else if v > a { a } else { v }) as f32;
        }
    }
}

// ---- wave.ts, verbatim — PS Wave --------------------------------------
// N seeded generators displacing x along y and y along x, averaged; the
// same integer hash both engines run, so a seed displaces identically.

fn wave_hash01(x: i32, y: i32, c: u32, seed: u32) -> f64 {
    let mut h = (x as u32).wrapping_mul(0x8da6_b343)
        ^ (y as u32).wrapping_mul(0xd816_3841)
        ^ c.wrapping_mul(0xcb1a_b31f)
        ^ seed.wrapping_mul(0x9e37_79b9);
    h ^= h >> 16;
    h = h.wrapping_mul(0x7feb_352d);
    h ^= h >> 15;
    h = h.wrapping_mul(0x846c_a68b);
    h ^= h >> 16;
    (h >> 8) as f64 / 16777216.0
}

fn wave_shape(kind: &str, phase: f64) -> f64 {
    if kind == "sine" { return phase.sin(); }
    let tau = std::f64::consts::TAU;
    let p = ((phase % tau) + tau) % tau / tau;
    if kind == "triangle" { return 1.0 - 4.0 * (p - 0.5).abs(); }
    if p < 0.5 { 1.0 } else { -1.0 }
}

pub fn wave_plane(plane: &mut [f32], w: usize, h: usize, adj: &serde_json::Value) {
    let tau = std::f64::consts::TAU;
    let n = (adj.get("generators").and_then(|v| v.as_f64()).unwrap_or(4.0).round() as i64).clamp(1, 64) as usize;
    let pair = |key: &str| -> (f64, f64) {
        let a = adj.get(key).and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let get = |i: usize| a.get(i).and_then(|v| v.as_f64()).unwrap_or(0.0);
        (get(0), get(1))
    };
    let wl = pair("wavelength");
    let am = pair("amplitude");
    let lerp = |ab: (f64, f64), t: f64| ab.0 + (ab.1 - ab.0).max(0.0) * t;
    let seed = adj.get("seed").and_then(|v| v.as_u64()).unwrap_or(7) as u32;
    let kind = adj.get("shape").and_then(|v| v.as_str()).unwrap_or("sine").to_string();
    let edge = adj.get("undefinedAreas").and_then(|v| v.as_str()).unwrap_or("clamp").to_string();
    let mut gens: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(n);
    for i in 0..n {
        let r = |k: u32| wave_hash01(i as i32, k as i32, 7, seed);
        gens.push((
            1.0f64.max(lerp(wl, r(1))),
            lerp(am, r(2)),
            r(3) * tau,
            r(4) * tau,
        ));
    }
    let src = plane.to_vec();
    for y in 0..h {
        for x in 0..w {
            let mut dx = 0.0f64;
            let mut dy = 0.0f64;
            for &(len, amp, p1, p2) in &gens {
                dx += amp * wave_shape(&kind, tau * y as f64 / len + p1);
                dy += amp * wave_shape(&kind, tau * x as f64 / len + p2);
            }
            let sx = (x as f64 + dx / n as f64).round();
            let sy = (y as f64 + dy / n as f64).round();
            let o = (y * w + x) * 4;
            let (cx, cy) = if sx < 0.0 || sy < 0.0 || sx >= w as f64 || sy >= h as f64 {
                if edge == "transparent" {
                    for cc in 0..4 { plane[o + cc] = 0.0; }
                    continue;
                }
                let cx = if edge == "wrap" { ((sx as i64).rem_euclid(w as i64)) as usize } else { (sx as i64).clamp(0, w as i64 - 1) as usize };
                let cy = if edge == "wrap" { ((sy as i64).rem_euclid(h as i64)) as usize } else { (sy as i64).clamp(0, h as i64 - 1) as usize };
                (cx, cy)
            } else {
                (sx as usize, sy as usize)
            };
            let j = (cy * w + cx) * 4;
            plane[o] = src[j];
            plane[o + 1] = src[j + 1];
            plane[o + 2] = src[j + 2];
            plane[o + 3] = src[j + 3];
        }
    }
}
