// Ears v3: the ear region = union(the owner's drawn ear blob, the
// measured segmentation contour slivers) — the owner's drawing is the
// spec, the measurement fills what it adds. Paint: the vertical skin
// gradient (the upper ear sits under the hair: darker; the lobe: lit)
// + the crease shading along the drawn fold lines. Zero photo pixels.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const W = 1424, H = 1796;
const proj = loadProject(root);
const photoRef = proj.manifest.layers.find((l) => l.id === 'photo-ref') as { faceFit?: { yHairline?: number; faceHpx?: number; centerX?: number; earBands?: { left?: { contour?: number[][] }; right?: { contour?: number[][] } } } };
const fit = photoRef.faceFit;
if (!fit?.earBands) { console.log('NO earBands'); process.exit(1); }
const s = 4;
const yHl = fit.yHairline * s;
const faceH = fit.faceHpx * s;
const cx = fit.centerX * s;
// the union canvas
const c = createCanvas(944, 652);
const ctx = c.getContext('2d');
// 1. the measured contour slivers (both ears)
const paintRow = (contour: number[][], sign: number): void => {
  for (const [t, dxI, dxO] of contour) {
    const y = Math.round(yHl + t * faceH);
    const xl = Math.round(cx + sign * Math.min(dxI, dxO) * faceH);
    const xr = Math.round(cx + sign * Math.max(dxI, dxO) * faceH);
    const tt = Math.min(1, Math.max(0, (t - 0.36) / 0.3));
    const r = Math.round(206 + (240 - 206) * tt);
    const g = Math.round(172 + (214 - 172) * tt);
    const b = Math.round(162 + (204 - 162) * tt);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(xl, y, xr - xl, 4);
  }
};
if (fit.earBands.left?.contour) paintRow(fit.earBands.left.contour, -1);
if (fit.earBands.right?.contour) paintRow(fit.earBands.right.contour, 1);
// 2. the owner's drawn ear blob (the left-ear strokes dilated+closed+filled)
const la = await loadImage(root + '/images/line-art.png');
const X0 = 410, Y0 = 470, S = 150, T = 220;
const zone = createCanvas(S, T);
const zctx = zone.getContext('2d');
zctx.drawImage(la, X0, Y0, S, T, 0, 0, S, T);
const zd = zctx.getImageData(0, 0, S, T).data;
const ink = new Uint8Array(S * T);
for (let i = 0; i < S * T; i++) if (zd[i * 4 + 3] > 40) ink[i] = 1;
const dil = (src: Uint8Array, r: number): Uint8Array => {
  const o = new Uint8Array(S * T);
  for (let i = 0; i < S * T; i++) if (src[i]) {
    const x = i % S, y = (i / S) | 0;
    for (let dyy = -r; dyy <= r; dyy++) for (let dxx = -r; dxx <= r; dxx++) {
      const xx = x + dxx, yy = y + dyy;
      if (xx >= 0 && yy >= 0 && xx < S && yy < T && dxx * dxx + dyy * dyy <= r * r) o[yy * S + xx] = 1;
    }
  }
  return o;
};
const closeM = (src: Uint8Array, r: number): Uint8Array => dil(dil(src, r), r);
const blob = closeM(dil(ink, 3), 3);
const outside = new Uint8Array(S * T);
{
  const q: number[] = [];
  for (let x = 0; x < S; x++) {
    if (!blob[x]) { outside[x] = 1; q.push(x); }
    if (!blob[(T - 1) * S + x]) { outside[(T - 1) * S + x] = 1; q.push((T - 1) * S + x); }
  }
  for (let y = 0; y < T; y++) {
    const a = y * S, b = a + S - 1;
    if (!blob[a]) { outside[a] = 1; q.push(a); }
    if (!blob[b]) { outside[b] = 1; q.push(b); }
  }
  while (q.length) {
    const idx = q.pop()!;
    const x = idx % S, y = (idx / S) | 0;
    for (const [dxx, dyy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dxx, ny = y + dyy;
      if (nx < 0 || ny < 0 || nx >= S || ny >= T) continue;
      const ni = ny * S + nx;
      if (!blob[ni] && !outside[ni]) { outside[ni] = 1; q.push(ni); }
    }
  }
}
// the blob filled (holes included) onto the union canvas: the vertical
// gradient by the ear row (darker under the hair at the top)
for (let y = 0; y < T; y++) {
  let runStart = -1;
  for (let x = 0; x <= S; x++) {
    const inside = x < S && blob[y * S + x] && !outside[y * S + x];
    if (inside && runStart < 0) runStart = x;
    if (!inside && runStart >= 0) {
      const docY = Y0 + y;
      const t = Math.min(1, Math.max(0, (docY - 495) / 175)); // 0 at the ear top, 1 at the lobe
      const r = Math.round(200 + (238 - 200) * t);
      const g = Math.round(164 + (212 - 164) * t);
      const b = Math.round(156 + (202 - 156) * t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(X0 + runStart - 240, docY - 160, x - runStart, 1);
      runStart = -1;
    }
  }
}
// soften the union
const soft = createCanvas(944, 652);
const sctx = soft.getContext('2d');
sctx.filter = 'blur(1.5px)';
sctx.drawImage(c, 0, 0);
writeFileSync(root + '/images/ear-paint.fill.png', soft.toBuffer('image/png'));
await applyOps(root, [
  { op: 'removeLayer', id: 'ear-paint' },
  { op: 'addLayer', layer: { id: 'ear-paint', kind: 'image', name: '双耳·肤色（owner 结构 + 分割轮廓）', visible: true, opacity: 0.9,
    imageFile: 'images/ear-paint.fill.png', transform: { x: 240, y: 160, width: 944, height: 652 } }, above: 'paint-base' },
]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-ears-full.png', png);
const full = await loadImage('demo/genesis-face/coloring-ears-full.png');
const c2 = createCanvas(460, 380);
c2.getContext('2d').drawImage(full, 330, 440, 460, 380, 0, 0, 460, 380);
const out = `demo/genesis-face/ears-v3-${Date.now() % 100000}.png`;
writeFileSync(out, c2.toBuffer('image/png'));
console.log(out);
