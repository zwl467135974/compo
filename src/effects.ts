/**
 * Layer effects — stroke, drop/inner shadow, color overlay, gradient overlay,
 * satin, bevel & emboss, outer/inner glow. Pure CPU pixel ops over the layer's
 * flattened doc-size RGBA (straight alpha): silhouettes are the alpha plane;
 * blur is the shared 3-pass box blur; dilation/erosion are blur + levels
 * approximations. Deterministic and identical across Node and browser — same
 * contract as the compositor core.
 */
import { throwIfCancelled } from './cancel.js';
import type { BlendMode, LayerEffects } from './types.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Photoshop's effect blur: a TENT — the convolution of two box passes of the
 *  same fractional width `w` (overlap-normalised end taps), zero outside the
 *  plane. Shadows' coverage and bevel heights both measure against it, not a
 *  Gaussian. Two box passes per axis, rows then columns.
 *
 *  `pad` is the plane's value beyond its own extent. Alpha planes are 0 out
 *  there; the inverted plane an inner glow blurs is 255 (everything outside
 *  the silhouette counts as fully lit), and getting that wrong dims the glow
 *  near the buffer edge — which only showed up once flattening got bounded
 *  to the layer's own rect instead of the whole document. */
function tentBlur(plane: Float32Array, W: number, H: number, w: number, pad = 0): void {
  const bw = Math.max(1, w);
  const half = bw / 2;
  const r = Math.max(0, Math.ceil(half - 0.5));
  if (r === 0) return; // width ≤ 1 is the identity
  const f = clamp(half - (r - 0.5), 0, 1);
  const norm = 1 / bw;
  const boxLine = (src: Float64Array, x0: number, dst: Float64Array, len: number): void => {
    const n = src.length;
    const at = (i: number): number => (i >= 0 && i < n ? src[i] : pad);
    let inner = 0;
    for (let i = x0 - (r - 1); i <= x0 + (r - 1); i++) inner += at(i);
    for (let k = 0; k < len; k++) {
      const x = x0 + k;
      dst[k] = (inner + f * (at(x - r) + at(x + r))) * norm;
      inner += at(x + r) - at(x - r + 1);
    }
  };
  // the first pass is evaluated r samples beyond each end so the second sees
  // what lies there (the plane is zero outside)
  const tentLine = (line: Float64Array): Float64Array => {
    const mid = new Float64Array(line.length + 2 * r);
    boxLine(line, -r, mid, line.length + 2 * r);
    const out = new Float64Array(line.length);
    boxLine(mid, r, out, line.length);
    return out;
  };
  const tmp = new Float64Array(W * H);
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    const row = new Float64Array(W);
    for (let x = 0; x < W; x++) row[x] = plane[y * W + x];
    tmp.set(tentLine(row), y * W);
  }
  const col = new Float64Array(H);
  for (let x = 0; x < W; x++) {
    throwIfCancelled();
    for (let y = 0; y < H; y++) col[y] = tmp[y * W + x];
    const t = tentLine(col);
    for (let y = 0; y < H; y++) plane[y * W + x] = t[y];
  }
}

// ---- distance fields (Photoshop's precise glows, chiselled bevels, spread) ----

const INSIDE_EPS = 0.5 / 255; // alpha above which a pixel belongs to the shape

/** Exact Euclidean distance transform (Felzenszwalb 1D squared distance, rows
 *  then columns) with each pixel's nearest seed index. */
function edtNearest(seeds: Uint8Array, W: number, H: number): { d: Float32Array; near: Uint32Array } {
  const INF = 1e20;
  const n = W * H;
  const gc = new Float64Array(n); // column-major squared distances
  const nc = new Int32Array(n); // column-major nearest seed row
  const len = Math.max(W, H);
  const f = new Float64Array(len);
  const v = new Int32Array(len);
  const z = new Float64Array(len + 1);
  const o = new Float64Array(len);
  const nn = new Int32Array(len);
  const dt1 = (count: number): void => {
    if (count === 0) return;
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < count; q++) {
      const fq = f[q] + q * q;
      let s = (fq - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (fq - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < count; q++) {
      while (z[k + 1] < q) k++;
      o[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
      nn[q] = v[k];
    }
  };
  for (let x = 0; x < W; x++) {
    throwIfCancelled();
    for (let y = 0; y < H; y++) f[y] = seeds[y * W + x] ? 0 : INF;
    dt1(H);
    for (let y = 0; y < H; y++) {
      gc[x * H + y] = o[y];
      nc[x * H + y] = nn[y];
    }
  }
  const d = new Float32Array(n);
  const near = new Uint32Array(n);
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    for (let x = 0; x < W; x++) f[x] = gc[x * H + y];
    dt1(W);
    for (let x = 0; x < W; x++) {
      const px = nn[x];
      d[y * W + x] = Math.sqrt(o[x]);
      near[y * W + x] = nc[px * H + y] * W + px;
    }
  }
  return { d, near };
}

/** Distance from each pixel centre outside the shape to its edge; inside
 *  pixels read ≤ 0. The edge inside the nearest covered pixel is placed by
 *  its coverage, as Photoshop does. */
function distOutsidePlane(a: Float32Array, W: number, H: number): Float32Array {
  const inside = new Uint8Array(W * H);
  for (let i = 0; i < a.length; i++) inside[i] = a[i] / 255 > INSIDE_EPS ? 1 : 0;
  const { d, near } = edtNearest(inside, W, H);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = inside[i] ? -0.5 : d[i] - 0.5 + (1 - Math.min(1, a[near[i]] / 255));
  }
  return out;
}

/** Distance from each pixel centre inside the shape to its edge (≤ 0 outside). */
function distInsidePlane(a: Float32Array, W: number, H: number): Float32Array {
  const outside = new Uint8Array(W * H);
  for (let i = 0; i < a.length; i++) outside[i] = a[i] / 255 <= INSIDE_EPS ? 1 : 0;
  const { d } = edtNearest(outside, W, H);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = outside[i] ? -0.5 : d[i] - 0.5;
  return out;
}

/** 5×5 chamfer distance (step lengths 1, √2, √5) from per-pixel start values
 *  — Photoshop's spread/choke metric, whose sub-pixel edge seeding it matches
 *  at small offsets. */
function chamferFrom(start: Float32Array, W: number, H: number): Float32Array {
  const S2 = Math.SQRT2;
  const S5 = 2.236068;
  const FWD: Array<[number, number, number]> = [[-1, 0, 1], [-1, -1, S2], [0, -1, 1], [1, -1, S2], [-1, -2, S5], [1, -2, S5], [-2, -1, S5], [2, -1, S5]];
  const d = start.slice();
  const relax = (x: number, y: number, sign: number): void => {
    const i = y * W + x;
    let best = d[i];
    for (const [ox, oy, wt] of FWD) {
      const nx = x + ox * sign;
      const ny = y + oy * sign;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const c = d[ny * W + nx] + wt;
      if (c < best) best = c;
    }
    d[i] = best;
  };
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    for (let x = 0; x < W; x++) relax(x, y, 1);
  }
  for (let y = H - 1; y >= 0; y--) {
    throwIfCancelled();
    for (let x = W - 1; x >= 0; x--) relax(x, y, -1);
  }
  return d;
}

/** Chamfer distance outside the shape; seeds start at their sub-pixel edge
 *  offset (1 − coverage), inside pixels read −0.5. */
function chamferOutside(a: Float32Array, W: number, H: number): Float32Array {
  const start = new Float32Array(W * H).fill(1e20);
  for (let i = 0; i < a.length; i++) {
    const v = a[i] / 255;
    if (v > INSIDE_EPS) start[i] = 1 - Math.min(1, v);
  }
  const d = chamferFrom(start, W, H);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] / 255 > INSIDE_EPS ? -0.5 : d[i] - 0.5;
  return out;
}

/** Grows the shape by `r` pixels (anti-aliased, keeping the original soft
 *  edge) — Photoshop's spread. */
function dilatePlane(a: Float32Array, W: number, H: number, r: number): Float32Array {
  if (r <= 0) return a.slice();
  const d = chamferOutside(a, W, H);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    const v = a[i] / 255;
    // partly covered pixels grow from their own coverage, so a small spread
    // doesn't make every anti-aliased edge pixel opaque
    out[i] = 255 * (d[i] < 0 ? Math.min(1, v + r) : Math.max(v, clamp(r + 0.5 - d[i], 0, 1)));
  }
  return out;
}

function erodePlane(a: Float32Array, W: number, H: number, r: number): Float32Array {
  if (r <= 0) return a.slice();
  const inv = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) inv[i] = 255 - a[i];
  const d = dilatePlane(inv, W, H, r);
  for (let i = 0; i < d.length; i++) d[i] = 255 - d[i];
  return d;
}

// ---- chisel bevel geometry: sharp edges and their distance fields ----

interface SharpEdge {
  /** Signed distance from the pixel's centre to the edge, positive inside. */
  off: number;
  /** The edge's unit normal pointing into the shape. */
  nx: number;
  ny: number;
  /** The pixel's local coverage — kept for the normal refinement, which
   *  re-derives the offset for a fitted normal. */
  cov: number;
}

/** Where a unit pixel cut by a straight edge (normal `n`) at coverage `cov`
 *  puts that edge, as a signed offset from the pixel's centre. */
function edgeOffset(nx: number, ny: number, cov: number): number {
  const u = Math.max(Math.abs(nx), Math.abs(ny));
  const v = Math.min(Math.abs(nx), Math.abs(ny));
  const inside = cov > 0.5;
  const c = clamp(inside ? 1 - cov : cov, 0, 0.5);
  const corner = u > 0 ? v / (2 * u) : 0;
  const r = c >= corner ? (0.5 - c) * u : 0.5 * (u + v) - Math.sqrt(2 * u * v * c);
  return inside ? r : -r;
}

/** The sharp, anti-aliased edge pixels of a silhouette: partly covered pixels
 *  that touch both an empty and a full pixel. Hard edges and soft ramps have
 *  none and keep the plain distance transform's placement. */
function sharpEdges(a: Float32Array, W: number, H: number): Array<SharpEdge | undefined> {
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= W || y >= H ? 0 : a[y * W + x] / 255);
  const covAt = (x: number, y: number): number => {
    const v = at(x, y);
    if (v <= INSIDE_EPS) return v;
    let mx = v;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) mx = Math.max(mx, at(x + dx, y + dy));
    return Math.min(1, v / mx);
  };
  const solid = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= W || y >= H) return true; // off the map counts as covered
    return at(x, y) > INSIDE_EPS;
  };
  const slot: Array<SharpEdge | undefined> = new Array(W * H);
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    for (let x = 0; x < W; x++) {
      if (!solid(x, y)) continue;
      let allSolid = true;
      for (let dy = -1; dy <= 1 && allSolid; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!solid(x + dx, y + dy)) { allSolid = false; break; }
      }
      if (allSolid) continue;
      const i = y * W + x;
      const c = covAt(x, y);
      if (a[i] / 255 <= INSIDE_EPS || c >= 1 - INSIDE_EPS) continue;
      let empty = false;
      let full = false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((dx === 0 && dy === 0) || x + dx < 0 || y + dy < 0 || x + dx >= W || y + dy >= H) continue;
        if (at(x + dx, y + dy) <= INSIDE_EPS) empty = true;
        if (covAt(x + dx, y + dy) >= 1 - INSIDE_EPS) full = true;
      }
      if (!(empty && full)) continue;
      const cc = (px: number, py: number): number => covAt(clamp(px, 0, W - 1), clamp(py, 0, H - 1));
      const gx = (cc(x + 1, y - 1) + 2 * cc(x + 1, y) + cc(x + 1, y + 1)) - (cc(x - 1, y - 1) + 2 * cc(x - 1, y) + cc(x - 1, y + 1));
      const gy = (cc(x - 1, y + 1) + 2 * cc(x, y + 1) + cc(x + 1, y + 1)) - (cc(x - 1, y - 1) + 2 * cc(x, y - 1) + cc(x + 1, y - 1));
      const len = Math.hypot(gx, gy);
      const nx = len > 1e-6 ? gx / len : 0;
      const ny = len > 1e-6 ? gy / len : 0;
      slot[i] = { off: edgeOffset(nx, ny, c), nx, ny, cov: c };
    }
  }
  refineEdgeNormals(slot, W, H);
  return slot;
}

/** The 3×3 gradient's edge direction errs systematically, rippling the
 *  distance of every pixel the same way. The edge points of a straight edge's
 *  pixels (each centre moved to its edge) lie on one line, and the line
 *  through the points of the pixels around one gives the direction to a
 *  fraction of a degree; where those points are not on a line the gradient's
 *  normal stays.
 *
 *  A curved edge's points are not on a line, but for a symmetric window the
 *  least-squares line through them is parallel to the tangent at the window's
 *  centre — so accepting a small across-spread is still correct, and the
 *  sagitta is what decides: at MAX_OFF = 0.1 a ring of radius 35 (sagitta
 *  0.13 over ±3) fell back to the raw gradient and its bevel rippled into
 *  visible spokes. 0.25 covers gentle curves and rejects true corners
 *  (measured: effects 17/37 -> 19/37 at 0.15 and flat through 0.4). */
const NORMAL_RADIUS = 3;
const EDGE_LINE_MIN_SPREAD = 0.7;
const EDGE_LINE_MAX_OFF = 0.25;

function refineEdgeNormals(slot: Array<SharpEdge | undefined>, W: number, H: number): void {
  const before = slot.slice();
  for (let i = 0; i < slot.length; i++) {
    const e = before[i];
    if (!e) continue;
    const x = i % W;
    const y = (i / W) | 0;
    const near: Array<[number, number]> = [];
    for (let dy = -NORMAL_RADIUS; dy <= NORMAL_RADIUS; dy++) {
      for (let dx = -NORMAL_RADIUS; dx <= NORMAL_RADIUS; dx++) {
        if (dx * dx + dy * dy > NORMAL_RADIUS * NORMAL_RADIUS) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const o = before[ny * W + nx];
        if (!o || o.nx * e.nx + o.ny * e.ny <= 0.9) continue;
        near.push([nx - o.off * o.nx, ny - o.off * o.ny]);
      }
    }
    if (near.length < 3) continue;
    let mx = 0, my = 0;
    for (const p of near) { mx += p[0]; my += p[1]; }
    mx /= near.length; my /= near.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of near) {
      const dx = p[0] - mx, dy = p[1] - my;
      sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    }
    // spread along and across the best line through the points
    const half = 0.5 * (sxx + syy);
    const root = Math.sqrt(0.25 * (sxx - syy) * (sxx - syy) + sxy * sxy);
    const n = near.length;
    const along = Math.sqrt(Math.max(0, (half + root) / n));
    const across = Math.sqrt(Math.max(0, (half - root) / n));
    if (!(along > EDGE_LINE_MIN_SPREAD && across < EDGE_LINE_MAX_OFF)) continue;
    const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let nx = -Math.sin(angle), ny = Math.cos(angle);
    if (nx * e.nx + ny * e.ny < 0) { nx = -nx; ny = -ny; }
    slot[i] = { off: edgeOffset(nx, ny, e.cov), nx, ny, cov: e.cov };
  }
}

const EDGE_REACH = 0.75; // half the spacing of edge pixels along an edge
const FOOT_RADIUS = 2; // how far around the perpendicular's foot edge_distance looks

/** Distance to a sharp edge from the pixel `(dx, dy)` away from its own,
 *  positive on the named side. Exact along a straight edge (the distance to
 *  the edge's line within EDGE_REACH of the pixel, to the stretch's end
 *  beyond), so ramps stay planar along oblique edges. */
function sharpEdgeDistance(e: SharpEdge, dx: number, dy: number, inside: boolean): number | undefined {
  if (e.nx === 0 && e.ny === 0) return undefined;
  const signed = e.off + dx * e.nx + dy * e.ny;
  const across = inside ? signed : -signed;
  if (across <= 0) return undefined;
  const along = Math.abs(dx * -e.ny + dy * e.nx);
  return Math.hypot(across, Math.max(0, along - EDGE_REACH));
}

/** The distance from pixel `p` to the sharp edge whose pixel `q` is nearest:
 *  the smallest over the edge pixels around the foot of the perpendicular,
 *  which is exact for a straight edge. */
function edgeDistance(sharp: Array<SharpEdge | undefined>, W: number, H: number, px: number, py: number, qx: number, qy: number, inside: boolean): number | undefined {
  const q = sharp[qy * W + qx];
  if (!q) return undefined;
  let best = sharpEdgeDistance(q, px - qx, py - qy, inside);
  if (best === undefined) return undefined;
  // where p's perpendicular meets q's line
  const signed = q.off + (px - qx) * q.nx + (py - qy) * q.ny;
  const fx = Math.round(px - signed * q.nx);
  const fy = Math.round(py - signed * q.ny);
  for (let sy = Math.max(0, fy - FOOT_RADIUS); sy <= Math.min(H - 1, fy + FOOT_RADIUS); sy++) {
    for (let sx = Math.max(0, fx - FOOT_RADIUS); sx <= Math.min(W - 1, fx + FOOT_RADIUS); sx++) {
      const near = sharp[sy * W + sx];
      if (near) {
        const d = sharpEdgeDistance(near, px - sx, py - sy, inside);
        if (d !== undefined && d < best) best = d;
      }
    }
  }
  return best;
}

const EDGE_MARGIN = 2; // pixels past the reach that stay refined, so ramps end right

function bevelDistInside(a: Float32Array, W: number, H: number, sharp: Array<SharpEdge | undefined>, reach: number): Float32Array {
  const empty = new Uint8Array(W * H);
  for (let i = 0; i < a.length; i++) empty[i] = a[i] / 255 <= INSIDE_EPS ? 1 : 0;
  const { d, near } = edtNearest(empty, W, H);
  const hasSharp = sharp.some(Boolean);
  const out = new Float32Array(a.length);
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (empty[i]) {
        out[i] = -0.5;
        continue;
      }
      const sh = sharp[i];
      if (sh) {
        out[i] = sh.off;
        continue;
      }
      const plain = d[i] - 0.5;
      if (!hasSharp || d[i] > reach + EDGE_MARGIN) {
        out[i] = plain;
        continue;
      }
      // the sharp pixel next to the nearest empty one that is nearest to this pixel
      const ox = near[i] % W;
      const oy = (near[i] / W) | 0;
      let bx = -1;
      let by = -1;
      let bd = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = ox + dx;
          const ny = oy + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H || !sharp[ny * W + nx]) continue;
          const dd = (nx - x) * (nx - x) + (ny - y) * (ny - y);
          if (dd < bd) {
            bd = dd;
            bx = nx;
            by = ny;
          }
        }
      }
      const refined = bx >= 0 ? edgeDistance(sharp, W, H, x, y, bx, by, true) : undefined;
      out[i] = refined !== undefined ? Math.min(refined, plain) : plain;
    }
  }
  return out;
}

function bevelDistOutside(a: Float32Array, W: number, H: number, sharp: Array<SharpEdge | undefined>, reach: number): Float32Array {
  const inside = new Uint8Array(W * H);
  for (let i = 0; i < a.length; i++) inside[i] = a[i] / 255 > INSIDE_EPS ? 1 : 0;
  const { d, near } = edtNearest(inside, W, H);
  const out = new Float32Array(a.length);
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const sh = sharp[i];
      if (sh) {
        out[i] = -sh.off;
        continue;
      }
      if (inside[i]) {
        out[i] = -0.5;
        continue;
      }
      const q = near[i];
      const qx = q % W;
      const qy = (q / W) | 0;
      const eq = sharp[q];
      if (!eq) {
        out[i] = d[i] - (Math.min(1, a[q] / 255) - 0.5);
        continue;
      }
      const measured = d[i] <= reach + EDGE_MARGIN
        ? edgeDistance(sharp, W, H, x, y, qx, qy, false)
        : sharpEdgeDistance(eq, x - qx, y - qy, false);
      out[i] = measured !== undefined ? measured : d[i] - eq.off;
    }
  }
  return out;
}

/** Chiselled bevel height from the inside/outside distances: linear ramps of
 *  constant slope `1/(size+1)` per pixel (Photoshop 27.11, measured across
 *  straight edges), flat facets right up to the edge pixel. */
function bevelChiselH(paint: 'inner' | 'outer' | 'both', size: number, din: number, dout: number, soft: boolean): number {
  const ramp = size + 1;
  if (paint === 'outer') {
    if (!soft) {
      const top = (size + 2) / ramp;
      return dout > 0 ? clamp((size + 1.5 - dout) / ramp, 0, top) : top;
    }
    // Outer Soft: the ramp a pixel shorter, with a steeper edge pixel
    return dout > 0 ? 1 - clamp((dout + 0.5) / ramp, 0, 1) : (size + 2) / ramp;
  }
  if (paint === 'both') {
    const half = size / 2 + 0.5;
    return din > 0 ? 0.5 + 0.5 * clamp(din / half, 0, 1) : 0.5 - 0.5 * clamp(dout / half, 0, 1);
  }
  if (soft) {
    return din > 0 ? clamp((din + 1.5) / ramp, 0, (size + 2) / ramp) : 0;
  }
  return din > 0 ? clamp((din + 0.5) / ramp, 0, 1) : 0;
}

// ---- contour curves ----

/** Natural-cubic-spline LUT of a contour curve in 0..255 space (the same
 *  interpolation Curves use), sampled at `n` points in 0..1. */
function contourSplineLut(points: Array<{ x: number; y: number }>, n = 1024): Float32Array {
  const pts = [...points].sort((p, q) => p.x - q.x);
  const m = pts.length;
  const m2 = new Float64Array(m);
  if (m > 2) {
    const c = new Float64Array(m);
    const dd = new Float64Array(m);
    for (let i = 1; i < m - 1; i++) {
      const h0 = pts[i].x - pts[i - 1].x;
      const h1 = pts[i + 1].x - pts[i].x;
      const a = h0 / 6;
      const b = (h0 + h1) / 3;
      const cc = h1 / 6;
      const rhs = (pts[i + 1].y - pts[i].y) / (h1 || 1) - (pts[i].y - pts[i - 1].y) / (h0 || 1);
      const denom = b - a * c[i - 1];
      c[i] = cc / denom;
      dd[i] = (rhs - a * dd[i - 1]) / denom;
    }
    for (let i = m - 2; i >= 1; i--) m2[i] = dd[i] - c[i] * m2[i + 1];
  }
  const lut = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const v = (k / (n - 1)) * 255;
    if (v <= pts[0].x) {
      lut[k] = clamp(pts[0].y, 0, 255);
      continue;
    }
    if (v >= pts[m - 1].x) {
      lut[k] = clamp(pts[m - 1].y, 0, 255);
      continue;
    }
    let j = 0;
    while (j < m - 2 && pts[j + 1].x < v) j++;
    const h = pts[j + 1].x - pts[j].x || 1;
    const A = (pts[j + 1].x - v) / h;
    const B = (v - pts[j].x) / h;
    lut[k] = clamp(A * pts[j].y + B * pts[j + 1].y + ((A * A * A - A) * m2[j] + (B * B * B - B) * m2[j + 1]) * h * h / 6, 0, 255);
  }
  return lut;
}


function lutAt(lut: Float32Array, v01: number): number {
  const x = clamp(v01, 0, 1) * (lut.length - 1);
  const i = Math.floor(x);
  const j = Math.min(i + 1, lut.length - 1);
  return lut[i] + (lut[j] - lut[i]) * (x - i);
}

function planeLut(plane: Float32Array, lut: Float32Array): void {
  for (let i = 0; i < plane.length; i++) plane[i] = lutAt(lut, plane[i] / 255);
}

/** A glow's coverage transfer: its contour applied over the Range — Photoshop
 *  maps the glow's coverage v through contour(min(v/range, 1)), so the default
 *  50% doubles a blurred edge's 0.5 to full strength. */
function glowLut(contour: Array<{ x: number; y: number }> | undefined, range: number): Float32Array | null {
  const base = contour && contour.length >= 2 ? contourSplineLut(contour) : null;
  const r = clamp(range, 0.01, 1);
  if (r >= 0.999) return base;
  const n = 1024;
  const lut = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const v = Math.min(1, (k / (n - 1)) / r);
    lut[k] = base ? lutAt(base, v) : v * 255;
  }
  return lut;
}

/** Satin's coverage transfer: the contour read from its far end,
 *  |c(1−v) − c(1)| (measured in Photoshop 27.11: Cone and Cone-Inverted
 *  Satins are identical, a Gaussian Satin runs under the diagonal while the
 *  same Gaussian on a glow or gloss runs over it). */
function satinLut(contour: Array<{ x: number; y: number }> | undefined): Float32Array | null {
  if (!contour || contour.length < 2) return null;
  const base = contourSplineLut(contour);
  const end = base[base.length - 1];
  const n = base.length;
  const lut = new Float32Array(n);
  for (let k = 0; k < n; k++) lut[k] = Math.abs(lutAt(base, 1 - k / (n - 1)) - end);
  return lut;
}

/** The stroke band of the silhouette at `position` (anti-aliased): the ring a
 *  stroke of `size` px covers — inside, straddling (center) or outside.
 *  NOTE: Compositor (the reference) uses a square sliding-window max here,
 *  and that was tried and REVERTED (2026-10-26): on 3px text strokes it
 *  paints solid stroke a full reach beyond Photoshop's ink — PS tapers the
 *  stroke's outer boundary like a geometric dilation, which the chamfer
 *  ramp below approximates. The window model evidently matches brush/shape
 *  strokes, not tiny text strokes. */
function strokeBand(sil: Float32Array, W: number, H: number, size: number, position: 'inside' | 'center' | 'center-in' | 'center-out' | 'outside'): Float32Array {
  if (position === 'inside') {
    const er = erodePlane(sil, W, H, size);
    const band = new Float32Array(sil.length);
    for (let i = 0; i < sil.length; i++) band[i] = clamp(sil[i] - er[i], 0, 255);
    return band;
  }
  if (position === 'center' || position === 'center-in' || position === 'center-out') {
    const grown = dilatePlane(sil, W, H, size / 2);
    const er = erodePlane(sil, W, H, size / 2);
    const band = new Float32Array(sil.length);
    if (position === 'center') {
      for (let i = 0; i < sil.length; i++) band[i] = clamp(grown[i] - er[i], 0, 255);
    } else if (position === 'center-in') {
      for (let i = 0; i < sil.length; i++) band[i] = clamp(sil[i] - er[i], 0, 255);
    } else {
      for (let i = 0; i < sil.length; i++) band[i] = clamp(grown[i] - sil[i], 0, 255);
    }
    return band;
  }
  const grown = dilatePlane(sil, W, H, size);
  const band = new Float32Array(sil.length);
  for (let i = 0; i < sil.length; i++) band[i] = clamp(grown[i] - sil[i], 0, 255);
  return band;
}

function blurPlane(plane: Float32Array, W: number, H: number, r: number): void {
  if (r < 0.5) return;
  const rr = Math.max(1, Math.round(r / Math.sqrt(3)));
  const win = 2 * rr + 1;
  const tmp = new Float32Array(plane.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      const row = y * W;
      let sum = 0;
      for (let x = -rr; x <= rr; x++) sum += plane[row + clamp(x, 0, W - 1)];
      for (let x = 0; x < W; x++) {
        tmp[row + x] = sum / win;
        sum += plane[row + Math.min(W - 1, x + rr + 1)] - plane[row + Math.max(0, x - rr)];
      }
    }
    for (let x = 0; x < W; x++) {
      throwIfCancelled();
      let sum = 0;
      for (let y = -rr; y <= rr; y++) sum += tmp[clamp(y, 0, H - 1) * W + x];
      for (let y = 0; y < H; y++) {
        plane[y * W + x] = sum / win;
        sum += tmp[Math.min(H - 1, y + rr + 1) * W + x] - tmp[Math.max(0, y - rr) * W + x];
      }
    }
  }
}

function alphaPlaneOf(rgba: Uint8ClampedArray): Float32Array {
  const n = rgba.length / 4;
  const plane = new Float32Array(n);
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) plane[p] = rgba[i + 3];
  return plane;
}

/** levels: remap plane through (v - black) * slope, clamped. */
function levelPlane(plane: Float32Array, black: number, slope: number): void {
  for (let i = 0; i < plane.length; i++) plane[i] = clamp((plane[i] - black) * slope, 0, 255);
}

function offsetPlane(plane: Float32Array, W: number, H: number, dx: number, dy: number): Float32Array {
  // content moves BY (dx, dy): out[x] samples the source at x-dx
  const out = new Float32Array(plane.length);
  for (let y = 0; y < H; y++) {
    throwIfCancelled();
    const sy = clamp(y + dy, 0, H - 1);
    for (let x = 0; x < W; x++) {
      out[y * W + x] = plane[sy * W + clamp(x - dx, 0, W - 1)];
    }
  }
  return out;
}

/** Exact binary dilation of the silhouette by `px` pixels — a separable
 *  sliding-window presence counter (O(n)). Blur+level approximations lose
 *  small radii entirely: a box blur's neighbor values fall below any useful
 *  threshold once the stroke size drops under ~4px. */
function dilateSilhouette(sil: Float32Array, W: number, H: number, px: number): Float32Array {
  if (px < 1) return sil.slice();
  const r = Math.round(px);
  const pass = (src: Uint8Array, w: number, h: number): Uint8Array => {
    const dst = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) {
      throwIfCancelled();
      const row = y * w;
      let count = 0;
      for (let x = 0; x < w + r; x++) {
        if (x < w && src[row + x]) count++;
        if (x - r - 1 >= 0 && src[row + x - r - 1]) count--;
        if (x >= r && count > 0) dst[row + x - r] = 1;
      }
    }
    return dst;
  };
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < bin.length; i++) bin[i] = sil[i] >= 128 ? 1 : 0;
  const horiz = pass(bin, W, H);
  // transpose the second pass by running `pass` on the column-major view
  const colMajor = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) colMajor[x * H + y] = horiz[y * W + x];
  const vertCol = pass(colMajor, H, W);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = vertCol[x * H + y] ? 255 : 0;
  return out;
}

/** Colorizes an alpha plane into an RGBA buffer (straight alpha). */
function colorize(plane: Float32Array, color: [number, number, number], opacity: number, out: Uint8ClampedArray, colors?: Uint8Array): void {
  for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
    if (colors) {
      out[i] = colors[p * 3];
      out[i + 1] = colors[p * 3 + 1];
      out[i + 2] = colors[p * 3 + 2];
    } else {
      out[i] = color[0]; out[i + 1] = color[1]; out[i + 2] = color[2];
    }
    out[i + 3] = clamp(plane[p] * opacity, 0, 255);
  }
}

/** Per-stop opacity at t (v11 `a`, default 1) — same segment logic as sampleStops. */
function sampleStopsAlpha(stops: Array<{ pos: number; a?: number }>, t: number): number {
  if (t <= stops[0].pos) return stops[0].a ?? 1;
  const last = stops[stops.length - 1];
  if (t >= last.pos) return last.a ?? 1;
  for (let s = 1; s < stops.length; s++) {
    if (t <= stops[s].pos) {
      const A = stops[s - 1], B = stops[s];
      const k = B.pos === A.pos ? 0 : (t - A.pos) / (B.pos - A.pos);
      return (A.a ?? 1) + ((B.a ?? 1) - (A.a ?? 1)) * k;
    }
  }
  return last.a ?? 1;
}

/** Linear-gradient sample of sorted stops (pos 0..1) — gradient-map's convention. */
function sampleStops(stops: Array<{ pos: number; color: [number, number, number] }>, t: number): [number, number, number] {
  if (t <= stops[0].pos) return stops[0].color;
  const last = stops[stops.length - 1];
  if (t >= last.pos) return last.color;
  for (let s = 1; s < stops.length; s++) {
    if (t <= stops[s].pos) {
      const a = stops[s - 1];
      const b = stops[s];
      const k = b.pos === a.pos ? 0 : (t - a.pos) / (b.pos - a.pos);
      return [a.color[0] + (b.color[0] - a.color[0]) * k, a.color[1] + (b.color[1] - a.color[1]) * k, a.color[2] + (b.color[2] - a.color[2]) * k];
    }
  }
  return last.color;
}

/** Straight-alpha source-over of `src` onto `target`, in place. */
function overInPlace(target: Uint8ClampedArray, src: Uint8ClampedArray): void {
  for (let i = 0; i < target.length; i += 4) {
    const a = src[i + 3] / 255;
    const ba = target[i + 3] / 255;
    const na = a + ba * (1 - a);
    if (na > 0) {
      target[i] = (src[i] * a + target[i] * ba * (1 - a)) / na;
      target[i + 1] = (src[i + 1] * a + target[i + 1] * ba * (1 - a)) / na;
      target[i + 2] = (src[i + 2] * a + target[i + 2] * ba * (1 - a)) / na;
    }
    target[i + 3] = na * 255;
  }
}

// ---- non-separable blend modes (W3C compositing spec) ----

const lum = (r: number, g: number, b: number): number => 0.3 * r + 0.59 * g + 0.11 * b;

function clipColor(c: [number, number, number]): void {
  const l = lum(c[0], c[1], c[2]);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  if (n < 0) for (let k = 0; k < 3; k++) c[k] = l + ((c[k] - l) * l) / (l - n || 1);
  if (x > 1) for (let k = 0; k < 3; k++) c[k] = l + ((c[k] - l) * (1 - l)) / (x - l || 1);
}

/** W3C `color`: the backdrop's luminance carrying the source's hue+saturation.
 *  Used by bevel shadow sides ("Clr ") — a purple shadow tinting the layer
 *  without changing its lightness. */
function blendColorMode(bd: [number, number, number], sr: [number, number, number]): [number, number, number] {
  const d = lum(bd[0], bd[1], bd[2]) - lum(sr[0], sr[1], sr[2]);
  const out: [number, number, number] = [sr[0] + d, sr[1] + d, sr[2] + d];
  clipColor(out);
  return out;
}

/** The separable modes, 0..255 domain — same formulas as compose.ts's
 *  blendChannel (calibrated there against Photoshop); kept local because
 *  compose imports this module. */
function separable255(mode: BlendMode, d: number, s: number): number {
  switch (mode) {
    case 'screen': return d + (255 - d) * s / 255;
    case 'multiply': return d * s / 255;
    case 'overlay': return d <= 127.5 ? 2 * d * s / 255 : 255 - 2 * (255 - d) * (255 - s) / 255;
    case 'hard-light': return s <= 127.5 ? 2 * d * s / 255 : 255 - 2 * (255 - d) * (255 - s) / 255;
    case 'soft-light': {
      const cb = d / 255, cs = s / 255;
      if (cs <= 0.5) return 255 * (cb - (1 - 2 * cs) * cb * (1 - cb));
      const dd = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return 255 * (cb + (2 * cs - 1) * (dd - cb));
    }
    case 'color-dodge': return s >= 255 ? 255 : Math.min(255, d * 255 / (255 - s));
    case 'color-burn': return s <= 0 ? 0 : 255 - Math.min(255, (255 - d) * 255 / s);
    case 'linear-burn': return Math.max(0, d + s - 255);
    case 'linear-dodge': return Math.min(255, d + s);
    case 'vivid-light': return s <= 127.5
      ? (s * 2 <= 0 ? 0 : 255 - Math.min(255, (255 - d) * 255 / (s * 2)))
      : (s * 2 - 255 >= 255 ? 255 : Math.min(255, d * 255 / (255 - (s * 2 - 255))));
    case 'linear-light': return Math.min(255, Math.max(0, s + 2 * d - 255));
    case 'pin-light': return s <= 127.5 ? Math.min(d, 2 * s) : Math.max(d, 2 * s - 255);
    case 'hard-mix': {
      const v = s <= 127.5
        ? (s * 2 <= 0 ? 0 : 255 - Math.min(255, (255 - d) * 255 / (s * 2)))
        : (s * 2 - 255 >= 255 ? 255 : Math.min(255, d * 255 / (255 - (s * 2 - 255))));
      return v >= 127.5 ? 255 : 0;
    }
    case 'difference': return Math.abs(d - s);
    case 'exclusion': return d + s - 2 * d * s / 255;
    case 'subtract': return Math.max(0, d - s);
    case 'divide': return s >= 255 ? (d > 0 ? 255 : 0) : Math.min(255, d * 255 / (255 - s));
    default: return s;
  }
}

/** Blend one colourized effect plane into `dst` at the plane's coverage.
 *  `out = out·(1−α) + blend(out, colour)·α`; against a transparent backdrop a
 *  multiply degrades to plain over (the mode only applies where content exists
 *  below — otherwise a shadow on empty space vanishes). */
function blendEffectPlane(dst: Uint8ClampedArray, src: Uint8ClampedArray, mode: BlendMode | undefined): void {
  if (!mode || mode === 'normal') { overInPlace(dst, src); return; }
  const nonSep = mode === 'color' || mode === 'hue' || mode === 'saturation' || mode === 'luminosity';
  const bd: [number, number, number] = [0, 0, 0];
  const sr: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < dst.length; i += 4) {
    const a = src[i + 3] / 255;
    if (a <= 0) continue;
    const below = dst[i + 3] / 255;
    const plain = below <= 0 && mode === 'multiply';
    if (nonSep) {
      if (plain) { overInPlace(dst, src); continue; }
      bd[0] = dst[i] / 255; bd[1] = dst[i + 1] / 255; bd[2] = dst[i + 2] / 255;
      sr[0] = src[i] / 255; sr[1] = src[i + 1] / 255; sr[2] = src[i + 2] / 255;
      const c = blendColorMode(bd, sr);
      for (let k = 0; k < 3; k++) {
        const backdrop = dst[i + k];
        dst[i + k] = backdrop * (1 - a) + Math.max(0, Math.min(255, c[k] * 255)) * a;
      }
    } else {
      for (let k = 0; k < 3; k++) {
        const backdrop = dst[i + k];
        const source = src[i + k];
        const blended = plain ? source : separable255(mode, backdrop, source);
        dst[i + k] = backdrop * (1 - a) + blended * a;
      }
    }
    dst[i + 3] = Math.max(dst[i + 3], src[i + 3]);
  }
}

interface PlaneEffect {
  plane: Float32Array;
  color: [number, number, number];
  opacity: number;
  /** Per-pixel RGB (plane.length × 3), overriding `color` when present —
   *  used by gradient overlay, whose color varies across the layer. */
  colors?: Uint8Array;
  /** Blend the effect colour into the backdrop with this mode at the plane's
   *  coverage (bevel highlights screen, shadows multiply — PS's own modes,
   *  which the Shading section can override per side). */
  blend?: BlendMode;
  /** Paint without clipping the coverage to the layer's alpha — bevel maps
   *  that straddle the edge (outer styles, emboss pairs) carry their own
   *  region logic and must reach past the silhouette. */
  raw?: boolean;
}

export interface EffectsSplit {
  /** base with the interior (over) effects applied — composits normally */
  base: Uint8ClampedArray;
  /** colorized under-effects (shadow, outer glow, outer stroke, outer-bevel
   *  shading): each blends against the DOCUMENT backdrop with its mode at
   *  composite time — a screen glow must lighten what sits below the layer,
   *  which a private layer buffer cannot see. Order = paint order. */
  under: Array<{ buf: Uint8ClampedArray; blend?: BlendMode }>;
}

/**
 * Renders the effects stack for one layer's flattened pixels, split into the
 * layer body (base + interior effects) and the colorized under-effects that
 * the compositor must blend against the real backdrop.
 */
export function applyEffectsSplit(
  base: Uint8ClampedArray,
  W: number,
  H: number,
  effects: LayerEffects,
  pattern?: { data: Uint8ClampedArray; width: number; height: number },
): EffectsSplit {
  const on = (e?: { enabled?: boolean }): boolean => !!e && e.enabled !== false;
  // PS colour overlay replaces the fill's colour inside the silhouette at the
  // effect's opacity — the layer's own alpha is UNTOUCHED (a 50%-alpha pixel
  // becomes the overlay colour at 50% alpha; stacking it as a semi-
  // transparent paint instead squares alpha into the colour and unions the
  // alpha upward — measured against psd-tools, which matches PS's stored
  // preview). Recolour first so every downstream consumer (silhouette-based
  // bevels, glows) sees the overlay as the layer's colour, like PS.
  let px = base;
  if (on(effects.colorOverlay)) {
    const e = effects.colorOverlay!;
    const c = e.color;
    px = new Uint8ClampedArray(base);
    for (let i = 0; i < px.length; i += 4) {
      px[i] += (c[0] - px[i]) * e.opacity;
      px[i + 1] += (c[1] - px[i + 1]) * e.opacity;
      px[i + 2] += (c[2] - px[i + 2]) * e.opacity;
    }
  }
  const sil = alphaPlaneOf(px);
  const under: PlaneEffect[] = [];
  const over: PlaneEffect[] = [];

  if (on(effects.shadow)) {
    const e = effects.shadow!;
    const rad = (e.angle * Math.PI) / 180;
    const plane = alphaPlaneOf(px);
    blurPlane(plane, W, H, e.blur);
    const shifted = offsetPlane(plane, W, H, Math.round(Math.cos(rad) * e.distance), -Math.round(Math.sin(rad) * e.distance));
    under.push({ plane: shifted, color: e.color, opacity: e.opacity });
  }
  const glowMapPlane = (e: {
    size: number;
    spread?: number;
    technique?: 'softer' | 'precise';
    contour?: Array<{ x: number; y: number }>;
    range?: number;
    source?: 'edge' | 'center';
  }, inner: boolean): Float32Array => {
    const spread = e.spread ?? 0;
    const m: Float32Array = (e.technique ?? 'softer') === 'precise'
      ? (() => {
          // coverage falls linearly from 0.5 at the edge to 0 at size+1 px
          // (centre to centre), solid within the spread/choke
          const d = inner ? distInsidePlane(sil, W, H) : distOutsidePlane(sil, W, H);
          const solid = e.size * spread;
          const soft = Math.max(1e-3, e.size + 1 - solid);
          const out = new Float32Array(sil.length);
          for (let i = 0; i < out.length; i++) {
            const dd = d[i] + 0.5;
            out[i] = dd <= solid ? 255 : 255 * 0.5 * clamp(1 - (dd - solid) / soft, 0, 1);
          }
          return out;
        })()
      : (() => {
          // softer: spread is whole-pixel dilation, the blur keeps the rest.
          // The inverted plane is 255 beyond the layer's rect, so the blur
          // must extend it with 255 rather than with zero.
          const src = new Float32Array(sil.length);
          for (let i = 0; i < src.length; i++) src[i] = inner ? 255 - sil[i] : sil[i];
          const out = dilatePlane(src, W, H, Math.round(e.size * spread));
          tentBlur(out, W, H, e.size * (1 - spread), inner ? 255 : 0);
          return out;
        })();
    const lut = glowLut(e.contour, e.range ?? 0.5);
    if (lut) planeLut(m, lut);
    // a centre-source inner glow is the inverse of the edge glow, taken after
    // the contour and Range (measured: exactly 1 − the edge glow)
    if (inner && (e.source ?? 'edge') === 'center') {
      for (let i = 0; i < m.length; i++) m[i] = 255 - m[i];
    }
    if (inner) {
      for (let i = 0; i < m.length; i++) m[i] = Math.min(m[i], sil[i]);
    }
    return m;
  };
  if (on(effects.outerGlow)) {
    const e = effects.outerGlow!;
    const plane = glowMapPlane(e, false);
    if (e.gradient) {
      // a gradient runs ALONG the glow: strength v colours with the gradient
      // at 1−v (first stop hugs the edge), opaque from range² on
      const gain = 1 / clamp(e.range ?? 0.5, 0.01, 1) ** 2;
      const colors = new Uint8Array(sil.length * 3);
      const strength = new Float32Array(sil.length);
      for (let p = 0; p < sil.length; p++) {
        strength[p] = Math.min(255 * gain * plane[p] / 255, 255);
        const [r, g, b] = sampleStops(e.gradient.stops, 1 - plane[p] / 255);
        colors[p * 3] = r;
        colors[p * 3 + 1] = g;
        colors[p * 3 + 2] = b;
      }
      under.push({ plane: strength, color: e.gradient.stops[0].color, opacity: e.opacity, colors });
    } else {
      under.push({ plane, color: e.color, opacity: e.opacity, blend: e.blend === 'normal' ? undefined : 'screen' });
    }
  }
  if (on(effects.stroke) && !effects.stroke!.inside) {
    const e = effects.stroke!;
    // a center stroke's inner half paints OVER the layer (below, next to the
    // inside stroke) — only its outer half slides beneath it
    const band = strokeBand(sil, W, H, e.size, e.position === 'center' ? 'center-out' : e.position ?? 'outside');
    under.push({ plane: band, color: e.color, opacity: e.opacity });
  }

  // colour overlay is applied up front by the recolour at the top of this
  // function, before anything else reads the pixels
  if (on(effects.gradientOverlay)) {
    const e = effects.gradientOverlay!;
    // gradient axis across the layer bounds: 0° runs left→right
    const rad = (e.angle * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = -Math.sin(rad);
    const extent = W * Math.abs(ux) + H * Math.abs(uy);
    const cx = W / 2;
    const cy = H / 2;
    const colors = new Uint8Array(sil.length * 3);
    // v11: per-stop opacity scales the plane (colorize reads plane × opacity
    // as the alpha) — identity until a stop carries `a`
    const fade = e.stops.some((st) => st.a !== undefined && st.a < 1);
    const plane = fade ? new Float32Array(sil.length) : sil;
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        const t = extent > 0 ? clamp(((x - cx) * ux + (y - cy) * uy) / extent + 0.5, 0, 1) : 0;
        const [r, g, b] = sampleStops(e.stops, t);
        const p3 = p * 3;
        colors[p3] = r;
        colors[p3 + 1] = g;
        colors[p3 + 2] = b;
        if (fade) plane[p] = sil[p] * sampleStopsAlpha(e.stops, t);
      }
    }
    over.push({ plane, color: e.stops[0].color, opacity: e.opacity, colors });
  }
  if (on(effects.patternOverlay) && pattern) {
    // PS pattern overlay, psd-tools' measured semantics (their composite
    // sits at 0.13 from PS's own re-save): the tile RESIZES to
    // int(dims × scale) with bilinear, then tiles 1:1 from the layer
    // rect's origin — the descriptor's phase/align play no part in the
    // rendered output. Nearest point sampling of the unscaled tile left
    // the downscaled texture aliased (corpus 我超勇猛 background ±10)
    const e = effects.patternOverlay!;
    const s = Math.max(0.05, e.scale / 100);
    const pw = Math.max(1, pattern.width);
    const ph = Math.max(1, pattern.height);
    // bilinear resize to the scaled dims (dst-center mapping, wrap-sampled)
    const tw = Math.max(1, Math.trunc(pw * s));
    const th = Math.max(1, Math.trunc(ph * s));
    const tile = new Uint8Array(tw * th * 4);
    // PIL's bilinear (psd-tools resizes through it) CLAMPS at the source
    // edges — wrap-sampling left a wrong-value line at every tile seam
    const texel = (tx: number, ty: number): [number, number, number] => {
      const si = ((((ty % ph) + ph) % ph) * pw + (((tx % pw) + pw) % pw)) * 4;
      return [pattern.data[si], pattern.data[si + 1], pattern.data[si + 2]];
    };
    for (let ty = 0; ty < th; ty++) {
      const sy = (ty + 0.5) * (ph / th) - 0.5;
      const y0 = Math.floor(sy);
      const ky = sy - y0;
      const yc0 = Math.max(0, Math.min(ph - 1, y0));
      const yc1 = Math.max(0, Math.min(ph - 1, y0 + 1));
      for (let tx = 0; tx < tw; tx++) {
        const sx = (tx + 0.5) * (pw / tw) - 0.5;
        const x0 = Math.floor(sx);
        const kx = sx - x0;
        const xc0 = Math.max(0, Math.min(pw - 1, x0));
        const xc1 = Math.max(0, Math.min(pw - 1, x0 + 1));
        const c00 = texel(xc0, yc0), c10 = texel(xc1, yc0), c01 = texel(xc0, yc1), c11 = texel(xc1, yc1);
        const ti = (ty * tw + tx) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const top = c00[ch] + (c10[ch] - c00[ch]) * kx;
          const bot = c01[ch] + (c11[ch] - c01[ch]) * kx;
          tile[ti + ch] = Math.round(top + (bot - top) * ky);
        }
      }
    }
    const colors = new Uint8Array(sil.length * 3);
    for (let y = 0; y < H; y++) {
      throwIfCancelled();
      const ty = ((y % th) + th) % th;
      for (let x = 0; x < W; x++) {
        const tx = ((x % tw) + tw) % tw;
        const si = (ty * tw + tx) * 4;
        const p3 = (y * W + x) * 3;
        colors[p3] = tile[si];
        colors[p3 + 1] = tile[si + 1];
        colors[p3 + 2] = tile[si + 2];
      }
    }
    over.push({ plane: sil, color: [0, 0, 0], opacity: e.opacity, colors, blend: e.blend === 'normal' || e.blend === undefined ? undefined : e.blend });
  }
  if (on(effects.satin)) {
    // two tent-blurred copies offset toward and away from the light, their
    // difference: glossy bands across the interior, run through the contour's
    // far-end curve. Photoshop draws Distance 0 as 1 px, not as cancellation.
    const e = effects.satin!;
    const rad = (e.angle * Math.PI) / 180;
    const dist = Math.max(1, e.distance);
    const dx = Math.round(-Math.cos(rad) * dist);
    const dy = -Math.round(Math.sin(rad) * dist);
    // shift FIRST, then tent — at corners the two orders differ (blur-then-shift
    // bleeds the corner into the band and halves its strength)
    const offA = offsetPlane(alphaPlaneOf(px), W, H, dx, dy);
    const offB = offsetPlane(alphaPlaneOf(px), W, H, -dx, -dy);
    tentBlur(offA, W, H, Math.max(1, e.blur));
    tentBlur(offB, W, H, Math.max(1, e.blur));
    const bands = new Float32Array(sil.length);
    for (let i = 0; i < bands.length; i++) bands[i] = clamp(Math.abs(offA[i] - offB[i]), 0, 255);
    const lut = satinLut(e.contour);
    if (lut) planeLut(bands, lut);
    // Photoshop inverts the contour's OUTPUT (measured: satin-inverted with a
    // symmetric arch fills the flats full-strength, which invert-before-LUT zeroes)
    if (e.invert) {
      for (let i = 0; i < bands.length; i++) bands[i] = 255 - bands[i];
    }
    for (let i = 0; i < bands.length; i++) bands[i] = Math.min(bands[i], sil[i]);
    over.push({ plane: bands, color: e.color, opacity: e.opacity, blend: e.blend === 'normal' ? undefined : e.blend });
  }
  if (on(effects.innerGlow)) {
    const e = effects.innerGlow!;
    const plane = glowMapPlane(e, true);
    if (e.gradient) {
      const gain = 1 / clamp(e.range ?? 0.5, 0.01, 1) ** 2;
      const colors = new Uint8Array(sil.length * 3);
      const strength = new Float32Array(sil.length);
      for (let p = 0; p < sil.length; p++) {
        strength[p] = Math.min(255 * gain * plane[p] / 255, 255);
        const [r, g, b] = sampleStops(e.gradient.stops, 1 - plane[p] / 255);
        colors[p * 3] = r;
        colors[p * 3 + 1] = g;
        colors[p * 3 + 2] = b;
      }
      over.push({ plane: strength, color: e.gradient.stops[0].color, opacity: e.opacity, colors });
    } else {
      over.push({ plane, color: e.color, opacity: e.opacity, blend: e.blend === 'normal' ? undefined : 'screen' });
    }
  }
  if (on(effects.innerShadow)) {
    const e = effects.innerShadow!;
    const rad = (e.angle * Math.PI) / 180;
    const occ = alphaPlaneOf(px);
    blurPlane(occ, W, H, e.blur);
    const shifted = offsetPlane(occ, W, H, Math.round(Math.cos(rad) * e.distance), -Math.round(Math.sin(rad) * e.distance));
    for (let i = 0; i < shifted.length; i++) shifted[i] = clamp(sil[i] - shifted[i], 0, 255); // inside, unoccluded
    over.push({ plane: shifted, color: e.color, opacity: e.opacity });
  }
  // Photoshop's interior stack paints the inside stroke UNDER the bevel
  // (photocraft composite: interior → strokes → bevel) — the stroke emboss
  // shades on top of the stroke band, so painting the stroke after the bevel
  // planes erased it (corpus bevel-stroke-emboss-*: the band read flat).
  if (on(effects.stroke) && (effects.stroke!.inside || effects.stroke!.position === 'center')) {
    const e = effects.stroke!;
    const band = strokeBand(sil, W, H, e.size, e.inside && e.position !== 'center' ? 'inside' : 'center-in');
    over.push({ plane: band, color: e.color, opacity: e.opacity });
  }
  if (on(effects.bevelEmboss)) {
    // Photoshop's bevel: a height field (smooth = tent-blurred shape, chisel =
    // linear ramps of the distance to the edge), gradient → surface normal,
    // Lambertian dot with a light vector at azimuth × ALTITUDE, split into
    // highlight/shadow by the light's elevation, the gloss contour run through
    // each, painted screen/multiply. Stroke emboss bevels the stroke band.
    const e = effects.bevelEmboss!;
    const rad = (e.angle * Math.PI) / 180;
    const alt = ((e.altitude ?? 30) * Math.PI) / 180;
    // Shading section: Photoshop lets each side pick its own mode and opacity
    // (the corpus has a bevel with a Normal-mode highlight and a Color-mode
    // shadow at 60/90), so neither is fixed to screen/multiply
    const hiBlend = e.highlightBlend ?? 'screen';
    const shBlend = e.shadowBlend ?? 'multiply';
    const hiOp = e.highlightOpacity ?? e.opacity;
    const shOp = e.shadowOpacity ?? e.opacity;
    // stroke emboss: the height field is the SILHOUETTE's outer ramp — the
    // stroke band only masks where it paints (measured: the left band reads a
    // constant screen while the top band rises toward the edge — the
    // tent-of-silhouette slopes, not a hill standing on the band)
    let field = sil;
    let regionInside = sil;
    let strokePaint: 'inner' | 'outer' | 'both' | undefined;
    if (e.style === 'stroke' && on(effects.stroke)) {
      const st = effects.stroke!;
      const pos = st.position ?? (st.inside ? 'inside' : 'outside');
      regionInside = strokeBand(sil, W, H, st.size, pos);
      strokePaint = pos === 'inside' ? 'inner' : pos === 'center' ? 'both' : 'outer';
      // A/B'd (2026-11-04, corpus): the height field is the SILHOUETTE's
      // chisel ramp — forcing the smooth tent read 7.70 and the band itself
      // as the shape read 12.35/7.09 (vs 4.40) on
      // bevel-stroke-emboss-center-stroke-chisel-soft; the remaining band
      // residual is a multi-effect confound, not the height model
    }
    const isEmbossPair = e.style === 'emboss' || e.style === 'pillow';
    const paint: 'inner' | 'outer' | 'both' = strokePaint ?? (e.style === 'outer' ? 'outer' : isEmbossPair ? 'both' : 'inner');
    const size = Math.max(1, e.size);
    // emboss styles straddle the edge with half the size, rounded up
    const width = Math.max(1, isEmbossPair ? Math.ceil(size / 2) : size);
    const sign = e.direction === 'down' ? -1 : 1;
    const smooth = (e.technique ?? 'smooth') === 'smooth';
    // a bevel rises depth × width/2 px (smooth: the tent's slope; chisel: the
    // ramp's constant slope over size/2)
    const depthScale = (e.depth / 100) * (smooth ? width : size / 2) * sign;
    const chiselSoft = e.technique === 'chiselSoft' ? Math.max(1, size / 4) : 0;
    // height field in 0..255
    let height: Float32Array;
    if (smooth) {
      height = field.slice();
      tentBlur(height, W, H, width);
    } else {
      const sharp = sharpEdges(field, W, H);
      const din = bevelDistInside(field, W, H, sharp, size);
      const dout = bevelDistOutside(field, W, H, sharp, size);
      height = new Float32Array(field.length);
      const soft = chiselSoft > 0;
      for (let i = 0; i < height.length; i++) height[i] = 255 * bevelChiselH(paint, size, din[i], dout[i], soft);
      // inner/outer Chisel Soft are not blurred (facets equal Chisel Hard's
      // across a straight edge); emboss styles keep the blur — and the
      // stroke emboss keeps it too (A/B'd 2026-11-04: skipping it there
      // read 4.74 vs 4.40 on bevel-stroke-emboss-center-stroke-chisel-soft)
      if (soft && paint === 'both') tentBlur(height, W, H, chiselSoft);
    }
    // the Contour element remaps the height profile itself. Range is the
    // input WINDOW on the tent height: input = (h − (1−range)) / range —
    // the default 0.5 is the classic 2h−1 renormalization, 1.0 reads the
    // raw height (measured on the corpus: sweeping the window over
    // bevel-inner-contour-double-ring-aa-r70 bottoms out exactly at the
    // file's own Range 0.7, 13.2 → 3.2, with a clean V; a v/range output
    // stretch instead had made bevels half as wide as Photoshop's).
    // Where fields from two edges overlap (thin strokes) the tent never
    // reaches its plateau — that residual is the one still-open part.
    if (e.contour && e.contour.length >= 2) {
      const cl = contourSplineLut(e.contour);
      if (smooth) {
        const r = e.contourRange ?? 0.5;
        const lo = 1 - r;
        for (let i = 0; i < height.length; i++) height[i] = lutAt(cl, clamp((height[i] / 255 - lo) / r, 0, 1));
      } else {
        planeLut(height, cl);
      }
    }
    if ((e.soften ?? 0) >= 1) tentBlur(height, W, H, e.soften!);
    // gloss contour: the Shading section's curve, applied to hi and sh after
    // the split (linear = identity)
    const glossLut = e.glossContour && e.glossContour.length >= 2 ? contourSplineLut(e.glossContour) : null;
    // light unit vector: azimuth × altitude (screen y grows downward)
    const lvx = Math.cos(rad) * Math.cos(alt);
    const lvy = -Math.sin(rad) * Math.cos(alt);
    const lvz = Math.sin(alt);
    const se = Math.sin(alt);
    // a pixel is on the bevel where its height is raised; emboss styles also
    // shade the last pixel past the blur's reach, as do outer chisel ramps
    const reachPast = paint === 'both' || (paint === 'outer' && !smooth);
    const hAt = (x: number, y: number): number => (x < 0 || y < 0 || x >= W || y >= H ? 0 : height[y * W + x] / 255);
    const H_EPS = 1 / 2550;
    const onBevel = (x: number, y: number): boolean =>
      hAt(x, y) > H_EPS
      || (reachPast && (hAt(x + 1, y) > H_EPS || hAt(x - 1, y) > H_EPS || hAt(x, y + 1) > H_EPS || hAt(x, y - 1) > H_EPS));
    const shadeInto = (depth: number, regionKind: 0 | 1): { hi: Float32Array; sh: Float32Array } => {
      const hi = new Float32Array(field.length);
      const sh = new Float32Array(field.length);
      const eHi = Math.max(1e-3, 1 - se);
      const eSh = Math.max(1e-3, se);
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const gx = (hAt(x + 1, y) - hAt(x - 1, y)) * 0.5 * depth;
          const gy = (hAt(x, y + 1) - hAt(x, y - 1)) * 0.5 * depth;
          const len = Math.sqrt(gx * gx + gy * gy + 1);
          const shade = (-gx * lvx - gy * lvy + lvz) / len;
          const k = shade - se;
          // region 0: inside, scaled by the shape's alpha; region 1: under the
          // layer's edge and outside it (the pixel is partly covered or off the
          // shape, on the bevel). Stroke emboss always paints inside the STROKE
          // BAND — the height field is the silhouette's ramp, which reaches
          // past the band's outer edge and must not be drawn there (the
          // corpus' outside-stroke bevel leaves the page white beyond it).
          const region = strokePaint !== undefined || regionKind === 0
            ? regionInside[i] / 255
            : (field[i] / 255 < 1 - INSIDE_EPS && onBevel(x, y) ? 1 : 0);
          // Photoshop keeps ONE signed shading map with 128 = neutral and runs
          // the gloss contour as a LUT over it — not over the highlight and
          // shadow separately. The flat interior sits at exactly 128, so a
          // curve whose mid-point is not neutral tints the whole interior:
          // ramp_peak(128)=255 lifts it to full highlight, double_ring(128)=40
          // drops it to 68% shadow (both measured on the corpus). The region
          // mask multiplies the split result, never the LUT's input.
          const v = k > 0
            ? 128 + clamp(k / eHi, 0, 1) * 127
            : 128 - clamp(-k / eSh, 0, 1) * 128;
          const m = glossLut ? lutAt(glossLut, clamp(v, 0, 255) / 255) : v;
          if (m > 128) hi[i] = ((m - 128) / 127) * region * 255;
          else sh[i] = ((128 - m) / 128) * region * 255;
        }
      }
      return { hi, sh };
    };
    if (paint === 'inner' || paint === 'outer') {
      const { hi, sh } = shadeInto(depthScale, paint === 'outer' ? 1 : 0);
      if (paint === 'outer') {
        // outer bevels (and outside-stroke emboss) shade OUTSIDE the
        // silhouette — the stroke band lies beyond the layer's alpha, so these
        // must blend against the stroke and the document backdrop, never clip
        under.push({ plane: sh, color: e.shadowColor, opacity: shOp, blend: shBlend, raw: true });
        under.push({ plane: hi, color: e.highlightColor, opacity: hiOp, blend: hiBlend, raw: true });
      } else {
        over.push({ plane: hi, color: e.highlightColor, opacity: hiOp, blend: hiBlend, raw: strokePaint !== undefined });
        over.push({ plane: sh, color: e.shadowColor, opacity: shOp, blend: shBlend, raw: strokePaint !== undefined });
      }
    } else {
      // emboss pairs: the inside half (× the shape's alpha) blends with the
      // layer's own pixels; the outside half (under the edge and beyond it)
      // must blend against the document backdrop — a screen highlight over a
      // white page stays white, which the private layer buffer cannot show
      const inside = shadeInto(depthScale, 0);
      const outer = shadeInto(e.style === 'pillow' ? -depthScale : depthScale, 1);
      under.push({ plane: outer.sh, color: e.shadowColor, opacity: shOp, blend: shBlend, raw: true });
      under.push({ plane: outer.hi, color: e.highlightColor, opacity: hiOp, blend: hiBlend, raw: true });
      over.push({ plane: inside.hi, color: e.highlightColor, opacity: hiOp, blend: hiBlend, raw: true });
      over.push({ plane: inside.sh, color: e.shadowColor, opacity: shOp, blend: shBlend, raw: true });
    }
  }
  const out = new Uint8ClampedArray(base.length);
  const tmp = new Uint8ClampedArray(base.length);
  const blendInPlace = blendEffectPlane;
  const underOut: EffectsSplit['under'] = under.map(u => {
    const buf = new Uint8ClampedArray(base.length);
    colorize(u.plane, u.color, u.opacity, buf, u.colors);
    return { buf, blend: u.blend };
  });
  overInPlace(out, px);
  const baseAlpha = sil; // alpha is never touched above
  for (const o of over) {
    const clipped = o.raw ? o.plane : new Float32Array(o.plane.length);
    if (!o.raw) {
      for (let i = 0; i < o.plane.length; i++) clipped[i] = Math.min(o.plane[i], baseAlpha[i]);
    }
    colorize(clipped, o.color, o.opacity, tmp, o.colors);
    blendInPlace(out, tmp, o.blend);
  }
  return { base: out, under: underOut };
}

/**
 * Renders the effects stack for one layer's flattened pixels. Returns a new
 * RGBA buffer: [shadow / outer glow / outer stroke] → base →
 * [color overlay / inner shadow / inner glow / inner stroke, clipped to base].
 * The under-effects blend against this buffer alone — callers that composite
 * over a real backdrop should use {@link applyEffectsSplit} instead.
 */
export function applyEffects(
  base: Uint8ClampedArray,
  W: number,
  H: number,
  effects: LayerEffects,
  pattern?: { data: Uint8ClampedArray; width: number; height: number },
): Uint8ClampedArray {
  const { base: withOver, under } = applyEffectsSplit(base, W, H, effects, pattern);
  if (!under.length) return withOver;
  // replicate the split composition against the private buffer
  const out = new Uint8ClampedArray(base.length);
  const blendInPlace = blendEffectPlane;
  for (const u of under) blendInPlace(out, u.buf, u.blend);
  overInPlace(out, withOver);
  return out;
}
