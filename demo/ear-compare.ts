// side by side, LEFT EAR: the reference photo | the painted stack | painted+ink
// ear zone in DOC space: (410,470)-(560,690); in HEAD-BOX space: (170,310)-(320,530)
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const photo = await loadImage(root + '/images/photo-base.png');
const paint = await loadImage(root + '/images/paint-base.png');
const ear = await loadImage(root + '/images/ear-paint.fill.png');
const earMask = await loadImage(root + '/images/ear-paint.mask.png');
const la = await loadImage(root + '/images/line-art.png');
// doc space for the photo; box space for paint layers
const DX = 410, DY = 470, BX = 170, BY = 310, S = 150, T = 220, Z = 3;
const w = S * Z, h = T * Z;
const c = createCanvas(w * 3 + 20, h);
const ctx = c.getContext('2d');
ctx.fillStyle = '#ddd';
ctx.fillRect(0, 0, c.width, c.height);
// 1. the photo (doc space)
ctx.drawImage(photo, DX, DY, S, T, 0, 0, w, h);
// 2. the painted stack (box space)
const st = createCanvas(S, T);
const sctx = st.getContext('2d');
sctx.drawImage(paint, BX, BY, S, T, 0, 0, S, T);
sctx.globalAlpha = 0.85;
sctx.drawImage(ear, 0, 0, S, T);
sctx.globalAlpha = 0.4;
sctx.drawImage(earMask, 0, 0, S, T);
sctx.globalAlpha = 1;
ctx.drawImage(st, 0, 0, S, T, w + 10, 0, w, h);
// 3. the same + the ink
sctx.globalAlpha = 0.5;
sctx.drawImage(la, DX, DY, S, T, 0, 0, S, T);
sctx.globalAlpha = 1;
ctx.drawImage(st, 0, 0, S, T, (w + 10) * 2 + 10, 0, w, h);
const out = `demo/genesis-face/ear-compare2-${Date.now() % 100000}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
