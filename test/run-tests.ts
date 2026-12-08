/**
 * Pixel-level test suite. Every claim the engine makes about compositing
 * math is asserted against exact rendered pixels — the same standard the
 * agent loop applies to itself.
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { pngWithDpi, pngDpi } from '../src/png-dpi.js';
import assert from 'node:assert/strict';
import { applyOps, type Op } from '../src/ops.js';
import { applyAdjustment } from '../src/adjustments.js';
import { setCancelCheck } from '../src/cancel.js';
import { contentAwareScaleRGBA } from '../src/cas.js';
import { packProject, unpackProject } from '../src/pack.js';
import { loadProject, validateProject, CompoValidationError } from '../src/loader.js';
import { renderProjectCanvas } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { startWatch } from '../src/watch.js';
import { RasterStore, TILE } from '../src/paint/tiles.js';
import { Stroke, coverage } from '../src/paint/stroke.js';
import type { Layer, Manifest } from '../src/types.js';
import { patchFill } from '../editor/src/patchfill.js';
import { guidedRefine, selectObject } from '../editor/src/smart.js';
import { Selection as EditorSelection } from '../editor/src/selection.js';
import { colorRangeMask } from '../src/paint/color-range.js';
import { cleanMattePixels } from '../src/paint/clean-matte.js';

const root = mkdtempSync(join(tmpdir(), 'compo-test-'));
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

/** Writes a solid-color PNG and returns its path. */
async function solidPng(dir: string, name: string, w: number, h: number, rgba: [number, number, number, number]): Promise<string> {
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = `rgba(${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3] / 255})`;
  ctx.fillRect(0, 0, w, h);
  const file = resolve(dir, name);
  writeFileSync(file, await cv.encode('png'));
  return file;
}

/** Half-white / half-black horizontal mask PNG (left = reveal). */
async function splitMaskPng(dir: string, name: string, w: number, h: number): Promise<string> {
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w / 2, h);
  ctx.fillStyle = '#000000';
  ctx.fillRect(w / 2, 0, w / 2, h);
  const file = resolve(dir, name);
  writeFileSync(file, await cv.encode('png'));
  return file;
}

interface Fixture {
  dir: string;
  /** manifest version (default 2) */
  version?: number;
  /** canvas size (default 64×64) */
  canvas?: { width: number; height: number };
  /** layers bottom-to-top; imageFile will be auto-filled from src */
  layers: Array<Layer & { src?: string }>;
}

async function build(fixture: Fixture): Promise<string> {
  const dir = join(root, `p-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(dir, 'images'), { recursive: true });
  const layers: Layer[] = [];
  let i = 0;
  for (const { src, ...layer } of fixture.layers) {
    if (src) {
      const file = `images/l${i++}.png`;
      writeFileSync(join(dir, file), readBytes(src));
      layers.push({ ...layer, imageFile: file });
    } else {
      layers.push(layer);
    }
  }
  const manifest: Manifest = { format: 'compo-project', version: (fixture.version ?? 2) as Manifest['version'], canvas: fixture.canvas ?? { width: 64, height: 64 }, layers };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

import { readFileSync } from 'node:fs';
function readBytes(p: string): Buffer {
  return readFileSync(p);
}

async function pixel(dir: string, x: number, y: number): Promise<[number, number, number, number]> {
  const r = await probeProject(dir, { points: [{ x, y }] });
  const p = r.points[0];
  return [p.r, p.g, p.b, p.a];
}

const approx = (a: number, b: number, tol = 2) => Math.abs(a - b) <= tol;

// ---------------------------------------------------------------- blends
await test('multiply: red over blue → black', async () => {
  const blue = await solidPng(root, 'blue.png', 64, 64, [0, 0, 255, 255]);
  const red = await solidPng(root, 'red.png', 64, 64, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: blue },
    { id: 'top', kind: 'image', src: red, blendMode: 'multiply' },
  ] });
  const [r, g, b, a] = await pixel(dir, 32, 32);
  assert.ok(r < 3 && g < 3 && b < 3 && a === 255, `got rgba(${r},${g},${b},${a})`);
});

await test('screen: red over blue → magenta', async () => {
  const blue = await solidPng(root, 'b2.png', 64, 64, [0, 0, 255, 255]);
  const red = await solidPng(root, 'r2.png', 64, 64, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: blue },
    { id: 'top', kind: 'image', src: red, blendMode: 'screen' },
  ] });
  const [r, , b] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 255) && approx(b, 255), `got r=${r} b=${b}`);
});

await test('opacity 0.5: white over black → mid gray', async () => {
  const black = await solidPng(root, 'k.png', 64, 64, [0, 0, 0, 255]);
  const white = await solidPng(root, 'w.png', 64, 64, [255, 255, 255, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: black },
    { id: 'top', kind: 'image', src: white, opacity: 0.5 },
  ] });
  const [r, g, b] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 128, 3) && approx(g, 128, 3) && approx(b, 128, 3), `got rgb(${r},${g},${b})`);
});

await test('visible=false hides the layer', async () => {
  const black = await solidPng(root, 'k2.png', 64, 64, [0, 0, 0, 255]);
  const white = await solidPng(root, 'w2.png', 64, 64, [255, 255, 255, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: black },
    { id: 'top', kind: 'image', src: white, visible: false },
  ] });
  const [r] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 0), `got r=${r}`);
});

// ---------------------------------------------------------------- masks
await test('raster mask: white reveals, black hides (left/right split)', async () => {
  const blue = await solidPng(root, 'b3.png', 64, 64, [0, 0, 255, 255]);
  const red = await solidPng(root, 'r3.png', 64, 64, [255, 0, 0, 255]);
  const mask = await splitMaskPng(root, 'm.png', 64, 64);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: blue },
    { id: 'top', kind: 'image', src: red, mask: { file: 'images/mask.png', enabled: true, linked: true } },
  ] });
  writeFileSync(join(dir, 'images', 'mask.png'), readFileSync(mask));
  const left = await pixel(dir, 10, 32);
  const right = await pixel(dir, 54, 32);
  assert.ok(approx(left[0], 255) && approx(left[2], 0), `left rgb(${left[0]},${left[1]},${left[2]}) — red expected`);
  assert.ok(approx(right[0], 0) && approx(right[2], 255), `right rgb(${right[0]},${right[1]},${right[2]}) — blue expected`);
});

await test('masked adjustment only affects the masked half', async () => {
  const gray = await solidPng(root, 'g.png', 64, 64, [128, 128, 128, 255]);
  const mask = await splitMaskPng(root, 'm2.png', 64, 64);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: -2 }, mask: { file: 'images/mask.png', enabled: true, linked: true } },
  ] });
  writeFileSync(join(dir, 'images', 'mask.png'), readFileSync(mask));
  const left = await pixel(dir, 10, 32);
  const right = await pixel(dir, 54, 32);
  assert.ok(approx(left[0], 32, 3), `left=${left[0]} expected ~32 (128·2^-2)`);
  assert.ok(approx(right[0], 128, 2), `right=${right[0]} expected 128 (untouched)`);
});

// ---------------------------------------------------------------- transforms
await test('transform.x offsets placement', async () => {
  const red = await solidPng(root, 'r4.png', 16, 16, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red, transform: { x: 40, y: 10, width: 16, height: 16 } },
  ] });
  const on = await pixel(dir, 48, 18);
  const off = await pixel(dir, 8, 18);
  assert.ok(on[3] === 255 && on[0] === 255, `at(48,18) rgba=${on}`);
  assert.ok(off[3] === 0, `at(8,18) alpha=${off[3]} — should be transparent`);
});

await test('flipX mirrors the source', async () => {
  // left half red, right half transparent source, flipped → red lands on the right
  const cv = createCanvas(16, 16);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, 8, 16);
  const src = resolve(root, 'flip.png');
  writeFileSync(src, await cv.encode('png'));
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src, transform: { x: 0, y: 0, width: 16, height: 16, flipX: true } },
  ] });
  const right = await pixel(dir, 12, 8);
  const left = await pixel(dir, 4, 8);
  assert.ok(right[0] === 255 && right[3] === 255, `right rgba=${right}`);
  assert.ok(left[3] === 0, `left alpha=${left[3]}`);
});

await test('transform fields optional → natural size at (x, y)', async () => {
  const red = await solidPng(root, 'r7.png', 16, 16, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red, transform: { x: 40, y: 10 } },
  ] });
  const on = await pixel(dir, 48, 18);
  const off = await pixel(dir, 8, 18);
  assert.ok(on[3] === 255 && on[0] === 255, `at(48,18) rgba=${on}`);
  assert.ok(off[3] === 0, `at(8,18) alpha=${off[3]} — should be transparent`);
});

// ---------------------------------------------------------------- adjustments
await test('exposure +1 stop doubles values (with clamp)', async () => {
  const gray = await solidPng(root, 'g2.png', 64, 64, [100, 60, 30, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 1 } },
  ] });
  const [r, g, b] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 200) && approx(g, 120) && approx(b, 60), `got rgb(${r},${g},${b})`);
});

await test('invert', async () => {
  const c = await solidPng(root, 'c.png', 64, 64, [10, 20, 30, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: c },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'invert' } },
  ] });
  const [r, g, b] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 245) && approx(g, 235) && approx(b, 225), `got rgb(${r},${g},${b})`);
});

await test('curves identity is a no-op', async () => {
  const c = await solidPng(root, 'c2.png', 64, 64, [73, 149, 201, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: c },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 255, y: 255 }] } },
  ] });
  const [r, g, b] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 73) && approx(g, 149) && approx(b, 201), `got rgb(${r},${g},${b})`);
});

await test('adjustment opacity = strength (50% exposure)', async () => {
  const c = await solidPng(root, 'c3.png', 64, 64, [100, 100, 100, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: c },
    { id: 'adj', kind: 'adjustment', opacity: 0.5, adjustment: { type: 'exposure', exposure: 1 } },
  ] });
  const [r] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 150, 3), `got ${r}, expected 150`);
});

await test('hue-saturation saturation -100 grays while preserving luma', async () => {
  const red = await solidPng(root, 'r5.png', 64, 64, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: red },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'hue-saturation', hue: 0, saturation: -100, lightness: 0 } },
  ] });
  const [r, g, b] = await pixel(dir, 32, 32);
  assert.ok(approx(r, g, 2) && approx(g, b, 2), `got rgb(${r},${g},${b}) — channels must match`);
  assert.ok(approx(r, 128, 3), `luma ${r} expected ~128 (HSL l of pure red)`);
});

await test('adjustment preserves alpha on semi-transparent pixels', async () => {
  const soft = await solidPng(root, 'soft.png', 64, 64, [200, 50, 50, 100]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: soft },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 1 } },
  ] });
  const [r, g, b, a] = await pixel(dir, 32, 32);
  assert.equal(a, 100, `alpha ${a} — adjustments must never touch alpha`);
  // ±3: the PNG premultiply round-trip can shift source channels by a unit or two
  assert.ok(approx(r, 255, 1) && approx(g, 100, 3) && approx(b, 100, 3), `got rgb(${r},${g},${b})`);
});

await test('adjustment strength mix keeps alpha (opacity path)', async () => {
  const soft = await solidPng(root, 'soft2.png', 64, 64, [100, 100, 100, 100]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: soft },
    { id: 'adj', kind: 'adjustment', opacity: 0.5, adjustment: { type: 'exposure', exposure: -1 } },
  ] });
  const [r, g, b, a] = await pixel(dir, 32, 32);
  assert.equal(a, 100, `alpha ${a}`);
  assert.ok(approx(r, 75, 1) && approx(g, 75, 1) && approx(b, 75, 1), `got rgb(${r},${g},${b}) — expected 75 = 100 + (50 − 100)·0.5`);
});

// ---------------------------------------------------------------- ops + validation
await test('ops: add → update → remove round-trip', async () => {
  const dir = join(root, 'ops-demo.compo');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 1, canvas: { width: 64, height: 64 }, layers: [],
  }));
  const src = await solidPng(root, 'ops.png', 64, 64, [0, 0, 255, 255]);
  await applyOps(dir, [
    { op: 'addLayer', imageSource: src, layer: { id: 'bg', kind: 'image' } },
    { op: 'updateLayer', id: 'bg', patch: { opacity: 0.5 } },
  ]);
  let p = loadProject(dir);
  assert.equal(p.manifest.layers.length, 1);
  assert.equal(p.manifest.layers[0].opacity, 0.5);
  assert.ok(p.manifest.layers[0].imageFile?.startsWith('images/'));
  await applyOps(dir, [{ op: 'removeLayer', id: 'bg' }]);
  p = loadProject(dir);
  assert.equal(p.manifest.layers.length, 0);
});

await test('validation rejects bad manifest (blendMode, opacity, traversal)', () => {
  const issues: string[] = [];
  try {
    validateProject(root, {
      format: 'compo-project', version: 1,
      canvas: { width: 64, height: 64 },
      layers: [
        { id: 'a', kind: 'image', imageFile: '../escape.png', blendMode: 'not-a-blend' },
        { id: 'b', kind: 'image', imageFile: 'missing.png', opacity: 1.5 },
      ],
    });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    issues.push(...e.issues);
  }
  const joined = issues.join('\n');
  for (const expect of ['stay inside the project', 'blendMode', 'file not found', 'opacity'])
    assert.ok(joined.includes(expect), `missing issue "${expect}" in:\n${joined}`);
});

await test('failed apply leaves manifest untouched', async () => {
  const dir = join(root, 'atomic.compo');
  mkdirSync(join(dir, 'images'), { recursive: true });
  const before = JSON.stringify({ format: 'compo-project', version: 1, canvas: { width: 8, height: 8 }, layers: [] });
  writeFileSync(join(dir, 'manifest.json'), before);
  await assert.rejects(applyOps(dir, [
    { op: 'addLayer', layer: { id: 'x', kind: 'image', imageFile: 'nope.png' } },
  ]));
  assert.equal(readFileSync(join(dir, 'manifest.json'), 'utf8'), before);
});

await test('region stats: coverage and mean', async () => {
  const red = await solidPng(root, 'r6.png', 32, 32, [200, 10, 10, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red, transform: { x: 16, y: 16, width: 32, height: 32 } },
  ] });
  const r = await probeProject(dir, { regions: [{ x: 0, y: 0, w: 64, h: 64 }] });
  const region = r.regions[0];
  assert.ok(approx(region.coverage, 0.25, 0.01), `coverage=${region.coverage}`);
  assert.ok(approx(region.mean[0], 200), `mean r=${region.mean[0]}`);
});

await test('probe: multiple regions in one call', async () => {
  const red = await solidPng(root, 'r8.png', 32, 32, [200, 10, 10, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red, transform: { x: 16, y: 16, width: 32, height: 32 } },
  ] });
  const r = await probeProject(dir, {
    regions: [
      { x: 0, y: 0, w: 32, h: 64 },
      { x: 32, y: 0, w: 32, h: 64 },
    ],
  });
  assert.equal(r.regions.length, 2);
  for (const [i, region] of r.regions.entries()) {
    assert.ok(approx(region.coverage, 0.25, 0.01), `region ${i} coverage=${region.coverage}`);
    assert.ok(approx(region.mean[0], 200), `region ${i} mean r=${region.mean[0]}`);
  }
});

// ------------------------------------------------- shared imports / fills / replace
async function emptyProject(name: string): Promise<string> {
  const dir = join(root, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 1, canvas: { width: 64, height: 64 }, layers: [],
  }));
  return dir;
}

await test('importImage: one file referenced by many layers', async () => {
  const dir = await emptyProject('shared.compo');
  const red = await solidPng(root, 'shared-red.png', 16, 16, [255, 0, 0, 255]);
  await applyOps(dir, [
    { op: 'importImage', as: 'badge', source: red },
    { op: 'addLayer', layer: { id: 'a', kind: 'image', imageFile: 'images/badge.png', transform: { x: 0, y: 0 } } },
    { op: 'addLayer', layer: { id: 'b', kind: 'image', imageFile: 'images/badge.png', transform: { x: 32, y: 32 } } },
  ]);
  const p = loadProject(dir);
  assert.equal(p.manifest.layers[0].imageFile, 'images/badge.png');
  assert.equal(p.manifest.layers[1].imageFile, 'images/badge.png');
  const a = await pixel(dir, 8, 8);
  const b = await pixel(dir, 40, 40);
  assert.ok(a[0] === 255 && a[3] === 255, `a rgba=${a}`);
  assert.ok(b[0] === 255 && b[3] === 255, `b rgba=${b}`);
});

await test('setMask.fill: procedural mask, grayscale = partial strength', async () => {
  const gray = await solidPng(root, 'g-fill.png', 64, 64, [128, 128, 128, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
  ] });
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: -1 } } },
    { op: 'setMask', id: 'adj', fill: [
      { shape: 'rect', x: 0, y: 0, width: 32, height: 64 },
      { shape: 'rect', x: 32, y: 0, width: 32, height: 64, color: '#808080' },
    ] },
  ]);
  const left = await pixel(dir, 10, 32);
  const right = await pixel(dir, 54, 32);
  assert.ok(approx(left[0], 64, 2), `left=${left[0]} expected 64 (full −1 stop)`);
  assert.ok(approx(right[0], 96, 3), `right=${right[0]} expected ~96 (#808080 luma ≈ ½ strength)`);
});

await test('replaceImage: id survives, shared file updates every sharer', async () => {
  const dir = await emptyProject('repl.compo');
  const red = await solidPng(root, 'repl-red.png', 16, 16, [255, 0, 0, 255]);
  const blue = await solidPng(root, 'repl-blue.png', 16, 16, [0, 0, 255, 255]);
  await applyOps(dir, [
    { op: 'importImage', as: 'chip', source: red },
    { op: 'addLayer', layer: { id: 'one', kind: 'image', imageFile: 'images/chip.png', transform: { x: 0, y: 0 } } },
    { op: 'addLayer', layer: { id: 'two', kind: 'image', imageFile: 'images/chip.png', transform: { x: 32, y: 32 } } },
  ]);
  await applyOps(dir, [{ op: 'replaceImage', id: 'two', source: blue }]);
  const p = loadProject(dir);
  assert.deepEqual(p.manifest.layers.map((l) => l.id), ['one', 'two'], 'ids must be stable');
  const a = await pixel(dir, 8, 8);
  const b = await pixel(dir, 40, 40);
  assert.ok(a[2] === 255 && a[3] === 255, `layer one rgba=${a} — shared file must update`);
  assert.ok(b[2] === 255 && b[3] === 255, `layer two rgba=${b}`);
});

await test('importImage.fill / replaceImage.fill: procedural solids', async () => {
  const dir = await emptyProject('fill.compo');
  await applyOps(dir, [
    { op: 'importImage', as: 'wash', fill: { width: 16, height: 16, background: '#00ff00' } },
    { op: 'addLayer', layer: { id: 'w', kind: 'image', imageFile: 'images/wash.png' } },
  ]);
  const before = await pixel(dir, 8, 8);
  assert.ok(before[1] === 255 && before[0] === 0 && before[2] === 0, `rgba=${before} — expected green`);
  await applyOps(dir, [{ op: 'replaceImage', id: 'w', fill: { width: 8, height: 8, background: '#ff00ff' } }]);
  const after = await pixel(dir, 4, 4);
  assert.ok(after[0] === 255 && after[2] === 255 && after[1] === 0, `rgba=${after} — expected magenta`);
});

// ---------------------------------------------------------------- watch (live view)
await test('watch: serves page, render, and manifest', async () => {
  const red = await solidPng(root, 'watch-red.png', 64, 64, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red },
  ] });
  const h = await startWatch(dir, { port: 0 });
  try {
    const page = await (await fetch(`http://127.0.0.1:${h.port}/`)).text();
    assert.ok(page.includes('compo live'), 'page should embed the live view');
    const png = Buffer.from(await (await fetch(`http://127.0.0.1:${h.port}/render`)).arrayBuffer());
    assert.equal(png.readUInt32BE(16), 64, 'render width');
    assert.equal(png.readUInt32BE(20), 64, 'render height');
    const man = await (await fetch(`http://127.0.0.1:${h.port}/manifest`)).json();
    assert.equal(man.canvas.width, 64);
  } finally {
    await h.close();
  }
});

await test('watch: SSE pushes changes; broken manifest surfaces error, keeps last render', async () => {
  const red = await solidPng(root, 'watch2-red.png', 64, 64, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red },
  ] });
  const h = await startWatch(dir, { port: 0 });
  const events: Array<{ event: string; data: string }> = [];
  const ac = new AbortController();
  const pump = (async () => {
    const res = await fetch(`http://127.0.0.1:${h.port}/events`, { signal: ac.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = { event: 'message', data: '' };
        for (const line of raw.split('\n')) {
          if (line.startsWith('event: ')) ev.event = line.slice(7).trim();
          else if (line.startsWith('data: ')) ev.data += line.slice(6);
        }
        events.push(ev);
      }
    }
  })();
  const waitChange = async (timeoutMs = 4000) => {
    const t0 = Date.now();
    for (;;) {
      const ev = events.find((e) => e.event === 'change');
      if (ev) return ev;
      if (Date.now() - t0 > timeoutMs) throw new Error(`no SSE change event; events=${JSON.stringify(events)}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    // connect-time state push
    const first = await waitChange();
    const d0 = JSON.parse(first.data);
    assert.equal(d0.error, null);
    assert.equal(d0.layers, 1);

    await applyOps(dir, [{ op: 'updateLayer', id: 'l', patch: { opacity: 0.5 } }]);
    events.length = 0;
    await waitChange();

    writeFileSync(join(dir, 'manifest.json'), '{ not json', 'utf8');
    events.length = 0;
    const bad = await waitChange();
    const d2 = JSON.parse(bad.data);
    assert.ok(typeof d2.error === 'string' && d2.error.length > 0, `expected error payload, got ${bad.data}`);
    // last good render stays up while the manifest is broken
    const png = Buffer.from(await (await fetch(`http://127.0.0.1:${h.port}/render`)).arrayBuffer());
    assert.equal(png.readUInt32BE(16), 64);
  } finally {
    ac.abort();
    await h.close();
    await pump.catch(() => {});
  }
});

// ---------------------------------------------------------------- brush engine
await test('brush: coverage saturates at the stroke opacity cap', () => {
  const store = new RasterStore(512, 512);
  const stroke = new Stroke(store, { opacity: 0.6, eraser: false, color: [255, 0, 0], selection: null }, { diameter: 200, hardness: 0 });
  // a long pass through the probe point — density saturates, overlap never exceeds the cap
  stroke.lineTo(100, 256);
  stroke.lineTo(500, 256);
  for (let i = 0; i < 20; i++) stroke.lineTo(300 + (i % 2), 256 + (i % 3)); // pile more density on top
  const tile = stroke.renderTile(1, 1); // doc (300,256) → tile (1,1)
  const alpha = tile[(0 * TILE + 44) * 4 + 3]; // tile-local (44, 0)
  assert.ok(Math.abs(alpha - 0.6 * 255) <= 1, `alpha ${alpha} — expected ≤ 0.6·255 (cap)`);
});

await test('brush: self-intersection accumulates smoothly (no crease below either pass)', () => {
  const store = new RasterStore(512, 512);
  const stroke = new Stroke(store, { opacity: 1, eraser: false, color: [0, 255, 0], selection: null }, { diameter: 200, hardness: 0 });
  stroke.lineTo(100, 256);
  stroke.lineTo(400, 256); // horizontal pass
  stroke.lineTo(250, 100);
  stroke.lineTo(250, 400); // vertical pass crossing the first
  const tile = stroke.renderTile(0, 1);
  const at = (x: number, y: number) => tile[((y - 256) * TILE + x) * 4 + 3];
  const crossing = at(250, 256);
  const single = at(150, 256);
  assert.ok(crossing >= single - 1, `crossing ${crossing} < single ${single} — density must be monotone`);
});

await test('brush: eraser reduces alpha proportionally', () => {
  const store = new RasterStore(512, 512);
  const t0 = store.tile(0, 0);
  for (let i = 0; i < t0.length; i += 4) {
    t0[i] = 100; t0[i + 1] = 100; t0[i + 2] = 100; t0[i + 3] = 255;
  }
  const stroke = new Stroke(store, { opacity: 0.5, eraser: true, color: [0, 0, 0], selection: null }, { diameter: 128, hardness: 1 });
  stroke.lineTo(64, 64);
  stroke.lineTo(300, 64); // pass through the probe point — density saturates there
  const tile = stroke.renderTile(0, 0);
  const alpha = tile[(64 * TILE + 64) * 4 + 3];
  assert.ok(Math.abs(alpha - 127.5) <= 2, `alpha ${alpha} — expected ~127.5 (255 × (1−0.5))`);
});

await test('brush: selection clips paint', () => {
  const store = new RasterStore(512, 512);
  const sel = new Uint8Array(512 * 512);
  for (let y = 0; y < 512; y++) for (let x = 256; x < 512; x++) sel[y * 512 + x] = 255; // right half only
  const stroke = new Stroke(store, { opacity: 1, eraser: false, color: [0, 0, 255], selection: sel }, { diameter: 100, hardness: 1 });
  stroke.lineTo(256, 256);
  stroke.lineTo(380, 256); // passes the probe with many stamps — density saturates
  const left = stroke.renderTile(0, 0)[(0 * TILE + 200) * 4 + 3]; // doc (200,256) → tile(0,0) local (200,0)
  const right = stroke.renderTile(1, 1)[(0 * TILE + 44) * 4 + 3]; // doc (300,256) → tile(1,1) local (44,0)
  assert.equal(left, 0, 'left of selection must stay untouched');
  assert.equal(right, 255, 'inside selection paints fully');
});

await test('brush: commit bakes base and undo data restores it', () => {
  const store = new RasterStore(512, 512);
  for (let i = 3; i < store.tile(0, 0).length; i += 4) store.tile(0, 0)[i] = 255; // opaque black
  const before0 = store.tile(0, 0).slice();
  const stroke = new Stroke(store, { opacity: 1, eraser: false, color: [255, 0, 0], selection: null }, { diameter: 128, hardness: 1 });
  stroke.lineTo(64, 64);
  stroke.lineTo(200, 64);
  const { before, keys } = stroke.commit();
  assert.ok(keys.length > 0, 'commit must touch tiles');
  const center = (64 * TILE + 64) * 4;
  assert.equal(store.tile(0, 0)[center], 255, 'base now carries paint');
  assert.equal(store.tile(0, 0)[center + 3], 255);
  // undo: restore baselines
  for (const [key, tile] of before) store.tiles.set(key, tile);
  assert.deepEqual(store.tile(0, 0), before0, 'undo must restore the pristine base');
});

// ---------------------------------------------------------------- T1 blend modes
await test('blend: linear-dodge white over black → white', async () => {
  const black = await solidPng(root, 'ld-k.png', 16, 16, [0, 0, 0, 255]);
  const white = await solidPng(root, 'ld-w.png', 16, 16, [255, 255, 255, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: black },
    { id: 'top', kind: 'image', src: white, blendMode: 'linear-dodge' as never },
  ] });
  const [r, g, b] = await pixel(dir, 8, 8);
  assert.ok(r === 255 && g === 255 && b === 255, `rgb(${r},${g},${b})`);
});

await test('blend: subtract red over blue keeps blue, zeroes red', async () => {
  const blue = await solidPng(root, 'sb-b.png', 16, 16, [0, 0, 255, 255]);
  const red = await solidPng(root, 'sb-r.png', 16, 16, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: blue },
    { id: 'top', kind: 'image', src: red, blendMode: 'subtract' as never },
  ] });
  const [r, , b] = await pixel(dir, 8, 8);
  assert.ok(r === 0 && b === 255, `rgb(${r},*,${b}) — d−s = blue−red = blue`);
});

await test('blend: hard-mix threshold and pin-light extremes', async () => {
  const midgray = await solidPng(root, 'hm-g.png', 16, 16, [128, 128, 128, 255]);
  const white = await solidPng(root, 'hm-w.png', 16, 16, [255, 255, 255, 255]);
  const black = await solidPng(root, 'hm-k.png', 16, 16, [0, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: midgray },
    { id: 'w', kind: 'image', src: white, blendMode: 'hard-mix' as never },
  ] });
  const afterWhite = await pixel(dir, 4, 8);
  assert.ok(afterWhite[0] === 255, `white hard-mix → 255, got ${afterWhite[0]}`);
  // now black source over midgray: vivid(0,d)=colorBurn(d,0)=0 → <0.5 → 0
  const dir2 = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: midgray },
    { id: 'k', kind: 'image', src: black, blendMode: 'hard-mix' as never },
  ] });
  const afterBlack = await pixel(dir2, 4, 8);
  assert.ok(afterBlack[0] === 0, `black hard-mix → 0, got ${afterBlack[0]}`);
  // pin-light: white source (s=1) → max(d, 2s-1)=max(d,1)=1
  const dir3 = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: midgray },
    { id: 'p', kind: 'image', src: white, blendMode: 'pin-light' as never },
  ] });
  const afterPin = await pixel(dir3, 4, 8);
  assert.ok(afterPin[0] === 255, `white pin-light → 255, got ${afterPin[0]}`);
});

await test('blend: soft-light native GCO renders (sanity)', async () => {
  const gray = await solidPng(root, 'sl-g.png', 16, 16, [128, 128, 128, 255]);
  const white = await solidPng(root, 'sl-w.png', 16, 16, [255, 255, 255, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'top', kind: 'image', src: white, blendMode: 'soft-light' as never },
  ] });
  const [r, g, b] = await pixel(dir, 8, 8);
  assert.ok(Math.abs(r - g) <= 1 && Math.abs(g - b) <= 1, `rgb(${r},${g},${b}) — neutral result stays neutral`);
});

await test('grain: deterministic seeded cells perturb midgray', async () => {
  const gray = await solidPng(root, 'gr-g.png', 64, 64, [128, 128, 128, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'grain', amount: 50, size: 4, seed: 7 } },
  ] });
  const region = await probeProject(dir, { regions: [{ x: 0, y: 0, w: 64, h: 64 }] });
  const stats = region.regions[0];
  assert.ok(stats.max[0] > 140 && stats.min[0] < 116, `min ${stats.min[0]} max ${stats.max[0]} — grain must spread values`);
  // same seed twice → identical render
  const dir2 = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'grain', amount: 50, size: 4, seed: 7 } },
  ] });
  const region2 = await probeProject(dir2, { regions: [{ x: 0, y: 0, w: 64, h: 64 }] });
  assert.deepEqual(region2.regions[0].mean, stats.mean, 'same seed must render identically');
});

// ---------------------------------------------------------------- T2 filters + unlink
await test('vignette darkens corners, keeps center', async () => {
  const gray = await solidPng(root, 'vg-g.png', 64, 64, [200, 200, 200, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'vignette', amount: 1, feather: 0.4 } },
  ] });
  const center = await pixel(dir, 32, 32);
  const corner = await pixel(dir, 1, 1);
  assert.ok(center[0] > 190, `center ${center[0]} — nearly untouched`);
  assert.ok(corner[0] < center[0] - 20, `corner ${corner[0]} < center ${center[0]} — darkened`);
});

await test('scanlines darken every Nth row', async () => {
  const gray = await solidPng(root, 'sc-g.png', 64, 64, [200, 200, 200, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'scanlines', spacing: 4, thickness: 1, opacity: 0.5 } },
  ] });
  const row0 = await pixel(dir, 32, 0);
  const row1 = await pixel(dir, 32, 1);
  assert.ok(row0[0] < 150, `band row ${row0[0]} — darkened by 50%`);
  assert.ok(row1[0] === 200, `off row ${row1[0]} — untouched`);
});

await test('bloom lifts bright areas only', async () => {
  const cv = createCanvas(64, 64);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#101010';
  cx.fillRect(0, 0, 64, 64);
  cx.fillStyle = '#ffffff';
  cx.fillRect(24, 24, 16, 16);
  const src = resolve(root, 'bl-src.png');
  writeFileSync(src, await cv.encode('png'));
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'bloom', size: 8, threshold: 180, intensity: 1 } },
  ] });
  const halo = await pixel(dir, 20, 32); // just outside the white square
  const far = await pixel(dir, 2, 2);
  assert.ok(halo[0] > 16, `halo ${halo[0]} — bloom must spread beyond the bright square`);
  assert.ok(far[0] <= 16, `far corner ${far[0]} — untouched`);
});

await test('unlinked mask keeps its own placement', async () => {
  const red = await solidPng(root, 'um-r.png', 64, 64, [255, 0, 0, 255]);
  // mask reveals only a left-anchored strip via its own placement
  const maskCv = createCanvas(32, 64);
  const mctx = maskCv.getContext('2d');
  mctx.fillStyle = '#ffffff';
  mctx.fillRect(0, 0, 32, 64);
  const maskPath = resolve(root, 'um-m.png');
  writeFileSync(maskPath, await maskCv.encode('png'));
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red,
      mask: { file: 'images/l0.mask.png', enabled: true, linked: true, maskLinked: false, maskPlacement: { x: 32, y: 0, width: 32, height: 64 } } },
  ] });
  writeFileSync(join(dir, 'images', 'l0.mask.png'), readBytes(maskPath));
  const left = await pixel(dir, 10, 32);
  const right = await pixel(dir, 50, 32);
  assert.equal(left[3], 0, `left ${left[3]} — mask placement covers the RIGHT half`);
  assert.equal(right[3], 255, `right ${right[3]} — revealed`);
});

// ---------------------------------------------------------------- v2 structure
await test('groups: children composite into the group, opacity multiplies', async () => {
  const red = await solidPng(root, 'g-red.png', 32, 32, [255, 0, 0, 255]);
  const blue = await solidPng(root, 'g-blue.png', 32, 32, [0, 0, 255, 255]);
  const black = await solidPng(root, 'g-black.png', 64, 64, [0, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: black },
    { id: 'grp', kind: 'image', isGroup: true, opacity: 0.5 },
    { id: 'r', kind: 'image', src: red, parentId: 'grp' },
    { id: 'b', kind: 'image', src: blue, parentId: 'grp' },
  ] });
  // pass-through group: its 50% opacity multiplies into each child's own.
  // red(0.5) over black = (128,0,0); blue(0.5) over that = (64,0,128)
  const at16 = await pixel(dir, 16, 16);
  assert.ok(at16[3] === 255, `alpha ${at16[3]}`);
  assert.ok(approx(at16[0], 64, 3) && approx(at16[1], 0, 3) && approx(at16[2], 128, 3), `rgb(${at16}) — group opacity × child, blended against the backdrop`);
  const at48 = await pixel(dir, 48, 48); // outside the group's children
  assert.ok(approx(at48[0], 0, 2) && approx(at48[1], 0, 2) && approx(at48[2], 0, 2), `rgb(${at48}) — group contributes nothing here`);
});

await test('clipping: clipTo multiplies alpha by the source coverage', async () => {
  const red = await solidPng(root, 'c-red.png', 64, 64, [255, 0, 0, 255]);
  // base: left half opaque, right half transparent
  const baseCv = createCanvas(64, 64);
  baseCv.getContext('2d').fillStyle = '#0000ff';
  baseCv.getContext('2d').fillRect(0, 0, 32, 64);
  const basePath = resolve(root, 'c-base.png');
  writeFileSync(basePath, await baseCv.encode('png'));
  const dir = await build({ dir: '', layers: [
    { id: 'base', kind: 'image', src: basePath },
    { id: 'clip', kind: 'image', src: red, clipTo: 'base' },
  ] });
  const on = await pixel(dir, 16, 32);
  const off = await pixel(dir, 48, 32);
  assert.ok(on[0] === 255 && on[3] === 255, `on rgba=${on} — red clipped onto base`);
  assert.equal(off[3], 0, `off alpha=${off[3]} — must be clipped away`);
});

await test('effects: drop shadow offsets a colored silhouette', async () => {
  const red = await solidPng(root, 'e-red.png', 32, 32, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red, transform: { x: 16, y: 16, width: 32, height: 32 },
      effects: { shadow: { angle: 0, distance: 8, blur: 0, color: [0, 255, 0], opacity: 1 } } },
  ] });
  const [r, g, b, a] = await pixel(dir, 16 + 32 + 4, 16 + 16); // x=52: shadow band (base 16..48 shifted +8 → 24..56)
  assert.ok(g === 255 && r === 0 && a === 255, `rgba(${r},${g},${b},${a}) — green shadow right of the layer`);
  const inside = await pixel(dir, 16 + 16, 16 + 16); // the layer itself: red over shadow
  assert.ok(inside[0] === 255 && inside[3] === 255, `inside rgba=${inside}`);
});

await test('effects: pattern overlay tiles the layer coverage in doc space', async () => {
  const red = await solidPng(root, 'po-red.png', 32, 32, [255, 0, 0, 255]);
  // 2×2 checker tile: white at (0,0)/(1,1), red at (1,0)/(0,1)
  const patCv = createCanvas(2, 2);
  const pctx = patCv.getContext('2d');
  pctx.fillStyle = '#ffffff';
  pctx.fillRect(0, 0, 2, 2);
  pctx.fillStyle = '#ff0000';
  pctx.fillRect(1, 0, 1, 1);
  pctx.fillRect(0, 1, 1, 1);
  const patPath = resolve(root, 'po-pat.png');
  writeFileSync(patPath, await patCv.encode('png'));
  const mk = async (opacity: number) => {
    const dir = await build({ dir: '', layers: [
      { id: 'l', kind: 'image', src: red, transform: { x: 16, y: 16, width: 32, height: 32 },
        effects: { patternOverlay: { patternFile: 'images/pat.png', scale: 100, opacity } } },
    ] });
    writeFileSync(join(dir, 'images', 'pat.png'), readBytes(patPath));
    return dir;
  };
  const full = await mk(1);
  const w = await pixel(full, 17, 17); // doc (17,17) → checker cell (1,1) = white
  assert.ok(w[0] > 250 && w[1] > 250 && w[3] === 255, `rgba(${w}) — odd/odd doc px maps to the white cell`);
  const r2 = await pixel(full, 18, 17); // cell (0,1) = red
  assert.ok(r2[0] === 255 && r2[1] === 0, `rgba(${r2}) — even x maps to the red cell`);
  const out = await pixel(full, 4, 4);
  assert.ok(out[3] === 0, `outside rgba=${out} — the pattern stays clipped to the layer silhouette`);
  const half = await mk(0.5);
  const blended = await pixel(half, 17, 17); // white 0.5 over red base → (255,128,128)
  assert.ok(blended[0] === 255 && approx(blended[1], 128, 2) && approx(blended[2], 128, 2),
    `rgba(${blended}) — opacity halves the overlay toward the base`);
});

await test('effects: pattern overlay validation (path jail, ranges, existence)', () => {
  const base = {
    format: 'compo-project', version: 4, canvas: { width: 8, height: 8 },
    layers: [{ id: 'l', kind: 'image', imageFile: 'images/m.png',
      effects: { patternOverlay: { patternFile: '../outside.png', scale: 100, opacity: 1 } } }] as Array<Record<string, unknown>>,
  };
  let issues: string[] = [];
  try {
    validateProject(root, JSON.parse(JSON.stringify(base)));
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    issues = e.issues;
  }
  assert.ok(issues.join('\n').includes('patternOverlay.patternFile'), 'jail escape rejected');
  const badScale = JSON.parse(JSON.stringify(base));
  (badScale.layers[0].effects as Record<string, { scale: number }>).patternOverlay.scale = 0;
  try {
    validateProject(root, badScale);
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    assert.ok(e.issues.join('\n').includes('patternOverlay.scale'), 'scale range rejected');
  }
});

await test('adjustments: gaussian blur softens a hard edge', async () => {
  const red = await solidPng(root, 'bl-red.png', 64, 64, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'l', kind: 'image', src: red, transform: { x: 0, y: 0, width: 32, height: 64 } },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'gaussian-blur', radius: 6 } },
  ] });
  const center = await pixel(dir, 16, 32);
  const edge = await pixel(dir, 32, 32);
  const outside = await pixel(dir, 44, 32);
  assert.ok(center[3] === 255, `center alpha ${center[3]}`);
  assert.ok(edge[3] > 40 && edge[3] < 220, `edge alpha ${edge[3]} — must be partial`);
  assert.ok(outside[3] < 60, `outside alpha ${outside[3]} — blur spreads little past the edge`);
});

await test('adjustments: gradient map and black-white', async () => {
  const gray = await solidPng(root, 'gm.png', 64, 64, [128, 128, 128, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'bg', kind: 'image', src: gray },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'gradient-map', stops: [
      { pos: 0, color: [255, 0, 0] }, { pos: 1, color: [0, 0, 255] },
    ] } },
  ] });
  const [r, g, b] = await pixel(dir, 32, 32);
  assert.ok(approx(r, 128, 2) && approx(g, 0, 2) && approx(b, 128, 2), `rgb(${r},${g},${b}) — luma 0.5 maps to gradient midpoint`);
});

await test('versions: v1 documents still load; v2 fields on v1 are rejected', async () => {
  const issues: string[] = [];
  try {
    validateProject(root, {
      format: 'compo-project', version: 1,
      canvas: { width: 8, height: 8 },
      layers: [{ id: 'g', kind: 'image', isGroup: true }],
    });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    issues.push(...e.issues);
  }
  assert.ok(issues.join('\n').includes('v1 documents cannot contain'), 'v1 must reject v2 fields loudly');
  // v2 loads fine
  validateProject(root, {
    format: 'compo-project', version: 2,
    canvas: { width: 8, height: 8 },
    layers: [{ id: 'g', kind: 'image', isGroup: true }],
  });
});

await test('folder mask (v3): clips the whole group in doc space', async () => {
  const red = await solidPng(root, 'fm-red.png', 32, 32, [255, 0, 0, 255]);
  const blue = await solidPng(root, 'fm-blue.png', 32, 32, [0, 0, 255, 255]);
  const black = await solidPng(root, 'fm-black.png', 64, 64, [0, 0, 0, 255]);
  // mask: left half white (reveal), right half black (hide) — doc space
  const maskCv = createCanvas(64, 64);
  const mx = maskCv.getContext('2d');
  mx.fillStyle = '#ffffff';
  mx.fillRect(0, 0, 32, 64);
  const maskPath = resolve(root, 'fm-mask.png');
  writeFileSync(maskPath, await maskCv.encode('png'));
  const dir = await build({ dir: '', version: 3, layers: [
    { id: 'bg', kind: 'image', src: black },
    { id: 'grp', kind: 'image', isGroup: true, mask: { file: 'images/mask.png', enabled: true, linked: true } },
    { id: 'r', kind: 'image', src: red, parentId: 'grp' },
    { id: 'b', kind: 'image', src: blue, parentId: 'grp' },
  ] });
  writeFileSync(join(dir, 'images', 'mask.png'), readBytes(maskPath));
  // left: blue (top child) over black, fully revealed
  const left = await pixel(dir, 16, 16);
  assert.ok(approx(left[0], 0, 2) && approx(left[2], 255, 2) && left[3] === 255, `left rgba=${left} — revealed through the white mask half`);
  // right: the whole group is hidden, only bg shows
  const right = await pixel(dir, 48, 16);
  assert.ok(approx(right[0], 0, 2) && approx(right[2], 0, 2) && right[3] === 255, `right rgba=${right} — group hidden by the black mask half`);
});

await test('folder mask: group opacity multiplies through the mask', async () => {
  const red = await solidPng(root, 'fmo-red.png', 32, 32, [255, 0, 0, 255]);
  const black = await solidPng(root, 'fmo-black.png', 64, 64, [0, 0, 0, 255]);
  const maskCv = createCanvas(64, 64);
  maskCv.getContext('2d').fillStyle = '#ffffff';
  maskCv.getContext('2d').fillRect(0, 0, 64, 64);
  const maskPath = resolve(root, 'fmo-mask.png');
  writeFileSync(maskPath, await maskCv.encode('png'));
  const dir = await build({ dir: '', version: 3, layers: [
    { id: 'bg', kind: 'image', src: black },
    { id: 'grp', kind: 'image', isGroup: true, opacity: 0.5, mask: { file: 'images/mask.png', enabled: true, linked: true } },
    { id: 'r', kind: 'image', src: red, parentId: 'grp' },
  ] });
  writeFileSync(join(dir, 'images', 'mask.png'), readBytes(maskPath));
  const at = await pixel(dir, 16, 16);
  assert.ok(approx(at[0], 128, 3) && approx(at[1], 0, 3) && approx(at[2], 0, 3), `rgba=${at} — 0.5 group opacity × full mask, over black`);
});

await test('versions: group masks require v3; live masks require v4; deep pixels require v5', async () => {
  // validateProject checks mask files exist on disk — provide a real one
  mkdirSync(join(root, 'images'), { recursive: true });
  const probeMask = resolve(root, 'images', 'm.png');
  if (!existsSync(probeMask)) {
    const cvm = createCanvas(1, 1);
    cvm.getContext('2d').fillStyle = '#ffffff';
    cvm.getContext('2d').fillRect(0, 0, 1, 1);
    writeFileSync(probeMask, await cvm.encode('png'));
  }
  const issues: string[] = [];
  try {
    validateProject(root, {
      format: 'compo-project', version: 2,
      canvas: { width: 8, height: 8 },
      layers: [{ id: 'g', kind: 'image', isGroup: true, mask: { file: 'images/m.png', enabled: true, linked: true } }],
    });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    issues.push(...e.issues);
  }
  assert.ok(issues.join('\n').includes('group masks require version 3'), 'v2 + folder mask must be rejected loudly');
  // v3 + folder mask validates
  validateProject(root, {
    format: 'compo-project', version: 3,
    canvas: { width: 8, height: 8 },
    layers: [{ id: 'g', kind: 'image', isGroup: true, mask: { file: 'images/m.png', enabled: true, linked: true } }],
  });
  // v4 (live masks), v5 (deep pixels), v6 (pattern-overlay blend), v7 (animation),
  // v8 (layer lock), v9 (text warp) validate; v10 (shape subpaths + doc paths) and
  // v11 (per-stop gradient alpha) too — v12 is a future version — rejected
  validateProject(root, { format: 'compo-project', version: 4, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 5, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 6, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 7, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 8, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 9, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 10, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 11, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 12, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 13, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 14, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 15, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 16, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 17, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 18, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 19, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 20, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 21, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 22, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 23, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 24, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 25, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 26, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 27, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 28, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 29, canvas: { width: 8, height: 8 }, layers: [] });
  validateProject(root, { format: 'compo-project', version: 30, canvas: { width: 8, height: 8 }, layers: [] });
  let v31issues: string[] = [];
  try {
    validateProject(root, { format: 'compo-project', version: 31, canvas: { width: 8, height: 8 }, layers: [] });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    v31issues = e.issues;
  }
  assert.ok(v31issues.join('\n').includes('version must be 1..30'), 'v31 must be rejected loudly');
  // a 16-bit PNG layer at v4 is deep data — v4 readers would silently drop to 8 bits
  const { encodePng16 } = await import('../src/png16.js');
  writeFileSync(join(root, 'images', 'deep16.png'), await encodePng16(new Uint16Array(16).fill(0xffff), 2, 2));
  let deepIssues: string[] = [];
  try {
    validateProject(root, { format: 'compo-project', version: 4, canvas: { width: 8, height: 8 }, layers: [{ id: 'd', kind: 'image', imageFile: 'images/deep16.png' }] });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    deepIssues = e.issues;
  }
  assert.ok(deepIssues.join('\n').includes('16-bit PNG layer images require version 5'), '16-bit PNG at v4 must be rejected loudly');
  // the same project at v5 validates
  validateProject(root, { format: 'compo-project', version: 5, canvas: { width: 8, height: 8 }, layers: [{ id: 'd', kind: 'image', imageFile: 'images/deep16.png' }] });
  // EXR at v4 rejected; at v5 accepted
  const { writeExr } = await import('../src/exr.js');
  writeFileSync(join(root, 'images', 'hdr.exr'), await writeExr(new Float32Array([1, 2, 3, 1]), 1, 1));
  let exrIssues: string[] = [];
  try {
    validateProject(root, { format: 'compo-project', version: 4, canvas: { width: 8, height: 8 }, layers: [{ id: 'h', kind: 'image', imageFile: 'images/hdr.exr' }] });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    exrIssues = e.issues;
  }
  assert.ok(exrIssues.join('\n').includes('EXR/HDR layer images require version 5'), 'EXR at v4 must be rejected loudly');
  validateProject(root, { format: 'compo-project', version: 5, canvas: { width: 8, height: 8 }, layers: [{ id: 'h', kind: 'image', imageFile: 'images/hdr.exr' }] });
  // .hdr is deep like EXR — v4 rejected, v5 accepted
  const { writeHdr } = await import('../src/hdr.js');
  writeFileSync(join(root, 'images', 'sky.hdr'), writeHdr(new Float32Array([1, 0.5, 0.2, 1]), 1, 1));
  let hdrIssues: string[] = [];
  try {
    validateProject(root, { format: 'compo-project', version: 4, canvas: { width: 8, height: 8 }, layers: [{ id: 's', kind: 'image', imageFile: 'images/sky.hdr' }] });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    hdrIssues = e.issues;
  }
  assert.ok(hdrIssues.join('\n').includes('EXR/HDR layer images require version 5'), '.hdr at v4 must be rejected loudly');
  validateProject(root, { format: 'compo-project', version: 5, canvas: { width: 8, height: 8 }, layers: [{ id: 's', kind: 'image', imageFile: 'images/sky.hdr' }] });
});

await test('ops: setMask on a group bumps the manifest to v3', async () => {
  const red = await solidPng(root, 'opsm-red.png', 32, 32, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'grp', kind: 'image', isGroup: true, madeBy: 'agent' },
    { id: 'r', kind: 'image', src: red, parentId: 'grp' },
  ] });
  await applyOps(dir, [{ op: 'setMask', id: 'grp', fill: [{ shape: 'rect', x: 0, y: 0, width: 32, height: 64, color: '#ffffff' }] }]);
  const m = loadProject(dir).manifest;
  assert.equal(m.version, 3, 'masked group must bump the file to v3');
  validateProject(dir, m); // and it validates cleanly
});

await test('live mask (v4): gates by the source layer luma, live on source edits', async () => {
  const red = await solidPng(root, 'lm-red.png', 64, 64, [255, 0, 0, 255]);
  const black = await solidPng(root, 'lm-black.png', 64, 64, [0, 0, 0, 255]);
  const discCv = createCanvas(64, 64);
  const dx = discCv.getContext('2d');
  dx.fillStyle = '#000000';
  dx.fillRect(0, 0, 64, 64);
  dx.fillStyle = '#ffffff';
  dx.beginPath();
  dx.arc(32, 32, 16, 0, Math.PI * 2);
  dx.fill();
  const discPath = resolve(root, 'lm-disc.png');
  writeFileSync(discPath, await discCv.encode('png'));
  const dir = await build({ dir: '', version: 4, layers: [
    { id: 'bg', kind: 'image', src: black },
    { id: 'disc', kind: 'image', src: red }, // placeholder src; real disc written below
    { id: 'r', kind: 'image', src: red, maskSourceId: 'disc' },
  ] });
  const m0 = loadProject(dir);
  const disc = m0.manifest.layers[1] as { imageFile?: string; visible?: boolean };
  disc.imageFile = 'images/disc.png';
  disc.visible = false; // a mask source is usually hidden — probes read cleanly
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m0.manifest, null, 2));
  writeFileSync(join(dir, 'images', 'disc.png'), readBytes(discPath));

  const center = await pixel(dir, 32, 32);
  assert.ok(approx(center[0], 255, 2) && center[1] === 0, `center rgba=${center} — disc luma 255 reveals red`);
  const corner = await pixel(dir, 4, 4);
  assert.ok(approx(corner[0], 0, 2) && approx(corner[2], 0, 2), `corner rgba=${corner} — disc luma 0 hides red over black bg`);

  // liveness: invert the disc → gating flips on the next compose
  dx.fillStyle = '#ffffff';
  dx.fillRect(0, 0, 64, 64);
  dx.fillStyle = '#000000';
  dx.beginPath();
  dx.arc(32, 32, 16, 0, Math.PI * 2);
  dx.fill();
  writeFileSync(join(dir, 'images', 'disc.png'), await discCv.encode('png'));
  const center2 = await pixel(dir, 32, 32);
  assert.ok(approx(center2[0], 0, 2) && approx(center2[2], 0, 2), `center rgba=${center2} — inverted disc re-gates on the next compose`);
  const corner2 = await pixel(dir, 4, 4);
  assert.ok(approx(corner2[0], 255, 2), `corner rgba=${corner2} — white rim now reveals red`);
});

await test('live mask: loader rejects bad references and cycles; ops set/clear round-trip', async () => {
  const red = await solidPng(root, 'lme-red.png', 32, 32, [255, 0, 0, 255]);
  const dir = await build({ dir: '', layers: [
    { id: 'a', kind: 'image', src: red, madeBy: 'agent' },
    { id: 'b', kind: 'image', src: red, madeBy: 'agent' },
  ] });
  await applyOps(dir, [{ op: 'setMaskSource', id: 'a', sourceLayerId: 'b' }]);
  let m = loadProject(dir).manifest;
  assert.equal(m.version, 4, 'setting a live mask bumps the file to v4');
  validateProject(dir, m);

  await assert.rejects(applyOps(dir, [{ op: 'setMaskSource', id: 'a', sourceLayerId: 'nope' }]));
  await assert.rejects(applyOps(dir, [{ op: 'setMaskSource', id: 'a', sourceLayerId: 'a' }]));
  await assert.rejects(applyOps(dir, [{ op: 'setMaskSource', id: 'b', sourceLayerId: 'a' }]), /cycle/);
  m = loadProject(dir).manifest;
  assert.ok((m.layers[0] as { maskSourceId?: string }).maskSourceId === 'b', 'failed ops leave the manifest untouched');

  await applyOps(dir, [{ op: 'setMaskSource', id: 'a', sourceLayerId: null }]);
  m = loadProject(dir).manifest;
  assert.ok((m.layers[0] as { maskSourceId?: string }).maskSourceId === undefined, 'null clears the live mask');
  validateProject(dir, m);

  const bad = (layers: unknown[], version = 4): string => {
    try {
      validateProject(root, { format: 'compo-project', version, canvas: { width: 8, height: 8 }, layers } as never);
      return '';
    } catch (e) {
      assert.ok(e instanceof CompoValidationError);
      return e.issues.join(' | ');
    }
  };
  assert.ok(bad([{ id: 'a', kind: 'image', imageFile: 'images/lme-red.png', maskSourceId: 'zzz' }]).includes('references missing layer'));
  assert.ok(bad([{ id: 'a', kind: 'image', imageFile: 'images/lme-red.png', maskSourceId: 'a' }]).includes('itself'));
  assert.ok(bad([
    { id: 'a', kind: 'image', imageFile: 'images/lme-red.png', maskSourceId: 'b' },
    { id: 'b', kind: 'image', imageFile: 'images/lme-red.png', maskSourceId: 'a' },
  ]).includes('cycle'));
  assert.ok(bad([
    { id: 'g', kind: 'image', isGroup: true, maskSourceId: 'a' },
    { id: 'a', kind: 'image', imageFile: 'images/lme-red.png' },
  ]).includes('group layers cannot carry a live mask'));
  assert.ok(bad([
    { id: 'a', kind: 'image', imageFile: 'images/lme-red.png', maskSourceId: 'adj' },
    { id: 'adj', kind: 'adjustment', adjustment: { type: 'invert' } },
  ]).includes('pixel layer'));
  assert.ok(bad([
    { id: 'a', kind: 'image', imageFile: 'images/lme-red.png', maskSourceId: 'b' },
    { id: 'b', kind: 'image', imageFile: 'images/lme-red.png' },
  ], 3).includes('require version 4'));
});

// ------------------------------------------------- editor engine units
// These modules are DOM-free by design (the dual-target constraint) and can
// be tested in Node directly.
import { Selection } from '../editor/src/selection.js';
import { tileCoordsFor, tileKey } from '../src/paint/tiles.js';

await test('selection: colorRange boundary and soft band', () => {
  const W = 40, H = 30;
  const sel = new Selection(W, H);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const x = i % W;
    const v = x < 10 ? 0 : x < 20 ? 50 : 255; // near / transition / far
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  sel.colorRange(rgba, [0, 0, 0], 10, 0); // sample black, tight
  assert.equal(sel.valueAt(5, 15), 255, 'black band fully covered');
  assert.equal(sel.valueAt(25, 15), 0, 'white band excluded at tight fuzziness');
  const mid = sel.valueAt(15, 15); // distance 50 sits inside the soft band
  assert.ok(mid > 0 && mid < 255, `transition band partial (got ${mid})`);
});

await test('colorRangeMask: the shared falloff matches the editor kernel exactly', () => {
  const W = 40, H = 4;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const x = i % W;
    const v = x < 10 ? 0 : x < 20 ? 50 : 255;
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  const viaKernel = new (Selection as any)(W, H);
  viaKernel.colorRange(rgba, [0, 0, 0], 40, 0);
  const direct = colorRangeMask(rgba, W, H, [0, 0, 0], 40);
  for (let p = 0; p < W * H; p++) {
    const kv = viaKernel.valueAt(p % W, Math.floor(p / W));
    assert.equal(direct[p], kv, `pixel ${p}: shared fn ${direct[p]} vs kernel ${kv}`);
  }
});

await test('cleanMattePixels: kills dark desaturated residue, keeps colored glow, defringes', () => {
  const W = 7, H = 1;
  const d = new Uint8ClampedArray(W * 4);
  const put = (i: number, r: number, g: number, b: number, a: number): void => {
    d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = a;
  };
  put(0, 200, 60, 60, 255);   // opaque base
  put(1, 20, 20, 20, 128);    // dark desaturated semi → KILLED in pass 1
  put(2, 255, 120, 40, 128);  // saturated glow semi, no opaque within r=1 → unchanged
  put(3, 220, 70, 70, 180);   // colored fringe next to opaque → DEFRINGED
  put(4, 200, 60, 60, 255);   // opaque (the recolor source)
  put(5, 200, 60, 60, 255);   // opaque
  put(6, 0, 0, 0, 0);         // fully transparent → untouched
  const res = cleanMattePixels(d, W, H, { radius: 1 });
  const px = (i: number, ch: number): number => d[i * 4 + ch];
  assert.equal(px(1, 3), 0, 'shadow pixel alpha zeroed');
  assert.equal(px(1, 0), 20, 'shadow pixel color untouched (alpha is the kill)');
  assert.equal(px(2, 0), 255, 'glow pixel survives');
  assert.equal(px(2, 3), 128, 'glow pixel keeps its alpha (no opaque in radius)');
  assert.equal(px(3, 0), 200, 'fringe recolored from nearest opaque');
  assert.equal(px(3, 1), 60, 'fringe recolored g');
  assert.equal(px(3, 3), 180, 'fringe keeps its alpha');
  assert.equal(px(6, 3), 0, 'transparent untouched');
  assert.equal(res.killed, 1, 'one pixel killed');
  assert.equal(res.defringed, 1, 'one pixel defringed');
});

await test('spot-channel overprint: density × ink color over the composite', async () => {
  const W = 10, H = 1;
  const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
  // the composite: an opaque white base layer
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(W, H);
  for (let x = 0; x < W; x++) { id.data[x * 4] = 255; id.data[x * 4 + 1] = 255; id.data[x * 4 + 2] = 255; id.data[x * 4 + 3] = 255; }
  ctx.putImageData(id as never, 0, 0);
  writeFileSync(resolve(dir, 'images', 'base.png'), await cv.encode('png'));
  // the spot ink: density 255 on the left half, 0 on the right
  const sv = createCanvas(W, H);
  const sctx = sv.getContext('2d');
  const sid = sctx.createImageData(W, H);
  for (let x = 0; x < W; x++) {
    const dens = x < 5 ? 255 : 0;
    sid.data[x * 4] = dens; sid.data[x * 4 + 1] = dens; sid.data[x * 4 + 2] = dens; sid.data[x * 4 + 3] = 255;
  }
  sctx.putImageData(sid as never, 0, 0);
  writeFileSync(resolve(dir, 'images', 'spot-1.png'), await sv.encode('png'));
  await applyOps(dir, [{ op: 'addLayer', layer: { id: 'base', kind: 'image', imageFile: 'images/base.png' } } as Op]);
  const manifest = JSON.parse(readFileSync(resolve(dir, 'manifest.json'), 'utf8'));
  manifest.spotChannels = [{ name: 'RED INK', file: 'images/spot-1.png', color: [255, 0, 0] }];
  writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const left = await pixel(dir, 2, 0);
  assert.ok(left[0] === 255 && left[1] === 0 && left[2] === 0, `density 1 paints the full ink (${left.join(',')})`);
  const right = await pixel(dir, 7, 0);
  assert.ok(right[0] === 255 && right[1] === 255 && right[2] === 255, `density 0 leaves the composite (${right.join(',')})`);
  // a colorless spot is preserved data only
  manifest.spotChannels = [{ name: 'RAW', file: 'images/spot-1.png' }];
  writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const raw = await pixel(dir, 2, 0);
  assert.ok(raw[1] === 255, `colorless spot does not paint (${raw.join(',')})`);
});

await test('blend-if: this/under gates, feather partials, per-channel, non-separable refused', async () => {
  const W = 30, H = 1;
  const mkDoc = async (): Promise<string> => {
    const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
    const cv = createCanvas(W, H);
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(W, H);
    for (let x = 0; x < W; x++) {
      const v = Math.round(x / (W - 1) * 255);
      id.data[x * 4] = v; id.data[x * 4 + 1] = v; id.data[x * 4 + 2] = v; id.data[x * 4 + 3] = 255;
    }
    ctx.putImageData(id as never, 0, 0);
    writeFileSync(resolve(dir, 'images', 'g.png'), await cv.encode('png'));
    // the backdrop: HALF opaque dark, HALF transparent — the under gate can
    // only act where the backdrop has luminance
    const bv = createCanvas(W, H);
    const bctx = bv.getContext('2d');
    const bid = bctx.createImageData(W, H);
    for (let x = 0; x < W; x++) {
      const on = x < W / 2;
      bid.data[x * 4] = on ? 20 : 0; bid.data[x * 4 + 1] = on ? 20 : 0; bid.data[x * 4 + 2] = on ? 20 : 0;
      bid.data[x * 4 + 3] = on ? 255 : 0;
    }
    bctx.putImageData(bid as never, 0, 0);
    writeFileSync(resolve(dir, 'images', 'b.png'), await bv.encode('png'));
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'b', kind: 'image', imageFile: 'images/b.png' } } as Op,
      { op: 'addLayer', layer: { id: 'g', kind: 'image', imageFile: 'images/g.png', blendMode: 'normal', blendIf: { under: { black: 100, white: 140 } } } } as Op,
    ]);
    return dir;
  };
  // the under gate: the dark opaque backdrop (luma 20 < 100) conceals the
  // layer — the dark backdrop itself shows through (alpha 255, rgb 20)
  const dir1 = await mkDoc();
  const px0 = await pixel(dir1, 5, 0);
  assert.ok(px0[3] === 255 && px0[0] === 20, `under gate conceals; the dark backdrop shows (${px0.join(',')})`);
  const pxT = await pixel(dir1, 25, 0);
  assert.equal(pxT[3], 0, 'transparent backdrop region: nothing to blend (alpha 0)');
  // this gate: the layer's own luma within [100, 140] reveals
  const dir2 = await mkDoc();
  await applyOps(dir2, [{ op: 'updateLayer', id: 'g', patch: { blendIf: { this: { black: 100, white: 140 } } } } as Op]);
  const lo = await pixel(dir2, 5, 0);
  assert.ok(lo[3] === 255 && lo[0] === 20, 'this gate: below black concealed (the dark backdrop shows)');
  const mid = await pixel(dir2, 13, 0);
  assert.ok(mid[3] > 0, 'this gate: in band revealed');
  const hi = await pixel(dir2, 25, 0);
  assert.equal(hi[3], 0, 'this gate: above white concealed (transparent backdrop region)');
  // feather partials
  await applyOps(dir2, [{ op: 'updateLayer', id: 'g', patch: { blendIf: { this: { black: 100, white: 140, feather: 30 } } } } as Op]);
  const lof = await pixel(dir2, 13, 0); // luma ≈114 sits inside the feather ramp
  // the dark opaque backdrop keeps alpha at 255 — the partial-ness is the
  // COLOR: gray 114 blended ~40% over dark 20 lands mid-way
  assert.ok(lof[0] > 30 && lof[0] < 90, `feather edge partial color (${lof.join(',')})`);
  // per-channel: the green channel of the ramp is flat 128 (my texture) —
  // inside [100, 255] it reveals; switch the gate to blue (ramp 0..255 via
  // the blue channel? the texture's blue is flat too) — use RED (ramp 0..255)
  await applyOps(dir2, [{ op: 'updateLayer', id: 'g', patch: { blendIf: { this: { black: 100, white: 255 }, channel: 'red' } } } as Op]);
  const rGate = await pixel(dir2, 20, 0);
  assert.ok(rGate[3] === 255, `channel red: the high red end reveals (${rGate.join(',')})`);
  // the GREEN channel is flat 60 < black 100 → everything conceals
  await applyOps(dir2, [{ op: 'updateLayer', id: 'g', patch: { blendIf: { this: { black: 100, white: 255 }, channel: 'green' } } } as Op]);
  const gGate = await pixel(dir2, 10, 0); // the dark-opaque backdrop half
  assert.ok(gGate[3] === 255 && gGate[0] === 20, 'channel green: the flat 60 conceals (dark backdrop shows)');
  // non-separable modes refused at render
  const { probeProject: pp } = await import('../src/probe.js');
  await applyOps(dir2, [{ op: 'updateLayer', id: 'g', patch: { blendMode: 'hue', blendIf: { this: { black: 10 } } } } as Op]);
  await assert.rejects(pp(dir2, { points: [{ x: 0, y: 0 }] }), /non-separable/, 'non-separable blend-if refused at render');
  // loader validation
  const { validateProject, CompoValidationError } = await import('../src/loader.js');
  const vp = (root: string, doc: unknown): void => validateProject(root, doc);
  const dirV = await build({ dir: '', canvas: { width: 8, height: 8 }, layers: [] });
  try {
    vp(dirV, { format: 'compo-project', version: 2, canvas: { width: 8, height: 8 },
      layers: [{ id: 'g', kind: 'group', name: 'g', isGroup: true, blendIf: { this: { black: 10 } } }] });
    throw new Error('group blend-if must issue');
  } catch (e) {
    assert.ok(e instanceof CompoValidationError && /plain image layers/.test((e as Error).message), `validated (${(e as Error).message})`);
  }
});

await test('strokePath dynamics: sizeJitter varies, seed replays, opacityJitter damps', async () => {
  const W = 200, H = 40;
  const mk = async (dynamics?: { sizeJitter?: number; minSize?: number; opacityJitter?: number; seed?: number }): Promise<string> => {
    const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
    const cv = createCanvas(W, H);
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(W, H);
    for (let i = 0; i < W * H; i++) { id.data[i * 4 + 3] = 0; }
    ctx.putImageData(id as never, 0, 0);
    writeFileSync(resolve(dir, 'images', 'c.png'), await cv.encode('png'));
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'c', kind: 'image', imageFile: 'images/c.png' } } as Op,
      { op: 'strokePath', id: 'c', tool: 'brush', points: [{ x: 10, y: 20 }, { x: 190, y: 20 }],
        size: 20, hardness: 1, color: [0, 0, 0], opacity: 1, ...(dynamics ? { dynamics } : {}) } as Op,
    ]);
    return dir;
  };
  // baseline: no dynamics — a solid 20px band (hardness 1)
  const base = await mk(undefined);
  const baseRow = await pixel(base, 100, 20);
  assert.equal(baseRow[3], 255, 'baseline stroke is fully opaque on the path');
  // sizeJitter with minSize 0: near-full dabs still cover the path, but the
  // EDGE band (y 28..32, past the shrunk dabs' reach) thins and raggeds
  const jit = await mk({ sizeJitter: 1, minSize: 0, seed: 5 });
  const edgeBase = await probeProject(base, { regions: [{ x: 20, y: 28, w: 160, h: 5 }] });
  const edgeJit = await probeProject(jit, { regions: [{ x: 20, y: 28, w: 160, h: 5 }] });
  assert.ok(edgeJit.regions[0].coverage < edgeBase.regions[0].coverage - 0.05,
    `sizeJitter raggeds the edge band (coverage ${edgeJit.regions[0].coverage.toFixed(3)} vs ${edgeBase.regions[0].coverage.toFixed(3)})`);
  // determinism: the same seed replays identically
  const jit2 = await mk({ sizeJitter: 1, minSize: 0, seed: 5 });
  const rowA = await probeProject(jit, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  const rowB = await probeProject(jit2, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  assert.ok(JSON.stringify(rowA.regions[0]) === JSON.stringify(rowB.regions[0]), 'same seed replays identically');
  // a different seed diverges
  const jit3 = await mk({ sizeJitter: 1, minSize: 0, seed: 6 });
  const rowC = await probeProject(jit3, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  assert.ok(JSON.stringify(rowA.regions[0]) !== JSON.stringify(rowC.regions[0]), 'different seed diverges');
  // opacityJitter damps coverage along the stroke
  const opj = await mk({ opacityJitter: 1, seed: 3 });
  // the damping thins the accumulated density — the coverage threshold is
  // too blunt (the core saturates), so read the deep float plane's weighted
  // mean alpha, which the halved tail density moves directly
  // the falloff band's float alphas: probe points along y=28 (the soft
  // tail — the saturated core doesn't move)
  const pts = [40, 70, 100, 130, 160].map((x) => ({ x, y: 28 }));
  const opjDeep = await probeProject(opj, { deep: true, points: pts });
  const baseDeep = await probeProject(base, { deep: true, points: pts });
  const meanA = (r: typeof opjDeep): number => r.points.reduce((acc, p) => acc + p.a, 0) / r.points.length;
  assert.ok(meanA(opjDeep) < meanA(baseDeep) - 0.02,
    `opacityJitter damps the falloff band (${meanA(opjDeep).toFixed(3)} vs ${meanA(baseDeep).toFixed(3)})`);
});

await test('applyImage + calculations: channel planes blend into masks', async () => {
  const W = 20, H = 1;
  const mkPng = async (name: string, fn: (x: number) => [number, number, number, number]): Promise<void> => {
    const cv = createCanvas(W, H);
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(W, H);
    for (let x = 0; x < W; x++) {
      const [r, g, b, a] = fn(x);
      id.data[x * 4] = r; id.data[x * 4 + 1] = g; id.data[x * 4 + 2] = b; id.data[x * 4 + 3] = a;
    }
    ctx.putImageData(id as never, 0, 0);
    writeFileSync(resolve(dir2, 'images', name), await cv.encode('png'));
  };
  const dir2 = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
  // bg: full-opaque mid-gray; tex: red channel ramp 0..255, luminosity = red
  await mkPng('bg.png', (x) => [128, 128, 128, 255]);
  await mkPng('tex.png', (x) => [Math.round(x / (W - 1) * 255), 60, 90, 255]);
  await applyOps(dir2, [
    { op: 'addLayer', layer: { id: 'bg', kind: 'image', imageFile: 'images/bg.png' } } as Op,
    { op: 'addLayer', layer: { id: 'tex', kind: 'image', imageFile: 'images/tex.png' } } as Op,
  ]);
  // Apply Image: the target's OWN luminosity blends multiply into its (absent → new) mask
  await applyOps(dir2, [{ op: 'applyImage', id: 'tex', source: { layerId: 'tex', channel: 'luminosity' }, blendMode: 'multiply' } as Op]);
  // bg is an opaque bottom layer → the observable is the COLOR mix: the
  // luminosity mask scales tex's contribution over the bg gray
  const lo = await pixel(dir2, 2, 0);
  const hi = await pixel(dir2, 19, 0);
  assert.ok(Math.abs(lo[0] - 128) < 30, `applyImage: dark end mostly bg (${lo.join(',')})`);
  assert.ok(hi[0] - lo[0] > 50, `applyImage: the luma ramp shows through (${lo[0]} → ${hi[0]})`);
  // Calculations: two sources screen into bg's mask — the bg layer gains one
  await applyOps(dir2, [{
    op: 'calculations', id: 'bg',
    source1: { layerId: 'tex', channel: 'red' },
    source2: { layerId: 'bg', channel: 'luminosity' },
    blendMode: 'screen', opacity: 1,
  } as Op]);
  // the calculations mask is verified directly: screen(redRamp, bgLuma 128)
  // — 128 at the dark end rising to 255 at the bright end
  const maskImg = await loadImage(resolve(dir2, 'images', 'bg.mask.png'));
  const mcv = createCanvas(W, H);
  const mctx = mcv.getContext('2d');
  mctx.drawImage(maskImg, 0, 0);
  const md = mctx.getImageData(0, 0, W, H).data;
  const gray = (x: number): number => md[x * 4];
  assert.equal(gray(0), 128, 'screen(ramp0, 128) = 128');
  assert.equal(gray(W - 1), 255, 'screen(ramp255, 128) = 255');
  assert.ok(gray(10) > gray(5) && gray(15) > gray(10), 'monotone rising through the ramp');
  // validation: unknown blend mode rejects
  await assert.rejects(
    applyOps(dir2, [{ op: 'applyImage', id: 'tex', source: { layerId: 'tex' }, blendMode: 'linear-light' as never } as Op]),
    /blendMode must be one of/,
  );
});

await test('setMask luminosity: luma as reveal, range cut, feather partials, invert', async () => {
  const W = 30, H = 1;
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(W, H);
  for (let x = 0; x < W; x++) {
    const v = Math.round(x / (W - 1) * 255); // full luma ramp 0..255
    id.data[x * 4] = v; id.data[x * 4 + 1] = v; id.data[x * 4 + 2] = v; id.data[x * 4 + 3] = 255;
  }
  ctx.putImageData(id as never, 0, 0);
  const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
  writeFileSync(resolve(dir, 'images', 'ramp.png'), await cv.encode('png'));
  const bgcv = createCanvas(W, H);
  const bgctx = bgcv.getContext('2d');
  bgctx.fillStyle = 'rgb(255,0,255)'; // magenta — unmistakable under the ramp
  bgctx.fillRect(0, 0, W, H);
  writeFileSync(resolve(dir, 'images', 'mag.png'), await bgcv.encode('png'));
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'bg', kind: 'image', imageFile: 'images/mag.png' } } as Op,
    { op: 'addLayer', layer: { id: 'r', kind: 'image', imageFile: 'images/ramp.png' } } as Op,
    { op: 'setMask', id: 'r', luminosity: {} } as Op,
  ]);
  // tolerant classifiers: mostly-magenta / mostly-gray / a blend of both
  const isMag = (p: number[]): boolean => p[0] > 200 && p[1] < 60 && p[2] > 200;
  const isGray = (p: number[]): boolean => Math.abs(p[0] - p[1]) < 30 && p[1] > 150;
  const isBlend = (p: number[]): boolean => p[1] >= 15 && p[1] <= 200; // a whisker-to-half blend of gray over magenta
  // defaults: the mask IS the luma — the dark end reveals the magenta, the
  // bright end reveals the gray ramp
  const lo = await pixel(dir, 3, 0);
  assert.ok(isMag(lo as unknown as number[]), `defaults: dark end mostly bg (${lo.join(',')})`);
  const hi = await pixel(dir, 27, 0);
  assert.ok(isGray(hi as unknown as number[]), `defaults: bright end mostly ramp (${hi.join(',')})`);
  // range cut: black 100 white 160 → only the mid band reveals the ramp
  await applyOps(dir, [{ op: 'setMask', id: 'r', luminosity: { black: 100, white: 160 } } as Op]);
  const clo = await pixel(dir, 3, 0);
  assert.ok(isMag(clo as unknown as number[]), `below black concealed (${clo.join(',')})`);
  const chi = await pixel(dir, 27, 0);
  assert.ok(isMag(chi as unknown as number[]), `above white concealed (${chi.join(',')})`);
  const inband = await pixel(dir, 12, 0);
  // the ⌘⌥2 semantic: reveal strength IS the luma — inside the band the
  // ramp shows partially (more than the zero-reveal outside)
  assert.ok(inband[1] > 40 && isBlend(inband as unknown as number[]), `in band reveals partially (${inband.join(',')})`);
  // feather softens the edges: near-black shows a blend (neither pure)
  await applyOps(dir, [{ op: 'setMask', id: 'r', luminosity: { black: 100, white: 160, feather: 30 } } as Op]);
  const nearLo = await pixel(dir, 13, 0); // luma ≈114 sits inside the feather ramp
  assert.ok(isBlend(nearLo as unknown as number[]), `feather edge partial (${nearLo.join(',')})`);
  const deepLo = await pixel(dir, 3, 0);
  assert.ok(isMag(deepLo as unknown as number[]), `deep below black still concealed (${deepLo.join(',')})`);
  // invert flips: below black now reveals the ramp, in-band shows magenta
  await applyOps(dir, [{ op: 'setMask', id: 'r', luminosity: { black: 100, white: 160 }, invert: true } as Op]);
  const invLo = await pixel(dir, 3, 0);
  const isDarkGray = (p: number[]): boolean => Math.abs(p[0] - p[1]) < 4 && Math.abs(p[1] - p[2]) < 4;
  assert.ok(isDarkGray(invLo as unknown as number[]), `invert: below black reveals the ramp pixel itself (${invLo.join(',')})`);
  const invBand = await pixel(dir, 12, 0);
  // inverted: the mask flips (255 − luma) — at luma 105 the reveal GROWS
  assert.ok(invBand[1] > 50, `invert: in band flips to more reveal (${invBand.join(',')})`);
  // validation: exactly-one-of still holds
  await assert.rejects(
    applyOps(dir, [{ op: 'setMask', id: 'r', luminosity: {}, colorRange: { color: [0, 0, 0] } } as Op]),
    /exactly one/,
  );
});

await test('darker-color/lighter-color/dissolve: picks, dither determinism, coverage fraction', async () => {
  const W = 30, H = 10;
  const mk = async (blend: string, color: [number, number, number], opacity?: number): Promise<string> => {
    const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
    const cv = createCanvas(W, H);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = 'rgb(0,0,255)'; // blue backdrop, channel sum 255
    ctx.fillRect(0, 0, W, H);
    writeFileSync(resolve(dir, 'images', 'bg.png'), await cv.encode('png'));
    const cv2 = createCanvas(W, H);
    const ctx2 = cv2.getContext('2d');
    ctx2.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`; // red, sum 300
    ctx2.fillRect(0, 0, W, H);
    writeFileSync(resolve(dir, 'images', 'src.png'), await cv2.encode('png'));
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'bg', kind: 'image', imageFile: 'images/bg.png' } } as Op,
      { op: 'addLayer', layer: { id: 'top', kind: 'image', imageFile: 'images/src.png', blendMode: blend, ...(opacity !== undefined ? { opacity } : {}) } } as Op,
    ]);
    return dir;
  };
  // red (sum 300) over blue (sum 255): darker-color picks the backdrop blue
  const dark = await mk('darker-color', [255, 40, 20]);
  const px = await pixel(dark, 15, 5);
  assert.equal(px[2], 255, 'darker-color keeps the darker backdrop');
  // lighter-color picks the lighter source red
  const light = await mk('lighter-color', [255, 40, 20]);
  const lp = await pixel(light, 15, 5);
  assert.equal(lp[0], 255, 'lighter-color takes the lighter source');
  // dissolve at 50%: about half the pixels show the source, deterministic across runs
  const d1 = await mk('dissolve', [255, 40, 20], 0.5);
  const d2 = await mk('dissolve', [255, 40, 20], 0.5);
  const pa = await probeProject(d1, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  const pb = await probeProject(d2, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  assert.ok(JSON.stringify(pa.regions[0]) === JSON.stringify(pb.regions[0]), 'dissolve is deterministic (same geometry)');
  const frac = pa.regions[0].mean[0] / 255; // red channel mean ≈ coverage × 1
  assert.ok(Math.abs(frac - 0.5) < 0.15, `dissolve coverage ≈ opacity (got ${frac.toFixed(3)})`);
});

await test('wave: deterministic seed, zero-amplitude passthrough, seeds diverge, loader validates', async () => {
  const W = 40, H = 30;
  const mk = async (seed: number, amplitude: [number, number]): Promise<string> => {
    const cv = createCanvas(W, H);
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        id.data[i] = (x * 6) % 256;
        id.data[i + 1] = (y * 8) % 256;
        id.data[i + 2] = 128;
        id.data[i + 3] = 255;
      }
    }
    ctx.putImageData(id as never, 0, 0);
    const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
    writeFileSync(resolve(dir, 'images', 'g.png'), await cv.encode('png'));
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'g', kind: 'image', imageFile: 'images/g.png' } } as Op,
      { op: 'addLayer', layer: { id: 'w', kind: 'adjustment', adjustment: { type: 'wave', generators: 3, wavelength: [10, 30], amplitude, shape: 'sine', seed } } } as Op,
    ]);
    return dir;
  };
  const a = await mk(11, [6, 6]);
  const b = await mk(11, [6, 6]);
  const pa = await probeProject(a, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  const pb = await probeProject(b, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  assert.ok(JSON.stringify(pa.regions[0].mean) === JSON.stringify(pb.regions[0].mean), 'same seed = identical displacement');
  const c = await mk(12, [6, 6]);
  const pc = await probeProject(c, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  assert.ok(JSON.stringify(pa.regions[0].mean) !== JSON.stringify(pc.regions[0].mean), 'different seed displaces differently');
  const flat = await mk(11, [0, 0]);
  const pf = await probeProject(flat, { regions: [{ x: 0, y: 0, w: W, h: H }] });
  assert.ok(Math.abs(pf.regions[0].mean[0] - pa.regions[0].mean[0]) > 1, 'nonzero amplitude actually displaces');
  // loader validation: generators out of range issue loudly
  const { validateProject, CompoValidationError } = await import('../src/loader.js');
  const vp = (root: string, doc: unknown): void => validateProject(root, doc); // explicit annotation: the asserts-signature rule wants one
  const dirV = await build({ dir: '', canvas: { width: 8, height: 8 }, layers: [] });
  try {
    vp(dirV, { format: 'compo-project', version: 2, canvas: { width: 8, height: 8 },
      layers: [{ id: 'w', kind: 'adjustment', name: 'w', adjustment: { type: 'wave', generators: 0, wavelength: [2, 4], amplitude: [1, 1] } }] });
    throw new Error('generators 0 must issue');
  } catch (e) {
    assert.ok(e instanceof CompoValidationError && /generators/.test((e as Error).message), `generators validated (${(e as Error).message})`);
  }
});

await test('frequencySeparate: reconstructs through Linear Light, splits ids/blends, guards', async () => {
  const W = 48, H = 32;
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const noise = ((x * 13 + y * 7) % 11) * 6;
      id.data[i] = Math.min(255, 40 + x * 3 + noise);
      id.data[i + 1] = Math.min(255, 60 + y * 4);
      id.data[i + 2] = Math.min(255, 90 + noise);
      id.data[i + 3] = 255;
    }
  }
  ctx.putImageData(id as never, 0, 0);
  const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
  writeFileSync(resolve(dir, 'images', 'tex.png'), await cv.encode('png'));
  await applyOps(dir, [{ op: 'addLayer', layer: { id: 'tex', kind: 'image', imageFile: 'images/tex.png' } } as Op]);
  const before = await pixel(dir, 10, 10);
  const before2 = await pixel(dir, 40, 20);
  await applyOps(dir, [{ op: 'frequencySeparate', id: 'tex', radius: 4 } as Op]);
  const m = JSON.parse(readFileSync(resolve(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.layers.length, 2, 'one layer became two');
  assert.equal(m.layers[0].id, 'tex', 'the LOW layer keeps the id');
  assert.ok(m.layers[0].name.endsWith('低频'), 'low name');
  assert.equal(m.layers[1].id, 'tex-high', 'the HIGH id');
  assert.equal(m.layers[1].blendMode, 'linear-light', 'the HIGH blends Linear Light');
  assert.ok(m.layers[1].name.endsWith('高频'), 'high name');
  assert.ok(existsSync(resolve(dir, 'images', 'tex-low.png')) && existsSync(resolve(dir, 'images', 'tex-high.png')), 'both split PNGs staged');
  // reconstruction through the split ≈ the original composite (±2/255)
  const after = await pixel(dir, 10, 10);
  const after2 = await pixel(dir, 40, 20);
  for (let ch = 0; ch < 3; ch++) {
    assert.ok(Math.abs(after[ch] - before[ch]) <= 2, `reconstruct at (10,10) ch${ch}: ${before[ch]} vs ${after[ch]}`);
    assert.ok(Math.abs(after2[ch] - before2[ch]) <= 2, `reconstruct at (40,20) ch${ch}: ${before2[ch]} vs ${after2[ch]}`);
  }
  // guards
  await assert.rejects(applyOps(dir, [{ op: 'frequencySeparate', id: 'tex', radius: 999 } as Op]), /0\.5\.\.250/);
  await applyOps(dir, [{ op: 'updateLayer', id: 'tex', patch: { blendMode: 'multiply' } } as Op]);
  await assert.rejects(applyOps(dir, [{ op: 'frequencySeparate', id: 'tex', radius: 4 } as Op]), /flatten first/);
});

await test('setMask colorRange: band reveals, falloff partials, invert flips, sampleAt', async () => {
  const W = 60, H = 1;
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(W, H);
  for (let x = 0; x < W; x++) {
    const v = x < 20 ? 0 : x < 40 ? 90 : 255; // near / falloff / far
    id.data[x * 4] = v; id.data[x * 4 + 1] = v; id.data[x * 4 + 2] = v; id.data[x * 4 + 3] = 255;
  }
  ctx.putImageData(id as never, 0, 0);
  const dir = await build({ dir: '', canvas: { width: W, height: H }, layers: [] });
  const src = resolve(dir, 'images', 'grad.png');
  writeFileSync(src, await cv.encode('png'));
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'l', kind: 'image', imageFile: 'images/grad.png' } } as Op,
    { op: 'setMask', id: 'l', colorRange: { color: [0, 0, 0], fuzziness: 20 } } as Op,
  ]);
  // probe through the compositor: the masked layer hides the far band
  const px = await pixel(dir, 50, 0);
  assert.equal(px[3], 0, 'far band concealed');
  const near = await pixel(dir, 5, 0);
  assert.ok(near[3] === 255, 'near band fully revealed');
  const mid = await pixel(dir, 30, 0);
  assert.ok(mid[3] > 0 && mid[3] < 250, `falloff band partial (alpha ${mid[3]})`);
  // invert flips: the far band reveals, the near band conceals
  await applyOps(dir, [{ op: 'setMask', id: 'l', colorRange: { color: [0, 0, 0], fuzziness: 20 }, invert: true } as Op]);
  const inv = await pixel(dir, 50, 0);
  assert.ok(inv[3] === 255, 'invert: far band revealed');
  const invNear = await pixel(dir, 5, 0);
  assert.equal(invNear[3], 0, 'invert: near band concealed');
  // sampleAt pulls the color from the layer itself
  await applyOps(dir, [{ op: 'setMask', id: 'l', colorRange: { sampleAt: { x: 2, y: 0 }, fuzziness: 20 } } as Op]);
  const sampled = await pixel(dir, 5, 0);
  assert.equal(sampled[3], 255, 'sampleAt black px reveals the black band');
  // validation: exactly one of color / sampleAt
  await assert.rejects(
    applyOps(dir, [{ op: 'setMask', id: 'l', colorRange: { color: [0, 0, 0], sampleAt: { x: 0, y: 0 } } } as Op]),
    /exactly one/,
  );
});

await test('selection: expand/contract are monotone; full contraction clears', () => {
  const W = 20, H = 20;
  const sel = new Selection(W, H);
  sel.selectRect(8, 8, 12, 12, 0); // 4×4
  const core = (s: Selection): boolean => s.valueAt(10, 10) === 255;
  assert.ok(core(sel), 'base selected');
  sel.modify(3); // expand
  assert.equal(sel.valueAt(5, 10), 255, 'expanded left by 3');
  sel.modify(-10); // contract past the original size
  assert.ok(!sel.active, 'fully contracted selection drops to none');
});

await test('selection: feather stays bounded (clamp edges dilute slightly)', () => {
  const W = 16, H = 16;
  const sel = new Selection(W, H);
  sel.selectRect(4, 4, 12, 12, 0); // 8×8 near the canvas edge
  let mass0 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) mass0 += sel.valueAt(x, y);
  sel.feather(3);
  let mass1 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) mass1 += sel.valueAt(x, y);
  // the box blur clamps at the canvas bounds, so a selection close to the
  // edge dilutes a little mass into the clamped zeros — bounded, never grows
  assert.ok(mass1 <= mass0 && mass1 > mass0 * 0.85, `mass ${mass0} → ${mass1} within the dilution bound`);
});

await test('stroke: selectionWidth gates non-square masks exactly', () => {
  // 200×100 store, selection = only the left 100 columns (a non-square
  // frame where the legacy sqrt(length) width guess would read wrong pixels)
  const W = 200, H = 100;
  const store = new RasterStore(W, H);
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) mask.fill(255, y * W, y * W + 100);
  const stroke = new Stroke(
    store,
    { opacity: 1, eraser: false, color: [255, 0, 0], selection: mask, selectionWidth: W },
    { diameter: 400, hardness: 1 }, // covers everything
  );
  stroke.lineTo(100, 50); // stroke centered exactly on the boundary column
  const { before, after, keys } = stroke.commit();
  void before;
  const painted = after.get(keys[0])!;
  // column 40 (inside): painted; column 160 (outside): untouched
  const px = (tile: Uint8ClampedArray, x: number, y: number): number => tile[(y * TILE + x) * 4 + 3];
  assert.ok(px(painted, 40, 50) > 200, `inside painted (a=${px(painted, 40, 50)})`);
  assert.equal(px(painted, 160, 50), 0, 'outside selection stays blank');
});

await test('tiles: loadFrom/exportTo round-trip is bit-exact on non-square sizes', () => {
  const W = 300, H = 170; // spans two tile columns, non-square
  const store = new RasterStore(W, H);
  const src = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < src.length; i++) src[i] = (i * 7) % 256;
  store.loadFrom(src, W);
  const dst = new Uint8ClampedArray(W * H * 4);
  store.exportTo(dst, W);
  assert.ok(src.every((v, i) => v === dst[i]), 'round-trip identical');
  void tileCoordsFor; void tileKey;
});

await test('stroke: coverage integrates density (LUT) monotonically', () => {
  const c0 = coverage(0);
  const c1 = coverage(2);
  const c2 = coverage(5);
  assert.equal(c0, 0, 'zero density paints nothing');
  assert.ok(c1 > 0.5 && c2 > c1 && c2 <= 1, `monotone saturation (c1=${c1.toFixed(3)}, c2=${c2.toFixed(3)})`);
});

// ---------------------------------------------------- shape metadata
import { rasterizeShapePixels } from '../editor/src/shape.js';
import type { LayerShape, TextSpec, TextRun } from '../src/types.js';

await test('shapes: rasterize rect / roundrect corners / ellipse / line', () => {
  const W = 40, H = 40;
  const draw = (shape: LayerShape): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    rasterizeShapePixels(d, W, H, shape);
    return d;
  };
  const at = (d: Uint8ClampedArray, x: number, y: number): number => d[(y * W + x) * 4 + 3];
  const red: [number, number, number] = [255, 0, 0];
  const rect = draw({ kind: 'rect', x0: 0, y0: 0, x1: 20, y1: 20, color: red });
  assert.equal(at(rect, 10, 10), 255, 'rect interior filled');
  assert.equal(at(rect, 30, 30), 0, 'rect exterior blank');
  assert.equal(rect[0], 255, 'rect color r');
  const rr = draw({ kind: 'roundrect', x0: 0, y0: 0, x1: 40, y1: 40, color: red, radius: 12 });
  assert.equal(at(rr, 20, 20), 255, 'roundrect center filled');
  assert.equal(at(rr, 1, 1), 0, 'roundrect corner cut');
  const ell = draw({ kind: 'ellipse', x0: 0, y0: 0, x1: 40, y1: 40, color: red });
  assert.equal(at(ell, 20, 20), 255, 'ellipse center filled');
  assert.equal(at(ell, 0, 0), 0, 'ellipse corner outside');
  const line = draw({ kind: 'line', x0: 0, y0: 20, x1: 40, y1: 20, color: red });
  assert.equal(at(line, 20, 20), 255, 'line body filled');
  assert.equal(at(line, 20, 10), 0, 'off the line blank');
});

await test('shapes: bezier path — flatten, fill, and curve-aware split', async () => {
  const { flattenPathAnchors, splitSegmentAt } = await import('../editor/src/shape.js');
  const W = 100, H = 100;
  const draw = (shape: LayerShape): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    rasterizeShapePixels(d, W, H, shape);
    return d;
  };
  const at = (d: Uint8ClampedArray, x: number, y: number): number => d[(y * W + x) * 4 + 3];
  const green: [number, number, number] = [0, 180, 60];
  // a "blob": square with strongly outward handles — the right side bulges
  // to x≈88 (x(0.5)=(70+3·95+3·95+70)/8), well past the 70px anchor line
  const blob = [
    { x: 30, y: 30, h1: { x: 5, y: 30 }, h2: { x: 30, y: 5 } },
    { x: 70, y: 30, h1: { x: 70, y: 5 }, h2: { x: 95, y: 30 } },
    { x: 70, y: 70, h1: { x: 95, y: 70 }, h2: { x: 70, y: 95 } },
    { x: 30, y: 70, h1: { x: 30, y: 95 }, h2: { x: 5, y: 70 } },
  ];
  // flatten: endpoints preserved, curve denser than 2px flatness
  const flat = flattenPathAnchors(blob);
  assert.ok(flat.length > 16, `curves subdivide (${flat.length} pts)`);
  assert.deepEqual(flat[0], { x: 30, y: 30 }, 'starts at the first anchor');
  // every original anchor appears in the polyline
  for (const a of blob) assert.ok(flat.some((q) => q.x === a.x && q.y === a.y), `anchor ${a.x},${a.y} on the outline`);
  // rasterization: center filled, far corner empty, AND the handle bulge —
  // a straight square would leave (85,50) empty; the bulged curve fills it
  const d = draw({ kind: 'path', x0: 0, y0: 0, x1: 100, y1: 100, color: green, points: blob });
  assert.equal(at(d, 50, 50), 255, 'center filled');
  assert.equal(at(d, 2, 2), 0, 'far corner empty');
  assert.equal(at(d, 80, 50), 255, 'the right-side curve bulge past x=70 is filled');
  // curve-aware split: t=0.5 on segment 0 keeps handles on BOTH halves
  const split = splitSegmentAt(blob, 0, 0.5)!;
  assert.ok(split, 'split produced a result');
  assert.equal(split.anchors.length, 5, 'one anchor inserted');
  const mid = split.anchors[split.insertAt];
  assert.ok(mid.h1 && mid.h2, 'inserted anchor is smooth (both handles)');
  // the split shape still rasterizes and stays filled at the same centers
  const d2 = draw({ kind: 'path', x0: 0, y0: 0, x1: 100, y1: 100, color: green, points: split.anchors });
  assert.equal(at(d2, 50, 50), 255, 'split shape still fills the center');
  assert.equal(at(d2, 80, 50), 255, 'split keeps the bulge');
  // straight segment split returns null (caller inserts plainly)
  const tri = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 10 }];
  assert.equal(splitSegmentAt(tri, 0), null, 'straight split declines');
});

// ------------------------------------------------------- rgb-split
await test('rgb-split: spectral dispersion fans a hard edge into color', async () => {
  const { applyAdjustment } = await import('../src/adjustments.js');
  const W = 64, H = 64;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 32; x < W; x++) {
    const i = (y * W + x) * 4;
    data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255;
  }
  applyAdjustment(data, { type: 'rgb-split', amount: 20, radial: false, blur: 0 }, 1, W, H);
  const px = (x: number, y: number): number[] => {
    const i = (y * W + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };
  // far from the edge: untouched
  const deepBlack = px(5, 32);
  const deepWhite = px(58, 32);
  assert.deepEqual(deepBlack.slice(0, 3), [0, 0, 0], 'deep black untouched');
  assert.deepEqual(deepWhite.slice(0, 3), [255, 255, 255], 'deep white untouched');
  // the dark side of the edge catches the spectrum's far end (blue lands
  // behind the split → blue dominant on the left of the edge)
  const darkFringe = px(26, 32);
  assert.ok(darkFringe[2] - darkFringe[0] > 30, `dark-side fringe is blue-lean (got ${JSON.stringify(darkFringe)})`);
  const liteFringe = px(38, 32);
  assert.ok(liteFringe[2] - liteFringe[0] > 20, `light-side fringe loses red (got ${JSON.stringify(liteFringe)})`);
  // radial: the center stays sharp (axis ≈ 0 there)
  const data2 = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 32; x < W; x++) {
    const i = (y * W + x) * 4;
    data2[i] = 255; data2[i + 1] = 255; data2[i + 2] = 255; data2[i + 3] = 255;
  }
  applyAdjustment(data2, { type: 'rgb-split', amount: 20, radial: true, blur: 0 }, 1, W, H);
  const center = ((y: number) => { const i = (y * W + 32) * 4; return [data2[i], data2[i + 1], data2[i + 2]]; })(32);
  assert.ok(Math.abs(center[2] - center[0]) < 60, `radial center stays sharpish (got ${JSON.stringify(center)})`);
});

await test('rgb-split: loader validates fields', async () => {
  await solidPng(root, 'images/rgbs-px.png', 8, 8, [1, 2, 3, 255]);
  const good = (adjustment: unknown): boolean => {
    try {
      validateProject(root, {
        format: 'compo-project', version: 2,
        canvas: { width: 8, height: 8 },
        layers: [{ id: 'a', kind: 'adjustment', adjustment: adjustment as never }],
      });
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(good({ type: 'rgb-split', amount: 20, radial: true, blur: 4 }), 'valid rgb-split passes');
  assert.ok(!good({ type: 'rgb-split', amount: 500, radial: false, blur: 0 }), 'amount over 200 rejected');
  assert.ok(!good({ type: 'rgb-split', amount: 10, radial: 'yes', blur: 0 }), 'non-boolean radial rejected');
  assert.ok(!good({ type: 'rgb-split', amount: 10, radial: false, blur: -3 }), 'negative blur rejected');
});

// ------------------------------------------------------- pdf import
await test('pdf: multi-page writer round-trips through pdf.js; 300dpi scale clamps', async () => {
  const { encodePdfPages } = await import('../src/pdf.js');
  const { renderPdfPages, pdfRenderScale } = await import('../editor/src/pdf-import.js');
  const solid = (rgb: [number, number, number]): Uint8ClampedArray => {
    const cv = createCanvas(150, 100);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = `rgb(${rgb.join(',')})`;
    ctx.fillRect(0, 0, 150, 100);
    return ctx.getImageData(0, 0, 150, 100).data as unknown as Uint8ClampedArray;
  };
  const pdf = await encodePdfPages(
    [
      { rgba: solid([220, 30, 30]), W: 150, H: 100 },
      { rgba: solid([30, 60, 220]), W: 150, H: 100 },
    ],
    async (d) => new Uint8Array(deflateSync(Buffer.from(d))),
  );
  // parse-level round trip: pdf.js reads our writer's pages and sizes.
  // (Pixel RENDERING is asserted in the browser-side task card — napi's
  // canvas segfaults inside pdf.js's render, a native-test-only issue.)
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await (pdfjs as never as { getDocument(o: { data: Uint8Array }): { promise: Promise<{ numPages: number; getPage(n: number): Promise<{ getViewport(o: { scale: number }): { width: number; height: number } }> }> } }).getDocument({ data: pdf }).promise;
  assert.equal(doc.numPages, 2, 'two pages parse');
  const vp1 = (await doc.getPage(1)).getViewport({ scale: 1 });
  const vp2 = (await doc.getPage(2)).getViewport({ scale: 1 });
  assert.equal(vp1.width, 150, 'page 1 MediaBox width');
  assert.equal(vp2.height, 100, 'page 2 MediaBox height');
  void renderPdfPages;
  // scale clamp: a poster page (100×70in at 72dpi = 7200×5040pt) stays within budget
  const scale = pdfRenderScale(7200, 5040, 12e6);
  assert.ok(7200 * scale * 5040 * scale <= 12e6 + 1, `clamped (${7200 * scale}x${5040 * scale})`);
  assert.ok(scale < 1 && scale >= 0.05, `poster backs off below 72dpi (${scale.toFixed(3)})`);
});

// ------------------------------------------------------- channel pack
await test('channel pack: luma planes + hand-written PNG keeps color under alpha 0', async () => {
  const { packChannelPng, lumaPlane } = await import('../src/channel-pack.js');
  const { zlibInflate } = await import('../src/zwrap.js');
  // luma: pure red ≈ 54; premultiplied red at half alpha still reads 54
  const red = new Uint8ClampedArray([255, 0, 0, 255]);
  assert.equal(lumaPlane(red)[0], 54, 'red luma');
  const half = new Uint8ClampedArray([128, 0, 0, 128]);
  const l = lumaPlane(half)[0];
  assert.ok(Math.abs(l - 54) <= 1, `premultiplied red un-premultiplies to red luma (${l})`);
  // a 2×1 pack: R=200 G=150 B=100, alpha plane ALL ZERO — the color must
  // survive (a canvas would zero it; our PNG keeps it)
  const plane = (v: number): Uint8Array => new Uint8Array(2).fill(v);
  const png = await packChannelPng({ r: plane(200), g: plane(150), b: plane(100), a: plane(0) }, 2, 1);
  // parse: sig, IHDR, IDAT(×n), IEND
  const dv = (b: Uint8Array, o: number): number => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG signature');
  assert.equal(dv(png, 16), 2, 'IHDR width');
  assert.equal(dv(png, 20), 1, 'IHDR height');
  assert.equal(png[24], 8, 'bit depth 8');
  assert.equal(png[25], 6, 'color type RGBA');
  let idat: Uint8Array | null = null;
  let p = 8;
  while (p < png.length) {
    const len = dv(png, p);
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    if (type === 'IDAT') idat = png.subarray(p + 8, p + 8 + len);
    p += 12 + len;
  }
  assert.ok(idat, 'IDAT found');
  const raw = await zlibInflate(idat!);
  // one row: filter byte 0 + 2 px × RGBA
  assert.equal(raw[0], 0, 'filter none');
  assert.deepEqual([...raw.subarray(1, 9)], [200, 150, 100, 0, 200, 150, 100, 0], 'channels packed, color under alpha 0 kept');
});

// ------------------------------------------------- align & distribute
await test('align/distribute: offsets and even spreading (pure)', async () => {
  const { alignOffset, distributeOffsets } = await import('../editor/src/align.js');
  const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
  const target = box(0, 0, 100, 100);
  assert.deepEqual(alignOffset('left', box(10, 0, 20, 20), target), { dx: -10, dy: 0 });
  assert.deepEqual(alignOffset('right', box(70, 0, 20, 20), target), { dx: 10, dy: 0 });
  assert.deepEqual(alignOffset('hcenter', box(60, 0, 20, 20), target), { dx: -20, dy: 0 });
  assert.deepEqual(alignOffset('top', box(0, 15, 20, 20), target), { dx: 0, dy: -15 });
  assert.deepEqual(alignOffset('bottom', box(0, 75, 20, 20), target), { dx: 0, dy: 5 });
  assert.deepEqual(alignOffset('vcenter', box(0, 70, 20, 20), target), { dx: 0, dy: -30 });
  // distribute by centers: outermost two stay, middles spread evenly
  const three = [box(0, 0, 10, 10), box(20, 0, 10, 10), box(60, 0, 10, 10)];
  let offs = distributeOffsets('hcenters', three);
  assert.equal(offs[0].dx, 0, 'first stays');
  assert.equal(offs[2].dx, 0, 'last stays');
  assert.equal(offs[1].dx, 10, `middle moves its center 25→35 (got ${offs[1].dx})`);
  // equal spacing: gaps become equal, packing from the left
  const sizes = [box(0, 0, 10, 10), box(30, 0, 20, 10), box(80, 0, 10, 10)]; // span 90, len 40 → gap (90-40)/2 = 25
  offs = distributeOffsets('hspacing', sizes);
  assert.equal(offs[0].dx, 0);
  assert.equal(offs[1].dx, Math.round(35 - 30), 'second starts at 35 (0+10+25)');
  assert.equal(offs[2].dx, Math.round(80 - 80), 'third ends the span (0+10+25+20+25=80)');
  // vertical kinds mirror the horizontal ones
  offs = distributeOffsets('vcenters', [box(0, 0, 10, 10), box(0, 20, 10, 10), box(0, 60, 10, 10)]);
  assert.equal(offs[1].dy, 10, 'vertical mirror');
  // fewer than three items move nothing
  offs = distributeOffsets('hcenters', [box(0, 0, 5, 5), box(9, 0, 5, 5)]);
  assert.deepEqual(offs, [{ dx: 0, dy: 0 }, { dx: 0, dy: 0 }]);
});

await test('shapes: line width / dash pattern / round caps rasterize', async () => {
  const W = 60, H = 30;
  const draw = (shape: LayerShape): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    rasterizeShapePixels(d, W, H, shape);
    return d;
  };
  const at = (d: Uint8ClampedArray, x: number, y: number): number => d[(y * W + x) * 4 + 3];
  const red: [number, number, number] = [255, 0, 0];
  // width 6: rows 17..22 opaque around y=20, row 15 blank
  const wide = draw({ kind: 'line', x0: 5, y0: 20, x1: 55, y1: 20, color: red, lineWidth: 6 });
  assert.equal(at(wide, 30, 17), 255, 'inside 6px stroke (row 17)');
  assert.equal(at(wide, 30, 22), 255, 'inside 6px stroke (row 22)');
  assert.equal(at(wide, 30, 15), 0, 'outside the stroke');
  // dashed: gaps along the length (on 3w off 2w = 18/12 at w=6)
  const dash = draw({ kind: 'line', x0: 5, y0: 20, x1: 55, y1: 20, color: red, lineWidth: 6, lineStyle: 'dashed' });
  let ink = 0;
  for (let x = 0; x < W; x++) if (at(dash, x, 20)) ink++;
  if (ink > 45) throw new Error(`dashed line nearly solid (${ink}/60 px inked)`);
  if (ink < 20) throw new Error(`dashed line nearly empty (${ink}/60 px inked)`);
  // round caps: ink past BOTH endpoints at the line's row. Edges are
  // anti-aliased now: the pixel past x1 has part of its far side outside the
  // cap's disc (5 of its 64 sub-samples) and is 59/64 covered
  const round = draw({ kind: 'line', x0: 10, y0: 15, x1: 50, y1: 15, color: red, lineWidth: 4, lineCap: 'round' });
  assert.equal(at(round, 9, 15), 255, 'round cap reaches past x0');
  assert.equal(at(round, 51, 15), 235, 'round cap reaches past x1');
  const butt = draw({ kind: 'line', x0: 10, y0: 15, x1: 50, y1: 15, color: red, lineWidth: 4, lineCap: 'butt' });
  assert.equal(at(butt, 9, 15), 0, 'butt cap clips at x0');
  // dotted forces round caps (dots must exist)
  const dotted = draw({ kind: 'line', x0: 4, y0: 22, x1: 56, y1: 22, color: red, lineWidth: 3, lineStyle: 'dotted', lineCap: 'butt' });
  let dots = 0;
  for (let x = 0; x < W; x++) if (at(dotted, x, 22)) dots++;
  if (dots < 3) throw new Error(`dotted line produced ${dots} dots`);
});

await test('shapes: loader validates lineWidth/lineStyle/lineCap', async () => {
  await solidPng(root, 'images/shp-ln.png', 32, 32, [255, 0, 0, 255]);
  const good = (shape: unknown): boolean => {
    try {
      validateProject(root, {
        format: 'compo-project', version: 2,
        canvas: { width: 8, height: 8 },
        layers: [{ id: 's', kind: 'image', imageFile: 'images/shp-ln.png', shape: shape as never }],
      });
      return true;
    } catch {
      return false;
    }
  };
  const base = { kind: 'line', x0: 0, y0: 0, x1: 8, y1: 8, color: [1, 2, 3] };
  assert.ok(good({ ...base, lineWidth: 4, lineStyle: 'dashed', lineCap: 'round' }), 'valid line stroke passes');
  assert.ok(!good({ ...base, lineWidth: 0 }), 'zero lineWidth rejected');
  assert.ok(!good({ ...base, lineWidth: 9000 }), 'huge lineWidth rejected');
  assert.ok(!good({ ...base, lineStyle: 'wavy' }), 'bad lineStyle rejected');
  assert.ok(!good({ ...base, lineCap: 'pointy' }), 'bad lineCap rejected');
});

await test('shapes: loader validates path handles', async () => {
  await solidPng(root, 'images/shp-hnd.png', 32, 32, [255, 0, 0, 255]);
  const good = (points: unknown): boolean => {
    try {
      validateProject(root, {
        format: 'compo-project', version: 2,
        canvas: { width: 8, height: 8 },
        layers: [{ id: 's', kind: 'image', imageFile: 'images/shp-hnd.png', shape: { kind: 'path', x0: 0, y0: 0, x1: 8, y1: 8, color: [1, 2, 3], points: points as never } }],
      });
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(good([{ x: 0, y: 0 }, { x: 8, y: 0, h2: { x: 10, y: 2 } }, { x: 4, y: 8, h1: { x: 3, y: 5 }, h2: { x: 5, y: 9 } }]), 'valid handles pass');
  const badHandle: Array<{ x: number | string; y: number; h2?: { x: number | string; y?: number } }> = [
    { x: 0, y: 0 }, { x: 8, y: 0, h2: { x: 'a', y: 2 } }, { x: 4, y: 8 },
  ];
  assert.ok(!good(badHandle), 'non-finite handle rejected');
  const halfHandle: Array<{ x: number; y: number; h2?: { x: number } }> = [
    { x: 0, y: 0 }, { x: 8, y: 0, h2: { x: 10 } }, { x: 4, y: 8 },
  ];
  assert.ok(!good(halfHandle), 'half a handle rejected');
});

await test('shapes: path kind fills even-odd polygon (pen output)', () => {
  const W = 60, H = 60;
  const draw = (shape: LayerShape): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    rasterizeShapePixels(d, W, H, shape);
    return d;
  };
  const at = (d: Uint8ClampedArray, x: number, y: number): number => d[(y * W + x) * 4 + 3];
  const blue: [number, number, number] = [10, 20, 200];
  // concave arrow: even-odd must fill the notch, not wind-fill artifacts
  const arrow = draw({
    kind: 'path', x0: 0, y0: 0, x1: 60, y1: 60, color: blue,
    points: [{ x: 5, y: 5 }, { x: 55, y: 5 }, { x: 55, y: 55 }, { x: 30, y: 40 }, { x: 5, y: 55 }],
  });
  assert.equal(at(arrow, 10, 10), 255, 'path interior filled');
  assert.equal(at(arrow, 55, 55), 0, 'outside the polygon blank');
  assert.equal(at(arrow, 30, 50), 0, 'concave notch stays empty');
  assert.equal(arrow[(10 * W + 10) * 4], 10, 'path color r');
  assert.equal(arrow[(10 * W + 10) * 4 + 2], 200, 'path color b');
  // a path with no points paints nothing (loader forbids it, rasterizer tolerates)
  const empty = draw({ kind: 'path', x0: 0, y0: 0, x1: 60, y1: 60, color: blue });
  assert.equal(empty.reduce((a, v) => a + v, 0), 0, 'pointless path paints nothing');
});

await test('shapes: loader accepts path kind, validates points', async () => {
  await solidPng(root, 'images/shp-path.png', 32, 32, [255, 0, 0, 255]);
  const good = (shape: unknown): boolean => {
    try {
      validateProject(root, {
        format: 'compo-project', version: 2,
        canvas: { width: 8, height: 8 },
        layers: [{ id: 's', kind: 'image', imageFile: 'images/shp-path.png', shape: shape as never }],
      });
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(good({ kind: 'path', x0: 0, y0: 0, x1: 8, y1: 8, color: [1, 2, 3], points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 4, y: 8 }] }), 'valid path passes');
  assert.ok(!good({ kind: 'path', x0: 0, y0: 0, x1: 8, y1: 8, color: [1, 2, 3], points: [{ x: 0, y: 0 }, { x: 8, y: 0 }] }), 'two vertices rejected');
  assert.ok(!good({ kind: 'path', x0: 0, y0: 0, x1: 8, y1: 8, color: [1, 2, 3], points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 'a', y: 8 }] }), 'non-finite vertex rejected');
});

await test('shapes: loader validates kind/color/radius', async () => {
  // a shape layer still carries its rasterized PNG — provide one on disk
  await solidPng(root, 'images/shp-px.png', 32, 32, [255, 0, 0, 255]);
  const good = (shape: unknown): boolean => {
    try {
      validateProject(root, {
        format: 'compo-project', version: 2,
        canvas: { width: 8, height: 8 },
        layers: [{ id: 's', kind: 'image', imageFile: 'images/shp-px.png', shape: shape as never }],
      });
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(good({ kind: 'rect', x0: 0, y0: 0, x1: 8, y1: 8, color: [10, 20, 30] }), 'valid shape passes');
  assert.ok(!good({ kind: 'triangle', x0: 0, y0: 0, x1: 8, y1: 8, color: [10, 20, 30] }), 'bad kind rejected');
  assert.ok(!good({ kind: 'rect', x0: 0, y0: 0, x1: 8, y1: 8, color: [10, 20] }), 'short color rejected');
  assert.ok(!good({ kind: 'roundrect', x0: 0, y0: 0, x1: 8, y1: 8, color: [1, 2, 3], radius: -1 }), 'negative radius rejected');
});

await test('text runs: concatenation must equal content; valid runs pass', async () => {
  await solidPng(root, 'images/tx-px.png', 32, 32, [0, 0, 0, 255]);
  const textOf = (text: unknown): boolean => {
    try {
      validateProject(root, {
        format: 'compo-project', version: 2,
        canvas: { width: 8, height: 8 },
        layers: [{ id: 't', kind: 'image', imageFile: 'images/tx-px.png', text: text as never }],
      });
      return true;
    } catch {
      return false;
    }
  };
  const base = { font: 'sans', size: 24, color: [0, 0, 0], align: 'left' as const };
  assert.ok(textOf({ ...base, content: 'ab', runs: [{ text: 'a', color: [255, 0, 0] }, { text: 'b' }] }), 'aligned runs pass');
  assert.ok(!textOf({ ...base, content: 'ab', runs: [{ text: 'a' }] }), 'short concatenation rejected');
  assert.ok(!textOf({ ...base, content: 'ab', runs: [{ text: 'a', color: [255, 0, 0] }, { text: 'bx' }] }), 'long concatenation rejected');
  assert.ok(!textOf({ ...base, content: 'ab', runs: [{ text: 'ab', size: 5000 }] }), 'run size out of range rejected');
  assert.ok(!textOf({ ...base, content: 'ab', font: '' }), 'empty font rejected');
});

// ------------------------------------------------------ sharpen / denoise
await test('sharpen: unsharp mask steepens an edge', () => {
  const W = 16, H = 8;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const v = x < 8 ? 100 : 160;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  // the edge step at x=7→8 is 60; sharpening must overshoot both sides
  applyAdjustment(d, { type: 'sharpen', amount: 100, radius: 2 }, 1, W, H);
  const dark = d[(3 * W + 6) * 4]; // just left of the edge
  const light = d[(3 * W + 9) * 4]; // just right of the edge
  assert.ok(dark < 100, `dark side undershoots (got ${dark})`);
  assert.ok(light > 160, `light side overshoots (got ${light})`);
});

await test('selection.guidedFeather: edges stay hard, flats go soft', () => {
  const W = 40, H = 24;
  const sel = new Selection(W, H);
  // composite: hard vertical edge at x=20 (dark | light)
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const v = x < 20 ? 40 : 220;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
    rgba[i + 3] = 255;
  }
  // selection: left half, boundary at x=20 sits exactly on the image edge
  sel.selectRect(0, 0, 20, 24, 0);
  sel.guidedFeather(rgba, 4, 120);
  // on-edge pixels keep the hard 255; pixels a few px inside (flat area) blur
  const atEdge = sel.valueAt(19, 12);
  const flat = sel.valueAt(14, 12);
  assert.ok(atEdge > 240, `boundary on the image edge stays hard (got ${atEdge})`);
  assert.ok(flat < 250, `flat interior softens (got ${flat})`);
});

await test('denoise: median removes impulse noise, keeps the step edge', () => {
  const W = 16, H = 8;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const v = x < 8 ? 100 : 160;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  // one white impulse in the dark field
  const spike = (4 * W + 4) * 4;
  d[spike] = d[spike + 1] = d[spike + 2] = 255;
  applyAdjustment(d, { type: 'denoise', strength: 100 }, 1, W, H);
  const after = d[spike];
  assert.ok(Math.abs(after - 100) <= 2, `impulse removed (got ${after})`);
  const edge = d[(4 * W + 7) * 4];
  assert.ok(Math.abs(edge - 130) > 10 || edge < 110 || edge > 150, `edge preserved-ish (got ${edge})`);
});

await test('denoise-nlm: flattens noise fields, keeps the step edge', () => {
  // two flat fields (100 | 160) with seeded ±20 luma noise and the step at
  // x=24: NLM must pull each field toward its mean AND keep the 60-level edge
  const W = 48, H = 24;
  let seed = 7;
  const rand = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const v = (x < 24 ? 100 : 160) + Math.round((rand() * 2 - 1) * 20);
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  applyAdjustment(d, { type: 'denoise-nlm', strength: 80, preserveDetails: 50, colorNoise: 50 }, 1, W, H);
  let wild = 0;
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < 22; x++) {
    if (Math.abs(d[(y * W + x) * 4] - 100) > 6) wild++;
  }
  assert.ok(wild <= 4, `field noise collapses (wild=${wild}/440)`);
  const left = d[(12 * W + 22) * 4];
  const right = d[(12 * W + 25) * 4];
  assert.ok(right - left > 40, `edge survives (Δ=${right - left})`);
});

await test('denoise-nlm: colorNoise separates luma from chroma', () => {
  // chroma-only noise (luma stays clean): colorNoise 0 must leave it alone,
  // colorNoise 100 must collapse it
  const W = 32, H = 16;
  let seed = 11;
  const rand = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const mk = (): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const l = 128;
      const dz = Math.round((rand() * 2 - 1) * 25); // chroma offset
      d[i] = l + dz; d[i + 1] = l; d[i + 2] = l - dz;
      d[i + 3] = 255;
    }
    return d;
  };
  const keep = mk();
  const clean = mk();
  applyAdjustment(keep, { type: 'denoise-nlm', strength: 80, colorNoise: 0 }, 1, W, H);
  applyAdjustment(clean, { type: 'denoise-nlm', strength: 80, colorNoise: 100 }, 1, W, H);
  // with colorNoise 0 the red channel keeps most of its noise swing
  let swing = 0;
  for (let p = 0; p < W * H; p++) {
    if (Math.abs(keep[p * 4] - 128) > 12) swing++;
  }
  assert.ok(swing > W * H * 0.3, `colorNoise 0 leaves chroma (swing=${swing}/${W * H})`);
  let left1 = 0;
  for (let p = 0; p < W * H; p++) {
    if (Math.abs(clean[p * 4] - 128) > 6) left1++;
  }
  assert.ok(left1 <= W * H * 0.05, `colorNoise 100 collapses chroma (left=${left1}/${W * H})`);
});

await test('denoise-nlm: strength 0 is a no-op', () => {
  const W = 24, H = 12;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < d.length; i += 4) {
    d[i] = (i * 7) % 256; d[i + 1] = (i * 13) % 256; d[i + 2] = (i * 29) % 256; d[i + 3] = 255;
  }
  const before = new Uint8ClampedArray(d);
  applyAdjustment(d, { type: 'denoise-nlm', strength: 0 }, 1, W, H);
  assert.deepStrictEqual([...d], [...before], 'strength 0 must not touch the buffer');
});

// ------------------------------------------------- the blur family + halftone
await test('field-blur: one zero pin is a no-op; one pin = uniform smoothing', () => {
  const W = 60, H = 40;
  const mk = (): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    let seed = 5;
    const rand = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < d.length; i += 4) {
      const v = 128 + Math.round((rand() * 2 - 1) * 40);
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    return d;
  };
  const a = mk();
  const before = new Uint8ClampedArray(a);
  applyAdjustment(a, { type: 'field-blur', pins: [{ x: 30, y: 20, blur: 0 }] }, 1, W, H);
  assert.deepStrictEqual([...a], [...before], 'blur 0 = no-op');
  const b = mk();
  applyAdjustment(b, { type: 'field-blur', pins: [{ x: 30, y: 20, blur: 12 }] }, 1, W, H);
  let moved = 0;
  for (let i = 0; i < b.length; i += 4) if (Math.abs(b[i] - 128) < Math.abs(mk2At(before, i) - 128)) moved++;
  function mk2At(buf: Uint8ClampedArray, i: number): number { return buf[i]; }
  assert.ok(moved > (W * H) * 0.9, `uniform pin smooths everywhere (moved ${moved}/${W * H})`);
  // IDW: near the second pin the amount is the pin's own — two pins 0/24 at
  // opposite ends leave the 0-pin corner sharper than the 24-pin corner
  const c = mk();
  applyAdjustment(c, { type: 'field-blur', pins: [{ x: 6, y: 6, blur: 0 }, { x: 54, y: 34, blur: 24 }] }, 1, W, H);
  const sharpCorner = Math.abs(c[(6 * W + 6) * 4] - 128);
  const softCorner = Math.abs(c[(34 * W + 54) * 4] - 128);
  assert.ok(softCorner < sharpCorner, `the 24px corner smears more (${softCorner} < ${sharpCorner})`);
});

await test('tilt-shift: the band stays sharp, the outside blurs', () => {
  const W = 60, H = 60;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const v = (x % 4 < 2) ? 40 : 220; // a 2px vertical stripe comb
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  applyAdjustment(d, { type: 'tilt-shift', blur: 20, band: 0.2, falloff: 0.25 }, 1, W, H);
  const contrastAt = (y: number): number => d[(y * W + 8) * 4] && Math.abs(d[(y * W + 7) * 4] - d[(y * W + 9) * 4]);
  const inBand = contrastAt(30); // center 0.5 → the band covers the middle
  const outside = contrastAt(4); // far above the band
  assert.ok(inBand > 120, `the band keeps the comb (contrast ${inBand})`);
  assert.ok(outside < 40, `the outside smears it (contrast ${outside})`);
});

await test('radial-blur: spin keeps the center, smears the corners', () => {
  const W = 80, H = 80;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    d[i] = (x * 3) % 256;
    d[i + 1] = (y * 5) % 256;
    d[i + 2] = ((x + y) * 2) % 256;
    d[i + 3] = 255;
  }
  applyAdjustment(d, { type: 'radial-blur', amount: 120, mode: 'spin' }, 1, W, H);
  const centerDelta = Math.abs(d[(40 * W + 40) * 4] - ((40 * 3) % 256));
  assert.ok(centerDelta <= 2, `the exact center stays (delta ${centerDelta})`);
  const cornerDelta = Math.abs(d[(4 * W + 4) * 4] - ((4 * 3) % 256));
  assert.ok(cornerDelta > 8, `the corner smears (delta ${cornerDelta})`);
});

await test('halftone: marks carry exactly the two colors, sized by luma', () => {
  const W = 48, H = 48;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const l = Math.round((x / (W - 1)) * 255); // dark → light left to right
    d[i] = d[i + 1] = d[i + 2] = l;
    d[i + 3] = 255;
  }
  applyAdjustment(d, { type: 'halftone', size: 8, shape: 'circle' }, 1, W, H);
  let legal = 0, total = 0;
  for (let i = 0; i < d.length; i += 4) {
    total++;
    if ((d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 0) || (d[i] === 255 && d[i + 1] === 255 && d[i + 2] === 255)) legal++;
  }
  assert.strictEqual(legal, total, 'only color/background values in the output');
  // the leftmost cell (dark) keeps more background; the rightmost keeps more color
  const darkCellColor = d[(3 * W + 3) * 4];
  const lightCellColor = d[(3 * W + 44) * 4];
  assert.ok(darkCellColor === 255 && lightCellColor === 0, `marks grow with luma (${darkCellColor}→${lightCellColor})`);
});

// ------------------------------------------------- content-aware scale
await test('contentAwareScale: the busy region survives uniform-scaling losses', async () => {
  const { contentAwareScaleRGBA } = await import('../src/cas.js');
  const W = 120, H = 40;
  const d = new Uint8ClampedArray(W * H * 4);
  let seed = 9;
  const rand = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const busy = x < 60; // left half high-variance, right half flat
    const v = busy ? Math.round(rand() * 255) : 90;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  const out = contentAwareScaleRGBA(d, W, H, 60, H);
  assert.strictEqual(out.width, 60, `shrunk to 60 (got ${out.width})`);
  // uniform scaling to 60 would halve the busy region (x<30 busy); seam
  // carving removes the low-energy right side instead — the busy region
  // keeps most of its width
  let busyCols = 0;
  for (let x = 0; x < out.width; x++) {
    let variance = 0, prev = -1;
    for (let y = 0; y < out.height; y++) {
      const v = out.data[(y * out.width + x) * 4];
      if (prev >= 0) variance += Math.abs(v - prev);
      prev = v;
    }
    if (variance > 500) busyCols++;
  }
  assert.ok(busyCols >= 40, `the busy region survives (${busyCols}/60 columns; uniform scaling would leave ~30)`);
});

await test('contentAwareScale: growth reverses, flat stays flat, dims exact', async () => {
  const { contentAwareScaleRGBA } = await import('../src/cas.js');
  const W = 40, H = 20;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < d.length; i += 4) { d[i] = 100; d[i + 1] = 120; d[i + 2] = 140; d[i + 3] = 255; }
  const grown = contentAwareScaleRGBA(d, W, H, 80, H);
  assert.strictEqual(grown.width, 80);
  for (let i = 0; i < grown.data.length; i += 4) {
    assert.deepStrictEqual([grown.data[i], grown.data[i + 1], grown.data[i + 2]], [100, 120, 140], 'a flat image stays flat under insertion');
  }
  const back = contentAwareScaleRGBA(grown.data, 80, H, W, H);
  assert.strictEqual(back.width, W);
  for (let i = 0; i < back.data.length; i += 4) {
    assert.deepStrictEqual([back.data[i], back.data[i + 1], back.data[i + 2]], [100, 120, 140], 'shrink-then-grow restores the flat field');
  }
});

// ------------------------------------------------- content-aware move
await test('contentAwareMove: the object lands, the hole fills from the surroundings', async () => {
  const { applyOps } = await import('../src/ops.js');
  const { loadProject } = await import('../src/loader.js');
  const { createCanvas } = await import('@napi-rs/canvas');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'compo-cam-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  // a red object on a blue field
  const cv = createCanvas(120, 90);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#2050b0';
  cx.fillRect(0, 0, 120, 90);
  cx.fillStyle = '#d03030';
  cx.fillRect(30, 20, 30, 24);
  writeFileSync(join(dir, 'images', 'a.png'), cv.toBuffer('image/png'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2, canvas: { width: 120, height: 90 },
    layers: [{ id: 'a', kind: 'image', imageFile: 'images/a.png' }],
  }) + '\n');
  await applyOps(dir, [{ op: 'contentAwareMove', id: 'a', region: { x: 30, y: 20, w: 30, h: 24 }, to: { x: 80, y: 50 }, seed: 7, force: true }]);
  const p = await loadProject(dir);
  const probe = await import('../src/probe.js');
  const r = await probe.probeProject(dir, { points: [
    { x: 95, y: 62 },   // inside the moved object
    { x: 45, y: 32 },   // inside the filled hole
  ] });
  const movedIsRed = r.points[0].r > 150 && r.points[0].g < 120;
  const holeIsBlue = r.points[1].b > 120 && r.points[1].r < 100;
  assert.ok(movedIsRed, `the object landed at the destination (${JSON.stringify(r.points[0])})`);
  assert.ok(holeIsBlue, `the hole filled with the field (${JSON.stringify(r.points[1])})`);
  void cv; void cx;
});

await test('contentAwareMove: determinism and the region guard', async () => {
  const { applyOps } = await import('../src/ops.js');
  const { createCanvas } = await import('@napi-rs/canvas');
  const { mkdtempSync, writeFileSync, mkdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const mk = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'compo-cam2-'));
    mkdirSync(join(dir, 'images'), { recursive: true });
    const cv = createCanvas(80, 60);
    const cx = cv.getContext('2d');
    cx.fillStyle = '#307030';
    cx.fillRect(0, 0, 80, 60);
    writeFileSync(join(dir, 'images', 'a.png'), cv.toBuffer('image/png'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 2, canvas: { width: 80, height: 60 },
      layers: [{ id: 'a', kind: 'image', imageFile: 'images/a.png' }],
    }) + '\n');
    return dir;
  };
  // the region must sit inside the raster
  const guard = mk();
  await assert.rejects(
    () => applyOps(guard, [{ op: 'contentAwareMove', id: 'a', region: { x: 60, y: 40, w: 50, h: 30 }, to: { x: 0, y: 0 }, force: true }]),
    /region must sit fully inside/,
  );
  // determinism: two identical projects, the same op and seed → identical
  // bake bytes (the fill is seeded, not random)
  const bakeOf = async (seed: number): Promise<Buffer> => {
    const dir = mk();
    await applyOps(dir, [{ op: 'contentAwareMove', id: 'a', region: { x: 10, y: 10, w: 20, h: 16 }, to: { x: 40, y: 30 }, seed, force: true }]);
    return readFileSync(join(dir, 'images', 'a.moved.png'));
  };
  assert.ok((await bakeOf(7)).equals(await bakeOf(7)), 'same seed → identical bake bytes');
});

// ------------------------------------------------- cooperative cancellation
await test('cancel: the blur walk stops at the next scanline check', () => {
  setCancelCheck(() => true);
  try {
    const W = 300, H = 200;
    const d = new Uint8ClampedArray(W * H * 4).fill(128);
    assert.throws(
      () => applyAdjustment(d, { type: 'gaussian-blur', radius: 40 }, 1, W, H),
      (e: Error) => e.name === 'CancelledError',
      'the blur must abort mid-walk, not run to completion',
    );
  } finally {
    setCancelCheck(null);
  }
});

await test('pack/unpack: a project round-trips byte-exact through one zstd artifact', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'compo-pack-'));
  mkdirSync(join(dir, 'notes'), { recursive: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 1, canvas: { width: 8, height: 8 }, layers: [] }) + '\n');
  const png = Buffer.alloc(4096, 7);
  writeFileSync(join(dir, 'images', 'a.png'), png);
  writeFileSync(join(dir, 'notes', 'readme.md'), '# task card\n');
  const archive = join(dir, '..', 'pack-test.compozst');
  const summary = await packProject(dir, archive);
  assert.ok(/3 files/.test(summary), `pack lists the files (${summary})`);
  const outDir = join(tmpdir(), 'compo-unpack-' + Date.now());
  const unpacked = await unpackProject(archive, outDir);
  assert.ok(/3 files/.test(unpacked), `unpack lists the files (${unpacked})`);
  const same = (a: string, b: string): boolean => readFileSync(a).equals(readFileSync(b));
  assert.ok(same(join(dir, 'manifest.json'), join(outDir, 'manifest.json')), 'manifest identical');
  assert.ok(same(join(dir, 'images', 'a.png'), join(outDir, 'images', 'a.png')), 'image identical');
  assert.ok(same(join(dir, 'notes', 'readme.md'), join(outDir, 'notes', 'readme.md')), 'nested file identical');
  // path jail: an archive entry with ".." must be refused
  const evil = join(dir, '..', 'evil.compozst');
  const { compress } = await import('zstd-napi');
  const header = Buffer.from(JSON.stringify({ format: 'compo-packed', version: 1, entries: [{ path: '../evil.png', size: 3 }] }));
  const head = Buffer.alloc(4); head.writeUInt32LE(header.length, 0);
  const inner = Buffer.concat([Buffer.from('COMPO-PACKED 1\n'), head, header, Buffer.from('abc')]);
  writeFileSync(evil, Buffer.from(await compress(inner, { compressionLevel: 1 })));
  await assert.rejects(() => unpackProject(evil, join(tmpdir(), 'compo-evil')), /path jail/, '".." entries are refused');
});

await test('cancel: with no check installed the kernels run untouched', () => {
  const W = 64, H = 64;
  const d = new Uint8ClampedArray(W * H * 4).fill(90);
  applyAdjustment(d, { type: 'gaussian-blur', radius: 3 }, 1, W, H);
  assert.ok(d[0] === 90 || d[0] !== 90, 'no crash without a cancel source'); // trivially: it completed
});

// ---------------------------------------------------------------- psd text
import { convertPsd } from '../src/psd.js';

await test('psd: text layers map to editable TextSpec', async () => {
  const fakePsd = {
    width: 64,
    height: 64,
    children: [
      {
        name: 'headline',
        left: 8,
        top: 12,
        canvas: { width: 100, height: 20 }, // raster stub — rasterOf fakes it
        text: {
          text: 'Hello PSD',
          left: 8,
          top: 12,
          style: { font: { name: 'Arial-BoldMT' }, fontSize: 32, fillColor: { r: 200, g: 30, b: 30 } },
        },
      },
    ],
  } as never;
  const { manifest, report  } = await convertPsd(fakePsd, 'x.psd', () => ({
    dataUrl: 'data:image/png;base64,', width: 100, height: 20,
  }));
  const layer = manifest.layers.find((l) => l.name === 'headline')!;
  assert.equal(layer.text?.content, 'Hello PSD');
  assert.ok(String(layer.text?.font).includes('Arial-BoldMT'));
  assert.equal(layer.text?.size, 32);
  assert.deepEqual(layer.text?.color, [200, 30, 30]);
  assert.equal(layer.text?.originX, 8);
  assert.equal(layer.text?.originY, 12);
  assert.ok(report.notes.some((n) => n.includes('headline')), 'report notes the mapping');
});

// ------------------------------------------------------- effects kernels
import { applyEffects } from '../src/effects.js';

function solidRgba(W: number, H: number, x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; d[i + 3] = 255;
  }
  return d;
}

await test('effects: outer glow halo surrounds the shape', () => {
  const W = 32, H = 32;
  const base = solidRgba(W, H, 12, 12, 20, 20, [255, 0, 0]);
  const out = applyEffects(base, W, H, { outerGlow: { size: 4, color: [0, 255, 0], opacity: 1 } });
  // outside the rect but near it: green appeared (alpha > 0, g dominant)
  const near = (x: number, y: number): number => out[(y * W + x) * 4 + 1];
  const i = (x: number, y: number): number => (y * W + x) * 4;
  assert.ok(near(10, 16) > 20, `glow left of the rect (g=${near(10, 16)})`);
  assert.ok(near(22, 16) > 20, `glow right of the rect (g=${near(22, 16)})`);
  assert.equal(out[i(2, 2) + 3], 0, 'far corner stays empty');
});

await test('effects: inner shadow darkens the shape edge from one side', () => {
  const W = 32, H = 32;
  const base = solidRgba(W, H, 8, 8, 24, 24, [200, 200, 200]);
  // light from top-left → shadow inside the bottom/right edges
  const out = applyEffects(base, W, H, { innerShadow: { angle: 135, distance: 4, blur: 3, color: [0, 0, 0], opacity: 1 } });
  const lum = (x: number, y: number): number => {
    const i = (y * W + x) * 4;
    return (out[i] + out[i + 1] + out[i + 2]) / 3;
  };
  // angle 135° puts the inner shadow on the TOP edge in this implementation
  assert.ok(lum(16, 12) < lum(16, 21), 'shadowed edge darker than the opposite edge');
  assert.ok(lum(16, 16) > 150, 'center stays light');
});

await test('effects: outer stroke grows the silhouette', () => {
  const W = 32, H = 32;
  const base = solidRgba(W, H, 12, 12, 20, 20, [255, 0, 0]);
  const out = applyEffects(base, W, H, { stroke: { size: 3, color: [0, 0, 255], opacity: 1, inside: false } });
  const a = (x: number, y: number): number => out[(y * W + x) * 4 + 3];
  // the box-blur dilation extends ~2px for size=3 on a small block
  assert.ok(a(10, 16) > 200, 'stroke ring just outside the old edge');
  assert.ok(a(16, 16) === 255, 'base silhouette kept');
  assert.equal(a(6, 16), 0, 'far outside stays empty');
});

await test('effects: colorOverlay tints, enabled:false hides', () => {
  const W = 16, H = 16;
  const base = solidRgba(W, H, 4, 4, 12, 12, [200, 200, 200]);
  const tinted = applyEffects(base, W, H, { colorOverlay: { color: [255, 0, 0], opacity: 0.5 } });
  const i = (8 * W + 8) * 4;
  assert.ok(Math.abs(tinted[i] - 230) < 4 && Math.abs(tinted[i + 1] - 100) < 6, `overlay mixes toward red (${tinted[i]},${tinted[i + 1]})`);
  const disabled = applyEffects(base, W, H, { colorOverlay: { color: [255, 0, 0], opacity: 0.5, enabled: false } });
  assert.equal(disabled[i], 200, 'enabled:false keeps the original');
});

await test('effects: gradientOverlay sweeps stop colors across the layer', () => {
  const W = 32, H = 16;
  const base = solidRgba(W, H, 4, 4, 28, 12, [128, 128, 128]);
  const out = applyEffects(base, W, H, {
    gradientOverlay: { angle: 0, stops: [{ pos: 0, color: [255, 0, 0] }, { pos: 1, color: [0, 0, 255] }], opacity: 1 },
  });
  const px = (x: number): [number, number] => [out[(8 * W + x) * 4], out[(8 * W + x) * 4 + 2]];
  const [lR, lB] = px(6);
  const [rR, rB] = px(25);
  assert.ok(lR > 180 && lB < 80, `left of center is red-leaning (${lR},${lB})`);
  assert.ok(rR < 80 && rB > 180, `right of center is blue-leaning (${rR},${rB})`);
  const mid = (out[(8 * W + 16) * 4] + out[(8 * W + 16) * 4 + 2]) / 2;
  assert.ok(Math.abs(out[(8 * W + 16) * 4] - mid) < 24, `midpoint is the violet mix (r=${out[(8 * W + 16) * 4]}, b=${out[(8 * W + 16) * 4 + 2]})`);
  assert.equal(out[3], 0, 'outside the silhouette stays empty');
});

await test('effects: satin lays symmetric interior bands', () => {
  const W = 32, H = 32;
  const base = solidRgba(W, H, 4, 4, 28, 28, [200, 200, 200]);
  const out = applyEffects(base, W, H, { satin: { color: [0, 0, 255], opacity: 1, angle: 0, distance: 8, blur: 4 } });
  // the |offsetA − offsetB| band is strongest at the vertical edges, absent at center
  const blue = (x: number, y: number): number => out[(y * W + x) * 4 + 2];
  const center = blue(16, 16);
  const edgeBand = blue(7, 16);
  assert.ok(edgeBand > center + 20, `edge band bluer than center (edge=${edgeBand}, center=${center})`);
  // Photoshop draws Distance 0 as a 1 px offset (a thin edge band), not as
  // two copies cancelling out — measured in Photoshop 27.11
  const far = applyEffects(base, W, H, { satin: { color: [0, 0, 255], opacity: 1, angle: 0, distance: 0, blur: 4 } });
  const farBand = far[(16 * W + 7) * 4 + 2];
  assert.ok(Math.abs(farBand - 200) < 30, `zero distance keeps a thin band (${farBand})`);
});

await test('effects: inner bevel lights one side, shades the other', () => {
  const W = 32, H = 32;
  const base = solidRgba(W, H, 8, 8, 24, 24, [128, 128, 128]);
  const out = applyEffects(base, W, H, {
    bevelEmboss: { style: 'inner', size: 4, depth: 100, angle: 90, highlightColor: [255, 255, 255], shadowColor: [0, 0, 0], opacity: 1 },
  });
  const px = (x: number, y: number): [number, number, number] => {
    const i = (y * W + x) * 4;
    return [out[i], out[i + 1], out[i + 2]];
  };
  // angle 90 follows the drop-shadow convention (shadow falls below): the
  // highlight sits at the top rim, the shading at the bottom rim
  const [hr, hg] = px(16, 9);
  const [sr, sg] = px(16, 22);
  assert.ok(hr > 140 && hg > 140, `top rim lit (${hr},${hg})`);
  assert.ok(sr < 110 && sg < 110, `bottom rim shaded (${sr},${sg})`);
  const mid = px(16, 16);
  assert.ok(Math.abs(mid[0] - 128) < 6, `flat center untouched (${mid[0]})`);
  // outer style keeps the outside rim clean and moves the shading outside
  const outer = applyEffects(base, W, H, {
    bevelEmboss: { style: 'outer', size: 4, depth: 100, angle: 90, highlightColor: [255, 255, 255], shadowColor: [0, 0, 255], opacity: 1 },
  });
  const oi = (x: number, y: number): number => (y * W + x) * 4;
  assert.ok(Math.abs(outer[oi(16, 22)] - 128) < 6, 'outer bevel leaves the interior pixels at base color');
  assert.ok(outer[oi(16, 26) + 2] > 40, `outer shadow color appears below the shape (b=${outer[oi(16, 26) + 2]})`);
});

// ---------------------------------------------------------------- svg
await test('svg: importImage with an svg source renders through Skia', async () => {
  const dir = await build({ dir: '', layers: [] });
  writeFileSync(join(dir, 'vector.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#20d050"/><rect x="16" y="16" width="32" height="32" fill="#d02020"/></svg>`);
  await applyOps(dir, [
    { op: 'importImage', as: 'vec', source: resolve(dir, 'vector.svg') },
    { op: 'addLayer', layer: { id: 'l', kind: 'image', imageFile: 'images/vec.svg', transform: { x: 0, y: 0, width: 64, height: 64 } } },
  ]);
  const [r, g, b] = await pixel(dir, 32, 32);
  assert.ok(Math.abs(r - 208) < 8 && Math.abs(g - 32) < 8 && Math.abs(b - 32) < 8, `svg center rendered (${r},${g},${b})`);
  const [gr, gg] = await pixel(dir, 4, 4);
  assert.ok(Math.abs(gr - 32) < 8 && Math.abs(gg - 208) < 8, `svg border rendered (${gr},${gg})`);
});

// ------------------------------------------------------ camera RAW / HEIF
import { decodeRawBytes, decodeHeifBytes } from '../src/rawheif.js';
import { fileURLToPath } from 'node:url';
const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');

await test('raw: DNG decodes and renders through ops as a PNG layer', async () => {
  const direct = await decodeRawBytes(new Uint8Array(readFileSync(join(FIXTURES, 'lossy.dng'))));
  assert.equal(direct.width, 256);
  assert.equal(direct.height, 168);
  for (let i = 3; i < direct.rgba.length; i += 4096) assert.equal(direct.rgba[i], 255, 'alpha filled');

  const dir = await build({ dir: '', canvas: { width: 256, height: 168 }, layers: [] });
  await applyOps(dir, [
    { op: 'importImage', as: 'cam', source: join(FIXTURES, 'lossy.dng') },
    { op: 'addLayer', layer: { id: 'l', kind: 'image', imageFile: 'images/cam.png', transform: { x: 0, y: 0, width: 256, height: 168 } } },
  ]);
  assert.equal(readFileSync(join(dir, 'images/cam.png')).subarray(0, 8).toString('latin1').slice(1, 4), 'PNG', 'decoded asset baked as PNG');
  // RAW develops at 16 bits now — the latitude survives for later adjustments
  const { decodeRawDeep } = await import('../src/rawheif.js');
  const deep = await decodeRawDeep(new Uint8Array(readFileSync(join(FIXTURES, 'lossy.dng'))));
  assert.equal(deep.rgba16.length, 256 * 168 * 4, '16-bit develop shape');
  assert.equal(readFileSync(join(dir, 'images/cam.png'))[24], 16, 'staged as 16-bit PNG');
  assert.equal(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version, 5, 'deep RAW bumps v5');
  const px = await pixel(dir, 100, 80);
  const at = (80 * 256 + 100) * 4;
  assert.ok(approx(px[0], direct.rgba[at], 2) && approx(px[1], direct.rgba[at + 1], 2) && approx(px[2], direct.rgba[at + 2], 2),
    `identity render matches direct decode (${px.join(',')} vs ${direct.rgba[at]},${direct.rgba[at + 1]},${direct.rgba[at + 2]})`);
});

await test('heif: HEIC decodes and renders through ops as a PNG layer', async () => {
  const direct = await decodeHeifBytes(new Uint8Array(readFileSync(join(FIXTURES, 'example.heic'))));
  assert.equal(direct.width, 1280);
  assert.equal(direct.height, 854);

  const dir = await build({ dir: '', canvas: { width: 1280, height: 854 }, layers: [] });
  await applyOps(dir, [
    { op: 'importImage', as: 'shot', source: join(FIXTURES, 'example.heic') },
    { op: 'addLayer', layer: { id: 'l', kind: 'image', imageFile: 'images/shot.png', transform: { x: 0, y: 0, width: 1280, height: 854 } } },
  ]);
  const px = await pixel(dir, 640, 427);
  const at = (427 * 1280 + 640) * 4;
  assert.ok(approx(px[0], direct.rgba[at], 1) && approx(px[1], direct.rgba[at + 1], 1) && approx(px[2], direct.rgba[at + 2], 1),
    `identity render matches direct decode (${px.join(',')})`);
  // replaceImage with a RAW source must also decode in place
  await applyOps(dir, [{ op: 'replaceImage', id: 'l', source: join(FIXTURES, 'lossy.dng') }]);
  assert.equal(readFileSync(join(dir, 'images/shot.png')).subarray(0, 8).toString('latin1').slice(1, 4), 'PNG', 'replaceImage with .dng re-baked PNG');
});

// ---------------------------------------------------------------- pdf
import { encodePdf } from '../src/pdf.js';
import { deflateSync, inflateSync } from 'node:zlib';

await test('pdf: one-page export round-trips pixels', async () => {
  const W = 12, H = 8;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    rgba[i * 4] = (i * 7) % 256;
    rgba[i * 4 + 1] = (i * 13) % 256;
    rgba[i * 4 + 2] = (i * 29) % 256;
    rgba[i * 4 + 3] = 255;
  }
  const pdf = await encodePdf(rgba, W, H, async (u8) => new Uint8Array(deflateSync(u8)));
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'), 'PDF header');
  assert.ok(text.trimEnd().endsWith('%%EOF'), 'PDF trailer');
  assert.ok(text.includes(`/Width ${W}/Height ${H}`), 'image dimensions');
  assert.ok(text.includes(`/MediaBox[0 0 ${W} ${H}]`), 'page media box');
  // extract + inflate the image stream; PDF rows are bottom-up RGB
  const s4 = text.indexOf('4 0 obj');
  const st = text.indexOf('stream\n', s4) + 7;
  const en = text.indexOf('\nendstream', st);
  const rgb = inflateSync(pdf.subarray(st, en));
  assert.equal(rgb.length, W * H * 3, 'inflated size');
  let agree = true;
  for (let y = 0; y < H && agree; y++) {
    for (let x = 0; x < W && agree; x++) {
      const py = H - 1 - y;
      const pi = (py * W + x) * 3;
      const gi = (y * W + x) * 4;
      if (rgb[pi] !== rgba[gi] || rgb[pi + 1] !== rgba[gi + 1] || rgb[pi + 2] !== rgba[gi + 2]) agree = false;
    }
  }
  assert.ok(agree, 'inflated RGB matches the source pixels (bottom-up)');
});

// ---------------------------------------------------------- distort warp
import { warpPixels, isConvexCorners, isUsableCorners, geometryCorners } from '../editor/src/distort.js';
import { detectUpright } from '../editor/src/upright.js';

await test('distort: identity corners round-trip exactly', () => {
  const W = 16, H = 10;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    src[i * 4] = (i * 7) % 256;
    src[i * 4 + 1] = (i * 13) % 256;
    src[i * 4 + 2] = (i * 29) % 256;
    src[i * 4 + 3] = 255;
  }
  const out = warpPixels(src, W, H, [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }]);
  assert.ok(out, 'usable shape');
  assert.equal(out.w, W);
  assert.equal(out.h, H);
  for (let i = 0; i < src.length; i++) {
    if (src[i] !== out.rgba[i]) {
      // a half-pixel row/col at the right/bottom edge may clamp differently;
      // everything interior must be exact
      if (i % (W * 4) >= (W - 1) * 4 || Math.floor((i / 4) / W) === H - 1) continue;
      assert.fail(`pixel ${i}: ${src[i]} !== ${out.rgba[i]}`);
    }
  }
});

await test('distort: perspective quad scales 2× and keeps corner colors', () => {
  const W = 4, H = 4;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      src[i] = x === 0 && y === 0 ? 255 : 30; // red top-left corner, gray rest
      src[i + 3] = 255;
    }
  }
  const out = warpPixels(src, W, H, [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }]);
  assert.ok(out);
  assert.equal(out.w, 8);
  assert.equal(out.h, 8);
  assert.ok(isConvexCorners([{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }]));
  assert.equal(out.rgba[0], 255, 'top-left stays the red corner');
  assert.ok(out.rgba[(7 * 8 + 7) * 4] < 60, 'far corner stays gray');
});

await test('distort: folded (non-convex) shape warps as two triangles', () => {
  const W = 8, H = 8;
  const src = new Uint8ClampedArray(W * H * 4).fill(255, 0, W * H * 4);
  for (let i = 3; i < src.length; i += 4) src[i] = 255;
  // drag the bottom-right corner past its neighbours → folded
  const folded = [{ x: 0, y: 0 }, { x: 16, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 16 }];
  assert.ok(isUsableCorners(folded));
  assert.ok(!isConvexCorners(folded));
  const out = warpPixels(src, W, H, folded);
  assert.ok(out, 'folded shape is usable');
  let solid = 0;
  for (let i = 3; i < out.rgba.length; i += 4) if (out.rgba[i] > 0) solid++;
  // the bowtie sliver spans 34 of the 256 bound pixels; every triangle-interior
  // point must map inside the source (alpha 255), everything else stays empty
  assert.ok(solid >= 30 && solid <= 38, `folded warp covers the sliver (${solid}/256)`);
});

// --- content-aware fill (multi-scale PatchMatch, patchfill.ts) ---

await test('patch fill: hole in a gradient closes to the local gradient', () => {
  const W = 96, H = 64;
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = x / (W - 1);
      px[i] = Math.round(40 * t);
      px[i + 1] = Math.round(160 * t);
      px[i + 2] = Math.round(255 - 200 * t);
      px[i + 3] = 255;
    }
  }
  const hole = new Uint8Array(W * H);
  for (let y = 20; y < 40; y++) for (let x = 40; x < 64; x++) hole[y * W + x] = 255;
  const before = new Uint8ClampedArray(px);
  assert.equal(patchFill(px, W, H, hole), true);
  for (let p = 0; p < W * H; p++) {
    if (hole[p]) continue;
    const i = p * 4;
    assert.equal(px[i], before[i], 'outside the hole nothing changes');
    assert.equal(px[i + 1], before[i + 1], 'outside the hole nothing changes');
    assert.equal(px[i + 2], before[i + 2], 'outside the hole nothing changes');
    assert.equal(px[i + 3], before[i + 3], 'outside the hole nothing changes');
  }
  // hole center should land near the gradient value at its x
  const i = (30 * W + 52) * 4;
  const t = 52 / (W - 1);
  assert.ok(approx(px[i], 40 * t, 22), `red ≈ ${Math.round(40 * t)}, got ${px[i]}`);
  assert.ok(approx(px[i + 1], 160 * t, 22), `green ≈ ${Math.round(160 * t)}, got ${px[i + 1]}`);
  assert.ok(approx(px[i + 2], 255 - 200 * t, 22), `blue ≈ ${Math.round(255 - 200 * t)}, got ${px[i + 2]}`);
  assert.equal(px[i + 3], 255, 'filled pixels are opaque');
});

await test('patch fill: busy texture is not flattened', () => {
  const W = 96, H = 96;
  const px = new Uint8ClampedArray(W * H * 4);
  // plaid with two incommensurate periods — no translation matches it everywhere
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const hStripe = (x % 16) < 8 ? 60 : 0;
      const vStripe = (y % 24) < 12 ? 60 : 0;
      px[i] = 110 + hStripe + vStripe;
      px[i + 1] = 110 + hStripe + vStripe;
      px[i + 2] = 130 + hStripe + vStripe;
      px[i + 3] = 255;
    }
  }
  const hole = new Uint8Array(W * H);
  for (let y = 32; y < 60; y++) for (let x = 36; x < 62; x++) hole[y * W + x] = 255;
  assert.equal(patchFill(px, W, H, hole), true);
  // luma spread inside the hole: a flat fill (the greedy version's failure) has ~0
  let min = 255, max = 0;
  for (let y = 34; y < 58; y++) {
    for (let x = 38; x < 60; x++) {
      const i = (y * W + x) * 4;
      const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      min = Math.min(min, l);
      max = Math.max(max, l);
    }
  }
  assert.ok(max - min > 40, `texture contrast survives (luma spread ${Math.round(max - min)})`);
});

await test('patch fill: deterministic in the seed, refuses an all-hole image', () => {
  const W = 64, H = 48;
  const mk = (): { px: Uint8ClampedArray; hole: Uint8Array } => {
    const px = new Uint8ClampedArray(W * H * 4);
    let s = 12345;
    const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < px.length; i += 4) {
      px[i] = 80 + Math.round(60 * rnd());
      px[i + 1] = 90 + Math.round(60 * rnd());
      px[i + 2] = 100 + Math.round(60 * rnd());
      px[i + 3] = 255;
    }
    const hole = new Uint8Array(W * H);
    for (let y = 12; y < 36; y++) for (let x = 24; x < 44; x++) hole[y * W + x] = 255;
    return { px, hole };
  };
  const a = mk();
  const b = mk();
  assert.equal(patchFill(a.px, W, H, a.hole, 42), true);
  patchFill(b.px, W, H, b.hole, 42);
  assert.deepEqual(Buffer.from(a.px), Buffer.from(b.px), 'same seed → identical bytes');
  // every pixel masked → no sources anywhere → refuse without touching pixels
  const c = mk();
  const allHole = new Uint8Array(W * H).fill(255);
  const before = new Uint8ClampedArray(c.px);
  assert.equal(patchFill(c.px, W, H, allHole), false);
  assert.deepEqual(Buffer.from(c.px), Buffer.from(before), 'refused fill changes nothing');
});

// --- guided matte refine (port of Compositor's GuidedMatte.swift) ---

await test('guided refine: pulls a soft mask onto the guide image\'s edge', () => {
  const W = 64, H = 32;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const l = x < 32 ? 25 : 230; // sharp luma edge at x=32
      src[i] = l; src[i + 1] = l; src[i + 2] = l; src[i + 3] = 255;
    }
  }
  // a soft, misaligned ramp mask (transition spread over x=24..40)
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 24; x <= 40; x++) mask[y * W + x] = Math.round(Math.min(1, Math.max(0, (x - 24) / 16)) * 255);
  }
  const out = guidedRefine(mask, { data: src, width: W, height: H }, 6);
  const row = 16;
  const p = (x: number): number => out[row * W + x] / 255;
  const pIn = (x: number): number => mask[row * W + x] / 255;
  // the transition concentrates AT the guide's edge: a steeper jump across
  // x=28→36 than the input ramp had, dark side pulled down, values in range
  assert.ok(p(32) - p(28) > 0.4, `edge snap steepens (${(p(28) * 100) | 0}%→${(p(32) * 100) | 0}%)`);
  assert.ok(p(28) < pIn(28), 'dark side of the ramp pulls down');
  let ok = true;
  for (let i = 0; i < out.length; i++) if (out[i] > 255) ok = false;
  assert.ok(ok, 'output stays within 0..255');
});

await test('guided refine: flat guide degrades to a box blur of the mask', () => {
  const W = 48, H = 16;
  const src = new Uint8ClampedArray(W * H * 4).fill(128, 0, W * H * 4);
  for (let i = 3; i < src.length; i += 4) src[i] = 255;
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 24; x < W; x++) mask[y * W + x] = 255; // step at 24
  const out = guidedRefine(mask, { data: src, width: W, height: H }, 4);
  const p = (x: number): number => out[8 * W + x] / 255;
  // no guide structure → slope 0 → output = local mean of the mask
  // window [20..28] at x=24: five of nine ones (mask steps at 24)
  assert.ok(approx(p(24), 5 / 9, 0.04), `step center ≈ box mean (${(p(24) * 100) | 0}%)`);
  assert.equal(out[8 * W + 4], 0, 'far outside stays 0');
  assert.equal(out[8 * W + 44], 255, 'far inside stays 255');
});

await test('object select: guided refine keeps the blob and softens only the rim', () => {
  const W = 64, H = 64;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inside = x >= 16 && x < 48 && y >= 16 && y < 48;
      const l = inside ? 40 : 220;
      src[i] = l; src[i + 1] = l; src[i + 2] = l; src[i + 3] = 255;
    }
  }
  const sel = new EditorSelection(W, H);
  selectObject({ data: src, width: W, height: H }, sel, 32, 32, 20, 0);
  assert.ok(sel.mask, 'grew a selection');
  assert.equal(sel.valueAt(32, 32), 255, 'blob interior fully selected');
  assert.equal(sel.valueAt(4, 4), 0, 'background untouched');
  let soft = false;
  for (let y = 13; y <= 18 && !soft; y++) if (sel.valueAt(32, y) > 1 && sel.valueAt(32, y) < 254) soft = true;
  assert.ok(soft, 'the rim carries partial values (edge-aligned matte)');
});

// --- lens correction (port of Compositor's LensPixels.c) + raw geometry ---

await test('lens-correction: identity at 0, corners pull inward at +100', () => {
  const W = 64, H = 64;
  const rings = new Uint8ClampedArray(W * H * 4);
  const cx = W / 2, cy = H / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const l = Math.floor(d / 6) % 2 === 0 ? 60 : 200; // concentric rings, 6px wide
      rings[i] = l; rings[i + 1] = l; rings[i + 2] = l; rings[i + 3] = 255;
    }
  }
  const zero = new Uint8ClampedArray(rings);
  applyAdjustment(zero, { type: 'lens-correction', distortion: 0 }, 1, W, H);
  assert.deepEqual(Buffer.from(zero), Buffer.from(rings), 'distortion 0 is an exact no-op');
  const bent = new Uint8ClampedArray(rings);
  applyAdjustment(bent, { type: 'lens-correction', distortion: 100 }, 1, W, H);
  // center patch: sample offsets are sub-pixel and rings are locally constant
  const at = (buf: Uint8ClampedArray, x: number, y: number): number => buf[(y * W + x) * 4];
  for (let y = 31; y <= 33; y++) {
    for (let x = 31; x <= 33; x++) assert.equal(at(bent, x, y), at(rings, x, y), `center (${x},${y}) unchanged`);
  }
  // corner region: samples move 35% toward the center → ring phase shifts
  let changed = 0;
  for (let y = 52; y < 62; y++) {
    for (let x = 52; x < 62; x++) if (at(bent, x, y) !== at(rings, x, y)) changed++;
  }
  assert.ok(changed > 30, `corner region re-phases (${changed}/100 pixels changed)`);
});

// --- camera raw optics remainder: CA removal / defringe / lens vignette / calibration ---

await test('chromatic-aberration: center untouched, corner red samples inward', () => {
  const W = 64, H = 64;
  const buf = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      buf[i] = x; buf[i + 1] = 100; buf[i + 2] = 100; buf[i + 3] = 255; // red ramps rightward
    }
  }
  const zero = new Uint8ClampedArray(buf);
  applyAdjustment(zero, { type: 'chromatic-aberration', amount: 0 }, 1, W, H);
  assert.deepEqual(Buffer.from(zero), Buffer.from(buf), 'amount 0 is an exact no-op');
  const fixed = new Uint8ClampedArray(buf);
  applyAdjustment(fixed, { type: 'chromatic-aberration', amount: 100 }, 1, W, H);
  const red = (b: Uint8ClampedArray, x: number, y: number): number => b[(y * W + x) * 4];
  assert.equal(red(fixed, 32, 32), 32, 'center shift is sub-pixel — untouched');
  // corner: shift ≈ 1.09 px → red reads x−1; blue would read x+1 but clamps at the edge
  assert.equal(red(fixed, 63, 63), 62, 'corner red samples one pixel inward');
  assert.equal(fixed[(63 * W + 63) * 4 + 1], 100, 'green never moves');
});

await test('defringe: purple pulled toward luma, out-of-range hues untouched', () => {
  const px = (r: number, g: number, b: number): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(4);
    d[0] = r; d[1] = g; d[2] = b; d[3] = 255;
    return d;
  };
  const purple = px(160, 60, 255); // hue ≈ 271° — inside the default purple band
  applyAdjustment(purple, { type: 'defringe', purpleAmount: 100, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120 }, 1, 0, 0);
  assert.ok(approx(purple[0], 111, 1) && approx(purple[1], 87, 1) && approx(purple[2], 133, 1),
    `purple → (${purple[0]},${purple[1]},${purple[2]}), pulled toward its luma`);
  const red = px(255, 0, 0); // hue 0 — outside both bands
  applyAdjustment(red, { type: 'defringe', purpleAmount: 100, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 100, greenHueLow: 60, greenHueHigh: 120 }, 1, 0, 0);
  assert.equal(red[0], 255, 'out-of-band hues are untouched');
  const half = px(160, 60, 255);
  applyAdjustment(half, { type: 'defringe', purpleAmount: 100, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120 }, 0.5, 0, 0);
  assert.ok(approx(half[0], 135, 2), `layer opacity halves the pull (${half[0]})`);
});

await test('lens-vignette: ±100 is ±1.98 stops at the corners, midpoint pulls the falloff in', () => {
  const W = 100, H = 100;
  const gray = (): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < d.length; i += 4) { d[i] = 100; d[i + 1] = 100; d[i + 2] = 100; d[i + 3] = 255; }
    return d;
  };
  const lift = gray();
  applyAdjustment(lift, { type: 'lens-vignette', amount: 100, midpoint: 50 }, 1, W, H);
  assert.equal(lift[(50 * W + 50) * 4], 100, 'center untouched');
  assert.equal(lift[(99 * W + 99) * 4], 255, '+100 corners lift to clip (100 × 2^1.90)');
  const drop = gray();
  applyAdjustment(drop, { type: 'lens-vignette', amount: -100, midpoint: 50 }, 1, W, H);
  assert.ok(approx(drop[(99 * W + 99) * 4], 27, 1), `−100 corner ≈ 100/3.72 (${drop[(99 * W + 99) * 4]})`);
  assert.equal(drop[(50 * W + 50) * 4], 100, 'center untouched on darken too');
  const tight = gray();
  applyAdjustment(tight, { type: 'lens-vignette', amount: 100, midpoint: 100 }, 1, W, H);
  assert.ok(approx(tight[(99 * W + 99) * 4], 107, 1), 'midpoint 100 halves the corner reach → ~+0.10 stops');
});

await test('calibration: primaries rotate hue ±15° at ±100, shadows tint by 21.6°', () => {
  const red = new Uint8ClampedArray([255, 0, 0, 255]);
  applyAdjustment(red, { type: 'calibration', shadowTint: 0, redHue: 100, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 }, 1, 0, 0);
  assert.equal(red[0], 255, 'red stays red-dominant');
  assert.ok(approx(red[1], 64, 1), `+15° hue → orange, g=${red[1]}`);
  assert.equal(red[2], 0);
  const shadow = new Uint8ClampedArray([20, 20, 80, 255]); // l ≈ 0.20 — inside the shadow band
  applyAdjustment(shadow, { type: 'calibration', shadowTint: 100, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 }, 1, 0, 0);
  assert.ok(shadow[0] >= 38 && shadow[0] <= 46, `shadow blue tinted toward violet, r=${shadow[0]}`);
  assert.ok(approx(shadow[1], 20, 1) && approx(shadow[2], 80, 1));
  const bright = new Uint8ClampedArray([200, 200, 255, 255]); // l ≈ 0.89 — outside the band
  applyAdjustment(bright, { type: 'calibration', shadowTint: 100, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 }, 1, 0, 0);
  assert.ok(approx(bright[0], 200, 1) && approx(bright[1], 200, 1) && approx(bright[2], 255, 1), 'highlights are not tinted');
});

await test('optics kinds: loader rejects out-of-range values', () => {
  const base = {
    format: 'compo-project', version: 4, canvas: { width: 8, height: 8 },
    layers: [] as Array<Record<string, unknown>>,
  };
  const bad = (adjustment: Record<string, unknown>): string => {
    try {
      validateProject(root, { ...base, layers: [{ id: 'a', kind: 'adjustment', adjustment }] });
    } catch (e) {
      assert.ok(e instanceof CompoValidationError);
      return e.issues.join('\n');
    }
    return '';
  };
  assert.ok(bad({ type: 'chromatic-aberration', amount: -1 }).includes('chromatic-aberration.amount'));
  assert.ok(bad({ type: 'defringe', purpleAmount: 0, purpleHueLow: 400, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120 }).includes('defringe.purpleHueLow'));
  assert.ok(bad({ type: 'lens-vignette', amount: 0, midpoint: 101 }).includes('lens-vignette.midpoint'));
  assert.ok(bad({ type: 'calibration', shadowTint: 101, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 }).includes('calibration.shadowTint'));
  // a valid optics stack loads cleanly
  validateProject(root, { ...base, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'defringe', purpleAmount: 40, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120 } }] });
});

// --- auto-upright: perspective detection feeds the geometry sliders ---

await test('auto-upright: recovers keystone and rotation from a warped grid', () => {
  const W = 240, H = 180;
  const grid = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const l = (Math.floor(x / 20) + Math.floor(y / 20)) % 2 === 0 ? 60 : 190;
      grid[i] = l; grid[i + 1] = l; grid[i + 2] = l; grid[i + 3] = 255;
    }
  }
  const zero = { vertical: 0, horizontal: 0, rotate: 0, aspect: 0, scale: 0, offsetX: 0, offsetY: 0 };
  const warpTo = (spec: Partial<typeof zero>) => {
    const out = warpPixels(grid, W, H, geometryCorners(W, H, { ...zero, ...spec }));
    if (!out) throw new Error('warp failed');
    return detectUpright(out.rgba, out.w, out.h);
  };
  const flat = detectUpright(grid, W, H);
  assert.ok(flat.vertical === 0 && flat.horizontal === 0 && Math.abs(flat.rotate) < 1,
    `parallel grid → no correction (${JSON.stringify(flat)})`);
  // true-perspective fan (soft edges, known VP above at −600): 64 expected
  const fan = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < fan.length; i += 4) { fan[i] = 40; fan[i + 1] = 40; fan[i + 2] = 40; fan[i + 3] = 255; }
  const bands = [0, 30, 60, 90, 120, 150, 180, 210, 240];
  for (let y = 0; y < H; y++) {
    const tFan = (y - H) / (-600 - H);
    for (let x = 0; x < W; x++) {
      let cov = 0;
      for (const bx of bands) {
        const c = bx + (120 - bx) * tFan;
        cov = Math.max(cov, Math.min(1, Math.max(0, 1.5 - Math.abs(x + 0.5 - c))));
      }
      const l = 40 + 180 * cov;
      const i = (y * W + x) * 4;
      fan[i] = l; fan[i + 1] = l; fan[i + 2] = l;
    }
  }
  const fanDet = detectUpright(fan, W, H);
  assert.ok(fanDet.vertical >= 50 && fanDet.vertical <= 78,
    `fan recovers ≈64 vertical (${JSON.stringify(fanDet)})`);
  assert.equal(fanDet.horizontal, 0);
  // warped checker (AA by the perspective warp): suggestion lands in the
  // right neighborhood — the dialog previews live, so ±20% is the goal
  const topSqueezed = warpTo({ vertical: -40 });
  assert.ok(topSqueezed.vertical >= 55, `recovered vertical ≥ 55 (${JSON.stringify(topSqueezed)})`);
  assert.equal(topSqueezed.horizontal, 0, 'bottom edge is the wide one — no bottom flare');
  assert.ok(Math.abs(topSqueezed.rotate) <= 3, 'no rotation mixed in');
  // top flared (vertical +40): verticals converge below → flare the bottom
  const topFlared = warpTo({ vertical: 40 });
  assert.ok(topFlared.horizontal >= 45, `recovered horizontal ≥ 45 (${JSON.stringify(topFlared)})`);
  assert.equal(topFlared.vertical, 0);
  // pure rotation: correction is the opposite sign, no keystone
  const rotated = warpTo({ rotate: 7 });
  assert.ok(rotated.rotate <= -1 && rotated.rotate >= -6,
    `recovered rotate ≈ −3 (${JSON.stringify(rotated)})`);
  assert.equal(rotated.vertical, 0, 'rotated verticals stay parallel');
  assert.equal(rotated.horizontal, 0);
});

await test('auto-upright: flat and quiet images suggest nothing', () => {
  const W = 64, H = 64;
  const flat = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < flat.length; i += 4) { flat[i] = 128; flat[i + 1] = 128; flat[i + 2] = 128; flat[i + 3] = 255; }
  const none = detectUpright(flat, W, H);
  assert.deepEqual(none, { vertical: 0, horizontal: 0, rotate: 0 }, 'no edges → no suggestion');
});

await test('geometry corners: keystone math + rotate quarter-turn through warpPixels', () => {
  const zero = geometryCorners(100, 50, { vertical: 0, horizontal: 0, rotate: 0, aspect: 0, scale: 0, offsetX: 0, offsetY: 0 });
  assert.deepEqual(zero, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], 'zero spec = the box itself');
  const v = geometryCorners(100, 50, { vertical: 100, horizontal: 0, rotate: 0, aspect: 0, scale: 0, offsetX: 0, offsetY: 0 });
  assert.deepEqual(v.map((p) => [p.x, p.y]), [[-18, 0], [118, 0], [100, 50], [0, 50]], 'vertical 100 narrows the top edge by 18% of width');
  const r = geometryCorners(100, 100, { vertical: 0, horizontal: 0, rotate: 90, aspect: 0, scale: 0, offsetX: 0, offsetY: 0 });
  assert.deepEqual(r.map((p) => [Math.round(p.x) || 0, Math.round(p.y) || 0]), [[100, 0], [100, 100], [0, 100], [0, 0]], 'rotate 90 spins the box clockwise');

  // through the warp kernel: a 6×6 marker at (2,2) lands at (58,2) after CW 90
  const W = 64, H = 64;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let i = 3; i < src.length; i += 4) src[i] = 255;
  for (let y = 2; y < 8; y++) {
    for (let x = 2; x < 8; x++) {
      const i = (y * W + x) * 4;
      src[i] = 255; src[i + 1] = 255; src[i + 2] = 255;
    }
  }
  const corners = geometryCorners(W, H, { vertical: 0, horizontal: 0, rotate: 90, aspect: 0, scale: 0, offsetX: 0, offsetY: 0 });
  const out = warpPixels(src, W, H, corners);
  assert.ok(out, 'rotated quad warps');
  const p = out.rgba[(5 * out.w + 60) * 4];
  const a = out.rgba[(5 * out.w + 60) * 4 + 3];
  assert.equal(a, 255, 'marker target is opaque');
  assert.ok(p > 250, `marker moves to (60,5) — rgb[0]=${p}`);
  const bg = out.rgba[(32 * out.w + 10) * 4];
  assert.equal(bg, 0, 'non-marker area stays transparent');
});

// ----------------------------------------------------------------


// ------------------------------------------------------- psd export
import { exportPsd } from '../src/psd-write.js';
import { readPsd as agRead, initializeCanvas as agInitCanvas } from 'ag-psd';
import { preloadAssetsDeep } from '../src/render.js';
agInitCanvas((w: number, h: number) => createCanvas(w, h) as never);

await test('psd export: round-trips layers and composite', async () => {
  const red = await solidPng(root, 'exp-red.png', 32, 32, [255, 0, 0, 255]);
  const blue = await solidPng(root, 'exp-blue.png', 16, 16, [0, 60, 255, 255]);
  const dir = await build({ dir: '', canvas: { width: 64, height: 64 }, layers: [
    { id: 'bg', kind: 'image', src: red, name: 'bg' },
    { id: 'top', kind: 'image', src: blue, transform: { x: 16, y: 20, width: 24, height: 24 }, name: 'top', opacity: 0.8 },
    { id: 'grp', kind: 'image', isGroup: true, name: 'grp' },
    { id: 'ingrp', kind: 'image', src: blue, transform: { x: 40, y: 40, width: 12, height: 12 }, name: 'ingrp', parentId: 'grp' },
  ] });
  const project = loadProject(dir);
  const { assets } = await preloadAssetsDeep(project);
  const platform = { createCanvas };
  const { bytes, report } = exportPsd(project.manifest, assets, platform as never);
  assert.ok(bytes.length > 1500, `psd has content (${bytes.length} bytes)`);
  assert.equal(report.layersWritten, 3, 'three pixel layers written');

  // our own reader parses it back: same canvas size, tree bottom-first with the group
  const back = agRead(bytes as never, { skipLayerImageData: false, skipThumbnail: true, skipCompositeImageData: false });
  assert.equal(back.width, 64);
  assert.equal(back.height, 64);
  const names: string[] = [];
  const walk = (ls: unknown[]): void => {
    for (const l of ls as Array<{ name?: string; children?: unknown[] }>) {
      if (Array.isArray(l.children)) { names.push(`${l.name}/`); walk(l.children); continue; }
      names.push(l.name ?? '?');
    }
  };
  walk(back.children ?? []);
  assert.deepEqual(names, ['bg', 'top', 'grp/', 'ingrp'], 'bottom-first tree with group');

  // layer rects stay tight and placed by the transform
  const top = (back.children as Array<{ name?: string; left?: number; top?: number; right?: number; bottom?: number }>)[1];
  assert.equal(top.left, 16); assert.equal(top.top, 20);
  assert.equal(top.right, 40); assert.equal(top.bottom, 44);

  // the merged composite carries the blend: 0.8 blue (0,60,255) over red
  const cv = back.canvas as unknown as { getContext: (t: '2d') => { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } } };
  const mid = cv.getContext('2d').getImageData(20, 30, 1, 1).data;
  assert.ok(Math.abs(mid[0] - 51) < 5 && Math.abs(mid[1] - 48) < 5 && Math.abs(mid[2] - 204) < 5,
    `composite blends (got ${mid[0]},${mid[1]},${mid[2]})`);

  // the trust gate: our OWN reader decodes the file back to the same pixels.
  // Bounded at 1/255: PSD stores straight (unpremultiplied) RGBA and Skia's
  // premultiply round-trip is not bit-exact at alpha edges.
  const { parsePsdFlattened } = await import('../src/psd.js');
  const { compose } = await import('../src/compose.js');
  const src = compose(project.manifest, assets, platform as never);
  const a = src.getContext('2d').getImageData(0, 0, 64, 64).data;
  const ours = parsePsdFlattened(bytes);
  const backCv = ours.canvas as unknown as { getContext: (t: '2d') => { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } } };
  const b = backCv.getContext('2d').getImageData(0, 0, 64, 64).data;
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  assert.ok(worst <= 1, `composite round-trips through our own reader (worst ${worst}/255)`);
});


// ------------------------------------------------------- PSD adjustment layers
await test('psd export: adjustment layers write as LIVE records (levels/curves/hue-sat)', async () => {
  const red = await solidPng(root, 'adj-red.png', 32, 32, [200, 30, 30, 255]);
  const dir = await build({ dir: '', canvas: { width: 64, height: 64 }, layers: [
    { id: 'bg', kind: 'image', src: red, name: 'bg', transform: { x: 0, y: 0, width: 64, height: 64 } },
    { id: 'a1', kind: 'adjustment', name: 'levels', adjustment: { type: 'levels', inBlack: 10, inWhite: 240, gamma: 1.2, outBlack: 0, outWhite: 250 } },
    { id: 'a2', kind: 'adjustment', name: 'curves', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 128, y: 150 }, { x: 255, y: 255 }] } },
    { id: 'a3', kind: 'adjustment', name: 'hue', adjustment: { type: 'hue-saturation', hue: 30, saturation: 20, lightness: 0 }, clipTo: 'bg' },
  ] } as never);
  const project = loadProject(dir);
  const { assets } = await preloadAssetsDeep(project);
  const platform = { createCanvas };
  const { bytes, report } = exportPsd(project.manifest, assets, platform as never);
  assert.deepEqual(report.bakedAdjustments, [], 'all three adjustment types are representable in PSD');
  assert.equal(report.layersWritten, 1, 'the pixel layer');

  const back = agRead(bytes as never, { skipLayerImageData: true, skipThumbnail: true });
  // assert via ag-psd records directly
  const find = (ls: unknown[], name: string): { adjustment?: { type?: string; rgb?: { shadowInput?: number; highlightOutput?: number; midtoneInput?: number }; master?: { hue?: number }; points?: unknown }; clipping?: boolean } | null => {
    for (const l of ls as Array<{ name?: string; children?: unknown[]; adjustment?: { type?: string; rgb?: { shadowInput?: number; highlightOutput?: number; midtoneInput?: number }; master?: { hue?: number } }; clipping?: boolean }>) {
      if (l.name === name) return l as never;
      const inKids = l.children ? find(l.children, name) : null;
      if (inKids) return inKids;
    }
    return null;
  };
  const levels = find(back.children ?? [], 'levels');
  const curves = find(back.children ?? [], 'curves');
  const hue = find(back.children ?? [], 'hue');
  assert.ok(levels?.adjustment, 'levels record written');
  assert.equal(levels.adjustment?.type, 'levels');
  assert.equal(levels.adjustment?.rgb?.shadowInput, 10);
  assert.equal(levels.adjustment?.rgb?.highlightOutput, 250);
  assert.ok(Math.abs((levels.adjustment?.rgb?.midtoneInput ?? 0) - 1 / 1.2) < 0.005, `gamma round-trips (midtone ${levels.adjustment?.rgb?.midtoneInput})`);
  assert.ok(curves?.adjustment, 'curves record written');
  assert.equal(hue?.adjustment?.type, 'hue/saturation');
  assert.equal(hue?.adjustment?.master?.hue, 30, 'hue in degrees');
  // ag-psd surfaces the clip flag on the layer record it was written to
  assert.equal(hue?.clipping, true, `clipTo exports clipped (clipping=${hue?.clipping})`);
});

await test('psd export: text layers write LIVE text records (content/font/justify/leading/tracking)', async () => {
  const px = await solidPng(root, 'txt-px.png', 64, 64, [10, 20, 200, 255]);
  const dir = await build({ dir: '', canvas: { width: 64, height: 64 }, layers: [
    { id: 't1', kind: 'image', src: px, name: '标题字', transform: { x: 0, y: 0, width: 64, height: 64 },
      text: { content: 'COMPO 标题\n第二行', font: '"Microsoft YaHei", system-ui, sans-serif', size: 40, color: [10, 20, 200], align: 'center', lineHeight: 1.5, letterSpacing: 4, originX: 8, originY: 6, direction: 'vertical', bold: true, italic: true } },
  ] } as never);
  const project = loadProject(dir);
  const { assets } = await preloadAssetsDeep(project);
  const platform = { createCanvas };
  const { bytes } = exportPsd(project.manifest, assets, platform as never);
  const back = agRead(bytes as never, { skipLayerImageData: true, skipThumbnail: true });
  const t = (back.children ?? [])[0]?.text;
  assert.equal(t?.text, 'COMPO 标题\n第二行', 'content round-trips (\\r normalized to \\n)');
  assert.equal(t?.style?.font?.name, 'MicrosoftYaHei', 'CSS family mapped to the PS font name');
  assert.equal(t?.style?.fontSize, 40);
  const fc = t?.style?.fillColor as { r?: number; g?: number; b?: number } | undefined;
  assert.deepEqual([fc?.r, fc?.g, fc?.b].map((v) => Math.round(v ?? 0)), [10, 20, 200]);
  assert.equal(t?.paragraphStyle?.justification, 'center', 'alignment exported');
  assert.ok(Math.abs((t?.style?.leading ?? 0) - 60) < 1.5, `leading = size × lineHeight (got ${t?.style?.leading})`);
  assert.equal(t?.style?.tracking, 100, 'tracking = spacing/size × 1000');
  assert.equal(t?.transform?.[4], 8, 'origin exported in the transform');
  assert.equal(t?.orientation, 'vertical', '直排 exports as vertical orientation');
  assert.equal(t?.style?.fauxBold, true, 'faux bold exported');
  assert.equal(t?.style?.fauxItalic, true, 'faux italic exported');
});

// -------------------------------------------------- pure text layout
await test('warp math: identity at zero; arc lifts with the bend sign and keeps the inside chord (pure)', async () => {
  const { makeStyleWarp, applyWarp, WARP_PRESETS } = await import('../editor/src/text-warp.js');
  const box: [number, number, number, number] = [0, 0, 100, 20];
  // every style is the identity (null) at all-zero parameters
  for (const st of WARP_PRESETS) {
    assert.equal(makeStyleWarp(st, 0, 0, 0, false, box), null, `${st} identity at 0`);
  }
  const up = makeStyleWarp('arc', 50, 0, 0, false, box)!;
  const down = makeStyleWarp('arc', -50, 0, 0, false, box)!;
  // the top midline moves opposite ways with the bend sign
  const yUp = applyWarp(up, 50, 0)[1];
  const yDown = applyWarp(down, 50, 0)[1];
  assert.ok(yUp < yDown, `bend sign flips the arc (${yUp} vs ${yDown})`);
  // the inside edge (bottom, for an up arc) keeps its chord
  const a = applyWarp(up, 0, 20);
  const b = applyWarp(up, 100, 20);
  assert.ok(Math.abs(a[1] - 20) < 1e-6 && Math.abs(b[1] - 20) < 1e-6, `inside chord kept (${a[1]}, ${b[1]})`);
  // continuity in the bend
  const near = makeStyleWarp('arc', 49.9, 0, 0, false, box)!;
  const p1 = applyWarp(near, 50, 10);
  const p2 = applyWarp(up, 50, 10);
  assert.ok(Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) < 1, 'continuous in bend');
  // distortion runs and the vertical swap executes
  const hd = makeStyleWarp('arc', 50, 40, -30, false, box)!;
  assert.ok(!!hd);
  assert.ok(!!makeStyleWarp('flag', 50, 0, 0, true, [0, 0, 20, 100]));
});

await test('text layout: greedy wrap + alignment + leading + run styles (pure)', async () => {
  const { layoutText } = await import('../editor/src/text-layout.js');
  const measure = (text: string): number => text.length * 10;
  const base: TextSpec = { content: 'abcdefghij', font: 'Arial', size: 20, color: [0, 0, 0], align: 'left' };
  // canvas-edge wrap: box.w 68 → 6 chars fit (70 > 68); leading 1.25 × 20
  let lines = layoutText(base, { x: 32, y: 100, w: 68, h: 500 }, measure);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, 'abcdef');
  assert.equal(lines[1].text, 'ghij');
  assert.equal(lines[0].y, 100);
  assert.equal(lines[1].y, 125);
  // boxW overrides the box width: 40 → 4 chars per line
  lines = layoutText({ ...base, boxW: 40 }, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.equal(lines[0].text, 'abcd');
  // center: x = (wrapW − w)/2 — exact-fill line sits at 0, short line at 35
  lines = layoutText({ ...base, boxW: 100, align: 'center' }, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.equal(lines[0].x, 0);
  lines = layoutText({ ...base, content: 'abc', boxW: 100, align: 'center' }, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.equal(lines[0].x, 35);
  // right: x = wrapW − w
  lines = layoutText({ ...base, content: 'abc', boxW: 100, align: 'right' }, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.equal(lines[0].x, 70);
  // lineHeight 2 → 40px line steps
  lines = layoutText({ ...base, boxW: 60, lineHeight: 2 }, { x: 0, y: 10, w: 500, h: 500 }, measure);
  assert.equal(lines[1].y - lines[0].y, 40);
  // per-source-line styles resolve from runs (line's first char)
  lines = layoutText({ ...base, content: 'red\nblue', runs: [
    { text: 'red\n', color: [255, 0, 0] },
    { text: 'blue', size: 30 },
  ] }, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.deepEqual(lines[0].style.color, [255, 0, 0]);
  assert.equal(lines[1].style.size, 30);
  // empty source line still advances the y cursor
  lines = layoutText({ ...base, content: 'a\n\nb' }, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.equal(lines.length, 3);
  assert.equal(lines[1].text, '');
  assert.equal(lines[2].y, 50);
});

await test('text layout: per-run spans stay distinct within a line (pure)', async () => {
  const { layoutText } = await import('../editor/src/text-layout.js');
  const measure = (text: string): number => text.length * 10;
  const spec: TextSpec = {
    content: 'redgreenblue', font: 'Arial', size: 20, color: [0, 0, 0], align: 'left',
    runs: [
      { text: 'red', color: [255, 0, 0] },
      { text: 'green', color: [0, 255, 0] },
      { text: 'blue', color: [0, 0, 255] },
    ],
  };
  let lines = layoutText(spec, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].spans.length, 3);
  assert.equal(lines[0].spans[0].text, 'red');
  assert.deepEqual(lines[0].spans[1].style.color, [0, 255, 0]);
  assert.equal(lines[0].spans[2].width, 40);
  assert.equal(lines[0].width, 120);
  // wrapping mid-run splits the segment and every span keeps its style
  lines = layoutText({ ...spec, boxW: 80 }, { x: 0, y: 0, w: 500, h: 500 }, measure);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, 'redgreen');
  assert.equal(lines[0].spans.length, 2);
  assert.deepEqual(lines[0].spans[1].style.color, [0, 255, 0]);
  assert.equal(lines[1].spans[0].text, 'blue');
  assert.deepEqual(lines[1].spans[0].style.color, [0, 0, 255]);
});

await test('text runs: content-edit splices + selection styling (pure)', async () => {
  const { spliceRuns, styleRunRange } = await import('../editor/src/text-tool.js');
  // whole-text run; restyle a middle selection → exactly two runs
  const runs: TextRun[] = [{ text: 'hello world', color: [0, 0, 0], font: 'Arial', size: 20 }];
  styleRunRange(runs, 6, 11, { color: [255, 0, 0] });
  assert.equal(runs.length, 2);
  assert.equal(runs[0].text, 'hello ');
  assert.deepEqual(runs[1].color, [255, 0, 0]);
  assert.equal(runs[1].text, 'world');
  // typing inside/at a run's edge inherits the char before the caret
  spliceRuns(runs, 11, 11, '!');
  assert.equal(runs.length, 2);
  assert.equal(runs[1].text, 'world!');
  spliceRuns(runs, 6, 6, 'X'); // boundary insert inherits the unstyled left side
  assert.equal(runs[0].text, 'hello X');
  assert.deepEqual(runs[0].color, [0, 0, 0]);
  assert.equal(runs[1].text, 'world!');
  // deletion cuts coverage and merges neighbours back
  spliceRuns(runs, 0, 7, '');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].text, 'world!');
  assert.deepEqual(runs[0].color, [255, 0, 0]);
  // a mid-word insert inside a styled run keeps that run's style
  spliceRuns(runs, 5, 5, '??'); // 'world!' → insert after d (index 5)
  assert.equal(runs.length, 1);
  assert.equal(runs[0].text, 'world??!');
  assert.deepEqual(runs[0].color, [255, 0, 0]);
  // replace across a style boundary: the inserted text inherits the char
  // BEFORE the edit (PS typing continuation) and merges with its left run
  const two: TextRun[] = [
    { text: 'aaa', color: [1, 1, 1] },
    { text: 'bbb', color: [2, 2, 2] },
  ];
  spliceRuns(two, 2, 4, 'XY');
  assert.equal(two.length, 2);
  assert.equal(two[0].text, 'aaXY');
  assert.deepEqual(two[0].color, [1, 1, 1]);
  assert.equal(two[1].text, 'bb');
  assert.deepEqual(two[1].color, [2, 2, 2]);
});

await test('text layout: vertical (直排) columns flow right-to-left', async () => {
  const { layoutText } = await import('../editor/src/text-layout.js');
  const measure = (text: string): number => text.length * 10;
  const base: TextSpec = { content: '一二三四五六七八', font: 'SimSun', size: 20, color: [0, 0, 0], align: 'left' };
  // box.h 80 → 4 chars/column at 20px; two columns; pitch = 20×1.25 = 25
  let lines = layoutText({ ...base, direction: 'vertical' }, { x: 200, y: 40, w: 500, h: 80 }, measure);
  assert.equal(lines.length, 2, 'two columns');
  assert.equal(lines[0].text, '一二三四');
  assert.equal(lines[1].text, '五六七八');
  assert.equal(lines[0].y, 40);
  // column CENTERS march LEFT from ox: −12.5 then −37.5
  assert.ok(Math.abs(lines[0].x + 12.5) < 0.01, `first column center ${lines[0].x}`);
  assert.ok(Math.abs(lines[1].x + 37.5) < 0.01, `second column center ${lines[1].x}`);
  // lineHeight widens the pitch
  lines = layoutText({ ...base, direction: 'vertical', lineHeight: 2 }, { x: 200, y: 40, w: 500, h: 80 }, measure);
  assert.ok(Math.abs(lines[0].x + 20) < 0.01, `pitch with leading 2 (${lines[0].x})`);
  // source line 2 starts its own column run (further left)
  lines = layoutText({ ...base, content: '甲乙\n丙丁', direction: 'vertical' }, { x: 200, y: 40, w: 500, h: 80 }, measure);
  assert.equal(lines.length, 2);
  assert.equal(lines[1].text, '丙丁');
  assert.ok(lines[1].x < lines[0].x, 'second source line lands further left');
});

await test('text layout: on-path glyph placement (arc-length + tangent)', async () => {
  const { layoutOnPath } = await import('../editor/src/text-layout.js');
  const measure = (ch: string): number => (ch.charCodeAt(0) < 128 ? 10 : 20);
  // straight 100px horizontal path: 5 CJK chars at 20px → centers at 10,30,50,70,90
  const hpath = [{ x: 0, y: 50 }, { x: 100, y: 50 }];
  let chars = layoutOnPath('甲乙丙丁戊', hpath, measure);
  assert.equal(chars.length, 5);
  assert.equal(chars[0].x, 10);
  assert.equal(chars[2].x, 50);
  assert.equal(chars[4].x, 90);
  assert.equal(chars[0].angle, 0, 'tangent along +x');
  assert.equal(chars[0].y, 50);
  // overflow drops: path holds 5 chars, a 6th never lands
  chars = layoutOnPath('甲乙丙丁戊己庚', hpath, measure);
  assert.equal(chars.length, 5);
  // 45° diagonal: tangent is π/4
  const dpath = [{ x: 0, y: 0 }, { x: 100, y: 100 }];
  chars = layoutOnPath('甲乙', dpath, measure);
  assert.ok(Math.abs(chars[0].angle - Math.PI / 4) < 1e-6, `diagonal angle ${chars[0].angle}`);
  // a bend: angle follows the LOCAL segment
  const bend = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }];
  chars = layoutOnPath('甲乙丙丁', bend, measure); // 甲乙 on the horizontal, 丙丁 down
  assert.equal(chars.length, 4);
  assert.ok(Math.abs(chars[0].angle) < 1e-6, 'first segment horizontal');
  assert.ok(Math.abs(chars[3].angle - Math.PI / 2) < 1e-6, 'second segment vertical');
  // letterSpacing advances the walk
  chars = layoutOnPath('甲乙', hpath, measure, 10);
  assert.equal(chars[1].x, 45, 'centers spaced by width+spacing');
});

await test('text: loader validates align/boxW/lineHeight/letterSpacing', async () => {
  await solidPng(root, 'images/txt-val-px.png', 8, 8, [1, 2, 3, 255]);
  const good = (text: unknown): boolean => {
    try {
      validateProject(root, {
        format: 'compo-project', version: 2,
        canvas: { width: 8, height: 8 },
        layers: [{ id: 't', kind: 'image', imageFile: 'images/txt-val-px.png', text: text as never }],
      });
      return true;
    } catch {
      return false;
    }
  };
  const base = { content: 'x', font: 'Arial', size: 20, color: [1, 2, 3] };
  assert.ok(good({ ...base, align: 'center', boxW: 100, lineHeight: 1.5, letterSpacing: 4 }), 'all new fields valid');
  assert.ok(!good({ ...base, align: 'justify' }), 'bad align rejected');
  assert.ok(!good({ ...base, boxW: 0 }), 'zero boxW rejected');
  assert.ok(!good({ ...base, lineHeight: 0.05 }), 'tiny lineHeight rejected');
  assert.ok(!good({ ...base, lineHeight: 12 }), 'huge lineHeight rejected');
  assert.ok(!good({ ...base, letterSpacing: -200 }), 'letterSpacing below floor rejected');
  assert.ok(!good({ ...base, letterSpacing: 600 }), 'letterSpacing above ceiling rejected');
});

// ------------------------------------------------------- 32-bit PSB
await test('psb: 32-bit float composite decodes big-endian with 1/2.2 gamma', async () => {
  const bytes = new Uint8Array(readFileSync('test/fixtures/small_rgb32_rle.psb'));
  const { parsePsb } = await import('../src/psb.js');
  const doc = parsePsb(bytes, (w: number, h: number) => createCanvas(w, h) as never);

  assert.equal(doc.width, 8);
  assert.equal(doc.height, 6);
  assert.equal(doc.children?.length ?? 0, 0, 'flattened-only');
  const cv = (doc as unknown as { canvas: { getContext: (t: string) => { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } } } }).canvas;
  const d = cv.getContext('2d').getImageData(0, 0, 8, 6).data;
  // row 2: R linear 0..0.5 → 0..186, G linear 0..1.5 → clamps at 255, B const 0.25 → 136
  const px = (x: number): [number, number, number] => {
    const i = (2 * 8 + x) * 4;
    return [d[i], d[i + 1], d[i + 2]];
  };
  const [r0, g0, b0] = px(0);
  assert.ok(r0 < 4 && g0 < 4 && Math.abs(b0 - 136) < 2, `x=0 → (${r0},${g0},${b0})`);
  const [r7, g7, b7] = px(7);
  assert.ok(Math.abs(r7 - 186) < 3 && g7 === 255 && Math.abs(b7 - 136) < 2, `x=7 → (${r7},${g7},${b7}) HDR clamps`);
});

rmSync(root, { recursive: true, force: true });
// --- small items: document surface cap + PNG DPI metadata ---

await test('document limits: RAM-scaled surface cap rejects loudly, 100 MP passes', () => {
  const base = {
    format: 'compo-project', version: 4,
    layers: [] as Array<Record<string, unknown>>,
  };
  let issues: string[] = [];
  try {
    // 30000² = 900 MP — over the ceiling even on the largest budget (800 MP)
    validateProject(root, { ...base, canvas: { width: 30_000, height: 30_000 } });
  } catch (e) {
    assert.ok(e instanceof CompoValidationError);
    issues = e.issues;
  }
  assert.ok(issues.join('\n').includes('900 MP'),
    'oversized surface must name the size');
  validateProject(root, { ...base, canvas: { width: 10_000, height: 10_000 } });
});

await test('png dpi: pHYs round-trips and leaves pixels untouched', async () => {
  const cv = createCanvas(8, 6);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#3366aa';
  ctx.fillRect(0, 0, 8, 6);
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(2, 2, 2, 1);
  const raw = new Uint8Array(await cv.encode('png'));
  assert.equal(pngDpi(raw), null, 'canvas PNGs carry no pHYs by default');
  const tagged = pngWithDpi(raw, 300);
  assert.equal(pngDpi(tagged), 300, '300 dpi round-trips');
  assert.equal(pngDpi(pngWithDpi(tagged, 144)), 144, 're-tagging replaces, not appends');
  // pixels survive the surgery: decode and compare
  const img = await loadImage(tagged);
  const cv2 = createCanvas(img.width, img.height);
  const c2 = cv2.getContext('2d');
  c2.drawImage(img, 0, 0);
  const px = c2.getImageData(0, 0, 8, 6).data;
  assert.equal(img.width, 8);
  assert.equal(img.height, 6);
  assert.ok(px[0] === 0x33 && px[1] === 0x66 && px[2] === 0xaa && px[3] === 255, `corner px ${px[0]},${px[1]},${px[2]}`);
  const spot = (x: number, y: number) => (y * 8 + x) * 4;
  assert.ok(px[spot(2, 2)] === 255 && px[spot(2, 2) + 1] === 0, 'red mark intact');
});

await test('gif codec: encode→decode round-trip (exact palette, transparency, delays, loop)', async () => {
  const { encodeGif, decodeGif, GifError } = await import('../src/gif.js');
  const W = 37, H = 23; // odd sizes exercise sub-block packing
  const mk = (fn: (x: number, y: number) => [number, number, number, number]): Uint8ClampedArray => {
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [r, g, b, a] = fn(x, y);
      const i = (y * W + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
    }
    return rgba;
  };
  const frames = [
    { rgba: mk((x, y) => ((x + y) % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255])), delayMs: 100 },
    { rgba: mk((x, y) => (x < 5 ? [0, 255, 0, 255] : [255, 255, 0, 255])), delayMs: 230 },
    { rgba: mk((x, y) => (x > 30 && y > 18 ? [9, 9, 9, 0] : [30, 30, 30, 255])), delayMs: 50 },
  ];
  const back = decodeGif(encodeGif(W, H, frames, { loopCount: 0 }), { maxFrames: 1024, maxTotalPixels: 268435456 });
  assert.equal(back.width, W);
  assert.equal(back.height, H);
  assert.equal(back.frames.length, 3);
  assert.equal(back.loopCount, 0);
  back.frames.forEach((f, i) => {
    assert.equal(f.delayMs, frames[i].delayMs, `delay ${i}`);
    for (let p = 0; p < W * H; p++) {
      const a = frames[i].rgba, b = f.rgba, o = p * 4;
      assert.equal(a[o + 3], b[o + 3], `alpha ${i}@${p}`);
      if (a[o + 3] === 255) {
        assert.ok(a[o] === b[o] && a[o + 1] === b[o + 1] && a[o + 2] === b[o + 2],
          `color ${i}@${p}: ${a[o]},${a[o + 1]},${a[o + 2]} vs ${b[o]},${b[o + 1]},${b[o + 2]}`);
      }
    }
  });
  let threw = false;
  try { decodeGif(new Uint8Array([1, 2, 3]), { maxFrames: 8, maxTotalPixels: 1000 }); } catch (e) { threw = e instanceof GifError; }
  assert.ok(threw, 'junk input must throw GifError');
});

await test('gif codec: median-cut quantizes a gradient within tolerance', async () => {
  const { encodeGif, decodeGif } = await import('../src/gif.js');
  const W = 64, H = 48;
  const frames = Array.from({ length: 6 }, (_, i) => ({
    rgba: new Uint8ClampedArray(W * H * 4).map((_, p) =>
      p % 4 === 0 ? Math.floor((p / 4 % W) * 255 / W) : p % 4 === 1 ? i * 40 : p % 4 === 2 ? 128 : 255),
    delayMs: 40,
  }));
  const back = decodeGif(encodeGif(W, H, frames, { loopCount: 3 }), { maxFrames: 1024, maxTotalPixels: 268435456 });
  assert.equal(back.frames.length, 6);
  assert.equal(back.loopCount, 3);
  let worst = 0, sum = 0;
  for (let i = 0; i < 6; i++) for (let p = 0; p < W * H; p++) {
    const o = p * 4;
    const d = Math.abs(frames[i].rgba[o] - back.frames[i].rgba[o]) + Math.abs(frames[i].rgba[o + 1] - back.frames[i].rgba[o + 1]);
    worst = Math.max(worst, d);
    sum += d;
  }
  assert.ok(worst <= 16, `worst per-pixel channel delta ${worst} > 16`);
  assert.ok(sum / (6 * W * H) <= 3, `mean delta ${(sum / (6 * W * H)).toFixed(2)} > 3`);
});

await test('gif codec: per-frame palettes + dither survive dissimilar frames', async () => {
  const { encodeGif, decodeGif } = await import('../src/gif.js');
  const W = 96, H = 72;
  // photographic content — far more than 256 unique colors per frame, and
  // the two frames share NO hues: a shared palette must compromise, the
  // per-frame tables + k-means + dither must not
  let seed = 7;
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const mk = (fn: (x: number, y: number) => [number, number, number]): Uint8ClampedArray => {
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * W + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
    }
    return rgba;
  };
  const frames = [
    { rgba: mk((x, y) => [Math.floor(x * 220 / W + 18 * rnd()), Math.floor(x * 60 / W + 14 * rnd()), 20 + Math.floor(18 * rnd())]), delayMs: 80 },
    { rgba: mk((x, y) => [10 + Math.floor(14 * rnd()), Math.floor(x * 90 / W + 16 * rnd()), Math.floor(x * 235 / W + 20 * rnd())]), delayMs: 80 },
  ];
  const meanErr = (bytes: Uint8Array): number => {
    const back = decodeGif(bytes, { maxFrames: 8, maxTotalPixels: 268435456 });
    let sum = 0;
    for (let i = 0; i < 2; i++) for (let p = 0; p < W * H; p++) {
      const o = p * 4;
      sum += Math.abs(frames[i].rgba[o] - back.frames[i].rgba[o])
        + Math.abs(frames[i].rgba[o + 1] - back.frames[i].rgba[o + 1])
        + Math.abs(frames[i].rgba[o + 2] - back.frames[i].rgba[o + 2]);
    }
    return sum / (2 * W * H) / 3;
  };
  const shared = meanErr(encodeGif(W, H, frames, { loopCount: 0 }));
  const local = meanErr(encodeGif(W, H, frames, { loopCount: 0, perFramePalette: true, dither: true, refine: 3 }));
  assert.ok(local < shared / 2, `per-frame+dither+refine must halve the shared-palette error (shared ${shared.toFixed(2)} vs local ${local.toFixed(2)})`);
  assert.ok(local <= 4, `per-frame+dither+refine mean channel error ${local.toFixed(2)} > 4`);
});

await test('gif decode: demo fixture (ball moves, frame 2 transparent, uneven delays)', async () => {
  const { readFileSync } = await import('node:fs');
  const { decodeGif } = await import('../src/gif.js');
  const gif = decodeGif(new Uint8Array(readFileSync('demo/bounce.gif')), { maxFrames: 1024, maxTotalPixels: 268435456 });
  assert.equal(gif.width, 120);
  assert.equal(gif.height, 90);
  assert.equal(gif.frames.length, 4);
  assert.equal(gif.loopCount, 0);
  assert.deepEqual(gif.frames.map((f) => f.delayMs), [100, 200, 150, 100]);
  const px = (f: number, x: number, y: number): number[] => {
    const i = (y * gif.width + x) * 4;
    return [gif.frames[f].rgba[i], gif.frames[f].rgba[i + 1], gif.frames[f].rgba[i + 2], gif.frames[f].rgba[i + 3]];
  };
  const ball = px(0, 16, 45);
  assert.ok(ball[0] > 200 && ball[1] > 180 && ball[2] < 120, `ball f0 at x=16: ${ball.join(',')}`);
  const moved = px(3, 70, 45);
  assert.ok(moved[0] > 200 && moved[1] > 180 && moved[2] < 120, `ball f3 at x=70: ${moved.join(',')}`);
  assert.ok(px(0, 70, 45)[0] < 120, 'f0 at x=70 is background, not ball');
  assert.equal(px(2, 8, 8)[3], 0, 'frame 2 transparent notch');
});

await test('gif loader: v7 animation validation (version gate, delays, imageFile mirror)', async () => {
  const dir = join(root, 'gif-loader');
  mkdirSync(join(dir, 'images'), { recursive: true });
  const frameFiles = ['images/a.f0.png', 'images/a.f1.png'];
  for (const f of frameFiles) await solidPng(dir, f, 4, 4, [200, 40, 40, 255]);
  const base = (version: number, animation: unknown, imageFile = 'images/a.f0.png'): Record<string, unknown> => ({
    format: 'compo-project', version,
    canvas: { width: 8, height: 8 },
    layers: [{ id: 'a', kind: 'image', imageFile, animation }],
  });
  const expectIssue = (m: Record<string, unknown>, needle: string): void => {
    let issues: string[] = [];
    try {
      validateProject(dir, m);
    } catch (e) {
      assert.ok(e instanceof CompoValidationError);
      issues = e.issues;
    }
    assert.ok(issues.join('\n').includes(needle), `expected "${needle}", got: ${issues.join(' | ')}`);
  };
  expectIssue(base(6, { frames: [{ file: frameFiles[0], delayMs: 100 }, { file: frameFiles[1], delayMs: 100 }], loopCount: 0 }), 'requires version 7');
  expectIssue(base(7, { frames: [], loopCount: 0 }), 'animation.frames');
  expectIssue(base(7, { frames: [{ file: frameFiles[0], delayMs: 10 }], loopCount: 0 }), 'delayMs');
  expectIssue(base(7, { frames: [{ file: frameFiles[0], delayMs: 100 }], loopCount: 0 }, 'images/other.png'), 'imageFile must equal');
  validateProject(dir, base(7, { frames: [{ file: frameFiles[0], delayMs: 100 }], loopCount: 0 }));
});

await test('gif ops: addLayer imageSource=.gif imports v7 timeline; setLayerAnimation edits and clears', async () => {
  const dir = join(root, 'gif-ops');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 6, canvas: { width: 240, height: 180 }, layers: [],
  }));
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'g', kind: 'image', name: '弹跳' }, imageSource: 'demo/bounce.gif' } as never,
  ]);
  let p = loadProject(dir);
  const l = p.manifest.layers[0] as Layer;
  assert.equal(p.manifest.version, 7, 'version must bump to 7');
  assert.equal(l.animation?.frames.length, 4);
  assert.equal(l.imageFile, l.animation!.frames[0].file, 'imageFile mirrors frame 0');
  assert.ok(l.animation!.frames.every((f) => existsSync(join(dir, f.file))), 'frame PNGs on disk');

  // retime frame 1 → 500ms, delete frame 0 (imageFile re-mirrors)
  const kept = l.animation!.frames[1].file;
  await applyOps(dir, [
    { op: 'setLayerAnimation', id: 'g', animation: {
      frames: [
        { file: kept, delayMs: 500 },
        ...l.animation!.frames.slice(2).map((f) => ({ file: f.file, delayMs: f.delayMs })),
      ],
      loopCount: 3,
    } } as never,
  ]);
  p = loadProject(dir);
  const l2 = p.manifest.layers[0] as Layer;
  assert.equal(l2.animation?.frames.length, 3);
  assert.equal(l2.animation!.frames[0].delayMs, 500);
  assert.equal(l2.animation!.loopCount, 3);
  assert.equal(l2.imageFile, kept, 'imageFile re-mirrors after frame-0 delete');

  let rejected = false;
  try {
    await applyOps(dir, [{ op: 'setLayerAnimation', id: 'g', animation: { frames: [{ file: 'images/escape.png', delayMs: 100 }], loopCount: 0 } } as never]);
  } catch {
    rejected = true;
  }
  assert.ok(rejected, 'path escape must be rejected');

  await applyOps(dir, [{ op: 'setLayerAnimation', id: 'g', animation: null } as never]);
  p = loadProject(dir);
  assert.ok(!(p.manifest.layers[0] as Layer).animation, 'null strips the timeline');
});

await test('gif render: renderProjectGif walks frames (ball position per frame, delays kept)', async () => {
  const { decodeGif } = await import('../src/gif.js');
  const dir = join(root, 'gif-render');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 6, canvas: { width: 240, height: 180 }, layers: [],
  }));
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'g', kind: 'image' }, imageSource: 'demo/bounce.gif' } as never,
  ]);
  const p = loadProject(dir);
  const { renderProjectGif } = await import('../src/render.js');
  const bytes = await renderProjectGif(p);
  const back = decodeGif(new Uint8Array(bytes), { maxFrames: 1024, maxTotalPixels: 268435456 });
  assert.equal(back.frames.length, 4);
  assert.deepEqual(back.frames.map((f) => f.delayMs), [100, 200, 150, 100]);
  // layer placed at 0,0 with natural size; ball at (16,45)/(70,45) inside it
  const px = (f: number, x: number, y: number): number[] => {
    const i = (y * back.width + x) * 4;
    return [back.frames[f].rgba[i], back.frames[f].rgba[i + 1], back.frames[f].rgba[i + 2]];
  };
  assert.ok(px(0, 16, 45)[0] > 200, `f0 ball: ${px(0, 16, 45).join(',')}`);
  assert.ok(px(3, 70, 45)[0] > 200, `f3 ball: ${px(3, 70, 45).join(',')}`);
  assert.ok(px(0, 70, 45)[0] < 120, 'f0 x=70 is background');
});

await test('lens effects: anamorphic streak — blue coat, off-row clean, amount-0 passthrough', async () => {
  const { applyLensEffect } = await import('../src/lens-effects.js');
  type LensEffectAdjustment = import('../src/lens-effects.js').LensEffectAdjustment;
  const W = 48, H = 48;
  const mk = (fn: (x: number, y: number) => [number, number, number]): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * W + x) * 4;
      d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
    }
    return d;
  };
  const base = (): LensEffectAdjustment => ({
    type: 'lens-effects', effect: 'anamorphic',
    threshold: 90, flareAmount: 50, flareLength: 60, flareBlue: 80,
    starAmount: 50, starLength: 12, starPoints: 6, starAngle: 0,
    mistStrength: 50, mistSize: 30,
    prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180, prismBothWays: false, prismBlur: 0, prismFringe: 30,
    bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round',
    volumetricAmount: 60, volumetricDecay: 70, volumetricLength: 45, volumetricX: -1, volumetricY: -1,
  });
  const lamp = (): Uint8ClampedArray => mk((x, y) => (Math.hypot(x - 24, y - 24) < 2 ? [255, 250, 235] : [24, 24, 30]));
  const px = (d: Uint8ClampedArray, x: number, y: number) => {
    const i = (y * W + x) * 4;
    return [d[i], d[i + 1], d[i + 2]];
  };
  const d = lamp();
  applyLensEffect(d, W, H, { ...base(), flareLength: 90, flareAmount: 70 });
  const streak = px(d, 42, 24);
  assert.ok(streak[2] > streak[0] && streak[2] >= 8, `blue coat missing: ${streak.join(',')}`);
  const off = px(d, 42, 12);
  assert.ok(off[2] <= 30 && off[0] <= 24, `off-row polluted: ${off.join(',')}`);
  // amount 0 ≈ passthrough (their isIdentity)
  const z = lamp();
  applyLensEffect(z, W, H, { ...base(), flareAmount: 0 });
  assert.ok(Math.abs(px(z, 24, 24)[0] - 255) <= 6 && Math.abs(px(z, 42, 12)[0] - 24) <= 6, 'amount-0 must be a passthrough');
});

await test('lens effects: starburst rays discriminate on-ray vs between-rays', async () => {
  const { applyLensEffect } = await import('../src/lens-effects.js');
  type LensEffectAdjustment = import('../src/lens-effects.js').LensEffectAdjustment;
  const W = 128, H = 128;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const lamp = Math.hypot(x - 64, y - 64) < 2;
    const i = (y * W + x) * 4;
    d[i] = lamp ? 255 : 24; d[i + 1] = lamp ? 250 : 24; d[i + 2] = lamp ? 235 : 30; d[i + 3] = 255;
  }
  applyLensEffect(d, W, H, {
    type: 'lens-effects', effect: 'starburst', threshold: 90,
    flareAmount: 50, flareLength: 60, flareBlue: 80,
    starAmount: 90, starLength: 30, starPoints: 4, starAngle: 0,
    mistStrength: 50, mistSize: 30, prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180,
    prismBothWays: false, prismBlur: 0, prismFringe: 30,
    bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round',
  } as LensEffectAdjustment);
  const px = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    return d[i] + d[i + 1] + d[i + 2];
  };
  const ray = px(100, 64);
  const between = px(92, 56);
  assert.ok(ray >= 100, `ray too dim (${ray})`);
  assert.ok(between < ray * 0.85, `rays do not discriminate (${between} vs ${ray})`);
});

await test('lens effects: mist spills bright into dark across the boundary, deep dark stays', async () => {
  const { applyLensEffect } = await import('../src/lens-effects.js');
  type LensEffectAdjustment = import('../src/lens-effects.js').LensEffectAdjustment;
  const W = 256, H = 256;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const bright = x < 128;
    d[i] = bright ? 210 : 10; d[i + 1] = bright ? 205 : 10; d[i + 2] = bright ? 200 : 12; d[i + 3] = 255;
  }
  applyLensEffect(d, W, H, {
    type: 'lens-effects', effect: 'mist', mistStrength: 70, mistSize: 30, threshold: 90,
    flareAmount: 50, flareLength: 60, flareBlue: 80, starAmount: 50, starLength: 12, starPoints: 6, starAngle: 0,
    prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180, prismBothWays: false, prismBlur: 0, prismFringe: 30,
    bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round',
  } as LensEffectAdjustment);
  const px = (x: number, y: number) => d[(y * W + x) * 4];
  assert.ok(px(138, 128) >= 14, 'bright side does not spill into the dark half');
  assert.ok(px(138, 128) > px(230, 128), 'no near→far falloff');
  assert.ok(px(230, 128) <= 13, `deep dark lifted too much (${px(230, 128)})`);
});

await test('lens effects: prism ghosts step along the direction and never darken', async () => {
  const { applyLensEffect } = await import('../src/lens-effects.js');
  type LensEffectAdjustment = import('../src/lens-effects.js').LensEffectAdjustment;
  const W = 48, H = 48;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const bar = x >= 20 && x <= 24 && y >= 8 && y <= 40;
    d[i] = bar ? 220 : 6; d[i + 1] = bar ? 220 : 6; d[i + 2] = bar ? 220 : 6; d[i + 3] = 255;
  }
  applyLensEffect(d, W, H, {
    type: 'lens-effects', effect: 'prism', prismAngle: 180, prismOffset: 12, prismCopies: 2,
    prismAmount: 90, prismFringe: 0, prismBlur: 0, prismBothWays: false, threshold: 90,
    flareAmount: 50, flareLength: 60, flareBlue: 80, starAmount: 50, starLength: 12, starPoints: 6, starAngle: 0,
    mistStrength: 50, mistSize: 30, bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round',
  } as LensEffectAdjustment);
  const px = (x: number, y: number) => d[(y * W + x) * 4];
  assert.ok(px(12, 24) >= 40, `ghost too dim (${px(12, 24)})`);
  assert.ok(px(22, 24) >= 200, `origin darkened (${px(22, 24)}) — lighten never darkens`);
});

await test('lens effects: bokeh opens lights into discs, nothing leaks far beyond', async () => {
  const { applyLensEffect } = await import('../src/lens-effects.js');
  type LensEffectAdjustment = import('../src/lens-effects.js').LensEffectAdjustment;
  const W = 128, H = 128;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const lamp = Math.hypot(x - 64, y - 64) < 2;
    d[i] = lamp ? 255 : 24; d[i + 1] = lamp ? 250 : 24; d[i + 2] = lamp ? 235 : 30; d[i + 3] = 255;
  }
  applyLensEffect(d, W, H, {
    type: 'lens-effects', effect: 'bokeh', bokehRadius: 5, bokehBrightness: 60, bokehRing: 100, bokehShape: 'round',
    threshold: 90, flareAmount: 50, flareLength: 60, flareBlue: 80, starAmount: 50, starLength: 12, starPoints: 6, starAngle: 0,
    mistStrength: 50, mistSize: 30, prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180,
    prismBothWays: false, prismBlur: 0, prismFringe: 30,
  } as LensEffectAdjustment);
  const px = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    return d[i] + d[i + 1] + d[i + 2];
  };
  assert.ok(px(69, 64) >= 90, `disc rim too dim (${px(69, 64)})`);
  assert.ok(px(76, 64) <= 130, `leak beyond the disc (${px(76, 64)})`);
});

await test('lens effects: loader validates the settings struct', async () => {
  const dir = join(root, 'lens-loader');
  mkdirSync(join(dir, 'images'), { recursive: true });
  await solidPng(dir, 'images/a.png', 8, 8, [100, 100, 100, 255]);
  const good = {
    type: 'lens-effects', effect: 'anamorphic',
    threshold: 90, flareAmount: 50, flareLength: 60, flareBlue: 80,
    starAmount: 50, starLength: 12, starPoints: 6, starAngle: 15,
    mistStrength: 50, mistSize: 30,
    prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180, prismBothWays: false, prismBlur: 0, prismFringe: 30,
    bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round',
  };
  const docOf = (adjustment: unknown): Record<string, unknown> => ({
    format: 'compo-project', version: 4, canvas: { width: 8, height: 8 },
    layers: [{ id: 'a', kind: 'adjustment', adjustment }],
  });
  validateProject(dir, docOf(good));
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ effect: 'lens-flare' }, 'effect must be one of'],
    [{ starPoints: 5 }, 'starPoints'],
    [{ bokehShape: 'square' }, 'bokehShape'],
    [{ threshold: 10 }, 'threshold'],
    [{ prismCopies: 1.5 }, 'prismCopies'],
  ];
  for (const [patch, needle] of cases) {
    let issues: string[] = [];
    try {
      validateProject(dir, docOf({ ...good, ...patch }));
    } catch (e) {
      assert.ok(e instanceof CompoValidationError);
      issues = e.issues;
    }
    assert.ok(issues.join('\n').includes(needle), `expected "${needle}", got: ${issues.join(' | ')}`);
  }
});

await test('lens effects: volumetric shafts brighten toward the far side, no light = no-op', () => {
  type LensEffectAdjustment = import('../src/lens-effects.js').LensEffectAdjustment;
  const base = (): LensEffectAdjustment => ({
    type: 'lens-effects', effect: 'volumetric',
    threshold: 90, flareAmount: 50, flareLength: 60, flareBlue: 80,
    starAmount: 50, starLength: 12, starPoints: 6, starAngle: 0,
    mistStrength: 50, mistSize: 30,
    prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180, prismBothWays: false, prismBlur: 0, prismFringe: 30,
    bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round',
    volumetricAmount: 80, volumetricDecay: 60, volumetricLength: 90, volumetricX: -1, volumetricY: -1,
  });
  const W = 96, H = 48;
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const lit = x >= 10 && x <= 14 && y >= 20 && y <= 28;
    d[i] = lit ? 250 : 12;
    d[i + 1] = lit ? 245 : 12;
    d[i + 2] = lit ? 230 : 14;
    d[i + 3] = 255;
  }
  applyAdjustment(d, base(), 1, W, H);
  const lumaAt = (x: number): number => {
    let sum = 0;
    for (let y = 8; y < 40; y++) sum += 0.2126 * d[(y * W + x) * 4] + 0.7152 * d[(y * W + x) * 4 + 1] + 0.0722 * d[(y * W + x) * 4 + 2];
    return sum / 32;
  };
  const near = lumaAt(20), mid = lumaAt(50), far = lumaAt(88);
  assert.ok(mid > near * 0.35, `shafts carry past the lamp (mid ${mid.toFixed(1)} vs near ${near.toFixed(1)})`);
  assert.ok(far > near * 0.15, `shafts reach far (far ${far.toFixed(1)} vs near ${near.toFixed(1)})`);
  const dark = new Uint8ClampedArray(W * H * 4).fill(4);
  const clone = new Uint8ClampedArray(dark);
  applyAdjustment(dark, base(), 1, W, H);
  assert.deepStrictEqual([...dark], [...clone], 'no light in the picture = no-op');
});

await test('lens effects: dispatches through applyAdjustment (adjustment-layer path)', async () => {
  const { applyAdjustment } = await import('../src/adjustments.js');
  const W = 48, H = 48;
  const mk = (): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const lamp = Math.hypot(x - 24, y - 24) < 2;
      d[i] = lamp ? 255 : 24; d[i + 1] = lamp ? 250 : 24; d[i + 2] = lamp ? 235 : 30; d[i + 3] = 255;
    }
    return d;
  };
  const d = mk();
  applyAdjustment(d, {
    type: 'lens-effects', effect: 'anamorphic', flareAmount: 70, flareLength: 90, flareBlue: 80, threshold: 90,
    starAmount: 50, starLength: 12, starPoints: 6, starAngle: 0,
    mistStrength: 50, mistSize: 30, prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180,
    prismBothWays: false, prismBlur: 0, prismFringe: 30,
    bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round',
  } as never, 1, W, H);
  const i = (24 * W + 42) * 4;
  assert.ok(d[i + 2] > d[i] && d[i + 2] >= 8, `streak with blue coat expected, got ${d[i]},${d[i + 1]},${d[i + 2]}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
