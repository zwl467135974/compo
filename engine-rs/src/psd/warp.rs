//! psd-warp.ts, verbatim — the placed-layer descriptor's warp block parse
//! (SoLd data) and the custom-envelope mesh bake. Formula-for-formula: the
//! tensor-product bicubic Bezier over the COLUMN-major planes (X(u,v) =
//! Bu·P·Bv with P[i][j] = H[j*4+i]), the 32×32 subdivided forward grid,
//! per-cell two-triangle affine rasterization (barycentric solve, −1e-6
//! edge skips), bilinear source sampling with ties-even u8 stores. Both
//! engines move together.

use crate::ties_even_u8_f64;

#[derive(Default)]
pub struct WarpMesh {
    pub style: String,
    pub top: f64,
    pub left: f64,
    pub bottom: f64,
    pub right: f64,
    pub hrzn: Vec<f64>,
    pub vrtc: Vec<f64>,
}

struct Rd<'a> {
    b: &'a [u8],
    off: usize,
}

impl<'a> Rd<'a> {
    fn u8(&mut self) -> u8 {
        let v = *self.b.get(self.off).unwrap_or(&0);
        self.off += 1;
        v
    }
    fn u16(&mut self) -> u16 {
        let hi = self.u8();
        let lo = self.u8();
        u16::from_be_bytes([hi, lo])
    }
    fn u32(&mut self) -> u32 {
        let hi = self.u16();
        let lo = self.u16();
        u32::from_be_bytes([hi as u8, (hi >> 8) as u8, lo as u8, (lo >> 8) as u8])
    }
    fn i32(&mut self) -> i32 {
        self.u32() as i32
    }
    fn f64(&mut self) -> f64 {
        let mut t = [0u8; 8];
        for t2 in t.iter_mut() {
            *t2 = self.u8();
        }
        f64::from_be_bytes(t)
    }
    fn skip(&mut self, n: usize) {
        self.off += n;
    }
    fn ascii(&mut self, n: usize) -> String {
        let mut s = String::new();
        for _ in 0..n {
            s.push(self.u8() as char);
        }
        s
    }
    fn unicode(&mut self) -> String {
        let n = self.u32() as usize;
        let mut s = String::new();
        for _ in 0..n {
            let u = self.u16();
            if u != 0 {
                s.push(char::from_u32(u as u32).unwrap_or('\u{fffd}'));
            }
        }
        s
    }
    fn id(&mut self) -> String {
        let l = self.u32() as usize;
        if l == 0 {
            return self.ascii(4);
        }
        let end = (self.off + l).min(self.b.len());
        let s = String::from_utf8_lossy(&self.b[self.off..end]).to_string();
        self.off = end;
        s
    }
}

/// The walk state: what the descriptor descent collects.
struct WarpWalk {
    style: String,
    bounds: Option<(f64, f64, f64, f64)>, // top, left, bottom, right
    hrzn: Option<Vec<f64>>,
    vrtc: Option<Vec<f64>>,
}

/// The typed-value consume: returns false on an unknown type (the walk
/// aborts — loudly null, never partial), mirroring psd-warp.ts.
fn consume_value(r: &mut Rd, key: &str, ty: &str, depth: usize, st: &mut WarpWalk, in_bounds: bool) -> bool {
    if depth > 8 {
        return false;
    }
    match ty {
        "Objc" | "GlbC" => {
            let sub = key == "bounds";
            if sub && st.bounds.is_none() {
                st.bounds = Some((0.0, 0.0, 0.0, 0.0));
            }
            walk_desc(r, depth + 1, sub, st);
            true
        }
        "doub" => {
            let v = r.f64();
            if in_bounds {
                if let Some(b) = st.bounds.as_mut() {
                    // the classFloatRect keys are 4-char codes: 'Top ', 'Left', 'Btom', 'Rght'
                    if key == "Top " || key == "Top" {
                        b.0 = v;
                    } else if key == "Left" {
                        b.1 = v;
                    } else if key == "Btom" || key == "Bottom" {
                        b.2 = v;
                    } else if key == "Rght" || key == "Right" {
                        b.3 = v;
                    }
                }
            }
            true
        }
        "long" => {
            r.i32();
            true
        }
        "bool" => {
            r.u8();
            true
        }
        "TEXT" => {
            r.unicode();
            true
        }
        "enum" => {
            let t = r.id();
            let v = r.id();
            if key == "warpStyle" {
                st.style = v;
            }
            let _ = t;
            true
        }
        "ObAr" => {
            let _prefix = r.u32();
            let _nm = r.unicode();
            let _cls = r.id();
            let items2 = r.u32() as usize;
            for _k2 in 0..items2 {
                let key2 = r.id();
                let ty2 = r.id();
                if ty2 != "UnFl" {
                    return false;
                }
                let _unit = r.id();
                let c = r.u32() as usize;
                let mut vs = Vec::with_capacity(c.min(4096));
                for _q in 0..c {
                    vs.push(r.f64());
                }
                if key2 == "meshPoints" && c >= 16 {
                    st.hrzn = Some(vs.iter().enumerate().filter(|(i, _)| i % 2 == 0).map(|(_, v)| *v).collect());
                    st.vrtc = Some(vs.iter().enumerate().filter(|(i, _)| i % 2 == 1).map(|(_, v)| *v).collect());
                } else if key2 == "Hrzn" && c >= 16 {
                    st.hrzn = Some(vs);
                } else if key2 == "Vrtc" && c >= 16 {
                    st.vrtc = Some(vs);
                }
            }
            true
        }
        "VlLs" | "list" => {
            let c = r.u32() as usize;
            for _k in 0..c {
                let t2 = r.id();
                match t2.as_str() {
                    "doub" => {
                        r.f64();
                    }
                    "Objc" | "GlbC" => {
                        walk_desc(r, depth + 1, false, st);
                    }
                    "TEXT" => {
                        r.unicode();
                    }
                    "long" => {
                        r.i32();
                    }
                    "bool" => {
                        r.u8();
                    }
                    _ => return false,
                }
            }
            true
        }
        "tdta" | "alis" | "Pth " => {
            let bl = r.u32() as usize;
            r.skip(bl);
            true
        }
        "Clss" => {
            r.unicode();
            r.id();
            true
        }
        _ => false,
    }
}

fn walk_desc(r: &mut Rd, depth: usize, in_bounds: bool, st: &mut WarpWalk) {
    if depth > 8 {
        return;
    }
    r.unicode();
    let _cls = r.id();
    let items = r.u32() as usize;
    for _ in 0..items {
        let key = r.id();
        let ty = r.id();
        if !consume_value(r, &key, &ty, depth, st, in_bounds) {
            return;
        }
    }
}

/// Parses the mesh out of SoLd data; None when the block carries no custom
/// envelope (loudly null, never partial) — psd-warp.ts parseWarpMesh.
pub fn parse_warp_mesh(sold: &[u8]) -> Option<WarpMesh> {
    let mut r = Rd { b: sold, off: 0 };
    if r.ascii(4) != "soLD" {
        return None;
    }
    let _ver = r.u32();
    if r.u32() != 16 {
        return None;
    }
    let mut st = WarpWalk { style: String::new(), bounds: None, hrzn: None, vrtc: None };
    walk_desc(&mut r, 0, false, &mut st);
    let (h, v) = match (st.hrzn, st.vrtc) {
        (Some(h), Some(v)) if !st.style.is_empty() && h.len() == 16 && v.len() == 16 => (h, v),
        _ => return None,
    };
    let (top, left, bottom, right) = st.bounds.unwrap_or_else(|| {
        (
            v.iter().cloned().fold(f64::INFINITY, f64::min),
            h.iter().cloned().fold(f64::INFINITY, f64::min),
            v.iter().cloned().fold(f64::NEG_INFINITY, f64::max),
            h.iter().cloned().fold(f64::NEG_INFINITY, f64::max),
        )
    });
    Some(WarpMesh { style: st.style, top, left, bottom, right, hrzn: h, vrtc: v })
}

fn bez(p0: f64, p1: f64, p2: f64, p3: f64, t: f64) -> f64 {
    let mt = 1.0 - t;
    let a = mt * mt * mt;
    let b = 3.0 * mt * mt * t;
    let c = 3.0 * mt * t * t;
    let d = t * t * t;
    a * p0 + b * p1 + c * p2 + d * p3
}

/// surface(mesh, u, v) — the tensor-product bicubic Bezier over the
/// COLUMN-major planes: X(u,v) = Bu(u)·P·Bv(v) with P[i][j] = H[j*4+i].
fn surface(mesh: &WarpMesh, u: f64, v: f64) -> (f64, f64) {
    let bu0 = (1.0 - u) * (1.0 - u) * (1.0 - u);
    let bu1 = 3.0 * (1.0 - u) * (1.0 - u) * u;
    let bu2 = 3.0 * (1.0 - u) * u * u;
    let bu3 = u * u * u;
    let bv0 = (1.0 - v) * (1.0 - v) * (1.0 - v);
    let bv1 = 3.0 * (1.0 - v) * (1.0 - v) * v;
    let bv2 = 3.0 * (1.0 - v) * v * v;
    let bv3 = v * v * v;
    let bu = [bu0, bu1, bu2, bu3];
    let bv = [bv0, bv1, bv2, bv3];
    let mut x = 0.0;
    let mut y = 0.0;
    for i in 0..4 {
        for j in 0..4 {
            let wgt = bu[i] * bv[j];
            x += wgt * mesh.hrzn[j * 4 + i];
            y += wgt * mesh.vrtc[j * 4 + i];
        }
    }
    (x, y)
}

/// Bakes the custom-envelope warp: samples the layer's straight RGBA
/// (w×h) through the inverse of the mesh surface into the mesh's DOC-px
/// bbox. Returns (rgba, bw, bh, left, top) — psd-warp.ts bakeWarpMesh,
/// formula-for-formula.
pub fn bake_warp_mesh(rgba: &[u8], w: usize, h: usize, mesh: &WarpMesh) -> (Vec<u8>, usize, usize, i64, i64) {
    let min_x = mesh.hrzn.iter().cloned().fold(f64::INFINITY, f64::min);
    let max_x = mesh.hrzn.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let min_y = mesh.vrtc.iter().cloned().fold(f64::INFINITY, f64::min);
    let max_y = mesh.vrtc.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let left = min_x.floor().max(0.0) as i64;
    let top = min_y.floor().max(0.0) as i64;
    let bw = ((max_x.ceil() as i64) - left).max(1) as usize;
    let bh = ((max_y.ceil() as i64) - top).max(1) as usize;
    let mut out = vec![0u8; bw * bh * 4];
    let gn: usize = 32;
    let gn_f = gn as f64;
    let n = gn + 1;
    let mut gx = vec![0.0f64; n * n];
    let mut gy = vec![0.0f64; n * n];
    for j in 0..=gn {
        for i in 0..=gn {
            let (x, y) = surface(mesh, i as f64 / gn_f, j as f64 / gn_f);
            gx[j * n + i] = x;
            gy[j * n + i] = y;
        }
    }
    for j in 0..gn {
        for i in 0..gn {
            let (u0, v0) = (i as f64 / gn_f, j as f64 / gn_f);
            let (u1, v1) = ((i + 1) as f64 / gn_f, (j + 1) as f64 / gn_f);
            let (x00, y00) = surface(mesh, u0, v0);
            let (x10, y10) = surface(mesh, u1, v0);
            let (x01, y01) = surface(mesh, u0, v1);
            let (x11, y11) = surface(mesh, u1, v1);
            let bx0 = ((x00.min(x10).min(x01).min(x11)).floor() as i64 - left).max(0) as i64;
            let bx1 = (((x00.max(x10).max(x01).max(x11)).ceil() as i64) - left).min(bw as i64);
            let by0 = ((y00.min(y10).min(y01).min(y11)).floor() as i64 - top).max(0) as i64;
            let by1 = (((y00.max(y10).max(y01).max(y11)).ceil() as i64) - top).min(bh as i64);
            if bx1 <= bx0 || by1 <= by0 {
                continue;
            }
            for tri in 0..2 {
                let (ax, ay, bx, by, cx, cy, ua, va, ub, vb, uc, vc) = if tri == 0 {
                    (x00, y00, x10, y10, x11, y11, u0, v0, u1, v0, u1, v1)
                } else {
                    (x00, y00, x11, y11, x01, y01, u0, v0, u1, v1, u0, v1)
                };
                let den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
                if den.abs() < 1e-12 {
                    continue;
                }
                let tbx0 = ((ax.min(bx).min(cx)).floor() as i64 - left).max(bx0);
                let tbx1 = (((ax.max(bx).max(cx)).ceil() as i64) - left).min(bx1);
                let tby0 = ((ay.min(by).min(cy)).floor() as i64 - top).max(by0);
                let tby1 = (((ay.max(by).max(cy)).ceil() as i64) - top).min(by1);
                for y in tby0..tby1 {
                    for x in tbx0..tbx1 {
                        let px = x as f64 + left as f64 + 0.5;
                        let py = y as f64 + top as f64 + 0.5;
                        let a = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den;
                        let b = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den;
                        let c3 = 1.0 - a - b;
                        if a < -1e-6 || b < -1e-6 || c3 < -1e-6 {
                            continue;
                        }
                        let uu = a * ua + b * ub + c3 * uc;
                        let vv = a * va + b * vb + c3 * vc;
                        if !(0.0..=1.0).contains(&uu) || !(0.0..=1.0).contains(&vv) {
                            continue;
                        }
                        let sxp = (uu * (w as f64 - 1.0)).clamp(0.0, (w - 1) as f64);
                        let syp = (vv * (h as f64 - 1.0)).clamp(0.0, (h - 1) as f64);
                        let x0i = sxp.floor() as usize;
                        let y0i = syp.floor() as usize;
                        let x1i = (x0i + 1).min(w - 1);
                        let y1i = (y0i + 1).min(h - 1);
                        let fx = sxp - x0i as f64;
                        let fy = syp - y0i as f64;
                        let di = (y as usize * bw + x as usize) * 4;
                        for c in 0..4 {
                            let s00 = rgba[(y0i * w + x0i) * 4 + c] as f64;
                            let s10 = rgba[(y0i * w + x1i) * 4 + c] as f64;
                            let s01 = rgba[(y1i * w + x0i) * 4 + c] as f64;
                            let s11 = rgba[(y1i * w + x1i) * 4 + c] as f64;
                            out[di + c] = ties_even_u8_f64(
                                s00 * (1.0 - fx) * (1.0 - fy) + s10 * fx * (1.0 - fy) + s01 * (1.0 - fx) * fy + s11 * fx * fy,
                            );
                        }
                    }
                }
            }
        }
    }
    (out, bw, bh, left, top)
}
