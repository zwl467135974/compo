/**
 * genesis-faceread — the structured face reader (Genesis 识图 instrument).
 *
 * Photo in → structured face data out (demo/genesis-face/face-reading.json).
 * Composes the proven pieces — no ad-hoc vision:
 * - the calibrated skin classifier (thresholds from the probed swatches)
 * - the per-row width profile → outline anchors
 * - the YuNet landmarks (compo-rs facelandmarks — ported into engine-rs)
 * - the palette probes at landmark-relative positions
 *
 * The faceTemplate construction consumes this JSON — the drawn face is
 * generated from the READING, not from a hand-tuned canon.
 *
 * Run: npx tsx scripts/genesis-faceread.ts [photo.png]
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const photoPath = resolve(process.argv[2] ?? 'demo/genesis-face/compare/images/real-id.png');
const img = await loadImage(photoPath);
const W = img.width, H = img.height;
const cv = createCanvas(W, H);
const ctx = cv.getContext('2d');
ctx.drawImage(img, 0, 0);
const d = ctx.getImageData(0, 0, W, H).data;
const px = (x: number, y: number): [number, number, number] => {
  const xx = x < 0 ? 0 : x >= W ? W - 1 : x;
  const yy = y < 0 ? 0 : y >= H ? H - 1 : y;
  const p = (yy * W + xx) * 4;
  return [d[p], d[p + 1], d[p + 2]];
};

// ---- 1. the calibrated skin classifier (probed swatch thresholds) --------
const isSkin = (x: number, y: number): boolean => {
  const [r, g, b] = px(x, y);
  return r >= 138 && r - b >= 24 && r - b <= 62 && r - g >= 14 && r - g <= 48 && g >= b;
};

// per-row longest skin run
const rows: { y: number; x0: number; x1: number; n: number }[] = [];
for (let y = 0; y < H; y++) {
  let b0 = -1, b1 = -1, bN = 0, r0 = -1, r1 = -1;
  for (let x = 0; x <= W; x++) {
    const s = isSkin(x, y);
    if (s) { if (r0 < 0) r0 = x; r1 = x; }
    else if (r0 >= 0 && (x - r1 > 3 || x === W)) {
      const n = r1 - r0 + 1;
      if (n > bN) { bN = n; b0 = r0; b1 = r1; }
      r0 = -1;
    }
  }
  if (bN > 0) rows.push({ y, x0: b0, x1: b1, n: bN });
}

// ---- 2. hairline / chin / maxW from the profile ----
const maxW = Math.max(...rows.map(r => r.n));
const maxRow = rows.find(r => r.n === maxW)!;
const hairRow = rows.find(r => r.n > 0.30 * maxW && rows[rows.indexOf(r) + 1]?.n > 0.30 * maxW)!.y;
// the chin bottom: the UNDER-CHIN SHADOW DIP — walking up the center band
// from below, the luma minimum (the jaw shadow, ~luma 141 at y≈184) marks
// where the bright chin ends; the run-based read fails because the jaw
// and neck form one contiguous skin region
let chinRow = rows[rows.length - 1].y;
const centerEst = Math.round((maxRow.x0 + maxRow.x1) / 2);
{
  const luma = (y: number): number => {
    let acc = 0, n = 0;
    for (let x = centerEst - 8; x <= centerEst + 8; x++) {
      const [r, g, b] = px(x, y);
      acc += 0.3 * r + 0.59 * g + 0.11 * b; n++;
    }
    return acc / n;
  };
  const scanTop = Math.max(hairRow + 30, rows[rows.length - 1].y - 45); // the dip lives in the last ~45 skin rows
  let minLuma = Infinity, minRow = rows[rows.length - 1].y - 2;
  for (let y = rows[rows.length - 1].y - 2; y >= scanTop; y--) {
    const l = luma(y);
    if (l < minLuma) { minLuma = l; minRow = y; }
  }
  chinRow = minRow - 2;
}
const faceH = chinRow - hairRow;
const probeRow = rows.find(r => r.y === Math.round(hairRow + faceH * 0.4))!;
const faceCenter = Math.round((probeRow.x0 + probeRow.x1) / 2);

// ---- 3. the width profile (faceH fractions, half-width in maxW units) ----
const profile: Array<{ t: number; halfW: number }> = [];
for (let i = 0; i <= 20; i++) {
  const t = +(i / 20).toFixed(3);
  const y = Math.round(hairRow + t * faceH);
  const r = rows.find(r2 => r2.y === y) ?? rows.slice().reverse().find(r2 => r2.y <= y);
  if (r) profile.push({ t, halfW: +(r.n / 2 / maxW).toFixed(3) });
}

// ---- 4. the YuNet landmarks (compo-rs facelandmarks) ----------------------
const cli = resolve('engine-rs/target/release/compo-rs.exe');
const out = execFileSync(cli, ['facelandmarks', photoPath], { encoding: 'utf8' });
const faces = JSON.parse(out) as Array<{ score: number; rect: number[]; landmarks: number[][] }>;
const f0 = faces[0];
const keys = ['rightEye', 'leftEye', 'nose', 'mouthRight', 'mouthLeft'];
const landmarks = Object.fromEntries(keys.map((k, i) => [k, [f0.landmarks[i][0], f0.landmarks[i][1]]])) as Record<string, [number, number]>;

// ---- 5. the feature rows as faceH fractions ------------------------------
const eyeY = (landmarks.rightEye[1] + landmarks.leftEye[1]) / 2;
const rowsFrac = {
  brow: 0 as number,
  eyes: +((eyeY - hairRow) / faceH).toFixed(3),
  noseBase: 0 as number,
  mouth: +(((landmarks.mouthLeft[1] + landmarks.mouthRight[1]) / 2 - hairRow) / faceH).toFixed(3),
};
rowsFrac.brow = +(rowsFrac.eyes - 0.115).toFixed(3);
// the nose base: the darkest row (the alar shadow band) between the eyes
// and the mouth, sampled in a ±24px band around the face axis
let noseBaseY = hairRow + 0.72 * faceH, darkBest = 0;
{
  const yFrom = Math.round(eyeY + 14), yTo = Math.round(hairRow + (rowsFrac.mouth - 0.04) * faceH);
  for (let y = yFrom; y <= yTo; y++) {
    let darkN = 0;
    for (let x = Math.round(faceCenter - 24); x <= Math.round(faceCenter + 24); x++) {
      const [r, g, b] = px(x, y);
      if (0.3 * r + 0.59 * g + 0.11 * b < 165) darkN++;
    }
    if (darkN > darkBest) { darkBest = darkN; noseBaseY = y; }
  }
}
rowsFrac.noseBase = +((noseBaseY - hairRow) / faceH).toFixed(3);

// ---- 6. the palette probes (landmark-relative positions) -----------------
const avg = (x: number, y: number): [number, number, number] => {
  let r = 0, g = 0, b = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const [pr, pg, pb] = px(x + dx, y + dy);
    r += pr; g += pg; b += pb; n++;
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
};
const mouthY = Math.round(hairRow + rowsFrac.mouth * faceH);
const browY = Math.round(hairRow + rowsFrac.brow * faceH);
const palette = {
  skinHighlight: avg(Math.round(faceCenter - 13), Math.round(hairRow + 0.18 * faceH)),
  skinMid: avg(Math.round(faceCenter), Math.round(hairRow + 0.35 * faceH)),
  skinShadow: avg(Math.round(faceCenter + Math.round(0.3 * maxW)), Math.round(hairRow + 0.5 * faceH)),
  lips: avg(Math.round(faceCenter), mouthY + 3),
  hairLit: avg(Math.round(faceCenter - Math.round(0.42 * maxW)), Math.max(0, Math.round(hairRow - Math.round(0.08 * faceH)))),
  hairDark: avg(Math.round(faceCenter - Math.round(0.45 * maxW)), Math.round(hairRow + 0.3 * faceH)),
  brow: avg(Math.round(faceCenter - Math.round(0.22 * maxW)), browY),
};

// ---- 7. the derived template constants (what faceTemplate consumes) ------
const derivedTemplate = {
  faceHRatio: +(faceH / H).toFixed(3),
  hairlineRatio: +(hairRow / H).toFixed(3),
  maxHalfRatio: +(maxW / 2 / faceH).toFixed(3),
  rows: rowsFrac,
  // outline anchors: the profile resampled to the template's t grid
  outlineAnchors: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.36, 0.44, 0.55, 0.65, 0.75, 0.85, 0.95, 1].map(t => {
    let best = profile[0];
    for (const p of profile) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    return [+t.toFixed(2), Math.max(0.05, best.halfW)];
  }),
};

const reading = {
  source: photoPath,
  photoSize: [W, H],
  face: { hairlineY: hairRow, chinY: chinRow, faceH, centerX: faceCenter, maxW, maxRowY: maxRow.y },
  profile,
  rows: rowsFrac,
  landmarks,
  landmarkScore: +f0.score.toFixed(3),
  faceRect: f0.rect,
  palette,
  derivedTemplate,
};
writeFileSync('demo/genesis-face/face-reading.json', JSON.stringify(reading, null, 1));
console.log('face-reading.json shipped');
console.log(`faceH=${faceH} hairline=${hairRow} chin=${chinRow} maxW=${maxW} (peak t=${((maxRow.y - hairRow) / faceH).toFixed(2)})  center=${faceCenter}`);
console.log('rows:', JSON.stringify(rowsFrac), ' landmarkScore:', f0.score.toFixed(3));
console.log('palette:', JSON.stringify(palette));
