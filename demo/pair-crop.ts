// Side-by-side 1:1 crops — the PHOTO | the LINE ART (on white) | the
// CURRENT COMPOSITE — for one doc rectangle. The reading tool for every
// "what is really there" question.
// Usage: npx tsx demo/pair-crop.ts x0 y0 w h [scale=1] [tag]
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const [x0, y0, w, h] = [Number(process.argv[2]), Number(process.argv[3]), Number(process.argv[4]), Number(process.argv[5])];
const scale = Number(process.argv[6] ?? 1);
const tag = process.argv[7] ?? 'c';
// the composite WITHOUT the line art (the paint alone) and WITH it
await applyOps(root, [
  { op: 'updateLayer', id: 'photo-ref', patch: { visible: false } },
  { op: 'updateLayer', id: 'line-art', patch: { visible: true } },
]);
const withInk = await loadImage(await renderProjectPng(loadProject(root)));
await applyOps(root, [{ op: 'updateLayer', id: 'line-art', patch: { visible: false } }]);
const paintOnly = await loadImage(await renderProjectPng(loadProject(root)));
await applyOps(root, [{ op: 'updateLayer', id: 'line-art', patch: { visible: true } }]);
const la = await loadImage(root + '/images/line-art.png');
const photo = await loadImage(root + '/images/photo-base.png');
const panels = 4;
const cw = Math.round(w * scale), ch = Math.round(h * scale);
const sheet = createCanvas(cw * panels + (panels - 1) * 8, ch + 24);
const ctx = sheet.getContext('2d');
ctx.fillStyle = '#303030';
ctx.fillRect(0, 0, sheet.width, sheet.height);
const tile = (img: import('@napi-rs/canvas').Image | import('@napi-rs/canvas').Canvas, i: number, label: string): void => {
  const t = createCanvas(w, h);
  const tc = t.getContext('2d');
  tc.fillStyle = '#ffffff';
  tc.fillRect(0, 0, w, h);
  tc.drawImage(img, x0, y0, w, h, 0, 0, w, h);
  ctx.drawImage(t, i * (cw + 8), 24, cw, ch);
  ctx.fillStyle = '#ffffff';
  ctx.font = '15px sans-serif';
  ctx.fillText(label, i * (cw + 8) + 4, 17);
};
tile(photo, 0, `photo (${x0},${y0}) ${w}x${h}`);
tile(la, 1, 'line art');
tile(paintOnly, 2, 'paint only');
tile(withInk, 3, 'composite');
const out = `demo/genesis-face/pair-${tag}-${Date.now() % 100000}.png`;
writeFileSync(out, sheet.toBuffer('image/png'));
console.log(out);
