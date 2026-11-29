/**
 * Portrait ink (the iteration list's §5): the line art reconciled with the
 * paint. `demo/paint/g-ink.ts` is the hand-made run; these are its rules.
 *
 * The ink is classified by GEOMETRY against the region masks — never by
 * picking strokes:
 *
 *   KEPT      lines that still describe the paint: the face outline and
 *             hairline, the hair's inner wave lines, the neck sides, and
 *             everything inside the protected boxes (an ear's outline lies
 *             ON the subject's edge, where the fringe rule would cut it)
 *   REMOVED   ink outside the painted subject or within 6px of its outer
 *             edge (an old contour floats off the photo's edge), the old
 *             feature lines (brows, eye outlines — the paint carries them
 *             now), anything in the removal boxes, ink lying on a black
 *             top, compact specks (never a thin short stroke: a hand-drawn
 *             ear hook is one), hair strokes that run against the measured
 *             flow, ink inside the hair
 *   DRAWN     every kept stroke re-inked at one width and one tone; the
 *             jaw line re-drawn as one smooth curve where the ink says it
 *             runs; the outer silhouette; the neckline
 *
 * and the under-jaw shadow — a soft band laid just below the jaw line — is
 * a layer of its own.
 *
 * Dual-target: planes in, planes out; the drawing goes through the
 * structural `PortraitPlatform`.
 */
import { bboxOf, components, dilate, erode, gaussBlur, lumaPlane, tensorFlow } from './portrait-fields.js';
import { PARSE, type PortraitFrame, type PortraitRegions } from './portrait-regions.js';
import { PortraitPad, pathOfSubpaths, polylinePath, type PortraitPlatform } from './portrait-platform.js';
import { traceMaskToSubpaths } from './trace.js';

type RGB = [number, number, number];
export type Box = [number, number, number, number];

export interface PortraitInkParams {
  /** boxes [x0, y0, x1, y1] (inclusive) where no rule removes ink (default:
   *  each ear's piece, grown a little) */
  keep?: Box[];
  /** boxes [x0, y0, x1, y1] (inclusive) of ink that goes whole — shapes the
   *  paint replaced (an old collar, a nose stroke) */
  remove?: Box[];
  /** where the jaw line is looked for — the box [x0, y0, x1, y1] and the
   *  column `x` under the chin to track outward from (default: under the
   *  mouth, across most of the face) */
  jaw?: { box: Box; x: number };
  /** false: the jaw line is still tracked and the ink's own stroke removed in
   *  its band, but none is drawn — the paint carries the jaw (default drawn) */
  jawLine?: boolean;
  /** false: no ink over the skin region — a glaze paints its every edge, and
   *  a line on a painted edge reads as a mask's; the jaw is then not looked
   *  for unless `jaw` is given */
  overSkin?: boolean;
  /** false: the neckline is not inked */
  neckline?: boolean;
  /** the ink tone (default [46, 36, 33]) */
  color?: RGB;
}

export interface PortraitInk {
  /** the reconciled line art, RGBA8 */
  rgba: Uint8ClampedArray;
  /** the under-jaw shadow, RGBA8; null when no jaw line was found */
  shadow: Uint8ClampedArray | null;
  notes: string[];
}

/** where the jaw line is looked for when not given: under the mouth, as
 *  wide as four fifths of the face class, as deep as the mouth is below
 *  the nose's base. */
function defaultJaw(labels: ArrayLike<number>, w: number, h: number): { box: Box; x: number } | null {
  const boxOf = (classes: number[], minSize: number): Box | null => {
    const set = new Set(classes);
    const bin = new Float32Array(w * h);
    for (let i = 0; i < bin.length; i++) bin[i] = set.has(labels[i]) ? 1 : 0;
    const { lab, comps } = components(bin, w, h);
    const keep = new Set(comps.filter((k) => k.size >= minSize).map((k) => k.label));
    return bboxOf(lab, w, h, (i) => keep.has(lab[i]));
  };
  const face = boxOf([PARSE.skin], 40), nose = boxOf([PARSE.nose], 40), lips = boxOf([PARSE.lipLower], 40);
  if (!face || !nose || !lips) return null;
  const cx = (nose[0] + nose[2]) / 2;
  const half = ((face[2] - face[0]) * 0.8) / 2;
  const y0 = lips[3] + 2;
  return { box: [Math.round(cx - half), y0, Math.round(cx + half), Math.round(y0 + 1.18 * (lips[3] - nose[3]))], x: Math.round(cx) };
}

export function reconcilePortraitInk(
  platform: PortraitPlatform, ink: ArrayLike<number>, d: ArrayLike<number>, labels: ArrayLike<number>,
  regions: PortraitRegions, w: number, h: number, frame: PortraitFrame | null, params: PortraitInkParams = {},
): PortraitInk {
  const N = w * h;
  const notes: string[] = [];
  const photoLuma = lumaPlane(d, N);
  const bin = (m: Float32Array): Float32Array => { const b = new Float32Array(N); for (let i = 0; i < N; i++) b[i] = m[i] >= 0.5 ? 1 : 0; return b; };
  const skinM = regions.skin, hairM = regions.hair, clothM = regions.cloth;
  const subject = new Float32Array(N);
  for (let i = 0; i < N; i++) subject[i] = skinM[i] >= 0.5 || hairM[i] >= 0.5 || clothM[i] >= 0.5 ? 1 : 0;
  const inkOn = (i: number): boolean => ink[i * 4 + 3] > 40;

  // THE EARS are the owner's drawing, and an ear's outline lies ON the
  // subject's edge: the geometric rules would cut those strokes into dashes.
  let keep = params.keep;
  if (!keep) {
    keep = [];
    const ears = new Float32Array(N);
    for (let i = 0; i < N; i++) ears[i] = labels[i] === PARSE.earA || labels[i] === PARSE.earB ? 1 : 0;
    const { lab, comps } = components(ears, w, h);
    for (const c of comps) {
      if (c.size < 60) continue;
      const b = bboxOf(lab, w, h, (i) => lab[i] === c.label);
      if (b) keep.push([b[0] - 12, b[1] - 12, b[2] + 14, b[3] + 26]);
    }
  }
  const inKeep = (i: number): boolean => {
    const x = i % w, y = (i - x) / w;
    return keep!.some(([a, b, c, e]) => x >= a && x <= c && y >= b && y <= e);
  };

  // ------------------------------------------------------------ 1. classify ----
  const remove = new Uint8Array(N);
  if (params.overSkin === false) for (let i = 0; i < N; i++) if (skinM[i] >= 0.5) remove[i] = 1;
  { // outside the subject / on its outer fringe
    const inner = erode(subject, w, h, 6);
    for (let i = 0; i < N; i++) if ((!subject[i] || !inner[i]) && !inKeep(i)) remove[i] = 1;
  }
  { // the old feature lines. The old eye outlines run ~12px under the eye
    // class (a scrap of the lower arc survived a 9px zone); the brows need less
    const eye = new Float32Array(N), brow = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (labels[i] === PARSE.eyeA || labels[i] === PARSE.eyeB) eye[i] = 1;
      else if (labels[i] === PARSE.browA || labels[i] === PARSE.browB) brow[i] = 1;
    }
    const fzE = dilate(eye, w, h, 17), fzB = dilate(brow, w, h, 9);
    for (let i = 0; i < N; i++) if (fzE[i] || fzB[i]) remove[i] = 1;
  }
  for (const [x0, y0, x1, y1] of params.remove ?? []) {
    for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x++) remove[y * w + x] = 1;
  }
  { // strokes lying on a dark top, or in the last 8px of hair above it: on
    // the dark they read as scratches
    const nearTop = dilate(bin(clothM), w, h, 8);
    let scratched = 0;
    for (let i = 0; i < N; i++) {
      if (!nearTop[i]) continue;
      if (photoLuma[i] < 62 && !inKeep(i)) { if (ink[i * 4 + 3] > 8 && !remove[i]) scratched++; remove[i] = 1; }
    }
    notes.push(`ink px removed over the dark top: ${scratched}`);
  }
  { // specks: small AND compact. Area alone deleted a hand-drawn ear stroke
    // (a 25px-long, 1px hook) — a thin short line is never a speck
    const on = new Float32Array(N);
    for (let i = 0; i < N; i++) on[i] = inkOn(i) && !remove[i] ? 1 : 0;
    const { lab, comps } = components(on, w, h);
    const speck = new Set<number>();
    for (const c of comps) {
      if (c.size >= 30) continue;
      const b = bboxOf(lab, w, h, (i) => lab[i] === c.label);
      if (b && Math.max(b[2] - b[0], b[3] - b[1]) <= 7) speck.add(c.label);
    }
    let dropped = 0;
    for (let i = 0; i < N; i++) if (lab[i] && speck.has(lab[i])) { remove[i] = 1; dropped++; }
    notes.push(`ink components ${comps.length} | compact specks dropped ${speck.size} (${dropped} px)`);
  }
  { // ink inside the hair must run WITH the hair: a stroke whose own axis is
    // more than ~35° off the measured flow is a stray — a tracer that
    // followed blur, not strands
    const on = new Float32Array(N);
    for (let i = 0; i < N; i++) on[i] = inkOn(i) && !remove[i] ? 1 : 0;
    const { lab, comps } = components(on, w, h);
    const flow = tensorFlow(photoLuma, w, h, 3.2, 10);
    const stray = new Set<number>();
    for (const c of comps) {
      if (c.size < 25) continue;
      let n = 0, inHair = 0, earN = 0, mx = 0, my = 0;
      const px: number[] = [];
      for (let i = 0; i < N; i++) if (lab[i] === c.label) { const x = i % w, y = (i - x) / w; mx += x; my += y; px.push(i); n++; if (hairM[i] >= 0.5) inHair++; if (inKeep(i)) earN++; }
      if (inHair < n * 0.7 || earN > n * 0.25) continue;
      mx /= n; my /= n;
      let sxx = 0, sxy = 0, syy = 0, vx = 0, vy = 0;
      for (const i of px) { const x = (i % w) - mx, y = Math.floor(i / w) - my; sxx += x * x; sxy += x * y; syy += y * y; vx += flow.cx[i] * flow.rel[i]; vy += flow.sy[i] * flow.rel[i]; }
      const tr = sxx + syy, disc = Math.sqrt(Math.max(0, tr * tr - 4 * (sxx * syy - sxy * sxy)));
      if (tr <= 0 || disc / tr < 0.8) continue; // not a line
      if (Math.hypot(vx, vy) / n < 0.15) continue; // the flow is not measurable here
      const align = Math.abs(Math.cos(2 * (0.5 * Math.atan2(2 * sxy, sxx - syy) - 0.5 * Math.atan2(vy, vx))));
      if (align < 0.65) stray.add(c.label);
    }
    let dropped = 0;
    for (let i = 0; i < N; i++) if (lab[i] && stray.has(lab[i])) { remove[i] = 1; dropped++; }
    notes.push(`hair strokes against the flow removed: ${stray.size} (${dropped} px)`);
  }
  { // no ink inside the hair: its strands are strokes now, and old ink lines
    // there read as isolated dark lines against the dark mass
    const hairIn = erode(bin(hairM), w, h, 3);
    let dropped = 0;
    for (let i = 0; i < N; i++) if (hairIn[i] > 0.5 && !remove[i] && !inKeep(i) && ink[i * 4 + 3] > 8) { remove[i] = 1; dropped++; }
    notes.push(`ink px removed inside the hair: ${dropped}`);
  }

  // THE JAW LINE as one curve. The ink says WHERE the jaw is; its thinned
  // path came with a kink at the chin and stair steps. Tracked from the chin
  // outward — each column takes the ink run nearest the previous column's,
  // so the neck-side lines that meet the jaw at its ends are not swallowed —
  // then smoothed and re-drawn at the same place.
  const jawY = new Float32Array(w).fill(-1);
  let ja = 0, jb = -1;
  const jaw = params.overSkin === false && params.jaw === undefined ? null : (params.jaw ?? defaultJaw(labels, w, h));
  if (jaw) {
    const [jx0, jy0, jx1, jy1] = jaw.box;
    const runs = (x: number): Array<[number, number]> => {
      const out: Array<[number, number]> = [];
      let st = -1;
      for (let y = jy0; y <= jy1 + 1; y++) {
        const i = y * w + x;
        const on = y <= jy1 && skinM[i] >= 0.5 && ink[i * 4 + 3] > 60;
        if (on && st < 0) st = y;
        if (!on && st >= 0) { out.push([st, y - 1]); st = -1; }
      }
      return out;
    };
    const mid = (x: number, a: number, b: number): number => { let sw = 0, sy = 0; for (let y = a; y <= b; y++) { const wt = ink[(y * w + x) * 4 + 3]; sw += wt; sy += wt * y; } return sy / sw; };
    const x0 = Math.max(jx0, Math.min(jx1, jaw.x));
    if (jy0 >= 0 && jy1 < h && x0 >= 0 && x0 < w) {
      { const rr = runs(x0); if (rr.length) { const [a, b] = rr[rr.length - 1]; jawY[x0] = mid(x0, a, b); } }
      if (jawY[x0] >= 0) {
        for (const dir of [-1, 1]) {
          let prev = jawY[x0];
          for (let x = x0 + dir; x >= jx0 && x <= jx1; x += dir) {
            let best = -1, bestD = 2.4;
            for (const [a, b] of runs(x)) {
              if (b - a > 16) continue; // a line running steeply: the neck's side
              const c = mid(x, a, b), dd = Math.abs(c - prev);
              if (dd < bestD) { bestD = dd; best = c; }
            }
            if (best < 0) break;
            jawY[x] = best; prev = best;
          }
        }
        ja = x0; jb = x0;
        while (ja > jx0 && jawY[ja - 1] >= 0) ja--;
        while (jb < jx1 && jawY[jb + 1] >= 0) jb++;
        const sm = (win: number): void => {
          const src = Float32Array.from(jawY);
          for (let x = ja; x <= jb; x++) { let a = 0, k = 0; for (let dlt = -win; dlt <= win; dlt++) { const xx = Math.max(ja, Math.min(jb, x + dlt)); a += src[xx]; k++; } jawY[x] = a / k; }
        };
        sm(14); sm(14);
        // the original stroke goes, in a band around the curve (a box would
        // have cut the neck-side lines where they pass under the jaw's ends)
        for (let x = ja - 3; x <= jb + 3; x++) {
          const yl = jawY[Math.max(ja, Math.min(jb, x))];
          for (let y = Math.round(yl) - 9; y <= Math.round(yl) + 9; y++) remove[y * w + x] = 1;
        }
        notes.push(`jaw line tracked over x ${ja}..${jb} | y ${jawY[ja].toFixed(1)} at the left end, ${jawY[x0].toFixed(1)} under the chin, ${jawY[jb].toFixed(1)} at the right end`);
      }
    }
  }
  if (jb < ja) notes.push('jaw line: no ink found under the chin — left as it is');
  let kept = 0, gone = 0;
  for (let i = 0; i < N; i++) { if (ink[i * 4 + 3] <= 8) continue; if (remove[i]) gone++; else kept++; }
  notes.push(`ink px kept ${kept}, removed ${gone}`);

  const INK: RGB = params.color ?? [46, 36, 33];

  // --- the under-jaw shadow, anchored on the jaw line --------------------------
  // In the photo the neck is in shadow right under the jaw; the line is that
  // shadow's edge. A soft band is laid 1-15px BELOW the line (never above it).
  let shadow: Uint8ClampedArray | null = null;
  if (jb >= ja) {
    const band = new Float32Array(N);
    const BAND = 15;
    for (let x = 0; x < w; x++) {
      const yl = jawY[x];
      if (yl < 0) continue;
      for (let dlt = 1; dlt <= BAND; dlt++) {
        const y = Math.round(yl + dlt);
        if (y >= h) break;
        band[y * w + x] = Math.max(band[y * w + x], Math.pow(1 - dlt / BAND, 1.5));
      }
    }
    const soft = gaussBlur(band, w, h, 2.6);
    shadow = new Uint8ClampedArray(N * 4);
    for (let i = 0; i < N; i++) { const a = Math.min(1, soft[i]) * skinM[i]; shadow[i * 4] = 170; shadow[i * 4 + 1] = 128; shadow[i * 4 + 2] = 116; shadow[i * 4 + 3] = Math.round(a * 255 * 0.34); }
  }

  // --------------------------------------------------------------- 2. draw ----
  const layer = platform.createCanvas(w, h);
  const g = layer.getContext('2d');
  // the kept strokes, re-inked at ONE width: a 1.15px blur smooths the
  // thinned strokes' path, then the blurred field is divided by the stroke's
  // own peak (a 5px max along it) and cut at a fixed share of that peak — so
  // a 1px hair line and a 2.5px jaw line both come out ≈ 2.3px.
  { const id = g.createImageData(w, h);
    const a0 = new Float32Array(N);
    for (let i = 0; i < N; i++) a0[i] = remove[i] ? 0 : ink[i * 4 + 3] / 255;
    const a1 = gaussBlur(a0, w, h, 1.15);
    const peak = dilate(a1, w, h, 5);
    // a line in the MIDDLE of the skin (≥ 4px from any other region — a jaw
    // line, an ear's inner strokes) is a light guide, not an outline: an
    // equal-weight line there reads as a mask's edge.
    const deepSkin = erode(bin(skinM), w, h, 4);
    for (let i = 0; i < N; i++) {
      const share = a1[i] / Math.max(0.06, peak[i]);
      const t = Math.max(0, Math.min(1, (share - 0.55) / 0.25));
      const faint = Math.min(1, peak[i] * 2.2) * (deepSkin[i] > 0.5 ? 0.42 : 1); // very light strokes stay light
      const a = Math.round((t * t * (3 - 2 * t)) * faint * 255);
      id.data[i * 4] = INK[0]; id.data[i * 4 + 1] = INK[1]; id.data[i * 4 + 2] = INK[2]; id.data[i * 4 + 3] = a;
    }
    g.putImageData(id, 0, 0);
  }
  // the jaw line, re-drawn: one even curve — light under the chin, where the
  // photo turns from the chin into the neck over a wide gradient and the
  // shadow band below carries the form; firmer toward the jaw's angles
  const jawCols = jb - ja + 1;
  if (jawCols > 20 && params.jawLine !== false) {
    const hw = (k: number, count: number): number => { const t = k / (count - 1); return (0.55 + 0.7 * Math.pow(Math.abs(Math.cos(Math.PI * t)), 1.4)) * (0.6 + 0.4 * Math.min(1, Math.min(t, 1 - t) / 0.07)); };
    const jp = new PortraitPad(platform, 0, 0, w, h);
    jp.ctx.fillStyle = 'rgba(46,36,33,0.5)';
    jp.ctx.beginPath();
    for (let x = ja; x <= jb; x++) { const k = x - ja; if (x === ja) jp.ctx.moveTo(x + 0.5, jawY[x] - hw(k, jb - ja + 1)); else jp.ctx.lineTo(x + 0.5, jawY[x] - hw(k, jb - ja + 1)); }
    for (let x = jb; x >= ja; x--) jp.ctx.lineTo(x + 0.5, jawY[x] + hw(x - ja, jb - ja + 1));
    jp.ctx.closePath(); jp.ctx.fill();
    jp.commit(g, { blur: 0.55 });
  }
  /** stroke the outline of a binary mask, only where it runs next to `near` */
  const strokeOutline = (mask: Float32Array, width: number, near: Float32Array | null, nearR: number, clip: ((x: number, y: number) => boolean) | null, colour: RGB = INK): number => {
    const u8 = new Uint8Array(N);
    for (let i = 0; i < N; i++) u8[i] = mask[i] >= 0.5 ? 255 : 0;
    const subs = traceMaskToSubpaths(u8, w, h, 128, 1.8);
    const pad = new PortraitPad(platform, 0, 0, w, h);
    const c = pad.ctx;
    c.strokeStyle = `rgb(${colour.join(',')})`;
    c.lineWidth = width;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.save();
    if (near) {
      const grown = dilate(near, w, h, nearR);
      const v = new Uint8Array(N);
      for (let i = 0; i < N; i++) v[i] = grown[i] >= 0.5 ? 255 : 0;
      c.clip(pathOfSubpaths(platform, traceMaskToSubpaths(v, w, h, 128, 1.5)));
    }
    c.beginPath();
    for (const s of subs) {
      const a = s.points;
      if (a.length < 2) continue;
      c.moveTo(a[0].x, a[0].y);
      for (let i = 1; i <= a.length; i++) {
        const p = a[i - 1], q = a[i % a.length];
        if (p.h2 && q.h1) c.bezierCurveTo(p.h2.x, p.h2.y, q.h1.x, q.h1.y, q.x, q.y); else c.lineTo(q.x, q.y);
      }
      c.closePath();
    }
    c.stroke();
    c.restore();
    // clip boxes afterwards (a canvas clip cannot express "not the bottom edge")
    const px = c.getImageData(0, 0, w, h);
    let drawn = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (px.data[o + 3] && clip && !clip(x, y)) px.data[o + 3] = 0;
      if (px.data[o + 3] > 40) drawn++;
    }
    c.putImageData(px, 0, 0);
    pad.commit(g);
    return drawn;
  };
  // the outer silhouette: the hair's top and sides + the shoulder tops. Not
  // the photo's cut edges: the bottom and the two vertical cuts stay open.
  const onOpenEdge = frame
    ? (x: number, y: number): boolean => y < frame.keep - 2 && x > frame.cutL + 14 && x < frame.cutR - 11
    : () => true;
  // thin and lighter: a dark shape on a light ground is its own edge — the
  // line only suggests where the silhouette runs
  notes.push(`silhouette px ${strokeOutline(subject, 1.4, null, 0, onOpenEdge, [84, 68, 60])}`);
  // the neckline: the skin's outline where it meets the cloth
  if (params.neckline !== false) notes.push(`neckline px ${strokeOutline(skinM, 1.8, clothM, 5, null)}`);
  return { rgba: g.getImageData(0, 0, w, h).data, shadow, notes };
}
