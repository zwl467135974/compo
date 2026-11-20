// corrected: cheek line ends ~(550,649); U tip tops out ~(525,647) —
// bridge THAT 25px horizontal gap; erase the residue dot at (545,705)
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
// cheek end: lowest ink of the thin line, x >= 538 (right of the U tip)
let cheekEnd: [number, number] = [550, 649];
for (let y = 660; y >= 600; y--) {
  let found: [number, number] | null = null;
  for (let x = 566; x >= 538; x--) if (inkAt(x, y)) { found = [x, y]; break; }
  if (found) { cheekEnd = found; break; }
}
// U tip: topmost ink of the fat stroke, x <= 537
let uTip: [number, number] = [525, 647];
for (let y = 630; y <= 675; y++) {
  let found: [number, number] | null = null;
  for (let x = 510; x <= 537; x++) if (inkAt(x, y)) { found = [x, y]; break; }
  if (found) { uTip = found; break; }
}
console.log('cheek end:', cheekEnd, 'U tip:', uTip);
const steps = Math.max(2, Math.ceil(Math.hypot(uTip[0] - cheekEnd[0], uTip[1] - cheekEnd[1])));
for (let s = 0; s <= steps; s++) {
  const x = Math.round(cheekEnd[0] + (uTip[0] - cheekEnd[0]) * s / steps);
  const y = Math.round(cheekEnd[1] + (uTip[1] - cheekEnd[1]) * s / steps);
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    if (dx * dx + dy * dy > 5) continue;
    const i = ((y + dy) * W + x + dx) * 4;
    d[i] = 46; d[i + 1] = 42; d[i + 2] = 38; d[i + 3] = 220;
  }
}
// residue dot at (545,705)
let dot = 0;
for (let y = 696; y <= 714; y++) for (let x = 536; x <= 554; x++) {
  if ((x - 545) ** 2 + (y - 705) ** 2 <= 81 && inkAt(x, y)) dot++;
}
if (dot > 0) {
  for (let y = 696; y <= 714; y++) for (let x = 536; x <= 554; x++) {
    if ((x - 545) ** 2 + (y - 705) ** 2 > 49) continue;
    const i = (y * W + x) * 4;
    d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = 0;
  }
  console.log('dot erased:', dot, 'px');
}
ctx.putImageData(id, 0, 0);
const out = 'demo/genesis-face/line-art-touchup.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: out }]);
console.log('pushed');
