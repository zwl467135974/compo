/**
 * genesis-face-paint-strokes — 完整闭环：拟合底图 + 规划笔画 → 笔画数据化
 * → 原生引擎物化 → 合成渲染 → 探针验证。输出 demo/genesis-face/painted-strokes.png
 *
 * 渲染在原生 3x（708×489）进行：scaleFit 把拟合参数缩放到目标分辨率，
 * 规划器全部长度都是 faceH 比例——同一参数在任何分辨率画出同一张脸。
 * （1x 渲染再 3x 放大 = 整张糊掉——第一版踩过的坑。）
 *
 * Run: npx tsx scripts/genesis-face-paint-strokes.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { renderHead } from '../src/paint/facetemplate.js';
import { scaleFit, planStrokesForFace, faceDetailRender, headSpecFromFit, planBoundarySoften, type FaceFitData } from '../src/paint/face-fit.js';

const W = 236, H = 163; // the head box (photo rows 20..183)
const S = 3; // native render scale
const W3 = W * S, H3 = H * S;
const fit1 = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8')) as FaceFitData;
const fit = scaleFit(fit1, W3, H3);

// 1. the fitted base at NATIVE 3x (renderHead fit mode × the scaled params —
//    including the MEASURED silhouette tables, so the face is this person's)
const baseCv = createCanvas(W3, H3);
const bid = baseCv.getContext('2d').getImageData(0, 0, W3, H3);
renderHead(bid.data, W3, H3, {
  w: W3, h: H3, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62,
  ...headSpecFromFit(fit),
});
// LOCAL HIGH-RESOLUTION REPAINT: ears + mouth + nose re-rendered at 9× and
// box-averaged back — sub-pixel-smooth exactly where the features are
faceDetailRender(bid.data, W3, H3, fit1, ['earL', 'earR', 'mouth', 'nose'], 9);
baseCv.getContext('2d').putImageData(bid, 0, 0);
const basePng = baseCv.toBuffer('image/png');

// 2. plan the strokes at the same scale — plain strands carry the texture,
//    LOCKS add the accent clumps (one tone per lock, 3-5 strands, some
//    forking); the planner lengths are faceH fractions, so the identical
//    plan scales to any resolution
const plan = planStrokesForFace(fit, 20261117, { hairStrands: 64, hairLocks: 12, flyaways: 12 });
console.log(`planned ${plan.length} strokes (64 strands + 12 locks) @${W3}×${H3}`);

// 3. execute: base image + blank paint layer + addStrokes (the records
//    materialize through the native v2 core — the same engine a human's
//    brush runs)
const dir = mkdtempSync(join(tmpdir(), 'compo-paint-strokes-'));
try {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 13, canvas: { width: W3, height: H3 }, layers: [],
  }));
  writeFileSync(join(dir, 'images', 'base.png'), basePng);
  // the boundary soften pass (v16): blur records walking the MEASURED
  // silhouette edges — the crisp paint edge gains the reference's
  // soft-focus read; the records persist on the layer as data
  const soften = planBoundarySoften(fit);
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'base', kind: 'image' }, imageSource: join(dir, 'images', 'base.png') } as never,
    { op: 'addLayer', layer: { id: 'paint', kind: 'image', name: 'strokes' } },
    { op: 'addStrokes', id: 'paint', strokes: plan as never },
    // the boundary lives on the BASE (the fitted render) — soften there
    { op: 'convStrokes', id: 'base', strokes: soften as never },
  ]);
  writeFileSync('demo/genesis-face/paint-plan.json', JSON.stringify(plan));
  const out = await renderProjectPng(loadProject(dir));
  writeFileSync('demo/genesis-face/painted-strokes.png', out); // native 3x — no upscale pass

  // the strokes layer alone, on the cream ground
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const pl = m.layers.find((l: { id: string }) => l.id === 'paint');
  const inkImg = await loadImage(join(dir, pl.imageFile));
  const solo = createCanvas(W3, H3);
  const sctx = solo.getContext('2d');
  const paper = fit.paper ?? [246, 243, 238];
  sctx.fillStyle = `rgb(${paper[0]},${paper[1]},${paper[2]})`;
  sctx.fillRect(0, 0, W3, H3);
  sctx.drawImage(inkImg, 0, 0, W3, H3);
  writeFileSync('demo/genesis-face/painted-strokes-solo.png', solo.toBuffer('image/png'));

  // 4. gate: the stroke records on the layer + ink present (native res)
  console.log(`stroke records on layer: ${pl.strokes?.length ?? 0}`);
  const c2 = createCanvas(W3, H3); c2.getContext('2d').drawImage(inkImg, 0, 0);
  const d = c2.getContext('2d').getImageData(0, 0, W3, H3).data;
  let inkN = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 20) inkN++;
  console.log(`ink coverage: ${(inkN / (W3 * H3) * 100).toFixed(1)}% of the canvas`);
  const ok = inkN / (W3 * H3) > 0.06;
  console.log(ok ? 'PAINT-STROKES GATE GREEN' : 'PAINT-STROKES GATE FAIL');
  if (!ok) process.exit(1);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
