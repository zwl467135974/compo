// The strokePath tool engines, headless: the density-integration Stroke,
// the convolution family, colour replacement, the aligned clone/stamp.
// Ported formula-for-formula from src/paint/*.ts (the shared dual-target
// kernels) — the tile machinery collapses to one full-raster buffer here
// because the op path never renders incrementally.

use crate::{fail, js_hypot, ties_even_u8, ties_even_u8_f64};
use std::collections::HashMap;

pub type Buf = Vec<u8>; // straight RGBA, w*h*4

/// coverage LUT — 1 - exp(-10·i/2048): JS computes in f64 and the
/// Float32Array store rounds once (an f32 exp lands a bit off)
const LUT_N: usize = 2048;
const DENSITY_MAX: f32 = 10.0;
const DENSITY_SAT: f64 = 6.92;
fn lut_cov(i: usize) -> f32 {
    (1.0 - (-(DENSITY_MAX as f64) * i as f64 / LUT_N as f64).exp()) as f32
}

pub struct Tip {
    pub diameter: f64,
    pub hardness: f64,
}

pub struct Kernel {
    pub size: usize,
    pub k: Vec<f32>,
    pub spacing: f64,
}

pub fn build_kernel(tip: &Tip) -> Kernel {
    let r = tip.diameter / 2.0;
    let core = (tip.hardness * r).clamp(0.0, r - 1.0);
    let size = ((r.ceil() as i64) * 2 + 1).max(1) as usize;
    let spacing = (tip.diameter * 0.025).max(1.0);
    let band = (r - core).max(0.5);
    let mut k = vec![0.0f32; size * size];
    for y in 0..size {
        for x in 0..size {
            let d = (((x as f64 - size as f64 / 2.0 + 0.5).powi(2)
                + (y as f64 - size as f64 / 2.0 + 0.5).powi(2)))
            .sqrt();
            if d < r {
                k[y * size + x] = ((if d <= core { 1.0 } else { 1.0 - (d - core) / band }) * spacing) as f32;
            }
        }
    }
    Kernel { size, k, spacing }
}

/// Deterministic brush dynamics (stroke.ts StrokeDynamics, verbatim): the
/// per-dab variation keys on a seeded integer hash — a stroke replays
/// identically on both engines.
#[derive(Clone, Copy)]
pub struct Dyn {
    pub size_jitter: f64,
    pub min_size: f64,
    pub opacity_jitter: f64,
    pub seed: u32,
}

fn dyn_hash(dab: usize, seed: u32, k: u32) -> f64 {
    let mut h = (dab as u32).wrapping_add(1).wrapping_mul(0x8da6_b343)
        ^ k.wrapping_mul(0xd816_3841)
        ^ seed.wrapping_mul(0x9e37_79b9);
    h ^= h >> 15;
    h = h.wrapping_mul(0x2c1b_3c6d);
    h ^= h >> 12;
    (h & 0xffff) as f64 / 65536.0
}

/// The density-integration brush: stamps accumulate optical density, the
/// render turns density into coverage once, against the PRE-stroke pixels.
pub struct Stroke<'a> {
    pub base: &'a mut Buf,
    pub w: usize,
    pub h: usize,
    density: Vec<f32>,
    kern: Kernel,
    pub opacity: f64,
    pub eraser: bool,
    pub color: [u8; 3],
    pub sel: Option<&'a [u8]>,
    last: Option<(f64, f64)>,
    dynamics: Option<Dyn>,
    dab: usize,
    kernel_cache: std::collections::HashMap<i64, Kernel>,
    hard: f64,
}

impl<'a> Stroke<'a> {
    pub fn new(base: &'a mut Buf, w: usize, h: usize, params: Tip, opacity: f64, eraser: bool,
               color: [u8; 3], sel: Option<&'a [u8]>) -> Self {
        Self::with_dynamics(base, w, h, params, opacity, eraser, color, sel, None)
    }

    pub fn with_dynamics(base: &'a mut Buf, w: usize, h: usize, params: Tip, opacity: f64, eraser: bool,
                         color: [u8; 3], sel: Option<&'a [u8]>, dynamics: Option<Dyn>) -> Self {
        Self { base, w, h, density: vec![0.0; w * h], kern: build_kernel(&params),
               opacity: opacity.clamp(0.0, 1.0), eraser, color, sel, last: None,
               dynamics, dab: 0, kernel_cache: std::collections::HashMap::new(),
               hard: params.hardness.clamp(0.0, 1.0) }
    }

    /// the tip for one dab: the base kernel, or the jittered diameter's
    /// cached kernel (quantized to 0.5 px, matching stroke.ts tipFor)
    fn tip_for(&mut self) -> (Kernel, f64) {
        let j = self.dynamics.as_ref().map(|d| d.size_jitter).unwrap_or(0.0);
        if j <= 0.0 {
            let kern = Kernel { size: self.kern.size, k: self.kern.k.clone(), spacing: self.kern.spacing };
            return (kern, 1.0);
        }
        let d = self.dynamics.as_ref().unwrap();
        let min = d.min_size.clamp(0.0, 1.0);
        let diam = ((self.kern.size as f64) * (min + (1.0 - min) * dyn_hash(self.dab, d.seed, 1))).max(1.0);
        let q = (diam * 2.0).round() / 2.0;
        let key = (q * 2.0) as i64;
        let kern = if let Some(k) = self.kernel_cache.get(&key) {
            Kernel { size: k.size, k: k.k.clone(), spacing: k.spacing }
        } else {
            let hard = self.hard;
            let built = build_kernel(&Tip { diameter: q, hardness: hard });
            self.kernel_cache.insert(key, Kernel { size: built.size, k: built.k.clone(), spacing: built.spacing });
            built
        };
        let eff = 1.0 - d.opacity_jitter * dyn_hash(self.dab, d.seed, 2);
        (kern, eff)
    }

    fn add_stamp(&mut self, cx: f64, cy: f64, kern: &Kernel, eff: f64) {
        self.dab += 1; // the NEXT tip_for reads the incremented dab (stroke.ts: tipFor(dab) → dab++)
        let k = kern.size as i64;
        let x0 = (cx - k as f64 / 2.0).floor() as i64;
        let y0 = (cy - k as f64 / 2.0).floor() as i64;
        for yy in y0..y0 + k {
            for xx in x0..x0 + k {
                if xx < 0 || yy < 0 || xx >= self.w as i64 || yy >= self.h as i64 { continue; }
                let ki = ((yy - y0) as usize) * kern.size + (xx - x0) as usize;
                self.density[(yy as usize) * self.w + xx as usize] += kern.k[ki] * eff as f32;
            }
        }
    }

    /// One dab exactly at (x, y) — strokePath's `discrete` option (no
    /// segment walk; the mirror of stroke.ts's stampAt).
    pub fn stamp_at(&mut self, x: f64, y: f64) {
        let (kern, eff) = self.tip_for();
        self.add_stamp(x, y, &kern, eff);
    }

    pub fn line_to(&mut self, x: f64, y: f64) {
        match self.last {
            None => {
                let (kern, eff) = self.tip_for();
                self.add_stamp(x, y, &kern, eff);
            }
            Some((lx, ly)) => {
                let spacing = self.kern.spacing;
                let dist = ((x - lx).powi(2) + (y - ly).powi(2)).sqrt();
                let steps = (dist / spacing).ceil().max(1.0) as i64;
                for i in 1..=steps {
                    let t = i as f64 / steps as f64;
                    let (kern, eff) = self.tip_for();
                    self.add_stamp(lx + (x - lx) * t, ly + (y - ly) * t, &kern, eff);
                }
            }
        }
        self.last = Some((x, y));
    }

    pub fn render(&mut self) {
        // stroke.ts render(): the density and LUT are Float32Arrays, every
        // other operand is a JS number — f64 — and the Uint8ClampedArray
        // store rounds ties-even once. The eraser's `/ 255` and the brush's
        // `* (1 / 255)` are NOT the same f64 value; keep each as written.
        let lut_scale = LUT_N as f64 / DENSITY_MAX as f64;
        let inv255 = 1.0f64 / 255.0;
        let sel = self.sel;
        let op = self.opacity;
        for p in 0..self.w * self.h {
            let d = self.density[p];
            if d <= 0.0 { continue; }
            let dd = d as f64;
            let mut a = if dd >= DENSITY_SAT { op } else {
                let idx = if d >= DENSITY_MAX { LUT_N } else { (dd * lut_scale) as usize };
                lut_cov(idx) as f64 * op
            };
            if let Some(s) = sel { a *= s[p] as f64 / 255.0; }
            if a <= 0.0 { continue; }
            let i = p * 4;
            if self.eraser {
                if a >= 0.9995 {
                    self.base[i] = 0; self.base[i + 1] = 0; self.base[i + 2] = 0; self.base[i + 3] = 0;
                    continue;
                }
                let ba = self.base[i + 3] as f64 / 255.0;
                let na = ba * (1.0 - a);
                if ba > 0.0 {
                    let kk = na / ba;
                    for c in 0..3 { self.base[i + c] = ties_even_u8_f64(self.base[i + c] as f64 * kk); }
                } else {
                    self.base[i] = 0; self.base[i + 1] = 0; self.base[i + 2] = 0;
                }
                self.base[i + 3] = ties_even_u8_f64(na * 255.0);
            } else {
                if a >= 0.9995 {
                    self.base[i] = self.color[0]; self.base[i + 1] = self.color[1]; self.base[i + 2] = self.color[2];
                    self.base[i + 3] = 255;
                    continue;
                }
                let ba = self.base[i + 3] as f64 * inv255;
                let na = a + ba * (1.0 - a);
                if na > 0.0 {
                    let inv = 1.0 / na;
                    let wgt = ba * (1.0 - a);
                    for c in 0..3 {
                        self.base[i + c] = ties_even_u8_f64((self.color[c] as f64 * a + self.base[i + c] as f64 * wgt) * inv);
                    }
                }
                self.base[i + 3] = ties_even_u8_f64(na * 255.0);
            }
        }
    }
}

/// Aligned clone stamp — samples the PRE-stroke copy at the anchored offset.
pub fn clone_stroke(buf: &mut Buf, orig: &Buf, w: usize, h: usize, poly: &[(f64, f64)],
                    src_anchor: (f64, f64), tip: &Tip, opacity: f64, hardness: f64,
                    sel: Option<&[u8]>, discrete: bool) {
    let r = tip.diameter / 2.0;
    let core = hardness.clamp(0.0, 1.0) * r;
    let opacity = opacity.clamp(0.0, 1.0);
    let off_x = src_anchor.0 - poly[0].0;
    let off_y = src_anchor.1 - poly[0].1;
    let mut stamp = |buf: &mut Buf, cx: f64, cy: f64| {
        let x0 = (cx - r).floor().max(0.0) as i64;
        let x1 = (cx + r).ceil().min(w as f64) as i64;
        let y0 = (cy - r).floor().max(0.0) as i64;
        let y1 = (cy + r).ceil().min(h as f64) as i64;
        for yy in y0..y1 {
            for xx in x0..x1 {
                let d = js_hypot(xx as f64 + 0.5 - cx, yy as f64 + 0.5 - cy);
                if d >= r { continue; }
                let mut a = if d <= core { 1.0 } else { 1.0 - (d - core) / (r - core).max(0.5) };
                a *= opacity;
                if a <= 0.004 { continue; }
                if let Some(s) = sel { if s[(yy as usize) * w + xx as usize] < 8 { continue; } }
                let sxx = (xx as f64 + off_x).round() as i64;
                let syy = (yy as f64 + off_y).round() as i64;
                if sxx < 0 || syy < 0 || sxx >= w as i64 || syy >= h as i64 { continue; }
                let si = ((syy as usize) * w + sxx as usize) * 4;
                let di = ((yy as usize) * w + xx as usize) * 4;
                let ba = buf[di + 3] as f64 / 255.0;
                let na = a + ba * (1.0 - a);
                if na > 0.0 {
                    for c in 0..3 {
                        buf[di + c] = ties_even_u8_f64((orig[si + c] as f64 * a + buf[di + c] as f64 * ba * (1.0 - a)) / na);
                    }
                }
                buf[di + 3] = ties_even_u8_f64(na * 255.0);
            }
        }
    };
    if discrete {
        for p in poly {
            stamp(buf, p.0, p.1);
        }
    } else {
        walk_poly(poly, tip.diameter * 0.15, |x, y| stamp(buf, x, y));
    }
}

/// stamp-walk helper: first point, then evenly spaced steps per segment
pub fn walk_poly(poly: &[(f64, f64)], spacing: f64, mut f: impl FnMut(f64, f64)) {
    if poly.is_empty() { return; }
    f(poly[0].0, poly[0].1);
    for i in 1..poly.len() {
        let (a, b) = (poly[i - 1], poly[i]);
        let steps = (js_hypot(b.0 - a.0, b.1 - a.1) / spacing).ceil().max(1.0) as i64;
        for k in 1..=steps {
            let t = k as f64 / steps as f64;
            f(a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t);
        }
    }
}

// ---- W3C non-separable blends (Float64, verbatim) --------------------------

fn lum(c: &[f64; 3]) -> f64 { 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2] }

fn clip_color(c: &mut [f64; 3]) {
    let l = lum(c);
    let n = c[0].min(c[1]).min(c[2]);
    let x = c[0].max(c[1]).max(c[2]);
    if n < 0.0 {
        for i in 0..3 { c[i] = l + (c[i] - l) * l / (l - n); }
    } else if x > 1.0 {
        for i in 0..3 { c[i] = l + (c[i] - l) * (1.0 - l) / (x - l); }
    }
}

fn set_lum(c: &mut [f64; 3], l: f64) {
    let d = l - lum(c);
    for i in 0..3 { c[i] += d; }
    clip_color(c);
}

fn set_sat(c: &mut [f64; 3], s: f64) {
    let mut order = [0usize, 1, 2];
    order.sort_by(|a, b| c[*a].total_cmp(&c[*b]));
    let (lo, mid, hi) = (order[0], order[1], order[2]);
    if c[hi] > c[lo] {
        c[mid] = (c[mid] - c[lo]) * s / (c[hi] - c[lo]);
        c[hi] = s;
    } else {
        c[mid] = 0.0;
        c[hi] = 0.0;
    }
    c[lo] = 0.0;
}

fn sat(c: &[f64; 3]) -> f64 { c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]) }

pub fn blend_nonseparable(mode: &str, cb: &[f64; 3], cs: &[f64; 3]) -> [f64; 3] {
    let mut out = *cs;
    match mode {
        "hue" => { set_sat(&mut out, sat(cb)); set_lum(&mut out, lum(cb)); }
        "saturation" => { out = *cb; set_sat(&mut out, sat(cs)); set_lum(&mut out, lum(cb)); }
        "color" => { set_lum(&mut out, lum(cb)); }
        "luminosity" => { out = *cb; set_lum(&mut out, lum(cs)); }
        _ => {}
    }
    out
}

/// Colour replacement dab — Chebyshev matching on the PRE-stroke buffer,
/// soft falloff over the tolerance's last quarter, 4-connected contiguity.
pub fn replace_stamp(buf: &mut Buf, pre: &Buf, w: usize, h: usize, cx: f64, cy: f64,
                     tip: &Tip, opacity: f64, hardness: f64, mode: &str, sampling: &str,
                     limits: &str, tolerance: f64, color: [u8; 3], background: [u8; 3],
                     once: &mut Option<[f64; 3]>, sel: Option<&[u8]>) {
    let r = tip.diameter / 2.0;
    let core = hardness.clamp(0.0, 1.0) * r;
    let sampled: [f64; 3] = if sampling == "background" {
        [background[0] as f64 / 255.0, background[1] as f64 / 255.0, background[2] as f64 / 255.0]
    } else {
        let px = (cx.floor() as usize).min(w - 1);
        let py = (cy.floor() as usize).min(h - 1);
        let i = (py * w + px) * 4;
        if sampling == "once" {
            if let Some(o) = once { *o } else {
                let s = [pre[i] as f64 / 255.0, pre[i + 1] as f64 / 255.0, pre[i + 2] as f64 / 255.0];
                *once = Some(s); s
            }
        } else {
            [pre[i] as f64 / 255.0, pre[i + 1] as f64 / 255.0, pre[i + 2] as f64 / 255.0]
        }
    };
    let tol = tolerance.clamp(0.0, 1.0);
    let soft = limits != "find-edges";
    let match_w = |d: f64| -> f64 {
        if d > tol { 0.0 }
        else if soft && tol > 0.0 { ((tol - d) / (tol * 0.25)).clamp(0.0, 1.0) as f32 as f64 }
        else { 1.0 }
    };
    let x0 = (cx - r).floor().max(0.0) as i64;
    let x1 = (cx + r).ceil().min(w as f64) as i64;
    let y0 = (cy - r).floor().max(0.0) as i64;
    let y1 = (cy + r).ceil().min(h as f64) as i64;
    if x1 <= x0 || y1 <= y0 { return; }
    let bw = (x1 - x0) as usize;
    let bh = (y1 - y0) as usize;
    let mut weight = vec![0.0f32; bw * bh];
    for y in y0..y1 {
        for x in x0..x1 {
            let d = js_hypot(x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            if d >= r { continue; }
            let i = ((y as usize) * w + x as usize) * 4;
            if pre[i + 3] <= 0 { continue; }
            let dch = (pre[i] as f64 / 255.0 - sampled[0]).abs()
                .max((pre[i + 1] as f64 / 255.0 - sampled[1]).abs())
                .max((pre[i + 2] as f64 / 255.0 - sampled[2]).abs());
            weight[((y - y0) as usize) * bw + (x - x0) as usize] = match_w(dch) as f32;
        }
    }
    if limits != "discontiguous" {
        let mut keep = vec![0u8; bw * bh];
        let sx = ((cx.floor() as i64 - x0) as usize).min(bw - 1);
        let sy = ((cy.floor() as i64 - y0) as usize).min(bh - 1);
        let si = sy * bw + sx;
        if weight[si] > 0.0 {
            let mut stack = vec![si];
            keep[si] = 1;
            while let Some(i) = stack.pop() {
                let x = i % bw;
                let y = i / bw;
                let mut visit = |j: usize, keep: &mut Vec<u8>, stack: &mut Vec<usize>| {
                    if keep[j] == 0 && weight[j] > 0.0 { keep[j] = 1; stack.push(j); }
                };
                if x > 0 { visit(i - 1, &mut keep, &mut stack); }
                if x + 1 < bw { visit(i + 1, &mut keep, &mut stack); }
                if y > 0 { visit(i - bw, &mut keep, &mut stack); }
                if y + 1 < bh { visit(i + bw, &mut keep, &mut stack); }
            }
        }
        for i in 0..weight.len() { if keep[i] == 0 { weight[i] = 0.0; } }
    }
    let cs = [color[0] as f64 / 255.0, color[1] as f64 / 255.0, color[2] as f64 / 255.0];
    let alpha_scale = opacity.clamp(0.0, 1.0);
    for y in y0..y1 {
        for x in x0..x1 {
            let d = js_hypot(x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            if d >= r { continue; }
            let mut a = if d <= core { 1.0 } else { 1.0 - (d - core) / (r - core).max(0.5) };
            a *= alpha_scale;
            let wgt = weight[((y - y0) as usize) * bw + (x - x0) as usize];
            let k = a * wgt as f64;
            if k <= 0.004 { continue; }
            if let Some(s) = sel { if s[(y as usize) * w + x as usize] < 8 { continue; } }
            let di = ((y as usize) * w + x as usize) * 4;
            let cb = [buf[di] as f64 / 255.0, buf[di + 1] as f64 / 255.0, buf[di + 2] as f64 / 255.0];
            let o = blend_nonseparable(mode, &cb, &cs);
            for c in 0..3 {
                buf[di + c] = ties_even_u8_f64((cb[c] + (o[c] - cb[c]) * k) * 255.0);
            }
        }
    }
}

/// Aligned source stamp (history brush): source-over or colour-only blends
/// from a full-canvas source raster. `tolerance` arms the art-history gate
/// (restore.ts diffGate): paint only where the CURRENT pixel differs from
/// the source by more than the tolerance, soft over its last quarter.
pub fn restore_stamp(buf: &mut Buf, src: &Buf, w: usize, h: usize, cx: f64, cy: f64,
                     tip: &Tip, opacity: f64, hardness: f64, mode: &str, sel: Option<&[u8]>,
                     tolerance: Option<f64>) {
    let r = tip.diameter / 2.0;
    let core = hardness.clamp(0.0, 1.0) * r;
    let alpha_scale = opacity.clamp(0.0, 1.0);
    let x0 = (cx - r).floor().max(0.0) as i64;
    let x1 = (cx + r).ceil().min(w as f64) as i64;
    let y0 = (cy - r).floor().max(0.0) as i64;
    let y1 = (cy + r).ceil().min(h as f64) as i64;
    for y in y0..y1 {
        for x in x0..x1 {
            let d = js_hypot(x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            if d >= r { continue; }
            let mut a = if d <= core { 1.0 } else { 1.0 - (d - core) / (r - core).max(0.5) };
            a *= alpha_scale;
            let si = ((y as usize) * w + x as usize) * 4;
            if si + 3 >= src.len() { continue; }
            let di = ((y as usize) * w + x as usize) * 4;
            if let Some(tol) = tolerance {
                // art-history gating: compare the CURRENT pixel against the source
                let dg = (buf[di] as f64 / 255.0 - src[si] as f64 / 255.0).abs()
                    .max((buf[di + 1] as f64 / 255.0 - src[si + 1] as f64 / 255.0).abs())
                    .max((buf[di + 2] as f64 / 255.0 - src[si + 2] as f64 / 255.0).abs());
                a *= diff_gate(dg, tol);
            }
            if a <= 0.004 { continue; }
            if let Some(s) = sel { if s[(y as usize) * w + x as usize] < 8 { continue; } }
            if mode == "normal" {
                // restore.ts: f64 source-over, Uint8ClampedArray stores
                let ba = buf[di + 3] as f64 / 255.0;
                let na = a + ba * (1.0 - a);
                if na > 0.0 {
                    for c in 0..3 {
                        buf[di + c] = ties_even_u8_f64((src[si + c] as f64 * a + buf[di + c] as f64 * ba * (1.0 - a)) / na);
                    }
                }
                buf[di + 3] = ties_even_u8_f64(na * 255.0);
            } else {
                let cb = [buf[di] as f64 / 255.0, buf[di + 1] as f64 / 255.0, buf[di + 2] as f64 / 255.0];
                let cs = [src[si] as f64 / 255.0, src[si + 1] as f64 / 255.0, src[si + 2] as f64 / 255.0];
                let o = blend_nonseparable(mode, &cb, &cs);
                for c in 0..3 {
                    buf[di + c] = ties_even_u8_f64((cb[c] + (o[c] - cb[c]) * a) * 255.0);
                }
            }
        }
    }
}

/// The art-history gate — restore.ts diffGate, verbatim.
fn diff_gate(d: f64, tol: f64) -> f64 {
    if tol <= 0.0 { return 1.0; }
    let w = (d - tol * 0.75) / (tol * 0.25);
    if w <= 0.0 { 0.0 } else if w >= 1.0 { 1.0 } else { w }
}

/// JS Math.round — half toward +∞ (f64::round is half away from zero; they
/// differ on negative halves, and the pattern stamp rounds doc coordinates
/// that a negative layer transform can push below zero).
pub(crate) fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Background eraser dab — the colour-replacement matching machinery
/// (erase.ts) with the eraser's write: alpha and RGB scale together.
#[allow(clippy::too_many_arguments)]
pub fn erase_stamp(buf: &mut Buf, pre: &Buf, w: usize, h: usize, cx: f64, cy: f64,
                   tip: &Tip, opacity: f64, hardness: f64, sampling: &str,
                   limits: &str, tolerance: f64, color: [u8; 3], background: [u8; 3],
                   protect: bool, once: &mut Option<[f64; 3]>, sel: Option<&[u8]>) {
    let r = tip.diameter / 2.0;
    let core = hardness.clamp(0.0, 1.0) * r;
    let sampled: [f64; 3] = if sampling == "background" {
        [background[0] as f64 / 255.0, background[1] as f64 / 255.0, background[2] as f64 / 255.0]
    } else {
        let px = (cx.floor() as usize).min(w - 1);
        let py = (cy.floor() as usize).min(h - 1);
        let i = (py * w + px) * 4;
        if sampling == "once" {
            if let Some(o) = once { *o } else {
                let s = [pre[i] as f64 / 255.0, pre[i + 1] as f64 / 255.0, pre[i + 2] as f64 / 255.0];
                *once = Some(s); s
            }
        } else {
            [pre[i] as f64 / 255.0, pre[i + 1] as f64 / 255.0, pre[i + 2] as f64 / 255.0]
        }
    };
    let tol = tolerance.clamp(0.0, 1.0);
    let match_w = |d: f64| -> f64 {
        if d > tol { 0.0 }
        else if tol > 0.0 { ((tol - d) / (tol * 0.25)).clamp(0.0, 1.0) as f32 as f64 }
        else { 1.0 }
    };
    let x0 = (cx - r).floor().max(0.0) as i64;
    let x1 = (cx + r).ceil().min(w as f64) as i64;
    let y0 = (cy - r).floor().max(0.0) as i64;
    let y1 = (cy + r).ceil().min(h as f64) as i64;
    if x1 <= x0 || y1 <= y0 { return; }
    let bw = (x1 - x0) as usize;
    let bh = (y1 - y0) as usize;
    let mut weight = vec![0.0f32; bw * bh];
    let fg = [color[0] as f64 / 255.0, color[1] as f64 / 255.0, color[2] as f64 / 255.0];
    for y in y0..y1 {
        for x in x0..x1 {
            let d = js_hypot(x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            if d >= r { continue; }
            let i = ((y as usize) * w + x as usize) * 4;
            if pre[i + 3] <= 0 { continue; }
            let dch = (pre[i] as f64 / 255.0 - sampled[0]).abs()
                .max((pre[i + 1] as f64 / 255.0 - sampled[1]).abs())
                .max((pre[i + 2] as f64 / 255.0 - sampled[2]).abs());
            let mut mw = match_w(dch) as f32;
            if mw > 0.0 && protect {
                let df = (pre[i] as f64 / 255.0 - fg[0]).abs()
                    .max((pre[i + 1] as f64 / 255.0 - fg[1]).abs())
                    .max((pre[i + 2] as f64 / 255.0 - fg[2]).abs());
                if df <= tol { mw = 0.0; }
            }
            weight[((y - y0) as usize) * bw + (x - x0) as usize] = mw;
        }
    }
    if limits != "discontiguous" {
        let mut keep = vec![0u8; bw * bh];
        let sx = ((cx.floor() as i64 - x0) as usize).min(bw - 1);
        let sy = ((cy.floor() as i64 - y0) as usize).min(bh - 1);
        let si = sy * bw + sx;
        if weight[si] > 0.0 {
            let mut stack = vec![si];
            keep[si] = 1;
            while let Some(i) = stack.pop() {
                let x = i % bw;
                let y = i / bw;
                let mut visit = |j: usize, keep: &mut Vec<u8>, stack: &mut Vec<usize>| {
                    if keep[j] == 0 && weight[j] > 0.0 { keep[j] = 1; stack.push(j); }
                };
                if x > 0 { visit(i - 1, &mut keep, &mut stack); }
                if x + 1 < bw { visit(i + 1, &mut keep, &mut stack); }
                if y > 0 { visit(i - bw, &mut keep, &mut stack); }
                if y + 1 < bh { visit(i + bw, &mut keep, &mut stack); }
            }
        }
        for i in 0..weight.len() { if keep[i] == 0 { weight[i] = 0.0; } }
    }
    let alpha_scale = opacity.clamp(0.0, 1.0);
    for y in y0..y1 {
        for x in x0..x1 {
            let d = js_hypot(x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            if d >= r { continue; }
            let mut a = if d <= core { 1.0 } else { 1.0 - (d - core) / (r - core).max(0.5) };
            a *= alpha_scale;
            let wgt = weight[((y - y0) as usize) * bw + (x - x0) as usize];
            let k = a * wgt as f64;
            if k <= 0.004 { continue; }
            if let Some(s) = sel { if s[(y as usize) * w + x as usize] < 8 { continue; } }
            let di = ((y as usize) * w + x as usize) * 4;
            // the eraser's write: alpha and RGB scale together (stroke.ts render)
            if k >= 0.9995 {
                buf[di] = 0; buf[di + 1] = 0; buf[di + 2] = 0; buf[di + 3] = 0;
                continue;
            }
            let ba = buf[di + 3] as f64 / 255.0;
            let na = ba * (1.0 - k);
            if ba > 0.0 {
                let kk = na / ba;
                for c in 0..3 { buf[di + c] = ties_even_u8_f64(buf[di + c] as f64 * kk); }
            } else {
                buf[di] = 0; buf[di + 1] = 0; buf[di + 2] = 0;
            }
            buf[di + 3] = ties_even_u8_f64(na * 255.0);
        }
    }
}

/// The convolution family: blur / smudge / warp / dodge / burn / sponge.
pub struct ConvState {
    pub kind: String,
    pub strength: f64,
    pub last: Option<(f64, f64)>,
    pub tip: Option<Vec<f32>>,
    pub tip_w: usize,
    pub tip_h: usize,
}

pub fn conv_stamp(buf: &mut Buf, st: &mut ConvState, w: usize, h: usize, lx: f64, ly: f64,
                  radius: f64, sel: Option<&[u8]>) {
    let r = radius.max(1.0);
    let x0 = (lx - r).floor().max(0.0) as i64;
    let y0 = (ly - r).floor().max(0.0) as i64;
    let x1 = (lx + r).ceil().min(w as f64) as i64;
    let y1 = (ly + r).ceil().min(h as f64) as i64;
    if x1 <= x0 || y1 <= y0 { st.last = Some((lx, ly)); return; }
    let bw = (x1 - x0) as usize;
    let bh = (y1 - y0) as usize;
    let mut region = vec![0.0f32; bw * bh * 4];
    for y in 0..bh {
        for x in 0..bw {
            let si = (((y0 as usize) + y) * w + (x0 as usize) + x) * 4;
            for c in 0..4 { region[(y * bw + x) * 4 + c] = buf[si + c] as f32; }
        }
    }
    let strength = st.strength;
    match st.kind.as_str() {
        "warp" => {
            let (dx, dy) = match st.last {
                Some((lxx, lyy)) => (lx - lxx, ly - lyy),
                None => (0.0, 0.0),
            };
            st.last = Some((lx, ly));
            if dx.abs() > 1e-3 || dy.abs() > 1e-3 {
                let m = js_hypot(dx, dy).ceil() as i64 + 1;
                let mx0 = (lx - r - m as f64).floor().max(0.0) as i64;
                let my0 = (ly - r - m as f64).floor().max(0.0) as i64;
                let mx1 = (lx + r + m as f64).ceil().min(w as f64) as i64;
                let my1 = (ly + r + m as f64).ceil().min(h as f64) as i64;
                let mw = (mx1 - mx0) as usize;
                let mh = (my1 - my0) as usize;
                if mw > 0 && mh > 0 {
                    let mut mbuf = vec![0.0f32; mw * mh * 4];
                    for y in 0..mh {
                        for x in 0..mw {
                            let si = (((my0 as usize) + y) * w + (mx0 as usize) + x) * 4;
                            for c in 0..4 { mbuf[(y * mw + x) * 4 + c] = buf[si + c] as f32; }
                        }
                    }
                    let mut out = mbuf.clone();
                    let sample = |mbuf: &Vec<f32>, px: f64, py: f64, i: usize, out: &mut Vec<f32>| {
                        let cx2 = (px - mx0 as f64).clamp(0.0, mw as f64 - 1.0);
                        let cy2 = (py - my0 as f64).clamp(0.0, mh as f64 - 1.0);
                        let x0i = cx2.floor() as usize;
                        let y0i = cy2.floor() as usize;
                        let x1i = (x0i + 1).min(mw - 1);
                        let y1i = (y0i + 1).min(mh - 1);
                        let fx = cx2 - x0i as f64;
                        let fy = cy2 - y0i as f64;
                        for c in 0..4 {
                            let a00 = mbuf[(y0i * mw + x0i) * 4 + c] as f64;
                            let a10 = mbuf[(y0i * mw + x1i) * 4 + c] as f64;
                            let a01 = mbuf[(y1i * mw + x0i) * 4 + c] as f64;
                            let a11 = mbuf[(y1i * mw + x1i) * 4 + c] as f64;
                            out[i + c] = ((a00 * (1.0 - fx) + a10 * fx) * (1.0 - fy)
                                + (a01 * (1.0 - fx) + a11 * fx) * fy) as f32;
                        }
                    };
                    for y in (ly - r).ceil().max(0.0) as i64..((ly + r).ceil().min(h as f64) as i64) {
                        for x in (lx - r).ceil().max(0.0) as i64..((lx + r).ceil().min(w as f64) as i64) {
                            let fx = x as f64 + 0.5 - lx;
                            let fy = y as f64 + 0.5 - ly;
                            let dist = js_hypot(fx, fy);
                            if dist >= r { continue; }
                            let falloff = ((dist / r) * (std::f64::consts::PI / 2.0)).cos().powf(1.5) * strength;
                            let selv = sel.map(|s| s[(y as usize) * w + x as usize] as f64 / 255.0).unwrap_or(1.0);
                            if selv <= 0.0 { continue; }
                            let i = (((y - my0) as usize) * mw + (x - mx0) as usize) * 4;
                            sample(&mbuf, x as f64 + 0.5 - dx * falloff * selv, y as f64 + 0.5 - dy * falloff * selv, i, &mut out);
                        }
                    }
                    for y in 0..mh {
                        for x in 0..mw {
                            let di = (((my0 as usize) + y) * w + (mx0 as usize) + x) * 4;
                            for c in 0..4 { buf[di + c] = ties_even_u8(out[(y * mw + x) * 4 + c]); }
                        }
                    }
                }
            }
        }
        "blur" => {
            let radius = (r * 0.35).round().max(1.0) as i64;
            let mut src = region.clone();
            let mut tmp = vec![0.0f32; bw * bh * 4];
            // conv.ts accumulates in JS numbers (f64) and divides in f64;
            // only the Float32Array store rounds
            let n = (2 * radius + 1) as f64;
            for _ in 0..3 {
                for y in 0..bh {
                    for x in 0..bw {
                        let mut acc = [0.0f64; 4];
                        for k in -radius..=radius {
                            let sx = (x as i64 + k).clamp(0, bw as i64 - 1) as usize;
                            for c in 0..4 { acc[c] += src[(y * bw + sx) * 4 + c] as f64; }
                        }
                        for c in 0..4 { tmp[(y * bw + x) * 4 + c] = (acc[c] / n) as f32; }
                    }
                }
                for x in 0..bw {
                    for y in 0..bh {
                        let mut acc = [0.0f64; 4];
                        for k in -radius..=radius {
                            let sy = (y as i64 + k).clamp(0, bh as i64 - 1) as usize;
                            for c in 0..4 { acc[c] += tmp[(sy * bw + x) * 4 + c] as f64; }
                        }
                        for c in 0..4 { src[(y * bw + x) * 4 + c] = (acc[c] / n) as f32; }
                    }
                }
            }
            write_mixed(buf, &src, &region, w, x0, y0, bw, bh, lx, ly, r, strength, sel);
        }
        "dodge" | "burn" | "sponge" => {
            let mut out = region.clone();
            for i in (0..out.len()).step_by(4) {
                let luma = 0.299 * out[i] as f64 + 0.587 * out[i + 1] as f64 + 0.114 * out[i + 2] as f64;
                for c in 0..3 {
                    let v = out[i + c] as f64;
                    out[i + c] = match st.kind.as_str() {
                        "dodge" => (255.0 * (v / 255.0).powf(1.0 / 1.6)) as f32,
                        "burn" => (255.0 * (v / 255.0).powf(1.6)) as f32,
                        _ => (luma + (v - luma) * 2.0) as f32,
                    };
                }
            }
            write_mixed(buf, &out, &region, w, x0, y0, bw, bh, lx, ly, r, strength, sel);
        }
        _ => {
            // smudge: deposit the carried tip, then pick the written mix up.
            // The tip is a Float32Array in conv.ts — it carries FRACTIONAL
            // colour between stamps; quantizing it to u8 per stamp drifts
            if st.tip.is_none() || st.tip_w != bw || st.tip_h != bh {
                st.tip = Some(region.clone());
                st.tip_w = bw; st.tip_h = bh;
            }
            let mut tip = st.tip.take().unwrap();
            let mix = (strength * 0.85).min(1.0);
            for i in (0..bw * bh * 4).step_by(4) {
                let ta = tip[i + 3] as f64 / 255.0;
                for c in 0..3 {
                    tip[i + c] = (region[i + c] as f64 + (tip[i + c] as f64 - region[i + c] as f64) * mix * ta) as f32;
                }
                tip[i + 3] = (region[i + 3] as f64 + (tip[i + 3] as f64 - region[i + 3] as f64) * mix) as f32;
            }
            write_mixed(buf, &tip, &region, w, x0, y0, bw, bh, lx, ly, r, strength, sel);
            st.tip = Some(tip);
        }
    }
    st.last = Some((lx, ly));
}

#[allow(clippy::too_many_arguments)]
fn write_mixed(buf: &mut Buf, src: &[f32], orig: &[f32], w: usize,
               x0: i64, y0: i64, bw: usize, bh: usize, lx: f64, ly: f64, r: f64,
               strength: f64, sel: Option<&[u8]>) {
    for y in 0..bh {
        for x in 0..bw {
            let dx = x0 as f64 + x as f64 + 0.5 - lx;
            let dy = y0 as f64 + y as f64 + 0.5 - ly;
            let d = (dx * dx + dy * dy).sqrt() / r;
            if d >= 1.0 { continue; }
            // conv.ts: `Math.cos(Math.min(1, d) * Math.PI / 2)` — (d·π)/2,
            // left to right; d·(π/2) is an ULP away and moves ties
            let falloff = (d.min(1.0) * std::f64::consts::PI / 2.0).cos().powf(1.5);
            let selv = sel.map(|s| s[((y0 as usize) + y) * w + (x0 as usize) + x] as f64 / 255.0).unwrap_or(1.0);
            let s = falloff * strength * selv;
            if s <= 0.0 { continue; }
            let i = (y * bw + x) * 4;
            let di = (((y0 as usize) + y) * w + (x0 as usize) + x) * 4;
            for c in 0..4 {
                // f64 all the way to the Uint8ClampedArray store
                buf[di + c] = ties_even_u8_f64(orig[i + c] as f64 + (src[i + c] as f64 - orig[i + c] as f64) * s);
            }
        }
    }
}

pub type LastMap = HashMap<String, ()>;
