// THE direct-edit path: the owner's corrections ON the owner-fixes layer
// are merged into the line art as-is — no tracing, no re-measurement.
// Your hand is the data at the line-art stage.
//   npx tsx demo/portrait-merge.ts        -> merge + push to the live view
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const W = 1424, H = 1796;
const la = await loadImage('demo/portrait.compo/images/line-art.png');
const fixes = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.drawImage(la, 0, 0, W, H);
ctx.drawImage(fixes, 0, 0, W, H); // corrections over the line, as drawn
const merged = 'demo/genesis-face/line-art-merged.png';
writeFileSync(merged, c.toBuffer('image/png'));
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'line-art', source: merged }]);
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'owner-fixes', source: 'demo/portrait.compo/images/owner-fixes-blank.png' }]);
console.log('merged into line-art, owner-fixes reset');
