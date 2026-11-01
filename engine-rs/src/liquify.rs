//! Liquify — the dense displacement field (src/paint/liquify.ts, verbatim):
//! per-node offsets d such that OUTPUT p shows the source at p + d(p); every
//! tool writes d'(p) = q + d(q) − p against a per-dab snapshot. f64 math,
//! f32 field storage (Float32Array).

pub const STATIONARY: &[&str] = &["twirl-cw", "twirl-ccw", "pucker", "bloat", "reconstruct", "smooth", "freeze", "thaw"];

fn dab_spacing(r: f64) -> f64 { (r * 0.05).max(0.5) }
fn moving_weight(r: f64) -> f64 { dab_spacing(r) / (r * 0.2).max(0.5) }

pub fn falloff(t2: f64, density: f64) -> f64 {
    let t = t2.min(1.0).max(0.0);
    let dens = if density.is_nan() { 0.5 } else { density.min(1.0).max(0.0) };
    let feathered = (1.0 - t).powf(3.0);
    let dense = (1.0 - t * t).powf(2.0);
    feathered + (dense - feathered) * dens
}

pub fn auto_cell(w: usize, h: usize) -> f64 {
    if w * h <= 4_200_000 { 2.0 } else { 4.0 }
}

pub struct LiquifyField {
    pub x0: f64,
    pub y0: f64,
    pub cell: f64,
    pub w: usize,
    pub h: usize,
    pub dx: Vec<f32>,
    pub dy: Vec<f32>,
    pub freeze: Vec<f32>,
    cursor: Option<Cursor>,
}

struct Cursor {
    end: (f64, f64),
    last_dab: (f64, f64),
    carry: f64,
}

impl LiquifyField {
    pub fn new(x0: f64, y0: f64, bw: usize, bh: usize, cell: f64) -> Self {
        let cell = cell.min(64.0).max(1.0);
        let w = ((bw as f64 / cell).ceil() as usize) + 2;
        let h = ((bh as f64 / cell).ceil() as usize) + 2;
        Self { x0, y0, cell, w, h, dx: vec![0.0; w * h], dy: vec![0.0; w * h], freeze: vec![0.0; w * h], cursor: None }
    }
    fn node_x(&self, i: usize) -> f64 { self.x0 + 0.5 + i as f64 * self.cell }
    fn node_y(&self, j: usize) -> f64 { self.y0 + 0.5 + j as f64 * self.cell }
    fn to_grid_x(&self, x: f64) -> f64 { (x - self.x0 - 0.5) / self.cell }
    fn to_grid_y(&self, y: f64) -> f64 { (y - self.y0 - 0.5) / self.cell }
    pub fn is_identity(&self) -> bool { !self.dx.iter().zip(&self.dy).any(|(x, y)| *x != 0.0 || *y != 0.0) }
    pub fn max_displacement(&self) -> f64 {
        self.dx.iter().zip(&self.dy).map(|(x, y)| crate::js_hypot(*x as f64, *y as f64)).fold(0.0, f64::max)
    }
    fn sample_bilinear(&self, gx: f64, gy: f64) -> (f64, f64) {
        if !(0.0..=(self.w as f64 - 1.0)).contains(&gx) || !(0.0..=(self.h as f64 - 1.0)).contains(&gy) { return (0.0, 0.0); }
        let i = (gx.floor() as i64).clamp(0, self.w as i64 - 2) as usize;
        let j = (gy.floor() as i64).clamp(0, self.h as i64 - 2) as usize;
        let fx = gx - i as f64;
        let fy = gy - j as f64;
        let at = |ii: usize, jj: usize| (self.dx[jj * self.w + ii] as f64, self.dy[jj * self.w + ii] as f64);
        let a = at(i, j);
        let b = at(i + 1, j);
        let c = at(i, j + 1);
        let d = at(i + 1, j + 1);
        ((a.0 * (1.0 - fx) + b.0 * fx) * (1.0 - fy) + (c.0 * (1.0 - fx) + d.0 * fx) * fy,
         (a.1 * (1.0 - fx) + b.1 * fx) * (1.0 - fy) + (c.1 * (1.0 - fx) + d.1 * fx) * fy)
    }

    /// One full stroke. `get` on the stroke: tool/size/pressure/rate/density/points/amount.
    pub fn apply_stroke(&mut self, s: &crate::ops2::LiquifyStrokeData) {
        self.cursor = None;
        if s.tool == "reconstruct-all" || s.tool == "freeze-all" || s.tool == "thaw-all" || s.tool == "invert-freeze" {
            if s.tool == "reconstruct-all" {
                let k = (s.amount.unwrap_or(100.0) / 100.0).min(1.0).max(0.0);
                for i in 0..self.dx.len() {
                    let m = 1.0 - k * (1.0 - self.freeze[i] as f64);
                    self.dx[i] = (self.dx[i] as f64 * m) as f32;
                    self.dy[i] = (self.dy[i] as f64 * m) as f32;
                }
            } else if s.tool == "freeze-all" {
                self.freeze.fill(1.0);
            } else if s.tool == "thaw-all" {
                self.freeze.fill(0.0);
            } else {
                for f in self.freeze.iter_mut() { *f = 1.0 - *f; }
            }
            return;
        }
        let pts: Vec<(f64, f64, f64)> = s.points.iter().filter(|p| p.0.is_finite() && p.1.is_finite())
            .map(|p| (p.0, p.1, p.2)).collect();
        if pts.is_empty() { return; }
        self.stroke_begin(s, pts[0]);
        for i in 1..pts.len() { self.stroke_segment(s, pts[i - 1], pts[i]); }
    }

    fn stroke_begin(&mut self, s: &crate::ops2::LiquifyStrokeData, p: (f64, f64, f64)) {
        self.cursor = Some(Cursor { end: (p.0, p.1), last_dab: (p.0, p.1), carry: 0.0 });
        let press = p.2;
        if STATIONARY.contains(&s.tool.as_str()) { self.dab(s, (p.0, p.1), (0.0, 0.0), press, 1.0); }
    }

    fn stroke_segment(&mut self, s: &crate::ops2::LiquifyStrokeData, a: (f64, f64, f64), b: (f64, f64, f64)) {
        let pa = a.2;
        let pb = b.2;
        let stationary = STATIONARY.contains(&s.tool.as_str());
        let mut cur = match &self.cursor {
            Some(c) if c.end == (a.0, a.1) => Cursor { end: c.end, last_dab: c.last_dab, carry: c.carry },
            _ => Cursor { end: (a.0, a.1), last_dab: (a.0, a.1), carry: 0.0 },
        };
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let len = crate::js_hypot(dx, dy);
        if len == 0.0 {
            self.cursor = Some(cur);
            if stationary { self.dab(s, (b.0, b.1), (0.0, 0.0), pb, 1.0); }
            return;
        }
        if !len.is_finite() { self.cursor = None; return; }
        let r = (s.size / 2.0).max(0.5);
        let spacing = dab_spacing(r);
        let weight = if stationary { moving_weight(r) } else { 1.0 };
        let first = spacing.min((spacing - cur.carry).max(0.0));
        let slack = spacing * 1e-6;
        if first > len + slack {
            self.cursor = Some(Cursor { end: (b.0, b.1), last_dab: cur.last_dab, carry: cur.carry + len });
            return;
        }
        let last_k = (((len - first + slack) / spacing).floor().max(0.0)) as i64;
        let at = |dist: f64| (a.0 + dx * dist / len, a.1 + dy * dist / len);
        let mut prev = cur.last_dab;
        for k in 0..=last_k {
            let dist = (first + k as f64 * spacing).min(len);
            let c = at(dist);
            let delta = (c.0 - prev.0, c.1 - prev.1);
            let centre = if stationary { c } else { prev };
            self.dab(s, centre, delta, pa + (pb - pa) * dist / len, weight);
            prev = c;
        }
        let last = (first + last_k as f64 * spacing).min(len);
        self.cursor = Some(Cursor { end: (b.0, b.1), last_dab: at(last), carry: (len - last).clamp(0.0, spacing) });
    }

    fn dab(&mut self, s: &crate::ops2::LiquifyStrokeData, c: (f64, f64), delta: (f64, f64), point_pressure: f64, weight: f64) {
        let r = (s.size / 2.0).max(0.5);
        let strength = (s.pressure / 100.0).min(1.0).max(0.0) * point_pressure.min(1.0).max(0.0) * weight;
        let rate = (s.rate.unwrap_or(50.0) / 100.0).min(1.0).max(0.0);
        let density = (s.density.unwrap_or(50.0) / 100.0).min(1.0).max(0.0);
        if strength <= 0.0 { return; }
        let gx0 = self.to_grid_x(c.0 - r).floor().max(0.0) as i64;
        let gy0 = self.to_grid_y(c.1 - r).floor().max(0.0) as i64;
        let gx1 = self.to_grid_x(c.0 + r).ceil().min(self.w as f64 - 1.0) as i64;
        let gy1 = self.to_grid_y(c.1 + r).ceil().min(self.h as f64 - 1.0) as i64;
        if gx1 < gx0 || gy1 < gy0 { return; }
        let m = (((delta.0.abs().max(delta.1.abs()) + r * 0.2) / self.cell).ceil() as i64) + 2;
        let si0 = (gx0 - m).max(0);
        let sj0 = (gy0 - m).max(0);
        let si1 = (gx1 + m).min(self.w as i64 - 1);
        let sj1 = (gy1 + m).min(self.h as i64 - 1);
        let sw = (si1 - si0 + 1) as usize;
        let sh = (sj1 - sj0 + 1) as usize;
        let mut snap_x = vec![0.0f32; sw * sh];
        let mut snap_y = vec![0.0f32; sw * sh];
        for j in sj0..=sj1 {
            for i in si0..=si1 {
                let k = ((j - sj0) as usize) * sw + (i - si0) as usize;
                snap_x[k] = self.dx[(j as usize) * self.w + i as usize];
                snap_y[k] = self.dy[(j as usize) * self.w + i as usize];
            }
        }
        let inv_cell = 1.0 / self.cell;
        for j in gy0..=gy1 {
            for i in gx0..=gx1 {
                let px = self.node_x(i as usize);
                let py = self.node_y(j as usize);
                let ddx = px - c.0;
                let ddy = py - c.1;
                let t2 = (ddx * ddx + ddy * ddy) / (r * r);
                if t2 >= 1.0 { continue; }
                let fall = falloff(t2, density);
                let idx = (j as usize) * self.w + i as usize;
                let k_raw = strength * fall;
                if s.tool == "freeze" || s.tool == "thaw" {
                    let f = self.freeze[idx];
                    self.freeze[idx] = if s.tool == "freeze" { (f as f64 + k_raw).min(1.0) } else { (f as f64 - k_raw).max(0.0) } as f32;
                    continue;
                }
                let k = k_raw * (1.0 - self.freeze[idx] as f64);
                if k <= 0.0 { continue; }
                let cx = self.dx[idx] as f64;
                let cy = self.dy[idx] as f64;
                if s.tool == "reconstruct" {
                    let a = 1.0 - k * (0.1 + 0.4 * rate);
                    self.dx[idx] = (cx * a) as f32;
                    self.dy[idx] = (cy * a) as f32;
                    continue;
                }
                if s.tool == "smooth" {
                    let mut mx = 0.0f64;
                    let mut my = 0.0f64;
                    for (ox, oy) in [(-1i64, 0i64), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1)] {
                        let x = (i - si0 + ox).clamp(0, sw as i64 - 1) as usize;
                        let y = (j - sj0 + oy).clamp(0, sh as i64 - 1) as usize;
                        let q = y * sw + x;
                        mx += snap_x[q] as f64 / 8.0;
                        my += snap_y[q] as f64 / 8.0;
                    }
                    let a = k * (0.1 + 0.4 * rate);
                    self.dx[idx] = (cx + (mx - cx) * a) as f32;
                    self.dy[idx] = (cy + (my - cy) * a) as f32;
                    continue;
                }
                let (qx, qy) = match s.tool.as_str() {
                    "forward" => (px - k * delta.0, py - k * delta.1),
                    "push-left" => (px - k * delta.1, py + k * delta.0),
                    "twirl-cw" | "twirl-ccw" => {
                        let th = k * rate * 0.12 * if s.tool == "twirl-cw" { 1.0 } else { -1.0 };
                        let sn = (-th).sin();
                        let cs = (-th).cos();
                        (c.0 + ddx * cs - ddy * sn, c.1 + ddx * sn + ddy * cs)
                    }
                    "pucker" => {
                        let a = 1.0 + k * rate * 0.06;
                        (c.0 + ddx * a, c.1 + ddy * a)
                    }
                    _ => {
                        let a = 1.0 - k * rate * 0.06;
                        (c.0 + ddx * a, c.1 + ddy * a)
                    }
                };
                let dq = self.old_bilinear(&snap_x, &snap_y, si0, sj0, sw, sh, (qx - px) * inv_cell + i as f64, (qy - py) * inv_cell + j as f64);
                self.dx[idx] = (qx + dq.0 - px) as f32;
                self.dy[idx] = (qy + dq.1 - py) as f32;
            }
        }
    }

    fn old_bilinear(&self, sx: &[f32], sy: &[f32], si0: i64, sj0: i64, w: usize, h: usize, gx: f64, gy: f64) -> (f64, f64) {
        let (i, j) = (gx - si0 as f64, gy - sj0 as f64);
        if si0 as f64 <= gx && sj0 as f64 <= gy && gx <= si0 as f64 + w as f64 - 1.0 && gy <= sj0 as f64 + h as f64 - 1.0 {
            return sample_bilinear_arrays(sx, sy, w, h, i, j);
        }
        self.sample_bilinear(gx, gy)
    }
}

fn sample_bilinear_arrays(ax: &[f32], ay: &[f32], w: usize, h: usize, gx: f64, gy: f64) -> (f64, f64) {
    let i = (gx.floor() as i64).clamp(0, w as i64 - 2) as usize;
    let j = (gy.floor() as i64).clamp(0, h as i64 - 2) as usize;
    let fx = gx - i as f64;
    let fy = gy - j as f64;
    let at = |ii: usize, jj: usize| (ax[jj * w + ii] as f64, ay[jj * w + ii] as f64);
    let a = at(i, j);
    let b = at(i + 1, j);
    let c = at(i, j + 1);
    let d = at(i + 1, j + 1);
    ((a.0 * (1.0 - fx) + b.0 * fx) * (1.0 - fy) + (c.0 * (1.0 - fx) + d.0 * fx) * fy,
     (a.1 * (1.0 - fx) + b.1 * fx) * (1.0 - fy) + (c.1 * (1.0 - fx) + d.1 * fx) * fy)
}

// ---- resampling ------------------------------------------------------------

fn catmull_rom(t: f64) -> [f64; 4] {
    let t2 = t * t;
    let t3 = t2 * t;
    [-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2]
}

fn sample_cubic(f: &LiquifyField, gx: f64, gy: f64) -> (f64, f64) {
    let i0 = (gx.floor() as i64 - 1).clamp(0, f.w as i64 - 4) as usize;
    let j0 = (gy.floor() as i64 - 1).clamp(0, f.h as i64 - 4) as usize;
    let wx = catmull_rom(gx - (i0 + 1) as f64);
    let wy = catmull_rom(gy - (j0 + 1) as f64);
    let (mut sx, mut sy) = (0.0f64, 0.0f64);
    for j in 0..4 {
        for i in 0..4 {
            let wgt = wx[i] * wy[j];
            sx += wgt * f.dx[(j0 + j) * f.w + (i0 + i)] as f64;
            sy += wgt * f.dy[(j0 + j) * f.w + (i0 + i)] as f64;
        }
    }
    (sx, sy)
}

/// Bicubic (Catmull-Rom) sample of a PREMULTIPLIED straight-RGBA buffer —
/// the TS accumulates in f64 on u8 reads and returns un-premultiplied RGBA
/// that lands in a Uint8ClampedArray (ties-even stores).
fn bicubic_premul(d: &[u8], w: usize, h: usize, x: f64, y: f64) -> [f64; 4] {
    let cx = (x.round() as i64).clamp(1, w as i64 - 2) as usize - 1;
    let cy = (y.round() as i64).clamp(1, h as i64 - 2) as usize - 1;
    let tx = x - (cx + 1) as f64;
    let ty = y - (cy + 1) as f64;
    let wx = catmull_rom(tx);
    let wy = catmull_rom(ty);
    let mut out = [0.0f64; 4];
    for j in 0..4 {
        let yy = (cy + j).min(h - 1);
        for i in 0..4 {
            let xx = (cx + i).min(w - 1);
            let wgt = wx[i] * wy[j];
            let q = (yy * w + xx) * 4;
            let a = d[q + 3] as f64 / 255.0;
            out[0] += wgt * d[q] as f64 * a;
            out[1] += wgt * d[q + 1] as f64 * a;
            out[2] += wgt * d[q + 2] as f64 * a;
            out[3] += wgt * d[q + 3] as f64;
        }
    }
    let a_out = out[3];
    if a_out > 0.5 {
        [out[0] * 255.0 / a_out, out[1] * 255.0 / a_out, out[2] * 255.0 / a_out, a_out]
    } else {
        [0.0, 0.0, 0.0, a_out]
    }
}

/// Applies the field to straight RGBA (the getImageData bytes). Returns a new
/// buffer; identity fields return None (the caller keeps the source).
pub fn apply_liquify_to_rgba(src: &[u8], w: usize, h: usize, f: &LiquifyField) -> Option<Vec<u8>> {
    if f.is_identity() { return None; }
    let mut out = src.to_vec();
    for y in 0..h {
        let py = y as f64 + 0.5;
        let gy = f.to_grid_y(py);
        for x in 0..w {
            let px = x as f64 + 0.5;
            let gx = f.to_grid_x(px);
            let (dx, dy) = sample_cubic(f, gx, gy);
            if dx == 0.0 && dy == 0.0 { continue; }
            let c = bicubic_premul(src, w, h, px + dx - 0.5, py + dy - 0.5);
            let q = (y * w + x) * 4;
            out[q] = crate::ties_even_u8_f64(c[0]);
            out[q + 1] = crate::ties_even_u8_f64(c[1]);
            out[q + 2] = crate::ties_even_u8_f64(c[2]);
            out[q + 3] = crate::ties_even_u8_f64(c[3]);
        }
    }
    Some(out)
}
