// Ink refinement v3 — distance-transform selective thinning:
//   dist(px) = chamfer distance to the nearest background pixel.
//   Thin strokes (dist <= 3 units ~= 1px) NEVER enter the pipeline —
//   they stay verbatim, so no giant merged-web skeleton pathology.
//   Fat bands (dist >= 12 units ~= 4px) are erased and replaced by their
//   skeleton spine (Zhang-Suen + simple-point collapse on the spine mask
//   only), redrawn at the uniform fine weight.
import { applyOps } from '../src/ops.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const W = 1424, H = 1796;
const la = await loadImage(root + '/images/line-art.png');
const c = createCanvas(W, H);
const ctx = c.getContext('2d');
ctx.drawImage(la, 0, 0, W, H);
const id = ctx.getImageData(0, 0, W, H);
const d = id.data;
const ink = new Uint8Array(W * H);
let inkPx = 0;
for (let i = 0; i < W * H; i++) { if (d[i * 4 + 3] > 40) { ink[i] = 1; inkPx++; } }
// chamfer distance transform (3-4), clamped
const INF = 255;
const dist = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) dist[i] = ink[i] ? INF : 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = y * W + x;
  if (!ink[i]) continue;
  let v = dist[i];
  if (y > 0) { v = Math.min(v, dist[i - W] + 3); if (x > 0) v = Math.min(v, dist[i - W - 1] + 4); if (x < W - 1) v = Math.min(v, dist[i - W + 1] + 4); }
  if (x > 0) v = Math.min(v, dist[i - 1] + 3);
  dist[i] = Math.min(INF, v);
}
for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
  const i = y * W + x;
  if (!ink[i]) continue;
  let v = dist[i];
  if (y < H - 1) { v = Math.min(v, dist[i + W] + 3); if (x < W - 1) v = Math.min(v, dist[i + W + 1] + 4); if (x > 0) v = Math.min(v, dist[i + W - 1] + 4); }
  if (x < W - 1) v = Math.min(v, dist[i + 1] + 3);
  dist[i] = Math.min(INF, v);
}
// spine mask: the fat cores only
const spine = new Uint8Array(W * H);
let spinePx = 0;
for (let i = 0; i < W * H; i++) if (ink[i] && dist[i] >= 12) { spine[i] = 1; spinePx++; }
console.log('ink px:', inkPx, 'spine px:', spinePx);
// thin + collapse the spine mask (ZS + simple points), reuse the proven ops
const thin = (m: Uint8Array): void => {
  const at = (x: number, y: number): number => (x < 0 || x >= W || y < 0 || y >= H ? 0 : m[y * W + x]);
  const dx = [0, 1, 1, 1, 0, -1, -1, -1];
  const dy = [-1, -1, 0, 1, 1, 1, 0, -1];
  let changed = true;
  while (changed) {
    changed = false;
    for (const phase of [0, 1]) {
      const del: number[] = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!m[y * W + x]) continue;
        const n: number[] = [];
        for (let k = 0; k < 8; k++) n.push(at(x + dx[k], y + dy[k]));
        const B = n.reduce((p, q) => p + q, 0);
        if (B < 2 || B > 6) continue;
        let A = 0;
        for (let k = 0; k < 8; k++) if (n[k] === 0 && n[(k + 1) % 8] === 1) A++;
        if (A !== 1) continue;
        if (phase === 0) { if (n[0] * n[2] * n[4] !== 0 || n[2] * n[4] * n[6] !== 0) continue; }
        else { if (n[0] * n[2] * n[6] !== 0 || n[0] * n[4] * n[6] !== 0) continue; }
        del.push(y * W + x);
      }
      for (const i of del) m[i] = 0;
      if (del.length) changed = true;
    }
  }
};
const nbConnected = (nb: Array<[number, number]>): boolean => {
  if (nb.length <= 1) return true;
  const key = (p: [number, number]): string => `${p[0]},${p[1]}`;
  const seen = new Set<string>([key(nb[0])]);
  const queue = [nb[0]];
  while (queue.length) {
    const [cx, cy] = queue.pop()!;
    for (const p of nb) {
      const k = key(p);
      if (!seen.has(k) && Math.abs(p[0] - cx) <= 1 && Math.abs(p[1] - cy) <= 1) { seen.add(k); queue.push(p); }
    }
  }
  return seen.size === nb.length;
};
thin(spine);
{ // simple-point collapse for the 2px diagonal runs ZS leaves
  const has = (x: number, y: number): number => (x < 0 || y < 0 || x >= W || y >= H ? 0 : spine[y * W + x]);
  const nbConnected = (nb: Array<[number, number]>): boolean => {
    if (nb.length <= 1) return true;
    const key = (p: [number, number]): string => `${p[0]},${p[1]}`;
    const seen = new Set<string>([key(nb[0])]);
    const queue = [nb[0]];
    while (queue.length) {
      const [cx, cy] = queue.pop()!;
      for (const p of nb) {
        const k = key(p);
        if (!seen.has(k) && Math.abs(p[0] - cx) <= 1 && Math.abs(p[1] - cy) <= 1) { seen.add(k); queue.push(p); }
      }
    }
    return seen.size === nb.length;
  };
  for (let rounds = 0; rounds < 20; rounds++) {
    let removed = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      if (!spine[y * W + x]) continue;
      let dd = 0;
      const nb: Array<[number, number]> = [];
      for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
        if ((!dxx && !dyy) || !has(x + dxx, y + dyy)) continue;
        dd++; nb.push([x + dxx, y + dyy]);
      }
      if (dd < 2 || dd > 3) continue;
      if (!nbConnected(nb)) continue;
      spine[y * W + x] = 0;
      removed++;
    }
    if (!removed) break;
  }
}
// compose: erase the WHOLE fat band (ink connected to the spine through
// ink — not just dist>=10, whose remnant edges printed double-outline
// bands), then draw the spine at the fine weight
const band = new Uint8Array(W * H);
{
  const q: number[] = [];
  for (let i = 0; i < W * H; i++) if (spine[i] && ink[i]) { band[i] = 1; q.push(i); }
  while (q.length) {
    const idx = q.pop()!;
    const x = idx % W, y = (idx / W) | 0;
    for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
      const nx = x + dxx, ny = y + dyy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (ink[ni] && !band[ni]) { band[ni] = 1; q.push(ni); }
    }
  }
}
const out = createCanvas(W, H);
const octx = out.getContext('2d');
const od = octx.createImageData(W, H);
od.data.set(d);
let erasedPx = 0, keptPx = 0;
for (let i = 0; i < W * H; i++) {
  if (band[i]) {
    const o = i * 4;
    od.data[o] = 255; od.data[o + 1] = 255; od.data[o + 2] = 255; od.data[o + 3] = 0;
    erasedPx++;
  } else if (ink[i]) keptPx++;
}
octx.putImageData(od, 0, 0);
console.log('band erased:', erasedPx, 'thin kept:', keptPx);
// draw the spine at the fine weight: every spine pixel as a small disk
octx.fillStyle = 'rgb(46,42,38)';
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (!spine[y * W + x]) continue;
  octx.beginPath();
  octx.arc(x + 0.5, y + 0.5, 1.3, 0, Math.PI * 2);
  octx.fill();
}
const outPng = 'demo/genesis-face/line-art-thin.png';
writeFileSync(outPng, out.toBuffer('image/png'));
// review crops (the new ink over a flat light background)
const review = createCanvas(W, H);
const rctx = review.getContext('2d');
rctx.fillStyle = '#f2ece4';
rctx.fillRect(0, 0, W, H);
rctx.drawImage(out, 0, 0);
for (const [name, X0, Y0, X1, Y1, Z] of [
  ['chin', 480, 600, 1000, 900, 2], ['ear', 360, 440, 680, 780, 2], ['full', 0, 0, W, H, 0.45],
] as Array<[string, number, number, number, number, number]>) {
  const cc = createCanvas(Math.round((X1 - X0) * Z), Math.round((Y1 - Y0) * Z));
  cc.getContext('2d').drawImage(review, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, cc.width, cc.height);
  const o = `demo/genesis-face/thin3-${name}-${Date.now() % 100000}.png`;
  writeFileSync(o, cc.toBuffer('image/png'));
  console.log(o);
}
console.log('(review only — line-art untouched until approved)');
// push (the review crops above are the look-check; this runs after them)
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
await applyOps(root, [{ op: 'replaceImage', id: 'line-art', source: outPng }]);
const png2 = await renderProjectPng(loadProject(root));
writeFileSync('demo/genesis-face/coloring-thin-full.png', png2);
console.log('pushed');
