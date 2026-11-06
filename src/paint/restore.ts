/**
 * Aligned source stamp — the History Brush's dab math, shared by the
 * editor's interactive tool and the strokePath op's 'stamp' tool: brush
 * coverage blends pixels from a source raster (the document's state at a
 * chosen history step, or any project image) straight onto the layer, 1:1
 * aligned. Modes: 'normal' (source-over, alpha included) plus the four
 * W3C non-separable blends (hue/saturation/color/luminosity — colour-only,
 * alpha untouched). No DOM, no node APIs.
 */
import { RasterStore, TILE, tileCoordsFor, tileKey } from './tiles.js';
import { blendNonseparable, ReplaceMode } from './replace.js';

export type RestoreMode = 'normal' | ReplaceMode;

export interface RestoreStroke {
  /** the pixel source, full-canvas straight RGBA in the layer-local frame */
  src: Uint8ClampedArray;
  srcW: number;
  mode: RestoreMode;
  /** tip params in layer-local px */
  radius: number;
  hardness: number;
  /** pressure × opacity folded in by the caller */
  alphaScale: number;
  /** selection mask in the same frame as the tile coords, or null */
  selLocal: Uint8Array | null;
  /** art-history gate (PS's art history brush): paint only where the
   *  CURRENT pixel differs from the source by more than this Chebyshev
   *  distance 0..1 — full above it, none below ¾ of it; absent/0 paints
   *  anywhere (the plain history brush) */
  tolerance?: number;
}

/** The art-history gate: full paint where the Chebyshev difference exceeds
 *  the tolerance, none below ¾ of it (tolerance 0 paints anywhere). */
export function diffGate(d: number, tol: number): number {
  if (tol <= 0) return 1;
  const w = (d - tol * 0.75) / (tol * 0.25);
  return w <= 0 ? 0 : w >= 1 ? 1 : w;
}

/** One dab at layer-local (cx, cy): blends the source pixel under each
 *  covered pixel through the tip falloff. Tiles mutate in place; the caller
 *  captures history. */
export function restoreStamp(store: RasterStore, st: RestoreStroke, cx: number, cy: number): void {
  const W = store.width;
  const H = store.height;
  const r = st.radius;
  const core = Math.min(1, Math.max(0, st.hardness)) * r;
  const cb = new Float64Array(3);
  const cs = new Float64Array(3);

  for (const [tx, ty] of tileCoordsFor(cx - r, cy - r, cx + r, cy + r)) {
    if (tx < 0 || ty < 0 || tx * TILE >= W || ty * TILE >= H) continue;
    const key = tileKey(tx, ty);
    const dest = store.tiles.get(key) ?? store.tile(tx, ty);
    for (let py = Math.max(0, Math.floor(cy - r - ty * TILE)); py < Math.min(TILE, Math.ceil(cy + r - ty * TILE)); py++) {
      for (let px = Math.max(0, Math.floor(cx - r - tx * TILE)); px < Math.min(TILE, Math.ceil(cx + r - tx * TILE)); px++) {
        const x = tx * TILE + px;
        const y = ty * TILE + py;
        if (x >= W || y >= H) continue;
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d >= r) continue;
        let a = d <= core ? 1 : 1 - (d - core) / Math.max(r - core, 0.5);
        a *= st.alphaScale;
        const si = (y * st.srcW + x) * 4;
        if (si + 3 >= st.src.length) continue;
        const di = (py * TILE + px) * 4;
        if (st.tolerance !== undefined) {
          // art-history gating: compare the CURRENT pixel against the source
          const dg = Math.max(
            Math.abs(dest[di] / 255 - st.src[si] / 255),
            Math.abs(dest[di + 1] / 255 - st.src[si + 1] / 255),
            Math.abs(dest[di + 2] / 255 - st.src[si + 2] / 255),
          );
          a *= diffGate(dg, st.tolerance);
        }
        if (a <= 0.004) continue;
        if (st.selLocal && st.selLocal[y * W + x] < 8) continue;
        if (st.mode === 'normal') {
          // source-over through the coverage — the clone stamp's blend
          const ba = dest[di + 3] / 255;
          const na = a + ba * (1 - a);
          if (na > 0) {
            dest[di] = (st.src[si] * a + dest[di] * ba * (1 - a)) / na;
            dest[di + 1] = (st.src[si + 1] * a + dest[di + 1] * ba * (1 - a)) / na;
            dest[di + 2] = (st.src[si + 2] * a + dest[di + 2] * ba * (1 - a)) / na;
          }
          dest[di + 3] = na * 255;
        } else {
          // colour-only: the non-separable blend toward the SOURCE pixel
          cb[0] = dest[di] / 255;
          cb[1] = dest[di + 1] / 255;
          cb[2] = dest[di + 2] / 255;
          cs[0] = st.src[si] / 255;
          cs[1] = st.src[si + 1] / 255;
          cs[2] = st.src[si + 2] / 255;
          const o = blendNonseparable(st.mode, cb, cs);
          dest[di] = (cb[0] + (o[0] - cb[0]) * a) * 255;
          dest[di + 1] = (cb[1] + (o[1] - cb[1]) * a) * 255;
          dest[di + 2] = (cb[2] + (o[2] - cb[2]) * a) * 255;
        }
      }
    }
  }
}
