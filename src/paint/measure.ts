/**
 * Measurement kernels — the numbers behind a look (the iteration list's
 * 3.2), shared by the agent's `compo probe` and the editor's histogram and
 * info panels. Nearly every shape of the portrait was found by a scan like
 * these, written as a throwaway script: a histogram with its percentiles
 * inside a mask, the difference against a reference, a row or column
 * profile, a line tracked through a picture, and the direction field the
 * strokes should follow. Pure functions over RGBA at document resolution;
 * a weight plane (a mask, 0..255) limits what counts.
 */

export interface Rect { x: number; y: number; w: number; h: number }
export type PlaneChannel = 'luma' | 'r' | 'g' | 'b' | 'a';

export const lumaAt = (d: Uint8ClampedArray, i: number): number => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

const channelAt = (d: Uint8ClampedArray, i: number, ch: PlaneChannel): number =>
  ch === 'luma' ? lumaAt(d, i) : d[i + (ch === 'r' ? 0 : ch === 'g' ? 1 : ch === 'b' ? 2 : 3)];

/** Whether the pixel counts: opaque, and under the weight plane when there is one. */
const counts = (d: Uint8ClampedArray, p: number, weight: Uint8Array | null): boolean =>
  d[p * 4 + 3] >= 128 && (!weight || weight[p] >= 128);

// ── histogram and statistics ─────────────────────────────────────────

export interface Histogram {
  bins: number;
  /** per-bin pixel counts of luma and of each channel */
  luma: number[];
  r: number[];
  g: number[];
  b: number[];
  /** the pixels that counted */
  count: number;
}

/** Luma (rounded) and channel histograms over a whole raster. `bins` 256
 *  gives exact percentiles; fewer merge for a display. */
export function histogram(d: Uint8ClampedArray, w: number, h: number, weight: Uint8Array | null = null, bins = 256): Histogram {
  const luma = new Array<number>(bins).fill(0);
  const r = new Array<number>(bins).fill(0);
  const g = new Array<number>(bins).fill(0);
  const b = new Array<number>(bins).fill(0);
  let count = 0;
  const shift = bins === 256 ? 0 : Math.log2(256 / bins);
  for (let p = 0; p < w * h; p++) {
    if (!counts(d, p, weight)) continue;
    count++;
    luma[Math.min(bins - 1, Math.round(lumaAt(d, p * 4)) >> shift)]++;
    r[d[p * 4] >> shift]++;
    g[d[p * 4 + 1] >> shift]++;
    b[d[p * 4 + 2] >> shift]++;
  }
  return { bins, luma, r, g, b, count };
}

export interface ChannelStats {
  mean: number;
  std: number;
  min: number;
  max: number;
  p1: number;
  p5: number;
  p50: number;
  p95: number;
  p99: number;
}

/** The p-quantile (0..1) of a histogram, interpolated inside its bin, in 0..255. */
export function percentile(hist: number[], p: number): number {
  const total = hist.reduce((s, n) => s + n, 0);
  if (!total) return 0;
  const target = Math.min(total - 0.5, Math.max(0, p * total - 0.5));
  let run = 0;
  const size = 256 / hist.length;
  for (let k = 0; k < hist.length; k++) {
    if (run + hist[k] > target) {
      // the place inside the bin where the target-th pixel lies; with 256
      // bins a bin is one value, and the value itself is the answer
      const inside = hist.length === 256 ? 0 : (target - run + 0.5) / hist[k];
      return (k + inside) * size;
    }
    run += hist[k];
  }
  return 255;
}

/** mean, spread, extremes and percentiles from a 256-bin histogram */
export function statsOf(hist: number[]): ChannelStats {
  const total = hist.reduce((s, n) => s + n, 0);
  if (!total) return { mean: 0, std: 0, min: 0, max: 0, p1: 0, p5: 0, p50: 0, p95: 0, p99: 0 };
  let sum = 0;
  let min = -1;
  let max = -1;
  for (let v = 0; v < 256; v++) {
    if (!hist[v]) continue;
    sum += v * hist[v];
    if (min < 0) min = v;
    max = v;
  }
  const mean = sum / total;
  let sq = 0;
  for (let v = 0; v < 256; v++) sq += hist[v] * (v - mean) * (v - mean);
  const q = (p: number): number => Math.round(percentile(hist, p) * 10) / 10;
  return {
    mean: Math.round(mean * 10) / 10,
    std: Math.round(Math.sqrt(sq / total) * 10) / 10,
    min, max,
    p1: q(0.01), p5: q(0.05), p50: q(0.5), p95: q(0.95), p99: q(0.99),
  };
}

export interface DiffStats {
  /** the pixels where both pictures are opaque (and under the weight) */
  pixels: number;
  /** mean of render − reference, per channel, then luma */
  meanSigned: [number, number, number, number];
  /** mean of |render − reference|, per channel, then luma */
  meanAbs: [number, number, number, number];
  /** root mean square of the per-pixel luma difference */
  rms: number;
  maxAbs: number;
  /** 95% of the pixels differ by less than this (largest channel) */
  p95Abs: number;
}

/** render (`a`) against reference (`b`), pixel for pixel over the same raster. */
export function diffStats(a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number, weight: Uint8Array | null = null): DiffStats {
  let n = 0;
  const signed = [0, 0, 0, 0];
  const abs = [0, 0, 0, 0];
  let sq = 0;
  let maxAbs = 0;
  const absHist = new Array<number>(256).fill(0);
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    if (a[i + 3] < 128 || b[i + 3] < 128 || (weight && weight[p] < 128)) continue;
    n++;
    const da = lumaAt(a, i) - lumaAt(b, i);
    for (let c = 0; c < 3; c++) {
      const d = a[i + c] - b[i + c];
      signed[c] += d;
      abs[c] += Math.abs(d);
    }
    signed[3] += da;
    abs[3] += Math.abs(da);
    sq += da * da;
    const big = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    absHist[big]++;
    if (big > maxAbs) maxAbs = big;
  }
  const r1 = (v: number): number => Math.round((v / Math.max(1, n)) * 10) / 10;
  return {
    pixels: n,
    meanSigned: [r1(signed[0]), r1(signed[1]), r1(signed[2]), r1(signed[3])],
    meanAbs: [r1(abs[0]), r1(abs[1]), r1(abs[2]), r1(abs[3])],
    rms: Math.round(Math.sqrt(sq / Math.max(1, n)) * 10) / 10,
    maxAbs,
    p95Abs: Math.round(percentile(absHist, 0.95)),
  };
}

// ── profiles ─────────────────────────────────────────────────────────

/** The mean of a channel along every column (axis 'x') or every row (axis
 *  'y') of a rect — the scan that finds where a line or an edge sits. */
export function profile(d: Uint8ClampedArray, w: number, h: number, rect: Rect, axis: 'x' | 'y', ch: PlaneChannel, weight: Uint8Array | null = null): number[] {
  const out: number[] = [];
  if (axis === 'x') {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      let sum = 0;
      let n = 0;
      for (let y = rect.y; y < rect.y + rect.h; y++) {
        const p = y * w + x;
        if (!counts(d, p, weight)) continue;
        sum += channelAt(d, p * 4, ch);
        n++;
      }
      out.push(n ? Math.round((sum / n) * 10) / 10 : NaN);
    }
  } else {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      let sum = 0;
      let n = 0;
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const p = y * w + x;
        if (!counts(d, p, weight)) continue;
        sum += channelAt(d, p * 4, ch);
        n++;
      }
      out.push(n ? Math.round((sum / n) * 10) / 10 : NaN);
    }
  }
  return out;
}

// ── line tracking ────────────────────────────────────────────────────

export interface TrackAsk {
  /** walk along x (a mostly horizontal line) or y */
  axis: 'x' | 'y';
  /** the line's perpendicular coordinate where the walk starts */
  start: number;
  from: number;
  to: number;
  /** how far either side of the previous point the next one may sit */
  window: number;
  /** 'min' (a dark line), 'max' (a light line), 'edge' (the strongest step across the line) */
  find?: 'min' | 'max' | 'edge';
  /** with min / max: average ± this many pixels along the line before judging */
  band?: number;
  ch?: PlaneChannel;
}

export interface TrackResult {
  /** the tracked line, smoothed: [along, perpendicular] in raster pixels */
  points: Array<[number, number]>;
  /** the unsmoothed picks */
  raw: Array<[number, number]>;
  /** perpendicular extent of the smoothed line */
  range: [number, number];
  /** the mean absolute step between consecutive raw picks — a quiet line reads near 0 */
  jitter: number;
}

/** Follow a line through the picture: at each step look within `window` of
 *  the previous point for the darkest (or lightest, or steepest) place
 *  across the line, and chain the picks. The chain is what keeps a crossing
 *  line or a gap from pulling the track away; the result is smoothed. */
export function trackLine(d: Uint8ClampedArray, w: number, h: number, ask: TrackAsk, weight: Uint8Array | null = null): TrackResult {
  const find = ask.find ?? 'min';
  const band = Math.max(0, ask.band ?? 2);
  const ch = ask.ch ?? 'luma';
  const alongX = ask.axis === 'x';
  const at = (along: number, across: number): number | null => {
    // the mean over ±band ALONG the line, so a thin line is not lost between samples
    let sum = 0;
    let n = 0;
    for (let k = -band; k <= band; k++) {
      const a = along + k;
      if (a < 0 || a >= (alongX ? w : h) || across < 0 || across >= (alongX ? h : w)) continue;
      const p = alongX ? across * w + a : a * w + across;
      if (!counts(d, p, weight)) continue;
      sum += channelAt(d, p * 4, ch);
      n++;
    }
    return n ? sum / n : null;
  };
  const raw: Array<[number, number]> = [];
  let pos = ask.start;
  const dir = ask.to >= ask.from ? 1 : -1;
  for (let t = ask.from; dir * (ask.to - t) >= 0; t += dir) {
    let best: number | null = null;
    let bestV = find === 'min' ? Infinity : -Infinity;
    for (let c = Math.round(pos - ask.window); c <= Math.round(pos + ask.window); c++) {
      let v: number | null;
      if (find === 'edge') {
        // the slope across the line at c
        const lo = at(t, c - 1);
        const hi = at(t, c + 1);
        v = lo === null || hi === null ? null : Math.abs(hi - lo);
      } else {
        v = at(t, c);
      }
      if (v === null) continue;
      if (find === 'min' ? v < bestV : v > bestV) {
        bestV = v;
        best = c;
      }
    }
    if (best === null) continue; // nothing to read at this step
    pos = best;
    raw.push([t, pos]);
  }
  // a running mean of 5 along the picks
  const points = raw.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(raw.length - 1, i + 2); k++) {
      sum += raw[k][1];
      n++;
    }
    return [raw[i][0], Math.round((sum / n) * 10) / 10] as [number, number];
  });
  const cross = points.map((q) => q[1]);
  let jitter = 0;
  for (let i = 1; i < raw.length; i++) jitter += Math.abs(raw[i][1] - raw[i - 1][1]);
  return {
    points,
    raw,
    range: cross.length ? [Math.min(...cross), Math.max(...cross)] : [0, 0],
    jitter: raw.length > 1 ? Math.round((jitter / (raw.length - 1)) * 100) / 100 : 0,
  };
}

// ── the direction field ──────────────────────────────────────────────

export interface DirectionField {
  cols: number;
  rows: number;
  /** raster coordinates of the first sample */
  x0: number;
  y0: number;
  step: number;
  /** the direction ALONG the structure (a strand, an edge), degrees 0..179,
   *  measured from +x towards +y (image rows grow downwards) */
  angle: Float32Array;
  /** 0..1: how clearly one direction dominates at the sample */
  coherence: Float32Array;
}

/** The structure tensor over a (2r+1)² window at every `step`-th sample of
 *  a rect: the orientation the strokes should follow and how coherent it is.
 *  The tensor is averaged over the window, and a sample is left at 0 when
 *  fewer than half its window counts — a field measured on a region's own
 *  pixels is not pulled by what lies outside it. */
export function directionField(d: Uint8ClampedArray, w: number, h: number, rect: Rect, step: number, radius: number, weight: Uint8Array | null = null): DirectionField {
  const cols = Math.max(1, Math.ceil(rect.w / step));
  const rows = Math.max(1, Math.ceil(rect.h / step));
  const angle = new Float32Array(cols * rows);
  const coherence = new Float32Array(cols * rows);
  const lum = (x: number, y: number): number | null => {
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    const p = y * w + x;
    return counts(d, p, weight) ? lumaAt(d, p * 4) : null;
  };
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const cx = rect.x + Math.min(rect.w - 1, i * step + Math.floor(step / 2));
      const cy = rect.y + Math.min(rect.h - 1, j * step + Math.floor(step / 2));
      let jxx = 0;
      let jyy = 0;
      let jxy = 0;
      let n = 0;
      let all = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          all++;
          const x = cx + dx;
          const y = cy + dy;
          const l = lum(x - 1, y);
          const r = lum(x + 1, y);
          const u = lum(x, y - 1);
          const b = lum(x, y + 1);
          const m = lum(x, y);
          if (l === null || r === null || u === null || b === null || m === null) continue;
          const gx = (r - l) / 2;
          const gy = (b - u) / 2;
          jxx += gx * gx;
          jyy += gy * gy;
          jxy += gx * gy;
          n++;
        }
      }
      const k = j * cols + i;
      if (n < all / 2) continue;
      const tr = jxx + jyy;
      if (tr < 1e-6) continue;
      // the dominant eigenvector is the gradient direction (across the structure)
      const normal = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
      let along = (normal * 180) / Math.PI + 90;
      along %= 180;
      if (along < 0) along += 180;
      angle[k] = Math.round(along * 10) / 10;
      coherence[k] = Math.round((Math.hypot(jxx - jyy, 2 * jxy) / tr) * 1000) / 1000;
    }
  }
  return { cols, rows, x0: rect.x + Math.floor(step / 2), y0: rect.y + Math.floor(step / 2), step, angle, coherence };
}

/** A field as one character per sample — an arrow by sector where the
 *  direction is coherent, a dot where it is not. */
export function flowAscii(field: DirectionField, minCoherence = 0.4): string[] {
  // an orientation is mod 180: a line has no front — four arrows cover it
  const ARROWS = ['→', '↘', '↓', '↙'];
  const out: string[] = [];
  for (let j = 0; j < field.rows; j++) {
    let line = '';
    for (let i = 0; i < field.cols; i++) {
      const k = j * field.cols + i;
      if (field.coherence[k] < minCoherence) {
        line += '.';
        continue;
      }
      line += ARROWS[Math.round((((field.angle[k] % 180) + 180) % 180) / 45) % 4];
    }
    out.push(line);
  }
  return out;
}
