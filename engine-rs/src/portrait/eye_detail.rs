//! Portrait eye detail: designed strokes on measured anchors.
//! Port of `src/paint/portrait-eye-detail.ts`.

use super::eye::{EyeRGB, PortraitEyeMeasure};
use super::fields::js_round;
use crate::field_strokes::Planned;
use crate::js_trig::{js_atan2, js_cos, js_sin};

type Pt = [f64; 2];
type Rgb = [f64; 3];

#[derive(Clone, Copy, Debug)]
pub struct CreaseParams {
    pub opacity: f64,
}
#[derive(Clone, Copy, Debug)]
pub struct BandParams {
    pub opacity: f64,
}
#[derive(Clone, Copy, Debug)]
pub struct LinerParams {
    pub swell: f64,
    pub wing: f64,
    pub opacity: f64,
}
#[derive(Clone, Copy, Debug)]
pub struct LashesParams {
    pub count: usize,
    pub inner: f64,
    pub outer: f64,
    pub curl: f64,
    pub opacity: f64,
    pub under: f64,
}
#[derive(Clone, Copy, Debug)]
pub struct CornerParams {
    pub shadow: f64,
    pub pink: f64,
}
#[derive(Clone, Copy, Debug)]
pub struct LowerParams {
    pub rim: f64,
    pub shadow: f64,
    pub lashes: f64,
}
#[derive(Clone, Copy, Debug)]
pub struct ScleraParams {
    pub shadow: f64,
}
#[derive(Clone, Copy, Debug)]
pub struct IrisParams {
    pub fibres: f64,
    pub ring: f64,
    pub collarette: f64,
    pub pupil: f64,
    pub glints: f64,
    pub bounce: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct PortraitEyeDetailParams {
    pub strength: f64,
    pub crease: Option<CreaseParams>,
    pub band: Option<BandParams>,
    pub liner: Option<LinerParams>,
    pub lashes: Option<LashesParams>,
    pub corner: CornerParams,
    pub lower: Option<LowerParams>,
    pub sclera: Option<ScleraParams>,
    pub iris: Option<IrisParams>,
    pub pupil_ratio: f64,
}

pub const EYE_DETAIL_DEFAULTS: PortraitEyeDetailParams = PortraitEyeDetailParams {
    strength: 1.0,
    crease: Some(CreaseParams { opacity: 0.42 }),
    band: Some(BandParams { opacity: 0.45 }),
    liner: Some(LinerParams { swell: 1.0, wing: 1.0, opacity: 0.7 }),
    lashes: Some(LashesParams { count: 16, inner: 0.3, outer: 0.58, curl: 1.0, opacity: 0.46, under: 0.6 }),
    corner: CornerParams { shadow: 0.7, pink: 1.0 },
    lower: Some(LowerParams { rim: 1.0, shadow: 1.0, lashes: 1.0 }),
    sclera: Some(ScleraParams { shadow: 1.0 }),
    iris: Some(IrisParams { fibres: 1.0, ring: 1.0, collarette: 1.0, pupil: 1.2, glints: 1.0, bounce: 1.0 }),
    pupil_ratio: 0.25,
};

struct Mulberry32(u32);
impl Mulberry32 {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6D2B_79F5);
        let a = self.0;
        let t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        let t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        let t = t ^ (t >> 14);
        (t as f64) / 4294967296.0
    }
}

fn mix_rgb(a: EyeRGB, b: Rgb, t: f64) -> Rgb {
    [
        js_round(a[0] + (b[0] - a[0]) * t),
        js_round(a[1] + (b[1] - a[1]) * t),
        js_round(a[2] + (b[2] - a[2]) * t),
    ]
}

fn clamp01(v: f64) -> f64 {
    v.clamp(0.0, 1.0)
}

pub fn design_portrait_eye(
    m: &PortraitEyeMeasure,
    inner_left: bool,
    p: &PortraitEyeDetailParams,
    seed: u32,
) -> (Vec<Planned>, Vec<String>) {
    let mut rnd = Mulberry32(seed);
    let mut strokes: Vec<Planned> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let c = m.colours;
    let strength = |o: f64| -> f64 { (o.min(1.0) * p.strength).clamp(0.0, 1.0) };
    let r = m.iris.r;
    let c_in = m.corners[if inner_left { 0 } else { 1 }];
    let c_out = m.corners[if inner_left { 1 } else { 0 }];
    let dir: f64 = if c_out.x > c_in.x { 1.0 } else { -1.0 };
    let span = {
        let s = (c_out.x - c_in.x).abs();
        if s == 0.0 { 1.0 } else { s }
    };
    let s_at = |x: f64| -> f64 { (x - c_in.x) / (c_out.x - c_in.x) };

    let col = |arr: &[f32], x: f64| -> f64 {
        let n = arr.len();
        let f = x - 0.5 - m.xa as f64;
        if n == 0 || arr[0].is_nan() {
            return f64::NAN;
        }
        if f <= 0.0 {
            return if n > 1 { arr[0] as f64 + (arr[1] as f64 - arr[0] as f64) * f } else { arr[0] as f64 };
        }
        if f >= (n - 1) as f64 {
            return arr[n - 1] as f64 + (arr[n - 1] as f64 - arr[n - 2] as f64) * (f - (n - 1) as f64);
        }
        let j = f.floor() as usize;
        let t = f - j as f64;
        arr[j] as f64 * (1.0 - t) + arr[j + 1] as f64 * t
    };
    let lid = |x: f64| -> f64 { col(&m.lid, x) };
    let lower = |x: f64| -> f64 { col(&m.lower, x) };
    let band_at = |x: f64| -> f64 {
        if x - 0.5 < m.xa as f64 + 0.5 || x - 0.5 > m.xa as f64 + m.band.len() as f64 - 0.5 {
            0.0
        } else {
            col(&m.band, x)
        }
    };
    let tangent = |x: f64| -> Pt {
        let d = (lid(x + 1.2) - lid(x - 1.2)) / 2.4;
        let l = 1.0f64.hypot(d);
        [dir / l, (d * dir) / l]
    };
    let normal = |t: Pt| -> Pt { [t[1] * dir, -t[0] * dir] };

    let put = |strokes: &mut Vec<Planned>, pts: &[Pt], width: f64, color: Rgb, opacity: f64, hardness: f64| {
        if !(pts.len() >= 2) || !(width > 0.05) || !(opacity > 0.004) {
            return;
        }
        let mut flat = Vec::with_capacity(pts.len() * 2);
        for q in pts {
            flat.push(q[0] as f32);
            flat.push(q[1] as f32);
        }
        strokes.push(Planned {
            pts: flat,
            press: vec![1.0f32; pts.len()],
            color,
            width,
            opacity,
            hardness,
        });
    };
    let dab = |strokes: &mut Vec<Planned>, x: f64, y: f64, size: f64, color: Rgb, opacity: f64, hardness: f64, along: Option<Pt>| {
        let t: Pt = match along {
            Some(a) => {
                let l = a[0].hypot(a[1]);
                [a[0] / l, a[1] / l]
            }
            None => [1.0, 0.0],
        };
        put(
            strokes,
            &[[x - t[0] * 0.5, y - t[1] * 0.5], [x + t[0] * 0.5, y + t[1] * 0.5]],
            size,
            color,
            opacity,
            hardness,
        );
    };
    let open = |x: f64, y: f64| -> bool { y > lid(x) + 0.06 * r && y < lower(x) - 0.03 * r };

    // ---- crease ----
    if let Some(cr) = p.crease {
        if m.crease.iter().any(|v| !v.is_nan()) {
            let color = mix_rgb(c.crease, [96.0, 60.0, 50.0], 0.5);
            let mut run: Vec<Pt> = Vec::new();
            let op = strength(cr.opacity * 0.55);
            for i in 0..m.crease.len() {
                let x = m.xa as f64 + i as f64 + 0.5;
                let s = s_at(x);
                if s < 0.08 || s > 0.92 || m.crease[i].is_nan() {
                    put(&mut strokes, &run, 0.2 * r, color, op, 0.1);
                    run.clear();
                    continue;
                }
                run.push([x, m.crease[i] as f64]);
            }
            put(&mut strokes, &run, 0.2 * r, color, op, 0.1);
        }
    }

    // ---- lash band ----
    let mut band_sorted = m.band.clone();
    band_sorted.sort_by(|a, b| a.total_cmp(b));
    let band_med = if band_sorted.is_empty() { 0.0 } else { band_sorted[band_sorted.len() >> 1] as f64 };
    let band_depth = |x: f64| -> f64 {
        let s = s_at(x);
        band_at(x).min(0.85 * band_med) * clamp01(0.4 + 0.6 * s / 0.25) * clamp01(0.35 + 0.65 * (1.0 - s) / 0.14)
    };
    if let Some(bd) = p.band {
        let mut x = c_in.x;
        while dir * (x - c_out.x) <= 0.0 {
            let b = band_depth(x);
            if b > 0.8 {
                let t = tangent(x);
                dab(
                    &mut strokes,
                    x,
                    lid(x) - b * 0.28 + 0.2,
                    b * 0.62 + 0.6,
                    mix_rgb(c.lash, [34.0, 22.0, 18.0], 0.3),
                    strength(0.62 * bd.opacity),
                    0.4,
                    Some(t),
                );
                dab(
                    &mut strokes,
                    x,
                    lid(x) - b * 0.72,
                    b * 0.75 + 0.6,
                    mix_rgb(c.lash, c.lid_skin, 0.22),
                    strength(0.34 * bd.opacity),
                    0.15,
                    Some(t),
                );
            }
            x += dir * 0.7;
        }
    }

    // ---- outer corner shadow & sclera shadow ----
    if p.corner.shadow > 0.0 {
        let color = mix_rgb(c.lash, c.lid_skin, 0.45);
        let t = tangent(c_out.x - dir * 1.5);
        let sx = c_out.x + dir * 0.08 * r;
        let sy = c_out.y - 0.06 * r;
        dab(&mut strokes, sx, sy, 0.46 * r, color, strength(0.3 * p.corner.shadow), 0.1, None);
        dab(&mut strokes, c_out.x, c_out.y, 0.3 * r, color, strength(0.36 * p.corner.shadow), 0.15, Some(t));
    }
    if let Some(sc) = p.sclera {
        let color = mix_rgb(c.sclera, [76.0, 60.0, 62.0], 0.5);
        let mut x = c_in.x;
        while dir * (x - c_out.x) <= 0.0 {
            let s = s_at(x);
            if s >= 0.08 && s <= 0.92 {
                let y = lid(x) + 0.14 * r;
                if open(x, y) && (x - m.iris.cx).hypot(y - m.iris.cy) >= r * 1.12 && lower(x) - lid(x) >= 0.5 * r {
                    dab(&mut strokes, x, y, 0.22 * r, color, strength(0.34 * sc.shadow), 0.15, None);
                }
            }
            x += dir * 0.7;
        }
    }

    // ---- iris ----
    let cx = m.iris.cx;
    let cy = m.iris.cy;
    let pupil_scale = p.iris.map_or(1.0, |ir| ir.pupil);
    let pupil_r = (if m.pupil.measured { m.pupil.r / r } else { p.pupil_ratio } * r * pupil_scale).max(1.0);
    let iris_dab = |strokes: &mut Vec<Planned>, x: f64, y: f64, size: f64, color: Rgb, opacity: f64, hardness: f64| {
        if open(x, y - size / 2.0 - 0.5)
            && open(x, y + size / 2.0 + 0.5)
            && open(x - size / 2.0 - 0.5, y)
            && open(x + size / 2.0 + 0.5, y)
        {
            dab(strokes, x, y, size, color, opacity, hardness, None);
        }
    };
    if let Some(ir) = p.iris {
        let arcs = |strokes: &mut Vec<Planned>, rho: f64, width: f64, color: Rgb, opacity: f64, hardness: f64| {
            let mut run: Vec<Pt> = Vec::new();
            let mut a = 0.0;
            let step = (std::f64::consts::PI * 2.0) / 72.0;
            while a <= std::f64::consts::PI * 2.0 + 1e-9 {
                let x = cx + rho * js_cos(a);
                let y = cy + rho * js_sin(a);
                if open(x, y) {
                    run.push([x, y]);
                } else {
                    put(strokes, &run, width, color, opacity, hardness);
                    run.clear();
                }
                a += step;
            }
            put(strokes, &run, width, color, opacity, hardness);
        };
        arcs(&mut strokes, r * 0.9, 0.16 * r, mix_rgb(c.iris_rim, [22.0, 13.0, 11.0], 0.4), strength(0.55 * ir.ring), 0.2);

        let dark = mix_rgb(c.iris_mid, [34.0, 20.0, 16.0], 0.45);
        let light = mix_rgb(c.iris_mid, [168.0, 128.0, 106.0], 0.5);
        let n_fib = (js_round(40.0 * ir.fibres) as isize).max(8) as usize;
        let a0 = rnd.next() * std::f64::consts::PI * 2.0;
        for i in 0..n_fib {
            let a = a0
                + (i as f64 / n_fib as f64) * std::f64::consts::PI * 2.0
                + (rnd.next() - 0.5) * (std::f64::consts::PI * 2.0 / n_fib as f64) * 1.2;
            let twist = (if rnd.next() < 0.5 { -1.0 } else { 1.0 }) * (0.02 + 0.1 * rnd.next());
            let rho0 = pupil_r + (0.05 + 0.2 * rnd.next()) * r;
            let rho1 = (0.82 * r).min(rho0 + (0.2 + 0.35 * rnd.next()) * r);
            let mut pts: Vec<Pt> = Vec::with_capacity(5);
            for k in 0..=4 {
                let t = k as f64 / 4.0;
                let rho = rho0 + (rho1 - rho0) * t;
                let ang = a + twist * t;
                pts.push([cx + rho * js_cos(ang), cy + rho * js_sin(ang)]);
            }
            let mut shown: Vec<Pt> = Vec::new();
            for q in pts {
                if open(q[0], q[1]) {
                    shown.push(q);
                } else if !shown.is_empty() {
                    break;
                }
            }
            if shown.len() < 2 {
                continue;
            }
            let w_f = (0.04 + 0.035 * rnd.next()) * r;
            let col_f = if rnd.next() < 0.5 { dark } else { light };
            let op_f = strength((0.12 + 0.26 * rnd.next()) * ir.fibres);
            put(&mut strokes, &shown, w_f, col_f, op_f, 0.5);
        }
        arcs(&mut strokes, 0.47 * r, 0.09 * r, light, strength(0.14 * ir.collarette), 0.3);

        // pupil, reflections, bounce light
        iris_dab(&mut strokes, cx, cy, (2.0 * pupil_r).max(2.0), mix_rgb(c.pupil, [14.0, 8.0, 7.0], 0.6), strength(1.0), 0.6);
        let mut gx = 0.0;
        let mut gy = 0.0;
        for g in &m.glints {
            let x0 = g.x0 as f64 + 0.6;
            let x1 = g.x1 as f64 + 0.4;
            let yc = (g.y0 + g.y1 + 1) as f64 / 2.0;
            let hgt = (g.y1 - g.y0 + 1) as f64;
            if open((x0 + x1) / 2.0, yc - hgt / 2.0) && open((x0 + x1) / 2.0, yc + hgt / 2.0) {
                put(
                    &mut strokes,
                    &[[x0, yc], [x1, yc]],
                    hgt * 0.92,
                    mix_rgb(g.color, [255.0, 255.0, 255.0], 0.62),
                    strength(0.9 * ir.glints),
                    0.4,
                );
            }
            gx += (x0 + x1) / 2.0 - cx;
            gy += yc - cy;
        }
        if ir.bounce > 0.0 {
            let away = if gx.hypot(gy) > 0.15 * r {
                js_atan2(-gy, -gx)
            } else {
                js_atan2(0.75, -0.66)
            };
            iris_dab(
                &mut strokes,
                cx + 0.62 * r * js_cos(away),
                cy + 0.62 * r * js_sin(away),
                0.1 * r,
                mix_rgb(c.sclera, [255.0, 255.0, 255.0], 0.3),
                strength(0.34 * ir.bounce),
                0.4,
            );
        }
    }

    // ---- lower lid ----
    if let Some(lo) = p.lower {
        if lo.shadow > 0.0 {
            let a = 0.06;
            let b = 0.97;
            let step = (0.22 * r * 0.3).max(0.5) / span;
            let col_s = mix_rgb(c.shadow, [96.0, 62.0, 55.0], 0.45);
            let op_s = strength(0.3 * lo.shadow);
            let mut s = a;
            while s <= b + 1e-9 {
                let x = c_in.x + (c_out.x - c_in.x) * s;
                dab(&mut strokes, x, lower(x) + 0.17 * r, (0.22 * r).max(0.6), col_s, op_s, 0.12, None);
                s += step;
            }
        }
        if lo.rim > 0.0 {
            let a = 0.05;
            let b = 0.95;
            let w_fn = |s: f64| -> f64 { 0.11 * r * js_sin(std::f64::consts::PI * s).sqrt() + 0.3 };
            let step = (w_fn((a + b) / 2.0) * 0.3).max(0.5) / span;
            let col_r = mix_rgb(c.rim, [255.0, 236.0, 230.0], 0.2);
            let op_r = strength(0.3 * lo.rim);
            let mut s = a;
            while s <= b + 1e-9 {
                let x = c_in.x + (c_out.x - c_in.x) * s;
                dab(&mut strokes, x, lower(x) - 0.05 * r, w_fn(s).max(0.6), col_r, op_r, 0.15, None);
                s += step;
            }
        }
        if lo.lashes > 0.0 {
            let color = mix_rgb(c.lash, c.lid_skin, 0.25);
            for i in 0..7 {
                let s = 0.36 + 0.6 * (i as f64 / 6.0) + (rnd.next() - 0.5) * 0.05;
                let x = c_in.x + (c_out.x - c_in.x) * s;
                let t = tangent(x);
                let d: Pt = [t[0] * 0.45, 0.9];
                let len = r * (0.12 + 0.1 * s) * (0.8 + 0.4 * rnd.next());
                let l2 = d[0].hypot(d[1]);
                let ux = d[0] / l2;
                let uy = d[1] / l2;
                let y0 = lower(x) + 0.05 * r;
                put(
                    &mut strokes,
                    &[[x, y0], [x + ux * len * 0.55, y0 + uy * len * 0.55], [x + ux * len, y0 + uy * len]],
                    0.055 * r,
                    color,
                    strength(0.5 * lo.lashes),
                    0.5,
                );
            }
        }
    }

    // ---- inner corner: pink & tear-duct light ----
    if p.corner.pink > 0.0 {
        let pink = m.ends[if inner_left { 0 } else { 1 }];
        let x = c_in.x + dir * 0.22 * r;
        let y = (lid(x) + lower(x)) / 2.0;
        dab(&mut strokes, x, y, 0.22 * r, mix_rgb(pink, [226.0, 150.0, 150.0], 0.4), strength(0.75 * p.corner.pink), 0.25, None);
        let x2 = c_in.x + dir * 0.1 * r;
        dab(
            &mut strokes,
            x2,
            lid(x2) + 0.45 * (lower(x2) - lid(x2)),
            0.09 * r,
            [242.0, 234.0, 230.0],
            strength(0.5 * p.corner.pink),
            0.4,
            None,
        );
    }

    // ---- lid's line & wing ----
    if let Some(w_p) = p.liner {
        let color = mix_rgb(c.lash, [22.0, 14.0, 12.0], 0.35);
        let swell = |s: f64| -> f64 {
            let z = (s - 0.72) / 0.3;
            0.06 + 0.07 * w_p.swell * (-(z * z)).exp()
        };
        let w_fn = |s: f64| -> f64 { r * (swell(s) * clamp01(s / 0.04 + 0.35) * clamp01((1.0 - s) / 0.05 + 0.3)) };
        let step = (w_fn(0.5) * 0.3).max(0.5) / span;
        let op_l = strength(w_p.opacity);
        let mut s = 0.0;
        while s <= 1.0 + 1e-9 {
            let x = c_in.x + (c_out.x - c_in.x) * s;
            dab(&mut strokes, x, lid(x), w_fn(s).max(0.6), color, op_l, 0.75, None);
            s += step;
        }
        if w_p.wing > 0.0 {
            let t = tangent(c_out.x - dir * 2.0);
            let x1 = m.xa as f64 + m.lid.len() as f64 - 0.5;
            let slope = (lid(x1) - lid(x1 - 1.0)) * dir;
            let len = 0.18 * r * w_p.wing;
            let w0 = r * swell(1.0) * 0.3;
            for k in 0..=4 {
                let f = k as f64 / 4.0;
                let x = c_out.x + dir * len * f;
                let y = c_out.y + slope * len * f - 0.02 * r * f;
                dab(
                    &mut strokes,
                    x,
                    y,
                    (w0 * (1.0 - f) + 0.6 * f).max(0.6),
                    color,
                    strength(w_p.opacity * (1.0 - 0.3 * f)),
                    0.75,
                    Some(t),
                );
            }
        }
    }

    // ---- lashes ----
    if let Some(lp) = p.lashes {
        let color = mix_rgb(c.lash, [34.0, 22.0, 18.0], 0.45);
        let s_a = 0.05f64.max((m.xa as f64 + 1.5 - c_in.x) / (c_out.x - c_in.x));
        let s_b = 0.95f64.min((m.xb as f64 - 0.5 - c_in.x) / (c_out.x - c_in.x));
        let mut row = |count: usize, phase: f64, length: f64, width: f64, opacity: f64| {
            for i in 0..count {
                let s = (s_a
                    + (s_b - s_a) * ((i as f64 + phase) / count as f64)
                    + (rnd.next() - 0.5) * ((s_b - s_a) / count as f64) * 1.3)
                    .min(s_b)
                    .max(s_a);
                let x = c_in.x + (c_out.x - c_in.x) * s;
                let t = tangent(x);
                let nm = normal(t);
                let len = r * (lp.inner + (lp.outer - lp.inner) * s.powf(1.4)) * length * (0.75 + 0.5 * rnd.next());
                let theta = (6.0 + 38.0 * s.powf(1.6) + (rnd.next() - 0.5) * 20.0) * (std::f64::consts::PI / 180.0);
                let curl = (16.0 * lp.curl) * (std::f64::consts::PI / 180.0) * (0.6 + 0.8 * rnd.next());
                let w_s = width * (0.8 + 0.4 * rnd.next());
                let o_s = opacity * (0.7 + 0.6 * rnd.next());
                let mut pts: Vec<Pt> = Vec::with_capacity(7);
                let mut px = x;
                let mut py = lid(x) - band_depth(x) * 0.5 + 0.3 + (rnd.next() - 0.5);
                for j in 0..=6 {
                    pts.push([px, py]);
                    let jf = j as f64 / 6.0;
                    let a = (theta + curl * jf * jf).min(1.08);
                    let f = len / 6.0;
                    let ca = js_cos(a);
                    let sa = js_sin(a);
                    let mut dx = ca * nm[0] + sa * t[0];
                    let mut dy = ca * nm[1] + sa * t[1];
                    let mag = dx.hypot(dy);
                    if dy > -0.47 * mag {
                        dy = -0.47 * mag;
                        let sgn = if dx == 0.0 || dx > 0.0 { 1.0 } else { -1.0 };
                        dx = sgn * (mag * mag - dy * dy).sqrt();
                    }
                    px += dx * f;
                    py += dy * f;
                }
                put(&mut strokes, &pts[0..4], w_s, color, strength(o_s), 0.6);
                put(&mut strokes, &pts[3..6], w_s * 0.6, color, strength(o_s), 0.6);
                put(&mut strokes, &pts[5..7], w_s * 0.3, color, strength(o_s * 0.8), 0.6);
            }
        };
        let count = lp.count.max(4);
        row(count, 0.5, 1.0, 0.065 * r, lp.opacity);
        let under_count = if lp.under > 0.0 { (js_round(count as f64 * 0.8) as usize).max(3) } else { 0 };
        if lp.under > 0.0 {
            row(under_count, 0.0, 0.5, 0.04 * r, lp.opacity * 0.5 * lp.under);
        }
        notes.push(format!(
            "{count} lashes and {under_count} under them, from {:.1} to {:.1} px",
            r * lp.inner,
            r * lp.outer
        ));
    }

    let inner_str = if inner_left { "left" } else { "right" };
    let pupil_note = if m.pupil.measured {
        String::new()
    } else {
        format!(" ({:.3} of the iris, not read on this eye)", p.pupil_ratio)
    };
    notes.insert(
        0,
        format!(
            "{} strokes: the iris r {:.1} at ({:.1},{:.1}), the pupil r {:.1}{pupil_note}, {} reflections; the opening from ({:.1},{:.1}) to ({:.1},{:.1}); the {inner_str} end is the inner corner",
            strokes.len(),
            r,
            cx,
            cy,
            pupil_r,
            m.glints.len(),
            c_in.x,
            c_in.y,
            c_out.x,
            c_out.y
        ),
    );
    (strokes, notes)
}
