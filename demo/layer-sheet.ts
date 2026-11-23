// The layer contact sheet — every paint layer composited ALONE over a
// magenta ground (transparent = magenta), so a layer's true footprint and
// its stray blocks are visible without its neighbours hiding them.
// Usage: npx tsx demo/layer-sheet.ts [scale=0.3]
import { loadProject } from '../src/loader.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const scale = Number(process.argv[2] ?? 0.3);
const proj = loadProject(root);
const W = 1424, H = 1796;
const tw = Math.round(W * scale), th = Math.round(H * scale);
type AnyLayer = { id: string; kind: string; imageFile?: string; mask?: { file: string; enabled?: boolean }; transform?: { x: number; y: number; width: number; height: number }; visible?: boolean };
const layers = proj.manifest.layers as unknown as AnyLayer[];
const sheet = createCanvas(tw * 4, (th + 22) * 3);
const sctx = sheet.getContext('2d');
sctx.fillStyle = '#202020';
sctx.fillRect(0, 0, sheet.width, sheet.height);
const read = (file: string): Buffer => readFileSync(root + '/' + file.replace(/^images\//, 'images/'));
let n = 0;
const report: string[] = [];
for (const l of layers) {
  if (l.kind !== 'image' || !l.imageFile) continue;
  const img = await loadImage(read(l.imageFile));
  const tile = createCanvas(W, H);
  const t = tile.getContext('2d');
  t.fillStyle = '#ff00ff';
  t.fillRect(0, 0, W, H);
  if (l.mask && l.mask.enabled !== false) {
    // the layer alone on black, then multiplied by the mask luma
    const solo = createCanvas(W, H);
    const st = solo.getContext('2d');
    if (l.transform) st.drawImage(img, l.transform.x, l.transform.y, l.transform.width, l.transform.height);
    else st.drawImage(img, 0, 0);
    const mimg = await loadImage(read(l.mask.file));
    const mk = createCanvas(W, H);
    const kt = mk.getContext('2d');
    if (l.transform) kt.drawImage(mimg, l.transform.x, l.transform.y, l.transform.width, l.transform.height);
    else kt.drawImage(mimg, 0, 0);
    const sd = st.getImageData(0, 0, W, H);
    const kd = kt.getImageData(0, 0, W, H).data;
    for (let i = 0; i < W * H; i++) sd.data[i * 4 + 3] = Math.round((sd.data[i * 4 + 3] * kd[i * 4]) / 255);
    st.putImageData(sd, 0, 0);
    t.drawImage(solo, 0, 0);
  } else if (l.transform) t.drawImage(img, l.transform.x, l.transform.y, l.transform.width, l.transform.height);
  else t.drawImage(img, 0, 0);
  // the footprint: the opaque-pixel bbox
  const d = t.getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1, cnt = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    if (d[o] !== 255 || d[o + 1] !== 0 || d[o + 2] !== 255) {
      cnt++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  report.push(`${l.id}: img ${img.width}×${img.height}${l.transform ? ` placed (${l.transform.x},${l.transform.y},${l.transform.width}×${l.transform.height})` : ''}${l.mask ? ` mask ${l.mask.file}` : ''} -> painted bbox (${x0},${y0})-(${x1},${y1}) px=${cnt}`);
  const cx = (n % 4) * tw, cy = Math.floor(n / 4) * (th + 22);
  sctx.drawImage(tile, cx, cy + 22, tw, th);
  sctx.fillStyle = '#ffffff';
  sctx.font = '16px sans-serif';
  sctx.fillText(`${l.id}${l.visible === false ? ' (hidden)' : ''}`, cx + 4, cy + 17);
  n++;
}
const out = `demo/genesis-face/layer-sheet-${Date.now() % 100000}.png`;
writeFileSync(out, sheet.toBuffer('image/png'));
console.log(report.join('\n'));
console.log(out);
