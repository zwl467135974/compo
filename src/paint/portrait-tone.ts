/**
 * Portrait tone (the iteration list's §5): each painting region's shading
 * as a piecewise-linear curve from luminance to colour, laid down as flat
 * colour layers. `demo/paint/c-layers.ts` is the hand-made run; these are
 * its measurements.
 *
 * The levels are stacked as flat colours whose masks are the CUMULATIVE
 * shares of a smoothed luminance field — mask_k(x) = clamp((field(x) −
 * level[k−1]) / (level[k] − level[k−1]), 0, 1) — with the darkest level as
 * the opaque base, so ordinary source-over reproduces the curve exactly.
 * The field is a low-pass of the photo's LUMINANCE (never its colour), read
 * only inside the region and extended to its edges from the inside — the
 * photo's soft silhouettes cannot bleed in. Three things a plain blur of
 * the region cannot do, each of which the hand-made run learned:
 *
 *   skin   the features (brows, eyes, lips — painted as their own shapes)
 *          are not skin shading: their luminance is filled in from around
 *          them, or the lashes and the lips leave bruise-like rings
 *   hair   inside, the photo's own luma (the wave sheen lives there); only
 *          the rim toward the painted edge takes the inward average, because
 *          the photo's silhouette is a bright fringe
 *   skin   one curve is dominated by the neck's shadow, browner than the
 *          face's: the low stops take a mix biased toward the face's tone,
 *          and the measured REDNESS anomaly becomes a blush of its own
 *
 * Dual-target: pure functions over planes.
 */
import { clamp, erode, gaussBlur, lumaPlane, normalizedBlur } from './portrait-fields.js';
import { PARSE, type PortraitFrame, type PortraitRegions } from './portrait-regions.js';
import type { RGB } from './tone-bands.js';

export interface PortraitToneParams {
  /** the luma stops of each region's curve, ascending (default: the stops the portrait was painted with) */
  levels?: Partial<Record<'cloth' | 'hair' | 'skin', number[]>>;
  /** the skin field's low-pass (px, default 4.5) */
  skinSigma?: number;
  hair?: { rimSigma?: number; rimErode?: number; coreErode?: number; blur?: number };
  cloth?: { erode?: number; sigma?: number; blur?: number };
  /** how far the skin curve's stops lean toward the face-only tone: `low`
   *  up to luma `below`, `high` above it (default 0.6 up to 180, 0.3 above) */
  faceWeight?: { below?: number; low?: number; high?: number };
  /** also keep where the skin takes strokes (the region less the features
   *  and `margin` px round them) — an output of the op that runs this, for a
   *  skin stroke op's region (default on, margin 7); false = none. `slope`:
   *  no stroke where the skin's shading turns faster than this many luma per
   *  px (default none) — a broad stroke across a form shadow takes the mean
   *  of its path and flattens the form */
  skinDabs?: false | { margin?: number; slope?: number };
  /** the blush: where the skin's redness anomaly climbs from `low` over `span` (R − G, 0..255), softened by `sigma` px (default 4, 12, 4); false = none */
  blush?: false | { low?: number; span?: number; sigma?: number; color?: RGB; opacity?: number };
}

export interface RegionTone {
  /** the stops, ascending */
  levels: number[];
  /** the colour at each stop */
  colors: RGB[];
  /** the luminance field the layers are cut from, 0..255 */
  field: Float32Array;
  /** for each stop above the first: where the field has climbed from the stop below */
  ramps: Float32Array[];
}

export interface PortraitTone {
  cloth: RegionTone;
  hair: RegionTone;
  skin: RegionTone;
  blush: { mask: Float32Array; color: RGB; opacity: number } | null;
  notes: string[];
}

/** The stops the portrait was painted with — a starting point, not a law:
 *  a region with tones outside them is clamped to its end colours. */
export const PORTRAIT_LEVELS: Record<'cloth' | 'hair' | 'skin', number[]> = {
  cloth: [22, 32, 55],
  hair: [16, 28, 42, 60, 85, 125],
  skin: [128, 152, 174, 192, 205, 216],
};

/** The mean photo colour of the region's pixels at each luminance level —
 *  the tone curve. Each pixel votes for the two levels it sits between; a
 *  level too few pixels voted for takes its neighbours' interpolation. */
export function portraitToneCurve(
  name: string, d: ArrayLike<number>, L: Float32Array, levels: number[], inside: Uint8Array,
): RGB[] {
  const n = levels.length;
  const sum: RGB[] = levels.map(() => [0, 0, 0]);
  const votes: number[] = levels.map(() => 0);
  for (let i = 0; i < L.length; i++) {
    if (!inside[i]) continue;
    const Lv = L[i];
    let k = 0;
    while (k < n - 2 && Lv > levels[k + 1]) k++;
    const t = clamp((Lv - levels[k]) / (levels[k + 1] - levels[k]), 0, 1);
    for (const [j, wt] of [[k, 1 - t], [k + 1, t]] as Array<[number, number]>) {
      if (wt <= 0) continue;
      sum[j][0] += d[i * 4] * wt; sum[j][1] += d[i * 4 + 1] * wt; sum[j][2] += d[i * 4 + 2] * wt;
      votes[j] += wt;
    }
  }
  const out: Array<RGB | null> = levels.map((_, j) => (votes[j] >= 40 ? [sum[j][0] / votes[j], sum[j][1] / votes[j], sum[j][2] / votes[j]] : null));
  let voted = 0;
  for (const v of votes) voted += v;
  if (voted < 40) throw new Error(`${name}: no pixels inside the region to measure a tone curve`);
  for (let j = 0; j < n; j++) {
    if (out[j]) continue;
    let a = j - 1, b = j + 1;
    while (a >= 0 && !out[a]) a--;
    while (b < n && !out[b]) b++;
    if (a < 0) out[j] = [...out[b]!] as RGB;
    else if (b >= n) out[j] = [...out[a]!] as RGB;
    else {
      const t = (levels[j] - levels[a]) / (levels[b] - levels[a]);
      out[j] = out[a]!.map((v, c) => v + (out[b]![c] - v) * t) as RGB;
    }
  }
  return out.map((c) => c!.map((v) => clamp(v, 0, 255)) as RGB);
}

export function measurePortraitTone(
  d: ArrayLike<number>, labels: ArrayLike<number>, w: number, h: number,
  regions: PortraitRegions, params: PortraitToneParams = {},
): PortraitTone {
  const N = w * h;
  const notes: string[] = [];
  const L = lumaPlane(d, N);
  const classMask = (classes: number[]): Float32Array => {
    const set = new Set(classes);
    const m = new Float32Array(N);
    for (let i = 0; i < N; i++) m[i] = set.has(labels[i]) ? 1 : 0;
    return m;
  };
  const binary = (m: Float32Array): Float32Array => { const b = new Float32Array(N); for (let i = 0; i < N; i++) b[i] = m[i] >= 0.5 ? 1 : 0; return b; };
  const insideOf = (bin: Float32Array, r: number): Uint8Array => { const e = erode(bin, w, h, r); const u = new Uint8Array(N); for (let i = 0; i < N; i++) u[i] = e[i] > 0.5 ? 1 : 0; return u; };

  // ------------------------------------------------------------ the fields ----
  // SKIN: a normalized blur over the non-feature pixels. A plain blur mixed
  // the lashes' and the lips' darkness into the skin around them.
  const feat = classMask([PARSE.browA, PARSE.browB, PARSE.eyeA, PARSE.eyeB, PARSE.lipUpper, PARSE.lipLower]);
  const skinWeight = new Float32Array(N);
  for (let i = 0; i < N; i++) skinWeight[i] = 1 - feat[i];
  const skinField = normalizedBlur(L, skinWeight, w, h, params.skinSigma ?? 4.5);

  // HAIR: read only inside the parser's own hair class, extended to the
  // painted edge from the inside; inside, the field is the photo's own luma.
  let hairField: Float32Array;
  {
    const hp = params.hair ?? {};
    const inHair = new Float32Array(N);
    for (let i = 0; i < N; i++) inHair[i] = labels[i] === PARSE.hair && regions.hair[i] >= 0.5 ? 1 : 0;
    const ext = normalizedBlur(L, binary(erode(inHair, w, h, hp.rimErode ?? 2)), w, h, hp.rimSigma ?? 9);
    const core = erode(inHair, w, h, hp.coreErode ?? 6);
    const mixed = new Float32Array(N);
    for (let i = 0; i < N; i++) mixed[i] = core[i] > 0.5 ? L[i] : ext[i];
    hairField = gaussBlur(mixed, w, h, hp.blur ?? 1.8);
    // a photo cut across the lengths: the field's last rows repeat the last
    // true row (the extension near the cut read as a lighter strip)
    const frame = regions.frame;
    if (frame) for (let y = frame.keep; y < h; y++) for (let x = 0; x < w; x++) hairField[y * w + x] = hairField[(frame.keep - 1) * w + x];
  }

  // CLOTH: the same, from inside the top.
  const cp = params.cloth ?? {};
  const clothField = gaussBlur(normalizedBlur(L, binary(erode(binary(regions.cloth), w, h, cp.erode ?? 3)), w, h, cp.sigma ?? 6), w, h, cp.blur ?? 2);

  // ---------------------------------------------------------- the curves ----
  const levelsOf = (key: 'cloth' | 'hair' | 'skin'): number[] => {
    const given = params.levels?.[key] ?? PORTRAIT_LEVELS[key];
    if (given.length < 2 || given.some((v, k) => !Number.isFinite(v) || v < 0 || v > 255 || (k > 0 && v <= given[k - 1]))) {
      throw new Error(`portraitTone: ${key} levels must be 2.. ascending luma stops in 0..255`);
    }
    return [...given];
  };
  const levels = { cloth: levelsOf('cloth'), hair: levelsOf('hair'), skin: levelsOf('skin') };
  const colors = {
    cloth: portraitToneCurve('cloth', d, L, levels.cloth, insideOf(binary(regions.cloth), 4)),
    hair: portraitToneCurve('hair', d, L, levels.hair, insideOf(classMask([PARSE.hair]), 4)),
    skin: portraitToneCurve('skin', d, L, levels.skin, insideOf(binary(regions.skin), 3)),
  };
  const fw = params.faceWeight ?? { below: 180, low: 0.6, high: 0.3 };
  {
    const faceOnly = portraitToneCurve('skin (face only)', d, L, levels.skin, insideOf(classMask([PARSE.skin, PARSE.earA, PARSE.earB]), 3));
    for (let k = 0; k < levels.skin.length; k++) {
      const mix = levels.skin[k] <= fw.below! ? fw.low! : fw.high!;
      for (let c = 0; c < 3; c++) colors.skin[k][c] = colors.skin[k][c] * (1 - mix) + faceOnly[k][c] * mix;
    }
  }
  for (const key of ['cloth', 'hair', 'skin'] as const) {
    notes.push(`${key} tone curve (luma → rgb): ${levels[key].map((lv, k) => `${lv}→(${colors[key][k].map(Math.round).join(',')})`).join('  ')}`);
  }

  // The curve maps luma alone, so a pink cheek and a yellow forehead at one
  // luma get one colour. The skin's REDNESS anomaly (its R − G above what
  // its luma predicts, low-pass) is a second measured mask.
  let blush: PortraitTone['blush'] = null;
  if (params.blush !== false) {
    const bp = params.blush ?? {};
    const inside = insideOf(binary(regions.skin), 3);
    const bins: number[][] = Array.from({ length: 24 }, () => []);
    for (let i = 0; i < N; i++) {
      if (!inside[i]) continue;
      bins[Math.min(23, Math.floor(L[i] / 12))].push(d[i * 4] - d[i * 4 + 1]);
    }
    const expected = bins.map((b) => (b.length ? b.reduce((a, v) => a + v, 0) / b.length : NaN));
    for (let k = 0; k < expected.length; k++) if (Number.isNaN(expected[k])) expected[k] = expected[Math.max(0, k - 1)];
    const anom = new Float32Array(N), wt = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (!inside[i]) continue;
      anom[i] = d[i * 4] - d[i * 4 + 1] - expected[Math.min(23, Math.floor(L[i] / 12))];
      wt[i] = 1;
    }
    // the anomaly is averaged widely, so one warm pixel is not a blush
    const blurred = normalizedBlur(anom, wt, w, h, 9);
    const sigma = bp.sigma ?? 4;
    const mask = new Float32Array(N);
    const low = bp.low ?? 4, span = bp.span ?? 12;
    for (let i = 0; i < N; i++) mask[i] = clamp((blurred[i] - low) / span, 0, 1) * regions.skin[i];
    blush = { mask: gaussBlur(mask, w, h, sigma), color: bp.color ?? [238, 142, 138], opacity: bp.opacity ?? 0.5 };
  }

  const regionTone = (key: 'cloth' | 'hair' | 'skin', field: Float32Array): RegionTone => ({
    levels: levels[key], colors: colors[key], field,
    ramps: levels[key].slice(1).map((_, k) => {
      const lo = levels[key][k], hi = levels[key][k + 1];
      const m = new Float32Array(N);
      for (let i = 0; i < N; i++) m[i] = clamp((field[i] - lo) / (hi - lo), 0, 1);
      return m;
    }),
  });
  return { cloth: regionTone('cloth', clothField), hair: regionTone('hair', hairField), skin: regionTone('skin', skinField), blush, notes };
}

