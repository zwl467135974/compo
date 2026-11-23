// Whole-canvas cleanup pass:
//   1. the stray dark blobs beyond the painted hair (right side) erased
//   2. the face low-frequency blend (the block seams/stripes/the bright
//      axis band soften; the feature boxes excluded)
//   3. a gentle hair low-frequency blend (the diagonal stripe harshness)
//   4. the chin highlight dot softened
//   5. the raster edge alpha fade (the head-box hard cuts and the white
//      halo become soft fades)
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const BW = 944, BH = 652;
const pb = await loadImage(root + '/images/paint-base.png');
const c = createCanvas(BW, BH);
const ctx = c.getContext('2d');
ctx.drawImage(pb, 0, 0, BW, BH);
const id = ctx.getImageData(0, 0, BW, BH);
const d = id.data;
// --- 1. the stray blobs beyond the painted hair (raster x >= 865) --------
let stray = 0;
for (let y = 240; y <= 720; y++) for (let x = 865; x < BW; x++) {
  const i = (y * BW + x) * 4;
  if (d[i + 3] > 0) { d[i + 3] = 0; stray++; }
}
console.log('stray blob px erased:', stray);
// --- 2. the face low-frequency blend (the seams/stripes soften) ----------
// the face zone (raster): x 320-620, y 140-640; the feature boxes excluded
const faceMask = createCanvas(BW, BH);
const fmctx = faceMask.getContext('2d');
fmctx.fillStyle = '#fff';
// the face oval-ish region
fmctx.beginPath();
fmctx.ellipse(470, 390, 150, 250, 0, 0, Math.PI * 2);
fmctx.fill();
// the feature holes: the eyes, the brows, the nose, the mouth
fmctx.globalCompositeOperation = 'destination-out';
for (const [hx, hy, hw, hh] of [
  [325, 300, 130, 80],   // the left eye + brow
  [495, 300, 130, 80],   // the right eye + brow
  [425, 405, 100, 75],   // the nose
  [385, 500, 175, 90],   // the mouth
] as Array<[number, number, number, number]>) {
  fmctx.fillRect(hx, hy, hw, hh);
}
fmctx.globalCompositeOperation = 'source-over';
const faceLow = createCanvas(BW, BH);
{
  const fl = faceLow.getContext('2d');
  fl.filter = 'blur(9px)';
  fl.drawImage(c, 0, 0);
}
// blend at 42% inside the mask
{
  const low = faceLow.getContext('2d').getImageData(0, 0, BW, BH);
  const m = fmctx.getImageData(0, 0, BW, BH).data;
  for (let i = 0; i < BW * BH; i++) {
    const a = (m[i * 4 + 3] / 255) * 0.42;
    if (a <= 0) continue;
    const o = i * 4;
    id.data[o] = id.data[o] * (1 - a) + low.data[o] * a;
    id.data[o + 1] = id.data[o + 1] * (1 - a) + low.data[o + 1] * a;
    id.data[o + 2] = id.data[o + 2] * (1 - a) + low.data[o + 2] * a;
  }
  ctx.putImageData(id, 0, 0);
}
// --- 3. the hair low-frequency blend (the stripes soften) ----------------
{
  const hairMask = createCanvas(BW, BH);
  const hm = hairMask.getContext('2d');
  hm.fillStyle = '#fff';
  hm.beginPath();
  hm.ellipse(455, 330, 400, 330, 0, 0, Math.PI * 2);
  hm.fill();
  // carve out the face region so the skin doesn't double-soften
  hm.globalCompositeOperation = 'destination-out';
  hm.beginPath();
  hm.ellipse(470, 390, 165, 260, 0, 0, Math.PI * 2);
  hm.fill();
  hm.globalCompositeOperation = 'source-over';
  const hairLow = createCanvas(BW, BH);
  const hl = hairLow.getContext('2d');
  hl.filter = 'blur(7px)';
  hl.drawImage(c, 0, 0);
  const low = hairLow.getContext('2d').getImageData(0, 0, BW, BH);
  const m = hm.getImageData(0, 0, BW, BH).data;
  const id2 = ctx.getImageData(0, 0, BW, BH);
  for (let i = 0; i < BW * BH; i++) {
    const a = (m[i * 4 + 3] / 255) * 0.32;
    if (a <= 0) continue;
    const o = i * 4;
    id2.data[o] = id2.data[o] * (1 - a) + low.data[o] * a;
    id2.data[o + 1] = id2.data[o + 1] * (1 - a) + low.data[o + 1] * a;
    id2.data[o + 2] = id2.data[o + 2] * (1 - a) + low.data[o + 2] * a;
  }
  ctx.putImageData(id2, 0, 0);
}
// --- 4. the chin highlight dot softens -----------------------------------
{
  let dot = -1, dv = 0;
  for (let y = 540; y <= 600; y++) for (let x = 400; x <= 550; x++) {
    const i = (y * BW + x) * 4;
    const luma = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const j = ((y - 10) * BW + x) * 4;
    const surr = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    if (luma > surr + 12 && luma > dv) { dv = luma; dot = i / 4; }
  }
  if (dot >= 0) {
    const dx = dot % BW, dy = (dot / BW) | 0;
    console.log('the chin dot at raster', dx, dy, '- softened');
    const layer = createCanvas(BW, BH);
    const lc = layer.getContext('2d');
    lc.fillStyle = pbSampleSafe(c, dx, dy - 10);
    lc.beginPath();
    lc.arc(dx, dy, 6, 0, Math.PI * 2);
    lc.fill();
    const soft = createCanvas(BW, BH);
    const sctx = soft.getContext('2d');
    sctx.filter = 'blur(4px)';
    sctx.drawImage(layer, 0, 0);
    ctx.drawImage(soft, 0, 0);
  } else console.log('no chin dot found');
  function pbSampleSafe(cc: ReturnType<typeof createCanvas>, x: number, y: number): string {
    const dd = cc.getContext('2d').getImageData(x, y, 1, 1).data;
    return `rgb(${dd[0]},${dd[1]},${dd[2]})`;
  }
}
// --- 5. the raster edge alpha fade (the box cuts + the halo soften) ------
{
  const fade = 14;
  const id3 = ctx.getImageData(0, 0, BW, BH);
  for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) {
    const fx = Math.min(x, BW - 1 - x) / fade, fy = Math.min(y, BH - 1 - y) / fade;
    const f = Math.min(1, Math.min(fx, fy));
    if (f >= 1) continue;
    const o = (y * BW + x) * 4;
    id3.data[o + 3] = Math.round(id3.data[o + 3] * f);
  }
  ctx.putImageData(id3, 0, 0);
}
writeFileSync(root + '/images/paint-base.png', c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'paint-base', source: root + '/images/paint-base.png' }]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-cleanup-full.png', png);
const cur = await loadImage('demo/genesis-face/coloring-cleanup-full.png');
const cc = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
cc.getContext('2d').drawImage(cur, 0, 0, cc.width, cc.height);
const out = `demo/genesis-face/cleanup-view-${Date.now() % 100000}.png`;
writeFileSync(out, cc.toBuffer('image/png'));
console.log(out);
