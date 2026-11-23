// line-vs-color fixes:
// 1. the line-art's parametric lip outline is erased (the photo-measured
//    painted lips are the accurate mouth now) — erased only inside the
//    tight lip box so the owner's U jaw line survives;
// 2. the ear-paint boundary band darkens (the light feather halo glowed
//    against the dark hair);
// 3. the chin highlight dot softens into the skin.
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
// --- 1. erase the ink lip outline in the tight box -----------------------
const la = await loadImage(root + '/images/line-art.png');
const lc = createCanvas(1424, 1796);
const lctx = lc.getContext('2d');
lctx.drawImage(la, 0, 0);
const lid = lctx.getImageData(0, 0, 1424, 1796);
const ld = lid.data;
let lipErased = 0;
for (let y = 688; y <= 736; y++) for (let x = 610; x <= 802; x++) {
  const i = (y * 1424 + x) * 4;
  if (ld[i + 3] > 40) { ld[i + 3] = 0; lipErased++; }
}
lctx.putImageData(lid, 0, 0);
writeFileSync(root + '/images/line-art.png', lc.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'line-art', source: root + '/images/line-art.png' }]);
console.log('ink lip outline erased:', lipErased, 'px');
// --- 2. the ear-paint boundary band darkens ------------------------------
const ear = await loadImage(root + '/images/ear-paint.fill.png');
const ew = ear.width, eh = ear.height;
const ec = createCanvas(ew, eh);
const ectx = ec.getContext('2d');
ectx.drawImage(ear, 0, 0);
const ed = ectx.getImageData(0, 0, ew, eh).data;
// boundary = opaque pixels with a near-transparent pixel within 5px
const alpha = new Uint8Array(ew * eh);
for (let i = 0; i < ew * eh; i++) alpha[i] = ed[i * 4 + 3] > 200 ? 1 : 0;
const nearEdge = new Uint8Array(ew * eh);
{
  // dilate the transparent mask by 5, then band = opaque ∧ dilated-transparent
  const tr = new Uint8Array(ew * eh);
  for (let i = 0; i < ew * eh; i++) if (ed[i * 4 + 3] < 60) tr[i] = 1;
  const dd = new Uint8Array(ew * eh);
  for (let i = 0; i < ew * eh; i++) if (tr[i]) {
    const x = i % ew, y = (i / ew) | 0;
    for (let dyy = -5; dyy <= 5; dyy++) for (let dxx = -5; dxx <= 5; dxx++) {
      const xx = x + dxx, yy = y + dyy;
      if (xx >= 0 && yy >= 0 && xx < ew && yy < eh) dd[yy * ew + xx] = 1;
    }
  }
  for (let i = 0; i < ew * eh; i++) if (alpha[i] && dd[i]) nearEdge[i] = 1;
}
let bandPx = 0;
for (let i = 0; i < ew * eh; i++) {
  if (!nearEdge[i]) continue;
  const o = i * 4;
  d2: do {
    ed[o] = Math.max(0, ed[o] - 34); ed[o + 1] = Math.max(0, ed[o + 1] - 30); ed[o + 2] = Math.max(0, ed[o + 2] - 28);
    bandPx++;
    break d2;
  } while (false);
}
ectx.putImageData(ed, 0, 0);
const earOut = root + '/images/ear-paint.fill.png';
writeFileSync(earOut, ec.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'ear-paint', source: earOut }]);
console.log('ear boundary darkened:', bandPx, 'px');
// --- 3. the chin highlight dot softens -----------------------------------
const pb = await loadImage(root + '/images/paint-base.png');
const pc = createCanvas(pb.width, pb.height);
const pctx = pc.getContext('2d');
pctx.drawImage(pb, 0, 0);
const pid = pctx.getImageData(0, 0, pb.width, pb.height).data;
// scan the philtrum/chin zone (doc 640-790 x 590-660 -> box 400-550/430-500) for the bright dot
let dot = -1, dv = 0;
for (let y = 430; y <= 500; y++) for (let x = 400; x <= 550; x++) {
  const i = (y * pb.width + x) * 4;
  const luma = 0.299 * pid.data[i] + 0.587 * pid.data[i + 1] + 0.114 * pid.data[i + 2];
  const surr = (0.299 * pid.data[((y - 8) * pb.width + x) * 4] + 0.587 * pid.data[((y - 8) * pb.width + x) * 4 + 1] + 0.114 * pid.data[((y - 8) * pb.width + x) * 4 + 2]);
  if (luma > surr + 14 && luma > dv) { dv = luma; dot = i; }
}
if (dot >= 0) {
  const dx = dot % pb.width, dy = (dot / pb.width) | 0;
  console.log('bright dot at box', dx, dy, 'luma', dv.toFixed(0), '- softening');
  const layer = createCanvas(pb.width, pb.height);
  const lcx = layer.getContext('2d');
  lcx.fillStyle = pbSampleSafe(pid, pb.width, dx, dy - 10);
  lcx.beginPath();
  lcx.arc(dx, dy, 6, 0, Math.PI * 2);
  lcx.fill();
  const soft = createCanvas(pb.width, pb.height);
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(4px)';
  sctx.drawImage(layer, 0, 0);
  pctx.drawImage(soft, 0, 0);
} else {
  console.log('no bright dot found');
}
function pbSampleSafe(data: Uint8ClampedArray, w: number, x: number, y: number): string {
  const i = (y * w + x) * 4;
  return `rgb(${data[i]},${data[i + 1]},${data[i + 2]})`;
}
pctx.putImageData(pid, 0, 0);
const pbOut = root + '/images/paint-base.png';
writeFileSync(pbOut, pc.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'paint-base', source: pbOut }]);
console.log('chin dot softened');
