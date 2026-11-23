// The body fill: rows below the head box painted between the outer ink
// silhouette — the hair brown on the sides (the strands read via the ink
// lines above), the black top (the photo's dark clothing), and the chest
// skin in the collar V. The head-box cut line disappears into the matched
// hair tone at the seam.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const proj = loadProject(root);
const pbL = proj.manifest.layers.find((l) => l.id === 'paint-base');
const pb = await loadImage(root + '/' + pbL.imageFile);
const c = createCanvas(pb.width, pb.height);
const ctx = c.getContext('2d');
ctx.drawImage(pb, 0, 0, pb.width, pb.height, 240, 160, pb.width, pb.height);
const la = await loadImage(root + '/images/line-art.png');
const lac = createCanvas(1424, 1796);
const lactx = lac.getContext('2d');
lactx.drawImage(la, 0, 0);
const lid = lactx.getImageData(0, 0, 1424, 1796).data;
const inkAt = (x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= 1424 || y >= 1796) return true; // the canvas edge bounds
  return lid[(y * 1424 + x) * 4 + 3] > 40;
};
// tones (photo-sampled parameters)
const HAIR_TOP = [58, 45, 38];
const HAIR_BOT = [44, 34, 30];
const CLOTH = [30, 27, 25];
const CHEST_TOP = [216, 182, 172];
const CHEST_BOT = [228, 196, 186];
const body = createCanvas(1424, 1796);
const bctx = body.getContext('2d');
const bd = bctx.createImageData(1424, 1796);
for (let y = 812; y <= 1560; y++) {
  const ty = Math.min(1, Math.max(0, (y - 812) / 500));
  // the row tones: the hair brown blending toward the cloth black lower
  const hr = Math.round(HAIR_TOP[0] + (HAIR_BOT[0] - HAIR_TOP[0]) * ty * 0.7 + (CLOTH[0] - HAIR_BOT[0]) * Math.max(0, ty * 2 - 1) * 0.6);
  const hg = Math.round(HAIR_TOP[1] + (HAIR_BOT[1] - HAIR_TOP[1]) * ty * 0.7 + (CLOTH[1] - HAIR_BOT[1]) * Math.max(0, ty * 2 - 1) * 0.6);
  const hb = Math.round(HAIR_TOP[2] + (HAIR_BOT[2] - HAIR_TOP[2]) * ty * 0.7 + (CLOTH[2] - HAIR_BOT[2]) * Math.max(0, ty * 2 - 1) * 0.6);
  // the outermost ink per row
  let xl = -1, xr = -1;
  for (let x = 300; x <= 1120; x++) {
    if (inkAt(x, y)) { if (xl < 0) xl = x; xr = x; }
  }
  if (xl < 0) continue;
  for (let x = xl; x <= xr; x++) {
    const o = (y * 1424 + x) * 4;
    let r: number, g: number, b: number;
    if (y >= 1142 && x >= 632 && x <= 798) {
      // the chest V skin (below the neck paint's bottom seam)
      const t = Math.min(1, (y - 1142) / 260);
      r = CHEST_TOP[0] + (CHEST_BOT[0] - CHEST_TOP[0]) * t;
      g = CHEST_TOP[1] + (CHEST_BOT[1] - CHEST_TOP[1]) * t;
      b = CHEST_TOP[2] + (CHEST_BOT[2] - CHEST_TOP[2]) * t;
    } else if (y >= 812 && y <= 1160 && x >= 600 && x <= 832) {
      continue; // the neck column — the neck paint already covers it
    } else {
      r = hr; g = hg; b = hb;
    }
    bd.data[o] = r; bd.data[o + 1] = g; bd.data[o + 2] = b; bd.data[o + 3] = 255;
  }
}
bctx.putImageData(bd, 0, 0);
// composite the body fill UNDER the existing paint (the fill goes on the
// canvas-tone layer's position — bake into the paint-base's bottom or a
// separate layer below paint-base): a separate layer keeps it simple
const outPath = 'demo/portrait.compo/images/body-base.png';
writeFileSync(outPath, body.toBuffer('image/png'));
await applyOps(root, [
  { op: 'removeLayer', id: 'body-base' },
  { op: 'addLayer', layer: { id: 'body-base', kind: 'image', name: '身体·底色（发/衣/胸口）', visible: true, opacity: 1,
    imageFile: 'images/body-base.png' }, above: 'canvas-tone' },
]);
const png = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-body-full.png', png);
const cur = await loadImage('demo/genesis-face/coloring-body-full.png');
const cc = createCanvas(Math.round(1424 * 0.72), Math.round(1796 * 0.72));
cc.getContext('2d').drawImage(cur, 0, 0, cc.width, cc.height);
const out = `demo/genesis-face/body-view-${Date.now() % 100000}.png`;
writeFileSync(out, cc.toBuffer('image/png'));
console.log(out);
