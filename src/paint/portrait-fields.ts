/**
 * Field tools of the painted-portrait kernels (the iteration list's §5):
 * small, pure pixel helpers over Float32 fields — the measurement half of
 * `demo/paint/lib.ts` without its canvas. Everything here measures and
 * reshapes masks; nothing copies photo tone into an output.
 *
 * Dual-target: no DOM, no node APIs. Rec. 601 luma throughout, as the
 * portrait line measured with.
 */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Rec. 601 luma of an RGBA8 pixel at `i * 4`. */
export const lumaAt = (d: ArrayLike<number>, p: number): number => 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];

/** The luma plane of an RGBA8 picture, 0..255. */
export function lumaPlane(d: ArrayLike<number>, n: number): Float32Array {
  const out = new Float32Array(n);
  for (let p = 0; p < n; p++) out[p] = lumaAt(d, p);
  return out;
}

/** Exact separable box blur of a Float32 field (edges clamped). */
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

/** A Gaussian as three box passes (full float precision) — the low-pass the
 *  portrait line measured its DIRECTION fields with (`gaussFloat` there),
 *  kept for those so their flow reads the same. A coarse approximation of
 *  the Gaussian: use `gaussBlur` for masks and shading. */
export function boxGauss(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.05) return Float32Array.from(src);
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  if (wl < 1) return Float32Array.from(src);
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  let a: Float32Array = src;
  for (let i = 0; i < n; i++) a = boxBlurF(a, w, h, Math.floor(((i < m ? wl : wu) - 1) / 2));
  return a;
}

/** A true Gaussian low-pass of a Float32 field: a separable kernel of
 *  standard deviation `sigma` px, the picture's edges replicated. (The
 *  three-box approximation over-blurs small sigmas badly — a nominal 3.6
 *  comes out near 4.5 — and a mask's own shape is what it is asked to
 *  round.) O(w · h · σ). */
export function gaussBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.05) return Float32Array.from(src);
  const n = w * h;
  const R = Math.max(1, Math.ceil(sigma * 3 - 0.5));
  // the half kernel, symmetric: k[j] is the weight j px from the centre
  const k = new Float64Array(R + 1);
  const twoS2 = 2 * sigma * sigma;
  let sum = 0;
  for (let j = 0; j <= R; j++) { k[j] = Math.exp(-(j * j) / twoS2); sum += j === 0 ? k[j] : 2 * k[j]; }
  for (let j = 0; j <= R; j++) k[j] /= sum;
  const tmp = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = k[0] * src[row + x];
      for (let j = 1; j <= R; j++) {
        acc += k[j] * (src[row + Math.max(0, x - j)] + src[row + Math.min(w - 1, x + j)]);
      }
      tmp[row + x] = acc;
    }
  }
  const out = new Float32Array(n);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let acc = k[0] * tmp[y * w + x];
      for (let j = 1; j <= R; j++) {
        acc += k[j] * (tmp[Math.max(0, y - j) * w + x] + tmp[Math.min(h - 1, y + j) * w + x]);
      }
      out[y * w + x] = acc;
    }
  }
  return out;
}

/** Normalized convolution: blur(src·wgt) / blur(wgt) — a field read only
 *  where `wgt` is 1 and extended from there into the wgt = 0 zones. Where
 *  nothing reaches, `src` stands. */
export function normalizedBlur(src: Float32Array, wgt: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const num = new Float32Array(w * h);
  for (let i = 0; i < num.length; i++) num[i] = src[i] * wgt[i];
  const bn = gaussBlur(num, w, h, sigma);
  const bd = gaussBlur(wgt, w, h, sigma);
  for (let i = 0; i < num.length; i++) num[i] = bd[i] > 0.02 ? bn[i] / bd[i] : src[i];
  return num;
}

/** True square max-filter of radius `ri` (separable). */
export function maxFilter(src: Float32Array, w: number, h: number, ri: number): Float32Array {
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

/** Square dilation of `r` px (exact — no blur; "blur + threshold" is not
 *  morphology: with 8-bit rounding the radius drifts). */
export function dilate(bin: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return Float32Array.from(bin);
  return maxFilter(bin, w, h, Math.max(1, Math.round(r)));
}

/** Square erosion of `r` px (exact). */
export function erode(bin: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return Float32Array.from(bin);
  const inv = new Float32Array(w * h);
  for (let i = 0; i < inv.length; i++) inv[i] = bin[i] > 0.5 ? 0 : 1;
  const m = maxFilter(inv, w, h, Math.max(1, Math.round(r)));
  for (let i = 0; i < m.length; i++) m[i] = m[i] > 0.5 ? 0 : 1;
  return m;
}

/** A binary mask (0/1) → 0/1: a blur and a threshold round a staircase. */
export function smoothBinary(bin: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const b = gaussBlur(bin, w, h, sigma);
  for (let i = 0; i < b.length; i++) b[i] = b[i] >= 0.5 ? 1 : 0;
  return b;
}

export interface Component { size: number; label: number }

/** 4-connected components of a 0/1 mask: the label map (0 = none) and the
 *  components sorted by size, largest first. */
export function components(bin: ArrayLike<number>, w: number, h: number): { lab: Int32Array; comps: Component[] } {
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
      const x = p % w;
      if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = next; stack[sp++] = p - 1; }
      if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = next; stack[sp++] = p + 1; }
      if (p >= w && bin[p - w] && !lab[p - w]) { lab[p - w] = next; stack[sp++] = p - w; }
      if (p < w * h - w && bin[p + w] && !lab[p + w]) { lab[p + w] = next; stack[sp++] = p + w; }
    }
    sizes.push(size);
  }
  const comps: Component[] = sizes.map((size, label) => ({ size, label })).filter((c) => c.label > 0);
  comps.sort((a, b) => b.size - a.size);
  return { lab, comps };
}

/** Keep the `n` largest components of a 0/1 mask, of at least `minSize` px. */
export function keepLargest(bin: Float32Array, w: number, h: number, n = 1, minSize = 0): Float32Array {
  const { lab, comps } = components(bin, w, h);
  const keep = new Set(comps.slice(0, n).filter((c) => c.size >= minSize).map((c) => c.label));
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = keep.has(lab[i]) ? 1 : 0;
  return out;
}

/** Fill the enclosed holes of a 0/1 mask (flood the outside from the border). */
export function fillHoles(bin: Float32Array, w: number, h: number): Float32Array {
  const n = w * h;
  const outside = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;
  const push = (p: number): void => { if (!outside[p] && !bin[p]) { outside[p] = 1; stack[sp++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp > 0) {
    const p = stack[--sp];
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < n - w) push(p + w);
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = bin[i] || !outside[i] ? 1 : 0;
  return out;
}

/** The bounding box [x0, y0, x1, y1] (inclusive) of a mask's set pixels. */
export function bboxOf(mask: ArrayLike<number>, w: number, h: number, pred?: (i: number) => boolean): [number, number, number, number] | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || (pred && !pred(i))) continue;
    const x = i % w, y = (i - x) / w;
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : [x0, y0, x1, y1];
}

/** Moving average along an axis (edge-replicated). */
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

export interface Flow { cx: Float32Array; sy: Float32Array; rel: Float32Array; strength: Float32Array }

/** A direction field from doubled-angle vectors (cos 2ψ, sin 2ψ), each
 *  weighted by how sure it is, averaged over `sigma`: per pixel the
 *  direction ψ (as cos 2ψ / sin 2ψ), a 0..1 reliability (how the
 *  neighbourhood agrees) and the mean weight. */
export function directionField(Vx: Float32Array, Vy: Float32Array, w: number, h: number, sigma: number): Flow {
  const n = w * h;
  const sx = boxGauss(Vx, w, h, sigma), sy = boxGauss(Vy, w, h, sigma);
  const energy = boxGauss(Float32Array.from(Vx, (_, i) => Math.hypot(Vx[i], Vy[i])), w, h, sigma);
  const cx = new Float32Array(n), cy = new Float32Array(n), rel = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = Math.hypot(sx[i], sy[i]);
    cx[i] = m > 1e-12 ? sx[i] / m : 0;
    cy[i] = m > 1e-12 ? sy[i] / m : 1;
    rel[i] = energy[i] > 1e-9 ? m / energy[i] : 0;
  }
  return { cx, sy: cy, rel, strength: energy };
}

/** The structure tensor of a luma field, as the flow ALONG its structures:
 *  `sigmaT` smooths the tensor, `sigmaAvg` averages the orientations over a
 *  neighbourhood (a raw per-pixel orientation is noise wherever the
 *  structure is faint). */
export function tensorFlow(L: Float32Array, w: number, h: number, sigmaT: number, sigmaAvg: number): Flow {
  const n = w * h;
  const Ls = boxGauss(L, w, h, 1.2);
  const Jxx = new Float32Array(n), Jxy = new Float32Array(n), Jyy = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = (Ls[i + 1] - Ls[i - 1]) * 0.5, gy = (Ls[i + w] - Ls[i - w]) * 0.5;
    Jxx[i] = gx * gx; Jxy[i] = gx * gy; Jyy[i] = gy * gy;
  }
  const Txx = boxGauss(Jxx, w, h, sigmaT), Txy = boxGauss(Jxy, w, h, sigmaT), Tyy = boxGauss(Jyy, w, h, sigmaT);
  // the minor axis is the major one + 90°: its doubled-angle vector is the negated one
  return directionField(Float32Array.from(Txx, (_, i) => -(Txx[i] - Tyy[i])), Float32Array.from(Txy, (_, i) => -2 * Txy[i]), w, h, sigmaAvg);
}

/** The isophotes of a smoothed field — the structures run ACROSS its
 *  gradient. `strength` is how hard the form turns (luma per px). */
export function isophotesOf(field: Float32Array, w: number, h: number, sigma: number): Flow {
  const n = w * h;
  const F = boxGauss(field, w, h, 3);
  const gx = new Float32Array(n), gy = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    gx[i] = (F[i + 1] - F[i - 1]) * 0.5; gy[i] = (F[i + w] - F[i - w]) * 0.5;
  }
  const d = directionField(Float32Array.from(gx, (_, i) => gx[i] * gx[i] - gy[i] * gy[i]), Float32Array.from(gx, (_, i) => -2 * gx[i] * gy[i]), w, h, sigma);
  d.strength = boxGauss(Float32Array.from(gx, (_, i) => Math.hypot(gx[i], gy[i])), w, h, sigma);
  return d;
}
