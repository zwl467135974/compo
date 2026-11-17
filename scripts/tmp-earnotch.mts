import { createCanvas, loadImage } from '@napi-rs/canvas';
const img = await loadImage('demo/genesis-face/compare/images/real-id.png');
const cv = createCanvas(img.width, img.height);
cv.getContext('2d').drawImage(img, 0, 0);
const d = cv.getContext('2d').getImageData(0, 0, img.width, img.height).data;
// the calibrated skin classifier (the same one measureFace uses)
const isSkin = (x: number, y: number): boolean => {
  const p = ((y + 20) * img.width + x) * 4;
  const r = d[p], g = d[p + 1], b = d[p + 2];
  return r >= 138 && r - b >= 24 && r - b <= 62 && r - g >= 14 && r - g <= 48 && g >= b;
};
const tOf = (y: number): number => (y - 20 - 39) / 124; // head box row → t
for (const t of [0.36, 0.42, 0.48, 0.54, 0.60, 0.66, 0.72, 0.80]) {
  const y = Math.round(39 + 20 + t * 124);
  // the LEFT-side skin run: scan x 40..115, find the longest skin run
  let best = { start: -1, end: -1, len: 0 }, cur = { start: -1, len: 0 };
  for (let x = 40; x <= 115; x++) {
    if (isSkin(x, y)) { if (cur.start < 0) cur.start = x; cur.len++; if (cur.len > best.len) best = { start: cur.start, end: x, len: cur.len }; }
    else cur = { start: -1, len: 0 };
  }
  console.log(`t=${t.toFixed(2)} y=${y} longest left skin run: x ${best.start}..${best.end} (len ${best.len})`);
}
