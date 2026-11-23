// Ear DETAILS (both ears): the flat slabs become formed ears —
//   soft fold shadows stroked ALONG the owner's drawn structure lines
//   (the ink within each ear zone), the concha bowl (a soft dark oval),
//   the rim highlight (a light band inside the outer boundary), the
//   earrings (the photo's lobe bright spots, measured as positions),
//   and the whole layer's alpha softened so no straight slab edges read.
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const la = await loadImage(root + '/images/line-art.png');
const photo = await loadImage(root + '/images/photo-base.png');
const ear = await loadImage(root + '/images/ear-paint.fill.png');
const W = ear.width, H = ear.height;
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.drawImage(ear, 0, 0);
// soft stroke along the ink of a zone: sample the ink pixels, sort along
// the dominant axis, stroke a blurred polyline
const softStroke = (zone: { X0: number; Y0: number; S: number; T: number }, color: string, width: number, blur: number, alpha: number, sortX: boolean): void => {
  const zc = createCanvas(zone.S, zone.T);
  const zctx = zc.getContext('2d');
  zctx.drawImage(la, zone.X0, zone.Y0, zone.S, zone.T, 0, 0, zone.S, zone.T);
  const zd = zctx.getImageData(0, 0, zone.S, zone.T).data;
  const pts: Array<[number, number]> = [];
  for (let y = 0; y < zone.T; y++) for (let x = 0; x < zone.S; x++) {
    if (zd[(y * zone.S + x) * 4 + 3] > 40) pts.push([x, y]);
  }
  if (pts.length < 4) return;
  pts.sort((a, b) => (sortX ? a[0] - b[0] : a[1] - b[1]));
  const layer = createCanvas(W, H);
  const lc = layer.getContext('2d');
  lc.strokeStyle = color;
  lc.globalAlpha = alpha;
  lc.lineWidth = width;
  lc.lineCap = 'round';
  lc.filter = `blur(${blur}px)`;
  lc.beginPath();
  pts.forEach(([x, y], i) => {
    const dx = zone.X0 + x, dy = zone.Y0 + y;
    if (i === 0) lc.moveTo(dx, dy); else lc.lineTo(dx, dy);
  });
  lc.stroke();
  ctx.drawImage(layer, 0, 0);
};
const softOval = (cx: number, cy: number, rx: number, ry: number, color: string, blur: number, alpha: number): void => {
  const layer = createCanvas(W, H);
  const lc = layer.getContext('2d');
  lc.filter = `blur(${blur}px)`;
  lc.globalAlpha = alpha;
  lc.fillStyle = color;
  lc.beginPath();
  lc.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  lc.fill();
  ctx.drawImage(layer, 0, 0);
};
// --- the LEFT ear (zone doc 410-560 x 470-690) ---------------------------
const L = { X0: 415, Y0: 480, S: 130, T: 190 };
// the fold shadow along the drawn ridge/rim ink (dark, soft)
softStroke(L, 'rgb(176,138,128)', 4.5, 2.2, 0.55, false);
// the concha bowl: a soft dark oval at the ear's centre
softOval(470, 575, 16, 26, 'rgb(196,158,148)', 4, 0.5);
// the lobe: lighten toward the cheek tone at the bottom
softOval(478, 645, 14, 13, 'rgb(240,214,204)', 3, 0.55);
// the earrings: the photo's bright spots at the lobe (measured positions)
{
  const pc = createCanvas(photo.width, photo.height);
  const pctx = pc.getContext('2d');
  pctx.drawImage(photo, 0, 0);
  const pd = pctx.getImageData(0, 0, photo.width, photo.height).data;
  const studs: Array<[number, number]> = [];
  for (const [zx, zy, zw2, zh2] of [[455, 610, 60, 60], [880, 560, 70, 70]]) {
    let best = -1, bx = -1, by = -1;
    for (let y = zy; y < zy + zh2; y++) for (let x = zx; x < zx + zw2; x++) {
      const i = (y * photo.width + x) * 4;
      const luma = 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2];
      if (luma > best) { best = luma; bx = x; by = y; }
    }
    if (best > 175) studs.push([bx, by]);
    void bx; void by;
  }
  console.log('earring studs at:', JSON.stringify(studs), 'luma ok');
  for (const [sx, sy] of studs) {
    const layer = createCanvas(W, H);
    const lc = layer.getContext('2d');
    lc.fillStyle = '#d8d4d0';
    lc.beginPath();
    lc.arc(sx, sy, 3.2, 0, Math.PI * 2);
    lc.fill();
    lc.fillStyle = '#ffffff';
    lc.beginPath();
    lc.arc(sx - 0.8, sy - 0.8, 1.1, 0, Math.PI * 2);
    lc.fill();
    lc.filter = 'blur(0.6px)';
    const fin = createCanvas(W, H);
    fin.getContext('2d').drawImage(layer, 0, 0);
    ctx.drawImage(fin, 0, 0);
  }
}
// --- the RIGHT ear (zone doc 845-960 x 450-670) --------------------------
const R = { X0: 845, Y0: 470, S: 115, T: 200 };
softStroke(R, 'rgb(180,144,134)', 4, 2.2, 0.5, false);
softOval(912, 560, 14, 24, 'rgb(198,160,150)', 4, 0.45);
// --- soften the whole layer's alpha (no straight slab edges) -------------
const blurred = createCanvas(W, H);
const bctx = blurred.getContext('2d');
bctx.filter = 'blur(2.5px)';
bctx.drawImage(c, 0, 0);
// restore the interior opacity: the original alpha back where opaque, the
// blur only matters at the boundaries
const bid = bctx.getImageData(0, 0, W, H);
const cid = ctx.getImageData(0, 0, W, H);
for (let i = 0; i < W * H; i++) {
  const oa = cid.data[i * 4 + 3];
  if (oa === 255) bid.data[i * 4 + 3] = 255;
  else bid.data[i * 4 + 3] = Math.max(bid.data[i * 4 + 3], Math.min(oa, 255));
  bid.data[i * 4] = cid.data[i * 4]; bid.data[i * 4 + 1] = cid.data[i * 4 + 1]; bid.data[i * 4 + 2] = cid.data[i * 4 + 2];
}
bctx.putImageData(bid, 0, 0);
const out = 'demo/portrait.compo/images/ear-paint.fill.png';
writeFileSync(out, blurred.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'ear-paint', source: out }]);
const review = createCanvas(560, 420);
const rv = review.getContext('2d');
rv.drawImage(blurred, 380, 430, 560, 420, 0, 0, 560, 420);
const o = `demo/genesis-face/ear-details-${Date.now() % 100000}.png`;
writeFileSync(o, review.toBuffer('image/png'));
console.log(o);
