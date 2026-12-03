//! Portrait eye: precise per-column eye measurement for `portraitDetail`.
//! Port of `measurePortraitEye` in `src/paint/portrait-eye.ts`.

use super::fields::{components, js_round};
use crate::js_trig::{js_cos, js_sin};

pub type EyeBox = [usize; 4];
pub type EyeRGB = [f64; 3];

#[derive(Clone, Copy, Debug)]
pub struct EyeCorner {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct EyeIris {
    pub cx: f64,
    pub cy: f64,
    pub r: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct EyePupil {
    pub cx: f64,
    pub cy: f64,
    pub r: f64,
    pub measured: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct EyeGlint {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
    pub color: EyeRGB,
}

#[derive(Clone, Copy, Debug)]
pub struct EyeColours {
    pub lash: EyeRGB,
    pub lid_skin: EyeRGB,
    pub sclera: EyeRGB,
    pub iris_rim: EyeRGB,
    pub iris_mid: EyeRGB,
    pub pupil: EyeRGB,
    pub rim: EyeRGB,
    pub shadow: EyeRGB,
    pub crease: EyeRGB,
}

#[derive(Clone, Debug)]
pub struct PortraitEyeMeasure {
    pub xa: i32,
    pub xb: i32,
    pub lid: Vec<f32>,
    pub lower: Vec<f32>,
    pub band: Vec<f32>,
    pub crease: Vec<f32>,
    pub dark: Vec<f32>,
    pub corners: [EyeCorner; 2],
    pub ends: [EyeRGB; 2],
    pub iris: EyeIris,
    pub pupil: EyePupil,
    pub glints: Vec<EyeGlint>,
    pub colours: EyeColours,
    pub note: String,
}

fn mean(v: &[f64]) -> f64 {
    if v.is_empty() {
        0.0
    } else {
        v.iter().sum::<f64>() / v.len() as f64
    }
}

fn sorted_f64(v: &[f64]) -> Vec<f64> {
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    s
}

fn median(v: &[f64]) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    let s = sorted_f64(v);
    let m = s.len() >> 1;
    if s.len() % 2 == 1 {
        s[m]
    } else {
        (s[m - 1] + s[m]) / 2.0
    }
}

fn quantile(v: &[f64], q: f64) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    let s = sorted_f64(v);
    let p = q * (s.len() - 1) as f64;
    let k = p.floor() as usize;
    let k1 = (k + 1).min(s.len() - 1);
    s[k] + (s[k1] - s[k]) * (p - k as f64)
}

fn cross_up(va: f64, vb: f64, level: f64) -> f64 {
    if vb == va {
        0.5
    } else {
        ((level - va) / (vb - va)).clamp(0.0, 1.0)
    }
}

fn cross_down(va: f64, vb: f64, level: f64) -> f64 {
    if vb == va {
        0.5
    } else {
        ((va - level) / (va - vb)).clamp(0.0, 1.0)
    }
}

fn lin_solve(a: &[Vec<f64>]) -> Vec<f64> {
    let m = a.len();
    let mut mat: Vec<Vec<f64>> = a.to_vec();
    for c in 0..m {
        let mut p = c;
        for r in (c + 1)..m {
            if mat[r][c].abs() > mat[p][c].abs() {
                p = r;
            }
        }
        mat.swap(c, p);
        if mat[c][c].abs() < 1e-12 {
            mat[c][c] = 1e-12;
        }
        for r in 0..m {
            if r == c {
                continue;
            }
            let f = mat[r][c] / mat[c][c];
            for k in c..=m {
                let v = mat[c][k];
                mat[r][k] -= f * v;
            }
        }
    }
    (0..m).map(|r| mat[r][m] / mat[r][r]).collect()
}

struct FitRow {
    b: Vec<f64>,
    v: f64,
    w: f64,
}

fn lsq(rows: &[FitRow]) -> Vec<f64> {
    let m = rows[0].b.len();
    let mut a = vec![vec![0.0; m + 1]; m];
    for row in rows {
        for r in 0..m {
            for c in 0..m {
                a[r][c] += row.w * row.b[r] * row.b[c];
            }
            a[r][m] += row.w * row.b[r] * row.v;
        }
    }
    lin_solve(&a)
}

#[derive(Clone, Copy)]
struct Col {
    x: usize,
    #[allow(dead_code)]
    y_in: usize,
    dark_y: usize,
    dark: f64,
    lid: f64,
    lower: f64,
    iris: bool,
    skin: f64,
    content: f64,
}

pub fn measure_portrait_eye(d: &[u8], box_: EyeBox, w: usize, h: usize) -> Result<PortraitEyeMeasure, String> {
    let m_pad: isize = 20;
    let mt_pad: isize = 34;
    let x0 = (box_[0] as isize - m_pad).max(0) as usize;
    let y0 = (box_[1] as isize - mt_pad).max(0) as usize;
    let x1 = (box_[2] + m_pad as usize).min(w - 1);
    let y1 = (box_[3] + m_pad as usize).min(h - 1);
    let zw = x1 - x0 + 1;
    let zh = y1 - y0 + 1;
    let n = zw * zh;

    let mut l_buf = vec![0.0f32; n];
    let mut rg_buf = vec![0.0f32; n];
    for y in 0..zh {
        for x in 0..zw {
            let i = ((y0 + y) * w + (x0 + x)) * 4;
            let r = d[i] as f64;
            let g = d[i + 1] as f64;
            let b = d[i + 2] as f64;
            let o = y * zw + x;
            l_buf[o] = (0.299 * r + 0.587 * g + 0.114 * b) as f32;
            rg_buf[o] = (r - g) as f32;
        }
    }

    let at = |x: usize, y: usize| -> usize { y * zw + x };
    let rgb_at = |x: f64, y: f64| -> EyeRGB {
        let ry = (js_round(y) as isize).clamp(0, zh as isize - 1) as usize;
        let rx = (js_round(x) as isize).clamp(0, zw as isize - 1) as usize;
        let i = ((ry + y0) * w + (rx + x0)) * 4;
        [d[i] as f64, d[i + 1] as f64, d[i + 2] as f64]
    };
    let box_str = format!("{},{},{},{}", box_[0], box_[1], box_[2], box_[3]);

    // ---- the iris: dark, cool piece ----
    let l_f64: Vec<f64> = l_buf.iter().map(|&v| v as f64).collect();
    let zone_l = quantile(&l_f64, 0.8);
    let mut iris_cols = vec![0u8; zw];
    let cx0: f64;
    {
        let mut bin = vec![0.0f32; n];
        for o in 0..n {
            if (l_buf[o] as f64) < 0.72 * zone_l && (rg_buf[o] as f64) < 17.0 {
                bin[o] = 1.0;
            }
        }
        let (lab, comps) = components(&bin, zw, zh);
        let mut best: Option<(usize, i32)> = None;
        for c in &comps {
            if c.size >= 60 && best.map_or(true, |(bs, _)| c.size > bs) {
                best = Some((c.size, c.label));
            }
        }
        let Some((_, best_label)) = best else {
            return Err(format!(
                "portraitEye: no iris was found in and around the box ({box_str}) — nothing there is dark and cool as an iris is"
            ));
        };
        let mut deep = vec![0i32; zw];
        for o in 0..n {
            if lab[o] == best_label {
                let x = o % zw;
                iris_cols[x] = 1;
                if (l_buf[o] as f64) < 0.5 * zone_l {
                    deep[x] += 1;
                }
            }
        }
        let mut da: isize = -1;
        let mut db: isize = -1;
        for x in 0..zw {
            if deep[x] >= 3 {
                if da < 0 {
                    da = x as isize;
                }
                db = x as isize;
            }
        }
        if da < 0 {
            return Err(format!(
                "portraitEye: the iris found in and around the box ({box_str}) has no dark body"
            ));
        }
        cx0 = (da + db + 1) as f64 / 2.0;
    }

    // ---- column by column ----
    let mut cols: Vec<Col> = Vec::new();
    let mut why = vec![0u8; zw];
    if zw > 6 && zh > 18 {
        for x in 3..(zw - 3) {
            let mut why_not: u8 = 4;
            let mut y: usize = 2;
            let mut found: Option<Col> = None;
            while y < zh - 16 && found.is_none() {
                while y < zh - 16 && !((l_buf[at(x, y)] as f64) < 125.0 && (l_buf[at(x, y + 1)] as f64) < 135.0) {
                    y += 1;
                }
                if y >= zh - 16 {
                    break;
                }
                let y_in = y;
                let mut dark_y = y_in;
                let mut dark = f64::INFINITY;
                for k in y_in..=(y_in + 5).min(zh - 1) {
                    let v = l_buf[at(x, k)] as f64;
                    if v < dark {
                        dark = v;
                        dark_y = k;
                    }
                }
                let skin_vals: Vec<f64> = [9usize, 10, 11, 12, 13]
                    .iter()
                    .map(|&k| l_buf[at(x, y_in.saturating_sub(k))] as f64)
                    .collect();
                let skin = mean(&skin_vals);
                if skin - dark < 60.0 {
                    y = y_in + 1;
                    why_not = 4;
                    continue;
                }
                let iris = iris_cols[x] == 1;
                let mut lid = f64::NAN;
                let mut lower = f64::NAN;
                let mut content = 0.0f64;
                if iris {
                    let rows: Vec<f64> = (0..13)
                        .map(|k| l_buf[at(x, (dark_y + 4 + k).min(zh - 1))] as f64)
                        .filter(|&v| v < 0.72 * zone_l)
                        .collect();
                    if rows.is_empty() {
                        y = dark_y + 6;
                        why_not = 3;
                        continue;
                    }
                    let core = quantile(&rows, 0.25);
                    let mut k = dark_y + 6;
                    while k < zh - 3
                        && !((l_buf[at(x, k)] as f64) >= core + 28.0
                            && (rg_buf[at(x, k)] as f64) >= 24.0
                            && (l_buf[at(x, k + 1)] as f64) >= core + 28.0)
                    {
                        k += 1;
                    }
                    if k >= zh - 3 {
                        y = dark_y + 6;
                        why_not = 3;
                        continue;
                    }
                    lower = (k - 1) as f64 + cross_up(l_buf[at(x, k - 1)] as f64, l_buf[at(x, k)] as f64, core + 28.0);
                    content = zone_l;
                } else {
                    let mut yb = dark_y;
                    while yb < zh - 16 && (l_buf[at(x, yb + 1)] as f64) < dark + 18.0 {
                        yb += 1;
                    }
                    if yb >= dark_y + 10 || yb >= zh - 16 {
                        y = yb + 1;
                        why_not = 4;
                        continue;
                    }
                    lid = yb as f64 + cross_up(l_buf[at(x, yb)] as f64, l_buf[at(x, yb + 1)] as f64, dark + 18.0);
                    let y0_s = (js_round(lid) as usize) + 1;
                    let mut kmin = y0_s;
                    let mut rmin = f64::INFINITY;
                    let mut k = y0_s;
                    while k <= y0_s + 11 && k < zh {
                        let rg = rg_buf[at(x, k)] as f64;
                        if rg < rmin {
                            rmin = rg;
                            kmin = k;
                        }
                        k += 1;
                    }
                    let skin_rg_v: Vec<f64> = [8usize, 9, 10, 11, 12]
                        .iter()
                        .map(|&kk| rg_buf[at(x, (kmin + kk).min(zh - 1))] as f64)
                        .collect();
                    let lit_rg_v: Vec<f64> = [9usize, 10, 11, 12, 13]
                        .iter()
                        .map(|&kk| rg_buf[at(x, y_in.saturating_sub(kk))] as f64)
                        .collect();
                    let skin_rg = median(&skin_rg_v);
                    let lit_rg = median(&lit_rg_v);
                    if !(skin_rg - rmin >= 5.0 && lit_rg - rmin >= 8.0) {
                        why_not = 2;
                    } else {
                        let lev = rmin + 0.5 * (skin_rg - rmin);
                        let mut kk = kmin + 1;
                        while kk <= kmin + 14 && kk < zh - 1 {
                            if (rg_buf[at(x, kk - 1)] as f64) < lev && (rg_buf[at(x, kk)] as f64) >= lev {
                                lower = (kk - 1) as f64
                                    + cross_up(rg_buf[at(x, kk - 1)] as f64, rg_buf[at(x, kk)] as f64, lev);
                                break;
                            }
                            kk += 1;
                        }
                        if lower.is_nan() {
                            why_not = 2;
                        } else {
                            let mut kk = (js_round(lid) as usize) + 2;
                            while (kk as f64) < lower && kk < zh {
                                content = content.max(l_buf[at(x, kk)] as f64);
                                kk += 1;
                            }
                        }
                    }
                    if lower.is_nan() {
                        y = yb + 1;
                        continue;
                    }
                }
                let gap = lower - if lid.is_nan() { dark_y as f64 } else { lid };
                if !(gap >= 2.5 && gap <= 46.0) {
                    y = (js_round(lower) as usize) + 1;
                    why_not = 3;
                    continue;
                }
                found = Some(Col { x, y_in, dark_y, dark, lid, lower, iris, skin, content });
            }
            why[x] = if found.is_some() { 1 } else { why_not };
            if let Some(c) = found {
                cols.push(c);
            }
        }
    }
    if cols.len() < 12 {
        return Err(format!(
            "portraitEye: no eye's opening was found in and around the box ({box_str})"
        ));
    }

    // ---- longest run with <= 2-column gap bridging ----
    let mut bridged: Vec<Col> = Vec::new();
    let mut best_a: usize = 0;
    let mut best_b: isize = -1;
    let mut a_start: usize = 0;
    for k in 0..=cols.len() {
        let gap = if k > 0 && k < cols.len() { cols[k].x - cols[k - 1].x } else { 0 };
        if gap > 1 && gap <= 3 {
            let prev = cols[k - 1];
            for x in (prev.x + 1)..cols[k].x {
                bridged.push(Col { x, lid: f64::NAN, lower: f64::NAN, ..prev });
            }
        }
        if k == cols.len() || gap > 3 {
            if (bridged.len() as isize - a_start as isize) > (best_b - best_a as isize) {
                best_a = a_start;
                best_b = bridged.len() as isize - 1;
            }
            a_start = bridged.len();
        }
        if k < cols.len() {
            bridged.push(cols[k]);
        }
    }
    let mut run: Vec<Col> = bridged[best_a..=(best_b as usize)].to_vec();
    let lit: Vec<f64> = run.iter().filter(|c| !c.iris).map(|c| c.content).collect();
    let sclera_lit = quantile(&lit, 0.85);
    {
        let level = 0.5 * sclera_lit;
        while run.len() > 12 && !run[0].iris && run[0].content < level {
            run.remove(0);
        }
        while run.len() > 12 && !run[run.len() - 1].iris && run[run.len() - 1].content < level {
            run.pop();
        }
    }
    let xa = run[0].x;
    let xb = run[run.len() - 1].x;
    let len = xb - xa + 1;
    let mut lid_raw = vec![0.0f32; len];
    let mut lower_raw = vec![0.0f32; len];
    let mut darks = vec![0.0f32; len];
    let mut skins = vec![0.0f32; len];
    let mut is_iris = vec![0u8; len];
    let mut dark_ys = vec![0i32; len];
    for c in &run {
        let i = c.x - xa;
        lid_raw[i] = c.lid as f32;
        lower_raw[i] = c.lower as f32;
        darks[i] = c.dark as f32;
        skins[i] = c.skin as f32;
        is_iris[i] = if c.iris { 1 } else { 0 };
        dark_ys[i] = c.dark_y as i32;
    }

    // ---- smooth curves for lid and lower ----
    let quad_fit = |raw: &[f32]| -> Vec<f64> {
        let mut pts: Vec<FitRow> = Vec::new();
        for i in 0..len {
            if !raw[i].is_nan() {
                let u = (i as f64 + 0.5) / len as f64 - 0.5;
                pts.push(FitRow { b: vec![1.0, u, u * u], v: raw[i] as f64, w: 1.0 });
            }
        }
        let mut fit = vec![0.0, 0.0, 0.0];
        for _round in 0..4 {
            if pts.len() < 3 {
                break;
            }
            fit = lsq(&pts);
            let keep: Vec<FitRow> = pts
                .iter()
                .filter(|p| (fit[0] + fit[1] * p.b[1] + fit[2] * p.b[2] - p.v).abs() <= 1.5)
                .map(|p| FitRow { b: p.b.clone(), v: p.v, w: p.w })
                .collect();
            if keep.len() >= 8 && keep.len() < pts.len() {
                pts = keep;
            } else {
                break;
            }
        }
        fit
    };
    {
        let lid_q = quad_fit(&lid_raw);
        let lower_q = quad_fit(&lower_raw);
        for i in 0..len {
            let u = (i as f64 + 0.5) / len as f64 - 0.5;
            if lid_raw[i].is_nan() {
                lid_raw[i] = (lid_q[0] + lid_q[1] * u + lid_q[2] * u * u) as f32;
            }
            if lower_raw[i].is_nan() {
                lower_raw[i] = (lower_q[0] + lower_q[1] * u + lower_q[2] * u * u) as f32;
            }
        }
    }
    let local_quad = |raw: &[f32], half: usize| -> Vec<f32> {
        let mut out = vec![0.0f32; len];
        for i in 0..len {
            let mut rows: Vec<FitRow> = Vec::new();
            let order = if i.min(len - 1 - i) >= 3 { 2 } else { 1 };
            let j0 = i.saturating_sub(half);
            let j1 = (i + half).min(len - 1);
            for j in j0..=j1 {
                let t = j as f64 - i as f64;
                let u = t / (half + 1) as f64;
                let wt = (1.0 - u * u) * (1.0 - u * u);
                let b = if order == 2 { vec![1.0, t, t * t] } else { vec![1.0, t] };
                rows.push(FitRow { b, v: raw[j] as f64, w: wt });
            }
            out[i] = lsq(&rows)[0] as f32;
        }
        out
    };
    let edge = |raw: &[f32]| -> Vec<f32> {
        let mut out = local_quad(raw, 10);
        for _pass in 0..2 {
            let clamped: Vec<f32> = (0..len)
                .map(|i| {
                    if ((raw[i] as f64) - (out[i] as f64)).abs() > 1.25 {
                        out[i]
                    } else {
                        raw[i]
                    }
                })
                .collect();
            out = local_quad(&clamped, 10);
        }
        out
    };
    let lid = edge(&lid_raw);
    let lower = edge(&lower_raw);

    let smooth_curve = |raw: &[f32], med: isize, sigma: f64| -> Vec<f32> {
        let mut mid = vec![0.0f32; len];
        for i in 0..len {
            let mut v = Vec::new();
            for k in -med..=med {
                let j = (i as isize + k).clamp(0, len as isize - 1) as usize;
                if !raw[j].is_nan() {
                    v.push(raw[j] as f64);
                }
            }
            mid[i] = median(&v) as f32;
        }
        let r_k = (sigma * 3.0).ceil().max(1.0) as isize;
        let mut ker = Vec::with_capacity((2 * r_k + 1) as usize);
        let mut ks = 0.0;
        for k in -r_k..=r_k {
            let kf = k as f64;
            let v = (-(kf * kf) / (2.0 * sigma * sigma)).exp();
            ker.push(v);
            ks += v;
        }
        let mut out = vec![0.0f32; len];
        for i in 0..len {
            let mut s = 0.0;
            for k in -r_k..=r_k {
                let j = (i as isize + k).clamp(0, len as isize - 1) as usize;
                s += ker[(k + r_k) as usize] * mid[j] as f64;
            }
            out[i] = (s / ks) as f32;
        }
        out
    };

    // ---- lash band ----
    let band: Vec<f32>;
    {
        let mut raw = vec![0.0f32; len];
        for i in 0..len {
            let x = xa + i;
            let thr = darks[i] as f64 + 0.25 * (skins[i] as f64 - darks[i] as f64);
            let mut k = dark_ys[i].max(0) as usize;
            while k > 1 && (l_buf[at(x, k)] as f64) >= thr {
                k -= 1;
            }
            while k > 1 && (l_buf[at(x, k - 1)] as f64) < thr {
                k -= 1;
            }
            let c_up = cross_up(l_buf[at(x, k - 1)] as f64, l_buf[at(x, k)] as f64, thr);
            raw[i] = (lid[i] as f64 - (k as f64 - c_up)).max(0.0) as f32;
        }
        let mut i = 0;
        while i < len {
            if is_iris[i] != 1 {
                i += 1;
                continue;
            }
            let mut j = i;
            while j < len && is_iris[j] == 1 {
                j += 1;
            }
            let from = if i > 0 { Some(raw[i - 1] as f64) } else { None };
            let to = if j < len { Some(raw[j] as f64) } else { None };
            for k in i..j {
                raw[k] = match (from, to) {
                    (Some(f), Some(t)) => (f + (t - f) * ((k - i + 1) as f64 / (j - i + 1) as f64)) as f32,
                    (Some(f), None) => f as f32,
                    (None, Some(t)) => t as f32,
                    (None, None) => 0.0,
                };
            }
            i = j;
        }
        band = smooth_curve(&raw, 2, 1.2);
    }

    // ---- crease ----
    let mut crease = vec![f32::NAN; len];
    {
        let mut raw = vec![f32::NAN; len];
        for i in 0..len {
            let x = xa + i;
            let top = js_round(lid[i] as f64 - band[i] as f64) as isize;
            let y_a = 3isize.max(top - 26);
            let y_b = top - 3;
            let mut by: isize = -1;
            let mut bl = f64::NEG_INFINITY;
            for y in y_a..=y_b {
                if y >= 1 && (y + 1) < zh as isize {
                    let yu = y as usize;
                    let v = (l_buf[at(x, yu - 1)] as f64 + l_buf[at(x, yu)] as f64 + l_buf[at(x, yu + 1)] as f64) / 3.0;
                    if v > bl {
                        bl = v;
                        by = y;
                    }
                }
            }
            if by <= y_a || by >= y_b || bl < 120.0 {
                continue;
            }
            let stop = 3isize.max(by - 14);
            let mut y = by;
            while y > stop {
                let yu = y as usize;
                let v = (l_buf[at(x, yu - 1)] as f64 + l_buf[at(x, yu)] as f64 + l_buf[at(x, yu + 1)] as f64) / 3.0;
                if v <= bl - 10.0 {
                    raw[i] = y as f32;
                    break;
                }
                y -= 1;
            }
        }
        let valid = raw.iter().filter(|v| !v.is_nan()).count();
        if (valid as f64) >= (len as f64) * 0.35 {
            crease = smooth_curve(&raw, 4, 2.2);
        }
    }

    // ---- corners ----
    let corner = |end: usize, reach: f64| -> EyeCorner {
        let i0 = if end != 0 { len - 1 } else { 0 };
        let sgn: isize = if end != 0 { -1 } else { 1 };
        let lim = 8usize.min(len);
        let fit_line = |curve: &[f32]| -> (f64, f64) {
            let mut rows = Vec::with_capacity(lim);
            for k in 0..lim {
                let idx = (i0 as isize + sgn * k as isize) as usize;
                rows.push(FitRow {
                    b: vec![1.0, (sgn * k as isize) as f64],
                    v: curve[idx] as f64,
                    w: 1.0 - k as f64 / (lim + 1) as f64,
                });
            }
            let f = lsq(&rows);
            (f[1], f[0])
        };
        let (ml, yl) = fit_line(&lid);
        let (mu, yu) = fit_line(&lower);
        let sgn_f = sgn as f64;
        let mut t = 0.0;
        let mut gap = yu - yl;
        while -sgn_f * t < reach && gap > 0.5 {
            gap = (yu + mu * t) - (yl + ml * t);
            t -= 0.25 * sgn_f;
        }
        if gap > 0.5 || !gap.is_finite() {
            return EyeCorner {
                x: (xa + i0) as f64 + 0.5 + x0 as f64,
                y: (lid[i0] as f64 + lower[i0] as f64) / 2.0 + y0 as f64,
            };
        }
        let y = yl + ml * t;
        EyeCorner {
            x: (xa + i0) as f64 + 0.5 + t + x0 as f64,
            y: y.clamp(yl.min(yu), yl.max(yu)) + y0 as f64,
        }
    };
    let reach_fn = |end: usize| -> f64 {
        let out_why = |k: usize| -> u8 {
            let idx = if end != 0 { xb as isize + k as isize } else { xa as isize - k as isize };
            if idx >= 0 && (idx as usize) < zw { why[idx as usize] } else { 0 }
        };
        for k in 1..=3 {
            if out_why(k) == 1 {
                return 16.0;
            }
        }
        for k in 1..=3 {
            if out_why(k) == 2 {
                return 2.0;
            }
        }
        8.0
    };
    let corners = [corner(0, reach_fn(0)), corner(1, reach_fn(1))];

    // ---- iris circle ----
    let mut cx = cx0;
    let mut cy: f64;
    let mut r = 0.0f64;
    {
        struct Side {
            left: f64,
            right: f64,
            y: f64,
            w: f64,
        }
        let mut sides: Vec<Side> = Vec::new();
        let icx = js_round(cx0) as isize;
        let icx_u = icx.clamp(0, zw as isize - 1) as usize;
        let lid_icx_idx = (icx - xa as isize).clamp(0, len as isize - 1) as usize;
        let y_a = (js_round(lid[lid_icx_idx] as f64) as isize + 3).max(0) as usize;
        let y_b = (js_round(lower[lid_icx_idx] as f64) as isize - 2).clamp(0, zh as isize - 1) as usize;
        let reach_r = js_round(0.4 * len as f64) as usize;
        if y_a <= y_b {
            for y in y_a..=y_b {
                let mut sample9 = Vec::with_capacity(9);
                for k in 0..9isize {
                    let sx = (icx - 4 + k).clamp(0, zw as isize - 1) as usize;
                    sample9.push(l_buf[at(sx, y)] as f64);
                }
                let core = quantile(&sample9, 0.3);
                let lim = core + 0.5 * (sclera_lit - core);
                let mut l = icx_u;
                let mut q = icx_u;
                while l > 1 && icx_u - l < reach_r && (l_buf[at(l, y)] as f64) < lim {
                    l -= 1;
                }
                while q < zw - 2 && q - icx_u < reach_r && (l_buf[at(q, y)] as f64) < lim {
                    q += 1;
                }
                if l == icx_u || (l_buf[at(l, y)] as f64) < lim || q == icx_u || (l_buf[at(q, y)] as f64) < lim {
                    continue;
                }
                let sl = mean(&[
                    l_buf[at(l.saturating_sub(1), y)] as f64,
                    l_buf[at(l.saturating_sub(2), y)] as f64,
                ]);
                let sr = mean(&[
                    l_buf[at((q + 1).min(zw - 1), y)] as f64,
                    l_buf[at((q + 2).min(zw - 1), y)] as f64,
                ]);
                let wt = if sl.min(sr) < 0.8 * sclera_lit {
                    0.0
                } else {
                    ((sl.min(sr) - core - 45.0) / 60.0).clamp(0.0, 1.0)
                };
                if wt <= 0.0 {
                    continue;
                }
                let lev_l = (core + sl) / 2.0;
                let lev_r = (core + sr) / 2.0;
                while l + 1 < zw && (l_buf[at(l + 1, y)] as f64) >= lev_l {
                    l += 1;
                }
                while q > 0 && (l_buf[at(q - 1, y)] as f64) >= lev_r {
                    q -= 1;
                }
                sides.push(Side {
                    left: l as f64 + 0.5 + cross_down(l_buf[at(l, y)] as f64, l_buf[at(l + 1, y)] as f64, lev_l),
                    right: q as f64 - 0.5 + cross_up(l_buf[at(q - 1, y)] as f64, l_buf[at(q, y)] as f64, lev_r),
                    y: y as f64 + 0.5,
                    w: wt,
                });
            }
        }
        if sides.len() < 3 {
            return Err(format!(
                "portraitEye: the iris's sides were not found (box {box_str}; the opening x {}..{}, the iris from column {}, the lid there y {:.1}, the lower lid {:.1})",
                xa + x0,
                xb + x0,
                js_round(cx0 + x0 as f64) as i32,
                lid[lid_icx_idx] as f64 + y0 as f64,
                lower[lid_icx_idx] as f64 + y0 as f64
            ));
        }
        let mut pts: Vec<(f64, f64, f64)> = Vec::with_capacity(sides.len() * 2);
        for s in &sides {
            pts.push((s.left, s.y, s.w));
            pts.push((s.right, s.y, s.w));
        }
        let mut keep = pts.clone();
        for _round in 0..3 {
            let fit_rows: Vec<FitRow> = keep
                .iter()
                .map(|&(px, py, pw)| FitRow { b: vec![px, py, 1.0], v: -(px * px + py * py), w: pw })
                .collect();
            let fit = lsq(&fit_rows);
            cx = -fit[0] / 2.0;
            cy = -fit[1] / 2.0;
            r = (cx * cx + cy * cy - fit[2]).max(0.0).sqrt();
            let next: Vec<(f64, f64, f64)> = pts
                .iter()
                .copied()
                .filter(|&(px, py, _)| ((px - cx).hypot(py - cy) - r).abs() <= 1.5)
                .collect();
            if next.len() < 6 || next.len() == keep.len() {
                break;
            }
            keep = next;
        }
        let sure: Vec<&Side> = sides.iter().filter(|s| s.w >= 0.6).collect();
        let rows: Vec<&Side> = if sure.len() >= 3 { sure } else { sides.iter().collect() };
        let wide = rows.iter().map(|s| s.right - s.left).fold(f64::NEG_INFINITY, f64::max);
        let wide_ys: Vec<f64> = rows.iter().filter(|s| s.right - s.left >= wide - 0.35).map(|s| s.y).collect();
        cy = mean(&wide_ys);
        if cy - r > lid[lid_icx_idx] as f64 + 1.0 {
            cy = lid[lid_icx_idx] as f64 + 1.0 + r;
        }
        if !(r > 4.0 && r < len as f64 * 0.5 && cy > lid[lid_icx_idx] as f64 - r && cy < lower[lid_icx_idx] as f64 + r) {
            return Err(format!(
                "portraitEye: the iris does not close into a circle (box {box_str}; centre ({:.1}, {:.1}), r {:.1}, the opening {len} columns)",
                cx + x0 as f64,
                cy + y0 as f64,
                r
            ));
        }
    }

    // ---- inside the iris: pupil and glints ----
    let lid_under = |x: f64| -> f64 {
        let idx = (js_round(x) as isize - xa as isize).clamp(0, len as isize - 1) as usize;
        lid[idx] as f64
    };
    let in_iris = |x: usize, y: usize| -> bool {
        ((x as f64 + 0.5) - cx).hypot((y as f64 + 0.5) - cy) <= r * 0.9 && (y as f64 + 0.5) > lid_under(x as f64) + 1.2
    };
    let mut pupil = EyePupil { cx, cy, r: 0.25 * r, measured: false };
    {
        let prof = |rho: f64| -> f64 {
            let mut v = Vec::new();
            for k in 0..24 {
                let a = (k as f64 / 24.0) * std::f64::consts::PI * 2.0;
                let px = cx + rho * js_cos(a);
                let py = cy + rho * js_sin(a);
                if py > lid_under(px) + 1.5 && px >= 1.5 && px < zw as f64 - 1.5 && py >= 1.5 && py < zh as f64 - 1.5 {
                    let ix = js_round(px - 0.5) as usize;
                    let iy = js_round(py - 0.5) as usize;
                    v.push(l_buf[at(ix, iy)] as f64);
                }
            }
            median(&v)
        };
        let p0 = prof(0.6);
        let p1 = prof(0.55 * r);
        if p1 - p0 >= 8.0 {
            let lev = p0 + 0.5 * (p1 - p0);
            let mut rho = 1.0;
            while rho < 0.5 * r {
                if prof(rho) >= lev {
                    pupil.r = rho;
                    pupil.measured = true;
                    break;
                }
                rho += 0.25;
            }
        }
    }

    let mut pupil_mask = vec![0u8; n];
    {
        let y_start = (js_round(cy - r) as isize).max(0) as usize;
        let y_end = (js_round(cy + r) as isize).clamp(0, zh as isize - 1) as usize;
        let x_start = (js_round(cx - r) as isize).max(0) as usize;
        let x_end = (js_round(cx + r) as isize).clamp(0, zw as isize - 1) as usize;
        for y in y_start..=y_end {
            for x in x_start..=x_end {
                if in_iris(x, y) && ((x as f64 + 0.5) - cx).hypot((y as f64 + 0.5) - cy) <= pupil.r {
                    pupil_mask[at(x, y)] = 1;
                }
            }
        }
    }

    let mut glints: Vec<EyeGlint> = Vec::new();
    {
        let mut mids: Vec<f64> = Vec::new();
        let mut y_i = js_round(cy - r) as isize;
        while (y_i as f64) <= cy + r {
            let mut x_i = js_round(cx - r) as isize;
            while (x_i as f64) <= cx + r {
                if x_i >= 1 && x_i < zw as isize - 1 && y_i >= 1 && y_i < zh as isize - 1 {
                    let xu = x_i as usize;
                    let yu = y_i as usize;
                    if in_iris(xu, yu) && pupil_mask[at(xu, yu)] == 0 && (l_buf[at(xu, yu)] as f64) < 100.0 {
                        mids.push(l_buf[at(xu, yu)] as f64);
                    }
                }
                x_i += 1;
            }
            y_i += 1;
        }
        let med_mids = median(&mids);
        let mut bin = vec![0.0f32; n];
        let mut y_i = js_round(cy - r) as isize;
        while (y_i as f64) <= cy + r {
            let mut x_i = js_round(cx - r) as isize;
            while (x_i as f64) <= cx + r {
                if x_i >= 1 && x_i < zw as isize - 1 && y_i >= 1 && y_i < zh as isize - 1 {
                    let xu = x_i as usize;
                    let yu = y_i as usize;
                    if in_iris(xu, yu)
                        && pupil_mask[at(xu, yu)] == 0
                        && (l_buf[at(xu, yu)] as f64) > med_mids + 28.0
                        && (rg_buf[at(xu, yu)] as f64) < 20.0
                    {
                        bin[at(xu, yu)] = 1.0;
                    }
                }
                x_i += 1;
            }
            y_i += 1;
        }
        let (lab, comps) = components(&bin, zw, zh);
        for c in comps.iter().take(3) {
            if c.size < 8 {
                break;
            }
            let mut gx0 = zw as i32;
            let mut gy0 = zh as i32;
            let mut gx1 = -1i32;
            let mut gy1 = -1i32;
            let mut sr = 0.0;
            let mut sg = 0.0;
            let mut sb = 0.0;
            for o in 0..n {
                if lab[o] == c.label {
                    let x = (o % zw) as i32;
                    let y = (o / zw) as i32;
                    gx0 = gx0.min(x);
                    gx1 = gx1.max(x);
                    gy0 = gy0.min(y);
                    gy1 = gy1.max(y);
                    let c3 = rgb_at(x as f64, y as f64);
                    sr += c3[0];
                    sg += c3[1];
                    sb += c3[2];
                }
            }
            let sz = c.size as f64;
            glints.push(EyeGlint {
                x0: gx0 + x0 as i32,
                y0: gy0 + y0 as i32,
                x1: gx1 + x0 as i32,
                y1: gy1 + y0 as i32,
                color: [sr / sz, sg / sz, sb / sz],
            });
        }
    }

    // ---- colours ----
    let mix_px = |px: &[EyeRGB]| -> EyeRGB {
        let r_m = mean(&px.iter().map(|c| c[0]).collect::<Vec<_>>());
        let g_m = mean(&px.iter().map(|c| c[1]).collect::<Vec<_>>());
        let b_m = mean(&px.iter().map(|c| c[2]).collect::<Vec<_>>());
        [r_m, g_m, b_m]
    };
    let mut lash_px: Vec<EyeRGB> = Vec::new();
    let mut skin_px: Vec<EyeRGB> = Vec::new();
    let mut sclera_px: Vec<EyeRGB> = Vec::new();
    let mut rim_px: Vec<EyeRGB> = Vec::new();
    let mut shadow_px: Vec<EyeRGB> = Vec::new();
    let mut crease_px: Vec<EyeRGB> = Vec::new();
    let mut iris_rim_px: Vec<EyeRGB> = Vec::new();
    let mut iris_mid_px: Vec<EyeRGB> = Vec::new();
    let mut pupil_px: Vec<EyeRGB> = Vec::new();
    let mut end_px: [Vec<EyeRGB>; 2] = [Vec::new(), Vec::new()];

    for i in 0..len {
        let x = xa + i;
        let lid_i = lid[i] as f64;
        let band_i = band[i] as f64;
        let lower_i = lower[i] as f64;

        let mut y = js_round(lid_i - band_i + 0.5);
        while y < lid_i {
            lash_px.push(rgb_at(x as f64, y));
            y += 1.0;
        }
        let mut y = js_round(lid_i - band_i - 13.0);
        while y <= lid_i - band_i - 8.0 {
            skin_px.push(rgb_at(x as f64, y));
            y += 1.0;
        }
        if !crease[i].is_nan() {
            crease_px.push(rgb_at(x as f64, crease[i] as f64));
        }
        if is_iris[i] == 0 {
            let mut y = js_round(lid_i + 5.0) as isize;
            while (y as f64) <= lower_i - 2.0 {
                if y >= 0 && (y as usize) < zh {
                    let yu = y as usize;
                    if (l_buf[at(x, yu)] as f64) >= 150.0 && (rg_buf[at(x, yu)] as f64) < 22.0 {
                        sclera_px.push(rgb_at(x as f64, y as f64));
                    }
                }
                y += 1;
            }
            if (i >= 3 && i <= 7) || (len >= 8 && i >= len - 8 && i <= len - 4) {
                let side = if (i as f64) < (len as f64) / 2.0 { 0 } else { 1 };
                let mut y = js_round(lid_i + 2.0);
                while y <= lower_i - 2.0 {
                    end_px[side].push(rgb_at(x as f64, y));
                    y += 1.0;
                }
            }
        }
        let mut y = lower_i + 0.5;
        while y <= lower_i + 2.0 {
            rim_px.push(rgb_at(x as f64, y));
            y += 1.0;
        }
        {
            let mut by = js_round(lower_i + 1.0) as isize;
            let mut bl = f64::INFINITY;
            let mut y = js_round(lower_i + 1.0) as isize;
            while (y as f64) <= lower_i + 8.0 && (y as usize) < zh {
                if y >= 0 {
                    let v = l_buf[at(x, y as usize)] as f64;
                    if v < bl {
                        bl = v;
                        by = y;
                    }
                }
                y += 1;
            }
            shadow_px.push(rgb_at(x as f64, by as f64));
        }
    }

    {
        let mut y_i = js_round(cy - r) as isize;
        while (y_i as f64) <= cy + r {
            let mut x_i = js_round(cx - r) as isize;
            while (x_i as f64) <= cx + r {
                if x_i >= 1 && x_i < zw as isize - 1 && y_i >= 1 && y_i < zh as isize - 1 {
                    let xu = x_i as usize;
                    let yu = y_i as usize;
                    let dist = ((xu as f64 + 0.5) - cx).hypot((yu as f64 + 0.5) - cy);
                    if dist <= r * 0.98 && in_iris(xu, yu) {
                        if pupil_mask[at(xu, yu)] != 0 {
                            pupil_px.push(rgb_at(xu as f64, yu as f64));
                        } else {
                            let gx = xu as i32 + x0 as i32;
                            let gy = yu as i32 + y0 as i32;
                            if !glints.iter().any(|q| gx >= q.x0 && gx <= q.x1 && gy >= q.y0 && gy <= q.y1) {
                                if dist >= r * 0.78 {
                                    iris_rim_px.push(rgb_at(xu as f64, yu as f64));
                                } else if dist >= r * 0.4 {
                                    iris_mid_px.push(rgb_at(xu as f64, yu as f64));
                                }
                            }
                        }
                    }
                }
                x_i += 1;
            }
            y_i += 1;
        }
    }

    let lid_out: Vec<f32> = lid.iter().map(|&v| (v as f64 + y0 as f64) as f32).collect();
    let lower_out: Vec<f32> = lower.iter().map(|&v| (v as f64 + y0 as f64) as f32).collect();
    let crease_out: Vec<f32> = crease
        .iter()
        .map(|&v| if v.is_nan() { f32::NAN } else { (v as f64 + y0 as f64) as f32 })
        .collect();
    let end0 = if !end_px[0].is_empty() { mix_px(&end_px[0]) } else { mix_px(&sclera_px) };
    let end1 = if !end_px[1].is_empty() { mix_px(&end_px[1]) } else { mix_px(&sclera_px) };

    let mid = len / 2;
    let lid_min = lid_out.iter().copied().fold(f32::INFINITY, f32::min);
    let lower_max = lower_out.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let band_f64: Vec<f64> = band.iter().map(|&v| v as f64).collect();
    let crease_note = if crease[mid].is_nan() {
        "not found".to_string()
    } else {
        format!("y {}", js_round(crease[mid] as f64 + y0 as f64) as i32)
    };
    let note = format!(
        "eye over x {}..{}, its corners ({:.1},{:.1}) and ({:.1},{:.1}): the lid's edge y {:.1} | {:.1} | {:.1}, the lower lid {:.1} | {:.1} | {:.1}, the lash band {:.1} px, the iris c {:.1},{:.1} r {:.1}, the pupil r {:.1}{}, {} reflections, the crease {crease_note}",
        xa + x0,
        xb + x0,
        corners[0].x,
        corners[0].y,
        corners[1].x,
        corners[1].y,
        lid_out[0],
        lid_min,
        lid_out[len - 1],
        lower_out[0],
        lower_max,
        lower_out[len - 1],
        median(&band_f64),
        cx + x0 as f64,
        cy + y0 as f64,
        r,
        pupil.r,
        if pupil.measured { "" } else { " (the prior's)" },
        glints.len()
    );

    Ok(PortraitEyeMeasure {
        xa: (xa + x0) as i32,
        xb: (xb + x0) as i32,
        lid: lid_out,
        lower: lower_out,
        band,
        crease: crease_out,
        dark: darks,
        corners,
        ends: [end0, end1],
        iris: EyeIris { cx: cx + x0 as f64, cy: cy + y0 as f64, r },
        pupil: EyePupil { cx: pupil.cx + x0 as f64, cy: pupil.cy + y0 as f64, r: pupil.r, measured: pupil.measured },
        glints,
        colours: EyeColours {
            lash: mix_px(&lash_px),
            lid_skin: mix_px(&skin_px),
            sclera: mix_px(&sclera_px),
            iris_rim: mix_px(&iris_rim_px),
            iris_mid: mix_px(&iris_mid_px),
            pupil: mix_px(&pupil_px),
            rim: mix_px(&rim_px),
            shadow: mix_px(&shadow_px),
            crease: mix_px(&crease_px),
        },
        note,
    })
}
