/**
 * Color Replacement brush — recolour pixels similar to a sampled colour with
 * a non-separable blend (Hue/Saturation/Color/Luminosity) against the
 * replacement colour. Shared dual-target kernel (no DOM, no node APIs): the
 * editor's interactive tool and the strokePath op both stamp through here.
 *
 * Behaviour follows the Photoshop tool (spec cross-checked against a
 * clean-room implementation): Chebyshev RGB distance against the sampled
 * colour, soft falloff over the last quarter of the tolerance, optional
 * 4-connected contiguity from the dab centre, and matching against the
 * PRE-STROKE pixels so earlier dabs of the same stroke still count as the
 * sampled colour. Alpha is untouched (only hue/sat/lum move).
 */
import { RasterStore, TILE, tileCoordsFor, tileKey } from './tiles.js';

export type ReplaceMode = 'hue' | 'saturation' | 'color' | 'luminosity';
export type ReplaceSampling = 'continuous' | 'once' | 'background';
export type ReplaceLimits = 'contiguous' | 'discontiguous' | 'find-edges';

export interface ReplaceSettings {
  mode: ReplaceMode;
  sampling: ReplaceSampling;
  limits: ReplaceLimits;
  /** 0..1 — max per-channel RGB distance that still matches (default 0.3) */
  tolerance: number;
  antiAlias: boolean;
  /** the replacement colour (the brush's foreground) */
  color: [number, number, number];
  /** the background swatch for sampling 'background' */
  background: [number, number, number];
}

export const DEFAULT_REPLACE: ReplaceSettings = {
  mode: 'color',
  sampling: 'continuous',
  limits: 'contiguous',
  tolerance: 0.3,
  antiAlias: true,
  color: [255, 0, 0],
  background: [255, 255, 255],
};

// ---- W3C non-separable blends (pure, deterministic across targets) -------
// The compositor routes its layer blends through Canvas2D operators; the
// brush needs the math inline.

const lum = (c: Float64Array): number => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

function clipColor(c: Float64Array): void {
  const l = lum(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  if (n < 0) {
    for (let i = 0; i < 3; i++) c[i] = l + ((c[i] - l) * l) / (l - n);
  } else if (x > 1) {
    for (let i = 0; i < 3; i++) c[i] = l + ((c[i] - l) * (1 - l)) / (x - l);
  }
}

function setLum(c: Float64Array, l: number): void {
  const d = l - lum(c);
  for (let i = 0; i < 3; i++) c[i] += d;
  clipColor(c);
}

/** Saturation = max − min (chroma); setSat keeps the components' order. */
function setSat(c: Float64Array, s: number): void {
  // indices of min/mid/max, then Cmin→0, Cmid→s·Cmid'…, Cmax→s per the spec
  const order = [0, 1, 2].sort((a, b) => c[a] - c[b]);
  const [lo, mid, hi] = order;
  if (c[hi] > c[lo]) {
    c[mid] = ((c[mid] - c[lo]) * s) / (c[hi] - c[lo]);
    c[hi] = s;
  } else {
    c[mid] = 0;
    c[hi] = 0;
  }
  c[lo] = 0;
}

const sat = (c: Float64Array): number => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);

/** One non-separable blend: `mode` over backdrop `cb` with source `cs`
 *  (0..1 floats; returns fresh components, inputs untouched). */
export function blendNonseparable(mode: ReplaceMode, cb: Float64Array, cs: Float64Array): Float64Array {
  const out = new Float64Array(3);
  switch (mode) {
    case 'hue': {
      for (let i = 0; i < 3; i++) out[i] = cs[i];
      setSat(out, sat(cb));
      setLum(out, lum(cb));
      return out;
    }
    case 'saturation': {
      for (let i = 0; i < 3; i++) out[i] = cb[i];
      setSat(out, sat(cs));
      setLum(out, lum(cb));
      return out;
    }
    case 'color': {
      for (let i = 0; i < 3; i++) out[i] = cs[i];
      setLum(out, lum(cb));
      return out;
    }
    case 'luminosity': {
      for (let i = 0; i < 3; i++) out[i] = cb[i];
      setLum(out, lum(cs));
      return out;
    }
  }
}

// ---- the stroke state + one dab -------------------------------------------

export interface ReplaceStroke {
  settings: ReplaceSettings;
  /** the raster as it was BEFORE the stroke (full-canvas straight RGBA) —
   *  both sampling and tolerance matching read this, never the live tiles */
  pre: Uint8ClampedArray;
  preW: number;
  /** 'once' sampling caches the first dab's sample here */
  once: [number, number, number] | null;
  /** tip params in layer-local px */
  radius: number;
  hardness: number;
  /** pressure × opacity folded in by the caller */
  alphaScale: number;
  /** selection mask in the same frame as the tile coords, or null */
  selLocal: Uint8Array | null;
}

/** Chebyshev RGB distance, 0..1. */
const dist = (pre: Uint8ClampedArray, i: number, s: [number, number, number]): number =>
  Math.max(
    Math.abs(pre[i] / 255 - s[0]),
    Math.abs(pre[i + 1] / 255 - s[1]),
    Math.abs(pre[i + 2] / 255 - s[2]),
  );

/** One dab at layer-local (cx, cy): sample, build the match weights,
 *  flood-fill contiguity, then blend matching pixels toward the replacement
 *  through the tip falloff. Tiles mutate in place; the caller captures
 *  history. */
export function replaceStamp(store: RasterStore, st: ReplaceStroke, cx: number, cy: number): void {
  const { settings: rs } = st;
  const W = store.width;
  const H = store.height;
  const r = st.radius;
  const core = Math.min(1, Math.max(0, st.hardness)) * r;

  // sampling — always from the PRE-stroke buffer
  let sampled: [number, number, number];
  if (rs.sampling === 'background') {
    sampled = [rs.background[0] / 255, rs.background[1] / 255, rs.background[2] / 255];
  } else {
    const px = Math.min(W - 1, Math.max(0, Math.floor(cx)));
    const py = Math.min(H - 1, Math.max(0, Math.floor(cy)));
    const i = (py * st.preW + px) * 4;
    if (rs.sampling === 'once' && st.once) {
      sampled = st.once;
    } else {
      sampled = [st.pre[i] / 255, st.pre[i + 1] / 255, st.pre[i + 2] / 255];
      if (rs.sampling === 'once') st.once = sampled;
    }
  }

  const tol = Math.min(1, Math.max(0, rs.tolerance));
  const soft = rs.antiAlias && rs.limits !== 'find-edges';
  const matchW = (d: number): number => {
    if (d > tol) return 0;
    if (soft && tol > 0) return Math.min(1, Math.max(0, (tol - d) / (tol * 0.25)));
    return 1;
  };

  // match weights over the dab's clipped bbox
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(W, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(H, Math.ceil(cy + r));
  if (x1 <= x0 || y1 <= y0) return;
  const bw = x1 - x0;
  const bh = y1 - y0;
  const weight = new Float32Array(bw * bh);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d >= r) continue;
      const i = (y * st.preW + x) * 4;
      if (st.pre[i + 3] <= 0) continue;
      weight[(y - y0) * bw + (x - x0)] = matchW(dist(st.pre, i, sampled));
    }
  }

  // contiguity: 4-connected flood fill from the (clamped) dab centre
  if (rs.limits !== 'discontiguous') {
    const keep = new Uint8Array(bw * bh);
    const sx = Math.min(bw - 1, Math.max(0, Math.floor(cx) - x0));
    const sy = Math.min(bh - 1, Math.max(0, Math.floor(cy) - y0));
    const si = sy * bw + sx;
    if (weight[si] > 0) {
      const stack: number[] = [si];
      keep[si] = 1;
      while (stack.length) {
        const i = stack.pop()!;
        const x = i % bw;
        const y = (i / bw) | 0;
        const visit = (j: number): void => {
          if (!keep[j] && weight[j] > 0) {
            keep[j] = 1;
            stack.push(j);
          }
        };
        if (x > 0) visit(i - 1);
        if (x + 1 < bw) visit(i + 1);
        if (y > 0) visit(i - bw);
        if (y + 1 < bh) visit(i + bw);
      }
    }
    for (let i = 0; i < weight.length; i++) if (!keep[i]) weight[i] = 0;
  }

  const cb = new Float64Array(3);
  const cs = new Float64Array(3);
  cs[0] = rs.color[0] / 255;
  cs[1] = rs.color[1] / 255;
  cs[2] = rs.color[2] / 255;

  for (const [tx, ty] of tileCoordsFor(x0, y0, x1, y1)) {
    if (tx < 0 || ty < 0 || tx * TILE >= W || ty * TILE >= H) continue;
    const key = tileKey(tx, ty);
    const dest = store.tiles.get(key) ?? store.tile(tx, ty);
    for (let y = Math.max(y0, ty * TILE); y < Math.min(y1, ty * TILE + TILE); y++) {
      for (let x = Math.max(x0, tx * TILE); x < Math.min(x1, tx * TILE + TILE); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d >= r) continue;
        let a = d <= core ? 1 : 1 - (d - core) / Math.max(r - core, 0.5);
        a *= st.alphaScale;
        const w = weight[(y - y0) * bw + (x - x0)];
        const k = a * w;
        if (k <= 0.004) continue;
        if (st.selLocal && st.selLocal[y * W + x] < 8) continue;
        const di = (y % TILE) * TILE * 4 + (x % TILE) * 4;
        cb[0] = dest[di] / 255;
        cb[1] = dest[di + 1] / 255;
        cb[2] = dest[di + 2] / 255;
        const o = blendNonseparable(rs.mode, cb, cs);
        dest[di] = (cb[0] + (o[0] - cb[0]) * k) * 255;
        dest[di + 1] = (cb[1] + (o[1] - cb[1]) * k) * 255;
        dest[di + 2] = (cb[2] + (o[2] - cb[2]) * k) * 255;
        // alpha untouched — only hue/sat/lum move
      }
    }
  }
}
