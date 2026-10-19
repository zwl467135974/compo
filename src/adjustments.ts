/**
 * Per-pixel adjustment math. Pure functions over RGBA8 pixel buffers
 * (straight alpha, sRGB working space). Point operations build a 256-entry
 * LUT; hue-saturation works per pixel in HSL space (luma-preserving desat).
 * Neighborhood operations (blur/motion blur) need buffer dimensions and run
 * a 3-pass box blur ≈ gaussian — deterministic and dependency-free.
 *
 * `strength` (0..1) mixes the adjusted result with the source:
 *   out = src + (adjusted - src) * strength
 */
import type { Adjustment } from './types.js';
import { progressiveBlurPlane } from './pblur.js';
import { crtLutFor, crtLookup, crtStatistics, type CrtSettings, type CrtStats } from './crt.js';
import { crtShadowsApply8 } from './crt-shadows.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Seeded PRNG (mulberry32) — add-noise is stable between sessions. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** In-place 3-pass box blur on RGBA (straight alpha), radius r. O(n) slides. */
/** Radial lens distortion in place (port of Compositor's LensPixels.c):
 *  backward-mapped bilinear around the image center; at ±k the corner
 *  sample point moves k of its distance from the center (k > 0 pulls
 *  corners inward = removes barrel). Pixel centers; identical weights on
 *  all four channels keep straight alpha straight. */
function lensDistort(data: Uint8ClampedArray, W: number, H: number, k: number): void {
  if (k === 0 || W < 2 || H < 2) return;
  const src = new Uint8ClampedArray(data);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const halfDiagonal2 = cx * cx + cy * cy;
  for (let y = 0; y < H; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx;
      const scale = 1 - (k * (dx * dx + dy * dy)) / halfDiagonal2;
      // source position in pixel-center coordinates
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
        for (let i = 0; i < 2; i++) {
          const column = x0 + i;
          if (column < 0 || column >= W) continue;
          const weight = wy * (i ? fx : 1 - fx);
          if (weight === 0) continue;
          const si = (row * W + column) * 4;
          for (let c = 0; c < 4; c++) sums[c] += weight * src[si + c];
        }
      }
      const di = (y * W + x) * 4;
      for (let c = 0; c < 4; c++) data[di + c] = Math.round(sums[c]);
    }
  }
}

/** Hue in degrees of an rgb triple normalized to 0..1 (port of Compositor's
 *  pixel_hue_deg); achromatic input yields 0. */
function pixelHueDeg(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const chroma = max - min;
  if (chroma < 1e-6) return 0;
  let hue: number;
  if (max === r) hue = ((g - b) / chroma) % 6;
  else if (max === g) hue = (b - r) / chroma + 2;
  else hue = (r - g) / chroma + 4;
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

/** Inclusive hue range test; low > high wraps through red (e.g. 300..30). */
function hueInRange(hue: number, low: number, high: number): boolean {
  return low <= high ? hue >= low && hue <= high : hue >= low || hue <= high;
}

/** CA removal in place (port of Compositor's optics_chromatic): red samples
 *  radially inward, blue outward, green untouched — the shift grows with the
 *  squared distance from the center, 0.45×2.5 px at the corners at 100.
 *  Straight alpha: only red/blue channels move, coverage never changes. */
function chromaticShift(data: Uint8ClampedArray, W: number, H: number, amount: number): void {
  const strength = (amount / 100) * 0.45;
  if (strength <= 0 || W < 2 || H < 2) return;
  const src = new Uint8ClampedArray(data);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const maxR = Math.hypot(cx, cy);
  for (let y = 0; y < H; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx;
      const radial = Math.hypot(dx, dy) / maxR;
      const shift = strength * radial * radial * 2.5;
      const i = (y * W + x) * 4;
      if (shift < 0.5) continue;
      const rx = clamp(Math.round(x - shift), 0, W - 1);
      const bx = clamp(Math.round(x + shift), 0, W - 1);
      data[i] = src[(y * W + rx) * 4];
      data[i + 2] = src[(y * W + bx) * 4 + 2];
    }
  }
}

function boxBlur3(data: Uint8ClampedArray, W: number, H: number, r: number): void {
  if (r < 1) return;
  const n = W * H;
  const tmp = new Float32Array(n * 4);
  const passes = 3;
  const rr = Math.max(1, Math.round(r / Math.sqrt(passes)));
  const win = 2 * rr + 1;
  for (let pass = 0; pass < passes; pass++) {
    // horizontal: data -> tmp
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let x = -rr; x <= rr; x++) {
        const i = (row + clamp(x, 0, W - 1)) * 4;
        sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; sa += data[i + 3];
      }
      for (let x = 0; x < W; x++) {
        const o = (row + x) * 4;
        tmp[o] = sr / win; tmp[o + 1] = sg / win; tmp[o + 2] = sb / win; tmp[o + 3] = sa / win;
        const iAdd = (row + Math.min(W - 1, x + rr + 1)) * 4;
        const iSub = (row + Math.max(0, x - rr)) * 4;
        sr += data[iAdd] - data[iSub];
        sg += data[iAdd + 1] - data[iSub + 1];
        sb += data[iAdd + 2] - data[iSub + 2];
        sa += data[iAdd + 3] - data[iSub + 3];
      }
    }
    // vertical: tmp -> data
    for (let x = 0; x < W; x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let y = -rr; y <= rr; y++) {
        const i = (clamp(y, 0, H - 1) * W + x) * 4;
        sr += tmp[i]; sg += tmp[i + 1]; sb += tmp[i + 2]; sa += tmp[i + 3];
      }
      for (let y = 0; y < H; y++) {
        const o = (y * W + x) * 4;
        data[o] = sr / win; data[o + 1] = sg / win; data[o + 2] = sb / win; data[o + 3] = sa / win;
        const iAdd = (Math.min(H - 1, y + rr + 1) * W + x) * 4;
        const iSub = (Math.max(0, y - rr) * W + x) * 4;
        sr += tmp[iAdd] - tmp[iSub];
        sg += tmp[iAdd + 1] - tmp[iSub + 1];
        sb += tmp[iAdd + 2] - tmp[iSub + 2];
        sa += tmp[iAdd + 3] - tmp[iSub + 3];
      }
    }
  }
}

function buildLut(adj: Adjustment): Uint8ClampedArray | null {
  const lut = new Uint8ClampedArray(256);
  switch (adj.type) {
    case 'exposure': {
      // PS's Exposure linearizes through a pure 2.2 power (not the sRGB
      // piecewise — corpus-verified), applies stops/offset/gamma in linear,
      // re-encodes. No offset/gamma = the plain multiplicative LUT.
      const off = (adj as { offset?: number }).offset;
      const gam = (adj as { gamma?: number }).gamma;
      if (off === undefined && gam === undefined) {
        const k = Math.pow(2, adj.exposure);
        for (let i = 0; i < 256; i++) lut[i] = i * k;
        return lut;
      }
      const m = Math.pow(2, adj.exposure);
      const o = off ?? 0;
      const g = gam && gam !== 1 ? 1 / gam : 1;
      for (let i = 0; i < 256; i++) {
        const lin = Math.pow(i / 255, 2.2) * m + o;
        lut[i] = Math.max(0, Math.min(255, Math.pow(Math.max(0, lin), g * (1 / 2.2)) * 255));
      }
      return lut;
    }
    case 'levels': {
      const { inBlack, inWhite, gamma, outBlack, outWhite } = adj;
      const range = inWhite - inBlack;
      const outRange = outWhite - outBlack;
      for (let i = 0; i < 256; i++) {
        const t = clamp((i - inBlack) / range, 0, 1);
        lut[i] = outBlack + Math.pow(t, 1 / gamma) * outRange;
      }
      return lut;
    }
    case 'curves': {
      // Photoshop's curve is a NATURAL CUBIC SPLINE through the points (it
      // may overshoot between nodes, clamped 0..255), constant outside the
      // first/last node — not the piecewise-linear fit (clean-room spec)
      const pts = [...adj.points].sort((a, b) => a.x - b.x);
      const n = pts.length;
      if (n < 2) { for (let i = 0; i < 256; i++) lut[i] = i; return lut; }
      const m2 = new Float64Array(n);
      if (n > 2) {
        // second derivatives of the natural spline — tridiagonal solve
        const c = new Float64Array(n), d = new Float64Array(n);
        for (let i = 1; i < n - 1; i++) {
          const h0 = pts[i].x - pts[i - 1].x, h1 = pts[i + 1].x - pts[i].x;
          const a = h0 / 6, b = (h0 + h1) / 3, cc = h1 / 6;
          const rhs = (pts[i + 1].y - pts[i].y) / h1 - (pts[i].y - pts[i - 1].y) / h0;
          const denom = b - (h0 / 6) * c[i - 1];
          c[i] = cc / denom;
          d[i] = (rhs - (h0 / 6) * d[i - 1]) / denom;
        }
        for (let i = n - 2; i >= 1; i--) m2[i] = d[i] - c[i] * m2[i + 1];
      }
      let j = 0;
      for (let i = 0; i < 256; i++) {
        if (i <= pts[0].x) { lut[i] = Math.max(0, Math.min(255, pts[0].y)); continue; }
        if (i >= pts[n - 1].x) { lut[i] = Math.max(0, Math.min(255, pts[n - 1].y)); continue; }
        while (j < n - 2 && pts[j + 1].x < i) j++;
        const x0 = pts[j].x, y0 = pts[j].y, x1 = pts[j + 1].x, y1 = pts[j + 1].y;
        const h = x1 - x0;
        const A = (x1 - i) / h, B = (i - x0) / h;
        const y = A * y0 + B * y1 + ((A * A * A - A) * m2[j] + (B * B * B - B) * m2[j + 1]) * h * h / 6;
        lut[i] = Math.max(0, Math.min(255, y));
      }
      return lut;
    }
    case 'invert':
      for (let i = 0; i < 256; i++) lut[i] = 255 - i;
      return lut;
    default:
      return null; // hue-saturation, gradient-map, black-white, blur family, noise: per-pixel paths
  }
}

/** r,g,b in 0..255 → h in [0,360), s,l in [0,1] */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  if (s === 0) { const v = l * 255; return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2 = (t: number) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [hue2(h / 360 + 1 / 3) * 255, hue2(h / 360) * 255, hue2(h / 360 - 1 / 3) * 255];
}

/**
 * Applies `adj` to an RGBA8 buffer in place. Alpha is always preserved —
 * adjustments only remap color, never coverage — except the blur family,
 * which redistributes existing coverage within the buffer's bounds.
 * W/H are required for neighborhood adjustments, ignored otherwise.
 */
export function applyAdjustment(
  data: Uint8ClampedArray,
  adj: Adjustment,
  strength: number,
  W = 0,
  H = 0,
): void {
  if (strength <= 0) return;
  // neighborhood ops cannot mix with a strength < 1 pixel-wise without
  // double-blurring; they mix via a temp buffer
  if (adj.type === 'gaussian-blur' || adj.type === 'motion-blur' || adj.type === 'lens-correction'
    || adj.type === 'chromatic-aberration' || adj.type === 'progressive-blur') {
    const n = data.length;
    const adjusted = new Uint8ClampedArray(data);
    if (adj.type === 'lens-correction') {
      lensDistort(adjusted, W, H, (adj.distortion / 100) * 0.35);
    } else if (adj.type === 'chromatic-aberration') {
      chromaticShift(adjusted, W, H, adj.amount);
    } else if (adj.type === 'gaussian-blur') {
      boxBlur3(adjusted, W, H, adj.radius);
    } else if (adj.type === 'progressive-blur') {
      // through the shared premultiplied float core — the same code the deep
      // pipeline runs, so 8-bit and deep documents blur identically
      const plane = new Float32Array(n);
      for (let p = 0; p < n; p += 4) {
        const a = adjusted[p + 3] / 255;
        plane[p] = adjusted[p] * a;
        plane[p + 1] = adjusted[p + 1] * a;
        plane[p + 2] = adjusted[p + 2] * a;
        plane[p + 3] = adjusted[p + 3];
      }
      progressiveBlurPlane(plane, W, H, adj);
      for (let p = 0; p < n; p += 4) {
        const a = plane[p + 3];
        if (a <= 0) {
          adjusted[p] = adjusted[p + 1] = adjusted[p + 2] = adjusted[p + 3] = 0;
        } else {
          adjusted[p] = (plane[p] * 255) / a;
          adjusted[p + 1] = (plane[p + 1] * 255) / a;
          adjusted[p + 2] = (plane[p + 2] * 255) / a;
          adjusted[p + 3] = a;
        }
      }
    } else {
      const rad = (adj.angle * Math.PI) / 180;
      const dx = Math.cos(rad);
      const dy = -Math.sin(rad); // screen y grows downward
      const steps = Math.max(1, Math.round(adj.distance));
      const acc = new Float32Array(n);
      const w = 1 / steps;
      for (let s = 0; s < steps; s++) {
        const t = s - (steps - 1) / 2;
        const ox = Math.round(dx * t);
        const oy = Math.round(dy * t);
        for (let y = 0; y < H; y++) {
          const sy = clamp(y + oy, 0, H - 1);
          for (let x = 0; x < W; x++) {
            const sx = clamp(x + ox, 0, W - 1);
            const si = (sy * W + sx) * 4;
            const o = (y * W + x) * 4;
            acc[o] += adjusted[si] * w;
            acc[o + 1] += adjusted[si + 1] * w;
            acc[o + 2] += adjusted[si + 2] * w;
            acc[o + 3] += adjusted[si + 3] * w;
          }
        }
      }
      for (let i = 0; i < n; i++) adjusted[i] = acc[i];
    }
    if (strength >= 1) {
      data.set(adjusted);
    } else {
      for (let i = 0; i < n; i++) data[i] += (adjusted[i] - data[i]) * strength;
    }
    return;
  }

  if (adj.type === 'camera-raw') {
    // Photoshop's own Camera Raw colors: composed 33³ LUTs from the measured
    // tables, evaluated trilinearly per pixel. Shadows adapts region by
    // region, so when it is set the stages split around its own pass:
    // before-LUT → crt-shadows → after-LUT (Compositor 1.5.3's model)
    const stats: CrtStats = crtStatistics(data);
    const s = adj as CrtSettings;
    const amount = s.shadows ?? 0;
    if (amount !== 0 && W * H * 4 !== data.length) {
      throw new Error('camera-raw shadows needs the raster dimensions (W, H)');
    }
    let original: Uint8ClampedArray | null = null;
    if (strength < 1) original = new Uint8ClampedArray(data);
    const before = crtLutFor(s, stats, amount !== 0 ? 'beforeShadows' : undefined);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const [r, g, b] = crtLookup(before, data[i], data[i + 1], data[i + 2]);
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
    }
    if (amount !== 0) {
      crtShadowsApply8(amount, data, W, H);
      const after = crtLutFor(s, stats, 'afterShadows');
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        const [r, g, b] = crtLookup(after, data[i], data[i + 1], data[i + 2]);
        data[i] = r; data[i + 1] = g; data[i + 2] = b;
      }
    }
    if (original) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] += (original[i] - data[i]) * (1 - strength);
        data[i + 1] += (original[i + 1] - data[i + 1]) * (1 - strength);
        data[i + 2] += (original[i + 2] - data[i + 2]) * (1 - strength);
      }
    }
    return;
  }

  const lut = buildLut(adj);
  if (lut) {
    if (strength >= 1) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = lut[data[i]];
        data[i + 1] = lut[data[i + 1]];
        data[i + 2] = lut[data[i + 2]];
      }
    } else {
      for (let i = 0; i < data.length; i += 4) {
        data[i] += (lut[data[i]] - data[i]) * strength;
        data[i + 1] += (lut[data[i + 1]] - data[i + 1]) * strength;
        data[i + 2] += (lut[data[i + 2]] - data[i + 2]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'hue-saturation') {
    const { hue, saturation, lightness, colorize } = adj;
    const ds = saturation / 100, dl = lightness / 100;
    if (colorize) {
      // colorize sets hue/saturation absolutely (PS 着色) in HSL terms —
      // this path is corpus-verified (rgb8/16 pass at mean ≤1)
      for (let i = 0; i < data.length; i += 4) {
        const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
        const h2 = hue < 0 ? hue + 360 : hue;
        const [r2, g2, b2] = hslToRgb(h2, clamp(ds, 0, 1), clamp(l + dl, 0, 1));
        data[i] += (r2 - data[i]) * strength;
        data[i + 1] += (g2 - data[i + 1]) * strength;
        data[i + 2] += (b2 - data[i + 2]) * strength;
      }
      return;
    }
    // Photoshop's Hue/Saturation: hue rotates, saturation adds (HSB-family
    // S), lightness MULTIPLIES (corpus-fit: −10 slider takes L 0.5 → 0.45,
    // not the additive 0.4; ±100 → black / clipped-white extremes)
    for (let i = 0; i < data.length; i += 4) {
      const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      const h2 = h + hue;
      const s2 = clamp(s + ds, 0, 1);
      const l2 = clamp(l * (1 + dl), 0, 1);
      const [r2, g2, b2] = hslToRgb(h2, s2, l2);
      data[i] += (r2 - data[i]) * strength;
      data[i + 1] += (g2 - data[i + 1]) * strength;
      data[i + 2] += (b2 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'threshold') {
    // PS's Threshold converts to its grayscale (601 luma) then binary-cuts
    for (let i = 0; i < data.length; i += 4) {
      const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const v = gray < adj.level ? 0 : 255;
      data[i] += (v - data[i]) * strength;
      data[i + 1] += (v - data[i + 1]) * strength;
      data[i + 2] += (v - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'posterize') {
    const steps = Math.max(2, adj.levels) - 1;
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        const v = data[i + ch];
        const q = Math.round(Math.round((v / 255) * steps) / steps * 255);
        data[i + ch] += (q - v) * strength;
      }
    }
    return;
  }
  if (adj.type === 'channel-mixer') {
    // absent rows are identity (an untouched output channel passes through)
    const idRow = (n: 'red' | 'green' | 'blue') => ({ red: n === 'red' ? 100 : 0, green: n === 'green' ? 100 : 0, blue: n === 'blue' ? 100 : 0, const: 0 });
    const rr = adj.red ?? idRow('red');
    const gg = adj.green ?? idRow('green');
    const bb = adj.blue ?? idRow('blue');
    const gy = adj.gray ?? { red: 0, green: 0, blue: 0, const: 0 };
    const touched = (m: { red: number; green: number; blue: number; const: number }) => m.red !== 0 || m.green !== 0 || m.blue !== 0 || m.const !== 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const mix = (m: { red: number; green: number; blue: number; const: number }): number =>
        (r * m.red + g * m.green + b * m.blue) / 100 + m.const * 255 / 100;
      let r2: number, g2: number, b2: number;
      if (adj.monochrome) {
        const y = mix(touched(gy) ? gy : { red: 100, green: 0, blue: 0, const: 0 });
        r2 = g2 = b2 = y;
      } else {
        r2 = mix(touched(rr) ? rr : idRow('red'));
        g2 = mix(touched(gg) ? gg : idRow('green'));
        b2 = mix(touched(bb) ? bb : idRow('blue'));
      }
      data[i] += (clamp(r2, 0, 255) - r) * strength;
      data[i + 1] += (clamp(g2, 0, 255) - g) * strength;
      data[i + 2] += (clamp(b2, 0, 255) - b) * strength;
    }
    return;
  }
  if (adj.type === 'photo-filter') {
    // PS's Photo Filter scales channels in XYZ(D50): s_i = 1-d + d·xyz(c)_i/D50_i
    // (port of the clean-room spec; preserve-luminosity re-balances luma for
    // tone-encoded docs)
    const M1 = [[0.4360, 0.3851, 0.1431], [0.2225, 0.7169, 0.0606], [0.0139, 0.0971, 0.7141]];
    const M2 = [[3.1343, -1.6172, -0.4907], [-0.9788, 1.9160, 0.0334], [0.0720, -0.2290, 1.4057]];
    const D50 = [0.9642, 1.0, 0.8249];
    const lin = (v: number) => { const t = v / 255; return t <= 0.04045 ? t / 12.92 : Math.pow((t + 0.055) / 1.055, 2.4); };
    const enc = (v: number) => { const t = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.max(0, Math.min(255, t * 255)); };
    const d = Math.max(0, Math.min(1, adj.density / 100));
    const xyzc = [0, 1, 2].map(i => M1[i][0] * lin(adj.color[0]) + M1[i][1] * lin(adj.color[1]) + M1[i][2] * lin(adj.color[2]));
    const sv = [0, 1, 2].map(i => 1 - d + (d * xyzc[i]) / D50[i]);
    const m = [[0, 1, 2].map(r => [0, 1, 2].map(c => [0, 1, 2].reduce((sum, k) => sum + M2[r][k] * sv[k] * M1[k][c], 0)))][0];
    for (let i = 0; i < data.length; i += 4) {
      const l0 = lin(data[i]), l1 = lin(data[i + 1]), l2 = lin(data[i + 2]);
      let r2 = m[0][0] * l0 + m[0][1] * l1 + m[0][2] * l2;
      let g2 = m[1][0] * l0 + m[1][1] * l1 + m[1][2] * l2;
      let b2 = m[2][0] * l0 + m[2][1] * l1 + m[2][2] * l2;
      if (adj.preserveLuminosity !== false) {
        const lumIn = 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2];
        const pr = enc(r2), pg = enc(g2), pb = enc(b2);
        const lumOut = 0.3 * pr + 0.59 * pg + 0.11 * pb;
        const k2 = lumOut > 0 ? lumIn / lumOut : 1;
        r2 = lin(pr * k2); g2 = lin(pg * k2); b2 = lin(pb * k2);
      }
      const R = enc(r2), G = enc(g2), B = enc(b2);
      data[i] += (R - data[i]) * strength;
      data[i + 1] += (G - data[i + 1]) * strength;
      data[i + 2] += (B - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'vibrance') {
    const v = adj.vibrance / 100;
    const ksat = 1 + (adj.saturation ?? 0) / 100; // PS's paired Saturation slider, applied first
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const avg = (r + g + b) / 3;
      const sat = max > 0 ? (max - min) / max : 0;
      const boost = v >= 0 ? v * (1 - sat) : v; // negatives desaturate evenly
      const k = ksat * (1 + boost);
      const r2 = avg + (r - avg) * k;
      const g2 = avg + (g - avg) * k;
      const b2 = avg + (b - avg) * k;
      data[i] += (clamp(r2, 0, 255) - r) * strength;
      data[i + 1] += (clamp(g2, 0, 255) - g) * strength;
      data[i + 2] += (clamp(b2, 0, 255) - b) * strength;
    }
    return;
  }
  if (adj.type === 'brightness-contrast') {
    const b = adj.brightness, c = adj.contrast;
    const lut = new Uint8ClampedArray(256);
    const at = (i: number): number => {
      const v = i / 255;
      if (adj.legacy) {
        // legacy (Photoshop-measured, port of the clean-room spec): contrast
        // scales around 128/255; brightness applies BEFORE contrast when
        // contrast >= 0 and AFTER when < 0
        const bv = b / 255;
        const cc = Math.max(-100, Math.min(99, c));
        const k = cc >= 0 ? 1 / (1 - cc / 100) : 1 + cc / 100;
        const [pre, post] = cc >= 0 ? [bv, 0] : [0, bv];
        const PIVOT = 128 / 255;
        return Math.max(0, Math.min(1, (v + pre - PIVOT) * k + PIVOT + post));
      }
      // modern (CS3+): brightness curve (knee at 126/255, power s, roll-off
      // to 1 with slope e; negative brightness = the inverse), then a
      // mirrored cubic-Hermite contrast with slopes 1∓k around 0.5
      let x = v;
      if (b !== 0) {
        const ab = Math.abs(b);
        const s = Math.pow(1.375, ab / 50);
        const e = 1 / (1 + 0.084 * ab);
        const knee = 126 / 255;
        const x0 = Math.min(knee / s, 1);
        const raised = (t: number): number => {
          if (t <= x0) return Math.min(knee, s * t);
          const h = Math.max(1 - x0, 1e-6);
          const tt = Math.max(0, Math.min(1, (t - x0) / h));
          const t2 = tt * tt, t3 = t2 * tt;
          return (2 * t3 - 3 * t2 + 1) * knee + (t3 - 2 * t2 + tt) * h * s + (-2 * t3 + 3 * t2) + (t3 - t2) * h * e;
        };
        if (b > 0) {
          x = raised(v);
        } else {
          // inverse by bisection (the curve is monotone on [0,1])
          let lo = 0, hi = 1;
          for (let it = 0; it < 32; it++) {
            const mid = (lo + hi) / 2;
            if (raised(mid) < v) lo = mid; else hi = mid;
          }
          x = (lo + hi) / 2;
        }
      }
      if (c !== 0) {
        const k = c / 128;
        const end = 1 - k, mid = 1 + k;
        const half = (t: number): number => {
          const t2 = t * t, t3 = t2 * t;
          return end * 0.5 * (t3 - 2 * t2 + t) + (-2 * t3 + 3 * t2) * 0.5 + mid * 0.5 * (t3 - t2);
        };
        const y = x <= 0.5 ? half(x / 0.5) : 1 - half((1 - x) / 0.5);
        x = Math.max(0, Math.min(1, y));
      }
      return x;
    };
    for (let i = 0; i < 256; i++) lut[i] = Math.round(at(i) * 255);
    for (let i = 0; i < data.length; i += 4) {
      const r = lut[data[i]], g = lut[data[i + 1]], b2 = lut[data[i + 2]];
      data[i] += (r - data[i]) * strength;
      data[i + 1] += (g - data[i + 1]) * strength;
      data[i + 2] += (b2 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'gradient-map') {
    const stops = [...adj.stops].sort((a, b) => a.pos - b.pos);
    const mapLuma = (v: number): [number, number, number] => {
      if (stops.length === 0) return [v, v, v];
      if (v / 255 <= stops[0].pos) return stops[0].color;
      const last = stops[stops.length - 1];
      if (v / 255 >= last.pos) return last.color;
      for (let i = 0; i < stops.length - 1; i++) {
        const a = stops[i], b = stops[i + 1];
        if (v / 255 >= a.pos && v / 255 <= b.pos) {
          const t = (v / 255 - a.pos) / Math.max(b.pos - a.pos, 1e-6);
          return [
            a.color[0] + (b.color[0] - a.color[0]) * t,
            a.color[1] + (b.color[1] - a.color[1]) * t,
            a.color[2] + (b.color[2] - a.color[2]) * t,
          ];
        }
      }
      return [v, v, v];
    };
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      let [r2, g2, b2] = mapLuma(luma);
      if (adj.reversed) {
        const inv = mapLuma(255 - luma);
        r2 = inv[0]; g2 = inv[1]; b2 = inv[2];
      }
      data[i] += (r2 - data[i]) * strength;
      data[i + 1] += (g2 - data[i + 1]) * strength;
      data[i + 2] += (b2 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'black-white') {
    const tint = (adj as { tintColor?: [number, number, number] }).tintColor;
    const six = (adj as { reds?: number }).reds !== undefined
      ? (['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const).map(k => ((adj as unknown as Record<string, number>)[k] ?? 0) / 100)
      : null;
    for (let i = 0; i < data.length; i += 4) {
      let gray: number;
      if (six) {
        // PS's 6-band kernel (clean-room port): primary band = the largest
        // channel's, secondary = between the two largest; gray interpolates
        // by the band weights
        const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const mid = r + g + b - max - min;
        const primary = r >= g && r >= b ? 0 : g >= b ? 2 : 4;
        const secondary = b <= r && b <= g ? 1 : r <= g ? 3 : 5;
        gray = clamp((min + (mid - min) * six[secondary] + (max - mid) * six[primary]) * 255, 0, 255);
      } else {
        gray = clamp(data[i] * adj.red + data[i + 1] * adj.green + data[i + 2] * adj.blue, 0, 255);
      }
      let r2 = gray, g2 = gray, b2 = gray;
      if (tint) {
        // corpus-fit: the tint shifts the WHOLE gray uniformly — the hue is
        // exactly the tint's, out_c = tint_c + (gray - luma601(tint))
        const lumaTint = 0.299 * tint[0] + 0.587 * tint[1] + 0.114 * tint[2];
        const delta = gray - lumaTint;
        r2 = clamp(tint[0] + delta, 0, 255);
        g2 = clamp(tint[1] + delta, 0, 255);
        b2 = clamp(tint[2] + delta, 0, 255);
      }
      data[i] += (r2 - data[i]) * strength;
      data[i + 1] += (g2 - data[i + 1]) * strength;
      data[i + 2] += (b2 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'color-balance') {
    const applyBand = (band: [number, number, number]) => band.map((v) => (v / 100) * 128) as [number, number, number];
    const sh = applyBand(adj.shadow);
    const md = applyBand(adj.mid);
    const hl = applyBand(adj.highlight);
    const pl = adj.preserveLuminosity ?? false;
    const lumaOf = (i: number) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    for (let i = 0; i < data.length; i += 4) {
      const luma = lumaOf(i);
      const bandW: [number, number, number] = [
        luma < 128 ? (128 - luma) / 128 : 0,
        1 - Math.abs(luma - 128) / 128,
        luma >= 128 ? (luma - 128) / 127 : 0,
      ];
      const before = [data[i], data[i + 1], data[i + 2]];
      for (let ch = 0; ch < 3; ch++) {
        const shift = sh[ch] * bandW[0] + md[ch] * bandW[1] + hl[ch] * bandW[2];
        data[i + ch] = clamp(before[ch] + shift * strength, 0, 255);
      }
      if (pl) {
        const after = lumaOf(i);
        const k = after > 0 ? luma / after : 1;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] * k, 0, 255);
      }
    }
    return;
  }
  if (adj.type === 'defringe') {
    // port of Compositor's optics_defringe: purple/green-range pixels get
    // pulled toward their luma, weighted by amount × saturation
    const pAmt = adj.purpleAmount / 100, gAmt = adj.greenAmount / 100;
    if (pAmt <= 0 && gAmt <= 0) return;
    for (let i = 0; i < data.length; i += 4) {
      const rn = data[i] / 255, gn = data[i + 1] / 255, bn = data[i + 2] / 255;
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
        const v = data[i + ch] / 255;
        const out = clamp(lum + (v - lum) * factor, 0, 1) * 255;
        data[i + ch] += (out - data[i + ch]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'lens-vignette') {
    // port of Compositor's optics_vignette_correct, exposure through this
    // engine's own curve (the reference looks up PS-measured tables): stops
    // grow with distance⁴·³ — ±1.98 stops at the corners at ±100, and the
    // falloff reaches further in as midpoint drops below 50
    if (adj.amount === 0 || W < 1 || H < 1) return;
    const hw = W / 2, hh = H / 2;
    const halfDiag = Math.hypot(hw, hh);
    const reach = 1 + (50 - adj.midpoint) / 100;
    const mag = Math.pow(Math.abs(adj.amount) / 100, 1.15) * 1.98;
    const sign = adj.amount > 0 ? 1 : -1;
    for (let y = 0; y < H; y++) {
      const dy = y + 0.5 - hh;
      for (let x = 0; x < W; x++) {
        const dx = x + 0.5 - hw;
        const distance = Math.hypot(dx, dy) / halfDiag * reach;
        const stops = sign * mag * Math.pow(distance, 4.3);
        const k = Math.pow(2, stops);
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) data[i + ch] += (clamp(data[i + ch] * k, 0, 255) - data[i + ch]) * strength;
      }
    }
    return;
  }
  if (adj.type === 'calibration') {
    // port of Compositor's adjust_camera_raw_calibration (current process
    // version): shadows tint on the hue wheel, then hue/saturation nudges on
    // whichever primary dominates the pixel
    const tint = adj.shadowTint / 100;
    const prim: Array<[number, number]> = [
      [adj.redHue / 100 * 15, adj.redSaturation / 100 * 0.45],
      [adj.greenHue / 100 * 15, adj.greenSaturation / 100 * 0.45],
      [adj.blueHue / 100 * 15, adj.blueSaturation / 100 * 0.45],
    ];
    for (let i = 0; i < data.length; i += 4) {
      const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      let hue = h;
      let sat = s;
      if (l < 0.35 && tint !== 0 && s > 0) hue = ((hue + tint * 21.6) % 360 + 360) % 360;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 0.00255) {
        const p = r >= g && r >= b ? prim[0] : g >= r && g >= b ? prim[1] : prim[2];
        hue = ((hue + p[0]) % 360 + 360) % 360;
        sat = clamp(sat * (1 + p[1]), 0, 1);
      }
      const [r2, g2, b2] = hslToRgb(hue, sat, l);
      data[i] += (r2 - data[i]) * strength;
      data[i + 1] += (g2 - data[i + 1]) * strength;
      data[i + 2] += (b2 - data[i + 2]) * strength;
    }
    return;
  }
  if (adj.type === 'vignette') {
    // radial falloff darkening toward the corners, alpha untouched
    const cx = W / 2;
    const cy = H / 2;
    const maxR = Math.sqrt(cx * cx + cy * cy);
    const inner = (1 - adj.feather) * maxR;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const r = Math.sqrt((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2);
        const t = r <= inner ? 0 : Math.min(1, (r - inner) / Math.max(1, maxR - inner));
        const k = 1 - t * t * adj.amount * strength;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] * k, 0, 255);
      }
    }
    return;
  }
  if (adj.type === 'bloom') {
    // bright-pass (threshold) → blur → screen-add back
    const bright = new Uint8ClampedArray(data.length);
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (luma >= adj.threshold) {
        bright[i] = data[i]; bright[i + 1] = data[i + 1]; bright[i + 2] = data[i + 2]; bright[i + 3] = data[i + 3];
      }
    }
    boxBlur3(bright, W, H, adj.size);
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        const screen = 255 - ((255 - data[i + ch]) * (255 - bright[i + ch])) / 255;
        data[i + ch] += (screen - data[i + ch]) * adj.intensity * strength;
      }
    }
    return;
  }
  if (adj.type === 'dither') {
    const n = adj.matrix === 'bayer2' ? 2 : adj.matrix === 'bayer4' ? 4 : 8;
    // canonical Bayer threshold matrix via bit-interleaving
    const at = (x: number, y: number): number => {
      let v = 0;
      for (let bit = 0; bit < 3; bit++) {
        const xb = (x >> (2 - bit)) & 1;
        const yb = (y >> (2 - bit)) & 1;
        v = (v << 2) | ((yb << 1) | xb);
      }
      return v / (n * n);
    };
    void at;
    // simpler: recursive Bayer generation for n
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
    const mat = bayer(n);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const t = (mat[(y % n) * n + (x % n)] + 0.5) / (n * n) - 0.5;
        for (let ch = 0; ch < 3; ch++) {
          data[i + ch] = clamp(data[i + ch] + t * 255 * adj.strength * strength, 0, 255);
        }
      }
    }
    return;
  }
  if (adj.type === 'scanlines') {
    for (let y = 0; y < H; y++) {
      const inBand = (y % adj.spacing) < adj.thickness;
      if (!inBand) continue;
      const k = 1 - adj.opacity * strength;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] * k, 0, 255);
      }
    }
    return;
  }
  if (adj.type === 'tonal-contrast') {
    // three luma bands, each pushed toward more contrast
    const bands = (luma: number): [number, number, number] => [
      luma < 85 ? (85 - luma) / 85 : 0,
      1 - Math.abs(luma - 128) / 85 > 0 ? 1 - Math.abs(luma - 128) / 85 : 0,
      luma > 170 ? (luma - 170) / 85 : 0,
    ];
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      const [wh, wm, ws] = bands(luma);
      const gain = 1 + (adj.highlight / 100) * wh * strength + (adj.mid / 100) * wm * strength + (adj.shadow / 100) * ws * strength;
      for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] * gain, 0, 255);
    }
    return;
  }
  if (adj.type === 'sharpen') {
    // unsharp mask: orig + amount·(orig − blurred); neighborhood op, so it
    // mixes through a temp buffer exactly like the blur family
    const blurred = new Uint8ClampedArray(data);
    boxBlur3(blurred, W, H, Math.max(1, Math.round(adj.radius)));
    const k = (adj.amount / 100) * strength;
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] + (data[i + ch] - blurred[i + ch]) * k, 0, 255);
    }
    return;
  }
  if (adj.type === 'denoise') {
    // 3×3 per-channel median — removes impulse noise, keeps edges far better
    // than a mean filter; strength mixes toward the median result
    const src = new Uint8ClampedArray(data);
    const med = new Uint8ClampedArray(data.length);
    const win = new Uint8Array(9);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          let n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const sy = clamp(y + dy, 0, H - 1);
            for (let dx = -1; dx <= 1; dx++) {
              const sx = clamp(x + dx, 0, W - 1);
              win[n++] = src[(sy * W + sx) * 4 + ch];
            }
          }
          // insertion-sort the 9 values — median at index 4
          for (let a = 1; a < 9; a++) {
            const v = win[a];
            let b = a - 1;
            while (b >= 0 && win[b] > v) {
              win[b + 1] = win[b];
              b--;
            }
            win[b + 1] = v;
          }
          med[i + ch] = win[4];
        }
        med[i + 3] = src[i + 3];
      }
    }
    const k = (adj.strength / 100) * strength;
    for (let i = 0; i < data.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) data[i + ch] += (med[i + ch] - data[i + ch]) * k;
    }
    return;
  }
  if (adj.type === 'grain') {
    const rand = prng(adj.seed ?? 1);
    const size = Math.max(1, Math.round(adj.size));
    const amt = (adj.amount / 100) * 128;
    const cells = new Float32Array(Math.ceil(W / size) * Math.ceil(H / size));
    for (let c = 0; c < cells.length; c++) cells[c] = (rand() * 2 - 1) * amt;
    for (let y = 0; y < H; y++) {
      const cy = Math.floor(y / size);
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const n = cells[cy * Math.ceil(W / size) + Math.floor(x / size)] * strength;
        for (let ch = 0; ch < 3; ch++) data[i + ch] = clamp(data[i + ch] + n, 0, 255);
      }
    }
    return;
  }
  if (adj.type === 'add-noise') {
    const rand = prng(adj.seed ?? 1);
    const amt = adj.amount; // 0.1..400 — percent-ish of 255/2 swing
    for (let i = 0; i < data.length; i += 4) {
      if (adj.monochromatic) {
        const nz = (rand() * 2 - 1) * (amt / 100) * 128;
        const n = nz * strength;
        data[i] = clamp(data[i] + n, 0, 255);
        data[i + 1] = clamp(data[i + 1] + n, 0, 255);
        data[i + 2] = clamp(data[i + 2] + n, 0, 255);
      } else {
        for (let ch = 0; ch < 3; ch++) {
          const n = (rand() * 2 - 1) * (amt / 100) * 128 * strength;
          data[i + ch] = clamp(data[i + ch] + n, 0, 255);
        }
      }
    }
    return;
  }
}
