// Coloring step 1 (Genesis way): the skin base is PAINTED from the fitted
// parameters (face-fit.json — the same fit the line art consumed), zero
// photo pixels. paint-base = a 944x652 raster (the head box, aspect-locked
// to the fit) placed at (240,160) — the exact space the line art's
// parametric geometry lives in, so paint and ink align by construction.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
delete fit.ownerFace; // the hand-corrected trace is guide ink, not render params
const BW = 944, BH = 652;
// the head-box raster the faceRender into-raster needs (aspect-locked)
const blank = createCanvas(BW, BH);
writeFileSync('demo/portrait.compo/images/paint-base.png', blank.toBuffer('image/png'));
const proj = loadProject(root);
const has = (id: string): Array<Record<string, unknown>> =>
  proj.manifest.layers.some((l) => l.id === id) ? [{ op: 'removeLayer', id }] : [];
await applyOps(root, [
  ...has('paint-base'),
  { op: 'updateLayer', id: 'photo-ref', patch: { faceFit: fit } },
  { op: 'addLayer', layer: { id: 'paint-base', kind: 'image', name: '画布底·肤色（参数化，零照片像素）' },
    imageSource: 'demo/portrait.compo/images/paint-base.png', above: 'photo-ref' },
  { op: 'faceRender', id: 'photo-ref', into: 'paint-base', w: BW, h: BH },
  { op: 'updateLayer', id: 'paint-base', patch: { transform: { x: 240, y: 160, width: BW, height: BH } } },
]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-step1-paint-full.png', png);
const la = await loadImage('demo/genesis-face/coloring-step1-paint-full.png');
const X0 = 300, Y0 = 140, X1 = 1180, Y1 = 1000;
const c = createCanvas(X1 - X0, Y1 - Y0);
c.getContext('2d').drawImage(la, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, X1 - X0, Y1 - Y0);
const out = `demo/genesis-face/coloring-step1-paint-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
