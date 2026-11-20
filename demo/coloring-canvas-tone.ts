// zero photo pixels in the view: photo-ref hidden; a toned-canvas base
// layer at the very bottom — un-painted regions read as the underdrawing
// on the toned ground (the honest painting-in-progress look)
import { applyOps } from '../src/ops.js';
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
writeFileSync(root + '/images/canvas-tone.png', (() => {
  const c = createCanvas(1424, 1796);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#efe8df';
  ctx.fillRect(0, 0, 1424, 1796);
  return c.toBuffer('image/png');
})());
await applyOps(root, [
  { op: 'updateLayer', id: 'photo-ref', patch: { visible: false } },
  { op: 'addLayer', layer: { id: 'canvas-tone', kind: 'image', name: '画布底色', visible: true, opacity: 1 },
    imageSource: 'demo/portrait.compo/images/canvas-tone.png' },
  { op: 'reorderLayer', id: 'canvas-tone', above: null },
]);
console.log('toned canvas base added, photo hidden');
