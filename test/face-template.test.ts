/**
 * faceTemplate — the Genesis north-star stages ①+② (measured-outline face
 * construction + value render as deterministic ops). The construction comes
 * from a real model photo read on 6x crops: the hair is tucked behind the
 * ears, the full face outline temple→jaw is visible, the face is nearly as
 * wide as tall. Craft checks: lines land at the measured canon, sockets are
 * darker than the forehead plane, light direction flips the plane asymmetry,
 * yaw shifts the feature block, the render is byte-reproducible, and the op
 * surface validates its spec.
 * Run: npx tsx test/face-template.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { docToFit, fitToDoc, portraitOutlineSpec } from '../demo/portrait-frame.js';
import { buildGeom } from '../src/paint/facetemplate.js';
import { applyOps } from '../src/ops.js';
import { drawFaceTemplate, renderHead, validateFaceSpec, splineHalfAt } from '../src/paint/facetemplate.js';

test('portrait registration — crop origin, placed photo, measured axis and owner apex', async () => {
  const dir = 'demo/genesis-face/';
  const fit = JSON.parse(readFileSync(dir + 'face-fit.json', 'utf8'));
  const s = portraitOutlineSpec(fit, 1424, 1796);
  const g = buildGeom(s.w, s.h, 0, s.faceH, { ...s, rows: s.rowRatios });
  const full = await loadImage(dir + 'compare/images/real-id.png');
  const head = await loadImage(dir + 'compare/images/real-head.png');
  const ctx = createCanvas(head.width, head.height).getContext('2d');
  ctx.drawImage(full, 0, -20);
  const crop = ctx.getImageData(0, 0, head.width, head.height).data;
  ctx.drawImage(head, 0, 0);
  assert.deepEqual(crop, ctx.getImageData(0, 0, head.width, head.height).data);
  assert.deepEqual(fitToDoc(0, 0), [240, 160]);
  assert.deepEqual(docToFit(...fitToDoc(100.25, -4.5)), [100.25, -4.5]);
  assert.equal(g.fcx, 240 + 4 * fit.centerX);
  assert.equal(g.yEyes, 80 + 4 * (20 + fit.yHairline + fit.rows.eyes * fit.faceHpx));
  assert.equal(s.ownerFace?.faceTopF, fit.ownerFace.faceTopF);
  assert.equal(s.ownerFace?.faceBotF, fit.ownerFace.faceBotF);
  assert.deepEqual(s.hairBoundsPx, { top: 160, bottom: 80 + 4 * full.height - 1 });
});

const W = 640; // wide enough for the measured hair curtains (0.58·faceH) + the ear zone
const H = 620;
const CX = W / 2;
// measured canon (buildGeom): faceH = 0.78h, crown 0.22h, face nearly as
// wide as tall (maxHalf = 0.45·faceH)
const faceH = 0.785 * H;
const yHairline = Math.round(0.215 * H); // 133
const yBrow = Math.round(yHairline + 0.287 * faceH); // 273
const yEyes = Math.round(yHairline + 0.439 * faceH); // 351
const yNose = Math.round(yHairline + 0.695 * faceH); // 490
const yMouth = Math.round(yHairline + 0.773 * faceH); // 514
const maxHalf = 0.43 * faceH; // 191
const eyeDX = Math.round(0.206 * faceH); // 101 — eye centers at 179/379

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
  assert.deepEqual(validateFaceSpec({ w: 560, h: 620 }), { w: 560, h: 620, turn: 0, lightDeg: 0, mode: 'both', faceH: 0.785, maxHalfRatio: undefined, rowRatios: undefined, eyeOffset: undefined, outlineAnchors: undefined, ambient: 0.34, contrast: 1, elev: 38 });
  assert.throws(() => validateFaceSpec({ w: 560, h: 620, faceH: 0.3 }), /faceH/);
  assert.throws(() => validateFaceSpec({ w: 10, h: 620 }), /w must be/);
  assert.throws(() => validateFaceSpec({ w: 460, h: 620, turn: 2 }), /turn/);
  assert.throws(() => validateFaceSpec({ w: 460, h: 620, lightDeg: 360 }), /lightDeg/);
  assert.throws(() => validateFaceSpec({ w: 460, h: 620, mode: 'sketch' }), /mode/);
});

test('construction lines — measured lines inked at their canon rows', async () => {
  const d = await renderFrame('lines');
  const inkAt = (x: number, y: number): boolean => d[(y * W + x) * 4] < 200;
  // brow line at the measured 30% of faceH, spanning the face front
  assert.ok(inkAt(CX - 80, yBrow - 1) && inkAt(CX + 80, yBrow - 1), 'brow line spans the face');
  // center line from hairline down
  assert.ok(inkAt(CX, yHairline + 20) && inkAt(CX, 500), 'center line vertical');
  // nose base and mouth lines
  assert.ok(inkAt(CX, yNose), 'nose base line');
  assert.ok(inkAt(CX, yMouth) || inkAt(CX - 1, yMouth) || inkAt(CX + 1, yMouth), 'mouth line');
  // five-eye almonds at ±0.24·maxW
  assert.ok(inkAt(CX - 148, yEyes) || inkAt(CX - 147, yEyes) || inkAt(CX - 105, yEyes - 10) || inkAt(CX - 105, yEyes - 9), 'left eye almond');
  assert.ok(inkAt(CX + 148, yEyes) || inkAt(CX + 147, yEyes) || inkAt(CX + 105, yEyes - 10) || inkAt(CX + 105, yEyes - 9), 'right eye almond');
  // the hairline row: the face edge sits at ~0.86·maxHalf with the hair rim
  // just beyond it (the hair is tucked BEHIND — no curtain snap-in)
  const rowY = yHairline + 2;
  const runs: number[] = [];
  // the calibrated forehead arch is a WIDE dome (~0.46·maxHalf at the top)
  for (let x = CX + Math.round(0.30 * maxHalf); x < W - 1; x++) {
    if (inkAt(x, rowY)) {
      let end = x;
      while (end < W - 1 && inkAt(end + 1, rowY)) end++;
      runs.push((x + end) / 2 - CX);
      x = end + 1;
    }
  }
  assert.ok(runs.length >= 1, `face+hair boundary at the hairline row (got ${runs.length})`);
  assert.ok(runs[0] > 0.28 * maxHalf && runs[0] < 0.60 * maxHalf, `wide arch top at ${runs[0].toFixed(0)}px (maxHalf ${maxHalf.toFixed(0)})`);
  // the hairline ARCH: the exposed forehead is a wide dome — the arch guide
  // hugs the hairline row near the center (archY(290) ≈ yHairline)
  // the wide arch hugs the hairline row across the forehead opening
  // (the bezier-smoothed guide may sit 1-2 rows off the raw hairlineYAt)
  let archInk = false;
  for (let dy = -3; dy <= 5; dy++) if (inkAt(CX + 60, yHairline + dy)) { archInk = true; break; }
  assert.ok(archInk, 'hairline arch curve');
  // cheekbone peak (0.55 of faceH — the measured max row) is wide
  const peakY = Math.round(yHairline + 0.55 * faceH);
  const peakEdge = (() => {
    for (let x = W - 1; x > CX; x--) if (d[(peakY * W + x) * 4] < 200) return x;
    return 0;
  })();
  assert.ok(peakEdge - CX > 0.90 * maxHalf, `cheek peak wide (${peakEdge - CX})`);
  // the HAIR curtain rides well past the face edge at the ear row —
  // measured on the photo (dark-pixel scan): ≈0.58·faceH = 1.35·maxHalf
  const earY = Math.round(yHairline + 0.63 * faceH);
  const curtainEdge = (() => {
    let mx = 0;
    for (let y = earY - 2; y < earY + 7; y++) {
      for (let x = W - 1; x > CX; x--) {
        if (d[(y * W + x) * 4] < 200) { if (x > mx) mx = x; break; }
      }
    }
    return mx;
  })();
  assert.ok(curtainEdge - CX > 1.25 * maxHalf && curtainEdge - CX < 1.50 * maxHalf,
    `hair curtain at the measured 0.58·faceH band (${curtainEdge - CX}, maxHalf ${maxHalf.toFixed(0)})`);
});

test('plane shading — sockets darker than the forehead, light flips the asymmetry', async () => {
  const leftLit = await renderFrame('planes', 0, 0);
  const rightLit = await renderFrame('planes', 0, 200);
  const lum = (d: Uint8ClampedArray, x: number, y: number): number => {
    const i = (y * W + x) * 4;
    return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  };
  // sockets sit under the brow line, forehead above it
  assert.ok(lum(leftLit, CX - 111, 320) < lum(leftLit, CX - 111, 240) - 8, 'socket darker than forehead');
  // temple: with light from the left, the left temple is lighter than the right
  const mhNew = 0.464 * faceH;
  const temX = Math.round(0.72 * mhNew);
  const temY = Math.round(yHairline + 0.12 * faceH);
  const ltL = lum(leftLit, CX - temX, temY);
  const ltR = lum(leftLit, CX + temX, temY);
  assert.ok(ltL > ltR, `left-lit: left temple ${ltL} should be lighter than right ${ltR}`);
  // flipping the light flips the temples
  const rtL = lum(rightLit, CX - temX, temY);
  const rtR = lum(rightLit, CX + temX, temY);
  assert.ok(rtR > rtL, `right-lit: right temple ${rtR} should be lighter than left ${rtL}`);
});

test('yaw — the far-side eye sweeps toward the turn direction', async () => {
  const front = await renderFrame('lines', 0);
  const turned = await renderFrame('lines', 0.6);
  // yaw foreshortening: the FAR eye compresses toward the center, the NEAR
  // eye rides with the shifted feature block — track the near (right)
  // eye's upper-arc outer tip above the eye-line guide row
  const outerEdge = (d: Uint8ClampedArray): number => {
    let mx = 0;
    for (let y = yEyes - 12; y < yEyes - 5; y++) {
      for (let x = CX + 40; x < CX + 160; x++) {
        if (d[(y * W + x) * 4] < 200 && x > mx) mx = x;
      }
    }
    return mx;
  };
  const e0 = outerEdge(front);
  const e1 = outerEdge(turned);
  assert.ok(e1 > e0 + 6, `the near eye rides toward the turn (${e0} → ${e1})`);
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

test('value render — light side brighter, nose flank lit, socket occluded', async () => {
  const d = await renderFrame('render', 0, 0);
  const lum = (x: number, y: number): number => {
    const i = (y * W + x) * 4;
    return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  };
  // light from the viewer's left (lightDeg 0): the left cheek mound FLANK
  // is brighter than the right (the apexes are flat — probe the slopes)
  const lc = lum(CX - 150, 388);
  const rc = lum(CX + 50, 388);
  assert.ok(lc > rc + 6, `left cheek flank ${lc.toFixed(0)} vs right ${rc.toFixed(0)}`);
  // a pure side light grazes the ridge crest — the lit LEFT FLANK of the
  // nose wedge carries the highlight, the far flank only picks up the fill
  assert.ok(lum(CX - 22, 420) > lum(CX + 14, 420) + 6, 'side light: the lit side of the nose brighter than the shadow side');
  // the socket DIP darkens its upper wall (the clean pipeline keeps the
  // shading gentle — the dip band sits ~8 luma under the forehead above it)
  const patchLum = (x0: number, y0: number, rows: number): number => {
    let s = 0;
    for (let y = y0; y < y0 + rows; y++) {
      for (let x = x0; x < x0 + 28; x++) s += lum(x, y);
    }
    return s / (rows * 28);
  };
  assert.ok(patchLum(CX - 134, 285, 10) < patchLum(CX - 134, 245, 10) - 4, 'socket upper wall occluded vs forehead zone');
  // the forehead's lit side brighter than its shadow side
  assert.ok(lum(CX - 100, 240) > lum(CX, 240), 'forehead lit side brighter than shadow side');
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
  assert.ok(lum(leftLit, CX - 140, 250) > lum(rightLit, CX - 140, 250), 'left-lit: left temple lighter');
  assert.ok(lum(rightLit, CX + 140, 250) > lum(leftLit, CX + 140, 250), 'right-lit: right temple lighter');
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

test('T23 stage ④: the light dials each move the render deterministically', () => {
  const W = 160, H = 200; // 64..4000 the op window; renderHead itself takes ints
  void W;
  const spec = validateFaceSpec({ faceH: 0.8, turn: 0, lightDeg: 0, w: W, h: H });
  const render = (over: Record<string, number>): Uint8ClampedArray => {
    const px = new Uint8ClampedArray(W * H * 4);
    renderHead(px, W, H, { ...spec, ...over });
    return px;
  };
  const base = render({});
  // determinism: the same spec renders byte-identically
  const again = render({});
  let same = 0;
  for (let i = 0; i < base.length; i++) if (base[i] === again[i]) same++;
  assert.equal(same, base.length, 'the render is byte-reproducible');
  // each dial changes the bytes
  for (const [name, over] of [
    ['lightDeg', { lightDeg: 45 }],
    ['ambient', { ambient: 0.5 }],
    ['contrast', { contrast: 1.4 }],
    ['elev', { elev: 65 }],
  ] as Array<[string, Record<string, number>]>) {
    const d = render(over);
    let diff = 0;
    for (let i = 0; i < base.length; i += 4) {
      if (Math.abs(base[i] - d[i]) > 2) diff++;
    }
    assert.ok(diff > 20, `${name} moves the render (${diff} px changed)`);
  }
});

test('splineHalfAt — the measured outline spline never bulges inside a monotone taper', () => {
  // the owner's wave was the SPLINE, not the measurement: Catmull–Rom
  // tangents overshot the steep jaw taper (17 sampled rows rose outward
  // mid-descent). PCHIP must keep a monotone anchor run monotone — uneven
  // spacing and the near-vertical closure anchor included.
  const jaw: Array<[number, number]> = [
    [0.58, 0.920], [0.63, 0.845], [0.68, 0.716], [0.73, 0.661], [0.79, 0.655],
    [0.85, 0.506], [0.92, 0.477], [0.98, 0.466], [1.0, 0.12],
  ];
  let bad = 0;
  let prev = splineHalfAt(jaw, 0.58);
  for (let t = 0.5805; t < 1.0; t += 0.001) {
    const v = splineHalfAt(jaw, t);
    if (v > prev + 1e-6) bad++;
    prev = v;
  }
  assert.equal(bad, 0, `monotone descent stayed monotone (${bad} rising rows)`);
  // and the same holds for a monotone RISE (the temple run)
  const temple: Array<[number, number]> = [[0, 0.302], [0.05, 0.422], [0.11, 0.513], [0.18, 0.608], [0.24, 0.672], [0.31, 0.754]];
  let badRise = 0;
  let prevR = splineHalfAt(temple, 0);
  for (let t = 0.001; t <= 0.31; t += 0.001) {
    const v = splineHalfAt(temple, t);
    if (v < prevR - 1e-6) badRise++;
    prevR = v;
  }
  assert.equal(badRise, 0, `monotone ascent stayed monotone (${badRise} falling rows)`);
});
