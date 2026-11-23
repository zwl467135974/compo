// Ears from the MEASURED segmentation: the faceParse contour rows
// (earBands.left/right.contour = [t, dxInner, dxOuter] per row, faceH
// fractions from the face centre) give the exact visible-ear shape per
// row for BOTH ears. Paint: skin gradient by row (darker at the top of
// the ear, lighter toward the lobe) + a soft crease at the inner edge.
// Zero photo pixels — the contour is parameters.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const proj = loadProject(root);
const photoRef = proj.manifest.layers.find((l) => l.id === 'photo-ref') as { faceFit?: { yHairline?: number; faceHpx?: number; centerX?: number; earBands?: { left?: { contour?: number[][] }; right?: { contour?: number[][] } } } };
const fit = photoRef.faceFit;
if (!fit?.earBands) { console.log('NO earBands contour — run faceParse'); process.exit(1); }
// the fit space (236x163) maps to the head box (944x652) at x4
const s = 4;
const yHl = fit.yHairline * s;
const faceH = fit.faceHpx * s;
const cx = fit.centerX * s;
// tones sampled from the photo's ear (parameters)
const top = [206, 172, 162];     // the ear's upper part (in shadow)
const bottom = [240, 214, 204];  // the lobe end (lit)
const crease = [190, 152, 142];  // the inner-edge crease shading
const c = createCanvas(944, 652);
const ctx = c.getContext('2d');
const paintRow = (contour: number[][], sign: number): void => {
  for (const [t, dxI, dxO] of contour) {
    const y = Math.round(yHl + t * faceH);
    const xl = Math.round(cx + sign * Math.min(dxI, dxO) * faceH);
    const xr = Math.round(cx + sign * Math.max(dxI, dxO) * faceH);
    const tt = Math.min(1, Math.max(0, (t - 0.36) / 0.3)); // 0 at the ear top, 1 at the lobe
    const r = Math.round(top[0] + (bottom[0] - top[0]) * tt);
    const g = Math.round(top[1] + (bottom[1] - top[1]) * tt);
    const b = Math.round(top[2] + (bottom[2] - top[2]) * tt);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(xl, y, xr - xl, 4);
    // the inner-edge crease: 2px darker at the cheek side
    const cxEdge = sign < 0 ? xr - 2 : xl;
    ctx.fillStyle = `rgba(${crease.join(',')},0.7)`;
    ctx.fillRect(cxEdge, y, 2, 4);
  }
};
if (fit.earBands.left?.contour) paintRow(fit.earBands.left.contour, -1);
if (fit.earBands.right?.contour) paintRow(fit.earBands.right.contour, 1);
// soften the row steps
const soft = createCanvas(944, 652);
const sctx = soft.getContext('2d');
sctx.filter = 'blur(1.2px)';
sctx.drawImage(c, 0, 0);
writeFileSync(root + '/images/ear-paint.fill.png', soft.toBuffer('image/png'));
await applyOps(root, [
  { op: 'removeLayer', id: 'ear-paint' },
  { op: 'addLayer', layer: { id: 'ear-paint', kind: 'image', name: '双耳·肤色（分割轮廓）', visible: true, opacity: 0.9,
    imageFile: 'images/ear-paint.fill.png', transform: { x: 240, y: 160, width: 944, height: 652 } }, above: 'paint-base' },
]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-ears-full.png', png);
const full = await loadImage('demo/genesis-face/coloring-ears-full.png');
const c2 = createCanvas(460, 380);
c2.getContext('2d').drawImage(full, 330, 440, 460, 380, 0, 0, 460, 380);
const out = `demo/genesis-face/ears-v2-${Date.now() % 100000}.png`;
writeFileSync(out, c2.toBuffer('image/png'));
console.log(out);
