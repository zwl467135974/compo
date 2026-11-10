/**
 * Puppet Warp stage ① — the triangle mesh, ported formula-for-formula from
 * photocraft's algo/puppet.rs (MIT, read as the spec): the layer's coverage
 * (alpha above a threshold) becomes a signed distance field over a block
 * grid (Felzenszwalb–Huttenlocher EDT), offset by the expansion; the
 * outline (the field's zero crossing, traced by marching squares with
 * saddle resolution) is simplified (Douglas–Peucker, corners kept) and
 * densified to the density's spacing; a triangular lattice fills the
 * inside half a step clear of the outline; the mesh is the Bowyer–Watson
 * Delaunay triangulation of those points with the outline's sides
 * recovered (split at midpoints until each is an edge), minus the
 * triangles outside the outline. Vertices come back in reverse
 * Cuthill–McKee order (the solver's banded matrix wants that).
 */

export interface PuppetPinSpec {
  src: [number, number];
  dst: [number, number];
  rotate?: number;
  depth?: number;
}

export type PuppetDensity = 'fewer' | 'normal' | 'more';

export interface PuppetMesh {
  verts: Array<[number, number]>;
  tris: Array<[number, number, number]>;
  spacing: number;
}

const DENSITY_CELLS: Record<PuppetDensity, number> = { fewer: 12, normal: 20, more: 32 };
const ALPHA_MIN = 0.05; // alpha above this counts as part of the puppet
const FIELD_BLOCKS = 1024; // the outline field's longest side, in blocks
// dual-target: the editor bundles this module — no `process` in browsers
const PUPPET_DEBUG = typeof process !== 'undefined' && !!process.env.PUPPET_DEBUG;
const MAX_OUTLINE_POINTS = 20_000;
const NONE = Number.MAX_SAFE_INTEGER;

type Pt = [number, number];

const dist2 = (a: Pt, b: Pt): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
const lerpPt = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const orient = (a: Pt, b: Pt, c: Pt): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** Positive when d lies inside the circumcircle of the positively oriented a,b,c. */
function inCircle(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const [ax, ay] = [a[0] - d[0], a[1] - d[1]];
  const [bx, by] = [b[0] - d[0], b[1] - d[1]];
  const [cx, cy] = [c[0] - d[0], c[1] - d[1]];
  return (ax * ax + ay * ay) * (bx * cy - cx * by)
    - (bx * bx + by * by) * (ax * cy - cx * ay)
    + (cx * cx + cy * cy) * (ax * by - bx * ay);
}

function segDist(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.sqrt(dist2(p, [a[0] + dx * t, a[1] + dy * t]));
}

/** 1D squared distance transform of the sampled function f (the lower envelope). */
function edt1d(f: ArrayLike<number>, out: number[], v: number[], z: number[]): void {
  const n = f.length;
  if (n === 0) return;
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  const meet = (q: number, p: number): number =>
    ((f[q] + q * q) - (f[p] + p * p)) / (2 * (q - p));
  for (let q = 1; q < n; q++) {
    let s = meet(q, v[k]);
    while (k > 0 && s <= z[k]) {
      k--;
      s = meet(q, v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < out.length; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    out[q] = (q - p) ** 2 + f[p];
  }
}

/** Squared Euclidean distance (in blocks) from every cell to the nearest cell
 *  whose mask equals `site` (the separable lower-envelope transform). */
function edt(mask: Uint8Array | number[], site: boolean, w: number, h: number): number[] {
  const FAR = 1e20;
  const d: number[] = new Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = (mask[i] !== 0) === site ? 0 : FAR;
  const f: number[] = new Array(Math.max(w, h)).fill(0);
  const out: number[] = new Array(Math.max(w, h)).fill(0);
  const v: number[] = new Array(Math.max(w, h)).fill(0);
  const z: number[] = new Array(Math.max(w, h) + 1).fill(0);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = d[y * w + x];
    edt1d(f.slice(0, h), out, v, z);
    for (let y = 0; y < h; y++) d[y * w + x] = out[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = d[y * w + x];
    edt1d(f.slice(0, w), out, v, z);
    for (let x = 0; x < w; x++) d[y * w + x] = out[x];
  }
  return d;
}

/** The puppet's region as a signed distance field over a block grid:
 *  negative inside the opaque area, positive outside, in px. */
class Field {
  x0: number;
  y0: number;
  g: number;
  bw: number;
  bh: number;
  sd: number[];
  expansion: number;

  constructor(coverage: Uint8Array, W: number, H: number, expansion: number) {
    const long = Math.max(W, H);
    const grow = Math.max(0, Math.ceil(expansion));
    const g = Math.max(1, Math.ceil((long + 2 * grow + 8) / FIELD_BLOCKS));
    const pad = grow + 2 * g;
    const x0 = -pad, y0 = -pad;
    const aw = W + 2 * pad, ah = H + 2 * pad;
    const bw = Math.max(1, Math.ceil(aw / g));
    const bh = Math.max(1, Math.ceil(ah / g));
    const cov = new Uint8Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        // a block counts as covered when any pixel in it (clamped to the
        // document) has alpha > ALPHA_MIN
        let hit = false;
        // block coords are AREA coords: the area starts at (-pad, -pad), so
        // the doc-space block rect is x0 + bx·g … (the photocraft
        // `area.x0 + bx·g` mapping — dropping the offset left the grid empty)
        const px0 = Math.max(0, x0 + bx * g), px1 = Math.min(W, x0 + (bx + 1) * g);
        const py0 = Math.max(0, y0 + by * g), py1 = Math.min(H, y0 + (by + 1) * g);
        for (let y = py0; y < py1 && !hit; y++) {
          for (let x = px0; x < px1 && !hit; x++) {
            if (coverage[y * W + x] > ALPHA_MIN * 255) hit = true;
          }
        }
        cov[by * bw + bx] = hit ? 1 : 0;
      }
    }
    // photocraft's sites: outside = distance to the nearest COVERED block,
    // inside = to the nearest UNCOVERED one (swapping makes every block
    // "inside" — the whole grid collapses and the mesh comes out empty)
    const outside = edt(cov, true, bw, bh);
    const inside = edt(cov, false, bw, bh);
    const gf = g;
    const sd = Array.from(cov, (c, i) =>
      c ? (-(Math.sqrt(inside[i]) - 0.5) * gf) : ((Math.sqrt(outside[i]) - 0.5) * gf));
    this.x0 = x0;
    this.y0 = y0;
    this.g = gf;
    this.bw = bw;
    this.bh = bh;
    this.sd = sd;
    this.expansion = Math.max(-200, Math.min(200, expansion));
  }

  /** The field at a block centre (exact, no interpolation). */
  at(bx: number, by: number): number {
    const v = this.sd[by * this.bw + bx];
    return v === undefined ? Number.MAX_VALUE : v - this.expansion;
  }

  /** The field at p (bilinear between block centres; clamped to the grid). */
  value(p: Pt): number {
    const fx = Math.min(Math.max((p[0] - this.x0) / this.g - 0.5, 0), this.bw - 1);
    const fy = Math.min(Math.max((p[1] - this.y0) / this.g - 0.5, 0), this.bh - 1);
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const ix1 = Math.min(ix + 1, this.bw - 1), iy1 = Math.min(iy + 1, this.bh - 1);
    const tx = fx - ix, ty = fy - iy;
    const top = this.at(ix, iy) * (1 - tx) + this.at(ix1, iy) * tx;
    const bottom = this.at(ix, iy1) * (1 - tx) + this.at(ix1, iy1) * tx;
    return top * (1 - ty) + bottom * ty;
  }

  /** The outline (the field's zero crossing) as closed loops, traced by
   *  marching squares over the block centres. The border blocks lie
   *  outside, so every loop closes. */
  outline(): Pt[][] {
    const { bw, bh } = this;
    if (bw < 2 || bh < 2) return [];
    const inside = (x: number, y: number): boolean => this.at(x, y) < 0;
    const id = (x: number, y: number, down: boolean): number => 2 * (y * bw + x) + (down ? 1 : 0);
    const point = (eid: number): Pt => {
      const b = Math.floor(eid / 2);
      const x = b % bw, y = Math.floor(b / bw);
      const even = eid % 2 === 0;
      const [x2, y2] = even ? [x + 1, y] : [x, y + 1];
      const [fa, fb] = [this.at(x, y), this.at(x2, y2)];
      const t = Math.abs(fa - fb) > 1e-12 ? Math.min(1, Math.max(0, fa / (fa - fb))) : 0.5;
      const dx = x2 - x, dy = y2 - y;
      return [this.x0 + (x + 0.5 + dx * t) * this.g, this.y0 + (y + 0.5 + dy * t) * this.g];
    };
    const links = new Map<number, [number, number]>();
    const link = (a: number, b: number): void => {
      for (const [p, q] of [[a, b], [b, a]] as const) {
        const e = links.get(p) ?? [NONE, NONE];
        if (e[0] === NONE) e[0] = q;
        else e[1] = q;
        links.set(p, e);
      }
    };
    for (let y = 0; y < bh - 1; y++) {
      for (let x = 0; x < bw - 1; x++) {
        const c = [inside(x, y), inside(x + 1, y), inside(x + 1, y + 1), inside(x, y + 1)];
        if (c.every((v) => v === c[0])) continue;
        // top, right, bottom, left
        const edges = [id(x, y, false), id(x + 1, y, true), id(x, y + 1, false), id(x, y, true)];
        const cross = [c[0] !== c[1], c[1] !== c[2], c[3] !== c[2], c[0] !== c[3]];
        const ks: number[] = [];
        for (let k = 0; k < 4; k++) if (cross[k]) ks.push(k);
        if (ks.length === 2) {
          link(edges[ks[0]], edges[ks[1]]);
        } else if (ks.length === 4) {
          // a saddle: the centre decides which diagonal pair is joined
          const centre = this.at(x, y) + this.at(x + 1, y) + this.at(x + 1, y + 1) + this.at(x, y + 1) < 0;
          if (c[0] === centre) {
            link(edges[0], edges[1]);
            link(edges[2], edges[3]);
          } else {
            link(edges[3], edges[0]);
            link(edges[1], edges[2]);
          }
        }
      }
    }
    const keys = [...links.keys()].sort((a, b) => a - b);
    const seen = new Set<number>();
    const loops: Pt[][] = [];
    for (const start of keys) {
      if (seen.has(start)) continue;
      const lp: Pt[] = [];
      let prev = NONE;
      let cur = start;
      for (;;) {
        seen.add(cur);
        lp.push(point(cur));
        const e = links.get(cur);
        if (!e) break;
        const next = e[0] !== prev ? e[0] : e[1];
        if (next === NONE || seen.has(next)) break;
        prev = cur;
        cur = next;
      }
      if (lp.length >= 3) loops.push(lp);
    }
    return loops;
  }
}

/** Douglas–Peucker simplification of a closed loop (corners kept). */
function simplify(lp: Pt[], tol: number): Pt[] {
  const n = lp.length;
  if (n < 4) return lp.slice();
  let far = n / 2;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const d = dist2(lp[0], lp[i]);
    if (d > farD) { farD = d; far = i; }
  }
  const keep = new Array(n).fill(false);
  keep[0] = true;
  keep[far] = true;
  const stack: Array<[number, number]> = [[0, far], [far, n]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = lp[a], pb = lp[b % n];
    let bestD = 0, bestI = 0;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(lp[i], pa, pb);
      if (d > bestD) { bestD = d; bestI = i; }
    }
    if (bestD > tol) {
      keep[bestI] = true;
      stack.push([a, bestI]);
      stack.push([bestI, b]);
    }
  }
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(lp[i]);
  if (out.length >= 3) return out;
  // a speck thinner than the tolerance: keep a few of its points
  const step = Math.max(1, Math.floor(n / 4));
  const speck: Pt[] = [];
  for (let i = 0; i < n; i += step) speck.push(lp[i]);
  return speck;
}

/** Splits the sides of a closed loop longer than step into equal parts. */
function densify(lp: Pt[], step: number): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k < lp.length; k++) {
    const a = lp[k], b = lp[(k + 1) % lp.length];
    const parts = Math.min(1e4, Math.max(1, Math.ceil(Math.sqrt(dist2(a, b)) / step)));
    for (let i = 0; i < parts; i++) out.push(lerpPt(a, b, i / parts));
  }
  return out;
}

interface DTri { v: [number, number, number]; n: [number, number, number]; alive: boolean }

/** Incremental Delaunay triangulation (Bowyer–Watson), started from a
 *  triangle around the area. Vertices 0..3 are that triangle's. */
class Delaunay {
  pts: Pt[] = [];
  tris: DTri[] = [];
  private stamp: number[] = [];
  private pass = 0;
  private last = 0;

  constructor(lo: Pt, hi: Pt) {
    const cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2;
    const d = Math.max(hi[0] - lo[0], hi[1] - lo[1], 1) * 4;
    const pts: Pt[] = [[cx - 2 * d, cy - d], [cx + 2 * d, cy - d], [cx, cy + 2 * d]];
    if (orient(pts[0], pts[1], pts[2]) < 0) pts.reverse();
    this.pts = pts;
    this.tris = [{ v: [0, 1, 2], n: [NONE, NONE, NONE], alive: true }];
    this.stamp = [0];
  }

  /** The triangle holding p: a visibility walk from the last one made. */
  private locate(p: Pt): number | undefined {
    let t = this.tris[this.last]?.alive ? this.last : this.tris.findIndex((t) => t.alive);
    if (t < 0) return undefined;
    for (let guard = 0; guard < this.tris.length + 3; guard++) {
      const tri = this.tris[t];
      if (!tri) return undefined;
      let step = -1;
      for (let k = 0; k < 3; k++) {
        if (orient(this.pts[tri.v[(k + 1) % 3]], this.pts[tri.v[(k + 2) % 3]], p) < 0) { step = k; break; }
      }
      if (step < 0) return t;
      if (tri.n[step] !== NONE) t = tri.n[step];
      else return undefined;
    }
    return this.tris.findIndex((tri) => tri.alive && [0, 1, 2].every((k) => orient(this.pts[tri.v[(k + 1) % 3]], this.pts[tri.v[(k + 2) % 3]], p) >= 0));
  }

  /** Inserts p; returns its vertex index (an existing vertex when it coincides). */
  insert(p: Pt): number | undefined {
    const t0 = this.locate(p);
    if (t0 === undefined) return undefined;
    const dup = this.tris[t0].v.find((v) => dist2(this.pts[v], p) < 1e-12);
    if (dup !== undefined) return dup;
    this.pass = (this.pass + 1) >>> 0;
    const pass = this.pass;
    // the cavity: every triangle whose circumcircle holds p, grown from t0
    const bad = [t0];
    this.stamp[t0] = pass;
    let i = 0;
    while (i < bad.length) {
      const t = bad[i++];
      for (let k = 0; k < 3; k++) {
        const nb = this.tris[t].n[k];
        if (nb === NONE || this.stamp[nb] === pass) continue;
        const [a, b, c] = this.tris[nb].v.map((v) => this.pts[v]);
        if (inCircle(a, b, c, p) > 0) {
          this.stamp[nb] = pass;
          bad.push(nb);
        }
      }
    }
    const rim: Array<[number, number, number]> = [];
    for (const t of bad) {
      const tri = this.tris[t];
      for (let k = 0; k < 3; k++) {
        const nb = tri.n[k];
        if (nb === NONE || this.stamp[nb] !== pass) rim.push([tri.v[(k + 1) % 3], tri.v[(k + 2) % 3], nb]);
      }
      this.tris[t].alive = false;
    }
    const pi = this.pts.length;
    this.pts.push(p);
    const base = this.tris.length;
    rim.forEach(([a, b, o], ri) => {
      this.tris.push({ v: [a, b, pi], n: [NONE, NONE, o], alive: true });
      this.stamp.push(0);
      const ot = this.tris[o];
      if (ot) {
        for (let k = 0; k < 3; k++) {
          const [x, y] = [ot.v[(k + 1) % 3], ot.v[(k + 2) % 3]];
          if ((x === b && y === a) || (x === a && y === b)) ot.n[k] = base + ri;
        }
      }
    });
    rim.forEach(([a, b], ri) => {
      const acrossB = rim.findIndex((r) => r[0] === b);
      const acrossA = rim.findIndex((r) => r[1] === a);
      this.tris[base + ri].n[0] = acrossB < 0 ? NONE : base + acrossB;
      this.tris[base + ri].n[1] = acrossA < 0 ? NONE : base + acrossA;
    });
    this.last = base;
    return pi;
  }

  edges(): Set<string> {
    const e = new Set<string>();
    for (const t of this.tris) {
      if (!t.alive) continue;
      for (let k = 0; k < 3; k++) {
        const a = t.v[k], b = t.v[(k + 1) % 3];
        e.add(`${Math.min(a, b)},${Math.max(a, b)}`);
      }
    }
    return e;
  }
}

/** Even-odd point-in-polygon against the closed outline segments, bucketed by row. */
class Inside {
  private pts: Pt[];
  private segs: Array<[number, number]>;
  private y0: number;
  private row: number;
  private rows: number[][];

  constructor(pts: Pt[], segs: Array<[number, number]>, row: number) {
    let yLo = Infinity, yHi = -Infinity;
    for (const [a, b] of segs) {
      yLo = Math.min(yLo, pts[a][1], pts[b][1]);
      yHi = Math.max(yHi, pts[a][1], pts[b][1]);
    }
    const n = yHi >= yLo ? Math.min(1e5, Math.floor((yHi - yLo) / row)) + 1 : 0;
    const rows: number[][] = Array.from({ length: n }, () => []);
    segs.forEach(([a, b], i) => {
      const lo = Math.min(pts[a][1], pts[b][1]), hi = Math.max(pts[a][1], pts[b][1]);
      const r0 = Math.max(0, Math.floor((lo - yLo) / row));
      const r1 = Math.min(n - 1, Math.floor((hi - yLo) / row));
      for (let r = r0; r <= r1; r++) rows[r]?.push(i);
    });
    this.pts = pts;
    this.segs = segs;
    this.y0 = yLo;
    this.row = row;
    this.rows = rows;
  }

  contains(p: Pt): boolean {
    if (p[1] < this.y0) return false;
    const row = this.rows[Math.floor((p[1] - this.y0) / this.row)];
    if (!row) return false;
    let odd = false;
    for (const i of row) {
      const a = this.pts[this.segs[i][0]], b = this.pts[this.segs[i][1]];
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) odd = !odd;
    }
    return odd;
  }
}

/** The vertices tris use, in reverse Cuthill–McKee order (breadth first from
 *  the topmost vertex of each piece, lower degrees first) — keeps the
 *  solver's banded matrix small. */
function bandOrder(pos: Pt[], tris: Array<[number, number, number]>): number[] {
  const adj: number[][] = Array.from({ length: pos.length }, () => []);
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      const a = t[k], b = t[(k + 1) % 3];
      adj[a].push(b);
      adj[b].push(a);
    }
  }
  for (const a of adj) {
    a.sort((x, y) => x - y);
    const dedup = [...new Set(a)];
    a.length = 0;
    a.push(...dedup);
  }
  const starts: number[] = [];
  for (let i = 0; i < pos.length; i++) if (adj[i].length) starts.push(i);
  starts.sort((a, b) => (pos[a][1] - pos[b][1]) || (pos[a][0] - pos[b][0]));
  const seen = new Array(pos.length).fill(false);
  const order: number[] = [];
  for (const s of starts) {
    if (seen[s]) continue;
    seen[s] = true;
    const first = order.length;
    order.push(s);
    let i = first;
    while (i < order.length) {
      const v = order[i++];
      const next = adj[v].filter((w) => !seen[w]).sort((a, b) => adj[a].length - adj[b].length);
      for (const w of next) {
        seen[w] = true;
        order.push(w);
      }
    }
  }
  return order.reverse();
}

export interface BuildMeshOptions {
  density?: PuppetDensity;
  expansion?: number;
}

/** Builds the mesh over the covered part of the coverage mask. The outline
 *  of the opaque region grown by the expansion is traced, simplified
 *  (corners kept) and split into sides no longer than the density's
 *  spacing; a triangular lattice at that spacing fills the inside, at
 *  least half a step from the outline; the mesh is the Delaunay
 *  triangulation of those points with the outline's sides recovered (split
 *  until each is an edge), minus the triangles outside the outline. */
export function buildPuppetMesh(
  coverage: Uint8Array, W: number, H: number,
  options: BuildMeshOptions = {},
): PuppetMesh {
  const density = (options.density ?? 'normal') as PuppetDensity;
  const eRaw = options.expansion ?? 2;
  const e = Number.isFinite(eRaw) ? Math.min(200, Math.max(-200, eRaw)) : 0;
  const long = Math.max(W, H) + 2 * Math.max(0, e);
  const spacing = Math.max(long / (DENSITY_CELLS[density] ?? 20), 2);
  const empty: PuppetMesh = { verts: [], tris: [], spacing };
  if (W < 1 || H < 1) return empty;
  const field = new Field(coverage, W, H, e);
  const loops = field.outline();
  if (PUPPET_DEBUG) {
    console.log('dbg: loops', loops.length, 'loop pts', loops.map((l) => l.length).join(','));
  }
  if (!loops.length) return empty;
  let tol = Math.max(0.5 * field.g, 0.5);
  let rings: Pt[][];
  for (;;) {
    rings = loops.map((l) => densify(simplify(l, tol), spacing));
    const count = rings.reduce((acc, r) => acc + r.length, 0);
    if (count <= MAX_OUTLINE_POINTS || tol > spacing) break;
    tol *= 2;
  }
  const lo: Pt = [field.x0, field.y0];
  const hi: Pt = [field.x0 + field.bw * field.g, field.y0 + field.bh * field.g];
  const dl = new Delaunay(lo, hi);
  const segs: Array<[number, number]> = [];
  for (const ring of rings) {
    const idx: number[] = [];
    for (const p of ring) {
      const v = dl.insert(p);
      if (v !== undefined) idx.push(v);
    }
    for (let k = 0; k < idx.length; k++) {
      const a = idx[k], b = idx[(k + 1) % idx.length];
      if (a !== b) segs.push([a, b]);
    }
  }
  // the inside: a triangular lattice, kept half a step clear of the outline
  const rise = (spacing * Math.sqrt(3)) / 2;
  const rows = Math.ceil((hi[1] - lo[1]) / rise);
  const cols = Math.ceil((hi[0] - lo[0]) / spacing);
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const p: Pt = [lo[0] + (i + 0.5 * (j % 2)) * spacing, lo[1] + j * rise];
      if (field.value(p) < -0.5 * spacing) dl.insert(p);
    }
  }
  // recover the outline's sides: split a side the triangulation lacks at its
  // midpoint
  let budget = segs.length * 2;
  for (let round = 0; round < 8; round++) {
    const edges = dl.edges();
    const next: Array<[number, number]> = [];
    let split = false;
    for (const [a, b] of segs) {
      if (budget === 0 || edges.has(`${Math.min(a, b)},${Math.max(a, b)}`)) {
        next.push([a, b]);
        continue;
      }
      const c = dl.insert(lerpPt(dl.pts[a], dl.pts[b], 0.5));
      if (c !== undefined && c !== a && c !== b) {
        next.push([a, c]);
        next.push([c, b]);
        budget--;
        split = true;
      } else {
        next.push([a, b]);
      }
    }
    segs.length = 0;
    segs.push(...next);
    if (!split) break;
  }
  if (PUPPET_DEBUG) {
    console.log('dbg: dl pts', dl.pts.length, 'tris(alive)', dl.tris.filter((t) => t.alive).length, 'segs', segs.length);
  }
  const inside = new Inside(dl.pts, segs, spacing);
  const tris: Array<[number, number, number]> = [];
  for (const t of dl.tris) {
    if (!t.alive || t.v.some((v) => v < 3)) continue;
    const [a, b, c] = t.v.map((v) => dl.pts[v]);
    if (orient(a, b, c) > 1e-9 && inside.contains([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3])) {
      tris.push([t.v[0], t.v[1], t.v[2]]);
    }
  }
  if (!tris.length) return empty;
  // keep the vertices in use, numbered for a narrow band in the solver
  const order = bandOrder(dl.pts, tris);
  const remap = new Array(dl.pts.length).fill(NONE);
  order.forEach((old, neu) => { remap[old] = neu; });
  return {
    verts: order.map((i) => dl.pts[i]),
    tris: tris.map((t) => [remap[t[0]], remap[t[1]], remap[t[2]]] as [number, number, number]),
    spacing,
  };
}
