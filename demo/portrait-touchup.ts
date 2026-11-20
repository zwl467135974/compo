// 1) bridge the ~10px gap between the left cheek line's end and the U tip
// 2) erase the old-line residue dot near (545,705)
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const W = 1424, H = 1796;
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.drawImage(la, 0, 0, W, H);
const id = ctx.getImageData(0, 0, W, H);
const d = id.data;
const inkAt = (x: number, y: number): boolean => d[(y * W + x) * 4 + 3] > 40;
// --- locate the gap endpoints in the junction box -----------------------
const bx0 = 505, bx1 = 548, by0 = 610, by1 = 670;
let cheekEnd: [number, number] | null = null, uTip: [number, number] | null = null;
for (let y = by0; y <= by1; y++) {
  for (let x = bx0; x <= bx1; x++) {
    if (!inkAt(x, y)) continue;
    if (y <= 638 && !cheekEnd) cheekEnd = [x, y]; // first ink from the top: cheek end
    if (y > 638) { uTip = [x, y]; break; }        // first ink below: U tip
  }
  if (cheekEnd && uTip) break;
}
// walk to the true tip of each (the lowest ink of the upper cluster, the
// highest of the lower cluster near that column)
if (cheekEnd) {
  for (let y = cheekEnd[1]; y <= 645; y++) for (let x = bx0; x <= bx1; x++) if (inkAt(x, y)) cheekEnd = [x, y];
}
if (uTip) {
  let best = uTip;
  for (let y = uTip[1]; y >= 630; y--) for (let x = bx0; x <= bx1; x++) if (inkAt(x, y)) { best = [x, y]; break; }
  uTip = best;
}
console.log('cheek end:', cheekEnd, 'U tip:', uTip);
if (cheekEnd && uTip) {
  // bridge with a 3px stroke
  const steps = Math.max(2, Math.ceil(Math.hypot(uTip[0] - cheekEnd[0], uTip[1] - cheekEnd[1])));
  for (let s = 0; s <= steps; s++) {
    const x = Math.round(cheekEnd[0] + (uTip[0] - cheekEnd[0]) * s / steps);
    const y = Math.round(cheekEnd[1] + (uTip[1] - cheekEnd[1]) * s / steps);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const px = x + dx, py = y + dy;
      const i = (py * W + px) * 4;
      d[i] = 46; d[i + 1] = 42; d[i + 2] = 38; d[i + 3] = 220;
    }
  }
  console.log('bridged');
}
// --- erase the residue dot near (545,705): ink within r=8, away from the U
let dot = 0;
for (let y = 705 - 9; y <= 705 + 9; y++) {
  for (let x = 545 - 9; x <= 545 + 9; x++) {
    if ((x - 545) ** 2 + (y - 705) ** 2 > 64) continue;
    const i = (y * W + x) * 4;
    if (d[i + 3] > 40 && d[i + 3] < 250) {} // ink found below
    if (d[i + 3] > 40) { dot++; }
  }
}
console.log('dot ink px in r8:', dot);
if (dot > 0 && dot < 300) {
  for (let y = 705 - 9; y <= 705 + 9; y++) {
    for (let x = 545 - 9; x <= 545 + 9; x++) {
      if ((x - 545) ** 2 + (y - 705) ** 2 > 49) continue; // r7
      const i = (y * W + x) * 4;
      d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = 0;
    }
  }
  console.log('dot erased');
}
ctx.putImageData(id, 0, 0);
const out = 'demo/genesis-face/line-art-touchup.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: out }]);
console.log('pushed');
