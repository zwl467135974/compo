/**
 * Genesis gap 4 — the layout affordances (alignLayers / distributeLayers:
 * transform-frame geometry over PNG-header natural sizes, mirrored exactly
 * in Rust — the cross-engine gate is scripts/rust-ops-parity.mjs) and the
 * color system as data (setSwatches / paletteApply).
 * Run: npx tsx test/layout-swatch.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';

function setup(dir: string, sprites: Array<{ name: string; w: number; h: number }>): void {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 10, canvas: { width: 400, height: 300 }, layers: [] }));
  for (const s of sprites) {
    const cv = createCanvas(s.w, s.h);
    cv.getContext('2d').fillRect(0, 0, s.w, s.h);
    writeFileSync(join(dir, `${s.name}.png`), cv.toBuffer('image/png'));
  }
}

test('alignLayers — canvas edges/centers land on integers (natural sizes)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-align-'));
  try {
    setup(dir, [{ name: 'a', w: 60, h: 40 }]);
    await applyOps(dir, [{ op: 'addLayer', layer: { id: 'a', kind: 'image' }, imageSource: join(dir, 'a.png') }]);
    await applyOps(dir, [
      { op: 'alignLayers', ids: ['a'], to: 'canvas', edge: 'right' },
    ]);
    let m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.layers[0].transform.x, 400 - 60);
    await applyOps(dir, [{ op: 'alignLayers', ids: ['a'], to: 'canvas', edge: 'hcenter' }]);
    m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.layers[0].transform.x, (400 - 60) / 2);
    // transform width overrides the natural size
    await applyOps(dir, [
      { op: 'updateLayer', id: 'a', patch: { transform: { x: 10, y: 10, width: 200, height: 133 } } },
      { op: 'alignLayers', ids: ['a'], to: 'canvas', edge: 'bottom' },
    ]);
    m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.layers[0].transform.y, 300 - 133);
    // the shape/text layered metadata rides along untouched
    await assert.rejects(() => applyOps(dir, [{ op: 'alignLayers', ids: ['ghost'], to: 'canvas', edge: 'left' }]), /no layer with id/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('alignLayers group — the union bounds anchor the extremes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-align2-'));
  try {
    setup(dir, [{ name: 'a', w: 50, h: 30 }, { name: 'b', w: 40, h: 30 }]);
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'a', kind: 'image', transform: { x: 30, y: 100 } }, imageSource: join(dir, 'a.png') },
      { op: 'addLayer', layer: { id: 'b', kind: 'image', transform: { x: 300, y: 150 } }, imageSource: join(dir, 'b.png') },
      // union: x 30..350 → align left puts b at a's left edge
      { op: 'alignLayers', ids: ['a', 'b'], to: 'group', edge: 'left' },
    ]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.layers[0].transform.x, 30);
    assert.equal(m.layers[1].transform.x, 30);
    // hcenter of the NEW union (both now at x=30; span 30..80 = 50):
    // b w=40 → x = 30 + (50−40)/2 = 35
    await applyOps(dir, [{ op: 'alignLayers', ids: ['a', 'b'], to: 'group', edge: 'hcenter' }]);
    const m2 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m2.layers[1].transform.x, 35);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('distributeLayers — even center spacing, extremes hold still', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-dist-'));
  try {
    setup(dir, [{ name: 'a', w: 20, h: 20 }, { name: 'b', w: 20, h: 20 }, { name: 'c', w: 20, h: 20 }]);
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'a', kind: 'image', transform: { x: 0, y: 10 } }, imageSource: join(dir, 'a.png') },
      { op: 'addLayer', layer: { id: 'b', kind: 'image', transform: { x: 130, y: 30 } }, imageSource: join(dir, 'b.png') },
      { op: 'addLayer', layer: { id: 'c', kind: 'image', transform: { x: 380, y: 20 } }, imageSource: join(dir, 'c.png') },
      // centers: 10, 140, 390 → middle center 200 → x = 200-10 = 190
      { op: 'distributeLayers', ids: ['b', 'a', 'c'], axis: 'x' },
    ]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const x = (id: string) => m.layers.find((l: { id: string }) => l.id === id).transform.x;
    assert.equal(x('a'), 0); // extreme holds still
    assert.equal(x('c'), 380);
    assert.equal(x('b'), 190);
    await assert.rejects(() => applyOps(dir, [{ op: 'distributeLayers', ids: ['a', 'b'], axis: 'x' }]), /at least 3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('setSwatches + paletteApply — the color system as data, stamped onto specs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-sw-'));
  try {
    setup(dir, [{ name: 'a', w: 40, h: 30 }]);
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'shp', kind: 'image', shape: { kind: 'rect', x0: 0, y0: 0, x1: 30, y1: 20, color: [10, 20, 30], stroke: { width: 3, color: [9, 9, 9] } } }, imageSource: join(dir, 'a.png') },
      { op: 'addLayer', layer: { id: 'txt', kind: 'image', text: { content: 'Hi', font: 'sans-serif', size: 16, color: [0, 0, 0], align: 'left' } }, imageSource: join(dir, 'a.png') },
      { op: 'setSwatches', swatches: [
        { name: 'brand', colors: ['#ff4400', '#102030', '#0f8'] },
      ] },
      { op: 'paletteApply', id: 'shp', swatch: 'brand', index: 0, target: 'fill' },
      { op: 'paletteApply', id: 'shp', swatch: 'brand', index: 1, target: 'stroke' },
      { op: 'paletteApply', id: 'txt', swatch: 'brand', index: 2, target: 'text' },
    ]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.version, 12);
    const shp = m.layers.find((l: { id: string }) => l.id === 'shp');
    assert.deepEqual(shp.shape.color, [255, 68, 0]);
    assert.deepEqual(shp.shape.stroke.color, [16, 32, 48]);
    const txt = m.layers.find((l: { id: string }) => l.id === 'txt');
    assert.deepEqual(txt.text.color, [0, 255, 136]);
    // #rgb expands
    await applyOps(dir, [{ op: 'paletteApply', id: 'shp', swatch: 'brand', index: 2, target: 'fill' }]);
    const m2 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.deepEqual(m2.layers.find((l: { id: string }) => l.id === 'shp').shape.color, [0, 255, 136]);
    // errors: unknown swatch, bad index, missing spec
    await assert.rejects(() => applyOps(dir, [{ op: 'paletteApply', id: 'shp', swatch: 'nope', index: 0, target: 'fill' }]), /no swatch/);
    await assert.rejects(() => applyOps(dir, [{ op: 'paletteApply', id: 'shp', swatch: 'brand', index: 9, target: 'fill' }]), /index/);
    await applyOps(dir, [{ op: 'setSwatches', swatches: null }]);
    await assert.rejects(() => applyOps(dir, [{ op: 'paletteApply', id: 'shp', swatch: 'brand', index: 0, target: 'fill' }]), /no swatch/);
    await assert.rejects(() => applyOps(dir, [{ op: 'setSwatches', swatches: [{ name: 'bad', colors: ['red'] }] }]), /#rgb/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
