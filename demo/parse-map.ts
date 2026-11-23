// The semantic label map of the photo — the 19-class face parser over a
// native-resolution subject crop (NOT the 236×163 head box: a label pixel
// here is ~1 doc px, so class boundaries are usable as region masks).
// Writes the raw labels (class index in every channel) + a colour overlay
// over the photo for reading. The labels are GEOMETRY (a class per point),
// never tone — the colouring stage paints them with parameter colours.
// Usage: npx tsx demo/parse-map.ts
import { parseFaceLabels } from '../src/ml-parse.js';
import { faceParseCensus } from '../src/paint/face-parse-core.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const PARSE_NOTE: Record<number, string> = { 0: 'background', 1: 'skin?', 2: 'brow a', 3: 'brow b', 4: 'eye a', 5: 'eye b', 6: 'eye_g', 7: 'ear a', 8: 'ear b', 9: 'earring', 10: 'nose', 11: '?', 12: 'mouth', 13: '?', 14: 'cloth', 15: 'face', 16: '?', 17: 'hair', 18: '?' };
const photo = await loadImage('demo/portrait.compo/images/photo-base.png');
const pc = createCanvas(photo.width, photo.height);
pc.getContext('2d').drawImage(photo, 0, 0);
const X0 = 180, Y0 = 80, W = 1070, H = 1260;
const crop = pc.getContext('2d').getImageData(X0, Y0, W, H);
const res = await parseFaceLabels({ W, H, data: crop.data }, 'models');
if (!res) throw new Error('the parse model is missing');
const { labels } = res;
console.log('census (pct of the crop):');
for (const c of faceParseCensus(labels)) console.log('  class', c.cls, c.pct.toFixed(2) + '%', c.pct > 0.2 ? PARSE_NOTE[c.cls] ?? '' : '');
// the raw label PNG: cls in R (G = x & 255, B = y & 255 as a sanity carrier)
const raw = createCanvas(W, H);
const rd = raw.getContext('2d').createImageData(W, H);
for (let i = 0; i < W * H; i++) {
  rd.data[i * 4] = labels[i];
  rd.data[i * 4 + 1] = 0;
  rd.data[i * 4 + 2] = 0;
  rd.data[i * 4 + 3] = 255;
}
raw.getContext('2d').putImageData(rd, 0, 0);
writeFileSync('demo/genesis-face/parse-labels.png', raw.toBuffer('image/png'));
writeFileSync('demo/genesis-face/parse-labels.json', JSON.stringify({ X0, Y0, W, H, note: 'class index in the red channel of parse-labels.png; doc px = crop px + (X0,Y0)' }));
// the overlay: the photo with each class tinted
const OV: Record<number, [number, number, number]> = {
  0: [20, 20, 20], 1: [255, 220, 190], 2: [120, 60, 0], 3: [120, 60, 0], 4: [80, 80, 255], 5: [80, 80, 255],
  6: [0, 255, 255], 7: [255, 0, 255], 8: [255, 0, 255], 9: [255, 255, 0], 10: [255, 150, 150], 11: [255, 150, 150],
  12: [200, 0, 0], 13: [255, 150, 150], 14: [100, 100, 200], 15: [255, 200, 170], 16: [255, 200, 170], 17: [90, 45, 20], 18: [90, 45, 20],
};
const ov = createCanvas(W, H);
const od = ov.getContext('2d').createImageData(W, H);
for (let i = 0; i < W * H; i++) {
  const c = OV[labels[i]] ?? [255, 255, 255];
  for (let k = 0; k < 3; k++) od.data[i * 4 + k] = Math.round(crop.data[i * 4 + k] * 0.45 + c[k] * 0.55);
  od.data[i * 4 + 3] = 255;
}
ov.getContext('2d').putImageData(od, 0, 0);
writeFileSync(`demo/genesis-face/parse-overlay-${Date.now() % 100000}.png`, ov.toBuffer('image/png'));
// a pure label map (no photo) with class boundaries, for mask reading
writeFileSync(`demo/genesis-face/parse-map-${Date.now() % 100000}.png`, (() => {
  const m = createCanvas(W, H);
  const md = m.getContext('2d').createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const edge = (x + 1 < W && labels[i + 1] !== labels[i]) || (y + 1 < H && labels[i + W] !== labels[i]) || (x > 0 && labels[i - 1] !== labels[i]) || (y > 0 && labels[i - W] !== labels[i]);
    const c = OV[labels[i]] ?? [255, 255, 255];
    for (let k = 0; k < 3; k++) md.data[i * 4 + k] = edge ? 0 : c[k];
    md.data[i * 4 + 3] = 255;
  }
  m.getContext('2d').putImageData(md, 0, 0);
  return m.toBuffer('image/png');
})());
console.log('written: parse-labels.png/json, parse-overlay-*.png, parse-map-*.png');

