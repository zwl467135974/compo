// raw ink runs per row in the chin zone — the drawn jaw's true position
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('demo/portrait.compo/manifest.json', 'utf8'));
const W = manifest.canvas.width, H = manifest.canvas.height;
const masks: Uint8ClampedArray[] = [];
const dims: Array<[number, number, number, number]> = [];
for (const l of manifest.layers) {
  if (!l.imageFile || ['photo-ref', 'line-art'].includes(l.id)) continue;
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
for (let y = 740; y <= 820; y += 8) {
  const runs: string[] = [];
  let s = -1;
  for (let x = 480; x <= 960; x++) {
    if (ink(x, y) && s < 0) s = x;
    else if (!ink(x, y) && s >= 0) { runs.push(`${s}-${x - 1}`); s = -1; }
  }
  if (s >= 0) runs.push(`${s}-960`);
  console.log(`y${y}: ${runs.join('  ')}`);
}
