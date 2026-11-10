/**
 * Puppet Warp stage ② — the ARAP deformation solver, ported
 * formula-for-formula from photocraft's algo/puppet.rs (Liu et al. 2008,
 * the triangle form of Sorkine & Alexa 2007): per-triangle rotations from
 * the 2×2 covariance (local step), a sparse SPD solve per axis (global
 * step, Jacobi-preconditioned CG warm-started), pins as stiff soft
 * constraints, anchored components held at rest. Rigid/Normal/Distort
 * modes change the local step's scale.
 */
import type { PuppetMesh } from './puppet-mesh.js';

export type PuppetMode = 'rigid' | 'normal' | 'distort';

export const PUPPET_ITERATIONS = 40;

interface Csr {
  rows: number[];
  cols: number[];
  vals: number[];
  diag: number[];
}

function csrFromTriplets(n: number, t: Array<[number, number, number]>): Csr {
  t.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const rows = new Array<number>(n + 1).fill(0);
  const cols: number[] = [];
  const vals: number[] = [];
  let last = [-1, -1];
  for (const [i, j, v] of t) {
    if (i === last[0] && j === last[1]) {
      vals[vals.length - 1] += v;
      continue;
    }
    last = [i, j];
    cols.push(j);
    vals.push(v);
    rows[i + 1] = cols.length;
  }
  for (let i = 0; i < n; i++) rows[i + 1] = Math.max(rows[i + 1], rows[i]);
  const diag = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i++) {
    for (let k = rows[i]; k < rows[i + 1]; k++) {
      if (cols[k] === i && vals[k] > 0) diag[i] = vals[k];
    }
  }
  return { rows, cols, vals, diag };
}

function csrMul(m: Csr, x: number[], out: number[]): void {
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let k = m.rows[i]; k < m.rows[i + 1]; k++) s += m.vals[k] * x[m.cols[k]];
    out[i] = s;
  }
}

/** Jacobi-preconditioned conjugate gradients, warm-started from x. */
function csrSolve(m: Csr, b: number[], x: number[]): void {
  const n = b.length;
  const r = new Array<number>(n).fill(0);
  csrMul(m, x, r);
  for (let i = 0; i < n; i++) r[i] = b[i] - r[i];
  let bn = 0;
  for (const v of b) bn += v * v;
  bn = Math.max(Math.sqrt(bn), 1e-30);
  const z: number[] = r.map((ri, i) => ri / m.diag[i]);
  const p = z.slice();
  let rz = r.reduce((a, ri, i) => a + ri * z[i], 0);
  const ap = new Array<number>(n).fill(0);
  const iters = Math.min(2000, Math.max(50, 4 * n));
  for (let it = 0; it < iters; it++) {
    let rr = 0;
    for (const v of r) rr += v * v;
    if (Math.sqrt(rr) <= 1e-12 * bn) break;
    csrMul(m, p, ap);
    let pap = 0;
    for (let i = 0; i < n; i++) pap += p[i] * ap[i];
    if (Math.abs(pap) < 1e-300) break;
    const alpha = rz / pap;
    for (let i = 0; i < n; i++) {
      x[i] += alpha * p[i];
      r[i] -= alpha * ap[i];
    }
    for (let i = 0; i < n; i++) z[i] = r[i] / m.diag[i];
    const rz2 = r.reduce((a, ri, i) => a + ri * z[i], 0);
    const beta = rz2 / rz;
    rz = rz2;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
}

interface Bound {
  verts: [number, number, number];
  bary: [number, number, number];
}

const dist2 = (a: [number, number], b: [number, number]): number =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

function cot(a: [number, number], b: [number, number], c: [number, number]): number {
  const u = [b[0] - a[0], b[1] - a[1]];
  const v = [c[0] - a[0], c[1] - a[1]];
  const cross = Math.abs(u[0] * v[1] - u[1] * v[0]);
  return cross < 1e-12 ? 0 : (u[0] * v[0] + u[1] * v[1]) / cross;
}

function locate(mesh: PuppetMesh, p: [number, number]): Bound {
  for (const t of mesh.tris) {
    const [a, b, c] = t.map((i) => mesh.verts[i]);
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(det) < 1e-12) continue;
    const l1 = ((p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1])) / det;
    const l2 = ((b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1])) / det;
    const l0 = 1 - l1 - l2;
    if (l0 >= -1e-9 && l1 >= -1e-9 && l2 >= -1e-9) {
      return { verts: t, bary: [l0, l1, l2] };
    }
  }
  let best = 0, bestD = Infinity;
  for (let i = 0; i < mesh.verts.length; i++) {
    const d = dist2(mesh.verts[i], p);
    if (d < bestD) { bestD = d; best = i; }
  }
  return { verts: [best, best, best], bary: [1, 0, 0] };
}

export interface PuppetSolverDeps {
  mesh: PuppetMesh;
}

export class PuppetSolver {
  readonly mesh: PuppetMesh;
  private readonly w: Array<[number, number, number]>;
  private readonly bound: Bound[];
  private readonly anchored: boolean[];
  private readonly matrix: Csr;
  private readonly pinWeight: number;

  constructor(mesh: PuppetMesh, pinSrc: Array<[number, number]>) {
    this.mesh = mesh;
    const nv = mesh.verts.length;
    this.w = mesh.tris.map((t) => {
      const [a, b, c] = t.map((i) => mesh.verts[i]);
      return [0.5 * cot(a, b, c), 0.5 * cot(b, c, a), 0.5 * cot(c, a, b)] as [number, number, number];
    });
    const bound: Bound[] = nv === 0 ? [] : pinSrc.map((p) => locate(mesh, p));
    // connected components (union-find over triangle edges)
    const parent: number[] = Array.from({ length: nv }, (_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
      return i;
    };
    for (const t of mesh.tris) {
      for (let k = 1; k < 3; k++) {
        const a = find(t[0]), b = find(t[k]);
        if (a !== b) parent[a] = b;
      }
    }
    const pinnedRoot = new Array<boolean>(nv).fill(false);
    for (const b of bound) {
      for (const v of b.verts) pinnedRoot[find(v)] = true;
    }
    this.anchored = Array.from({ length: nv }, (_, v) => !pinnedRoot[find(v)]);
    this.bound = bound;
    // the sparse SPD matrix
    const trip: Array<[number, number, number]> = [];
    let diagSum = 0;
    for (let t = 0; t < mesh.tris.length; t++) {
      const tri = mesh.tris[t];
      const wt = this.w[t];
      for (let k = 0; k < 3; k++) {
        const i = tri[(k + 1) % 3], j = tri[(k + 2) % 3];
        const wk = wt[k];
        trip.push([i, i, wk], [j, j, wk], [i, j, -wk], [j, i, -wk]);
        diagSum += 2 * wk;
      }
    }
    this.pinWeight = 1e4 * Math.max(diagSum / Math.max(nv, 1), 1);
    for (const b of bound) {
      for (let a = 0; a < 3; a++) {
        for (let c = 0; c < 3; c++) {
          trip.push([b.verts[a], b.verts[c], this.pinWeight * b.bary[a] * b.bary[c]]);
        }
      }
    }
    for (let v = 0; v < this.anchored.length; v++) {
      if (this.anchored[v]) trip.push([v, v, this.pinWeight]);
    }
    this.matrix = csrFromTriplets(nv, trip);
  }

  /** The ARAP energy of v for the given per-triangle rotation matrices. */
  private energyWith(v: Array<[number, number]>, rots: number[][], pinDst: Array<[number, number]>): number {
    const x = this.mesh.verts;
    let e = 0;
    for (let t = 0; t < this.mesh.tris.length; t++) {
      const tri = this.mesh.tris[t];
      const wt = this.w[t];
      const r = rots[t];
      for (let k = 0; k < 3; k++) {
        const i = tri[(k + 1) % 3], j = tri[(k + 2) % 3];
        const d = [v[i][0] - v[j][0], v[i][1] - v[j][1]];
        const ex = [x[i][0] - x[j][0], x[i][1] - x[j][1]];
        const re = [r[0] * ex[0] + r[1] * ex[1], r[2] * ex[0] + r[3] * ex[1]];
        e += wt[k] * ((d[0] - re[0]) ** 2 + (d[1] - re[1]) ** 2);
      }
    }
    for (let k = 0; k < this.bound.length; k++) {
      const b = this.bound[k], d = pinDst[k];
      let px = 0, py = 0;
      for (let j = 0; j < 3; j++) { px += b.bary[j] * v[b.verts[j]][0]; py += b.bary[j] * v[b.verts[j]][1]; }
      e += this.pinWeight * dist2([px, py], d);
    }
    return e;
  }

  /** The local step: per-triangle rotation from the weighted covariance. */
  private local(v: Array<[number, number]>, mode: PuppetMode): number[][] {
    const x = this.mesh.verts;
    return this.mesh.tris.map((tri, t) => {
      const wt = this.w[t];
      const s = [0, 0, 0, 0];
      let norm = 0;
      for (let k = 0; k < 3; k++) {
        const i = tri[(k + 1) % 3], j = tri[(k + 2) % 3];
        const d = [v[i][0] - v[j][0], v[i][1] - v[j][1]];
        const e = [x[i][0] - x[j][0], x[i][1] - x[j][1]];
        s[0] += wt[k] * d[0] * e[0];
        s[1] += wt[k] * d[0] * e[1];
        s[2] += wt[k] * d[1] * e[0];
        s[3] += wt[k] * d[1] * e[1];
        norm += wt[k] * (e[0] * e[0] + e[1] * e[1]);
      }
      const c = s[0] + s[3], sn = s[2] - s[1];
      const th = Math.atan2(sn, c);
      const hyp = Math.hypot(c, sn);
      let scale = mode === 'rigid' ? 1 : mode === 'normal' ? Math.sqrt(hyp / Math.max(norm, 1e-12)) : hyp / Math.max(norm, 1e-12);
      if (!Number.isFinite(scale) || scale <= 0) scale = 1;
      return [scale * Math.cos(th), -scale * Math.sin(th), scale * Math.sin(th), scale * Math.cos(th)];
    });
  }

  /** The global step: sparse solve per axis with the rotation + pin RHS. */
  private global(rots: number[][], pinDst: Array<[number, number]>, v: Array<[number, number]>): void {
    const nv = v.length;
    const x = this.mesh.verts;
    const bx = new Array<number>(nv).fill(0);
    const by = new Array<number>(nv).fill(0);
    for (let t = 0; t < this.mesh.tris.length; t++) {
      const tri = this.mesh.tris[t];
      const wt = this.w[t];
      const r = rots[t];
      for (let k = 0; k < 3; k++) {
        const i = tri[(k + 1) % 3], j = tri[(k + 2) % 3];
        const e = [x[i][0] - x[j][0], x[i][1] - x[j][1]];
        const re = [r[0] * e[0] + r[1] * e[1], r[2] * e[0] + r[3] * e[1]];
        bx[i] += wt[k] * re[0];
        by[i] += wt[k] * re[1];
        bx[j] -= wt[k] * re[0];
        by[j] -= wt[k] * re[1];
      }
    }
    this.bound.forEach((b, bi) => {
      for (let k = 0; k < 3; k++) {
        bx[b.verts[k]] += this.pinWeight * b.bary[k] * pinDst[bi][0];
        by[b.verts[k]] += this.pinWeight * b.bary[k] * pinDst[bi][1];
      }
    });
    for (let i = 0; i < this.anchored.length; i++) {
      if (this.anchored[i]) {
        bx[i] += this.pinWeight * x[i][0];
        by[i] += this.pinWeight * x[i][1];
      }
    }
    const sx = v.map((p) => p[0]); // warm start
    const sy = v.map((p) => p[1]);
    csrSolve(this.matrix, bx, sx);
    csrSolve(this.matrix, by, sy);
    for (let i = 0; i < nv; i++) v[i] = [sx[i], sy[i]];
  }

  /** Deforms the mesh: `pinDst` (one per pin), `mode`, `iterations` local/global rounds. */
  solve(pinDst: Array<[number, number]>, mode: PuppetMode, iterations: number): Array<[number, number]> {
    const nv = this.mesh.verts.length;
    const v: Array<[number, number]> = this.mesh.verts.map((p) => [p[0], p[1]]);
    if (nv === 0) return v;
    // Start from R = I (the harmonic deformation initialisation)
    const rots0 = this.mesh.tris.map(() => [1, 0, 0, 1]);
    this.global(rots0, pinDst, v);
    for (let it = 0; it < iterations; it++) {
      const rots = this.local(v, mode);
      this.global(rots, pinDst, v);
    }
    return v;
  }
}
