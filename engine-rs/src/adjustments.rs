// The per-pixel adjustment kernels (R4.2) — a verbatim port of
// src/adjustments.ts (+ pblur.ts, crt.ts, crt-shadows.ts, lens-effects.ts),
// all pure CPU math. JS semantics preserved exactly:
//   - arithmetic in f64 (JS Number), Float32Array stores round to f32
//   - Uint8ClampedArray stores clamp + round ties-to-even
//   - Math.round is half-away-from-zero, Math.hypot is V8's Kahan form
//   - Math.imul is wrapping i32 multiply
// The compositor calls this on STRAIGHT ImageData (the applyAdjustmentLayer
// snapshot — U of the store), full strength; opacity × mask luma mixes
// afterward at the caller.

use crate::fail;
use crate::js_hypot;
use crate::ties_even_u8;
use crate::ties_even_u8_f64;

#[inline]
fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

/// JS Math.round — half toward +∞ (Rust's round() is half away from zero;
/// they differ on negative halves, e.g. Math.round(-2.5) = -2).
#[inline]
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

// ── Photoshop's gradient interpolation (sampleGradient) ────────────────────

pub(crate) fn srgb_to_lin(c: f64) -> f64 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}
pub(crate) fn lin_to_srgb(c: f64) -> f64 {
    let v = clamp(c, 0.0, 1.0);
    if v <= 0.0031308 {
        12.92 * v
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}
fn rgb_to_oklab(rgb: [f64; 3]) -> [f64; 3] {
    let [r, g, b] = [srgb_to_lin(rgb[0]), srgb_to_lin(rgb[1]), srgb_to_lin(rgb[2])];
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
}
fn oklab_to_rgb(p: [f64; 3]) -> [f64; 3] {
    let l = (p[0] + 0.3963377774 * p[1] + 0.2158037573 * p[2]).powi(3);
    let m = (p[0] - 0.1055613458 * p[1] - 0.0638541728 * p[2]).powi(3);
    let s = (p[0] - 0.0894841775 * p[1] - 1.291485548 * p[2]).powi(3);
    [
        lin_to_srgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        lin_to_srgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        lin_to_srgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ]
}
/// Smooth's progress at u = 0, 1/16 … 1 (Photoshop 27.11, measured).
const SMOOTH_EASE: [f64; 17] = [
    0.0, 0.0438, 0.099, 0.1644, 0.2303, 0.2988, 0.3667, 0.433, 0.4974, 0.5642, 0.6302, 0.6985,
    0.7656, 0.8333, 0.8945, 0.9517, 1.0,
];
fn smooth_ease(u: f64) -> f64 {
    let x = clamp(u, 0.0, 1.0) * 16.0;
    let i = (15.0f64).min(x.floor()) as usize;
    SMOOTH_EASE[i] + (SMOOTH_EASE[i + 1] - SMOOTH_EASE[i]) * (x - i as f64)
}

#[derive(Clone, Copy)]
pub struct Stop {
    pub pos: f64,
    pub color: [f64; 3],
}
pub struct GradientOptions {
    pub midpoints: Option<Vec<f64>>,
    pub smoothness: Option<f64>,
    pub method: Option<String>,
}

/// Colour at `t` (0..1) for sorted stops, in the method's space.
pub fn sample_gradient(stops: &[Stop], t: f64, opts: &GradientOptions) -> [f64; 3] {
    let n = stops.len();
    if n == 0 {
        return [0.0, 0.0, 0.0];
    }
    if n == 1 || t <= stops[0].pos {
        return stops[0].color;
    }
    if t >= stops[n - 1].pos {
        return stops[n - 1].color;
    }
    let method = opts.method.clone().unwrap_or_else(|| "classic".into());
    let smooth = clamp(opts.smoothness.unwrap_or(0.0), 0.0, 1.0);
    let to_space = |c: &Stop| -> [f64; 3] {
        match method.as_str() {
            "linear" => [srgb_to_lin(c.color[0] / 255.0), srgb_to_lin(c.color[1] / 255.0), srgb_to_lin(c.color[2] / 255.0)],
            "perceptual" | "smooth" => rgb_to_oklab([c.color[0] / 255.0, c.color[1] / 255.0, c.color[2] / 255.0]),
            _ => [c.color[0] / 255.0, c.color[1] / 255.0, c.color[2] / 255.0],
        }
    };
    let from_space = |v: [f64; 3]| -> [f64; 3] {
        match method.as_str() {
            "linear" => [lin_to_srgb(v[0]) * 255.0, lin_to_srgb(v[1]) * 255.0, lin_to_srgb(v[2]) * 255.0],
            "perceptual" | "smooth" => {
                let o = oklab_to_rgb(v);
                [o[0] * 255.0, o[1] * 255.0, o[2] * 255.0]
            }
            _ => [clamp(v[0], 0.0, 1.0) * 255.0, clamp(v[1], 0.0, 1.0) * 255.0, clamp(v[2], 0.0, 1.0) * 255.0],
        }
    };
    let mut i = 0usize;
    while i + 1 < n.saturating_sub(1) && t > stops[i + 1].pos {
        i += 1;
    }
    let (t0, t1) = (stops[i].pos, stops[i + 1].pos);
    let p0 = to_space(&stops[i]);
    let p1 = to_space(&stops[i + 1]);
    let mut u = (t - t0) / (t1 - t0).max(1e-6);
    let mid = clamp(opts.midpoints.as_ref().and_then(|m| m.get(i).copied()).unwrap_or(0.5), 0.05, 0.95);
    u = if u <= mid {
        (0.5 * u) / mid
    } else {
        0.5 + (0.5 * (u - mid)) / (1.0 - mid)
    };
    if method == "smooth" {
        let e = smooth_ease(u);
        return from_space([p0[0] + (p1[0] - p0[0]) * e, p0[1] + (p1[1] - p0[1]) * e, p0[2] + (p1[2] - p0[2]) * e]);
    }
    // Catmull-Rom tangents per unit t; the ends use half the chord slope.
    let tangent = |k: usize| -> [f64; 3] {
        let (a, b): (usize, usize) = if k == 0 {
            (0, 1)
        } else if k == n - 1 {
            (n - 2, n - 1)
        } else {
            (k - 1, k + 1)
        };
        let d = (stops[b].pos - stops[a].pos).max(1e-6);
        let half = if k == 0 || k == n - 1 { 0.5 } else { 1.0 };
        let ta = to_space(&stops[a]);
        let tb = to_space(&stops[b]);
        [
            (tb[0] - ta[0]) / d * half,
            (tb[1] - ta[1]) / d * half,
            (tb[2] - ta[2]) / d * half,
        ]
    };
    let m0 = tangent(i);
    let m1 = tangent(i + 1);
    let h = (t1 - t0).max(1e-6);
    let (u2, u3) = (u * u, u * u * u);
    let (h00, h10, h01, h11) = (
        2.0 * u3 - 3.0 * u2 + 1.0,
        u3 - 2.0 * u2 + u,
        -2.0 * u3 + 3.0 * u2,
        u3 - u2,
    );
    let mut out = [0.0f64; 3];
    for c in 0..3 {
        let linear = p0[c] + (p1[c] - p0[c]) * u;
        let spline = h00 * p0[c] + h10 * h * m0[c] + h01 * p1[c] + h11 * h * m1[c];
        let value = linear + (spline - linear) * smooth;
        out[c] = clamp(value, p0[c].min(p1[c]), p0[c].max(p1[c]));
    }
    from_space(out)
}

// ── curves / tone tables ───────────────────────────────────────────────────

/// The natural cubic spline through `pts` as a function of the 0..255
/// sample (curveAt: tridiagonal second derivatives, monotone scan cursor).
pub struct CurveAt {
    pts: Vec<(f64, f64)>,
    m2: Vec<f64>,
}
impl CurveAt {
    pub fn new(mut pts: Vec<(f64, f64)>) -> CurveAt {
        pts.sort_by(|a, b| a.0.total_cmp(&b.0));
        let n = pts.len();
        let mut m2 = vec![0.0f64; n];
        if n > 2 {
            let mut c = vec![0.0f64; n];
            let mut d = vec![0.0f64; n];
            for i in 1..n - 1 {
                let h0 = pts[i].0 - pts[i - 1].0;
                let h1 = pts[i + 1].0 - pts[i].0;
                let a = h0 / 6.0;
                let b = (h0 + h1) / 3.0;
                let cc = h1 / 6.0;
                let rhs = (pts[i + 1].1 - pts[i].1) / if h1 == 0.0 { 1.0 } else { h1 }
                    - (pts[i].1 - pts[i - 1].1) / if h0 == 0.0 { 1.0 } else { h0 };
                let denom = b - a * c[i - 1];
                c[i] = cc / denom;
                d[i] = (rhs - a * d[i - 1]) / denom;
            }
            for i in (1..n - 1).rev() {
                m2[i] = d[i] - c[i] * m2[i + 1];
            }
        }
        CurveAt { pts, m2 }
    }
    /// The spline at sample `i` (0..255). The TS keeps a monotone segment
    /// cursor; every caller here walks i ascending, so a fresh scan is
    /// result-identical and Fn-friendly.
    pub fn at(&self, i: f64) -> f64 {
        let n = self.pts.len();
        if i <= self.pts[0].0 {
            return clamp(self.pts[0].1, 0.0, 255.0);
        }
        if i >= self.pts[n - 1].0 {
            return clamp(self.pts[n - 1].1, 0.0, 255.0);
        }
        let mut j = 0usize;
        while j + 1 < n - 1 && self.pts[j + 1].0 < i {
            j += 1;
        }
        let (x0, y0) = self.pts[j];
        let (x1, y1) = self.pts[j + 1];
        let h = if x1 - x0 == 0.0 { 1.0 } else { x1 - x0 };
        let a = (x1 - i) / h;
        let b = (i - x0) / h;
        let y = a * y0 + b * y1 + ((a * a * a - a) * self.m2[j] + (b * b * b - b) * self.m2[j + 1]) * h * h / 6.0;
        clamp(y, 0.0, 255.0)
    }
}

/// curveLut: the 256-entry Uint8ClampedArray of the spline.
pub fn curve_lut(input: &[(f64, f64)]) -> [u8; 256] {
    let at = CurveAt::new(input.to_vec());
    let mut lut = [0u8; 256];
    for (i, v) in lut.iter_mut().enumerate() {
        *v = ties_even_u8_f64(at.at(i as f64));
    }
    lut
}

/// Brightness/contrast as a function of the 0..255 sample (bcAt).
fn bc_at(b: f64, c: f64, legacy: bool) -> impl Fn(f64) -> f64 {
    move |i: f64| -> f64 {
        let v = i / 255.0;
        if legacy {
            let bv = b / 255.0;
            let cc = clamp(c, -100.0, 99.0);
            let k = if cc >= 0.0 { 1.0 / (1.0 - cc / 100.0) } else { 1.0 + cc / 100.0 };
            let (pre, post) = if cc >= 0.0 { (bv, 0.0) } else { (0.0, bv) };
            const PIVOT: f64 = 128.0 / 255.0;
            return clamp((v + pre - PIVOT) * k + PIVOT + post, 0.0, 1.0);
        }
        let mut x = v;
        if b != 0.0 {
            let ab = b.abs();
            let s = 1.375f64.powf(ab / 50.0);
            let e = 1.0 / (1.0 + 0.084 * ab);
            let knee = 126.0 / 255.0;
            let x0 = (knee / s).min(1.0);
            let raised = |t: f64| -> f64 {
                if t <= x0 {
                    return (knee).min(s * t);
                }
                let h = (1.0 - x0).max(1e-6);
                let tt = clamp((t - x0) / h, 0.0, 1.0);
                let t2 = tt * tt;
                let t3 = t2 * tt;
                (2.0 * t3 - 3.0 * t2 + 1.0) * knee + (t3 - 2.0 * t2 + tt) * h * s + (-2.0 * t3 + 3.0 * t2)
                    + (t3 - t2) * h * e
            };
            if b > 0.0 {
                x = raised(v);
            } else {
                let (mut lo, mut hi) = (0.0f64, 1.0f64);
                for _ in 0..32 {
                    let mid = (lo + hi) / 2.0;
                    if raised(mid) < v {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                x = (lo + hi) / 2.0;
            }
        }
        if c != 0.0 {
            let k = c / 128.0;
            let (end, mid) = (1.0 - k, 1.0 + k);
            let half = |t: f64| -> f64 {
                let t2 = t * t;
                let t3 = t2 * t;
                end * 0.5 * (t3 - 2.0 * t2 + t) + (-2.0 * t3 + 3.0 * t2) * 0.5 + mid * 0.5 * (t3 - t2)
            };
            let y = if x <= 0.5 { half(x / 0.5) } else { 1.0 - half((1.0 - x) / 0.5) };
            x = clamp(y, 0.0, 1.0);
        }
        x
    }
}

fn bc_lut(b: f64, c: f64, legacy: bool) -> [u8; 256] {
    let at = bc_at(b, c, legacy);
    let mut lut = [0u8; 256];
    for (i, v) in lut.iter_mut().enumerate() {
        // lut[i] = Math.round(at(i) * 255)
        *v = js_round(at(i as f64) * 255.0).clamp(0.0, 255.0) as u8;
    }
    lut
}

/// 32-bit documents: ag-psd's view transfer is a plain 1/2.2 power.
/// The colour-balance fold's gamma curve — PS starts at slope 2^gamma and
/// joins the power curve in a cubic Hermite at twice the input where they
/// meet. Module-level so the 8-bit arm and the deep walk's float kernel
/// share one implementation.
pub(crate) fn balance_gamma_at(u: f64, gamma: f64) -> f64 {
    let e = 1.0 / gamma.max(0.01);
    let power = u.powf(e);
    if gamma <= 1.0 {
        return power;
    }
    let s0 = 2.0f64.powf(gamma);
    let u0 = (2.0 * s0.powf(1.0 / (e - 1.0))).min(1.0);
    if !(u0 > 0.0) || u0.is_nan() || u >= u0 {
        return power;
    }
    let p = u0.powf(e);
    let d = e * u0.powf(e - 1.0);
    let t = u / u0;
    let t2 = t * t;
    let t3 = t2 * t;
    clamp(
        (t3 - 2.0 * t2 + t) * u0 * s0 + (3.0 * t2 - 2.0 * t3) * p + (t3 - t2) * u0 * d,
        0.0,
        1.0,
    )
}

pub(crate) fn view_to_lin(v: f64) -> f64 {
    if v <= 0.0 {
        0.0
    } else {
        v.powf(2.2)
    }
}
pub(crate) fn lin_to_view(c: f64) -> f64 {
    if c <= 0.0 {
        0.0
    } else {
        c.powf(1.0 / 2.2)
    }
}
fn lut_for_linear_kernel(g: impl Fn(f64) -> f64) -> [u8; 256] {
    let mut lut = [0u8; 256];
    for (i, v) in lut.iter_mut().enumerate() {
        *v = js_round(clamp(lin_to_view(g(view_to_lin(i as f64 / 255.0))) * 255.0, 0.0, 255.0)) as u8;
    }
    lut
}

/// toneLut — the encoded-space tone table (buildLut's default sRGB mode),
/// read on the stored byte by the CMYK ink-space bakes (psd-oracle.ts).
/// Float-direct per-pixel evaluators for the point kinds the deep walk runs
/// without the 8-bit probe round-trip (depth-preserving edits) — the mirror
/// of src/adjustments.ts pointFloatFn.
pub(crate) type PointEval = Box<dyn Fn(f64, f64, f64) -> [f64; 3]>;

pub(crate) fn point_float_fn(adj: &serde_json::Value) -> Option<PointEval> {
    match adj.get("type").and_then(|v| v.as_str()).unwrap_or("") {
        "levels" => {
            let g = |k: &str| adj.get(k).and_then(|v| v.as_f64());
            let (ib, iw, ga, ob, ow) = (g("inBlack")?, g("inWhite")?, g("gamma")?, g("outBlack")?, g("outWhite")?);
            let range = iw - ib;
            let out_range = ow - ob;
            Some(Box::new(move |r: f64, g: f64, b: f64| {
                let one = |v: f64| -> f64 {
                    let t = clamp((v - ib) / range, 0.0, 1.0);
                    ob + t.powf(1.0 / ga) * out_range
                };
                [one(r), one(g), one(b)]
            }))
        }
        "curves" => {
            let points_at = |key: &str| -> Option<CurveAt> {
                adj.get(key)
                    .and_then(|v| v.as_array())
                    .map(|pts| {
                        CurveAt::new(
                            pts.iter()
                                .map(|p| (p.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0), p.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0)))
                                .collect(),
                        )
                    })
            };
            let comp = CurveAt::new(
                adj.get("points")
                    .and_then(|v| v.as_array())
                    .map(|pts| pts.iter().map(|p| (p.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0), p.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0))).collect())
                    .unwrap_or_default(),
            );
            let channels = adj.get("channels").and_then(|v| v.as_object()).map(|o| {
                (points_at("red"), points_at("green"), points_at("blue"))
            });
            Some(Box::new(move |r: f64, g: f64, b: f64| match &channels {
                Some((cr, cg, cb)) => {
                    let x = [
                        cr.as_ref().map(|f| f.at(r)).unwrap_or(r),
                        cg.as_ref().map(|f| f.at(g)).unwrap_or(g),
                        cb.as_ref().map(|f| f.at(b)).unwrap_or(b),
                    ];
                    [comp.at(x[0]), comp.at(x[1]), comp.at(x[2])]
                }
                None => [comp.at(r), comp.at(g), comp.at(b)],
            }))
        }
        "brightness-contrast" => {
            let legacy = adj.get("legacy").and_then(|v| v.as_bool()).unwrap_or(false);
            let at = bc_at(f_of(Some(adj), "brightness"), f_of(Some(adj), "contrast"), legacy);
            Some(Box::new(move |r: f64, g: f64, b: f64| [at(r), at(g), at(b)]))
        }
        "threshold" => {
            let cut = 100.0 * f_of(Some(adj), "level") - 50.0;
            Some(Box::new(move |r: f64, g: f64, b: f64| {
                if 30.0 * r + 59.0 * g + 11.0 * b > cut {
                    [255.0, 255.0, 255.0]
                } else {
                    [0.0, 0.0, 0.0]
                }
            }))
        }
        "posterize" => {
            let levels = f_of(Some(adj), "levels").max(2.0);
            Some(Box::new(move |r: f64, g: f64, b: f64| {
                let one = |v: f64| -> f64 {
                    let v = clamp(v, 0.0, 255.0);
                    ((v * levels / 256.0).floor() * (255.0 / (levels - 1.0))).round()
                };
                [one(r), one(g), one(b)]
            }))
        }
        _ => None,
    }
}

pub fn tone_lut(adj: &serde_json::Value) -> Option<[u8; 256]> {
    build_lut(adj, false, false)
}

/// buildLut — the pointwise tone table for a kernel that collapses to one,
/// or None for the per-pixel kinds.
fn build_lut(adj: &serde_json::Value, linear: bool, gray: bool) -> Option<[u8; 256]> {
    let ty = adj.get("type")?.as_str()?;
    let mut lut = [0u8; 256];
    match ty {
        "exposure" => {
            let g = |k: &str| adj.get(k).and_then(|v| v.as_f64());
            let off = g("offset");
            let gam = g("gamma");
            let exposure = g("exposure")?;
            if off.is_none() && gam.is_none() {
                let k = 2.0f64.powf(exposure);
                for (i, v) in lut.iter_mut().enumerate() {
                    *v = ties_even_u8_f64(i as f64 * k);
                }
                return Some(lut);
            }
            let m = 2.0f64.powf(exposure);
            let o = off.unwrap_or(0.0);
            let gg = match gam {
                Some(x) if x != 1.0 => 1.0 / x,
                _ => 1.0,
            };
            if linear {
                return Some(lut_for_linear_kernel(|lin| (lin * m + o).max(0.0).powf(gg)));
            }
            let trc = if gray { 1.73 } else { 2.2 };
            for (i, v) in lut.iter_mut().enumerate() {
                let lin = (i as f64 / 255.0).powf(trc) * m + o;
                *v = ties_even_u8_f64(clamp((lin.max(0.0)).powf(gg * (1.0 / trc)) * 255.0, 0.0, 255.0));
            }
            Some(lut)
        }
        "levels" => {
            let g = |k: &str| adj.get(k).and_then(|v| v.as_f64());
            let in_black = g("inBlack")?;
            let in_white = g("inWhite")?;
            let gamma = g("gamma")?;
            let out_black = g("outBlack")?;
            let out_white = g("outWhite")?;
            let range = in_white - in_black;
            let out_range = out_white - out_black;
            if linear {
                return Some(lut_for_linear_kernel(|lin| {
                    let t = (lin * 255.0 - in_black) / range;
                    let p = t.signum() * t.abs().powf(1.0 / gamma);
                    clamp(out_black + p * out_range, 0.0, 255.0) / 255.0
                }));
            }
            for (i, v) in lut.iter_mut().enumerate() {
                let t = clamp((i as f64 - in_black) / range, 0.0, 1.0);
                *v = ties_even_u8_f64(clamp(out_black + t.powf(1.0 / gamma) * out_range, 0.0, 255.0));
            }
            Some(lut)
        }
        "curves" => {
            if adj.get("channels").is_some() {
                return None;
            }
            if !linear {
                let pts = json_points(adj.get("points")?);
                return Some(curve_lut(&pts));
            }
            let pts = json_points(adj.get("points").unwrap_or(&serde_json::Value::Null));
            let at = CurveAt::new(pts);
            Some(lut_for_linear_kernel(move |lin| at.at(lin * 255.0) / 255.0))
        }
        "brightness-contrast" => {
            let b = adj.get("brightness").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let c = adj.get("contrast").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let legacy = adj.get("legacy").and_then(|v| v.as_bool()).unwrap_or(false);
            if linear {
                let at = bc_at(b, c, legacy);
                return Some(lut_for_linear_kernel(|lin| at(lin * 255.0)));
            }
            Some(bc_lut(b, c, legacy))
        }
        "invert" => {
            for (i, v) in lut.iter_mut().enumerate() {
                *v = (255 - i) as u8;
            }
            Some(lut)
        }
        _ => None,
    }
}

fn json_points(v: &serde_json::Value) -> Vec<(f64, f64)> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|p| Some((p.get("x")?.as_f64()?, p.get("y")?.as_f64()?)))
                .collect()
        })
        .unwrap_or_default()
}

// ── Photo Filter / Selective Color / Vibrance (corpus-measured specs) ──────

const D50_WHITE: [f64; 3] = [0.96422, 1.0, 0.82521];
const SRGB_TO_XYZ_D50: [[f64; 3]; 3] = [
    [0.436074, 0.385064, 0.14308],
    [0.222504, 0.716878, 0.060618],
    [0.013932, 0.097104, 0.714173],
];
const XYZ_D50_TO_SRGB: [[f64; 3]; 3] = [
    [3.133856, -1.616867, -0.490615],
    [-0.978768, 1.916142, 0.033454],
    [0.071945, -0.228991, 1.405243],
];
fn lum601(c: &[f64; 3]) -> f64 {
    0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
}
/// ClipColor: move toward the grey until every channel is in 0..top.
fn clip_color(c: &[f64; 3], top: f64) -> [f64; 3] {
    let l = lum601(c);
    let n = c[0].min(c[1]).min(c[2]);
    let x = c[0].max(c[1]).max(c[2]);
    let mut out = *c;
    if n < 0.0 {
        let d = l - n;
        for k in 0..3 {
            out[k] = if l > 0.0 && d > 0.0 { l + ((out[k] - l) * l) / d } else { l };
        }
    }
    if x > top {
        let d = x - l;
        for k in 0..3 {
            out[k] = if l < top && d > 0.0 { l + ((out[k] - l) * (top - l)) / d } else { l };
        }
    }
    out
}
fn set_lum(c: &[f64; 3], l: f64) -> [f64; 3] {
    let d = l - lum601(c);
    clip_color(&[c[0] + d, c[1] + d, c[2] + d], 1.0)
}
/// Photo Filter as one linear-light matrix.
pub(crate) fn photo_filter_matrix(color: [f64; 3], density: f64, normalize_y: bool) -> [[f64; 3]; 3] {
    let d = clamp(density, 0.0, 1.0);
    let lin = [
        srgb_to_lin(clamp(color[0], 0.0, 1.0)),
        srgb_to_lin(clamp(color[1], 0.0, 1.0)),
        srgb_to_lin(clamp(color[2], 0.0, 1.0)),
    ];
    let mut s = [0.0f64; 3];
    for i in 0..3 {
        s[i] = 1.0 - d + (d * (SRGB_TO_XYZ_D50[i][0] * lin[0] + SRGB_TO_XYZ_D50[i][1] * lin[1] + SRGB_TO_XYZ_D50[i][2] * lin[2])) / D50_WHITE[i];
    }
    if normalize_y && s[1] > 1e-6 {
        let y = s[1];
        for v in s.iter_mut() {
            *v /= y;
        }
    }
    let mut m = [[0.0f64; 3]; 3];
    for r in 0..3 {
        for c in 0..3 {
            let mut sum = 0.0;
            for k in 0..3 {
                sum += XYZ_D50_TO_SRGB[r][k] * s[k] * SRGB_TO_XYZ_D50[k][c];
            }
            m[r][c] = sum;
        }
    }
    m
}
/// How much a colour belongs to each Selective Color range.
fn selective_weights(c: &[f64; 3]) -> [f64; 9] {
    let max = c[0].max(c[1]).max(c[2]);
    let min = c[0].min(c[1]).min(c[2]);
    let mid = c[0] + c[1] + c[2] - max - min;
    let top = |i: usize| if c[i] >= max { max - mid } else { 0.0 };
    let bottom = |i: usize| if c[i] <= min { mid - min } else { 0.0 };
    [
        top(0),
        bottom(2),
        top(1),
        bottom(0),
        top(2),
        bottom(1),
        ((min - 0.5) * 2.0).max(0.0),
        clamp(1.0 - (max - 0.5).abs() - (min - 0.5).abs(), 0.0, 1.0),
        ((0.5 - max) * 2.0).max(0.0),
    ]
}
const VIBRANCE_BOOST: [f64; 7] = [0.5001, 0.0887, 0.4374, 0.7573, -0.8113, 0.5154, 2.8026];
pub(crate) fn vibrance_lin(c: &[f64; 3], v: f64) -> [f64; 3] {
    let mx = c[0].max(c[1]).max(c[2]);
    let mn = c[0].min(c[1]).min(c[2]);
    if mx <= 0.0 || mx - mn <= 1e-9 {
        return *c;
    }
    let t = 1.0 - mn / mx;
    let shape = t * (1.0 - t) * (2.0 - t + t * t) * mx * (1.0 - mx).max(0.0);
    let (t2, v2);
    if v < 0.0 {
        let a = -v;
        t2 = t * (1.0 - a / 4.0) * (1.0 - a + (a * t * (1.0 + t)) / 2.0);
        v2 = mx - a * shape;
    } else {
        let [c0, c1, p, q, r0, ra, rt] = VIBRANCE_BOOST;
        let d = mx - mn;
        // JS: ((c[1]-c[2])/d + 6) % 6 — % keeps the dividend's sign
        let h = (if mx == c[0] {
            (((c[1] - c[2]) / d + 6.0) % 6.0)
        } else if mx == c[1] {
            (c[2] - c[0]) / d + 2.0
        } else {
            (c[0] - c[1]) / d + 4.0
        }) * 60.0;
        let skin = if h <= 30.0 {
            1.0
        } else if h < 45.0 {
            (45.0 - h) / 15.0
        } else if h < 300.0 {
            0.0
        } else {
            (h - 300.0) / 60.0
        };
        let a = v * (1.0 - skin) + 0.64 * v.powf(1.6) * skin;
        let boost = (c0 * a + c1 * a * a) * t.powf(p) * (1.0 - t).powf(q)
            * ((r0 + ra * a + rt * (1.0 - t)) * (1.0 - mx).max(0.0)).exp();
        t2 = (t * (1.0 + boost)).min(1.0);
        v2 = mx + (v / 4.0) * shape;
    }
    let m2 = v2 * (1.0 - t2);
    let k = (v2 - m2) / (mx - mn);
    [
        m2 + (c[0] - mn) * k,
        m2 + (c[1] - mn) * k,
        m2 + (c[2] - mn) * k,
    ]
}

/// Seeded PRNG (mulberry32): each call advances the state first.
pub(crate) fn prng_next(a: &mut u32) -> f64 {
    *a = a.wrapping_add(0x6d2b79f5);
    let mut t = (*a ^ (*a >> 15)).wrapping_mul(1 | *a);
    t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
    (t ^ (t >> 14)) as f64 / 4294967296.0
}

// ── HSL ────────────────────────────────────────────────────────────────────

fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let (rn, gn, bn) = (r / 255.0, g / 255.0, b / 255.0);
    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let l = (max + min) / 2.0;
    if max == min {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 { d / (2.0 - max - min) } else { d / (max + min) };
    let h = if max == rn {
        (gn - bn) / d + if gn < bn { 6.0 } else { 0.0 }
    } else if max == gn {
        (bn - rn) / d + 2.0
    } else {
        (rn - gn) / d + 4.0
    };
    (h * 60.0, s, l)
}
fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    let h = ((h % 360.0) + 360.0) % 360.0;
    if s == 0.0 {
        let v = l * 255.0;
        return (v, v, v);
    }
    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let p = 2.0 * l - q;
    let hue2 = |t: f64| -> f64 {
        let t = ((t % 1.0) + 1.0) % 1.0;
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 1.0 / 2.0 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    (
        hue2(h / 360.0 + 1.0 / 3.0) * 255.0,
        hue2(h / 360.0) * 255.0,
        hue2(h / 360.0 - 1.0 / 3.0) * 255.0,
    )
}

// ── neighborhood kernels ───────────────────────────────────────────────────

/// Radial lens distortion in place (Compositor's LensPixels.c port).
fn lens_distort(data: &mut [u8], w: usize, h: usize, k: f64) {
    if k == 0.0 || w < 2 || h < 2 {
        return;
    }
    let src = data.to_vec();
    let (cx, cy) = (w as f64 * 0.5, h as f64 * 0.5);
    let half_diagonal2 = cx * cx + cy * cy;
    for y in 0..h {
        let dy = y as f64 + 0.5 - cy;
        for x in 0..w {
            let dx = x as f64 + 0.5 - cx;
            let scale = 1.0 - (k * (dx * dx + dy * dy)) / half_diagonal2;
            let sx = cx + dx * scale - 0.5;
            let sy = cy + dy * scale - 0.5;
            let x0 = sx.floor();
            let y0 = sy.floor();
            let fx = sx - x0;
            let fy = sy - y0;
            let mut sums = [0.0f64; 4];
            for j in 0..2i64 {
                let row = y0 as i64 + j;
                if row < 0 || row as usize >= h {
                    continue;
                }
                let wy = if j != 0 { fy } else { 1.0 - fy };
                if wy == 0.0 {
                    continue;
                }
                for i in 0..2i64 {
                    let column = x0 as i64 + i;
                    if column < 0 || column as usize >= w {
                        continue;
                    }
                    let weight = wy * if i != 0 { fx } else { 1.0 - fx };
                    if weight == 0.0 {
                        continue;
                    }
                    let si = (row as usize * w + column as usize) * 4;
                    for (c, sum) in sums.iter_mut().enumerate() {
                        *sum += weight * src[si + c] as f64;
                    }
                }
            }
            let di = (y * w + x) * 4;
            for (c, sum) in sums.iter().enumerate() {
                data[di + c] = js_round(*sum).clamp(0.0, 255.0) as u8;
            }
        }
    }
}

pub(crate) fn pixel_hue_deg(r: f64, g: f64, b: f64) -> f64 {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let chroma = max - min;
    if chroma < 1e-6 {
        return 0.0;
    }
    let mut hue = if max == r {
        ((g - b) / chroma) % 6.0
    } else if max == g {
        (b - r) / chroma + 2.0
    } else {
        (r - g) / chroma + 4.0
    };
    hue *= 60.0;
    if hue < 0.0 {
        hue += 360.0;
    }
    hue
}
pub(crate) fn hue_in_range(hue: f64, low: f64, high: f64) -> bool {
    if low <= high {
        hue >= low && hue <= high
    } else {
        hue >= low || hue <= high
    }
}

/// RGB Split's spectral dispersion (Compositor 1.5.5's MetalDispersion port).
fn rgb_split(data: &mut [u8], w: usize, h: usize, amount: f64, radial: bool, blur: f64) {
    if amount <= 0.0 && blur <= 0.0 {
        return;
    }
    let src = data.to_vec();
    let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
    let reach = (w.min(h) as f64 / 2.0).max(1.0);
    let n = 14; // spectral samples
    let m = if blur > 0.0 { 9 } else { 1 };
    let tap = |x: f64, y: f64| -> usize {
        let xi = if x < 0.0 { 0 } else if x >= w as f64 { w - 1 } else { x as usize };
        let yi = if y < 0.0 { 0 } else if y >= h as f64 { h - 1 } else { y as usize };
        (yi * w + xi) * 4
    };
    let smoothstep = |a: f64, b: f64, x: f64| -> f64 {
        let t = (((x - a) / (b - a)).clamp(0.0, 1.0)).max(0.0);
        t * t * (3.0 - 2.0 * t)
    };
    for y in 0..h {
        for x in 0..w {
            let jitter = (((x as f64 * 12.9898 + y as f64 * 78.233).sin() * 43758.5453) % 1.0 + 1.0) % 1.0;
            let (mut ax, mut ay) = (1.0f64, 0.0f64);
            if radial {
                ax = (x as f64 - cx) / reach;
                ay = (y as f64 - cy) / reach;
            }
            let (sx, sy) = (ax * amount, ay * amount);
            let (kx, ky) = (ax * blur, ay * blur);
            let (mut cr, mut cg, mut cb) = (0.0f64, 0.0f64, 0.0f64);
            let (mut ar, mut ag, mut ab) = (0.0f64, 0.0f64, 0.0f64);
            let (mut tr, mut tg, mut tb) = (0.0f64, 0.0f64, 0.0f64);
            for i in 0..n {
                let t = ((i as f64 + jitter) / n as f64) * 2.0 - 1.0;
                let wr = smoothstep(-0.3, 1.0, t);
                let wg = 1.0 - smoothstep(0.0, 1.0, t.abs()) + 0.05;
                let wb = smoothstep(-0.3, 1.0, -t);
                for j in 0..m {
                    let u = if m == 1 { 0.0 } else { (j as f64 + jitter) / m as f64 - 0.5 };
                    let p = tap(x as f64 - sx * t - kx * u, y as f64 - sy * t - ky * u);
                    let a4 = src[p + 3] as f64 / 255.0;
                    cr += wr * src[p] as f64 * a4;
                    cg += wg * src[p + 1] as f64 * a4;
                    cb += wb * src[p + 2] as f64 * a4;
                    ar += wr * a4;
                    ag += wg * a4;
                    ab += wb * a4;
                    tr += wr;
                    tg += wg;
                    tb += wb;
                }
            }
            cr /= tr;
            cg /= tg;
            cb /= tb;
            ar /= tr;
            ag /= tg;
            ab /= tb;
            let alpha = ar.max(ag).max(ab);
            let o = (y * w + x) * 4;
            data[o] = ties_even_u8_f64(cr.min(alpha * 255.0));
            data[o + 1] = ties_even_u8_f64(cg.min(alpha * 255.0));
            data[o + 2] = ties_even_u8_f64(cb.min(alpha * 255.0));
            data[o + 3] = js_round(alpha * 255.0) as u8;
        }
    }
}

fn chromatic_shift(data: &mut [u8], w: usize, h: usize, amount: f64) {
    let strength = (amount / 100.0) * 0.45;
    if strength <= 0.0 || w < 2 || h < 2 {
        return;
    }
    let src = data.to_vec();
    let (cx, cy) = (w as f64 * 0.5, h as f64 * 0.5);
    let max_r = js_hypot(cx, cy);
    for y in 0..h {
        let dy = y as f64 + 0.5 - cy;
        for x in 0..w {
            let dx = x as f64 + 0.5 - cx;
            let radial = js_hypot(dx, dy) / max_r;
            let shift = strength * radial * radial * 2.5;
            let i = (y * w + x) * 4;
            if shift < 0.5 {
                continue;
            }
            let rx = (js_round(x as f64 - shift).clamp(0.0, (w - 1) as f64)) as usize;
            let bx = (js_round(x as f64 + shift).clamp(0.0, (w - 1) as f64)) as usize;
            data[i] = src[(y * w + rx) * 4];
            data[i + 2] = src[(y * w + bx) * 4 + 2];
        }
    }
}

/// In-place 3-pass box blur on RGBA (straight alpha). The sliding window
/// accumulates in f32 (the TS's Float32Array tmp), stores ties-even.
pub fn box_blur3(data: &mut [u8], w: usize, h: usize, r: f64) {
    if r < 1.0 {
        return;
    }
    let n = w * h;
    let mut tmp = vec![0.0f32; n * 4];
    let passes = 3;
    let rr = ((r / (passes as f64).sqrt()).round().max(1.0)) as i64;
    let win = (2 * rr + 1) as f32;
    for _pass in 0..passes {
        for y in 0..h {
            crate::cancel_checkpoint();
            let row = y * w;
            let (mut sr, mut sg, mut sb, mut sa) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
            for x in -rr..=rr {
                let i = (row + x.clamp(0, w as i64 - 1) as usize) * 4;
                sr += data[i] as f32;
                sg += data[i + 1] as f32;
                sb += data[i + 2] as f32;
                sa += data[i + 3] as f32;
            }
            for x in 0..w {
                let o = (row + x) * 4;
                tmp[o] = sr / win;
                tmp[o + 1] = sg / win;
                tmp[o + 2] = sb / win;
                tmp[o + 3] = sa / win;
                let i_add = (row + ((x as i64 + rr + 1).min(w as i64 - 1) as usize)) * 4;
                let i_sub = (row + (x as i64 - rr).max(0) as usize) * 4;
                sr += data[i_add] as f32 - data[i_sub] as f32;
                sg += data[i_add + 1] as f32 - data[i_sub + 1] as f32;
                sb += data[i_add + 2] as f32 - data[i_sub + 2] as f32;
                sa += data[i_add + 3] as f32 - data[i_sub + 3] as f32;
            }
        }
        for x in 0..w {
            crate::cancel_checkpoint();
            let (mut sr, mut sg, mut sb, mut sa) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
            for y in -rr..=rr {
                let i = (y.clamp(0, h as i64 - 1) as usize * w + x) * 4;
                sr += tmp[i];
                sg += tmp[i + 1];
                sb += tmp[i + 2];
                sa += tmp[i + 3];
            }
            for y in 0..h {
                let o = (y * w + x) * 4;
                data[o] = ties_even_u8_f64((sr / win) as f64);
                data[o + 1] = ties_even_u8_f64((sg / win) as f64);
                data[o + 2] = ties_even_u8_f64((sb / win) as f64);
                data[o + 3] = ties_even_u8_f64((sa / win) as f64);
                let i_add = (((y as i64 + rr + 1).min(h as i64 - 1) as usize) * w + x) * 4;
                let i_sub = (((y as i64 - rr).max(0) as usize) * w + x) * 4;
                sr += tmp[i_add] - tmp[i_sub];
                sg += tmp[i_add + 1] - tmp[i_sub + 1];
                sb += tmp[i_add + 2] - tmp[i_sub + 2];
                sa += tmp[i_add + 3] - tmp[i_sub + 3];
            }
        }
    }
}

// ── the dispatcher (applyAdjustment → applyKernel) ─────────────────────────

fn f_of(v: Option<&serde_json::Value>, k: &str) -> f64 {
    v.and_then(|o| o.get(k)).and_then(|x| x.as_f64()).unwrap_or(0.0)
}
fn opt_f(v: Option<&serde_json::Value>, k: &str) -> Option<f64> {
    v.and_then(|o| o.get(k)).and_then(|x| x.as_f64())
}

// ── Fast non-local means (denoise-nlm) — mirror of src/adjustments.ts ──────
// Same expressions, same order: the planes are exact f64 integers (y =
// 299r+587g+114b, cb = 1000b−y, cr = 1000r−y), the integral images and the
// weighted accumulations run in f64, exp is the one transcendental step.
// Move together with the TS side.

const NLM_SEARCH: i64 = 3; // 7×7 search window
const NLM_PATCH: usize = 2; // 5×5 patch

pub(crate) fn nlm_integral(plane: &[f64], w: usize, h: usize, ii: &mut [f64]) {
    for y in 0..h {
        crate::cancel_checkpoint();
        let o = y * w;
        let io = (y + 1) * (w + 1);
        let ip = y * (w + 1);
        let mut row_sum = 0.0f64;
        for x in 0..w {
            row_sum += plane[o + x];
            ii[io + x + 1] = ii[ip + x + 1] + row_sum;
        }
    }
}

pub(crate) fn nlm_box_sum(ii: &[f64], w: usize, h: usize, x: usize, y: usize) -> f64 {
    // clamped box = only in-bounds patch pixels count (OpenCV's crop)
    let x0 = x.saturating_sub(NLM_PATCH);
    let x1 = (x + NLM_PATCH).min(w - 1);
    let y0 = y.saturating_sub(NLM_PATCH);
    let y1 = (y + NLM_PATCH).min(h - 1);
    let a = (y1 + 1) * (w + 1);
    let b = y0 * (w + 1);
    ii[a + x1 + 1] - ii[b + x1 + 1] - ii[a + x0] + ii[b + x0]
}

/// One NLM pass over `pl` (1 luma plane, or the 2 chroma planes whose joint
/// distances share one weight flow); returns the smoothed planes.
pub(crate) fn nlm_pass(pl: &[&[f64]], w: usize, h: usize, h_sq: f64) -> Vec<Vec<f64>> {
    let n = w * h;
    let npl = pl.len();
    let mut acc_w = vec![0.0f64; n];
    let mut acc_v: Vec<Vec<f64>> = (0..npl).map(|_| vec![0.0f64; n]).collect();
    let mut ii = vec![0.0f64; (w + 1) * (h + 1)]; // distances, then weights
    let mut iv: Vec<Vec<f64>> = (0..npl).map(|_| vec![0.0f64; (w + 1) * (h + 1)]).collect();
    let mut wt = vec![0.0f64; n];
    let mut dp = vec![0.0f64; n];
    let mut wv = vec![0.0f64; n];
    for sy in -NLM_SEARCH..=NLM_SEARCH {
        for sx in -NLM_SEARCH..=NLM_SEARCH {
            // squared diff plane against the shifted sample (borders clamp)
            for y in 0..h {
                crate::cancel_checkpoint();
                let ty = ((y as i64 + sy).clamp(0, h as i64 - 1)) as usize * w;
                for x in 0..w {
                    let q = ty + ((x as i64 + sx).clamp(0, w as i64 - 1)) as usize;
                    let p = y * w + x;
                    let d0 = pl[0][p] - pl[0][q];
                    let mut d = d0 * d0;
                    if npl == 2 {
                        let d1 = pl[1][p] - pl[1][q];
                        d += d1 * d1;
                    }
                    dp[p] = d;
                }
            }
            nlm_integral(&dp, w, h, &mut ii);
            for y in 0..h {
                crate::cancel_checkpoint();
                for x in 0..w {
                    wt[y * w + x] = (-(nlm_box_sum(&ii, w, h, x, y) / h_sq)).exp();
                }
            }
            nlm_integral(&wt, w, h, &mut ii);
            for c in 0..npl {
                for p in 0..n {
                    wv[p] = wt[p] * pl[c][p];
                }
                nlm_integral(&wv, w, h, &mut iv[c]);
            }
            for y in 0..h {
                crate::cancel_checkpoint();
                for x in 0..w {
                    let p = y * w + x;
                    acc_w[p] += nlm_box_sum(&ii, w, h, x, y);
                    for c in 0..npl {
                        acc_v[c][p] += nlm_box_sum(&iv[c], w, h, x, y);
                    }
                }
            }
        }
    }
    (0..npl)
        .map(|c| (0..n).map(|p| acc_v[c][p] / acc_w[p]).collect())
        .collect()
}

/// The shift (0,0) always contributes w=1, so acc_w never underflows.
fn nlm_denoise(data: &mut [u8], w: usize, h: usize, h_y: f64, h_c: f64, detail: f64, k: f64) {
    let n = w * h;
    let mut yp = vec![0.0f64; n];
    let mut cbp = vec![0.0f64; n];
    let mut crp = vec![0.0f64; n];
    for (p, px) in data.chunks_exact(4).enumerate() {
        let y = 299.0 * px[0] as f64 + 587.0 * px[1] as f64 + 114.0 * px[2] as f64;
        yp[p] = y;
        cbp[p] = 1000.0 * px[2] as f64 - y;
        crp[p] = 1000.0 * px[0] as f64 - y;
    }
    // h arrives in the 0..255 luma scale; the planes are ×1000, so h² scales ×1e6
    let yo = nlm_pass(&[&yp], w, h, h_y * h_y * 1e6 * detail).remove(0);
    let (cbo, cro): (Vec<f64>, Vec<f64>);
    if h_c > 0.0 {
        let mut co = nlm_pass(&[&cbp, &crp], w, h, h_c * h_c * 1e6 * detail);
        cbo = co.remove(0);
        cro = co.remove(0);
    } else {
        cbo = cbp;
        cro = crp;
    }
    for (p, px) in data.chunks_exact_mut(4).enumerate() {
        let (y, cb, cr) = (yo[p], cbo[p], cro[p]);
        let r = clamp((y + cr) / 1000.0, 0.0, 255.0);
        let b = clamp((y + cb) / 1000.0, 0.0, 255.0);
        let g = clamp((587.0 * y - 299.0 * cr - 114.0 * cb) / 587000.0, 0.0, 255.0);
        px[0] = ties_even_u8_f64(px[0] as f64 + (r - px[0] as f64) * k);
        px[1] = ties_even_u8_f64(px[1] as f64 + (g - px[1] as f64) * k);
        px[2] = ties_even_u8_f64(px[2] as f64 + (b - px[2] as f64) * k);
    }
}

/// applyAdjustment: linear documents decode the buffer (except the LUT-kind
/// short list), run the kernel, re-encode.
pub fn apply_adjustment(
    data: &mut [u8],
    adj: &serde_json::Value,
    strength: f64,
    w: usize,
    h: usize,
    linear: bool,
    gray: bool,
) {
    if strength <= 0.0 {
        return;
    }
    let ty = adj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if linear {
        let encoded_lut = matches!(ty, "exposure" | "levels" | "brightness-contrast" | "hue-saturation" | "photo-filter" | "black-white")
            || (ty == "curves" && adj.get("channels").is_none());
        if encoded_lut {
            apply_kernel(data, adj, strength, w, h, true, gray);
            return;
        }
        for p in data.chunks_exact_mut(4) {
            for c in 0..3 {
                p[c] = js_round(view_to_lin(p[c] as f64 / 255.0) * 255.0) as u8;
            }
        }
        apply_kernel(data, adj, strength, w, h, true, gray);
        for p in data.chunks_exact_mut(4) {
            for c in 0..3 {
                p[c] = js_round(lin_to_view(p[c] as f64 / 255.0) * 255.0) as u8;
            }
        }
        return;
    }
    apply_kernel(data, adj, strength, w, h, false, gray);
}

/// u8 straight → premultiplied f32 plane (the radius-field blurs' input).
fn to_premul_plane(adjusted: &[u8]) -> Vec<f32> {
    let mut plane = vec![0.0f32; adjusted.len()];
    for (p, a) in plane.chunks_exact_mut(4).zip(adjusted.chunks_exact(4)) {
        let al = a[3] as f32 / 255.0;
        p[0] = a[0] as f32 * al;
        p[1] = a[1] as f32 * al;
        p[2] = a[2] as f32 * al;
        p[3] = a[3] as f32;
    }
    plane
}

/// premultiplied f32 plane → u8 straight (clamped, ties-even — the
/// Uint8ClampedArray store).
fn from_premul_plane(adjusted: &mut [u8], plane: &[f32]) {
    for (a, p) in adjusted.chunks_exact_mut(4).zip(plane.chunks_exact(4)) {
        let al = p[3];
        if al <= 0.0 {
            a.fill(0);
        } else {
            a[0] = ties_even_u8_f64((p[0] * 255.0 / al) as f64);
            a[1] = ties_even_u8_f64((p[1] * 255.0 / al) as f64);
            a[2] = ties_even_u8_f64((p[2] * 255.0 / al) as f64);
            a[3] = ties_even_u8_f64(al as f64);
        }
    }
}

fn apply_kernel(
    data: &mut [u8],
    adj: &serde_json::Value,
    strength: f64,
    w: usize,
    h: usize,
    linear: bool,
    gray: bool,
) {
    let ty = adj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    // neighborhood ops mix through a temp buffer
    if matches!(
        ty,
        "gaussian-blur"
            | "motion-blur"
            | "lens-correction"
            | "chromatic-aberration"
            | "progressive-blur"
            | "rgb-split"
            | "field-blur"
            | "wave"
            | "tilt-shift"
            | "radial-blur"
            | "lens-effects"
    ) {
        let n = data.len();
        let mut adjusted = data.to_vec();
        match ty {
            "rgb-split" => rgb_split(
                &mut adjusted,
                w,
                h,
                f_of(Some(adj), "amount"),
                adj.get("radial").and_then(|v| v.as_bool()).unwrap_or(false),
                f_of(Some(adj), "blur"),
            ),
            "lens-effects" => crate::lensfx::apply_lens_effect(&mut adjusted, w, h, adj),
            "lens-correction" => lens_distort(&mut adjusted, w, h, (f_of(Some(adj), "distortion") / 100.0) * 0.35),
            "chromatic-aberration" => chromatic_shift(&mut adjusted, w, h, f_of(Some(adj), "amount")),
            "gaussian-blur" => box_blur3(&mut adjusted, w, h, f_of(Some(adj), "radius")),
            "field-blur" => {
                let mut plane = to_premul_plane(&adjusted);
                crate::pblur::field_blur_plane(&mut plane, w, h, adj);
                from_premul_plane(&mut adjusted, &plane);
            }
            "wave" => {
                let mut plane = to_premul_plane(&adjusted);
                crate::pblur::wave_plane(&mut plane, w, h, adj);
                from_premul_plane(&mut adjusted, &plane);
            }
            "tilt-shift" => {
                let mut plane = to_premul_plane(&adjusted);
                crate::pblur::tilt_shift_plane(&mut plane, w, h, adj);
                from_premul_plane(&mut adjusted, &plane);
            }
            "radial-blur" => {
                let mut plane = to_premul_plane(&adjusted);
                crate::pblur::radial_blur_plane(&mut plane, w, h, adj);
                from_premul_plane(&mut adjusted, &plane);
            }
            "progressive-blur" => {
                let mut plane = vec![0.0f32; n];
                for (p, a) in plane.chunks_exact_mut(4).zip(adjusted.chunks_exact(4)) {
                    let al = a[3] as f32 / 255.0;
                    p[0] = a[0] as f32 * al;
                    p[1] = a[1] as f32 * al;
                    p[2] = a[2] as f32 * al;
                    p[3] = a[3] as f32;
                }
                crate::pblur::progressive_blur_plane(&mut plane, w, h, adj);
                for (a, p) in adjusted.chunks_exact_mut(4).zip(plane.chunks_exact(4)) {
                    let al = p[3];
                    if al <= 0.0 {
                        a.fill(0);
                    } else {
                        a[0] = ties_even_u8_f64((p[0] * 255.0 / al) as f64);
                        a[1] = ties_even_u8_f64((p[1] * 255.0 / al) as f64);
                        a[2] = ties_even_u8_f64((p[2] * 255.0 / al) as f64);
                        a[3] = ties_even_u8_f64(al as f64);
                    }
                }
            }
            _ => {
                // motion blur
                let rad = f_of(Some(adj), "angle") * std::f64::consts::PI / 180.0;
                let dx = rad.cos();
                let dy = -rad.sin();
                let steps = (f_of(Some(adj), "distance").round().max(1.0)) as usize;
                let mut acc = vec![0.0f32; n];
                let wgt = 1.0 / steps as f32;
                for s in 0..steps {
                    let t = s as f64 - (steps as f64 - 1.0) / 2.0;
                    let ox = (dx * t).round() as i64;
                    let oy = (dy * t).round() as i64;
                    for y in 0..h as i64 {
                        crate::cancel_checkpoint();
                        let sy = (y + oy).clamp(0, h as i64 - 1) as usize;
                        for x in 0..w as i64 {
                            let sx = (x + ox).clamp(0, w as i64 - 1) as usize;
                            let si = (sy * w + sx) * 4;
                            let o = (y as usize * w + x as usize) * 4;
                            for c in 0..4 {
                                acc[o + c] += adjusted[si + c] as f32 * wgt;
                            }
                        }
                    }
                }
                for (a, v) in adjusted.iter_mut().zip(acc.iter()) {
                    *a = ties_even_u8_f64(*v as f64);
                }
            }
        }
        if strength >= 1.0 {
            data.copy_from_slice(&adjusted);
        } else {
            for (d, a) in data.iter_mut().zip(adjusted.iter()) {
                *d = ties_even_u8_f64(*d as f64 + (*a as f64 - *d as f64) * strength);
            }
        }
        return;
    }

    if ty == "camera-raw" {
        crate::crt::apply_camera_raw(data, w, h, adj, strength);
        return;
    }

    if let Some(lut) = build_lut(adj, linear, gray) {
        if strength >= 1.0 {
            for p in data.chunks_exact_mut(4) {
                p[0] = lut[p[0] as usize];
                p[1] = lut[p[1] as usize];
                p[2] = lut[p[2] as usize];
            }
        } else {
            for p in data.chunks_exact_mut(4) {
                p[0] = ties_even_u8_f64(p[0] as f64 + (lut[p[0] as usize] as f64 - p[0] as f64) * strength);
                p[1] = ties_even_u8_f64(p[1] as f64 + (lut[p[1] as usize] as f64 - p[1] as f64) * strength);
                p[2] = ties_even_u8_f64(p[2] as f64 + (lut[p[2] as usize] as f64 - p[2] as f64) * strength);
            }
        }
        return;
    }
    if ty == "curves" && adj.get("channels").is_some() {
        let ch = adj.get("channels").unwrap();
        let pts_of = |v: Option<&serde_json::Value>| -> Option<Vec<(f64, f64)>> {
            let pts = json_points(v?);
            if pts.len() >= 2 {
                Some(pts)
            } else {
                None
            }
        };
        let ch_luts = [
            pts_of(ch.get("red")),
            pts_of(ch.get("green")),
            pts_of(ch.get("blue")),
        ]
        .map(|p| p.map(|pts| curve_lut(&pts)));
        let master = pts_of(adj.get("points")).map(|pts| curve_lut(&pts));
        if ch_luts.iter().any(|l| l.is_some()) || master.is_some() {
            let luts = [
                ch_luts[0].unwrap_or_else(identity_lut),
                ch_luts[1].unwrap_or_else(identity_lut),
                ch_luts[2].unwrap_or_else(identity_lut),
            ];
            for p in data.chunks_exact_mut(4) {
                for c in 0..3 {
                    let mut v = luts[c][p[c] as usize];
                    if let Some(m) = &master {
                        v = m[v as usize];
                    }
                    p[c] = ties_even_u8_f64(p[c] as f64 + (v as f64 - p[c] as f64) * strength);
                }
            }
            return;
        }
    }
    match ty {
        "hue-saturation" => {
            let hue = f_of(Some(adj), "hue");
            let saturation = f_of(Some(adj), "saturation");
            let lightness = f_of(Some(adj), "lightness");
            let colorize = adj.get("colorize").and_then(|v| v.as_bool()).unwrap_or(false);
            let ds = clamp(saturation / 100.0, -1.0, 1.0);
            let dl = clamp(lightness / 100.0, -1.0, 1.0);
            if linear {
                let hdr_sat_factor = |s: f64| -> f64 {
                    if s <= 0.0 {
                        1.0 - (-s * 256.0 + 1e-4).floor() / 256.0
                    } else {
                        let steps = (s * 254.0 + 1e-4).floor() as u32;
                        (65280u32 / 255u32.saturating_sub(steps).max(1)).min(32767) as f64 / 256.0
                    }
                };
                let hue_rgb = |hh: f64, lo: f64, hi: f64| -> [f64; 3] {
                    let h6 = hh.rem_euclid(1.0) * 6.0;
                    let c = hi - lo;
                    let x = c * (1.0 - ((h6 % 2.0) - 1.0).abs());
                    if h6 < 1.0 {
                        [hi, lo + x, lo]
                    } else if h6 < 2.0 {
                        [lo + x, hi, lo]
                    } else if h6 < 3.0 {
                        [lo, hi, lo + x]
                    } else if h6 < 4.0 {
                        [lo, lo + x, hi]
                    } else if h6 < 5.0 {
                        [lo + x, lo, hi]
                    } else {
                        [hi, lo, lo + x]
                    }
                };
                let lighten_lin = |v: f64| if dl > 0.0 { v + (1.0 - v) * dl } else { v * (1.0 + dl) };
                if colorize {
                    let sat = ds.abs() * (1.0 - dl.abs());
                    let hh = hue.rem_euclid(360.0) / 360.0;
                    for p in data.chunks_exact_mut(4) {
                        let lr = view_to_lin(p[0] as f64 / 255.0);
                        let lg = view_to_lin(p[1] as f64 / 255.0);
                        let lb = view_to_lin(p[2] as f64 / 255.0);
                        let ll0 = (lr.max(lg).max(lb) + lr.min(lg).min(lb)) * 0.5;
                        let ll = lighten_lin(ll0);
                        let ch = (1.0 - (2.0 * ll - 1.0).abs()) * sat;
                        let out = hue_rgb(hh, ll - ch * 0.5, ll + ch * 0.5);
                        for c in 0..3 {
                            let v = lin_to_view(clamp(out[c], 0.0, 1.0)) * 255.0;
                            p[c] = ties_even_u8_f64(p[c] as f64 + (v - p[c] as f64) * strength);
                        }
                    }
                    return;
                }
                let sf = hdr_sat_factor(ds);
                let dh = hue / 360.0;
                for p in data.chunks_exact_mut(4) {
                    let r = lighten_lin(view_to_lin(p[0] as f64 / 255.0));
                    let g = lighten_lin(view_to_lin(p[1] as f64 / 255.0));
                    let b = lighten_lin(view_to_lin(p[2] as f64 / 255.0));
                    let mx = r.max(g).max(b);
                    let mn = r.min(g).min(b);
                    let ll = (mx + mn) * 0.5;
                    let delta = mx - mn;
                    let hh = if delta > 0.0 {
                        (if mx == r {
                            (g - b) / delta + if g < b { 6.0 } else { 0.0 }
                        } else if mx == g {
                            (b - r) / delta + 2.0
                        } else {
                            (r - g) / delta + 4.0
                        }) / 6.0
                    } else {
                        0.0
                    };
                    let d2 = delta * sf;
                    let out = hue_rgb(hh + dh, ll - d2 * 0.5, ll + d2 * 0.5);
                    for c in 0..3 {
                        let v = lin_to_view(clamp(out[c], 0.0, 1.0)) * 255.0;
                        p[c] = ties_even_u8_f64(p[c] as f64 + (v - p[c] as f64) * strength);
                    }
                }
                return;
            }
            let lighten = |v: f64| if dl > 0.0 { v + (255.0 - v) * dl } else { v * (1.0 + dl) };
            for p in data.chunks_exact_mut(4) {
                if colorize {
                    let (h, _s, l) = rgb_to_hsl(p[0] as f64, p[1] as f64, p[2] as f64);
                    let h2 = if hue < 0.0 { hue + 360.0 } else { hue };
                    // A/B'd (byte-domain lift, 2026-11-04): neutral on the
                    // corpus — the rgb8 colorize residual (1.27, p98 2) is
                    // HSL↔RGB arithmetic precision, documented in the round-5
                    // record
                    let l2 = l + if dl > 0.0 { (1.0 - l) * dl } else { l * dl };
                    let (r2, g2, b2) = hsl_to_rgb(h2, clamp(ds.abs(), 0.0, 1.0), clamp(l2, 0.0, 1.0));
                    p[0] = ties_even_u8_f64(p[0] as f64 + (r2 - p[0] as f64) * strength);
                    p[1] = ties_even_u8_f64(p[1] as f64 + (g2 - p[1] as f64) * strength);
                    p[2] = ties_even_u8_f64(p[2] as f64 + (b2 - p[2] as f64) * strength);
                } else {
                    let (h, s, l) = rgb_to_hsl(lighten(p[0] as f64), lighten(p[1] as f64), lighten(p[2] as f64));
                    let s2 = clamp(
                        if ds > 0.0 { s / (1.0 - ds).max(1.0 / 512.0) } else { s * (1.0 + ds) },
                        0.0,
                        1.0,
                    );
                    let (r2, g2, b2) = hsl_to_rgb(h + hue, s2, l);
                    p[0] = ties_even_u8_f64(p[0] as f64 + (r2 - p[0] as f64) * strength);
                    p[1] = ties_even_u8_f64(p[1] as f64 + (g2 - p[1] as f64) * strength);
                    p[2] = ties_even_u8_f64(p[2] as f64 + (b2 - p[2] as f64) * strength);
                }
            }
            return;
        }
        "threshold" => {
            let cut = 100.0 * f_of(Some(adj), "level") - 50.0;
            for p in data.chunks_exact_mut(4) {
                let white = 30.0 * p[0] as f64 + 59.0 * p[1] as f64 + 11.0 * p[2] as f64 > cut;
                let v = if white { 255.0 } else { 0.0 };
                for c in 0..3 {
                    p[c] = ties_even_u8_f64(p[c] as f64 + (v - p[c] as f64) * strength);
                }
            }
            return;
        }
        "posterize" => {
            let levels = f_of(Some(adj), "levels").max(2.0);
            let mut lut = [0u8; 256];
            for (v, o) in lut.iter_mut().enumerate() {
                *o = js_round(((v as f64 * levels) / 256.0).floor() * (255.0 / (levels - 1.0))) as u8;
            }
            for p in data.chunks_exact_mut(4) {
                for c in 0..3 {
                    p[c] = ties_even_u8_f64(p[c] as f64 + (lut[p[c] as usize] as f64 - p[c] as f64) * strength);
                }
            }
            return;
        }
        "channel-mixer" => {
            #[derive(Clone, Copy)]
            struct Row {
                r: f64,
                g: f64,
                b: f64,
                k: f64,
            }
            let row_of = |v: Option<&serde_json::Value>| -> Option<Row> {
                let o = v?;
                Some(Row {
                    r: f_of(Some(o), "red"),
                    g: f_of(Some(o), "green"),
                    b: f_of(Some(o), "blue"),
                    k: f_of(Some(o), "const"),
                })
            };
            let id_row = |n: usize| Row {
                r: if n == 0 { 100.0 } else { 0.0 },
                g: if n == 1 { 100.0 } else { 0.0 },
                b: if n == 2 { 100.0 } else { 0.0 },
                k: 0.0,
            };
            let touched = |m: Row| m.r != 0.0 || m.g != 0.0 || m.b != 0.0 || m.k != 0.0;
            let monochrome = adj.get("monochrome").and_then(|v| v.as_bool()).unwrap_or(false);
            let rr = row_of(adj.get("red")).filter(|m| touched(*m)).unwrap_or_else(|| id_row(0));
            let gg = row_of(adj.get("green")).filter(|m| touched(*m)).unwrap_or_else(|| id_row(1));
            let bb = row_of(adj.get("blue")).filter(|m| touched(*m)).unwrap_or_else(|| id_row(2));
            let gy = row_of(adj.get("gray")).filter(|m| touched(*m));
            for p in data.chunks_exact_mut(4) {
                let (r, g, b) = (p[0] as f64, p[1] as f64, p[2] as f64);
                let (r2, g2, b2);
                if linear {
                    let m2 = |m: Row| Row { r: m.r / 100.0, g: m.g / 100.0, b: m.b / 100.0, k: (m.k * 255.0) / 200.0 };
                    let mix = |m: Row| r * m.r + g * m.g + b * m.b + m.k;
                    if monochrome {
                        let gy2 = m2(gy.unwrap_or(Row { r: 100.0, g: 0.0, b: 0.0, k: 0.0 }));
                        let y = mix(gy2);
                        r2 = y;
                        g2 = y;
                        b2 = y;
                    } else {
                        r2 = mix(m2(rr));
                        g2 = mix(m2(gg));
                        b2 = mix(m2(bb));
                    }
                } else if monochrome {
                    let m = gy.unwrap_or(Row { r: 100.0, g: 0.0, b: 0.0, k: 0.0 });
                    let y = (r * m.r + g * m.g + b * m.b) / 100.0 + m.k * 255.0 / 100.0;
                    r2 = y;
                    g2 = y;
                    b2 = y;
                } else {
                    let mix = |m: Row| (r * m.r + g * m.g + b * m.b) / 100.0 + m.k * 255.0 / 100.0;
                    r2 = mix(rr);
                    g2 = mix(gg);
                    b2 = mix(bb);
                }
                if !linear {
                    // non-linear clamps each mixed value before the mix
                    p[0] = ties_even_u8_f64(p[0] as f64 + (clamp(r2, 0.0, 255.0) - p[0] as f64) * strength);
                    p[1] = ties_even_u8_f64(p[1] as f64 + (clamp(g2, 0.0, 255.0) - p[1] as f64) * strength);
                    p[2] = ties_even_u8_f64(p[2] as f64 + (clamp(b2, 0.0, 255.0) - p[2] as f64) * strength);
                } else {
                    p[0] = ties_even_u8_f64(p[0] as f64 + (r2 - p[0] as f64) * strength);
                    p[1] = ties_even_u8_f64(p[1] as f64 + (g2 - p[1] as f64) * strength);
                    p[2] = ties_even_u8_f64(p[2] as f64 + (b2 - p[2] as f64) * strength);
                }
            }
            return;
        }
        "selective-color" => {
            let order = ["reds", "yellows", "greens", "cyans", "blues", "magentas", "whites", "neutrals", "blacks"];
            let ranges = adj.get("ranges");
            let table: Vec<[f64; 4]> = order
                .iter()
                .map(|k| {
                    let d = ranges
                        .and_then(|r| r.get(k))
                        .and_then(|v| v.as_array())
                        .map(|a| {
                            let mut o = [0.0f64; 4];
                            for (i, x) in a.iter().take(4).enumerate() {
                                o[i] = clamp(x.as_f64().unwrap_or(0.0), -100.0, 100.0) / 100.0;
                            }
                            o
                        })
                        .unwrap_or([0.0; 4]);
                    d
                })
                .collect();
            let relative = adj.get("relative").and_then(|v| v.as_bool()).unwrap_or(false);
            for p in data.chunks_exact_mut(4) {
                let c = [p[0] as f64 / 255.0, p[1] as f64 / 255.0, p[2] as f64 / 255.0];
                let wgt = selective_weights(&c);
                let mut delta = [0.0f64; 3];
                for (r, a) in table.iter().enumerate() {
                    let wr = wgt[r];
                    if wr <= 0.0 {
                        continue;
                    }
                    for ch in 0..3 {
                        let ink = 1.0 - c[ch];
                        let d = if relative {
                            let ink1 = clamp(ink + a[ch] * ink, 0.0, 1.0);
                            let ink2 = clamp(ink1 + a[3] * ink1, 0.0, 1.0);
                            ink2 - ink
                        } else {
                            let raw = a[ch] + a[3];
                            if raw > 0.0 {
                                raw * (2.0 * (1.0 - ink)).min(1.0)
                            } else {
                                raw * (2.0 * ink).min(1.0)
                            }
                        };
                        delta[ch] += d * wr;
                    }
                }
                for ch in 0..3 {
                    let v = clamp(c[ch] - delta[ch], 0.0, 1.0) * 255.0;
                    p[ch] = ties_even_u8_f64(p[ch] as f64 + (v - p[ch] as f64) * strength);
                }
            }
            return;
        }
        _ => {}
    }
    apply_kernel_rest(data, adj, strength, w, h, linear);
}

fn identity_lut() -> [u8; 256] {
    let mut lut = [0u8; 256];
    for (i, v) in lut.iter_mut().enumerate() {
        *v = i as u8;
    }
    lut
}

/// applyKernel's tail — the per-pixel kinds after the LUT/early arms.
fn apply_kernel_rest(
    data: &mut [u8],
    adj: &serde_json::Value,
    strength: f64,
    w: usize,
    h: usize,
    linear: bool,
) {
    let ty = adj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match ty {
        "photo-filter" if linear => {
            let color = json_color(adj.get("color"));
            let m = photo_filter_matrix(
                [color[0] / 255.0, color[1] / 255.0, color[2] / 255.0],
                f_of(Some(adj), "density") / 100.0,
                adj.get("preserveLuminosity").and_then(|v| v.as_bool()) != Some(false),
            );
            let mut lin_lut = [0.0f64; 256];
            for (v, o) in lin_lut.iter_mut().enumerate() {
                *o = view_to_lin(v as f64 / 255.0);
            }
            for p in data.chunks_exact_mut(4) {
                let c = [lin_lut[p[0] as usize], lin_lut[p[1] as usize], lin_lut[p[2] as usize]];
                for r in 0..3 {
                    let v = lin_to_view(clamp(m[r][0] * c[0] + m[r][1] * c[1] + m[r][2] * c[2], 0.0, 1.0)) * 255.0;
                    p[r] = ties_even_u8_f64(p[r] as f64 + (v - p[r] as f64) * strength);
                }
            }
        }
        "photo-filter" => {
            let color = json_color(adj.get("color"));
            let m = photo_filter_matrix(
                [color[0] / 255.0, color[1] / 255.0, color[2] / 255.0],
                f_of(Some(adj), "density") / 100.0,
                false,
            );
            let pl = adj.get("preserveLuminosity").and_then(|v| v.as_bool()) != Some(false);
            for p in data.chunks_exact_mut(4) {
                let c = [p[0] as f64 / 255.0, p[1] as f64 / 255.0, p[2] as f64 / 255.0];
                let lin = [srgb_to_lin(c[0]), srgb_to_lin(c[1]), srgb_to_lin(c[2])];
                let mut out = [
                    lin_to_srgb(m[0][0] * lin[0] + m[0][1] * lin[1] + m[0][2] * lin[2]),
                    lin_to_srgb(m[1][0] * lin[0] + m[1][1] * lin[1] + m[1][2] * lin[2]),
                    lin_to_srgb(m[2][0] * lin[0] + m[2][1] * lin[1] + m[2][2] * lin[2]),
                ];
                if pl {
                    out = set_lum(&out, lum601(&c));
                }
                for ch in 0..3 {
                    p[ch] = ties_even_u8_f64(p[ch] as f64 + (clamp(out[ch], 0.0, 1.0) * 255.0 - p[ch] as f64) * strength);
                }
            }
        }
        "vibrance" => {
            let v = clamp(f_of(Some(adj), "vibrance") / 100.0, -1.0, 1.0);
            let s = clamp(f_of(Some(adj), "saturation") / 100.0, -1.0, 1.0);
            for p in data.chunks_exact_mut(4) {
                let mut l = [
                    srgb_to_lin(p[0] as f64 / 255.0),
                    srgb_to_lin(p[1] as f64 / 255.0),
                    srgb_to_lin(p[2] as f64 / 255.0),
                ];
                if v != 0.0 {
                    l = vibrance_lin(&l, v);
                }
                if s != 0.0 {
                    let g = 0.288 * l[0] + 0.712 * l[1];
                    for x in l.iter_mut() {
                        *x = clamp(g + (1.0 + s) * (*x - g), 0.0, 1.0);
                    }
                }
                for ch in 0..3 {
                    p[ch] = ties_even_u8_f64(p[ch] as f64 + (lin_to_srgb(l[ch]) * 255.0 - p[ch] as f64) * strength);
                }
            }
        }
        "gradient-map" => {
            let mut stops: Vec<Stop> = adj
                .get("stops")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|s| {
                            Some(Stop { pos: s.get("pos")?.as_f64()?, color: json_color(s.get("color")) })
                        })
                        .collect()
                })
                .unwrap_or_default();
            stops.sort_by(|a, b| a.pos.total_cmp(&b.pos));
            let opts = GradientOptions {
                midpoints: adj.get("midpoints").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_f64()).collect()),
                smoothness: opt_f(Some(adj), "smoothness"),
                method: adj.get("method").and_then(|v| v.as_str()).map(String::from),
            };
            let reversed = adj.get("reversed").and_then(|v| v.as_bool()).unwrap_or(false);
            // 256-entry LUT on the driver (Float32Array in the TS — f32 stores)
            let mut lut = [0.0f32; 256 * 3];
            for (v, o) in lut.chunks_exact_mut(3).enumerate() {
                let t = if reversed { (255 - v) as f64 / 255.0 } else { v as f64 / 255.0 };
                let [r, g, b] = sample_gradient(&stops, t, &opts);
                o[0] = r as f32;
                o[1] = g as f32;
                o[2] = b as f32;
            }
            for p in data.chunks_exact_mut(4) {
                let luma = js_round(0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64);
                let k = (luma.clamp(0.0, 255.0) as usize) * 3;
                for ch in 0..3 {
                    p[ch] = ties_even_u8_f64(p[ch] as f64 + (lut[k + ch] as f64 - p[ch] as f64) * strength);
                }
            }
        }
        "black-white" => {
            let tint = adj.get("tintColor").map(|v| json_color(Some(v)));
            let six: Option<[f64; 6]> = if adj.get("reds").is_some() {
                Some(
                    ["reds", "yellows", "greens", "cyans", "blues", "magentas"]
                        .map(|k| f_of(Some(adj), k) / 100.0),
                )
            } else {
                None
            };
            let (r_w, g_w, b_w) = (
                f_of(Some(adj), "red"),
                f_of(Some(adj), "green"),
                f_of(Some(adj), "blue"),
            );
            if linear {
                let mut lin_lut = [0.0f64; 256];
                for (v, o) in lin_lut.iter_mut().enumerate() {
                    *o = view_to_lin(v as f64 / 255.0);
                }
                let t = tint.map(|c| [c[0] / 255.0, c[1] / 255.0, c[2] / 255.0]);
                let tl = t.map(|c| 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]).unwrap_or(0.0);
                for p in data.chunks_exact_mut(4) {
                    let (r, g, b) = (lin_lut[p[0] as usize], lin_lut[p[1] as usize], lin_lut[p[2] as usize]);
                    let gray = if let Some(sx) = six {
                        let max = r.max(g).max(b);
                        let min = r.min(g).min(b);
                        let mid = r + g + b - max - min;
                        let primary = if r >= g && r >= b { 0 } else if g >= b { 2 } else { 4 };
                        let secondary = if b <= r && b <= g { 1 } else if r <= g { 3 } else { 5 };
                        clamp(min + (mid - min) * sx[secondary] + (max - mid) * sx[primary], 0.0, 16.0)
                    } else {
                        clamp(r * r_w + g * g_w + b * b_w, 0.0, 16.0)
                    };
                    let mut out = [gray; 3];
                    if let Some(tc) = t {
                        let d = gray - tl;
                        out = [tc[0] + d, tc[1] + d, tc[2] + d];
                        let mn = out[0].min(out[1]).min(out[2]);
                        if mn < 0.0 {
                            let ll = 0.3 * out[0] + 0.59 * out[1] + 0.11 * out[2];
                            let dd = ll - mn;
                            if ll > 0.0 && dd > 0.0 {
                                for c in &mut out {
                                    *c = ll + ((*c - ll) * ll) / dd;
                                }
                            } else {
                                out = [ll; 3];
                            }
                        }
                    }
                    for ch in 0..3 {
                        let v = lin_to_view(clamp(out[ch], 0.0, 1.0)) * 255.0;
                        p[ch] = ties_even_u8_f64(p[ch] as f64 + (v - p[ch] as f64) * strength);
                    }
                }
                return;
            }
            for p in data.chunks_exact_mut(4) {
                let gray;
                if let Some(sx) = six {
                    let (r, g, b) = (p[0] as f64 / 255.0, p[1] as f64 / 255.0, p[2] as f64 / 255.0);
                    let max = r.max(g).max(b);
                    let min = r.min(g).min(b);
                    let mid = r + g + b - max - min;
                    let primary = if r >= g && r >= b { 0 } else if g >= b { 2 } else { 4 };
                    let secondary = if b <= r && b <= g { 1 } else if r <= g { 3 } else { 5 };
                    gray = clamp(
                        (min + (mid - min) * sx[secondary] + (max - mid) * sx[primary]) * 255.0,
                        0.0,
                        255.0,
                    );
                } else {
                    gray = clamp(p[0] as f64 * r_w + p[1] as f64 * g_w + p[2] as f64 * b_w, 0.0, 255.0);
                }
                let mut r2 = gray;
                let mut g2 = gray;
                let mut b2 = gray;
                if let Some(t) = tint {
                    let s = set_lum(&[t[0] / 255.0, t[1] / 255.0, t[2] / 255.0], gray / 255.0);
                    r2 = clamp(s[0] * 255.0, 0.0, 255.0);
                    g2 = clamp(s[1] * 255.0, 0.0, 255.0);
                    b2 = clamp(s[2] * 255.0, 0.0, 255.0);
                }
                p[0] = ties_even_u8_f64(p[0] as f64 + (r2 - p[0] as f64) * strength);
                p[1] = ties_even_u8_f64(p[1] as f64 + (g2 - p[1] as f64) * strength);
                p[2] = ties_even_u8_f64(p[2] as f64 + (b2 - p[2] as f64) * strength);
            }
        }
        "color-balance" => {
            let tones: [[f64; 3]; 3] = [
                json_triple(adj.get("shadow")),
                json_triple(adj.get("mid")),
                json_triple(adj.get("highlight")),
            ]
            .map(|t| [clamp(t[0], -100.0, 100.0), clamp(t[1], -100.0, 100.0), clamp(t[2], -100.0, 100.0)]);
            let pl = adj.get("preserveLuminosity").and_then(|v| v.as_bool()).unwrap_or(false);
            // balance_gamma_at: the module-level curve (its comment lives there)
            let own = |t: [f64; 3], ch: usize| t.get(ch).copied().unwrap_or(0.0);
            let max_of = |t: [f64; 3]| t[0].max(t[1]).max(t[2]);
            let min_of = |t: [f64; 3]| t[0].min(t[1]).min(t[2]);
            for ch in 0..3 {
                let [sh, md, hl] = tones;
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
                for i in (ch..data.len()).step_by(4) {
                    let v = data[i] as f64 / 255.0;
                    let out = if v >= w {
                        1.0
                    } else if v <= b {
                        0.0
                    } else {
                        balance_gamma_at((v - b) / (w - b).max(1e-6), gamma)
                    };
                    data[i] = ties_even_u8_f64(data[i] as f64 + (clamp(out * 255.0, 0.0, 255.0) - data[i] as f64) * strength);
                }
            }
        }
        "defringe" => {
            let p_amt = f_of(Some(adj), "purpleAmount") / 100.0;
            let g_amt = f_of(Some(adj), "greenAmount") / 100.0;
            if p_amt <= 0.0 && g_amt <= 0.0 {
                return;
            }
            let (pl_lo, pl_hi) = (f_of(Some(adj), "purpleHueLow"), f_of(Some(adj), "purpleHueHigh"));
            let (gl_lo, gl_hi) = (f_of(Some(adj), "greenHueLow"), f_of(Some(adj), "greenHueHigh"));
            for p in data.chunks_exact_mut(4) {
                let (rn, gn, bn) = (p[0] as f64 / 255.0, p[1] as f64 / 255.0, p[2] as f64 / 255.0);
                let max = rn.max(gn).max(bn);
                let chroma = max - rn.min(gn).min(bn);
                if chroma < 1e-6 {
                    continue;
                }
                let hue = pixel_hue_deg(rn, gn, bn);
                let mut reduce = 0.0f64;
                if p_amt > 0.0 && hue_in_range(hue, pl_lo, pl_hi) {
                    reduce = reduce.max(p_amt);
                }
                if g_amt > 0.0 && hue_in_range(hue, gl_lo, gl_hi) {
                    reduce = reduce.max(g_amt);
                }
                if reduce <= 0.0 {
                    continue;
                }
                let lum = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
                let factor = 1.0 - reduce * (chroma / max);
                for ch in 0..3 {
                    let v = clamp(lum + (p[ch] as f64 / 255.0 - lum) * factor, 0.0, 1.0) * 255.0;
                    p[ch] = ties_even_u8_f64(p[ch] as f64 + (v - p[ch] as f64) * strength);
                }
            }
        }
        "lens-vignette" => {
            let amount = f_of(Some(adj), "amount");
            if amount == 0.0 || w < 1 || h < 1 {
                return;
            }
            let (hw, hh) = (w as f64 / 2.0, h as f64 / 2.0);
            let half_diag = js_hypot(hw, hh);
            let reach = 1.0 + (50.0 - f_of(Some(adj), "midpoint")) / 100.0;
            let mag = (amount.abs() / 100.0).powf(1.15) * 1.98;
            let sign = if amount > 0.0 { 1.0 } else { -1.0 };
            for y in 0..h {
                let dy = y as f64 + 0.5 - hh;
                for x in 0..w {
                    let dx = x as f64 + 0.5 - hw;
                    let distance = js_hypot(dx, dy) / half_diag * reach;
                    let stops = sign * mag * distance.powf(4.3);
                    let k = 2.0f64.powf(stops);
                    let i = (y * w + x) * 4;
                    for ch in 0..3 {
                        data[i + ch] = ties_even_u8_f64(
                            data[i + ch] as f64 + (clamp(data[i + ch] as f64 * k, 0.0, 255.0) - data[i + ch] as f64) * strength,
                        );
                    }
                }
            }
        }
        "calibration" => {
            let tint = f_of(Some(adj), "shadowTint") / 100.0;
            let prim = [
                (f_of(Some(adj), "redHue") / 100.0 * 15.0, f_of(Some(adj), "redSaturation") / 100.0 * 0.45),
                (f_of(Some(adj), "greenHue") / 100.0 * 15.0, f_of(Some(adj), "greenSaturation") / 100.0 * 0.45),
                (f_of(Some(adj), "blueHue") / 100.0 * 15.0, f_of(Some(adj), "blueSaturation") / 100.0 * 0.45),
            ];
            for p in data.chunks_exact_mut(4) {
                let (h, s, l) = rgb_to_hsl(p[0] as f64, p[1] as f64, p[2] as f64);
                let mut hue = h;
                let mut sat = s;
                if l < 0.35 && tint != 0.0 && s > 0.0 {
                    hue = ((hue + tint * 21.6) % 360.0 + 360.0) % 360.0;
                }
                let (r, g, b) = (p[0] as f64, p[1] as f64, p[2] as f64);
                if r.max(g).max(b) - r.min(g).min(b) > 0.00255 {
                    let p2 = if r >= g && r >= b {
                        prim[0]
                    } else if g >= r && g >= b {
                        prim[1]
                    } else {
                        prim[2]
                    };
                    hue = ((hue + p2.0) % 360.0 + 360.0) % 360.0;
                    sat = clamp(sat * (1.0 + p2.1), 0.0, 1.0);
                }
                let (r2, g2, b2) = hsl_to_rgb(hue, sat, l);
                p[0] = ties_even_u8_f64(p[0] as f64 + (r2 - p[0] as f64) * strength);
                p[1] = ties_even_u8_f64(p[1] as f64 + (g2 - p[1] as f64) * strength);
                p[2] = ties_even_u8_f64(p[2] as f64 + (b2 - p[2] as f64) * strength);
            }
        }
        "vignette" => {
            let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
            let max_r = (cx * cx + cy * cy).sqrt();
            let inner = (1.0 - f_of(Some(adj), "feather")) * max_r;
            let amount = f_of(Some(adj), "amount");
            for y in 0..h {
                for x in 0..w {
                    let i = (y * w + x) * 4;
                    let r = ((x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2)).sqrt();
                    let t = if r <= inner {
                        0.0
                    } else {
                        ((r - inner) / (max_r - inner).max(1.0)).min(1.0)
                    };
                    let k = 1.0 - t * t * amount * strength;
                    for ch in 0..3 {
                        data[i + ch] = ties_even_u8_f64(clamp(data[i + ch] as f64 * k, 0.0, 255.0));
                    }
                }
            }
        }
        "bloom" => {
            let threshold = f_of(Some(adj), "threshold");
            let size = f_of(Some(adj), "size");
            let intensity = f_of(Some(adj), "intensity");
            let mut bright = vec![0u8; data.len()];
            for (b, p) in bright.chunks_exact_mut(4).zip(data.chunks_exact(4)) {
                let luma = 0.2126 * p[0] as f64 + 0.7152 * p[1] as f64 + 0.0722 * p[2] as f64;
                if luma >= threshold {
                    b.copy_from_slice(p);
                }
            }
            box_blur3(&mut bright, w, h, size);
            for (p, b) in data.chunks_exact_mut(4).zip(bright.chunks_exact(4)) {
                for ch in 0..3 {
                    let screen = 255.0 - ((255.0 - p[ch] as f64) * (255.0 - b[ch] as f64)) / 255.0;
                    p[ch] = ties_even_u8_f64(p[ch] as f64 + (screen - p[ch] as f64) * intensity * strength);
                }
            }
        }
        "dither" => {
            let n = match adj.get("matrix").and_then(|v| v.as_str()) {
                Some("bayer2") => 2usize,
                Some("bayer4") => 4,
                _ => 8,
            };
            let mut bayer = vec![0u32; 1];
            bayer[0] = 0;
            fn bayer_gen(size: usize) -> Vec<u32> {
                if size == 1 {
                    return vec![0];
                }
                let sub = bayer_gen(size / 2);
                let mut out = Vec::with_capacity(size * size);
                for y in 0..size {
                    for x in 0..size {
                        let q = sub[y % (size / 2) * (size / 2) + x % (size / 2)] * 4;
                        let ox = if x < size / 2 { 0 } else { 1 };
                        let oy = if y < size / 2 { 0 } else { 1 };
                        let v = oy * 2 + ox;
                        let add = if v == 0 { 0 } else if v == 3 { 3 } else if v == 1 { 2 } else { 1 };
                        out.push(q + add);
                    }
                }
                out
            }
            bayer = bayer_gen(n);
            let strength_adj = f_of(Some(adj), "strength");
            for y in 0..h {
                for x in 0..w {
                    let i = (y * w + x) * 4;
                    let t = (bayer[(y % n) * n + (x % n)] as f64 + 0.5) / (n * n) as f64 - 0.5;
                    for ch in 0..3 {
                        data[i + ch] = ties_even_u8_f64(clamp(data[i + ch] as f64 + t * 255.0 * strength_adj * strength, 0.0, 255.0));
                    }
                }
            }
        }
        "scanlines" => {
            let spacing = f_of(Some(adj), "spacing").max(1.0) as usize;
            let thickness = f_of(Some(adj), "thickness") as usize;
            let opacity = f_of(Some(adj), "opacity");
            let k = 1.0 - opacity * strength;
            for y in 0..h {
                if y % spacing >= thickness {
                    continue;
                }
                for x in 0..w {
                    let i = (y * w + x) * 4;
                    for ch in 0..3 {
                        data[i + ch] = ties_even_u8_f64(clamp(data[i + ch] as f64 * k, 0.0, 255.0));
                    }
                }
            }
        }
        "tonal-contrast" => {
            let (hi, md, sh) = (
                f_of(Some(adj), "highlight"),
                f_of(Some(adj), "mid"),
                f_of(Some(adj), "shadow"),
            );
            let bands = |luma: f64| -> [f64; 3] {
                [
                    if luma < 85.0 { (85.0 - luma) / 85.0 } else { 0.0 },
                    if 1.0 - (luma - 128.0).abs() / 85.0 > 0.0 { 1.0 - (luma - 128.0).abs() / 85.0 } else { 0.0 },
                    if luma > 170.0 { (luma - 170.0) / 85.0 } else { 0.0 },
                ]
            };
            for p in data.chunks_exact_mut(4) {
                let luma = 0.2126 * p[0] as f64 + 0.7152 * p[1] as f64 + 0.0722 * p[2] as f64;
                let [wh, wm, ws] = bands(luma);
                let gain = 1.0 + (hi / 100.0) * wh * strength + (md / 100.0) * wm * strength + (sh / 100.0) * ws * strength;
                for ch in 0..3 {
                    p[ch] = ties_even_u8_f64(clamp(p[ch] as f64 * gain, 0.0, 255.0));
                }
            }
        }
        "sharpen" => {
            let mut blurred = data.to_vec();
            box_blur3(&mut blurred, w, h, f_of(Some(adj), "radius").round().max(1.0));
            let k = (f_of(Some(adj), "amount") / 100.0) * strength;
            for (p, b) in data.chunks_exact_mut(4).zip(blurred.chunks_exact(4)) {
                for ch in 0..3 {
                    p[ch] = ties_even_u8_f64(clamp(p[ch] as f64 + (p[ch] as f64 - b[ch] as f64) * k, 0.0, 255.0));
                }
            }
        }
        "denoise" => {
            let src = data.to_vec();
            let mut med = vec![0u8; data.len()];
            let mut win = [0u8; 9];
            for y in 0..h {
                crate::cancel_checkpoint();
                for x in 0..w {
                    let i = (y * w + x) * 4;
                    for ch in 0..3 {
                        let mut n = 0usize;
                        for dy in -1i64..=1 {
                            let sy = ((y as i64 + dy).clamp(0, h as i64 - 1)) as usize;
                            for dx in -1i64..=1 {
                                let sx = ((x as i64 + dx).clamp(0, w as i64 - 1)) as usize;
                                win[n] = src[(sy * w + sx) * 4 + ch];
                                n += 1;
                            }
                        }
                        // insertion sort — median at index 4
                        for a in 1..9 {
                            let v = win[a];
                            let mut b = a as isize - 1;
                            while b >= 0 && win[b as usize] > v {
                                win[b as usize + 1] = win[b as usize];
                                b -= 1;
                            }
                            win[(b + 1) as usize] = v;
                        }
                        med[i + ch] = win[4];
                    }
                    med[i + 3] = src[i + 3];
                }
            }
            let k = (f_of(Some(adj), "strength") / 100.0) * strength;
            for (p, m) in data.chunks_exact_mut(4).zip(med.chunks_exact(4)) {
                for ch in 0..3 {
                    p[ch] = ties_even_u8_f64(p[ch] as f64 + (m[ch] as f64 - p[ch] as f64) * k);
                }
            }
        }
        "halftone" => {
            // the classic Halftone Pattern generator: a cell grid over the
            // image, each cell's mark sized by its own mean luminance
            // (contrast reshapes around mid) — circle / dot / line marks in
            // `color` over `background`. Alpha is untouched. PS generates
            // from the foreground/background pair; the agent surface passes
            // them explicitly.
            let size = (f_of(Some(adj), "size").round().max(1.0)) as usize;
            let contrast = 1.0 + 0.01 * clamp(opt_f(Some(adj), "contrast").unwrap_or(0.0), -100.0, 100.0);
            let col_default = serde_json::json!([0.0, 0.0, 0.0]);
            let bg_default = serde_json::json!([255.0, 255.0, 255.0]);
            let col = json_color(Some(adj.get("color").unwrap_or(&col_default)));
            let bg = json_color(Some(adj.get("background").unwrap_or(&bg_default)));
            let shape = adj.get("shape").and_then(|v| v.as_str()).unwrap_or("circle");
            let cols = (w + size - 1) / size;
            let rows = (h + size - 1) / size;
            let mut luma = vec![0.0f32; cols * rows];
            let src = data.to_vec();
            for cy in 0..rows {
                for cx in 0..cols {
                    let mut sum = 0.0f64;
                    let mut n = 0usize;
                    for y in cy * size..((cy + 1) * size).min(h) {
                        for x in cx * size..((cx + 1) * size).min(w) {
                            let i = (y * w + x) * 4;
                            sum += 0.2126 * src[i] as f64 + 0.7152 * src[i + 1] as f64 + 0.0722 * src[i + 2] as f64;
                            n += 1;
                        }
                    }
                    let l = if n > 0 { sum / (n as f64 * 255.0) } else { 1.0 };
                    luma[cy * cols + cx] = clamp((l - 0.5) * contrast + 0.5, 0.0, 1.0) as f32;
                }
            }
            for y in 0..h {
                crate::cancel_checkpoint();
                let cy = y / size;
                for x in 0..w {
                    let cx = x / size;
                    let l = luma[cy * cols + cx] as f64;
                    let i = (y * w + x) * 4;
                    for ch in 0..3 {
                        let on = match shape {
                            "line" => {
                                let t = l * size as f64;
                                let dy = y as f64 - cy as f64 * size as f64 - size as f64 / 2.0;
                                dy.abs() * 2.0 <= t
                            }
                            "dot" => {
                                let side = l * size as f64;
                                let dx = x as f64 - cx as f64 * size as f64 - size as f64 / 2.0;
                                let dy = y as f64 - cy as f64 * size as f64 - size as f64 / 2.0;
                                dx.abs() * 2.0 <= side && dy.abs() * 2.0 <= side
                            }
                            _ => {
                                let r = l * size as f64 / 2.0;
                                let dx = x as f64 - cx as f64 * size as f64 - (size as f64 - 1.0) / 2.0;
                                let dy = y as f64 - cy as f64 * size as f64 - (size as f64 - 1.0) / 2.0;
                                dx * dx + dy * dy <= r * r
                            }
                        };
                        data[i + ch] = if on { col[ch] as u8 } else { bg[ch] as u8 };
                    }
                }
            }
        }
        "denoise-nlm" => {
            // mirror of the TS dispatch: strength sets the filter size (h) —
            // the mix is the layer opacity, per the standing rule;
            // preserveDetails damps h on structure, colorNoise scales the
            // chroma pass (0 leaves chroma untouched)
            let s = f_of(Some(adj), "strength");
            if s > 0.0 {
                let pd = opt_f(Some(adj), "preserveDetails").unwrap_or(50.0).clamp(0.0, 100.0);
                let cn = opt_f(Some(adj), "colorNoise").unwrap_or(50.0).clamp(0.0, 100.0);
                let hl = 2.0 + s;
                let h_c = if cn > 0.0 { hl * (0.4 + 2.6 * (cn / 100.0)) } else { 0.0 };
                nlm_denoise(data, w, h, hl, h_c, 1.0 - 0.9 * (pd / 100.0), strength);
            }
        }
        "grain" => {
            let seed = opt_f(Some(adj), "seed").unwrap_or(1.0) as u32;
            let size = f_of(Some(adj), "size").round().max(1.0) as usize;
            let amt = (f_of(Some(adj), "amount") / 100.0) * 128.0;
            let cw = ((w + size - 1) / size).max(1);
            let chh = ((h + size - 1) / size).max(1);
            let mut a = seed;
            let mut cells = vec![0.0f64; cw * chh];
            for c in cells.iter_mut() {
                *c = (prng_next(&mut a) * 2.0 - 1.0) * amt;
            }
            for y in 0..h {
                let cy = y / size;
                for x in 0..w {
                    let i = (y * w + x) * 4;
                    let noise = cells[cy * cw + x / size] * strength;
                    for ch in 0..3 {
                        data[i + ch] = ties_even_u8_f64(clamp(data[i + ch] as f64 + noise, 0.0, 255.0));
                    }
                }
            }
        }
        "add-noise" => {
            let seed = opt_f(Some(adj), "seed").unwrap_or(1.0) as u32;
            let amt = f_of(Some(adj), "amount");
            let mono = adj.get("monochromatic").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut a = seed;
            for p in data.chunks_exact_mut(4) {
                if mono {
                    let nz = (prng_next(&mut a) * 2.0 - 1.0) * (amt / 100.0) * 128.0;
                    let n = nz * strength;
                    for ch in 0..3 {
                        p[ch] = ties_even_u8_f64(clamp(p[ch] as f64 + n, 0.0, 255.0));
                    }
                } else {
                    for ch in 0..3 {
                        let n = (prng_next(&mut a) * 2.0 - 1.0) * (amt / 100.0) * 128.0 * strength;
                        p[ch] = ties_even_u8_f64(clamp(p[ch] as f64 + n, 0.0, 255.0));
                    }
                }
            }
        }
        other => fail(&format!("adjustment kind {other:?} — not ported")),
    }
}

pub(crate) fn json_color(v: Option<&serde_json::Value>) -> [f64; 3] {
    v.and_then(|c| c.as_array())
        .map(|a| {
            let mut o = [0.0; 3];
            for (i, x) in a.iter().take(3).enumerate() {
                o[i] = x.as_f64().unwrap_or(0.0);
            }
            o
        })
        .unwrap_or([0.0, 0.0, 0.0])
}
pub(crate) fn json_triple(v: Option<&serde_json::Value>) -> [f64; 3] {
    json_color(v)
}

