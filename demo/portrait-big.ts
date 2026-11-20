// the BIG base: the FULL photo (x4, 944x1196 — head, neck, necklace,
// shoulders) as the drawing ground. The line art renders in head-crop
// space (944x652 = the fit's 236x163 box at x4) and composites at the
// crop offset (y0=20px -> 80); the curtain silhouettes continue to the
// canvas bottom so the hair does not stop mid-air.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { FORMAT_ID, FORMAT_VERSION, type Manifest } from '../src/types.js';

const root = 'demo/portrait.compo';
mkdirSync(root + '/images', { recursive: true });
const S = 4, CROP_Y = 20, OFF = CROP_Y * S; // 80
const W = 236 * S, H = 299 * S; // 944 x 1196

// the full photo at x4
const photo = await loadImage('demo/genesis-face/compare/images/real-id.png');
const base = createCanvas(W, H);
base.getContext('2d').drawImage(photo, 0, 0, photo.width, photo.height, 0, 0, W, H);
writeFileSync(root + '/images/photo-base.png', await base.encode('png'));

// the line art composite + curtain continuation
const soloImg = await loadImage('demo/genesis-face/outline-solo.png');
const soloScratch = createCanvas(soloImg.width, soloImg.height);
soloScratch.getContext('2d').drawImage(soloImg, 0, 0);
const solo = soloScratch;
const la = createCanvas(W, H);
const lac = la.getContext('2d');
lac.drawImage(solo, 0, OFF);
// continue the two outermost strokes downward: sample their x per row in
// the last 40 rows, extend with the mean slope, clamped to drift inward
const sd = solo.getContext('2d').getImageData(0, 0, solo.width, solo.height).data;
const dark = (x: number, y: number): boolean => sd[(y * solo.width + x) * 4 + 3] > 60;
const continueEdge = (side: -1 | 1): void => {
  const xs: Array<{ y: number; x: number }> = [];
  for (let y = solo.height - 45; y < solo.height; y++) {
    let hit = side < 0 ? -1 : -1;
    if (side < 0) { for (let x = 0; x < solo.width; x++) if (dark(x, y)) { hit = x; break; } }
    else { for (let x = solo.width - 1; x >= 0; x--) if (dark(x, y)) { hit = x; break; } }
    if (hit >= 0) xs.push({ y, x: hit });
  }
  if (xs.length < 20) return;
  const n = xs.length;
  const yMid = xs.reduce((p, q) => p + q.y, 0) / n, xMid = xs.reduce((p, q) => p + q.x, 0) / n;
  const slope = xs.reduce((p, q) => p + (q.y - yMid) * (q.x - xMid), 0) / xs.reduce((p, q) => p + (q.y - yMid) * (q.y - yMid), 0);
  const x0 = xs[n - 1].x, y0 = xs[n - 1].y + OFF;
  lac.strokeStyle = 'rgba(46,42,38,0.75)';
  lac.lineWidth = 2.6;
  lac.beginPath();
  lac.moveTo(x0, y0);
  for (let y = y0; y < H; y += 4) lac.lineTo(Math.max(4, Math.min(W - 4, x0 + slope * (y - y0))), y);
  lac.stroke();
};
continueEdge(-1);
continueEdge(1);
writeFileSync(root + '/images/line-art.png', await la.encode('png'));

// a fresh blank owner layer at the new canvas size
const blank = createCanvas(W, H);
writeFileSync(root + '/images/owner-fixes.png', await blank.encode('png'));

// rebuild the document at the big canvas, PRESERVING the owner's pen
// shape layers (they are the corrections this whole loop measures)
const prev = JSON.parse(readFileSync(root + '/manifest.json', 'utf8'));
const BASE = new Set(['photo-ref', 'line-art', 'owner-fixes']);
const kept = prev.layers.filter((l: any) => !BASE.has(l.id) && l.kind === 'image');
if (kept.length) console.log('keeping owner layers:', kept.map((l: any) => l.id).join(', '));
const seed: Manifest = {
  format: FORMAT_ID,
  version: FORMAT_VERSION,
  canvas: { width: W, height: H },
  layers: [
    { id: 'photo-ref', kind: 'image', name: '底稿·参考照（全幅）', imageFile: 'images/photo-base.png' },
    { id: 'line-art', kind: 'image', name: '线稿 L1（代码稿·参考）', imageFile: 'images/line-art.png', opacity: 0.5 },
    { id: 'owner-fixes', kind: 'image', name: '自由修正（在这层画）', imageFile: 'images/owner-fixes.png' },
    ...kept,
  ],
};
writeFileSync(root + '/manifest.json', JSON.stringify(seed, null, 2) + '\n');
await applyOps(root, []);
writeFileSync(root + '/render.png', await renderProjectPng(loadProject(root)));
console.log('big base ready:', W, 'x', H);
