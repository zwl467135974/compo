/**
 * field-strokes — strokes planned along a direction field MEASURED on the
 * picture (the iteration list's 3.9). The portrait's stroke round — the one
 * that took the craft score from 28 to 40 — painted its strands on a raw
 * canvas because no op could plan them; what it measured is in here:
 *
 *   flowField             the structure tensor of a luma plane, averaged over
 *                         a radius, on the REGION'S OWN pixels only: the flow
 *                         along the structures, and how far the neighbourhood
 *                         agrees on it
 *   planFieldStrokes      seeds on a jittered grid, each followed both ways
 *                         along the flow until it leaves the region or the
 *                         direction stops being trusted; a stroke takes the
 *                         palette colour nearest its own mean tone
 *   fieldStrokeRecords    the plan as strokes-as-data (the v2 brush records
 *                         every strokes op stores)
 *   rasterizeFieldStrokes the plan rasterized in-process by the shared brush
 *                         engine — no cap on the count, and the recipe stands
 *                         in for the records
 *
 * Deterministic: one seeded PRNG, one seed → one plan. Dual-target: no DOM,
 * no node APIs — the editor's dialog and the `fieldStrokes` op run the same
 * functions, so what the one previews the other writes.
 */
import { autoLevels, lumaField, pruneStops, toneCurve } from './tone-bands.js';
import { Stroke } from './stroke.js';
import { mulberry32 } from './stroke-planner.js';
import { RasterStore } from './tiles.js';

// ── box filters ──────────────────────────────────────────────────────

const clamp = (v: number, max: number): number => (v < 0 ? 0 : v > max ? max : v);

/** Sum over a (2r+1)² box, separable running sums, the picture's edges
 *  clamped (a border pixel stands in for the samples beyond it). */
function boxSum(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return Float32Array.from(src);
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + clamp(x, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum;
      sum += src[row + clamp(x + r + 1, w - 1)] - src[row + clamp(x - r, w - 1)];
    }
  }
  const out = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[clamp(y, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum;
      sum += tmp[clamp(y + r + 1, h - 1) * w + x] - tmp[clamp(y - r, h - 1) * w + x];
    }
  }
  return out;
}

const boxMean = (src: Float32Array, w: number, h: number, r: number): Float32Array => {
  const out = boxSum(src, w, h, r);
  const inv = 1 / ((2 * r + 1) ** 2);
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return out;
};

// ── the direction field ──────────────────────────────────────────────

export interface FlowField {
  /** cos 2ψ of the direction ALONG the structures; ψ is in radians from +x towards +y */
  cx: Float32Array;
  /** sin 2ψ */
  sy: Float32Array;
  /** 0..1: the tensor's own anisotropy times how far the neighbourhood
   *  agrees on the direction. 0 off the region and where the luma is flat. */
  rel: Float32Array;
}

/** The structure tensor of a luma plane at every pixel, averaged over a box
 *  of `radius`, then the orientations averaged once more over the same box:
 *  the flow along the picture's structures (the tensor's minor axis) and how
 *  much it can be trusted.
 *
 *  Only the region's own pixels are measured. Off the region the luma reads
 *  as the region's mean and no tensor sample is taken, and the average is
 *  divided by the samples that do count — so a strong edge just outside (a
 *  cut-out's edge against the paper, a neighbouring shape) does not steer
 *  the strokes near the boundary. `region` null measures the whole plane. */
export function flowField(luma: Float32Array, w: number, h: number, radius: number, region: Float32Array | null): FlowField {
  const n = w * h;
  const cx = new Float32Array(n);
  const sy = new Float32Array(n);
  const rel = new Float32Array(n);
  if (n === 0 || w < 3 || h < 3) return { cx, sy, rel };
  const r = Math.max(0, Math.round(radius));
  const inRegion = (i: number): boolean => !region || region[i] >= 0.5;

  let L: Float32Array = new Float32Array(n);
  if (region) {
    let mean = 0;
    let count = 0;
    for (let i = 0; i < n; i++) if (region[i] >= 0.5) { mean += luma[i]; count++; }
    mean = count ? mean / count : 0;
    for (let i = 0; i < n; i++) L[i] = inRegion(i) ? luma[i] : mean;
  } else {
    L.set(luma);
  }
  // noise in the luma is noise in the tensor: a light smoothing first (two
  // box passes ≈ a Gaussian of σ 1.3)
  L = boxMean(L, w, h, 1);
  L = boxMean(L, w, h, 1);

  const jxx = new Float32Array(n);
  const jxy = new Float32Array(n);
  const jyy = new Float32Array(n);
  const cnt = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!inRegion(i)) continue;
      const gx = (L[i + 1] - L[i - 1]) * 0.5;
      const gy = (L[i + w] - L[i - w]) * 0.5;
      jxx[i] = gx * gx;
      jxy[i] = gx * gy;
      jyy[i] = gy * gy;
      cnt[i] = 1;
    }
  }
  jxx.set(boxSum(jxx, w, h, r));
  jxy.set(boxSum(jxy, w, h, r));
  jyy.set(boxSum(jyy, w, h, r));
  cnt.set(boxSum(cnt, w, h, r));

  // a sample needs a fair share of its box inside the region to mean anything
  const need = Math.max(4, 0.2 * (2 * r + 1) ** 2);
  const ux = new Float32Array(n);
  const uy = new Float32Array(n);
  const anisotropy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (cnt[i] < need) continue;
    const tr = jxx[i] + jyy[i];
    if (tr < 1e-3) continue; // flat
    const vx = -(jxx[i] - jyy[i]); // the minor axis: the major one's doubled-angle vector, negated
    const vy = -2 * jxy[i];
    const m = Math.hypot(vx, vy);
    ux[i] = vx / m;
    uy[i] = vy / m;
    anisotropy[i] = m / tr;
  }
  if (r > 0) {
    // orientations are mod π and their signs are noise: average the doubled-angle unit vectors
    const ones = new Float32Array(n);
    for (let i = 0; i < n; i++) if (ux[i] || uy[i]) ones[i] = 1;
    const ax = boxSum(ux, w, h, r);
    const ay = boxSum(uy, w, h, r);
    const ac = boxSum(ones, w, h, r);
    for (let i = 0; i < n; i++) {
      const k = ac[i] > 0 ? 1 / ac[i] : 0;
      ux[i] = ax[i] * k;
      uy[i] = ay[i] * k;
    }
  }
  for (let i = 0; i < n; i++) {
    // the field exists on the region only: just outside it the box still
    // holds inside samples, but no stroke may start there
    if (!inRegion(i) || cnt[i] < need || anisotropy[i] === 0) continue;
    const m = Math.hypot(ux[i], uy[i]);
    if (m < 1e-6) continue;
    cx[i] = ux[i] / m;
    sy[i] = uy[i] / m;
    rel[i] = Math.min(1, anisotropy[i] * m);
  }
  return { cx, sy, rel };
}

/** ψ (radians, −π/2..π/2] at a pixel — the direction a stroke follows */
export const flowAngleAt = (flow: FlowField, i: number): number => 0.5 * Math.atan2(flow.sy[i], flow.cx[i]);

// ── parameters ───────────────────────────────────────────────────────

export type Range = number | [number, number];
export type RGB = [number, number, number];

export interface FieldStrokeParams {
  /** the tensor's averaging radius, px */
  radius: number;
  /** px between seeds — the density (smaller is denser) */
  spacing: number;
  /** a stroke's length, px, walked half each way */
  length: [number, number];
  /** brush diameter, px */
  width: [number, number];
  /** a stroke's opacity cap */
  opacity: [number, number];
  hardness: number;
  /** the walk's step, px */
  step: number;
  /** a stroke stops where the field's trust falls below this (0..1) */
  minCoherence: number;
  /** no stroke starts where the tone field is darker than this (0 = anywhere):
   *  in a crease a dark stroke is a smear, not shading */
  toneBelow: number;
  /** seeds keep this far from the region's edge, px; 0 = half the widest brush + 1 */
  erode: number;
  /** 0 = even pressure, 1 = the ends fade out entirely */
  taper: number;
  /** per-stroke luma jitter of the colour, 0..255 */
  jitter: number;
  /** the chance a stroke takes a neighbouring palette level */
  shift: number;
  seed: number;
}

export const FIELD_STROKE_DEFAULTS: FieldStrokeParams = {
  radius: 6, spacing: 4, length: [12, 30], width: [1, 2], opacity: [0.35, 0.65], hardness: 0.85,
  step: 2, minCoherence: 0.1, erode: 0, taper: 0.6, jitter: 6, shift: 0.2, seed: 7, toneBelow: 0,
};

const pair = (v: Range | undefined, fallback: [number, number], what: string, lo: number, hi: number): [number, number] => {
  if (v !== undefined && Array.isArray(v) && v.length !== 2) throw new Error(`fieldStrokes: ${what} is a number or [min, max]`);
  const p: [number, number] = v === undefined ? [...fallback] : Array.isArray(v) ? [v[0], v[1]] : [v, v];
  if (!p.every((x) => Number.isFinite(x)) || Math.min(p[0], p[1]) < lo || Math.max(p[0], p[1]) > hi) {
    throw new Error(`fieldStrokes: ${what} must be ${lo}..${hi} (a number or [min, max])`);
  }
  return [Math.min(p[0], p[1]), Math.max(p[0], p[1])];
};
const single = (v: number | undefined, fallback: number, what: string, lo: number, hi: number): number => {
  const x = v === undefined ? fallback : v;
  if (!Number.isFinite(x) || x < lo || x > hi) throw new Error(`fieldStrokes: ${what} must be ${lo}..${hi}`);
  return x;
};

/** What a caller passes: any parameter, a range as one number or a pair */
export type FieldStrokeAsk = Partial<Omit<FieldStrokeParams, 'length' | 'width' | 'opacity'>> & { length?: Range; width?: Range; opacity?: Range };

/** The parameters of a run: the given ones over the defaults, every range
 *  normalized to an ascending pair, every value checked. */
export function fieldStrokeParams(given: FieldStrokeAsk = {}): FieldStrokeParams {
  const d = FIELD_STROKE_DEFAULTS;
  const p: FieldStrokeParams = {
    radius: single(given.radius, d.radius, 'radius', 0, 200),
    spacing: single(given.spacing, d.spacing, 'spacing', 0.5, 400),
    length: pair(given.length, d.length, 'length', 1, 4000),
    width: pair(given.width, d.width, 'width', 0.5, 200),
    opacity: pair(given.opacity, d.opacity, 'opacity', 0.01, 1),
    hardness: single(given.hardness, d.hardness, 'hardness', 0, 1),
    step: single(given.step, d.step, 'step', 0.5, 50),
    minCoherence: single(given.minCoherence, d.minCoherence, 'minCoherence', 0, 1),
    erode: single(given.erode, d.erode, 'erode', 0, 200),
    taper: single(given.taper, d.taper, 'taper', 0, 1),
    jitter: single(given.jitter, d.jitter, 'jitter', 0, 128),
    shift: single(given.shift, d.shift, 'shift', 0, 1),
    seed: Math.trunc(single(given.seed, d.seed, 'seed', 0, 2147483647)),
    toneBelow: single(given.toneBelow, d.toneBelow, 'toneBelow', 0, 255),
  };
  if (p.erode === 0) p.erode = Math.max(1, Math.round(p.width[1] / 2) + 1);
  return p;
}

// ── the palette ──────────────────────────────────────────────────────

export interface PaletteStop {
  /** the luma the stop sits at, 0..255 */
  level: number;
  color: RGB;
}

/** The palette measured off a picture over a region — the tone-bands curve
 *  (the iteration list's 3.8): at `bands` equal-population stops, or at the
 *  given `levels`, the mean colour of the pixels at that luminance. The luma
 *  is read through a low-pass of `blur` px — 1 by default where tone bands
 *  take 4: a plate wants a calm field, a strand wants its own light. */
export function measurePalette(d: Uint8ClampedArray, w: number, h: number, weight: ArrayLike<number> | null, ask: { bands?: number; levels?: number[]; blur?: number }): { stops: PaletteStop[]; field: Float32Array } {
  const blur = ask.blur ?? 1;
  const field = lumaField(d, w, h, blur);
  if (ask.levels !== undefined && (!Array.isArray(ask.levels) || ask.levels.length === 0 || ask.levels.some((l) => !Number.isFinite(l)))) {
    throw new Error('fieldStrokes: palette.levels is a non-empty list of luminances (0..255)');
  }
  const bands = ask.levels ?? autoLevels(field, weight, ask.bands ?? 5);
  if (bands.length < 1) throw new Error('fieldStrokes: palette.bands is 1 or more (or palette.levels has an entry)');
  const curve = pruneStops(toneCurve(d, field, weight, bands));
  const stops: PaletteStop[] = curve.map((s) => ({ level: s.level, color: s.color.map((v) => Math.round(v)) as RGB }));
  if (!stops.length) throw new Error('fieldStrokes: the region is empty — nothing to measure a palette from');
  return { stops, field };
}

/** An explicit palette as stops: each colour sits at its own luma. */
export function paletteOf(colors: RGB[]): PaletteStop[] {
  if (!Array.isArray(colors) || colors.length === 0) throw new Error('fieldStrokes: palette.colors needs at least one [r, g, b]');
  return colors
    .map((c) => {
      if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => Number.isFinite(v) && v >= 0 && v <= 255)) throw new Error('fieldStrokes: palette.colors must be [r, g, b] triplets in 0..255');
      return { level: 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], color: [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])] as RGB };
    })
    .sort((a, b) => a.level - b.level);
}

// ── the plan ─────────────────────────────────────────────────────────

export interface PlannedStroke {
  /** x0, y0, x1, y1, … in document pixels, tail to head */
  pts: Float32Array;
  /** per point, 0..1 */
  press: Float32Array;
  color: RGB;
  width: number;
  opacity: number;
  hardness: number;
}

export interface FieldStrokePlan {
  strokes: PlannedStroke[];
  stops: PaletteStop[];
  /** how many seeds fell inside the region (before any was dropped) */
  seeds: number;
}

/** Plan the strokes: seeds on a jittered, half-offset grid inside the eroded
 *  region, each followed along `flow` both ways for its length; a stroke
 *  ends where it leaves the region or the field's trust drops below
 *  `minCoherence`, and is dropped under four points. Its colour is the
 *  palette stop nearest the mean of `tone` (a luma field, 0..255) along its
 *  own path — a stroke takes the colour of the level it lies in. */
export function planFieldStrokes(flow: FlowField, w: number, h: number, tone: Float32Array, region: Float32Array | null, stops: PaletteStop[], p: FieldStrokeParams): FieldStrokePlan {
  const n = w * h;
  const rnd = mulberry32(p.seed);
  const pick = (r: [number, number]): number => r[0] + (r[1] - r[0]) * rnd();
  const at = (f: Float32Array, x: number, y: number): number => f[clamp(Math.round(y), h - 1) * w + clamp(Math.round(x), w - 1)];

  // seeds keep clear of the region's edge: a stroke starting on it fringes it
  let inside: Uint8Array | null = null;
  const e = Math.round(p.erode);
  if (region && n > 0) {
    const bin = new Float32Array(n);
    for (let i = 0; i < n; i++) bin[i] = region[i] >= 0.5 ? 1 : 0;
    const s = boxSum(bin, w, h, e);
    const full = (2 * e + 1) ** 2;
    inside = new Uint8Array(n);
    for (let i = 0; i < n; i++) inside[i] = s[i] >= full - 1e-3 ? 1 : 0;
  }
  const ok = (x: number, y: number): boolean => x >= 1 && y >= 1 && x < w - 1 && y < h - 1 && (!inside || inside[(Math.round(y) * w + Math.round(x)) | 0] === 1);

  const strokes: PlannedStroke[] = [];
  let seeds = 0;
  const S = p.spacing;
  for (let y0 = e, row = 0; y0 < h - e; y0 += S, row++) {
    for (let x0 = e + (row % 2 ? S * 0.5 : 0); x0 < w - e; x0 += S) {
      const x = x0 + (rnd() - 0.5) * S * 0.9;
      const y = y0 + (rnd() - 0.5) * S * 0.9;
      const total = pick(p.length);
      const colourJitter = (rnd() - 0.5) * p.jitter;
      const width = pick(p.width);
      const opacity = pick(p.opacity);
      // the draws come before the region test: where the grid falls does not
      // change what a seed draws
      let shifted = 0;
      if (rnd() < p.shift && stops.length > 1) shifted = rnd() < 0.5 ? -1 : 1;
      if (!ok(x, y)) continue;
      seeds++;
      const i0 = Math.round(y) * w + Math.round(x);
      // checked after the draws, like the region test: where the grid falls
      // does not change what a seed draws
      if (tone[i0] < p.toneBelow) continue;
      if (flow.rel[i0] < p.minCoherence) continue;
      const psi0 = flowAngleAt(flow, i0);
      const steps = Math.max(2, Math.round(total / 2 / p.step));
      const half = (sgn: number): number[] => {
        const out: number[] = [];
        let px = x;
        let py = y;
        let hx = Math.cos(psi0) * sgn;
        let hy = Math.sin(psi0) * sgn;
        for (let k = 0; k < steps; k++) {
          const i = Math.round(py) * w + Math.round(px);
          if (flow.rel[i] < p.minCoherence) break;
          const psi = flowAngleAt(flow, i);
          let dx = Math.cos(psi);
          let dy = Math.sin(psi);
          // an orientation has no front: keep going the way we came
          if (dx * hx + dy * hy < 0) { dx = -dx; dy = -dy; }
          hx = hx * 0.55 + dx * 0.45;
          hy = hy * 0.55 + dy * 0.45;
          const m = Math.hypot(hx, hy) || 1;
          px += (hx / m) * p.step;
          py += (hy / m) * p.step;
          if (!ok(px, py)) break;
          out.push(px, py);
        }
        return out;
      };
      const a = half(-1);
      const b = half(1);
      const count = 1 + (a.length + b.length) / 2;
      if (count < 4) continue;
      const pts = new Float32Array(count * 2);
      for (let k = 0; k < a.length; k += 2) {
        pts[a.length - 2 - k] = a[k];
        pts[a.length - 1 - k] = a[k + 1];
      }
      pts[a.length] = x;
      pts[a.length + 1] = y;
      pts.set(b, a.length + 2);

      // the tone along the stroke's own path
      let mean = 0;
      for (let k = 0; k < pts.length; k += 2) mean += at(tone, pts[k], pts[k + 1]);
      mean /= count;
      let k0 = 0;
      for (let k = 1; k < stops.length; k++) if (Math.abs(mean - stops[k].level) < Math.abs(mean - stops[k0].level)) k0 = k;
      const stop = stops[clamp(k0 + shifted, stops.length - 1)];
      // one luma offset: the channels move together, a little less in g and b
      const color: RGB = [
        Math.round(clamp(stop.color[0] + colourJitter, 255)),
        Math.round(clamp(stop.color[1] + colourJitter * 0.7, 255)),
        Math.round(clamp(stop.color[2] + colourJitter * 0.6, 255)),
      ];
      const press = new Float32Array(count);
      for (let k = 0; k < count; k++) press[k] = (1 - p.taper) + p.taper * Math.sin((Math.PI * k) / (count - 1));
      strokes.push({ pts, press, color, width, opacity, hardness: p.hardness });
    }
  }
  return { strokes, stops, seeds };
}

// ── the plan as a layer ──────────────────────────────────────────────

/** One planned stroke as a v2 brush record */
export type FieldStrokeRecord = {
  brush: { size: number; hardness: number; color: number[]; opacity: number; flow: number; spacing: number; pressure_size: boolean };
  points: Array<{ x: number; y: number; pressure: number }>;
  seed: number;
};

/** The plan as v2 brush records — the form `setStrokes` / `addStrokes`
 *  store and the native engine replays. */
export function fieldStrokeRecords(plan: FieldStrokePlan): FieldStrokeRecord[] {
  return plan.strokes.map((s) => {
    const points: Array<{ x: number; y: number; pressure: number }> = [];
    for (let k = 0; k < s.press.length; k++) points.push({ x: s.pts[2 * k], y: s.pts[2 * k + 1], pressure: Math.round(s.press[k] * 1000) / 1000 });
    return {
      brush: {
        size: Math.round(s.width * 100) / 100,
        hardness: s.hardness,
        // engine-native straight RGBA in 0..1 floats
        color: [+(s.color[0] / 255).toFixed(4), +(s.color[1] / 255).toFixed(4), +(s.color[2] / 255).toFixed(4), 1],
        opacity: Math.round(s.opacity * 1000) / 1000,
        flow: 1,
        spacing: 0.04,
        pressure_size: true,
      },
      points,
      // from where the stroke starts: the plan's own stream is not spent on it
      seed: (Math.imul(Math.round(s.pts[0] * 1000), 73856093) ^ Math.imul(Math.round(s.pts[1] * 1000), 19349663)) >>> 0,
    };
  });
}

/** The plan rasterized by the shared brush engine (the density-integration
 *  `Stroke`: a stroke caps at its own opacity however it overlaps itself).
 *  Straight-alpha RGBA over transparency. Pressure here thins the stroke
 *  where the records would narrow it — the two modes are not pixel-identical. */
export function rasterizeFieldStrokes(plan: FieldStrokePlan, w: number, h: number): Uint8ClampedArray {
  const store = new RasterStore(w, h);
  for (const s of plan.strokes) {
    const stroke = new Stroke(store, { opacity: s.opacity, eraser: false, color: s.color, selection: null }, { diameter: s.width, hardness: s.hardness });
    for (let k = 0; k < s.press.length; k++) stroke.lineTo(s.pts[2 * k], s.pts[2 * k + 1], s.press[k]);
    stroke.commit();
  }
  const out = new Uint8ClampedArray(w * h * 4);
  store.exportTo(out, w);
  return out;
}

// ── the plan through the paint engine ────────────────────────────────

/** The least of the paint engine's session the replay needs — the wasm
 *  shell's and the Node loader's (`editor/src/paint-engine.ts`): one stroke
 *  at a time over a fixed RGBA8 buffer. */
export interface StrokeSessionLike {
  readonly bytes: Uint8Array;
  stroke(op: FieldStrokeRecord): unknown;
  free(): void;
}
export interface StrokeEngineLike {
  session(pixels: Uint8Array, width: number, height: number): StrokeSessionLike;
}

/** The plan rasterized by the paint ENGINE: its own records replayed in
 *  order over a transparent buffer. This is what the op's `bake: 'native'`
 *  writes through the native binary and what the editor writes through the
 *  wasm shell — one core, so the two agree, and both are the pixels the
 *  records replay to. The loop yields every 256 strokes (a plan runs to tens
 *  of thousands) so a caller's label can keep counting. */
export async function replayFieldStrokes(engine: StrokeEngineLike, plan: FieldStrokePlan, w: number, h: number, onProgress?: (done: number, total: number) => void): Promise<Uint8ClampedArray> {
  const records = fieldStrokeRecords(plan);
  const session = engine.session(new Uint8Array(w * h * 4), w, h);
  try {
    for (let i = 0; i < records.length; i++) {
      session.stroke(records[i]);
      if ((i & 255) === 255) {
        onProgress?.(i + 1, records.length);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    // a copy: the bytes are a view into the engine's memory
    return new Uint8ClampedArray(session.bytes);
  } finally {
    session.free();
  }
}

// ── a run, end to end ────────────────────────────────────────────────

export interface FieldStrokePalette {
  /** measured off this picture instead of the direction source */
  from?: Uint8ClampedArray;
  bands?: number;
  levels?: number[];
  colors?: RGB[];
  /** given as stops — a colour at its own luma: the curve a tone layer recorded */
  stops?: PaletteStop[];
  blur?: number;
}

export interface FieldStrokeRun {
  /** the direction source's pixels at document size */
  source: Uint8ClampedArray;
  /** the region, 0..1 per pixel; null = the source's own opaque pixels when it has any, else the whole canvas */
  region?: Float32Array | null;
  w: number;
  h: number;
  palette?: FieldStrokePalette;
  params?: FieldStrokeAsk;
}

export interface FieldStrokeResult {
  plan: FieldStrokePlan;
  flow: FlowField;
  /** the region the strokes were planned in (0..1) */
  region: Float32Array | null;
  params: FieldStrokeParams;
}

/** One run: the field, the palette, the plan. What the op and the editor's
 *  dialog both call; the op then writes records or a bake, the dialog shows
 *  the plan and writes the bake. */
export function runFieldStrokes(run: FieldStrokeRun): FieldStrokeResult {
  const { w, h, source } = run;
  const n = w * h;
  if (source.length < n * 4) throw new Error('fieldStrokes: the source did not render at document size');
  const params = fieldStrokeParams(run.params);
  let region = run.region ?? null;
  if (!region) {
    // a cut-out measures on its own pixels: anything transparent is outside
    let transparent = 0;
    for (let i = 3; i < n * 4; i += 4) if (source[i] < 128) transparent++;
    if (transparent > 0) {
      region = new Float32Array(n);
      for (let p = 0; p < n; p++) region[p] = source[p * 4 + 3] >= 128 ? 1 : 0;
    }
  }
  const flow = flowField(lumaField(source, w, h, 0), w, h, params.radius, region);
  const pal = run.palette ?? {};
  if (pal.colors !== undefined && (pal.bands !== undefined || pal.levels !== undefined || pal.from !== undefined)) {
    throw new Error('fieldStrokes: the palette is either measured (bands / levels / from) or given (colors)');
  }
  const palette = pal.stops !== undefined
    ? { stops: [...pal.stops].sort((a, b) => a.level - b.level), field: lumaField(pal.from ?? source, w, h, pal.blur ?? 1) }
    : pal.colors !== undefined
      ? { stops: paletteOf(pal.colors), field: lumaField(pal.from ?? source, w, h, pal.blur ?? 1) }
      : measurePalette(pal.from ?? source, w, h, region, pal);
  if (palette.stops.length > 1) {
    const gaps = palette.stops.slice(1).map((s, k) => s.level - palette.stops[k].level);
    if (Math.min(...gaps) < 1) throw new Error('fieldStrokes: two palette stops share a luminance — merge them');
  }
  const plan = planFieldStrokes(flow, w, h, palette.field, region, palette.stops, params);
  return { plan, flow, region, params };
}
