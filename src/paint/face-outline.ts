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
import { bezEval, bezThrough, buildGeom, paintStroke, splineHalfAt, type Geom } from './facetemplate.js';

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
  curtainInnerL?: Array<[number, number]>;
  curtainInnerR?: Array<[number, number]>;
  paper: [number, number, number];
  /** the ink strength multiplier (layer opacity serves the A/B too) */
  alpha?: number;
  /** the light construction guides (centre + feature rows) — opt-IN:
   *  a 线稿 is clean contours; the guides clutter unless asked for */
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
  const wContour = Math.max(0.9, 0.005 * fh);
  const wGuide = Math.max(0.7, 0.003 * fh);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    data[p] = spec.paper[0]; data[p + 1] = spec.paper[1]; data[p + 2] = spec.paper[2]; data[p + 3] = 255;
  }
  // --- light construction guides (opt-in) -------------------------------
  if (spec.guides === true) {
    paintStroke(data, w, h, [[fcx, yHairline], [fcx, Math.min(h - 1, yChin)]], wGuide, INK, 0.10 * a);
    for (const [, y] of [['brow', yBrow], ['eyes', yEyes], ['nose', yNose], ['mouth', yMouth]] as const) {
      const half = Math.max(4, g.faceHalfAt(y, -1) * 0.94);
      paintStroke(data, w, h, [[fcx - half, y], [fcx + g.faceHalfAt(y, 1) * 0.94, y]], wGuide, INK, 0.10 * a);
    }
  }
  // the pen: bezThrough + bezEval — every contour is ONE confident curve
  // through the measured points (the C5 pen-tool verdict), not a
  // per-row polyline
  const smoothCurve = (pts: Pt[]): Pt[] => {
    if (pts.length < 3) return pts;
    const every = pts.length > 26 ? 2 : 1;
    const thinned = pts.filter((_, i) => i % every === 0 || i === pts.length - 1);
    return bezEval(bezThrough(thinned), 14);
  };
  // --- the measured contours (dark) -------------------------------------
  // per-side ear data: the band + the measured contour (when the parse
  // model served) + the parametric cheek fallback (the outline anchors
  // OUTSIDE the band through the same monotone spline)
  const earOf = (s: 1 | -1): {
    band: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null;
    cheekAt: ((t: number) => number) | null;
    contour: Array<[number, number, number]> | null;
  } => {
    const band = g.earBands ? (s < 0 ? g.earBands.left : g.earBands.right) : null;
    if (!band) return { band: null, cheekAt: null, contour: null };
    const tbl = (s < 0 ? spec.outlineLAnchors : spec.outlineRAnchors) ?? spec.outlineAnchors;
    let cheekAt: ((t: number) => number) | null = null;
    if (tbl) {
      const outside = tbl.filter(([tt]) => tt < band.top - 0.03 || tt > band.bot + 0.05);
      const src = outside.length >= 4 ? outside : tbl;
      cheekAt = (t: number) => splineHalfAt(src, t) * maxHalf;
    }
    const contour = band.contour && band.contour.length >= 4 ? band.contour : null;
    return { band, cheekAt, contour };
  };
  // the face silhouette, both sides + the rounded chin closure. ONE
  // smooth cheek stroke per side, temple → chin — the ear rides ON it as
  // its own closed loop (below), the way a draftsman draws an ear: the
  // cheek line passes, the ear loop hangs on it. (Splicing the crease
  // INTO the cheek stroke doubled the line back on itself — scribble.)
  // the JAW TAPER helper: below t≈0.72 the measured rows read the NECK
  // (constant ~0.5·maxHalf skin→hair down the neck — the render paints
  // those as the neck strip), but a 线稿 face outline curves inward to
  // the chin tip (the owner's C-arc shape: accelerating taper). Drawing
  // the neck widths as the face outline got a rectangle jaw.
  const jawHalfAt = (s: 1 | -1) => (t: number): number => {
    const { cheekAt } = earOf(s);
    if (t <= 0.72) return cheekAt ? cheekAt(t) : g.faceHalfAt(yHairline + t * fh, s);
    const v0 = cheekAt ? cheekAt(0.72) : g.faceHalfAt(yHairline + 0.72 * fh, s);
    const u = (t - 0.72) / 0.28;
    return v0 + (0.10 - v0) * u * u;
  };
  // the FACE CONTOUR from the parse skin class (v24 curtainInner) — the
  // photo's own visible face, row by row; the walk-based cheek/outline
  // mix can't serve (see the comment on the field). The jaw taper below
  // (the bottom rows of the span are the neck) keeps the chin statement.
  const faceSpanAt = (s: 1 | -1) => (t: number): number => {
    const curtain = s < 0 ? spec.curtainInnerL : spec.curtainInnerR;
    if (curtain && curtain.length >= 4) {
      if (t <= curtain[0][0]) return curtain[0][1] * maxHalf;
      const last = curtain[curtain.length - 1];
      if (t >= last[0]) return last[1] * maxHalf;
      for (let i = 0; i < curtain.length - 1; i++) {
        if (t >= curtain[i][0] && t <= curtain[i + 1][0]) {
          const u = (t - curtain[i][0]) / Math.max(1e-6, curtain[i + 1][0] - curtain[i][0]);
          return (curtain[i][1] + u * (curtain[i + 1][1] - curtain[i][1])) * maxHalf;
        }
      }
    }
    return cheekFallback(s)(t);
  };
  const cheekFallback = (s: 1 | -1) => (t: number): number => {
    const { cheekAt } = earOf(s);
    return cheekAt ? cheekAt(t) : g.faceHalfAt(yHairline + t * fh, s);
  };
  for (const s of [-1, 1] as const) {
    const pts: Pt[] = [];
    for (let t = 0; t <= 1.0001; t += 0.004) {
      const y = yHairline + t * fh;
      let half = faceSpanAt(s)(t);
      if (t > 0.72) {
        const v0 = faceSpanAt(s)(0.72);
        const u = (t - 0.72) / 0.28;
        half = v0 + (0.10 - v0) * u * u;
      }
      pts.push([fcx + s * half, y]);
    }
    paintStroke(data, w, h, smoothCurve(pts), wContour, INK, 0.8 * a);
  }
  // the chin arc: connect the two jaw-taper ends through the tip
  const tipY = Math.min(h - 1, yHairline + 0.995 * fh);
  const tipL: Pt = [fcx - jawHalfAt(-1)(0.995), tipY];
  const tipR: Pt = [fcx + jawHalfAt(1)(0.995), tipY];
  const chin: Pt[] = [];
  for (let u = 0; u <= 1.0001; u += 0.05) {
    // quadratic through the box's chin tip
    const mx = tipL[0] + (tipR[0] - tipL[0]) * u;
    const base = tipL[1] + (tipR[1] - tipL[1]) * u;
    chin.push([mx, base + 0.03 * faceH * (1 - Math.abs(2 * u - 1))]);
  }
  paintStroke(data, w, h, chin, wContour, INK, 0.7 * a);
  // the hair curtain silhouette as ONE stroke: up the left side, over the
  // rounded crown, down the right side — separate side curves + a cap arc
  // met at the apex and notched
  {
    const pts: Pt[] = [];
    for (let y = h - 1; y >= 2; y -= Math.max(1, Math.round(fh / 90))) pts.push([fcx - g.halfAt(y, -1), y]);
    const xL = fcx - g.halfAt(2, -1), xR = fcx + g.halfAt(2, 1);
    for (let u = 0.02; u <= 0.9999; u += 0.02) {
      pts.push([xL + (xR - xL) * u, 1 + 1.5 * Math.sin(Math.PI * u)]);
    }
    for (let y = 2; y < h; y += Math.max(1, Math.round(fh / 90))) pts.push([fcx + g.halfAt(y, 1), y]);
    paintStroke(data, w, h, pts, wContour, INK, 0.8 * a);
  }
  // the hairline sweep (the measured fringe/part contour) — broken into
  // segments wherever the sweep jumps (the arch opening is not a line)
  if (g.hairlineYAt) {
    let seg: Pt[] = [];
    const flush = () => { if (seg.length > 1) paintStroke(data, w, h, smoothCurve(seg), wContour, INK, 0.65 * a); seg = []; };
    for (let x = 0; x <= w; x += Math.max(1, Math.round(w / 160))) {
      const y = g.hairlineYAt(x);
      const t = (y - yHairline) / fh;
      if (t >= 0.9 || y <= yHairline + 0.001 * fh) { flush(); continue; } // all-hair or arch opening
      if (seg.length && Math.abs(y - seg[seg.length - 1][1]) > 0.12 * fh) flush();
      seg.push([x, y]);
    }
    flush();
  }
  // --- features: the COMPLETE anatomy, clearly outlined (no shading —
  // a 线稿 states every part with line work) ------------------------------
  // brows: the measured boxes (v21) as closed brow shapes + a few hairs
  for (const box of [g.browBoxL, g.browBoxR]) {
    if (!box) continue;
    const bw = box.x1 - box.x0, bh = box.bot - box.top;
    if (bw <= 2 || bh <= 1) continue;
    // the closed shape: bottom line → tail rise → top arch → head drop
    const brow: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = box.x0 + bw * u;
      const lift = Math.sin(Math.PI * Math.min(1, u * 1.15)) * bh * 0.85;
      brow.push([x, box.bot - bh * 0.25 - lift]);
    }
    for (let u = 1; u >= -0.0001; u -= 0.05) {
      const x = box.x0 + bw * u;
      brow.push([x, box.bot - bh * 0.12 * Math.sin(Math.PI * Math.min(1, u * 0.9 + 0.1))]);
    }
    paintStroke(data, w, h, brow, wContour * 0.9, INK, 0.9 * a);
    // three brow hairs along the arch
    for (const hu of [0.3, 0.5, 0.7]) {
      const x = box.x0 + bw * hu;
      const y = box.bot - bh * 0.25 - Math.sin(Math.PI * Math.min(1, hu * 1.15)) * bh * 0.85;
      paintStroke(data, w, h, [[x, y + bh * 0.3], [x + bw * 0.06, y - bh * 0.15]], wGuide, INK, 0.45 * a);
    }
  }
  // eyes: the complete eye per side — lids, iris, pupil, the double-lid
  // fold. Iris drawn as a full circle (line-art convention: the lids pass
  // over it), pupil filled
  for (const s of [-1, 1] as const) {
    const cy = s < 0 ? g.eyeYL : g.eyeYR;
    const cx = fcx + s * eyeDX;
    const hw = eyeHW, hh = eyeHW * 0.52;
    // iris + pupil
    const ir = hh * 1.0;
    const iris: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.06) {
      const ang = Math.PI * 2 * u;
      iris.push([cx + Math.cos(ang) * ir, cy - hh * 0.12 + Math.sin(ang) * ir]);
    }
    paintStroke(data, w, h, iris, wGuide, INK, 0.7 * a);
    const pupil: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.08) {
      const ang = Math.PI * 2 * u;
      pupil.push([cx + Math.cos(ang) * ir * 0.42, cy - hh * 0.12 + Math.sin(ang) * ir * 0.42]);
    }
    paintStroke(data, w, h, pupil, wGuide, INK, 0.8 * a);
    // lids: the inner corner lower, the outer corner lifted (canon: 外角
    // 上扬). The sweep is MIRRORED per side — `cx + s·hw·0.95·(1−1.9u)`
    // walks the corner nearest the nose to the corner nearest the temple;
    // the un-mirrored form drew the left eye's lids sweeping INTO the face
    // centre (the owner's separated-iris bug: the left lids became an
    // empty almond beside the nose)
    const uLid: Pt[] = [], dLid: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = cx + s * hw * 0.95 * (1 - 1.9 * u);
      const dome = Math.sin(Math.PI * u);
      uLid.push([x, cy - dome * hh * (0.7 + 0.5 * u) - hh * 0.06]);
      dLid.push([x, cy + dome * hh * (0.5 + 0.25 * (1 - u))]);
    }
    paintStroke(data, w, h, uLid, wContour * 1.15, INK, 0.95 * a);
    paintStroke(data, w, h, dLid, wContour * 0.9, INK, 0.7 * a);
    // the double-lid fold above the upper lid (mirrored sweep)
    const fold: Pt[] = [];
    for (let u = 0.12; u <= 0.9; u += 0.05) {
      const x = cx + s * hw * 0.85 * (1 - 2 * u);
      const dome = Math.sin(Math.PI * u);
      fold.push([x, cy - dome * hh * (0.7 + 0.5 * u) - hh * 0.5]);
    }
    paintStroke(data, w, h, fold, wGuide, INK, 0.5 * a);
  }
  // nose: the bridge lines, the tip ball, the wings and the base
  {
    // the tip ball
    const tip: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.08) {
      const ang = Math.PI * u;
      tip.push([fcx - Math.cos(ang) * noseHW * 0.42, yNose - 0.012 * fh + Math.sin(ang) * noseHW * 0.22]);
    }
    paintStroke(data, w, h, tip, wContour * 0.85, INK, 0.65 * a);
    // the wings + base: out from the tip sides, around the nostrils, along
    // the base
    for (const s of [-1, 1] as const) {
      const wing: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.1) {
        const ang = Math.PI * 0.5 * u;
        wing.push([
          fcx + s * (noseHW * 0.42 + Math.sin(ang) * noseHW * 0.5),
          yNose - 0.012 * fh + (1 - Math.cos(ang)) * noseHW * 0.16,
        ]);
      }
      paintStroke(data, w, h, wing, wContour * 0.85, INK, 0.65 * a);
    }
    paintStroke(data, w, h, [[fcx - noseHW * 0.92, yNose + 0.008 * fh], [fcx + noseHW * 0.92, yNose + 0.008 * fh]], wGuide, INK, 0.55 * a);
  }
  // mouth: the full lip outlines — corners, the cupid's bow, the parting
  // line, the lower lip
  {
    const mw = mouthHW;
    // the upper lip: corner → bow peak → centre dip → bow peak → corner
    const upper: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw + 2 * mw * u;
      const bow = Math.abs(u - 0.5) < 0.22
        ? 0.006 * fh  // the dip between the bow peaks
        : 0.012 * fh * Math.sin(Math.PI * Math.min(1, Math.abs(u - 0.5) * 2.4));
      upper.push([x, yMouth - bow]);
    }
    paintStroke(data, w, h, upper, wContour * 0.95, INK, 0.9 * a);
    // the parting line
    const line: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.96 + 1.92 * mw * u;
      line.push([x, yMouth + 0.004 * fh * Math.sin(Math.PI * u)]);
    }
    paintStroke(data, w, h, line, wContour * 0.95, INK, 0.85 * a);
    // the lower lip: full curve from corner to corner
    const lower: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.9 + 1.8 * mw * u;
      lower.push([x, yMouth + 0.016 * fh * Math.sin(Math.PI * u)]);
    }
    paintStroke(data, w, h, lower, wContour * 0.9, INK, 0.7 * a);
  }
  // ears: TRACE the measured contour (v23) — the parse mask's own ear
  // segmentation, row by row. The INNER edge is the cheek crease (the
  // separation line the owner asked for); the OUTER edge is the helix.
  // Together they close the ear's shape, matching the photo because they
  // ARE the photo's measurement. No contour stored (no parse model) →
  // the parametric arc serves, flagged as an approximation.
  for (const s of [-1, 1] as const) {
    const { band, cheekAt } = earOf(s);
    if (!band || !cheekAt) continue;
    const poke = (band.poke ?? 0) * fh;
    const contour = band.contour;
    if (contour && contour.length >= 4) {
      // the ear's CLOSED loop hanging on the cheek line — the draftsman's
      // construction: down the inner edge (the crease, trimmed to the
      // cheek-adjacent core), around the lobe, up the outer edge (the
      // helix, from where it emerges from the hair), close at the
      // attachment. Measured row by row; bez-evaluated as one stroke
      const uu0 = contour[0][0], uu1 = contour[contour.length - 1][0];
      const uu = (t: number): number => (t - uu0) / Math.max(1e-6, uu1 - uu0);
      const creaseRows = contour.filter(([t]) => uu(t) >= 0.30 && uu(t) <= 0.88);
      const outerRows = contour.filter(([t]) => uu(t) >= 0.12);
      const loop: Pt[] = [
        ...creaseRows.map(([t, d0]) => [fcx + s * Math.abs(d0) * fh, yHairline + t * fh] as Pt),
        ...outerRows.slice().reverse().map(([t, , d1]) => [fcx + s * Math.abs(d1) * fh, yHairline + t * fh] as Pt),
      ];
      loop.push(loop[0]); // close
      paintStroke(data, w, h, smoothCurve(loop), wContour, INK, 0.9 * a);
      // the OUTER EDGE as its own confident stroke — the ear's boundary
      // against the hair is the line a viewer reads first; the closed
      // loop above encloses, this states the rim
      const rim: Pt[] = outerRows.map(([t, , d1]) => [fcx + s * Math.abs(d1) * fh, yHairline + t * fh]);
      paintStroke(data, w, h, smoothCurve(rim), wContour * 1.1, INK, 0.95 * a);
      // the inner anatomy (measured-span derived): the helix fold at 45%
      // of the span, the concha line deeper at 68%
      for (const [k, uuA, uuB, alpha] of [[0.45, 0.18, 0.72, 0.45], [0.68, 0.34, 0.6, 0.3]] as const) {
        const inner: Pt[] = [];
        for (let uu = uuA; uu <= uuB; uu += 0.04) {
          const t = uu0 + (uu1 - uu0) * uu;
          const row = contour.reduce((best, r) => (Math.abs(r[0] - t) < Math.abs(best[0] - t) ? r : best), contour[0]);
          const span = Math.abs(row[2]) - Math.abs(row[1]);
          inner.push([fcx + s * (Math.abs(row[1]) + span * k) * fh, yHairline + t * fh]);
        }
        paintStroke(data, w, h, smoothCurve(inner), wGuide, INK, alpha * a);
      }
      // the earring ring just below the contour's bottom rows
      if (band.earring) {
        const bt = contour[contour.length - 1][0];
        const ly = yHairline + (bt + 0.03) * fh;
        const lx = fcx + s * Math.abs(contour[contour.length - 1][1] + 0.01) * fh;
        const rr = Math.max(1.2, 0.012 * fh);
        const ring: Pt[] = [];
        for (let u = 0; u <= 1.0001; u += 0.08) {
          const ang = Math.PI * 2 * u;
          ring.push([lx + Math.cos(ang) * rr, ly + Math.sin(ang) * rr]);
        }
        paintStroke(data, w, h, ring, wGuide, INK, 0.8 * a);
      }
      continue;
    }
    // NO measured contour — the parametric approximation (flagged by the
    // lighter ink: an unverified guess, not a measurement)
    if (poke < 3) continue;
    const earPt = (u: number, k: number): Pt => {
      const t = band.top + (band.bot - band.top) * u;
      return [fcx + s * (cheekAt(t) + poke * k * Math.sin(Math.PI * u)), yHairline + t * fh];
    };
    const outer: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.03) outer.push(earPt(u, 1));
    paintStroke(data, w, h, outer, wContour, INK, 0.5 * a);
    const fold: Pt[] = [];
    for (let u = 0.18; u <= 0.8; u += 0.04) fold.push(earPt(u, 0.6));
    paintStroke(data, w, h, fold, wGuide, INK, 0.5 * a);
    if (band.earring) {
      const ly = yHairline + band.bot * fh + 0.014 * fh;
      const lx = fcx + s * (cheekAt(band.bot) + poke * 0.18);
      const rr = Math.max(1.2, 0.012 * fh);
      const ring: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.08) {
        const ang = Math.PI * 2 * u;
        ring.push([lx + Math.cos(ang) * rr, ly + Math.sin(ang) * rr]);
      }
      paintStroke(data, w, h, ring, wGuide, INK, 0.8 * a);
    }
  }
}

export { drawFaceOutline };
