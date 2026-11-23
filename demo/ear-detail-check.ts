// ears: faceDetail the fit's parametric ears, then compare against the
// owner's drawn ear structure (the ink guide) — conflict check before
// this becomes the ear of record
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
await applyOps(root, [{ op: 'faceDetail', id: 'photo-ref', into: 'paint-base', regions: ['earL', 'earR'], scale: 4 }]);
const proj = loadProject(root);
const pb = proj.manifest.layers.find((l) => l.id === 'paint-base');
const img = await loadImage(root + '/' + pb.imageFile);
// ear zone in head-box space: left ear ~ (60,240)-(260,420)
const X0 = 40, Y0 = 220, X1 = 300, Y1 = 440, Z = 3;
const c = createCanvas((X1 - X0) * Z, (Y1 - Y0) * Z);
const ctx = c.getContext('2d');
ctx.drawImage(img, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, c.width, c.height);
// overlay the ink lines at 50%: line-art ink at doc (360..660, 440..760)
// maps to head-box ((doc-240)/4) — doc x 360→hb30, 660→105; y 440→(440-160)/4=70, 760→150
const la = await loadImage(root + '/images/line-art.png');
const tmp = createCanvas(300, 220);
const tctx = tmp.getContext('2d');
tctx.drawImage(la, 360, 440, 300, 220, 0, 0, 300, 220);
ctx.globalAlpha = 0.5;
ctx.drawImage(tmp, (30 - X0) * Z, (70 - Y0) * Z, 260 * Z, 220 * Z);
ctx.globalAlpha = 1;
const out = `demo/genesis-face/ear-check-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
