/**
 * Per-filter benchmark — the budgets doc's instrument (docs/benchmarks.md).
 * Every adjustment kind (point and spatial) applies to the same
 * deterministic 2000×2000 plane; the operator kernels (seam carving, the
 * PatchMatch fill, the NLM denoiser) run on representative fixtures.
 * Methodology mirrors scripts/bench-brush.ts: median of N runs,
 * warm process, one kernel per measurement — perf work happens against
 * failing budgets, not speculation.
 * Run: npx tsx scripts/bench-filters.ts [--runs 5] [--doc 2000]
 */
import { performance } from 'node:perf_hooks';
import { applyAdjustment } from '../src/adjustments.js';
import type { Adjustment } from '../src/types.js';
import { contentAwareScaleRGBA } from '../src/cas.js';
import { ensureCrtTables } from '../src/crt-node.js';

const RUNS = Number(process.argv[process.argv.indexOf('--runs') + 1] ?? 5) || 5;
const DOC = Number(process.argv[process.argv.indexOf('--doc') + 1] ?? 2000) || 2000;

/** deterministic gradient + structured noise — no NaNs, no flat regions */
function fixture(n: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(n * n * 4);
  let s = 0x9e3779b9;
  const rnd = (): number => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const g = (x + y) / (2 * n);
      px[i] = g * 255 * 0.8 + rnd() * 30;
      px[i + 1] = (1 - g) * 255 * 0.7 + rnd() * 25;
      px[i + 2] = (g * g) * 255 * 0.9 + rnd() * 20;
      px[i + 3] = 255;
    }
  }
  return px;
}

const ADJUSTMENTS: Array<[string, Adjustment]> = [
  // point kinds — per-pixel, no geometry
  ['exposure', { type: 'exposure', exposure: 0.6 }],
  ['levels', { type: 'levels', inBlack: 12, inWhite: 240, gamma: 1.05, outBlack: 4, outWhite: 250 }],
  ['curves', { type: 'curves', points: [{ x: 0, y: 0 }, { x: 128, y: 140 }, { x: 255, y: 255 }] }],
  ['brightness-contrast', { type: 'brightness-contrast', brightness: 12, contrast: 18 }],
  ['threshold', { type: 'threshold', level: 128 }],
  ['posterize', { type: 'posterize', levels: 8 }],
  ['invert', { type: 'invert' }],
  ['vibrance', { type: 'vibrance', vibrance: 35 }],
  ['hue-saturation', { type: 'hue-saturation', hue: 18, saturation: 12, lightness: 0 }],
  ['selective-color', { type: 'selective-color', relative: true, ranges: { reds: [-12, 0, 8, 0], yellows: [0, 0, 0, 0], greens: [0, 0, 0, 0], cyans: [0, 0, 0, 0], blues: [0, 0, 0, 0], magentas: [0, 0, 0, 0], whites: [0, 0, 0, 0], neutrals: [0, 0, 0, -6], blacks: [0, 0, 0, 0] } }],
  ['color-balance', { type: 'color-balance', shadow: [-8, 5, 10], mid: [6, -4, -6], highlight: [0, 0, 4] }],
  ['black-white', { type: 'black-white', red: 40, green: 60, blue: 20 }],
  ['photo-filter', { type: 'photo-filter', color: [236, 138, 0], density: 25 }],
  ['channel-mixer', { type: 'channel-mixer', red: { red: 120, green: 20, blue: -10, const: 0 }, green: { red: 10, green: 100, blue: 5, const: 0 }, blue: { red: 0, green: 15, blue: 110, const: 0 } }],
  ['gradient-map', { type: 'gradient-map', stops: [{ pos: 0, color: [20, 24, 48] }, { pos: 1, color: [240, 230, 210] }] }],
  ['camera-raw', { type: 'camera-raw', exposure: 0.2, contrast: 10, highlights: -12, shadows: 8, whites: 5, blacks: -5, vibrance: 8, saturation: 0, temperature: 6, tint: 0 }],
  // spatial kinds — real kernels
  ['gaussian-blur', { type: 'gaussian-blur', radius: 8 }],
  ['motion-blur', { type: 'motion-blur', angle: 30, distance: 60 }],
  ['progressive-blur', { type: 'progressive-blur', from: 2, to: 16 }],
  ['field-blur', { type: 'field-blur', pins: [{ x: 0.25, y: 0.25, blur: 24 }, { x: 0.75, y: 0.75, blur: 4 }] }],
  ['tilt-shift', { type: 'tilt-shift', blur: 20, angle: 0 }],
  ['wave', { type: 'wave', generators: 5, wavelength: [12, 48], amplitude: [4, 16], shape: 'sine', seed: 7 }],
  ['radial-blur', { type: 'radial-blur', amount: 10, mode: 'spin' }],
  ['halftone', { type: 'halftone', size: 8, shape: 'circle' }],
  ['add-noise', { type: 'add-noise', amount: 8, monochromatic: true, seed: 7 }],
  ['grain', { type: 'grain', amount: 12, size: 2, seed: 7 }],
  ['vignette', { type: 'vignette', amount: 0.5, feather: 0.6 }],
  ['bloom', { type: 'bloom', size: 20, threshold: 200, intensity: 0.5 }],
  ['dither', { type: 'dither', matrix: 'bayer4', strength: 0.5 }],
  ['scanlines', { type: 'scanlines', spacing: 3, thickness: 1, opacity: 0.5 }],
  ['tonal-contrast', { type: 'tonal-contrast', highlight: 10, mid: 20, shadow: 12 }],
  ['rgb-split', { type: 'rgb-split', amount: 6, radial: false, blur: 2 }],
  ['sharpen', { type: 'sharpen', amount: 60, radius: 2 }],
  ['denoise', { type: 'denoise', strength: 50 }],
  ['denoise-nlm', { type: 'denoise-nlm', strength: 50 }],
  ['lens-correction', { type: 'lens-correction', distortion: -18 }],
  ['chromatic-aberration', { type: 'chromatic-aberration', amount: 8 }],
  ['defringe', { type: 'defringe', purpleAmount: 30, purpleHueLow: 270, purpleHueHigh: 330, greenAmount: 10, greenHueLow: 60, greenHueHigh: 180 }],
  ['lens-vignette', { type: 'lens-vignette', amount: 20, midpoint: 50 }],
  ['calibration', { type: 'calibration', shadowTint: 5, redHue: 4, redSaturation: 6, greenHue: -3, greenSaturation: 4, blueHue: 2, blueSaturation: -4 }],
];

/** operator kernels that don't ride the adjustment dispatcher */
async function benchOps(n: number): Promise<Array<[string, number]>> {
  const out: Array<[string, number]> = [];
  const px = fixture(n);
  {
    // seam carving: the op's real shrink
    const t0 = performance.now();
    for (let i = 0; i < RUNS; i++) contentAwareScaleRGBA(px, n, n, n - 60, n);
    out.push(['contentAwareScale (−60 seams)', median(performance.now() - t0)]);
  }
  {
    // the multi-scale PatchMatch fill (Content-Aware / Move / spot-heal's engine)
    const { patchFill } = await import('../editor/src/patchfill.js');
    const hole = new Uint8Array(n * n);
    const cx0 = (n >> 1) - 90, cy0 = (n >> 1) - 60;
    for (let y = cy0; y < cy0 + 120; y++) for (let x = cx0; x < cx0 + 180; x++) hole[y * n + x] = 255;
    const t0 = performance.now();
    for (let i = 0; i < RUNS; i++) patchFill(px.slice(), n, n, hole);
    out.push(['patchFill (180×120 hole)', median(performance.now() - t0)]);
  }
  return out;
}

function median(ms: number): number {
  return ms / RUNS;
}

ensureCrtTables(); // camera-raw rides the measured tables
const px0 = fixture(DOC);
const rows: Array<[string, number]> = [];
for (const [name, adj] of ADJUSTMENTS) {
  const runs: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const px = px0.slice();
    const t0 = performance.now();
    applyAdjustment(px, adj, 1, DOC, DOC);
    runs.push(performance.now() - t0);
  }
  runs.sort((a, b) => a - b);
  rows.push([name, runs[Math.floor(runs.length / 2)]]);
}
rows.push(...(await benchOps(DOC)));

// the deep walk rides composeDeep — file-backed, out of scope here (noted
// in the doc); the ops kernels above are the agent-loop's hot path
const w = Math.max(...rows.map((r) => r[0].length));
console.log(`\nper-filter benchmark — ${DOC}×${DOC}, median of ${RUNS}\n`);
for (const [name, ms] of rows) {
  console.log(`${name.padEnd(w)}  ${ms.toFixed(1).padStart(8)} ms`);
}
console.log(`\n(budgets live in docs/benchmarks.md — re-baseline on hardware change)`);
