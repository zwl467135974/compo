/**
 * The face-construction template (Genesis north-star stage ① + ② value
 * render, docs/genesis — the digital-painting pipeline codified).
 *
 * The silhouette is a MEASURED curve, not the classic ball-and-wedge
 * schematic: the first version drew the Loomis cranium circle as the upper
 * face and two straight jaw lines to the chin, which reads as an egg —
 * a real 瓜子脸 opens from a narrow forehead (0.55 of max width at the
 * hairline) to the cheekbone peak (0.98, ~28% down the face), eases in
 * through the hidden mid-face (0.65 → 0.53) and only pulls hard to the
 * rounded tip in the last ~8%. Those numbers come from a per-row skin-run
 * measurement of a real ID photo (scripts/genesis-face-measure.ts); the
 * anchor table below IS the model, and ① construction lines and ② render
 * silhouette share it through buildGeom — the construction cannot drift
 * from the render because they are the same function.
 *
 * Everything is deterministic math over the pathfill coverage kernel and
 * per-pixel height-field shading — no canvas calls, no transcendentals
 * beyond IEEE sqrt — so a Rust mirror can reuse the same formulas.
 */
import { rasterizeSubpathsCoverage, type FillSubpath } from './pathfill.js';

export type FaceMode = 'lines' | 'planes' | 'both' | 'render';

export interface FaceTemplateSpec {
  /** layer-local head box (0..w, 0..h); crown at y=0, chin at y=h */
  w: number;
  h: number;
  /** head yaw, -1 (turned viewer-left) .. 1 (viewer-right); default 0 */
  turn?: number;
  /** light direction, degrees: 0..179 = from the viewer's LEFT, 180..359 = right; default 0 */
  lightDeg?: number;
  mode?: FaceMode;
  /** face height ratio of the box (stage ④ dial): 0.5..0.95, default 0.78 */
  faceH?: number;
  /** measurement-driven overrides (genesis-faceread output) — when present
   *  these REPLACE the canon: the construction is generated from the reading */
  maxHalfRatio?: number;
  rowRatios?: { brow?: number; eyes?: number; noseBase?: number; mouth?: number };
  /** per-eye row offsets (real faces are asymmetric — photo YuNet:
   *  right eye 108.05 vs left 110.13 on the sample) */
  eyeOffset?: { left?: number; right?: number };
  outlineAnchors?: Array<[number, number]>;
  /** the PER-SIDE outlines (same convention) — the measured asymmetry */
  outlineLAnchors?: Array<[number, number]>;
  outlineRAnchors?: Array<[number, number]>;
  /** the measured hair silhouette table (HAIRW convention) */
  hairAnchors?: Array<[number, number]>;
  /** the PER-SIDE hair tables (same convention) — the crown lean */
  hairLAnchors?: Array<[number, number]>;
  hairRAnchors?: Array<[number, number]>;
  /** the per-column hairline (faceH ratios spanning the raster width) —
   *  the real fringe/part shape */
  hairlineCols?: number[];
  /** the measured ear band (faceH fractions from the hairline) + which side
   *  (1 = +x / viewer's right, 0/absent = both); null = no ear visible */
  earBand?: { top: number; bot: number; side?: 1 | -1 } | null;
  /** the PER-SIDE brow shapes (v21, faceH fractions from the hairline; dx
   *  from the face centre) — the mask's own brow span for the band shading
   *  and the brow hairs */
  browShape?: {
    left: { dx0: number; dx1: number; top: number; bot: number } | null;
    right: { dx0: number; dx1: number; top: number; bot: number } | null;
  } | null;
  /** the PER-SIDE ear bands (v19) — a photo may show BOTH ears, each with
   *  its own window and shading; earring = the measured metal sparkle */
  earBands?: { left: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null; right: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null } | null;
  /** render mode only: ambient floor 0..1 (default 0.34) */
  ambient?: number;
  /** render mode only: value contrast multiplier (default 1) */
  contrast?: number;
  /** render mode only: light elevation degrees (default 38) */
  elev?: number;
}

const PAPER: [number, number, number] = [246, 243, 238];
const INK: [number, number, number] = [40, 38, 36];
const TONES = {
  light: [214, 210, 202] as [number, number, number],
  mid: [184, 178, 168] as [number, number, number],
  shadow: [136, 130, 122] as [number, number, number],
  deep: [104, 99, 92] as [number, number, number],
};

export type Pt = [number, number];
interface Facet { pts: Pt[]; alpha: number; tone: [number, number, number] }

// ---- the measured face outline (the model) --------------------------------

// (t, half-width / maxHalf) anchors from the CALIBRATED skin classifier
// (thresholds calibrated on the probed swatches — earlier reads were
// corrupted by lit hair strands and shadowed cheek edges). t = fraction of
// faceH (hairline y=55 → chin y=173, faceH = 118px); width / maxW (91px at
// the EYE row t≈0.36 — the widest zone; a broad oval staying wide through
// the cheeks then tapering into a rounded chin). The hair sweep hugs this
// curve exactly: the outline doubles as the hairline arch (hairlineYAt
// inverts it).
// the jaw/chin lower anchors are digitized from the OWNER's red-line
// annotation on the overlay (jaw corner (77,137), smooth C-curve to the
// chin (115,174)) — the drawn line is the anatomical spec
// upper anchors: per-row measured profile (calibrated classifier, rows
// 56..101 — the arch top IS narrow: half ≈ 0.22·maxHalf at the hairline
// opening, widening 0.58 by t=0.09, 0.73 by t=0.18, ~0.89 at the brow,
// 0.98 at the eye row); lower anchors: the owner's red-line jaw
export const OUTLINE: [number, number][] = [
  // photo-measured (real-id, per-row skin runs): the cheekbones peak at
  // t≈0.40 and the chin is ROUND — full to t=0.96 before the tip.
  // The EAR NOTCH (t 0.48..0.66): the original runs merged the ear into the
  // cheek (both are skin) — the calibrated-classifier re-measure puts the
  // true face edge at 0.82/0.70/0.64 through the ear rows (the ear sits
  // OUTSIDE it; the owner's red-box correction)
  [0.00, 0.35], [0.09, 0.50], [0.21, 0.68], [0.33, 0.80], [0.42, 0.93],
  [0.48, 0.82], [0.54, 0.70], [0.60, 0.64], [0.66, 0.66], [0.72, 0.68],
  [0.80, 0.62], [0.88, 0.53], [0.96, 0.51], [1.00, 0.12],
];

/** smooth polynomial ease 0→1 — portable (no transcendentals) */
function smoothstep(a: number, b: number, x: number): number {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

/** cubic bezier through anchor points — the PEN TOOL's smooth curve
 *  (点线面: the anchors are the 点, the evaluated curve is the 线; handles
 *  = 1/6 of the neighbor spacing, C1 — no polygonal faceting). Exported
 *  for the paint sessions (genesis-face-paint-v2): the same C5 curves
 *  drive the v2 brush strokes. */
export function bezThrough(pts: Pt[]): Array<[Pt, Pt, Pt, Pt]> {
  const segs: Array<[Pt, Pt, Pt, Pt]> = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    segs.push([
      p1,
      [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
      p2,
    ]);
  }
  return segs;
}
/** evaluate bezier segments into a dense polyline for stroking */
export function bezEval(segs: Array<[Pt, Pt, Pt, Pt]>, steps = 20): Pt[] {
  const out: Pt[] = [];
  for (const [p0, c0, c1, p1] of segs) {
    for (let i = 0; i < steps; i++) {
      const s = i / steps, s2 = s * s, s3 = s2 * s, q = 1 - s;
      out.push([
        q * q * q * p0[0] + 3 * q * q * s * c0[0] + 3 * q * s * s * c1[0] + s3 * p1[0],
        q * q * q * p0[1] + 3 * q * q * s * c0[1] + 3 * q * s * s * c1[1] + s3 * p1[1],
      ]);
    }
  }
  out.push(segs[segs.length - 1][3]);
  return out;
}

/** Catmull-Rom (finite-difference Hermite) through the measured anchors. */
export function outlineHalf(t: number): number {
  return splineHalf(t, OUTLINE);
}
/** spline evaluation over an arbitrary anchor table — shared with the fit
 *  (the measured outline/hair tables are splined on the SAME curve family
 *  the renderer uses, so fit and render cannot disagree about the shape) */
export function splineHalfAt(anchors: Array<[number, number]>, t: number): number {
  return splineHalf(t, anchors);
}
// the hair silhouette: MEASURED per-row extents (dark-pixel scan of the
// photo; t in faceH units, half-width in faceH units — crown top 0.28·faceH
// above the hairline, curtains plateau at 0.58 through the cheeks, 0.59 at
// the chin). The old dome+curtain formula capped the crest at 0.47·faceH,
// half the photo's hair mass — the helmet-head bug.
const HAIRW: [number, number][] = [
  [-0.30, 0.00], [-0.294, 0.02], [-0.285, 0.05], [-0.27, 0.10], [-0.23, 0.26], [-0.15, 0.34], [-0.07, 0.40],
  [0.00, 0.45], [0.09, 0.49], [0.25, 0.55], [0.40, 0.58], [0.88, 0.58],
  [1.00, 0.59],
];
/** the HAIR silhouette (the HAIRW table) — shared with the stroke
 *  planner so planned strands clamp to the hair the renderer actually
 *  draws (a private dome formula clamped them far outside it: sketch
 *  marks floating in the background) */
export function hairHalfAt(t: number): number {
  return splineHalf(t, HAIRW);
}
// STEFFEN tangents per anchor table — monotone-safe: any monotone run of
// anchors renders monotone, so the steep jaw taper cannot bulge outward
// mid-fall (the Catmull–Rom tangent at the table's uneven spacing overshoots
// the near-vertical chin closure; even Fritsch–Carlson's raw-secant endpoint
// rule does — the owner's wave was the spline, not the measurement: 17
// sampled rows rose OUTWARD inside a strictly descending taper). Cached per
// array identity.
const pchipCache = new WeakMap<Array<[number, number]>, number[]>();
function pchipTangents(anchors: Array<[number, number]>): number[] {
  const hit = pchipCache.get(anchors);
  if (hit) return hit;
  const n = anchors.length;
  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const hi = anchors[i + 1][0] - anchors[i][0];
    h.push(hi > 0 ? hi : 1e-6);
    d.push((anchors[i + 1][1] - anchors[i][1]) / h[i]);
  }
  // (sign(d0)+sign(d1))·min{|d0|,|d1|,|p|} — signs disagreeing means a
  // local extremum the Hermite must NOT swing past: tangent 0
  const lim = (d0: number, d1: number, p: number): number =>
    Math.sign(d0) + Math.sign(d1) === 0 ? 0 : Math.sign(d0) * Math.min(Math.abs(d0), Math.abs(d1), Math.abs(p));
  const m: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 && n > 2) {
      // one-sided three-point estimate at the ends (Steffen's endpoints)
      const p = ((2 * h[0] + h[1]) * d[0] - h[0] * d[1]) / (h[0] + h[1]);
      m.push(lim(d[0], d[1], p));
    } else if (i === n - 1 && n > 2) {
      const p = ((2 * h[n - 2] + h[n - 3]) * d[n - 2] - h[n - 2] * d[n - 3]) / (h[n - 2] + h[n - 3]);
      m.push(lim(d[n - 2], d[n - 3], p));
    } else if (n === 2) {
      m.push(d[0]);
    } else {
      const p = (d[i - 1] * h[i] + d[i] * h[i - 1]) / (h[i - 1] + h[i]);
      m.push(lim(d[i - 1], d[i], p));
    }
  }
  pchipCache.set(anchors, m);
  return m;
}
function splineHalf(t: number, anchors: Array<[number, number]>): number {
  const n = anchors.length;
  if (t <= anchors[0][0]) return anchors[0][1];
  if (t >= 1) return 0;
  let i = 0;
  while (i < n - 2 && anchors[i + 1][0] < t) i++;
  const p1 = anchors[i];
  const p2 = anchors[i + 1];
  const m = pchipTangents(anchors);
  const s = (t - p1[0]) / (p2[0] - p1[0]);
  // the tangents are d/dt; the Hermite basis runs on normalized s
  const m1 = m[i] * (p2[0] - p1[0]);
  const m2 = m[i + 1] * (p2[0] - p1[0]);
  const s2 = s * s;
  const s3 = s2 * s;
  const v = (2 * s3 - 3 * s2 + 1) * p1[1] + (s3 - 2 * s2 + s) * m1 + (-2 * s3 + 3 * s2) * p2[1] + (s3 - s2) * m2;
  return Math.min(1, Math.max(0, v));
}

/** Shared geometry for both the construction drawing and the render —
 *  one source of truth so ① and ② cannot drift. All constants from the
 *  model measurement (see the ledger in docs/genesis). */
export interface Geom {
  cx: number;
  fcx: number;
  maxHalf: number;
  yHairline: number;
  faceH: number;
  yBrow: number;
  yEyes: number;
  eyeYL: number;
  eyeYR: number;
  yNose: number;
  yMouth: number;
  yChin: number;
  eyeDX: number;
  eyeHW: number;
  noseHW: number;
  mouthHW: number;
  /** the EAR window: ears visible beside the face between these rows (the
   *  photo's hair is tucked behind them); x spans faceHalf .. earOuter.
   *  earS: which side opens (1 = +x / viewer's right, −1 = left, 0 = both)
   *  — the measured asymmetry (one ear tucked under hair draws no window) */
  earTop: number;
  earBot: number;
  earOut: number;
  earS: 1 | -1 | 0;
  /** the PER-SIDE ear windows (v19, pixel rows) — a photo may show both
   *  ears; null side = hair covers it. These drive the curtain cut, the
   *  strand keep-out and the ear shading */
  earWinL: { top: number; bot: number; poke?: number; contour?: Array<[number, number, number]> } | null;
  earWinR: { top: number; bot: number; poke?: number; contour?: Array<[number, number, number]> } | null;
  earBands: { left: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null; right: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null } | null;
  /** the PER-SIDE brow boxes (v21, pixel coords) — the band shading and
   *  the brow hairs follow the measured mask span; null = analytic band */
  browBoxL: { x0: number; x1: number; top: number; bot: number } | null;
  browBoxR: { x0: number; x1: number; top: number; bot: number } | null;
  at: number;
  farS: 1 | -1;
  /** head-silhouette half-width (hair dome above the hairline; below it the
   *  HAIR silhouette — the curtains flank the face, so the outer boundary
   *  eases from the dome width down along the face instead of snapping in
   *  to the narrow forehead: that snap was the mushroom-cap bug) */
  halfAt(y: number, s: 1 | -1): number;
  /** face-skin half-width — the measured outline itself; the boundary the
   *  hair curtains hang OUTSIDE of */
  faceHalfAt(y: number, s: 1 | -1): number;
  /** the hairline ARCH: skin starts lower toward the temples, where the
   *  hair sweep covers them */
  hairlineYAt(x: number): number;
  /** the measured curtain DENSITY at row t (0..1; 1 when the fit carries
   *  no table) — the render multiplies the curtain alpha by it so the
   *  bottom wisps read as sparse strands over the paper, not a slab */
  hairDensAt(t: number): number;
  /** feature x on side s: foreshortening compresses the far side hard
   *  (−45%·|turn|), the near side barely (−8%·|turn|) */
  sideX(s: 1 | -1, base: number): number;
}

export interface FaceMeasure {
  /** Measured frontal axis on a placed photo; uncropped templates default to w/2. */
  centerXPx?: number;
  maxHalfRatio?: number;
  /** explicit hairline row in CANVAS px — the head box normally anchors to
   *  the canvas bottom (yHairline = h − faceH); the full-photo render space
   *  (the owner draws on the whole photo) needs the box wherever it is */
  yHairlinePx?: number;
  rows?: { brow?: number; eyes?: number; noseBase?: number; mouth?: number };
  eyeOffset?: { left?: number; right?: number };
  outline?: Array<[number, number]>;
  /** the PER-SIDE outlines (same convention as outline) — the photo's real
   *  asymmetry; faceHalfAt serves the side's table when present (it is the
   *  VISIBLE SKIN boundary, which is exactly per-side) */
  outlineL?: Array<[number, number]>;
  outlineR?: Array<[number, number]>;
  /** the per-column hairline (faceH ratios from the hairline row, spanning
   *  the raster width) — the real fringe/part shape; the arch inversion of
   *  `outline` is the fallback */
  hairlineCols?: number[];
  /** the measured HAIR silhouette — same convention as HAIRW (t in faceH
   *  units from the hairline, half-width in faceH units); when present it
   *  replaces the static table in halfAt */
  hairHalf?: Array<[number, number]>;
  /** the PER-SIDE hair tables (same convention as hairHalf) — the crown
   *  leans (a tilted head's dome tip sits off the face centre); halfAt
   *  serves the side's table when present */
  hairHalfL?: Array<[number, number]>;
  hairHalfR?: Array<[number, number]>;
  /** the measured EAR band (faceH fractions from the hairline) — where the
   *  photo's ear actually pokes past the face edge (brow-to-eye height, NOT
   *  the mouth-height guess that drew rectangle ears) + WHICH side (1 = +x,
   *  the viewer's right; 0 = both); null = the photo shows no ear (hair
   *  covers both sides) and no window may open */
  earBand?: { top: number; bot: number; side?: 1 | -1 } | null;
  /** the PER-SIDE brow shapes (v21, faceH fractions from the hairline; dx
   *  from the face centre) — the mask's own brow span for the band shading
   *  and the brow hairs */
  browShape?: {
    left: { dx0: number; dx1: number; top: number; bot: number } | null;
    right: { dx0: number; dx1: number; top: number; bot: number } | null;
  } | null;
  /** the PER-SIDE ear bands (v19) — both ears when the photo shows both */
  earBands?: { left: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null; right: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null } | null;
  /** the measured curtain DENSITY table (same t convention as hairHalf,
   *  value 0..1) — solid mass vs the see-through bottom wisps */
  hairDens?: Array<[number, number]>;
}

export function buildGeom(w: number, h: number, turn: number, faceHRatio = 0.785, measure: FaceMeasure = {}): Geom {
  const t = turn;
  const at = Math.abs(t);
  const cx = measure.centerXPx ?? w / 2;
  const fcx = cx + t * w * 0.05;
  // all constants measured on the model photo with the calibrated
  // classifier + u2net matte (see OUTLINE): faceH = 123px of the 158px
  // head (crown 0.22h — the chin bottom reaches y≈178, verified on the
  // taller overlay); maxW = 0.774·faceH at the eye row
  const faceH = faceHRatio * h;
  const yHairline = measure.yHairlinePx ?? (h - faceH);
  const maxHalf = 0.464 * faceH; // photo-measured max half (maxW row t=0.48)
  const yBrow = yHairline + (measure.rows?.brow ?? 0.287) * faceH; // brow strokes y≈91.5
  const yEyes = yHairline + (measure.rows?.eyes ?? 0.439) * faceH; // eye centers — YuNet (109.1)
  // per-eye asymmetry (photo truth: real eyes differ by 1-3px vertically)
  const eyeYL = yEyes + (measure.eyeOffset?.left ?? 0) * faceH;
  const eyeYR = yEyes + (measure.eyeOffset?.right ?? 0) * faceH;
  const yNose = yHairline + (measure.rows?.noseBase ?? 0.73) * faceH; // nose base y≈144.5
  const yMouth = yHairline + (measure.rows?.mouth ?? 0.805) * faceH; // lip parting y≈154 — YuNet corners
  const yChin = h;
  // feature sizes are PHYSICAL measurements — pinned to faceH, NOT scaled
  // with the cheek expansion (widening the cheeks must not grow the eyes)
  // 0.173: the round-8 iris measurement — the photo's pupil spacing is
  // 172px at faceH 496 (0.166 read 6px narrow, the right eye rode left)
  const eyeDX = 0.173 * faceH;
  const eyeHW = 0.088 * faceH; // eye opening 20px — the lash line extends it visually
  const noseHW = 0.132 * faceH; // alar span 32.5px — trimmed per owner
  const mouthHW = 0.146 * faceH; // lip corners 37.3px — YuNet-measured
  const farS: 1 | -1 = t >= 0 ? -1 : 1;
  const sideX = (s: 1 | -1, base: number): number =>
    fcx + s * base * (s === farS ? 1 - 0.45 * at : 1 - 0.08 * at);
  const scaleFor = (s: 1 | -1): number => (s === farS ? 1 + 0.14 * at : 1 - 0.12 * at);
  // the hair: TUCKED BEHIND THE EARS — it shows as the crown dome above
  // the hairline arch, a thin rim beyond the face edge, and waves widening
  // beside the jaw below the ears; the ears themselves poke out (skin)
  const outlineA = measure.outline ?? OUTLINE; // the reading's outline when present
  const outL = measure.outlineL, outR = measure.outlineR;
  const hairA = measure.hairHalf ?? HAIRW; // the measured curtain table when present
  const hairL = measure.hairHalfL, hairR = measure.hairHalfR;
  // the measured tables end where the crop ended — their trailing rows
  // can read ~0 and drag the falling curtain onto the centre line; trim
  // each side to its last HEALTHY anchor (half ≥ 0.25 of faceH) so the
  // hair holds its width as it falls past the face box
  const trimTail = (tbl: Array<[number, number]>): Array<[number, number]> => {
    let lastI = tbl.length - 1;
    while (lastI > 0 && tbl[lastI][1] < 0.25) lastI--;
    return lastI === tbl.length - 1 ? tbl : tbl.slice(0, lastI + 1);
  };
  // and ROUND THE HEAD: the leading anchors carry crown-edge noise (a 25px
  // half at the very top) — clamped, they draw as a floating rectangle
  // above the crown. A ramp anchor from 0 lets the dome widen naturally
  const trimHead = (tbl: Array<[number, number]>): Array<[number, number]> =>
    tbl[0][1] < 0.15 ? [[+(tbl[0][0] - 0.06).toFixed(3), 0], ...tbl] : tbl;
  const shape = (tbl: Array<[number, number]>): Array<[number, number]> => trimHead(trimTail(tbl));
  const hairA2 = shape(hairA);
  const hairL2 = hairL ? shape(hairL) : hairL;
  const hairR2 = hairR ? shape(hairR) : hairR;
  const hairLastT = hairA[hairA.length - 1][0];
  const halfAt = (y: number, s: 1 | -1): number => {
    // CLAMP to the table's last anchor: the photo's curtains run past the
    // chin to the box bottom — returning 0 for t>1 cut them off with a
    // straight horizontal line (the slab-bottom bug) — and in the
    // full-photo space (yHairlinePx) they collapsed onto the centre line.
    // The hair holds its last measured width as it falls. The side's own
    // table when present (v18): the crown leans, the symmetric table
    // overshoots the leading shoulder
    const tbl = s < 0 ? (hairL2 ?? hairA2) : (hairR2 ?? hairA2);
    const lastT = tbl[tbl.length - 1][0];
    const lastV = tbl[tbl.length - 1][1];
    const tc = Math.min((y - yHairline) / faceH, lastT);
    // splineHalf hard-returns 0 at t ≥ 1 (the FACE outline's chin
    // convention — half collapses to the chin point); the HAIR table's
    // last anchor is the falling curtain's width — hold it instead
    return (tc >= 1 ? lastV : splineHalf(tc, tbl)) * faceH * scaleFor(s);
  };
  const faceHalfAt = (y: number, s: 1 | -1): number => {
    if (y >= yChin || y < yHairline) return 0;
    // the side's own table when present (the visible skin boundary is
    // per-side: the covered side hugs the fringe line, the ear side bulges)
    const tbl = s < 0 ? (outL ?? outlineA) : (outR ?? outlineA);
    return maxHalf * splineHalf((y - yHairline) / faceH, tbl) * scaleFor(s);
  };
  // the hairline ARCH = the OUTLINE curve itself, inverted: the hair sweep
  // hugs the face edge, so the skin starts (per column x) at the y where
  // the outline reaches |x−fcx| — one curve, two roles. The inversion walks
  // the RISING prefix only (up to the peak anchor) — the ear notch makes the
  // full table non-monotonic and the walk ran off its end
  let peakIdx = 0;
  for (let k = 1; k < outlineA.length; k++) if (outlineA[k][1] > outlineA[peakIdx][1]) peakIdx = k;
  const ARCHI = outlineA.slice(0, peakIdx + 1);
  // the PER-COLUMN hairline (v17): the measured fringe/part shape serves
  // directly when present — the arch inversion approximated it with a
  // smooth sweep and the crown/fringe cells paid for it
  const hl = measure.hairlineCols;
  const hairlineYAt = hl && hl.length > 4
    ? (x: number): number => {
      const u = Math.min(1, Math.max(0, x / w)) * (hl.length - 1);
      const i = Math.floor(u);
      const a = hl[Math.min(hl.length - 1, i)];
      const b = hl[Math.min(hl.length - 1, i + 1)];
      return Math.min(yChin, yHairline + (a + (b - a) * (u - i)) * faceH);
    }
    : (x: number): number => {
      const dx = Math.abs(x - fcx) / maxHalf;
      if (dx <= ARCHI[0][1]) return yHairline; // inside the arch opening: skin from the hairline row
      if (dx >= ARCHI[ARCHI.length - 1][1]) return yChin; // beyond the peak: all hair down this column
      let i = 0;
      while (i < ARCHI.length - 1 && ARCHI[i + 1][1] < dx) i++;
      const p1 = ARCHI[i];
      const p2 = ARCHI[i + 1];
      const f = (dx - p1[1]) / Math.max(1e-6, p2[1] - p1[1]);
      return yHairline + (p1[0] + f * (p2[0] - p1[0])) * faceH;
    };
  // the ear window: the photo-measured band (real-id: the ear pokes past
  // the face edge at brow-to-eye height, t≈0.30..0.45 — the old 0.50..0.66
  // guess drew ears at MOUTH height and read as pale rectangles). The fit
  // supplies the measured band; earBand = null (no ear in the photo) makes
  // the window EMPTY so neither the skin gap nor the ear ellipse draws
  const eb = measure.earBand;
  const earTop = eb === null ? yChin + 1 : yHairline + (eb ? eb.top : 0.29) * faceH;
  const earBot = eb === null ? yChin : yHairline + (eb ? eb.bot : 0.50) * faceH;
  const earOut = maxHalf + 0.08 * faceH;
  const earS: 1 | -1 | 0 = eb === null ? 0 : eb?.side ?? 0;
  // the PER-SIDE ear windows (v19): the measured bands in pixel coords; a
  // photo may show BOTH ears — each side gets its own window and shading,
  // with the measured earring flag for the sparkle pass
  const ebs = measure.earBands;
  const winAt = (b: { top: number; bot: number; poke?: number } | null | undefined): { top: number; bot: number; poke?: number } | null =>
    b ? { top: yHairline + b.top * faceH, bot: yHairline + b.bot * faceH, poke: b.poke } : null;
  // the PER-SIDE brow boxes (v21): the mask spans in pixel coords — the
  // band shading and the brow hairs follow the real brows, not the
  // analytic ±0.30·maxHalf band
  const brows = measure.browShape;
  const browBoxAt = (b: { dx0: number; dx1: number; top: number; bot: number } | null | undefined) =>
    b ? { x0: fcx + b.dx0 * faceH, x1: fcx + b.dx1 * faceH, top: yHairline + b.top * faceH, bot: yHairline + b.bot * faceH } : null;
  const browBoxL = browBoxAt(brows?.left);
  const browBoxR = browBoxAt(brows?.right);
  const earWinL = ebs ? winAt(ebs.left)
    : eb && (eb.side ?? 0) <= 0 && eb !== null ? { top: earTop, bot: earBot }
    : null;
  const earWinR = ebs ? winAt(ebs.right)
    : eb && (eb.side ?? 0) >= 0 && eb !== null ? { top: earTop, bot: earBot }
    : null;
  // the curtain density walk (linear interp — density is a soft measure, no
  // spline overshoot wanted)
  const densT = measure.hairDens;
  const hairDensAt = (t: number): number => {
    if (!densT || !densT.length) return 1;
    if (t <= densT[0][0]) return densT[0][1];
    for (let i = 0; i < densT.length - 1; i++) {
      if (t <= densT[i + 1][0]) {
        const [t1, v1] = densT[i], [t2, v2] = densT[i + 1];
        return v1 + ((t - t1) / Math.max(1e-6, t2 - t1)) * (v2 - v1);
      }
    }
    return densT[densT.length - 1][1];
  };
  return { cx, fcx, maxHalf, yHairline, faceH, yBrow, yEyes, eyeYL, eyeYR, yNose, yMouth, yChin, earTop, earBot, earOut, earS, earWinL, earWinR, earBands: ebs ?? null, browBoxL, browBoxR, eyeDX, eyeHW, noseHW, mouthHW, at, farS, halfAt, faceHalfAt, hairlineYAt, hairDensAt, sideX };
}

/** A stroke = one quad PER SEGMENT, each painted as its own facet. Chaining
 *  all segment quads into a single even-odd polygon would fill the path's
 *  interior (a closed ring paints as a disc) — learned live. */
/** AA polyline stroke — thin quads through the shared coverage kernel; the
 *  line-art layer's pen (exported for face-outline). */
export function paintStroke(data: Uint8ClampedArray, w: number, h: number, pts: Pt[], width: number, color: [number, number, number], alpha: number): void {
  if (process.env.EYE_TRACE === '1') {
    const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]);
    const bx0 = Math.round(Math.min(...xs)), bx1 = Math.round(Math.max(...xs));
    const by0 = Math.round(Math.min(...ys)), by1 = Math.round(Math.max(...ys));
    if (bx0 <= 430 && bx1 >= 355 && by0 <= 460 && by1 >= 140) console.log(`[zone] x ${bx0}..${bx1} y ${by0}..${by1} n=${pts.length} al=${alpha.toFixed(2)} w=${width.toFixed(2)} first=(${pts[0][0].toFixed(0)},${pts[0][1].toFixed(0)})`);
  }
  const hw = width / 2;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const nx = (-dy / len) * hw;
    const ny = (dx / len) * hw;
    paintFacet(data, w, h, [
      [x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny],
    ], color, alpha);
  }
}

function paintFacet(data: Uint8ClampedArray, W: number, H: number, pts: Pt[], color: [number, number, number], alpha: number): void {
  if (pts.length < 3) return;
  const cov = rasterizeSubpathsCoverage([{ op: 'combine', points: pts.map(([x, y]) => ({ x, y })) }], W, H);
  if (!cov) return;
  for (let i = 0; i < cov.length; i++) {
    const c = cov[i];
    if (c <= 0) continue;
    const p = i * 4;
    for (let k = 0; k < 3; k++) {
      const a = alpha * c;
      data[p + k] = Math.round(data[p + k] * (1 - a) + color[k] * a);
    }
    data[p + 3] = Math.min(255, data[p + 3]);
  }
}

/** Renders the construction into `data` (w×h straight RGBA, paper-filled by
 *  the caller). Deterministic. */
export function drawFaceTemplate(data: Uint8ClampedArray, w: number, h: number, spec: FaceTemplateSpec): void {
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = PAPER[0];
    data[i * 4 + 1] = PAPER[1];
    data[i * 4 + 2] = PAPER[2];
    data[i * 4 + 3] = 255;
  }
  const lightSide = ((spec.lightDeg ?? 0) % 360) < 180 ? -1 : 1; // -1 = viewer's left
  const mode = spec.mode ?? 'both';
  const g = buildGeom(w, h, spec.turn ?? 0, spec.faceH, { maxHalfRatio: spec.maxHalfRatio, rows: spec.rowRatios, eyeOffset: spec.eyeOffset, outline: spec.outlineAnchors });
  const { fcx, maxHalf: mh, faceH, yHairline, yBrow, yEyes, yNose, yMouth, yChin, eyeDX, eyeHW, noseHW, mouthHW, farS } = g;
  const lw = Math.max(2, w * 0.004);

  // planes -------------------------------------------------------------
  if (mode !== 'lines') {
    const F: Facet[] = [];
    // forehead plane — a narrow block opening toward the brow (the measured
    // 0.55→0.97 widening IS this plane's tilt)
    F.push({ pts: [
      [fcx - 0.58 * mh, yHairline + 0.02 * faceH], [fcx + 0.58 * mh, yHairline + 0.02 * faceH],
      [fcx + 0.78 * mh, yBrow], [fcx - 0.78 * mh, yBrow]], alpha: 0.10, tone: TONES.light });
    // temples — outside the forehead plane, split by the light
    for (const s of [-1, 1] as const) {
      const lit = s === lightSide;
      F.push({ pts: [
        [fcx + s * 0.58 * mh, yHairline + 0.02 * faceH], [fcx + s * 0.92 * mh, yHairline + 0.04 * faceH],
        [fcx + s * 0.94 * mh, yBrow], [fcx + s * 0.78 * mh, yBrow]], alpha: lit ? 0.06 : 0.13, tone: lit ? TONES.light : TONES.mid });
    }
    // eye sockets — under the brow, always shadowed
    for (const s of [-1, 1] as const) {
      const ex = g.sideX(s, eyeDX);
      F.push({ pts: [
        [ex - eyeHW * 1.15, yBrow], [ex + eyeHW * 1.15, yBrow],
        [ex + eyeHW, yEyes + 0.05 * faceH], [ex - eyeHW, yEyes + 0.05 * faceH]], alpha: 0.20, tone: TONES.deep });
    }
    // nose: bridge (light), sides (split by light), bottom (core shadow)
    F.push({ pts: [
      [fcx - noseHW * 0.7, yEyes], [fcx + noseHW * 0.7, yEyes],
      [fcx + noseHW, yNose], [fcx - noseHW, yNose]], alpha: 0.10, tone: TONES.light });
    for (const s of [-1, 1] as const) {
      const lit = s === lightSide;
      F.push({ pts: [
        [fcx + s * noseHW, yEyes], [fcx + s * noseHW * 2.2, yNose], [fcx + s * noseHW, yNose]],
        alpha: lit ? 0.08 : 0.20, tone: lit ? TONES.light : TONES.shadow });
    }
    F.push({ pts: [
      [fcx - noseHW * 1.6, yNose], [fcx + noseHW * 1.6, yNose], [fcx, yNose + 0.045 * faceH]],
      alpha: 0.24, tone: TONES.deep });
    // cheeks — split by the light
    for (const s of [-1, 1] as const) {
      const lit = s === lightSide;
      F.push({ pts: [
        [fcx + s * 0.22 * mh, yEyes + 0.02 * faceH], [fcx + s * 0.52 * mh, yNose],
        [fcx + s * 0.30 * mh, yNose + 0.14 * faceH], [fcx + s * 0.10 * mh, yEyes + 0.10 * faceH]],
        alpha: lit ? 0.06 : 0.14, tone: lit ? TONES.light : TONES.mid });
    }
    // mouth block + upper lip
    F.push({ pts: [
      [fcx - mouthHW * 1.35, yMouth - 0.035 * faceH], [fcx + mouthHW * 1.35, yMouth - 0.035 * faceH],
      [fcx + mouthHW * 1.1, yMouth + 0.045 * faceH], [fcx - mouthHW * 1.1, yMouth + 0.045 * faceH]],
      alpha: 0.14, tone: TONES.mid });
    F.push({ pts: [
      [fcx - mouthHW * 1.2, yMouth - 0.015 * faceH], [fcx + mouthHW * 1.2, yMouth - 0.015 * faceH],
      [fcx + mouthHW, yMouth], [fcx - mouthHW, yMouth]], alpha: 0.16, tone: TONES.shadow });
    // chin + under-chin core
    F.push({ pts: [
      [fcx - 0.24 * mh, yMouth + 0.07 * faceH], [fcx + 0.24 * mh, yMouth + 0.07 * faceH],
      [fcx + 0.15 * mh, yChin * 0.985], [fcx - 0.15 * mh, yChin * 0.985]], alpha: 0.08, tone: TONES.light });
    F.push({ pts: [
      [fcx - 0.18 * mh, yChin - 0.03 * faceH], [fcx + 0.18 * mh, yChin - 0.03 * faceH],
      [fcx + 0.15 * mh, yChin * 0.985], [fcx - 0.15 * mh, yChin * 0.985]], alpha: 0.20, tone: TONES.shadow });
    // ears — at the outline edge in the brow..nose band
    for (const s of [-1, 1] as const) {
      const ex = g.sideX(s, 0.95 * mh * outlineHalf(0.47));
      F.push({ pts: [
        [ex - s * 0.04 * mh, yBrow + 0.03 * faceH], [ex + s * 0.07 * mh, yBrow + 0.07 * faceH],
        [ex + s * 0.06 * mh, yNose - 0.04 * faceH], [ex - s * 0.05 * mh, yNose - 0.08 * faceH]],
        alpha: 0.15, tone: TONES.mid });
    }
    for (const f of F) paintFacet(data, w, h, f.pts, f.tone, f.alpha);
  }

  // construction lines ---------------------------------------------------
  if (mode !== 'planes') {
    const strokes: Pt[][] = [];
    // the master's first line is the head SILHOUETTE (hair mass: dome +
    // curtains easing down past the jaw); the second is the face outline —
    // two curves, because hair and skin have different boundaries
    for (const s of [-1, 1] as const) {
      const n = 14; // coarse anchors — the BEZIER supplies the smoothness
      const hairPts: Pt[] = [];
      for (let i = 0; i <= n; i++) hairPts.push([fcx + s * g.halfAt((i / n) * yHairline, s), (i / n) * yHairline]);
      for (let i = 1; i <= n; i++) {
        const y = yHairline + (i / n) * (yChin - yHairline);
        hairPts.push([fcx + s * g.halfAt(y, s), y]);
      }
      strokes.push(bezEval(bezThrough(hairPts), 10));
      const facePts: Pt[] = [];
      for (let i = 0; i <= n; i++) {
        const y = yHairline + (i / n) * (yChin - yHairline);
        facePts.push([fcx + s * g.faceHalfAt(y, s), y]);
      }
      strokes.push(bezEval(bezThrough(facePts), 12));
    }
    // guides at the measured lines
    {
      const archPts: Pt[] = [];
      for (let i = 0; i <= 12; i++) {
        const x = fcx + (-0.66 + (1.32 * i) / 12) * g.maxHalf;
        archPts.push([x, g.hairlineYAt(x)]);
      }
      strokes.push(bezEval(bezThrough(archPts), 10));
    }
    strokes.push([[fcx - g.faceHalfAt(yBrow, -1) * 0.95, yBrow], [fcx + g.faceHalfAt(yBrow, 1) * 0.95, yBrow]]);
    strokes.push([[fcx - g.faceHalfAt(yEyes, -1) * 0.9, yEyes], [fcx + g.faceHalfAt(yEyes, 1) * 0.9, yEyes]]);
    strokes.push([[fcx, yHairline], [fcx, yChin * 0.99]]); // center line
    strokes.push([[fcx - noseHW, yNose], [fcx + noseHW, yNose]]); // nose base
    strokes.push([[fcx - mouthHW * 1.6, yMouth], [fcx + mouthHW * 1.6, yMouth]]); // mouth line
    // nose wedge sides
    strokes.push([[fcx - noseHW * 0.5, yEyes + 0.02 * faceH], [fcx - noseHW, yNose]]);
    strokes.push([[fcx + noseHW * 0.5, yEyes + 0.02 * faceH], [fcx + noseHW, yNose]]);
    for (const s of strokes) paintStroke(data, w, h, s, lw, INK, 0.6);
    // five-eye almonds at the measured positions
    for (const s of [-1, 1] as const) {
      const ex = g.sideX(s, eyeDX);
      const almond: Pt[] = [
        [ex - eyeHW, yEyes], [ex - eyeHW * 0.45, yEyes - 0.020 * faceH], [ex + eyeHW * 0.45, yEyes - 0.020 * faceH],
        [ex + eyeHW, yEyes], [ex + eyeHW * 0.45, yEyes + 0.024 * faceH], [ex - eyeHW * 0.45, yEyes + 0.024 * faceH], [ex - eyeHW, yEyes],
      ];
      paintStroke(data, w, h, bezEval(bezThrough(almond), 8), lw * 0.85, INK, 0.6);
    }
  }
}

/** Validated spec from the op's raw JSON. */
export function validateFaceSpec(raw: {
  w?: unknown; h?: unknown; turn?: unknown; lightDeg?: unknown; mode?: unknown; faceH?: unknown;
  maxHalfRatio?: unknown; rowRatios?: unknown; eyeOffset?: unknown; outlineAnchors?: unknown;
  ambient?: unknown; contrast?: unknown; elev?: unknown;
}): FaceTemplateSpec {
  const w = raw.w;
  const h = raw.h;
  if (typeof w !== 'number' || !Number.isInteger(w) || w < 64 || w > 4000) throw new Error('faceTemplate: w must be an integer in 64..4000');
  if (typeof h !== 'number' || !Number.isInteger(h) || h < 64 || h > 4000) throw new Error('faceTemplate: h must be an integer in 64..4000');
  const turn = raw.turn ?? 0;
  if (typeof turn !== 'number' || !Number.isFinite(turn) || turn < -1 || turn > 1) throw new Error('faceTemplate: turn must be a number in -1..1');
  const lightDeg = raw.lightDeg ?? 0;
  if (typeof lightDeg !== 'number' || !Number.isFinite(lightDeg) || lightDeg < 0 || lightDeg >= 360) throw new Error('faceTemplate: lightDeg must be 0..359');
  const mode = raw.mode ?? 'both';
  if (mode !== 'lines' && mode !== 'planes' && mode !== 'both' && mode !== 'render') throw new Error('faceTemplate: mode must be lines|planes|both|render');
  const faceH = raw.faceH ?? 0.785;
  const maxHalfRatio = raw.maxHalfRatio === undefined ? undefined : raw.maxHalfRatio;
  if (maxHalfRatio !== undefined && (typeof maxHalfRatio !== 'number' || !Number.isFinite(maxHalfRatio) || maxHalfRatio < 0.3 || maxHalfRatio > 0.55)) throw new Error('faceTemplate: maxHalfRatio must be a number in 0.3..0.55');
  const rowRatios = raw.rowRatios === undefined ? undefined : raw.rowRatios;
  if (rowRatios !== undefined) {
    if (typeof rowRatios !== 'object' || rowRatios === null) throw new Error('faceTemplate: rowRatios must be an object');
    for (const [k, lo, hi] of [['brow', 0.15, 0.45], ['eyes', 0.3, 0.55], ['noseBase', 0.55, 0.85], ['mouth', 0.65, 0.92]] as const) {
      const v = (rowRatios as Record<string, unknown>)[k];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi)) throw new Error(`faceTemplate: rowRatios.${k} must be in ${lo}..${hi}`);
    }
  }
  const outlineAnchors = raw.outlineAnchors === undefined ? undefined : raw.outlineAnchors;
  if (outlineAnchors !== undefined) {
    if (!Array.isArray(outlineAnchors) || outlineAnchors.length < 6 || outlineAnchors.length > 40) throw new Error('faceTemplate: outlineAnchors must be 6..40 [t, halfW] pairs');
    let prevT = -1;
    for (const a of outlineAnchors) {
      if (!Array.isArray(a) || a.length !== 2 || typeof a[0] !== 'number' || typeof a[1] !== 'number') throw new Error('faceTemplate: outlineAnchors must be [t, halfW] number pairs');
      if (a[0] <= prevT || a[0] < 0 || a[0] > 1) throw new Error('faceTemplate: outlineAnchors t must ascend in 0..1');
      if (a[1] < 0 || a[1] > 1.2) throw new Error('faceTemplate: outlineAnchors halfW must be in 0..1.2');
      prevT = a[0];
    }
  }
  const hairAnchors = (raw as { hairAnchors?: unknown }).hairAnchors === undefined ? undefined : (raw as { hairAnchors?: unknown }).hairAnchors;
  if (hairAnchors !== undefined) {
    // the hair table runs NEGATIVE t (the crown reaches above the hairline)
    if (!Array.isArray(hairAnchors) || hairAnchors.length < 6 || hairAnchors.length > 40) throw new Error('faceTemplate: hairAnchors must be 6..40 [t, halfW] pairs');
    let prevT = -0.6;
    for (const a of hairAnchors) {
      if (!Array.isArray(a) || a.length !== 2 || typeof a[0] !== 'number' || typeof a[1] !== 'number') throw new Error('faceTemplate: hairAnchors must be [t, halfW] number pairs');
      if (a[0] <= prevT || a[0] < -0.5 || a[0] > 1) throw new Error('faceTemplate: hairAnchors t must ascend in -0.5..1');
      if (a[1] < 0 || a[1] > 1.2) throw new Error('faceTemplate: hairAnchors halfW must be in 0..1.2');
      prevT = a[0];
    }
  }
  for (const key of ['outlineLAnchors', 'outlineRAnchors'] as const) {
    const tbl = (raw as Record<string, unknown>)[key];
    if (tbl === undefined) continue;
    if (!Array.isArray(tbl) || tbl.length < 6 || tbl.length > 40) throw new Error(`faceTemplate: ${key} must be 6..40 [t, halfW] pairs`);
    let prevT = -1;
    for (const a of tbl) {
      if (!Array.isArray(a) || a.length !== 2 || typeof a[0] !== 'number' || typeof a[1] !== 'number') throw new Error(`faceTemplate: ${key} must be [t, halfW] number pairs`);
      if (a[0] <= prevT || a[0] < 0 || a[0] > 1) throw new Error(`faceTemplate: ${key} t must ascend in 0..1`);
      if (a[1] < 0 || a[1] > 1.2) throw new Error(`faceTemplate: ${key} halfW must be in 0..1.2`);
      prevT = a[0];
    }
  }
  // the per-side hair tables (v18): the hair convention — negative t (the
  // crown reaches above the hairline), ascending
  for (const key of ['hairLAnchors', 'hairRAnchors'] as const) {
    const tbl = (raw as Record<string, unknown>)[key];
    if (tbl === undefined) continue;
    if (!Array.isArray(tbl) || tbl.length < 6 || tbl.length > 40) throw new Error(`faceTemplate: ${key} must be 6..40 [t, halfW] pairs`);
    let prevT = -0.6;
    for (const a of tbl) {
      if (!Array.isArray(a) || a.length !== 2 || typeof a[0] !== 'number' || typeof a[1] !== 'number') throw new Error(`faceTemplate: ${key} must be [t, halfW] number pairs`);
      if (a[0] <= prevT || a[0] < -0.5 || a[0] > 1) throw new Error(`faceTemplate: ${key} t must ascend in -0.5..1`);
      if (a[1] < 0 || a[1] > 1.2) throw new Error(`faceTemplate: ${key} halfW must be in 0..1.2`);
      prevT = a[0];
    }
  }
  const hairlineCols = (raw as { hairlineCols?: unknown }).hairlineCols;
  if (hairlineCols !== undefined) {
    if (!Array.isArray(hairlineCols) || hairlineCols.length < 8 || hairlineCols.length > 400
      || !hairlineCols.every((v) => typeof v === 'number' && isFinite(v) && v >= -0.3 && v <= 1.3)) {
      throw new Error('faceTemplate: hairlineCols must be 8..400 faceH ratios in -0.3..1.3');
    }
  }
  const earBand = (raw as { earBand?: unknown }).earBand;
  if (earBand !== undefined && earBand !== null) {
    const eb = earBand as { top?: unknown; bot?: unknown; side?: unknown };
    if (typeof eb !== 'object' || eb === null || typeof eb.top !== 'number' || typeof eb.bot !== 'number'
      || eb.top < 0 || eb.bot > 1 || eb.top >= eb.bot) throw new Error('faceTemplate: earBand must be { top, bot, side? } faceH fractions, top < bot (or null)');
    if (eb.side !== undefined && eb.side !== 1 && eb.side !== -1) throw new Error('faceTemplate: earBand.side must be 1 or -1');
  }
  // the PER-SIDE brow shapes (v21): { left, right }, each a mask span (dx
  // from the face centre, dy from the hairline) or null
  const browShapeRaw = (raw as { browShape?: unknown }).browShape;
  if (browShapeRaw !== undefined && browShapeRaw !== null) {
    const bsr = browShapeRaw as Record<string, unknown>;
    if (typeof bsr !== 'object' || bsr === null || !('left' in bsr) || !('right' in bsr)) {
      throw new Error('faceTemplate: browShape must be { left, right } (each a span or null)');
    }
    for (const k of ['left', 'right'] as const) {
      const b = bsr[k];
      if (b === null || b === undefined) continue;
      const bb = b as Record<string, unknown>;
      if (typeof bb !== 'object' || bb === null || typeof bb.dx0 !== 'number' || typeof bb.dx1 !== 'number'
        || typeof bb.top !== 'number' || typeof bb.bot !== 'number' || bb.dx0 > bb.dx1 || bb.top >= bb.bot) {
        throw new Error(`faceTemplate: browShape.${k} must be { dx0 < dx1, top < bot } numbers (or null)`);
      }
    }
  }
  // the PER-SIDE ear bands (v19): { left, right }, each side a band or null
  const earBandsRaw = (raw as { earBands?: unknown }).earBands;
  if (earBandsRaw !== undefined && earBandsRaw !== null) {
    const ebs = earBandsRaw as Record<string, unknown>;
    if (typeof ebs !== 'object' || ebs === null || !('left' in ebs) || !('right' in ebs)) {
      throw new Error('faceTemplate: earBands must be { left, right } (each a band or null)');
    }
    for (const k of ['left', 'right'] as const) {
      const b = ebs[k];
      if (b === null || b === undefined) continue;
      const bb = b as { top?: unknown; bot?: unknown; earring?: unknown; poke?: unknown; contour?: unknown };
      if (typeof bb !== 'object' || bb === null || typeof bb.top !== 'number' || typeof bb.bot !== 'number'
        || bb.top < 0 || bb.bot > 1 || bb.top >= bb.bot) {
        throw new Error(`faceTemplate: earBands.${k} must be { top, bot, earring? } faceH fractions, top < bot (or null)`);
      }
      if (bb.earring !== undefined && typeof bb.earring !== 'boolean') {
        throw new Error(`faceTemplate: earBands.${k}.earring must be a boolean`);
      }
      if (bb.poke !== undefined && (typeof bb.poke !== 'number' || bb.poke < 0 || bb.poke > 0.12)) {
        throw new Error(`faceTemplate: earBands.${k}.poke must be a faceH fraction 0..0.12`);
      }
    }
  }
  if (typeof faceH !== 'number' || !Number.isFinite(faceH) || faceH < 0.5 || faceH > 0.95) throw new Error('faceTemplate: faceH must be a number in 0.5..0.95');
  const ambient = raw.ambient ?? 0.34;
  if (typeof ambient !== 'number' || !Number.isFinite(ambient) || ambient < 0 || ambient > 1) throw new Error('faceTemplate: ambient must be 0..1');
  const contrast = raw.contrast ?? 1;
  if (typeof contrast !== 'number' || !Number.isFinite(contrast) || contrast <= 0) throw new Error('faceTemplate: contrast must be > 0');
  const elev = raw.elev ?? 38;
  if (typeof elev !== 'number' || !Number.isFinite(elev) || elev < 5 || elev > 85) throw new Error('faceTemplate: elev must be 5..85 degrees');
  let eyeOffset: { left?: number; right?: number } | undefined;
  if (raw.eyeOffset !== undefined) {
    if (typeof raw.eyeOffset !== 'object' || raw.eyeOffset === null) throw new Error('faceTemplate: eyeOffset must be an object');
    const eo = raw.eyeOffset as Record<string, unknown>;
    for (const k of ['left', 'right'] as const) {
      const v = eo[k];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < -0.06 || v > 0.06)) throw new Error(`faceTemplate: eyeOffset.${k} must be a number in -0.06..0.06`);
    }
    eyeOffset = eo as { left?: number; right?: number };
  }
  return { w, h: h as number, turn, lightDeg, mode, faceH, maxHalfRatio, rowRatios, eyeOffset, outlineAnchors, ambient, contrast, elev };
}

// ---- stage ②: the value render (单光源明暗) -------------------------------
// The head is an analytic HEIGHT FIELD — soft domes model the cranium and
// face mass, polynomial bumps add the nose wedge, sockets, cheeks, chin,
// eyeballs and lips. Normals come from central differences; shading is
// Lambert + ambient + occlusion. The SILHOUETTE is the measured outline
// (buildGeom), not the domes — the domes only model interior form.

export interface HeadRenderSpec extends FaceTemplateSpec {
  /** ambient floor 0..1 (default 0.34) */
  ambient?: number;
  /** value contrast multiplier (default 1) */
  contrast?: number;
  /** light elevation, degrees above the image plane (default 38) */
  elev?: number;
  /** P4.3 dense-read reference (field-knight/owner proposal): the photo's
   *  own low-pass field drives the base colour — the shading IS the
   *  reference's, our features draw crisp on top. rgb = cols*rows*3
   *  0..255, cov = cols*rows 0..1 (subject-matte coverage). */
  reference?: {
    cell: number;
    cols: number;
    rows: number;
    rgb: number[];
    cov: number[];
    anchors?: {
      iris?: [number, number, number];
      lipUp?: [number, number, number];
      lipLo?: [number, number, number];
    };
  };
  /** P4.3 FITTED parameters (genesis-face-fit): the palette is HER skin/hair
   *  tones measured from the photo; the correction grid is the fitted
   *  light-placement multiplier (12px cells — parameters, not pixels). The
   *  painting is fully generated by the analytic pipeline; the fit only
   *  tunes its colours and where the light falls. */
  fit?: {
    skin: { lit: [number, number, number]; mid: [number, number, number]; shadow: [number, number, number]; deep: [number, number, number] };
    hair: { lit: [number, number, number]; base: [number, number, number]; dark: [number, number, number]; crown?: [number, number, number] };
    grid: { cell: number; cols: number; rows: number; mult: number[] };
    /** the field's high-frequency residual per cell (0..1) — pores
     *  concentrate where the reference had texture */
    residual?: number[];
    fcell?: number;
    fcols?: number;
    frows?: number;
    /** the hair-flow angle per field cell (radians) — the line art's
     *  interior hair strands follow it so the curtains read as mass */
    flow?: number[];
    /** the fitted PAPER — the photo's own background tone (measured from
     *  the matte's background cells); the painting sits on THIS paper */
    paper?: [number, number, number];
    /** the measured curtain density table — the see-through wisps */
    hairDens?: Array<[number, number]>;
  };
}

/** smooth polynomial bump: 1 at u=0, 0 at u=1, C1 — portable (no exp) */
function bump(u: number): number {
  const c = u >= 1 ? 0 : 1 - u * u;
  return c * c;
}

/** Renders the shaded value head — the CLEAN portrait pipeline. One warm
 *  skin ramp over probed anchors (the photo's own skin varies by only
 *  ~6/255 lit→shadow, so the base is near-uniform), form shading from the
 *  height-field Lambert, soft occlusion masks, crisp features, clean hair.
 *  No grain, no glaze, no additive colour patches — the old ramp's green
 *  floor (Math.max clamping green above red in shadow) and the patch pile
 *  were the 乱糟糟. */
export function renderHead(data: Uint8ClampedArray, w: number, h: number, spec: HeadRenderSpec): void {
  const lightDeg = spec.lightDeg ?? 0;
  const ambient = spec.ambient ?? 0.5;
  const contrast = spec.contrast ?? 1;
  // the fitted PAPER (the photo's own background tone) — the canon cream
  // serves when the fit carries none
  const PAPERC = spec.fit?.paper ?? PAPER;
  const elev = ((spec.elev ?? 38) * Math.PI) / 180;
  // lightDeg is the compass direction the light comes FROM: 0 = viewer's
  // left, 90 = front, 180 = right
  const az = (lightDeg * Math.PI) / 180;
  const Lx = -Math.cos(az) * Math.cos(elev);
  const Ly = -Math.sin(elev);
  const Lz = Math.sin(az) * Math.cos(elev);
  const azF = az + Math.PI;
  const Fx = -Math.cos(azF) * Math.cos(elev * 0.7);
  const Fy = -Math.sin(elev * 0.7);
  const Fz = Math.sin(azF) * Math.cos(elev * 0.7);
  const lightS = lightDeg % 360 < 180 ? -1 : 1; // -1 = light from viewer's left

  const g = buildGeom(w, h, spec.turn ?? 0, spec.faceH, { maxHalfRatio: spec.maxHalfRatio, rows: spec.rowRatios, eyeOffset: spec.eyeOffset, outline: spec.outlineAnchors, outlineL: spec.outlineLAnchors, outlineR: spec.outlineRAnchors, hairlineCols: spec.hairlineCols, hairHalf: spec.hairAnchors, hairHalfL: spec.hairLAnchors, hairHalfR: spec.hairRAnchors, earBand: spec.earBand, earBands: spec.earBands, browShape: spec.browShape, hairDens: spec.fit?.hairDens });
  const { fcx, maxHalf: mh, faceH, yHairline, yBrow, yEyes, eyeYL, eyeYR, yNose, yMouth, yChin, earTop, earBot, earOut, earS, earWinL, earWinR, earBands, eyeDX, eyeHW, noseHW, mouthHW } = g;

  // ---- colour anchors probed off the real-id photo -----------------------
  const SKIN: [number, number, number] = spec.fit?.skin.mid ?? [232, 201, 186];
  const SKIN_HI: [number, number, number] = spec.fit?.skin.lit ?? [238, 212, 198];
  const SKIN_SH: [number, number, number] = spec.fit?.skin.shadow ?? [209, 167, 152];
  const SKIN_DP: [number, number, number] = spec.fit?.skin.deep ?? [176, 130, 118];
  const HAIR: [number, number, number] = spec.fit?.hair.base ?? [54, 42, 36];
  const HAIR_LIT: [number, number, number] = spec.fit?.hair.lit ?? [96, 74, 61];
  const HAIR_DK: [number, number, number] = spec.fit?.hair.dark ?? [30, 22, 20];
  const HAIR_SHEEN: [number, number, number] = [118, 94, 76];
  // the CROWN highlight — the fit's measured lit percentile of the
  // above-hairline cells (brighter than the whole-hair lit stop: the high
  // key light lands there)
  const HAIR_CROWN: [number, number, number] = spec.fit?.hair.crown ?? HAIR_SHEEN;
  const BROW: [number, number, number] = [116, 92, 78];   // probed (146,121,108), a step deeper for read
  const LIP_UP: [number, number, number] = spec.reference?.anchors?.lipUp ?? [208, 148, 143];
  const LIP_LO: [number, number, number] = spec.reference?.anchors?.lipLo ?? [219, 106, 112];
  const LIP_SEAM: [number, number, number] = [122, 60, 64];
  const SCLERA: [number, number, number] = [243, 240, 236];
  const IRIS: [number, number, number] = spec.reference?.anchors?.iris ?? [94, 62, 48];
  const IRIS_RIM: [number, number, number] = [54, 36, 30];
  const LASH: [number, number, number] = [40, 30, 28];
  const NOSTRIL: [number, number, number] = [88, 64, 56];

  const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] =>
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  // the skin ramp: warm at every stop (r > g > b always)
  const skinRamp = (I: number): [number, number, number] =>
    I >= 0.75 ? mix(SKIN, SKIN_HI, (I - 0.75) / 0.25)
      : I >= 0.5 ? mix(SKIN_SH, SKIN, (I - 0.5) / 0.25)
      : mix(SKIN_DP, SKIN_SH, Math.max(0, I) / 0.5);

  // SOFT-RIM domes: height = (1−d²)² — zero height AND zero slope at the rim
  const dome = (d: number): number => { const c = d >= 1 ? 0 : 1 - d * d; return c * c; };
  const hairMax = 0.58 * faceH; // the measured hair crest (dark-pixel scan)
  const cranD = (x: number, y: number): number => {
    const dnx = (x - fcx) / (hairMax * (x >= fcx ? 0.88 : 1.0));
    // clamped at the hairline: below it the scalp dome is hidden by hair and
    // its lower-half gradient was darkening the visible forehead
    const dny = Math.min(0, (y - yHairline) / yHairline);
    return Math.sqrt(dnx * dnx + dny * dny);
  };
  const faceD = (x: number, y: number): number => {
    // WIDE and FLAT: the lower face stays near-vertical so the key light
    // reaches the cheeks and the nose flanks keep their contrast (a
    // bulbous dome tilted the cheeks away and greyed them out)
    const fdx = (x - fcx) / (1.30 * mh);
    const fdy = (y - (yHairline + 0.35 * faceH)) / (0.85 * faceH);
    return Math.sqrt(fdx * fdx + fdy * fdy);
  };

  // feature relief (heights in px) — trimmed amplitudes, shading stays gentle
  const relief = (x: number, y: number): number => {
    let z = 0.20 * w * dome(cranD(x, y)) + 0.14 * w * dome(faceD(x, y));
    // nose wedge: ridge from the eye band down past the base
    if (y > yEyes - 0.03 * faceH && y < yNose + 0.05 * faceH) {
      const k = y <= yNose
        ? (y - yEyes + 0.03 * faceH) / (yNose - yEyes + 0.03 * faceH)
        : 1 - (y - yNose) / (0.05 * faceH);
      const halfN = noseHW * (0.45 + 0.5 * k);
      const u = Math.abs(x - fcx) / halfN;
      const v = y < yNose ? 0 : (y - yNose) / (0.05 * faceH);
      z += 0.048 * w * bump(Math.max(u, v));
    }
    // eye socket dips — wide and shallow (deep dips read as closed eyes)
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, eyeDX)) / (0.10 * h);
      const sv = (y - (yBrow + 0.055 * faceH)) / (0.05 * faceH);
      z -= 0.020 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // brow ridges — a soft shelf above each socket
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, eyeDX)) / (0.095 * h);
      const sv = (y - (yBrow - 0.008 * faceH)) / (0.03 * faceH);
      z += 0.014 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // cheek mounds
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, 0.42 * mh)) / (0.16 * h);
      const sv = (y - (yHairline + 0.52 * faceH)) / (0.14 * faceH);
      z += 0.038 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // chin mound
    const cu = (x - fcx) / (0.07 * h);
    const cvv = (y - (yChin - 0.05 * faceH)) / (0.06 * faceH);
    z += 0.045 * w * bump(Math.sqrt(cu * cu + cvv * cvv));
    // eyeball spheres — subtle protrusion (catches light)
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, eyeDX)) / (0.036 * h);
      const sv = (y - (yEyes + 0.004 * faceH)) / (0.036 * h);
      z += 0.016 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // nose tip ball + alar wings
    const tipY2 = yNose - 0.02 * faceH;
    const tu2 = (x - fcx) / (0.045 * faceH), tv2 = (y - tipY2) / (0.05 * faceH);
    z += 0.014 * w * bump(Math.sqrt(tu2 * tu2 + tv2 * tv2));
    for (const s of [-1, 1] as const) {
      const au = (x - (fcx + s * noseHW * 0.85)) / (0.030 * faceH);
      const av = (y - (yNose + 0.005 * faceH)) / (0.035 * faceH);
      z += 0.006 * w * bump(Math.sqrt(au * au + av * av));
    }
    // upper + lower lip mounds — lens profile tapering to the corners
    // (the upper mound sits INSIDE the fuller lip now, so its lit slope
    // reads as lip shine, not a band above the mouth)
    const lu = Math.abs(x - fcx) / (mouthHW * 0.95);
    if (lu < 1) {
      const lens = Math.sqrt(1 - lu * lu);
      const lipY1 = yMouth - 0.026 * faceH;
      const lipY2 = yMouth + 0.034 * faceH;
      const u1 = (y - lipY1) / (0.032 * faceH);
      const u2 = (y - lipY2) / (0.038 * faceH);
      if (u1 > -1 && u1 < 1) z += 0.016 * w * lens * bump(Math.abs(u1));
      if (u2 > -1 && u2 < 1) z += 0.032 * w * lens * bump(Math.abs(u2));
    }
    return z;
  };

  const ref = spec.reference;
  const refAt = (x: number, y: number): { cov: number; rgb: [number, number, number] } => {
    if (!ref) return { cov: 0, rgb: [0, 0, 0] };
    const fx = Math.min(ref.cols - 1.001, Math.max(0, x / ref.cell - 0.5));
    const fy = Math.min(ref.rows - 1.001, Math.max(0, y / ref.cell - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const i00 = y0 * ref.cols + x0, i10 = i00 + 1, i01 = i00 + ref.cols, i11 = i01 + 1;
    const sample = (i: number, k: number): number => ref.rgb[i * 3 + k];
    const covA = ref.cov[i00], covB = ref.cov[i10], covC = ref.cov[i01], covD = ref.cov[i11];
    const cov = (covA * (1 - tx) + covB * tx) * (1 - ty) + (covC * (1 - tx) + covD * tx) * ty;
    const rgb: [number, number, number] = [0, 1, 2].map((k) =>
      (sample(i00, k) * (1 - tx) + sample(i10, k) * tx) * (1 - ty) +
      (sample(i01, k) * (1 - tx) + sample(i11, k) * tx) * ty) as [number, number, number];
    return { cov, rgb };
  };

  for (let y = 0; y < h; y++) {
    const tFace = (y - yHairline) / faceH;
    const hl = g.halfAt(y, -1);
    const hr = g.halfAt(y, 1);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      data[p] = PAPERC[0];
      data[p + 1] = PAPERC[1];
      data[p + 2] = PAPERC[2];
      data[p + 3] = 255;
      const dx = x - fcx;
      const hw = dx < 0 ? hl : hr;
      if (Math.abs(dx) >= hw || hw <= 0 || x <= 0 || x >= w - 1 || y <= 0 || y >= h - 1) continue;

      let refMode = false;
      let r: number, gg: number, b: number;
      if (ref) {
        // ---- REFERENCE MODE: the photo's own low-pass field is the base —
        // the shading IS the reference's; our features draw crisp on top
        const f = refAt(x, y);
        if (f.cov <= 0.02) continue;
        refMode = true;
        const k = Math.min(1, f.cov * 1.3);
        r = PAPERC[0] * (1 - k) + f.rgb[0] * k;
        gg = PAPERC[1] * (1 - k) + f.rgb[1] * k;
        b = PAPERC[2] * (1 - k) + f.rgb[2] * k;
        // pores add back the high frequency the field's blur removed
        const hsh0 = Math.imul(x * 374761393 + y * 668265263, 1274126177);
        const dot0 = ((hsh0 ^ (hsh0 >>> 13)) >>> 0) / 4294967295;
        const l0 = 0.3 * r + 0.59 * gg + 0.11 * b;
        if (dot0 > 0.74 && l0 > 90 && l0 < 205) {
          const k2 = (dot0 - 0.74) * 2.0 * 0.5;
          r -= 14 * k2; gg -= 18 * k2; b -= 22 * k2;
        }
      } else {
      // ---- hair vs skin --------------------------------------------------
      const archY = g.hairlineYAt(x);
      let hairA = 0;
      // soft boundary (the photo's silhouette gradient is ~14/px — a hard
      // 1-2px edge reads CG; 3-4px feather reads painted)
      const dAbs = Math.abs(dx);
      const side: 1 | -1 = dx < 0 ? -1 : 1;
      const fh = g.faceHalfAt(y, side);
        let earK = 0;
        if (y < archY) {
          // the soft ramp is the FOREHEAD hairline's feather (over skin:
          // under=SKIN reads soft there). On the CURTAIN columns (outside
          // the face edge) the same ramp left hairA≈0 pixels just above
          // the arch — each painted flat bright SKIN over dark hair: the
          // dashed bright line along the jaw the owner red-boxed. There
          // the curtain is dense: full hair.
          hairA = dAbs > fh ? 1 : Math.min(1, (archY - y) / (0.022 * h));
        } else if (tFace < 0.99) {
          const out = dAbs - fh;
          // ONE-SIDED feather: the skin stays clean to the outline; the blend
          // lives in the hair zone (the photo's jaw gradient sits there)
          hairA = out <= 0 ? 0 : Math.min(1, out / (0.006 * h));
        }
        // (the temple sweep as an alpha wash FAILED visually — translucent
        // curtain colour over pale skin reads as flat gray patches; the
        // temple is covered by the planner's strands walking the sweep band
        // instead — hair over hair, strands with gaps)
        // the EAR WINDOWS (v21b, per side — a photo may show both ears).
        // The cut's INNER boundary is the CHEEK LINE through the band (the
        // outline's interpolation of the band's neighbouring rows — the
        // no-ear face edge), NOT fh: fh carries the ear bump, so gating on
        // it left the whole cheek→ear slab as hair while the pocket floated
        // outside it (the owner's 'part of the face IS the ear'). The cut
        // spans cheek→ear-back, feathered at the slab edges; earK doubles
        // as the half-shadow term.
        const win = side < 0 ? earWinL : earWinR;
        const band = earBands ? (side < 0 ? earBands.left : earBands.right) : null;
        let cheekEdge = -1;
        if (win && band) {
          const t0y = yHairline + Math.max(0.05, band.top - 0.03) * faceH;
          const t1y = yHairline + Math.min(0.9, band.bot + 0.06) * faceH;
          const c0 = g.faceHalfAt(t0y, side);
          const c1 = g.faceHalfAt(t1y, side);
          const uu = Math.max(0, Math.min(1, (y - t0y) / Math.max(1e-6, t1y - t0y)));
          cheekEdge = c0 + (c1 - c0) * uu;
        }
        const slabInner = cheekEdge > 0 ? cheekEdge : fh;
        if (win && y > win.top - 0.012 * faceH && y < win.bot + 0.012 * faceH) {
          // the cut spans cheek → fh: fh carries the ear bump — with the
          // v23 contour raise it IS the photo's measured ear outer edge
          // (row by row), so the skin region comes out EAR-SHAPED. (The
          // v22 poke-cap experiment shrank the ear to a sliver — the
          // sliver conclusion measured against the table that itself
          // under-read the ear; gone.)
          const cut = smoothstep(slabInner - 0.004 * faceH, slabInner + 0.004 * faceH, dAbs)
            * (1 - smoothstep(fh - 0.004 * faceH, fh + 0.004 * faceH, dAbs))
            * smoothstep(win.top, win.top + 0.02 * faceH, y)
            * (1 - smoothstep(win.bot - 0.012 * faceH, win.bot, y));
          earK = cut;
          hairA *= 1 - earK; // the slab falls to the skin path where the ear shading draws
        }
      // the MEASURED curtain density: the photo's curtain thins to sparse
      // wisps toward the bottom — painting it opaque read as four dark
      // slabs against the white background (the grid compare caught it)
      if (hairA > 0) hairA *= g.hairDensAt(tFace);
      if (hairA > 0) {
        // clean hair: lit crown centre → dark sides → darker lengths, a
        // soft vertical-wave sheen, and a faint lit rim at the face edge
        let hc: [number, number, number];
        if (tFace < 0) {
          hc = mix(HAIR, HAIR_LIT, 0.35);
        } else {
          hc = mix(HAIR, HAIR_DK, smoothstep(0.12, 0.85, tFace) * 0.85);
          const faceEdge = g.faceHalfAt(y, dx < 0 ? -1 : 1);
          // the lit rim at the face edge lives in the UPPER curtain only —
          // at the jaw rows the photo's curtain is uniformly dark to the
          // edge (the rim there read as a pale channel between jaw and hair)
          const rim = Math.max(0, 1 - Math.abs(Math.abs(dx) - faceEdge) / (0.06 * faceH))
            * (1 - smoothstep(0.55, 0.75, tFace));
          hc = mix(hc, HAIR_LIT, rim * 0.22);
        }
        // the CROWN LIGHT as a post-mix over BOTH zones: the photo's crown
        // is lit toward the top (box-top centre 126,104,96 — the measured
        // crown stop), fading smoothly through the hairline. Applying it
        // inside the crown branch alone drew a bright column with a HARD
        // bottom edge at the hairline row (the two branches disagreed)
        {
          const vu = smoothstep(0.14, -0.22, tFace);
          const crownK = vu * dome(Math.abs(dx) / Math.max(1e-6, hw * 0.85));
          hc = mix(hc, HAIR_CROWN, Math.min(1, 0.95 * crownK));
        }
        // LATERAL LIGHT (photo-measured on the FALLS: right side lit, left
        // in shadow BELOW the cheek line) — but the upper curtain is lit
        // from the high front-left (the grid compare: upper-left reads
        // 117-129, lower-left 26-48), so the bias fades toward the crown
        {
          const lat = smoothstep(0.0, 0.9, dx / Math.max(1e-6, hw));
          const crownTop = tFace < 0 ? Math.min(1, -tFace / 0.28) * dome(Math.abs(dx) / Math.max(1e-6, hw * 0.8)) : 0;
          const fallK = 1 - 0.65 * smoothstep(-0.25, 0.10, tFace); // fades up high
          hc = mix(hc, HAIR_LIT, lat * 0.30);
          hc = mix(hc, HAIR_DK, (1 - lat) * 0.44 * (1 - 0.75 * crownTop) * fallK);
          hc = mix(hc, HAIR_LIT, lat * 0.10 * (1 - fallK));
        }
        // CLUSTER BANDS (the hair tutorials: masses, not strands) — two
        // low-frequency band fields pick per-cluster tone: shadow bands
        // (dark) and one broad highlight ribbon across the crown/cheek line
        {
          const bandN = smoothstep(0.45, 0.78, Math.sin(x * 0.055 + y * 0.028 + 2.4));
          hc = mix(hc, HAIR_DK, bandN * 0.35);
          const ribbonY = yHairline + faceH * 0.16;
          const ribbon = Math.max(0, 1 - Math.abs((y - ribbonY) - (x - fcx) * 0.22) / (0.10 * faceH))
            * Math.max(0, 1 - Math.abs(Math.abs(dx) - 0.62 * hw) / (0.30 * hw));
          hc = mix(hc, HAIR_SHEEN, ribbon * 0.45);
        }
        // the vertical-wave sheen lives in the UPPER curtain only — its
        // crests read as bright dashed stripes on the dark jaw-row curtain
        // (the photo shows none there)
        const sheen = smoothstep(0.62, 1.0, Math.sin(x * 0.18 + y * 0.012 + 1.7))
          * (1 - smoothstep(0.35, 0.55, tFace));
        hc = mix(hc, HAIR_SHEEN, sheen * 0.18);
        // FLYAWAYS (save them for last, the tutorials say) — a few thin lit
        // strands crossing the silhouette edge; deterministic per row
        {
          const colh = Math.imul(x * 374761393, 1274126177);
          const pick = ((colh ^ (colh >>> 13)) >>> 0) / 4294967295;
          const wave = Math.abs(Math.abs(dx) - hw - 3.0 * Math.sin(y * 0.09 + pick * 6.0));
          if (pick > 0.90 && wave < 2.0 && tFace > 0.1 && tFace < 0.9) {
            hc = mix(hc, HAIR_SHEEN, 0.75);
          }
        }
        // partial hair composites over what the hair hangs over: skin beside
        // the face (jaw feather, ear window) AND skin in the arch fade (the
        // forehead) — over PAPER they drew a white rim / a cap-brim band.
        // Ear-mask pixels composite over the EAR-SHADOWED skin (the photo's
        // ear reads 140-175; the flat lit stop is 200+ — the bright blob the
        // grid/eye caught came from the veil mixing over the lit stop)
        let under = (tFace >= 0 || y >= archY - 0.030 * h) ? SKIN : PAPERC;
        if (earK > 0) {
          const ek = 1 - 0.28 * earK;
          under = [under[0] * ek, under[1] * ek, under[2] * ek];
        }
        data[p] = Math.round(under[0] * (1 - hairA) + hc[0] * hairA);
        data[p + 1] = Math.round(under[1] * (1 - hairA) + hc[1] * hairA);
        data[p + 2] = Math.round(under[2] * (1 - hairA) + hc[2] * hairA);
        continue;
      }

      // ---- skin: height-field Lambert → the warm ramp --------------------
      const z = relief(x, y);
      const zx = relief(x + 1, y) - z;
      const zy = relief(x, y + 1) - z;
      const inv = 1 / Math.sqrt(zx * zx + zy * zy + 1);
      const Nx = -zx * inv;
      const Ny = -zy * inv;
      const Nz = inv;
      const diff = Math.max(0, Nx * Lx + Ny * Ly + Nz * Lz);
      const fill = Math.max(0, Nx * Fx + Ny * Fy + Nz * Fz);
      let I = ambient + (1 - ambient) * diff + 0.16 * fill;
      I *= 1 - 0.28 * earK; // the ear reads LIGHTER than the surrounding hair (photo: ear ~140-175 vs hair ~60-90 — the 0.45 shadow made a dark disc)
      // luma vs the face's 175+ — 0.20 read as face, 0.26 still read light
      // against the grid compare's ear cells)
      I *= 1 - 0.14 * Math.max(0, Ny); // downward-facing occlusion
      I *= 1 - 0.08 * Math.pow(Math.min(1, Math.abs(dx) / hw), 1.7); // form turn
      // soft occlusion masks — they modulate I, so the ramp keeps hues warm
      {
        const un = bump(Math.hypot((x - fcx) / (0.035 * faceH), (y - (yNose + 0.018 * faceH)) / (0.020 * faceH)));
        I *= 1 - 0.45 * un; // under-nose
        const ul = bump(Math.hypot((x - fcx) / (0.060 * faceH), (y - (yMouth + 0.070 * faceH)) / (0.032 * faceH)));
        I *= 1 - 0.42 * ul; // under-lip → chin top（photo 实测强阴影）
      }
      // jaw / under-chin core + the NECK SHADOW: the jaw occludes the strip
      // below and beside the chin mound (photo: neck lum ~105-130 vs the lit
      // chin ~200 — the light grid's 0.60 floor could not reach it, the
      // strip stayed lit-skin bright and the bottom cells held ΔE 50-80).
      // Dark OUTSIDE the chin mound (the same mound relief() raises), lit ON
      // it — the occlusion is physical, the grid then fits the residual.
      {
        const cu2 = (x - fcx) / (0.07 * h);
        const cv2 = (y - (yChin - 0.05 * faceH)) / (0.06 * faceH);
        const offBall = Math.min(1.6, Math.sqrt(cu2 * cu2 + cv2 * cv2));
        const core = 0.20 * smoothstep(0.86, 1.0, tFace);
        const neck = 0.26 * smoothstep(0.84, 0.96, tFace) * smoothstep(1.0, 1.6, offBall);
        I *= 1 - Math.min(0.52, core + neck);
      }
      if (contrast !== 1) I = (I - 0.72) * contrast + 0.72;
      [r, gg, b] = skinRamp(Math.min(1, Math.max(0, I)));

      // hairline root shadow — a 2px darker band where hair meets skin
      const dArch = y - archY;
      if (dArch >= 0 && dArch < 0.012 * h) {
        const k = (1 - dArch / (0.012 * h)) * 0.10;
        r *= 1 - k; gg *= 1 - k; b *= 1 - k * 0.9;
      }
      // ---- the realistic FINISH STACK (the portrait-tutorial craft) ----
      // (1) the TERMINATOR SATURATION LINE — real skin jumps to vivid warm
      // saturation at the light/shadow boundary (AriaVon's L7: vivid orange
      // sprayed at the edge in overlay); the single most 'real' cue
      {
        const ts = Math.exp(-((I - 0.60) * (I - 0.60)) / (0.018));
        const k = 0.22 * ts;
        r += (255 - r) * k * 0.95;
        gg += (150 - gg) * k * 0.75;
        b += (70 - b) * k * 0.9;
      }
      // (2) SUBSURFACE MICRO-SPOTS — green/red blotches airbrushed and
      // blurred under the skin (AriaVon's L2): two low-frequency value
      // noises, green pulls g up, red pulls r up
      {
        const cell = (X: number, Y: number, salt: number): number => {
          const x0 = Math.floor(X / 11), y0 = Math.floor(Y / 11);
          const hsh = Math.imul(x0 * 374761393 + y0 * 668265263 + salt, 1274126177);
          return ((hsh ^ (hsh >>> 13)) >>> 0) / 4294967295;
        };
        const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
        const noise = (X: number, Y: number, salt: number): number => {
          const gx = X / 11, gy = Y / 11;
          const x0 = Math.floor(gx), y0 = Math.floor(gy);
          const fx = gx - x0, fy = gy - y0;
          const tx = fx * fx * (3 - 2 * fx), ty = fy * fy * (3 - 2 * fy);
          return lerp(
            lerp(cell(x0, y0, salt), cell(x0 + 1, y0, salt), tx),
            lerp(cell(x0, y0 + 1, salt), cell(x0 + 1, y0 + 1, salt), tx), ty);
        };
        const greenN = noise(x, y, 91), redN = noise(x, y, 417);
        r += 7 * redN; gg += 4 * greenN; b -= 3 * redN + 2 * greenN;
      }
      // (3) SHADOW SATURATION — AriaVon's L3 paints shadows with the BASE
      // colour in Multiply: darker AND richer (never toward gray). Push the
      // channels away from their luminance as I falls.
      {
        const lum = 0.3 * r + 0.59 * gg + 0.11 * b;
        const sat = 1 + 0.20 * Math.max(0, 0.85 - I);
        r = lum + (r - lum) * sat;
        gg = lum + (gg - lum) * sat;
        b = lum + (b - lum) * sat;
      }
      // subtle cheek warmth (probed: cheeks sit redder than the forehead)
      {
        let warm = 0;
        for (const s of [-1, 1] as const) {
          const su = (x - g.sideX(s, 0.40 * mh)) / (0.15 * faceH);
          const sv = (y - (yHairline + 0.52 * faceH)) / (0.13 * faceH);
          const sd = su * su + sv * sv;
          if (sd < 1) warm += (1 - sd) * 0.5;
        }
        warm = Math.min(1, warm);
        r += 7 * warm; gg += 1 * warm; b -= 2 * warm;
      }

      // ---- the EARS (v21b, per side): the ear is part of the FACE
      // silhouette — the skin flows cheek → ear → hair (the owner's
      // correction: 'part of the face IS the ear'). The slab between the
      // smooth cheek line and the silhouette edge carries the photo's
      // MEASURED tonal anatomy (right ear, y95 cross-section: tragus fold
      // dark → concha bowl BRIGHT → helix fold dark → ear back mid →
      // hair). The lines are what makes an ear read as an ear.
      {
        for (const s2 of [-1, 1] as const) {
          const band = earBands ? (s2 < 0 ? earBands.left : earBands.right) : null;
          if (!band) continue;
          const bandTopY = yHairline + band.top * faceH;
          const bandBotY = yHairline + band.bot * faceH;
          const v = (y - bandTopY) / Math.max(1e-6, bandBotY - bandTopY);
          if (v < -0.05 || v > 1.12) continue;
          // the smooth CHEEK line through the band (sampled outside it —
          // the outline here carries the ear)
          const c0 = g.faceHalfAt(bandTopY - 2, s2);
          const c1 = g.faceHalfAt(bandBotY + 5, s2);
          const cheek = c0 + (c1 - c0) * Math.max(0, Math.min(1, (y - bandTopY + 2) / (bandBotY - bandTopY + 7)));
          const back = g.faceHalfAt(y, s2);
          const w = back - cheek;
          if (w < 3) continue; // no ear protrusion at this row
          const xIn = (x - (fcx + s2 * cheek)) * s2; // 0 at the cheek line, w at the hair
          const uFrac = xIn / w;
          // the top fade: the hair covers the band's first rows
          const topFade = smoothstep(0.02, 0.10, v) * (1 - smoothstep(0.97, 1.05, v));
          // the FACE/EAR SEPARATION line (v21c): the crease where the
          // cheek folds into the ear — sits ON the cheek line, ~1px wide,
          // strongest mid-band (measured: the photo's x164-166 fold, the
          // darkest at y90-100), fading into the lobe. Behind it the ear's
          // front wall carries a softer shadow (the fold's side wall)
          const sepProfile = (0.55 + 0.45 * smoothstep(0.08, 0.30, v)) * (1 - smoothstep(0.86, 1.02, v));
          const sepLine = (1 - smoothstep(0.30, 1.0, Math.abs(xIn) / (0.006 * faceH))) * sepProfile * topFade;
          const sepWall = smoothstep(0.02, 0.05, xIn / faceH) * (1 - smoothstep(0.05, 0.16, uFrac)) * sepProfile * topFade;
          // the TRAGUS fold: dark at ~12% across
          const tragusX = 0.12;
          const tragusLine = 1 - smoothstep(0.25, 0.9, Math.abs(uFrac - tragusX) * w / (0.006 * faceH));
          // the CONCHA BOWL: bright warm 25%..58% across (the bowl catches
          // the light — measured 150-210 luma, brighter than the cheek)
          const bowl = smoothstep(0.18, 0.30, uFrac) * (1 - smoothstep(0.52, 0.64, uFrac));
          // the HELIX fold: the dark line at ~68% across
          const helixX = 0.68;
          const helixLine = 1 - smoothstep(0.25, 0.9, Math.abs(uFrac - helixX) * w / (0.008 * faceH));
          // the ear BACK: mid-dark from the helix to the hair
          const earBack = smoothstep(0.78, 0.90, uFrac);
          const any = Math.max(tragusLine, Math.max(bowl, Math.max(helixLine, earBack)));
          if (any <= 0) continue;
          const k = topFade;
          r -= 26 * tragusLine * k; gg -= 22 * tragusLine * k; b -= 18 * tragusLine * k; // the tragus fold
          r += 14 * bowl * k; gg += 8 * bowl * k; b += 2 * bowl * k;                    // the concha bowl: bright
          r -= 40 * helixLine * k; gg -= 34 * helixLine * k; b -= 28 * helixLine * k;   // the helix fold: dark
          r -= 10 * earBack * k; gg -= 9 * earBack * k; b -= 8 * earBack * k;           // the ear back: mid
          r -= 26 * sepLine; gg -= 22 * sepLine; b -= 18 * sepLine;                     // the face/ear separation crease
          r -= 14 * sepWall; gg -= 11 * sepWall; b -= 8 * sepWall;                     // the fold's side wall          // the EARRING (v19, measured): the bright stud below the lobe —
          // the fit found lum 215+ pixels in the band's lower half
          const band2 = band;
          if (band2.earring) {
            const ecx = fcx + s2 * (cheek + 0.35 * w);
            const su = (x - ecx + s2 * 0.004 * faceH) / (0.012 * faceH);
            const sv = (y - (bandBotY + 0.02 * faceH)) / (0.012 * faceH);
            const sd = su * su + sv * sv;
            if (sd < 1) {
              const k2 = (1 - sd) * (1 - sd);
              r += 130 * k2; gg += 118 * k2; b += 96 * k2;
              const core = 1 - smoothstep(0.35, 0.75, Math.sqrt(sd));
              r += 90 * core * k2; gg += 90 * core * k2; b += 84 * core * k2;
            }
          }
        }
      }

      // (4) PORE TEXTURE — AriaVon's L6: a granular dark-brown pass over the
      // whole form at low opacity, most visible in LIT areas (midtones) —
      // 2px deterministic dots, features painted after will cover theirs
      {
        const hsh = Math.imul(x * 374761393 + y * 668265263, 1274126177);
        const dot = ((hsh ^ (hsh >>> 13)) >>> 0) / 4294967295;
        const litBand = Math.max(0, 1 - Math.abs(I - 0.72) / 0.20);
        if (dot > 0.72 && litBand > 0.15) {
        // zone variation (photo-measured σ: forehead 1.2 / cheeks 3.9 / chin 5.5)
        const zone = 0.35 + 0.95 * smoothstep(yEyes, yNose, y);
        // residual concentration (fit): pores pile up where the reference
        // had texture — bilinear from the 6px residual grid
        let res = 0.5;
        const fitR = spec.fit?.residual;
        if (fitR && spec.fit?.fcols) {
          const fx2 = Math.min((spec.fit.fcols ?? 1) - 1.001, Math.max(0, x / (spec.fit.fcell ?? 6) - 0.5));
          const fy2 = Math.min((spec.fit.frows ?? 1) - 1.001, Math.max(0, y / (spec.fit.fcell ?? 6) - 0.5));
          const x02 = Math.floor(fx2), y02 = Math.floor(fy2);
          const tx2 = fx2 - x02, ty2 = fy2 - y02;
          const w00 = (1 - tx2) * (1 - ty2), w10 = tx2 * (1 - ty2), w01 = (1 - tx2) * ty2, w11 = tx2 * ty2;
          const ii = y02 * (spec.fit.fcols ?? 1) + x02;
          res = (fitR[ii] ?? 0.5) * w00 + (fitR[ii + 1] ?? 0.5) * w10 + (fitR[ii + (spec.fit.fcols ?? 1)] ?? 0.5) * w01 + (fitR[ii + (spec.fit.fcols ?? 1) + 1] ?? 0.5) * w11;
        }
        const k = (dot - 0.72) * 2.2 * litBand * 0.55 * zone * (0.4 + 1.2 * res);
        r -= 16 * k; gg -= 20 * k; b -= 24 * k; // dark brown, not gray
      }
      }

      // ---- the photo's DARK ZONES the flat light was missing (measured:
      // 鼻翼 -30, 眼下 -33, 人中 -24 vs ours) -----------------------------
      {
        // alar crease — the fold where the wing meets the cheek
        const ac = Math.max(0, 1 - Math.hypot(
          (Math.abs(dx) - 0.082 * faceH) / (0.030 * faceH),
          (y - (yNose - 0.008 * faceH)) / (0.030 * faceH)));
        if (ac > 0 && y > yNose - 0.07 * faceH && y < yNose + 0.05 * faceH) {
          r -= 38 * ac; gg -= 33 * ac; b -= 30 * ac;
        }
        // tear trough — the under-eye band (YuNet-measured: photo 眼下 darker)
        for (const s2 of [-1, 1] as const) {
          const tu = (x - g.sideX(s2, eyeDX)) / (0.075 * faceH);
          const tv = (y - (yEyes + 0.055 * faceH)) / (0.030 * faceH);
          const td = Math.max(0, 1 - Math.sqrt(tu * tu + tv * tv));
          if (td > 0) { r -= 30 * td; gg -= 28 * td; b -= 25 * td; }
        }
        // temples — the recessed strip beside the brow (photo 太阳穴 darker)
        for (const s2 of [-1, 1] as const) {
          const tu2 = (x - (fcx + s2 * 0.24 * faceH)) / (0.050 * faceH);
          const tv2 = (y - (yHairline + 0.22 * faceH)) / (0.060 * faceH);
          const td2 = Math.max(0, 1 - Math.sqrt(tu2 * tu2 + tv2 * tv2));
          if (td2 > 0) { r -= 10 * td2; gg -= 8 * td2; b -= 6 * td2; }
        }
        // philtrum — the soft vertical shading between nose and lip
        const ph = Math.max(0, 1 - Math.abs(dx) / (0.022 * faceH))
          * smoothstep(yNose + 0.02 * faceH, yNose + 0.06 * faceH, y)
          * (1 - smoothstep(yMouth - 0.03 * faceH, yMouth - 0.01 * faceH, y));
        if (ph > 0) { r -= 22 * ph; gg -= 20 * ph; b -= 18 * ph; }
      }

      } // end analytic branch

      // ---- brows: long soft arcs, thicker in the inner half. The band
      // follows the MEASURED brow box (v21, the parse mask's own span —
      // the analytic ±0.30·maxHalf band sat up to 9px inward and one row
      // short); analytic geometry serves when no box exists --------------
      let browA = 0;
      for (const s of [-1, 1] as const) {
        const box = s < 0 ? g.browBoxL : g.browBoxR;
        let bx: number, half: number, top: number, bot: number;
        if (box) {
          bx = (box.x0 + box.x1) / 2;
          half = (box.x1 - box.x0) / 2;
          const bh = box.bot - box.top;
          const bu = (x - bx) / half;
          if (Math.abs(bu) >= 1) continue;
          const lens = 1 - bu * bu * 0.7;
          // thicker in the middle-outer (the arch), thinner at both tips —
          // the inner edge hangs lower (the mask's inner rows sit lowest)
          top = box.top + bh * (1 - lens) * 0.45 + (s * bu < 0 ? 0.10 * bh : 0);
          bot = box.bot - bh * (1 - lens) * 0.10;
          if (y > top && y < bot) {
            const vEdge = Math.min(1, Math.min(y - top, bot - y) / Math.max(1, bh * 0.25));
            browA = Math.max(browA, lens * 0.92 * Math.min(1, 0.25 + vEdge) * (1 - smoothstep(0.72, 1.0, Math.abs(bu))));
          }
          continue;
        }
        bx = g.sideX(s, eyeDX);
        const bu = (x - bx) / (0.30 * mh); // -1 inner … +1 outer on side s
        if (Math.abs(bu) < 1) {
          const lens = 1 - bu * bu * 0.7;
          top = yBrow - 0.012 * faceH - 0.022 * faceH * lens + (s * bu < 0 ? 0.006 * faceH : 0);
          bot = yBrow + 0.006 * faceH;
          if (y > top && y < bot) {
            const vEdge = Math.min(1, Math.min(y - top, bot - y) / (0.006 * faceH));
            browA = Math.max(browA, lens * 0.92 * Math.min(1, 0.25 + vEdge) * (1 - smoothstep(0.72, 1.0, Math.abs(bu))));
          }
        }
      }
      if (browA > 0) {
        r += (BROW[0] - r) * browA; gg += (BROW[1] - gg) * browA; b += (BROW[2] - b) * browA;
      }

      // ---- the eyes: crisp sclera → iris → pupil → catchlight, then ------
      // the lash band over everything — the features must READ
      {
        const EH = 0.050 * faceH; // upper-lid peak (opening ≈ 0.08·faceH total)
        const rI = EH;
        for (const s of [-1, 1] as const) {
          const ecx = g.sideX(s, eyeDX);
          const dxp = x - ecx;
          if (Math.abs(dxp) > eyeHW * 1.18) continue;
          const u = Math.max(-1, Math.min(1, dxp / eyeHW));
          const shear = -s * 0.05 * dxp; // the outer corner rides up
          const eyeY = s < 0 ? eyeYL : eyeYR; // per-eye asymmetry
          const arc = Math.pow(Math.sqrt(Math.max(0, 1 - u * u)), s * u > 0 ? 1.25 : 0.8);
          const yU = eyeY - EH * arc + shear;
          const yL = eyeY + EH * 0.58 * arc + shear;
          if (y > yU - 0.5 && y < yL) {
            const cornerShade = 1 - 0.16 * Math.pow(Math.abs(u), 1.6);
            let cr = SCLERA[0] * cornerShade, cg = SCLERA[1] * cornerShade, cb = SCLERA[2] * cornerShade;
            const lidD = y - yU;
            if (lidD < EH * 0.22) {
              const k = 1 - lidD / (EH * 0.22);
              cr *= 1 - 0.14 * k; cg *= 1 - 0.14 * k; cb *= 1 - 0.12 * k;
            }
            const icy = eyeY - EH * 0.10 + shear * 0.3;
            const idr = Math.hypot(dxp, y - icy);
            if (idr < rI) {
              const ring = smoothstep(0.68 * rI, rI, idr);
              const ic = mix(IRIS, IRIS_RIM, ring);
              // radial FIBRES from the pupil (Domestika: fine radial strokes
              // radiating outward) + radial HIGHLIGHT streaks between them
              const ang = Math.atan2(y - icy, dxp);
              const spokes = 9;
              const spoke = ((ang / (2 * Math.PI)) * spokes + 0.5) % 1;
              const fibreDark = 0.80 + 0.22 * Math.abs(Math.sin(spoke * Math.PI));
              const streak = Math.max(0, 1 - Math.abs(spoke - 0.62) / 0.10) * (idr > rI * 0.45 ? 1 : 0);
              const fibre = fibreDark * (1 - 0.22 * streak);
              cr = ic[0] * fibre; cg = ic[1] * fibre; cb = ic[2] * fibre;
              // the upper lid CASTS ITS SHADOW on the iris top third
              if (y < icy - rI * 0.05) {
                const k = smoothstep(icy + rI * 0.1, icy - rI * 0.28, y) * 0.45;
                cr *= 1 - k; cg *= 1 - k; cb *= 1 - k;
              }
              if (idr < rI * 0.36) { cr = 24; cg = 20; cb = 18; } // pupil
              // catchlight — the life cue, same side both eyes (one light)
              const ccd = Math.hypot(x - (ecx + lightS * rI * 0.16), y - (icy - rI * 0.40));
              if (ccd < rI * 0.22) {
                const k = 1 - ccd / (rI * 0.22);
                cr += (250 - cr) * k; cg += (248 - cg) * k; cb += (245 - cb) * k;
              }
            }
            const ea = Math.min(1, Math.min(y - (yU - 0.5), yL - y) / 1.0 + 0.2);
            r += (cr - r) * ea; gg += (cg - gg) * ea; b += (cb - b) * ea;
          }
          // lash band: photo-measured near-BLACK (min luma 29) — full alpha,
          // darker ink, slightly thicker
          const lashHW = 1.1 + 1.4 * Math.max(0, s * u);
          const dU = yU - y;
          if (dU > -0.7 && dU < lashHW) {
            const la = Math.max(0, 1 - Math.abs(dU - lashHW * 0.3) / (lashHW * 0.9));
            r += (22 - r) * la; gg += (17 - gg) * la; b += (16 - b) * la;
          }
          // lower lash hint, then the WATERLINE — the wet lower rim catches
          // light: a bright line just inside the lower lid (Domestika step 7)
          const dL = y - yL;
          if (dL > 0 && dL < 0.9) {
            const la = 0.25 * (1 - dL / 0.9);
            r += (LASH[0] - r) * la; gg += (LASH[1] - gg) * la; b += (LASH[2] - b) * la;
          } else if (dL >= 0.9 && dL < 1.8) {
            const k = (1 - (dL - 0.9) / 0.9) * 0.55;
            r += (235 - r) * k; gg += (228 - gg) * k; b += (222 - b) * k;
          } else if (dL >= 1.8 && dL < EH * 0.8) {
            const k = (1 - (dL - 1.8) / (EH * 0.8 - 0.9)) * 0.25;
            r += 6 * k; gg += 5 * k; b += 3 * k;
          }
          // the TEAR DUCT — a warm pink highlight at the inner corner
          if (Math.abs(u) > 0.78 && s * u < 0) {
            const ductD = Math.hypot(dxp - s * eyeHW * 0.86, y - eyeY);
            if (ductD < EH * 0.30) {
              const k = (1 - ductD / (EH * 0.30)) * 0.5;
              r += (236 - r) * k; gg += (150 - gg) * k; b += (150 - b) * k;
            }
          }
          // LASH CLUSTERS (Domestika: 3-4 converging, fanning outward) — the
          // outer third of the upper lid grows 2-3 dark tufts that extend
          // the lash line upward
          if (s * u > 0.15 && s * u < 0.95 && dU > -EH * 0.55 && dU <= lashHW) {
            const tuftPhase = Math.abs(Math.sin((u * 11.0) + s));
            if (tuftPhase > 0.62) {
              const la = 0.85 * tuftPhase * Math.max(0, 1 - Math.abs(dU - 0.4) / (EH * 0.5));
              r += (LASH[0] - r) * la; gg += (LASH[1] - gg) * la; b += (LASH[2] - b) * la;
            }
          }
          // double-lid crease — a soft dark line above the lash
          if (Math.abs(u) < 0.9) {
            const dCr = Math.abs(y - (yU - EH * 0.55));
            if (dCr < 1.0) {
              const ka = 0.14 * (1 - dCr);
              r *= 1 - ka * 0.7; gg *= 1 - ka * 0.7; b *= 1 - ka * 0.6;
            }
          }
        }
      }

      // nostrils (measured: ±0.056·faceH apart, each ≈0.02·faceH wide)
      for (const s of [-1, 1] as const) {
        const nu = (x - g.sideX(s, 0.056 * faceH)) / (0.020 * faceH);
        const nv = (y - (yNose + 0.012 * faceH)) / (0.015 * faceH);
        const nd = nu * nu + nv * nv;
        if (nd < 1) {
          const na = (1 - nd) * 0.55;
          r += (NOSTRIL[0] - r) * na; gg += (NOSTRIL[1] - gg) * na; b += (NOSTRIL[2] - b) * na;
        }
      }

      // ---- the mouth: cupid's-bow lips in the probed colours + seam ------
      // a thin upper lip read as NO lip at 3x — and the shading mound's lit
      // slope above it read as a mystery band; the lip now fills its mound
      const lipU = Math.abs(x - fcx) / (mouthHW * 0.98);
      if (lipU < 1) {
        const lens = Math.sqrt(1 - lipU * lipU);
        // the bow: two peaks around lipU≈0.42, a real dip at the centre
        const peak = Math.sin(Math.min(Math.PI, (lipU / 0.85) * Math.PI));
        const hUp = 0.048 * faceH * (0.60 + 0.40 * peak);
        const hLo = 0.056 * faceH * (1 - 0.28 * lipU * lipU);
        const upEdge = (yMouth - y) / (hUp * Math.max(0.30, lens));
        const loEdge = (y - yMouth) / (hLo * Math.max(0.30, lens));
        let lipA = 0, isUp = false;
        if (y <= yMouth && upEdge >= 0 && upEdge < 1) { lipA = 1 - upEdge * upEdge * 0.30; isUp = true; }
        else if (y > yMouth && loEdge >= 0 && loEdge < 1) lipA = 1 - loEdge * loEdge * 0.10;
        lipA *= Math.min(1, lens * 2.4) * smoothstep(1.0, 0.90, lipU); // fade the corners
        if (lipA > 0) {
          const base = isUp ? LIP_UP : LIP_LO;
          const corner = 1 - 0.30 * lipU * lipU;
          let lr = base[0] * corner, lg = base[1] * corner, lb = base[2] * corner;
          if (!isUp) {
            // lower-lip centre highlight
            if (loEdge > 0.30 && loEdge < 0.72) {
              const k = (1 - Math.abs(loEdge - 0.5) / 0.22) * lens * 0.45;
              lr += 26 * k; lg += 18 * k; lb += 16 * k;
            }
          }
          // the seam dips at the centre (faceH-relative — the old absolute
          // px constants shrank to nothing at 3x)
          const seamD = Math.abs(y - (yMouth + (1 - lipU) * 0.012 * faceH));
          if (seamD < 0.010 * faceH) {
            const k = (1 - seamD / (0.010 * faceH)) * 0.38;
            lr += (LIP_SEAM[0] - lr) * k; lg += (LIP_SEAM[1] - lg) * k; lb += (LIP_SEAM[2] - lb) * k;
          }
          r += (lr - r) * lipA; gg += (lg - gg) * lipA; b += (lb - b) * lipA;
        }
      }

      if (spec.fit) {
        // the fitted light-placement grid: bilinear multipliers on our own
        // generated colour — parameters from the reference, pixels ours
        const g = spec.fit.grid;
        const fx = Math.min(g.cols - 1.001, Math.max(0, x / g.cell - 0.5));
        const fy = Math.min(g.rows - 1.001, Math.max(0, y / g.cell - 0.5));
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const tx = fx - x0, ty = fy - y0;
        const i00 = (y0 * g.cols + x0) * 3, i10 = i00 + 3, i01 = i00 + g.cols * 3, i11 = i01 + 3;
        for (let k = 0; k < 3; k++) {
          const m = (g.mult[i00 + k] * (1 - tx) + g.mult[i10 + k] * tx) * (1 - ty)
            + (g.mult[i01 + k] * (1 - tx) + g.mult[i11 + k] * tx) * ty;
          if (k === 0) r *= m; else if (k === 1) gg *= m; else b *= m;
        }
      }
      data[p] = Math.round(Math.min(255, Math.max(0, r)));
      data[p + 1] = Math.round(Math.min(255, Math.max(0, gg)));
      data[p + 2] = Math.round(Math.min(255, Math.max(0, b)));
      data[p + 3] = 255;
    }
  }
}
