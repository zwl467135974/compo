// Coloring stage step 1 — the skin base, compo-native:
//   color-base  = a copy of the photo (the color stage's base of record)
//   skin-even   = a gaussian-blur ADJUSTMENT layer (opacity = strength)
//                 masked to the face + neck/chest ellipses — evens the skin
//                 without baking pixels; strength is the layer opacity.
// photo-ref is hidden (color-base replaces it as the working base).
// Revert: git checkout demo/portrait.compo, or removeLayer both.
import { applyOps } from '../src/ops.js';
import { renderProjectPng } from '../src/render.js';
import { loadProject } from '../src/loader.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
await applyOps(root, [
  { op: 'addLayer', layer: { id: 'color-base', kind: 'image', name: '色底·照片', visible: true, opacity: 1 },
    imageSource: 'demo/portrait.compo/images/photo-base.png', above: 'photo-ref' },
  { op: 'addLayer', layer: { id: 'skin-even', kind: 'adjustment', name: '肤色匀净', visible: true, opacity: 0.55,
    adjustment: { type: 'gaussian-blur', radius: 6 } }, above: 'color-base' },
  { op: 'setMask', id: 'skin-even', fill: [
    { shape: 'ellipse', x: 505, y: 285, width: 405, height: 520 },  // face oval
    { shape: 'ellipse', x: 552, y: 728, width: 320, height: 410 },  // neck + chest
  ] },
  { op: 'updateLayer', id: 'photo-ref', patch: { visible: false } },
]);
// look BEFORE declaring: render + crop the face region
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-step1-full.png', png);
const la = await loadImage('demo/genesis-face/coloring-step1-full.png');
const X0 = 380, Y0 = 240, X1 = 1060, Y1 = 1160, Z = 1;
const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
c.getContext('2d').drawImage(la, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, c.width, c.height);
const out = `demo/genesis-face/coloring-step1-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
