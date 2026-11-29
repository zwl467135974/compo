/**
 * Portrait glaze (the face line's detail stage): a region's fine painting
 * as VALUES AND GLAZES — the way a face is worked up in gouache: the light
 * and dark first, in flat greys; the colour over them in transparent tints.
 *
 * The photo's three channels are low-passed inside the region — features
 * INCLUDED. An eye, a lip, a nostril are where the likeness lives; rebuilt
 * from parameters they sit in the right place and are still somebody
 * else's (the cold judges' "heavy eye lines", "the lips' lost smile"). The
 * low-pass is the measurement: each field is a mean over a neighbourhood
 * of the photo, read where the painted subject is — the region and, through
 * `subject`, the regions beside it — so that a pixel on a boundary is
 * measured from both of its sides. Read from its own region alone, the
 * edge of a steep transition took the mean of its inside and stood 20-40
 * levels off (the owner, 2026-11-29: a pale gap before the hair, and the
 * hair's first rows read as an outline). At the subject's own edge,
 * against the backdrop, the reading stays one-sided — a photo's silhouette
 * is a blur. With `range` above 0 the low-pass is edge-preserving — a
 * neighbour counts by its colour distance — which flattens texture and
 * leaves every dark line its own.
 *
 *   values   the luminance of the smoothed channels, as flat grey layers
 *            whose masks are the cumulative shares of the field between
 *            consecutive stops (as `toneBands` lays a curve), so plain
 *            source-over reproduces the field
 *   glazes   each channel's ratio to that luminance: one MULTIPLY layer
 *            where the ratio is below 1, one SCREEN layer where it is above
 *            — a flat colour under a mask, and value × ratio is the
 *            smoothed channel again
 *
 * Every output pixel is a palette colour under mask values; no photo pixel
 * is copied. Dual-target: pure functions over planes. Rec. 601 luma, as
 * the portrait line measures with.
 */
import { clamp, dilate, erode, gaussBlur, normalizedBlur } from './portrait-fields.js';
import type { RGB } from './tone-bands.js';

export interface PortraitGlazeParams {
  /** the luminance stops of the value layers, ascending (default: the region's own range, a stop every `step`) */
  levels?: number[];
  /** the distance between two stops (default 32: the values are greys at
   *  their own luminance, so the layers reproduce the field between two
   *  stops as well as at them — the step only says how many layers) */
  step?: number;
  /** the low-pass of the measured fields, px (default 2.4) */
  sigma?: number;
  /** above 0 the low-pass is edge-preserving: a neighbour counts by its colour distance up to this, in 0..255 units (default 16). A plain low-pass thins a brow and
 *  dulls a lash line — it averages the dark line with the skin beside it; this
 *  one flattens the skin's texture and leaves every dark line its own */
  range?: number;
  /** false: the values alone, a grey painting (default: the values and the glazes) */
  glazes?: false;
  /** how far the painting reaches past the region's edge before it fades
   *  out, px — outward only: inside the region every layer stays complete,
   *  so what the fade shows is the neighbouring region's own painting, never
   *  the tone layers under this one (a photo's edge is a soft
   *  transition, a mask's is a staircase; default 1.2 — wider, and a lit rim
   *  like an ear's draws a pale outline round it) */
  edge?: number;
}

export interface PortraitGlazeLayer {
  /** `base`: the darkest value over the whole region; `value`: one stop above it; `glaze`: a tint */
  kind: 'base' | 'value' | 'glaze';
  /** the id's suffix under the op's: '' for the base, `-v1`… a value, `-rm`… a glaze (r/g/b, m = multiply, s = screen) */
  suffix: string;
  /** the layer's title after the region's */
  title: string;
  color: RGB;
  /** the values are laid over; a glaze multiplies or screens */
  blend: 'normal' | 'multiply' | 'screen';
  /** 0..1 over the picture */
  mask: Float32Array;
}

export interface PortraitGlaze {
  layers: PortraitGlazeLayer[];
  /** the luminance stops the values were cut at */
  levels: number[];
  /** each channel's least and greatest ratio to the luminance, inside the region */
  ratios: Array<[number, number]>;
  notes: string[];
}

const CHANNELS = ['红', '绿', '蓝'] as const;

/** The values and tints that make one painting of a region. `levels` are the grey of each layer, `masks` the
 *  cumulative shares between consecutive stops (the first is the whole region). `subject`, when given, is where
 *  the photo may be read: the region and the regions painted beside it. `under`, when given, is where the
 *  painting must be complete although it is not this region — the regions painted OVER this one: their edge
 *  feathers, and where two feathered coverages overlap neither is whole, so the tone layers beneath (a
 *  region's base is one flat colour) showed through as a line of its own. */
export function planPortraitGlaze(
  d: ArrayLike<number>, region: Float32Array, w: number, h: number, params: PortraitGlazeParams = {}, subject?: Float32Array, under?: Float32Array,
): PortraitGlaze {
  const N = w * h;
  if (region.length !== N) throw new Error(`portraitGlaze: the region (${region.length} px) does not match the picture (${N} px)`);
  if (subject !== undefined && subject.length !== N) throw new Error(`portraitGlaze: the subject (${subject.length} px) does not match the picture (${N} px)`);
  if (under !== undefined && under.length !== N) throw new Error(`portraitGlaze: the under (${under.length} px) does not match the picture (${N} px)`);
  const sigma = params.sigma ?? 2.4;
  if (!Number.isFinite(sigma) || sigma < 0.3 || sigma > 40) throw new Error('portraitGlaze: sigma must be 0.3..40 px');
  const range = params.range ?? 16;
  if (!Number.isFinite(range) || range < 0 || range > 255) throw new Error('portraitGlaze: range must be 0..255');
  const step = params.step ?? 32;
  if (!Number.isFinite(step) || step < 2 || step > 128) throw new Error('portraitGlaze: step must be 2..128');
  const edge = params.edge ?? 1.2;
  if (!Number.isFinite(edge) || edge < 0 || edge > 20) throw new Error('portraitGlaze: edge must be 0..20 px');

  // the pixels the region's own range is measured on: the region less its
  // 1px feather, where a pixel is already a blend with its neighbour region
  const binary = new Float32Array(N);
  for (let i = 0; i < N; i++) binary[i] = region[i] >= 0.5 ? 1 : 0;
  const inside = erode(binary, w, h, 1);
  let insideCount = 0;
  for (let i = 0; i < N; i++) insideCount += inside[i];
  if (insideCount < 16) throw new Error('portraitGlaze: the region is too small to measure (under 16 px inside)');
  // where the photo is read: the subject when it is given — the region and
  // the regions beside it — else the region alone
  const read = new Float32Array(N);
  if (subject !== undefined) for (let i = 0; i < N; i++) read[i] = subject[i] >= 0.5 ? 1 : 0;
  else read.set(inside);

  // --- the fields: the three channels, low-passed the same way ---------------
  const raw = [0, 1, 2].map((c) => { const v = new Float32Array(N); for (let i = 0; i < N; i++) v[i] = d[i * 4 + c]; return v; });
  const plain = raw.map((v) => normalizedBlur(v, read, w, h, sigma));
  const F = plain;
  if (range > 0) {
    const R = Math.max(1, Math.ceil(sigma * 2.5));
    const zone = dilate(inside, w, h, R);
    // the fields are worked out under the regions painted over this one too
    if (under !== undefined) for (let i = 0; i < N; i++) if (under[i] >= 0.5) zone[i] = 1;
    const spatial: number[] = [];
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) spatial.push(Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma)));
    // the plain low-pass under everything: a pixel the edge-preserving pass
    // does not reach — outside the zone, or with no neighbour of a like
    // colour (a transition pixel between hair and backdrop) — keeps it
    const Fb = plain.map((p) => Float32Array.from(p));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!zone[i]) continue;
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let dy = -R; dy <= R; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -R; dx <= R; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (!read[j]) continue;
          const ws = spatial[(dy + R) * (2 * R + 1) + (dx + R)];
          const dr = raw[0][j] - raw[0][i], dg = raw[1][j] - raw[1][i], db = raw[2][j] - raw[2][i];
          const wgt = ws * Math.exp(-(dr * dr + dg * dg + db * db) / (2 * range * range));
          sr += wgt * raw[0][j]; sg += wgt * raw[1][j]; sb += wgt * raw[2][j]; sw += wgt;
        }
      }
      if (sw <= 1e-6) continue;
      // `sw` is how many full-weight neighbours share the pixel's colour.
      // A lone speck of noise has one or two and takes the plain low-pass;
      // a line has its own pixels along it (a dozen and more) and keeps them
      const cover = Math.min(1, sw / 6);
      Fb[0][i] = (sr / sw) * cover + plain[0][i] * (1 - cover);
      Fb[1][i] = (sg / sw) * cover + plain[1][i] * (1 - cover);
      Fb[2][i] = (sb / sw) * cover + plain[2][i] * (1 - cover);
    }
    F[0] = Fb[0]; F[1] = Fb[1]; F[2] = Fb[2];
  }

  // --- the stops ---------------------------------------------------------------
  const L = new Float32Array(N);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < N; i++) {
    L[i] = 0.299 * F[0][i] + 0.587 * F[1][i] + 0.114 * F[2][i];
    if (inside[i]) { if (L[i] < lo) lo = L[i]; if (L[i] > hi) hi = L[i]; }
  }
  let levels: number[];
  if (params.levels !== undefined) {
    levels = params.levels;
    if (!Array.isArray(levels) || levels.length < 2 || levels.length > 40 || levels.some((v) => !Number.isFinite(v) || v < 0 || v > 255) || levels.some((v, k) => k > 0 && v <= levels[k - 1])) {
      throw new Error('portraitGlaze: levels must be 2..40 ascending luma stops in 0..255');
    }
    levels = [...levels];
  } else {
    levels = [];
    for (let v = Math.floor(lo / step) * step; v < hi - 1e-6; v += step) levels.push(v);
    levels.push(Math.round(hi * 100) / 100);
  }
  if (levels[levels.length - 1] - levels[0] < 1) throw new Error('portraitGlaze: the region is one flat tone (its luminance range is under 1) — give levels that span a range');

  // the painting's coverage: the region, reaching a little past its edge
  // and fading out there (never fading inside it)
  let cover = region;
  if (edge > 0) {
    const soft = gaussBlur(region, w, h, edge);
    cover = new Float32Array(N);
    for (let i = 0; i < N; i++) cover[i] = Math.max(region[i], soft[i]);
  }
  // …and complete under the regions painted over this one: what shows
  // through their feather is the painting beneath, not the tone layers beneath
  if (under !== undefined) {
    cover = Float32Array.from(cover);
    for (let i = 0; i < N; i++) if (under[i] >= 0.5 && cover[i] < 1) cover[i] = 1;
  }
  // …and whole over its own feather wherever the subject continues past it:
  // a region's feathered edge half-shows the tone layers under this painting
  // (a region's base is one flat colour — a light line under the hair's
  // first rows). The subject's own outer edge keeps its fade: there the photo
  // turns into the backdrop.
  if (subject !== undefined) {
    const whole = new Float32Array(N);
    for (let i = 0; i < N; i++) whole[i] = subject[i] >= 0.5 ? 1 : 0;
    const inner = erode(whole, w, h, 1);
    cover = Float32Array.from(cover);
    for (let i = 0; i < N; i++) if (region[i] > 0.001 && inner[i] > 0.5 && cover[i] < 1) cover[i] = 1;
  }
  const layers: PortraitGlazeLayer[] = [];
  const maskOf = (share: (i: number) => number): Float32Array => {
    const m = new Float32Array(N);
    for (let i = 0; i < N; i++) m[i] = clamp(share(i), 0, 1) * cover[i];
    return m;
  };
  const grey = (v: number): RGB => { const g = Math.round(clamp(v, 0, 255)); return [g, g, g]; };

  // --- the values --------------------------------------------------------------
  layers.push({ kind: 'base', suffix: '', title: `明暗 ${Math.round(levels[0])}`, color: grey(levels[0]), blend: 'normal', mask: maskOf(() => 1) });
  for (let k = 1; k < levels.length; k++) {
    const a = levels[k - 1], b = levels[k];
    layers.push({ kind: 'value', suffix: `-v${k}`, title: `明暗 ${Math.round(b)}`, color: grey(b), blend: 'normal', mask: maskOf((i) => (L[i] - a) / (b - a)) });
  }
  // the value the layers above put at each pixel (clamped to the stops)
  const V = new Float32Array(N);
  for (let i = 0; i < N; i++) V[i] = clamp(L[i], levels[0], levels[levels.length - 1]);

  // --- the glazes --------------------------------------------------------------
  const ratios: Array<[number, number]> = [];
  const notes = [`values: luminance ${lo.toFixed(0)}..${hi.toFixed(0)}, ${levels.length} layers (a stop every ${step})`];
  if (params.glazes !== false) {
    const EPS = 0.004;
    for (let c = 0; c < 3; c++) {
      const r = new Float32Array(N);
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < N; i++) {
        r[i] = F[c][i] / Math.max(8, L[i]);
        if (inside[i]) { if (r[i] < mn) mn = r[i]; if (r[i] > mx) mx = r[i]; }
      }
      ratios.push([mn, mx]);
      const key = 'rgb'[c];
      // below 1: a multiply layer whose colour is the least ratio — at full
      // mask the value is scaled down to it, at none not at all
      if (mn < 1 - EPS) {
        const floor = Math.max(0.2, mn);
        const color: RGB = [255, 255, 255];
        color[c] = Math.round(255 * floor);
        layers.push({ kind: 'glaze', suffix: `-${key}m`, title: `罩染 ${CHANNELS[c]}·减`, color, blend: 'multiply', mask: maskOf((i) => (1 - r[i]) / (1 - color[c] / 255)) });
      }
      // above 1: a screen layer — at full mask the channel is raised to white
      if (mx > 1 + EPS) {
        const color: RGB = [0, 0, 0];
        color[c] = 255;
        layers.push({ kind: 'glaze', suffix: `-${key}s`, title: `罩染 ${CHANNELS[c]}·加`, color, blend: 'screen', mask: maskOf((i) => ((r[i] - 1) * V[i]) / Math.max(1, 255 - V[i])) });
      }
    }
    notes.push(`glazes: ${layers.filter((l) => l.kind === 'glaze').map((l) => l.suffix.slice(1)).join(' ')}, ratios ${ratios.map((q, c) => `${'rgb'[c]} ${q[0].toFixed(2)}..${q[1].toFixed(2)}`).join(' ')}`);
  }
  return { layers, levels, ratios, notes };
}
