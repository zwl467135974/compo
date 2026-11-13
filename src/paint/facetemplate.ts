/**
 * The Loomis face-construction template (Genesis north-star stage ①,
 * docs/genesis — the digital-painting pipeline's first stage codified).
 * Renders the classic ball-and-plane head construction onto a layer-local
 * RGBA buffer: cranium ellipse + brow-line equator + center line + side
 * planes + jaw wedge, the facial thirds (hairline/brow/nose/chin), the
 * five-eye feature placement, and Asaro-style plane blocks (flat values
 * split by a light direction). Everything is deterministic math over
 * polygons rasterized by the shared pathfill coverage kernel — no canvas
 * calls — so a Rust mirror can reuse the same kernel and land identical.
 *
 * v1 scope: front construction with a yaw `turn` (feature shift + far-side
 * compression); pitch is not yet parameterized.
 */
import { rasterizeSubpathsCoverage, type FillSubpath } from './pathfill.js';

export type FaceMode = 'lines' | 'planes' | 'both';

export interface FaceTemplateSpec {
  /** layer-local head box (0..w, 0..h) */
  w: number;
  h: number;
  /** head yaw, -1 (turned viewer-left) .. 1 (viewer-right); default 0 */
  turn?: number;
  /** light direction, degrees: 0..179 = from the viewer's LEFT, 180..359 = right; default 0 */
  lightDeg?: number;
  mode?: FaceMode;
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

function ellipseArc(cx: number, cy: number, rxFar: number, rxNear: number, ry: number, from: number, to: number, n = 48): Pt[] {
  // yaw: the near half narrows, the far half bulges (same rule as ellipseRing)
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = from + (to - from) * (i / n);
    const c = Math.cos(a);
    const rx = c >= 0 ? rxNear : rxFar;
    pts.push([cx + c * rx, cy + Math.sin(a) * ry]);
  }
  return pts;
}

function ellipseRing(cx: number, cy: number, rxFar: number, rxNear: number, ry: number, n = 64): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const c = Math.cos(a);
    const rx = c >= 0 ? rxNear : rxFar;
    pts.push([cx + c * rx, cy + Math.sin(a) * ry]);
  }
  return pts;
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
  const t = spec.turn ?? 0;
  const lightSide = ((spec.lightDeg ?? 0) % 360) < 180 ? -1 : 1; // -1 = viewer's left
  const mode = spec.mode ?? 'both';
  const cx = w / 2;
  const ccx = cx + t * w * 0.05;
  const fcx = cx + t * w * 0.09;
  const rxBall = w / 2;
  const ry = h / 3;
  const rxFar = rxBall * (1 + 0.14 * Math.abs(t));
  const rxNear = rxBall * (1 - 0.12 * Math.abs(t));
  const farS = t >= 0 ? -1 : 1; // the side away from the turn direction
  const yBrow = ry;
  const yEyes = yBrow + 0.055 * h;
  const yNose = 2 * ry;
  const yChin = h;
  const yHair = 0.10 * h;
  const yMouth = yNose + (yChin - yNose) * 0.42;
  const e = w / 5;
  const sideX = (s: number, base: number): number => fcx + s * base * (s === farS ? 1 - 0.45 * Math.abs(t) : 1 - 0.08 * Math.abs(t));
  const lw = Math.max(2, w * 0.004);

  // planes -------------------------------------------------------------
  if (mode !== 'lines') {
    const F: Facet[] = [];
    // cranium dome (upper half of the ball)
    F.push({ pts: ellipseArc(ccx, yBrow, rxFar, rxNear, ry, Math.PI, Math.PI * 2), alpha: 0.14, tone: TONES.light });
    // forehead
    F.push({ pts: [[fcx - 0.24 * w, yHair * 1.5], [fcx + 0.24 * w, yHair * 1.5], [fcx + 0.27 * w, yBrow], [fcx - 0.27 * w, yBrow]], alpha: 0.10, tone: TONES.light });
    // temples
    F.push({ pts: [[ccx - rxBall * 0.86, yHair], [fcx - 0.24 * w, yHair * 1.5], [fcx - 0.27 * w, yBrow], [ccx - rxBall * 0.78, yBrow]], alpha: farS === lightSide ? 0.06 : 0.12, tone: farS === lightSide ? TONES.light : TONES.mid });
    F.push({ pts: [[ccx + rxBall * 0.86, yHair], [fcx + 0.24 * w, yHair * 1.5], [fcx + 0.27 * w, yBrow], [ccx + rxBall * 0.78, yBrow]], alpha: -farS === lightSide ? 0.06 : 0.12, tone: -farS === lightSide ? TONES.light : TONES.mid });
    // eye sockets (always shadowed)
    for (const s of [-1, 1]) {
      const ex = sideX(s, w / 5);
      F.push({ pts: [[ex - e * 0.55, yBrow], [ex + e * 0.55, yBrow], [ex + e * 0.5, yEyes + 0.035 * h], [ex - e * 0.5, yEyes + 0.035 * h]], alpha: 0.20, tone: TONES.deep });
    }
    // nose: bridge (light), sides (split by light), bottom (core shadow)
    F.push({ pts: [[fcx - 0.035 * w, yEyes], [fcx + 0.035 * w, yEyes], [fcx + 0.045 * w, yNose], [fcx - 0.045 * w, yNose]], alpha: 0.10, tone: TONES.light });
    for (const s of [-1, 1]) {
      F.push({ pts: [[fcx + s * 0.045 * w, yEyes], [fcx + s * e * 0.5, yNose], [fcx + s * 0.045 * w, yNose]], alpha: s === lightSide ? 0.08 : 0.20, tone: s === lightSide ? TONES.light : TONES.shadow });
    }
    F.push({ pts: [[fcx - e * 0.5, yNose], [fcx + e * 0.5, yNose], [fcx, yNose + 0.035 * h]], alpha: 0.24, tone: TONES.deep });
    // cheeks
    for (const s of [-1, 1]) {
      F.push({ pts: [[sideX(s, 0.30 * w), yEyes + 0.02 * h], [sideX(s, 0.34 * w), yNose], [sideX(s, 0.18 * w), yNose + 0.05 * h], [sideX(s, 0.10 * w), yEyes + 0.05 * h]], alpha: s === lightSide ? 0.06 : 0.14, tone: s === lightSide ? TONES.light : TONES.mid });
    }
    // mouth block + upper lip
    F.push({ pts: [[fcx - e * 1.1, yMouth - 0.028 * h], [fcx + e * 1.1, yMouth - 0.028 * h], [fcx + e * 0.95, yMouth + 0.03 * h], [fcx - e * 0.95, yMouth + 0.03 * h]], alpha: 0.14, tone: TONES.mid });
    F.push({ pts: [[fcx - e * 1.0, yMouth - 0.012 * h], [fcx + e * 1.0, yMouth - 0.012 * h], [fcx + e * 0.95, yMouth], [fcx - e * 0.95, yMouth]], alpha: 0.16, tone: TONES.shadow });
    // chin + under-chin core
    F.push({ pts: [[fcx - 0.16 * w, yMouth + 0.05 * h], [fcx + 0.16 * w, yMouth + 0.05 * h], [fcx + 0.10 * w, yChin * 0.985], [fcx - 0.10 * w, yChin * 0.985]], alpha: 0.08, tone: TONES.light });
    F.push({ pts: [[fcx - 0.12 * w, yChin - 0.022 * h], [fcx + 0.12 * w, yChin - 0.022 * h], [fcx + 0.10 * w, yChin * 0.985], [fcx - 0.10 * w, yChin * 0.985]], alpha: 0.20, tone: TONES.shadow });
    // ears
    for (const s of [-1, 1]) {
      const ex = ccx + s * rxBall * 0.94;
      F.push({ pts: [[ex - s * 0.03 * w, yBrow + 0.02 * h], [ex + s * 0.045 * w, yBrow + 0.04 * h], [ex + s * 0.04 * w, yNose - 0.02 * h], [ex - s * 0.035 * w, yNose - 0.04 * h]], alpha: 0.15, tone: TONES.mid });
    }
    for (const f of F) paintFacet(data, w, h, f.pts, f.tone, f.alpha);
  }

  // construction lines ---------------------------------------------------
  if (mode !== 'planes') {
    const strokes: Pt[][] = [
      ellipseRing(ccx, yBrow, rxFar, rxNear, ry),
      [[ccx - rxFar * 0.96, yBrow], [ccx + rxNear * 0.96, yBrow]], // brow line (the equator)
      [[fcx, yBrow - ry * 0.92], [fcx + t * w * 0.03, h * 0.985]], // center line
      [[fcx - 0.25 * w, yBrow + 0.02 * h], [fcx - 0.27 * w, yNose - 0.02 * h]], // side planes
      [[fcx + 0.25 * w, yBrow + 0.02 * h], [fcx + 0.27 * w, yNose - 0.02 * h]],
      [[ccx - rxBall * 0.80, yBrow + 0.17 * h], [fcx - 0.06 * w, h * 0.99]], // jaw
      [[ccx + rxBall * 0.80, yBrow + 0.17 * h], [fcx + 0.06 * w, h * 0.99]],
      [[ccx - rxFar * 0.8, yHair], [ccx + rxNear * 0.8, yHair]], // hairline guide
      [[ccx - rxFar * 0.7, yEyes], [ccx + rxNear * 0.7, yEyes]], // eye line guide
      [[fcx - e * 0.5, yNose], [fcx + e * 0.5, yNose]], // nose base
      [[fcx - e * 1.05, yMouth], [fcx + e * 1.05, yMouth]], // mouth line
    ];
    for (const s of strokes) paintStroke(data, w, h, s, lw, INK, 0.6);
    // eye almonds (outlines)
    for (const s of [-1, 1]) {
      const ex = sideX(s, w / 5);
      const almond: Pt[] = [
        [ex - e * 0.5, yEyes], [ex - e * 0.22, yEyes - 0.022 * h], [ex + e * 0.22, yEyes - 0.022 * h],
        [ex + e * 0.5, yEyes], [ex + e * 0.22, yEyes + 0.026 * h], [ex - e * 0.22, yEyes + 0.026 * h], [ex - e * 0.5, yEyes],
      ];
      paintStroke(data, w, h, almond, lw * 0.85, INK, 0.6);
    }
  }
}

/** Validated spec from the op's raw JSON. */
export function validateFaceSpec(raw: {
  w?: unknown; h?: unknown; turn?: unknown; lightDeg?: unknown; mode?: unknown;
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
  if (mode !== 'lines' && mode !== 'planes' && mode !== 'both') throw new Error('faceTemplate: mode must be lines|planes|both');
  return { w, h: h as number, turn, lightDeg, mode };
}
