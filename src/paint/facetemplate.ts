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
  outlineAnchors?: Array<[number, number]>;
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

type Pt = [number, number];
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
const OUTLINE: [number, number][] = [
  [0.00, 0.40], [0.03, 0.42], [0.06, 0.44], [0.10, 0.58], [0.14, 0.65],
  [0.18, 0.73], [0.23, 0.81], [0.28, 0.89], [0.33, 0.96], [0.37, 1.00],
  [0.46, 0.97], [0.57, 0.94], [0.61, 0.855], [0.66, 0.80], [0.72, 0.72],
  [0.78, 0.60], [0.84, 0.46], [0.90, 0.32], [0.95, 0.20], [1.00, 0.05],
];

/** smooth polynomial ease 0→1 — portable (no transcendentals) */
function smoothstep(a: number, b: number, x: number): number {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

/** cubic bezier through anchor points — the PEN TOOL's smooth curve
 *  (点线面: the anchors are the 点, the evaluated curve is the 线; handles
 *  = 1/6 of the neighbor spacing, C1 — no polygonal faceting) */
function bezThrough(pts: Pt[]): Array<[Pt, Pt, Pt, Pt]> {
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
function bezEval(segs: Array<[Pt, Pt, Pt, Pt]>, steps = 20): Pt[] {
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
function splineHalf(t: number, anchors: Array<[number, number]>): number {
  const n = anchors.length;
  if (t <= 0) return anchors[0][1];
  if (t >= 1) return 0;
  let i = 0;
  while (i < n - 2 && anchors[i + 1][0] < t) i++;
  const p0 = anchors[Math.max(0, i - 1)];
  const p1 = anchors[i];
  const p2 = anchors[i + 1];
  const p3 = anchors[Math.min(n - 1, i + 2)];
  const s = (t - p1[0]) / (p2[0] - p1[0]);
  const m1 = ((p2[1] - p0[1]) / (p2[0] - p0[0])) * (p2[0] - p1[0]);
  const m2 = ((p3[1] - p1[1]) / (p3[0] - p1[0])) * (p2[0] - p1[0]);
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
  yNose: number;
  yMouth: number;
  yChin: number;
  eyeDX: number;
  eyeHW: number;
  noseHW: number;
  mouthHW: number;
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
  /** feature x on side s: foreshortening compresses the far side hard
   *  (−45%·|turn|), the near side barely (−8%·|turn|) */
  sideX(s: 1 | -1, base: number): number;
}

export interface FaceMeasure {
  maxHalfRatio?: number;
  rows?: { brow?: number; eyes?: number; noseBase?: number; mouth?: number };
  outline?: Array<[number, number]>;
}

export function buildGeom(w: number, h: number, turn: number, faceHRatio = 0.785, measure: FaceMeasure = {}): Geom {
  const t = turn;
  const at = Math.abs(t);
  const cx = w / 2;
  const fcx = cx + t * w * 0.05;
  // all constants measured on the model photo with the calibrated
  // classifier + u2net matte (see OUTLINE): faceH = 123px of the 158px
  // head (crown 0.22h — the chin bottom reaches y≈178, verified on the
  // taller overlay); maxW = 0.774·faceH at the eye row
  const faceH = faceHRatio * h;
  const yHairline = h - faceH;
  const maxHalf = 0.43 * faceH; // cheeks expanded outward per owner (瓜子脸)
  const yBrow = yHairline + (measure.rows?.brow ?? 0.287) * faceH; // brow strokes y≈91.5
  const yEyes = yHairline + (measure.rows?.eyes ?? 0.439) * faceH; // eye centers — YuNet (109.1)
  const yNose = yHairline + (measure.rows?.noseBase ?? 0.73) * faceH; // nose base y≈144.5
  const yMouth = yHairline + (measure.rows?.mouth ?? 0.805) * faceH; // lip parting y≈154 — YuNet corners
  const yChin = h;
  // feature sizes are PHYSICAL measurements — pinned to faceH, NOT scaled
  // with the cheek expansion (widening the cheeks must not grow the eyes)
  const eyeDX = 0.166 * faceH; // pupils ±20.4px — YuNet-measured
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
  const hairHalfMax = Math.min(0.63 * faceH, 0.47 * w); // matte: crest half ≈ 0.63·faceH
  const halfAt = (y: number, s: 1 | -1): number => {
    const scale = scaleFor(s);
    if (y >= yChin) return 0;
    if (y < yHairline) {
      // crown dome: SLIM — the matte shows the crown at only ~60% of the
      // crest half-width mid-crown (0.785/0.70/0.60/0.45/0 at
      // u = 0/.25/.5/.75/1); the hair keeps widening below the hairline
      const u = (yHairline - y) / yHairline;
      const v = 0.785 * Math.sqrt(Math.max(0, 1 - (u / 1.02) * (u / 1.02)));
      return hairHalfMax * v * scale;
    }
    // below the hairline the hair mass IS the silhouette — the matte fits
    // 0.80 of the crest at the hairline rising to 1.0 by the cheek rows
    const tt = (y - yHairline) / faceH;
    return hairHalfMax * (0.80 + 0.20 * smoothstep(0, 0.55, tt) - 0.01 * smoothstep(0.8, 1, tt)) * scale;
  };
  const faceHalfAt = (y: number, s: 1 | -1): number => {
    if (y >= yChin) return 0;
    if (y < yHairline) return 0;
    return maxHalf * splineHalf((y - yHairline) / faceH, outlineA) * scaleFor(s);
  };
  // the hairline ARCH = the OUTLINE curve itself, inverted: the hair sweep
  // hugs the face edge, so the skin starts (per column x) at the y where
  // the outline reaches |x−fcx| — one curve, two roles
  const hairlineYAt = (x: number): number => {
    const dx = Math.abs(x - fcx) / maxHalf;
    if (dx <= outlineA[0][1]) return yHairline; // inside the arch opening: skin from the hairline row
    if (dx >= 1) return yChin; // beyond the face's widest zone: all hair
    let i = 0;
    while (i < outlineA.length - 1 && outlineA[i + 1][1] < dx) i++;
    const p1 = outlineA[i];
    const p2 = outlineA[i + 1];
    const f = (dx - p1[1]) / Math.max(1e-6, p2[1] - p1[1]);
    return yHairline + (p1[0] + f * (p2[0] - p1[0])) * faceH;
  };
  return { cx, fcx, maxHalf, yHairline, faceH, yBrow, yEyes, yNose, yMouth, yChin, eyeDX, eyeHW, noseHW, mouthHW, at, farS, halfAt, faceHalfAt, hairlineYAt, sideX };
}

/** A stroke = one quad PER SEGMENT, each painted as its own facet. Chaining
 *  all segment quads into a single even-odd polygon would fill the path's
 *  interior (a closed ring paints as a disc) — learned live. */
function paintStroke(data: Uint8ClampedArray, w: number, h: number, pts: Pt[], width: number, color: [number, number, number], alpha: number): void {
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
  const g = buildGeom(w, h, spec.turn ?? 0, spec.faceH);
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
  maxHalfRatio?: unknown; rowRatios?: unknown; outlineAnchors?: unknown;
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
  if (typeof faceH !== 'number' || !Number.isFinite(faceH) || faceH < 0.5 || faceH > 0.95) throw new Error('faceTemplate: faceH must be a number in 0.5..0.95');
  const ambient = raw.ambient ?? 0.34;
  if (typeof ambient !== 'number' || !Number.isFinite(ambient) || ambient < 0 || ambient > 1) throw new Error('faceTemplate: ambient must be 0..1');
  const contrast = raw.contrast ?? 1;
  if (typeof contrast !== 'number' || !Number.isFinite(contrast) || contrast <= 0) throw new Error('faceTemplate: contrast must be > 0');
  const elev = raw.elev ?? 38;
  if (typeof elev !== 'number' || !Number.isFinite(elev) || elev < 5 || elev > 85) throw new Error('faceTemplate: elev must be 5..85 degrees');
  return { w, h: h as number, turn, lightDeg, mode, faceH, maxHalfRatio, rowRatios, outlineAnchors, ambient, contrast, elev };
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
}

/** smooth polynomial bump: 1 at u=0, 0 at u=1, C1 — portable (no exp) */
function bump(u: number): number {
  const c = u >= 1 ? 0 : 1 - u * u;
  return c * c;
}

/** Renders the shaded value head. Grayscale structure + region color. */
export function renderHead(data: Uint8ClampedArray, w: number, h: number, spec: HeadRenderSpec): void {
  const lightDeg = spec.lightDeg ?? 0;
  const ambient = spec.ambient ?? 0.34;
  const contrast = spec.contrast ?? 1;
  const elev = ((spec.elev ?? 38) * Math.PI) / 180;
  // lightDeg is the compass direction the light comes FROM: 0 = viewer's
  // left, 90 = front, 180 = right, 270 = behind (mostly ambient then)
  const az = (lightDeg * Math.PI) / 180;
  const Lx = -Math.cos(az) * Math.cos(elev);
  const Ly = -Math.sin(elev);
  const Lz = Math.sin(az) * Math.cos(elev);
  // a weak fill from the opposite side keeps the shadow side alive
  const azF = az + Math.PI;
  const Fx = -Math.cos(azF) * Math.cos(elev * 0.7);
  const Fy = -Math.sin(elev * 0.7);
  const Fz = Math.sin(azF) * Math.cos(elev * 0.7);

  const g = buildGeom(w, h, spec.turn ?? 0, spec.faceH);
  const { cx, fcx, maxHalf: mh, faceH, yHairline, yBrow, yEyes, yNose, yMouth, yChin, eyeDX, eyeHW, noseHW, mouthHW, at, farS } = g;
  const t = spec.turn ?? 0;
  const earX = mh * outlineHalf(0.63) + 0.02 * faceH; // ear center just outside the face edge

  // SOFT-RIM domes: height = A * (1 - d²)² — zero height AND zero slope at
  // the rim, so overlapping domes blend without crease lines.
  const dome = (d: number): number => {
    const c = d >= 1 ? 0 : 1 - d * d;
    return c * c;
  };
  const cranD = (x: number, y: number): number => {
    const hairMax = Math.min(0.63 * faceH, 0.47 * w);
    const dnx = (x - fcx) / (hairMax * (x >= fcx ? 0.88 : 1.0));
    const dny = (y - yHairline) / yHairline;
    return Math.sqrt(dnx * dnx + dny * dny);
  };
  const faceD = (x: number, y: number): number => {
    // WIDE and FLAT: the lower face must stay near-vertical (a rounder
    // dome tilts it down, Ny occlusion swallows the key light and the
    // side-light contrast between the nose flanks dies)
    const fdx = (x - fcx) / (1.0 * mh);
    const fdy = (y - (yHairline + 0.35 * faceH)) / (0.85 * faceH);
    return Math.sqrt(fdx * fdx + fdy * fdy);
  };

  // feature relief (heights in px) — polynomial bumps on the blended base
  const relief = (x: number, y: number): number => {
    let z = 0.20 * w * dome(cranD(x, y)) + 0.24 * w * dome(faceD(x, y));
    // nose wedge: ridge from the eye band down past the base, sharp sides
    if (y > yEyes - 0.03 * faceH && y < yNose + 0.05 * faceH) {
      const k = y <= yNose
        ? (y - yEyes + 0.03 * faceH) / (yNose - yEyes + 0.03 * faceH)
        : 1 - (y - yNose) / (0.05 * faceH);
      const halfN = noseHW * (0.45 + 0.5 * k);
      const u = Math.abs(x - fcx) / halfN;
      const v = y < yNose ? 0 : (y - yNose) / (0.05 * faceH);
      z += 0.055 * w * bump(Math.max(u, v));
    }
    // eye socket dips — wide and shallow, centered between brow and eye
    // (deeper versions read as closed eyes — the dip swallowed the eyeball)
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, eyeDX)) / (0.10 * h);
      const sv = (y - (yBrow + 0.055 * faceH)) / (0.05 * faceH);
      z -= 0.028 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // brow ridges — a soft shelf above each socket
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, eyeDX)) / (0.095 * h);
      const sv = (y - (yBrow - 0.008 * faceH)) / (0.03 * faceH);
      z += 0.016 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // cheek mounds
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, 0.42 * mh)) / (0.16 * h);
      const sv = (y - (yHairline + 0.52 * faceH)) / (0.14 * faceH);
      z += 0.042 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // chin mound
    const cu = (x - fcx) / (0.07 * h);
    const cvv = (y - (yChin - 0.05 * faceH)) / (0.06 * faceH);
    z += 0.045 * w * bump(Math.sqrt(cu * cu + cvv * cvv));
    // eyeball spheres — subtle protrusion from the sockets (catches light)
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, eyeDX)) / (0.036 * h);
      const sv = (y - (yEyes + 0.004 * faceH)) / (0.036 * h);
      z += 0.018 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // the nose tip ball + the alar wings — the nose reads 3D once the tip
    // carries its own sphere and the wings flank it
    const tipY2 = yNose - 0.02 * faceH;
    const tu2 = (x - fcx) / (0.045 * faceH), tv2 = (y - tipY2) / (0.05 * faceH);
    z += 0.022 * w * bump(Math.sqrt(tu2 * tu2 + tv2 * tv2));
    for (const s of [-1, 1] as const) {
      const au = (x - (fcx + s * noseHW * 0.85)) / (0.030 * faceH);
      const av = (y - (yNose + 0.005 * faceH)) / (0.035 * faceH);
      z += 0.010 * w * bump(Math.sqrt(au * au + av * av));
    }
    // ear domes — visible (the hair is tucked behind them)
    for (const s of [-1, 1] as const) {
      const su = (x - g.sideX(s, earX)) / (0.10 * faceH);
      const sv = (y - (yHairline + 0.63 * faceH)) / (0.095 * faceH);
      z += 0.014 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // upper + lower lip mounds — a lens profile tapers them to points at
    // the corners (full-width bands read as a red bar)
    const lu = Math.abs(x - fcx) / (mouthHW * 0.95);
    if (lu < 1) {
      const lens = Math.sqrt(1 - lu * lu);
      const lipY1 = yMouth - 0.03 * faceH;
      const lipY2 = yMouth + 0.034 * faceH;
      const u1 = (y - lipY1) / (0.032 * faceH);
      const u2 = (y - lipY2) / (0.038 * faceH);
      if (u1 > -1 && u1 < 1) z += 0.024 * w * lens * bump(Math.abs(u1));
      if (u2 > -1 && u2 < 1) z += 0.034 * w * lens * bump(Math.abs(u2));
    }
    return z;
  };

  for (let y = 0; y < h; y++) {
    const hl = g.halfAt(y, -1);
    const hr = g.halfAt(y, 1);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      data[p] = PAPER[0];
      data[p + 1] = PAPER[1];
      data[p + 2] = PAPER[2];
      data[p + 3] = 255;
      const dx = x - fcx;
      const hw = dx < 0 ? hl : hr;
      if (Math.abs(dx) > hw || x <= 0 || x >= w - 1 || y <= 0 || y >= h - 1) continue;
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
      // downward-facing surfaces pick up occlusion (under-brow/nose/chin)
      I *= 1 - 0.32 * Math.max(0, Ny);
      // the FORM TURN: the face planes darken toward its own silhouette —
      // the large-scale roundness a flat Lambert field can't express
      // (without this the head reads as a flat cutout)
      const edgeK = Math.pow(Math.min(1, Math.abs(dx) / Math.max(1e-6, hw)), 1.7);
      I *= 1 - 0.15 * edgeK;
      let g2 = Math.round(Math.min(1, Math.max(0, I)) * 255);
      g2 = Math.round((g2 - 128) * contrast + 128);
      g2 = Math.min(255, Math.max(0, g2));

      // ---- region classification + skin/hair/brow/eye/lip coloring ----
      const tFace = (y - yHairline) / faceH;
      // hair: everything above the hairline ARCH (crown + temple sweep),
      // plus the sliver between the face outline and the head silhouette
      // below it (hair tucked BEHIND the ears) — EXCEPT the ear patch
      const archY = g.hairlineYAt(x);
      let hairA = 0;
      if (y < archY) hairA = Math.min(1, (archY - y) / (0.024 * h));
      else if (tFace < 0.99) {
        const out = Math.abs(dx) - g.faceHalfAt(y, dx < 0 ? -1 : 1);
        if (out > -0.004 * h) hairA = Math.min(1, (out + 0.004 * h) / (0.008 * h));
      }
      // the ears: skin ellipses poking out at t≈0.63 — carve them back out
      // of the hair mask (they carry their own shadow)
      let earA = 0;
      for (const s of [-1, 1] as const) {
        const eu = (x - g.sideX(s, earX)) / (0.115 * faceH);
        const ev = (y - (yHairline + 0.63 * faceH)) / (0.105 * faceH);
        const ed2 = eu * eu + ev * ev;
        if (ed2 < 1) earA = Math.max(earA, (1 - ed2) * 1.1);
      }
      hairA *= 1 - Math.min(1, earA);
      // brows: long, gently arched, thicker in the inner half
      let browA = 0;
      for (const s of [-1, 1] as const) {
        const bx = g.sideX(s, eyeDX);
        const bu = (x - bx) / (0.32 * mh); // -1 inner … +1 outer on side s
        if (Math.abs(bu) < 1) {
          const lens = 1 - bu * bu * 0.7;
          const top = yBrow - 0.010 * faceH - 0.026 * faceH * lens + (s * bu < 0 ? 0.008 * faceH : 0);
          const bot = yBrow + 0.008 * faceH;
          if (y > top && y < bot) {
            const vEdge = Math.min(1, Math.min(y - top, bot - y) / (0.007 * faceH));
            browA = Math.max(browA, lens * 0.9 * Math.min(1, 0.25 + vEdge));
          }
        }
      }
      // nostrils: two dark dots under the nose wedge — the anchor points
      // both the eye and the CNN's nose landmark read
      let nostrilA = 0;
      for (const s of [-1, 1] as const) {
        const nu = (x - g.sideX(s, 0.016 * h)) / (0.010 * h);
        const nv = (y - (yNose + 0.016 * faceH)) / (0.009 * faceH);
        const nd = nu * nu + nv * nv;
        if (nd < 1) nostrilA = Math.max(nostrilA, (1 - nd) * 0.72);
      }
      // nasolabial hints: soft creases from the ala toward the mouth corners
      let nasoA = 0;
      for (const s of [-1, 1] as const) {
        const ax = g.sideX(s, noseHW * 1.1);
        const mx = g.sideX(s, mouthHW * 0.95);
        const u = (x - ax) / (mx - ax); // 0 at the ala, 1 at the corner
        if (u > 0.15 && u < 1) {
          const cy = yNose + 0.045 * faceH + u * (yMouth - yNose - 0.03 * faceH);
          const du = Math.abs(y - cy) / (0.014 * faceH);
          if (du < 1) nasoA = Math.max(nasoA, (1 - du) * 0.35 * Math.min(1, (u - 0.15) * 3));
        }
      }
      // lips: a soft-edged pair with a CUPID'S BOW — the upper lip's top
      // edge dips at the center (the philtrum meets the bow's two peaks)
      // and rises to full by |u|≈0.45; the lower lip is fuller with a
      // center highlight; the parting line dips gently at the center
      const lipU = Math.abs(x - fcx) / (mouthHW * 0.95);
      const lipLens = lipU < 1 ? Math.sqrt(1 - lipU * lipU) : 0;
      // the bow profile: 0 at the center (the dip), 1 at the two peaks |u|≈0.42
      const bow = Math.min(1, lipU * 2.4);
      const hUp = 0.026 * faceH * (0.45 + 0.55 * bow);
      const hLo = 0.042 * faceH * (1 - 0.30 * lipU * lipU);
      let lipA = 0;
      if (lipLens > 0) {
        const upEdge = (yMouth - y) / (hUp * lipLens);
        const loEdge = (y - yMouth) / (hLo * lipLens);
        if (y <= yMouth && upEdge >= 0 && upEdge < 1) lipA = 1 - upEdge * upEdge * 0.35;
        else if (y > yMouth && loEdge >= 0 && loEdge < 1) lipA = 1 - loEdge * loEdge * 0.25;
        lipA *= Math.min(1, lipLens * 2.2);
      }
      const partDip = Math.round(1.2 * (1 - Math.abs(x - fcx) / (mouthHW * 0.5))); // the parting dips at the center
      const isMouthLine = lipU < 0.95 && Math.abs(y - yMouth - partDip) < 0.003 * faceH;
      // the lower-lip highlight: a soft bright band on the lower lip's center
      let lipHi = 0;
      if (lipA > 0 && y > yMouth) {
        const hy = (y - yMouth) / (hLo * lipLens);
        if (hy > 0.35 && hy < 0.75) lipHi = (1 - Math.abs(hy - 0.55) / 0.2) * lipLens;
      }

      // skin tone: the VALUE tracks the Lambert field 1:1 (full light
      // response); the CHROMA uses the measured gaps from the photo
      // (r−g ≈ 38 lit → 28 shadow; g−b ≈ 17 lit → 22 shadow — the
      // probed swatch chroma, not a formula)
      const wS = Math.min(1, Math.max(0, (150 - g2) / 60));
      let r = Math.min(255, g2);
      let gg = Math.max(100, r - (38 - 10 * wS));
      let b = Math.max(90, gg - (17 + 5 * wS));

      // ---- AOV chain (each pass builds on the previous) ----------------
      // AOV: the FORM TURN — the face planes darken toward the silhouette
      // (the large-scale roundness a flat Lambert field can't express)
      {
        const edgeK = Math.pow(Math.min(1, Math.abs(dx) / Math.max(1e-6, hw)), 1.7);
        const ed = 15 * edgeK;
        r -= ed; gg -= ed * 0.95; b -= ed * 0.9;
      }
      // AOV: warm shadow — the shadow zones shift warm (not Lambert black)
      if (g2 < 140) {
        const sw = (140 - g2) / 140;
        r += 8 * sw; b -= 4 * sw;
      }
      // AOV: SUBSURFACE — thin skin (nose tip, under-eye, ears) picks up
      // red from transmitted light
      {
        const sss = Math.max(0, 1 - Math.hypot((x - fcx) / (0.06 * faceH), (y - (yNose - 0.04 * faceH)) / (0.05 * faceH)));
        if (sss > 0) { r += 8 * sss; gg += 1 * sss; b -= 2 * sss; }
      }
      // AOV: skin redness — the blood zones (cheeks, nose tip, chin)
      {
        let redness = 0;
        const ckL = Math.max(0, 1 - Math.hypot((x - (fcx - 0.16 * faceH)) / (0.07 * faceH), (y - (yHairline + 0.50 * faceH)) / (0.06 * faceH)));
        const ckR = Math.max(0, 1 - Math.hypot((x - (fcx + 0.16 * faceH)) / (0.07 * faceH), (y - (yHairline + 0.50 * faceH)) / (0.06 * faceH)));
        const chinZ = Math.max(0, 1 - Math.hypot((x - fcx) / (0.05 * faceH), (y - (yChin - 0.08 * faceH)) / (0.05 * faceH)));
        redness = Math.min(1, (ckL + ckR) * 0.3 + chinZ * 0.25);
        if (redness > 0) { r += 18 * redness; gg += 2 * redness; b -= 4 * redness; }
      }
      // AOV: yellow variation — the forehead/temples/jaw cast
      {
        const fy = Math.max(0, 1 - Math.hypot((x - fcx) / (0.14 * faceH), (y - (yHairline + 0.22 * faceH)) / (0.10 * faceH)));
        const jt = Math.max(0, 1 - Math.hypot((x - (fcx - 0.35 * faceH)) / (0.06 * faceH), (y - (yHairline + 0.45 * faceH)) / (0.08 * faceH)));
        const jt2 = Math.max(0, 1 - Math.hypot((x - (fcx + 0.35 * faceH)) / (0.06 * faceH), (y - (yHairline + 0.45 * faceH)) / (0.08 * faceH)));
        const yv = Math.min(1, fy * 0.4 + jt * 0.3 + jt2 * 0.3);
        if (yv > 0) { r += 5 * yv; gg += 3 * yv; }
      }
      // ---- end AOV chain ------------------------------------------------

      // ---- the LARGE FORM SHADING — the Asaro plane structure -----------
      // The face is a 3D form with distinct planes. This adds the
      // large-scale light/shadow that the flat dome Lambert can't express.

      // the FOREHEAD: catches overhead light — brighter
      {
        const fh = Math.max(0, 1 - Math.hypot(
          (x - fcx) / (0.14 * faceH),
          (y - (yHairline + 0.14 * faceH)) / (0.09 * faceH)));
        r += 7 * fh; gg += 5 * fh; b += 3 * fh;
      }
      // the TEMPLES: recessed between the hair and the cheek — darker
      {
        const tl = Math.max(0, 1 - Math.hypot(
          (x - (fcx - 0.30 * faceH)) / (0.05 * faceH),
          (y - (yHairline + 0.25 * faceH)) / (0.07 * faceH)));
        const tr = Math.max(0, 1 - Math.hypot(
          (x - (fcx + 0.30 * faceH)) / (0.05 * faceH),
          (y - (yHairline + 0.25 * faceH)) / (0.07 * faceH)));
        const tz = Math.max(tl, tr);
        r -= 14 * tz; gg -= 11 * tz; b -= 6 * tz;
      }
      // the CHEEKBONE: the brightest zone (catches the key light) —
      // the highlight sits at the apex, falls off below and behind
      {
        const ck = Math.max(0, 1 - Math.hypot(
          (x - (fcx - 0.14 * faceH)) / (0.08 * faceH),
          (y - (yHairline + 0.45 * faceH)) / (0.08 * faceH)));
        r += 9 * ck; gg += 6 * ck; b += 3 * ck;
      }
      // the shadow UNDER the cheekbone: the plane turns away from the
      // light below the bone — a soft dark band
      {
        const uc = Math.max(0, 1 - Math.hypot(
          (x - (fcx - 0.12 * faceH)) / (0.10 * faceH),
          (y - (yHairline + 0.64 * faceH)) / (0.05 * faceH)));
        r -= 18 * uc; gg -= 14 * uc; b -= 8 * uc;
      }
      // the JAW shadow: the plane below the cheek faces down and away
      {
        const jaw = Math.max(0, 1 - Math.hypot(
          (x - fcx) / (0.18 * faceH),
          (y - (yHairline + 0.74 * faceH)) / (0.05 * faceH)));
        r -= 12 * jaw; gg -= 9 * jaw; b -= 5 * jaw;
      }
      // the UNDER-NOSE shadow: the nose projects and casts a shadow on
      // the upper lip zone
      {
        const un = Math.max(0, 1 - Math.hypot(
          (x - fcx) / (0.025 * faceH),
          (y - (yNose + 0.02 * faceH)) / (0.014 * faceH)));
        r -= 18 * un; gg -= 14 * un; b -= 9 * un;
      }
      // the UNDER-LIP shadow: the lower lip projects and casts a shadow
      // on the chin above
      {
        const ul = Math.max(0, 1 - Math.hypot(
          (x - fcx) / (0.038 * faceH),
          (y - (yMouth + 0.035 * faceH)) / (0.016 * faceH)));
        r -= 14 * ul; gg -= 11 * ul; b -= 7 * ul;
      }
      // the EARS: poke out at the sides — skin patches catching light
      {
        const earC = Math.round(yHairline + 0.58 * faceH);
        const eu = Math.abs(x - (fcx + (x > fcx ? 1 : -1) * Math.round(0.36 * faceH))) / (0.045 * faceH);
        const ev = Math.abs(y - earC) / (0.06 * faceH);
        const ed = eu * eu + ev * ev;
        if (ed < 1) {
          r += 18 * (1 - ed); gg += 6 * (1 - ed); b -= 2 * (1 - ed);
        }
      }

      // blush: soft pink on the cheek mounds + around the mouth — the
      // photo's cheeks run (242,204,187) vs forehead (233,205,190): the
      // blush widens the r−g gap and leaves g,b alone
      let warm = 0;
      const wu = (x - fcx) / (mouthHW * 1.6);
      const wv = (y - (yMouth - 0.02 * faceH)) / (0.14 * faceH);
      const wd = wu * wu + wv * wv;
      if (wd < 1) warm += (1 - wd) * 0.6;
      for (const s of [-1, 1] as const) {
        const su = (x - g.sideX(s, 0.42 * mh)) / (0.17 * h);
        const sv = (y - (yHairline + 0.52 * faceH)) / (0.14 * faceH);
        const sd = su * su + sv * sv;
        if (sd < 1) warm += (1 - sd) * 0.35;
      }
      r = Math.min(255, r + 10 * warm);
      // the tear-trough: the photo's under-eye zone (202,165,150) sits
      // clearly below the cheek tone — a soft dark band reads as structure
      const underEye = 0.14 * Math.max(0, 1 - Math.abs(y - (yEyes + 0.055 * faceH)) / (0.03 * faceH));
      if (underEye > 0) {
        for (const s of [-1, 1] as const) {
          const du = Math.abs(x - g.sideX(s, eyeDX)) / (0.06 * h);
          if (du < 1) {
            const k = underEye * (1 - du);
            r -= 22 * k;
            gg -= 20 * k;
            b -= 16 * k;
          }
        }
      }
      // the bridge highlight band + the tip ball: the nose reads sculpted
      // once it carries its own specular
      const nBridge = Math.max(0, 1 - Math.abs(x - fcx) / (0.011 * w)) * Math.max(0, 1 - Math.abs(y - (yEyes + 0.30 * faceH)) / (0.22 * faceH));
      const nTip = Math.max(0, 1 - Math.hypot((x - fcx) / (0.016 * w), (y - (yNose - 0.02 * faceH)) / (0.020 * faceH)));
      const noseHi = Math.max(nBridge, nTip * 0.9);
      if (noseHi > 0) { r += 15 * noseHi; gg += 11 * noseHi; b += 8 * noseHi; }
      // nasolabial creases: the real alar shadow runs (165,128,110) —
      // much deeper than the surrounding skin
      if (nasoA > 0) {
        r -= 30 * nasoA;
        gg -= 25 * nasoA;
        b -= 20 * nasoA;
      }
      if (lipA > 0) {
        // bright coral — probed: the lower lip center runs (187, 82, 81).
        // The UPPER lip is a step darker (it faces down); the lower catches
        // light and gets the center highlight band
        const upper = y <= yMouth - partDip * 0.5;
        const lr = Math.min(225, g2 * (upper ? 0.30 : 0.40) + (upper ? 88 : 102));
        const lg = Math.min(125, g2 * (upper ? 0.16 : 0.20) + (upper ? 34 : 40));
        const lb = Math.min(125, g2 * (upper ? 0.15 : 0.18) + (upper ? 36 : 42));
        r += (lr - r) * lipA;
        gg += (lg - gg) * lipA;
        b += (lb - b) * lipA;
        if (lipHi > 0) {
          r += 26 * lipHi; gg += 16 * lipHi; b += 14 * lipHi;
        }
      }
      // ---- the eyes: a LAYERED mini-render per eye (the C5 fix list #1):
      // opening → sclera (corner-shaded) → iris (its top clipped by the lid) →
      // pupil → catchlight → the upper lash band → the lower lash hint →
      // the double-lid crease → the aegyo-sal light band. The outer corner
      // rides up on a shear; the lids arc over the iris.
      let eR = 0, eG = 0, eB = 0, eA = 0;
      let lashA = 0, creaseA = 0, aegyoA = 0, cornerPinkA = 0;
      const EH = 0.048 * faceH;  // the upper-lid peak height above the eye row
      const EW = eyeHW * 1.06;   // the opening's half width
      const rI = EH * 0.86;      // the iris radius (the lid clips its top)
      for (const s of [-1, 1] as const) {
        const ecx = g.sideX(s, eyeDX);
        const dxp = x - ecx;
        const u = Math.max(-1, Math.min(1, dxp / EW)); // -1 … 1 across the eye
        const shear = -s * 0.10 * (x - ecx);           // the outer corner rides up
        // the almond is ASYMMETRIC: the outer half falls sharper (a tighter
        // corner), the inner half stays fuller — the upturned lens
        const arc = Math.pow(Math.sqrt(Math.max(0, 1 - u * u)), s * u > 0 ? 1.25 : 0.85);
        const yU = yEyes - EH * arc + shear;           // the upper lid edge
        const yL = yEyes + EH * 0.55 * arc + shear;    // the lower lid edge
        const inOpening = y > yU - 1.2 && y < yL + 1.2;
        if (!inOpening) continue;
        // the iris/pupil: a disc whose top is clipped by the upper lid
        const icx = ecx, icy = yEyes - 0.10 * EH + shear * 0.2;
        const idr = Math.hypot(dxp, y - icy);
        const sclera = (): [number, number, number, number] => {
          // warm off-white, darkening toward the corners and under the lid
          const cornerShade = 1 - 0.22 * Math.pow(Math.abs(u), 1.5) - (y - yU < EH * 0.12 ? 0.10 : 0);
          const w = 0.9;
          return [224 * cornerShade, 220 * cornerShade, 213 * cornerShade, w];
        };
        let cr: number, cg: number, cb: number, w: number;
        if (idr < rI * 0.42) {
          // pupil
          cr = 24 + g2 * 0.05; cg = 20 + g2 * 0.04; cb = 18 + g2 * 0.04; w = 1;
        } else if (idr < rI) {
          // warm brown iris with a darker limbal ring
          const ring = Math.min(1, (idr / rI - 0.72) / 0.28);
          cr = (88 - 36 * ring) + g2 * 0.06;
          cg = (60 - 26 * ring) + g2 * 0.045;
          cb = (42 - 20 * ring) + g2 * 0.03;
          w = 1;
        } else {
          [cr, cg, cb, w] = sclera();
        }
        // the upper-lid shadow: the sclera right under the lash line darkens
        if (y - yU < EH * 0.10 && y > yU) { cr *= 0.86; cg *= 0.85; cb *= 0.86; }
        if (w > eA) { eA = w; eR = cr; eG = cg; eB = cb; }
        // the catchlight: a small bright dot on the upper-left of the iris —
        // THE life cue (a dead eye has no specular)
        const cdx = x - (icx - rI * 0.30), cdy = y - (icy - rI * 0.34);
        const cd = Math.hypot(cdx, cdy);
        if (cd < rI * 0.16) { eA = Math.max(eA, 0.78); eR = 232; eG = 230; eB = 224; }
        // the lash band: dark above the upper edge, thicker outward (the
        // outer lash wing extends the eye's apparent size)
        if (y <= yU && y > yU - EH * (0.16 + 0.18 * Math.max(0, s * u))) {
          lashA = Math.max(lashA, (1 - (yU - y) / (EH * (0.16 + 0.18 * Math.max(0, s * u)))) * 0.7);
        }
        // the lower lash hint: a faint line just below the lower edge
        if (y >= yL && y < yL + EH * 0.10) creaseA = Math.max(creaseA, (y - yL) / (EH * 0.10) * 0.22);
        // the aegyo-sal: a light band under the lower lid
        if (y >= yL + EH * 0.10 && y < yL + EH * 0.30) aegyoA = Math.max(aegyoA, (1 - (y - yL - EH * 0.10) / (EH * 0.20)) * 0.30);
      }
      if (eA > 0) { r += (eR - r) * eA; gg += (eG - gg) * eA; b += (eB - b) * eA; }
      if (lashA > 0) { r -= 30 * lashA; gg -= 26 * lashA; b -= 22 * lashA; }
      if (creaseA > 0) { r -= 16 * creaseA; gg -= 13 * creaseA; b -= 10 * creaseA; }
      if (aegyoA > 0) { r += 8 * aegyoA; gg += 7 * aegyoA; b += 5 * aegyoA; }
      if (isMouthLine) { r *= 0.82; gg *= 0.74; b *= 0.70; }
      if (nostrilA > 0) {
        r = r * (1 - nostrilA) + g2 * 0.16 * nostrilA;
        gg = gg * (1 - nostrilA) + g2 * 0.12 * nostrilA;
        b = b * (1 - nostrilA) + g2 * 0.10 * nostrilA;
      }
      if (browA > 0) {
        // probed brow-mid (179,153,138) — a soft warm gray over skin
        const br = g2 * 0.62 + 30, bg = g2 * 0.55 + 22, bb = g2 * 0.50 + 16;
        r = r * (1 - browA) + br * browA;
        gg = gg * (1 - browA) + bg * browA;
        b = b * (1 - browA) + bb * browA;
      }
      // hair alpha-composites over the skin — probed chestnut: lit crown
      // (85,62,51), mid (49,36,31), dark (40,27,27)
      if (hairA > 0) {
        // hair LAYERS (no more flat helmet): the strand wave runs down the
        // hair (a deterministic sine — ports to Rust f32::sin), the crown
        // catches the overhead light, the depths stay dark
        // the ROOTS: the band where hair meets skin runs darker — a pure
        // gradient reads as a fade, not hair growing from skin
        const roots = hairA > 0.25 && hairA < 0.85 ? 0.8 : 1;
        const strand = Math.sin(x * 0.11 + y * 0.05) * 0.5 + 0.5; // 0..1
        const crownLight = 1 + 0.22 * Math.max(0, 1 - (y - yHairline + faceH * 0.18) / (faceH * 0.18));
        const depth = 0.82 - 0.10 * Math.min(1, Math.max(0, (tFace - 0.35) / 0.65)); // deeper past the cheeks
        const hl = 0.36 + 0.30 * strand;
        const hr = Math.min(120, (g2 * 0.30 + 10) * hl * crownLight * depth * roots);
        const hgn = Math.min(88, (g2 * 0.225 + 6) * hl * crownLight * depth * roots);
        const hb = Math.min(70, (g2 * 0.185 + 4) * hl * crownLight * depth * roots);
        r = r * (1 - hairA) + hr * hairA;
        gg = gg * (1 - hairA) + hgn * hairA;
        b = b * (1 - hairA) + hb * hairA;
      }
      data[p] = Math.round(Math.min(255, Math.max(0, r)));
      data[p + 1] = Math.round(Math.min(255, Math.max(0, gg)));
      data[p + 2] = Math.round(Math.min(255, Math.max(0, b)));
      data[p + 3] = 255;
    }
  }

  // ---- the UNIFYING GLAZE (the painter's glaze pass): a 5px box blur
  // mixed at 24% over the finished face melts the independent feature
  // layers into one continuous surface — 乱糟糟的补丁感 comes from
  // elements painted as islands, each with its own hard edge
  {
    const src = new Uint8ClampedArray(data);
    const R = 5, mix = 0.24;
    for (let y = 0; y < h; y++) {
      const rowTop = Math.max(0, y - R), rowBot = Math.min(h - 1, y + R);
      for (let x = 0; x < w; x++) {
        const colL = Math.max(0, x - R), colR = Math.min(w - 1, x + R);
        let sr = 0, sg = 0, sb = 0, n = 0;
        for (let yy = rowTop; yy <= rowBot; yy++) {
          const rowOff = yy * w;
          for (let xx = colL; xx <= colR; xx++) {
            const q = (rowOff + xx) * 4;
            sr += src[q]; sg += src[q + 1]; sb += src[q + 2]; n++;
          }
        }
        const p = (y * w + x) * 4;
        data[p] = src[p] * (1 - mix) + (sr / n) * mix;
        data[p + 1] = src[p + 1] * (1 - mix) + (sg / n) * mix;
        data[p + 2] = src[p + 2] * (1 - mix) + (sb / n) * mix;
      }
    }
  }

  // ---- the unified pore grain: applied AFTER the glaze so the texture
  // survives it, and over SKIN AND FEATURES alike — a grain on skin only
  // reads as noise patches. ±4, masked to the midtones.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const lum = 0.3 * data[p] + 0.59 * data[p + 1] + 0.11 * data[p + 2];
      const gA = Math.min(1, Math.max(0, 1 - Math.abs(lum - 185) / 110)) * 0.3;
      if (gA <= 0) continue;
      const gseed = Math.imul(x * 374761393 + y * 668265263, 1274126177);
      const grain = ((gseed ^ (gseed >>> 13)) >>> 0) / 4294967295 - 0.5;
      data[p] += grain * 6 * gA;
      data[p + 1] += grain * 5 * gA;
      data[p + 2] += grain * 4 * gA;
    }
  }
}
