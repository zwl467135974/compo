/**
 * Deep compositor — the float-domain layer walk for documents that carry
 * deep pixels (16-bit PNG / EXR layers). Pure TypeScript, shared verbatim
 * by Node and the editor, so cross-target parity holds by construction:
 * the 8-bit canvas path (compose.ts) is untouched and stays bit-identical
 * on 8-bit documents; deep documents never touch canvas compositing.
 *
 * Semantics mirror renderSubtree: groups are pass-through (a masked group
 * isolates onto a scratch first), clipping chains contribute coverage,
 * live masks gate alpha, adjustment layers remap color with opacity × mask
 * luma strength. Differences by design, ports of Compositor's deep model:
 *   - adjustments over deep data run through the probe trick (run8) at
 *     ~16-bit precision; exposure is exact in linear light and HDR planes
 *     run normalize → op → restore so >1 ratios survive 0..1-bound kernels
 *   - layer effects render on the dithered 8-bit copy and come back as
 *     float — effects pass through 8 bits on the way (as they do in the
 *     reference for blend modes without deep surfaces)
 *   - transforms resample with Catmull-Rom bicubic in straight-alpha float
 */
import type { Layer, Manifest, Adjustment } from './types.js';
import { applyAdjustment, pointFloatFn, pixelHueDeg, hueInRange, prng, nlmPass, nlmIntegral, nlmBoxSum } from './adjustments.js';
import { deepColorOp } from './deep-color.js';
import { throwIfCancelled } from './cancel.js';
import { progressiveBlurPlane, boxBlur3Plane, motionBlurPlane, sharpenPlane } from './pblur.js';
import { wavePlane } from './paint/wave.js';
import { blendIfGate } from './compose.js';
import { crtLutFor, crtLookup, crtStatistics, type CrtSettings, type CrtStats } from './crt.js';
import { crtShadowsApplyFloat } from './crt-shadows.js';
import { applyEffects } from './effects.js';
import { drawWithTransform, hasPixels, type AssetMap, type ComposePlatform, type Ctx2D, type DrawableImage } from './compose.js';
import {

  applyExposureDeep, ditherQuantize, hdrNormalize, hdrRestore, planeIsHdr, run8, srgbLinear, srgbEncoded,
} from './deepcore.js';


/** denoise-nlm at float — the 8-bit kernel's machinery (planes carry the
 *  byte-scale straightened samples, h² scales ×1e6 identically, the
 *  shift-(0,0) weight keeps accW alive); the strength mix folds post-arm. */
function nlmDenoiseF(plane: Float32Array, W: number, H: number, hY: number, hC: number, detail: number): void {
  const n = W * H;
  const yP = new Float64Array(n), cbP = new Float64Array(n), crP = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    if ((p & 8191) === 0) throwIfCancelled();
    const i = p * 4;
    const a = plane[i + 3];
    const r = a > 0 ? (plane[i] / a) * 255 : 0;
    const g = a > 0 ? (plane[i + 1] / a) * 255 : 0;
    const b = a > 0 ? (plane[i + 2] / a) * 255 : 0;
    const y = 299 * r + 587 * g + 114 * b;
    yP[p] = y;
    cbP[p] = 1000 * b - y;
    crP[p] = 1000 * r - y;
  }
  const yO = nlmPass([yP], W, H, hY * hY * 1e6 * detail)[0];
  let cbO: Float64Array<ArrayBufferLike> = cbP, crO: Float64Array<ArrayBufferLike> = crP;
  if (hC > 0) {
    const co = nlmPass([cbP, crP], W, H, hC * hC * 1e6 * detail);
    cbO = co[0]; crO = co[1];
  }
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const a = plane[i + 3];
    if (!(a > 0)) continue;
    const y = yO[p], cb = cbO[p], cr = crO[p];
    const r = Math.min(255, Math.max(0, (y + cr) / 1000));
    const b2 = Math.min(255, Math.max(0, (y + cb) / 1000));
    const g = Math.min(255, Math.max(0, (587 * y - 299 * cr - 114 * cb) / 587000));
    plane[i] = (r / 255) * a;
    plane[i + 1] = (g / 255) * a;
    plane[i + 2] = (b2 / 255) * a;
  }
}

/** The pointwise remainder (vignette / lens-vignette / defringe / dither /
 *  scanlines / tonal-contrast) at float — each the 8-bit kernel's same
 *  expressions on the premultiplied plane, strength folded post-arm as
 *  always. Gain-raising ops clamp RGB to the pixel's alpha (the premultiplied
 *  invariant); pure shrinks stay in range and clamp nothing. lens-vignette
 *  is a correction, unclipped like exposure in the 32-bit domain; dither's
 *  perturbation rides the plane's own 0..1 scale (the 8-bit kernel's
 *  t·255·strength on bytes is the same t·strength here). */
function pointwiseFloat(plane: Float32Array, W: number, H: number, adj: Adjustment): void {
  const n = W * H;
  switch (adj.type) {
    case 'vignette': {
      const cx = W / 2, cy = H / 2;
      const maxR = Math.sqrt(cx * cx + cy * cy);
      const inner = (1 - adj.feather) * maxR;
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        for (let x = 0; x < W; x++) {
          const p = (y * W + x) * 4;
          const r = Math.sqrt((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2);
          const t = r <= inner ? 0 : Math.min(1, (r - inner) / Math.max(1, maxR - inner));
          const k = 1 - t * t * adj.amount;
          for (let ch = 0; ch < 3; ch++) plane[p + ch] *= k;
        }
      }
      return;
    }
    case 'lens-vignette': {
      if (adj.amount === 0 || W < 1 || H < 1) return;
      const hw = W / 2, hh = H / 2;
      const halfDiag = Math.hypot(hw, hh);
      const reach = 1 + (50 - adj.midpoint) / 100;
      const mag = Math.pow(Math.abs(adj.amount) / 100, 1.15) * 1.98;
      const sign = adj.amount > 0 ? 1 : -1;
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        const dy = y + 0.5 - hh;
        for (let x = 0; x < W; x++) {
          const dx = x + 0.5 - hw;
          const distance = Math.hypot(dx, dy) / halfDiag * reach;
          const k = Math.pow(2, sign * mag * Math.pow(distance, 4.3));
          const p = (y * W + x) * 4;
          for (let ch = 0; ch < 3; ch++) plane[p + ch] *= k;
        }
      }
      return;
    }
    case 'defringe': {
      const pAmt = adj.purpleAmount / 100, gAmt = adj.greenAmount / 100;
      if (pAmt <= 0 && gAmt <= 0) return;
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        const a = plane[p + 3];
        if (!(a > 0)) continue;
        const rn = plane[p] / a, gn = plane[p + 1] / a, bn = plane[p + 2] / a;
        const max = Math.max(rn, gn, bn);
        const chroma = max - Math.min(rn, gn, bn);
        if (chroma < 1e-6) continue;
        const hue = pixelHueDeg(rn, gn, bn);
        let reduce = 0;
        if (pAmt > 0 && hueInRange(hue, adj.purpleHueLow, adj.purpleHueHigh)) reduce = Math.max(reduce, pAmt);
        if (gAmt > 0 && hueInRange(hue, adj.greenHueLow, adj.greenHueHigh)) reduce = Math.max(reduce, gAmt);
        if (reduce <= 0) continue;
        const lum = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
        const factor = 1 - reduce * (chroma / max);
        for (let ch = 0; ch < 3; ch++) {
          const v = plane[p + ch] / a;
          const o = lum + (v - lum) * factor;
          plane[p + ch] = (o < 0 ? 0 : o > 1 ? 1 : o) * a;
        }
      }
      return;
    }
    case 'dither': {
      const d = adj.matrix === 'bayer2' ? 2 : adj.matrix === 'bayer4' ? 4 : 8;
      const bayer = (size: number): number[] => {
        if (size === 1) return [0];
        const sub = bayer(size / 2);
        const out: number[] = [];
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const q = sub[y % (size / 2) * (size / 2) + x % (size / 2)] * 4;
            const ox = x < size / 2 ? 0 : 1;
            const oy = y < size / 2 ? 0 : 1;
            out.push(q + (oy * 2 + ox === 0 ? 0 : oy * 2 + ox === 3 ? 3 : oy * 2 + ox === 1 ? 2 : 1));
          }
        }
        return out;
      };
      const mat = bayer(d);
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        for (let x = 0; x < W; x++) {
          const p = (y * W + x) * 4;
          const t = (mat[(y % d) * d + (x % d)] + 0.5) / (d * d) - 0.5;
          for (let ch = 0; ch < 3; ch++) plane[p + ch] += t * adj.strength;
        }
      }
      return;
    }
    case 'scanlines': {
      for (let y = 0; y < H; y++) {
        if ((y % adj.spacing) >= adj.thickness) continue;
        throwIfCancelled();
        const k = 1 - adj.opacity;
        for (let x = 0; x < W; x++) {
          const p = (y * W + x) * 4;
          for (let ch = 0; ch < 3; ch++) plane[p + ch] *= k;
        }
      }
      return;
    }
    case 'tonal-contrast': {
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        const a = plane[p + 3];
        if (!(a > 0)) continue;
        const luma = (0.2126 * (plane[p] / a) + 0.7152 * (plane[p + 1] / a) + 0.0722 * (plane[p + 2] / a)) * 255;
        const wh = luma < 85 ? (85 - luma) / 85 : 0;
        const wm = 1 - Math.abs(luma - 128) / 85 > 0 ? 1 - Math.abs(luma - 128) / 85 : 0;
        const ws = luma > 170 ? (luma - 170) / 85 : 0;
        const gain = 1 + (adj.highlight / 100) * wh + (adj.mid / 100) * wm + (adj.shadow / 100) * ws;
        for (let ch = 0; ch < 3; ch++) {
          const v = (plane[p + ch] / a) * gain;
          plane[p + ch] = (v < 0 ? 0 : v > 1 ? 1 : v) * a;
        }
      }
      return;
    }
    case 'bloom': {
      // bright-pass (straight luma >= threshold) -> the float box blur ->
      // screen-add; the screen op is scale-invariant (1 - (1-d)(1-b) at the
      // plane's 0..1 is the 8-bit kernel's 255 - (255-d)(255-b)/255), and
      // the halo clamps to the pixel's alpha (the premultiplied invariant)
      const bright = new Float32Array(plane.length);
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        const a = plane[p + 3];
        const luma = a > 0
          ? (0.2126 * (plane[p] / a) + 0.7152 * (plane[p + 1] / a) + 0.0722 * (plane[p + 2] / a)) * 255
          : 0;
        if (luma >= adj.threshold) {
          bright[p] = plane[p]; bright[p + 1] = plane[p + 1]; bright[p + 2] = plane[p + 2]; bright[p + 3] = plane[p + 3];
        }
      }
      boxBlur3Plane(bright, W, H, adj.size);
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        const a = plane[p + 3];
        for (let ch = 0; ch < 3; ch++) {
          const screen = 1 - (1 - plane[p + ch]) * (1 - bright[p + ch]);
          const v = plane[p + ch] + (screen - plane[p + ch]) * adj.intensity;
          plane[p + ch] = v < 0 ? 0 : v > a ? a : v;
        }
      }
      return;
    }
    case 'denoise': {
      // 3x3 per-channel median on the plane itself (a rank filter on the
      // premultiplied values, like the blur family's convention)
      const src = plane.slice();
      const win = new Float64Array(9);
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        for (let x = 0; x < W; x++) {
          const p = (y * W + x) * 4;
          if (!(plane[p + 3] > 0)) continue;
          for (let ch = 0; ch < 3; ch++) {
            let m = 0;
            for (let dyy = -1; dyy <= 1; dyy++) {
              const sy = Math.min(H - 1, Math.max(0, y + dyy));
              for (let dxx = -1; dxx <= 1; dxx++) {
                const sx = Math.min(W - 1, Math.max(0, x + dxx));
                win[m++] = src[(sy * W + sx) * 4 + ch];
              }
            }
            for (let j = 1; j < 9; j++) {
              const v = win[j];
              let k2 = j - 1;
              while (k2 >= 0 && win[k2] > v) { win[k2 + 1] = win[k2]; k2--; }
              win[k2 + 1] = v;
            }
            plane[p + ch] = win[4];
          }
        }
      }
      return;
    }
    case 'halftone': {
      // the generator: cell mean luma read off a snapshot, then RGB
      // overwritten with color/background (alpha untouched)
      const size = Math.max(1, Math.round(adj.size));
      const contrast = 1 + Math.min(1, Math.max(-1, (adj.contrast ?? 0) / 100));
      const color = (adj.color ?? ([0, 0, 0] as [number, number, number])).map((v) => v / 255);
      const background = (adj.background ?? ([255, 255, 255] as [number, number, number])).map((v) => v / 255);
      const cols = Math.ceil(W / size);
      const rows = Math.ceil(H / size);
      const luma = new Float32Array(cols * rows);
      const src = plane.slice();
      for (let cy = 0; cy < rows; cy++) {
        for (let cx = 0; cx < cols; cx++) {
          let sum = 0, m = 0;
          for (let y = cy * size; y < Math.min((cy + 1) * size, H); y++) {
            for (let x = cx * size; x < Math.min((cx + 1) * size, W); x++) {
              const p = (y * W + x) * 4;
              const a = src[p + 3];
              const s0 = a > 0 ? src[p] / a : 0;
              const s1 = a > 0 ? src[p + 1] / a : 0;
              const s2 = a > 0 ? src[p + 2] / a : 0;
              sum += 0.2126 * s0 + 0.7152 * s1 + 0.0722 * s2;
              m++;
            }
          }
          const l = m ? sum / m : 1;
          luma[cy * cols + cx] = Math.min(1, Math.max(0, (l - 0.5) * contrast + 0.5));
        }
      }
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        const cy = Math.floor(y / size);
        for (let x = 0; x < W; x++) {
          const cx = Math.floor(x / size);
          const l = luma[cy * cols + cx];
          const p = (y * W + x) * 4;
          for (let ch = 0; ch < 3; ch++) {
            let v: number;
            if (adj.shape === 'line') {
              const t = l * size;
              const dyy = y - cy * size - size / 2;
              v = Math.abs(dyy) * 2 <= t ? 1 : 0;
            } else if (adj.shape === 'dot') {
              const side = l * size;
              const dxx = x - cx * size - size / 2;
              const dyy = y - cy * size - size / 2;
              v = Math.abs(dxx) * 2 <= side && Math.abs(dyy) * 2 <= side ? 1 : 0;
            } else {
              const r = (l * size) / 2;
              const dxx = x - cx * size - (size - 1) / 2;
              const dyy = y - cy * size - (size - 1) / 2;
              v = dxx * dxx + dyy * dyy <= r * r ? 1 : 0;
            }
            plane[p + ch] = v ? color[ch] : background[ch];
          }
        }
      }
      return;
    }
    case 'grain': {
      // the mulberry32 sequence is seed-deterministic and identical per
      // engine; the byte-scale swing (amt·128 on 0..255) rides the plane's
      // own 0..1 (amt·128/255); the noise clamps to the pixel's alpha
      const rand = prng(adj.seed ?? 1);
      const size = Math.max(1, Math.round(adj.size));
      const amt = ((adj.amount / 100) * 128) / 255;
      const cols = Math.ceil(W / size);
      const cells = new Float32Array(cols * Math.ceil(H / size));
      for (let c = 0; c < cells.length; c++) cells[c] = (rand() * 2 - 1) * amt;
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        const cy = Math.floor(y / size);
        for (let x = 0; x < W; x++) {
          const p = (y * W + x) * 4;
          const a = plane[p + 3];
          const nv = cells[cy * cols + Math.floor(x / size)];
          for (let ch = 0; ch < 3; ch++) {
            const v = plane[p + ch] + nv;
            plane[p + ch] = v < 0 ? 0 : v > a ? a : v;
          }
        }
      }
      return;
    }
    case 'add-noise': {
      const rand = prng(adj.seed ?? 1);
      const amt = ((adj.amount / 100) * 128) / 255;
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        const a = plane[p + 3];
        if (adj.monochromatic) {
          const nz = (rand() * 2 - 1) * amt;
          for (let ch = 0; ch < 3; ch++) {
            const v = plane[p + ch] + nz;
            plane[p + ch] = v < 0 ? 0 : v > a ? a : v;
          }
        } else {
          for (let ch = 0; ch < 3; ch++) {
            const nz = (rand() * 2 - 1) * amt;
            const v = plane[p + ch] + nz;
            plane[p + ch] = v < 0 ? 0 : v > a ? a : v;
          }
        }
      }
      return;
    }
    case 'lens-correction': {
      // the radial distortion remap — a bilinear resample of the
      // premultiplied plane (geometry on premultiplied is the correct op)
      const k = (adj.distortion / 100) * 0.35;
      if (k === 0 || W < 2 || H < 2) return;
      const src = plane.slice();
      const cx = W * 0.5;
      const cy = H * 0.5;
      const hd2 = cx * cx + cy * cy;
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        const dy = y + 0.5 - cy;
        for (let x = 0; x < W; x++) {
          const dx = x + 0.5 - cx;
          const scale = 1 - (k * (dx * dx + dy * dy)) / hd2;
          const sx = cx + dx * scale - 0.5;
          const sy = cy + dy * scale - 0.5;
          const x0 = Math.floor(sx);
          const y0 = Math.floor(sy);
          const fx = sx - x0;
          const fy = sy - y0;
          const sums = [0, 0, 0, 0];
          for (let j = 0; j < 2; j++) {
            const row = y0 + j;
            if (row < 0 || row >= H) continue;
            const wy = j ? fy : 1 - fy;
            if (wy === 0) continue;
            for (let i2 = 0; i2 < 2; i2++) {
              const column = x0 + i2;
              if (column < 0 || column >= W) continue;
              const weight = wy * (i2 ? fx : 1 - fx);
              if (weight === 0) continue;
              const si = (row * W + column) * 4;
              for (let c = 0; c < 4; c++) sums[c] += weight * src[si + c];
            }
          }
          const di = (y * W + x) * 4;
          for (let c = 0; c < 4; c++) plane[di + c] = sums[c];
        }
      }
      return;
    }
    case 'chromatic-aberration': {
      // red samples radially inward, blue outward, green untouched
      const strength = (adj.amount / 100) * 0.45;
      if (strength <= 0 || W < 2 || H < 2) return;
      const src = plane.slice();
      const cx = W * 0.5;
      const cy = H * 0.5;
      const maxR = Math.hypot(cx, cy);
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        const dy = y + 0.5 - cy;
        for (let x = 0; x < W; x++) {
          const dx = x + 0.5 - cx;
          const radial = Math.hypot(dx, dy) / maxR;
          const shift = strength * radial * radial * 2.5;
          if (shift < 0.5) continue;
          const p = (y * W + x) * 4;
          const rx = Math.min(W - 1, Math.max(0, Math.round(x - shift)));
          const bx = Math.min(W - 1, Math.max(0, Math.round(x + shift)));
          plane[p] = src[(y * W + rx) * 4];
          plane[p + 2] = src[(y * W + bx) * 4 + 2];
        }
      }
      return;
    }
    case 'rgb-split': {
      // the spectral dispersion march — the 8-bit kernel already accumulates
      // premultiplied-style (colour weighted by alpha), so the plane's own
      // values are the samples; n=14 spectral, m=9 streak taps
      if (adj.amount <= 0 && adj.blur <= 0) return;
      const src = plane.slice();
      const cx = W / 2;
      const cy = H / 2;
      const reach = Math.max(1, Math.min(W, H) / 2);
      const nS = 14;
      const mS = adj.blur > 0 ? 9 : 1;
      const smoothstep = (aa: number, bb: number, x: number): number => {
        const t = Math.max(0, Math.min(1, (x - aa) / (bb - aa)));
        return t * t * (3 - 2 * t);
      };
      for (let y = 0; y < H; y++) {
        throwIfCancelled();
        for (let x = 0; x < W; x++) {
          const jitter = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1;
          let ax = 1;
          let ay = 0;
          if (adj.radial) {
            ax = (x - cx) / reach;
            ay = (y - cy) / reach;
          }
          const sx = ax * adj.amount;
          const sy = ay * adj.amount;
          const kx = ax * adj.blur;
          const ky = ay * adj.blur;
          let cr = 0, cg = 0, cb2 = 0, ar = 0, ag = 0, ab = 0, tr = 0, tg = 0, tb = 0;
          for (let i2 = 0; i2 < nS; i2++) {
            const t = ((i2 + jitter) / nS) * 2 - 1;
            const wr = smoothstep(-0.3, 1, t);
            const wg = 1 - smoothstep(0, 1, Math.abs(t)) + 0.05;
            const wb = smoothstep(-0.3, 1, -t);
            for (let j = 0; j < mS; j++) {
              const u = mS === 1 ? 0 : (j + jitter) / mS - 0.5;
              const xi = x - sx * t - kx * u;
              const yi = y - sy * t - ky * u;
              const xc = xi < 0 ? 0 : xi >= W ? W - 1 : xi | 0;
              const yc = yi < 0 ? 0 : yi >= H ? H - 1 : yi | 0;
              const p = (yc * W + xc) * 4;
              cr += wr * src[p];
              cg += wg * src[p + 1];
              cb2 += wb * src[p + 2];
              ar += wr * src[p + 3];
              ag += wg * src[p + 3];
              ab += wb * src[p + 3];
              tr += wr; tg += wg; tb += wb;
            }
          }
          cr /= tr; cg /= tg; cb2 /= tb; ar /= tr; ag /= tg; ab /= tb;
          const alpha = Math.max(ar, ag, ab);
          const o = (y * W + x) * 4;
          plane[o] = Math.min(cr, alpha);
          plane[o + 1] = Math.min(cg, alpha);
          plane[o + 2] = Math.min(cb2, alpha);
          plane[o + 3] = alpha;
        }
      }
      return;
    }
    default: return;
  }
}


/** A layer's source pixels: straight alpha, sRGB-encoded float (HDR >1).
 *  A row-range decode fills only rows [rowStart, rowEnd) of the original
 *  image — `height` is the STORED row count and the layer mapping reads the
 *  VIRTUAL height (rowEnd ?? height), sampling shifted by rowStart. */
export interface DeepAsset {
  width: number;
  height: number;
  rgba: Float32Array;
  /** a row-range decode: the stored rows start at this row of the ORIGINAL
   *  image, and the layer mapping reads the ORIGINAL full height */
  rowStart?: number;
  virtualHeight?: number;
}

export interface DeepComposeCtx {
  manifest: Manifest;
  assets: AssetMap; // 8-bit drawables (masks, patterns, promoted layers)
  deepAssets: Map<string, DeepAsset>; // by imageFile
  platform: ComposePlatform;
  W: number;
  H: number;
  byId: Map<string, Layer>;
  promoteCache: Map<string, DeepAsset>;
  patternCache?: Map<string, { data: Uint8ClampedArray; width: number; height: number }>;
}

/** Promotes an 8-bit drawable to a DeepAsset (exact — v/255). */
export function promoteDrawable(draw: DrawableImage, ctx: DeepComposeCtx): DeepAsset {
  const cv = ctx.platform.createCanvas(draw.width, draw.height);
  const c = cv.getContext('2d');
  c.drawImage(draw as never, 0, 0);
  const id = c.getImageData(0, 0, draw.width, draw.height);
  const rgba = new Float32Array(draw.width * draw.height * 4);
  for (let i = 0; i < id.data.length; i++) rgba[i] = id.data[i] / 255;
  return { width: draw.width, height: draw.height, rgba };
}

function layerAsset(layer: Layer, ctx: DeepComposeCtx): DeepAsset | null {
  if (layer.kind !== 'image' || !layer.imageFile) return null;
  const deep = ctx.deepAssets.get(layer.imageFile);
  if (deep) return deep;
  const cached = ctx.promoteCache.get(layer.imageFile);
  if (cached) return cached;
  const draw = ctx.assets.get(layer.imageFile);
  if (!draw) return null;
  const promoted = promoteDrawable(draw, ctx);
  ctx.promoteCache.set(layer.imageFile, promoted);
  return promoted;
}

/* ---------- Catmull-Rom resampling ---------- */

function crSample(src: Float32Array, sw: number, sh: number, x: number, y: number, ch: number): number {
  // bicubic (a = -0.5); outside the source = transparent black
  const x0 = Math.floor(x) - 1, y0 = Math.floor(y) - 1;
  const fx = x - (x0 + 1), fy = y - (y0 + 1);
  const wx = [crTap(fx + 1), crTap(fx), crTap(1 - fx), crTap(2 - fx)];
  const wy = [crTap(fy + 1), crTap(fy), crTap(1 - fy), crTap(2 - fy)];
  let acc = 0;
  for (let j = 0; j < 4; j++) {
    const sy = y0 + j;
    if (sy < 0 || sy >= sh) continue;
    let row = 0;
    for (let i = 0; i < 4; i++) {
      const sx = x0 + i;
      if (sx < 0 || sx >= sw) continue;
      row += wx[i] * src[(sy * sw + sx) * 4 + ch];
    }
    acc += wy[j] * row;
  }
  return acc;
}

function crTap(t: number): number {
  const at = Math.abs(t);
  if (at <= 1) return 1.5 * at * at * at - 2.5 * at * at + 1;
  if (at < 2) return -0.5 * at * at * at + 2.5 * at * at - 4 * at + 2;
  return 0;
}

/** Renders a layer's straight-alpha float pixels into a document-size
 *  premultiplied plane (null when the layer has no pixels). */
/** A solid layer's colour over its rectangle — the transform's, or the whole
 *  canvas — premultiplied, by the same inverse-mapping walk a picture takes,
 *  so a rotation or a flip places a colour exactly where it places pixels. */
function flattenSolidDeep(layer: Layer, ctx: DeepComposeCtx): Float32Array | null {
  const { W, H } = ctx;
  const colour = layer.solid?.color ?? [0, 0, 0];
  const t = layer.transform;
  const lw = t?.width ?? W;
  const lh = t?.height ?? H;
  const cx = (t?.x ?? 0) + lw / 2;
  const cy = (t?.y ?? 0) + lh / 2;
  const rot = ((t?.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(-rot), sin = Math.sin(-rot); // inverse rotation
  const fx = t?.flipX ? -1 : 1, fy = t?.flipY ? -1 : 1;
  const corners: Array<[number, number]> = [[-lw / 2, -lh / 2], [lw / 2, -lh / 2], [lw / 2, lh / 2], [-lw / 2, lh / 2]];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const rc = Math.cos(rot), rs = Math.sin(rot);
  for (const [ux, uy] of corners) {
    const dx = ux * rc - uy * rs, dy = ux * rs + uy * rc;
    const px = cx + dx, py = cy + dy;
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  }
  const plane = new Float32Array(W * H * 4);
  const xStart = Math.max(0, Math.floor(minX)), xEnd = Math.min(W - 1, Math.ceil(maxX));
  const yStart = Math.max(0, Math.floor(minY)), yEnd = Math.min(H - 1, Math.ceil(maxY));
  if (xEnd < xStart || yEnd < yStart) return plane;
  const r = colour[0] / 255, g = colour[1] / 255, b = colour[2] / 255;
  for (let y = yStart; y <= yEnd; y++) {
    for (let x = xStart; x <= xEnd; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const lx = (dx * cos - dy * sin) * fx / lw + 0.5;
      const ly = (dx * sin + dy * cos) * fy / lh + 0.5;
      if (lx < 0 || ly < 0 || lx > 1 || ly > 1) continue;
      const p = (y * W + x) * 4;
      plane[p] = r; plane[p + 1] = g; plane[p + 2] = b; plane[p + 3] = 1;
    }
  }
  return plane;
}

export function flattenLayerDeep(layer: Layer, ctx: DeepComposeCtx): Float32Array | null {
  if (layer.kind === 'solid') return flattenSolidDeep(layer, ctx);
  const asset = layerAsset(layer, ctx);
  if (!asset) return null;
  const { W, H } = ctx;
  const t = layer.transform;
  const lw = t?.width ?? asset.width;
  const rowStart = asset.rowStart ?? 0;
  const vh = asset.virtualHeight ?? asset.height; // the virtual (full-image) height
  const lh = t?.height ?? vh;
  const plane = new Float32Array(W * H * 4);
  const rot = ((t?.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(-rot), sin = Math.sin(-rot); // inverse rotation
  const fx = t?.flipX ? -1 : 1, fy = t?.flipY ? -1 : 1;
  const cx = (t?.x ?? 0) + lw / 2, cy = (t?.y ?? 0) + lh / 2;

  // dest bounding box of the rotated rect (clamped to canvas)
  const corners: Array<[number, number]> = [[-lw / 2, -lh / 2], [lw / 2, -lh / 2], [lw / 2, lh / 2], [-lw / 2, lh / 2]];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const rc = Math.cos(rot), rs = Math.sin(rot);
  for (const [ux, uy] of corners) {
    const dx = ux * rc - uy * rs, dy = ux * rs + uy * rc;
    const px = cx + dx, py = cy + dy;
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  }
  const xStart = Math.max(0, Math.floor(minX)), xEnd = Math.min(W - 1, Math.ceil(maxX));
  const yStart = Math.max(0, Math.floor(minY)), yEnd = Math.min(H - 1, Math.ceil(maxY));
  if (xEnd < xStart || yEnd < yStart) return plane;

  const identity = lw === asset.width && lh === vh && rot === 0 && !t?.flipX && !t?.flipY
    && Number.isInteger(t?.x ?? 0) && Number.isInteger(t?.y ?? 0) && rowStart === 0;
  for (let y = yStart; y <= yEnd; y++) {
    for (let x = xStart; x <= xEnd; x++) {
      // dest → layer-local unit square → source pixels (inverse transform)
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const lx = (dx * cos - dy * sin) * fx / lw + 0.5;
      const ly = (dx * sin + dy * cos) * fy / lh + 0.5;
      if (lx < 0 || ly < 0 || lx > 1 || ly > 1) continue;
      const p = (y * W + x) * 4;
      if (identity) {
        const sx = Math.min(asset.width - 1, Math.floor(lx * asset.width));
        const sy = Math.min(asset.height - 1, Math.max(0, Math.floor(ly * vh) - rowStart));
        const s = (sy * asset.width + sx) * 4;
        const a = asset.rgba[s + 3];
        plane[p] = asset.rgba[s] * a;
        plane[p + 1] = asset.rgba[s + 1] * a;
        plane[p + 2] = asset.rgba[s + 2] * a;
        plane[p + 3] = a;
      } else {
        const sx = lx * asset.width - 0.5, sy = ly * vh - rowStart - 0.5;
        const a = crSample(asset.rgba, asset.width, asset.height, sx, sy, 3);
        if (a <= 0) continue;
        plane[p] = Math.max(0, crSample(asset.rgba, asset.width, asset.height, sx, sy, 0)) * a;
        plane[p + 1] = Math.max(0, crSample(asset.rgba, asset.width, asset.height, sx, sy, 1)) * a;
        plane[p + 2] = Math.max(0, crSample(asset.rgba, asset.width, asset.height, sx, sy, 2)) * a;
        plane[p + 3] = Math.min(1, a);
      }
    }
  }
  return plane;
}

/* ---------- blending (W3C, all 24 modes, straight domain) ---------- */

const colorDodge = (d: number, s: number): number => (s >= 1 ? 1 : Math.min(1, d / (1 - s)));
const colorBurn = (d: number, s: number): number => (s <= 0 ? 0 : 1 - Math.min(1, (1 - d) / s));

function blendChannel(mode: string, d: number, s: number): number {
  switch (mode) {
    case 'normal': return s;
    case 'multiply': return d * s;
    case 'screen': return d + s - d * s;
    case 'darken': return Math.min(d, s);
    case 'lighten': return Math.max(d, s);
    case 'difference': return Math.abs(d - s);
    case 'exclusion': return d + s - 2 * d * s;
    case 'overlay': return d <= 0.5 ? 2 * d * s : 1 - 2 * (1 - d) * (1 - s);
    case 'hard-light': return s <= 0.5 ? 2 * d * s : 1 - 2 * (1 - d) * (1 - s);
    case 'soft-light': return d <= 0.5 ? d - (1 - 2 * s) * d * (1 - d) : d + (2 * s - 1) * ((d <= 0.25 ? ((16 * d - 12) * d + 4) * d : Math.sqrt(d)) - d);
    case 'color-dodge': return colorDodge(d, s);
    case 'color-burn': return colorBurn(d, s);
    case 'linear-burn': return Math.max(0, s + d - 1);
    case 'linear-dodge': return Math.min(1, s + d);
    case 'vivid-light': return s <= 0.5 ? colorBurn(d, 2 * s) : colorDodge(d, 2 * s - 1);
    case 'linear-light': return Math.min(1, Math.max(0, 2 * s + d - 1)); // PS/W3C: Cb + 2·Cs − 1
    case 'pin-light': return s <= 0.5 ? Math.min(d, 2 * s) : Math.max(d, 2 * s - 1);
    case 'hard-mix': return (s <= 0.5 ? colorBurn(d, 2 * s) : colorDodge(d, 2 * s - 1)) >= 0.5 ? 1 : 0;
    case 'subtract': return Math.max(0, d - s);
    case 'divide': return s >= 1 ? (d > 0 ? 1 : 0) : Math.min(1, d / (1 - s));
    default: return d; // non-separable handled by the caller
  }
}

/* W3C non-separable blend helpers (Rec.601 luma, per the compositing spec) */
const lum = (r: number, g: number, b: number): number => 0.3 * r + 0.59 * g + 0.11 * b;
function clipColor(r: number, g: number, b: number): [number, number, number] {
  const l = lum(r, g, b);
  const n = Math.min(r, g, b), c = Math.max(r, g, b);
  if (n < 0) { r = l + ((r - l) * l) / (l - n); g = l + ((g - l) * l) / (l - n); b = l + ((b - l) * l) / (l - n); }
  if (c > 1 && c > l) { r = l + ((r - l) * (1 - l)) / (c - l); g = l + ((g - l) * (1 - l)) / (c - l); b = l + ((b - l) * (1 - l)) / (c - l); }
  return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b))];
}
function setLum(r: number, g: number, b: number, l: number): [number, number, number] {
  const d = l - lum(r, g, b);
  return clipColor(r + d, g + d, b + d);
}
function sat(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}
function setSat(r: number, g: number, b: number, s: number): [number, number, number] {
  const out = [r, g, b];
  const idx = [0, 1, 2].sort((a, b2) => out[a] - out[b2]);
  const min = idx[0], mid = idx[1], max = idx[2];
  if (out[max] > out[min]) {
    out[mid] = ((out[mid] - out[min]) * s) / (out[max] - out[min]);
    out[max] = s;
  } else {
    out[mid] = 0;
    out[max] = 0;
  }
  out[min] = 0;
  return [out[0], out[1], out[2]];
}

const NON_SEPARABLE = new Set(['hue', 'saturation', 'color', 'luminosity']);

/** Composites `src` over `dst` (premultiplied planes) with mode and opacity. */
export function blendDeep(dst: Float32Array, src: Float32Array, mode: string, opacity: number, W?: number, blendIf?: Layer['blendIf']): void {
  const nonSep = NON_SEPARABLE.has(mode);
  const whole = mode === 'dissolve' || mode === 'darker-color' || mode === 'lighter-color';
  const hasGates = !!(blendIf?.this || blendIf?.under);
  for (let p = 0; p < dst.length; p += 4) {
    let as = src[p + 3] * opacity;
    const ab = dst[p + 3];
    const ao = as + ab * (1 - as);
    if (ao <= 0) {
      dst[p] = dst[p + 1] = dst[p + 2] = dst[p + 3] = 0;
      continue;
    }
    if (hasGates) {
      // PS Blend If at float: the gates multiply into the effective alpha
      const ch = blendIf!.channel ?? 'gray';
      const chan = (base: number[], i: number): number =>
        ch === 'gray' ? 0.2126 * base[i] + 0.7152 * base[i + 1] + 0.0722 * base[i + 2]
          : ch === 'red' ? base[i] : ch === 'green' ? base[i + 1] : base[i + 2];
      if (blendIf!.this) {
        const sStr = [src[p] / src[p + 3], src[p + 1] / src[p + 3], src[p + 2] / src[p + 3]];
        as *= blendIfGate(chan(sStr, 0) * 255, blendIf!.this);
      }
      if (blendIf!.under) {
        const dStr = [ab > 0 ? dst[p] / ab : 0, ab > 0 ? dst[p + 1] / ab : 0, ab > 0 ? dst[p + 2] / ab : 0];
        as *= blendIfGate(chan(dStr, 0) * 255, blendIf!.under);
      }
    }
    if (whole) {
      // dissolve dithers the effective alpha to 0/1 at the doc-coordinate
      // hash; darker/lighter pick the whole color by channel sums
      const cs = [src[p] / src[p + 3], src[p + 1] / src[p + 3], src[p + 2] / src[p + 3]];
      const cb = [ab > 0 ? dst[p] / ab : 0, ab > 0 ? dst[p + 1] / ab : 0, ab > 0 ? dst[p + 2] / ab : 0];
      if (mode === 'dissolve') {
        const px = p / 4;
        const h = (Math.imul((px % W!) | 0, 0x8da6b343) ^ Math.imul(Math.floor(px / W!) | 0, 0xd8163841) ^ 0x9e3779b9) >>> 0;
        let hh = (h ^ (h >>> 15)) >>> 0;
        hh = Math.imul(hh, 0x2c1b3c6d) >>> 0;
        hh = (hh ^ (hh >>> 12)) >>> 0;
        const keep = (hh & 0xffff) / 65536 < as;
        as = keep ? 1 : 0;
        const col = keep ? cs : (ab > 0 ? cb : [0, 0, 0]);
        const ao2 = as + ab * (1 - as);
        for (let ch = 0; ch < 3; ch++) dst[p + ch] = col[ch] * ao2;
        dst[p + 3] = ao2;
        continue;
      }
      const sumS = cs[0] + cs[1] + cs[2];
      const sumB = cb[0] + cb[1] + cb[2];
      const col = mode === 'darker-color' ? (sumS < sumB ? cs : cb) : (sumS > sumB ? cs : cb);
      for (let ch = 0; ch < 3; ch++) dst[p + ch] = col[ch] * ao;
      dst[p + 3] = ao;
      continue;
    }
    if (nonSep) {
      // unpremultiply by the SOURCE'S OWN alpha (opacity scales coverage,
      // not color), blend in straight space, re-premultiply
      const sa = src[p + 3];
      const cs = [sa > 0 ? src[p] / sa : 0, sa > 0 ? src[p + 1] / sa : 0, sa > 0 ? src[p + 2] / sa : 0];
      const cb = [ab > 0 ? dst[p] / ab : 0, ab > 0 ? dst[p + 1] / ab : 0, ab > 0 ? dst[p + 2] / ab : 0];
      let mixed: [number, number, number];
      switch (mode) {
        case 'hue': mixed = setLum(...setSat(cs[0], cs[1], cs[2], sat(cb[0], cb[1], cb[2])), lum(cb[0], cb[1], cb[2])); break;
        case 'saturation': mixed = setLum(...setSat(cb[0], cb[1], cb[2], sat(cs[0], cs[1], cs[2])), lum(cb[0], cb[1], cb[2])); break;
        case 'color': mixed = setLum(cs[0], cs[1], cs[2], lum(cb[0], cb[1], cb[2])); break;
        default: mixed = setLum(cb[0], cb[1], cb[2], lum(cs[0], cs[1], cs[2])); break;
      }
      for (let ch = 0; ch < 3; ch++) {
        const straight = ((1 - ab) * as * cs[ch] + (1 - as) * ab * cb[ch] + as * ab * mixed[ch]) / ao;
        dst[p + ch] = straight * ao;
      }
    } else {
      const sa = src[p + 3];
      for (let ch = 0; ch < 3; ch++) {
        const cs = sa > 0 ? src[p + ch] / sa : 0;
        const cb = ab > 0 ? dst[p + ch] / ab : 0;
        const b = blendChannel(mode, cb, cs);
        const straight = ((1 - ab) * as * cs + (1 - as) * ab * cb + as * ab * b) / ao;
        dst[p + ch] = straight * ao;
      }
    }
    dst[p + 3] = ao;
  }
}

/* ---------- alpha planes (masks, clipping, live masks) ---------- */

/** Luma plane 0..1 of an 8-bit drawable placed like compose.ts would. */
function drawableLumaPlane(draw: DrawableImage, place: (c: Ctx2D) => void, W: number, H: number, ctx: DeepComposeCtx): Float32Array {
  const cv = ctx.platform.createCanvas(W, H);
  const c = cv.getContext('2d');
  place(c);
  const id = c.getImageData(0, 0, W, H);
  const plane = new Float32Array(W * H);
  for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
    plane[p] = (0.2126 * id.data[i] + 0.7152 * id.data[i + 1] + 0.0722 * id.data[i + 2]) / 255;
  }
  return plane;
}

/** Multiplies a plane's premultiplied pixels by a 0..1 coverage plane. */
function multiplyAlphaPlane(plane: Float32Array, coverage: Float32Array): void {
  for (let p = 0, i = 0; p < coverage.length; p++, i += 4) {
    const cover = coverage[p];
    plane[i] *= cover;
    plane[i + 1] *= cover;
    plane[i + 2] *= cover;
    plane[i + 3] *= cover;
  }
}

/** The layer's raster mask as a coverage plane (white = reveal). */
function maskCoverage(layer: Layer, ctx: DeepComposeCtx): Float32Array | null {
  if (!layer.mask?.enabled) return null;
  const mimg = ctx.assets.get(layer.mask.file);
  if (!mimg) return null;
  if (layer.mask.maskLinked === false && layer.mask.maskPlacement) {
    const mp = layer.mask.maskPlacement;
    return drawableLumaPlane(
      mimg,
      (c) => {
        c.imageSmoothingEnabled = mp.width !== mimg.width || mp.height !== mimg.height;
        c.imageSmoothingQuality = 'high';
        c.drawImage(mimg as never, mp.x, mp.y, mp.width, mp.height);
      },
      ctx.W, ctx.H, ctx,
    );
  }
  return drawableLumaPlane(mimg, (c) => drawWithTransform(c, mimg, layer, mimg.width, mimg.height), ctx.W, ctx.H, ctx);
}

function patternPixelsDeep(effects: Layer['effects'], ctx: DeepComposeCtx): { data: Uint8ClampedArray; width: number; height: number } | undefined {
  const file = effects?.patternOverlay?.patternFile;
  if (!file || effects.patternOverlay?.enabled === false) return undefined;
  const cached = ctx.patternCache?.get(file);
  if (cached) return cached;
  const draw = ctx.assets.get(file);
  if (!draw) return undefined;
  const cv = ctx.platform.createCanvas(draw.width, draw.height);
  const c = cv.getContext('2d');
  c.drawImage(draw as never, 0, 0);
  const id = c.getImageData(0, 0, draw.width, draw.height);
  const pixels = { data: id.data, width: draw.width, height: draw.height };
  if (!ctx.patternCache) ctx.patternCache = new Map();
  ctx.patternCache.set(file, pixels);
  return pixels;
}

/* ---------- effects (8-bit pass-through, then back to float) ---------- */

function applyEffectsToPlane(plane: Float32Array, layer: Layer, ctx: DeepComposeCtx): void {
  if (!layer.effects) return;
  const dithered = ditherQuantize(plane, ctx.W, ctx.H);
  const withFx = applyEffects(dithered, ctx.W, ctx.H, layer.effects, patternPixelsDeep(layer.effects, ctx));
  for (let p = 0; p < plane.length; p += 4) {
    const a = withFx[p + 3] / 255;
    plane[p + 3] = a;
    for (let c = 0; c < 3; c++) plane[p + c] = (withFx[p + c] / 255) * a;
  }
}

/* ---------- adjustment layers ---------- */

/** Applies an adjustment layer to the accumulator plane (alpha untouched). */
export function applyAdjustmentLayerDeep(acc: Float32Array, layer: Layer, ctx: DeepComposeCtx): void {
  if (layer.kind !== 'adjustment' || !layer.adjustment) return;
  const W = ctx.W, H = ctx.H;
  const opacity = layer.opacity ?? 1;
  if (opacity <= 0) return;

  let maskLuma: Float32Array | null = null;
  if (layer.mask?.enabled) {
    const mimg = ctx.assets.get(layer.mask.file);
    if (mimg) {
      maskLuma = drawableLumaPlane(
        mimg,
        (c) => {
          c.imageSmoothingEnabled = mimg.width !== W || mimg.height !== H; // stretch = resample
          c.imageSmoothingQuality = 'high';
          c.drawImage(mimg as never, 0, 0, W, H);
        },
        W, H, ctx,
      );
    }
  }

  const adj = layer.adjustment;
  const docLinear = ctx.manifest.canvas.linear === true;
  const adjusted = new Float32Array(acc); // snapshot
  if (adj.type === 'progressive-blur') {
    // spatial: the masked variable blur runs on the premultiplied plane
    // directly — full float precision, no 8-bit probe round-trip (the probe
    // trick only reconstructs pointwise kernels)
    progressiveBlurPlane(adjusted, W, H, adj);
  } else if (adj.type === 'vignette' || adj.type === 'lens-vignette' || adj.type === 'defringe' || adj.type === 'dither' || adj.type === 'scanlines' || adj.type === 'tonal-contrast' || adj.type === 'bloom' || adj.type === 'denoise' || adj.type === 'halftone' || adj.type === 'grain' || adj.type === 'add-noise' || adj.type === 'lens-correction' || adj.type === 'chromatic-aberration' || adj.type === 'rgb-split') {
    // the pointwise remainder at float (see pointwiseFloat's contract note)
    pointwiseFloat(adjusted, W, H, adj);
  } else if (adj.type === 'denoise-nlm') {
    // the NLM machinery at float — strength sets h, the mix is the layer
    // opacity (the standing rule), preserveDetails damps h on structure,
    // colorNoise scales the chroma pass
    const sn = adj.strength;
    if (sn > 0) {
      const pd = Math.min(100, Math.max(0, adj.preserveDetails ?? 50));
      const cn = Math.min(100, Math.max(0, adj.colorNoise ?? 50));
      const h = 2 + sn;
      nlmDenoiseF(
        adjusted, W, H,
        h, cn > 0 ? h * (0.4 + 2.6 * (cn / 100)) : 0,
        1 - 0.9 * (pd / 100),
      );
    }
  } else if (adj.type === 'wave') {
    // displacement at float — a remap, naturally float (no probe round-trip)
    wavePlane(adjusted, W, H, adj);
  } else if (adj.type === 'gaussian-blur' || adj.type === 'motion-blur' || adj.type === 'sharpen') {
    // the runsAtSixteenBits class (the reference's own classification):
    // spatial kernels that are naturally float, run straight on the
    // premultiplied plane — no 8-bit probe round-trip. All three are
    // linear, so HDR planes need no normalize/restore wrap; sharpen's RGB
    // clamps to the pixel's alpha (the premultiplied invariant)
    if (adj.type === 'gaussian-blur') boxBlur3Plane(adjusted, W, H, adj.radius);
    else if (adj.type === 'motion-blur') motionBlurPlane(adjusted, W, H, adj.angle, adj.distance);
    else sharpenPlane(adjusted, W, H, adj.radius, adj.amount);
  } else if (adj.type === 'exposure') {
    if (docLinear) {
      // the document declares its samples linear (32-bit import): the
      // exposure multiplies the sRGB-decoded value (the corpus rgb32
      // exposure pins the pair; matches the tree path's linear LUTs)
      const k = Math.pow(2, adj.exposure);
      const n = W * H;
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        const a = adjusted[p + 3];
        if (!(a > 0)) continue;
        for (let c = 0; c < 3; c++) {
          adjusted[p + c] = srgbEncoded(srgbLinear(adjusted[p + c] / a) * k) * a;
        }
      }
    } else {
      applyExposureDeep(adjusted, adj.exposure);
    }
  } else if (adj.type === 'camera-raw') {
    // the composed measured-table LUT evaluated at float coordinates — the
    // same 33³ bytes the 8-bit path reads, at full precision; HDR wraps in
    // normalize → LUT → restore so >1 ratios survive the 0..255 tables.
    // Shadows runs as its own adaptive pass between the stages (1.5.3)
    const n = W * H;
    const straight = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const a = adjusted[p + 3];
      for (let c = 0; c < 3; c++) straight[p + c] = a > 0 ? (adjusted[p + c] / a) * 255 : 0;
      straight[p + 3] = a * 255;
    }
    const stats: CrtStats = crtStatistics(straight);
    const amount = (adj as CrtSettings).shadows ?? 0;
    const lut = crtLutFor(adj as CrtSettings, stats, amount !== 0 ? 'beforeShadows' : undefined);
    const scales = planeIsHdr(adjusted) ? hdrNormalize(adjusted, W, H) : null;
    const lutPlane = (which: Uint8Array): void => {
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        const a = adjusted[p + 3];
        if (!(a > 0)) continue;
        const [r, g, b] = crtLookup(which, (adjusted[p] / a) * 255, (adjusted[p + 1] / a) * 255, (adjusted[p + 2] / a) * 255);
        adjusted[p] = (r / 255) * a;
        adjusted[p + 1] = (g / 255) * a;
        adjusted[p + 2] = (b / 255) * a;
      }
    };
    lutPlane(lut);
    if (amount !== 0) {
      crtShadowsApplyFloat(amount, adjusted, W, H);
      lutPlane(crtLutFor(adj as CrtSettings, stats, 'afterShadows'));
    }
    if (scales) hdrRestore(adjusted, W, H, scales);
  } else if (adj.type === 'hue-saturation' || adj.type === 'selective-color' || adj.type === 'black-white' || adj.type === 'photo-filter') {
    // R7's 32-bit float kernels — the same float-direct pass the Rust deep
    // walk has run since R7 (the probe trick quantizes these colour maths)
    deepColorOp(adjusted, adj, docLinear);
  } else if (pointFloatFn(adj)) {
    // depth-preserving: the point kinds evaluate their closed forms at float
    // straight values — no 8-bit probe round-trip (HDR wraps in normalize →
    // kernel → restore so >1 values ride the byte-domain kernels)
    const fn = pointFloatFn(adj)!;
    const scales = planeIsHdr(adjusted) ? hdrNormalize(adjusted, W, H) : null;
    const n = W * H;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const a = adjusted[p + 3];
      if (!(a > 0)) continue;
      const [nr, ng, nb] = fn((adjusted[p] / a) * 255, (adjusted[p + 1] / a) * 255, (adjusted[p + 2] / a) * 255);
      adjusted[p] = (nr / 255) * a;
      adjusted[p + 1] = (ng / 255) * a;
      adjusted[p + 2] = (nb / 255) * a;
    }
    if (scales) hdrRestore(adjusted, W, H, scales);
  } else {
    const hdr = planeIsHdr(adjusted);
    const scales = hdr ? hdrNormalize(adjusted, W, H) : null;
    run8(adjusted, W, H, adj, docLinear);
    if (scales) hdrRestore(adjusted, W, H, scales);
  }

  for (let p = 0, q = 0; p < acc.length; p += 4, q++) {
    const s = opacity * (maskLuma ? maskLuma[q] : 1);
    // alpha follows the adjusted result (blur family redistributes coverage)
    // exactly as the 8-bit path's putImageData does; pointwise ops never
    // touch alpha so this is a no-op for them
    if (s >= 1) {
      acc[p] = adjusted[p];
      acc[p + 1] = adjusted[p + 1];
      acc[p + 2] = adjusted[p + 2];
      acc[p + 3] = adjusted[p + 3];
      continue;
    }
    for (let ch = 0; ch < 3; ch++) acc[p + ch] = acc[p + ch] + (adjusted[p + ch] - acc[p + ch]) * s;
    acc[p + 3] = acc[p + 3] + (adjusted[p + 3] - acc[p + 3]) * s;
  }
}

/* ---------- the walk ---------- */

interface WalkCtx extends DeepComposeCtx {
  memo: Map<string, Float32Array | null>;
}

/** Flattens a layer including effects and clipping chain (memoized). */
function flattenWithDepsDeep(layer: Layer, ctx: WalkCtx, depth = 0): Float32Array | null {
  if (depth > 256) return null;
  const hit = ctx.memo.get(layer.id);
  if (hit !== undefined) return hit;
  ctx.memo.set(layer.id, null); // cycle guard; replaced below

  const base = flattenLayerDeep(layer, ctx);
  let out: Float32Array | null = null;
  if (base) {
    applyEffectsToPlane(base, layer, ctx);
    if (layer.clipTo) {
      const src = ctx.byId.get(layer.clipTo);
      if (src && hasPixels(src)) {
        const srcPlane = flattenWithDepsDeep(src, ctx, depth + 1);
        if (srcPlane) {
          const srcOpacity = src.opacity ?? 1;
          for (let p = 0, i = 3; p < base.length; p += 4, i += 4) {
            const cover = srcPlane[i] * srcOpacity;
            base[i] *= cover;
            base[i - 1] *= cover;
            base[i - 2] *= cover;
            base[i - 3] *= cover;
          }
        } else {
          // no plane = the base has no pixel on canvas = nothing is revealed
          // (skipping the gate here painted the clipped layer in full)
          base.fill(0);
        }
      }
    }
    if (layer.maskSourceId) {
      const src = ctx.byId.get(layer.maskSourceId);
      if (src && hasPixels(src) && src.id !== layer.id) {
        const srcPlane = flattenWithDepsDeep(src, ctx, depth + 1);
        if (!srcPlane) base.fill(0); // a source with no pixel reveals nothing
        if (srcPlane) {
          // premultiplied luma of the source gates alpha (white = reveal)
          for (let p = 0, i = 0; p < base.length; p += 4, i += 4) {
            const gate = (0.2126 * srcPlane[i] + 0.7152 * srcPlane[i + 1] + 0.0722 * srcPlane[i + 2]) * srcPlane[i + 3];
            base[p + 3] *= gate;
            base[p] *= gate;
            base[p + 1] *= gate;
            base[p + 2] *= gate;
          }
        }
      }
    }
    const coverage = maskCoverage(layer, ctx);
    if (coverage) multiplyAlphaPlane(base, coverage);
    out = base;
  }
  ctx.memo.set(layer.id, out);
  return out;
}

function renderSubtreeDeep(acc: Float32Array, ctx: WalkCtx, parentId: string | null, inheritedOpacity: number, depth = 0): void {
  if (depth > 64) return;
  for (const layer of ctx.manifest.layers) {
    throwIfCancelled();
    if (layer.visible === false) continue;
    if ((layer.parentId ?? null) !== parentId) continue;
    if (layer.isGroup === true) {
      const groupOpacity = inheritedOpacity * (layer.opacity ?? 1);
      const mimg = layer.mask?.enabled ? ctx.assets.get(layer.mask.file) : undefined;
      if (!mimg) {
        renderSubtreeDeep(acc, ctx, layer.id, groupOpacity, depth + 1);
        continue;
      }
      const scratch = new Float32Array(ctx.W * ctx.H * 4);
      renderSubtreeDeep(scratch, ctx, layer.id, 1, depth + 1);
      const coverage = drawableLumaPlane(
        mimg,
        (c) => {
          c.imageSmoothingEnabled = mimg.width !== ctx.W || mimg.height !== ctx.H;
          c.imageSmoothingQuality = 'high';
          c.drawImage(mimg as never, 0, 0, ctx.W, ctx.H);
        },
        ctx.W, ctx.H, ctx,
      );
      multiplyAlphaPlane(scratch, coverage);
      blendDeep(acc, scratch, 'normal', groupOpacity, ctx.W);
      continue;
    }
    if (layer.kind === 'adjustment') {
      const eff = inheritedOpacity * (layer.opacity ?? 1);
      if (eff <= 0) continue;
      const mode = layer.blendMode ?? 'normal';
      if (mode === 'normal') {
        if (eff === (layer.opacity ?? 1)) {
          applyAdjustmentLayerDeep(acc, layer, ctx);
        } else {
          applyAdjustmentLayerDeep(acc, { ...layer, opacity: eff }, ctx);
        }
        continue;
      }
      // blended adjustment (PS): adjust a snapshot, blend it back through the
      // mode — same model as the 8-bit path, opacity already baked in
      const backdrop = new Float32Array(acc);
      applyAdjustmentLayerDeep(acc, eff === (layer.opacity ?? 1) ? layer : { ...layer, opacity: eff }, ctx);
      blendDeep(backdrop, acc, mode, 1, ctx.W);
      acc.set(backdrop);
      continue;
    }
    const flat = flattenWithDepsDeep(layer, ctx, depth);
    if (!flat) continue;
    blendDeep(acc, flat, layer.blendMode ?? 'normal', inheritedOpacity * (layer.opacity ?? 1), ctx.W, layer.blendIf);
  }
}

/** Composites a deep document to a premultiplied float plane. */
export function composeDeep(manifest: Manifest, assets: AssetMap, deepAssets: Map<string, DeepAsset>, platform: ComposePlatform): Float32Array {
  const ctx: WalkCtx = {
    manifest,
    assets,
    deepAssets,
    platform,
    W: manifest.canvas.width,
    H: manifest.canvas.height,
    byId: new Map(manifest.layers.map((l) => [l.id, l])),
    promoteCache: new Map(),
    memo: new Map(),
  };
  const acc = new Float32Array(ctx.W * ctx.H * 4);
  renderSubtreeDeep(acc, ctx, null, 1);
  return acc;
}

/** Bilinear resample of a straight-alpha float plane (export 缩放). Samples
 *  in PREMULTIPLIED space so transparent edges don't bloom into colour, and
 *  never clamps — HDR values above 1 survive the round trip. */
export function resamplePlaneBilinear(plane: Float32Array, w: number, h: number, w2: number, h2: number): Float32Array {
  const out = new Float32Array(w2 * h2 * 4);
  const sx = w / w2;
  const sy = h / h2;
  for (let y = 0; y < h2; y++) {
    // pixel-center mapping; the 0.5 offset keeps identity at scale 1 exact.
    // t is computed BEFORE clamping the sample indices — a negative fraction
    // with both indices clamped to 0 must degenerate to the edge texel, not
    // extrapolate past it
    const fy = (y + 0.5) * sy - 0.5;
    const y0f = Math.floor(fy);
    const ty = fy - y0f;
    const y0 = Math.max(0, Math.min(h - 1, y0f));
    const y1 = Math.max(0, Math.min(h - 1, y0f + 1));
    for (let x = 0; x < w2; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0f = Math.floor(fx);
      const tx = fx - x0f;
      const x0 = Math.max(0, Math.min(w - 1, x0f));
      const x1 = Math.max(0, Math.min(w - 1, x0f + 1));
      const i00 = (y0 * w + x0) * 4;
      const i10 = (y0 * w + x1) * 4;
      const i01 = (y1 * w + x0) * 4;
      const i11 = (y1 * w + x1) * 4;
      const o = (y * w2 + x) * 4;
      const a00 = plane[i00 + 3], a10 = plane[i10 + 3], a01 = plane[i01 + 3], a11 = plane[i11 + 3];
      // alpha interpolates plainly; RGB rides premultiplied
      const lA = a00 + (a10 - a00) * tx;
      const rA = a01 + (a11 - a01) * tx;
      const a = lA + (rA - lA) * ty;
      for (let c = 0; c < 3; c++) {
        const lC = plane[i00 + c] * a00 + (plane[i10 + c] * a10 - plane[i00 + c] * a00) * tx;
        const rC = plane[i01 + c] * a01 + (plane[i11 + c] * a11 - plane[i01 + c] * a01) * tx;
        out[o + c] = lC + (rC - lC) * ty;
      }
      out[o + 3] = a;
      // back to straight alpha
      if (a > 1e-9) {
        out[o] /= a;
        out[o + 1] /= a;
        out[o + 2] /= a;
      }
    }
  }
  return out;
}

/** Deep plane → straight-alpha uint16 (PNG-16 container; HDR clips to white). */
export function planeToUint16(plane: Float32Array): Uint16Array {
  const out = new Uint16Array(plane.length);
  for (let p = 0; p < plane.length; p += 4) {
    const a = Math.min(1, plane[p + 3]);
    out[p + 3] = Math.round(a * 65535);
    for (let c = 0; c < 3; c++) {
      const straight = a > 0 ? Math.min(1, Math.max(0, plane[p + c] / a)) : 0;
      out[p + c] = Math.round(straight * 65535);
    }
  }
  return out;
}

/** Deep plane → straight-alpha linear-light float (EXR container). */
export function planeToLinearFloat(plane: Float32Array): Float32Array {
  const out = new Float32Array(plane.length);
  for (let p = 0; p < plane.length; p += 4) {
    const a = Math.min(1, plane[p + 3]);
    out[p + 3] = a;
    for (let c = 0; c < 3; c++) {
      out[p + c] = srgbLinear(a > 0 ? plane[p + c] / a : 0);
    }
  }
  return out;
}
