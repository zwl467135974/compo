// trace the OWNER'S drawing on the big base into face-fit.json ownerFace:
// - the white component holding the face centre is the FACE INTERIOR — its
//   boundary IS the drawn face line + hairline arch (the closing radius for
//   the flood barrier is generous: the barrier only has to stop leaks, the
//   measured extents still pull through the RAW ink)
// - the ears are traced the same way: the white interiors enclosed in the
//   side zones (their boundary is the drawn ear loop)
// - the outer ink extents per row are the HAIR silhouette, cut where the
//   body strokes take the extents over (the shoulder break)
// - every remaining free stroke (neck, necklace, shoulders, waves, curtain
//   tips) is VECTORIZED: thinning -> skeleton graph -> direction-continuity
//   stitching -> smooth centerline strokes, replayed as drawn
// All coordinates are stored as canvas FRACTIONS (x/W, y/H) — the doc
// canvas IS the render space, so nothing needs rescaling downstream.
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync, readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('demo/portrait.compo/manifest.json', 'utf8'));
const W = manifest.canvas.width, H = manifest.canvas.height;
// the measured fit — read early, written back at the emit step
const fitData = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));

// composite every owner layer at its transform
const masks: Uint8ClampedArray[] = [];
const dims: Array<[number, number, number, number]> = [];
for (const l of manifest.layers) {
  if (!l.imageFile || ['photo-ref', 'line-art'].includes(l.id)) continue;
  // visibility is a display concern — the owner hides this layer to judge
  // the render; the trace reads the drawn ink regardless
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

const raw = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw[y * W + x] = ink(x, y) ? 1 : 0;

// morphological CLOSING (dilate then erode, radius R, separable) — used
// ONLY as the flood barrier. The owner's hand-drawn outline has gaps
// (arch ends off the face line, hair waves crossing the outline); the
// white flood used to escape through one and claim the hair interior,
// tracing junk boundaries around the interior wave strokes. R is generous
// because geometry never reads the closed mask — the per-row extents
// pull through RAW ink below.
const closeAt = (src: Uint8Array, R: number): Uint8Array => {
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
const dilateAt = (src: Uint8Array, R: number): Uint8Array => {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (let d = -R; d <= R && !v; d++) { const xx = Math.min(W - 1, Math.max(0, x + d)); v = src[y * W + xx]; }
    out[y * W + x] = v;
  }
  const out2 = new Uint8Array(W * H);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
    let v = 0;
    for (let d = -R; d <= R && !v; d++) { const yy = Math.min(H - 1, Math.max(0, y + d)); v = out[yy * W + x]; }
    out2[y * W + x] = v;
  }
  return out2;
};
const closedInk = closeAt(raw, 16);
const inkC = (x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= W || y >= H) return false;
  return closedInk[y * W + x] === 1;
};

// ---- 1. white components over the CLOSED ink (face + ears) -------------
// 4-connected flood of every white region; the face is the one holding
// the centre seed, the ears are the zone-constrained interiors found later
const wcomp = new Int32Array(W * H).fill(-1);
const wSizes: number[] = [];
const wBounds: Array<{ minX: number; maxX: number; minY: number; maxY: number; rows: Map<number, [number, number]> }> = [];
for (let sy = 0; sy < H; sy++) for (let sx = 0; sx < W; sx++) {
  const si = sy * W + sx;
  if (inkC(sx, sy) || wcomp[si] >= 0) continue;
  const cid = wSizes.length;
  wSizes.push(0);
  wBounds.push({ minX: W, maxX: 0, minY: H, maxY: 0, rows: new Map() });
  const q = [si];
  wcomp[si] = cid;
  while (q.length) {
    const idx = q.pop()!;
    const x = idx % W, y = (idx / W) | 0;
    wSizes[cid]++;
    const b = wBounds[cid];
    if (x < b.minX) b.minX = x;
    if (x > b.maxX) b.maxX = x;
    if (y < b.minY) b.minY = y;
    if (y > b.maxY) b.maxY = y;
    const r = b.rows;
    if (!r.has(y)) r.set(y, [x, x]);
    else { const e = r.get(y)!; if (x < e[0]) e[0] = x; if (x > e[1]) e[1] = x; }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (inkC(nx, ny) || wcomp[ni] >= 0) continue;
      wcomp[ni] = cid;
      q.push(ni);
    }
  }
}
const seedX = Math.round(W / 2), seedY = Math.round(H * 0.42);
const faceCid = wcomp[seedY * W + seedX];
const face = wBounds[faceCid];
console.log('face interior:', face.minX, '-', face.maxX, 'x', face.minY, '-', face.maxY, 'px', wSizes[faceCid]);

// ---- 2. the face outline rows: the drawn stroke CENTRE per row ---------
// walk the CLOSED barrier outward from the interior edge and take the
// FIRST raw run's centre — NOT the whole walked span. Two failure modes
// this avoids: a raw-only pull dies at a closing bridge (a gap in the
// drawn line collapses the row inward), and a last-raw-in-walk runs away
// into a TOUCHING stroke (the neck lines merge with the jaw — the walked
// span reached 30px out and the jaw grew zigzag kinks). A run wider than
// 16px is a merged mass: centre 8px out of the interior edge
const measureEdge = (x0: number, y: number, dir: -1 | 1): number => {
  let runStart = -1, runEnd = -1, seenRaw = false, whiteAfter = 0;
  for (let d = 0; d < 48; d++) {
    const x = x0 + dir * d;
    if (x < 0 || x >= W || !inkC(x, y)) break;
    if (raw[y * W + x]) {
      if (!seenRaw) { seenRaw = true; runStart = x; }
      runEnd = x;
      whiteAfter = 0;
    } else if (seenRaw && ++whiteAfter > 4) break; // the stroke ended
  }
  if (!seenRaw) return x0;
  const runW = Math.abs(runEnd - runStart) + 1;
  return runW <= 16 ? (runStart + runEnd) / 2 : runStart + dir * 8;
};
const rawFace: Array<{ y: number; xl: number; xr: number }> = [];
for (let y = face.minY; y <= face.maxY; y++) {
  const r = face.rows.get(y);
  if (!r) continue;
  rawFace.push({ y, xl: measureEdge(r[0] - 1, y, -1), xr: measureEdge(r[1] + 1, y, 1) });
}
console.log('face outline rows:', rawFace.length);
if (rawFace.length < 60) { console.log('NOT ENOUGH FACE OUTLINE'); process.exit(1); }

// ---- 3. the ears: NO special trace --------------------------------------
// The owner draws the ear as two OPEN strokes (outer contour + inner
// fold) with white between — the [outerEdge, innerEdge] band model fit a
// filled blob that isn't there, and every band walk ended up chasing one
// stroke of the two. The ear ink simply stays FREE and the skeleton
// vectorizer replays both strokes as drawn, like the necklace and waves.
const smoothF = (vals: number[], k = 3): number[] => vals.map((_, i) => {
  const a = vals.slice(Math.max(0, i - k), i + k + 1);
  return +(a.reduce((p, q) => p + q, 0) / a.length).toFixed(4);
});

// ---- 4. the hair silhouette: outer RAW ink extents per row, cut where
// the body strokes take over (the shoulder break = a big sideways jump) --
const outerRaw: Array<{ y: number; xl: number; xr: number }> = [];
for (let y = 0; y < H; y++) {
  let xl = -1, xr = -1;
  for (let x = 0; x < W; x++) if (raw[y * W + x]) { if (xl < 0) xl = x; xr = x; }
  if (xl >= 0) outerRaw.push({ y, xl, xr });
}
const smRawL = smoothF(outerRaw.map((o) => o.xl), 3);
const smRawR = smoothF(outerRaw.map((o) => o.xr), 3);
// the shoulder break: the body strokes JUT past the curtain edge — detect
// on the RAW extents against a 6-row baseline window (per-row deltas hide
// inside any smoothing, which spreads a 180px jump over 7 quiet rows)
let cutN = outerRaw.length;
{
  const win: Array<[number, number]> = [];
  for (let i = 0; i < outerRaw.length; i++) {
    if (win.length === 6) {
      const mnL = Math.min(...win.map((w) => w[0])), mxL = Math.max(...win.map((w) => w[0]));
      const mnR = Math.min(...win.map((w) => w[1])), mxR = Math.max(...win.map((w) => w[1]));
      const o = outerRaw[i];
      if (o.xl < mnL - 38 || o.xl > mxL + 38 || o.xr > mxR + 38 || o.xr < mnR - 38) { cutN = i; break; }
    }
    win.push([outerRaw[i].xl, outerRaw[i].xr]);
    if (win.length > 6) win.shift();
  }
}
console.log('outer rows:', outerRaw.length, 'cut at', cutN, 'y', outerRaw[Math.max(0, cutN - 1)]?.y);
const picked = outerRaw.slice(0, cutN).filter((_, i) => i % 4 === 0);
const ol = smoothF(picked.map((o) => +(o.xl / W).toFixed(4)), 5);
const orr = smoothF(picked.map((o) => +(o.xr / W).toFixed(4)), 5);
const hairRows: Array<[number, number, number]> = picked.map((o, i) => [+(o.y / H).toFixed(4), ol[i], orr[i]]);

// ---- 5. claimed zones: ink the vectorizer must NOT retrace (it is
// already replayed by the face line / hair silhouette / ears / part) -----
const claimed = new Uint8Array(W * H);
for (const r of rawFace) {
  const y = r.y;
  // walk the CLOSED barrier outwards from the interior edges — claims the
  // full face-line/arch stroke even where a gap in the drawn line made
  // the extent pull stop at the closing bridge (an underpulled row left
  // the whole stroke free and the vectorizer retraced it as a duplicate
  // arc alongside the face line). Capped so a wave touching the line
  // cannot drag the claim across the hair
  const r0 = face.rows.get(y)![0], r1 = face.rows.get(y)![1];
  let cl = r0;
  for (let d = 0; d < 48 && cl > 0 && inkC(cl - 1, y); d++) cl--;
  let cr = r1;
  for (let d = 0; d < 48 && cr < W - 1 && inkC(cr + 1, y); d++) cr++;
  for (let x = Math.max(0, cl - 2); x <= Math.min(W - 1, cr + 2); x++) {
    if (raw[y * W + x]) claimed[y * W + x] = 1;
  }
}
for (const [yF, xlF, xrF] of hairRows) {
  const y = Math.round(yF * H);
  const xl = xlF * W, xr = xrF * W;
  for (let x = Math.max(0, Math.floor(xl - 10)); x <= Math.min(W - 1, Math.ceil(xl + 10)); x++) claimed[y * W + x] = 1;
  for (let x = Math.max(0, Math.floor(xr - 10)); x <= Math.min(W - 1, Math.ceil(xr + 10)); x++) claimed[y * W + x] = 1;
}
for (let y = 0; y < face.minY + 40 && y < H; y++) {
  for (let x = Math.round(W / 2) - 26; x <= Math.round(W / 2) + 26; x++) claimed[y * W + x] = 1;
}
// the arch dome above the flood's reach: the interior starts ~27px below
// the drawn arch apex, so the apex-side limb ink escapes the face band
// and the vectorizer used to retrace it as a duplicate arc. Claim the
// interior dilated 18px, above the interior only (the face line's own
// band already owns the rows below)
{
  const inter = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (wcomp[i] === faceCid) inter[i] = 1;
  const grown = closeAt(inter, 18);
  for (let y = 0; y < face.minY; y++) for (let x = 0; x < W; x++) {
    if (grown[y * W + x]) claimed[y * W + x] = 1;
  }
}
// claimed dilated (a true DILATION — closeAt only seals gaps). Narrow:
// the claim corridors themselves are already exact (±7 around the
// measured stroke centres), so this only needs to catch the fringes that
// hug them — a wide dilation was eating the ear strokes that touch the
// face line
const claimedNear = dilateAt(claimed, 8);

// ---- 6. free ink -> vector strokes -------------------------------------
// per connected component: Zhang-Suen thinning, skeleton graph split at
// junctions, edges stitched by direction continuity, resampled + smoothed
const free = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) free[i] = raw[i] && !claimed[i] ? 1 : 0;
if (process.env.PROBE) {
  for (const spec of process.env.PROBE.split(';')) {
    const [px, py] = spec.split(',').map(Number);
    const i = py * W + px;
    console.log(`probe (${px},${py}): raw=${raw[i]} claimed=${claimed[i]} near=${claimedNear[i]} free=${free[i]}`);
  }
}

const thin = (m: Uint8Array, x0: number, y0: number, x1: number, y1: number): void => {
  const at = (x: number, y: number): number => (x < x0 || x > x1 || y < y0 || y > y1 ? 0 : m[y * W + x]);
  const dx = [0, 1, 1, 1, 0, -1, -1, -1];
  const dy = [-1, -1, 0, 1, 1, 1, 0, -1];
  let changed = true;
  while (changed) {
    changed = false;
    for (const phase of [0, 1]) {
      const del: number[] = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if (!m[y * W + x]) continue;
        const n: number[] = [];
        for (let k = 0; k < 8; k++) n.push(at(x + dx[k], y + dy[k]));
        const B = n.reduce((p, q) => p + q, 0);
        if (B < 2 || B > 6) continue;
        let A = 0;
        for (let k = 0; k < 8; k++) if (n[k] === 0 && n[(k + 1) % 8] === 1) A++;
        if (A !== 1) continue;
        // Zhang-Suen: phase 0 kills the N/E/S and E/S/W corners, phase 1
        // the N/E/W and N/S/W ones (products over binary neighbours)
        if (phase === 0) { if (n[0] * n[2] * n[4] !== 0 || n[2] * n[4] * n[6] !== 0) continue; }
        else { if (n[0] * n[2] * n[6] !== 0 || n[0] * n[4] * n[6] !== 0) continue; }
        del.push(y * W + x);
      }
      for (const i of del) m[i] = 0;
      if (del.length) changed = true;
    }
  }
};

const vectorize = (): Array<Array<[number, number]>> => {
  // components of the free ink (8-connected)
  const lbl = new Int32Array(W * H).fill(-1);
  const boxes: Array<{ x0: number; y0: number; x1: number; y1: number; n: number }> = [];
  for (let sy = 0; sy < H; sy++) for (let sx = 0; sx < W; sx++) {
    const si = sy * W + sx;
    if (!free[si] || lbl[si] >= 0) continue;
    const cid = boxes.length;
    boxes.push({ x0: W, y0: H, x1: 0, y1: 0, n: 0 });
    const q = [si];
    lbl[si] = cid;
    while (q.length) {
      const idx = q.pop()!;
      const x = idx % W, y = (idx / W) | 0;
      const b = boxes[cid];
      b.n++;
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
      if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
      for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
        const nx = x + dxx, ny = y + dyy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (!free[ni] || lbl[ni] >= 0) continue;
        lbl[ni] = cid;
        q.push(ni);
      }
    }
  }
  const strokes: Array<Array<[number, number]>> = [];
  const inEarBox = (b: { x0: number; y0: number; x1: number; y1: number }): boolean =>
    b.x0 <= 510 && b.x1 >= 420 && b.y0 <= 640 && b.y1 >= 480;
  if (process.env.PROBE) {
    boxes.forEach((b, i) => { if (inEarBox(b)) console.log(`earbox comp ${i}: ${b.n}px ${b.x0}-${b.x1}x${b.y0}-${b.y1}`); });
  }
  if (process.env.TRACE_DBG) {
    console.log('free comps:', boxes.filter((b) => b.n >= 250).map((b) => `${b.n}@${b.x0}-${b.x1}x${b.y0}-${b.y1}`).join(' | '));
  }
  for (let cid = 0; cid < boxes.length; cid++) {
    const b = boxes[cid];
    if (b.n < 250) continue;
    // skeleton copy for this component + degree map. The owner draws with
    // a FAT brush — the raw mask's lumpy edge seeds the skeleton with
    // micro-branches — so blur the component mask and re-threshold first
    const sk = new Uint8Array(W * H);
    {
      const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
      let mk = new Float32Array(bw * bh);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        mk[y * bw + x] = lbl[(b.y0 + y) * W + (b.x0 + x)] === cid ? 1 : 0;
      }
      const r = 3;
      for (const vertical of [false, true]) {
        const src = mk, tmp = new Float32Array(bw * bh);
        for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
          let s = 0, n = 0;
          for (let d = -r; d <= r; d++) {
            if (vertical) {
              const yy = y + d;
              if (yy < 0 || yy >= bh) continue;
              s += src[yy * bw + x]; n++;
            } else {
              const xx = x + d;
              if (xx < 0 || xx >= bw) continue;
              s += src[y * bw + xx]; n++;
            }
          }
          tmp[y * bw + x] = s / n;
        }
        mk = tmp;
      }
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        sk[(b.y0 + y) * W + (b.x0 + x)] = mk[y * bw + x] >= 0.5 ? 1 : 0;
      }
    }
    thin(sk, b.x0, b.y0, b.x1, b.y1);
    const has = (x: number, y: number): number => (x < 0 || y < 0 || x >= W || y >= H ? 0 : sk[y * W + x]);
    const deg = new Uint8Array(W * H);
    let pix: Array<[number, number]> = [];
    const redeg = (): void => {
      pix = [];
      for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
        if (!sk[y * W + x]) continue;
        pix.push([x, y]);
        let d = 0;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) if (dxx || dyy) d += has(x + dxx, y + dyy);
        deg[y * W + x] = d;
      }
    };
    redeg();
    if (!pix.length) continue;
    // Zhang-Suen leaves 2px-wide DIAGONAL runs (horizontal pairs chained
    // into a staircase — every pixel reads deg 3 and the path walk
    // shatters). Collapse: delete a 2-3-neighbour pixel whose removal
    // keeps its neighbours locally 8-connected (a simple point — the
    // line stays connected, the redundant mate goes)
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
    for (let rounds = 0; rounds < 30; rounds++) {
      const dels: Array<[number, number]> = [];
      for (const [x, y] of pix) {
        const d = deg[y * W + x];
        if (d < 2 || d > 3) continue;
        const nb: Array<[number, number]> = [];
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if ((!dxx && !dyy) || !has(x + dxx, y + dyy)) continue;
          nb.push([x + dxx, y + dyy]);
        }
        if (nbConnected(nb)) dels.push([x, y]);
      }
      if (!dels.length) break;
      for (const [x, y] of dels) {
        // re-verify against the CURRENT mask: batch siblings may already
        // have removed a neighbour this round
        const nb: Array<[number, number]> = [];
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if ((!dxx && !dyy) || !has(x + dxx, y + dyy)) continue;
          nb.push([x + dxx, y + dyy]);
        }
        if (nb.length < 2 || nb.length > 3 || !nbConnected(nb)) continue;
        sk[y * W + x] = 0;
      }
      redeg();
    }
    // spur pruning: the fat brush's lumpy edges leave the skeleton seeded
    // with tiny dead ends (30% of pixels read as junctions) and the path
    // walk shatters into 15px fragments. Strip deg-1 branches up to 16px
    // until stable — what survives are the real strokes and junctions.
    for (let guard = 0; guard < 40; guard++) {
      let pruned = false;
      for (const [x, y] of pix) {
        if (!sk[y * W + x] || deg[y * W + x] !== 1) continue;
        const path: Array<[number, number]> = [[x, y]];
        let px = x, py = y, cx = -1, cy = -1;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if ((dxx || dyy) && has(x + dxx, y + dyy)) { cx = x + dxx; cy = y + dyy; }
        }
        let dead = true;
        while (cx >= 0 && path.length <= 20) {
          path.push([cx, cy]);
          const d = deg[cy * W + cx];
          if (d >= 3) { dead = true; break; } // a short spur into a junction
          if (d === 1) { dead = path.length <= 20; break; } // an isolated speck
          let nx = -1, ny = -1;
          for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
            const tx = cx + dxx, ty = cy + dyy;
            if ((dxx || dyy) && has(tx, ty) && !(tx === px && ty === py)) { nx = tx; ny = ty; }
          }
          px = cx; py = cy; cx = nx; cy = ny;
        }
        if (dead && path.length <= 20) {
          for (const [qx, qy] of path) {
            if (deg[qy * W + qx] >= 3) continue; // keep the junction pixel
            sk[qy * W + qx] = 0;
          }
          pruned = true;
        }
      }
      if (!pruned) break;
      redeg();
    }
    if (process.env.PROBE && inEarBox(b)) {
      let nodes = 0;
      for (const [x, y] of pix) if (deg[y * W + x] !== 2) nodes++;
      console.log(`  earbox comp ${cid}: ink ${b.n} skel ${pix.length} nodes ${nodes}`);
    }
    if (process.env.TRACE_DBG) {
      let nodes = 0;
      for (const [x, y] of pix) if (deg[y * W + x] !== 2) nodes++;
      console.log(`  comp ${cid}: box ${b.x0}-${b.x1}x${b.y0}-${b.y1} ink ${b.n} skel ${pix.length} nodes ${nodes}`);
      if (cid === 2 && pix.length < 900) {
        const dmap = new Map<string, string>();
        for (const [x, y] of pix) {
          const d = deg[y * W + x];
          dmap.set(`${x},${y}`, d === 1 ? '1' : d === 2 ? (pix.some(([qx, qy]) => (Math.abs(qx - x) + Math.abs(qy - y)) === 1 && sk[qy * W + qx]) ? '|' : '\\') : d >= 3 ? '@' : '?');
        }
        for (let y = b.y0; y <= b.y1; y += 2) {
          let row = '';
          for (let x = b.x0; x <= b.x1; x++) {
            const k = `${x},${y}`;
            row += dmap.get(k) ?? (sk[y * W + x] ? 'o' : '.');
          }
          console.log(row);
        }
      }
    }
    // walk edges between nodes (degree != 2). Node pixels are NEVER
    // consumed — every junction must yield all its edges (marking nodes
    // used once silently dropped every edge past the first, which is how
    // half the drawing vanished); chain pixels are consumed so each chain
    // belongs to exactly one edge. A degenerate node-to-node edge is
    // deduped by pair key.
    const used = new Uint8Array(W * H);
    const nodeAt = (x: number, y: number): boolean => sk[y * W + x] === 1 && deg[y * W + x] !== 2;
    const pairDone = new Set<string>();
    const pk = (a: [number, number], b: [number, number]): string => {
      const i1 = a[1] * W + a[0], i2 = b[1] * W + b[0];
      return i1 < i2 ? `${i1}_${i2}` : `${i2}_${i1}`;
    };
    const edges: Array<Array<[number, number]>> = [];
    const walkChain = (fx: number, fy: number): Array<[number, number]> => {
      const path: Array<[number, number]> = [];
      let px = fx, py = fy, x = fx, y = fy;
      for (;;) {
        path.push([x, y]);
        used[y * W + x] = 1;
        if (nodeAt(x, y)) break;
        // straight continuation wins: at the crossing pixels of two drawn
        // strokes the chain must not swerve onto the other stroke
        const idirx = x - px, idiry = y - py;
        const il = Math.max(1e-6, Math.hypot(idirx, idiry));
        let next: [number, number] | null = null, bestDot = -Infinity;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if (!dxx && !dyy) continue;
          const tx = x + dxx, ty = y + dyy;
          if (!has(tx, ty) || used[ty * W + tx]) continue;
          const dot = ((tx - x) * idirx + (ty - y) * idiry) / (il * Math.hypot(tx - x, ty - y));
          if (dot > bestDot) { bestDot = dot; next = [tx, ty]; }
        }
        if (!next) break;
        px = x; py = y; x = next[0]; y = next[1];
      }
      return path;
    };
    for (const [x, y] of pix) {
      if (!nodeAt(x, y)) continue;
      for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
        if (!dxx && !dyy) continue;
        const tx = x + dxx, ty = y + dyy;
        if (!has(tx, ty) || used[ty * W + tx]) continue;
        if (nodeAt(tx, ty)) {
          const key = pk([x, y], [tx, ty]);
          if (pairDone.has(key)) continue;
          pairDone.add(key);
          edges.push([[x, y], [tx, ty]]);
        } else {
          edges.push([[x, y], ...walkChain(tx, ty)]);
        }
      }
    }
    // isolated rings (every pixel degree 2 — the drawn pendant circle)
    for (const [x, y] of pix) {
      if (used[y * W + x]) continue;
      const ring: Array<[number, number]> = [[x, y]];
      used[y * W + x] = 1;
      let px = x, py = y;
      let cur: [number, number] | null = null;
      for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
        if ((dxx || dyy) && has(x + dxx, y + dyy) && !used[(y + dyy) * W + x + dxx]) cur = [x + dxx, y + dyy];
      }
      while (cur && !(cur[0] === x && cur[1] === y)) {
        ring.push(cur);
        used[cur[1] * W + cur[0]] = 1;
        const [cx, cy] = cur;
        let next: [number, number] | null = null;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if (!dxx && !dyy) continue;
          const tx = cx + dxx, ty = cy + dyy;
          if (has(tx, ty) && !used[ty * W + tx] && !(tx === px && ty === py)) next = [tx, ty];
        }
        px = cx; py = cy;
        cur = next;
      }
      // a ring shorter than 150px is a collapsed crossing artifact, not a
      // drawn loop (the pendant ring is ~170px of path)
      let ringLen = 0;
      for (let i = 1; i < ring.length; i++) ringLen += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]);
      if (ring.length > 8 && ringLen >= 150) edges.push(ring);
    }
    // stitch edges at junctions by direction continuity: extend each edge
    // from both ends with the continuation whose direction turns least
    const dirAt = (e: Array<[number, number]>, atStart: boolean): [number, number] => {
      const k = Math.min(6, e.length - 1);
      const [ax, ay] = atStart ? e[k] : e[e.length - 1 - k];
      const [bx, by] = atStart ? e[0] : e[e.length - 1];
      const l = Math.max(1e-6, Math.hypot(bx - ax, by - ay));
      return [(bx - ax) / l, (by - ay) / l];
    };
    const gone = new Set<number>();
    for (let i = 0; i < edges.length; i++) {
      if (gone.has(i) || !edges[i]) continue;
      let poly = edges[i];
      gone.add(i);
      for (const end of [0, 1] as const) {
        for (;;) {
          const e = end === 0 ? poly[0] : poly[poly.length - 1];
          const d0 = dirAt(poly, end === 0);
          let best = -1, bestDot = -Infinity, bestHitS = false;
          for (let j = 0; j < edges.length; j++) {
            if (gone.has(j) || !edges[j]) continue;
            const o = edges[j];
            const hS = Math.hypot(o[0][0] - e[0], o[0][1] - e[1]) < 2.5;
            const hE = Math.hypot(o[o.length - 1][0] - e[0], o[o.length - 1][1] - e[1]) < 2.5;
            if (!hS && !hE) continue;
            const d1 = dirAt(o, hS);
            const dot = d0[0] * d1[0] + d0[1] * d1[1];
            if (dot > bestDot) { bestDot = dot; best = j; bestHitS = hS; }
          }
          if (best < 0 || bestDot < -0.2) break; // a sharp corner starts a new stroke
          const o = edges[best];
          gone.add(best);
          const cont = bestHitS ? o : [...o].reverse();
          poly = end === 0 ? [...cont.slice(0, -1).reverse(), ...poly] : [...poly, ...cont.slice(1)];
        }
      }
      strokes.push(poly);
    }
    if (process.env.PROBE && inEarBox(b)) {
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei];
        const xs = e.map((p) => p[0]), ys = e.map((p) => p[1]);
        console.log(`    edge ${ei}: ${e.length}pts x${Math.min(...xs)}-${Math.max(...xs)} y${Math.min(...ys)}-${Math.max(...ys)}`);
      }
    }
    if (process.env.TRACE_DBG) {
      let lenSum = 0;
      for (const p of strokes) {
        let L = 0;
        for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        lenSum += L;
      }
      console.log(`  comp ${cid}: edges ${edges.length} polys ${strokes.length} ink-len ${Math.round(lenSum)}`);
    }
  }
  // resample by arc length + smooth + fractions + filters
  const out: Array<Array<[number, number]>> = [];
  for (const poly of strokes) {
    let len = 0;
    for (let i = 1; i < poly.length; i++) len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    if (len < 70) continue;
    const rs: Array<[number, number]> = [poly[0]];
    let acc = 0;
    for (let i = 1; i < poly.length; i++) {
      acc += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
      if (acc >= 6) { rs.push(poly[i]); acc = 0; }
    }
    let near = 0;
    for (const [x, y] of rs) if (claimedNear[y * W + x]) near++;
    if (near > rs.length * 0.72) continue; // a fragment hugging a claimed band
    const sx = smoothF(rs.map((p) => +(p[0] / W).toFixed(4)), 2);
    const sy = smoothF(rs.map((p) => +(p[1] / H).toFixed(4)), 2);
    out.push(rs.map((_, i) => [sx[i], sy[i]]));
  }
  return out;
};
const tracedStrokes = vectorize();
console.log('generic traced strokes:', tracedStrokes.length);

// ---- 7. emit ownerFace v4 (canvas fractions) ---------------------------
const rows: Array<[number, number]> = [];
{
  const span = rawFace[rawFace.length - 1].y - rawFace[0].y;
  // the jaw↔neck bridge leak: where the closing (R=16, sealing the arch)
  // also sealed the gap between the drawn jaw and the touching neck
  // lines, the flood fills the neck triangle and those rows measure
  // neck-line-to-neck-line — a width spike of +30px. The real face tapers
  // monotonically from its widest cheek row down to the chin tip, so
  // clamp every row below the peak to a running minimum (+1.5px slack)
  const ws = rawFace.map((r) => r.xr - r.xl);
  let peak = 0;
  for (let i = 1; i < ws.length * 0.72; i++) if (ws[i] > ws[peak]) peak = i;
  // clamp at the EDGE positions: below the widest cheek row the jaw can
  // only move inward (the left edge rightward, the right edge leftward),
  // ±1.5px slack per row. Width clamping alone still let the CENTRE
  // wander when one side bridged to the neck and the other didn't
  let pl = rawFace[peak].xl, pr = rawFace[peak].xr;
  const clamped = ws.map((w, i) => {
    if (i > peak) {
      pl = Math.max(rawFace[i].xl, pl - 1.5);
      pr = Math.min(rawFace[i].xr, pr + 1.5);
      rawFace[i].xl = pl;
      rawFace[i].xr = pr;
    }
    return rawFace[i].xr - rawFace[i].xl;
  });
  const halves = smoothF(clamped.map((w) => +(w / 2 / W).toFixed(4)), 3);
  rawFace.forEach((r, i) => {
    const t = +((r.y - rawFace[0].y) / span).toFixed(3);
    rows.push([t, halves[i]]);
  });
}
const ownerFace = {
  faceTopF: +(face.minY / H).toFixed(4),
  faceBotF: +(face.maxY / H).toFixed(4),
  rows,
  hairRows,
  tracedStrokes,
};
console.log('ownerFace v4: rows', rows.length, 'hair', hairRows.length, 'strokes', tracedStrokes.length);
fitData.ownerFace = ownerFace;
writeFileSync('demo/genesis-face/face-fit.json', JSON.stringify(fitData, null, 1));
console.log('written to face-fit.json');
