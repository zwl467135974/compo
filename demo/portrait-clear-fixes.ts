// blank the owner-fixes layer so the owner can draw fresh corrections
import { applyOps } from '../src/ops.js';
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
writeFileSync('demo/portrait.compo/images/owner-fixes.png', (() => {
  const c = createCanvas(1424, 1796);
  return c.toBuffer('image/png'); // fully transparent
})());
await applyOps('demo/portrait.compo', [{ op: 'replaceImage', id: 'owner-fixes', source: 'demo/portrait.compo/images/owner-fixes.png' }]);
console.log('owner-fixes cleared');
