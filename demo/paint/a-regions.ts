// Colour rebuild, stage A — the REGION masks. Each region is the face
// parser's class shape (geometry only): smoothed, hole-filled, kept as its
// largest connected piece, then resolved by priority (hair over skin over
// cloth) and feathered 1px. No rectangle ever touches an edge again.
// Writes images/<region>.region.png (compo masks) + a contour overlay.
// Usage: npx tsx demo/paint/a-regions.ts
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, smoothBinary, fillHoles, keepLargest, blurField, luma, dilate, erode, smooth1D, writeGrayPng, writeRgbPng } from './lib.js';

const labels = await labelsAtDoc();
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const N = DOC_W * DOC_H;
const of = (classes: number[]): Float32Array => {
  const set = new Set(classes);
  const m = new Float32Array(N);
  for (let i = 0; i < N; i++) m[i] = set.has(labels[i]) ? 1 : 0;
  return m;
};
const union = (a: Float32Array, b: Float32Array): Float32Array => { const o = new Float32Array(N); for (let i = 0; i < N; i++) o[i] = a[i] || b[i] ? 1 : 0; return o; };
const subtract = (a: Float32Array, b: Float32Array): Float32Array => { const o = new Float32Array(N); for (let i = 0; i < N; i++) o[i] = a[i] && !b[i] ? 1 : 0; return o; };
const area = (m: Float32Array): number => { let n = 0; for (let i = 0; i < N; i++) n += m[i]; return n; };

// --- skin: face + both ears + the neck, one continuous piece ----------------
let skin = of([CLS.face, CLS.earA, CLS.earB, CLS.neck]);
skin = smoothBinary(skin, DOC_W, DOC_H, 3.6);
skin = fillHoles(skin, DOC_W, DOC_H); // eyes / brows / nose / lips sit inside the face
skin = keepLargest(skin, DOC_W, DOC_H, 1);
console.log('skin px', area(skin));

// --- hair --------------------------------------------------------------------
let hair = of([CLS.hair]);
hair = smoothBinary(hair, DOC_W, DOC_H, 3.6);
hair = fillHoles(hair, DOC_W, DOC_H);
hair = keepLargest(hair, DOC_W, DOC_H, 1);
console.log('hair px', area(hair));

// --- cloth: the parser's panel ∪ the dark pixels that are not hair -----------
const dark = new Float32Array(N);
for (let i = 0; i < N; i++) dark[i] = luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2]) < 62 ? 1 : 0;
let cloth = union(of([CLS.cloth]), subtract(dark, hair));
cloth = smoothBinary(cloth, DOC_W, DOC_H, 3.6);
cloth = fillHoles(cloth, DOC_W, DOC_H); // the necklace sits on the top
cloth = keepLargest(cloth, DOC_W, DOC_H, 3, 3000); // the centre panel + the two shoulders (the hair curtains part them)
console.log('cloth px', area(cloth));

// The paint's outer silhouette is the photo's own edge — the luma MIDPOINT of
// each soft transition (the silhouette is an ~8px blur) — found by the same
// snap as the skin boundaries, below. A fixed growth does not do: the parser's
// edge sits at the fringe start on the left (3-4px inside the midpoint) and
// already 1-5px OUTSIDE it on the right, so "+3px" made the right side ~7px
// too wide. (The dark hair itself begins another 6-10px inside the midpoint:
// that gradient is not lit — see the hair field in c-layers.ts.)
const backdrop = new Float32Array(N);
for (let i = 0; i < N; i++) backdrop[i] = labels[i] === 0 && luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2]) > 200 ? 1 : 0;
// --- a region boundary snaps to the photo's edge ------------------------------
// The parser draws its boundaries a few px off (it ran on a stretched 512²
// grid): into the ear rim / under the hairline, off the fringe's midpoint.
// Within ±10px of the parse boundary toward the neighbour (and a few px into
// the region), each run end moves to the strongest luminance step of the
// photo row (upright stretches) or column (flat ones); where no step ≥ 35
// (4px means) is found the parse boundary stands.
function snapToNeighbour(hairIn: Float32Array, skinRaw: Float32Array, what = 'hair', IN = 4): Float32Array {
  const Ls = blurField(new Float32Array(N).map((_, i) => luma(photo.d[i * 4], photo.d[i * 4 + 1], photo.d[i * 4 + 2])), DOC_W, DOC_H, 1.0, 255);
  const nearSkin = dilate(skinRaw, DOC_W, DOC_H, 8);
  const OUT = 10, STEP = 35;
  const byRow = Float32Array.from(hairIn), byCol = Float32Array.from(hairIn);
  // the signed region→neighbour step at a candidate boundary (4px means each
  // side), positive where the neighbour side is the lighter one
  const stepAt = (get: (k: number) => number, nDir: -1 | 1): number => {
    let nb = 0, rg = 0;
    for (let k = 1; k <= 4; k++) { nb += get(k * nDir); rg += get(-k * nDir); }
    return (nb - rg) / 4;
  };
  // the best boundary for one run end: the strongest step within OUT px
  // toward the neighbour and IN px into the region, the nearer preferred
  const findStep = (end: number, nDir: -1 | 1, get: (k: number) => number, lim: number): number => {
    let best = 0, bx = end;
    for (let k = -IN; k <= OUT; k++) {
      const cand = end + nDir * k;
      if (cand + 4 >= lim || cand - 4 < 0) continue;
      const st = stepAt((kk) => get(cand + kk), nDir);
      const score = st * (1 - 0.05 * Math.abs(k));
      if (st >= STEP && score > best) { best = score; bx = cand; }
    }
    return bx;
  };
  // One record per run end that had the neighbour just outside: `a` the scan
  // line, `p` the end's position, `sn` where the step says it belongs (its own
  // place when none was found), `side` where the neighbour lies.
  interface Rec { a: number; p: number; sn: number; side: -1 | 1 }
  // Records are chained into TRACKS — consecutive scan lines, same side,
  // positions within 9px — and every track is smoothed along itself before
  // it is rasterized. Rasterizing each scan line's own snapped position drew
  // a comb (lines snapping in and out independently) that read as a stitched
  // fringe along the neckline and a trembling ear rim.
  const layTracks = (recs: Rec[], raster: (r: Rec, pos: number) => void): void => {
    const tracks: Rec[][] = [];
    for (const r of recs) {
      let best: Rec[] | null = null, gap = 9;
      for (const t of tracks) {
        const last = t[t.length - 1];
        const da = r.a - last.a, dp = Math.abs(r.p - last.p);
        if (da < 0 || da > 2 || dp > gap || last.side !== r.side) continue;
        best = t; gap = dp;
      }
      if (best) best.push(r); else tracks.push([r]);
    }
    for (const t of tracks) {
      const win = Math.max(1, Math.min(11, t.length % 2 ? t.length : t.length - 1));
      const sm = smooth1D(new Float32Array(t.map((r) => r.sn)), win);
      t.forEach((r, k) => raster(r, sm[k]));
    }
  };
  // rows: every run end (left and right) with the neighbour just outside
  { const recs: Rec[] = [];
    for (let y = 2; y < DOC_H - 2; y++) {
      for (let x = 1; x < DOC_W; x++) {
        if (!hairIn[y * DOC_W + x] || hairIn[y * DOC_W + x - 1]) continue; // a run starts here
        let e = x;
        while (e + 1 < DOC_W && hairIn[y * DOC_W + e + 1]) e++;
        for (const [end, side] of [[x, -1], [e, 1]] as Array<[number, -1 | 1]>) {
          const out = end + side;
          if (out < 6 || out >= DOC_W - 6 || !nearSkin[y * DOC_W + out]) continue;
          recs.push({ a: y, p: end, side, sn: findStep(end, side, (k) => Ls[y * DOC_W + k], DOC_W) });
        }
        x = e;
      }
    }
    layTracks(recs, (r, pos) => {
      for (let xx = Math.round(r.p - OUT); xx <= Math.round(r.p + OUT); xx++) {
        if (xx < 0 || xx >= DOC_W) continue;
        byRow[r.a * DOC_W + xx] = r.side === -1 ? (xx >= pos ? 1 : 0) : (xx <= pos ? 1 : 0); // the region lies against the neighbour's far side
      }
    });
  }
  // columns: every run end (top and bottom) with the neighbour just outside
  { const recs: Rec[] = [];
    for (let x = 2; x < DOC_W - 2; x++) {
      for (let y = 1; y < DOC_H; y++) {
        if (!hairIn[y * DOC_W + x] || hairIn[(y - 1) * DOC_W + x]) continue;
        let e = y;
        while (e + 1 < DOC_H && hairIn[(e + 1) * DOC_W + x]) e++;
        for (const [end, side] of [[y, -1], [e, 1]] as Array<[number, -1 | 1]>) {
          const out = end + side;
          if (out < 6 || out >= DOC_H - 6 || !nearSkin[out * DOC_W + x]) continue;
          recs.push({ a: x, p: end, side, sn: findStep(end, side, (k) => Ls[k * DOC_W + x], DOC_H) });
        }
        y = e;
      }
    }
    layTracks(recs, (r, pos) => {
      for (let yy = Math.round(r.p - OUT); yy <= Math.round(r.p + OUT); yy++) {
        if (yy < 0 || yy >= DOC_H) continue;
        byCol[yy * DOC_W + r.a] = r.side === -1 ? (yy >= pos ? 1 : 0) : (yy <= pos ? 1 : 0);
      }
    });
  }
  // blend by the boundary's own orientation: an upright edge trusts the row
  // scan, a flat one the column scan
  const b = blurField(hairIn, DOC_W, DOC_H, 3);
  const out = new Float32Array(N);
  for (let y = 1; y < DOC_H - 1; y++) for (let x = 1; x < DOC_W - 1; x++) {
    const i = y * DOC_W + x;
    const gx = Math.abs(b[i + 1] - b[i - 1]), gy = Math.abs(b[i + DOC_W] - b[i - DOC_W]);
    out[i] = gx >= gy ? byRow[i] : byCol[i];
  }
  // the two scans meet at the corners: a light rounding only (the tracks are
  // smooth already)
  let snapped = smoothBinary(out, DOC_W, DOC_H, 1.1);
  snapped = fillHoles(snapped, DOC_W, DOC_H);
  // (component filtering is the caller's: the hair is one piece, the cloth three)
  let moved = 0;
  for (let i = 0; i < N; i++) if (snapped[i] !== hairIn[i]) moved++;
  console.log(what + ' boundary snapped, px moved', moved);
  return snapped;
}
const hairBefore = Float32Array.from(hair);
hair = keepLargest(snapToNeighbour(hair, skin), DOC_W, DOC_H, 1);
// whatever the snap took off the hair beside the skin is skin (the ear rim,
// the hairline the parser had drawn too low)
{ const near = dilate(skin, DOC_W, DOC_H, 12);
  let add = 0;
  for (let i = 0; i < N; i++) if (near[i] && hairBefore[i] && !hair[i]) { skin[i] = 1; add++; }
  skin = smoothBinary(skin, DOC_W, DOC_H, 1.2);
  console.log('skin gained', add, 'px from the snapped hair'); }
// the hair's outer silhouette: the photo's own edge (its midpoint), against
// the white backdrop only — toward skin and cloth the boundary above stands
hair = keepLargest(snapToNeighbour(hair, backdrop, 'hair|backdrop', 8), DOC_W, DOC_H, 1);

// --- the neckline: the cloth's edge snaps to the photo's step the same way ---
{
  const before = Float32Array.from(cloth);
  let snapped = snapToNeighbour(cloth, skin, 'cloth');
  snapped = smoothBinary(snapped, DOC_W, DOC_H, 1.2);
  snapped = keepLargest(snapped, DOC_W, DOC_H, 3, 3000); // the centre panel + the two shoulders
  // only the neckline itself may hand cloth to skin: the smoothing also
  // shaves thin slivers off the shoulders' photo-edge corners, and those
  // must simply be gone (they showed as skin-toned specks on the black top)
  const nearNeck = dilate(skin, DOC_W, DOC_H, 8);
  let toSkin = 0, fromSkin = 0;
  for (let i = 0; i < N; i++) {
    if (before[i] && !snapped[i]) { if (nearNeck[i]) { skin[i] = 1; toSkin++; } }
    else if (!before[i] && snapped[i] && skin[i]) { skin[i] = 0; fromSkin++; }
  }
  // the skin's new edge along the neckline follows the snapped cloth's edge
  skin = smoothBinary(skin, DOC_W, DOC_H, 1.2);
  cloth = snapped;
  console.log('neckline snapped: cloth → skin', toSkin, 'px, skin → cloth', fromSkin, 'px');
  // the shoulders' top edge against the backdrop: the photo's own edge
  let edge = snapToNeighbour(cloth, backdrop, 'cloth|backdrop', 8);
  edge = smoothBinary(edge, DOC_W, DOC_H, 1.2);
  edge = keepLargest(edge, DOC_W, DOC_H, 3, 3000);
  cloth = edge;
}

// --- unassigned pixels inside the subject ------------------------------------
// The parser leaves small patches unassigned (a 15x15 patch of neck at the
// left neckline end came out "background" — the bare canvas showed through
// as a pale patch). Every enclosed gap takes the region that reaches it
// first (label propagation from the regions' pixels).
{
  const owner = new Uint8Array(N);
  for (let i = 0; i < N; i++) owner[i] = hair[i] ? 2 : skin[i] ? 1 : cloth[i] ? 3 : 0;
  const union = new Float32Array(N);
  for (let i = 0; i < N; i++) union[i] = owner[i] ? 1 : 0;
  const filled = fillHoles(union, DOC_W, DOC_H);
  const gap: number[] = [];
  for (let i = 0; i < N; i++) if (filled[i] && !owner[i]) gap.push(i);
  let left = gap.length;
  for (let pass = 0; left > 0 && pass < 200; pass++) {
    const next: number[] = [];
    for (const i of gap) {
      if (owner[i]) continue;
      const x = i % DOC_W;
      const nb = [x > 0 ? i - 1 : -1, x < DOC_W - 1 ? i + 1 : -1, i - DOC_W, i + DOC_W];
      const votes = [0, 0, 0, 0];
      for (const j of nb) if (j >= 0 && j < N && owner[j]) votes[owner[j]]++;
      let best = 0;
      for (let k = 1; k <= 3; k++) if (votes[k] > votes[best]) best = k;
      if (best) owner[i] = best; else next.push(i);
    }
    if (next.length === left) break;
    gap.length = 0;
    gap.push(...next);
    left = next.length;
  }
  let added = 0;
  for (let i = 0; i < N; i++) {
    if (!owner[i] || hair[i] || skin[i] || cloth[i]) continue;
    if (owner[i] === 2) hair[i] = 1; else if (owner[i] === 1) skin[i] = 1; else cloth[i] = 1;
    added++;
  }
  console.log('unassigned pixels inside the subject assigned:', added, 'left:', left);
}

// --- the notch of hair above each ear's top -----------------------------------
// A tongue of hair dips in front of the ear's root in the parser's map (a
// few wisps in the photo). Painted as a solid region it read as a bold
// "check mark" dangling over the ear. The skin is closed there (an opening
// of 7px, confined to a small box over each ear's top).
for (const [bx0, by0, bx1, by1] of [[462, 492, 512, 548], [878, 478, 926, 532]] as Array<[number, number, number, number]>) {
  const zone = (i: number): boolean => { const x = i % DOC_W, y = (i - x) / DOC_W; return x >= bx0 && x <= bx1 && y >= by0 && y <= by1; };
  const local = new Float32Array(N);
  for (let i = 0; i < N; i++) local[i] = zone(i) && skin[i] > 0.5 ? 1 : 0;
  const closed = dilate(erode(local, DOC_W, DOC_H, 7), DOC_W, DOC_H, 7);
  for (let i = 0; i < N; i++) if (closed[i] > 0.5) { skin[i] = 1; hair[i] = 0; }
}
skin = smoothBinary(skin, DOC_W, DOC_H, 1.5);

// --- priority: hair over skin over cloth -------------------------------------
cloth = subtract(cloth, union(skin, hair));
skin = subtract(skin, hair);
// each region overlaps its lower neighbours by 2px before the 1.5px feather:
// two half-transparent edges never both sit over the bare canvas (the pale
// seam the neckline showed). The hair's overlap runs toward skin / cloth
// only — toward the background its edge is the photo's own.
// a 1px feather: wider, the neckline read as a fuzzy bright fringe
const feather = (m: Float32Array): Float32Array => blurField(m, DOC_W, DOC_H, 1.0);
const nearInner = dilate(new Float32Array(N).map((_, i) => (skin[i] || cloth[i] ? 1 : 0)), DOC_W, DOC_H, 3);
const hairWide = dilate(hair, DOC_W, DOC_H, 2);
const hairOverlap = new Float32Array(N).map((_, i) => (hair[i] || (hairWide[i] && nearInner[i]) ? 1 : 0));
const skinM = feather(dilate(skin, DOC_W, DOC_H, 2)), hairM = feather(hairOverlap), clothM = feather(cloth);
// where the hair falls over the black top (both dark), the hair fades in over
// 3px: a straight hard cut between two near-blacks read as a seam
{ const clothNear = dilate(cloth, DOC_W, DOC_H, 8);
  const soft = blurField(hairOverlap, DOC_W, DOC_H, 3.0);
  for (let i = 0; i < N; i++) if (clothNear[i]) hairM[i] = Math.max(hairM[i], soft[i]); }
// the photo is cropped across the chest: every region ends on that ONE
// straight line (the parser's last rows wobbled and the 3px hair growth ran
// past it)
{
  // the photo layer is opaque white outside the subject: the subject's last
  // row is the last DARK row across the middle columns
  let bottom = 0;
  for (let y = DOC_H - 1; y >= 0 && !bottom; y--) for (let x = 600; x < 840; x++) if (luma(photo.d[(y * DOC_W + x) * 4], photo.d[(y * DOC_W + x) * 4 + 1], photo.d[(y * DOC_W + x) * 4 + 2]) < 110) { bottom = y; break; }
  const keep = bottom - 7;
  // ... and on its two vertical cuts: the photo ends there in a hard line (x
  // 240 | 1184), where the feathered masks ended in a 4px grey fringe
  const white = (x: number, y: number): boolean => luma(photo.d[(y * DOC_W + x) * 4], photo.d[(y * DOC_W + x) * 4 + 1], photo.d[(y * DOC_W + x) * 4 + 2]) > 245;
  let cutL = 0, cutR = DOC_W - 1;
  while (cutL < DOC_W - 1 && white(cutL, bottom - 1)) cutL++;
  while (cutR > 0 && white(cutR, bottom - 1)) cutR--;
  for (const m of [skinM, hairM, clothM]) {
    for (let y = keep; y <= bottom - 1; y++) for (let x = 0; x < DOC_W; x++) m[y * DOC_W + x] = m[(keep - 1) * DOC_W + x];
    for (let y = bottom; y < DOC_H; y++) for (let x = 0; x < DOC_W; x++) m[y * DOC_W + x] = 0;
    for (let y = 0; y < DOC_H; y++) for (let x = 0; x < cutL; x++) m[y * DOC_W + x] = 0;
    for (let y = 0; y < DOC_H; y++) for (let x = cutR + 1; x < DOC_W; x++) m[y * DOC_W + x] = 0;
  }
  console.log('regions cut straight at the photo bottom y =' + bottom + ', and at its sides x ' + cutL + ' | ' + cutR);
}
writeGrayPng(ROOT + '/images/skin.region.png', skinM, DOC_W, DOC_H);
writeGrayPng(ROOT + '/images/hair.region.png', hairM, DOC_W, DOC_H);
writeGrayPng(ROOT + '/images/cloth.region.png', clothM, DOC_W, DOC_H);
console.log('regions written');

// --- the contour overlay: the regions over the photo + the line art -----------
const la = await loadRgba(ROOT + '/images/line-art.png');
const edgeOf = (m: Float32Array): Uint8Array => {
  const e = new Uint8Array(N);
  for (let y = 1; y < DOC_H - 1; y++) for (let x = 1; x < DOC_W - 1; x++) {
    const i = y * DOC_W + x;
    if (m[i] >= 0.5 && (m[i - 1] < 0.5 || m[i + 1] < 0.5 || m[i - DOC_W] < 0.5 || m[i + DOC_W] < 0.5)) e[i] = 1;
  }
  return e;
};
const es = edgeOf(skinM), eh = edgeOf(hairM), ec = edgeOf(clothM);
const r = new Float32Array(N), g = new Float32Array(N), b = new Float32Array(N);
const X0 = 260, Y0 = 100, W = 900, H = 1220;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (Y0 + y) * DOC_W + X0 + x, o = y * W + x;
  r[o] = photo.d[i * 4]; g[o] = photo.d[i * 4 + 1]; b[o] = photo.d[i * 4 + 2];
  const a = la.d[i * 4 + 3] / 255;
  if (a > 0.05) { const k = 0.75 * a; r[o] = r[o] * (1 - k) + 20 * k; g[o] = g[o] * (1 - k) + 20 * k; b[o] = b[o] * (1 - k) + 20 * k; }
  if (es[i]) { r[o] = 0; g[o] = 230; b[o] = 255; }
  if (eh[i]) { r[o] = 255; g[o] = 220; b[o] = 0; }
  if (ec[i]) { r[o] = 60; g[o] = 110; b[o] = 255; }
}
const out = `demo/genesis-face/regions-overlay-${Date.now() % 100000}.png`;
writeRgbPng(out, r, g, b, W, H);
console.log(out);
