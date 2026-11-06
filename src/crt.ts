/**
 * Camera Raw measured tables — Photoshop's own Camera Raw slider colors,
 * from Compositor's MIT-licensed CameraRawTables.bin (763 measured 17³ RGB
 * LUTs, 1.2 MB xz there; shipped here gunzipped as
 * assets/camera-raw-tables.gz so both targets decode natively). A faithful
 * port of CameraRawTables.swift + the AdjustPixels.c compose/apply math:
 *
 *  - each nonzero slider becomes a STAGE: up to 8 (17³ table, weight) parts,
 *    blended by the slider's position between measured stops;
 *  - all stages compose once per settings+image into one 33³ LUT
 *    (grid finer than the sources so composing adds little blur);
 *  - pixels map through it trilinearly — 8-bit via the composed bytes, the
 *    deep pipeline by evaluating the same LUT at float coordinates.
 *
 * Adaptive sliders (contrast, highlights, shadows) pick tables by the
 * image's own brightness statistics, computed by the caller (see
 * crtStatistics).
 */

export const CRT_SIZE = 17;
export const CRT_COUNT = 763;
const CELLS = CRT_SIZE * CRT_SIZE * CRT_SIZE; // 4913
const ENTRIES = CELLS * 3; // 14739 bytes per table
export const CRT_GRID = 33; // the composed LUT's lattice
const GRID_CELLS = CRT_GRID * CRT_GRID * CRT_GRID;

/** The uncompressed planes (count × entries bytes) → the 763 decoded tables.
 *  Per table and channel the bytes are running differences (UInt8 wrap);
 *  each cell = level[axis] + int8(running)·step off the no-change diagonal. */
export function reconstructCrtTables(planes: Uint8Array): Uint8Array {
  if (planes.length !== CRT_COUNT * ENTRIES) {
    throw new Error(`camera raw tables: expected ${CRT_COUNT * ENTRIES} bytes, got ${planes.length}`);
  }
  const step = 3; // the shipped tables' step field
  const level = new Int32Array(CRT_SIZE);
  for (let i = 0; i < CRT_SIZE; i++) level[i] = Math.round((i * 255) / (CRT_SIZE - 1));
  const tables = new Uint8Array(CRT_COUNT * ENTRIES);
  for (let table = 0; table < CRT_COUNT; table++) {
    for (let channel = 0; channel < 3; channel++) {
      const base = (table * 3 + channel) * CELLS;
      let running = 0;
      for (let cell = 0; cell < CELLS; cell++) {
        running = (running + planes[base + cell]) & 255;
        const axis = channel === 0 ? (cell / (CRT_SIZE * CRT_SIZE)) | 0
          : channel === 1 ? ((cell / CRT_SIZE) | 0) % CRT_SIZE
            : cell % CRT_SIZE;
        const signed = running < 128 ? running : running - 256;
        const value = level[axis] + signed * step;
        tables[table * ENTRIES + cell * 3 + channel] = value < 0 ? 0 : value > 255 ? 255 : value;
      }
    }
  }
  return tables;
}

/* ---------- index map (CameraRawTables.swift's constants) ---------- */

const WB_START = 0; // 9×9: temperature rows, tint columns, −100..100 by 25
const EXPOSURE_START = 81; // 21: −5..5 by 0.5
const WHITES_START = 102; // 9: −100..100 by 25
const BLACKS_START = 111;
const SATURATION_START = 120;
const VIBRANCE_START = 129;
const CONTRAST_START = 138; // 49: 7 brightnesses × 7 values
const HIGHLIGHTS_START = 187;
// (Shadows' table start 236 is gone: Shadows adapts region by region and
//  lives in crt-shadows.ts as a pass of its own — Compositor 1.5.3)

const MIXER_START = 285; // (kind·8 + color)·5, kind luminance/saturation/hue
const CALIBRATION_START = 405; // red hue, red sat, green hue, green sat, blue hue, blue sat
const PARAMETRIC_START = 435; // shadows, darks, lights, highlights
const GRADING_START = 455; // 288: blending blocks 0 / 72 / 216
const GRADING_LUMA_START = 743; // 4 wheels × 5
const BRIGHTNESSES = [53, 80, 104, 130, 160, 190, 224];
const ADAPTIVE_VALUES = [-100, -50, -25, 0, 25, 50, 100];

/** One blended lookup: up to 8 (table index, weight) parts. */
export interface CrtStage {
  parts: Array<{ table: number; weight: number }>;
}

const between = (value: number, low: number, step: number, tables: number): [number, number] => {
  const position = Math.min(tables - 1, Math.max(0, (value - low) / step));
  const index = Math.min(tables - 2, Math.floor(position));
  return [index, position - index];
};

const stage = (start: number, value: number, low: number, step: number, count: number): CrtStage => {
  const [index, fraction] = between(value, low, step, count);
  return {
    parts: [
      { table: start + index, weight: 1 - fraction },
      { table: start + index + 1, weight: fraction },
    ],
  };
};

const fifty = (start: number, value: number): CrtStage => stage(start, value, -100, 50, 5);

/* ---------- settings ---------- */

export interface CrtWheel {
  hue?: number; // 0..360
  saturation?: number; // 0..100
  luminance?: number; // -100..100
}

/** The table-driven Camera Raw settings (all optional, 0/undefined = off). */
export interface CrtSettings {
  exposure?: number; // -5..5 stops
  contrast?: number;
  highlights?: number;
  shadows?: number;
  whites?: number;
  blacks?: number;
  temperature?: number; // -100..100
  tint?: number;
  saturation?: number;
  vibrance?: number;
  calibration?: {
    redHue?: number; redSaturation?: number;
    greenHue?: number; greenSaturation?: number;
    blueHue?: number; blueSaturation?: number;
  };
  mixer?: {
    /** 8 bands: Reds Oranges Yellows Greens Aquas Blues Purples Magentas */
    hue?: number[];
    saturation?: number[];
    luminance?: number[];
  };
  parametric?: {
    shadows?: number; darks?: number; lights?: number; highlights?: number;
  };
  grading?: {
    shadows?: CrtWheel;
    midtones?: CrtWheel;
    highlights?: CrtWheel;
    global?: CrtWheel;
    blending?: number; // 0..100
    balance?: number; // -100..100
  };
}

/** Brightness measures the adaptive sliders index by — sRGB-encoded 0..255:
 *  [0] mean of each pixel's brightest channel, [1] mean Rec.709 luma,
 *  [2] log-average of the brightest channel. Defaults 128 when unmeasurable. */
export interface CrtStats {
  contrast: number;
  highlights: number;
  shadows: number;
}

const bilinear = (
  t: [number, number], c: [number, number], width: number, base: number,
): CrtStage => {
  const [row, down] = t;
  const [column, across] = c;
  return {
    parts: [
      { table: base + row * width + column, weight: (1 - down) * (1 - across) },
      { table: base + row * width + column + 1, weight: (1 - down) * across },
      { table: base + (row + 1) * width + column, weight: down * (1 - across) },
      { table: base + (row + 1) * width + column + 1, weight: down * across },
    ],
  };
};

const adaptive = (start: number, value: number, brightness: number): CrtStage =>
  bilinear(BETWEEN_POINTS_SAFE(brightness, BRIGHTNESSES), BETWEEN_POINTS_SAFE(value, ADAPTIVE_VALUES), ADAPTIVE_VALUES.length, start);

const BETWEEN_POINTS_SAFE = (value: number, points: number[]): [number, number] => {
  const v = Math.min(points[points.length - 1], Math.max(points[0], value));
  let index = 0;
  while (index < points.length - 2 && v > points[index + 1]) index++;
  return [index, (v - points[index]) / (points[index + 1] - points[index])];
};

/** Every stage for `settings`, in application order (CameraRawTables'
 *  stages(for:brightness:)): calibration, exposure, white balance, adaptive
 *  contrast/highlights, whites, blacks, saturation, vibrance, parametric
 *  curve, color mixer (luminance, saturation, hue), grading luminance then
 *  wheels (global → midtones → highlights → shadows).
 *
 *  Shadows is NOT among them: it adapts region by region, so it runs as a
 *  pass of its own (crt-shadows.ts) between the stages before it and the
 *  rest — pass `part` to get either half (Compositor 1.5.3). */
export function crtStages(settings: CrtSettings, stats: CrtStats, part?: 'beforeShadows' | 'afterShadows'): CrtStage[] {
  const stages: CrtStage[] = [];
  const cal = settings.calibration;
  if (cal) {
    const sliders: Array<[keyof typeof cal, number]> = [
      ['redHue', CALIBRATION_START], ['redSaturation', CALIBRATION_START + 5],
      ['greenHue', CALIBRATION_START + 10], ['greenSaturation', CALIBRATION_START + 15],
      ['blueHue', CALIBRATION_START + 20], ['blueSaturation', CALIBRATION_START + 25],
    ];
    for (const [key, start] of sliders) {
      const v = cal[key];
      if (v) stages.push(fifty(start, v));
    }
  }
  if (settings.exposure) {
    stages.push(stage(EXPOSURE_START, settings.exposure, -5, 0.5, 21));
  }
  if (settings.temperature || settings.tint) {
    stages.push(bilinear(
      between(settings.temperature ?? 0, -100, 25, 9),
      between(settings.tint ?? 0, -100, 25, 9),
      9, WB_START,
    ));
  }
  if (settings.contrast) stages.push(adaptive(CONTRAST_START, settings.contrast, stats.contrast));
  if (settings.highlights) stages.push(adaptive(HIGHLIGHTS_START, settings.highlights, stats.highlights));
  if (settings.whites) stages.push(stage(WHITES_START, settings.whites, -100, 25, 9));
  if (settings.blacks) stages.push(stage(BLACKS_START, settings.blacks, -100, 25, 9));
  if (settings.saturation) stages.push(stage(SATURATION_START, settings.saturation, -100, 25, 9));
  if (settings.vibrance) stages.push(stage(VIBRANCE_START, settings.vibrance, -100, 25, 9));
  if (settings.parametric) {
    const p = settings.parametric;
    const order: Array<[keyof typeof p, number]> = [
      ['shadows', 0], ['darks', 5], ['lights', 10], ['highlights', 15],
    ];
    for (const [key, offset] of order) {
      const v = p[key];
      if (v) stages.push(fifty(PARAMETRIC_START + offset, v));
    }
  }
  if (settings.mixer) {
    const m = settings.mixer;
    // luminance stages, then saturation, then hue (measured per kind)
    for (let kind = 0; kind < 3; kind++) {
      const list = kind === 0 ? m.luminance : kind === 1 ? m.saturation : m.hue;
      if (!list) continue;
      for (let color = 0; color < 8; color++) {
        const v = list[color];
        if (v) stages.push(fifty(MIXER_START + (kind * 8 + color) * 5, v));
      }
    }
  }
  const g = settings.grading;
  if (g) {
    // luminance sliders first (shadows, midtones, highlights, global)
    const wheels: Array<[string, number]> = [['shadows', 0], ['midtones', 1], ['highlights', 2], ['global', 3]];
    for (const [key, index] of wheels) {
      const wheel = (g as Record<string, CrtWheel | number | undefined>)[key] as CrtWheel | undefined;
      if (wheel?.luminance) stages.push(fifty(GRADING_LUMA_START + index * 5, wheel.luminance));
    }
    const blending = g.blending ?? 50; // Photoshop's default: wheels measured mid-overlap
    // wheel table blocks: blending 0 (shadows+highlights), 50 (all four),
    // 100 (shadows+highlights again); piecewise weights between them
    const t = Math.min(1, Math.max(0, blending / 100));
    const blockWeights = [
      Math.max(0, 1 - t * 2), // block 0
      1 - Math.abs(t - 0.5) * 2, // block 50
      Math.max(0, t * 2 - 1), // block 100
    ];
    // Balance scales each wheel's effective saturation (CameraRawTables' shares)
    const balance = (g.balance ?? 0) / 100;
    const highlightShare = Math.max(0, balance < 0 ? 1 + 1.4 * balance : 1 + 2 * balance);
    const shadowShare = Math.max(0, balance < 0 ? 1 - 1.2 * balance : 1 - 1.4 * balance);
    // composition order global → midtones → highlights → shadows; a wheel's
    // block slots are [block offset, wheel index inside the block]
    const apply: Array<[string, number, number, Array<[number, number]>]> = [
      ['global', 3, 1, [[72, 3]]],
      ['midtones', 2, 1, [[72, 2]]],
      ['highlights', 1, highlightShare, [[0, 1], [72, 1], [216, 1]]],
      ['shadows', 0, shadowShare, [[0, 0], [72, 0], [216, 0]]],
    ];
    for (const [key, wheelNumber, share, places] of apply) {
      const wheel = (g as Record<string, CrtWheel | number | undefined>)[key] as CrtWheel | undefined;
      const saturation = wheel?.saturation ?? 0;
      if (!wheel || !(saturation > 0)) continue;
      // saturation brackets the measured stops 0/25/50/100 (level 0 = off)
      const v = Math.min(100, saturation * share);
      const stops = [0, 25, 50, 100];
      let i = 0;
      while (i < stops.length - 2 && v > stops[i + 1]) i++;
      const f = (v - stops[i]) / (stops[i + 1] - stops[i]);
      // measured columns 0..2 = stops 25/50/100; the lower bracket at stop 0
      // is "no table" (the wheel fades in as saturation rises past it)
      const columns: Array<[number, number]> = [];
      if (i > 0) columns.push([i - 1, 1 - f]);
      columns.push([i, f]);
      const huePos = ((((wheel.hue ?? 0) % 360) + 360) % 360) / 30;
      const hueIndex = Math.min(11, Math.floor(huePos));
      const hues: Array<[number, number]> = [[hueIndex, 1 - (huePos - hueIndex)], [(hueIndex + 1) % 12, huePos - hueIndex]];
      for (let block = 0; block < places.length; block++) {
        const bw = places.length === 3 ? blockWeights[block] : blockWeights[1];
        if (bw <= 0) continue;
        for (const [hue, hueW] of hues) {
          if (hueW <= 0) continue;
          for (const [column, satW] of columns) {
            if (satW <= 0) continue;
            stages.push({
              parts: [{
                table: GRADING_START + places[block][0] + places[block][1] * 36 + hue * 3 + column,
                weight: bw * hueW * satW,
              }],
            });
          }
        }
      }
    }
  }
  if (part) {
    // how many stages precede Shadows: calibration, exposure, white balance,
    // contrast, highlights (CameraRawTables' beforeShadowsCount)
    const cal = settings.calibration;
    let before = (settings.exposure ? 1 : 0) + ((settings.temperature || settings.tint) ? 1 : 0)
      + (settings.contrast ? 1 : 0) + (settings.highlights ? 1 : 0);
    if (cal) for (const k of ['redHue', 'redSaturation', 'greenHue', 'greenSaturation', 'blueHue', 'blueSaturation'] as const) {
      if (cal[k]) before++;
    }
    return part === 'beforeShadows' ? stages.slice(0, before) : stages.slice(before);
  }
  return stages;
}

/* ---------- compose + apply (AdjustPixels.c) ---------- */

/** The reconstructed tables, once loaded (node: read+gunzip at first use;
 *  editor: fetched + decoded at startup). Null until then — a camera-raw
 *  adjustment refuses to render without them rather than guessing. */
let currentTables: Uint8Array | null = null;

export function setCrtTables(tables: Uint8Array): void {
  currentTables = tables;
  lutCache.clear();
}

export function getCrtTables(): Uint8Array | null {
  return currentTables;
}

/** Composed 33³ LUTs keyed by settings+stats (slider drags hit the cache). */
const lutCache = new Map<string, Uint8Array>();

export function crtLutFor(settings: CrtSettings, stats: CrtStats, part?: 'beforeShadows' | 'afterShadows'): Uint8Array {
  const tables = currentTables;
  if (!tables) throw new Error('camera-raw: measured tables not loaded (assets/camera-raw-tables.gz)');
  const key = JSON.stringify([settings, { contrast: stats.contrast.toFixed(1), highlights: stats.highlights.toFixed(1), shadows: stats.shadows.toFixed(1) }, part ?? '']);
  const hit = lutCache.get(key);
  if (hit) return hit;
  const lut = composeCrtLut(tables, crtStages(settings, stats, part));
  if (lutCache.size > 64) lutCache.clear();
  lutCache.set(key, lut);
  return lut;
}

/** Trilinear lookup of one 17³ table at sRGB-encoded 0..255 color. */
function tableLookup(tables: Uint8Array, table: number, r: number, g: number, b: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, r / 255)) * (CRT_SIZE - 1);
  const y = Math.min(1, Math.max(0, g / 255)) * (CRT_SIZE - 1);
  const z = Math.min(1, Math.max(0, b / 255)) * (CRT_SIZE - 1);
  const i = Math.min(CRT_SIZE - 2, Math.floor(x)), j = Math.min(CRT_SIZE - 2, Math.floor(y)), k = Math.min(CRT_SIZE - 2, Math.floor(z));
  const dx = x - i, dy = y - j, dz = z - k;
  const at = (rr: number, gg: number, bb: number, ch: number): number =>
    tables[table * ENTRIES + ((rr * CRT_SIZE + gg) * CRT_SIZE + bb) * 3 + ch];
  const out: number[] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = at(i, j, k, ch) * (1 - dz) + at(i, j, k + 1, ch) * dz;
    const c01 = at(i, j + 1, k, ch) * (1 - dz) + at(i, j + 1, k + 1, ch) * dz;
    const c10 = at(i + 1, j, k, ch) * (1 - dz) + at(i + 1, j, k + 1, ch) * dz;
    const c11 = at(i + 1, j + 1, k, ch) * (1 - dz) + at(i + 1, j + 1, k + 1, ch) * dz;
    const c0 = c00 * (1 - dy) + c01 * dy;
    const c1 = c10 * (1 - dy) + c11 * dy;
    out[ch] = c0 * (1 - dx) + c1 * dx;
  }
  return out as [number, number, number];
}

const stageColor = (tables: Uint8Array, s: CrtStage, c: [number, number, number]): void => {
  const sum = [0, 0, 0];
  let any = false;
  for (const part of s.parts) {
    if (part.weight <= 0) continue;
    const v = tableLookup(tables, part.table, c[0], c[1], c[2]);
    for (let ch = 0; ch < 3; ch++) sum[ch] += v[ch] * part.weight;
    any = true;
  }
  if (!any) return;
  for (let ch = 0; ch < 3; ch++) c[ch] = Math.min(255, Math.max(0, sum[ch]));
}

/** Composes every stage into one 33³ LUT (3 bytes/cell, red slowest). */
export function composeCrtLut(tables: Uint8Array, stages: CrtStage[]): Uint8Array {
  const lut = new Uint8Array(GRID_CELLS * 3);
  const c: [number, number, number] = [0, 0, 0];
  let n = 0;
  for (let r = 0; r < CRT_GRID; r++) {
    for (let g = 0; g < CRT_GRID; g++) {
      for (let b = 0; b < CRT_GRID; b++) {
        c[0] = (r * 255) / (CRT_GRID - 1);
        c[1] = (g * 255) / (CRT_GRID - 1);
        c[2] = (b * 255) / (CRT_GRID - 1);
        for (const s of stages) stageColor(tables, s, c);
        lut[n++] = Math.min(255, Math.max(0, Math.round(c[0])));
        lut[n++] = Math.min(255, Math.max(0, Math.round(c[1])));
        lut[n++] = Math.min(255, Math.max(0, Math.round(c[2])));
      }
    }
  }
  return lut;
}

/** Trilinear lookup in the composed 33³ LUT at an sRGB-encoded 0..255 color. */
export function crtLookup(lut: Uint8Array, r: number, g: number, b: number): [number, number, number] {
  const x = Math.min(255, Math.max(0, r)) / 255 * (CRT_GRID - 1);
  const y = Math.min(255, Math.max(0, g)) / 255 * (CRT_GRID - 1);
  const z = Math.min(255, Math.max(0, b)) / 255 * (CRT_GRID - 1);
  const i = Math.min(CRT_GRID - 2, Math.floor(x)), j = Math.min(CRT_GRID - 2, Math.floor(y)), k = Math.min(CRT_GRID - 2, Math.floor(z));
  const dx = x - i, dy = y - j, dz = z - k;
  const at = (rr: number, gg: number, bb: number, ch: number): number =>
    lut[((rr * CRT_GRID + gg) * CRT_GRID + bb) * 3 + ch];
  const out: number[] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = at(i, j, k, ch) * (1 - dz) + at(i, j, k + 1, ch) * dz;
    const c01 = at(i, j + 1, k, ch) * (1 - dz) + at(i, j + 1, k + 1, ch) * dz;
    const c10 = at(i + 1, j, k, ch) * (1 - dz) + at(i + 1, j, k + 1, ch) * dz;
    const c11 = at(i + 1, j + 1, k, ch) * (1 - dz) + at(i + 1, j + 1, k + 1, ch) * dz;
    const c0 = c00 * (1 - dy) + c01 * dy;
    const c1 = c10 * (1 - dy) + c11 * dy;
    out[ch] = c0 * (1 - dx) + c1 * dx;
  }
  return out as [number, number, number];
}

// Scalar scratch for the per-pixel trilinear lookups (the camera-raw kernel
// evaluates one per pixel; the tuple version above stays for other callers).
// Exported so the kernel reads the result without a second allocation —
// single-threaded, consumed before the next lookup.
export const CRT_OUT = new Float64Array(3);

/** crtLookup into CRT_OUT — the same expressions in the same order, no
 *  tuple allocation per pixel. Bits don't move. */
export function crtLookupTo(lut: Uint8Array, r: number, g: number, b: number): void {
  const x = Math.min(255, Math.max(0, r)) / 255 * (CRT_GRID - 1);
  const y = Math.min(255, Math.max(0, g)) / 255 * (CRT_GRID - 1);
  const z = Math.min(255, Math.max(0, b)) / 255 * (CRT_GRID - 1);
  const i = Math.min(CRT_GRID - 2, Math.floor(x)), j = Math.min(CRT_GRID - 2, Math.floor(y)), k = Math.min(CRT_GRID - 2, Math.floor(z));
  const dx = x - i, dy = y - j, dz = z - k;
  const at = (rr: number, gg: number, bb: number, ch: number): number =>
    lut[((rr * CRT_GRID + gg) * CRT_GRID + bb) * 3 + ch];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = at(i, j, k, ch) * (1 - dz) + at(i, j, k + 1, ch) * dz;
    const c01 = at(i, j + 1, k, ch) * (1 - dz) + at(i, j + 1, k + 1, ch) * dz;
    const c10 = at(i + 1, j, k, ch) * (1 - dz) + at(i + 1, j, k + 1, ch) * dz;
    const c11 = at(i + 1, j + 1, k, ch) * (1 - dz) + at(i + 1, j + 1, k + 1, ch) * dz;
    const c0 = c00 * (1 - dy) + c01 * dy;
    const c1 = c10 * (1 - dy) + c11 * dy;
    CRT_OUT[ch] = c0 * (1 - dx) + c1 * dx;
  }
}

/** The image brightness statistics the adaptive stages index by, from
 *  straight RGBA where color is sRGB-ENCODED 0..255 and alpha 0..255
 *  (alpha-weighted linear means, encoded back to 0..255 — a port of
 *  camera_raw_statistics). */
export function crtStatistics(straight: Uint8ClampedArray | Float32Array): CrtStats {
  const lin = (v: number): number => {
    const m = Math.max(0, v) / 255;
    return m <= 0.04045 ? m / 12.92 : Math.pow((m + 0.055) / 1.055, 2.4);
  };
  const enc = (v: number): number => {
    const e = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.min(255, Math.max(0, e * 255));
  };
  let meanTop = 0, meanLuma = 0, logSum = 0, w = 0;
  for (let p = 0; p < straight.length; p += 4) {
    const a = straight[p + 3];
    if (!(a > 0)) continue;
    const aw = a / 255;
    const r = lin(straight[p]), g = lin(straight[p + 1]), b = lin(straight[p + 2]);
    const top = Math.max(r, g, b);
    meanTop += top * aw;
    meanLuma += (0.2126 * r + 0.7152 * g + 0.0722 * b) * aw;
    logSum += Math.log(top + 3e-4) * aw;
    w += aw;
  }
  if (w <= 0) return { contrast: 128, highlights: 128, shadows: 128 };
  return {
    contrast: enc(meanTop / w),
    shadows: enc(meanLuma / w),
    highlights: enc(Math.exp(logSum / w) - 3e-4),
  };
}
