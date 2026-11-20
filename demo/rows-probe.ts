// print rawFace rows 730-800 with interior runs: is the flood leaking at the jaw?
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
const raw = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw[y * W + x] = ink(x, y) ? 1 : 0;
const closed = (src: Uint8Array, R: number): Uint8Array => {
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
const closedInk = closed(raw, 16);
// flood from the face seed
const comp = new Int32Array(W * H).fill(-1);
const seedY = Math.round(H * 0.42), seedX = Math.round(W / 2);
const q = [seedY * W + seedX];
comp[seedY * W + seedX] = 0;
while (q.length) {
  const idx = q.pop()!;
  const x = idx % W, y = (idx / W) | 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const ni = ny * W + nx;
    if (closedInk[ni] || comp[ni] >= 0) continue;
    comp[ni] = 0;
    q.push(ni);
  }
}
const measureEdge = (x0: number, y: number, dir: -1 | 1): number => {
  let runStart = -1, runEnd = -1, seenRaw = false, whiteAfter = 0;
  for (let d = 0; d < 48; d++) {
    const x = x0 + dir * d;
    if (x < 0 || x >= W || !closedInk[y * W + x]) break;
    if (raw[y * W + x]) { if (!seenRaw) { seenRaw = true; runStart = x; } runEnd = x; whiteAfter = 0; }
    else if (seenRaw && ++whiteAfter > 4) break;
  }
  if (!seenRaw) return x0;
  const runW = Math.abs(runEnd - runStart) + 1;
  return runW <= 16 ? (runStart + runEnd) / 2 : runStart + dir * 8;
};
for (let y = 730; y <= 800; y += 6) {
  const r0 = -1, r1 = -1;
  let xl = -1, xr = -1;
  for (let x = 0; x < W; x++) if (comp[x + y * W] === 0) { if (xl < 0) xl = x; xr = x; }
  if (xl < 0) { console.log(`y${y}: no interior`); continue; }
  const ml = measureEdge(xl - 1, y, -1), mr = measureEdge(xr + 1, y, 1);
  console.log(`y${y}: interior ${xl}-${xr} (w ${xr - xl})  measured ${ml.toFixed(0)} / ${mr.toFixed(0)}  (half ${( (mr - ml) / 2).toFixed(0)}, centre ${((ml + mr) / 2).toFixed(0)})`);
}
