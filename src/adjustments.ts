/**
 * Per-pixel adjustment math. Pure functions over RGBA8 pixel buffers
 * (straight alpha, sRGB working space). Point operations build a 256-entry
 * LUT; hue-saturation works per pixel in HSL space (luma-preserving desat).
 *
 * `strength` (0..1) mixes the adjusted result with the source:
 *   out = src + (adjusted - src) * strength
 */
import type { Adjustment } from './types.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function buildLut(adj: Adjustment): Uint8ClampedArray | null {
  const lut = new Uint8ClampedArray(256);
  switch (adj.type) {
    case 'exposure': {
      const k = Math.pow(2, adj.exposure);
      for (let i = 0; i < 256; i++) lut[i] = i * k;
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
      const pts = [...adj.points].sort((a, b) => a.x - b.x);
      for (let i = 0; i < 256; i++) {
        if (i <= pts[0].x) { lut[i] = pts[0].y; continue; }
        const last = pts[pts.length - 1];
        if (i >= last.x) { lut[i] = last.y; continue; }
        // linear interpolation between the bracketing points
        let j = 0;
        while (j < pts.length - 2 && pts[j + 1].x < i) j++;
        const a = pts[j], b = pts[j + 1];
        const t = (i - a.x) / (b.x - a.x);
        lut[i] = a.y + (b.y - a.y) * t;
      }
      return lut;
    }
    case 'invert':
      for (let i = 0; i < 256; i++) lut[i] = 255 - i;
      return lut;
    case 'hue-saturation':
      return null; // per-pixel path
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
 * adjustments only remap color, never coverage.
 */
export function applyAdjustment(data: Uint8ClampedArray, adj: Adjustment, strength: number): void {
  if (strength <= 0) return;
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
  // hue-saturation: per-pixel HSL round trip
  const { hue, saturation, lightness } = adj as Extract<Adjustment, { type: 'hue-saturation' }>;
  const ds = saturation / 100, dl = lightness / 100;
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    const [r2, g2, b2] = hslToRgb(h + hue, clamp(s + ds, 0, 1), clamp(l + dl, 0, 1));
    data[i] += (r2 - data[i]) * strength;
    data[i + 1] += (g2 - data[i + 1]) * strength;
    data[i + 2] += (b2 - data[i + 2]) * strength;
  }
}
