// An overlay crop: `over` (its RGB replaced by one colour, alpha kept) drawn
// on `base`, scaled, next to the bare base. The question it answers is "where
// does a hand-drawn line run against the photo" — e.g. how the owner's ear
// outline sits on the real ear (it lies ON the subject's edge, which is why
// the "remove ink within 6px of the edge" rule shredded it into dashes).
// Usage: npx tsx demo/paint/ink-overlay.ts <scale> <x0> <y0> <w> <h> <tag> <base> <over> [r,g,b]
//   e.g. ... 5 440 480 100 120 earL demo/portrait.compo/images/photo-base.png demo/portrait.compo/images/ink-original.png
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const [scale, x0, y0, w, h, tag, base, over, colour] = process.argv.slice(2);
const S = Number(scale), W = Number(w), H = Number(h);
const [cr, cg, cb] = (colour ?? '0,220,255').split(',').map(Number);
const b = await loadImage(readFileSync(base)), o = await loadImage(readFileSync(over));
const cv = createCanvas((W * S + 6) * 2, H * S);
const g = cv.getContext('2d');
g.imageSmoothingEnabled = false;
const plain = createCanvas(W, H), pg = plain.getContext('2d');
pg.drawImage(b, -Number(x0), -Number(y0));
g.drawImage(plain, 0, 0, W * S, H * S);
const oc = createCanvas(W, H), og = oc.getContext('2d');
og.drawImage(b, -Number(x0), -Number(y0));
const small = createCanvas(W, H), sg = small.getContext('2d');
sg.drawImage(o, -Number(x0), -Number(y0));
sg.globalCompositeOperation = 'source-in';
sg.fillStyle = `rgb(${cr},${cg},${cb})`;
sg.fillRect(0, 0, W, H);
og.drawImage(small, 0, 0);
g.drawImage(oc, W * S + 6, 0, W * S, H * S);
const out = `demo/genesis-face/ink-overlay-${tag}-${Date.now() % 100000}.png`;
writeFileSync(out, cv.toBuffer('image/png'));
console.log(out);
