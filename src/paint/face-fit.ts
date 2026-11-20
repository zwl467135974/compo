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
import { renderHead as renderHeadRef, outlineHalf, hairHalfAt, splineHalfAt, OUTLINE } from './facetemplate.js';
import { FACE_PARSE_CLASSES, type FaceParseData } from './face-parse-core.js';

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
  /** the fitted palette (0..255); crown = the lit percentile of the
   *  above-hairline crown cells (the high key light zone) */
  skin: { lit: [number, number, number]; mid: [number, number, number]; shadow: [number, number, number]; deep: [number, number, number] };
  hair: { lit: [number, number, number]; base: [number, number, number]; dark: [number, number, number]; crown?: [number, number, number] };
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
  /** the MEASURED silhouette tables (v15) — the face is THIS person's, not
   *  the canon template's. outline: [t, half/maxHalf], t 0=hairline →
   *  1=chin; hairHalf: [t, half/faceHpx], t −0.3 (crown) → 1.0 (box
   *  bottom). The renderer and the stroke planner consume these instead of
   *  the static tables; absent (older fits) = the canon tables serve. */
  outline?: Array<[number, number]>;
  /** the PER-SIDE outlines (v17, same convention as outline) — the photo's
   *  real asymmetry: faceHalfAt serves the side's table when present */
  outlineL?: Array<[number, number]>;
  outlineR?: Array<[number, number]>;
  /** the per-column hairline (v17 — the first sustained skin row per
   *  column, faceH ratios from the hairline row; HC_STEP=3 columns spanning
   *  the fit width). The real fringe/part shape; absent = the arch
   *  inversion of `outline` serves. */
  hairlineCols?: number[];
  hairHalf?: Array<[number, number]>;
  /** the PER-SIDE hair tables (v18, same convention as hairHalf) — the
   *  crown leans (a tilted head's dome tip sits off the face centre; the
   *  symmetric table overshoots the leading shoulder 8-12px into the
   *  photo's white). Crown rows (t < −0.24) are measured by a centre-out
   *  walk per side; the body rows repeat the symmetric measure. Absent =
   *  the symmetric table serves. */
  hairHalfL?: Array<[number, number]>;
  hairHalfR?: Array<[number, number]>;
  /** the measured ear band (faceH fractions from the hairline — where the
   *  ear actually pokes past the face edge) and WHICH side (1 = +x, the
   *  viewer's right); null = no ear visible (hair covers both sides, no
   *  window, no ear shading) */
  earBand?: { top: number; bot: number; side?: 1 | -1 } | null;
  /** the PER-SIDE ear bands (v19, faceH fractions from the hairline) — a
   *  photo may show BOTH ears (this one does, each with an earring); the
   *  legacy single-side `earBand` keeps the taller window for old readers.
   *  `earring` = a bright stud/dangle measured inside the band (ear luma
   *  140-175, metal 215+) — the shading pass adds the sparkle */
  /** the MEASURED EAR CONTOUR (v23, per row [t, dxInner, dxOuter] — faceH
   *  fractions, dx from centerX): the parse mask's own ear segmentation,
   *  per row — dxInner is the cheek crease (the cheek|ear separation),
   *  dxOuter the helix. The line art TRACES this (no parametric ear
   *  guesses) and the silhouette raise follows it. Absent = the parse
   *  model didn't serve; the band + poke scalars serve the older paths */
  curtainInnerL?: Array<[number, number]>;
  curtainInnerR?: Array<[number, number]>;
  earBands?: { left: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null; right: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null };
  /** the PER-SIDE brow shapes (v21, faceHpx fractions: dx from centerX, dy
   *  from the hairline row) — the semantic mask's own brow span. The
   *  analytic band sat up to 9px inward of the real brows and one row
   *  short at the bottom (the measured browL gap). Null side = no parse */
  browShape?: {
    left: { dx0: number; dx1: number; top: number; bot: number } | null;
    right: { dx0: number; dx1: number; top: number; bot: number } | null;
  };
  /** the OWNER'S hand-drawn face (v27): everything is TRACED from the
   *  owner-fixes layer as canvas fractions — rows: [tF, halfFw] the drawn
   *  face outline (tF 0..1 over the drawn span, half as a fraction of the
   *  canvas width); earRowsL/R: [yF, outerFw, innerFw]; hairRows: the
   *  drawn hair/body outer silhouette [yF, xlFw, xrFw]; neckRows: the
   *  drawn neck lines [yF, xlFw, xrFw]; tracedStrokes: generic chains
   *  (necklace, shoulders, waves). When present they ARE the face line,
   *  the ears, the hair silhouette, the neck and the figure details */
  ownerFace?: {
    faceTopF: number; faceBotF: number;
    rows: Array<[number, number]>;
    earRowsL?: Array<[number, number, number]>; earRowsR?: Array<[number, number, number]>;
    hairRows?: Array<[number, number, number]>;
    neckRows?: Array<[number, number, number]>;
    tracedStrokes?: Array<Array<[number, number]>>;
  };
  /** per-eye horizontal nudge (faceH fractions) — the round-9 left-eye
   *  verdict: a hair left and up */
  eyeDxOff?: { left?: number; right?: number };
  /** the measured curtain DENSITY per row (same t grid as hairHalf, 0..1):
   *  the mean matte coverage across the hair band — solid mass ≈ 1, the
   *  bottom wisps ≈ 0.3-0.5 (the photo's curtain thins to sparse strands
   *  the eye can see through; painting it opaque darkened four corner
   *  cells by ~40 ΔE) */
  hairDens?: Array<[number, number]>;
  /** the fitted PAPER — the photo's own background tone (median of the
   *  matte's background); the render's paper/under-composite serve it */
  paper?: [number, number, number];
}

export interface FaceFitOptions {
  modelRoot?: string; // the matte model root (models/)
  matteBytes?: Uint8Array; // a pre-computed matte PNG (white = subject)
  /** the face-parsing label map (v21, src/ml-parse.ts): when present the
   *  PER-SIDE BROW SHAPES read the semantic masks (brows/ears are their own
   *  classes — the spans are direct); the silhouette keeps the regularized
   *  walks (the mask's skin class is a solid core — measured ledger) */
  parse?: { W: number; H: number; labels: Uint8Array };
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

  // ---- the MEASURED silhouette tables (v15) -------------------------------
  // Per row: the longest CONTIGUOUS skin run's edges give the face half per
  // side; the MIN of the two sides is the clean face edge (the visible ear
  // bulges on one side only — averaging them in drew the bulge on BOTH
  // sides). The matte half gives the hair silhouette. Anchored on fixed t
  // grids so the tables are resolution-free ratios (scaleFit carries them
  // untouched), normalized so the renderer's own maxHalf convention holds.
  const skinRun = (y: number): [number, number, boolean, boolean] => {
    // [halfL, halfR] from centerX: walk OUT from the face centre per side,
    // bridging gaps up to 0.18·faceH (interior features — brows, eyes,
    // lashes, an eye WITH its shadow band is ~0.16·faceH wide — split the
    // naive longest-run measure and collapsed its anchors), stopping at a
    // SUSTAINED barrier (the hair mass past the face edge is dark for far
    // more than the bridge budget). A 1-3px lit strand inside the hair
    // cannot resume the walk (it must sustain skin-like for the budget).
    // THE EDGE IS THE MIDPOINT (2026-11-18, owner: the image is the judge —
    // the forensic overlay showed the red parameter curve narrower and
    // cornered against the photo's own edge): stopping at the last
    // skin-classifier pixel reads the soft jaw edge NARROW (the blur's
    // shadow zone fails the classifier — plateau then snap-back at the ear
    // band: corner-plateau-corner, the owner's waves). The photo's visible
    // boundary is the BLUR'S MIDDLE: find the first sustained dark barrier
    // (hair, lum<120 ×3) or paper (lum>235 ×3) past the last clear-skin
    // pixel and split the difference — the edge lands mid-gradient, where
    // a human reads the silhouette.
    const GAP = Math.max(8, Math.round(0.18 * faceHpx));
    const SEEK = Math.max(6, Math.round(0.12 * faceHpx));
    const lumAt = (x: number): number => {
      const p = (y * W + x) * 4;
      return 0.3 * pd[p] + 0.59 * pd[p + 1] + 0.11 * pd[p + 2];
    };
    const ok = (x: number): boolean =>
      x >= 0 && x < W && isSkin(pd, W, x, y) && (!matteRaw || matteRaw[y * W + x] > 100);
    const sustained = (x: number, dir: 1 | -1, test: (xx: number) => boolean): boolean => {
      for (let k = 0; k < 3; k++) {
        const xx = x + dir * k;
        if (xx < 0 || xx >= W || !test(xx)) return false;
      }
      return true;
    };
    if (!ok(centerX)) return [-1, -1, false, false];
    const walk = (dir: 1 | -1): [number, boolean] => {
      let edge = centerX, gap = 0, lastSkin = centerX;
      for (let x = centerX + dir; x >= 0 && x < W; x += dir) {
        if (ok(x)) { edge = x; gap = 0; lastSkin = x; }
        else if (++gap > GAP) break;
      }
      // the soft-edge midpoint: from the last clear-skin pixel, seek the
      // first sustained hair/paper barrier within SEEK px and place the
      // edge at the LUMINANCE 50% CROSSING — where the skin's own luma
      // halves — not the position midpoint. The position midpoint lands
      // mid-strand on a defined hair boundary (the visible cheek edge at
      // the cheekbone read 8px into the hair: the drawn face was a wider
      // shield than the photo's); the 50% crossing is the perceptual edge
      // on both soft (jaw blur) and defined (curtain) boundaries. NO
      // barrier in range means the boundary is AMBIGUOUS — the see-through
      // wisp zone (hair strands over paper, lum 135-200: neither a dark
      // barrier nor sustained white within reach) — the row reports
      // unreliable and the anchor builder interpolates the smooth
      // envelope from the reliable neighbours instead of trusting a read
      // that dips wherever the classifier happened to fail (the owner's
      // notches: cheek wide → wisp rows narrow → jaw wide again)
      let barrier = -1;
      for (let k = 1; k <= SEEK; k++) {
        const x = lastSkin + dir * k;
        if (x < 0 || x >= W) break;
        if (sustained(x, dir, (xx) => lumAt(xx) < 120) || sustained(x, dir, (xx) => lumAt(xx) > 235)) { barrier = x; break; }
      }
      if (barrier >= 0) {
        const skinL = Math.max(1, lumAt(lastSkin));
        const thresh = Math.max(95, skinL * 0.52);
        let edge = barrier;
        for (let x = lastSkin + dir; x !== barrier; x += dir) {
          if (lumAt(x) < thresh) { edge = x; break; }
        }
        return [Math.abs(edge - centerX), true];
      }
      return [Math.abs(edge - centerX), false];
    };
    const [hl, fl] = walk(-1);
    const [hr, fr] = walk(1);
    return [hl, hr, fl, fr];
  };
  const matteHalfSideAt = (y: number, side: 1 | -1): number => {
    // the matte alone LEAKS (u2net smears the subject over the white
    // background at stray wisps and the shoulder band — the leak measured
    // 10-15px past the true curtain edge, painting hair over white
    // background): a pixel is HAIR only if the matte claims it AND the
    // photo is dark there (hair lum ≤ ~130; the soft edge blur 150-255 is
    // background the paint must not fill — 150 still let the bottom
    // corners' blur band anchor the edge 5px past the true hair).
    // Per side: the subject's own asymmetry (the bottom rows' clothing tail
    // sits 5px further out on the right; the symmetric max mirrored it into
    // the left corner the photo shows as background)
    if (!matteRaw) return 0;
    const yy = Math.max(0, Math.min(H - 1, y));
    let half = 0;
    for (let x = 0; x < W; x++) {
      if (matteRaw[yy * W + x] <= 128) continue;
      const p = (yy * W + x) * 4;
      const l = 0.3 * pd[p] + 0.59 * pd[p + 1] + 0.11 * pd[p + 2];
      if (l >= 135) continue;
      const d = (x - centerX) * side;
      if (d > half) half = d;
    }
    return half;
  };
  const matteHalfAt = (y: number): number =>
    Math.max(matteHalfSideAt(y, -1), matteHalfSideAt(y, 1));
  const samples: Array<{ t: number; face: number; sl: number; sr: number; rl: boolean; rr: boolean }> = [];
  let maxHalfM = 1;
  for (let y = Math.max(0, Math.round(yHairline)); y < Math.min(H, Math.round(yHairline + faceHpx)); y++) {
    const [sl, sr, rl, rr] = skinRun(y);
    const face = sl >= 0 && sr >= 0 ? Math.min(sl, sr) : Math.max(sl, sr);
    if (face < 4) continue; // strays (a lit strand passing the skin test)
    samples.push({ t: (y - yHairline) / faceHpx, face, sl, sr, rl, rr });
    if (face > maxHalfM) maxHalfM = face;
  }
  if (samples.length < 12) throw new Error('faceFit: silhouette read failed (too few clean skin rows)');
  // the EAR bands PER SIDE (v19): rows where the side's skin run pokes past
  // its own smooth trend (a least-squares line over the brow-to-nose zone —
  // the cheek tapers roughly linearly) by >0.05·maxHalf. The old cross-side
  // test (|sl − sr| > 0.10·maxHalf) structurally missed SYMMETRIC ears:
  // both visible = both sides poke = no cross-side asymmetry to trip it.
  // This photo shows BOTH ears (each with an earring). Measured BEFORE the
  // outline tables: the outline must NOT carry the ear — the walk bridges
  // cheek→ear (the GAP) and reads the ear's outer edge as the face edge,
  // which drew skin fins into the curtain (the owner's red boxes)
  const zone = samples.filter((s) => s.t >= 0.20 && s.t <= 0.62);
  const linTrend = (rows: Array<[number, number]>): ((t: number) => number) => {
    const n = rows.length;
    if (n < 3) return () => (rows[0]?.[1] ?? 0);
    let st = 0, sv = 0, stt = 0, stv = 0;
    for (const [t, v] of rows) { st += t; sv += v; stt += t * t; stv += t * v; }
    const den = n * stt - st * st;
    const a = den === 0 ? 0 : (n * stv - st * sv) / den;
    return (t: number) => a * t + (sv - a * st) / n;
  };
  const earSide = (key: 'sl' | 'sr'): { top: number; bot: number; earring: boolean; trend: (t: number) => number } | null => {
    const rows = zone.map((s) => [s.t, s[key]] as [number, number]);
    if (rows.length < 5) return null;
    const trend = linTrend(rows);
    let top = -1, bot = -1;
    for (const [t, v] of rows) {
      if (v > trend(t) + 0.05 * maxHalfM) {
        if (top < 0) top = t;
        bot = t;
      }
    }
    if (top < 0 || bot - top < 0.05) return null; // an ear is ≥0.05·faceH tall
    // the earring: a bright stud/dangle inside the band's lower half — the
    // ear itself reads lum 140-175, a metal earring 215+
    let earring = false;
    const yLo = Math.round(yHairline + (top + (bot - top) * 0.55) * faceHpx);
    const yHi = Math.min(H - 1, Math.round(yHairline + (bot + 0.06) * faceHpx));
    const edge = Math.round(maxHalfM * 1.15);
    for (let y = yLo; y <= yHi && !earring; y++) {
      for (let x = Math.max(0, Math.round(centerX - edge)); x <= Math.min(W - 1, Math.round(centerX + edge)); x++) {
        const p = (y * W + x) * 4;
        if ((x - centerX) * (key === 'sl' ? -1 : 1) < 2) continue;
        const l = 0.3 * pd[p] + 0.59 * pd[p + 1] + 0.11 * pd[p + 2];
        if (l > 215) { earring = true; break; }
      }
    }
    return {
      top: +(Math.max(0.12, top - 0.03)).toFixed(3),
      bot: +(Math.min(0.80, bot + 0.07)).toFixed(3),
      earring,
      trend,
    };
  };
  const earBandL = earSide('sl');
  const earBandR = earSide('sr');
  const runNear = (key: 'sl' | 'sr', t: number): number => {
    let best = samples[0];
    for (const s of samples) if (Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
    return best[key];
  };
  // a side's run at its own ear band reads the EAR (the bridge), not the
  // cheek. The linear zone trend is too flat to clamp with (the cheek
  // taper is a curve — the fit stays at the cheekbone's width and the jaw
  // rows kept skin teeth showing through the curtain): instead interpolate
  // the run BETWEEN the band's neighbours — the last pre-ear row and the
  // first post-ear row — so the face edge glides from cheek to jaw through
  // the band while the ear itself renders in its window
  const earTaper = (key: 'sl' | 'sr'): ((t: number) => number) | null => {
    const band = key === 'sl' ? earBandL : earBandR;
    if (!band) return null;
    const pre = runNear(key, Math.max(0, band.top - 0.03));
    const post = runNear(key, Math.min(0.9, band.bot + 0.06));
    return (t: number): number => {
      const u = Math.min(1, Math.max(0, (t - band.top) / Math.max(1e-6, band.bot - band.top)));
      return pre + (post - pre) * u;
    };
  };
  const taperL = earTaper('sl');
  const taperR = earTaper('sr');
  void taperL; void taperR;
  // NOTE (the owner's red-box round, 2026-11-18): the ear is part of the
  // face SILHOUETTE — the walk's cheek→ear bridge reads the ear's outer
  // edge, and that edge IS the visible skin boundary (the ear attaches to
  // the face; the photo shows skin flowing cheek→ear→hair). The outline
  // therefore CARRIES the ear; the ear structure (helix/concha/lobe lines)
  // renders on the protrusion. The earlier earClamp here pulled the
  // outline in and split the ear off into a floating pocket — reverted.
  // The POKE (v22): the visible ear is a SLIVER — this photo's probe puts
  // it at 2-5px past the cheek line, while the trend heuristic opened
  // 26-30px windows and the slab painted the cheek→hair GAP as skin (the
  // pale patches). poke = the band's max run minus the zone trend, in
  // faceH fractions; the render caps the cut's outer edge to it.
  const pokeOf = (band: { top: number; bot: number } | null, key: 'sl' | 'sr', relKey: 'rl' | 'rr'): number => {
    if (!band) return 0;
    // the ANATOMICAL poke: the samples' bridged reading minus a monotone
    // spline through the reliable rows bracketing the band (three per
    // side — the cheekbone's own curvature rides the spline, the residual
    // at band rows is the ear). The 2026-11-19 A/B taught the lesson the
    // hard way: the photo shows a FULL exposed ear (hair behind it) — the
    // "barrier-first visible sliver" variant measured the poke against the
    // table edge that itself under-reads the ear (the midpoint rule
    // halves the ear's width at the hair-behind-ear barrier) and shrank
    // the ear to squiggles in both the render and the line art. The
    // bridged walk crosses the cheek→ear boundary ONTO the ear — its
    // reading IS the ear's outer edge.
    const rel = samples.filter((s) => s[relKey] && s[key] >= 4);
    const below = rel.filter((s) => s.t < band.top).slice(-3);
    const above = rel.filter((s) => s.t > band.bot).slice(0, 3);
    if (below.length < 2 || above.length < 2) return 0;
    const pairs = [...below, ...above].map((s) => [s.t, s[key] / maxHalfM] as [number, number]);
    let maxPoke = 0;
    for (const s of samples) {
      if (s.t < band.top || s.t > band.bot || !s[relKey]) continue;
      maxPoke = Math.max(maxPoke, (s[key] / maxHalfM - splineHalfAt(pairs, s.t)) * maxHalfM);
    }
    return +(Math.min(0.16, Math.max(0, maxPoke) / faceHpx)).toFixed(3);
  };
  const earBandsM: { left: { top: number; bot: number; earring: boolean; poke: number; contour?: Array<[number, number, number]> } | null; right: { top: number; bot: number; earring: boolean; poke: number; contour?: Array<[number, number, number]> } | null }
    = {
      left: earBandL ? { top: earBandL.top, bot: earBandL.bot, earring: earBandL.earring, poke: pokeOf(earBandL, 'sl', 'rl') } : null,
      right: earBandR ? { top: earBandR.top, bot: earBandR.bot, earring: earBandR.earring, poke: pokeOf(earBandR, 'sr', 'rr') } : null,
    };
  // the MEASURED EAR CONTOURS (v23 — the owner's verdict: stop
  // synthesizing ears, TRACE the photo). The parse mask's ear classes are
  // the photo's own ear segmentation: per row, the largest contiguous
  // labeled run near the face edge gives the ear's inner edge (the cheek
  // crease — the separation line) and outer edge (the helix). Stray rows
  // (the mask occasionally labels hair) drop against the median span.
  // The line art TRACES this; the silhouette raise follows it.
  if (opts.parse) {
    const L = opts.parse.labels;
    const contourOf = (label: number): { rows: Array<[number, number, number]>; cx: number } | null => {
      const raw: Array<{ y: number; x0: number; x1: number }> = [];
      let sumX = 0, n = 0;
      const scanTop = Math.max(0, Math.round(yHairline));
      const scanBot = Math.min(H, Math.round(yHairline + 0.8 * faceHpx));
      for (let y = scanTop; y < scanBot; y++) {
        let runStart = -1, bx0 = -1, bx1 = -1, blen = 0;
        for (let x = 0; x <= W; x++) {
          const hit = x < W && L[y * W + x] === label;
          if (hit && runStart < 0) runStart = x;
          if (!hit && runStart >= 0) {
            if (x - runStart > blen) { blen = x - runStart; bx0 = runStart; bx1 = x - 1; }
            runStart = -1;
          }
        }
        if (blen >= 2) { raw.push({ y, x0: bx0, x1: bx1 }); sumX += (bx0 + bx1) / 2; n++; }
      }
      if (raw.length < 6) return null;
      const cx = sumX / n;
      const xs0 = raw.map((r) => r.x0).sort((a, b) => a - b);
      const xs1 = raw.map((r) => r.x1).sort((a, b) => a - b);
      const med0 = xs0[xs0.length >> 1], med1 = xs1[xs1.length >> 1];
      const tol = 0.10 * faceHpx;
      const keep = raw.filter((r) => r.x0 >= med0 - tol && r.x1 <= med1 + tol);
      if (keep.length < 6) return null;
      // FOUR 3-tap passes — the mask is chunky at photo resolution and a
      // 线稿 draws confident strokes, not staircase steps; the endpoints
      // pin so the ear's attachment and lobe stay put. The shape survives
      // (the passes are small-kernel), the wobble does not.
      let sm = keep;
      for (let pass = 0; pass < 4; pass++) {
        sm = sm.map((r, i) => {
          if (i === 0 || i === sm.length - 1) return r;
          const a = sm[i - 1], b = sm[i + 1];
          return { y: r.y, x0: Math.round((a.x0 + 2 * r.x0 + b.x0) / 4), x1: Math.round((a.x1 + 2 * r.x1 + b.x1) / 4) };
        });
      }
      const rows = sm.map((r) => {
        // orientation-free inner/outer: the bound NEARER the centre is the
        // crease (dxInner), the further one the helix (dxOuter) — on the
        // image-left the raw min/max are swapped, and mislabeled edges
        // drew the crease on the helix
        const xIn = Math.abs(r.x0 - centerX) <= Math.abs(r.x1 - centerX) ? r.x0 : r.x1;
        const xOut = xIn === r.x0 ? r.x1 : r.x0;
        return [
          +((r.y - yHairline) / faceHpx).toFixed(3),
          +((xIn - centerX) / faceHpx).toFixed(3),
          +((xOut - centerX) / faceHpx).toFixed(3),
        ] as [number, number, number];
      });
      return { rows, cx };
    };
    const cands = [contourOf(FACE_PARSE_CLASSES.rEar), contourOf(FACE_PARSE_CLASSES.lEar)].filter((c): c is { rows: Array<[number, number, number]>; cx: number } => c !== null);
    for (const c of cands) {
      const side = c.cx < centerX ? 'left' : 'right';
      const key = side === 'left' ? 'sl' as const : 'sr' as const;
      const relKey = side === 'left' ? 'rl' as const : 'rr' as const;
      const t0 = c.rows[0][0], t1 = c.rows[c.rows.length - 1][0];
      let slot = earBandsM[side];
      if (!slot) {
        slot = { top: 0, bot: 0, earring: false, poke: 0 };
        earBandsM[side] = slot;
      }
      if (slot.contour) continue;
      slot.top = +Math.max(0.12, t0 - 0.02).toFixed(3);
      slot.bot = +Math.min(0.8, t1 + 0.04).toFixed(3);
      slot.poke = pokeOf(slot, key, relKey);
      slot.contour = c.rows;
    }
  }
  // the legacy single band (older readers): the side whose window is taller
  const earLegacy: { top: number; bot: number; side: 1 | -1 } | null =
    earBandL && earBandR
      ? (earBandR.bot - earBandR.top >= earBandL.bot - earBandL.top
        ? { top: earBandR.top, bot: earBandR.bot, side: 1 as const }
        : { top: earBandL.top, bot: earBandL.bot, side: -1 as const })
      : earBandR ? { top: earBandR.top, bot: earBandR.bot, side: 1 as const }
      : earBandL ? { top: earBandL.top, bot: earBandL.bot, side: -1 as const }
      : null;
  // the ENVELOPE reader (2026-11-18, owner: the image is the judge): per
  // side, only the rows where the walk found a real barrier (hair mass or
  // paper) are measurements; the ambiguous rows (wisp zone — no barrier in
  // reach) interpolate the smooth envelope between their reliable
  // neighbours. Anchors then window-average the envelope, never the raw
  // dips. The reliable row series is precomputed once per side.
  const envelopeAt = (key: 'sl' | 'sr', relKey: 'rl' | 'rr', t: number): number => {
    const rel = samples.filter((s) => s[relKey] && s[key] >= 4);
    if (rel.length === 0) return -1;
    const near = rel.filter((s) => Math.abs(s.t - t) <= 0.015);
    if (near.length) {
      let sum = 0;
      for (const s of near) sum += s[key];
      return sum / near.length;
    }
    // envelope: the reliable rows bracketing t, linear in t
    const below = rel.filter((s) => s.t < t);
    const above = rel.filter((s) => s.t > t);
    if (!below.length) return above[0][key];
    if (!above.length) return below[below.length - 1][key];
    const b = below[below.length - 1], a = above[0];
    return b[key] + ((t - b.t) / Math.max(1e-6, a.t - b.t)) * (a[key] - b[key]);
  };
  const faceAt = (t: number): number => {
    // the anchors AVERAGE a ±0.015·faceH sample window (≈4 rows) — the
    // single nearest row carries the classifier's per-row jitter (see
    // regularize). The envelope covers the wisp rows (see envelopeAt)
    const sl = envelopeAt('sl', 'rl', t);
    const sr = envelopeAt('sr', 'rr', t);
    if (sl < 0 && sr < 0) return 0;
    if (sl < 0) return sr / maxHalfM;
    if (sr < 0) return sl / maxHalfM;
    return Math.min(sl, sr) / maxHalfM;
  };
  const hairAt = (t: number): number => {
    // the matte serves EVERY row directly (the crown rows t<0 have no skin
    // samples — the nearest-sample fallback clamped them all to the
    // hairline row and flattened the dome). The face term keeps the hair
    // outside the face silhouette where the matte might pinch — but stops
    // at the jaw closure (t >= 0.95): the raw samples there read the
    // neck/warm clothing as skin and stretched the bottom anchors 5px past
    // the photo's visible subject edge (the grid caught the render dark
    // from x40 where the photo's first dark pixel is x45)
    const y = Math.round(yHairline + t * faceHpx);
    return Math.max(matteHalfAt(y), t >= 0 && t < 0.95 ? maxHalfM * faceAt(t) : 0) / faceHpx;
  };
  // the PER-SIDE crown walk (v18): the dome leans (this head tilts right at
  // the apex — the symmetric matte measure overshoots the leading shoulder
  // 8-12px into the photo's white: the grid caught the render holding 1000+
  // dark pixels in a cell the photo shows as background). Walk OUT from the
  // darkest core pixel while the row stays hair (lum ≤ 200 — the blur halo
  // between the core and the paper IS hair); the first sustained white run
  // (≥205 × 3px) ends the side. The matte is not consulted: u2net smears
  // the subject past the visible blur and the halo then anchors the edge.
  const crownWalk = (t: number, side: 1 | -1): number => {
    const y = Math.round(yHairline + t * faceHpx);
    if (y < 0 || y >= H) return 0;
    const lumAt = (x: number): number => {
      const p = (y * W + Math.max(0, Math.min(W - 1, x))) * 4;
      return 0.3 * pd[p] + 0.59 * pd[p + 1] + 0.11 * pd[p + 2];
    };
    const x0 = Math.max(0, Math.round(centerX - maxHalfM));
    const x1 = Math.min(W - 1, Math.round(centerX + maxHalfM));
    let core = centerX, best = 255;
    for (let x = x0; x <= x1; x++) {
      const l = lumAt(x);
      if (l < best) { best = l; core = x; }
    }
    let stop = core, white = 0;
    for (let x = core; x >= 0 && x < W; x += side) {
      if (lumAt(x) >= 205) {
        white++;
        if (white >= 3) { stop = x - side * 3; break; }
      } else white = 0;
      stop = x;
    }
    return Math.max(0, Math.abs(stop - centerX));
  };
  const OUT_T = [0, 0.05, 0.11, 0.18, 0.24,
    // DENSE from the cheekbone down (0.025 step): the ear bump and the jaw
    // arc are SMOOTH curves in the photo, but at 0.05 spacing the anchors
    // sampled them as plateau+steep-flank trapezoids — the spline rendered
    // the corners (the owner's waves). Dense anchors let the monotone
    // spline trace the measured arcs; 35 anchors stays inside the loader's
    // 6..40 window.
    0.30, 0.325, 0.35, 0.375, 0.40, 0.425, 0.45, 0.475, 0.50, 0.525, 0.55,
    0.575, 0.60, 0.625, 0.65, 0.675, 0.70, 0.725, 0.75, 0.775, 0.80, 0.825,
    0.85, 0.875, 0.90, 0.925, 0.95, 0.975];
  // REGULARIZE the silhouette: a real jaw is a SMOOTH curve, and the
  // 1px-row walks are noisy (the classifier's soft edge, strand gaps) —
  // the owner's red boxes were the noise imaging straight onto the face
  // edge as waves. Two layers of honesty-preserving smoothing: each anchor
  // averages a ±0.015·faceH sample window (faceAt/sideAt below), then the
  // table takes two window-3 passes (endpoints pinned). The big shape
  // survives; the per-row jitter cannot.
  const regularize = (tbl: Array<[number, number]>, passes = 2): Array<[number, number]> => {
    // 3-point MEDIAN, not mean: the mean flattened the jaw's steep taper
    // (a monotone descent's mid anchors get pulled ~3px toward the flat
    // neighbours by the low values beyond them — the owner's red line sat
    // exactly in that gap). The median kills single-row noise spikes and
    // preserves monotone tapers and bump peaks untouched.
    let v = tbl.map(([, x]) => x);
    for (let p = 0; p < passes; p++) {
      v = v.map((x, i) => {
        if (i === 0 || i === v.length - 1) return x;
        const tri = [v[i - 1], x, v[i + 1]].sort((a, b) => a - b);
        return tri[1];
      });
    }
    return tbl.map(([t], i) => [t, +v[i].toFixed(3)]) as Array<[number, number]>;
  };
  const outlineM = regularize(OUT_T.map((t) => [t, +faceAt(t).toFixed(3)]) as Array<[number, number]>);
  // the chin tip closes BELOW the head box (the box cuts at the jaw) — the
  // closure anchor is the canon's measured taper
  outlineM.push([1.0, 0.12]);
  // the PER-SIDE outlines (v17): the walk measured each side separately —
  // the min-of-sides table stays the symmetric jaw model (the arch
  // fallback, feature placement), the per-side tables carry the photo's
  // real asymmetry (the visible-ear side bulges; the covered side hugs the
  // fringe line at temple rows). faceHalfAt consumes the side's table when
  // present — it is the VISIBLE SKIN boundary, which is exactly per-side.
  const sideAt = (t: number, side: 'sl' | 'sr'): number => {
    // the envelope: reliable rows window-average, ambiguous rows interpolate
    // (see envelopeAt). A side with no clean reading at all falls back to
    // the symmetric face — never collapses to 0
    const v = envelopeAt(side, side === 'sl' ? 'rl' : 'rr', t);
    if (v >= 0) return Math.max(2, v) / maxHalfM;
    const near = samples.filter((s) => Math.abs(s.t - t) <= 0.015);
    const rows = near.length ? near : [samples.reduce((b, s) => (Math.abs(s.t - t) < Math.abs(b.t - t) ? s : b), samples[0])];
    let sum = 0;
    for (const s of rows) sum += s[side] >= 4 ? s[side] : s.face;
    return Math.max(2, sum / rows.length) / maxHalfM;
  };
  const outlineL = regularize(OUT_T.map((t) => [t, +sideAt(t, 'sl').toFixed(3)]) as Array<[number, number]>);
  outlineL.push([1.0, 0.12]);
  const outlineR = regularize(OUT_T.map((t) => [t, +sideAt(t, 'sr').toFixed(3)]) as Array<[number, number]>);
  outlineR.push([1.0, 0.12]);
  // NO clamp to the symmetric model: the ±0.02 freeze created flat walls
  // (three anchors pinned at the ceiling = a vertical run in the rendered
  // edge — a wave). The midpoint edge localization (skinRun) measures the
  // photo's visible boundary directly; the tables stand on their own.
  // BOUND the divergence instead where it matters: sideAt's floor (≥2px)
  // and the loader's 6..40-pair shape check.
  // the PER-COLUMN hairline (v17): the first SUSTAINED skin row per column
  // (3 contiguous skin rows — a lit strand passing the skin test must not
  // anchor a column) — the real fringe/part shape, not the smooth arch
  // inversion. Columns with no skin in range read 1.2 (all hair).
  const HC_STEP = 3;
  const hairlineCols: number[] = [];
  const hlTop = Math.max(0, Math.round(yHairline - 0.30 * faceHpx));
  const hlBot = Math.min(H - 3, Math.round(yHairline + 0.55 * faceHpx));
  for (let x = 0; x < W; x += HC_STEP) {
    let found = -1;
    for (let y = hlTop; y < hlBot; y++) {
      if (isSkin(pd, W, x, y) && isSkin(pd, W, x, y + 1) && isSkin(pd, W, x, y + 2)) { found = y; break; }
    }
    hairlineCols.push(found < 0 ? 1.2 : +Math.min(1.2, Math.max(-0.30, (found - yHairline) / faceHpx)).toFixed(3));
  }
  // 3-tap smooth: a single-column shadow dip must not notch the sweep
  for (let i = 1; i < hairlineCols.length - 1; i++) {
    hairlineCols[i] = +((hairlineCols[i - 1] + hairlineCols[i] * 2 + hairlineCols[i + 1]) / 4).toFixed(3);
  }
  const HAIR_T = [-0.28, -0.24, -0.20, -0.16, -0.12, -0.08, -0.04, 0, 0.06, 0.12, 0.20, 0.30, 0.42, 0.55, 0.70, 0.85, 1.0];
  // the box-top apex anchor: the fixed grid stops at −0.28 but the head box
  // reaches t≈−0.315 — without an anchor there the renderer clamps to the
  // −0.28 width and paints a 51px-wide flat cap across apex rows the photo
  // shows narrowing to the crown tip (grid round 2026-11-18: render row 0
  // spanned 92..143 where the photo's apex is 110..115)
  const tTop = +(-yHairline / faceHpx).toFixed(3);
  const HAIR_GRID = tTop < HAIR_T[0] ? [tTop, ...HAIR_T] : HAIR_T;
  // per-side applies only where the asymmetry is DENSE: the crown dome
  // (t < −0.24, the walk) and the below-jaw bust tail (t ≥ 0.92, the
  // matte halves). The mid-row curtains are SEE-THROUGH WISPS (lum
  // 135-200 over white — the matte∧135 measure cannot see them, and the
  // per-side tables went tight and left paper where the photo shows gray
  // strands, ΔE +47): there the SYMMETRIC max width plus the density
  // table (which carries the transparency) is the honest model.
  const hairSideAt = (t: number, side: 1 | -1): number => {
    const y = Math.round(yHairline + t * faceHpx);
    const base = t < -0.24 ? crownWalk(t, side)
      : t >= 0.92 ? matteHalfSideAt(y, side)
      : matteHalfAt(y);
    return Math.max(base, t >= 0 && t < 0.95 ? maxHalfM * faceAt(t) : 0) / faceHpx;
  };
  const hairM = HAIR_GRID.map((t) => [t, +Math.min(1.2, t < -0.24
    ? Math.max(crownWalk(t, -1), crownWalk(t, 1)) / faceHpx
    : hairAt(t)).toFixed(3)]) as Array<[number, number]>;
  const hairML = HAIR_GRID.map((t) => [t, +Math.min(1.2, hairSideAt(t, -1)).toFixed(3)]) as Array<[number, number]>;
  const hairMR = HAIR_GRID.map((t) => [t, +Math.min(1.2, hairSideAt(t, 1)).toFixed(3)]) as Array<[number, number]>;
  // the curtain DENSITY: the share of DARK pixels across the hair band at
  // each anchor row. The matte lies SOLID over the bottom wisps (u2net
  // paints subject where the photo shows sparse strands over white), so
  // the matte value alone measured 1.0 everywhere — the dark-pixel share
  // tells solid mass (≈1) from the see-through zone (≈0.3-0.5)
  const densAt = (t: number): number => {
    const y = Math.max(0, Math.min(H - 1, Math.round(yHairline + t * faceHpx)));
    const hh = Math.round(hairAt(t) * faceHpx);
    const fh = Math.round(t > 0 ? maxHalfM * faceAt(t) : 0);
    let s = 0, n = 0;
    for (let dx = Math.max(1, fh); dx <= hh; dx++) {
      for (const sx of [centerX - dx, centerX + dx]) {
        if (sx < 0 || sx >= W) continue;
        n++;
        if (!matteRaw || matteRaw[y * W + sx] <= 128) continue;
        const p = (y * W + sx) * 4;
        const l = 0.3 * pd[p] + 0.59 * pd[p + 1] + 0.11 * pd[p + 2];
        if (l < 150) s++;
      }
    }
    return n ? +(Math.max(0.30, Math.min(1, s / n))).toFixed(3) : 1;
  };
  const hairDensM = HAIR_GRID.map((t) => [t, densAt(t)]) as Array<[number, number]>;

  // the fitted PAPER: the photo's own background tone (median of the matte's
  // background cells) — the painting sits on THIS paper, and the compare
  // grid stops paying a constant ΔE for cream-vs-white
  let paperM: [number, number, number] | undefined;
  if (matteRaw) {
    const bg: number[][] = [];
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
      if (matteRaw[y * W + x] >= 100) continue;
      const p = (y * W + x) * 4;
      bg.push([pd[p], pd[p + 1], pd[p + 2]]);
    }
    if (bg.length > 40) {
      const med = (k: number): number => {
        const col = bg.map((c) => c[k]).sort((a, b) => a - b);
        return Math.round(col[Math.floor(col.length / 2)]);
      };
      paperM = [med(0), med(1), med(2)];
    }
  }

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
  const crownCells: Array<{ l: number; c: [number, number, number] }> = [];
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
    // the CROWN cells (the above-hairline band near the centre) carry the
    // high key light — their lit percentile is brighter than the whole-hair
    // one (grid compare: the photo's box-top centre reads 128 vs the hair
    // lit stop 100); a tight band + a bright percentile isolates it
    if (!isFace && t < -0.10 && Math.abs(x - centerX) < 0.35 * faceHpx) crownCells.push({ l: lum(c), c });
    (isFace ? faceCells : hairCells).push({ l: lum(c), c });
  }
  faceCells.sort((a, b) => a.l - b.l);
  hairCells.sort((a, b) => a.l - b.l);
  crownCells.sort((a, b) => a.l - b.l);
  const pick = (arr: Array<{ l: number; c: [number, number, number] }>, q: number): [number, number, number] => {
    if (!arr.length) return [0, 0, 0];
    return arr[Math.min(arr.length - 1, Math.floor(q * arr.length))].c;
  };
  const skin = { lit: pick(faceCells, 0.88), mid: pick(faceCells, 0.60), shadow: pick(faceCells, 0.28), deep: pick(faceCells, 0.16) };
  const hair = { lit: pick(hairCells, 0.88), base: pick(hairCells, 0.50), dark: pick(hairCells, 0.14), crown: pick(crownCells.length > 20 ? crownCells : hairCells, 0.90) };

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
      outlineAnchors: outlineM, hairAnchors: hairM, earBand: earLegacy,
      fit: { skin, hair, paper: paperM, grid: { cell: 6, cols: Math.ceil(W / 6), rows: Math.ceil(H / 6), mult: gridMult } },
    });
    return buf;
  };
  const GCELL = 6;
  const gcols = Math.ceil(W / GCELL), grows = Math.ceil(H / GCELL);
  // the fit's own outline, inverted for the arch guard (rising prefix only —
  // the same walk buildGeom does): the boundary-ring test must hug the
  // MEASURED face edge, not the canon table
  const halfPx = (t: number): number => splineHalfAt(outlineM, t) * 0.464 * faceHpx;
  let peakI = 0;
  for (let k = 1; k < outlineM.length; k++) if (outlineM[k][1] > outlineM[peakI][1]) peakI = k;
  const archI = outlineM.slice(0, peakI + 1);
  const archTOf = (dx: number): number => {
    if (dx <= archI[0][1]) return 0;
    if (dx >= archI[archI.length - 1][1]) return archI[archI.length - 1][0];
    let i = 0;
    while (i < archI.length - 1 && archI[i + 1][1] < dx) i++;
    const [t1, v1] = archI[i], [t2, v2] = archI[i + 1];
    return t1 + ((dx - v1) / Math.max(1e-6, v2 - v1)) * (t2 - t1);
  };
  const ebT = earLegacy ? earLegacy.top : 0.29, ebB = earLegacy ? earLegacy.bot : 0.50;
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
      const fhC = halfPx(tC);
      const dC = Math.abs(ccx - centerX);
      if (ccy > yHairline + ebT * faceHpx && ccy < yHairline + ebB * faceHpx
        && dC > fhC + 0.008 * faceHpx && dC < fhC + 0.08 * faceHpx) continue;
      let tr = 0, tg = 0, tb = 0, or_ = 0, og = 0, ob = 0, n = 0;
      // the boundary ring: cells straddling our face outline (sides) or its
      // arch (the hairline sweep). The low-pass field smears the photo's
      // bright skin INTO them, so fitting them brightened the hair into a
      // pale ring around the face — skip the bright ones (dark targets
      // there are real shadowed hair, keep those)
      const cyMid = gy * GCELL + GCELL / 2;
      const tMid = (cyMid - yHairline) / faceHpx;
      const ringFaceHalf = halfPx(tMid);
      for (let dy = 0; dy < GCELL; dy++) { const y = gy * GCELL + dy; if (y >= H) break;
        for (let dx = 0; dx < GCELL; dx++) { const x = gx * GCELL + dx; if (x >= W) break;
          const f = fieldAt(x, y);
          if (!f) continue;
          const p2 = (y * W + x) * 4;
          const sl = 0.3 * stage[p2] + 0.59 * stage[p2 + 1] + 0.11 * stage[p2 + 2];
          const fl = 0.3 * f[0] + 0.59 * f[1] + 0.11 * f[2];
          // side boundary: |x−fcx| ≈ the outline half at this row
          const inRing = Math.abs(Math.abs(x - centerX) - ringFaceHalf) < 0.06 * faceHpx
            // arch boundary: y ≈ the hairline sweep at this column
            || (y < yHairline + 0.30 * faceHpx && Math.abs((y - yHairline) / faceHpx - archTOf(Math.abs(x - centerX) / (0.464 * faceHpx))) < 0.06);
          // the straddler guard serves the face|hair RING only (the low-pass
          // field smears the photo's skin across it). Interior cells must fit
          // even when the render is far off: the guard used to skip ANY cell
          // with a >55 lum gap, which skipped exactly the worst-fitted cells —
          // the shadowed neck strip stayed lit-skin bright (render 156 vs
          // photo 105) because the correction never reached it (a deadlock:
          // wrong → skipped → stays wrong)
          if (inRing && Math.abs(sl - fl) > 55) continue;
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

  // the PER-SIDE brow shapes from the parse masks (v21): the mask spans are
  // DIRECT — the analytic band sat up to 9px inward of the real brows (the
  // left brow's bottom row was the browL gap the grid measured at -18 luma)
  let browShapeM: FaceFitData['browShape'] | undefined;
  if (opts.parse) {
    const L = opts.parse.labels;
    const browSide = (key: 'sl' | 'sr'): { dx0: number; dx1: number; top: number; bot: number } | null => {
      const label = key === 'sl' ? FACE_PARSE_CLASSES.lBrow : FACE_PARSE_CLASSES.rBrow;
      let x0 = 999, x1 = -1, top = 999, bot = -1;
      for (let y = Math.max(0, Math.round(yHairline)); y < Math.min(H, Math.round(yHairline + 0.55 * faceHpx)); y++) {
        for (let x = 0; x < W; x++) {
          if (L[y * W + x] === label) {
            x0 = Math.min(x0, x); x1 = Math.max(x1, x);
            top = Math.min(top, y); bot = Math.max(bot, y);
          }
        }
      }
      if (x1 < 0 || bot - top < 2) return null;
      return {
        dx0: +((x0 - centerX) / faceHpx).toFixed(3),
        dx1: +((x1 - centerX) / faceHpx).toFixed(3),
        top: +((top - yHairline) / faceHpx).toFixed(3),
        bot: +((bot - yHairline) / faceHpx).toFixed(3),
      };
    };
    browShapeM = { left: browSide('sl'), right: browSide('sr') };
  }

  // the EAR-TRACED silhouette (v23): the outline anchors at the ear rows
  // rise to the MEASURED contour's outer edge (the parse mask's own ear
  // segmentation, row by row — no profile formula). The outline, the line
  // art and the ear slab then all trace the photo's ear.
  const raiseEar = (tbl: Array<[number, number]>, band: { top: number; bot: number; poke?: number; contour?: Array<[number, number, number]> } | null): Array<[number, number]> => {
    const c = band?.contour;
    if (!c || c.length < 4) return tbl;
    const outerAt = (t: number): number => {
      if (t <= c[0][0]) return Math.abs(c[0][2]);
      if (t >= c[c.length - 1][0]) return Math.abs(c[c.length - 1][2]);
      for (let i = 0; i < c.length - 1; i++) {
        if (t >= c[i][0] && t <= c[i + 1][0]) {
          const u = (t - c[i][0]) / Math.max(1e-6, c[i + 1][0] - c[i][0]);
          return (Math.abs(c[i][2]) + u * (Math.abs(c[i + 1][2]) - Math.abs(c[i][2])));
        }
      }
      return 0;
    };
    return tbl.map(([t, v]) => {
      if (t < band!.top || t > band!.bot) return [t, v];
      return [t, +Math.max(v, (outerAt(t) * faceHpx) / maxHalfM).toFixed(3)] as [number, number];
    });
  };
  const outlineLR = raiseEar(outlineL, earBandsM.left);
  const outlineRR = raiseEar(outlineR, earBandsM.right);
  // the CURTAIN INNER EDGE (v24): the pre-raise outline rows — the honest
  // VISIBLE skin boundary (temples/ears where hair falls over the face).
  // The line art's face contour draws THIS (the photo's face reads narrow
  // because the hair covers the sides); the raised tables serve the
  // render's silhouette and the ear
  const curtainInnerL = outlineL.map(([t, v]) => [t, v] as [number, number]);
  const curtainInnerR = outlineR.map(([t, v]) => [t, v] as [number, number]);
  // the FACE CONTOUR from the parse SKIN class (v24) — the photo's own
  // visible face, row by row. The walk-based outline tables at the
  // temple/ear rows mix three different objects (the curtain inner edge,
  // the crease, the ear outer — whichever the row's bridge happened to
  // reach) and no drawing can be honest on top of that mix. The skin
  // class is clean: eyes/lips/ears/hair are separate classes, so the
  // span IS the face. The mask's skin is a solid core ~2-4px narrower
  // than the visible skin (soft focus) — compensated per side.
  let faceContourL: Array<[number, number]> | undefined;
  let faceContourR: Array<[number, number]> | undefined;
  if (opts.parse) {
    const L = opts.parse.labels;
    const comp = 0.024;
    const rowsL: Array<[number, number]> = [];
    const rowsR: Array<[number, number]> = [];
    for (let y = Math.max(0, Math.round(yHairline)); y < Math.min(H, Math.round(yHairline + 0.99 * faceHpx)); y += 4) {
      let xL = -1, xR = -1;
      for (let x = 0; x < W; x++) {
        if (L[y * W + x] === FACE_PARSE_CLASSES.skin) { if (xL < 0) xL = x; xR = x; }
      }
      if (xL < 0) continue;
      const t = +((y - yHairline) / faceHpx).toFixed(3);
      rowsL.push([t, +Math.max(0.03, (centerX - xL) / faceHpx + comp).toFixed(3)]);
      rowsR.push([t, +Math.max(0.03, (xR - centerX) / faceHpx + comp).toFixed(3)]);
    }
    if (rowsL.length >= 12) faceContourL = rowsL;
    if (rowsR.length >= 12) faceContourR = rowsR;
  }

  return {
    W, H, faceHpx, yHairline, centerX, faceH, rows, eyeOffset,
    landmarksUsed: !!opts.landmarks,
    skin, hair, anchors,
    gcell: GCELL, gcols, grows, mult: mult.map((v) => Math.round(v * 1000) / 1000),
    fcell, fcols, frows, frgb, fcov, residual, flow,
    curtainInnerL: faceContourL ?? curtainInnerL, curtainInnerR: faceContourR ?? curtainInnerR, outline: outlineM, outlineL: outlineLR, outlineR: outlineRR, hairlineCols, hairHalf: hairM, hairHalfL: hairML, hairHalfR: hairMR, earBand: earLegacy, earBands: earBandsM, paper: paperM, hairDens: hairDensM, browShape: browShapeM,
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

/** the head-box planner geometry from the fit — the SAME tables the renderer
 *  consumes (the measured outline/hair tables, the measured ear window) so
 *  the planner's strands hug exactly the silhouette the renderer drew */
export function fitRegion(fit: FaceFitData): {
  W: number; H: number; fcx: number; yHairline: number; faceH: number; yChin: number;
  earTop: number; earBot: number; earOut: number;
  /** the PER-SIDE ear windows (pixel coords) — the strands must not paint
   *  over an exposed ear; null side = hair covers it */
  earWinL: { top: number; bot: number } | null;
  earWinR: { top: number; bot: number } | null;
  faceHalf: (y: number, side: 1 | -1) => number;
  hairHalf: (y: number, side: 1 | -1) => number;
  /** the hairline ARCH: the skin starts (per column x) at this y — a strand
   *  point below it (and inside the face) lies ON the forehead */
  hairlineYAt: (x: number) => number;
  partX: number; eyeDX: number; eyeYL: number; eyeYR: number; eyeHW: number; EH: number;
  yBrow: number; yMouth: number; mouthHW: number; yNose: number; noseHW: number; yEyes: number;
  /** the PER-SIDE brow boxes (pixel coords) from the parse masks — the
   *  brow hairs plan inside the measured span instead of the analytic
   * ±0.30·maxHalf band (up to 9px inward of the real brows); null = the
   * analytic band serves */
  browBoxL: { x0: number; x1: number; top: number; bot: number } | null;
  browBoxR: { x0: number; x1: number; top: number; bot: number } | null;
} {
  const maxHalf = 0.464 * fit.faceHpx;
  const outlineM = fit.outline ?? null;
  const outL = fit.outlineL, outR = fit.outlineR;
  const faceHalfAt = (y: number, s: 1 | -1): number => {
    const t = (y - fit.yHairline) / fit.faceHpx;
    const tbl = s < 0 ? outL : outR;
    return (tbl ? splineHalfAt(tbl, t) : outlineM ? splineHalfAt(outlineM, t) : outlineHalf(t)) * maxHalf;
  };
  const hairT = fit.hairHalf;
  // the per-column hairline (v17): the measured fringe/part shape; the arch
  // inversion of the outline serves when absent
  const hl = fit.hairlineCols;
  const hairlineYAt = hl && hl.length > 4
    ? (x: number): number => {
      const u = Math.min(1, Math.max(0, x / fit.W)) * (hl.length - 1);
      const i = Math.floor(u);
      const a = hl[Math.min(hl.length - 1, i)];
      const b = hl[Math.min(hl.length - 1, i + 1)];
      return Math.min(fit.H, fit.yHairline + (a + (b - a) * (u - i)) * fit.faceHpx);
    }
    : (() => {
      const table = outlineM ?? OUTLINE;
      let peakIdx = 0;
      for (let k = 1; k < table.length; k++) if (table[k][1] > table[peakIdx][1]) peakIdx = k;
      const archI = table.slice(0, peakIdx + 1);
      return (x: number): number => {
        const dx = Math.abs(x - fit.centerX) / maxHalf;
        if (dx <= archI[0][1]) return fit.yHairline;
        if (dx >= archI[archI.length - 1][1]) return fit.H;
        let i = 0;
        while (i < archI.length - 1 && archI[i + 1][1] < dx) i++;
        const [t1, v1] = archI[i], [t2, v2] = archI[i + 1];
        return fit.yHairline + (t1 + ((dx - v1) / Math.max(1e-6, v2 - v1)) * (t2 - t1)) * fit.faceHpx;
      };
    })();
  // the ear windows PER SIDE (v19): the measured bands; null side = no ear
  // shows on that side (hair covers it — the window never opens, no ear
  // shading draws). Falls back through earBands → the legacy single band.
  const ebs = fit.earBands;
  const win = (b: { top: number; bot: number } | null | undefined): { top: number; bot: number } | null =>
    b ? { top: fit.yHairline + b.top * fit.faceHpx, bot: fit.yHairline + b.bot * fit.faceHpx } : null;
  const earWinL = ebs ? win(ebs.left)
    : fit.earBand && (fit.earBand.side ?? 0) <= 0 ? win(fit.earBand)
    : null;
  const earWinR = ebs ? win(ebs.right)
    : fit.earBand && (fit.earBand.side ?? 0) >= 0 ? win(fit.earBand)
    : null;
  const eb = fit.earBand;
  const earTop = eb === null || eb === undefined ? fit.yHairline + 0.29 * fit.faceHpx : fit.yHairline + eb.top * fit.faceHpx;
  const earBot = eb === null ? fit.yHairline + 0.289 * fit.faceHpx : fit.yHairline + (eb?.bot ?? 0.50) * fit.faceHpx;
  return {
    W: fit.W, H: fit.H, fcx: fit.centerX, yHairline: fit.yHairline, faceH: fit.faceHpx, yChin: fit.H - 0,
    earTop, earBot,
    earWinL, earWinR,
    earOut: maxHalf + 0.08 * fit.faceHpx,
    faceHalf: (y, side) => faceHalfAt(y, side ?? 1),
    // the RENDERER's hair silhouette (the measured table when present) —
    // the strands must clamp to what the base actually draws. Per-side
    // tables (v18) carry the crown lean; each side clamps to its own
    // table's last anchor
    hairHalf: (y, side) => {
      const t = (y - fit.yHairline) / fit.faceHpx;
      const tbl = (side ?? 1) < 0 ? (fit.hairHalfL ?? hairT) : (fit.hairHalfR ?? hairT);
      if (tbl) return splineHalfAt(tbl, Math.min(t, tbl[tbl.length - 1][0])) * fit.faceHpx;
      return hairHalfAt(t) * fit.faceHpx;
    },
    hairlineYAt,
    partX: fit.centerX,
    // the PER-SIDE brow boxes (v21): the mask spans in pixel coords
    browBoxL: fit.browShape?.left
      ? { x0: fit.centerX + fit.browShape.left.dx0 * fit.faceHpx, x1: fit.centerX + fit.browShape.left.dx1 * fit.faceHpx, top: fit.yHairline + fit.browShape.left.top * fit.faceHpx, bot: fit.yHairline + fit.browShape.left.bot * fit.faceHpx }
      : null,
    browBoxR: fit.browShape?.right
      ? { x0: fit.centerX + fit.browShape.right.dx0 * fit.faceHpx, x1: fit.centerX + fit.browShape.right.dx1 * fit.faceHpx, top: fit.yHairline + fit.browShape.right.top * fit.faceHpx, bot: fit.yHairline + fit.browShape.right.bot * fit.faceHpx }
      : null,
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

/** the planner bridge ---- */
import { StrokePlanner, type PlannerStroke } from './stroke-planner.js';

/** a convolution record as the ops layer accepts it (the op stamps
 *  `kind: 'conv'` on top when persisting) */
export interface ConvRecord {
  tool: 'blur' | 'smudge' | 'warp' | 'dodge' | 'burn' | 'sponge';
  points: Array<{ x: number; y: number; pressure?: number }>;
  size: number;
  strength: number;
  seed?: number;
}

/** BOUNDARY SOFTEN (the wall-1 capability on the face line): small blur
 *  records walking the MEASURED silhouette edges — the face outline and
 *  the hair curtains — so the crisp paint edge gains the reference's
 *  soft-focus read. The same tables the renderer consumed (v15) now drive
 *  the finishing pass; points land exactly on the drawn boundary. Pure
 *  function of the fit (deterministic). */
export function planBoundarySoften(
  fit: FaceFitData,
  opts?: { size?: number; strength?: number },
): ConvRecord[] {
  const g = fitRegion(fit);
  const F = fit.faceHpx;
  // the reference's silhouette gradient is ~8px wide (lens soft-focus);
  // a strip narrower than that leaves the boundary cells' ΔE untouched
  const size = +(opts?.size ?? Math.max(5, 0.045 * F)).toFixed(2);
  const strength = opts?.strength ?? 0.65;
  const step = Math.max(2, 0.016 * F);
  const yTop = fit.yHairline + 0.06 * F;
  const yBot = Math.min(fit.H - 1, fit.yHairline + 0.96 * F);
  const edge = (half: (y: number, s: 1 | -1) => number, s: 1 | -1, yFrom: number, yTo: number): ConvRecord => {
    const points: Array<{ x: number; y: number; pressure?: number }> = [];
    for (let y = yFrom; y <= yTo; y += step) {
      const h = half(y, s);
      if (h <= 1) continue;
      points.push({ x: +(g.fcx + s * h).toFixed(2), y: +y.toFixed(2), pressure: 1 });
    }
    return { tool: 'blur', points, size, strength };
  };
  return [
    edge(g.faceHalf, -1, yTop, yBot),
    edge(g.faceHalf, 1, yTop, yBot),
    // the curtains run past the chin to the box bottom
    edge(g.hairHalf, -1, fit.yHairline + 0.10 * F, Math.min(fit.H - 1, fit.yHairline + 1.15 * F)),
    edge(g.hairHalf, 1, fit.yHairline + 0.10 * F, Math.min(fit.H - 1, fit.yHairline + 1.15 * F)),
    // the CROWN arc: the photo's dome tip is lens-blurred into the paper —
    // the crisp painted cap reads as a hard sticker there. Both dome edges
    // walk from the apex down to where the curtain walk takes over
    (() => {
      const points: Array<{ x: number; y: number; pressure?: number }> = [];
      const tApex = Math.min(-0.24, -fit.yHairline / F);
      for (let t = tApex; t <= -0.20; t += step / F) {
        const y = fit.yHairline + t * F;
        const h = g.hairHalf(y, 1);
        if (h <= 1.5) continue;
        points.push({ x: +(g.fcx - h).toFixed(2), y: +y.toFixed(2), pressure: 1 });
        points.push({ x: +(g.fcx + h).toFixed(2), y: +y.toFixed(2), pressure: 1 });
      }
      return { tool: 'blur' as const, points, size, strength };
    })(),
    // the HAIRLINE sweep (the measured fringe/part curve): the arch band's
    // skin/hair seam is the face's most visible boundary — without this
    // walk the part line reads as a crack
    (() => {
      const points: Array<{ x: number; y: number; pressure?: number }> = [];
      const browY = fit.yHairline + (fit.rows.brow ?? 0.283) * F;
      const xL = g.fcx - g.faceHalf(browY, -1), xR = g.fcx + g.faceHalf(browY, 1);
      for (let x = Math.max(1, xL); x <= Math.min(fit.W - 1, xR); x += step) {
        const y = g.hairlineYAt(x);
        if (y <= fit.yHairline - 0.25 * F || y >= fit.yHairline + 0.55 * F) continue;
        points.push({ x: +x.toFixed(2), y: +y.toFixed(2), pressure: 1 });
      }
      return { tool: 'blur' as const, points, size, strength };
    })(),
  ].filter((r) => r.points.length >= 2);
}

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
  const own = fit.ownerFace ? { ...fit.ownerFace } : undefined; // fractions: scale-free
  return {
    ...fit,
    ownerFace: own,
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
  // the ear boxes ride the MEASURED band (the old 0.575·F guess centred the
  // detail repaint on mouth-height rectangles)
  const ebM = fit.earBand ? (fit.earBand.top + fit.earBand.bot) / 2 : 0.395;
  const ebH = fit.earBand ? Math.max(0.09, (fit.earBand.bot - fit.earBand.top) / 2 + 0.035) : 0.105;
  return {
    eyeL: box(fit.centerX - 0.163 * F, eyeY + fit.eyeOffset.left * F, 0.135 * F, 0.085 * F),
    eyeR: box(fit.centerX + 0.163 * F, eyeY + fit.eyeOffset.right * F, 0.135 * F, 0.085 * F),
    earL: box(fit.centerX - (fh + 0.042 * F), fit.yHairline + ebM * F, 0.062 * F, ebH * F),
    earR: box(fit.centerX + (fh + 0.042 * F), fit.yHairline + ebM * F, 0.062 * F, ebH * F),
    mouth: box(fit.centerX, fit.yHairline + fit.rows.mouth * F + 0.010 * F, 0.185 * F, 0.075 * F),
    nose: box(fit.centerX, fit.yHairline + fit.rows.noseBase * F - 0.030 * F, 0.150 * F, 0.070 * F),
  };
}

/** the shared renderHead spec for a fit — every fitted-render call site
 *  (faceRender op, faceDetailRender, the panel, the scripts) spreads this so
 *  they cannot drift about which tables serve: the MEASURED silhouette
 *  tables (v15) when the fit carries them, the canon tables otherwise */
export function headSpecFromFit(fit: FaceFitData): {
  faceH: number; rowRatios: { brow: number; eyes: number; noseBase: number; mouth: number };
  eyeOffset: { left: number; right: number };
  outlineAnchors: Array<[number, number]> | undefined;
  outlineLAnchors: Array<[number, number]> | undefined;
  outlineRAnchors: Array<[number, number]> | undefined;
  hairlineCols: number[] | undefined;
  hairAnchors: Array<[number, number]> | undefined;
  hairLAnchors: Array<[number, number]> | undefined;
  hairRAnchors: Array<[number, number]> | undefined;
  earBand: { top: number; bot: number; side?: 1 | -1 } | null | undefined;
  earBands: { left: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null; right: { top: number; bot: number; earring: boolean; poke?: number; contour?: Array<[number, number, number]> } | null } | null | undefined;
  ownerFace?: {
    faceTopF: number; faceBotF: number;
    rows: Array<[number, number]>;
    earRowsL?: Array<[number, number, number]>; earRowsR?: Array<[number, number, number]>;
    hairRows?: Array<[number, number, number]>;
    neckRows?: Array<[number, number, number]>;
    tracedStrokes?: Array<Array<[number, number]>>;
  };
  eyeDxOff?: { left?: number; right?: number };
  browShape: {
    left: { dx0: number; dx1: number; top: number; bot: number } | null;
    right: { dx0: number; dx1: number; top: number; bot: number } | null;
  } | null | undefined;
  curtainInnerL: Array<[number, number]> | undefined;
  curtainInnerR: Array<[number, number]> | undefined;
  fit: NonNullable<Parameters<typeof renderHeadRef>[3]['fit']>;
} {
  return {
    faceH: fit.faceH, rowRatios: fit.rows, eyeOffset: fit.eyeOffset,
    outlineAnchors: fit.outline, outlineLAnchors: fit.outlineL, outlineRAnchors: fit.outlineR,
    hairlineCols: fit.hairlineCols, hairAnchors: fit.hairHalf, hairLAnchors: fit.hairHalfL, hairRAnchors: fit.hairHalfR, earBand: fit.earBand, earBands: fit.earBands, browShape: fit.browShape,
    curtainInnerL: fit.curtainInnerL, curtainInnerR: fit.curtainInnerR,
    ownerFace: fit.ownerFace,
    fit: {
      skin: fit.skin, hair: fit.hair,
      grid: { cell: fit.gcell, cols: fit.gcols, rows: fit.grows, mult: fit.mult },
      residual: fit.residual, flow: fit.flow, fcell: fit.fcell, fcols: fit.fcols, frows: fit.frows,
      paper: fit.paper,
    },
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
    ...headSpecFromFit(fit),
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
  counts?: { hairStrands?: number; hairLocks?: number; flyaways?: number; glints?: number },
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
