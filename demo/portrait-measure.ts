// measure the OWNER's hand-drawn corrections from the owner-fixes layer:
// face oval spans per row, hairline dome apex, ear extents
import { loadImage, createCanvas } from '@napi-rs/canvas';

const img = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const c = createCanvas(img.width, img.height);
const ctx = c.getContext('2d');
ctx.drawImage(img, 0, 0);
const d = ctx.getImageData(0, 0, img.width, img.height).data;
const dark = (x: number, y: number): boolean => {
  const p = (y * img.width + x) * 4;
  return d[p + 3] > 60;
};

// per row: all dark runs
const rows: Array<Array<[number, number]>> = [];
for (let y = 0; y < img.height; y += 1) {
  const runs: Array<[number, number]> = [];
  let s = -1;
  for (let x = 0; x < img.width; x++) {
    if (dark(x, y) && s < 0) s = x;
    else if (!dark(x, y) && s >= 0) { runs.push([s, x - 1]); s = -1; }
  }
  if (s >= 0) runs.push([s, img.width - 1]);
  rows[y] = runs;
}
// print rows through the face zone
for (let y = 40; y < img.height; y += 30) {
  const r = rows[y] ?? [];
  console.log('y=' + y, JSON.stringify(r));
}
