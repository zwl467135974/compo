// Ear paint v4 — the ear SURFACE, not the strokes. The owner drew the
// ear's EDGE structure (the rim curl on top, the front edge descending);
// the ear skin surface lies ENCLOSED between those ink lines and the
// hair outline. Flood-fill from a seed inside the ear through non-ink,
// bounded by the drawn lines, then paint: ear skin base + a soft concha
// shadow toward the top (the bowl reads) + a feathered edge. The ink
// lines stay above as the structure.
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
// extended ear zone (doc): x 390-580, y 450-730
const X0 = 390, Y0 = 450, S = 190, T = 280;
// tones sampled from the photo's ear (parameters, zero photo pixels)
const base = [233, 210, 200];     // ear skin
const shadow = [206, 172, 162];   // concha bowl
const deepShadow = [188, 150, 142]; // under the rim curl
const la = await loadImage(root + '/images/line-art.png');
const zone = createCanvas(S, T);
const zctx = zone.getContext('2d');
zctx.drawImage(la, X0, Y0, S, T, 0, 0, S, T);
const zd = zctx.getImageData(0, 0, S, T).data;
const ink = new Uint8Array(S * T);
for (let i = 0; i < S * T; i++) if (zd[i * 4 + 3] > 40) ink[i] = 1;
// the ear surface region = per-row between the LEFT boundary ink (the
// hair rim/outline) and the RIGHT boundary ink (the drawn front edge) —
// bounded by the real ink lines, no flood leaks possible
let region = new Uint8Array(S * T);
for (let y = 495 - Y0; y <= Math.min(T - 1, 700 - Y0); y++) {
  const runs: Array<[number, number]> = [];
  let s2 = -1;
  for (let x = 408 - X0; x <= Math.min(S - 1, 548 - X0); x++) {
    if (ink[y * S + x]) { if (s2 < 0) s2 = x; }
    else if (s2 >= 0) { runs.push([s2, x - 1]); s2 = -1; }
  }
  if (s2 >= 0) runs.push([s2, Math.min(S - 1, 548 - X0)]);
  const solid = runs.filter(([a, b]) => b - a >= 1);
  if (solid.length < 2) continue;
  const xl = solid[0][1], xr = solid[solid.length - 1][0];
  if (xr - xl < 18) continue;
  for (let x = xl + 3; x <= xr - 3; x++) region[y * S + x] = 1;
}
let regionPx = 0;
for (let i = 0; i < S * T; i++) if (region[i]) regionPx++;
console.log('ear region px:', regionPx);
if (regionPx < 1500 || regionPx > 45000) {
  console.log('EAR REGION ABNORMAL — aborting (the leak guard)');
  process.exit(1);
}
// paint: base skin + a soft concha shadow toward the top of the region
// (the bowl) + lighter toward the lobe (bottom-left)
const c = createCanvas(S, T);
const ctx = c.getContext('2d');
{
  const ld = ctx.createImageData(S, T);
  for (let i = 0; i < S * T; i++) {
    if (!region[i]) continue;
    const x = i % S, y = (i / S) | 0;
    const t = Math.min(1, Math.max(0, (y - 320) / 200));
    const r = shadow[0] + (base[0] - shadow[0]) * t;
    const g = shadow[1] + (base[1] - shadow[1]) * t;
    const b = shadow[2] + (base[2] - shadow[2]) * t;
    const o = i * 4;
    ld.data[o] = r; ld.data[o + 1] = g; ld.data[o + 2] = b; ld.data[o + 3] = 255;
  }
  ctx.putImageData(ld, 0, 0);
}
const soft = createCanvas(S, T);
{
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(2px)';
  sctx.drawImage(c, 0, 0);
  ctx.clearRect(0, 0, S, T);
  ctx.drawImage(soft, 0, 0);
}
// a gentle deep shadow under the rim curl (the top of the region)
{
  const layer = createCanvas(S, T);
  const lc = layer.getContext('2d');
  const grad = lc.createLinearGradient(0, 310, 0, 480);
  grad.addColorStop(0, `rgba(${deepShadow.join(',')},0.5)`);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  lc.fillStyle = grad;
  lc.fillRect(0, 0, S, T);
  lc.globalCompositeOperation = 'destination-in';
  lc.drawImage(c, 0, 0);
  ctx.drawImage(layer, 0, 0);
}
// feather the region edge
const feather = createCanvas(S, T);
{
  const fctx = feather.getContext('2d');
  const fm = fctx.createImageData(S, T);
  for (let i = 0; i < S * T; i++) {
    fm.data[i * 4] = 255; fm.data[i * 4 + 1] = 255; fm.data[i * 4 + 2] = 255;
    fm.data[i * 4 + 3] = region[i] ? 255 : 0;
  }
  fctx.putImageData(fm, 0, 0);
  fctx.filter = 'blur(1.5px)';
  fctx.drawImage(feather, 0, 0);
}
const out = createCanvas(S, T);
const octx = out.getContext('2d');
octx.drawImage(c, 0, 0);
octx.globalCompositeOperation = 'destination-in';
octx.drawImage(feather, 0, 0);
octx.globalCompositeOperation = 'source-over';
const px = 'demo/portrait.compo/images/ear-paint.fill.png';
writeFileSync(px, out.toBuffer('image/png'));
await applyOps(root, [
  { op: 'removeLayer', id: 'ear-paint' },
  { op: 'addLayer', layer: { id: 'ear-paint', kind: 'image', name: '左耳·肤色（耳廓表面）', visible: true, opacity: 0.9,
    imageFile: 'images/ear-paint.fill.png', transform: { x: X0, y: Y0, width: S, height: T } }, above: 'paint-base' },
]);
const png = await loadImage(px);
const big = createCanvas(S * 3, T * 3);
big.getContext('2d').drawImage(png, 0, 0, S * 3, T * 3);
const reviewOut = `demo/genesis-face/ear-paint4-${Date.now() % 100000}.png`;
writeFileSync(reviewOut, big.toBuffer('image/png'));
console.log(reviewOut);
