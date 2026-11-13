/**
 * faceTemplate — the Genesis north-star stages ①+② (measured-outline face
 * construction + value render as deterministic ops). The construction comes
 * from a real model photo measured on a labeled grid (tmp/grid-4x.png
 * method): silhouette is the measured curve, feature lines sit at the
 * measured fractions. The craft checks: the lines land at the measured
 * canon, sockets are darker than the forehead plane, light direction flips
 * the plane asymmetry, yaw shifts the feature block, the render is
 * byte-reproducible, and the op surface validates its spec.
 * Run: npx tsx test/face-template.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { drawFaceTemplate, renderHead, validateFaceSpec } from '../src/paint/facetemplate.js';

const W = 460;
const H = 620;
// measured canon (buildGeom): faceH = 0.72h, crown 0.28h
const faceH = 0.72 * H;
const yHairline = Math.round(0.28 * H); // 174
const yBrow = Math.round(yHairline + 0.24 * faceH); // 281
const yEyes = Math.round(yHairline + 0.37 * faceH); // 339
const yNose = Math.round(yHairline + 0.64 * faceH); // 460
const yMouth = Math.round(yHairline + 0.784 * faceH); // 524
const maxHalf = 0.343 * faceH; // 153
const eyeDX = Math.round(0.20 * 2 * maxHalf); // 61 — eye centers at 169/291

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

test('construction lines — measured lines inked at their canon rows', async () => {
  const d = await renderFrame('lines');
  const inkAt = (x: number, y: number): boolean => d[(y * W + x) * 4] < 200;
  // brow line at the measured 24% of faceH, spanning the face front
  assert.ok(inkAt(120, yBrow) && inkAt(340, yBrow), 'brow line spans the face');
  // center line from hairline down
  assert.ok(inkAt(230, yHairline + 20) && inkAt(230, 500), 'center line vertical');
  // nose base and mouth lines
  assert.ok(inkAt(230, yNose), 'nose base line');
  assert.ok(inkAt(230, yMouth) || inkAt(229, yMouth) || inkAt(231, yMouth), 'mouth line');
  // five-eye almonds at ±0.20·maxW
  assert.ok(inkAt(138, yEyes) || inkAt(139, yEyes) || inkAt(169, yEyes - 9) || inkAt(169, yEyes - 8), 'left eye almond');
  assert.ok(inkAt(322, yEyes) || inkAt(321, yEyes) || inkAt(291, yEyes - 9) || inkAt(291, yEyes - 8), 'right eye almond');
  // the measured silhouette has TWO boundaries at the hairline row: the
  // narrow face line (~0.63·maxHalf — the measured forehead) and the wide
  // hair line (~0.85·crest — the crown waves continuing down as curtains).
  // Scan the ink runs right of the center, past the hairline-arch guide
  // (the arch crosses this row near 0.4·maxHalf)
  const rowY = yHairline + 2;
  const runs: number[] = [];
  for (let x = 230 + Math.round(0.50 * maxHalf); x < W - 1; x++) {
    if (inkAt(x, rowY)) {
      let end = x;
      while (end < W - 1 && inkAt(end + 1, rowY)) end++;
      runs.push((x + end) / 2 - 230);
      x = end + 1;
    }
  }
  assert.ok(runs.length >= 2, `two boundaries at the hairline row (got ${runs.length}: ${runs.map(r => r.toFixed(0)).join(',')})`);
  assert.ok(runs[0] > 0.42 * maxHalf && runs[0] < 0.68 * maxHalf, `narrow face line at ${runs[0].toFixed(0)}px (maxHalf ${maxHalf})`);
  assert.ok(runs[runs.length - 1] > 0.85 * maxHalf, `wide hair line at ${runs[runs.length - 1].toFixed(0)}px`);
  // the hairline ARCH: ink where the arch curve crosses x=290
  assert.ok(inkAt(290, 176) || inkAt(290, 177) || inkAt(290, 178), 'hairline arch curve');
  // cheekbone peak (0.50 of faceH — the measured max row) is wide
  const peakY = Math.round(yHairline + 0.50 * faceH);
  const peakEdge = (() => {
    for (let x = W - 1; x > 230; x--) if (d[(peakY * W + x) * 4] < 200) return x;
    return 0;
  })();
  assert.ok(peakEdge - 230 > 0.90 * maxHalf, `cheek peak wide (${peakEdge - 230})`);
});

test('plane shading — sockets darker than the forehead, light flips the asymmetry', async () => {
  const leftLit = await renderFrame('planes', 0, 0);
  const rightLit = await renderFrame('planes', 0, 200);
  const lum = (d: Uint8ClampedArray, x: number, y: number): number => {
    const i = (y * W + x) * 4;
    return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  };
  // sockets sit under the brow line, forehead above it
  assert.ok(lum(leftLit, 169, 290) < lum(leftLit, 169, 230) - 8, 'socket darker than forehead');
  // temple: with light from the left, the left temple is lighter than the right
  const ltL = lum(leftLit, 100, 240);
  const ltR = lum(leftLit, 360, 240);
  assert.ok(ltL > ltR, `left-lit: left temple ${ltL} should be lighter than right ${ltR}`);
  // flipping the light flips the temples
  const rtL = lum(rightLit, 100, 240);
  const rtR = lum(rightLit, 360, 240);
  assert.ok(rtR > rtL, `right-lit: right temple ${rtR} should be lighter than left ${rtL}`);
});

test('yaw — the feature block shifts toward the turn direction', async () => {
  const front = await renderFrame('lines', 0);
  const turned = await renderFrame('lines', 0.6);
  const inkCentroid = (d: Uint8ClampedArray): number => {
    let sx = 0;
    let n = 0;
    for (let y = 325; y < 356; y++) {
      // x-window excludes the hair-silhouette columns (they barely move
      // with the turn and dilute the feature-block centroid)
      for (let x = 100; x < 360; x++) {
        if (d[(y * W + x) * 4] < 200) { sx += x; n++; }
      }
    }
    return n > 0 ? sx / n : 0;
  };
  const c0 = inkCentroid(front);
  const c1 = inkCentroid(turned);
  assert.ok(c1 > c0 + 8, `turning right shifts the feature ink centroid (${c0} → ${c1})`);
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
  const lc = lum(166, 388);
  const rc = lum(294, 388);
  assert.ok(lc > rc + 6, `left cheek ${lc.toFixed(0)} vs right ${rc.toFixed(0)}`);
  // a pure side light grazes the ridge crest (Lz=0 on a +z surface) — the
  // LEFT FLANK of the wedge catches it, the shadow flank only picks up the
  // weak fill: probe the lit flank vs the far flank
  assert.ok(lum(208, 400) > lum(244, 400) + 6, 'side light: the lit side of the nose brighter than the shadow side');
  const patchLum = (x0: number, y0: number): number => {
    let s = 0;
    for (let y = y0; y < y0 + 16; y++) {
      for (let x = x0; x < x0 + 28; x++) s += lum(x, y);
    }
    return s / (16 * 28);
  };
  assert.ok(patchLum(146, 286) < patchLum(146, 225) - 3, 'socket upper wall occluded vs forehead zone');
  // the forehead's lit side brighter than its shadow side
  assert.ok(lum(180, 230) > lum(280, 230), 'forehead lit side brighter than shadow side');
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
  // the shadow side swaps when the light flips (±115 stays inside the skin)
  assert.ok(lum(leftLit, 115, 250) > lum(rightLit, 115, 250), 'left-lit: left temple lighter');
  assert.ok(lum(rightLit, 345, 250) > lum(leftLit, 345, 250), 'right-lit: right temple lighter');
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
