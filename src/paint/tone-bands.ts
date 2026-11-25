/**
 * Tone bands (the iteration list's 3.8) — the kernel behind "a flat colour
 * with a mask is a number, not a full-size image".
 *
 * A region's shading is read as a piecewise-linear curve from luminance to
 * colour: at each of `levels` ascending luma stops, the mean colour of the
 * source's pixels at that luminance. Fifteen hand-built layers of the
 * portrait are this measurement done by hand (`demo/paint/c-layers.ts` is
 * the hand-made run; its end stops are corrected here — see toneCurve): a
 * base layer in the darkest stop's colour over the whole region, and above
 * it one clipped solid layer per further stop whose mask ramps in between
 * two stops — so between stops the picture blends from one measured colour
 * to the next.
 *
 * Pure and dual-target: RGBA8 in, numbers and planes out.
 */

export type RGB = [number, number, number];

/** Rec. 709 luma of a straight-alpha pixel, 0..255. */
const luma = (d: Uint8ClampedArray, i: number): number => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

/** The luma field of a picture: each pixel's luma, times its alpha, with a
 *  box blur of `blur` px when asked — the low-pass the portrait's shading
 *  was read through (a raw luma would turn skin noise into tone steps). */
export function lumaField(d: Uint8ClampedArray, w: number, h: number, blur = 0): Float32Array {
  const n = w * h;
  let f = new Float32Array(n);
  for (let p = 0; p < n; p++) f[p] = (luma(d, p * 4) * d[p * 4 + 3]) / 255;
  const r = Math.max(0, Math.round(blur));
  if (r > 0) {
    // three box passes ≈ a Gaussian; each pass is separable and O(n)
    for (let pass = 0; pass < 3; pass++) {
      const tmp = new Float32Array(n);
      for (let y = 0; y < h; y++) {
        let sum = 0;
        for (let x = -r; x <= r; x++) sum += f[y * w + Math.min(w - 1, Math.max(0, x))];
        for (let x = 0; x < w; x++) {
          tmp[y * w + x] = sum / (2 * r + 1);
          sum += f[y * w + Math.min(w - 1, x + r + 1)] - f[y * w + Math.max(0, x - r)];
        }
      }
      const out = new Float32Array(n);
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (let y = 0; y < h; y++) {
          out[y * w + x] = sum / (2 * r + 1);
          sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
        }
      }
      f = out;
    }
  }
  return f;
}

/** Two stops closer than this (luma, 0..255) are one tone: the plate between
 *  them would be a hairline, and both would carry the same colour. */
const MIN_GAP = 6;

/** `count` ascending luma stops spanning what the region holds: equal-population
 *  quantiles of the field, cut at its 2nd and 98th percentile so a few
 *  outlier pixels do not stretch the range. Equal population assumes the tones
 *  spread evenly — a region that is mostly one flat tone puts three of five
 *  stops inside that tone (85, 85, 86 on a portrait over a flat backdrop), and
 *  the layers between them come out empty. So a pair closer than MIN_GAP
 *  gives up a stop, and the widest gap is split at the mass inside it; a
 *  region with fewer tones than asked yields fewer stops, not duplicates. */
export function autoLevels(field: Float32Array, weight: ArrayLike<number> | null, count: number): number[] {
  const hist = new Float64Array(257);
  let total = 0;
  for (let p = 0; p < field.length; p++) {
    const wt = weight ? weight[p] : 1;
    if (wt <= 0) continue;
    const v = Math.min(256, Math.max(0, field[p]));
    const lo = Math.floor(v);
    const t = v - lo;
    hist[lo] += wt * (1 - t);
    hist[Math.min(256, lo + 1)] += wt * t;
    total += wt;
  }
  if (total <= 0) return Array.from({ length: count }, (_, k) => (255 * k) / Math.max(1, count - 1));
  const at = (q: number): number => {
    const want = q * total;
    let run = 0;
    for (let b = 0; b <= 256; b++) {
      run += hist[b];
      if (run >= want) return b;
    }
    return 256;
  };
  const levels = Array.from({ length: count }, (_, k) => at(0.02 + (0.96 * k) / Math.max(1, count - 1)));
  if (levels.length < 2) return levels;
  /** mass of the pixels strictly between two stops */
  const massBetween = (a: number, b: number): number => {
    let m = 0;
    for (let i = Math.floor(a) + 1; i <= Math.floor(b); i++) m += hist[i] ?? 0;
    return m;
  };
  /** the bin holding half the mass between two stops */
  const middle = (a: number, b: number): number => {
    const mass = massBetween(a, b);
    if (mass <= 0) return (a + b) / 2;
    let run = 0;
    for (let i = Math.floor(a) + 1; i <= Math.floor(b); i++) {
      run += hist[i] ?? 0;
      if (run >= mass / 2) return i;
    }
    return (a + b) / 2;
  };
  /** gaps between neighbouring stops, widest first */
  const gaps = (): number[] => levels.slice(1).map((_, k) => k).sort((x, y) => (levels[y + 1] - levels[y]) - (levels[x + 1] - levels[x]));
  // a split earns its stop only when both sides hold pixels (1% of the region
  // each) — two tones with nothing between them stay two stops
  const minMass = total * 0.01;
  /** where the gap after stop `k` takes a stop, or null when it has no room */
  const split = (k: number): number | null => {
    const a = levels[k];
    const b = levels[k + 1];
    if (b - a < 2 * MIN_GAP) return null;
    const mid = Math.min(b - MIN_GAP, Math.max(a + MIN_GAP, middle(a, b)));
    return massBetween(a, mid) >= minMass && massBetween(mid, b) >= minMass ? mid : null;
  };
  for (let turn = 0; turn < 4 * count && levels.length >= 2; turn++) {
    const order = gaps();
    const tight = order[order.length - 1];
    if (levels[tight + 1] - levels[tight] >= MIN_GAP) break;
    levels.splice(tight + 1, 1);
    if (levels.length < 2) break;
    // the stop goes where the tones have room: the widest gap that splits in two
    for (const k of gaps()) {
      const mid = split(k);
      if (mid !== null) {
        levels.splice(k + 1, 0, mid);
        break;
      }
    }
  }
  return levels;
}

export interface ToneStop {
  /** the luma the stop sits at, 0..255 */
  level: number;
  /** the mean colour of the source's pixels at this luminance */
  color: RGB;
  /** how much of the region voted for the stop (weight) */
  votes: number;
}

/** The luminance→colour curve of a region: at each stop, the mean colour of
 *  the source's pixels AT that luminance — a triangular window centred on
 *  the stop, half as wide as its widest gap to a neighbouring stop. The
 *  portrait's script let each pixel vote for the two stops it sat between,
 *  which makes an end stop the mean of everything beyond it (a gray ramp
 *  through the stops 64/128/192 measured 49/128/207 there; it measures
 *  64/128/192 here). A stop too few pixels voted for takes its neighbours'
 *  interpolation. */
export function toneCurve(d: Uint8ClampedArray, field: Float32Array, weight: ArrayLike<number> | null, levels: number[]): ToneStop[] {
  const n = levels.length;
  const sum: RGB[] = levels.map(() => [0, 0, 0]);
  const votes: number[] = levels.map(() => 0);
  // half the widest gap to a neighbouring stop, per stop
  const reach = levels.map((_, k) => {
    const left = k > 0 ? levels[k] - levels[k - 1] : 0;
    const right = k < n - 1 ? levels[k + 1] - levels[k] : 0;
    return Math.max(left, right) / 2;
  });
  const add = (j: number, v: number, wt: number, p: number, a: number): void => {
    const h = reach[j];
    const f = h > 0 ? 1 - Math.abs(v - levels[j]) / h : 1;
    if (f <= 0) return;
    const w = wt * f * a;
    sum[j][0] += (d[p * 4] * w) / a;
    sum[j][1] += (d[p * 4 + 1] * w) / a;
    sum[j][2] += (d[p * 4 + 2] * w) / a;
    votes[j] += w;
  };
  for (let p = 0; p < field.length; p++) {
    const wt = weight ? weight[p] : 1;
    if (wt <= 0) continue;
    const a = d[p * 4 + 3] / 255;
    if (a <= 0) continue;
    const v = field[p];
    let lo = 0;
    while (lo < n - 2 && v > levels[lo + 1]) lo++;
    // only the stop below and the stop above can be within reach (a single
    // stop takes every pixel: the mean colour of the whole region)
    add(lo, v, wt, p, a);
    if (lo + 1 < n) add(lo + 1, v, wt, p, a);
  }
  const MIN_VOTES = 40;
  const known: Array<RGB | null> = sum.map((s, j) => (votes[j] >= MIN_VOTES ? [s[0] / votes[j], s[1] / votes[j], s[2] / votes[j]] : null));
  for (let j = 0; j < n; j++) {
    if (known[j]) continue;
    let a = j - 1;
    let b = j + 1;
    while (a >= 0 && !known[a]) a--;
    while (b < n && !known[b]) b++;
    if (a < 0 && b >= n) known[j] = [128, 128, 128];
    else if (a < 0) known[j] = [...known[b]!] as RGB;
    else if (b >= n) known[j] = [...known[a]!] as RGB;
    else {
      const t = levels[b] === levels[a] ? 0 : (levels[j] - levels[a]) / (levels[b] - levels[a]);
      known[j] = known[a]!.map((v, c) => v + (known[b]![c] - v) * t) as RGB;
    }
  }
  return levels.map((level, j) => ({ level, color: known[j]!.map((v) => Math.min(255, Math.max(0, v))) as RGB, votes: votes[j] }));
}

/** Stops whose measured colour is the previous kept stop's (every channel
 *  within `tolerance`) carry nothing a plate could show: a portrait over a
 *  flat backdrop measures the backdrop's colour at luma 85 and again at 99 —
 *  the blur's bleed at the subject's edge. They go, and the ramp to the next
 *  stop starts from the one that kept the colour. */
export function pruneStops(stops: ToneStop[], tolerance = 8): ToneStop[] {
  const kept: ToneStop[] = [];
  for (const s of stops) {
    const last = kept[kept.length - 1];
    if (last && last.color.every((v, c) => Math.abs(v - s.color[c]) <= tolerance)) continue;
    kept.push(s);
  }
  return kept;
}

/** Where the field has climbed from `lo` to `hi`: 0 below `lo`, 1 at `hi`
 *  and above, a linear ramp between — the mask of the solid layer that
 *  carries the colour of stop `hi`. Nothing is revealed outside the region
 *  (the base layer's mask holds the region; this only shapes the tone). */
export function rampMask(field: Float32Array, lo: number, hi: number): Float32Array {
  const out = new Float32Array(field.length);
  const span = hi - lo;
  for (let p = 0; p < field.length; p++) {
    if (span <= 0) {
      out[p] = field[p] >= hi ? 1 : 0;
      continue;
    }
    out[p] = Math.min(1, Math.max(0, (field[p] - lo) / span));
  }
  return out;
}

/** A 0..1 plane as an opaque gray PNG-ready RGBA raster (white = reveal). */
export function grayPlane(plane: ArrayLike<number>, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const v = Math.round(255 * Math.min(1, Math.max(0, plane[p])));
    out[p * 4] = v;
    out[p * 4 + 1] = v;
    out[p * 4 + 2] = v;
    out[p * 4 + 3] = 255;
  }
  return out;
}
