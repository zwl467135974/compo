/**
 * Background Eraser — PS's edge-aware eraser: each dab samples the colour
 * under its centre (or the stroke's first sample, or the background swatch)
 * and erases pixels matching it within `tolerance`, through the shared brush
 * coverage. Matching is the colour-replacement kernel's machinery (Chebyshev
 * distance on the PRE-stroke pixels, soft falloff over the tolerance's last
 * quarter, optional 4-connected contiguity from the dab centre) — the soft
 * falloff IS the edge preservation: an anti-aliased boundary carries the
 * background partially, so it erases partially and the subject's edge
 * survives proportionally. Optional foreground protection zeroes matches
 * within tolerance of the foreground swatch (a protected pixel breaks the
 * contiguity flood, like any unmatched pixel). The write is the eraser's
 * (stroke.ts render): alpha and RGB scale together. Dual-target: mirrored
 * formula-for-formula in engine-rs/src/stroke.rs erase_stamp.
 */
import { RasterStore, TILE, tileCoordsFor, tileKey } from './tiles.js';

export type EraseSampling = 'continuous' | 'once' | 'background';
export type EraseLimits = 'contiguous' | 'discontiguous';

export interface EraseSettings {
  sampling: EraseSampling;
  limits: EraseLimits;
  /** 0..1 — max per-channel RGB distance that still erases (PS default 50%) */
  tolerance: number;
  antiAlias: boolean;
  /** the protected foreground swatch (PS's Protect Foreground Color) */
  color: [number, number, number];
  protectForeground: boolean;
  /** the background swatch for sampling 'background' */
  background: [number, number, number];
}

export interface EraseStroke {
  settings: EraseSettings;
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

/** Chebyshev RGB distance against one index of `px`, 0..1. */
const dist = (px: Uint8ClampedArray, i: number, s: [number, number, number]): number =>
  Math.max(
    Math.abs(px[i] / 255 - s[0]),
    Math.abs(px[i + 1] / 255 - s[1]),
    Math.abs(px[i + 2] / 255 - s[2]),
  );

/** One dab at layer-local (cx, cy): sample, build the match weights, flood
 *  contiguity, then erase matching pixels through the tip falloff. Tiles
 *  mutate in place; the caller captures history. */
export function eraseStamp(store: RasterStore, st: EraseStroke, cx: number, cy: number): void {
  const rs = st.settings;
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
  const matchW = (d: number): number => {
    if (d > tol) return 0;
    if (rs.antiAlias && tol > 0) return Math.min(1, Math.max(0, (tol - d) / (tol * 0.25)));
    return 1;
  };

  // match weights over the dab's clipped bbox; foreground protection zeroes
  // its matches before the flood, so protected pixels break contiguity too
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
      let w = matchW(dist(st.pre, i, sampled));
      if (w > 0 && rs.protectForeground) {
        const fg = [rs.color[0] / 255, rs.color[1] / 255, rs.color[2] / 255] as [number, number, number];
        if (dist(st.pre, i, fg) <= tol) w = 0;
      }
      weight[(y - y0) * bw + (x - x0)] = w;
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

  for (const [tx, ty] of tileCoordsFor(x0, y0, x1, y1)) {
    if (tx < 0 || ty < 0 || tx * TILE >= W || ty * TILE >= H) continue;
    const key = tileKey(tx, ty);
    const dest = store.tiles.get(key) ?? store.tile(tx, ty);
    for (let y = Math.max(y0, ty * TILE); y < Math.min(y1, ty * TILE + TILE); y++) {
      for (let x = Math.max(x0, tx * TILE); x < Math.min(x1, ty * TILE + TILE); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d >= r) continue;
        let a = d <= core ? 1 : 1 - (d - core) / Math.max(r - core, 0.5);
        a *= st.alphaScale;
        const w = weight[(y - y0) * bw + (x - x0)];
        const k = a * w;
        if (k <= 0.004) continue;
        if (st.selLocal && st.selLocal[y * W + x] < 8) continue;
        const di = (y % TILE) * TILE * 4 + (x % TILE) * 4;
        // the eraser's write: alpha and RGB scale together (stroke.ts render)
        if (k >= 0.9995) {
          dest[di] = dest[di + 1] = dest[di + 2] = dest[di + 3] = 0;
          continue;
        }
        const ba = dest[di + 3] / 255;
        const na = ba * (1 - k);
        if (ba > 0) {
          const kk = na / ba;
          dest[di] = dest[di] * kk;
          dest[di + 1] = dest[di + 1] * kk;
          dest[di + 2] = dest[di + 2] * kk;
        } else {
          dest[di] = dest[di + 1] = dest[di + 2] = 0;
        }
        dest[di + 3] = na * 255;
      }
    }
  }
}
