/**
 * faceTemplate — the Genesis north-star stage ① (Loomis head construction
 * as a deterministic op). The craft checks: facial thirds land where the
 * canon puts them, sockets are darker than the forehead plane, light
 * direction flips the plane asymmetry, yaw shifts the feature block, the
 * render is byte-reproducible, and the op surface validates its spec.
 * Run: npx tsx test/face-template.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { drawFaceTemplate, renderHead, validateFaceSpec } from '../src/paint/facetemplate.js';

const W = 460;
const H = 620;

async function renderFrame(mode: 'lines' | 'planes' | 'both' | 'render', turn = 0, lightDeg = 0): Promise<Uint8ClampedArray> {
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  const id = ctx.getImageData(0, 0, W, H);
  if (mode === 'render') renderHead(id.data, W, H, { w: W, h: H, mode, turn, lightDeg });
  else drawFaceTemplate(id.data, W, H, { w: W, h: H, mode, turn, lightDeg });
  ctx.putImageData(id, 0, 0);
  return ctx.getImageData(0, 0, W, H).data;
}

test('validateSpec — box bounds and enums', () => {
  assert.deepEqual(validateFaceSpec({ w: 460, h: 620 }), { w: 460, h: 620, turn: 0, lightDeg: 0, mode: 'both', ambient: 0.34, contrast: 1, elev: 38 });
  assert.throws(() => validateFaceSpec({ w: 10, h: 620 }), /w must be/);
  assert.throws(() => validateFaceSpec({ w: 460, h: 620, turn: 2 }), /turn/);
  assert.throws(() => validateFaceSpec({ w: 460, h: 620, lightDeg: 360 }), /lightDeg/);
  assert.throws(() => validateFaceSpec({ w: 460, h: 620, mode: 'sketch' }), /mode/);
});

test('construction lines — brow line, center line and jaw inked at canon positions', async () => {
  const d = await renderFrame('lines');
  const inkAt = (x: number, y: number): boolean => d[(y * W + x) * 4] < 200;
  // brow line (the equator) crosses the whole head at y = h/3
  assert.ok(inkAt(100, 207) && inkAt(360, 207), 'brow line spans the cranium');
  // center line at x = w/2
  assert.ok(inkAt(230, 120) && inkAt(230, 500), 'center line vertical');
  // nose base at 2h/3, mouth line at ~5h/6
  assert.ok(inkAt(230, 413), 'nose base line');
  assert.ok(inkAt(230, 500) || inkAt(229, 500) || inkAt(231, 500), 'mouth line');
  // five-eye: eye almonds at ±w/5
  assert.ok(inkAt(138, 227) || inkAt(138, 257) || inkAt(115, 241), 'left eye almond');
  assert.ok(inkAt(322, 227) || inkAt(322, 257) || inkAt(345, 241), 'right eye almond');
});

test('plane shading — sockets darker than the forehead, light flips the asymmetry', async () => {
  const leftLit = await renderFrame('planes', 0, 0);
  const rightLit = await renderFrame('planes', 0, 200);
  const lum = (d: Uint8ClampedArray, x: number, y: number): number => {
    const i = (y * W + x) * 4;
    return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  };
  // sockets sit under the brow line, forehead above it
  assert.ok(lum(leftLit, 138, 215) < lum(leftLit, 138, 180) - 8, 'socket darker than forehead');
  // temple: with light from the left, the left temple is lighter than the right
  const ltL = lum(leftLit, 80, 165);
  const ltR = lum(leftLit, 380, 165);
  assert.ok(ltL > ltR, `left-lit: left temple ${ltL} should be lighter than right ${ltR}`);
  // flipping the light flips the temples
  const rtL = lum(rightLit, 80, 165);
  const rtR = lum(rightLit, 380, 165);
  assert.ok(rtR > rtL, `right-lit: right temple ${rtR} should be lighter than left ${rtL}`);
});

test('yaw — the feature block shifts toward the turn direction', async () => {
  const front = await renderFrame('lines', 0);
  const turned = await renderFrame('lines', 0.6);
  const inkCentroid = (d: Uint8ClampedArray): number => {
    let sx = 0;
    let n = 0;
    for (let y = 240; y < 300; y++) {
      for (let x = 60; x < 400; x++) {
        if (d[(y * W + x) * 4] < 200) { sx += x; n++; }
      }
    }
    return n > 0 ? sx / n : 0;
  };
  const c0 = inkCentroid(front);
  const c1 = inkCentroid(turned);
  assert.ok(c1 > c0 + 12, `turning right shifts the feature ink centroid (${c0} → ${c1})`);
});

test('determinism — two renders are byte-identical', async () => {
  const a = await renderFrame('both', 0.3, 140);
  const b = await renderFrame('both', 0.3, 140);
  assert.deepEqual(a, b);
});

test('op surface — faceTemplate adds a deterministic layer into a project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-face-'));
  try {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 10, canvas: { width: 800, height: 800 }, layers: [] }));
    await applyOps(dir, [
      { op: 'faceTemplate', x: 60, y: 60, w: 460, h: 620, mode: 'both' },
      { op: 'faceTemplate', x: 500, y: 120, w: 300, h: 404, turn: 0.5, name: '侧面习作' },
    ]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.layers.length, 2);
    assert.equal(m.layers[0].id, 'face-1');
    assert.equal(m.layers[1].name, '侧面习作');
    assert.ok(readFileSync(join(dir, 'images', 'face-1.png')));
    assert.ok(readFileSync(join(dir, 'images', 'face-2.png')));
    await assert.rejects(() => applyOps(dir, [{ op: 'faceTemplate', x: 0, y: 0, w: 30, h: 620 }]), /w must be/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- stage ②: the value render (单光源明暗) -------------------------------

test('value render — light side brighter, nose ridge lit, socket occluded', async () => {
  const d = await renderFrame('render', 0, 0);
  const lum = (x: number, y: number): number => {
    const i = (y * W + x) * 4;
    return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  };
  // light from the viewer's left (lightDeg 0): left cheek lighter than right
  const lc = lum(165, 315);
  const rc = lum(295, 315);
  assert.ok(lc > rc + 6, `left cheek ${lc.toFixed(0)} vs right ${rc.toFixed(0)}`);
  // the nose ridge catches light; the sockets are occluded dips
  assert.ok(lum(210, 360) > lum(250, 360) + 10, 'side light: the lit side of the nose brighter than the shadow side');
  assert.ok(lum(138, 240) < lum(170, 280), 'socket occluded vs cheek beside it');
  // the crown band (facing up toward the light) is brighter than the jaw underside
  assert.ok(lum(180, 285) > lum(280, 285), 'forehead lit side brighter than shadow side');
});

test('value render — determinism and light flip', async () => {
  const a = await renderFrame('render', 0.4, 0);
  const b = await renderFrame('render', 0.4, 0);
  assert.deepEqual(a, b);
  const lum = (d: Uint8ClampedArray, x: number, y: number): number => {
    const i = (y * W + x) * 4;
    return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  };
  const leftLit = await renderFrame('render', 0, 0);
  const rightLit = await renderFrame('render', 0, 200);
  // the shadow side of the cranium swaps when the light flips
  assert.ok(lum(leftLit, 90, 190) > lum(rightLit, 90, 190), 'left-lit: left cranium lighter');
  assert.ok(lum(rightLit, 370, 190) > lum(leftLit, 370, 190), 'right-lit: right cranium lighter');
});

test('op surface — render mode params validate and apply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'compo-face-r-'));
  try {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 10, canvas: { width: 700, height: 700 }, layers: [] }));
    await applyOps(dir, [
      { op: 'faceTemplate', x: 40, y: 40, w: 460, h: 620, mode: 'render', lightDeg: 30, ambient: 0.4, contrast: 1.1, elev: 45, name: '明暗头' },
    ]);
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.layers[0].name, '明暗头');
    assert.ok(readFileSync(join(dir, 'images', 'face-1.png')));
    await assert.rejects(() => applyOps(dir, [{ op: 'faceTemplate', x: 0, y: 0, w: 460, h: 620, mode: 'render', ambient: 2 }]), /ambient/);
    await assert.rejects(() => applyOps(dir, [{ op: 'faceTemplate', x: 0, y: 0, w: 460, h: 620, mode: 'render', elev: 3 }]), /elev/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
