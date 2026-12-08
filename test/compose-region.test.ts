/**
 * U7 live region repaint — a paint stroke must not recompose the whole
 * canvas. TreeRenderer.renderTo(ctx, rect) repaints ONLY the rect, and the
 * bytes it leaves must be byte-for-byte identical to a full re-render:
 * the editor keeps the previous composite on screen and only the dirty
 * rect is repainted over it — any divergence inside the rect means the
 * user sees pixels the document never produced, and any divergence
 * outside it would mean the region path corrupted untouched work.
 *
 * Which adjustments a rect can be evaluated on alone is a whitelist
 * (RECT_ADJUSTMENT_TYPES in src/compose.ts): each pixel from its own value,
 * whatever the plane's size or the pixel's place in it. Everything else
 * keeps the full canvas (needsFullCanvasRender), because a rect alone
 * cannot give it what it reads:
 *   - spatial/neighborhood kernels (gaussian-blur, motion-blur, field/
 *     tilt/iris/radial blur, wave, lens-effects, bloom, sharpen, the
 *     denoisers) read pixels AROUND each target;
 *   - camera-raw builds its tables from the whole plane's statistics, and
 *     its shadows adapt region by region;
 *   - vignette, lens-vignette, scanlines, halftone, dither, grain and
 *     add-noise count from the plane's origin and size — on a rect alone
 *     they answer for a picture the size of the rect (until 2026-12-08
 *     eleven such types took the region path: a stroke under a vignette
 *     showed the vignette centred on the dirty rect);
 *   - clipped adjustments (clipTo) multiply strength by the base layer's
 *     coverage anywhere on the canvas;
 *   - non-normal blend modes and masked groups composite across the whole
 *     backdrop.
 * A type not on the whitelist is slow before it is wrong, and "every
 * adjustment type" below holds the list against one sample of each type
 * the format has. Masked adjustments DO take the region path: their mask
 * luma is computed on the full canvas and sliced to the rect, so the
 * strength mix sees the same values a full render would.
 * Run: npx tsx test/compose-region.test.ts
 */
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { compose, TreeRenderer, type ComposePlatform, type DrawableImage, type RenderRect, type Surface } from '../src/compose.js';
import type { Adjustment, Manifest } from '../src/types.js';
import { ensureCrtTables } from '../src/crt-node.js';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const W = 96, H = 64;
const RECT: RenderRect = { x: 30, y: 20, w: 32, h: 24 };

const platform: ComposePlatform = {
  createCanvas: (w: number, h: number) => createCanvas(w, h),
};

/** A deterministic gradient: every pixel distinct, fully opaque. */
function gradientCanvas(): Canvas {
  const cv = createCanvas(W, H);
  const id = cv.getContext('2d').createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      id.data[i] = (x * 2 + 8) & 0xff;
      id.data[i + 1] = (y * 4 + 16) & 0xff;
      id.data[i + 2] = (x + y * 3 + 40) & 0xff;
      id.data[i + 3] = 255;
    }
  }
  cv.getContext('2d').putImageData(id, 0, 0);
  return cv;
}

/** A full-canvas gray mask (a luma ramp — strength varies per pixel). */
function maskCanvas(): Canvas {
  const cv = createCanvas(W, H);
  const id = cv.getContext('2d').createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const v = Math.min(255, x * 3 + 30);
      id.data[i] = id.data[i + 1] = id.data[i + 2] = v;
      id.data[i + 3] = 255;
    }
  }
  cv.getContext('2d').putImageData(id, 0, 0);
  return cv;
}

interface Stack {
  manifest: Manifest;
  assets: Map<string, DrawableImage>;
  src: Canvas;
  renderer: TreeRenderer;
}
/** image layer (bottom) + `extra` adjustment layers on top, fresh pixels. */
function makeStack(extra: Manifest['layers']): Stack {
  const src = gradientCanvas();
  const assets = new Map<string, DrawableImage>([['src.png', src]]);
  const manifest: Manifest = {
    format: 'compo-project',
    version: 2,
    canvas: { width: W, height: H },
    layers: [
      { id: 'img', kind: 'image', imageFile: 'src.png' },
      ...extra,
    ],
  };
  return { manifest, assets, src, renderer: new TreeRenderer(manifest, assets, platform) };
}

const pixels = (cv: Surface): Uint8ClampedArray => cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);
/** the first differing pixel, for the failure message */
function firstDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): string {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      const p = Math.floor(i / 4);
      return `byte ${i} (pixel ${p % W},${Math.floor(p / W)} ch ${i % 4}): ${a[i]} vs ${b[i]}`;
    }
  }
  return 'none';
}

const CURVES = { type: 'curves' as const, points: [{ x: 0, y: 0 }, { x: 128, y: 100 }, { x: 255, y: 255 }] };
const EXPOSURE = { type: 'exposure' as const, exposure: 0.6 };

await test('point adjustments (curves + exposure) repaint a rect byte-for-byte, renderTo returns true', () => {
  const st = makeStack([
    { id: 'cur', kind: 'adjustment', adjustment: CURVES },
    { id: 'exp', kind: 'adjustment', adjustment: EXPOSURE },
  ]);
  const acc = platform.createCanvas(W, H);
  st.renderer.renderTo(acc.getContext('2d') as never);
  const before = new Uint8ClampedArray(pixels(acc));

  // paint a stroke: rewrite a 32×24 block of the SOURCE (as strokeTilesUpdated does)
  const block = createCanvas(RECT.w, RECT.h);
  const bid = block.getContext('2d').createImageData(RECT.w, RECT.h);
  for (let p = 0; p < RECT.w * RECT.h; p++) {
    bid.data[p * 4] = (p * 7 + 200) & 0xff;
    bid.data[p * 4 + 1] = (p * 3 + 20) & 0xff;
    bid.data[p * 4 + 2] = (p * 11 + 90) & 0xff;
    bid.data[p * 4 + 3] = 255;
  }
  block.getContext('2d').putImageData(bid, 0, 0);
  st.src.getContext('2d').drawImage(block, RECT.x, RECT.y);
  st.renderer.invalidate('img'); // the editor drops the layer's flatten on stroke

  // region repaint of ONLY the dirty rect over the OLD composite
  const used = st.renderer.renderTo(acc.getContext('2d') as never, RECT);
  assert(used === true, `renderTo should take the region path, got ${used}`);

  // ground truth: a full re-render from the same state
  const full = platform.createCanvas(W, H);
  st.renderer.renderTo(full.getContext('2d') as never);
  const a = pixels(acc);
  const b = pixels(full);
  assert(same(a, b), `region result differs from full render: ${firstDiff(a, b)} (${RECT.x},${RECT.y} ${RECT.w}×${RECT.h})`);
  assert(!same(a, before), 'region repaint changed nothing — the test cannot prove equality this way');
});

await test('a masked adjustment takes the region path and matches a full render', () => {
  const st = makeStack([
    { id: 'cur', kind: 'adjustment', adjustment: CURVES, mask: { file: 'mask.png', enabled: true, linked: true } },
    { id: 'exp', kind: 'adjustment', adjustment: EXPOSURE },
  ]);
  st.assets.set('mask.png', maskCanvas());
  st.renderer.invalidate(); // the mask asset landed after the renderer was built

  const acc = platform.createCanvas(W, H);
  st.renderer.renderTo(acc.getContext('2d') as never);

  // paint a stroke: rewrite a 32×24 block of the SOURCE (as strokeTilesUpdated does)
  const block = createCanvas(RECT.w, RECT.h);
  const bid = block.getContext('2d').createImageData(RECT.w, RECT.h);
  for (let p = 0; p < RECT.w * RECT.h; p++) {
    bid.data[p * 4] = (p * 5 + 180) & 0xff;
    bid.data[p * 4 + 1] = (p * 9 + 40) & 0xff;
    bid.data[p * 4 + 2] = (p * 13 + 70) & 0xff;
    bid.data[p * 4 + 3] = 255;
  }
  block.getContext('2d').putImageData(bid, 0, 0);
  st.src.getContext('2d').drawImage(block, RECT.x, RECT.y);
  st.renderer.invalidate('img');

  const used = st.renderer.renderTo(acc.getContext('2d') as never, RECT);
  assert(used === true, 'a masked adjustment should take the region path');

  const full = platform.createCanvas(W, H);
  st.renderer.renderTo(full.getContext('2d') as never);
  const a = pixels(acc);
  const b = pixels(full);
  assert(same(a, b), `masked region result differs from full render: ${firstDiff(a, b)}`);
});

await test('a painted adjustment mask invalidates the cached luma', () => {
  const st = makeStack([
    { id: 'cur', kind: 'adjustment', adjustment: CURVES, mask: { file: 'mask.png', enabled: true, linked: true } },
  ]);
  st.assets.set('mask.png', maskCanvas());
  st.renderer.invalidate();

  const first = platform.createCanvas(W, H);
  st.renderer.renderTo(first.getContext('2d') as never);

  // a painted mask mutates its canvas in place — the cache must drop it
  const m = st.assets.get('mask.png') as Canvas;
  m.getContext('2d').fillStyle = '#000';
  m.getContext('2d').fillRect(0, 0, W, H);
  st.renderer.invalidate('cur');

  const after = platform.createCanvas(W, H);
  st.renderer.renderTo(after.getContext('2d') as never);
  const ref = compose(st.manifest, st.assets, platform);
  const a = pixels(after);
  const b = pixels(ref);
  assert(same(a, b), `a changed mask still used the cached luma: ${firstDiff(a, b)}`);
  assert(!same(pixels(first), a), 'the mask change did not change the picture — the test proves nothing');
});

await test('a spatial adjustment (gaussian-blur) stays on the full-canvas path and matches compose()', () => {
  const st = makeStack([
    { id: 'blur', kind: 'adjustment', adjustment: { type: 'gaussian-blur', radius: 4 } },
    { id: 'exp', kind: 'adjustment', adjustment: EXPOSURE },
  ]);
  const cv = platform.createCanvas(W, H);
  const used = st.renderer.renderTo(cv.getContext('2d') as never, RECT);
  assert(used === false, 'a neighborhood kernel must keep the full-canvas path');

  const ref = compose(st.manifest, st.assets, platform);
  const a = pixels(cv as Canvas);
  const b = pixels(ref as Canvas);
  assert(same(a, b), `full-canvas fallback differs from compose(): ${firstDiff(a, b)}`);
});

await test('a clipped adjustment (clipTo) stays on the full-canvas path and matches compose()', () => {
  const st = makeStack([
    { id: 'cur', kind: 'adjustment', adjustment: CURVES },
    { id: 'exp', kind: 'adjustment', adjustment: EXPOSURE, clipTo: 'img' },
  ]);
  const cv = platform.createCanvas(W, H);
  const used = st.renderer.renderTo(cv.getContext('2d') as never, RECT);
  assert(used === false, 'a clipped adjustment must keep the full-canvas path');

  const ref = compose(st.manifest, st.assets, platform);
  const a = pixels(cv as Canvas);
  const b = pixels(ref as Canvas);
  assert(same(a, b), `full-canvas fallback differs from compose(): ${firstDiff(a, b)}`);
});

/** One sample of every adjustment the format has. The table is keyed by
 *  `Adjustment['type']` and an entry must be that member, so a type added to
 *  the format without a sample here fails the type check — and one that
 *  takes the region path without being per-pixel fails the test below. */
const EVERY: { [T in Adjustment['type']]: Extract<Adjustment, { type: T }> } = {
  exposure: { type: 'exposure', exposure: 0.6 },
  levels: { type: 'levels', inBlack: 12, inWhite: 240, gamma: 1.1, outBlack: 8, outWhite: 250 },
  curves: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 128, y: 100 }, { x: 255, y: 255 }], channels: { red: [{ x: 0, y: 0 }, { x: 255, y: 230 }] } },
  'hue-saturation': { type: 'hue-saturation', hue: 20, saturation: 20, lightness: -5 },
  threshold: { type: 'threshold', level: 110 },
  posterize: { type: 'posterize', levels: 5 },
  'channel-mixer': { type: 'channel-mixer', red: { red: 90, green: 10, blue: 0, const: 0 }, green: { red: 0, green: 100, blue: 0, const: 0 }, blue: { red: 0, green: 20, blue: 80, const: 0 } },
  'selective-color': { type: 'selective-color', relative: true, ranges: { reds: [10, -5, 0, 0], yellows: [0, 0, 10, 0], greens: [0, 10, -10, 0], cyans: [0, 0, 0, 5], blues: [5, 0, 0, 0], magentas: [0, 0, 5, 0], whites: [0, 0, 0, 2], neutrals: [4, 0, -4, 0], blacks: [0, 0, 0, 3] } },
  'photo-filter': { type: 'photo-filter', color: [255, 180, 120], density: 35, preserveLuminosity: true },
  vibrance: { type: 'vibrance', vibrance: 25, saturation: -5 },
  'brightness-contrast': { type: 'brightness-contrast', brightness: 12, contrast: 18 },
  invert: { type: 'invert' },
  'gradient-map': { type: 'gradient-map', stops: [{ pos: 0, color: [20, 10, 60] }, { pos: 0.5, color: [240, 160, 90] }, { pos: 1, color: [250, 250, 230] }] },
  'black-white': { type: 'black-white', red: 60, green: 140, blue: 40, reds: 10, yellows: -10, greens: 20, cyans: 0, blues: -20, magentas: 5 },
  'color-balance': { type: 'color-balance', shadow: [8, -4, -6], mid: [-6, 0, 10], highlight: [4, 6, -8], preserveLuminosity: true },
  'gaussian-blur': { type: 'gaussian-blur', radius: 2.5 },
  'motion-blur': { type: 'motion-blur', angle: 30, distance: 6 },
  'progressive-blur': { type: 'progressive-blur', from: 0, to: 8 },
  wave: { type: 'wave', wavelength: [20, 40], amplitude: [2, 4] },
  'iris-blur': { type: 'iris-blur', cx: 48, cy: 32, rx: 20, ry: 14, blur: 6 },
  'field-blur': { type: 'field-blur', pins: [{ x: 48, y: 32, blur: 4 }] },
  'tilt-shift': { type: 'tilt-shift', blur: 5 },
  'radial-blur': { type: 'radial-blur', amount: 8, mode: 'zoom' },
  halftone: { type: 'halftone', size: 4, shape: 'circle' },
  'camera-raw': { type: 'camera-raw', exposure: 0.3, contrast: 12, temperature: 8, saturation: 10 },
  'add-noise': { type: 'add-noise', amount: 20, monochromatic: true, seed: 3 },
  grain: { type: 'grain', amount: 120, size: 2, seed: 7 },
  vignette: { type: 'vignette', amount: 0.8, feather: 0.5 },
  bloom: { type: 'bloom', size: 6, threshold: 100, intensity: 0.6 },
  dither: { type: 'dither', matrix: 'bayer4', strength: 0.8 },
  scanlines: { type: 'scanlines', spacing: 3, thickness: 1, opacity: 0.6 },
  'tonal-contrast': { type: 'tonal-contrast', highlight: 20, mid: 20, shadow: 20 },
  'rgb-split': { type: 'rgb-split', amount: 4, radial: false, blur: 0 },
  sharpen: { type: 'sharpen', amount: 80, radius: 2 },
  denoise: { type: 'denoise', strength: 80 },
  'denoise-nlm': { type: 'denoise-nlm', strength: 40, preserveDetails: 50, colorNoise: 50 },
  'lens-correction': { type: 'lens-correction', distortion: 20 },
  'chromatic-aberration': { type: 'chromatic-aberration', amount: 6 },
  defringe: { type: 'defringe', purpleAmount: 60, purpleHueLow: 270, purpleHueHigh: 330, greenAmount: 40, greenHueLow: 90, greenHueHigh: 150 },
  'lens-vignette': { type: 'lens-vignette', amount: 60, midpoint: 50 },
  calibration: { type: 'calibration', shadowTint: 20, redHue: 10, redSaturation: 10, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 },
  'lens-effects': {
    type: 'lens-effects', effect: 'anamorphic', threshold: 80, flareAmount: 40, flareLength: 40, flareBlue: 20, starAmount: 0, starLength: 8,
    starPoints: 6, starAngle: 0, mistStrength: 0, mistSize: 30, prismAmount: 0, prismCopies: 3, prismOffset: 10, prismAngle: 15,
    prismBothWays: false, prismBlur: 0, prismFringe: 30, bokehRadius: 2, bokehBrightness: 30, bokehRing: 20, bokehShape: 'round',
    volumetricAmount: 0, volumetricDecay: 40, volumetricLength: 40, volumetricX: -1, volumetricY: 0.5,
  },
};

/** the types a rect may be evaluated on alone — RECT_ADJUSTMENT_TYPES in src/compose.ts, restated so a silent change there fails here */
const ON_A_RECT = new Set<Adjustment['type']>([
  'black-white', 'brightness-contrast', 'calibration', 'channel-mixer', 'color-balance', 'curves', 'defringe', 'exposure',
  'gradient-map', 'hue-saturation', 'invert', 'levels', 'photo-filter', 'posterize', 'selective-color', 'threshold',
  'tonal-contrast', 'vibrance',
]);

/** The adjustment over the source, a "stroke" rewriting RECT in the source, a
 *  region repaint over the old composite against a fresh full render. On
 *  either path nothing may differ: the full-canvas path repaints everything,
 *  the region path only what the stroke could change. */
function regionAgainstFull(adj: Adjustment): { used: boolean; differing: number } {
  const st = makeStack([{ id: 'adj', kind: 'adjustment', adjustment: adj }]);
  const acc = platform.createCanvas(W, H);
  st.renderer.renderTo(acc.getContext('2d') as never);
  const block = createCanvas(RECT.w, RECT.h);
  const bid = block.getContext('2d').createImageData(RECT.w, RECT.h);
  for (let p = 0; p < RECT.w * RECT.h; p++) {
    bid.data[p * 4] = (p * 7 + 200) & 0xff;
    bid.data[p * 4 + 1] = (p * 3 + 20) & 0xff;
    bid.data[p * 4 + 2] = (p * 11 + 90) & 0xff;
    bid.data[p * 4 + 3] = 255;
  }
  block.getContext('2d').putImageData(bid, 0, 0);
  st.src.getContext('2d').drawImage(block, RECT.x, RECT.y);
  st.renderer.invalidate('img');
  const used = st.renderer.renderTo(acc.getContext('2d') as never, RECT);
  const full = platform.createCanvas(W, H);
  st.renderer.renderTo(full.getContext('2d') as never);
  const a = pixels(acc);
  const b = pixels(full);
  let differing = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differing++;
  return { used, differing };
}

await test('every adjustment type: the region path only where it leaves the bytes of a full render', () => {
  const names = Object.keys(EVERY) as Adjustment['type'][];
  assert(names.length === 42, `${names.length} samples — the format has 42 adjustment types`);
  ensureCrtTables(); // camera-raw reads the measured tables wherever it renders
  const wrong: string[] = [];
  let onRect = 0;
  for (const name of names) {
    const r = regionAgainstFull(EVERY[name]);
    if (r.used) onRect++;
    if (r.used !== ON_A_RECT.has(name)) wrong.push(`${name} ${r.used ? 'took the region path' : 'stayed on the full canvas'}`);
    if (r.differing) wrong.push(`${name}: ${r.differing} bytes differ from a full render`);
  }
  assert(onRect === ON_A_RECT.size, `${onRect} types took the region path, ${ON_A_RECT.size} may`);
  assert(wrong.length === 0, wrong.join('; '));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
