// chin fix per the owner's verdict: the old jaw/chin lines (the shallow
// traced chin + the floating deep arc) are ERASED below the jaw corners,
// and the owner's drawn U line becomes THE jaw line. The neck verticals
// and the cheek sections above the corners are protected. Revert = copy
// line-art-pre-chinfix.png back.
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
// corner chord: the jaw corners where the cheeks hand over to the jaw
const cax = 580, cay = 705, cbx = 868, cby = 715;
const chordY = (x: number): number => cay + (x - cax) * (cby - cay) / (cbx - cax);
let erased = 0;
for (let y = 694; y <= 830; y++) {
  for (let x = 548; x <= 895; x++) {
    const i = (y * W + x) * 4;
    if (d[i + 3] === 0) continue;
    if (y < chordY(x) + 2) continue; // above the corners: the cheeks stay
    // protect the neck verticals
    if (Math.abs(x - 587) <= 13 && y >= 758) continue;
    if (Math.abs(x - 838) <= 13 && y >= 754) continue;
    d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = 0;
    erased++;
  }
}
ctx.putImageData(id, 0, 0);
// the owner's U line over the cleaned base
const fixes = await loadImage('demo/portrait.compo/images/owner-fixes.png');
ctx.drawImage(fixes, 0, 0, W, H);
const merged = 'demo/genesis-face/line-art-chin-fixed.png';
writeFileSync(merged, c.toBuffer('image/png'));
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: merged }]);
// reset the correction layer so later edits merge cleanly
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'owner-fixes', source: 'demo/portrait.compo/images/owner-fixes-blank.png' }]);
console.log('erased px:', erased, '- merged, pushed');
