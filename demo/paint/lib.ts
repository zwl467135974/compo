// The colouring stage's shared toolkit — small, pure pixel helpers over
// Float32 fields (0..1) and RGBA buffers. Everything here is MEASUREMENT and
// mask geometry: nothing in this file copies photo tone into an output.
import { loadImage, createCanvas, Path2D } from '@napi-rs/canvas';
import type { SKRSContext2D } from '@napi-rs/canvas';
import { traceMaskToSubpaths } from '../../src/paint/trace.js';
import { readFileSync, writeFileSync } from 'node:fs';

export { writeFileSync } from 'node:fs';

export const DOC_W = 1424;
export const DOC_H = 1796;
export const ROOT = 'demo/portrait.compo';

/** the parser's crop (parse-map.ts): doc px = crop px + (X0, Y0) */
export const CROP = { X0: 180, Y0: 80, W: 1070, H: 1260 } as const;

/** the verified class order of THIS parse on THIS photo (read off the overlay) */
export const CLS = {
  background: 0, // the backdrop AND the top's outer parts
  face: 1, // face skin
  browA: 2, browB: 3, // the two brows
  eyeA: 4, eyeB: 5, // the two eyes
  earA: 7, earB: 8, // the two ears
  nose: 10,
  lipUpper: 12, lipLower: 13,
  neck: 14,
  cloth: 16, // the top's centre panel
  hair: 17,
} as const;

export interface Rgba { w: number; h: number; d: Uint8ClampedArray }

export async function loadRgba(file: string): Promise<Rgba> {
  const img = await loadImage(readFileSync(file));
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, d: ctx.getImageData(0, 0, img.width, img.height).data };
}

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const luma = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b;

/** the parse labels as one class per DOC pixel (255 outside the crop) */
export async function labelsAtDoc(): Promise<Uint8Array> {
  const png = await loadRgba('demo/genesis-face/parse-labels.png');
  const meta = JSON.parse(readFileSync('demo/genesis-face/parse-labels.json', 'utf8')) as { X0: number; Y0: number; W: number; H: number };
  if (png.w !== meta.W || png.h !== meta.H) throw new Error('parse-labels.png does not match its json header');
  const out = new Uint8Array(DOC_W * DOC_H).fill(255);
  for (let y = 0; y < meta.H; y++) for (let x = 0; x < meta.W; x++) {
    const dx = x + meta.X0, dy = y + meta.Y0;
    if (dx < DOC_W && dy < DOC_H) out[dy * DOC_W + dx] = png.d[(y * png.w + x) * 4];
  }
  return out;
}

// ---------------------------------------------------------------- blurs ----
let blurA: import('@napi-rs/canvas').Canvas | null = null;
let blurB: import('@napi-rs/canvas').Canvas | null = null;
/** gaussian blur of a 0..1 field through the canvas engine (8-bit precision,
 *  clamped edges) */
export function blurField(src: Float32Array, w: number, h: number, sigma: number, full = 1): Float32Array {
  if (sigma <= 0) return Float32Array.from(src);
  if (!blurA || blurA.width !== w || blurA.height !== h) { blurA = createCanvas(w, h); blurB = createCanvas(w, h); }
  const srcC = blurA, dstC = blurB; // narrowed (the size guard above created them)
  const a = srcC!.getContext('2d'), b = dstC!.getContext('2d');
  const id = a.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = Math.round(clamp(src[i] / full, 0, 1) * 255);
    id.data[i * 4] = v; id.data[i * 4 + 1] = v; id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255;
  }
  a.putImageData(id, 0, 0);
  b.clearRect(0, 0, w, h);
  b.filter = `blur(${sigma}px)`;
  b.drawImage(srcC!, 0, 0);
  b.filter = 'none';
  const od = b.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = (od[i * 4] / 255) * full;
  return out;
}

/** normalized convolution: blur(src·w) / blur(w) — fills the w=0 zones from
 *  their surroundings (the feature zones of a skin field) */
export function normalizedConvolution(src: Float32Array, wgt: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const num = new Float32Array(w * h);
  for (let i = 0; i < num.length; i++) num[i] = src[i] * wgt[i];
  const bn = blurField(num, w, h, sigma, 255);
  const bd = blurField(wgt, w, h, sigma);
  for (let i = 0; i < num.length; i++) num[i] = bd[i] > 0.02 ? bn[i] / bd[i] : src[i];
  return num;
}

// ----------------------------------------------------------- morphology ----
/** binary mask (0/1) → 0/1: blur + threshold rounds a staircase boundary */
export function smoothBinary(bin: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const b = blurField(bin, w, h, sigma);
  for (let i = 0; i < b.length; i++) b[i] = b[i] >= 0.5 ? 1 : 0;
  return b;
}
/** true square max-filter of radius ri (separable) */
function maxFilter(src: Float32Array, w: number, h: number, ri: number): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let xx = Math.max(0, x - ri), x1 = Math.min(w - 1, x + ri); xx <= x1; xx++) if (src[row + xx] > m) m = src[row + xx];
      tmp[row + x] = m;
    }
  }
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
    let m = 0;
    for (let yy = Math.max(0, y - ri), y1 = Math.min(h - 1, y + ri); yy <= y1; yy++) if (tmp[yy * w + x] > m) m = tmp[yy * w + x];
    out[y * w + x] = m;
  }
  return out;
}
/** square dilation of r px (rounded; exact — no blur) */
export function dilate(bin: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return Float32Array.from(bin);
  return maxFilter(bin, w, h, Math.max(1, Math.round(r)));
}
/** square erosion of r px (rounded; exact — no blur) */
export function erode(bin: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return Float32Array.from(bin);
  const inv = new Float32Array(w * h);
  for (let i = 0; i < inv.length; i++) inv[i] = bin[i] > 0.5 ? 0 : 1;
  const m = maxFilter(inv, w, h, Math.max(1, Math.round(r)));
  for (let i = 0; i < m.length; i++) m[i] = m[i] > 0.5 ? 0 : 1;
  return m;
}

interface Comp { size: number; label: number }
/** 4-connected components of a 0/1 mask; returns the label map (0 = none) and
 *  the components sorted by size (largest first) */
export function components(bin: ArrayLike<number>, w: number, h: number): { lab: Int32Array; comps: Comp[] } {
  const lab = new Int32Array(w * h);
  const sizes: number[] = [0];
  const stack = new Int32Array(w * h);
  let next = 0;
  for (let start = 0; start < w * h; start++) {
    if (!bin[start] || lab[start]) continue;
    next++;
    let sp = 0;
    stack[sp++] = start;
    lab[start] = next;
    let size = 0;
    while (sp > 0) {
      const p = stack[--sp];
      size++;
      const x = p % w, y = (p - x) / w;
      if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = next; stack[sp++] = p - 1; }
      if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = next; stack[sp++] = p + 1; }
      if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = next; stack[sp++] = p - w; }
      if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = next; stack[sp++] = p + w; }
    }
    sizes.push(size);
  }
  const comps: Comp[] = sizes.map((size, label) => ({ size, label })).filter((c) => c.label > 0);
  comps.sort((a, b) => b.size - a.size);
  return { lab, comps };
}

/** keep the n largest components of a 0/1 mask */
export function keepLargest(bin: Float32Array, w: number, h: number, n = 1, minSize = 0): Float32Array {
  const { lab, comps } = components(bin, w, h);
  const keep = new Set(comps.slice(0, n).filter((c) => c.size >= minSize).map((c) => c.label));
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = keep.has(lab[i]) ? 1 : 0;
  return out;
}

/** fill the enclosed holes of a 0/1 mask (flood the outside from the border) */
export function fillHoles(bin: Float32Array, w: number, h: number): Float32Array {
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (p: number): void => { if (!outside[p] && !bin[p]) { outside[p] = 1; stack[sp++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp > 0) {
    const p = stack[--sp];
    const x = p % w, y = (p - x) / w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w);
    if (y < h - 1) push(p + w);
  }
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = bin[i] || !outside[i] ? 1 : 0;
  return out;
}

// ------------------------------------------------------------------ io ----
/** a 0..1 field as an 8-bit grayscale PNG (a compo mask: luma = reveal) */
export function writeGrayPng(path: string, f: Float32Array, w: number, h: number): void {
  const c = createCanvas(w, h);
  const id = c.getContext('2d').createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = Math.round(clamp(f[i], 0, 1) * 255);
    id.data[i * 4] = v; id.data[i * 4 + 1] = v; id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255;
  }
  c.getContext('2d').putImageData(id, 0, 0);
  writeFileSync(path, c.toBuffer('image/png'));
}

/** a 0..255 field (r,g,b arrays) as an RGB PNG */
export function writeRgbPng(path: string, r: Float32Array, g: Float32Array, b: Float32Array, w: number, h: number, a?: Float32Array): void {
  const c = createCanvas(w, h);
  const id = c.getContext('2d').createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    id.data[i * 4] = Math.round(clamp(r[i], 0, 255));
    id.data[i * 4 + 1] = Math.round(clamp(g[i], 0, 255));
    id.data[i * 4 + 2] = Math.round(clamp(b[i], 0, 255));
    id.data[i * 4 + 3] = a ? Math.round(clamp(a[i], 0, 255)) : 255;
  }
  c.getContext('2d').putImageData(id, 0, 0);
  writeFileSync(path, c.toBuffer('image/png'));
}

/** the mean RGB of photo pixels where mask ≥ 0.99 (null when empty) */
export function meanColour(p: Rgba, mask: Float32Array, w: number, h: number, pred?: (i: number) => boolean): [number, number, number] | null {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < w * h; i++) {
    if (mask[i] < 0.99) continue;
    if (pred && !pred(i)) continue;
    r += p.d[i * 4]; g += p.d[i * 4 + 1]; b += p.d[i * 4 + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : null;
}

/** the luminance percentiles (0..1 fractions) of photo pixels under a mask */
export function lumaPercentiles(p: Rgba, mask: Float32Array, w: number, h: number, fracs: number[]): number[] {
  const vals: number[] = [];
  for (let i = 0; i < w * h; i++) if (mask[i] >= 0.99) vals.push(luma(p.d[i * 4], p.d[i * 4 + 1], p.d[i * 4 + 2]));
  vals.sort((a, b) => a - b);
  return fracs.map((f) => vals[Math.min(vals.length - 1, Math.floor(f * vals.length))] ?? 0);
}

export const rgbHex = (c: [number, number, number]): string => '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');

// ------------------------------------------------------------- drawing ----
/** a local scratch canvas addressed in DOC coordinates (draw at doc x/y;
 *  `commit` blits it back onto a doc-sized context, optionally blurred) */
export class Pad {
  canvas: import('@napi-rs/canvas').Canvas;
  ctx: SKRSContext2D;
  constructor(public x0: number, public y0: number, public w: number, public h: number) {
    this.canvas = createCanvas(w, h);
    this.ctx = this.canvas.getContext('2d');
    this.ctx.translate(-x0, -y0);
  }
  commit(target: SKRSContext2D, opts: { blur?: number; alpha?: number } = {}): void {
    target.save();
    if (opts.blur) target.filter = `blur(${opts.blur}px)`;
    target.globalAlpha = opts.alpha ?? 1;
    target.imageSmoothingEnabled = true;
    target.drawImage(this.canvas, this.x0, this.y0);
    target.restore();
  }
}

/** a sub-window of a 0..1 field as bezier subpaths in DOC coordinates */
export function traceWindow(f: Float32Array, x0: number, y0: number, w: number, h: number, tolerance = 1.5, threshold = 128): import('../../src/types.js').ShapeSubpath[] {
  const win = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) win[y * w + x] = Math.round(clamp(f[(y0 + y) * DOC_W + x0 + x], 0, 1) * 255);
  const subs = traceMaskToSubpaths(win, w, h, threshold, tolerance);
  for (const s of subs) for (const a of s.points) {
    a.x += x0; a.y += y0;
    if (a.h1) { a.h1.x += x0; a.h1.y += y0; }
    if (a.h2) { a.h2.x += x0; a.h2.y += y0; }
  }
  return subs;
}

/** bezier subpaths → a Path2D (evenodd: holes stay open) */
export function pathOf(subs: import('../../src/types.js').ShapeSubpath[]): import('@napi-rs/canvas').Path2D {
  const p = new Path2D();
  for (const s of subs) {
    const a = s.points;
    if (a.length < 2) continue;
    p.moveTo(a[0].x, a[0].y);
    for (let i = 1; i <= a.length; i++) {
      const prev = a[i - 1], cur = a[i % a.length];
      if (prev.h2 && cur.h1) p.bezierCurveTo(prev.h2.x, prev.h2.y, cur.h1.x, cur.h1.y, cur.x, cur.y);
      else p.lineTo(cur.x, cur.y);
    }
    p.closePath();
  }
  return p;
}

/** a polyline as a smooth open run (quadratic through the midpoints) */
export function polylinePath(pts: Array<[number, number]>): import('@napi-rs/canvas').Path2D {
  const p = new Path2D();
  if (pts.length < 2) return p;
  p.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    p.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const last = pts[pts.length - 1];
  p.lineTo(last[0], last[1]);
  return p;
}

/** moving average along an axis (edge-replicated) */
export function smooth1D(v: Float32Array, win: number): Float32Array {
  const r = Math.floor(win / 2), out = new Float32Array(v.length);
  let acc = 0;
  const at = (i: number): number => v[Math.max(0, Math.min(v.length - 1, i))];
  for (let k = -r; k <= r; k++) acc += at(k);
  for (let i = 0; i < v.length; i++) {
    out[i] = acc / (2 * r + 1);
    acc += at(i + r + 1) - at(i - r);
  }
  return out;
}

/** the bbox [x0,y0,x1,y1] of each class's REAL parts (inclusive): stray
 *  label specks are ignored — only connected pieces of ≥ minSize count */
export function classBBoxes(labels: Uint8Array, minSize = 40): Map<number, [number, number, number, number]> {
  const m = new Map<number, [number, number, number, number]>();
  const classes = new Set<number>();
  for (let i = 0; i < labels.length; i++) if (labels[i] !== 255) classes.add(labels[i]);
  for (const c of classes) {
    const bin = new Float32Array(labels.length);
    for (let i = 0; i < labels.length; i++) bin[i] = labels[i] === c ? 1 : 0;
    const { lab, comps } = components(bin, DOC_W, DOC_H);
    const keep = new Set(comps.filter((k) => k.size >= minSize).map((k) => k.label));
    let b: [number, number, number, number] | null = null;
    for (let y = 0; y < DOC_H; y++) for (let x = 0; x < DOC_W; x++) {
      if (!keep.has(lab[y * DOC_W + x])) continue;
      if (!b) b = [x, y, x, y];
      else { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
    }
    if (b) m.set(c, b);
  }
  return m;
}

// ------------------------------------------------------- float blurs ----------
/** exact separable box blur of a Float32 field (edge-clamped) */
export function boxBlurF(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return Float32Array.from(src);
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + Math.max(0, Math.min(w - 1, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / win;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / win;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
/** a gaussian approximation: three box passes (full float precision — for
 *  fields that are not 0..1 masks, e.g. structure-tensor entries) */
export function gaussFloat(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.05) return Float32Array.from(src);
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  if (wl < 1) return Float32Array.from(src);
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  let a: Float32Array<ArrayBufferLike> = src;
  for (let i = 0; i < n; i++) a = boxBlurF(a, w, h, Math.floor(((i < m ? wl : wu) - 1) / 2));
  return a;
}

// ------------------------------------------------------ orientation fields ----
export interface Flow { cx: Float32Array; sy: Float32Array; rel: Float32Array; strength: Float32Array }
/** a direction field from doubled-angle vectors (cos 2ψ, sin 2ψ), each
 *  weighted by how sure it is, averaged over σ: per pixel the direction ψ
 *  (as cos 2ψ / sin 2ψ), a 0..1 reliability (how the neighbourhood agrees)
 *  and the mean weight */
export function directionField(Vx: Float32Array, Vy: Float32Array, w: number, h: number, sigma: number): Flow {
  const n = w * h;
  const sx = gaussFloat(Vx, w, h, sigma), sy = gaussFloat(Vy, w, h, sigma);
  const energy = gaussFloat(new Float32Array(n).map((_, i) => Math.hypot(Vx[i], Vy[i])), w, h, sigma);
  const cx = new Float32Array(n), cy = new Float32Array(n), rel = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = Math.hypot(sx[i], sy[i]);
    cx[i] = m > 1e-12 ? sx[i] / m : 0;
    cy[i] = m > 1e-12 ? sy[i] / m : 1;
    rel[i] = energy[i] > 1e-9 ? m / energy[i] : 0;
  }
  return { cx, sy: cy, rel, strength: energy };
}
/** the structure tensor of a field, as the flow ALONG its structures (the
 *  tensor's minor axis): sigmaT smooths the tensor, sigmaAvg averages the
 *  orientations over a neighbourhood (a raw per-pixel orientation is noise
 *  wherever the structure is faint) */
export function tensorFlow(L: Float32Array, w: number, h: number, sigmaT: number, sigmaAvg: number): Flow {
  const n = w * h;
  const Ls = gaussFloat(L, w, h, 1.2);
  const Jxx = new Float32Array(n), Jxy = new Float32Array(n), Jyy = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = (Ls[i + 1] - Ls[i - 1]) * 0.5, gy = (Ls[i + w] - Ls[i - w]) * 0.5;
    Jxx[i] = gx * gx; Jxy[i] = gx * gy; Jyy[i] = gy * gy;
  }
  const Txx = gaussFloat(Jxx, w, h, sigmaT), Txy = gaussFloat(Jxy, w, h, sigmaT), Tyy = gaussFloat(Jyy, w, h, sigmaT);
  // the minor axis is the major one + 90°: its doubled-angle vector is the negated one
  return directionField(new Float32Array(n).map((_, i) => -(Txx[i] - Tyy[i])), new Float32Array(n).map((_, i) => -2 * Txy[i]), w, h, sigmaAvg);
}
