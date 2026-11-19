/**
 * face-outline — the master workflow's L1: the LINE ART layer. The master
 * paints a replication in passes: the photo as the base draft, then a new
 * layer where the correct geometry — face, hair, features, accessories —
 * is drawn fully with line work BEFORE any colour exists, and only then
 * per-region colour layers. This renders THAT line art from the fitted
 * parameters: the measured tables through the same monotone spline the
 * renderer consumes, so the line art cannot disagree with the paint — it
 * IS the geometry gate. Composited over the photo at layer opacity ~0.55
 * it gives the direct A/B: lines hugging the photo's edges = the green
 * light for every later stage.
 *
 * Two ink weights, like a real 线稿: light construction guides (the
 * centre + the feature rows) and the dark measured contours (silhouette,
 * curtain, hairline sweep, feature shapes, accessories). Deterministic,
 * browser-safe (pixel buffer only).
 */
import { buildGeom, paintStroke, splineHalfAt, type Geom } from './facetemplate.js';

type Pt = [number, number];

export interface FaceOutlineSpec {
  w: number; h: number;
  faceH: number; rowRatios: { brow: number; eyes: number; noseBase: number; mouth: number };
  eyeOffset?: { left: number; right: number };
  outlineAnchors?: Array<[number, number]>;
  outlineLAnchors?: Array<[number, number]>;
  outlineRAnchors?: Array<[number, number]>;
  hairlineCols?: number[];
  hairAnchors?: Array<[number, number]>;
  hairLAnchors?: Array<[number, number]>;
  hairRAnchors?: Array<[number, number]>;
  earBand?: { top: number; bot: number; side?: 1 | -1 } | null;
  earBands?: { left: { top: number; bot: number; earring: boolean; poke?: number } | null; right: { top: number; bot: number; earring: boolean; poke?: number } | null } | null;
  browShape?: {
    left: { dx0: number; dx1: number; top: number; bot: number } | null;
    right: { dx0: number; dx1: number; top: number; bot: number } | null;
  } | null;
  paper: [number, number, number];
  /** the ink strength multiplier (layer opacity serves the A/B too) */
  alpha?: number;
  /** the light construction guides (centre + feature rows) — default on */
  guides?: boolean;
}

const INK: [number, number, number] = [46, 42, 38]; // graphite

function drawFaceOutline(data: Uint8ClampedArray, w: number, h: number, spec: FaceOutlineSpec): void {
  const faceH = h * spec.faceH;
  const g: Geom = buildGeom(w, h, 0, spec.faceH, {
    rows: spec.rowRatios, eyeOffset: spec.eyeOffset,
    outline: spec.outlineAnchors, outlineL: spec.outlineLAnchors, outlineR: spec.outlineRAnchors,
    hairlineCols: spec.hairlineCols, hairHalf: spec.hairAnchors, hairHalfL: spec.hairLAnchors, hairHalfR: spec.hairRAnchors,
    earBand: spec.earBand, earBands: spec.earBands, browShape: spec.browShape,
  });
  const { fcx, maxHalf, yHairline, faceH: fh, yBrow, yEyes, yNose, yMouth, yChin, eyeDX, eyeHW, noseHW, mouthHW } = g;
  const a = (spec.alpha ?? 1);
  const wContour = Math.max(0.9, 0.0055 * fh);
  const wGuide = Math.max(0.7, 0.003 * fh);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    data[p] = spec.paper[0]; data[p + 1] = spec.paper[1]; data[p + 2] = spec.paper[2]; data[p + 3] = 255;
  }
  // --- light construction guides ---------------------------------------
  if (spec.guides !== false) {
    paintStroke(data, w, h, [[fcx, yHairline], [fcx, Math.min(h - 1, yChin)]], wGuide, INK, 0.14 * a);
    for (const [row, y] of [['brow', yBrow], ['eyes', yEyes], ['nose', yNose], ['mouth', yMouth]] as const) {
      void row;
      const half = Math.max(4, g.faceHalfAt(y, -1) * 0.94);
      paintStroke(data, w, h, [[fcx - half, y], [fcx + g.faceHalfAt(y, 1) * 0.94, y]], wGuide, INK, 0.14 * a);
    }
  }
  // --- the measured contours (dark) -------------------------------------
  // the face silhouette, both sides + the rounded chin closure
  for (const s of [-1, 1] as const) {
    const pts: Pt[] = [];
    for (let t = 0; t <= 1.0001; t += 0.004) {
      const y = yHairline + t * fh;
      pts.push([fcx + s * g.faceHalfAt(y, s), y]);
    }
    paintStroke(data, w, h, pts, wContour, INK, 0.8 * a);
  }
  // the chin arc: connect the two closure anchors through the tip
  const tipL: Pt = [fcx - g.faceHalfAt(yChin - 1, -1), Math.min(h - 1, yChin - 1)];
  const tipR: Pt = [fcx + g.faceHalfAt(yChin - 1, 1), Math.min(h - 1, yChin - 1)];
  const chin: Pt[] = [];
  for (let u = 0; u <= 1.0001; u += 0.05) {
    // quadratic through the box's chin tip
    const mx = tipL[0] + (tipR[0] - tipL[0]) * u;
    const base = tipL[1] + (tipR[1] - tipL[1]) * u;
    chin.push([mx, base + 0.03 * faceH * (1 - Math.abs(2 * u - 1))]);
  }
  paintStroke(data, w, h, chin, wContour, INK, 0.7 * a);
  // the hair curtain silhouette, both sides (crown dome → the box bottom)
  for (const s of [-1, 1] as const) {
    const pts: Pt[] = [];
    for (let y = 0; y < h; y += Math.max(1, Math.round(fh / 90))) pts.push([fcx + s * g.halfAt(y, s), y]);
    paintStroke(data, w, h, pts, wContour, INK, 0.8 * a);
  }
  // the hairline sweep (the measured fringe/part contour) — broken into
  // segments wherever the sweep jumps (the arch opening is not a line)
  if (g.hairlineYAt) {
    let seg: Pt[] = [];
    const flush = () => { if (seg.length > 1) paintStroke(data, w, h, seg, wContour, INK, 0.65 * a); seg = []; };
    for (let x = 0; x <= w; x += Math.max(1, Math.round(w / 160))) {
      const y = g.hairlineYAt(x);
      const t = (y - yHairline) / fh;
      if (t >= 0.9 || y <= yHairline + 0.001 * fh) { flush(); continue; } // all-hair or arch opening
      if (seg.length && Math.abs(y - seg[seg.length - 1][1]) > 0.12 * fh) flush();
      seg.push([x, y]);
    }
    flush();
  }
  // --- features ----------------------------------------------------------
  // brows: the measured boxes (v21) — an arch over a base line per side
  for (const box of [g.browBoxL, g.browBoxR]) {
    if (!box) continue;
    const bw = box.x1 - box.x0, bh = box.bot - box.top;
    if (bw <= 2 || bh <= 1) continue;
    const arch: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = box.x0 + bw * u;
      const lift = Math.sin(Math.PI * Math.min(1, u * 1.15)) * bh * 0.85;
      arch.push([x, box.bot - bh * 0.25 - lift]);
    }
    paintStroke(data, w, h, arch, wContour * 0.8, INK, 0.7 * a);
    paintStroke(data, w, h, [[box.x0 + bw * 0.06, box.bot - bh * 0.15], [box.x1 - bw * 0.06, box.bot - bh * 0.22]], wContour * 0.8, INK, 0.5 * a);
  }
  // eyes: the almond per side (the per-side rows from the fit) — narrow
  // lids, the iris only a HINT (a full ring at eye radius read as
  // spectacles on the A/B)
  for (const s of [-1, 1] as const) {
    const cy = s < 0 ? g.eyeYL : g.eyeYR;
    const cx = fcx + s * eyeDX;
    const hw = eyeHW, hh = eyeHW * 0.32;
    const upper: Pt[] = [], lower: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = cx - hw + 2 * hw * u;
      const dome = Math.sin(Math.PI * u);
      upper.push([x, cy - dome * hh]);
      lower.push([x, cy + dome * hh * 0.45]);
    }
    paintStroke(data, w, h, upper, wContour * 0.9, INK, 0.8 * a);
    paintStroke(data, w, h, lower, wContour * 0.9, INK, 0.55 * a);
    // the iris hint: a short arc peeking under the upper lid
    const iris: Pt[] = [];
    const rr = hh * 0.8;
    for (let u = 0.15; u <= 0.85; u += 0.05) {
      const ang = Math.PI * (0.15 + 0.7 * u);
      iris.push([cx + Math.cos(ang) * rr * 0.9, cy - hh * 0.35 + Math.sin(ang) * rr]);
    }
    paintStroke(data, w, h, iris, wGuide, INK, 0.35 * a);
  }
  // nose: the base curve + nostril hints
  {
    const base: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.1) {
      const x = fcx - noseHW * 0.95 + 1.9 * noseHW * u;
      base.push([x, yNose + 0.008 * fh * Math.sin(Math.PI * u)]);
    }
    paintStroke(data, w, h, base, wContour * 0.9, INK, 0.65 * a);
    for (const s of [-1, 1] as const) {
      const nx = fcx + s * noseHW * 0.7;
      const nostril: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.1) {
        const ang = Math.PI * (0.25 + 0.6 * u);
        nostril.push([nx + Math.cos(ang) * noseHW * 0.22 * s, yNose - 0.006 * fh + Math.sin(ang) * noseHW * 0.2]);
      }
      paintStroke(data, w, h, nostril, wGuide, INK, 0.5 * a);
    }
  }
  // mouth: the part line + the cupid arc + the lower-lip curve (small
  // amplitudes — a 1.7px-over-1x cupid arc read as a moustache on the A/B)
  {
    const mw = mouthHW;
    const line: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw + 2 * mw * u;
      line.push([x, yMouth + 0.003 * fh * Math.sin(Math.PI * u)]);
    }
    paintStroke(data, w, h, line, wContour * 0.9, INK, 0.75 * a);
    const cupid: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.9 + 1.8 * mw * u;
      cupid.push([x, yMouth - 0.008 * fh * Math.sin(Math.PI * u)]);
    }
    paintStroke(data, w, h, cupid, wContour * 0.8, INK, 0.5 * a);
    const lower: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.85 + 1.7 * mw * u;
      lower.push([x, yMouth + 0.014 * fh * Math.sin(Math.PI * u)]);
    }
    paintStroke(data, w, h, lower, wContour * 0.8, INK, 0.45 * a);
  }
  // ears: the INNER anatomy only — the face silhouette now carries the
  // ear's outer edge (the raised outline table), so the line art draws
  // the helix fold and concha INSIDE it, the tragus notch at the cheek,
  // and the earring ring at the lobe. The cheek reference interpolates
  // the outline anchors OUTSIDE the band (the anchors at band rows carry
  // the ear itself).
  for (const s of [-1, 1] as const) {
    const win = s < 0 ? g.earWinL : g.earWinR;
    const band = g.earBands ? (s < 0 ? g.earBands.left : g.earBands.right) : null;
    if (!win || !band || !band.poke) continue;
    const poke = band.poke * fh;
    if (poke < 3) continue;
    const tbl = (s < 0 ? spec.outlineLAnchors : spec.outlineRAnchors) ?? spec.outlineAnchors;
    if (!tbl) continue;
    const cheekAt = (t: number): number => {
      const outside = tbl.filter(([tt]) => tt < band.top - 0.03 || tt > band.bot + 0.05);
      return splineHalfAt(outside.length >= 4 ? outside : tbl, t) * maxHalf;
    };
    const topT = band.top, botT = Math.min(0.78, band.bot + 0.07); // the lobe rides below the band
    const botY = yHairline + botT * fh;
    // the helix fold — inside the outer edge, rows 15-72% of the band
    const fold: Pt[] = [];
    for (let u = 0.15; u <= 0.72; u += 0.04) {
      const t = topT + (botT - topT) * u;
      const y = yHairline + t * fh;
      const cheek = cheekAt(t);
      const out = poke * Math.sin(Math.PI * Math.min(1, u * 1.12)) * 0.72;
      fold.push([fcx + s * (cheek + out), y]);
    }
    paintStroke(data, w, h, fold, wContour * 0.9, INK, 0.7 * a);
    // the concha curve — deeper inside, rows 25-75%
    const concha: Pt[] = [];
    for (let u = 0.25; u <= 0.75; u += 0.04) {
      const t = topT + (botT - topT) * u;
      const y = yHairline + t * fh;
      const cheek = cheekAt(t);
      const out = poke * Math.sin(Math.PI * Math.min(1, u * 1.12)) * 0.45;
      concha.push([fcx + s * (cheek + out), y]);
    }
    paintStroke(data, w, h, concha, wGuide, INK, 0.5 * a);
    // the tragus notch: a short line at the cheek line, mid-band
    {
      const t = topT + (botT - topT) * 0.5;
      const y = yHairline + t * fh;
      const cheek = cheekAt(t);
      paintStroke(data, w, h, [[fcx + s * (cheek - 0.008 * fh), y - 0.015 * fh], [fcx + s * (cheek + 0.004 * fh), y + 0.008 * fh]], wGuide, INK, 0.45 * a);
    }
    // the earring ring at the lobe
    if (band.earring) {
      const ly = botY - 0.012 * fh;
      const lx = fcx + s * (cheekAt(botT) + poke * 0.4);
      const rr = Math.max(1.2, 0.012 * fh);
      const ring: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.08) {
        const ang = Math.PI * 2 * u;
        ring.push([lx + Math.cos(ang) * rr, ly + Math.sin(ang) * rr]);
      }
      paintStroke(data, w, h, ring, wGuide, INK, 0.7 * a);
    }
  }
}

export { drawFaceOutline };
