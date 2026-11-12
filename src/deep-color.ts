/**
 * The four colour kinds' float-direct kernels for the deep walk (the
 * mirror of engine-rs/src/deep.rs deep_color_op — R7's 32-bit-domain
 * verdicts): decode → colour math → encode, unclipped where 32-bit is
 * unclipped. Both engines run these same expressions in the same order,
 * so the deep renders agree bit-for-bit. Mirrors:
 *   - hue-saturation: lightness first, then hue rotates and the CHROMA
 *     (not the HSL s, whose divisor breaks at lightness ≥ 1) scales with
 *     the HDR saturation factor; colorize builds at saturation ×
 *     (1 − |lightness|) (corpus rgb32 verdicts).
 *   - selective-color: the ink maths at float (relative scales by the ink
 *     present, absolute by the room it has).
 *   - black-white: the grey keeps its superwhites (capped at 16); the tint
 *     works like the Color blend, ClipColor UNclipped toward luminance.
 *   - photo-filter: the RGB filter colour's linear-light matrix with Y
 *     normalized when preserve-luminosity (the 32-bit verdict); the result
 *     is unclipped (a white filter carries red past 1).
 */
import { viewToLin, linToView, photoFilterMatrix, sampleGradient, balanceGammaAt, vibranceLinTo, VIB_OUT } from './adjustments.js';
import { srgbLinear, srgbEncoded } from './deepcore.js';
import type { Adjustment } from './types.js';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** The deep float kernels' transfer pair, per document depth — the mirror
 *  of engine-rs deep.rs d_decode/d_encode: canvas.linear=true → the sRGB
 *  piecewise (the corpus rgb32 fit — PS's stored composite is sRGB-encoded
 *  linear), 8/16-bit keep the corpus-validated 2.2 power. */
const dDecode = (v: number, linear: boolean): number => (linear ? srgbLinear(v) : viewToLin(v));
const dEncode = (c: number, linear: boolean): number => (linear ? srgbEncoded(c) : linToView(c));

function hdrSaturationFactor(s: number): number {
  const sc = clamp(s, -1, 1);
  if (sc <= 0) {
    return 1 - Math.floor(-sc * 256 + 1e-4) / 256;
  }
  const steps = Math.floor(sc * 254 + 1e-4);
  const denom = Math.max(1, 255 - steps);
  return Math.min(32767, Math.floor(65280 / denom)) / 256;
}

function rgbToHslF(c: number[]): [number, number, number] {
  const max = Math.max(c[0], c[1], c[2]);
  const min = Math.min(c[0], c[1], c[2]);
  const l = (max + min) / 2;
  if (Math.abs(max - min) < 1e-7) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === c[0]) {
    h = (((c[1] - c[2]) / d) % 6 + 6) % 6;
  } else if (max === c[1]) {
    h = (c[2] - c[0]) / d + 2;
  } else {
    h = (c[0] - c[1]) / d + 4;
  }
  return [h / 6, s, l];
}

/** The colour of hue `h` (0..1) with its smallest channel at `p`, largest at `q`. */
function hueRgbF(h: number, p: number, q: number): [number, number, number] {
  const f = (t0: number): number => {
    const t = ((t0 % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 0.5) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

function hslToRgbF(h: number, s: number, l: number): [number, number, number] {
  if (s <= 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  return hueRgbF(h, 2 * l - q, q);
}

function hsFloat(cEnc: number[], adj: Extract<Adjustment, { type: 'hue-saturation' }>, linear: boolean): number[] {
  // the kernels evaluate on the document's LINEAR samples (Photoshop's
  // 32-bit domain) — the planes are encoded → decode, math, encode
  const c = [dDecode(cEnc[0], linear), dDecode(cEnc[1], linear), dDecode(cEnc[2], linear)];
  const hue = adj.hue ?? 0;
  const ds = (adj.saturation ?? 0) / 100;
  const dl = (adj.lightness ?? 0) / 100;
  const colorize = adj.colorize === true;
  const lighten = (v: number): number => (dl > 0 ? v + (1 - v) * dl : v * (1 + dl));
  if (colorize) {
    // 32-bit colorize builds its colour at the saturation times
    // (1 − |lightness|) — corpus rgb32: Saturation 40, Lightness +5
    // carries 0.95 of the chroma at every lightness
    const s = clamp(ds, -1, 1) * (1 - Math.min(1, Math.abs(dl)));
    const [, , ll] = rgbToHslF(c);
    const h2 = ((((hue % 360) + 360) % 360) / 360);
    const o = hslToRgbF(h2, Math.min(1, Math.abs(s)), lighten(ll));
    return [dEncode(o[0], linear), dEncode(o[1], linear), dEncode(o[2], linear)];
  }
  // Lightness first, then the hue rotates and the CHROMA scales around the
  // lightness — saturated colours leave 0..1 and hues at lightness ≥ 1 survive
  const lc = [lighten(c[0]), lighten(c[1]), lighten(c[2])];
  const [hh, , ll] = rgbToHslF(lc);
  const hh2 = (((hh + hue / 360) % 1) + 1) % 1;
  const d = (Math.max(lc[0], lc[1], lc[2]) - Math.min(lc[0], lc[1], lc[2])) * hdrSaturationFactor(ds);
  const o = hueRgbF(hh2, ll - d / 2, ll + d / 2);
  return [dEncode(o[0], linear), dEncode(o[1], linear), dEncode(o[2], linear)];
}

function selectiveFloat(cEnc: number[], adj: Extract<Adjustment, { type: 'selective-color' }>): number[] {
  const c = cEnc;
  const relative = adj.relative !== false; // the Rust default: true when absent
  const ranges = (adj.ranges ?? {}) as Record<string, number[]>;
  const names = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas', 'whites', 'neutrals', 'blacks'];
  const max = Math.max(c[0], c[1], c[2]);
  const min = Math.min(c[0], c[1], c[2]);
  const mid = c[0] + c[1] + c[2] - max - min;
  const top = (i: number): number => (c[i] >= max ? max - mid : 0);
  const bottom = (i: number): number => (c[i] <= min ? mid - min : 0);
  const weights = [
    top(0), bottom(2), top(1), bottom(0), top(2), bottom(1),
    Math.max((min - 0.5) * 2, 0),
    clamp(1 - Math.abs(max - 0.5) - Math.abs(min - 0.5), 0, 1),
    Math.max((0.5 - max) * 2, 0),
  ];
  const delta = [0, 0, 0];
  weights.forEach((wr, r) => {
    if (wr <= 0) return;
    const rr = ranges[names[r]] ?? [];
    const a = [rr[0] / 100, rr[1] / 100, rr[2] / 100, rr[3] / 100];
    for (let i = 0; i < 3; i++) {
      const ink = 1 - c[i];
      let d = a[i] + a[3];
      if (relative) {
        d *= ink;
      } else if (d > 0) {
        d *= Math.min(2 * (1 - ink), 1);
      } else {
        d *= Math.min(2 * ink, 1);
      }
      delta[i] += d * wr;
    }
  });
  return [clamp(c[0] - delta[0], 0, 1), clamp(c[1] - delta[1], 0, 1), clamp(c[2] - delta[2], 0, 1)];
}

function bwFloat(cEnc: number[], adj: Extract<Adjustment, { type: 'black-white' }>, linear: boolean): number[] {
  const c = [dDecode(cEnc[0], linear), dDecode(cEnc[1], linear), dDecode(cEnc[2], linear)];
  const w = (name: 'reds' | 'yellows' | 'greens' | 'cyans' | 'blues' | 'magentas', dflt: number): number => {
    const v = adj[name];
    return typeof v === 'number' && Number.isFinite(v) ? v : dflt;
  };
  const weights = [w('reds', 40), w('yellows', 60), w('greens', 40), w('cyans', 60), w('blues', 20), w('magentas', 80)];
  const [r, g, b] = c;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const mid = r + g + b - max - min;
  const primary = r >= g && r >= b ? 0 : g >= b ? 2 : 4;
  const secondary = b <= r && b <= g ? 1 : r <= g ? 3 : 5;
  // 32-bit greys keep their superwhites (capped at 16; negatives to 0)
  const grey = clamp(min + (mid - min) * weights[secondary] / 100 + (max - mid) * weights[primary] / 100, 0, 16);
  const t = adj.tintColor;
  if (Array.isArray(t)) {
    const tint = [t[0] / 255, t[1] / 255, t[2] / 255];
    const lum = 0.3 * tint[0] + 0.59 * tint[1] + 0.11 * tint[2];
    const shifted = [tint[0] + grey - lum, tint[1] + grey - lum, tint[2] + grey - lum];
    // ClipColor toward the luminance with no ceiling
    const n = Math.min(shifted[0], shifted[1], shifted[2]);
    const x = Math.max(shifted[0], shifted[1], shifted[2]);
    const out = [...shifted];
    if (n < 0) {
      const dd = lum - n;
      for (let k = 0; k < 3; k++) {
        out[k] = lum > 0 && dd > 0 ? lum + ((out[k] - lum) * lum) / dd : lum;
      }
    }
    return [dEncode(out[0], linear), dEncode(out[1], linear), dEncode(out[2], linear)];
  }
  return [dEncode(grey, linear), dEncode(grey, linear), dEncode(grey, linear)];
}

function pfFloat(cEnc: number[], adj: Extract<Adjustment, { type: 'photo-filter' }>, linear: boolean): number[] {
  const c = [dDecode(cEnc[0], linear), dDecode(cEnc[1], linear), dDecode(cEnc[2], linear)];
  // the RGB filter colour's linear-light matrix (32-bit Preserve
  // Luminosity normalizes Y); the result is unclipped — white filters to
  // 1.19 red in Photoshop's own composite
  const color = adj.color ?? [255, 200, 0];
  const density = (adj.density ?? 25) / 100;
  const preserve = adj.preserveLuminosity !== false;
  const m = photoFilterMatrix([color[0] / 255, color[1] / 255, color[2] / 255], density, preserve);
  const o = [0, 1, 2].map((row) => m[row][0] * c[0] + m[row][1] * c[1] + m[row][2] * c[2]);
  return [dEncode(o[0], linear), dEncode(o[1], linear), dEncode(o[2], linear)];
}


/** The folded per-channel Levels (black/white/gamma) at float — the 8-bit
 *  kernel's closed form, float coordinates. */
function cbFloat(c: number[], adj: Extract<Adjustment, { type: 'color-balance' }>): number[] {
  const tones = [adj.shadow, adj.mid, adj.highlight].map((t) => t.map((v) => clamp(v, -100, 100)));
  const pl = adj.preserveLuminosity ?? false;
  const sh = tones[0], md = tones[1], hl = tones[2];
  const own = (t: number[], ch: number): number => t[ch] ?? 0;
  const maxOf = (t: number[]): number => Math.max(t[0], t[1], t[2]);
  const minOf = (t: number[]): number => Math.min(t[0], t[1], t[2]);
  const out: number[] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const black = pl ? maxOf(sh) - own(sh, ch) : Math.max(-own(sh, ch), 0);
    const white = pl ? own(hl, ch) - minOf(hl) : Math.max(own(hl, ch), 0);
    const m = pl ? own(md, ch) - (maxOf(md) + minOf(md)) / 2 : own(md, ch) + (own(sh, ch) + own(hl, ch)) / 2;
    const b = black / 255, w = 1 - white / 255;
    const gamma = 2 ** (m / 100);
    const v = c[ch];
    out[ch] = clamp(v >= w ? 1 : v <= b ? 0 : balanceGammaAt((v - b) / Math.max(w - b, 1e-6), gamma), 0, 1);
  }
  return out;
}

/** The ramp sampled at the FLOAT luma — the 8-bit kernel rounds to the
 *  256-level index; the deep walk keeps the fraction (the reference's
 *  sixteenBitLookup smooth-cube behaviour for exactly this kind). */
function gmFloat(c: number[], adj: Extract<Adjustment, { type: 'gradient-map' }>): number[] {
  const stops = [...adj.stops].sort((a, b) => a.pos - b.pos);
  const opts = { midpoints: adj.midpoints, smoothness: adj.smoothness, method: adj.method };
  const t = clamp(0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2], 0, 1);
  const [r, g, b] = sampleGradient(stops, adj.reversed ? 1 - t : t, opts);
  return [r / 255, g / 255, b / 255];
}

/** Both sliders work in linear light (the 8-bit kernel decodes first) —
 *  the same shape at float, encoded back through the mirrored curve. */
function vibFloat(c: number[], adj: Extract<Adjustment, { type: 'vibrance' }>, linear: boolean): number[] {
  const v = clamp(adj.vibrance / 100, -1, 1);
  const s = clamp((adj.saturation ?? 0) / 100, -1, 1);
  let l0 = dDecode(c[0], linear), l1 = dDecode(c[1], linear), l2 = dDecode(c[2], linear);
  if (v !== 0) {
    vibranceLinTo(l0, l1, l2, v);
    l0 = VIB_OUT[0]; l1 = VIB_OUT[1]; l2 = VIB_OUT[2];
  }
  if (s !== 0) {
    const g = 0.288 * l0 + 0.712 * l1;
    l0 = clamp(g + (1 + s) * (l0 - g), 0, 1);
    l1 = clamp(g + (1 + s) * (l1 - g), 0, 1);
    l2 = clamp(g + (1 + s) * (l2 - g), 0, 1);
  }
  return [dEncode(l0, linear), dEncode(l1, linear), dEncode(l2, linear)];
}


/** channel-mixer at the 32-bit domain: rows are percent of the LINEAR
 *  sample (a 100 row is identity), the constant is percent of half the
 *  linear range (const/200 at 0..1 — corpus-fitted on channel-mixer.psd),
 *  unclipped; absent rows are identity, monochrome mixes through the gray
 *  row (red-identity by default). */
function cmFloat(c: number[], adj: Extract<Adjustment, { type: 'channel-mixer' }>, linear: boolean): number[] {
  const touched = (m: { red: number; green: number; blue: number; const: number }): boolean =>
    m.red !== 0 || m.green !== 0 || m.blue !== 0 || m.const !== 0;
  const idRow = (n: 'red' | 'green' | 'blue'): { red: number; green: number; blue: number; const: number } =>
    ({ red: n === 'red' ? 100 : 0, green: n === 'green' ? 100 : 0, blue: n === 'blue' ? 100 : 0, const: 0 });
  const dec = [dDecode(c[0], linear), dDecode(c[1], linear), dDecode(c[2], linear)];
  const rr = touched(adj.red ?? { red: 0, green: 0, blue: 0, const: 0 }) ? (adj.red as { red: number; green: number; blue: number; const: number }) : idRow('red');
  const gg = touched(adj.green ?? { red: 0, green: 0, blue: 0, const: 0 }) ? (adj.green as { red: number; green: number; blue: number; const: number }) : idRow('green');
  const bb = touched(adj.blue ?? { red: 0, green: 0, blue: 0, const: 0 }) ? (adj.blue as { red: number; green: number; blue: number; const: number }) : idRow('blue');
  const gy = touched(adj.gray ?? { red: 0, green: 0, blue: 0, const: 0 }) ? (adj.gray as { red: number; green: number; blue: number; const: number }) : { red: 100, green: 0, blue: 0, const: 0 };
  const mix = (m: { red: number; green: number; blue: number; const: number }): number =>
    dec[0] * (m.red / 100) + dec[1] * (m.green / 100) + dec[2] * (m.blue / 100) + m.const / 200;
  if (adj.monochrome) {
    const y = mix(gy);
    return [dEncode(y, linear), dEncode(y, linear), dEncode(y, linear)];
  }
  return [dEncode(mix(rr), linear), dEncode(mix(gg), linear), dEncode(mix(bb), linear)];
}

/** The float-kernel dispatcher (the run8 bypass for the colour ops) —
 *  in-place on the premultiplied deep plane (alpha untouched). `linear`
 *  selects the transfer pair per the document's canvas.linear. */
export function deepColorOp(plane: Float32Array, adj: Adjustment, linear = false): void {
  const n = plane.length / 4;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const a = plane[p + 3];
    if (!(a > 0)) continue;
    const c = [plane[p] / a, plane[p + 1] / a, plane[p + 2] / a];
    let out: number[];
    switch (adj.type) {
      case 'hue-saturation': out = hsFloat(c, adj, linear); break;
      case 'selective-color': out = selectiveFloat(c, adj); break;
      case 'black-white': out = bwFloat(c, adj, linear); break;
      case 'photo-filter': out = pfFloat(c, adj, linear); break;
      case 'color-balance': out = cbFloat(c, adj); break;
      case 'gradient-map': out = gmFloat(c, adj); break;
      case 'vibrance': out = vibFloat(c, adj, linear); break;
      case 'channel-mixer': out = cmFloat(c, adj, linear); break;
      default: out = c;
    }
    for (let k = 0; k < 3; k++) {
      plane[p + k] = (out[k] * a) as number;
    }
  }
}
