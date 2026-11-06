// Lens Effects (R4.2) — a verbatim port of src/lens-effects.ts (itself a CPU
// port of Compositor's LensOptics, MIT). All planes are Float32Array in the
// TS: f32 stores everywhere, f64 arithmetic between them. Math.hypot is V8's
// Kahan form (crate::js_hypot) — it feeds blur radii and coverage tests.

type Plane = Vec<f32>;
type Planes = [Plane; 3];

/// [Plane; 3] has no .map — the port's stand-in for the TS's array map.
fn map_planes(p: &Planes, f: impl Fn(&Plane) -> Plane) -> Planes {
    [f(&p[0]), f(&p[1]), f(&p[2])]
}

#[inline]
fn clampf(v: f64, lo: f64, hi: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        lo.max(hi.min(v))
    } else {
        fallback
    }
}

fn srgb_to_linear(c: f64) -> f64 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}
fn linear_to_srgb(l: f64) -> f64 {
    if l <= 0.0 {
        0.0
    } else if l >= 1.0 {
        1.0
    } else if l <= 0.0031308 {
        l * 12.92
    } else {
        1.055 * l.powf(1.0 / 2.4) - 0.055
    }
}

/// Piecewise-linear tone curve through sorted control points.
fn curve_at(points: &[(f64, f64)], x: f64) -> f64 {
    if x <= points[0].0 {
        return points[0].1;
    }
    for i in 1..points.len() {
        if x <= points[i].0 {
            let (x0, y0) = points[i - 1];
            let (x1, y1) = points[i];
            return y0 + (y1 - y0) * ((x - x0) / (x1 - x0).max(1e-9));
        }
    }
    points[points.len() - 1].1
}

/// Separable gaussian, clamped edges; σ > 8 goes through a 1/k proxy.
fn blur(plane: &mut Plane, w: usize, h: usize, sx: f64, sy: f64) {
    if sx <= 0.05 && sy <= 0.05 {
        return;
    }
    let k = (((sx.max(sy)) / 8.0).floor() as usize).max(1);
    if k > 1 {
        let w2 = (((w as f64) / k as f64).ceil() as usize).max(1);
        let h2 = (((h as f64) / k as f64).ceil() as usize).max(1);
        let mut small = vec![0.0f32; w2 * h2];
        resample(plane, w, h, &mut small, w2, h2);
        blur1d(&mut small, w2, h2, sx / k as f64, true);
        blur1d(&mut small, w2, h2, sy / k as f64, false);
        let mut back = vec![0.0f32; w * h];
        resample(&mut small, w2, h2, &mut back, w, h);
        *plane = back;
        return;
    }
    blur1d(plane, w, h, sx, true);
    blur1d(plane, w, h, sy, false);
}

fn blur1d(plane: &mut Plane, w: usize, h: usize, sigma: f64, horizontal: bool) {
    if sigma <= 0.05 {
        return;
    }
    let radius = ((sigma * 3.0).ceil() as usize).clamp(1, 512);
    let mut weights = vec![0.0f32; radius + 1];
    let mut sum = 0.0f64;
    for (i, wi) in weights.iter_mut().enumerate() {
        *wi = (-(i as f64 * i as f64) / (2.0 * sigma * sigma)).exp() as f32;
        sum += *wi as f64;
    }
    let norm = 1.0 / (2.0 * sum - weights[0] as f64);
    for wi in weights.iter_mut() {
        *wi = (*wi as f64 * norm) as f32;
    }
    let len = if horizontal { w } else { h };
    let other = if horizontal { h } else { w };
    let mut tmp = vec![0.0f32; len];
    for o in 0..other {
        for i in 0..len {
            let mut acc = 0.0f64;
            for d in -(radius as i64)..=(radius as i64) {
                let j = ((i as i64 + d).clamp(0, len as i64 - 1)) as usize;
                let v = if horizontal { plane[o * w + j] } else { plane[j * h + o] };
                acc += weights[d.unsigned_abs() as usize] as f64 * v as f64;
            }
            tmp[i] = acc as f32;
        }
        for (i, t) in tmp.iter().enumerate() {
            if horizontal {
                plane[o * w + i] = *t;
            } else {
                plane[i * h + o] = *t;
            }
        }
    }
}

/// Bilinear resample (shrink blur proxies and grow them back).
fn resample(src: &Plane, sw: usize, sh: usize, dst: &mut Plane, dw: usize, dh: usize) {
    for y in 0..dh {
        let fy = (y as f64 + 0.5) * sh as f64 / dh as f64 - 0.5;
        let y0 = (fy.floor().clamp(0.0, sh as f64 - 1.0)) as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let wy = (fy - y0 as f64).clamp(0.0, 1.0).max(0.0);
        for x in 0..dw {
            let fx = (x as f64 + 0.5) * sw as f64 / dw as f64 - 0.5;
            let x0 = (fx.floor().clamp(0.0, sw as f64 - 1.0)) as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let wx = (fx - x0 as f64).clamp(0.0, 1.0).max(0.0);
            let a = src[y0 * sw + x0] as f64 * (1.0 - wx) + src[y0 * sw + x1] as f64 * wx;
            let b = src[y1 * sw + x0] as f64 * (1.0 - wx) + src[y1 * sw + x1] as f64 * wx;
            dst[y * dw + x] = (a * (1.0 - wy) + b * wy) as f32;
        }
    }
}

/// Rectangle min/max morphology, separable, O(n) monotonic deque.
fn morph(plane: &mut Plane, w: usize, h: usize, kw: usize, kh: usize, max: bool) {
    if kw > 1 {
        morph1d(plane, w, h, kw, true, max);
    }
    if kh > 1 {
        morph1d(plane, w, h, kh, false, max);
    }
}

fn morph1d(plane: &mut Plane, w: usize, h: usize, k: usize, horizontal: bool, max: bool) {
    let len = if horizontal { w } else { h };
    let other = if horizontal { h } else { w };
    let half = ((k - 1) >> 1) as i64;
    let mut dq = vec![0usize; len];
    let mut tmp = vec![0.0f32; len];
    for o in 0..other {
        let at = |plane: &Plane, i: usize| -> f32 {
            if horizontal {
                plane[o * w + i]
            } else {
                plane[i * h + o]
            }
        };
        let mut head = 0usize;
        let mut tail = 0usize;
        for i in 0..len {
            while tail > head
                && (if max {
                    at(plane, i) >= at(plane, dq[tail - 1])
                } else {
                    at(plane, i) <= at(plane, dq[tail - 1])
                })
            {
                tail -= 1;
            }
            dq[tail] = i;
            tail += 1;
            if (dq[head] as i64) < i as i64 - half {
                head += 1;
            }
            tmp[i] = at(plane, dq[head]);
        }
        for (i, t) in tmp.iter().enumerate() {
            if horizontal {
                plane[o * w + i] = *t;
            } else {
                plane[i * h + o] = *t;
            }
        }
    }
}

/// Rotation about the center, bilinear, same-size buffer.
fn rotate_plane(src: &Plane, w: usize, h: usize, theta: f64, dst: &mut Plane) {
    let cos = theta.cos();
    let sin = theta.sin();
    let cx = w as f64 / 2.0;
    let cy = h as f64 / 2.0;
    let at = |src: &Plane, xx: i64, yy: i64| -> f32 {
        src[(yy.clamp(0, h as i64 - 1) as usize) * w + (xx.clamp(0, w as i64 - 1) as usize)]
    };
    for y in 0..h {
        for x in 0..w {
            let dx = x as f64 - cx;
            let dy = y as f64 - cy;
            let sx = cx + dx * cos + dy * sin;
            let sy = cy - dx * sin + dy * cos;
            let x0 = sx.floor() as i64;
            let y0 = sy.floor() as i64;
            let fx = sx - x0 as f64;
            let fy = sy - y0 as f64;
            dst[y * w + x] = (at(src, x0, y0) as f64 * (1.0 - fx) * (1.0 - fy)
                + at(src, x0 + 1, y0) as f64 * fx * (1.0 - fy)
                + at(src, x0, y0 + 1) as f64 * (1.0 - fx) * fy
                + at(src, x0 + 1, y0 + 1) as f64 * fx * fy) as f32;
        }
    }
}

/// Subpixel translate by (dx, dy), bilinear, clamped edges.
fn translate_plane(src: &Plane, w: usize, h: usize, dx: f64, dy: f64, dst: &mut Plane) {
    let at = |src: &Plane, xx: i64, yy: i64| -> f32 {
        src[(yy.clamp(0, h as i64 - 1) as usize) * w + (xx.clamp(0, w as i64 - 1) as usize)]
    };
    for y in 0..h {
        let sy = y as f64 - dy;
        let y0 = sy.floor() as i64;
        let fy = sy - y0 as f64;
        for x in 0..w {
            let sx = x as f64 - dx;
            let x0 = sx.floor() as i64;
            let fx = sx - x0 as f64;
            dst[y * w + x] = (at(src, x0, y0) as f64 * (1.0 - fx) * (1.0 - fy)
                + at(src, x0 + 1, y0) as f64 * fx * (1.0 - fy)
                + at(src, x0, y0 + 1) as f64 * (1.0 - fx) * fy
                + at(src, x0 + 1, y0 + 1) as f64 * fx * fy) as f32;
        }
    }
}

/// Light compressed smoothly toward `limit` (their softClip's fixed curve).
fn soft_clip(plane: &mut Plane, limit: f64) {
    let curve: &[(f64, f64)] = &[(0.0, 0.0), (0.0625, 0.224), (0.125, 0.398), (0.25, 0.638), (1.0, 1.0)];
    let scale = 1.0 / (4.0 * limit);
    for v in plane.iter_mut() {
        *v = (curve_at(curve, (*v as f64 * scale).min(1.0)) * limit) as f32;
    }
}

/// How far each pixel is above `t` in brightness, 0..1, as a mask.
fn brightness_above(img: &Planes, t: f64, _w: usize, _h: usize) -> Plane {
    let tt = t.clamp(0.0, 0.95);
    let k = 1.0 - tt;
    let curve: Vec<(f64, f64)> = vec![
        (0.0, 0.0),
        (tt, 0.0),
        (tt + k * 0.4, 0.25),
        (tt + k * 0.75, 0.7),
        (1.0, 1.0),
    ];
    let mut mask = vec![0.0f32; img[0].len()];
    for (p, m) in mask.iter_mut().enumerate() {
        let luma = 0.2126 * img[0][p] as f64 + 0.7152 * img[1][p] as f64 + 0.0722 * img[2][p] as f64;
        *m = curve_at(&curve, luma) as f32;
    }
    mask
}

/// The light brighter than `threshold`, in linear light, fading in above.
fn highlights(img: &Planes, t: f64, w: usize, h: usize) -> Planes {
    let mask = brightness_above(img, t, w, h);
    map_planes(img, |ch| {
        let mut out = vec![0.0f32; ch.len()];
        for (o, (v, m)) in out.iter_mut().zip(ch.iter().zip(mask.iter())) {
            *o = (*v as f64 * *m as f64) as f32;
        }
        out
    })
}

/// The lights a flare or starburst is made from (threshold past 0.95: how
/// big and solid a bright spot is, against the picture's own peak).
fn sources(img: &Planes, w: usize, h: usize, side: f64, threshold: f64) -> Planes {
    let t = threshold / 100.0;
    if t <= 0.95 {
        return highlights(img, t, w, h);
    }
    let density = ((t - 0.95) / 0.05).min(1.0);
    let lit = brightness_above(img, 0.95, w, h);
    let mut around = lit.clone();
    blur(&mut around, w, h, side * 0.03 * density, side * 0.03 * density);
    let mut peak = 0.0f64;
    for v in around.iter() {
        peak = peak.max(*v as f64);
    }
    if peak <= 0.001 {
        return highlights(img, 0.95, w, h);
    }
    let cut = 0.25 + 0.6 * density;
    let soft = 0.05;
    let curve: Vec<(f64, f64)> = vec![
        (0.0, 0.0),
        ((cut - soft).max(0.0), 0.0),
        (cut, 0.5),
        (cut + soft, 1.0),
        (1.0, 1.0),
    ];
    let mut whole = vec![0.0f32; around.len()];
    for (o, v) in whole.iter_mut().zip(around.iter()) {
        *o = curve_at(&curve, (*v as f64 / peak).min(1.0)) as f32;
    }
    let r = ((side * 0.03 * density).round() as usize).max(1);
    morph(&mut whole, w, h, 2 * r + 1, 2 * r + 1, true);
    let mut out: Planes = [vec![0.0f32; img[0].len()], vec![0.0f32; img[0].len()], vec![0.0f32; img[0].len()]];
    for (c, ch) in img.iter().enumerate() {
        for (o, (v, (l, wh))) in out[c].iter_mut().zip(ch.iter().zip(lit.iter().zip(whole.iter()))) {
            *o = (*v as f64 * *l as f64 * *wh as f64) as f32;
        }
    }
    out
}

/// Only the lights shorter than `height` px (top-hat).
fn compact(light: &Planes, w: usize, h: usize, height: f64) -> Planes {
    let size = (height.round() as usize).max(3) | 1;
    map_planes(light, |ch| {
        let mut opened = ch.clone();
        morph(&mut opened, w, h, 1, size, false);
        morph(&mut opened, w, h, size, 1, true);
        let mut out = vec![0.0f32; ch.len()];
        for (o, (v, op)) in out.iter_mut().zip(ch.iter().zip(opened.iter())) {
            *o = (*v as f64 - *op as f64).max(0.0) as f32;
        }
        out
    })
}

/// Streak: blur σx=along / σy=across after an optional horizontal spread.
fn streak(img: &Planes, w: usize, h: usize, angle: f64, along: f64, across: f64, spread: f64) -> Planes {
    let mut work: Vec<Plane> = img.to_vec();
    if angle != 0.0 {
        work = img
            .iter()
            .map(|ch| {
                let mut t = vec![0.0f32; ch.len()];
                rotate_plane(ch, w, h, -angle, &mut t);
                t
            })
            .collect();
    }
    let acr = across.max(0.5);
    let out: Vec<Plane> = work
        .iter()
        .map(|ch| {
            let mut o = ch.clone();
            if spread >= 3.0 {
                let kw = ((spread.round() as usize).min(301)) | 1;
                morph(&mut o, w, h, kw, 1, true);
            }
            blur(&mut o, w, h, along.max(acr), acr);
            o
        })
        .collect();
    if angle == 0.0 {
        return [out[0].clone(), out[1].clone(), out[2].clone()];
    }
    let mut back_out = Vec::with_capacity(3);
    for ch in &out {
        let mut t = vec![0.0f32; ch.len()];
        rotate_plane(ch, w, h, angle, &mut t);
        back_out.push(t);
    }
    [back_out[0].clone(), back_out[1].clone(), back_out[2].clone()]
}

// ── the effect parameters (normalized) ─────────────────────────────────────

struct Params {
    threshold: f64,
    flare_amount: f64,
    flare_length: f64,
    flare_blue: f64,
    star_amount: f64,
    star_length: f64,
    star_points: f64,
    star_angle: f64,
    mist_strength: f64,
    mist_size: f64,
    prism_amount: f64,
    prism_copies: f64,
    prism_offset: f64,
    prism_angle: f64,
    prism_both_ways: bool,
    prism_blur: f64,
    prism_fringe: f64,
    bokeh_radius: f64,
    bokeh_brightness: f64,
    bokeh_ring: f64,
    bokeh_shape: String,
    volumetric_amount: f64,
    volumetric_decay: f64,
    volumetric_length: f64,
    volumetric_x: f64,
    volumetric_y: f64,
}

fn f_of(adj: &serde_json::Value, k: &str) -> f64 {
    adj.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0)
}

fn normalized(adj: &serde_json::Value) -> Params {
    let points = [4.0, 6.0, 8.0, 12.0, 14.0];
    Params {
        threshold: clampf(f_of(adj, "threshold"), 50.0, 100.0, 90.0),
        flare_amount: clampf(f_of(adj, "flareAmount"), 0.0, 100.0, 50.0),
        flare_length: clampf(f_of(adj, "flareLength"), 1.0, 100.0, 60.0),
        flare_blue: clampf(f_of(adj, "flareBlue"), 0.0, 100.0, 80.0),
        star_amount: clampf(f_of(adj, "starAmount"), 0.0, 100.0, 50.0),
        star_length: clampf(f_of(adj, "starLength"), 2.0, 40.0, 12.0),
        star_points: if points.contains(&f_of(adj, "starPoints")) {
            f_of(adj, "starPoints")
        } else {
            6.0
        },
        star_angle: clampf(f_of(adj, "starAngle"), -180.0, 180.0, 15.0),
        mist_strength: clampf(f_of(adj, "mistStrength"), 0.0, 100.0, 50.0),
        mist_size: clampf(f_of(adj, "mistSize"), 0.0, 100.0, 30.0),
        prism_amount: clampf(f_of(adj, "prismAmount"), 0.0, 100.0, 80.0),
        prism_copies: clampf(f_of(adj, "prismCopies"), 1.0, 8.0, 5.0).round(),
        prism_offset: clampf(f_of(adj, "prismOffset"), 0.0, 50.0, 6.0),
        prism_angle: clampf(f_of(adj, "prismAngle"), -180.0, 180.0, 180.0),
        prism_both_ways: adj.get("prismBothWays").and_then(|v| v.as_bool()).unwrap_or(false),
        prism_blur: clampf(f_of(adj, "prismBlur"), 0.0, 100.0, 0.0),
        prism_fringe: clampf(f_of(adj, "prismFringe"), 0.0, 100.0, 30.0),
        bokeh_radius: clampf(f_of(adj, "bokehRadius"), 0.5, 6.0, 2.0),
        bokeh_brightness: clampf(f_of(adj, "bokehBrightness"), 0.0, 100.0, 50.0),
        bokeh_ring: clampf(f_of(adj, "bokehRing"), 0.0, 100.0, 100.0),
        bokeh_shape: adj
            .get("bokehShape")
            .and_then(|v| v.as_str())
            .unwrap_or("round")
            .to_string(),
        volumetric_amount: clampf(f_of(adj, "volumetricAmount"), 0.0, 100.0, 60.0),
        volumetric_decay: clampf(f_of(adj, "volumetricDecay"), 0.0, 100.0, 70.0),
        volumetric_length: clampf(f_of(adj, "volumetricLength"), 1.0, 100.0, 45.0),
        volumetric_x: {
            let v = adj.get("volumetricX").and_then(|x| x.as_f64());
            match v {
                Some(x) if x.is_finite() => x,
                _ => -1.0,
            }
        },
        volumetric_y: {
            let v = adj.get("volumetricY").and_then(|x| x.as_f64());
            match v {
                Some(x) if x.is_finite() => x,
                _ => -1.0,
            }
        },
    }
}

/// In-place lens effect on straight RGBA8 (alpha untouched).
pub fn apply_lens_effect(data: &mut [u8], w: usize, h: usize, adj: &serde_json::Value) {
    let side = w.max(h) as f64;
    let n = w * h;
    let mut img: Planes = [vec![0.0f32; n], vec![0.0f32; n], vec![0.0f32; n]];
    for (p, i) in data.chunks_exact(4).enumerate() {
        img[0][p] = srgb_to_linear(i[0] as f64 / 255.0) as f32;
        img[1][p] = srgb_to_linear(i[1] as f64 / 255.0) as f32;
        img[2][p] = srgb_to_linear(i[2] as f64 / 255.0) as f32;
    }
    let effect = adj.get("effect").and_then(|v| v.as_str()).unwrap_or("bokeh");
    let out = match effect {
        "anamorphic" => anamorphic(&img, w, h, side, adj),
        "starburst" => starburst(&img, w, h, side, adj),
        "mist" => mist(&img, w, h, side, adj),
        "prism" => prism(&img, w, h, side, adj),
        "volumetric" => volumetric(&img, w, h, side, adj),
        _ => bokeh(&img, w, h, side, adj),
    };
    for (i, p) in data.chunks_exact_mut(4).enumerate() {
        p[0] = crate::ties_even_u8_f64(linear_to_srgb(out[0][i] as f64) * 255.0);
        p[1] = crate::ties_even_u8_f64(linear_to_srgb(out[1][i] as f64) * 255.0);
        p[2] = crate::ties_even_u8_f64(linear_to_srgb(out[2][i] as f64) * 255.0);
    }
}

fn anamorphic(img: &Planes, w: usize, h: usize, side: f64, adj: &serde_json::Value) -> Planes {
    let a = normalized(adj);
    let reach = side * a.flare_length / 100.0;
    let thin = (side * 0.0008).max(0.5);
    let amount = a.flare_amount / 50.0;
    let blue = a.flare_blue / 100.0;
    let src = sources(img, w, h, side, a.threshold);
    // the TS blurs `src` in place
    let mut src = src;
    for ch in src.iter_mut() {
        blur(ch, w, h, side * 0.004, side * 0.004);
    }
    let lifted: Vec<Plane> = src
        .iter()
        .map(|ch| {
            ch.iter()
                .map(|v| (*v as f64 + 0.12) as f32)
                .collect()
        })
        .collect();
    let boosted: Vec<Plane> = src
        .iter()
        .zip(lifted.iter())
        .map(|(ch, l)| {
            ch.iter()
                .zip(l.iter())
                .map(|(v, lv)| (*v as f64 * *lv as f64 * 1.6) as f32)
                .collect()
        })
        .collect();
    let line_sources = compact(&[boosted[0].clone(), boosted[1].clone(), boosted[2].clone()], w, h, side * 0.012);
    let lengths = [1.0 - 0.7 * blue, 1.0 - 0.4 * blue, 1.0];
    let coat = [1.0 - blue * 0.9, 1.0 - blue * 0.62, 1.0];
    let mut flare: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
    for c in 0..3 {
        let mut line = streak(&line_sources, w, h, 0.0, reach * lengths[c], thin, 0.0)[c].clone();
        for v in line.iter_mut() {
            *v = (*v as f64 * 4.0 * amount) as f32;
        }
        soft_clip(&mut line, 0.6);
        let mut band = vec![0.0f32; w * h];
        for (fraction, weight) in [(0.08f64, 0.8f64), (0.3, 0.35), (0.9, 0.15)] {
            let along = reach * fraction * lengths[c];
            let gain = weight * (along / (side * 0.08)).sqrt() * amount;
            let st = streak(&[boosted[0].clone(), boosted[1].clone(), boosted[2].clone()], w, h, 0.0, along, side * 0.006, 0.0)[c].clone();
            for (b, s) in band.iter_mut().zip(st.iter()) {
                *b = (*b as f64 + *s as f64 * gain) as f32;
            }
        }
        soft_clip(&mut band, 0.7);
        for p in 0..line.len() {
            flare[c][p] = (line[p] as f64 * coat[c] + band[p] as f64 * coat[c]) as f32;
        }
    }
    let core = streak(&[boosted[0].clone(), boosted[1].clone(), boosted[2].clone()], w, h, 0.0, side * 0.015, thin * 3.0, 0.0);
    let veil: Vec<Plane> = boosted
        .iter()
        .map(|ch| {
            let mut o = ch.clone();
            blur(&mut o, w, h, side * 0.04, side * 0.04);
            o
        })
        .collect();
    for c in 0..3 {
        let veil_gain = if c == 2 { 0.5 * amount } else { 0.5 * amount * coat[c] };
        for p in 0..flare[c].len() {
            flare[c][p] = (flare[c][p] as f64 + core[c][p] as f64 * 1.2 * amount + veil[c][p] as f64 * veil_gain) as f32;
        }
    }
    let mut out: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
    for c in 0..3 {
        for p in 0..out[c].len() {
            out[c][p] = (flare[c][p] as f64 + img[c][p] as f64) as f32;
        }
    }
    out
}

fn starburst(img: &Planes, w: usize, h: usize, side: f64, adj: &serde_json::Value) -> Planes {
    let a = normalized(adj);
    let light = sources(img, w, h, side, a.threshold);
    let reach = side * a.star_length / 100.0;
    let thin = (side * 0.0006).max(0.5);
    let spokes = (a.star_points / 2.0).max(1.0);
    let mut rays: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
    for spoke in 0..spokes as usize {
        let theta = a.star_angle * std::f64::consts::PI / 180.0 + spoke as f64 * std::f64::consts::PI / spokes;
        let turned: Vec<Plane> = light
            .iter()
            .map(|ch| {
                let mut t = vec![0.0f32; ch.len()];
                rotate_plane(ch, w, h, -theta, &mut t);
                t
            })
            .collect();
        let mut spikes: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
        for (fraction, weight) in [(0.04f64, 1.8f64), (0.12, 0.9), (0.35, 0.35), (1.0, 0.1)] {
            // each light drawn out along the spike first
            let width = (thin * 2.0).max(reach * fraction) * 0.8;
            let spread: Vec<Plane> = if width >= 3.0 {
                turned
                    .iter()
                    .map(|ch| {
                        let mut o = ch.clone();
                        morph(&mut o, w, h, ((width.round() as usize).min(301)) | 1, 1, true);
                        o
                    })
                    .collect()
            } else {
                turned.to_vec()
            };
            let gain = weight * a.star_amount / 50.0;
            for c in 0..3 {
                let stretch = match c {
                    0 => 1.0,
                    1 => 0.9,
                    _ => 0.8,
                };
                let along = (thin * 2.0).max(reach * fraction * stretch);
                let st = streak(&[spread[0].clone(), spread[1].clone(), spread[2].clone()], w, h, 0.0, along, thin, 0.0)[c].clone();
                for (s, v) in spikes[c].iter_mut().zip(st.iter()) {
                    *s = (*s as f64 + *v as f64 * gain) as f32;
                }
            }
        }
        for c in 0..3 {
            let mut back = vec![0.0f32; spikes[c].len()];
            rotate_plane(&spikes[c], w, h, theta, &mut back);
            for (r, b) in rays[c].iter_mut().zip(back.iter()) {
                *r = (*r as f64 + *b as f64) as f32;
            }
        }
    }
    let mut out: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
    for c in 0..3 {
        for p in 0..out[c].len() {
            out[c][p] = (rays[c][p] as f64 + img[c][p] as f64) as f32;
        }
    }
    out
}

fn mist(img: &Planes, w: usize, h: usize, side: f64, adj: &serde_json::Value) -> Planes {
    let a = normalized(adj);
    let scale = side * (0.2 + a.mist_size / 100.0 * 1.8) / 100.0;
    let near: Vec<Plane> = img
        .iter()
        .map(|ch| {
            let mut o = ch.clone();
            blur(&mut o, w, h, scale * 0.6, scale * 0.6);
            o
        })
        .collect();
    let far: Vec<Plane> = img
        .iter()
        .map(|ch| {
            let mut o = ch.clone();
            blur(&mut o, w, h, scale * 4.0, scale * 4.0);
            o
        })
        .collect();
    let glow: Vec<Plane> = highlights(img, 0.75, w, h)
        .iter()
        .map(|ch| {
            let mut o = ch.clone();
            blur(&mut o, w, h, scale * 1.5, scale * 1.5);
            o
        })
        .collect();
    let strength = a.mist_strength / 100.0;
    let scatter = strength * 0.4;
    let mut out: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
    for c in 0..3 {
        for p in 0..out[c].len() {
            out[c][p] = (img[c][p] as f64 * (1.0 - scatter)
                + near[c][p] as f64 * (scatter * 0.6)
                + far[c][p] as f64 * (scatter * 0.4)
                + glow[c][p] as f64 * (strength * 0.35)) as f32;
        }
    }
    out
}

fn prism(img: &Planes, w: usize, h: usize, side: f64, adj: &serde_json::Value) -> Planes {
    let a = normalized(adj);
    let theta = a.prism_angle * std::f64::consts::PI / 180.0;
    let dx = theta.cos();
    let dy = theta.sin();
    let shift = side * a.prism_offset / 100.0;
    let fringe = side * a.prism_fringe / 10000.0;
    let ways: &[f64] = if a.prism_both_ways { &[1.0, -1.0] } else { &[1.0] };
    // farthest first, so each nearer copy shows over it
    let mut result: Planes = img.clone();
    let mut copy = a.prism_copies.round() as i64;
    while copy >= 1 {
        let mut ghost: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
        for way in ways {
            let step = shift * copy as f64 * way;
            let offsets = if fringe > 0.0 {
                [step + fringe, step, step - fringe]
            } else {
                [step, step, step]
            };
            for c in 0..3 {
                let mut moved = vec![0.0f32; w * h];
                translate_plane(&img[c], w, h, dx * offsets[c], dy * offsets[c], &mut moved);
                for (g, m) in ghost[c].iter_mut().zip(moved.iter()) {
                    *g = (*g as f64).max(*m as f64) as f32;
                }
            }
        }
        if a.prism_blur > 0.0 {
            let sigma = side * a.prism_blur / 10000.0 * copy as f64;
            for ch in ghost.iter_mut() {
                blur(ch, w, h, sigma, sigma);
            }
        }
        let fade = 0.78f64.powf(copy as f64 - 1.0) * a.prism_amount / 100.0;
        let mut next: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
        for c in 0..3 {
            for p in 0..next[c].len() {
                next[c][p] = ((ghost[c][p] as f64 * fade).max(result[c][p] as f64)) as f32;
            }
        }
        result = next;
        copy -= 1;
    }
    result
}

/// Hexagon "distance" (flat-sided aperture).
/// Volumetric light (mirror of src/lens-effects.ts volumetric): shafts of
/// haze lit where the straight line to the picture's own light passes
/// through bright regions — the radial-scatter march over the image's own
/// light mask on a downsampled proxy, tinted by the source's own color.
fn volumetric(img: &Planes, w: usize, h: usize, side: f64, adj: &serde_json::Value) -> Planes {
    let a = normalized(adj);
    let light = sources(img, w, h, side, a.threshold);
    let mut probe = light.clone();
    for ch in probe.iter_mut() {
        blur(ch, w, h, side * 0.02, side * 0.02);
    }
    let mut sw = 0.0f64;
    let mut sx = 0.0f64;
    let mut sy = 0.0f64;
    for y in 0..h {
        for x in 0..w {
            let p = y * w + x;
            let wgt = 0.2126 * probe[0][p] as f64 + 0.7152 * probe[1][p] as f64 + 0.0722 * probe[2][p] as f64;
            if wgt > 0.0 {
                sw += wgt;
                sx += wgt * x as f64;
                sy += wgt * y as f64;
            }
        }
    }
    if sw <= 0.0 {
        // no light in the picture — no shafts to make
        return [img[0].clone(), img[1].clone(), img[2].clone()];
    }
    let lx = if a.volumetric_x >= 0.0 { a.volumetric_x * w as f64 } else { sx / sw };
    let ly = if a.volumetric_y >= 0.0 { a.volumetric_y * h as f64 } else { sy / sw };
    let mut mask = vec![0.0f32; w * h];
    let mut tr = 0.0f64;
    let mut tg = 0.0f64;
    let mut tb = 0.0f64;
    let mut tw = 0.0f64;
    for p in 0..mask.len() {
        mask[p] = 0.2126 * light[0][p] + 0.7152 * light[1][p] + 0.0722 * light[2][p];
        if mask[p] > 0.05 {
            tr += light[0][p] as f64;
            tg += light[1][p] as f64;
            tb += light[2][p] as f64;
            tw += 1.0;
        }
    }
    let tint = if tw > 0.0 {
        [tr / tw / 0.7, tg / tw / 0.7, tb / tw / 0.7]
    } else {
        [1.0, 1.0, 1.0]
    };
    let k = ((side / 420.0).ceil() as usize).max(1);
    let w2 = ((w as f64 / k as f64).ceil() as usize).max(1);
    let h2 = ((h as f64 / k as f64).ceil() as usize).max(1);
    let mut mask2 = vec![0.0f32; w2 * h2];
    resample(&mask, w, h, &mut mask2, w2, h2);
    let lx2 = lx / k as f64;
    let ly2 = ly / k as f64;
    let reach = side * a.volumetric_length / 100.0 / k as f64;
    let t_steps = 32usize;
    let decay = 1.0 - 0.55 * (a.volumetric_decay / 100.0);
    let mut norm = 0.0f64;
    for i in 0..t_steps {
        norm += decay.powi(i as i32);
    }
    let mut shafts = vec![0.0f32; w2 * h2];
    for y in 0..h2 {
        for x in 0..w2 {
            let dx = lx2 - x as f64;
            let dy = ly2 - y as f64;
            let dist = crate::js_hypot(dx, dy);
            let ux = if dist > 0.5 { dx / dist } else { 0.0 };
            let uy = if dist > 0.5 { dy / dist } else { 0.0 };
            let mut acc = 0.0f64;
            for i in 0..t_steps {
                let step = dist.min(((i + 1) as f64 / t_steps as f64) * reach);
                let sxp = ((x as f64 + ux * step).round() as i64).clamp(0, w2 as i64 - 1) as usize;
                let syp = ((y as f64 + uy * step).round() as i64).clamp(0, h2 as i64 - 1) as usize;
                acc += mask2[syp * w2 + sxp] as f64 * decay.powi(i as i32);
                if step >= dist {
                    break;
                }
            }
            shafts[y * w2 + x] = (acc / norm) as f32;
        }
    }
    let mut back = vec![0.0f32; w * h];
    resample(&shafts, w2, h2, &mut back, w, h);
    soft_clip(&mut back, 0.7);
    let amount = a.volumetric_amount / 100.0;
    let mut o: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
    for c in 0..3 {
        let tc = tint[c].clamp(0.0, 1.5);
        for p in 0..o[c].len() {
            o[c][p] = (img[c][p] as f64 + back[p] as f64 * amount * tc * 1.5) as f32;
        }
    }
    o
}

fn hex_dist(x: f64, y: f64) -> f64 {
    x.abs().max(y.abs().max((x * 0.866 + y * 0.5).abs()).max((x * 0.866 - y * 0.5).abs()))
}

fn bokeh(img: &Planes, w: usize, h: usize, side: f64, adj: &serde_json::Value) -> Planes {
    let a = normalized(adj);
    let radius = (side * a.bokeh_radius / 100.0).max(1.0);
    let k = ((radius / 6.0).ceil() as usize).max(1);
    let w2 = (((w as f64) / k as f64).ceil() as usize).max(1);
    let h2 = (((h as f64) / k as f64).ceil() as usize).max(1);
    let r2 = radius / k as f64;
    let ring = a.bokeh_ring / 100.0;
    // aperture kernel (unit shape × ring profile), supersampled ×3
    let kk_size = (r2.ceil() as usize).max(1);
    let kk = kk_size;
    let mut kern = vec![0.0f64; (2 * kk + 1) * (2 * kk + 1)];
    let mut ksum = 0.0f64;
    for ky in -(kk as i64)..=(kk as i64) {
        for kx in -(kk as i64)..=(kk as i64) {
            let mut cover = 0.0f64;
            for sy in 0..3 {
                for sx in 0..3 {
                    let px = kx as f64 + (sx as f64 - 1.0) / 3.0;
                    let py = ky as f64 + (sy as f64 - 1.0) / 3.0;
                    let d = crate::js_hypot(px, py) / r2;
                    let inside = if a.bokeh_shape == "hexagon" {
                        hex_dist(px / r2, py / r2) <= 1.0
                    } else if a.bokeh_shape == "oval" {
                        crate::js_hypot(px / r2, py / r2 / 1.35) <= 1.0
                    } else {
                        d <= 1.0
                    };
                    if inside {
                        cover += 1.0;
                    }
                }
            }
            let d = crate::js_hypot(kx as f64, ky as f64) / r2;
            let wt = (cover / 9.0) * (1.0 + ring * d.min(1.0).powf(4.0));
            kern[((ky + kk as i64) as usize) * (2 * kk + 1) + (kx + kk as i64) as usize] = wt;
            ksum += wt;
        }
    }
    if ksum > 0.0 {
        for v in kern.iter_mut() {
            *v /= ksum;
        }
    }
    let disc = |ch: &Plane| -> Plane {
        let mut small = vec![0.0f32; w2 * h2];
        resample(ch, w, h, &mut small, w2, h2);
        let mut out = vec![0.0f32; small.len()];
        let catseye = a.bokeh_shape == "cats-eye";
        let (fdx, fdy) = (w2 as f64 / 2.0, h2 as f64 / 2.0);
        for y in 0..h2 {
            for x in 0..w2 {
                let mut acc = 0.0f64;
                let mut scale = 1.0f64;
                if catseye {
                    let nx = (x as f64 - fdx) / fdx;
                    let ny = (y as f64 - fdy) / fdy;
                    scale = (0.25f64).max(1.0 - 0.75 * (nx * nx + ny * ny) * 0.8);
                }
                let kkk = ((kk as f64 * scale).round() as i64).max(1);
                for ky in -kkk..=kkk {
                    let yy = ((y as i64 + ky).clamp(0, h2 as i64 - 1)) as usize;
                    for kx in -kkk..=kkk {
                        let xx = ((x as i64 + kx).clamp(0, w2 as i64 - 1)) as usize;
                        // resample the kernel at the squeezed scale (nearest level)
                        let kx2 = (kx as f64 / scale).round() as i64;
                        let ky2 = (ky as f64 / scale).round() as i64;
                        let ki = ((ky2.clamp(-(kk as i64), kk as i64) + kk as i64) as usize) * (2 * kk + 1)
                            + (kx2.clamp(-(kk as i64), kk as i64) + kk as i64) as usize;
                        acc += small[yy * w2 + xx] as f64 * kern[ki] * (kkk as f64 / kk as f64);
                    }
                }
                out[y * w2 + x] = acc as f32;
            }
        }
        let mut back = vec![0.0f32; w * h];
        resample(&out, w2, h2, &mut back, w, h);
        back
    };
    // even at its least, lights open into clear discs
    let lights: Vec<Plane> = highlights(img, 0.8, w, h)
        .iter()
        .map(|ch| {
            ch.iter()
                .map(|v| (*v as f64 * (12.0 + a.bokeh_brightness * 0.7)) as f32)
                .collect()
        })
        .collect();
    let mut discs: Planes = [disc(&lights[0]), disc(&lights[1]), disc(&lights[2])];
    for ch in discs.iter_mut() {
        soft_clip(ch, 0.8);
    }
    let base: Planes = [disc(&img[0]), disc(&img[1]), disc(&img[2])];
    let mut out: Planes = [vec![0.0f32; w * h], vec![0.0f32; w * h], vec![0.0f32; w * h]];
    for c in 0..3 {
        for p in 0..out[c].len() {
            out[c][p] = (discs[c][p] as f64 + base[c][p] as f64) as f32;
        }
    }
    out
}
