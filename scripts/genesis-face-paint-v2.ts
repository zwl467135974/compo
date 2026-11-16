/**
 * genesis-face-paint-v2 — the Genesis face line consuming the NEW paint
 * engine (P4.3): the measured geometry (buildGeom — the owner-validated
 * canon) generates v2 brush strokes (pressure-tapered, real line quality —
 * the C5 verdict's "pen-tool lines" through the field-knight forwarder),
 * painted onto the photo for the overlay discipline.
 *
 * Run: npx tsx scripts/genesis-face-paint-v2.ts
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { buildGeom, bezThrough, bezEval } from '../src/paint/facetemplate.js';
type BPt = [number, number];

const photoPath = 'demo/genesis-face/compare/images/real-id.png';
const outDir = 'demo/genesis-face';
const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));
const dt = reading.derivedTemplate;

// the head box the owner validated on the overlay: hair top y=20 → chin 183
const W = 236, H = 163, Y0 = 20;
const g = buildGeom(W, H, 0, dt.faceHRatio, { rows: dt.rows });
const { fcx, maxHalf: mh, faceH, yHairline, yBrow, yEyes, yNose, yMouth, yChin, eyeDX, eyeHW, noseHW, mouthHW } = g;

// ---- stroke paths from the measured geometry (doc px = photo px) ----------
type Pt = { x: number; y: number; pressure: number };
/** bezier-smooth the anchors (C5's pen-tool curves) into a dense polyline,
 *  then pressure-taper (soft in/out, full pressure through the body) */
function tapered(pts: BPt[]): Pt[] {
  const dense = pts.length >= 3 ? bezEval(bezThrough(pts as BPt[]), 12) : pts;
  const out: Pt[] = [];
  const n = dense.length;
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1);
    // ease in over the first 12%, ease out over the last 18%
    const p = t < 0.12 ? 0.25 + 0.75 * (t / 0.12) : t > 0.82 ? 1 - 0.85 * ((t - 0.82) / 0.18) : 1;
    out.push({ x: dense[i][0], y: dense[i][1] - Y0, pressure: Math.max(0.12, p) });
  }
  return out;
}
/** bezThrough-style smooth walk along the canon half-width curve */
function outlinePts(side: 1 | -1): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const N = 22;
  for (let i = 0; i <= N; i++) {
    const y = yHairline + (i / N) * (yChin - 2 - yHairline);
    pts.push([fcx + side * g.faceHalfAt(y, side), y]);
  }
  return pts;
}
function hairPts(side: 1 | -1): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  // dense through the crown (the dome lives in the first 0.28·faceH) —
  // sparse samples cut the apex into a rope
  for (let i = 0; i <= 10; i++) {
    const y = yHairline - 0.30 * faceH + (i / 10) * 0.30 * faceH;
    pts.push([fcx + side * g.halfAt(y, side), y]);
  }
  const N = 16;
  for (let i = 1; i <= N; i++) {
    const y = yHairline + (i / N) * (yChin - 2 - yHairline);
    pts.push([fcx + side * g.halfAt(y, side), y]);
  }
  return pts;
}
function almondPts(s: 1 | -1): Array<[number, number]> {
  const ex = g.sideX(s, eyeDX);
  const EH = 0.05 * faceH;
  const pts: Array<[number, number]> = [];
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const u = -1 + (2 * i) / N;
    const arc = Math.pow(Math.sqrt(Math.max(0, 1 - u * u)), s * u > 0 ? 1.25 : 0.8);
    pts.push([ex + u * eyeHW, yEyes - EH * arc * (u < 0 ? 0.9 : 1)]);
  }
  for (let i = N - 1; i >= 0; i--) {
    const u = -1 + (2 * i) / N;
    const arc = Math.pow(Math.sqrt(Math.max(0, 1 - u * u)), s * u > 0 ? 1.25 : 0.8);
    pts.push([ex + u * eyeHW, yEyes + EH * 0.55 * arc]);
  }
  return pts;
}

const INK = [42, 38, 34];
const stroke = (points: Pt[], size: number, seed: number, flow = 0.9) => ({
  op: 'strokePath' as const, id: 'ink', record: true, seed, target: 'pixels' as const,
  brush: { size, hardness: 0.85, color: INK, flow, opacity: 0.9, pressure_size: true, pressure_opacity: true, spacing: 0.03 },
  points,
});
const guide = (points: Pt[], seed: number) => ({
  ...stroke(points, 3, seed, 0.5),
  brush: { size: 2.5, hardness: 1, color: [110, 120, 135], flow: 0.55, opacity: 0.5, spacing: 0.04 },
});

const ops: Array<Record<string, unknown>> = [];
// ① the master's first lines: the head silhouette (hair mass) + the face
// outline — two curves, one per side
ops.push(stroke(tapered(hairPts(-1)), 9, 101));
ops.push(stroke(tapered(hairPts(1)), 9, 102));
ops.push(stroke(tapered(outlinePts(-1)), 7, 103));
ops.push(stroke(tapered(outlinePts(1)), 7, 104));
// the hairline arch (forehead opening)
{
  const arch: Array<[number, number]> = [];
  for (let i = 0; i <= 12; i++) {
    const x = fcx + (-0.62 + (1.24 * i) / 12) * mh;
    arch.push([x, g.hairlineYAt(x)]);
  }
  ops.push(stroke(tapered(arch), 6, 105));
}
// ② the guides at the measured rows (light construction)
ops.push(guide(tapered([[fcx - g.faceHalfAt(yBrow, -1) * 0.95, yBrow], [fcx + g.faceHalfAt(yBrow, 1) * 0.95, yBrow]]), 201));
ops.push(guide(tapered([[fcx - g.faceHalfAt(yEyes, -1) * 0.9, yEyes], [fcx + g.faceHalfAt(yEyes, 1) * 0.9, yEyes]]), 202));
ops.push(guide(tapered([[fcx - noseHW, yNose], [fcx + noseHW, yNose]]), 203));
ops.push(guide(tapered([[fcx - mouthHW * 1.6, yMouth], [fcx + mouthHW * 1.6, yMouth]]), 204));
ops.push(guide(tapered([[fcx, yHairline + 2], [fcx, yChin - 3]]), 205));
// ③ the five-eye almonds
ops.push(stroke(tapered(almondPts(-1)), 3.5, 301));
ops.push(stroke(tapered(almondPts(1)), 3.5, 302));
// ④ the nose wedge sides + base
ops.push(stroke(tapered([[fcx - noseHW * 0.5, yEyes + 0.02 * faceH], [fcx - noseHW, yNose]]), 4, 303));
ops.push(stroke(tapered([[fcx + noseHW * 0.5, yEyes + 0.02 * faceH], [fcx + noseHW, yNose]]), 4, 304));
// ⑤ the mouth (a gentle parting curve, corners up)
ops.push(stroke(tapered([[fcx - mouthHW, yMouth + 1], [fcx - mouthHW * 0.4, yMouth - 1], [fcx, yMouth], [fcx + mouthHW * 0.4, yMouth - 1], [fcx + mouthHW, yMouth + 1]]), 3.5, 305));
// ⑥ the brows (long soft arcs, thicker inner half — pressure carries it)
for (const s of [-1, 1] as const) {
  const bx = g.sideX(s, eyeDX);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= 10; i++) {
    const bu = -1 + (2 * i) / 10;
    const lens = 1 - bu * bu * 0.7;
    const yy = yBrow - 0.012 * faceH - 0.022 * faceH * lens + (s * bu < 0 ? 0.006 * faceH : 0);
    pts.push([bx + bu * 0.30 * mh, yy]);
  }
  ops.push(stroke(tapered(pts), 4, 306 + (s + 1) / 2));
}

// ---- paint: photo base + the ink layer (55% — the overlay discipline) -----
const dir = mkdtempSync(join(tmpdir(), 'compo-face-v2-'));
try {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: W, height: H }, layers: [],
  }));
  const photo = await loadImage(photoPath);
  const crop = createCanvas(W, H);
  crop.getContext('2d').drawImage(photo, 0, -Y0);
  writeFileSync(join(dir, 'photo.png'), crop.toBuffer('image/png'));
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'photo', kind: 'image' }, imageSource: join(dir, 'photo.png') },
    // P0.1: the blank paint layer — the op materializes it
    { op: 'addLayer', layer: { id: 'ink', kind: 'image', name: 'ink', opacity: 0.62 } },
  ]);
  const t0 = performance.now();
  for (const op of ops) await applyOps(dir, [op as never]);
  const t1 = performance.now();
  console.log(`${ops.length} strokes painted in ${(t1 - t0).toFixed(0)} ms (native forwarder)`);

  // the overlay: photo + ink at the discipline blend
  const out = await renderProjectPng(loadProject(dir));
  writeFileSync(join(outDir, 'paint-v2-overlay.png'), out);

  // the paint-alone panel (hide the photo) + the 3x presentation
  await applyOps(dir, [{ op: 'updateLayer', id: 'photo', patch: { visible: false } }]);
  const solo = await renderProjectPng(loadProject(dir));
  const soloCv = createCanvas(W * 3, H * 3);
  const sctx = soloCv.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.fillStyle = '#f6f3ee';
  sctx.fillRect(0, 0, W * 3, H * 3);
  const simg = await loadImage(solo);
  sctx.drawImage(simg, 0, 0, W * 3, H * 3);
  writeFileSync(join(outDir, 'paint-v2-solo.png'), soloCv.toBuffer('image/png'));

  const overlayCv = createCanvas(W * 3, H * 3);
  const octx = overlayCv.getContext('2d');
  octx.imageSmoothingEnabled = true;
  const oimg = await loadImage(out);
  octx.drawImage(oimg, 0, 0, W * 3, H * 3);
  writeFileSync(join(outDir, 'paint-v2-overlay.png'), overlayCv.toBuffer('image/png'));

  // numeric verification: ink present at each measured row (probe the png)
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const inkLayer = m.layers.find((l: { id: string }) => l.id === 'ink');
  const inkImg = await loadImage(join(dir, inkLayer.imageFile));
  const icv = createCanvas(W, H);
  icv.getContext('2d').drawImage(inkImg, 0, 0);
  const d = icv.getContext('2d').getImageData(0, 0, W, H).data;
  const rowInk = (y: number): number => {
    let n = 0;
    for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 60) n++;
    return n;
  };
  const probes = {
    brow: rowInk(Math.round(yBrow - Y0 + 0)),
    eye: rowInk(Math.round(yEyes - Y0)),
    nose: rowInk(Math.round(yNose - Y0)),
    mouth: rowInk(Math.round(yMouth - Y0)),
    outlineHeavy: rowInk(Math.round((yHairline + 0.5 * faceH) - Y0)),
  };
  console.log('row ink probes:', JSON.stringify(probes));
  const ok = probes.brow > 3 && probes.eye > 6 && probes.nose > 3 && probes.mouth > 4 && probes.outlineHeavy > 6;
  console.log(ok ? 'FACE PAINT GATE GREEN' : 'FACE PAINT GATE FAIL');
  if (!ok) process.exit(1);
  const m2 = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const ink = m2.layers.find((l: { id: string }) => l.id === 'ink');
  console.log(`strokes recorded: ${ink.strokes?.length ?? 0} (strokes-as-data v13)`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
