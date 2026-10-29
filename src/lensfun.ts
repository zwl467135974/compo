/**
 * Per-lens profile correction over the bundled lensfun database — the
 * distortion/TCA/vignetting calibration for 1250+ lenses, interpolated at
 * the shot's focal length and applied by backward resampling (r is
 * normalized to the half-diagonal, lensfun's convention).
 *
 * Models (lensfun):
 * - distortion ptlens: r_d = a·r³ + b·r² + c·r + 1; poly3: r_d = 1 + k1·r³;
 *   poly5: r_d = 1 + k1·r² + k2·r⁴. Correcting an image evaluates the
 *   polynomial at the OUTPUT radius and samples the source there — no
 *   numerical inversion needed.
 * - TCA poly3: per-channel r' = vr·r + br·r³ (red), vb·r + bb·r³ (blue).
 * - Vignette pa: factor = 1 + k1·r² + k2·r⁴ + k3·r⁶; correcting divides.
 */
import { LENS_DB, type LensDbEntry } from './lens-data.js';

export interface LensProfile {
  entry: LensDbEntry;
  distortion?: number[]; // model-specific coeffs, interpolated at focal
  tca?: number[];        // [vr, vb, br, bb] interpolated
  vignette?: number[];   // [k1, k2, k3] interpolated
}

/** Linear interpolation of one calibrated row-set at `focal`. */
function interpAt(rows: number[][] | undefined, focal: number): number[] | null {
  if (!rows?.length) return null;
  if (rows.length === 1) return rows[0].slice(1);
  if (focal <= rows[0][0]) return rows[0].slice(1);
  const last = rows[rows.length - 1];
  if (focal >= last[0]) return last.slice(1);
  for (let i = 1; i < rows.length; i++) {
    if (focal <= rows[i][0]) {
      const a = rows[i - 1];
      const b = rows[i];
      const t = (focal - a[0]) / (b[0] - a[0]);
      return a.slice(1).map((v, k) => v + (b[k + 1] - v) * t);
    }
  }
  return last.slice(1);
}

/** Case-insensitive fuzzy lookup by maker/model (substring either way). */
export function findLens(query: string, maker?: string): LensDbEntry[] {
  const q = query.trim().toLowerCase();
  const mk = maker?.trim().toLowerCase();
  return LENS_DB.lenses.filter((l) => {
    if (mk && !l.m.toLowerCase().includes(mk)) return false;
    const n = l.n.toLowerCase();
    return n === q || n.includes(q) || q.includes(n);
  });
}

/** The profile for `model` at `focal` (nearest-range clamped). Null when
 *  no calibrated lens matches. */
export function profileAt(model: string, focal: number, maker?: string): LensProfile | null {
  const hits = findLens(model, maker);
  const entry = hits[0];
  if (!entry) return null;
  return {
    entry,
    distortion: interpAt(entry.d, focal) ?? undefined,
    tca: interpAt(entry.t, focal) ?? undefined,
    vignette: interpAt(entry.v, focal) ?? undefined,
  };
}

const evalDistortion = (coeffs: number[], r: number): number => {
  const model = coeffs[0];
  if (model === 0) return coeffs[1] * r ** 3 + coeffs[2] * r ** 2 + coeffs[3] * r + 1;
  if (model === 1) return 1 + coeffs[1] * r ** 3;
  return 1 + coeffs[1] * r ** 2 + coeffs[2] * r ** 4;
};

const bilinear = (d: Uint8ClampedArray, W: number, H: number, x: number, y: number, ch: number): number => {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const at = (xx: number, yy: number): number => {
    const cx = Math.min(W - 1, Math.max(0, xx));
    const cy = Math.min(H - 1, Math.max(0, yy));
    return d[(cy * W + cx) * 4 + ch];
  };
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy)
    + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
};

/** Applies the profile's corrections to a straight-RGBA buffer in place.
 *  `parts` gates which corrections run (all by default). */
export function applyLensProfileRGBA(
  data: Uint8ClampedArray,
  W: number,
  H: number,
  p: LensProfile,
  parts: { distortion?: boolean; tca?: boolean; vignette?: boolean } = {},
): void {
  const wantDist = parts.distortion !== false;
  const wantTca = parts.tca !== false;
  const wantVig = parts.vignette !== false;
  const cx = W / 2;
  const cy = H / 2;
  const halfDiag = Math.hypot(cx, cy);

  if (wantVig && p.vignette) {
    const [k1, k2, k3] = p.vignette;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / halfDiag;
        const f = 1 + k1 * r * r + k2 * r ** 4 + k3 * r ** 6;
        const g = f > 0.05 ? 1 / f : 20;
        const i = (y * W + x) * 4;
        data[i] *= g;
        data[i + 1] *= g;
        data[i + 2] *= g;
      }
    }
  }
  if (wantDist && p.distortion) {
    const src = new Uint8ClampedArray(data);
    const co = p.distortion;
    for (let y = 0; y < H; y++) {
      const dy = y + 0.5 - cy;
      for (let x = 0; x < W; x++) {
        const dx = x + 0.5 - cx;
        const r = Math.hypot(dx, dy) / halfDiag;
        const rd = evalDistortion(co, r) || 1;
        const s = rd / (r || 1);
        const i = (y * W + x) * 4;
        data[i] = bilinear(src, W, H, cx + dx * s - 0.5, cy + dy * s - 0.5, 0);
        data[i + 1] = bilinear(src, W, H, cx + dx * s - 0.5, cy + dy * s - 0.5, 1);
        data[i + 2] = bilinear(src, W, H, cx + dx * s - 0.5, cy + dy * s - 0.5, 2);
      }
    }
  }
  if (wantTca && p.tca) {
    const [vr, vb, br, bb] = p.tca;
    const src = new Uint8ClampedArray(data);
    for (let y = 0; y < H; y++) {
      const dy = y + 0.5 - cy;
      for (let x = 0; x < W; x++) {
        const dx = x + 0.5 - cx;
        const r = Math.hypot(dx, dy) / halfDiag;
        const r3 = r * r * r;
        const sr = (vr * r + br * r3) / (r || 1);
        const sb = (vb * r + bb * r3) / (r || 1);
        const i = (y * W + x) * 4;
        data[i] = bilinear(src, W, H, cx + dx * sr - 0.5, cy + dy * sr - 0.5, 0);
        data[i + 2] = bilinear(src, W, H, cx + dx * sb - 0.5, cy + dy * sb - 0.5, 2);
      }
    }
  }
}
