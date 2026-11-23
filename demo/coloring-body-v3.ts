// Body paint v3 — the solid silhouette fill (the photo's hair IS a dark
// mass) with three fixes over v1:
//   the soft tips: the fill alpha ramps out over 10px at each row's fill
//   boundary (no more horizontal chops at the strand tips);
//   the subtle strand variation: the tone wavers slightly across x so the
//   mass reads as hair, not a flat fill;
//   the zones: the hair brown above, the black top below y1140 (outside
//   the chest V), the chest skin inside the collar V.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const la = await loadImage(root + '/images/line-art.png');
const lc = createCanvas(1424, 1796);
const lctx = lc.getContext('2d');
lctx.drawImage(la, 0, 0);
const lid = lctx.getImageData(0, 0, 1424, 1796).data;
const inkAt = (x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= 1424 || y >= 1796) return true;
  return lid[(y * 1424 + x) * 4 + 3] > 40;
};
const body = createCanvas(1424, 1796);
const bctx = body.getContext('2d');
const bd = bctx.createImageData(1424, 1796);
for (let y = 806; y <= 1560; y++) {
  let xl = -1, xr = -1;
  for (let x = 300; x <= 1120; x++) {
    if (inkAt(x, y)) { if (xl < 0) xl = x; xr = x; }
  }
  if (xl < 0) continue;
  const ty = Math.min(1, Math.max(0, (y - 812) / 500));
  for (let x = xl; x <= xr; x++) {
    const o = (y * 1424 + x) * 4;
    if (y >= 1142 && x >= 632 && x <= 798) {
      const t = Math.min(1, (y - 1142) / 260);
      bd.data[o] = Math.round(216 + (228 - 216) * t);
      bd.data[o + 1] = Math.round(182 + (196 - 182) * t);
      bd.data[o + 2] = Math.round(172 + (186 - 172) * t);
      bd.data[o + 3] = 255;
      continue;
    }
    const wav = Math.sin(x / 23 + y / 17) * 4 + Math.sin(x / 61) * 3;
    let r: number, g: number, b: number;
    if (y >= 1100) {
      r = 30 + wav; g = 27 + wav; b = 25 + wav;
    } else {
      r = 58 - ty * 14 + wav; g = 45 - ty * 11 + wav; b = 38 - ty * 9 + wav;
    }
    const edge = Math.min(x - xl, xr - x);
    const a = edge >= 10 ? 255 : Math.round(255 * (0.25 + 0.075 * edge));
    bd.data[o] = Math.max(0, Math.min(255, Math.round(r)));
    bd.data[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
    bd.data[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
    bd.data[o + 3] = a;
  }
}
bctx.putImageData(bd, 0, 0);
const outPath = 'demo/portrait.compo/images/body-paint.png';
writeFileSync(outPath, body.toBuffer('image/png'));
const proj = loadProject(root);
const has = proj.manifest.layers.some((l) => l.id === 'body-paint');
const ops: Array<Record<string, unknown>> = [];
if (has) ops.push({ op: 'replaceImage', id: 'body-paint', source: outPath });
else ops.push({ op: 'addLayer', layer: { id: 'body-paint', kind: 'image', name: '身体·发丝与上衣', visible: true, opacity: 0.95,
  imageFile: 'images/body-paint.png' }, above: 'canvas-tone' });
await applyOps(root, ops);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-body3-full.png', png);
const cur = await loadImage('demo/genesis-face/coloring-body3-full.png');
const cc = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
cc.getContext('2d').drawImage(cur, 0, 0, cc.width, cc.height);
const out = `demo/genesis-face/body3-view-${Date.now() % 100000}.png`;
writeFileSync(out, cc.toBuffer('image/png'));
console.log(out);
