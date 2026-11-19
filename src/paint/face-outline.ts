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
  /** the hair-flow field (per-cell angle, radians) — the line art's
   *  interior hair strands follow it so the curtains read as MASS */
  flow?: { fcell: number; fcols: number; frows: number; flow: number[] };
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
  // the FACE CONTOUR = the FULL smooth cheek (the draftsman's line: the
  // face's own contour, hair drawn separately as mass lines on top). The
  // v24 visible-skin-span experiment drew the face narrowed by the hair
  // curtains — the cold review judged it 15-20% narrow (a face line is
  // the FACE, not the hair's coverage).
  const faceSpanAt = (s: 1 | -1) => (t: number): number => {
    const { cheekAt } = earOf(s);
    return cheekAt ? cheekAt(t) : g.faceHalfAt(yHairline + t * fh, s);
  };
  // the FACE LINE as ONE closed stroke: down the left cheek, around the
  // chin arc, up the right cheek — no 6-o'clock gap (the separate chin
  // arc left the jaw open). The JAW TAPER: below t≈0.70 the measured rows
  // read the NECK (constant widths down the neck — the render paints
  // those as the neck strip), but a 线稿 face outline curves inward to
  // the chin tip. The CHIN ROW follows the canon third off the measured
  // mouth row: mouth + 0.13·faceH (the cold review measured the drawn
  // chin a near-double length because the contour ran to the box bottom).
  const chinT = Math.min(0.95, spec.rowRatios.mouth + 0.13);
  // the face line starts BELOW the fringe (t≈0.30): the hair-covered
  // upper face edge is implied by the hair lines, not drawn — the hard
  // upper segment read as a slash across the temples (the cold review)
  const faceStart = 0.30;
  const halfAt = (s: 1 | -1) => (t: number): number => {
    let half = faceSpanAt(s)(t);
    if (t > 0.70) {
      const v0 = faceSpanAt(s)(0.70);
      const u = (t - 0.70) / Math.max(1e-6, chinT - 0.70);
      half = v0 + (0.12 - v0) * u * u;
    }
    return half;
  };
  {
    const left: Pt[] = [];
    for (let t = faceStart; t <= chinT; t += 0.006) {
      left.push([fcx - halfAt(-1)(t), yHairline + t * fh]);
    }
    // the chin arc across the tip
    const right: Pt[] = [];
    for (let t = chinT; t >= faceStart; t -= 0.006) {
      right.push([fcx + halfAt(1)(t), yHairline + t * fh]);
    }
    const tipL = left[left.length - 1];
    // `right` runs chin → temple (t descending), so its CHIN tip is the
    // FIRST point — the last element is the temple, and closing the arc to
    // it dragged a diagonal across the whole face (the slash, every round)
    const tipR = right[0];
    const arc: Pt[] = [];
    for (let u = 0.02; u <= 0.98; u += 0.03) {
      const mx = tipL[0] + (tipR[0] - tipL[0]) * u;
      const my = tipL[1] + (tipR[1] - tipL[1]) * u;
      arc.push([mx, my + 0.018 * faceH * Math.sin(Math.PI * u)]);
    }
    const all = smoothCurve([...left, ...arc, ...right]);
    paintStroke(data, w, h, all, wContour, INK, 0.8 * a);
    if (process.env.FACE_DUMP === '1') {
      const dump = (name: string, pts: Pt[]) =>
        console.log(name, pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 24)) === 0).map((p) => `(${p[0].toFixed(0)},${p[1].toFixed(0)})`).join(' '));
      dump('L', left); dump('ARC', arc); dump('R', right);
      dump('ALL', all);
    }
  }
  if (process.env.FACE_ONLY === '1') return;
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
    paintStroke(data, w, h, pts, wContour, INK, (process.env.NO_HAIR ? 0 : 0.8) * a);
  }
  // the hair INTERIOR strands (the mass lines): the empty band between the
  // face contour and the hair outline read as a slash across the face —
  // a 线稿 draws hair as flowing strokes; the fit's flow field gives the
  // per-cell direction, the strands walk it from the part down both sides
  if (spec.flow?.flow?.length && process.env.NO_FLOW !== '1') {
    const { fcell, fcols, frows, flow } = spec.flow;
    const angleAt = (x: number, y: number): number => {
      const cx = Math.min(fcols - 1, Math.max(0, Math.floor(x / fcell)));
      const cy = Math.min(frows - 1, Math.max(0, Math.floor(y / fcell)));
      return flow[cy * fcols + cx] ?? Math.PI / 2;
    };
    for (const side of [-1, 1] as const) {
      // the strands start just OUTSIDE the face line and walk with the
      // flow field, filling the curtain band between the face contour and
      // the hair outline — without them the face line floats as a slash
      // in empty space
      for (const startT of [0.10, 0.24, 0.38]) {
        // the strands start just OUTSIDE the face line (the curtain edge
        // + a few px) at three heights and walk DOWN with the flow field
        // (the angle already encodes the outward direction — no side flip;
        // the un-flipped left strands walked INTO the face = the slash)
        const x0 = fcx + side * (faceSpanAt(side)(startT) + fh * 0.05);
        let x = x0;
        let y = yHairline + startT * fh;
        const strand: Pt[] = [[x, y]];
        for (let step = 0; step < 30; step++) {
          const a = angleAt(Math.min(w - 2, Math.max(2, x)), Math.min(h - 2, Math.max(2, y)));
          x += Math.cos(a) * fh * 0.05;
          y += Math.abs(Math.sin(a)) * fh * 0.05 + fh * 0.01;
          if (x < 4 || x > w - 4 || y > h - 4 || Math.abs(x - fcx) < faceSpanAt(side)(Math.min(chinT - 0.02, (y - yHairline) / fh)) + 1) break;
          strand.push([x, y]);
        }
        if (strand.length >= 4) paintStroke(data, w, h, smoothCurve(strand), wGuide, INK, 0.3 * a);
      }
    }
  }
  // the hairline sweep (the measured fringe/part contour) — broken into
  // segments wherever the sweep jumps (the arch opening is not a line)
  if (g.hairlineYAt) {
    let seg: Pt[] = [];
    // fragments of 2-3 columns read as stray ticks (the right temple) —
    // a sweep stroke needs a handful of measured columns to be a LINE
    const flush = () => { if (seg.length > 3) paintStroke(data, w, h, smoothCurve(seg), wGuide, INK, (process.env.NO_SWEEP ? 0 : 0.35) * a); seg = []; };
    for (let x = 0; x <= w; x += Math.max(1, Math.round(w / 160))) {
      const y = g.hairlineYAt(x);
      const t = (y - yHairline) / fh;
      // the sweep lives OUTSIDE the face span: at the columns over the
      // brows/eyes the first skin row is BELOW the brow (the measured
      // descent ran the line through the right brow/eye to the chin — the
      // slash). Inside the face the sweep stops — the brow region is not
      // hair.
      const side = x < fcx ? -1 : 1;
      // faceSpanAt already returns PIXELS (splineHalfAt · maxHalf) — the
      // stray × faceH made the threshold ~490× too wide and silenced the
      // sweep entirely
      if (Math.abs(x - fcx) < faceSpanAt(side)(Math.min(chinT - 0.02, Math.max(0, t))) + 2) { flush(); continue; }
      if (t >= 0.42 || y <= yHairline + 0.001 * fh) { flush(); continue; }
      if (seg.length && Math.abs(y - seg[seg.length - 1][1]) > 0.08 * fh) flush();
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
    // the brow as a TAPERED hair flow (the cold review: the closed
    // blade-with-a-horizontal-baseline read wrong — the reference brow is
    // a tapered arc with no hard lower edge): the top arch carries the
    // ink, a SHORT softer under-stroke only over the middle third
    const arch: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = box.x0 + bw * u;
      const lift = Math.sin(Math.PI * Math.min(1, u * 1.15)) * bh * 0.85;
      arch.push([x, box.bot - bh * 0.25 - lift]);
    }
    paintStroke(data, w, h, smoothCurve(arch), wContour * 1.05, INK, 0.9 * a);
    const under: Pt[] = [];
    for (let u = 0.3; u <= 0.72; u += 0.05) {
      const x = box.x0 + bw * u;
      under.push([x, box.bot - bh * 0.12 * Math.sin(Math.PI * Math.min(1, u * 0.9 + 0.1))]);
    }
    paintStroke(data, w, h, under, wGuide, INK, 0.4 * a);
    // two brow hairs along the arch
    for (const hu of [0.35, 0.55]) {
      const x = box.x0 + bw * hu;
      const y = box.bot - bh * 0.25 - Math.sin(Math.PI * Math.min(1, hu * 1.15)) * bh * 0.85;
      paintStroke(data, w, h, [[x, y + bh * 0.3], [x + bw * 0.05, y - bh * 0.15]], wGuide, INK, 0.35 * a);
    }
  }
  // eyes: the complete eye per side — lids FIRST (their curve defines the
  // eye opening), then the iris/pupil CLIPPED to the opening (the
  // reference's iris top hides under the upper lid — a full circle
  // piercing the lid read as a glass bead), then the double-lid fold
  // hugging the lid
  for (const s of [-1, 1] as const) {
    const cy = s < 0 ? g.eyeYL : g.eyeYR;
    const cx = fcx + s * eyeDX;
    const hw = eyeHW, hh = eyeHW * 0.62;
    // lids: the inner corner lower, the outer corner lifted (canon: 外角
    // 上扬). The sweep is MIRRORED per side — `cx + s·hw·0.95·(1−1.9u)`
    // walks the nose-side corner to the temple-side corner; the
    // un-mirrored form drew the left eye's lids sweeping INTO the face
    // centre (the owner's separated-iris bug)
    const uLid: Pt[] = [], dLid: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = cx + s * hw * 0.95 * (1 - 1.9 * u);
      const dome = Math.sin(Math.PI * u);
      uLid.push([x, cy - dome * hh * (0.75 + 0.55 * u) - hh * 0.06]);
      dLid.push([x, cy + dome * hh * (0.55 + 0.3 * (1 - u))]);
    }
    // the opening's upper bound at a given x (from the upper-lid points)
    const lidYAt = (x: number): number => {
      const u = (x - (cx + s * hw * 0.95)) / (-1.9 * hw * 0.95 * s);
      const uu = Math.min(1, Math.max(0, u));
      const dome = Math.sin(Math.PI * uu);
      return cy - dome * hh * (0.75 + 0.55 * uu) - hh * 0.06 + hh * 0.18;
    };
    // iris + pupil, clipped
    const ir = hh * 1.15;
    const iris: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.04) {
      const ang = Math.PI * 2 * u;
      const px = cx + Math.cos(ang) * ir;
      const py = cy - hh * 0.1 + Math.sin(ang) * ir;
      if (py < lidYAt(px)) continue; // hidden under the lid
      iris.push([px, py]);
    }
    paintStroke(data, w, h, iris, wGuide, INK, 0.7 * a);
    const pupil: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.08) {
      const ang = Math.PI * 2 * u;
      const px = cx + Math.cos(ang) * ir * 0.42;
      const py = cy - hh * 0.1 + Math.sin(ang) * ir * 0.42;
      if (py < lidYAt(px)) continue;
      pupil.push([px, py]);
    }
    paintStroke(data, w, h, pupil, wGuide, INK, 0.8 * a);
    paintStroke(data, w, h, uLid, wContour * 1.15, INK, 0.95 * a);
    paintStroke(data, w, h, dLid, wContour * 0.9, INK, 0.7 * a);
    // the double-lid fold hugging the upper lid (mirrored sweep)
    const fold: Pt[] = [];
    for (let u = 0.12; u <= 0.9; u += 0.05) {
      const x = cx + s * hw * 0.85 * (1 - 2 * u);
      const dome = Math.sin(Math.PI * u);
      fold.push([x, cy - dome * hh * 0.55 - hh * 0.26]);
    }
    paintStroke(data, w, h, fold, wGuide, INK, 0.5 * a);
  }
  // nose: MINIMAL front-view lines (the cold review: the long wing arcs +
  // the straight base read as a moustache) — one gentle U under the tip
  // and two small nostril arcs, nothing else
  {
    const under: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.06) {
      const ang = Math.PI * u;
      under.push([fcx - Math.cos(ang) * noseHW * 0.55, yNose + 0.006 * fh + Math.sin(ang) * noseHW * 0.14]);
    }
    paintStroke(data, w, h, smoothCurve(under), wContour * 0.8, INK, 0.6 * a);
    for (const s of [-1, 1] as const) {
      const nostril: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.12) {
        const ang = Math.PI * (0.15 + 0.55 * u);
        nostril.push([fcx + s * (noseHW * 0.58 + Math.cos(ang) * noseHW * 0.1), yNose + 0.002 * fh + Math.sin(ang) * noseHW * 0.16]);
      }
      paintStroke(data, w, h, nostril, wGuide, INK, 0.5 * a);
    }
  }
  // mouth: the full lip outlines — the corners LIFT (the reference's
  // gentle smile), the cupid's bow above, the parting line, the lower lip
  // narrower than the parting (the cold review: the full-width symmetric
  // lens read as a fish)
  {
    const mw = mouthHW;
    const lift = 0.008 * fh;
    const upper: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw + 2 * mw * u;
      const bow = Math.abs(u - 0.5) < 0.22
        ? 0.006 * fh
        : 0.012 * fh * Math.sin(Math.PI * Math.min(1, Math.abs(u - 0.5) * 2.4));
      upper.push([x, yMouth - bow]);
    }
    paintStroke(data, w, h, upper, wContour * 0.95, INK, 0.9 * a);
    const line: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.96 + 1.92 * mw * u;
      line.push([x, yMouth + 0.004 * fh * Math.sin(Math.PI * u) - lift * Math.pow(Math.abs(u - 0.5) * 2, 2.2)]);
    }
    paintStroke(data, w, h, line, wContour * 0.95, INK, 0.85 * a);
    const lower: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.72 + 1.44 * mw * u;
      lower.push([x, yMouth + 0.014 * fh * Math.sin(Math.PI * Math.min(1, u * 1.08)) + lift * Math.pow(Math.abs(u - 0.5) * 2, 2.2)]);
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
      // the earring ON the lobe (the cold review: the floating ring below
      // the contour detached from the ear — the reference's stud sits on
      // the lobe's lower edge, touching the ear shape)
      if (band.earring) {
        const bt = contour[contour.length - 1][0];
        const ly = yHairline + (bt - 0.012) * fh;
        const lx = fcx + s * Math.abs((contour[contour.length - 1][1] + contour[contour.length - 1][2]) / 2) * fh;
        const rr = Math.max(1.2, 0.011 * fh);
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
