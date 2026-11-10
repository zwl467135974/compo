//! src/paint/puppet-mesh.ts, verbatim — the Puppet Warp stage ① mesh:
//! coverage -> SDF field (Felzenszwalb–Huttenlocher EDT over a block grid),
//! the marching-squares outline with saddle resolution, Douglas–Peucker
//! simplification, densify, the Bowyer–Watson Delaunay triangulation with
//! side recovery, the inside lattice, the outside-triangle filter, and
//! reverse Cuthill–McKee vertex ordering.

use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Default, Serialize)]
pub struct PuppetMesh {
    pub verts: Vec<[f64; 2]>,
    pub tris: Vec<[usize; 3]>,
    pub spacing: f64,
}

const DENSITY_CELLS_FEWER: f64 = 12.0;
const DENSITY_CELLS_NORMAL: f64 = 20.0;
const DENSITY_CELLS_MORE: f64 = 32.0;
const ALPHA_MIN_255: f64 = 12.75; // 0.05 * 255
const FIELD_BLOCKS: f64 = 1024.0;
const MAX_OUTLINE_POINTS: usize = 20_000;
const NONE: usize = usize::MAX;

fn cells(density: &str) -> f64 {
    match density {
        "fewer" => DENSITY_CELLS_FEWER,
        "more" => DENSITY_CELLS_MORE,
        _ => DENSITY_CELLS_NORMAL,
    }
}

type Pt = [f64; 2];

fn dist2(a: Pt, b: Pt) -> f64 {
    (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)
}

fn lerp_pt(a: Pt, b: Pt, t: f64) -> Pt {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

fn orient(a: Pt, b: Pt, c: Pt) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn in_circle(a: Pt, b: Pt, c: Pt, d: Pt) -> f64 {
    let (ax, ay) = (a[0] - d[0], a[1] - d[1]);
    let (bx, by) = (b[0] - d[0], b[1] - d[1]);
    let (cx, cy) = (c[0] - d[0], c[1] - d[1]);
    (ax * ax + ay * ay) * (bx * cy - cx * by)
        - (bx * bx + by * by) * (ax * cy - cx * ay)
        + (cx * cx + cy * cy) * (ax * by - bx * ay)
}

fn seg_dist(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    dist2(p, [a[0] + dx * t, a[1] + dy * t]).sqrt()
}

fn edt1d(f: &[f64], out: &mut [f64], v: &mut [usize], z: &mut [f64]) {
    let n = f.len();
    if n == 0 {
        return;
    }
    let mut k = 0usize;
    v[0] = 0;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;
    let meet = |q: usize, p: usize| ((f[q] + q as f64 * q as f64) - (f[p] + p as f64 * p as f64)) / (2.0 * (q as f64 - p as f64));
    for q in 1..n {
        let mut s = meet(q, v[k]);
        while k > 0 && s <= z[k] {
            k -= 1;
            s = meet(q, v[k]);
        }
        k += 1;
        v[k] = q;
        z[k] = s;
        z[k + 1] = f64::INFINITY;
    }
    k = 0;
    for (q, o) in out.iter_mut().enumerate() {
        while z[k + 1] < q as f64 {
            k += 1;
        }
        let p = v[k];
        *o = (q as f64 - p as f64).powi(2) + f[p];
    }
}

fn edt(mask: &[u8], site: bool, w: usize, h: usize) -> Vec<f64> {
    let far = 1e20;
    let mut d: Vec<f64> = mask.iter().map(|&m| if (m != 0) == site { 0.0 } else { far }).collect();
    let m = w.max(h);
    let mut f = vec![0.0; m];
    let mut out = vec![0.0; m];
    let mut v = vec![0usize; m];
    let mut z = vec![0.0; m + 1];
    for x in 0..w {
        for (y, fy) in f.iter_mut().enumerate().take(h) {
            *fy = d[y * w + x];
        }
        edt1d(&f[..h], &mut out[..h], &mut v, &mut z);
        for (y, o) in out.iter().enumerate().take(h) {
            d[y * w + x] = *o;
        }
    }
    for row in d.chunks_mut(w) {
        f[..w].copy_from_slice(row);
        edt1d(&f[..w], row, &mut v, &mut z);
    }
    d
}

struct Field {
    x0: f64,
    y0: f64,
    g: f64,
    bw: usize,
    bh: usize,
    sd: Vec<f64>,
    expansion: f64,
}

impl Field {
    fn new(coverage: &[u8], w: usize, h: usize, expansion: f64) -> Field {
        let long = w.max(h) as f64;
        let grow = expansion.max(0.0).ceil();
        let g = ((long + 2.0 * grow + 8.0) / FIELD_BLOCKS).ceil().max(1.0) as i64;
        let pad = grow as i64 + 2 * g;
        let x0 = -pad;
        let y0 = -pad;
        let aw = w as i64 + 2 * pad;
        let ah = h as i64 + 2 * pad;
        let bw = ((aw + g - 1) / g).max(1) as usize;
        let bh = ((ah + g - 1) / g).max(1) as usize;
        let gi = g as usize;
        let mut cov = vec![0u8; bw * bh];
        for by in 0..bh {
            for bx in 0..bw {
                let mut hit = false;
                // block coords are AREA coords: the area starts at (-pad, -pad).
                // The block rect can lie entirely OUTSIDE the document — clamp
                // both bounds to 0..w / 0..h so the range comes out EMPTY, like
                // the TS Math.min. A bare `as usize` on the negative bound
                // wraps around and the extra .min(w) then scans the whole row /
                // column, marking the pad ring covered — the phantom outline +
                // ~52 vertices the parity gate caught
                let px0 = (x0 + bx as i64 * g).clamp(0, w as i64) as usize;
                let px1 = (x0 + (bx as i64 + 1) * g).clamp(0, w as i64) as usize;
                let py0 = (y0 + by as i64 * g).clamp(0, h as i64) as usize;
                let py1 = (y0 + (by as i64 + 1) * g).clamp(0, h as i64) as usize;
                'outer: for y in py0..py1 {
                    for x in px0..px1 {
                        if coverage[y * w + x] as f64 > ALPHA_MIN_255 {
                            hit = true;
                            break 'outer;
                        }
                    }
                }
                cov[by * bw + bx] = hit as u8;
            }
        }
        let outside = edt(&cov, true, bw, bh);
        let inside = edt(&cov, false, bw, bh);
        let gf = g as f64;
        let sd: Vec<f64> = cov
            .iter()
            .enumerate()
            .map(|(i, &c)| {
                if c != 0 {
                    -((inside[i].sqrt() - 0.5) * gf)
                } else {
                    (outside[i].sqrt() - 0.5) * gf
                }
            })
            .collect();
        Field { x0: x0 as f64, y0: y0 as f64, g: gf, bw, bh, sd, expansion: expansion.clamp(-200.0, 200.0) }
    }

    fn at(&self, bx: usize, by: usize) -> f64 {
        self.sd.get(by * self.bw + bx).map_or(f64::MAX, |&d| d - self.expansion)
    }

    fn value(&self, p: Pt) -> f64 {
        let fx = ((p[0] - self.x0) / self.g - 0.5).clamp(0.0, (self.bw - 1) as f64);
        let fy = ((p[1] - self.y0) / self.g - 0.5).clamp(0.0, (self.bh - 1) as f64);
        let (ix, iy) = (fx.floor() as usize, fy.floor() as usize);
        let (ix1, iy1) = ((ix + 1).min(self.bw - 1), (iy + 1).min(self.bh - 1));
        let (tx, ty) = (fx - ix as f64, fy - iy as f64);
        let top = self.at(ix, iy) * (1.0 - tx) + self.at(ix1, iy) * tx;
        let bottom = self.at(ix, iy1) * (1.0 - tx) + self.at(ix1, iy1) * tx;
        top * (1.0 - ty) + bottom * ty
    }

    fn outline(&self) -> Vec<Vec<Pt>> {
        let (bw, bh) = (self.bw, self.bh);
        if bw < 2 || bh < 2 {
            return Vec::new();
        }
        let inside = |x: usize, y: usize| self.at(x, y) < 0.0;
        let id = |x: usize, y: usize, down: bool| 2 * (y * bw + x) + down as usize;
        let point = |eid: usize| -> Pt {
            let b = eid / 2;
            let x = b % bw;
            let y = b / bw;
            let even = eid % 2 == 0;
            let (x2, y2) = if even { (x + 1, y) } else { (x, y + 1) };
            let (fa, fb) = (self.at(x, y), self.at(x2, y2));
            let t = if (fa - fb).abs() > 1e-12 { (fa / (fa - fb)).clamp(0.0, 1.0) } else { 0.5 };
            let (dx, dy) = ((x2 - x) as f64, (y2 - y) as f64);
            [self.x0 + (x as f64 + 0.5 + dx * t) * self.g, self.y0 + (y as f64 + 0.5 + dy * t) * self.g]
        };
        let mut links: HashMap<usize, [usize; 2]> = HashMap::new();
        let mut link = |a: usize, b: usize| {
            for (p, q) in [(a, b), (b, a)] {
                let e = links.entry(p).or_insert([NONE; 2]);
                if e[0] == NONE {
                    e[0] = q;
                } else {
                    e[1] = q;
                }
            }
        };
        for y in 0..bh - 1 {
            for x in 0..bw - 1 {
                let c = [inside(x, y), inside(x + 1, y), inside(x + 1, y + 1), inside(x, y + 1)];
                if c.iter().all(|&v| v == c[0]) {
                    continue;
                }
                let edges = [id(x, y, false), id(x + 1, y, true), id(x, y + 1, false), id(x, y, true)];
                let cross = [c[0] != c[1], c[1] != c[2], c[3] != c[2], c[0] != c[3]];
                let ks: Vec<usize> = (0..4).filter(|&k| cross[k]).collect();
                if let [a, b] = ks[..] {
                    link(edges[a], edges[b]);
                } else if ks.len() == 4 {
                    let centre = self.at(x, y) + self.at(x + 1, y) + self.at(x + 1, y + 1) + self.at(x, y + 1) < 0.0;
                    if c[0] == centre {
                        link(edges[0], edges[1]);
                        link(edges[2], edges[3]);
                    } else {
                        link(edges[3], edges[0]);
                        link(edges[1], edges[2]);
                    }
                }
            }
        }
        let mut keys: Vec<usize> = links.keys().copied().collect();
        keys.sort_unstable();
        let mut seen = std::collections::HashSet::new();
        let mut loops: Vec<Vec<Pt>> = Vec::new();
        for &start in &keys {
            if seen.contains(&start) {
                continue;
            }
            let mut lp = Vec::new();
            let (mut prev, mut cur) = (NONE, start);
            loop {
                seen.insert(cur);
                lp.push(point(cur));
                let Some(&[a, b]) = links.get(&cur) else { break };
                let next = if a != prev { a } else { b };
                if next == NONE || seen.contains(&next) {
                    break;
                }
                prev = cur;
                cur = next;
            }
            if lp.len() >= 3 {
                loops.push(lp);
            }
        }
        loops
    }
}

fn simplify(lp: &[Pt], tol: f64) -> Vec<Pt> {
    let n = lp.len();
    if n < 4 {
        return lp.to_vec();
    }
    let mut far = n / 2;
    let mut far_d = -1.0;
    for i in 1..n {
        let d = dist2(lp[0], lp[i]);
        if d > far_d {
            far_d = d;
            far = i;
        }
    }
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[far] = true;
    let mut stack = vec![(0, far), (far, n)];
    while let Some((a, b)) = stack.pop() {
        let (pa, pb) = (lp[a], lp[b % n]);
        let mut best = (0.0, 0usize);
        for (i, &p) in lp.iter().enumerate().take(b).skip(a + 1) {
            let d = seg_dist(p, pa, pb);
            if d > best.0 {
                best = (d, i);
            }
        }
        if best.0 > tol {
            keep[best.1] = true;
            stack.push((a, best.1));
            stack.push((best.1, b));
        }
    }
    let out: Vec<Pt> = lp.iter().enumerate().filter(|(i, _)| keep[*i]).map(|(_, &p)| p).collect();
    if out.len() >= 3 {
        return out;
    }
    let step = (n / 4).max(1);
    lp.iter().step_by(step).copied().collect()
}

fn densify(lp: &[Pt], step: f64) -> Vec<Pt> {
    let mut out = Vec::with_capacity(lp.len());
    for (k, &a) in lp.iter().enumerate() {
        let b = lp[(k + 1) % lp.len()];
        let parts = ((dist2(a, b).sqrt() / step).ceil() as usize).clamp(1, 10_000);
        for i in 0..parts {
            out.push(lerp_pt(a, b, i as f64 / parts as f64));
        }
    }
    out
}

#[derive(Clone, Copy)]
struct DTri {
    v: [usize; 3],
    n: [usize; 3],
    alive: bool,
}

struct Delaunay {
    pts: Vec<Pt>,
    tris: Vec<DTri>,
    stamp: Vec<u32>,
    pass: u32,
    last: usize,
}

impl Delaunay {
    fn new(lo: Pt, hi: Pt) -> Delaunay {
        let (cx, cy) = (0.5 * (lo[0] + hi[0]), 0.5 * (lo[1] + hi[1]));
        let d = (hi[0] - lo[0]).max(hi[1] - lo[1]).max(1.0) * 4.0;
        let mut pts = vec![[cx - 2.0 * d, cy - d], [cx + 2.0 * d, cy - d], [cx, cy + 2.0 * d]];
        if orient(pts[0], pts[1], pts[2]) < 0.0 {
            pts.swap(1, 2);
        }
        Delaunay { pts, tris: vec![DTri { v: [0, 1, 2], n: [NONE; 3], alive: true }], stamp: vec![0], pass: 0, last: 0 }
    }

    fn locate(&self, p: Pt) -> Option<usize> {
        let mut t = if self.tris.get(self.last).is_some_and(|t| t.alive) { self.last } else { self.tris.iter().position(|t| t.alive)? };
        for _ in 0..self.tris.len() + 3 {
            let tri = self.tris.get(t)?;
            let mut step: Option<usize> = None;
            for k in 0..3 {
                if orient(self.pts[tri.v[(k + 1) % 3]], self.pts[tri.v[(k + 2) % 3]], p) < 0.0 {
                    step = Some(k);
                    break;
                }
            }
            match step {
                None => return Some(t),
                Some(k) if tri.n[k] != NONE => t = tri.n[k],
                Some(_) => return None,
            }
        }
        self.tris.iter().position(|tri| tri.alive && (0..3).all(|k| orient(self.pts[tri.v[(k + 1) % 3]], self.pts[tri.v[(k + 2) % 3]], p) >= 0.0))
    }

    fn insert(&mut self, p: Pt) -> Option<usize> {
        let t0 = self.locate(p)?;
        if let Some(&v) = self.tris[t0].v.iter().find(|&&v| dist2(self.pts[v], p) < 1e-12) {
            return Some(v);
        }
        self.pass = self.pass.wrapping_add(1);
        let pass = self.pass;
        let mut bad = vec![t0];
        self.stamp[t0] = pass;
        let mut i = 0;
        while let Some(&t) = bad.get(i) {
            i += 1;
            for k in 0..3 {
                let nb = self.tris[t].n[k];
                if nb == NONE || self.stamp[nb] == pass {
                    continue;
                }
                let [a, b, c] = self.tris[nb].v.map(|v| self.pts[v]);
                if in_circle(a, b, c, p) > 0.0 {
                    self.stamp[nb] = pass;
                    bad.push(nb);
                }
            }
        }
        let mut rim: Vec<(usize, usize, usize)> = Vec::new();
        for &t in &bad {
            let tri = self.tris[t];
            for k in 0..3 {
                let nb = tri.n[k];
                if nb == NONE || self.stamp[nb] != pass {
                    rim.push((tri.v[(k + 1) % 3], tri.v[(k + 2) % 3], nb));
                }
            }
            self.tris[t].alive = false;
        }
        let pi = self.pts.len();
        self.pts.push(p);
        let base = self.tris.len();
        for (ri, &(a, b, o)) in rim.iter().enumerate() {
            self.tris.push(DTri { v: [a, b, pi], n: [NONE, NONE, o], alive: true });
            self.stamp.push(0);
            if let Some(ot) = self.tris.get_mut(o) {
                for k in 0..3 {
                    let (x, y) = (ot.v[(k + 1) % 3], ot.v[(k + 2) % 3]);
                    if (x == b && y == a) || (x == a && y == b) {
                        ot.n[k] = base + ri;
                    }
                }
            }
        }
        for (ri, &(a, b, _)) in rim.iter().enumerate() {
            let across_b = rim.iter().position(|r| r.0 == b).map_or(NONE, |j| base + j);
            let across_a = rim.iter().position(|r| r.1 == a).map_or(NONE, |j| base + j);
            self.tris[base + ri].n[0] = across_b;
            self.tris[base + ri].n[1] = across_a;
        }
        self.last = base;
        Some(pi)
    }

    fn edges(&self) -> std::collections::HashSet<(usize, usize)> {
        let mut e = std::collections::HashSet::new();
        for t in self.tris.iter().filter(|t| t.alive) {
            for k in 0..3 {
                let (a, b) = (t.v[k], t.v[(k + 1) % 3]);
                e.insert((a.min(b), a.max(b)));
            }
        }
        e
    }
}

struct Inside<'a> {
    pts: &'a [Pt],
    segs: &'a [(usize, usize)],
    y0: f64,
    row: f64,
    rows: Vec<Vec<usize>>,
}

impl<'a> Inside<'a> {
    fn new(pts: &'a [Pt], segs: &'a [(usize, usize)], row: f64) -> Self {
        let mut y_lo = f64::MAX;
        let mut y_hi = f64::MIN;
        for &(a, b) in segs {
            y_lo = y_lo.min(pts[a][1]).min(pts[b][1]);
            y_hi = y_hi.max(pts[a][1]).max(pts[b][1]);
        }
        let n = if y_hi >= y_lo { (((y_hi - y_lo) / row).floor().clamp(0.0, 1e5)) as usize + 1 } else { 0 };
        let mut rows = vec![Vec::new(); n];
        for (i, &(a, b)) in segs.iter().enumerate() {
            let (lo, hi) = (pts[a][1].min(pts[b][1]), pts[a][1].max(pts[b][1]));
            let r0 = ((lo - y_lo) / row).floor().max(0.0) as usize;
            let r1 = (((hi - y_lo) / row).floor() as usize).min(n.saturating_sub(1));
            for r in rows.iter_mut().take(r1 + 1).skip(r0) {
                r.push(i);
            }
        }
        Inside { pts, segs, y0: y_lo, row, rows }
    }

    fn contains(&self, p: Pt) -> bool {
        if p[1] < self.y0 {
            return false;
        }
        let Some(row) = self.rows.get(((p[1] - self.y0) / self.row).floor() as usize) else { return false };
        let mut odd = false;
        for &i in row {
            let a = self.pts[self.segs[i].0];
            let b = self.pts[self.segs[i].1];
            if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]) {
                odd = !odd;
            }
        }
        odd
    }
}

fn band_order(pos: &[Pt], tris: &[[usize; 3]]) -> Vec<usize> {
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); pos.len()];
    for t in tris {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            adj[a].push(b);
            adj[b].push(a);
        }
    }
    for a in &mut adj {
        a.sort_unstable();
        a.dedup();
    }
    let mut starts: Vec<usize> = (0..pos.len()).filter(|&i| !adj[i].is_empty()).collect();
    starts.sort_by(|&a, &b| pos[a][1].total_cmp(&pos[b][1]).then(pos[a][0].total_cmp(&pos[b][0])));
    let mut seen = vec![false; pos.len()];
    let mut order = Vec::with_capacity(starts.len());
    for s in starts {
        if seen[s] {
            continue;
        }
        seen[s] = true;
        let first = order.len();
        order.push(s);
        let mut i = first;
        while let Some(&v) = order.get(i) {
            i += 1;
            let mut next: Vec<usize> = adj[v].iter().copied().filter(|&w| !seen[w]).collect();
            next.sort_by_key(|&w| adj[w].len());
            for w in next {
                seen[w] = true;
                order.push(w);
            }
        }
    }
    order.reverse();
    order
}

/// Builds the mesh over the covered part of `coverage` (alpha > ~5% per px,
/// pre-thresholded by the caller).
pub fn build_puppet_mesh(coverage: &[u8], w: usize, h: usize, density: &str, expansion: f64) -> PuppetMesh {
    let empty = PuppetMesh::default();
    if w < 1 || h < 1 || coverage.len() != w * h {
        return empty;
    }
    let e = if expansion.is_finite() { expansion.clamp(-200.0, 200.0) } else { 0.0 };
    let long = w.max(h) as f64 + 2.0 * e.max(0.0);
    let spacing = (long / cells(density)).max(2.0);
    let field = Field::new(coverage, w, h, e);
    let loops = field.outline();
    if loops.is_empty() {
        return empty;
    }
    let mut tol = (0.5 * field.g).max(0.5);
    let mut rings: Vec<Vec<Pt>>;
    loop {
        rings = loops.iter().map(|l| densify(&simplify(l, tol), spacing)).collect();
        let count = rings.iter().map(Vec::len).sum::<usize>();
        if count <= MAX_OUTLINE_POINTS || tol > spacing {
            break;
        }
        tol *= 2.0;
    }
    let lo = [field.x0, field.y0];
    let hi = [field.x0 + field.bw as f64 * field.g, field.y0 + field.bh as f64 * field.g];
    let mut dl = Delaunay::new(lo, hi);
    let mut segs: Vec<(usize, usize)> = Vec::new();
    for ring in &rings {
        let mut idx: Vec<usize> = Vec::new();
        for &p in ring {
            if let Some(v) = dl.insert(p) {
                idx.push(v);
            }
        }
        for k in 0..idx.len() {
            let a = idx[k];
            let b = idx[(k + 1) % idx.len()];
            if a != b {
                segs.push((a, b));
            }
        }
    }
    let rise = spacing * 3.0_f64.sqrt() / 2.0;
    let rows = ((hi[1] - lo[1]) / rise).ceil() as usize;
    let cols = ((hi[0] - lo[0]) / spacing).ceil() as usize;
    for j in 0..=rows {
        for i in 0..=cols {
            let p = [lo[0] + (i as f64 + 0.5 * (j % 2) as f64) * spacing, lo[1] + j as f64 * rise];
            if field.value(p) < -0.5 * spacing {
                dl.insert(p);
            }
        }
    }
    let mut budget = segs.len() * 2;
    for _ in 0..8 {
        let edges = dl.edges();
        let mut next = Vec::with_capacity(segs.len());
        let mut split = false;
        for &(a, b) in &segs {
            if budget == 0 || edges.contains(&(a.min(b), a.max(b))) {
                next.push((a, b));
                continue;
            }
            match dl.insert(lerp_pt(dl.pts[a], dl.pts[b], 0.5)) {
                Some(c) if c != a && c != b => {
                    next.push((a, c));
                    next.push((c, b));
                    budget -= 1;
                    split = true;
                }
                _ => next.push((a, b)),
            }
        }
        segs = next;
        if !split {
            break;
        }
    }
    let inside = Inside::new(&dl.pts, &segs, spacing);
    let mut tris: Vec<[usize; 3]> = Vec::new();
    for t in dl.tris.iter().filter(|t| t.alive && t.v.iter().all(|&v| v >= 3)) {
        let [a, b, c] = t.v.map(|v| dl.pts[v]);
        if orient(a, b, c) > 1e-9 && inside.contains([(a[0] + b[0] + c[0]) / 3.0, (a[1] + b[1] + c[1]) / 3.0]) {
            tris.push(t.v);
        }
    }
    if tris.is_empty() {
        return empty;
    }
    let order = band_order(&dl.pts, &tris);
    let mut remap = vec![NONE; dl.pts.len()];
    for (neu, &old) in order.iter().enumerate() {
        remap[old] = neu;
    }
    PuppetMesh {
        verts: order.iter().map(|&i| dl.pts[i]).collect(),
        tris: tris.iter().map(|t| t.map(|i| remap[i])).collect(),
        spacing,
    }
}
