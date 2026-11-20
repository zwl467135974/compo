// ASCII-dump the skeleton of a chosen free component to see its structure
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('demo/portrait.compo/manifest.json', 'utf8'));
const W = manifest.canvas.width, H = manifest.canvas.height;
const masks: Uint8ClampedArray[] = [];
const dims: Array<[number, number, number, number]> = [];
for (const l of manifest.layers) {
  if (!l.imageFile || ['photo-ref', 'line-art'].includes(l.id)) continue;
  if (l.visible === false) continue;
  const img = await loadImage('demo/portrait.compo/' + l.imageFile);
  const c = createCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  masks.push(c.getContext('2d').getImageData(0, 0, img.width, img.height).data);
  const t = l.transform ?? { x: 0, y: 0, width: img.width, height: img.height };
  dims.push([t.x, t.y, t.width, t.height]);
}
const ink = (x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= W || y >= H) return false;
  for (let k = 0; k < masks.length; k++) {
    const [tx, ty, tw, th] = dims[k];
    const lx = x - tx, ly = y - ty;
    if (lx >= 0 && ly >= 0 && lx < tw && ly < th) {
      const p = (ly * tw + lx) * 4;
      if (masks[k][p + 3] > 60) return true;
    }
  }
  return false;
};
const raw = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw[y * W + x] = ink(x, y) ? 1 : 0;
const closeAt = (src: Uint8Array, R: number): Uint8Array => {
  const dil = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let d = -R; d <= R && !v; d++) { const xx = Math.min(W - 1, Math.max(0, x + d)); v = src[y * W + xx]; }
    dil[y * W + x] = v;
  }
  const out = new Uint8Array(W * H);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
    let v = 0;
    for (let d = -R; d <= R && !v; d++) { const yy = Math.min(H - 1, Math.max(0, y + d)); v = dil[yy * W + x]; }
    out[y * W + x] = v;
  }
  return out;
};
const claimedFace = new Uint8Array(W * H);
// reconstruct a rough claimed zone: everything is free below/right; just dump the raw region
const X0 = 780, Y0 = 230, X1 = 930, Y1 = 440;
let out = '';
for (let y = Y0; y < Y1; y += 2) {
  let row = '';
  for (let x = X0; x < X1; x += 1) row += raw[y * W + x] ? '#' : '.';
  out += row + '\n';
}
console.log(out);
