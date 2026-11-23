// A 3x reading sheet for the feature classes: the photo | the photo with the
// parser's class contours — how well the measured feature shapes sit on the
// real ones. Usage: npx tsx demo/paint/inspect-features.ts [x0 y0 w h scale]
import { loadRgba, labelsAtDoc, DOC_W, ROOT, writeRgbPng } from './lib.js';
const [x0, y0, w, h, scale] = [Number(process.argv[2] ?? 560), Number(process.argv[3] ?? 460), Number(process.argv[4] ?? 320), Number(process.argv[5] ?? 290), Number(process.argv[6] ?? 3)];
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const labels = await labelsAtDoc();
const COL: Record<number, [number, number, number]> = { 2: [40, 90, 255], 3: [40, 90, 255], 4: [0, 230, 255], 5: [0, 230, 255], 10: [40, 230, 60], 12: [255, 40, 40], 13: [255, 40, 255] };
// nearest-neighbour upscale of the photo crop, then the contours on top
const W = w * scale, H = h * scale;
const r = new Float32Array(W * H), g = new Float32Array(W * H), b = new Float32Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const sx = x0 + Math.floor(x / scale), sy = y0 + Math.floor(y / scale);
  const i = sy * DOC_W + sx, o = y * W + x;
  r[o] = photo.d[i * 4]; g[o] = photo.d[i * 4 + 1]; b[o] = photo.d[i * 4 + 2];
}
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const i = (y0 + y) * DOC_W + x0 + x;
  const c = labels[i];
  if (!COL[c]) continue;
  const nb = [x > 0 ? labels[i - 1] : -1, x < w - 1 ? labels[i + 1] : -1, y > 0 ? labels[i - DOC_W] : -1, y < h - 1 ? labels[i + DOC_W] : -1];
  if (nb.some((n) => n !== c && (COL[n] || n === 1))) {
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const o = (y * scale + dy) * W + x * scale + dx;
      r[o] = COL[c][0]; g[o] = COL[c][1]; b[o] = COL[c][2];
    }
  }
}
const out = `demo/genesis-face/feat-inspect-${Date.now() % 100000}.png`;
writeRgbPng(out, r, g, b, W, H);
console.log(out);
