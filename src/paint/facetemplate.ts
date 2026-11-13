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

export type FaceMode = 'lines' | 'planes' | 'both' | 'render';

export interface FaceTemplateSpec {
  /** layer-local head box (0..w, 0..h) */
  w: number;
  h: number;
  /** head yaw, -1 (turned viewer-left) .. 1 (viewer-right); default 0 */
  turn?: number;
  /** light direction, degrees: 0..179 = from the viewer's LEFT, 180..359 = right; default 0 */
  lightDeg?: number;
  mode?: FaceMode;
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
  const ambient = raw.ambient ?? 0.34;
  if (typeof ambient !== 'number' || !Number.isFinite(ambient) || ambient < 0 || ambient > 1) throw new Error('faceTemplate: ambient must be 0..1');
  const contrast = raw.contrast ?? 1;
  if (typeof contrast !== 'number' || !Number.isFinite(contrast) || contrast <= 0) throw new Error('faceTemplate: contrast must be > 0');
  const elev = raw.elev ?? 38;
  if (typeof elev !== 'number' || !Number.isFinite(elev) || elev < 5 || elev > 85) throw new Error('faceTemplate: elev must be 5..85 degrees');
  return { w, h: h as number, turn, lightDeg, mode, ambient, contrast, elev };
}

// ---- stage ②: the value render (单光源明暗) -------------------------------
// The masters' step-2 logic, codified: the head is an analytic HEIGHT FIELD —
// ellipsoid cranium + face-mass ellipsoid, with the nose as a sharp wedge
// bump, eye sockets as dips, cheek/chin as gentle mounds. Normals come from
// central differences of that field; shading is Lambert + ambient + feature
// occlusion. No transcendentals beyond IEEE sqrt — the Rust mirror reuses
// the same formulas. (Classic atelier order: values BEFORE color.)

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

/** Renders the shaded value head. Grayscale — color is stage ③. */
export function renderHead(data: Uint8ClampedArray, w: number, h: number, spec: HeadRenderSpec): void {
  const t = spec.turn ?? 0;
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

  const cx = w / 2;
  const ccx = cx + t * w * 0.05;
  const fcx = cx + t * w * 0.09;
  const rx = w / 2;
  const ry = h / 3;
  const rxFar = rx * (1 + 0.14 * Math.abs(t));
  const rxNear = rx * (1 - 0.12 * Math.abs(t));
  const yBrow = ry;
  const yNose = 2 * ry;
  const yChin = h;
  const yEyes = yBrow + 0.055 * h;
  const yMouth = yNose + (yChin - yNose) * 0.42;
  const yHair = 0.10 * h;
  const e = w / 5;
  // the face-mass dome spans brow..chin exactly (center yNose, ry h/3)
  const fcy = yNose;
  const frx = 0.37 * w;
  const fry = h / 3;

  // SOFT-RIM domes: height = A * (1 - d²)² — zero height AND zero slope at
  // the rim, so overlapping domes blend without crease lines (the hard-rim
  // version showed every ellipsoid edge as a visible crease — learned live).
  // The per-row silhouette width is the RSS of the two dome profiles.
  const dome = (d: number): number => {
    const c = d >= 1 ? 0 : 1 - d * d;
    return c * c;
  };
  const cranD = (x: number, y: number): number => {
    const dnx = (x - ccx) / (x >= ccx ? rxNear : rxFar);
    const dny = (y - yBrow) / ry;
    return Math.sqrt(dnx * dnx + dny * dny);
  };
  const faceD = (x: number, y: number): number => {
    const fdx = (x - fcx) / frx;
    const fdy = (y - fcy) / fry;
    return Math.sqrt(fdx * fdx + fdy * fdy);
  };
  // silhouette half-width = the ELLIPSE profiles (a round crown), while the
  // height falloff stays soft-rim — the two are different concerns
  const cranHalf = (y: number): number => {
    const d = Math.abs((y - yBrow) / ry);
    return d >= 1 ? 0 : rx * Math.sqrt(1 - d * d);
  };
  // 瓜子脸: the upper face follows the dome ellipse; below the nose the
  // width tapers with accelerating pull toward a narrow rounded chin
  const faceHalf = (y: number): number => {
    const uT = (y - yNose) / (yChin - yNose);
    if (uT > 0) {
      if (uT >= 1) return 0.105 * w;
      // taper starts gently right below the cheekbones and accelerates
      // toward the chin (瓜子脸's concave jaw line)
      const u2 = Math.max(0, (uT - 0.18) / 0.82);
      const k = Math.pow(u2, 1.35);
      return (0.315 - 0.20 * k) * w;
    }
    return frx * Math.sqrt(Math.max(0, 1 - ((y - fcy) / fry) * ((y - fcy) / fry)));
  };
  const halfW = (y: number): number => Math.sqrt(cranHalf(y) * cranHalf(y) + faceHalf(y) * faceHalf(y));
  const inside = (x: number, y: number): boolean => Math.abs(x - cx) <= halfW(y);

  // feature relief (heights in px) — polynomial bumps on the blended base
  const bump = (u: number): number => {
    const c = u >= 1 ? 0 : 1 - u * u;
    return c * c;
  };
  const relief = (x: number, y: number): number => {
    let z = 0.34 * w * dome(cranD(x, y)) + 0.30 * w * dome(faceD(x, y));
    // nose wedge: ridge from the eye band down past the base, sharp sides
    if (y > yEyes && y < yNose + 0.045 * h) {
      const k = y <= yNose ? (y - yEyes) / (yNose - yEyes) : 1 - (y - yNose) / (0.045 * h);
      const halfN = (0.026 + 0.024 * k) * w;
      const u = Math.abs(x - fcx) / halfN;
      const v = y < yNose ? 0 : (y - yNose) / (0.045 * h);
      z += 0.11 * w * bump(Math.max(u, v));
    }
    // eye socket dips — wide and shallow (they sit between brow ridge and eye)
    for (const s of [-1, 1]) {
      const su = (x - (fcx + s * e)) / (0.13 * w);
      const sv = (y - (yBrow + 0.05 * h)) / (0.055 * h);
      z -= 0.045 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // brow ridges — a soft shelf above each socket
    for (const s of [-1, 1]) {
      const su = (x - (fcx + s * e)) / (0.12 * w);
      const sv = (y - (yBrow - 0.008 * h)) / (0.035 * h);
      z += 0.02 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // cheek mounds
    for (const s of [-1, 1]) {
      const su = (x - (fcx + s * 0.19 * w)) / (0.17 * w);
      const sv = (y - (yEyes + 0.12 * h)) / (0.12 * h);
      z += 0.045 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // chin mound
    const cu = (x - fcx) / (0.085 * w);
    const cvv = (y - (yChin - 0.045 * h)) / (0.07 * h);
    z += 0.055 * w * bump(Math.sqrt(cu * cu + cvv * cvv));
    // eyeball spheres — subtle protrusion from the sockets (catches light)
    for (const s of [-1, 1]) {
      const su = (x - (fcx + s * e)) / (0.045 * w);
      const sv = (y - (yEyes + 0.005 * h)) / (0.045 * h);
      z += 0.02 * w * bump(Math.sqrt(su * su + sv * sv));
    }
    // upper + lower lip mounds (between nose base and chin)
    const lu = (x - fcx) / (e * 1.05);
    if (lu < 1) {
      const lipY1 = yMouth - 0.018 * h;
      const lipY2 = yMouth + 0.02 * h;
      const u1 = (y - lipY1) / (0.02 * h);
      const u2 = (y - lipY2) / (0.025 * h);
      if (u1 > -1 && u1 < 1) z += 0.025 * w * bump(Math.abs(u1));
      if (u2 > -1 && u2 < 1) z += 0.035 * w * bump(Math.abs(u2));
    }
    return z;
  };

  for (let y = 0; y < h; y++) {
    const hw = halfW(y);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      data[p] = PAPER[0];
      data[p + 1] = PAPER[1];
      data[p + 2] = PAPER[2];
      data[p + 3] = 255;
      if (Math.abs(x - cx) > hw || x <= 0 || x >= w - 1 || y <= 0 || y >= h - 1) continue;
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
      let g = Math.round(Math.min(1, Math.max(0, I)) * 255);
      g = Math.round((g - 128) * contrast + 128);
      g = Math.min(255, Math.max(0, g));

      // ---- region classification + skin/hair/eye/lip coloring ----
      const cd = cranD(x, y);
      const fd = faceD(x, y);
      // hair: a soft mask that follows the face dome contour — full above
      // the hairline, fading where the face dome takes over (no rectangles)
      let hairA = 0;
      if (fd > 0.72 && cd < 0.92) hairA = Math.min(1, (fd - 0.72) / 0.20);
      else if (y < yHair) hairA = 1;
      else if (y < yHair + 0.03 * h) hairA = Math.max(0, 1 - (y - yHair) / (0.03 * h));
      // iris/pupil: dark disc at each eye center
      let isIris = false;
      let isEyeWhite = false;
      for (const s of [-1, 1]) {
        const edx = x - (fcx + s * e);
        const edy = y - yEyes;
        const ed = Math.sqrt(edx * edx + edy * edy);
        if (ed < 0.024 * w) isIris = true;
        else if (ed < 0.042 * w && Math.abs(edy) < 0.026 * h) isEyeWhite = true;
      }
      // lips: between the nose base and the chin mound
      const lipTop = yMouth - 0.022 * h;
      const lipBot = yMouth + 0.032 * h;
      const isLip = y > lipTop && y < lipBot && Math.abs(x - fcx) < e * 0.90;

      // skin tone: warm base from the grayscale value
      let r: number, gg: number, b: number;
      if (isIris) {
        r = g * 0.18; gg = g * 0.14; b = g * 0.10;
      } else if (isEyeWhite) {
        r = Math.max(180, g * 0.92); gg = Math.max(176, g * 0.88); b = Math.max(164, g * 0.80);
      } else if (isLip) {
        r = Math.min(255, g * 0.82 + 28); gg = g * 0.48 + 8; b = g * 0.42 + 4;
      } else {
        // skin — warm base + cooler shadows (the subsurface intuition)
        r = Math.min(255, g * 0.88 + 12);
        gg = Math.min(240, g * 0.76 + 6);
        b = Math.min(230, g * 0.62 + 4);
        if (g < 150) { b = g * 0.66; gg = g * 0.68; }
      }
      // hair alpha-composites over the skin
      if (hairA > 0) {
        const hr = g * 0.28, hgn = g * 0.22, hb = g * 0.17;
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
}
