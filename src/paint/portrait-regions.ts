/**
 * Portrait regions (the iteration list's §5): the three painting regions —
 * skin, hair, cloth — as masks, each the face parser's class shape resolved
 * against the photo. `demo/paint/a-regions.ts` is the hand-made run of this
 * measurement; these are its functions, parameterized.
 *
 * A region starts as the parser's class shape: smoothed, hole-filled, kept
 * as its largest pieces. Its boundary then moves onto the photo's own edge:
 * within a few px either side of the parse boundary, each run end goes to
 * the strongest luminance step of its row (upright stretches) or column
 * (flat ones) — and the ends are chained into TRACKS and smoothed along
 * them, because a boundary snapped scan line by scan line is a comb. Pixels
 * the parser left unassigned inside the subject take the region that
 * reaches them first. Hair lies over skin, skin over cloth, and each region
 * overlaps its lower neighbour before a 1px feather.
 *
 * Dual-target: pure functions over planes. No photo tone leaves here.
 */
import {
  bboxOf, components, dilate, erode, fillHoles, gaussBlur, keepLargest, lumaPlane, smooth1D, smoothBinary,
} from './portrait-fields.js';

/** The parser's labels as this export numbers them — measured on the
 *  portrait photo against its overlay: 12 is the UPPER lip and 13 the
 *  lower, 14 the neck, 16 the cloth, 17 the hair. */
export const PARSE = {
  background: 0, skin: 1, browA: 2, browB: 3, eyeA: 4, eyeB: 5, earA: 7, earB: 8,
  nose: 10, lipUpper: 12, lipLower: 13, neck: 14, cloth: 16, hair: 17,
} as const;

export interface PortraitFrame {
  /** the photo's bottom cut: the subject's last dark row */
  bottom: number;
  /** the last row kept as it is; below it the masks repeat that row */
  keep: number;
  /** the photo's two vertical cuts (the masks end inside them) */
  cutL: number;
  cutR: number;
}

export interface PortraitRegionParams {
  /** the low-pass that rounds each class shape before it is thresholded (px, default 3.6) */
  smooth?: number;
  /** a luminance step counts as an edge from this mean 4px difference (default 35) */
  snapStep?: number;
  /** how far toward the neighbour a boundary may move (px, default 10) */
  snapOut?: number;
  /** "dark" photo pixels that are cloth when they are not hair (luma below, default 62) */
  darkLuma?: number;
  /** the backdrop: unlabelled pixels brighter than this (default 200) */
  backdropLuma?: number;
  /** the cloth keeps its n largest pieces of at least minSize px (default 3, 3000) */
  clothKeep?: [number, number];
  /** boxes [x0, y0, x1, y1] (inclusive) over each ear's top where a tongue of
   *  hair that dips in front of the ear's root is closed over as skin */
  notch?: Array<[number, number, number, number]>;
  /** when `notch` is not given: one box over the top of each ear piece */
  notchFromEars?: boolean;
  /** `auto`: cut every region on the photo's own edges when the photo has a
   *  white surround; `none`: leave them (default auto) */
  frame?: 'auto' | 'none';
  /** the columns [x0, x1) probed for the subject's bottom row (default: the
   *  middle third of the cloth) */
  bottomProbe?: [number, number];
}

export interface PortraitRegions {
  /** the painted masks, 0..1, feathered */
  skin: Float32Array;
  hair: Float32Array;
  cloth: Float32Array;
  /** the photo's cut edges the regions were cut on, null when none */
  frame: PortraitFrame | null;
  /** what the stage measured, for the op's log */
  notes: string[];
}

const union = (a: Float32Array, b: Float32Array): Float32Array => { const o = new Float32Array(a.length); for (let i = 0; i < o.length; i++) o[i] = a[i] || b[i] ? 1 : 0; return o; };
const subtract = (a: Float32Array, b: Float32Array): Float32Array => { const o = new Float32Array(a.length); for (let i = 0; i < o.length; i++) o[i] = a[i] && !b[i] ? 1 : 0; return o; };
const area = (m: Float32Array): number => { let n = 0; for (let i = 0; i < m.length; i++) n += m[i]; return n; };

/** The photo's own cut edges: the subject's last dark row across the probe
 *  columns, and the white columns to its left and right. Null when the photo
 *  has no white surround. */
export function measurePortraitFrame(
  d: ArrayLike<number>, w: number, h: number, probe: [number, number],
  darkLuma = 110, whiteLuma = 245,
): PortraitFrame | null {
  const lum = (x: number, y: number): number => 0.299 * d[(y * w + x) * 4] + 0.587 * d[(y * w + x) * 4 + 1] + 0.114 * d[(y * w + x) * 4 + 2];
  const corner = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]].every(([x, y]) => lum(x, y) > whiteLuma);
  if (!corner) return null;
  let bottom = 0;
  for (let y = h - 1; y >= 0 && !bottom; y--) for (let x = Math.max(0, probe[0]); x < Math.min(w, probe[1]); x++) if (lum(x, y) < darkLuma) { bottom = y; break; }
  if (!bottom) return null;
  let cutL = 0, cutR = w - 1;
  while (cutL < w - 1 && lum(cutL, bottom - 1) > whiteLuma) cutL++;
  while (cutR > 0 && lum(cutR, bottom - 1) > whiteLuma) cutR--;
  return { bottom, keep: bottom - 7, cutL, cutR };
}

interface SnapRec { a: number; p: number; sn: number; side: -1 | 1 }

/** A region boundary snapped onto the photo's edge. Within ±OUT px of the
 *  parse boundary toward `near`, and IN px into the region, each run end
 *  moves to the strongest luminance step of its row (upright stretches) or
 *  column (flat ones); where no step is found the parse boundary stands. */
function snapToNeighbour(
  regionIn: Float32Array, near: Float32Array, Ls: Float32Array, w: number, h: number,
  step: number, OUT: number, IN: number,
): Float32Array {
  const N = w * h;
  const nearZone = dilate(near, w, h, 8);
  const byRow = Float32Array.from(regionIn), byCol = Float32Array.from(regionIn);
  // the signed region→neighbour step at a candidate boundary (4px means each
  // side), positive where the neighbour side is the lighter one
  const stepAt = (get: (k: number) => number, nDir: -1 | 1): number => {
    let nb = 0, rg = 0;
    for (let k = 1; k <= 4; k++) { nb += get(k * nDir); rg += get(-k * nDir); }
    return (nb - rg) / 4;
  };
  // the best boundary for one run end: the strongest step within OUT px
  // toward the neighbour and IN px into the region, the nearer preferred
  const findStep = (end: number, nDir: -1 | 1, get: (k: number) => number, lim: number): number => {
    let best = 0, bx = end;
    for (let k = -IN; k <= OUT; k++) {
      const cand = end + nDir * k;
      if (cand + 4 >= lim || cand - 4 < 0) continue;
      const st = stepAt((kk) => get(cand + kk), nDir);
      const score = st * (1 - 0.05 * Math.abs(k));
      if (st >= step && score > best) { best = score; bx = cand; }
    }
    return bx;
  };
  // Records (one per run end that had the neighbour just outside) are
  // chained into tracks — consecutive scan lines, same side, positions
  // within 9px — and every track is smoothed along itself before it is
  // rasterized.
  const layTracks = (recs: SnapRec[], raster: (r: SnapRec, pos: number) => void): void => {
    const tracks: SnapRec[][] = [];
    for (const r of recs) {
      let best: SnapRec[] | null = null, gap = 9;
      for (const t of tracks) {
        const last = t[t.length - 1];
        const da = r.a - last.a, dp = Math.abs(r.p - last.p);
        if (da < 0 || da > 2 || dp > gap || last.side !== r.side) continue;
        best = t; gap = dp;
      }
      if (best) best.push(r); else tracks.push([r]);
    }
    for (const t of tracks) {
      const win = Math.max(1, Math.min(11, t.length % 2 ? t.length : t.length - 1));
      const sm = smooth1D(Float32Array.from(t, (r) => r.sn), win);
      t.forEach((r, k) => raster(r, sm[k]));
    }
  };
  // rows: every run end (left and right) with the neighbour just outside
  { const recs: SnapRec[] = [];
    for (let y = 2; y < h - 2; y++) {
      for (let x = 1; x < w; x++) {
        if (!regionIn[y * w + x] || regionIn[y * w + x - 1]) continue; // a run starts here
        let e = x;
        while (e + 1 < w && regionIn[y * w + e + 1]) e++;
        for (const [end, side] of [[x, -1], [e, 1]] as Array<[number, -1 | 1]>) {
          const out = end + side;
          if (out < 6 || out >= w - 6 || !nearZone[y * w + out]) continue;
          recs.push({ a: y, p: end, side, sn: findStep(end, side, (k) => Ls[y * w + k], w) });
        }
        x = e;
      }
    }
    layTracks(recs, (r, pos) => {
      for (let xx = Math.round(r.p - OUT); xx <= Math.round(r.p + OUT); xx++) {
        if (xx < 0 || xx >= w) continue;
        byRow[r.a * w + xx] = r.side === -1 ? (xx >= pos ? 1 : 0) : (xx <= pos ? 1 : 0); // the region lies against the neighbour's far side
      }
    });
  }
  // columns: every run end (top and bottom) with the neighbour just outside
  { const recs: SnapRec[] = [];
    for (let x = 2; x < w - 2; x++) {
      for (let y = 1; y < h; y++) {
        if (!regionIn[y * w + x] || regionIn[(y - 1) * w + x]) continue;
        let e = y;
        while (e + 1 < h && regionIn[(e + 1) * w + x]) e++;
        for (const [end, side] of [[y, -1], [e, 1]] as Array<[number, -1 | 1]>) {
          const out = end + side;
          if (out < 6 || out >= h - 6 || !nearZone[out * w + x]) continue;
          recs.push({ a: x, p: end, side, sn: findStep(end, side, (k) => Ls[k * w + x], h) });
        }
        y = e;
      }
    }
    layTracks(recs, (r, pos) => {
      for (let yy = Math.round(r.p - OUT); yy <= Math.round(r.p + OUT); yy++) {
        if (yy < 0 || yy >= h) continue;
        byCol[yy * w + r.a] = r.side === -1 ? (yy >= pos ? 1 : 0) : (yy <= pos ? 1 : 0);
      }
    });
  }
  // blend by the boundary's own orientation: an upright edge trusts the row
  // scan, a flat one the column scan
  const b = gaussBlur(regionIn, w, h, 3);
  const out = new Float32Array(N);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = Math.abs(b[i + 1] - b[i - 1]), gy = Math.abs(b[i + w] - b[i - w]);
    out[i] = gx >= gy ? byRow[i] : byCol[i];
  }
  // the two scans meet at the corners: a light rounding only (the tracks are
  // smooth already)
  return fillHoles(smoothBinary(out, w, h, 1.1), w, h);
}

export function planPortraitRegions(
  d: ArrayLike<number>, labels: ArrayLike<number>, w: number, h: number, params: PortraitRegionParams = {},
): PortraitRegions {
  const N = w * h;
  if (labels.length !== N) throw new Error(`portraitRegions: the label map (${labels.length} px) does not match the picture (${N} px)`);
  const notes: string[] = [];
  const smooth = params.smooth ?? 3.6;
  const step = params.snapStep ?? 35;
  const OUT = params.snapOut ?? 10;
  const darkLuma = params.darkLuma ?? 62;
  const backdropLuma = params.backdropLuma ?? 200;
  const [clothN, clothMin] = params.clothKeep ?? [3, 3000];
  const of = (classes: number[]): Float32Array => {
    const set = new Set(classes);
    const m = new Float32Array(N);
    for (let i = 0; i < N; i++) m[i] = set.has(labels[i]) ? 1 : 0;
    return m;
  };
  const L = lumaPlane(d, N);

  // --- skin: face + both ears + the neck, one continuous piece ----------------
  let skin = of([PARSE.skin, PARSE.earA, PARSE.earB, PARSE.neck]);
  skin = fillHoles(smoothBinary(skin, w, h, smooth), w, h); // eyes / brows / nose / lips sit inside the face
  skin = keepLargest(skin, w, h, 1);
  notes.push(`skin px ${area(skin)}`);

  // --- hair --------------------------------------------------------------------
  let hair = keepLargest(fillHoles(smoothBinary(of([PARSE.hair]), w, h, smooth), w, h), w, h, 1);
  notes.push(`hair px ${area(hair)}`);

  // --- cloth: the parser's panel ∪ the dark pixels that are not hair -----------
  const dark = new Float32Array(N);
  for (let i = 0; i < N; i++) dark[i] = L[i] < darkLuma ? 1 : 0;
  // the centre panel + the shoulders (the hair curtains part them)
  let cloth = keepLargest(fillHoles(smoothBinary(union(of([PARSE.cloth]), subtract(dark, hair)), w, h, smooth), w, h), w, h, clothN, clothMin);
  notes.push(`cloth px ${area(cloth)}`);

  // The paint's outer silhouette is the photo's own edge — the luma MIDPOINT
  // of each soft transition (the silhouette is an ~8px blur). A fixed growth
  // does not do: the parser's edge sits a few px inside the midpoint on one
  // side and already outside it on the other.
  const backdrop = new Float32Array(N);
  for (let i = 0; i < N; i++) backdrop[i] = labels[i] === PARSE.background && L[i] > backdropLuma ? 1 : 0;
  // The parser draws its boundaries a few px off (it ran on a stretched
  // grid): into the ear rim, under the hairline, off the fringe's midpoint.
  const Ls = gaussBlur(L, w, h, 1.0);
  const snap = (region: Float32Array, near: Float32Array, IN = 4): Float32Array => snapToNeighbour(region, near, Ls, w, h, step, OUT, IN);

  const hairBefore = Float32Array.from(hair);
  hair = keepLargest(snap(hair, skin), w, h, 1);
  // whatever the snap took off the hair beside the skin is skin (the ear rim,
  // the hairline the parser had drawn too low)
  { const near = dilate(skin, w, h, 12);
    let add = 0;
    for (let i = 0; i < N; i++) if (near[i] && hairBefore[i] && !hair[i]) { skin[i] = 1; add++; }
    skin = smoothBinary(skin, w, h, 1.2);
    notes.push(`skin gained ${add} px from the snapped hair`); }
  // the hair's outer silhouette: the photo's own edge, against the backdrop
  // only — toward skin and cloth the boundary above stands
  hair = keepLargest(snap(hair, backdrop, 8), w, h, 1);

  // --- the neckline: the cloth's edge snaps to the photo's step the same way ---
  { const before = Float32Array.from(cloth);
    let snapped = smoothBinary(snap(cloth, skin), w, h, 1.2);
    snapped = keepLargest(snapped, w, h, clothN, clothMin);
    // only the neckline itself may hand cloth to skin: the smoothing also
    // shaves thin slivers off the shoulders' photo-edge corners, and those
    // must simply be gone (they showed as skin-toned specks on the top)
    const nearNeck = dilate(skin, w, h, 8);
    let toSkin = 0, fromSkin = 0;
    for (let i = 0; i < N; i++) {
      if (before[i] && !snapped[i]) { if (nearNeck[i]) { skin[i] = 1; toSkin++; } }
      else if (!before[i] && snapped[i] && skin[i]) { skin[i] = 0; fromSkin++; }
    }
    // the skin's new edge along the neckline follows the snapped cloth's edge
    skin = smoothBinary(skin, w, h, 1.2);
    cloth = snapped;
    notes.push(`neckline snapped: cloth → skin ${toSkin} px, skin → cloth ${fromSkin} px`);
    // the shoulders' top edge against the backdrop: the photo's own edge
    cloth = keepLargest(smoothBinary(snap(cloth, backdrop, 8), w, h, 1.2), w, h, clothN, clothMin); }

  // --- unassigned pixels inside the subject ------------------------------------
  // The parser leaves small patches unassigned (a patch of neck at one
  // neckline end came out "background" — the bare canvas showed through).
  // Every enclosed gap takes the region that reaches it first (label
  // propagation from the regions' pixels).
  { const owner = new Uint8Array(N);
    for (let i = 0; i < N; i++) owner[i] = hair[i] ? 2 : skin[i] ? 1 : cloth[i] ? 3 : 0;
    const all = new Float32Array(N);
    for (let i = 0; i < N; i++) all[i] = owner[i] ? 1 : 0;
    const filled = fillHoles(all, w, h);
    let gap: number[] = [];
    for (let i = 0; i < N; i++) if (filled[i] && !owner[i]) gap.push(i);
    let left = gap.length;
    for (let pass = 0; left > 0 && pass < 200; pass++) {
      const next: number[] = [];
      for (const i of gap) {
        if (owner[i]) continue;
        const x = i % w;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w];
        const votes = [0, 0, 0, 0];
        for (const j of nb) if (j >= 0 && j < N && owner[j]) votes[owner[j]]++;
        let best = 0;
        for (let k = 1; k <= 3; k++) if (votes[k] > votes[best]) best = k;
        if (best) owner[i] = best; else next.push(i);
      }
      if (next.length === left) break;
      gap = next;
      left = next.length;
    }
    let added = 0;
    for (let i = 0; i < N; i++) {
      if (!owner[i] || hair[i] || skin[i] || cloth[i]) continue;
      if (owner[i] === 2) hair[i] = 1; else if (owner[i] === 1) skin[i] = 1; else cloth[i] = 1;
      added++;
    }
    notes.push(`unassigned pixels inside the subject assigned: ${added}, left: ${left}`); }

  // --- the notch of hair above each ear's top -----------------------------------
  // A tongue of hair dips in front of the ear's root in the parser's map (a
  // few wisps in the photo). Painted as a solid region it read as a bold
  // mark dangling over the ear. The skin is closed there — an opening of 7px,
  // confined to a small box over each ear's top.
  let notch = params.notch;
  if (!notch && params.notchFromEars !== false) {
    notch = [];
    const { lab, comps } = components(of([PARSE.earA, PARSE.earB]), w, h);
    for (const c of comps) {
      if (c.size < 60) continue;
      const box = bboxOf(lab, w, h, (i) => lab[i] === c.label);
      if (box) notch.push([box[0] + 3, box[1] + 7, Math.min(w - 1, box[0] + 53), Math.min(h - 1, box[1] + 63)]);
    }
  }
  for (const [bx0, by0, bx1, by1] of notch ?? []) {
    const local = new Float32Array(N);
    for (let y = Math.max(0, by0); y <= Math.min(h - 1, by1); y++) for (let x = Math.max(0, bx0); x <= Math.min(w - 1, bx1); x++) {
      const i = y * w + x;
      if (skin[i] > 0.5) local[i] = 1;
    }
    const closed = dilate(erode(local, w, h, 7), w, h, 7);
    for (let i = 0; i < N; i++) if (closed[i] > 0.5) { skin[i] = 1; hair[i] = 0; }
  }
  if (notch?.length) notes.push(`hair notch closed over ${notch.length} ear${notch.length === 1 ? '' : 's'}`);
  skin = smoothBinary(skin, w, h, 1.5);

  // --- priority: hair over skin over cloth -------------------------------------
  cloth = subtract(cloth, union(skin, hair));
  skin = subtract(skin, hair);
  // Each region overlaps its lower neighbours by 2px before the 1px feather:
  // two half-transparent edges never both sit over the bare canvas (the pale
  // seam a neckline shows). The hair's overlap runs toward skin / cloth only
  // — toward the background its edge is the photo's own.
  // a 1px feather: wider, the neckline reads as a fuzzy bright fringe
  const feather = (m: Float32Array): Float32Array => gaussBlur(m, w, h, 1.0);
  const nearInner = dilate(Float32Array.from({ length: N }, (_, i) => (skin[i] || cloth[i] ? 1 : 0)), w, h, 3);
  const hairWide = dilate(hair, w, h, 2);
  const hairOverlap = new Float32Array(N);
  for (let i = 0; i < N; i++) hairOverlap[i] = hair[i] || (hairWide[i] && nearInner[i]) ? 1 : 0;
  const skinM = feather(dilate(skin, w, h, 2)), hairM = feather(hairOverlap), clothM = feather(cloth);
  // where the hair falls over a dark top (both dark), the hair fades in over
  // 3px: a straight hard cut between two near-blacks read as a seam
  { const clothNear = dilate(cloth, w, h, 8);
    const soft = gaussBlur(hairOverlap, w, h, 3.0);
    for (let i = 0; i < N; i++) if (clothNear[i]) hairM[i] = Math.max(hairM[i], soft[i]); }

  // --- the photo's cut edges -----------------------------------------------------
  // A photo cropped across the chest: every region ends on that ONE straight
  // line (the parser's last rows wobble and the hair growth runs past it),
  // and on its two vertical cuts, where feathered masks ended in a grey fringe.
  const frame = params.frame === 'none' ? null : measurePortraitFrame(d, w, h, params.bottomProbe ?? defaultProbe(labels, w));
  if (frame) {
    for (const m of [skinM, hairM, clothM]) {
      for (let y = frame.keep; y <= frame.bottom - 1; y++) for (let x = 0; x < w; x++) m[y * w + x] = m[(frame.keep - 1) * w + x];
      for (let y = frame.bottom; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = 0;
      for (let i = 0; i < N; i++) { const x = i % w; if (x < frame.cutL || x > frame.cutR) m[i] = 0; }
    }
    notes.push(`regions cut straight at the photo bottom y = ${frame.bottom}, and at its sides x ${frame.cutL} | ${frame.cutR}`);
  }
  return { skin: skinM, hair: hairM, cloth: clothM, frame, notes };
}

/** Where to look for the subject's bottom row: the middle third of the cloth
 *  class; without one, the middle fifth of everything the parser labelled. */
function defaultProbe(labels: ArrayLike<number>, w: number): [number, number] {
  const cloth = bboxOf(labels, w, Math.max(1, Math.floor(labels.length / w)), (i) => labels[i] === PARSE.cloth);
  const box = cloth ?? bboxOf(labels, w, Math.max(1, Math.floor(labels.length / w)), (i) => labels[i] !== PARSE.background);
  if (!box) return [0, w];
  const share = cloth ? 1 / 3 : 1 / 5;
  const pad = ((box[2] - box[0]) * (1 - share)) / 2;
  return [Math.round(box[0] + pad), Math.round(box[2] - pad)];
}
