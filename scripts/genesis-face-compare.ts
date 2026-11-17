/**
 * Genesis: the real ID photo vs the construction vs THE PAINTED RESULT —
 * ALL THREE in the SAME head box (photo rows 20..183: hair top → extended
 * chin, the box the owner validated on the overlay), so every proportion,
 * feature and value difference is directly comparable. Panel ③ is the
 * CURRENT painted result (demo/genesis-face/painted-strokes.png — the
 * fitted render + the planned strokes), downscaled into the panel; run
 * genesis-face-paint-strokes.ts first.
 *
 * Run: npx tsx scripts/genesis-face-compare.ts
 */
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

const DIR = resolve('demo', 'genesis-face');
const BW = 236;
const BH = 163; // photo rows 20..183 — hair top → extended chin
const CW = BW * 3 + 80;
const CH = BH + 140;

rmSync(join(DIR, 'compare'), { recursive: true, force: true });
mkdirSync(join(DIR, 'compare', 'images'), { recursive: true });
// stage the real ID photo into the project's images/
const realSrc = 'C:/Users/GA/.zcode/cli/image-cache/sess_d4c7da6b-61c4-4600-869b-72589d5ca64a/image-43247172e44389dd1272639c0f764277.png';
writeFileSync(join(DIR, 'compare', 'images', 'real-id.png'), readFileSync(realSrc));

// the photo panel: cropped to the SAME head box (rows 20..183)
const img = await loadImage(join(DIR, 'compare', 'images', 'real-id.png'));
const crop = createCanvas(BW, BH);
crop.getContext('2d').drawImage(img, 0, -20);
writeFileSync(join(DIR, 'compare', 'images', 'real-head.png'), crop.toBuffer('image/png'));

// panel ③: the CURRENT painted result (native 3x) downscaled to the box
const painted = await loadImage(join(DIR, 'painted-strokes.png'));
const paintBox = createCanvas(BW, BH);
paintBox.getContext('2d').drawImage(painted, 0, 0, BW, BH);
writeFileSync(join(DIR, 'compare', 'images', 'painted.png'), paintBox.toBuffer('image/png'));

const reading = JSON.parse(readFileSync('demo/genesis-face/face-reading.json', 'utf8'));
const dt = reading.derivedTemplate;
writeFileSync(join(DIR, 'compare', 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 10, canvas: { width: CW, height: CH }, layers: [],
}));
await applyOps(join(DIR, 'compare'), [
  { op: 'addLayer', layer: { id: 'real', kind: 'image', name: '真人 ID 照(同框裁剪)', transform: { x: 30, y: 80 } }, imageSource: join(DIR, 'compare', 'images', 'real-head.png') },
  { op: 'faceTemplate', x: 40 + BW, y: 80, w: BW, h: BH, turn: 0, lightDeg: 0, mode: 'both', name: '①构造', faceH: dt.faceHRatio, rowRatios: dt.rows },
  { op: 'addLayer', layer: { id: 'painted', kind: 'image', name: '②笔画成画（拟合+规划）', transform: { x: 50 + BW * 2, y: 80 } }, imageSource: join(DIR, 'compare', 'images', 'painted.png') },
  { op: 'addLayer', layer: { id: 'cap', kind: 'image', name: '标注',
      text: { content: '真人 ID  |  ① 构造  |  ② 笔画成画（拟合 + 规划笔画）    —  同一 head box 对照', font: '"Microsoft YaHei", sans-serif', size: 18, color: [90, 82, 70], align: 'center' } } },
  { op: 'alignLayers', ids: ['cap'], to: 'canvas', edge: 'hcenter' },
  { op: 'updateLayer', id: 'cap', patch: { transform: { y: BH + 100 } } },
]);
const out = await renderProjectPng(loadProject(join(DIR, 'compare')));
writeFileSync(join(DIR, 'compare.png'), out);
console.log('shipped demo/genesis-face/compare.png', out.length, 'bytes');
