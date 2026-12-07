/**
 * U7 live region repaint — a paint stroke must not recompose the whole
 * canvas. TreeRenderer.renderTo(ctx, rect) repaints ONLY the rect, and the
 * bytes it leaves must be byte-for-byte identical to a full re-render:
 * the editor keeps the previous composite on screen and only the dirty
 * rect is repainted over it — any divergence inside the rect means the
 * user sees pixels the document never produced, and any divergence
 * outside it would mean the region path corrupted untouched work.
 *
 * Point adjustments (curves, exposure — every per-pixel LUT op) can be
 * evaluated on a rect alone, so they take the region path. These stay on
 * the full-canvas path BY CONSTRUCTION (needsFullCanvasRender), because a
 * rect alone cannot give them the pixels they need:
 *   - spatial/neighborhood kernels (gaussian-blur, motion-blur, field/
 *     tilt/iris/radial blur, wave, lens-effects, …) read pixels AROUND
 *     each target — a padded source would be needed and the border pixels
 *     of the rect would read the cleared (transparent) canvas;
 *   - clipped adjustments (clipTo) multiply strength by the base layer's
 *     coverage anywhere on the canvas;
 *   - non-normal blend modes and masked groups composite across the whole
 *     backdrop.
 * Masked adjustments DO take the region path: their mask luma is computed
 * on the full canvas and sliced to the rect, so the strength mix sees the
 * same values a full render would.
 * Run: npx tsx test/compose-region.test.ts
 */
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { compose, TreeRenderer, type ComposePlatform, type DrawableImage, type RenderRect, type Surface } from '../src/compose.js';
import type { Manifest } from '../src/types.js';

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

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
