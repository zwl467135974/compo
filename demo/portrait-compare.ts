// A/B the owner's drawn strokes against the generated line art:
// (1) line art as base + owner strokes in RED on top
// (2) owner strokes as base + line art in BLUE on top
// (3) side-by-side of both solo
import { loadImage, createCanvas } from '@napi-rs/canvas';

const DIR = 'demo/portrait.compo/images/';
const lineArt = await loadImage(DIR + 'line-art.png');
const owner = await loadImage(DIR + 'owner-fixes.png');
const W = 1424, H = 1796;
const at = (img: typeof lineArt, w: number, h: number) => {
  const c = createCanvas(w, h);
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return c.getContext('2d').getImageData(0, 0, w, h).data;
};
const la = at(lineArt, W, H);
const ow = at(owner, W, H);

// (1) line art base, owner in red
{
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  const idA = ctx.createImageData(W, H); idA.data.set(la); ctx.putImageData(idA, 0, 0);
  const ov = ctx.getImageData(0, 0, W, H);
  for (let i = 0; i < W * H; i++) {
    const a = ow[i * 4 + 3];
    if (a > 40) {
      const p = i * 4;
      ov.data[p] = ov.data[p] * 0.25 + 200 * (a / 255);
      ov.data[p + 1] = ov.data[p + 1] * 0.25 * (1 - a / 255);
      ov.data[p + 2] = ov.data[p + 2] * 0.25 * (1 - a / 255);
    }
  }
  ctx.putImageData(ov, 0, 0);
  const out = `demo/genesis-face/cmp-red-owner-${Date.now() % 100000}.png`;
  await import('node:fs').then((fs) => fs.writeFileSync(out, c.toBuffer('image/png')));
  console.log(out);
}
// (2) owner base, line art in blue
{
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  const idB = ctx.createImageData(W, H); idB.data.set(ow); ctx.putImageData(idB, 0, 0);
  const ov = ctx.getImageData(0, 0, W, H);
  for (let i = 0; i < W * H; i++) {
    const a = la[i * 4 + 3];
    if (a > 40) {
      const p = i * 4;
      ov.data[p] = ov.data[p] * 0.25 * (1 - a / 255);
      ov.data[p + 1] = ov.data[p + 1] * 0.25 * (1 - a / 255);
      ov.data[p + 2] = ov.data[p + 2] * 0.25 + 190 * (a / 255);
    }
  }
  ctx.putImageData(ov, 0, 0);
  const out = `demo/genesis-face/cmp-blue-line-${Date.now() % 100000}.png`;
  await import('node:fs').then((fs) => fs.writeFileSync(out, c.toBuffer('image/png')));
  console.log(out);
}
// (3) side-by-side half-scale
{
  const c = createCanvas(W, Math.round(H / 2));
  const ctx = c.getContext('2d');
  ctx.drawImage(lineArt, 0, 0, W, H, 0, 0, W / 2, H / 2);
  ctx.drawImage(owner, 0, 0, W, H, W / 2, 0, W / 2, H / 2);
  const out = `demo/genesis-face/cmp-side-${Date.now() % 100000}.png`;
  await import('node:fs').then((fs) => fs.writeFileSync(out, c.toBuffer('image/png')));
  console.log(out);
}
