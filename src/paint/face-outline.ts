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
  /** the owner's hand-drawn corrections (v27): everything TRACED from
   *  the owner-fixes layer as canvas fractions. faceTopF/faceBotF: the
   *  drawn face span; rows: [tF, halfFw] its outline (the hairline arch
   *  included); earRowsL/R: [yF, outerFw, innerFw]; hairRows: [yF, xlFw,
   *  xrFw] the drawn hair/body silhouette; neckRows: [yF, xlFw, xrFw]
   *  the drawn neck lines; tracedStrokes: [xFw, yFh] generic chains
   *  (necklace, shoulders, waves). When present they ARE the face line,
   *  ears, hair, neck and figure details — the owner outranks every
   *  model. The FEATURES (brow/eye/nose/mouth) stay on the measured
   *  photo rows */
  ownerFace?: {
    faceTopF: number; faceBotF: number;
    rows: Array<[number, number]>;
    earRowsL?: Array<[number, number, number]>; earRowsR?: Array<[number, number, number]>;
    hairRows?: Array<[number, number, number]>;
    neckRows?: Array<[number, number, number]>;
    tracedStrokes?: Array<Array<[number, number]>>;
  };
  /** per-eye horizontal nudge (faceH fractions) */
  eyeDxOffL?: number;
  eyeDxOffR?: number;
  paper: [number, number, number];
  /** the hair-flow field (per-cell angle, radians) — the line art's
   *  interior hair strands follow it so the curtains read as MASS */
  flow?: { fcell: number; fcols: number; frows: number; flow: number[] };
  /** explicit hairline row (canvas px) — the full-photo render space
   *  anchors the head box to the photo, not the canvas bottom */
  yHairlinePx?: number;
  centerXPx?: number;
  /** Measured crown row and last reference row for the extrapolated curtains. */
  hairBoundsPx?: { top: number; bottom: number };
  /** the ink strength multiplier (layer opacity serves the A/B too) */
  alpha?: number;
  /** the light construction guides (centre + feature rows) — opt-IN:
   *  a 线稿 is clean contours; the guides clutter unless asked for */
  guides?: boolean;
}

const INK: [number, number, number] = [46, 42, 38]; // graphite

function drawFaceOutline(data: Uint8ClampedArray, w: number, h: number, spec: FaceOutlineSpec): void {
  const faceH = h * spec.faceH;
  // the hair tables are LINE-ART presentation here: trim the crop-end
  // ~0 tail (the falling curtains must not taper to the centre) and round
  // the head (leading ~0 anchors drew a floating rectangle above the
  // crown). The planner + render read the untrimmed measured truth
  const shapeHair = (tbl: Array<[number, number]> | undefined): Array<[number, number]> | undefined => {
    if (!tbl) return tbl;
    let lastI = tbl.length - 1;
    while (lastI > 0 && tbl[lastI][1] < 0.25) lastI--;
    const tail = tbl.slice(0, lastI + 1);
    return tail[0][1] < 0.15 ? [[+(tail[0][0] - 0.06).toFixed(3), 0], ...tail] : tail;
  };
  const g: Geom = buildGeom(w, h, 0, spec.faceH, {
    yHairlinePx: spec.yHairlinePx, centerXPx: spec.centerXPx,
    eyeDxOff: { left: spec.eyeDxOffL, right: spec.eyeDxOffR },
    rows: spec.rowRatios, eyeOffset: spec.eyeOffset,
    outline: spec.outlineAnchors, outlineL: spec.outlineLAnchors, outlineR: spec.outlineRAnchors,
    hairlineCols: spec.hairlineCols, hairHalf: shapeHair(spec.hairAnchors), hairHalfL: shapeHair(spec.hairLAnchors), hairHalfR: shapeHair(spec.hairRAnchors),
    earBand: spec.earBand, earBands: spec.earBands, browShape: spec.browShape,
  });
  const { fcx, maxHalf, yHairline, faceH: fh, yBrow, yEyes, yNose, yMouth, yChin, eyeDX, eyeDXL, eyeDXR, eyeHW, noseHW, mouthHW } = g;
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
  const own = process.env.NO_OWNER === '1' ? undefined : spec.ownerFace;
  // the traced silhouette: linear interp over the drawn rows — dense
  // (3px steps) and the stroke's bezier pass smooths the pen facets
  const rowHalfAt = own
    ? (t: number): number => {
        const rows = own.rows;
        if (t <= rows[0][0]) return rows[0][1];
        const last = rows[rows.length - 1];
        if (t >= last[0]) return last[1];
        let i = 0;
        while (i < rows.length - 1 && rows[i + 1][0] < t) i++;
        const u = (t - rows[i][0]) / Math.max(1e-6, rows[i + 1][0] - rows[i][0]);
        return rows[i][1] + (rows[i + 1][1] - rows[i][1]) * u;
      }
    : null;
  const faceSpanAt = (s: 1 | -1) => (t: number): number => {
    // the OWNER'S traced outline outranks the measured spline (v26)
    if (own && rowHalfAt) return rowHalfAt(t) * w; // rows half is a W fraction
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
  const chinT = own
    ? own.rows[own.rows.length - 1][0]
    : Math.min(0.95, spec.rowRatios.mouth + 0.13);
  // the face line starts BELOW the fringe (t≈0.30): the hair-covered
  // upper face edge is implied by the hair lines, not drawn — the hard
  // upper segment read as a slash across the temples (the cold review)
  // the traced rows span the DRAWN face (faceTopF..faceBotF), not the
  // photo box — row y follows the trace under the owner's hand
  const faceStart = own ? own.rows[0][0] : 0.30;
  const ownTopY = own ? own.faceTopF * h : 0;
  const ownSpanY = own ? (own.faceBotF - own.faceTopF) * h : 0;
  const rowYAt = (t: number): number => (own ? ownTopY + t * ownSpanY : yHairline + t * fh);
  const halfAt = (s: 1 | -1) => (t: number): number => {
    let half = faceSpanAt(s)(t);
    // the owner's oval tapers to its own chin — the neck-row taper
    // heuristic serves only the measured spline
    if (!own && t > 0.70) {
      const v0 = faceSpanAt(s)(0.70);
      const u = (t - 0.70) / Math.max(1e-6, chinT - 0.70);
      half = v0 + (0.12 - v0) * u * u;
    }
    return half;
  };
  {
    // the jaw lines stop at t=0.86 and a HALF-ELLIPSE cap closes the
    // chin — the old 10px chord + 5px arc packed three curves into a
    // pixel-wide cluster that read as a hook past the tip. The OWNER'S
    // oval IS an ellipse: it closes to a point at chinT by itself
    const capT = own ? chinT : 0.86;
    const left: Pt[] = [];
    for (let t = faceStart; t <= capT; t += 0.006) {
      left.push([fcx - halfAt(-1)(t), rowYAt(t)]);
    }
    const right: Pt[] = [];
    for (let t = capT; t >= faceStart; t -= 0.006) {
      right.push([fcx + halfAt(1)(t), rowYAt(t)]);
    }
    const capY = rowYAt(capT);
    const capH = (chinT - capT) * fh + 0.012 * faceH;
    // each jaw keeps its OWN width into the cap — one shared width left a
    // step where the wider jaw met the narrower cap (cold review 5). The
    // cos form gives vertical tangents at both ends
    const capWL = halfAt(-1)(capT), capWR = halfAt(1)(capT);
    const arc: Pt[] = [];
    if (own) {
      // the traced rows stop at the drawn tip's measurable width — close
      // the chin to a POINT past the last row (rows narrower than the
      // scan's 12px floor were dropped, and an open bottom got closed by
      // the bezier as a straight chord)
      arc.push([fcx, yHairline + chinT * fh + 0.012 * fh]);
    } else {
      for (let u = 0; u <= 1.0001; u += 0.03) {
        const off = (capWR - capWL) / 2 - ((capWR + capWL) / 2) * Math.cos(Math.PI * u);
        arc.push([fcx + off, capY + capH * Math.sin(Math.PI * u)]);
      }
    }
    // dense through-fit (no thinning): the jaw→cap corners are where the
    // bezier overshoots — thinning let the control tangents swing wide
    const all = bezEval(bezThrough([...left, ...arc, ...right]), 14);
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
  const hairTopY = Math.max(2, spec.hairBoundsPx?.top ?? 2);
  const hairBottomY = Math.min(h - 1, spec.hairBoundsPx?.bottom ?? h - 1);
  // below the PHOTO chin row g.halfAt hard-returns 0 (splineHalf's
  // t>=1 convention — and g.yChin is the CANVAS bottom in this space,
  // useless as the gate): the falling curtains hold their width at the
  // chin row themselves (both the curtain and the locks read this)
  const chinRow = yHairline + fh;
  const holdY = Math.min(hairBottomY - 1, chinRow - 1);
  const holdL = g.halfAt(holdY, -1), holdR = g.halfAt(holdY, 1);
  // v27: the DRAWN hair/body silhouette — three strokes (left fall, top
  // chord, right fall) tracing the owner's outline directly
  if (own?.hairRows?.length && process.env.NO_CURTAIN !== '1') {
    const hr = own.hairRows;
    const leftPts: Pt[] = hr.map(([yF, xlF]) => [xlF * w, yF * h] as Pt);
    const rightPts: Pt[] = hr.map(([yF, , xrF]) => [xrF * w, yF * h] as Pt);
    const topChord: Pt[] = [[hr[0][1] * w, hr[0][0] * h], [hr[0][2] * w, hr[0][0] * h]];
    const inkA = (process.env.NO_HAIR ? 0 : 0.8) * a;
    paintStroke(data, w, h, smoothCurve(leftPts), wContour, INK, inkA);
    paintStroke(data, w, h, rightPts, wContour, INK, inkA);
    paintStroke(data, w, h, topChord, wContour, INK, inkA);
  } else if (process.env.NO_CURTAIN !== '1') {
    // the side strokes run from the canvas bottom UP to where the hair
    // actually starts (the table's first anchor = the dome tip, half 0 —
    // in the full-photo space the old canvas-top cap collapsed to a nub
    // at the centre); the cap connects the two tops over the tip
    const step = Math.max(1, Math.round(fh / 90));
    const hairTop = (s: 1 | -1): { y: number; x: number } => {
      for (let y = hairTopY; y <= hairBottomY; y++) {
        const half = g.halfAt(y, s);
        if (half >= 1.5) return { y, x: fcx + s * half };
      }
      return { y: hairTopY, x: fcx };
    };
    const topL = hairTop(-1), topR = hairTop(1);
    const pts: Pt[] = [];
    for (let y = hairBottomY; y > topL.y; y -= step) pts.push([fcx - (y >= chinRow ? holdL : g.halfAt(y, -1)), y]);
    const rise = spec.hairBoundsPx ? Math.min(topL.y, topR.y) - hairTopY : 0.06 * fh;
    for (let u = 0; u <= 1.0001; u += 0.04) {
      const x = topL.x + (topR.x - topL.x) * u;
      const yBase = topL.y + (topR.y - topL.y) * u;
      pts.push([x, yBase - rise * Math.sin(Math.PI * u)]);
    }
    for (let y = topR.y; y < hairBottomY; y += step) pts.push([fcx + (y >= chinRow ? holdR : g.halfAt(y, 1)), y]);
    paintStroke(data, w, h, pts, wContour, INK, (process.env.NO_HAIR ? 0 : 0.8) * a);
  }
  // the hair INTERIOR strands (the mass lines): the empty band between the
  // face contour and the hair outline read as a slash across the face —
  // a 线稿 draws hair as flowing strokes; the fit's flow field gives the
  // per-cell direction, the strands walk it from the part down both sides
  if (spec.flow?.flow?.length && !own && process.env.NO_FLOW !== '1') {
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
          if (x < 4 || x > w - 4 || y > hairBottomY - 3 || Math.abs(x - fcx) < faceSpanAt(side)(Math.min(chinT - 0.02, (y - yHairline) / fh)) + 1) break;
          strand.push([x, y]);
        }
        if (strand.length >= 4) paintStroke(data, w, h, smoothCurve(strand), wGuide, INK, 0.3 * a);
      }
    }
  }
  // the HAIRLINE as the draftsman draws it: ONE arch from the left face
  // line's top over the exposed forehead to the right face line's top,
  // plus the middle-part line down from the crown. (The measured sweep
  // contour was killed by BOTH cold reviews — it lives outside the face
  // span but visually it slashed the forehead; the reference's hairline
  // is a clean arch with a centre part.)
  {
    const apexT = 0.13;
    // a half-cosine dome: vertical tangent where it meets the face line's
    // tops, smooth apex under the part (the linear tent kinked). Under
    // the owner's trace the drawn hairline arch IS the face line's top
    // (the traced rows include it) — the parametric dome is skipped and
    // the part line ends at the drawn hairline apex
    const endY = yHairline + faceStart * fh;
    const apexY = own ? own.faceTopF * h : yHairline + apexT * fh;
    const W = halfAt(-1)(faceStart) * 0.985; // the ends tuck just INSIDE the face line
    const H = endY - apexY;
    const arch: Pt[] = [];
    // ONE path: left end → apex → right end (a v=1→0→1 split drew the
    // apex twice with a full-width jump the bezier straightened into a
    // horizontal slash across the brow region)
    for (let v = 1; v >= -0.0001; v -= 0.04) arch.push([fcx - W * v, endY - H * Math.cos(Math.PI * v / 2)]);
    for (let v = 0; v <= 1.0001; v += 0.04) arch.push([fcx + W * v, endY - H * Math.cos(Math.PI * v / 2)]);
    if (!own) paintStroke(data, w, h, smoothCurve(arch), wContour * 0.9, INK, 0.55 * a);
    // the middle part: crown apex down to the hairline apex
    const part: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      part.push([fcx + 0.007 * fh * Math.sin(Math.PI * u), hairTopY + (apexY - hairTopY) * u]);
    }
    if (process.env.NO_PART !== '1') paintStroke(data, w, h, smoothCurve(part), wGuide, INK, 0.32 * a);
    // the curtain INTERIOR locks: a couple of long S-waves per side in
    // the band between the face line and the silhouette — the smooth
    // symmetric helmet read as a wig (cold review 7)
    for (const side of [-1, 1] as const) {
      if (own) break; // the drawn waves come through the traced strokes; parametric locks on traced geometry zigzag
      for (const [k, phase] of [[0.45, 0.9], [0.72, 2.2]] as const) {
        const lock: Pt[] = [];
        for (let y = hairTopY + 68; y <= hairBottomY - 11; y += 6) {
          const t = Math.min(chinT - 0.02, (y - yHairline) / fh);
          const face = faceSpanAt(side)(t);
          const hair = y >= chinRow ? (side < 0 ? holdL : holdR) : g.halfAt(y, side);
          const band = hair - face;
          if (band < 26) continue; // no curtain band at this row
          const x = fcx + side * (face + band * k + 11 * Math.sin(y / 34 + phase));
          if (x < 6 || x > w - 6) continue;
          lock.push([x, y]);
        }
        if (lock.length > 8 && process.env.NO_LOCKS !== '1') paintStroke(data, w, h, smoothCurve(lock), wGuide * 0.9, INK, 0.28 * a);
      }
    }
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
      // lower + flatter: the tall arch above a big gap read as a
      // surprised brow (cold review 7 — the reference brow hugs the eye
      // socket, gently arched)
      const lift = Math.sin(Math.PI * Math.min(1, u * 1.15)) * bh * 0.6;
      arch.push([x, box.bot - bh * 0.18 - lift]);
    }
    paintStroke(data, w, h, smoothCurve(arch), wContour * 1.05, INK, 0.9 * a);
    // ONE tapered arch only: the under-stroke read as a detached gray
    // residue and the hair strokes as grass ticks (the cold review)
  }
  // eyes: the complete eye per side — lids FIRST (their curve defines the
  // eye opening), then the iris/pupil CLIPPED to the opening (the
  // reference's iris top hides under the upper lid — a full circle
  // piercing the lid read as a glass bead), then the double-lid fold
  // hugging the lid
  for (const s of [-1, 1] as const) {
    const cy = s < 0 ? g.eyeYL : g.eyeYR;
    const cx = fcx + s * (s < 0 ? eyeDXL : eyeDXR);
    // the owner (round 7): the measured eyes read small — 12% up
    const hw = eyeHW * 1.12, hh = hw * 0.62;
    // lids: the inner corner lower, the outer corner lifted (canon: 外角
    // 上扬). The sweep is MIRRORED per side — `cx + s·hw·0.95·(1−1.9u)`
    // walks the nose-side corner to the temple-side corner; the
    // un-mirrored form drew the left eye's lids sweeping INTO the face
    // centre (the owner's separated-iris bug)
    const uLid: Pt[] = [], dLid: Pt[] = [];
    // the opening's height ratio ~0.42 (the tall 2.3·hh opening read as a
    // rounded television screen around the iris, cold review 5)
    for (let u = 0.02; u <= 0.98; u += 0.05) {
      const x = cx + s * hw * 0.95 * (1 - 1.9 * u);
      const dome = Math.sin(Math.PI * u);
      uLid.push([x, cy - dome * hh * (0.6 + 0.3 * u) - hh * 0.06]);
      // the lower lash line: only the OUTER two thirds state themselves —
      // a full-width shallow arc read as a straight diameter slicing the
      // iris. u=0 is the OUTER corner on both sides (the sweep is mirrored)
      if (u <= 0.66) dLid.push([x, cy + dome * hh * (0.55 + 0.25 * (1 - u))]);
    }
    // the opening's upper bound at a given x (from the upper-lid points)
    const lidUAt = (x: number): number => {
      const u = (x - (cx + s * hw * 0.95)) / (-1.9 * hw * 0.95 * s);
      return Math.min(1, Math.max(0, u));
    };
    const lidYAt = (x: number): number => {
      const uu = lidUAt(x);
      return cy - Math.sin(Math.PI * uu) * hh * (0.6 + 0.3 * uu) - hh * 0.06 + hh * 0.12;
    };
    // iris + pupil: hidden under the upper lid AND open at the bottom —
    // and stroked as SEPARATE visible runs: connecting across the skipped
    // spans drew a chord through the ring (the "rectangles" of review 7)
    // the iris grows with the eye AND a step of its own (round 7)
    const ir = hh * 1.05;
    const icY = cy - hh * 0.16;
    const visibleRuns = (radius: number, sinCut: number): Pt[][] => {
      const runs: Pt[][] = [];
      let seg: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.02) {
        const ang = Math.PI * 2 * u;
        const px = cx + Math.cos(ang) * radius;
        const py = icY + Math.sin(ang) * radius;
        if (py >= lidYAt(px) && Math.sin(ang) <= sinCut) seg.push([px, py]);
        else if (seg.length) { runs.push(seg); seg = []; }
      }
      if (seg.length) runs.push(seg);
      return runs;
    };
    for (const run of visibleRuns(ir, 0.5)) paintStroke(data, w, h, run, wGuide, INK, 0.7 * a);
    for (const run of visibleRuns(ir * 0.42, 0.62)) paintStroke(data, w, h, run, wGuide, INK, 0.8 * a);
    paintStroke(data, w, h, uLid, wContour * 1.15, INK, 0.95 * a);
    paintStroke(data, w, h, dLid, wContour * 0.9, INK, 0.7 * a);
    // the double-lid fold hugging the upper lid (mirrored sweep) —
    // SHORT: a full-width parallel arc stacked the lid lines into scribble
    const fold: Pt[] = [];
    // SHORT and hugging: a long floating fold above the lid read as a
    // stray line (cold review 7's "游离短横线" around the eyes)
    for (let u = 0.26; u <= 0.76; u += 0.05) {
      const x = cx + s * hw * 0.85 * (1 - 2 * u);
      const dome = Math.sin(Math.PI * u);
      fold.push([x, cy - dome * hh * 0.42 - hh * 0.44]);
    }
    paintStroke(data, w, h, fold, wGuide, INK, 0.38 * a);
  }
  // nose: the slender bridge the reference shows (one gentle line from
  // between the brows fading toward the tip), the tip U, two small
  // nostril arcs. (The cold review: nose ABSENT — the minimal variant
  // read as nothing at all; earlier, long wing arcs read as a moustache.)
  {
    const bridge: Pt[] = [];
    // reaching the tip U — the 16% gap above it read as a floating
    // stray line (cold review 5: "悬空断线")
    for (let u = 0; u <= 1.0001; u += 0.06) {
      // a SHORT bridge segment landing on the tip — the brow-to-nose-base
      // run read as a sky-piercing line a whole eye-height too long
      // (cold review 7)
      bridge.push([fcx, yNose - 0.11 * fh + u * 0.1 * fh]);
    }
    paintStroke(data, w, h, smoothCurve(bridge), wGuide * 0.9, INK, 0.4 * a);
    const under: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.06) {
      const ang = Math.PI * u;
      under.push([fcx - Math.cos(ang) * noseHW * 0.55, yNose + 0.006 * fh + Math.sin(ang) * noseHW * 0.14]);
    }
    paintStroke(data, w, h, smoothCurve(under), wContour * 0.8, INK, 0.7 * a);
    for (const s of [-1, 1] as const) {
      const nostril: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.12) {
        const ang = Math.PI * (0.15 + 0.55 * u);
        nostril.push([fcx + s * (noseHW * 0.58 + Math.cos(ang) * noseHW * 0.1), yNose + 0.002 * fh + Math.sin(ang) * noseHW * 0.16]);
      }
      paintStroke(data, w, h, nostril, wGuide, INK, 0.6 * a);
    }
  }
  // mouth: the full lip outlines — the corners LIFT (the reference's
  // gentle smile), the cupid's bow above, the parting line, the lower lip
  // narrower than the parting (the cold review: the full-width symmetric
  // lens read as a fish)
  {
    // the owner (round 7): the mouth reads small — 18% up
    const mw = mouthHW * 1.18;
    // THREE lines, each a single smooth curve, each ending at a different
    // width — the old corner terms (abs-power lifts over mismatched
    // widths) crossed each other and knotted both corners (cold review 5)
    const upper: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.92 + 1.84 * mw * u;
      // the cupid's bow: one smooth swell with a philtrum dip — no
      // piecewise switch (the switch put two SPIKES on the lip line)
      const bow = 0.018 * fh * Math.pow(Math.sin(Math.PI * u), 1.2) * (1 - 0.5 * Math.exp(-Math.pow((u - 0.5) / 0.13, 2)));
      upper.push([x, yMouth - 0.007 * fh - bow]);
    }
    paintStroke(data, w, h, smoothCurve(upper), wContour * 0.95, INK, 0.9 * a);
    const line: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.98 + 1.96 * mw * u;
      // mid dips a hair, the corners lift (the reference's gentle smile)
      line.push([x, yMouth + 0.007 * fh * Math.sin(Math.PI * u) - 0.006 * fh * Math.pow(Math.abs(u - 0.5) * 2, 6)]);
    }
    paintStroke(data, w, h, line, wContour * 0.95, INK, 0.85 * a);
    const lower: Pt[] = [];
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = fcx - mw * 0.74 + 1.48 * mw * u;
      lower.push([x, yMouth + 0.006 * fh + 0.027 * fh * Math.pow(Math.sin(Math.PI * u), 1.1)]);
    }
    paintStroke(data, w, h, smoothCurve(lower), wContour * 0.9, INK, 0.7 * a);
  }
  // ears: the reference tucks them against the face side — hair covers
  // the top-back, what shows is the helix rim + the lobe with its stud.
  // The measured parse contour (v23) put whole elf ears floating in the
  // hair curtain (both cold reviews) — the ear is now BUILT on the face
  // line: its inner edge rides the cheek (the separation the owner asked
  // for), the rim bulges out modestly, the lobe rounds back to the cheek.
  for (const s of [-1, 1] as const) {
    // v26: the owner's TRACED ear ink — the drawn blob's outer/inner rows
    // are the ear outline directly (no parametric shape, no ring)
    if (own) {
      const rows = s < 0 ? own.earRowsL : own.earRowsR;
      if (rows && rows.length >= 4) {
        // v27 traces store the drawn ear ink's own canvas coordinates
        const loop: Pt[] = [];
        for (const [yF, oF, iF] of rows) loop.push([oF * w, yF * h]);
        for (let i = rows.length - 2; i >= 0; i--) loop.push([rows[i][2] * w, rows[i][0] * h]);
        loop.push(loop[0]);
        paintStroke(data, w, h, smoothCurve(loop), wContour, INK, 0.8 * a);
        continue;
      }
    }
    // under the owner trace an undrawn ear stays undrawn (v26 — the
    // v25 band/poke overrides served the parametric ear, now replaced)
    if (own) continue;
    const earData = earOf(s);
    const { cheekAt } = earData;
    const band = earData.band;
    if (!band || !cheekAt) continue;
    // the measured poke ran ~0.015 (the parse read the hidden ear) — a
    // crescent 5px wide × 150px tall. The FULL ear (the owner wants the
    // whole outline, hair-shadowed or not) is ~45% of its height wide.
    const pokeFh = 0.11 * fh;
    if (pokeFh < 2) continue;
    const bandH = band.bot - band.top;
    // the lobe hangs just PAST the measured band (canon: ear spans brow
    // line to nose base) — the 0.22 extension dropped the lobe to mouth
    // height and the ear read as a ribbon down the cheek (cold review 5)
    const tAt = (u: number): number => band.top + (band.bot + bandH * 0.06 - band.top) * u;
    // the silhouette: two WIDE bulges with a shallow waist — the rim
    // swells in the upper third, the lobe rounds low (deep waists read as
    // a wavy ribbon, cold review 5)
    const kAt = (u: number): number =>
      pokeFh * (0.6 * Math.exp(-Math.pow((u - 0.32) / 0.34, 2)) + 0.52 * Math.exp(-Math.pow((u - 0.8) / 0.28, 2)));
    // the ear rides the ACTIVE face line — the owner's oval, not the
    // measured spline (the drawn ears sat on their own oval)
    const baseAt = (t: number): number => (own ? faceSpanAt(s)(t) : cheekAt(t));
    const earPt = (u: number, k: number): Pt => [fcx + s * (baseAt(tAt(u)) + k), yHairline + tAt(u) * fh];
    // the closed loop: down the rim, the lobe cap, back up hugging the
    // face line — the return edge coincides with the cheek (a parallel
    // inner path carved a double-line groove down the face, review 5)
    const loop: Pt[] = [];
    for (let u = 0.01; u <= 0.995; u += 0.03) loop.push(earPt(u, Math.max(0.04 * pokeFh, kAt(u))));
    for (let u = 0.995; u >= 0.05; u -= 0.05) loop.push(earPt(u, Math.max(0.01 * pokeFh, kAt(u) * 0.06)));
    loop.push(loop[0]);
    paintStroke(data, w, h, smoothCurve(loop), wContour, INK, 0.8 * a);
    // the helix fold: a parallel arc inside the rim
    const fold: Pt[] = [];
    for (let u = 0.14; u <= 0.6; u += 0.04) fold.push(earPt(u, kAt(u) * 0.62));
    paintStroke(data, w, h, smoothCurve(fold), wGuide, INK, 0.42 * a);
    // the earring stud ON the lobe: inside the outline, touching its
    // lower edge
    if (band.earring) {
      const lx = fcx + s * (baseAt(tAt(0.95)) + kAt(0.95) * 0.45);
      const ly = yHairline + tAt(0.97) * fh;
      const rr = Math.max(1.2, 0.01 * fh);
      const ring: Pt[] = [];
      for (let u = 0; u <= 1.0001; u += 0.08) {
        const ang = Math.PI * 2 * u;
        ring.push([lx + Math.cos(ang) * rr, ly + Math.sin(ang) * rr]);
      }
      paintStroke(data, w, h, ring, wGuide, INK, 0.8 * a);
    }
  }
  // the traced NECK lines: two smoothed verticals through the drawn runs
  if (own?.neckRows?.length) {
    for (const side of [-1, 1] as const) {
      const pts: Pt[] = own.neckRows.map(([yF, xlF, xrF]) => [(side < 0 ? xlF : xrF) * w, yF * h] as Pt);
      if (pts.length > 2) paintStroke(data, w, h, smoothCurve(pts), wContour * 0.85, INK, 0.7 * a);
    }
  }
  // the remaining TRACED strokes (necklace, shoulders, interior waves) —
  // the owner's own lines, replayed as drawn
  if (false && own?.tracedStrokes?.length) { // deferred: run-chaining merges parallel strokes into zigzag masses
    for (const st of own!.tracedStrokes!) {
      if (st.length < 3) continue;
      paintStroke(data, w, h, st.map(([xF, yF]) => [xF * w, yF * h] as Pt), wContour * 0.85, INK, 0.72 * a);
    }
  }
}

export { drawFaceOutline };
