// Bicubic oracle: render downscale cases through the real canvas, test
// candidate implementations of Skia's bicubic sampler against them.
// Exact f32 arithmetic emulated: fround for single ops, fma32 for fused.
import { createCanvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';

const f = Math.fround;
const F32 = new Float32Array(1), U32 = new Uint32Array(F32.buffer);
function nextUp32(x) { F32[0] = x; if (x >= 0) U32[0] += 1; else U32[0] -= 1; return F32[0]; }
function nextDown32(x) { F32[0] = x; if (x > 0) U32[0] -= 1; else U32[0] += 1; return F32[0]; }
/** correctly rounded f32 fma(a,b,c) for f32 inputs */
function fma32(a, b, c) {
  const p = a * b;              // exact: 24+24 bits fit in f64
  const s = p + c;              // f64 rounded
  const bb = s - p; const err = (p - (s - bb)) + (c - bb); // TwoSum residual (exact)
  const r = f(s);
  if (r === s || err === 0) return r;
  const n = s > r ? nextUp32(r) : nextDown32(r);
  const m = (r + n) / 2;        // f32 midpoint, exact in f64
  if (s !== m) return r;        // s not on a tie: fround(s) already correct
  if (err > 0) return Math.max(r, n);
  return Math.min(r, n);
}
const f32mul = (a, b) => f(a * b);
const f32add = (a, b) => f(a + b);

const P_TAB = readFileSync(new URL('../engine-rs/tables/skia-pdraw.bin', import.meta.url));
const P = (c, a) => P_TAB[(a << 8) | c];
const TREAD_TAB = readFileSync(new URL('../engine-rs/tables/skia-read.bin', import.meta.url));
const TREAD = (c, a) => TREAD_TAB[(a << 8) | c];

let s = 12345;
const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
function makeSrc(sw, sh, alphaVary) {
  const cv = createCanvas(sw, sh);
  const x = cv.getContext('2d');
  const id = x.createImageData(sw, sh);
  for (let i = 0; i < sw * sh; i++) {
    id.data[i * 4] = Math.floor(rnd() * 256); id.data[i * 4 + 1] = Math.floor(rnd() * 256);
    id.data[i * 4 + 2] = Math.floor(rnd() * 256); id.data[i * 4 + 3] = alphaVary ? Math.floor(rnd() * 256) : 255;
  }
  x.putImageData(id, 0, 0);
  return { cv, id: id.data };
}

const CASES = [
  { sw: 256, sh: 256, dw: 128, dh: 128, semi: false },
  { sw: 255, sh: 253, dw: 127, dh: 100, semi: false },
  { sw: 300, sh: 200, dw: 211, dh: 149, semi: false },
  { sw: 128, sh: 128, dw: 100, dh: 99, semi: false },
  { sw: 64, sh: 64, dw: 128, dh: 128, semi: false },
  { sw: 250, sh: 250, dw: 175, dh: 175, semi: true },
  { sw: 100, sh: 100, dw: 200, dh: 200, semi: true },
  { sw: 250, sh: 250, dw: 249, dh: 248, semi: true },
  { sw: 100, sh: 100, dw: 80, dh: 60, semi: true },
  { sw: 200, sh: 200, dw: 120, dh: 120, semi: true },
];

const B = f(1 / 3), C = f(1 / 3);
// CubicResamplerMatrix rows, each entry evaluated in f32 as written
const rowsF = [
  [f(f(1 / 6) * B), f(f(-f(3 / 6) * B) - C), f(f(f(3 / 6) * B) + f(2 * C)), f(f(-f(1 / 6) * B) - C)],
  [f(1 - f(f(2 / 6) * B)), 0, f(f(-3 + f(f(12 / 6) * B)) + C), f(f(2 - f(f(9 / 6) * B)) - C)],
  [f(f(1 / 6) * B), f(f(f(3 / 6) * B) + C), f(f(3 - f(f(15 / 6) * B)) - f(2 * C)), f(f(-2 + f(f(9 / 6) * B)) + C)],
  [0, 0, f(-C), f(f(f(1 / 6) * B) + C)],
];
const wHornerFma = (t, r) => fma32(t, fma32(t, fma32(t, r[3], r[2]), r[1]), r[0]);
const wHornerPlain = (t, r) => f32add(f32mul(t, f32add(f32mul(t, f32add(f32mul(t, r[3]), r[2])), r[1])), r[0]);
function mitchellF(x) {
  x = Math.abs(x);
  const b = 1 / 3, c = 1 / 3;
  if (x < 1) return f(((12 - 9 * b - 6 * c) * x * x * x + (-18 + 12 * b + 6 * c) * x * x + (6 - 2 * b)) / 6);
  if (x < 2) return f(((-b - 6 * c) * x * x * x + (6 * b + 30 * c) * x * x + (-12 * b - 48 * c) * x + (8 * b + 24 * c)) / 6);
  return 0;
}

function sampleDown(id, sw, sh, dw, dh, o) {
  const inv_x = o.invDiv ? f(1 / f(dw / sw)) : f(sw / dw);
  const inv_y = o.invDiv ? f(1 / f(dh / sh)) : f(sh / dh);
  const out = new Uint8ClampedArray(dw * dh * 4);
  const tex = new Float32Array(sw * sh * 4);
  for (let i = 0; i < sw * sh; i++) {
    const a = id[i * 4 + 3];
    for (let ch = 0; ch < 3; ch++) {
      const v = o.pModel === 'P' ? P(id[i * 4 + ch], a)
        : o.pModel === 'unpremul-post' ? TREAD(id[i * 4 + ch], a)  // getImageData-readback texels, premul after filtering
        : o.pModel === 'straight' ? id[i * 4 + ch]
        : f(id[i * 4 + ch] * f(a / 255));
      tex[i * 4 + ch] = f(v * f(1 / 255));
    }
    tex[i * 4 + 3] = f(a * f(1 / 255));
  }
  const fract = (v) => f(v - Math.floor(v));
  const weights = (t) => o.legacy
    ? [mitchellF(f(t + 1)), mitchellF(t), mitchellF(f(t - 1)), mitchellF(f(t - 2))]
    : rowsF.map((r) => (o.fma ? wHornerFma(t, r) : wHornerPlain(t, r)));
  for (let dy = 0; dy < dh; dy++) {
    const g = o.fma ? fma32(f(dy + 0.5), inv_y, 0) : f32mul(f(dy + 0.5), inv_y);
    const fy = fract(f(g + 0.5));
    const wy = weights(fy);
    const ys = [-3, -1, 1, 3].map((k) => Math.min(sh - 1, Math.max(0, Math.floor(f(g + k * 0.5)))));
    for (let dx = 0; dx < dw; dx++) {
      const r = o.fma ? fma32(f(dx + 0.5), inv_x, 0) : f32mul(f(dx + 0.5), inv_x);
      const fx = fract(f(r + 0.5));
      const wx = weights(fx);
      const xs = [-3, -1, 1, 3].map((k) => Math.min(sw - 1, Math.max(0, Math.floor(f(r + k * 0.5)))));
      const acc = [0, 0, 0, 0];
      if (o.rowDot) {
        for (let j = 0; j < 4; j++) {
          const row = [0, 0, 0, 0];
          for (let i = 0; i < 4; i++) {
            const ti = (ys[j] * sw + xs[i]) * 4;
            for (let ch = 0; ch < 4; ch++) row[ch] = o.fma ? fma32(wx[i], tex[ti + ch], row[ch]) : f32add(row[ch], f32mul(wx[i], tex[ti + ch]));
          }
          for (let ch = 0; ch < 4; ch++) acc[ch] = o.fma ? fma32(wy[j], row[ch], acc[ch]) : f32add(acc[ch], f32mul(wy[j], row[ch]));
        }
      } else {
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
          const w = f32mul(wx[i], wy[j]);
          const ti = (ys[j] * sw + xs[i]) * 4;
          for (let ch = 0; ch < 4; ch++) acc[ch] = o.fma ? fma32(w, tex[ti + ch], acc[ch]) : f32add(acc[ch], f32mul(w, tex[ti + ch]));
        }
      }
      const oi = (dy * dw + dx) * 4;
      const aC = Math.min(1, Math.max(0, acc[3])); // clamp_gamut: a→[0,1], c→[0,a]
      for (let ch = 0; ch < 4; ch++) {
        let v = acc[ch];
        if (o.pModel === 'unpremul-post' && ch < 3) v = f32mul(v, acc[3]); // the premul stage
        v = ch < 3 && o.gamut ? Math.min(aC, Math.max(0, v)) : Math.min(1, Math.max(0, v));
        out[oi + ch] = Math.floor(o.storeFma ? fma32(v, 255, 0.5) : f32add(f32mul(v, 255), 0.5));
      }
    }
  }
  return out;
}

const VARIANTS = [];
for (const gamut of [false, true]) for (const storeFma of [true, false]) {
  VARIANTS.push({ fma: true, rowDot: false, legacy: false, invDiv: true, storeFma, pModel: 'P', gamut });
}
const results = new Map();
for (const cs of CASES) {
  const { cv, id } = makeSrc(cs.sw, cs.sh, cs.semi);
  const dst = createCanvas(cs.dw, cs.dh);
  const dctx = dst.getContext('2d');
  dctx.imageSmoothingEnabled = true;
  dctx.imageSmoothingQuality = 'high';
  dctx.drawImage(cv, 0, 0, cs.dw, cs.dh);
  const ref = dst.data(); // the raw store — compare in the store domain
  for (const o of VARIANTS) {
    const key = JSON.stringify(o);
    const got = sampleDown(id, cs.sw, cs.sh, cs.dw, cs.dh, o);
    let bad = 0, worst = 0;
    for (let i = 0; i < ref.length; i++) { const d = Math.abs(ref[i] - got[i]); if (d) { bad++; if (d > worst) worst = d; } }
    const acc = results.get(key) || { bad: 0, worst: 0, per: [] };
    acc.bad += bad; acc.worst = Math.max(acc.worst, worst); acc.per.push(`${bad}`);
    results.set(key, acc);
  }
}
const sorted = [...results.entries()].sort((a, b) => a[1].bad - b[1].bad);
for (const [k, v] of sorted.slice(0, 8)) console.log(String(v.bad).padStart(7), 'worst', v.worst, 'per-case', v.per.join('/'), k);
