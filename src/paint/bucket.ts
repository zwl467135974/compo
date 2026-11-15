/**
 * 油漆桶 (T14): flood fill over a straight RGBA8 buffer — the same math
 * for the interactive bucket tool and the `paintBucket` op, so an agent
 * fill and a human fill agree bit-for-bit. Tolerance uses the wand's
 * Chebyshev metric with the soft tail (src/paint/replace.ts's match);
 * 间隙闭合 is a morphological closing on the match map (the flood crosses
 * gaps up to ~2r wide); 扩展 dilates the fill outward (PS's Expand).
 */

export interface BucketOptions {
  /** 0..1 — Chebyshev RGB distance under which a pixel matches */
  tolerance: number;
  /** flood only the contiguous region (PS's 连续); false = every match */
  contiguous: boolean;
  /** 间隙闭合半径 px (0 = off) */
  gapClose: number;
  /** 扩展 px — grow the fill outward past the matched edge */
  expand: number;
}

const t255 = (tolerance: number): number => Math.round(Math.min(1, Math.max(0, tolerance)) * 255);

/** Match map: 255 where the pixel sits within tolerance of `ref`'s RGB
 *  (alpha-independent, like the wand), with the replace kernel's soft tail
 *  at ¾..1× tolerance. */
function matchMap(px: Uint8ClampedArray, w: number, h: number, ref: [number, number, number], tolerance: number): Uint8Array {
  const t = t255(tolerance);
  const softFrom = Math.max(0, t - Math.max(1, Math.round(t / 4)));
  const out = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const d = Math.max(Math.abs(px[p] - ref[0]), Math.abs(px[p + 1] - ref[1]), Math.abs(px[p + 2] - ref[2]));
    if (d <= softFrom) out[i] = 255;
    else if (d <= t) out[i] = Math.round(255 * (1 - (d - softFrom) / Math.max(1, t - softFrom)));
  }
  return out;
}

/** Square structuring-element dilation/erosion over a byte mask. */
function morph(mask: Uint8Array, w: number, h: number, r: number, dilate: boolean): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(mask.length);
  const cmp = dilate ? Math.max : Math.min;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 255;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          v = cmp(v, mask[yy * w + xx]);
        }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** The fill region: 255 where the bucket paints. `seed` is a pixel index
 *  (y·w + x). With 间隙闭合 the match map is morphologically closed first
 *  so the flood bridges gaps ≤ 2r, then the result intersects the ORIGINAL
 *  match (plus the expand radius). */
export function bucketRegion(px: Uint8ClampedArray, w: number, h: number, seed: number, opts: BucketOptions): Uint8Array {
  const ref: [number, number, number] = [px[seed * 4], px[seed * 4 + 1], px[seed * 4 + 2]];
  let match = matchMap(px, w, h, ref, opts.tolerance);
  let search: Uint8Array = match;
  if (opts.gapClose > 0) {
    const r = Math.min(16, Math.round(opts.gapClose));
    search = morph(morph(match, w, h, r, true), w, h, r, false); // closing
  }
  let region = new Uint8Array(w * h);
  if (opts.contiguous) {
    // 4-connected flood over the search map's ≥½-strength pixels
    const gate = (m: Uint8Array, i: number): boolean => m[i] >= 128;
    const stack: number[] = [];
    if (gate(search, seed)) {
      region[seed] = 255;
      stack.push(seed);
    }
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i / w) | 0;
      if (x > 0 && gate(search, i - 1) && !region[i - 1]) {
        region[i - 1] = 255;
        stack.push(i - 1);
      }
      if (x < w - 1 && gate(search, i + 1) && !region[i + 1]) {
        region[i + 1] = 255;
        stack.push(i + 1);
      }
      if (y > 0 && gate(search, i - w) && !region[i - w]) {
        region[i - w] = 255;
        stack.push(i - w);
      }
      if (y < h - 1 && gate(search, i + w) && !region[i + w]) {
        region[i + w] = 255;
        stack.push(i + w);
      }
    }
    if (opts.gapClose > 0) {
      // only pixels that actually match (the closing may have crossed gaps)
      for (let i = 0; i < region.length; i++) {
        if (match[i] < 128) region[i] = 0;
      }
    }
  } else {
    for (let i = 0; i < region.length; i++) region[i] = match[i] >= 128 ? 255 : 0;
  }
  if (opts.expand > 0) {
    region = morph(region, w, h, Math.min(16, Math.round(opts.expand)), true);
  }
  return region;
}

/** Paint `color` through `region` into `px` (full opacity). Returns whether
 *  anything changed. */
export function applyBucket(px: Uint8ClampedArray, w: number, h: number, region: Uint8Array, color: [number, number, number]): boolean {
  const [r, g, b] = color;
  let changed = false;
  for (let i = 0, p = 0; i < region.length; i++, p += 4) {
    if (region[i] === 0) continue;
    if (px[p] === r && px[p + 1] === g && px[p + 2] === b && px[p + 3] === 255) continue;
    px[p] = r;
    px[p + 1] = g;
    px[p + 2] = b;
    px[p + 3] = 255;
    changed = true;
  }
  void w;
  void h;
  return changed;
}
