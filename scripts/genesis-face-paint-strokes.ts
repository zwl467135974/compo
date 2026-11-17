/**
 * genesis-face-paint-strokes — 完整闭环：拟合底图 + 规划笔画 → 笔画数据化
 * → 原生引擎物化 → 合成渲染 → 探针验证。输出 demo/genesis-face/painted-strokes.png
 *
 * Run: npx tsx scripts/genesis-face-paint-strokes.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir, } from 'node:os';
import { join, resolve } from 'node:path';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { renderHead } from '../src/paint/facetemplate.js';
import { buildGeom } from '../src/paint/facetemplate.js';
import { StrokePlanner } from '../src/paint/stroke-planner.js';

const W = 236, H = 163;
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const field = JSON.parse(readFileSync('demo/genesis-face/face-field.json', 'utf8'));
const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));

// 1. the fitted base (renderHead fit mode)
const baseCv = createCanvas(W, H);
const bctx = baseCv.getContext('2d');
const bid = bctx.getImageData(0, 0, W, H);
renderHead(bid.data, W, H, { w: W, h: H, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62, faceH: 0.761, rowRatios: { brow: 0.283, eyes: 0.398, noseBase: 0.659, mouth: 0.754 }, eyeOffset: fit.eyeOffset, fit: { skin: fit.skin, hair: fit.hair, grid: { cell: fit.gcell, cols: fit.gcols, rows: fit.grows, mult: fit.mult } } });
bctx.putImageData(bid, 0, 0);
const basePng = baseCv.toBuffer('image/png');

// 2. plan the strokes
const g = buildGeom(W, H, 0, 0.761, { rows: { brow: 0.283, eyes: 0.398, noseBase: 0.659, mouth: 0.754 }, eyeOffset: fit.eyeOffset });
const planner = new StrokePlanner({
  W, H, fcx: g.fcx, yHairline: g.yHairline, faceH: g.faceH, yChin: g.yChin,
  faceHalf: (y, side) => g.faceHalfAt(y, side),
  hairHalf: (y, side) => g.halfAt(y, side),
  partX: g.fcx, earTop: g.earTop, earBot: g.earBot, earOut: g.earOut,
  eyeDX: g.eyeDX, eyeYL: g.eyeYL, eyeYR: g.eyeYR, eyeHW: g.eyeHW,
  EH: 0.05 * g.faceH, yBrow: g.yBrow, yMouth: g.yMouth, mouthHW: g.mouthHW,
  yNose: g.yNose, noseHW: g.noseHW, yEyes: g.yEyes,
}, field, {
  hair: fit.hair,
  skin: { lit: fit.skin.lit, mid: fit.skin.mid, shadow: fit.skin.shadow },
  brow: [116, 92, 78],
  lip: { up: [224, 170, 158], lo: [219, 106, 112] },
}, 20261117);
const plan = planner.planAll();
console.log(`planned ${plan.length} strokes`);

// 3. execute: base image + blank paint layer + addStrokes (P1.4 materializes
// the records through the native v2 core — the same engine a human's
// brush runs)
const dir = mkdtempSync(join(tmpdir(), 'compo-paint-strokes-'));
try {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 13, canvas: { width: W, height: H }, layers: [],
  }));
  writeFileSync(join(dir, 'images', 'base.png'), basePng);
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'base', kind: 'image' }, imageSource: join(dir, 'images', 'base.png') } as never,
    { op: 'addLayer', layer: { id: 'paint', kind: 'image', name: 'strokes' } },
    { op: 'addStrokes', id: 'paint', strokes: plan as never },
  ]);
  writeFileSync('demo/genesis-face/paint-plan.json', JSON.stringify(plan));
  const out = await renderProjectPng(loadProject(dir));
  writeFileSync('demo/genesis-face/painted-strokes.png', out);

  // solo at 3x
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const pl = m.layers.find((l: { id: string }) => l.id === 'paint');
  const inkImg = await loadImage(join(dir, pl.imageFile));
  const solo = createCanvas(W * 3, H * 3);
  const sctx = solo.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.fillStyle = '#f6f3ee';
  sctx.fillRect(0, 0, W * 3, H * 3);
  sctx.drawImage(inkImg, 0, 0, W * 3, H * 3);
  writeFileSync('demo/genesis-face/painted-strokes-solo.png', solo.toBuffer('image/png'));

  // composite at 3x
  const comp = createCanvas(W * 3, H * 3);
  const cctx = comp.getContext('2d');
  cctx.imageSmoothingEnabled = true;
  const cimg = await loadImage(out);
  cctx.drawImage(cimg, 0, 0, W * 3, H * 3);
  writeFileSync('demo/genesis-face/painted-strokes.png', comp.toBuffer('image/png'));

  // 4. gate: the stroke records replayed (records on the layer) + ink present
  console.log(`stroke records on layer: ${pl.strokes?.length ?? 0}`);
  const c2 = createCanvas(W, H); c2.getContext('2d').drawImage(inkImg, 0, 0); const d = c2.getContext('2d').getImageData(0, 0, W, H).data;
  let inkN = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 20) inkN++;
  console.log(`ink coverage: ${(inkN / (W * H) * 100).toFixed(1)}% of the canvas`);
  const ok = inkN / (W * H) > 0.06;
  console.log(ok ? 'PAINT-STROKES GATE GREEN' : 'PAINT-STROKES GATE FAIL');
  if (!ok) process.exit(1);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
