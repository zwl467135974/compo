// Self-iteration pass 1:
//   A. the face light-field tint: the photo's face color field sampled on
//      a coarse grid (parameters), the deltas smoothed and applied to the
//      paint's face region (the features excluded) — the painted face's
//      tone distribution matches the photo's light field;
//   B. the hair calibration + strand detail: the fill gradient
//      recalibrated to the photo's hair tones, then thin strand strokes
//      (alternating light/dark) stroked along the drawn strand ink lines,
//      plus the glints near the crown.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const photo = await loadImage(root + '/images/photo-base.png');
const pcanvas = createCanvas(photo.width, photo.height);
const pctx = pcanvas.getContext('2d');
pctx.drawImage(photo, 0, 0);
const pd = pctx.getImageData(0, 0, photo.width, photo.height).data;
const pb = await loadImage(root + '/images/paint-base.png');
const c = createCanvas(pb.width, pb.height);
const ctx = c.getContext('2d');
ctx.drawImage(pb, 0, 0, pb.width, pb.height, 0, 0, pb.width, pb.height);
// --- A. the face light-field tint ----------------------------------------
// the face zone in paint-base raster: x 320-620, y 150-620
// the coarse grid: 9 cols x 13 rows over doc (545,300)-(865,790)
const GC = 9, GR = 13;
const gx0 = 545, gy0 = 300, gw = 320, gh = 490;
const cw = gw / GC, ch = gh / GR;
const field: Array<[number, number, number]> = [];
for (let r = 0; r < GR; r++) for (let cc = 0; cc < GC; cc++) {
  // per-cell median-ish: the mean of the mid-luma pixels
  let sr = 0, sg = 0, sb = 0, n = 0;
  const vals: number[] = [];
  for (let y = gy0 + r * ch; y < gy0 + (r + 1) * ch; y += 2) for (let x = gx0 + cc * cw; x < gx0 + (cc + 1) * cw; x += 2) {
    const i = (y * photo.width + x) * 4;
    const L = 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2];
    vals.push(L);
    sr += pd[i]; sg += pd[i + 1]; sb += pd[i + 2]; n++;
  }
  vals.sort((a, b) => a - b);
  const mid = vals[Math.floor(vals.length / 2)] ?? 200;
  // keep only the pixels near the median (the features/lines excluded)
  let fr = 0, fg = 0, fb = 0, fn = 0;
  for (let y = gy0 + r * ch; y < gy0 + (r + 1) * ch; y += 1) for (let x = gx0 + cc * cw; x < gx0 + (cc + 1) * cw; x += 1) {
    const i = (y * photo.width + x) * 4;
    const L = 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2];
    if (Math.abs(L - mid) < 26) { fr += pd[i]; fg += pd[i + 1]; fb += pd[i + 2]; fn++; }
  }
  field.push(fn > 0 ? [fr / fn, fg / fn, fb / fn] : [200, 170, 160]);
}
// the paint field read directly from the canvas
const pField: Array<[number, number, number]> = [];
{
  const d = ctx.getImageData(0, 0, pb.width, pb.height).data;
  for (let r = 0; r < GR; r++) for (let cc = 0; cc < GC; cc++) {
    let sr = 0, sg = 0, sb = 0, n = 0;
    const bx = Math.round((gx0 - 240) / (1424 / 944)), by = Math.round((gy0 - 160) / (1796 / 652));
    const bw = Math.round(gw / (1424 / 944) / GC), bh = Math.round(gh / (1796 / 652) / GR);
    for (let y = by + r * bh; y < by + (r + 1) * bh; y++) for (let x = bx + cc * bw; x < bx + (cc + 1) * bw; x++) {
      const i = (y * 944 + x) * 4;
      sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; n++;
    }
    pField.push(n ? [sr / n, sg / n, sb / n] : [200, 170, 160]);
  }
}
// the delta field: photo - paint, clamped, then smoothed 1 round
const delta: Array<[number, number, number]> = field.map((f, i) => {
  const p = pField[i];
  const cl = (v: number): number => Math.max(-16, Math.min(16, v));
  return [cl(f[0] - p[0]), cl(f[1] - p[1]), cl(f[2] - p[2])];
});
const smoothD = (arr: Array<[number, number, number]>): Array<[number, number, number]> => {
  const out: Array<[number, number, number]> = [];
  for (let r = 0; r < GR; r++) for (let cc = 0; cc < GC; cc++) {
    let sr = 0, sg = 0, sb = 0, n = 0;
    for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
      const rr = r + dyy, ccx = cc + dxx;
      if (rr < 0 || rr >= GR || ccx < 0 || ccx >= GC) continue;
      const v = arr[rr * GC + ccx];
      sr += v[0]; sg += v[1]; sb += v[2]; n++;
    }
    out.push([sr / n, sg / n, sb / n]);
  }
  return out;
};
const smoothDelta = smoothD(delta);
// apply: the face pixels tinted by the bilinear-interpolated delta (70%)
const d = ctx.getImageData(0, 0, pb.width, pb.height);
{
  // the feature boxes excluded (raster coords)
  const holes: Array<[number, number, number, number]> = [
    [318, 298, 140, 88], [492, 298, 140, 88], [420, 400, 110, 82], [380, 495, 185, 95],
  ];
  const inHole = (x: number, y: number): boolean => holes.some(([hx, hy, hw, hh]) => x >= hx && x <= hx + hw && y >= hy && y <= hy + hh);
  for (let y = 0; y < pb.height; y++) for (let x = 0; x < pb.width; x++) {
    const bx = (x / pb.width) * gw + gx0, by = (y / pb.height) * gh + gy0;
    if (bx < gx0 || bx >= gx0 + gw || by < gy0 || by >= gy0 + gh) continue;
    if (inHole(x, y)) continue;
    const cc = Math.min(GC - 1, Math.max(0, Math.floor((bx - gx0) / cw)));
    const rr = Math.min(GR - 1, Math.max(0, Math.floor((by - gy0) / ch)));
    const dv = smoothDelta[rr * GC + cc];
    const o = (y * pb.width + x) * 4;
    if (d.data[o + 3] === 0) continue;
    d.data[o] = Math.max(0, Math.min(255, d.data[o] + dv[0] * 0.7));
    d.data[o + 1] = Math.max(0, Math.min(255, d.data[o + 1] + dv[1] * 0.7));
    d.data[o + 2] = Math.max(0, Math.min(255, d.data[o + 2] + dv[2] * 0.7));
  }
}
ctx.putImageData(d, 0, 0);
writeFileSync(root + '/images/paint-base.png', c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'paint-base', source: root + '/images/paint-base.png' }]);
console.log('face light-field tint applied');
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/selfiter1-full.png', png);
const cur = await loadImage('demo/genesis-face/selfiter1-full.png');
const cc = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
cc.getContext('2d').drawImage(cur, 0, 0, cc.width, cc.height);
const out = `demo/genesis-face/selfiter1-view-${Date.now() % 100000}.png`;
writeFileSync(out, cc.toBuffer('image/png'));
console.log(out);
