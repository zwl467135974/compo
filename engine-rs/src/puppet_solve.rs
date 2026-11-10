//! src/paint/puppet-solve.ts, verbatim — the ARAP deformation solver:
//! cotangent-weight CSR matrix, pins as stiff soft constraints on
//! barycentric points, anchored components held at rest, the local step
//! (per-triangle rotation from the weighted covariance), the global step
//! (Jacobi-preconditioned CG per axis), 40 local/global rounds.

use crate::puppet_mesh::PuppetMesh;

pub const PUPPET_ITERATIONS: usize = 40;

type Pt = [f64; 2];

// ---- the CSR sparse matrix + Jacobi CG (puppet-solve.ts, verbatim) ----

pub struct Csr {
    pub rows: Vec<usize>,
    pub cols: Vec<usize>,
    pub vals: Vec<f64>,
    pub diag: Vec<f64>,
}

impl Csr {
    pub fn from_triplets(n: usize, mut t: Vec<(usize, usize, f64)>) -> Csr {
        t.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut rows = vec![0usize; n + 1];
        let mut cols = Vec::with_capacity(t.len());
        let mut vals = Vec::with_capacity(t.len());
        let mut last = (usize::MAX, usize::MAX);
        for (i, j, v) in t {
            if (i, j) == last {
                if let Some(last_v) = vals.last_mut() {
                    *last_v += v;
                }
                continue;
            }
            last = (i, j);
            cols.push(j);
            vals.push(v);
            rows[i + 1] = cols.len();
        }
        for i in 0..n {
            rows[i + 1] = rows[i + 1].max(rows[i]);
        }
        let mut diag = vec![1.0f64; n];
        for (i, d) in diag.iter_mut().enumerate() {
            for k in rows[i]..rows[i + 1] {
                if cols[k] == i && vals[k] > 0.0 {
                    *d = vals[k];
                }
            }
        }
        Csr { rows, cols, vals, diag }
    }

    fn mul(&self, x: &[f64], out: &mut [f64]) {
        for (i, o) in out.iter_mut().enumerate() {
            let mut s = 0.0;
            for k in self.rows[i]..self.rows[i + 1] {
                s += self.vals[k] * x[self.cols[k]];
            }
            *o = s;
        }
    }

    pub fn solve(&self, b: &[f64], x: &mut [f64]) {
        let n = b.len();
        let mut r = vec![0.0f64; n];
        self.mul(x, &mut r);
        for i in 0..n {
            r[i] = b[i] - r[i];
        }
        let mut bn: f64 = 0.0;
        for &v in b.iter() {
            bn += v * v;
        }
        let bn = bn.sqrt().max(1e-30);
        let mut z: Vec<f64> = r.iter().zip(&self.diag).map(|(ri, d)| ri / d).collect();
        let mut p = z.clone();
        let mut rz: f64 = r.iter().zip(&z).map(|(a, b)| a * b).sum();
        let mut ap = vec![0.0f64; n];
        let iters = (4 * n).clamp(50, 2000);
        for _ in 0..iters {
            let rr: f64 = r.iter().map(|v| v * v).sum();
            if rr.sqrt() <= 1e-12 * bn {
                break;
            }
            self.mul(&p, &mut ap);
            let pap: f64 = p.iter().zip(&ap).map(|(a, b)| a * b).sum();
            if pap.abs() < 1e-300 {
                break;
            }
            let alpha = rz / pap;
            for i in 0..n {
                x[i] += alpha * p[i];
                r[i] -= alpha * ap[i];
            }
            for i in 0..n {
                z[i] = r[i] / self.diag[i];
            }
            let rz2: f64 = r.iter().zip(&z).map(|(a, b)| a * b).sum();
            let beta = rz2 / rz;
            rz = rz2;
            for i in 0..n {
                p[i] = z[i] + beta * p[i];
            }
        }
    }
}

// ---- the pin binding + solver ----

struct Bound {
    verts: [usize; 3],
    bary: [f64; 3],
}

fn dist2(a: Pt, b: Pt) -> f64 {
    (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)
}

fn cot(a: Pt, b: Pt, c: Pt) -> f64 {
    let u = [b[0] - a[0], b[1] - a[1]];
    let v = [c[0] - a[0], c[1] - a[1]];
    let cross = (u[0] * v[1] - u[1] * v[0]).abs();
    if cross < 1e-12 { 0.0 } else { (u[0] * v[0] + u[1] * v[1]) / cross }
}

fn locate(mesh: &PuppetMesh, p: Pt) -> Bound {
    for t in &mesh.tris {
        let [a, b, c] = t.map(|i| mesh.verts[i]);
        let det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        if det.abs() < 1e-12 {
            continue;
        }
        let l1 = ((p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1])) / det;
        let l2 = ((b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1])) / det;
        let l0 = 1.0 - l1 - l2;
        if l0 >= -1e-9 && l1 >= -1e-9 && l2 >= -1e-9 {
            return Bound { verts: *t, bary: [l0, l1, l2] };
        }
    }
    let mut best = 0usize;
    let mut best_d = f64::MAX;
    for (i, &v) in mesh.verts.iter().enumerate() {
        let d = dist2(v, p);
        if d < best_d {
            best_d = d;
            best = i;
        }
    }
    Bound { verts: [best, best, best], bary: [1.0, 0.0, 0.0] }
}

pub struct PuppetSolver {
    pub mesh: PuppetMesh,
    w: Vec<[f64; 3]>,
    bound: Vec<Bound>,
    anchored: Vec<bool>,
    matrix: Csr,
    pin_weight: f64,
}

impl PuppetSolver {
    pub fn new(mesh: PuppetMesh, pin_src: &[Pt]) -> Self {
        let nv = mesh.verts.len();
        let w: Vec<[f64; 3]> = mesh
            .tris
            .iter()
            .map(|t| {
                let [a, b, c] = t.map(|i| mesh.verts[i]);
                [0.5 * cot(a, b, c), 0.5 * cot(b, c, a), 0.5 * cot(c, a, b)]
            })
            .collect();
        let bound: Vec<Bound> = if nv == 0 {
            Vec::new()
        } else {
            pin_src.iter().map(|p| locate(&mesh, *p)).collect()
        };
        let mut parent: Vec<usize> = (0..nv).collect();
        fn find(p: &mut [usize], mut i: usize) -> usize {
            while p[i] != i {
                p[i] = p[p[i]];
                i = p[i];
            }
            i
        }
        for t in &mesh.tris {
            for k in 1..3 {
                let (a, b) = (find(&mut parent, t[0]), find(&mut parent, t[k]));
                if a != b {
                    parent[a] = b;
                }
            }
        }
        let mut pinned_root = vec![false; nv];
        for b in &bound {
            for &v in &b.verts {
                let r = find(&mut parent, v);
                pinned_root[r] = true;
            }
        }
        let anchored: Vec<bool> = (0..nv).map(|v| !pinned_root[find(&mut parent, v)]).collect();
        let mut trip: Vec<(usize, usize, f64)> = Vec::with_capacity(mesh.tris.len() * 12 + nv);
        let mut diag_sum = 0.0;
        for (t, wt) in mesh.tris.iter().zip(&w) {
            for k in 0..3 {
                let (i, j) = (t[(k + 1) % 3], t[(k + 2) % 3]);
                let wk = wt[k];
                trip.push((i, i, wk));
                trip.push((j, j, wk));
                trip.push((i, j, -wk));
                trip.push((j, i, -wk));
                diag_sum += 2.0 * wk;
            }
        }
        let pin_weight = 1e4 * (diag_sum / nv.max(1) as f64).max(1.0);
        for b in &bound {
            for a in 0..3 {
                for c in 0..3 {
                    trip.push((b.verts[a], b.verts[c], pin_weight * b.bary[a] * b.bary[c]));
                }
            }
        }
        for (v, &an) in anchored.iter().enumerate() {
            if an {
                trip.push((v, v, pin_weight));
            }
        }
        let matrix = Csr::from_triplets(nv, trip);
        PuppetSolver { mesh, w, bound, anchored, matrix, pin_weight }
    }

    fn local(&self, v: &[Pt], mode: &str) -> Vec<[f64; 4]> {
        let x = &self.mesh.verts;
        self.mesh
            .tris
            .iter()
            .zip(&self.w)
            .map(|(t, wt)| {
                let mut s = [0.0f64; 4];
                let mut norm = 0.0;
                for k in 0..3 {
                    let (i, j) = (t[(k + 1) % 3], t[(k + 2) % 3]);
                    let d = [v[i][0] - v[j][0], v[i][1] - v[j][1]];
                    let e = [x[i][0] - x[j][0], x[i][1] - x[j][1]];
                    s[0] += wt[k] * d[0] * e[0];
                    s[1] += wt[k] * d[0] * e[1];
                    s[2] += wt[k] * d[1] * e[0];
                    s[3] += wt[k] * d[1] * e[1];
                    norm += wt[k] * (e[0] * e[0] + e[1] * e[1]);
                }
                let c = s[0] + s[3];
                let sn = s[2] - s[1];
                let th = sn.atan2(c);
                let hyp = c.hypot(sn);
                let scale = match mode {
                    "rigid" => 1.0,
                    "normal" => (hyp / norm.max(1e-12)).sqrt(),
                    _ => hyp / norm.max(1e-12),
                };
                let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
                let (sth, cth) = th.sin_cos();
                [scale * cth, -scale * sth, scale * sth, scale * cth]
            })
            .collect()
    }

    fn global(&self, rots: &[[f64; 4]], pin_dst: &[Pt], v: &mut [Pt]) {
        let nv = v.len();
        let x = &self.mesh.verts;
        let mut bx = vec![0.0f64; nv];
        let mut by = vec![0.0f64; nv];
        for ((t, wt), r) in self.mesh.tris.iter().zip(&self.w).zip(rots) {
            for k in 0..3 {
                let (i, j) = (t[(k + 1) % 3], t[(k + 2) % 3]);
                let e = [x[i][0] - x[j][0], x[i][1] - x[j][1]];
                let re = [r[0] * e[0] + r[1] * e[1], r[2] * e[0] + r[3] * e[1]];
                bx[i] += wt[k] * re[0];
                by[i] += wt[k] * re[1];
                bx[j] -= wt[k] * re[0];
                by[j] -= wt[k] * re[1];
            }
        }
        for (bi, b) in self.bound.iter().enumerate() {
            for k in 0..3 {
                bx[b.verts[k]] += self.pin_weight * b.bary[k] * pin_dst[bi][0];
                by[b.verts[k]] += self.pin_weight * b.bary[k] * pin_dst[bi][1];
            }
        }
        for (i, &an) in self.anchored.iter().enumerate() {
            if an {
                bx[i] += self.pin_weight * x[i][0];
                by[i] += self.pin_weight * x[i][1];
            }
        }
        let mut sx: Vec<f64> = v.iter().map(|p| p[0]).collect();
        let mut sy: Vec<f64> = v.iter().map(|p| p[1]).collect();
        self.matrix.solve(&bx, &mut sx);
        self.matrix.solve(&by, &mut sy);
        for (i, p) in v.iter_mut().enumerate() {
            *p = [sx[i], sy[i]];
        }
    }

    pub fn solve(&self, pin_dst: &[Pt], mode: &str, iterations: usize) -> Vec<Pt> {
        let nv = self.mesh.verts.len();
        let mut v: Vec<Pt> = self.mesh.verts.clone();
        if nv == 0 {
            return v;
        }
        // Start from R = I (the harmonic deformation initialisation)
        let rots0: Vec<[f64; 4]> = self.mesh.tris.iter().map(|_| [1.0, 0.0, 0.0, 1.0]).collect();
        self.global(&rots0, pin_dst, &mut v);
        for _ in 0..iterations {
            let rots = self.local(&v, mode);
            self.global(&rots, pin_dst, &mut v);
        }
        v
    }
}


// ---- the triangle rasterization (ops.ts puppetWarp, verbatim) ----------

/// Renders the deformed mesh back into the layer raster: per-triangle
/// scan-line fill with barycentric source sampling. The output buffer
/// starts transparent — old pixels outside the deformed mesh vacate.
pub fn render_deformed(
    coverage: &[u8], src: &[u8], w: usize, h: usize,
    density: &str, expansion: f64,
    pin_src: &[Pt], pin_dst: &[Pt], mode: &str,
) -> Vec<u8> {
    let mesh = crate::puppet_mesh::build_puppet_mesh(coverage, w, h, density, expansion);
    let solver = PuppetSolver::new(
        PuppetMesh { verts: mesh.verts.clone(), tris: mesh.tris.clone(), spacing: mesh.spacing },
        pin_src,
    );
    let deformed = solver.solve(pin_dst, mode, 40);
    let nw = w;
    let nh = h;
    let mut out = vec![0u8; nw * nh * 4]; // transparent
    for t in 0..mesh.tris.len() {
        let [i0, i1, i2] = mesh.tris[t];
        let src3 = [mesh.verts[i0], mesh.verts[i1], mesh.verts[i2]];
        let dst3 = [deformed[i0], deformed[i1], deformed[i2]];
        let min_x = dst3[0][0].min(dst3[1][0]).min(dst3[2][0]).floor().max(0.0) as usize;
        let max_x = (dst3[0][0].max(dst3[1][0]).max(dst3[2][0]).ceil() as usize).min(nw.saturating_sub(1));
        let min_y = dst3[0][1].min(dst3[1][1]).min(dst3[2][1]).floor().max(0.0) as usize;
        let max_y = (dst3[0][1].max(dst3[1][1]).max(dst3[2][1]).ceil() as usize).min(nh.saturating_sub(1));
        let det = (dst3[1][0] - dst3[0][0]) * (dst3[2][1] - dst3[0][1])
            - (dst3[2][0] - dst3[0][0]) * (dst3[1][1] - dst3[0][1]);
        if det.abs() < 1e-12 { continue; }
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let pxc = x as f64 + 0.5;
                let pyc = y as f64 + 0.5;
                let l1 = ((pxc - dst3[0][0]) * (dst3[2][1] - dst3[0][1])
                    - (dst3[2][0] - dst3[0][0]) * (pyc - dst3[0][1])) / det;
                let l2 = ((dst3[1][0] - dst3[0][0]) * (pyc - dst3[0][1])
                    - (pxc - dst3[0][0]) * (dst3[1][1] - dst3[0][1])) / det;
                let l0 = 1.0 - l1 - l2;
                if l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6 { continue; }
                // the source sample REJECTS out-of-range positions (ops.ts:
                // `if (sx < 0 || ...) continue`) — a bare `as usize` saturates
                // negatives to 0 and would sample the left/top edge instead of
                // leaving the pixel transparent
                let sxf = l0 * src3[0][0] + l1 * src3[1][0] + l2 * src3[2][0];
                let syf = l0 * src3[0][1] + l1 * src3[1][1] + l2 * src3[2][1];
                if sxf < 0.0 || syf < 0.0 || sxf >= nw as f64 || syf >= nh as f64 { continue; }
                let sx = sxf as usize;
                let sy = syf as usize;
                let si = (sy * nw + sx) * 4;
                let di = (y * nw + x) * 4;
                out[di] = src[si];
                out[di + 1] = src[si + 1];
                out[di + 2] = src[si + 2];
                out[di + 3] = src[si + 3];
            }
        }
    }
    out
}
