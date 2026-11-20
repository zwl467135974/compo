// trace the OWNER'S drawing on the big base into face-fit.json ownerFace:
// the white connected-component containing the face centre is the FACE
// INTERIOR — its boundary IS the drawn face line + hairline arch; the
// outer ink extents per row are the HAIR/BODY silhouette; the side-zone
// blobs beside the face are the EARS; the remaining ink chains (neck,
// necklace, shoulders, waves) become generic traced strokes.
// All coordinates are stored as canvas FRACTIONS (x/W, y/H) — the doc
// canvas IS the render space, so nothing needs rescaling downstream.
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync, readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('demo/portrait.compo/manifest.json', 'utf8'));
const W = manifest.canvas.width, H = manifest.canvas.height;

// composite every owner layer at its transform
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
if (!masks.length) { console.log('NO OWNER STROKES — draw first'); process.exit(1); }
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

// morphological CLOSING of the ink (dilate then erode, radius R): the
// owner's hand-drawn outline has small gaps — the white flood used to
// escape through one and claim the whole canvas background
const R = 7;
const raw = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw[y * W + x] = ink(x, y) ? 1 : 0;
const dil = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let v = 0;
  for (let d = -R; d <= R && !v; d++) { const xx = Math.min(W - 1, Math.max(0, x + d)); v = raw[y * W + xx]; }
  dil[y * W + x] = v;
}
const closedInk = new Uint8Array(W * H);
for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
  let v = 0;
  for (let d = -R; d <= R && !v; d++) { const yy = Math.min(H - 1, Math.max(0, y + d)); v = dil[yy * W + x]; }
  closedInk[y * W + x] = v;
}
const inkC = (x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= W || y >= H) return false;
  return closedInk[y * W + x] === 1;
};

// ---- 1. the FACE INTERIOR: the white component holding the face centre
const label = new Int32Array(W * H).fill(-1);
const seedX = Math.round(W / 2), seedY = Math.round(H * 0.42);
const queue: number[] = [seedY * W + seedX];
label[seedY * W + seedX] = 0;
const comps: Array<{ minX: number; maxX: number; minY: number; maxY: number; n: number }> = [{ minX: W, maxX: 0, minY: H, maxY: 0, n: 0 }];
const perRow: Array<Map<number, [number, number]>> = [];
while (queue.length) {
  const idx = queue.pop()!;
  const cid = label[idx];
  const x = idx % W, y = (idx / W) | 0;
  const cc = comps[cid];
  if (x < cc.minX) cc.minX = x;
  if (x > cc.maxX) cc.maxX = x;
  if (y < cc.minY) cc.minY = y;
  if (y > cc.maxY) cc.maxY = y;
  cc.n++;
  if (!perRow[y]) perRow[y] = new Map();
  const r = perRow[y].get(cid);
  if (!r) perRow[y].set(cid, [x, x]);
  else { if (x < r[0]) r[0] = x; if (x > r[1]) r[1] = x; }
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const ni = ny * W + nx;
    if (inkC(nx, ny) || label[ni] >= 0) continue;
    label[ni] = cid;
    queue.push(ni);
  }
}
const face = comps[0];
console.log('face interior:', face.minX, '-', face.maxX, 'x', face.minY, '-', face.maxY, 'px', face.n);

// ---- 2. the face outline rows: interior extents pulled halfway through
// the surrounding stroke
const rawFace: Array<{ y: number; xl: number; xr: number }> = [];
for (let y = face.minY; y <= face.maxY; y++) {
  const r = perRow[y]?.get(0);
  if (!r) continue;
  const xlOut = (() => { let x = r[0] - 1, n = 0; while (x >= 0 && ink(x, y) && n < 40) { x--; n++; } return n; })();
  const xrOut = (() => { let x = r[1] + 1, n = 0; while (x < W && ink(x, y) && n < 40) { x++; n++; } return n; })();
  rawFace.push({ y, xl: r[0] - xlOut / 2, xr: r[1] + xrOut / 2 });
}
console.log('face outline rows:', rawFace.length);
if (rawFace.length < 60) { console.log('NOT ENOUGH FACE OUTLINE'); process.exit(1); }

// ---- 3. the HAIR/BODY outer silhouette: global outer ink extents per row
const outer: Array<{ y: number; xl: number; xr: number }> = [];
for (let y = 0; y < H; y++) {
  let xl = -1, xr = -1;
  for (let x = 0; x < W; x++) if (ink(x, y)) { if (xl < 0) xl = x; xr = x; }
  if (xl >= 0) outer.push({ y, xl, xr });
}
console.log('outer rows:', outer.length, 'y', outer[0]?.y, '-', outer[outer.length - 1]?.y);

// ---- 4. the ears: ink runs in the side zones between the face line and
// the hair silhouette
const faceXL = new Map<number, number>(), faceXR = new Map<number, number>();
for (const r of rawFace) { faceXL.set(r.y, r.xl); faceXR.set(r.y, r.xr); }
const traceEar = (side: -1 | 1): Array<[number, number, number]> => {
  const out: Array<[number, number, number]> = [];
  for (let y = face.minY + 30; y <= Math.min(H - 2, face.maxY); y += 2) {
    const fl = faceXL.get(y), fr = faceXR.get(y);
    if (fl === undefined || fr === undefined) continue;
    const runs: Array<[number, number]> = [];
    let s = -1;
    const xa = side < 0 ? Math.max(0, fl - 130) : fr + 4;
    const xb = side < 0 ? fl - 4 : Math.min(W - 1, fr + 130);
    for (let x = xa; x <= xb; x++) {
      if (ink(x, y) && s < 0) s = x;
      else if (!ink(x, y) && s >= 0) { runs.push([s, x - 1]); s = -1; }
    }
    if (s >= 0) runs.push([s, xb]);
    let rs = runs.filter(([a, b]) => b - a >= 3);
    const o = outer.find((oo) => oo.y === y);
    if (o) {
      // drop the outermost run when it hugs the hair silhouette edge —
      // that is the outline stroke, not ear ink
      if (side < 0 && rs.length && Math.abs(rs[0][0] - o.xl) < 14) rs = rs.slice(1);
      else if (side > 0 && rs.length && Math.abs(rs[rs.length - 1][1] - o.xr) < 14) rs = rs.slice(0, -1);
    }
    if (!rs.length) continue;
    const yF = +(y / H).toFixed(4);
    const oF = +((side < 0 ? rs[0][0] : rs[rs.length - 1][1]) / W).toFixed(4);
    const iF = +((side < 0 ? rs[rs.length - 1][1] : rs[0][0]) / W).toFixed(4);
    out.push([yF, oF, iF]);
  }
  return out;
};
const smoothF = (vals: number[], k = 3): number[] => vals.map((_, i) => {
  const a = vals.slice(Math.max(0, i - k), i + k + 1);
  return +(a.reduce((p, q) => p + q, 0) / a.length).toFixed(4);
});
const earRowsL = traceEar(-1);
const earRowsR = traceEar(1);
const smL = smoothF(earRowsL.map((r) => r[1])), smLi = smoothF(earRowsL.map((r) => r[2]));
earRowsL.forEach((r, i) => { r[1] = smL[i]; r[2] = smLi[i]; });
const smR = smoothF(earRowsR.map((r) => r[1])), smRi = smoothF(earRowsR.map((r) => r[2]));
earRowsR.forEach((r, i) => { r[1] = smR[i]; r[2] = smRi[i]; });
console.log('ear rows L/R:', earRowsL.length, '/', earRowsR.length);

// ---- 5. the neck: vertical runs below the chin within the neck window
const chinY = rawFace[rawFace.length - 1].y;
const neckRows: Array<[number, number, number]> = [];
scan: for (let y = chinY + 12; y < H - 4; y += 3) {
  const runs: Array<[number, number]> = [];
  let s = -1;
  for (let x = Math.round(W * 0.38); x < Math.round(W * 0.62); x++) {
    if (ink(x, y) && s < 0) s = x;
    else if (!ink(x, y) && s >= 0) { runs.push([s, x - 1]); s = -1; }
  }
  if (s >= 0) runs.push([s, Math.round(W * 0.62) - 1]);
  // the necklace V-chain hugs the centre — the neck lines never do
  const vs = runs.filter(([a, b]) => b - a <= 30 && Math.abs((a + b) / 2 - W / 2) > 55);
  if (vs.length >= 2) {
    // stop at the first gap: below the neck the body/necklace strokes
    // pollute the window and the lines wander
    if (neckRows.length) {
      const prevY = neckRows[neckRows.length - 1][0] * H;
      if (y - prevY > 24) break scan;
    }
    const l = vs[0], r = vs[vs.length - 1];
    neckRows.push([+(y / H).toFixed(4), +(l[0] / W).toFixed(4), +(r[1] / W).toFixed(4)]);
  }
}
console.log('neck rows:', neckRows.length);

// ---- 6. generic chains: remaining ink (necklace, shoulders, waves, tips)
// raster run-chaining with row overlap; chains claimed by the traced
// zones (face line, hair outline, ears, neck, part line) are dropped
const claimed = (x: number, y: number): boolean => {
  const r = perRow[y]?.get(0);
  if (r && x >= r[0] - 6 && x <= r[1] + 6) return true; // the face line
  for (const [ny, a, b] of neckRows) {
    if (Math.abs(ny * H - y) < 5 && x >= a * W - 9 && x <= b * W + 9) return true;
  }
  return false;
};
const openChains: Array<{ pts: Array<[number, number]>; x0: number; x1: number; lastY: number }> = [];
const closed: Array<Array<[number, number]>> = [];
for (let y = 0; y < H; y++) {
  const runs: Array<[number, number]> = [];
  let s = -1;
  for (let x = 0; x < W; x++) {
    if (ink(x, y) && s < 0) s = x;
    else if (!ink(x, y) && s >= 0) { runs.push([s, x - 1]); s = -1; }
  }
  if (s >= 0) runs.push([s, W - 1]);
  const free = runs.filter(([a, b]) => {
    for (let x = a; x <= b; x++) if (!claimed(x, y)) return true;
    return false;
  });
  const matched = new Set<number>();
  for (const [a, b] of free) {
    let best = -1, bestOv = 0;
    for (let i = 0; i < openChains.length; i++) {
      const oc = openChains[i];
      if (y - oc.lastY > 6) continue;
      const ov = Math.min(b, oc.x1) - Math.max(a, oc.x0);
      if (ov > bestOv) { bestOv = ov; best = i; }
    }
    if (best < 0 || bestOv < 1) {
      openChains.push({ pts: [[(a + b) / 2, y]], x0: a, x1: b, lastY: y });
    } else {
      const oc = openChains[best];
      oc.pts.push([(a + b) / 2, y]);
      oc.x0 = Math.min(oc.x0, a); oc.x1 = Math.max(oc.x1, b); oc.lastY = y;
      matched.add(best);
    }
  }
  for (let i = openChains.length - 1; i >= 0; i--) {
    if (!matched.has(i) && y - openChains[i].lastY > 6) {
      closed.push(openChains[i].pts);
      openChains.splice(i, 1);
    }
  }
}
closed.push(...openChains.filter((oc) => oc.pts.length > 4).map((oc) => oc.pts));
// to strokes: smooth, min length, fractions; drop chains claimed by the
// face line / hair outline / ears / neck / the centre part line
const strokes: Array<Array<[number, number]>> = [];
for (const pts of closed) {
  if (pts.length < 12) continue;
  const mid = pts[Math.floor(pts.length / 2)];
  // the centre part line hugs W/2 above the face apex
  if (Math.abs(mid[0] - W / 2) < 26 && mid[1] < face.minY + 30) continue;
  // the hair outline hugs the outer extents
  let hugsOuter = 0;
  for (const [x, y] of pts) {
    const o = outer.find((oo) => oo.y === y);
    if (o && (Math.abs(x - o.xl) < 12 || Math.abs(x - o.xr) < 12)) hugsOuter++;
  }
  if (hugsOuter > pts.length * 0.6) continue;
  // the face line sits inside the face extents
  let hugsFace = 0;
  for (const [x, y] of pts) {
    const fl = faceXL.get(y), fr = faceXR.get(y);
    if (fl !== undefined && x > fl - 10 && x < fr + 10) hugsFace++;
  }
  if (hugsFace > pts.length * 0.7) continue;
  // the neck window rows
  let hugsNeck = 0;
  for (const [x, y] of pts) {
    for (const [ny, a, b] of neckRows) {
      if (Math.abs(ny * H - y) < 9 && x >= a * W - 9 && x <= b * W + 9) { hugsNeck++; break; }
    }
  }
  if (hugsNeck > pts.length * 0.5) continue;
  const sx = smoothF(pts.map((p) => +(p[0] / W).toFixed(4)), 3);
  const sy = smoothF(pts.map((p) => +(p[1] / H).toFixed(4)), 3);
  strokes.push(pts.map((_, i) => [sx[i], sy[i]]));
}
console.log('generic traced strokes:', strokes.length, '(chains', closed.length + ')');

// ---- 7. emit ownerFace v4 (canvas fractions)
const fitData = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const rows: Array<[number, number]> = [];
{
  const span = rawFace[rawFace.length - 1].y - rawFace[0].y;
  const halves = smoothF(rawFace.map((r) => +((r.xr - r.xl) / 2 / W).toFixed(4)), 3);
  rawFace.forEach((r, i) => {
    const t = +((r.y - rawFace[0].y) / span).toFixed(3);
    rows.push([t, halves[i]]);
  });
}
const hairRows: Array<[number, number, number]> = [];
{
  // mouse jitter + wave noise: resample coarsely and smooth wide — the
  // owner's shape survives, the tremor does not
  const picked = outer.filter((_, i) => i % 6 === 0);
  const ol = smoothF(picked.map((o) => +(o.xl / W).toFixed(4)), 6);
  const orr = smoothF(picked.map((o) => +(o.xr / W).toFixed(4)), 6);
  picked.forEach((o, i) => hairRows.push([+(o.y / H).toFixed(4), ol[i], orr[i]]));
}
const ownerFace = {
  faceTopF: +(face.minY / H).toFixed(4),
  faceBotF: +(face.maxY / H).toFixed(4),
  rows,
  ...(earRowsL.length ? { earRowsL } : {}),
  ...(earRowsR.length ? { earRowsR } : {}),
  ...(neckRows.length ? { neckRows } : {}),
  hairRows,
  tracedStrokes: strokes,
};
console.log('ownerFace v4: rows', rows.length, 'hair', hairRows.length, 'neck', neckRows.length, 'strokes', strokes.length);
fitData.ownerFace = ownerFace;
writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fitData, null, 1));
console.log('written to face-fit.json');
