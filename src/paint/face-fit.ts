/**
 * face-fit — the FACE READ + FIT module (P4.3, the Genesis face line):
 * reads a photo densely (matte → masked low-pass field → palette → light
 * placement) and FITS the parameters our own renderer paints with. The
 * photo's pixels never enter the output — only parameters do (the owner's
 * correction, 2026-11-16).
 *
 * Consumers: the `faceFit`/`faceRender`/`planStrokes` ops (CLI/MCP), the
 * MCP composite tool, and the editor's face-paint panel.
 *
 * Geometry: compo-rs YuNet landmarks when available (the native CLI), a
 * pure-TS skin-run + dark-band fallback otherwise (the calibrated
 * classifier from scripts/genesis-faceread).
 */
import { renderHead as renderHeadRef, outlineHalf, hairHalfAt } from './facetemplate.js';

export interface FaceFitData {
  /** fitted geometry, head-box px + ratios */
  W: number;
  H: number;
  faceHpx: number;
  yHairline: number;
  centerX: number;
  faceH: number; // faceHpx / H
  rows: { brow: number; eyes: number; noseBase: number; mouth: number };
  eyeOffset: { left: number; right: number };
  landmarksUsed: boolean;
  /** the fitted palette (0..255) */
  skin: { lit: [number, number, number]; mid: [number, number, number]; shadow: [number, number, number]; deep: [number, number, number] };
  hair: { lit: [number, number, number]; base: [number, number, number]; dark: [number, number, number] };
  anchors: {
    irisL: [number, number, number];
    irisR: [number, number, number];
    lipUp: [number, number, number];
    lipLo: [number, number, number];
  };
  /** the light-placement correction grid (parameters, not pixels) */
  gcell: number;
  gcols: number;
  grows: number;
  mult: number[];
  /** the dense field (planner colour sampling), 6px cells */
  fcell: number;
  fcols: number;
  frows: number;
  frgb: number[];
  fcov: number[];
  /** high-frequency residual per field cell (0..1) — WHERE texture lives */
  residual: number[];
  /** hair flow angle per field cell (radians; hair cells only) — WHERE
   *  strands run */
  flow: number[];
}

export interface FaceFitOptions {
  modelRoot?: string; // the matte model root (models/)
  matteBytes?: Uint8Array; // a pre-computed matte PNG (white = subject)
  /** landmarks [x,y] photo coords: rightEye, leftEye, nose, mouthRight, mouthLeft */
  landmarks?: Array<[number, number]>;
  /** pin the feature rows (head-box ratios) — skips the landmark override */
  rows?: { brow?: number; eyes?: number; noseBase?: number; mouth?: number };
  /** pin the per-eye vertical asymmetry (head-box ratio) */
  eyeOffset?: { left: number; right: number };
  faceH?: number; // the head-box ratio (default measured/canon 0.761)
}

export interface FacePixels {
  W: number;
  H: number;
  data: Uint8ClampedArray;
}

/** the calibrated skin classifier (probed on the sample photo) */
function isSkin(d: Uint8ClampedArray, W: number, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= W) return false;
  const p = (y * W + x) * 4;
  const r = d[p], g = d[p + 1], b = d[p + 2];
  return r >= 138 && r - b >= 24 && r - b <= 62 && r - g >= 14 && r - g <= 48 && g >= b;
}

/** pure-TS geometry: skin-run rows → hairline/chin/center/maxW; the nose
 *  base by the dark-band search; the brow/eyes from the canon offsets */
export function measureFace(pix: FacePixels): {
  yHairline: number; chinY: number; centerX: number; maxW: number; faceHpx: number;
  rows: { brow: number; eyes: number; noseBase: number; mouth: number };
} {
  const { W, H, data: d } = pix;
  const lum = (x: number, y: number): number => {
    const p = (y * W + x) * 4;
    return 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];
  };
  // per-row longest skin run
  const rows: Array<{ y: number; x0: number; x1: number; n: number }> = [];
  for (let y = 0; y < H; y++) {
    let r0 = -1, r1 = -1, b0 = -1, b1 = -1, bN = 0;
    for (let x = 0; x <= W; x++) {
      const skin = x < W && isSkin(d, W, x, y);
      if (skin) { if (r0 < 0) r0 = x; r1 = x; }
      else if (r0 >= 0 && (x - r1 > 3 || x === W)) {
        const n = r1 - r0 + 1;
        if (n > bN) { bN = n; b0 = r0; b1 = r1; }
        r0 = -1;
      }
    }
    if (bN > 0) rows.push({ y, x0: b0, x1: b1, n: bN });
  }
  if (!rows.length) throw new Error('faceFit: no skin detected in the image');
  const maxRow = rows.reduce((a, b) => (b.n > a.n ? b : a));
  const maxW = maxRow.n;
  // hairline: the first row reaching 30% of max width with the next row too
  let yHairline = rows[0].y;
  for (let i = 0; i < rows.length - 1; i++) {
    if (rows[i].n > 0.30 * maxW && rows[i + 1].n > 0.30 * maxW) { yHairline = rows[i].y; break; }
  }
  // chin: the under-chin shadow dip — walk up the centre band for the luma
  // minimum in the last ~45 skin rows (the calibrated read)
  const centerEst = Math.round((maxRow.x0 + maxRow.x1) / 2);
  const lastSkin = rows[rows.length - 1].y;
  const scanTop = Math.max(yHairline + 30, lastSkin - 45);
  let minLuma = Infinity, chinY = lastSkin - 2;
  for (let y = lastSkin - 2; y >= scanTop; y--) {
    let l = 0, n = 0;
    for (let x = centerEst - 8; x <= centerEst + 8; x++) { l += lum(x, y); n++; }
    l /= n;
    if (l < minLuma) { minLuma = l; chinY = y; }
  }
  const faceHpx = chinY - yHairline;
  const centerX = centerEst;
  // the nose base: the darkest band between the eye line and the mouth line
  const probeRow = Math.round(yHairline + faceHpx * 0.4);
  const probe = rows.find((r) => r.y === probeRow) ?? maxRow;
  let noseBaseY = Math.round(yHairline + 0.68 * faceHpx), darkBest = 0;
  const yFrom = Math.round(yHairline + 0.45 * faceHpx);
  const yTo = Math.round(yHairline + 0.72 * faceHpx);
  for (let y = yFrom; y <= yTo; y++) {
    let darkN = 0;
    for (let x = centerX - 24; x <= centerX + 24; x++) if (lum(x, y) < 165) darkN++;
    if (darkN > darkBest) { darkBest = darkN; noseBaseY = y; }
  }
  const rowsM = {
    brow: +((yHairline + 0.283 * faceHpx - yHairline) / faceHpx).toFixed(3),
    eyes: +((probeRow - yHairline) / faceHpx).toFixed(3),
    noseBase: +((noseBaseY - yHairline) / faceHpx).toFixed(3),
    mouth: +((yHairline + 0.754 * faceHpx - yHairline) / faceHpx).toFixed(3),
  };
  return { yHairline, chinY, centerX, maxW, faceHpx, rows: rowsM };
}

/** the full fit: matte → masked 3px field → two-stage palette/grid fit */
export function fitFace(
  pix: FacePixels,
  matteRaw: Uint8Array | null,
  opts: FaceFitOptions = {},
): FaceFitData {
  const { W, H, data: pd } = pix;
  const pPx = (x: number, y: number): [number, number, number] => {
    const p = ((y | 0) * W + (x | 0)) * 4;
    return [pd[p], pd[p + 1], pd[p + 2]];
  };
  // the subject mask (raw W*H map, white = subject, 0..255)
  let mAt: (x: number, y: number) => number = () => 1;
  if (matteRaw) {
    mAt = (x, y) => matteRaw[((y | 0) * W + (x | 0))] / 255;
  }
  // geometry
  const measured = measureFace(pix);
  const yHairline = measured.yHairline;
  // opts.faceH pins the head-box ratio (faceH = faceHpx / H) — otherwise
  // the measured value serves, UNLESS it ran out of the plausible band
  // (the skin-run measure fails on tight crops; the head-box convention
  // puts faceH ≈ 0.76 — the calibrated-photo value)
  const ratio = measured.faceHpx / H;
  const faceHpx = opts.faceH ? Math.round(H * opts.faceH)
    : (ratio > 0.65 && ratio < 0.85 ? measured.faceHpx : Math.round(H * 0.761));
  const faceH = +(faceHpx / H).toFixed(4);
  const centerX = measured.centerX;
  // landmark rows when provided (YuNet), else the caller's rows, else the
  // measured/canon rows
  let rows: { brow: number; eyes: number; noseBase: number; mouth: number } = {
    brow: opts.rows?.brow ?? measured.rows.brow,
    eyes: opts.rows?.eyes ?? measured.rows.eyes,
    noseBase: opts.rows?.noseBase ?? measured.rows.noseBase,
    mouth: opts.rows?.mouth ?? measured.rows.mouth,
  };
  let eyeOffset = opts.eyeOffset ? { ...opts.eyeOffset } : { left: 0, right: 0 };
  if (opts.landmarks && opts.landmarks.length >= 5) {
    const [re, le] = opts.landmarks;
    const eyeMid = (le[1] + re[1]) / 2;
    eyeOffset = {
      left: +((le[1] - eyeMid) / faceHpx).toFixed(4),
      right: +((re[1] - eyeMid) / faceHpx).toFixed(4),
    };
    rows = {
      brow: rows.brow,
      eyes: +((eyeMid - yHairline) / faceHpx).toFixed(3),
      noseBase: +((opts.landmarks[2][1] - yHairline) / faceHpx).toFixed(3),
      mouth: +(((opts.landmarks[3][1] + opts.landmarks[4][1]) / 2 - yHairline) / faceHpx).toFixed(3),
    };
  }
  const yEyes = yHairline + rows.eyes * faceHpx;
  const yNose = yHairline + rows.noseBase * faceHpx;
  const yMouth = yHairline + rows.mouth * faceHpx;
  const eyeDX = 0.163 * faceHpx;
  const eyeHW = 0.082 * faceHpx;
  const mouthHW = 0.150 * faceHpx;

  // the masked low-pass field (3px cells)
  const CELL = 3;
  const cols = Math.ceil(W / CELL), rowsN = Math.ceil(H / CELL);
  let FR = new Float32Array(cols * rowsN), FG = new Float32Array(cols * rowsN), FB = new Float32Array(cols * rowsN), FC = new Float32Array(cols * rowsN);
  for (let cy = 0; cy < rowsN; cy++) for (let cx = 0; cx < cols; cx++) {
    let r = 0, g = 0, b = 0, c = 0;
    for (let dy = 0; dy < CELL; dy++) { const y = cy * CELL + dy; if (y >= H) break;
      for (let dx = 0; dx < CELL; dx++) { const x = cx * CELL + dx; if (x >= W) break;
        const m = mAt(x, y + 0); if (m < 0.5) continue;
        const [pr, pg, pb] = pPx(x, y);
        r += pr * m; g += pg * m; b += pb * m; c += m;
      } }
    const i = cy * cols + cx;
    if (c > 0) { FR[i] = r / c; FG[i] = g / c; FB[i] = b / c; FC[i] = Math.min(1, c / (CELL * CELL * 0.6)); }
  }
  const blur = (arr: Float32Array): Float32Array => {
    const out = new Float32Array(arr.length);
    for (let cy = 0; cy < rowsN; cy++) for (let cx = 0; cx < cols; cx++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = cx + dx, yy = cy + dy;
        if (xx < 0 || yy < 0 || xx >= cols || yy >= rowsN) continue;
        s += arr[yy * cols + xx]; n++;
      }
      out[cy * cols + cx] = s / n;
    }
    return out;
  };
  const R = blur(blur(FR)), G = blur(blur(FG)), B = blur(blur(FB)), C = blur(blur(FC));

  // palette: face/hair region luminance percentiles
  const lum = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  const faceCells: Array<{ l: number; c: [number, number, number] }> = [];
  const hairCells: Array<{ l: number; c: [number, number, number] }> = [];
  for (let cy = 0; cy < rowsN; cy++) for (let cx = 0; cx < cols; cx++) {
    const i = cy * cols + cx;
    if (C[i] < 0.5) continue;
    const x = cx * CELL + CELL / 2, y = cy * CELL + CELL / 2;
    const c: [number, number, number] = [R[i], G[i], B[i]];
    const t = (y - yHairline) / faceHpx;
    const isFace = t > 0.03 && t < 0.97 && Math.abs(x - centerX) < 0.42 * faceHpx * 0.93;
    if (isFace && lum(c) < 110) continue;
    // outside the face: bright cells are leaked skin (neck/ear), not hair —
    // letting them in pushed the hair palette's lit stop to skin tone
    if (!isFace && lum(c) > 140) continue;
    (isFace ? faceCells : hairCells).push({ l: lum(c), c });
  }
  faceCells.sort((a, b) => a.l - b.l);
  hairCells.sort((a, b) => a.l - b.l);
  const pick = (arr: Array<{ l: number; c: [number, number, number] }>, q: number): [number, number, number] => {
    if (!arr.length) return [0, 0, 0];
    return arr[Math.min(arr.length - 1, Math.floor(q * arr.length))].c;
  };
  const skin = { lit: pick(faceCells, 0.88), mid: pick(faceCells, 0.60), shadow: pick(faceCells, 0.28), deep: pick(faceCells, 0.16) };
  const hair = { lit: pick(hairCells, 0.88), base: pick(hairCells, 0.50), dark: pick(hairCells, 0.14) };

  // anchors at the measured feature positions
  const avgAt = (x: number, y: number, rad: number): [number, number, number] => {
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
      if (mAt(x + dx, y + dy) < 0.5) continue;
      const [pr, pg, pb] = pPx(x + dx, y + dy);
      r += pr; g += pg; b += pb; n++;
    }
    return n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : [0, 0, 0];
  };
  const anchors = {
    irisL: avgAt(centerX - eyeDX, yEyes, 2),
    irisR: avgAt(centerX + eyeDX, yEyes, 2),
    lipUp: avgAt(centerX, Math.round(yMouth - 0.012 * faceHpx), 2),
    lipLo: avgAt(centerX, Math.round(yMouth + 0.032 * faceHpx), 2),
  };

  // two-stage fit against our own renderer (the SAME code path the op runs —
  // renderHead with the fit)
  const renderHead = renderHeadRef;
  // browser-safe: renderHead writes every pixel of the raw buffer itself
  const renderFit = (gridMult: number[]): Uint8ClampedArray => {
    const buf = new Uint8ClampedArray(W * H * 4);
    renderHead(buf, W, H, {
      w: W, h: H, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62,
      faceH, rowRatios: rows, eyeOffset,
      fit: { skin, hair, grid: { cell: 6, cols: Math.ceil(W / 6), rows: Math.ceil(H / 6), mult: gridMult } },
    });
    return buf;
  };
  const GCELL = 6;
  const gcols = Math.ceil(W / GCELL), grows = Math.ceil(H / GCELL);
  const stage1 = renderFit(new Array(gcols * grows * 3).fill(1));
  void stage1;
  // (the palette is fitted from the field directly; the grid then fits the
  // residual of the PALETTE-applied render — two-stage, damped iterations)
  const mult: number[] = new Array(gcols * grows * 3).fill(1);
  const fieldAt = (x: number, y: number): [number, number, number, number] | null => {
    const i = (Math.floor(y / CELL)) * cols + Math.floor(x / CELL);
    if (C[i] < 0.5) return null;
    return [R[i], G[i], B[i], C[i]];
  };
  const clamp = (v: number): number => Math.max(0.60, Math.min(1.55, v));
  for (let iter = 0; iter < 3; iter++) {
    const stage = renderFit(mult);
    for (let gy = 0; gy < grows; gy++) for (let gx = 0; gx < gcols; gx++) {
      // the EAR WINDOWS are feature zones (like lips/eyes): the photo's lit
      // ear drove the grid to a saturated pale wedge — the analytic ear
      // shading owns these cells, the grid stays neutral
      const ccx = gx * GCELL + GCELL / 2, ccy = gy * GCELL + GCELL / 2;
      const tC = (ccy - yHairline) / faceHpx;
      const fhC = outlineHalf(tC) * 0.464 * faceHpx;
      const dC = Math.abs(ccx - centerX);
      if (ccy > yHairline + 0.40 * faceHpx && ccy < yHairline + 0.70 * faceHpx
        && dC > fhC + 0.008 * faceHpx && dC < fhC + 0.115 * faceHpx) continue;
      let tr = 0, tg = 0, tb = 0, or_ = 0, og = 0, ob = 0, n = 0;
      // the boundary ring: cells straddling our face outline (sides) or its
      // arch (the hairline sweep). The low-pass field smears the photo's
      // bright skin INTO them, so fitting them brightened the hair into a
      // pale ring around the face — skip the bright ones (dark targets
      // there are real shadowed hair, keep those)
      const cyMid = gy * GCELL + GCELL / 2;
      const tMid = (cyMid - yHairline) / faceHpx;
      const ringFaceHalf = outlineHalf(tMid) * 0.464 * faceHpx;
      for (let dy = 0; dy < GCELL; dy++) { const y = gy * GCELL + dy; if (y >= H) break;
        for (let dx = 0; dx < GCELL; dx++) { const x = gx * GCELL + dx; if (x >= W) break;
          const f = fieldAt(x, y);
          if (!f) continue;
          const p2 = (y * W + x) * 4;
          const sl = 0.3 * stage[p2] + 0.59 * stage[p2 + 1] + 0.11 * stage[p2 + 2];
          const fl = 0.3 * f[0] + 0.59 * f[1] + 0.11 * f[2];
          if (Math.abs(sl - fl) > 55) continue; // face|hair straddler guard
          // side boundary: |x−fcx| ≈ the outline half at this row
          const inRing = Math.abs(Math.abs(x - centerX) - ringFaceHalf) < 0.06 * faceHpx
            // arch boundary: y ≈ the hairline sweep at this column
            || (y < yHairline + 0.30 * faceHpx && Math.abs((y - yHairline) / faceHpx - archT(Math.abs(x - centerX) / (0.464 * faceHpx))) < 0.06);
          // luminance alone misses WARM boundary pixels (a red-113 field reads
          // as luminance 90 and slipped through, driving the red channel up);
          // the red test rides at the same 100 as the luminance one
          if (inRing && (fl > 100 || f[0] > 100)) continue;
          tr += f[0]; tg += f[1]; tb += f[2];
          or_ += stage[p2]; og += stage[p2 + 1]; ob += stage[p2 + 2]; n++;
        } }
      const gi = (gy * gcols + gx) * 3;
      if (n < 6) continue;
      const damp = 0.7;
      const r1 = clamp(1 + ((tr / n) / Math.max(1, or_ / n) - 1) * damp);
      const g1 = clamp(1 + ((tg / n) / Math.max(1, og / n) - 1) * damp);
      const b1 = clamp(1 + ((tb / n) / Math.max(1, ob / n) - 1) * damp);
      mult[gi] = clamp(mult[gi] * r1); mult[gi + 1] = clamp(mult[gi + 1] * g1); mult[gi + 2] = clamp(mult[gi + 2] * b1);
    }
  }

  // smooth the fitted grid one box-blur pass: the guard-skipped cells sit
  // beside fitted ones, and the bilinear between them traced a bright halo
  // along the hairline arch with staircase edges at every cell boundary
  {
    const sm = new Array(mult.length).fill(0) as number[];
    for (let gy = 0; gy < grows; gy++) for (let gx = 0; gx < gcols; gx++) {
      for (let k = 0; k < 3; k++) {
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = gx + dx, yy = gy + dy;
          if (xx < 0 || yy < 0 || xx >= gcols || yy >= grows) continue;
          sum += mult[(yy * gcols + xx) * 3 + k]; n++;
        }
        sm[(gy * gcols + gx) * 3 + k] = sum / n;
      }
    }
    for (let i = 0; i < mult.length; i++) mult[i] = mult[i] * 0.5 + sm[i] * 0.5;
  }

  // the persisted planning field: downsample 3px → 6px (planner sampling),
  // plus the per-cell RESIDUAL (high-frequency texture intensity — the
  // cell's own luma std-dev vs its blurred self) and the HAIR FLOW angle
  // (away from the parting, bending down as it falls)
  const fcell = 6;
  const fcols = Math.ceil(W / fcell), frows = Math.ceil(H / fcell);
  const frgb: number[] = [], fcov: number[] = [], residual: number[] = [], flow: number[] = [];
  const partX = centerX, partY = yHairline - Math.round(0.18 * faceHpx);
  for (let cy = 0; cy < frows; cy++) for (let cx = 0; cx < fcols; cx++) {
    const sx = Math.min(cols - 1, Math.floor((cx * fcell + fcell / 2) / CELL));
    const sy = Math.min(rowsN - 1, Math.floor((cy * fcell + fcell / 2) / CELL));
    const i = sy * cols + sx;
    frgb.push(Math.round(R[i]), Math.round(G[i]), Math.round(B[i]));
    fcov.push(Math.round(C[i] * 100) / 100);
    // residual: the cell's own detail — |cell − blur| averaged over the
    // 3px sub-cells (needs the un-blurred field vs the blurred)
    let acc = 0, n = 0;
    for (let dy = 0; dy < CELL; dy++) { const y = cy * CELL + dy; if (y >= H) break;
      for (let dx = 0; dx < CELL; dx++) { const x = cx * CELL + dx; if (x >= W) break;
        const j = (Math.floor(y / CELL)) * cols + Math.floor(x / CELL);
        const l0 = 0.3 * FR[j] + 0.59 * FG[j] + 0.11 * FB[j];
        const l1 = 0.3 * R[j] + 0.59 * G[j] + 0.11 * B[j];
        acc += Math.abs(l0 - l1); n++;
      } }
    residual.push(Math.round(Math.min(1, (acc / Math.max(1, n)) / 14) * 100) / 100);
    // hair flow: ABOVE the hairline the dome sweeps down-and-outward (a
    // radial-from-parting angle there points up/sideways — strands climbed
    // out of the head); below it, away from the parting, bending down
    const x = cx * fcell + fcell / 2, y = cy * fcell + fcell / 2;
    let a: number;
    if (y < yHairline) {
      const splay = Math.max(-1, Math.min(1, (x - partX) / (0.55 * faceHpx)));
      a = Math.PI / 2 - splay * 0.55;
    } else {
      const fromPart = Math.atan2(y - partY, (x - partX) * 1.6);
      const t = Math.min(1, Math.max(0, (y - yHairline) / faceHpx));
      const w = Math.min(0.8, 0.35 + 0.45 * t);
      a = fromPart * (1 - w) + (Math.PI / 2) * w;
    }
    flow.push(+a.toFixed(3));
  }

  return {
    W, H, faceHpx, yHairline, centerX, faceH, rows, eyeOffset,
    landmarksUsed: !!opts.landmarks,
    skin, hair, anchors,
    gcell: GCELL, gcols, grows, mult: mult.map((v) => Math.round(v * 1000) / 1000),
    fcell, fcols, frows, frgb, fcov, residual, flow,
  };
}

/** the material colour at (x, y) — the fitted analytic approximation of the
 *  reference (palette ramp × correction grid): what the planner's strokes
 *  sample instead of photo pixels */
export function sampleFitColor(fit: FaceFitData, x: number, y: number): [number, number, number] {
  const t = Math.min(1, Math.max(0, (y - fit.yHairline) / fit.faceHpx));
  const stops: Array<[number, [number, number, number]]> = [
    [1.00, fit.skin.lit], [0.72, fit.skin.mid], [0.42, fit.skin.shadow], [0.10, fit.skin.deep],
  ];
  let c: [number, number, number] = stops[stops.length - 1][1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t1, c1] = stops[i];
    const [t0, c0] = stops[i + 1];
    if (t <= t1 && t >= t0) {
      const k = (t - t0) / (t1 - t0 || 1e-6);
      c = [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k];
      break;
    }
    if (t > t1) { c = c1; break; }
    c = c0;
  }
  // the correction grid multiplier
  const fx = Math.min(fit.gcols - 1.001, Math.max(0, x / fit.gcell - 0.5));
  const fy = Math.min(fit.grows - 1.001, Math.max(0, y / fit.gcell - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const i00 = (y0 * fit.gcols + x0) * 3, i10 = i00 + 3, i01 = i00 + fit.gcols * 3, i11 = i01 + 3;
  const m = [0, 1, 2].map((k) =>
    (fit.mult[i00 + k] * (1 - tx) + fit.mult[i10 + k] * tx) * (1 - ty)
    + (fit.mult[i01 + k] * (1 - tx) + fit.mult[i11 + k] * tx) * ty);
  return [
    Math.min(255, Math.max(0, c[0] * m[0])),
    Math.min(255, Math.max(0, c[1] * m[1])),
    Math.min(255, Math.max(0, c[2] * m[2])),
  ];
}

/** the head-box planner geometry from the fit — the SAME constants as
 *  buildGeom (the measured outline, maxHalf 0.464, the ear window) so the
 *  planner's strands hug exactly the silhouette the renderer drew */
export function fitRegion(fit: FaceFitData): {
  W: number; H: number; fcx: number; yHairline: number; faceH: number; yChin: number;
  earTop: number; earBot: number; earOut: number;
  faceHalf: (y: number, side: 1 | -1) => number;
  hairHalf: (y: number, side: 1 | -1) => number;
  /** the hairline ARCH: the skin starts (per column x) at this y — a strand
   *  point below it (and inside the face) lies ON the forehead */
  hairlineYAt: (x: number) => number;
  partX: number; eyeDX: number; eyeYL: number; eyeYR: number; eyeHW: number; EH: number;
  yBrow: number; yMouth: number; mouthHW: number; yNose: number; noseHW: number; yEyes: number;
} {
  const maxHalf = 0.464 * fit.faceHpx;
  return {
    W: fit.W, H: fit.H, fcx: fit.centerX, yHairline: fit.yHairline, faceH: fit.faceHpx, yChin: fit.H - 0,
    // the ear window (buildGeom's constants): ears show between the eye and
    // mouth base rows, just outside the face outline — wide enough for the
    // whole ear
    earTop: fit.yHairline + 0.40 * fit.faceHpx,
    earBot: fit.yHairline + 0.70 * fit.faceHpx,
    earOut: maxHalf + 0.115 * fit.faceHpx,
    faceHalf: (y) => outlineHalf((y - fit.yHairline) / fit.faceHpx) * maxHalf,
    // the RENDERER's hair silhouette (the measured HAIRW table) — the
    // strands must clamp to what the base actually draws
    hairHalf: (y) => hairHalfAt((y - fit.yHairline) / fit.faceHpx) * fit.faceHpx,
    hairlineYAt: (x) => fit.yHairline + archT(Math.abs(x - fit.centerX) / maxHalf) * fit.faceHpx,
    partX: fit.centerX,
    eyeDX: 0.163 * fit.faceHpx,
    eyeYL: fit.yHairline + (fit.rows.eyes + fit.eyeOffset.left) * fit.faceHpx,
    eyeYR: fit.yHairline + (fit.rows.eyes + fit.eyeOffset.right) * fit.faceHpx,
    eyeHW: 0.082 * fit.faceHpx,
    EH: 0.05 * fit.faceHpx,
    yBrow: fit.yHairline + fit.rows.brow * fit.faceHpx,
    yMouth: fit.yHairline + fit.rows.mouth * fit.faceHpx,
    mouthHW: 0.150 * fit.faceHpx,
    yNose: fit.yHairline + fit.rows.noseBase * fit.faceHpx,
    noseHW: 0.120 * fit.faceHpx,
    yEyes: fit.yHairline + fit.rows.eyes * fit.faceHpx,
  };
}

// ---- the planner bridge ----
import { StrokePlanner, type PlannerStroke } from './stroke-planner.js';

/** the hairline arch t for a column: the outline t whose half-width equals
 *  |x−fcx|/maxHalf (the outline curve inverted — hairlineYAt's inverse) */
const archT = (dx: number): number => {
  if (dx <= 0.35) return 0;
  const table: Array<[number, number]> = [[0, 0.35], [0.09, 0.50], [0.21, 0.68], [0.33, 0.80], [0.48, 1.00]];
  for (let i = 0; i < table.length - 1; i++) {
    const [t1, v1] = table[i], [t2, v2] = table[i + 1];
    if (dx <= v2) return t1 + ((dx - v1) / (v2 - v1)) * (t2 - t1);
  }
  return 0.48;
};

/** scale a fit to a target raster: the geometry and the two grid cells
 *  follow the size (ratios, palette, grid COUNTS are size-free), so the
 *  same fitted parameters render and plan identically at any resolution.
 *  Same ASPECT required — this scales a fit, it does not re-frame it
 *  (mismatched aspect silently mis-maps every grid row); crop the head
 *  box first. */
export function scaleFit(fit: FaceFitData, w: number, h: number): FaceFitData {
  const s = w / fit.W;
  if (Math.abs(h / fit.H - s) > 0.02) {
    throw new Error(`scaleFit: aspect mismatch (fit ${fit.W}×${fit.H} → ${w}×${h}) — crop the photo to the head box before faceFit`);
  }
  if (Math.abs(s - 1) < 1e-9 && Math.abs(h / fit.H - 1) < 1e-9) return fit;
  const r = (v: number): number => Math.round(v * 1000) / 1000;
  return {
    ...fit,
    W: Math.round(fit.W * s), H: Math.round(fit.H * s),
    faceHpx: r(fit.faceHpx * s), yHairline: r(fit.yHairline * s), centerX: r(fit.centerX * s),
    gcell: r(fit.gcell * s), fcell: r(fit.fcell * s),
  };
}

/** the detail regions of a fitted face, in fit coordinates — the named
 *  boxes faceDetail re-renders at high resolution */
export function faceRegions(fit: FaceFitData): Record<string, { x: number; y: number; w: number; h: number }> {
  const F = fit.faceHpx;
  const fh = 0.464 * F;
  const box = (cx: number, cy: number, hw: number, hh: number): { x: number; y: number; w: number; h: number } => {
    const x0 = Math.max(0, Math.round(cx - hw)), y0 = Math.max(0, Math.round(cy - hh));
    const x1 = Math.min(fit.W, Math.round(cx + hw)), y1 = Math.min(fit.H, Math.round(cy + hh));
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  };
  const eyeY = fit.yHairline + fit.rows.eyes * F;
  return {
    eyeL: box(fit.centerX - 0.163 * F, eyeY + fit.eyeOffset.left * F, 0.135 * F, 0.085 * F),
    eyeR: box(fit.centerX + 0.163 * F, eyeY + fit.eyeOffset.right * F, 0.135 * F, 0.085 * F),
    earL: box(fit.centerX - (fh + 0.055 * F), fit.yHairline + 0.55 * F, 0.075 * F, 0.125 * F),
    earR: box(fit.centerX + (fh + 0.055 * F), fit.yHairline + 0.55 * F, 0.075 * F, 0.125 * F),
    mouth: box(fit.centerX, fit.yHairline + fit.rows.mouth * F + 0.010 * F, 0.185 * F, 0.075 * F),
    nose: box(fit.centerX, fit.yHairline + fit.rows.noseBase * F - 0.030 * F, 0.150 * F, 0.070 * F),
  };
}

/** LOCAL HIGH-RESOLUTION REPAINT (the region-detail capability): re-render
 *  the whole frame at `scale`× with the fitted parameters (the analytic
 *  pipeline is resolution-free — scaleFit carries it) and box-average the
 *  named regions back down onto `base`. Sub-pixel-smooth features exactly
 *  where they matter (ears/mouth/eyes), the rest untouched. Mutates base.
 *  Browser-safe: no canvas, deterministic. */
export function faceDetailRender(
  base: Uint8ClampedArray, w: number, h: number,
  fitRaw: FaceFitData, regions: string[], scale: number,
): void {
  const fit = scaleFit(fitRaw, w, h);
  const all = faceRegions(fit);
  const boxes = regions.map((r) => {
    const b = all[r];
    if (!b) throw new Error(`faceDetail: unknown region '${r}' (known: ${Object.keys(all).join(', ')})`);
    return b;
  });
  const S = Math.max(2, Math.round(scale));
  const hi = new Uint8ClampedArray(w * S * h * S * 4);
  renderHeadRef(hi, w * S, h * S, {
    w: w * S, h: h * S, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62,
    faceH: fit.faceH, rowRatios: fit.rows, eyeOffset: fit.eyeOffset,
    fit: {
      skin: fit.skin, hair: fit.hair,
      grid: { cell: fit.gcell * S, cols: fit.gcols, rows: fit.grows, mult: fit.mult },
      residual: fit.residual, fcell: fit.fcell * S, fcols: fit.fcols, frows: fit.frows,
    },
  });
  for (const b of boxes) {
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        let r = 0, g = 0, bl = 0;
        for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) {
          const p = ((y * S + dy) * (w * S) + (x * S + dx)) * 4;
          r += hi[p]; g += hi[p + 1]; bl += hi[p + 2];
        }
        const n = S * S, q = (y * w + x) * 4;
        base[q] = r / n; base[q + 1] = g / n; base[q + 2] = bl / n; base[q + 3] = 255;
      }
    }
  }
}

/** plans the face-detail strokes from the fitted parameters: the planner's
 *  colours sample the persisted fit field (hers, low-pass) — the strokes
 *  then replay through the v2 engine as data. */
export function planStrokesForFace(
  fit: FaceFitData,
  seed: number,
  counts?: { hairStrands?: number; hairLocks?: number; flyaways?: number },
): PlannerStroke[] {
  const region = fitRegion(fit);
  const field = { cell: fit.fcell, cols: fit.fcols, rows: fit.frows, rgb: fit.frgb, cov: fit.fcov, flow: fit.flow, residual: fit.residual };
  const planner = new StrokePlanner(region, field, {
    hair: fit.hair,
    skin: { lit: fit.skin.lit, mid: fit.skin.mid, shadow: fit.skin.shadow },
    brow: [116, 92, 78],
    lip: { up: fit.anchors.lipUp, lo: fit.anchors.lipLo },
  }, seed);
  return planner.planAll(counts);
}
