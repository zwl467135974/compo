/**
 * Portrait eye: the measurement of ONE eye on the photo — the lash line, the
 * lid's edge, the iris, the catchlights, the lower lid — as `Eye` records
 * the painter works from. Lifted verbatim out of `paintPortraitFeatures`
 * (2026-11-29), where it was a closure: the features op still runs it, and a
 * detail stage can measure an eye without repainting the old features.
 *
 * The parser's side labels are not reliable on a given photo (one class may
 * span both eyes), so the caller passes the eye's connected piece, and this
 * reads only inside its box and a margin.
 *
 * Dual-target: planes in, numbers out.
 */
import { components, fillHoles, gaussBlur, keepLargest, smooth1D, smoothBinary } from './portrait-fields.js';

/** the eye's box [x0, y0, x1, y1] (inclusive): its connected piece's, as the parse gives it */
export type EyeBox = [number, number, number, number];

export interface PortraitEye {
  zx0: number; zy0: number; zw: number; zh: number; Lz: Float32Array;
  xa: number; xb: number; top: Float32Array<ArrayBufferLike>; bot: Float32Array<ArrayBufferLike>; th: Float32Array<ArrayBufferLike>;
  iris: { cx: number; cy: number; r: number };
  glints: Array<{ x: number; y: number; r: number }>;
  /** the dark run that starts under the lid skin, per zone column (−1: none) and its length — the corner wings are read off them */
  lashTop: Int32Array; dlen: Int32Array;
  /** what was measured, for the op's log */
  note: string;
}

export function analysePortraitEye(P: ArrayLike<number>, L: Float32Array, box: EyeBox, w: number, h: number): PortraitEye {
  const [x0, y0, x1, y1] = box;
  const m = 30;
  const zx0 = x0 - m, zy0 = y0 - m, zw = x1 - x0 + 1 + 2 * m, zh = y1 - y0 + 1 + 2 * m;
  const Lz = new Float32Array(zw * zh);
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
    const yy = Math.max(0, Math.min(h - 1, zy0 + y)), xx = Math.max(0, Math.min(w - 1, zx0 + x));
    Lz[y * zw + x] = L[yy * w + xx];
  }
  // per column: the lash line = the dark run that starts under the lid skin
  const lashTop = new Int32Array(zw).fill(-1), dlen = new Int32Array(zw);
  for (let x = 0; x < zw; x++) {
    let y = Math.max(0, y0 - zy0 - 10);
    while (y < zh && Lz[y * zw + x] >= 110) y++;
    if (y >= zh) continue;
    lashTop[x] = y;
    while (y < zh && Lz[y * zw + x] < 125) { y++; dlen[x]++; }
  }
  // the iris columns: the gap between the two bright cool sclera blobs that
  // flank it (dark-run thickness cannot tell an iris from a corner wedge)
  const at = (zx: number, zy: number): number => {
    const yy = Math.max(0, Math.min(h - 1, zy0 + zy)), xx = Math.max(0, Math.min(w - 1, zx0 + zx));
    return P[(yy * w + xx) * 4];
  };
  const warmAt = (zx: number, zy: number): number => {
    const yy = Math.max(0, Math.min(h - 1, zy0 + zy)), xx = Math.max(0, Math.min(w - 1, zx0 + zx));
    const i = (yy * w + xx) * 4;
    return P[i] - P[i + 2];
  };
  let gx0 = -1, gx1 = -1;
  {
    const S = new Float32Array(zw * zh);
    for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
      if (lashTop[x] < 0) continue;
      const depth = y - lashTop[x];
      if (depth < 1 || depth > 17) continue; // the opening's rows only
      const o = y * zw + x;
      if (Lz[o] >= 140 && warmAt(x, y) < 38) S[o] = 1;
    }
    const { lab, comps } = components(S, zw, zh);
    const xc = (x0 + x1) / 2 - zx0;
    let left = -1, right = zw, sawLeft = false, sawRight = false;
    for (const c of comps) {
      if (c.size < 10) break;
      let ax0 = zw, ax1 = -1, ay0 = zh, ay1 = -1;
      for (let o = 0; o < S.length; o++) if (lab[o] === c.label) { const x = o % zw, y = (o - x) / zw; if (x < ax0) ax0 = x; if (x > ax1) ax1 = x; if (y < ay0) ay0 = y; if (y > ay1) ay1 = y; }
      if (ax1 - ax0 < 2 || ay1 - ay0 < 2) continue; // a highlight line, not sclera
      if (ax1 < xc && ax1 > left) { left = ax1; sawLeft = true; }
      if (ax0 > xc && ax0 < right) { right = ax0; sawRight = true; }
    }
    if (sawLeft && sawRight && right - left > 6 && right - left < 60) { gx0 = left + 1; gx1 = right - 1; }
  }
  if (gx0 < 0) {
    // fallback: the longest run of far-too-thick dark runs
    const thick: number[] = [];
    for (let x = 0; x < zw; x++) if (dlen[x] >= 15) thick.push(x);
    if (!thick.length) throw new Error(`eye at (${x0},${y0}): the iris was not found`);
    let bx0 = thick[0], bx1 = thick[0];
    gx0 = thick[0]; gx1 = thick[0];
    for (let k = 1; k <= thick.length; k++) {
      if (k < thick.length && thick[k] === thick[k - 1] + 1) { bx1 = thick[k]; continue; }
      if (bx1 - bx0 > gx1 - gx0) { gx0 = bx0; gx1 = bx1; }
      if (k < thick.length) { bx0 = thick[k]; bx1 = thick[k]; }
    }
  }
  // the lid across the iris: a quadratic through the lash bottoms beside it
  const lidFit = (() => {
    const xc = (gx0 + gx1) / 2; // centred x: the fit stays well conditioned
    const pts: Array<[number, number]> = [];
    for (let x = 0; x < zw; x++) if (lashTop[x] >= 0 && dlen[x] < 15 && x >= gx0 - 30 && x <= gx1 + 30 && (x < gx0 - 5 || x > gx1 + 5)) pts.push([x - xc, lashTop[x] + dlen[x]]);
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
    for (const [px, py] of pts) {
      const wt = 1 / (1 + Math.min(Math.abs(px + xc - gx0), Math.abs(px + xc - gx1)) * 0.12);
      s0 += wt; s1 += wt * px; s2 += wt * px * px; s3 += wt * px ** 3; s4 += wt * px ** 4;
      t0 += wt * py; t1 += wt * py * px; t2 += wt * py * px * px;
    }
    // the determinant of a 3x3 given row by row
    const det = (a: number, b: number, c: number, d: number, e: number, f: number, g: number, p: number, q: number): number => a * (e * q - f * p) - b * (d * q - f * g) + c * (d * p - e * g);
    // the rows are [Σw, Σwu, Σwu²]… = the unknown order [c, b, a]
    const dm = det(s0, s1, s2, s1, s2, s3, s2, s3, s4) || 1;
    const c = det(t0, s1, s2, t1, s2, s3, t2, s3, s4) / dm;
    const b = det(s0, t0, s2, s1, t1, s3, s2, t2, s4) / dm;
    const a = det(s0, s1, t0, s1, s2, t1, s2, s3, t2) / dm;
    return (x: number): number => { const u = x - xc; return a * u * u + b * u + c; };
  })();
  // the eye's columns: the contiguous run with a lash line that contains the iris
  let cols: number[] = [];
  {
    const all: number[] = [];
    for (let x = 0; x < zw; x++) if (lashTop[x] >= 0 || (x >= gx0 && x <= gx1)) all.push(x);
    let cur: number[] = [];
    const flush = (): void => {
      if (cur.some((x) => x >= gx0 && x <= gx1) && cur.length > cols.length) cols = cur;
    };
    for (let k = 0; k <= all.length; k++) {
      if (k < all.length && (cur.length === 0 || all[k] === cur[cur.length - 1] + 1)) { cur.push(all[k]); continue; }
      flush();
      cur = k < all.length ? [all[k]] : [];
    }
  }
  const len0 = cols.length;
  let top: Float32Array<ArrayBufferLike> = new Float32Array(len0), bot: Float32Array<ArrayBufferLike> = new Float32Array(len0), th: Float32Array<ArrayBufferLike> = new Float32Array(len0);
  for (let i = 0; i < len0; i++) {
    const x = cols[i];
    const inIris = x >= gx0 && x <= gx1;
    top[i] = zy0 + (inIris ? lidFit(x) : lashTop[x] + dlen[x]); // picture y
    th[i] = inIris ? 0 : Math.max(0.6, dlen[x] - 2.2); // the photo's dark lid run is 7-9px, but ~2px of it is the lid's own soft shade
    // the lower lid, by column kind — the scan runs in zone rows
    let y = Math.max(0, Math.round(top[i]) - zy0 + 1);
    let sawBright = false;
    if (inIris) {
      // the iris is dark or neutral-coloured; the lid under it is pink
      while (y < zh - 2 && y - (top[i] - zy0) < 30 && (Lz[y * zw + x] < 92 || warmAt(x, y) < 27)) y++;
    } else {
      for (let k = 0; k < 22 && y < zh - 3; k++, y++) {
        const o = y * zw + x, Lv = Lz[o];
        if (Lv >= 165) sawBright = true;
        if (k >= 2 && Lv < 150) break; // dark after sclera: the lid's own dark line
        if (k >= 1 && warmAt(x, y) > 38 && Lv < 222) break; // the pink lid
        if (k >= 3 && Lz[o + 3 * zw] < Lv - 14) break; // the lid line: luminance falls
      }
      if (!sawBright) y = Math.max(0, Math.round(top[i]) - zy0); // no sclera shown → a corner wedge, not an opening
    }
    bot[i] = zy0 + y; // picture y
  }
  // the lash thickness over the iris: a straight blend between its two edges
  {
    const i0 = cols.indexOf(gx0), i1 = cols.indexOf(gx1);
    const ta = i0 > 0 ? th[i0 - 1] : 3, tb = i1 < len0 - 1 ? th[i1 + 1] : ta;
    for (let i = Math.max(0, i0); i <= Math.min(len0 - 1, i1); i++) th[i] = ta + (tb - ta) * ((cols[i] - gx0) / Math.max(1, gx1 - gx0));
  }
  // close the wedge columns FIRST, then smooth briefly — smoothing the raw
  // curves pulled the lower lid up over the last ten pixels of each corner
  for (let i = 0; i < len0; i++) if (bot[i] - top[i] < 1.2) { const mid = (top[i] + bot[i]) / 2; top[i] = mid; bot[i] = mid + 0.01; }
  top = smooth1D(top, 5); bot = smooth1D(bot, 5); th = smooth1D(th, 9);
  for (let i = 0; i < len0; i++) if (bot[i] - top[i] < 1.2) { const mid = (top[i] + bot[i]) / 2; top[i] = mid; bot[i] = mid + 0.01; }
  // trim to the open columns
  const openIdx: number[] = [];
  for (let i = 0; i < len0; i++) if (bot[i] - top[i] >= 1.2) openIdx.push(i);
  if (!openIdx.length) throw new Error(`eye at (${x0},${y0}): the opening was not found`);
  const a0 = openIdx[0], a1 = openIdx[openIdx.length - 1];
  const len = a1 - a0 + 1;
  const xa = zx0 + cols[a0];
  top = top.slice(a0, a1 + 1); bot = bot.slice(a0, a1 + 1); th = th.slice(a0, a1 + 1);
  // no end taper here: the painter thins the band toward the inner corner and
  // lets it run on into the outer wing
  for (let i = 0; i < len; i++) th[i] = Math.max(0.7, th[i]);
  // the iris: the dark blob under the lid, inside the opening
  const iris = new Float32Array(zw * zh);
  for (let i = 0; i < len; i++) {
    const x = xa + i - zx0;
    for (let y = Math.ceil(top[i] - zy0); y < Math.floor(bot[i] - zy0); y++) if (y >= 0 && y < zh && Lz[y * zw + x] < 112) iris[y * zw + x] = 1; // the dark core (its blurred rim would read 2px too wide)
  }
  let blob = fillHoles(keepLargest(iris, zw, zh, 1, 20), zw, zh);
  const glints: Array<{ x: number; y: number; r: number }> = [];
  {
    // the catchlights: the bright specks inside the iris
    const br = new Float32Array(zw * zh);
    for (let o = 0; o < zw * zh; o++) if (blob[o] && Lz[o] > 140) br[o] = 1;
    const { lab, comps } = components(br, zw, zh);
    for (const c of comps.slice(0, 2)) {
      if (c.size < 2) break;
      let sx = 0, sy = 0;
      for (let o = 0; o < br.length; o++) if (lab[o] === c.label) { sx += o % zw; sy += Math.floor(o / zw); }
      glints.push({ x: zx0 + sx / c.size + 0.5, y: zy0 + sy / c.size + 0.5, r: Math.sqrt(c.size / Math.PI) + 0.7 });
    }
  }
  blob = gaussBlur(smoothBinary(blob, zw, zh, 1.1), zw, zh, 0.7);
  let ix0 = zw, iy0 = zh, ix1 = -1, iy1 = -1;
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) if (blob[y * zw + x] > 0.5) { ix0 = Math.min(ix0, x); iy0 = Math.min(iy0, y); ix1 = Math.max(ix1, x); iy1 = Math.max(iy1, y); }
  // the radius is the widest chord at least 3px below the lid line (near the
  // lid the dark run still carries lash pixels)
  const iCx = Math.round(zx0 + (ix0 + ix1 + 1) / 2 - xa);
  const lidC = Math.max(0, Math.min(len - 1, iCx));
  let chord = 0, chordX = (ix0 + ix1 + 1) / 2;
  for (let y = Math.ceil(top[lidC] - zy0 + 3); y <= iy1; y++) {
    let b0 = -1, b1 = -1;
    for (let x = 0; x < zw; x++) if (blob[y * zw + x] > 0.5) { if (b0 < 0) b0 = x; b1 = x; }
    if (b1 - b0 + 1 > chord) { chord = b1 - b0 + 1; chordX = (b0 + b1 + 1) / 2; }
  }
  const r = Math.max(3, Math.min((ix1 - ix0 + 1) / 2, chord / 2));
  const hMax = Math.max(...Array.from(bot, (bv, i) => bv - top[i]));
  // the iris sits ON the lower lid: its dark blob ends a px or two above
  // the lid line (the photo blurs its lower rim), which left a white gap
  { const R0 = Math.max(11, r * 0.88), cB0 = bot[Math.max(0, Math.min(len - 1, iCx))] - 0.3;
    for (let i = 0; i < len; i++) {
      const dx = xa + i - (zx0 + chordX);
      if (Math.abs(dx) >= R0 - 1) continue;
      const disc = cB0 - R0 + Math.sqrt(R0 * R0 - dx * dx);
      bot[i] = Math.max(bot[i], Math.min(disc + 0.6, bot[i] + 2.5));
    }
  }
  const note = `eye at (${x0},${y0}): span x ${xa}..${xa + len - 1} (${len}px), lid y ${Math.min(...top).toFixed(1)}..${Math.max(...top).toFixed(1)}, opening h max ${hMax.toFixed(1)}, iris c (${(zx0 + chordX).toFixed(1)},${(bot[Math.max(0, Math.min(len - 1, iCx))] - r - 0.3).toFixed(1)}) r ${r.toFixed(1)}, lash th ${Math.min(...th).toFixed(1)}..${Math.max(...th).toFixed(1)}, glints ${glints.length}`;
  return { zx0, zy0, zw, zh, Lz, xa, xb: xa + len - 1, top, bot, th, iris: { cx: zx0 + chordX, cy: bot[Math.max(0, Math.min(len - 1, iCx))] - r - 0.3, r }, glints, lashTop, dlen, note };
}

// ── the precise measurement (the detail stage, 2026-11-29) ───────────────────────────────────────
//
// `analysePortraitEye` above was written to place the old features; a detail
// stage needs the eye to the pixel. Read on the photo's own columns:

export type EyeRGB = [number, number, number];

export interface PortraitEyeMeasure {
  /** the opening's first and last column (inclusive) */
  xa: number; xb: number;
  /** per column (x = xa + i): the upper lid's edge, the lower lid's edge, the lash band's thickness above the lid's edge (NaN where under 1px), the lid crease (NaN where none was found) */
  lid: Float32Array; lower: Float32Array; band: Float32Array; crease: Float32Array;
  /** per column: the lash line's least luma */
  dark: Float32Array;
  /** where the two margins meet, at the opening's left end and at its right end (image coordinates) — read where the photo shows it, else where the margins' own lines run together */
  corners: [{ x: number; y: number }, { x: number; y: number }];
  /** the mean colour of what lies under the lid three to seven columns inside the opening's left end and right end — the pink of the inner corner is one of them */
  ends: [EyeRGB, EyeRGB];
  /** continuous coordinates, pixels counted from their centres: pixel (x, y) lies at (x + 0.5, y + 0.5) */
  iris: { cx: number; cy: number; r: number };
  /** the pupil at the iris's centre; its radius read from the luma's rise outward where there is one (`measured`), else a quarter of the iris's */
  pupil: { cx: number; cy: number; r: number; measured: boolean };
  /** the reflections inside the iris: their boxes (inclusive) and mean colours */
  glints: Array<{ x0: number; y0: number; x1: number; y1: number; color: EyeRGB }>;
  colours: { lash: EyeRGB; lidSkin: EyeRGB; sclera: EyeRGB; irisRim: EyeRGB; irisMid: EyeRGB; pupil: EyeRGB; rim: EyeRGB; shadow: EyeRGB; crease: EyeRGB };
  note: string;
}

/** The eye to the pixel, for the detail stage. `box` is the eye piece's box
 *  as the parse gives it — a starting point: the eye is looked for in and
 *  around it; the measurement itself reads the photo's own columns.
 *
 *  The iris comes first: a dark piece that is cool where the lash line above
 *  it is as dark and warm. Then every column finds the lid's dark line and
 *  what lies under it down to the lower lid's edge. The columns read each
 *  edge only where the photo tells it plainly, and each edge is a smooth
 *  curve through those columns, everywhere else:
 *
 *    the lid     its dark line's bottom where something lighter than itself
 *                shows under it; over the iris it is the curve through the
 *                columns beside it (the lash line runs into an iris as dark
 *                as itself)
 *    the lower   the eye's content turning into the lid's own skin: cool
 *                sclera, or the pink of the inner corner, going warm, each
 *                read against the skin below it; over the iris the luma's
 *                rise into skin
 *
 *  A column belongs to the opening while what is under the lid is cooler
 *  than the skin under it and light enough to be an eye's — the shade of a
 *  corner is as cool as sclera, but dark. The iris is a circle through its
 *  sides, row by row; its top is taken to be under the lid. The corners are
 *  where the two margins run together, read where the photo shows it and
 *  else where their own lines meet. Dual-target: planes in, numbers out. */
export function measurePortraitEye(d: ArrayLike<number>, box: EyeBox, w: number, h: number): PortraitEyeMeasure {
  // the zone runs further up than round: the lid's fold lies up to thirty pixels over the eye piece
  const M = 20, MT = 34;
  const X0 = Math.max(0, box[0] - M), Y0 = Math.max(0, box[1] - MT), X1 = Math.min(w - 1, box[2] + M), Y1 = Math.min(h - 1, box[3] + M);
  const zw = X1 - X0 + 1, zh = Y1 - Y0 + 1, n = zw * zh;
  const L = new Float32Array(n), RG = new Float32Array(n);
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
    const i = ((Y0 + y) * w + (X0 + x)) * 4;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const o = y * zw + x;
    L[o] = 0.299 * r + 0.587 * g + 0.114 * b; RG[o] = r - g;
  }
  // everything below is in the zone's own coordinates; X0 and Y0 go on at the end
  const at = (x: number, y: number): number => y * zw + x;
  const mean = (v: number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
  const sorted = (v: number[]): number[] => [...v].sort((a, b) => a - b);
  const median = (v: number[]): number => { if (!v.length) return 0; const s = sorted(v), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
  const quantile = (v: number[], q: number): number => { if (!v.length) return 0; const s = sorted(v), p = q * (s.length - 1), k = Math.floor(p); return s[k]! + (s[Math.min(s.length - 1, k + 1)]! - s[k]!) * (p - k); };
  /** the fraction into the next row where a rising value crosses its level */
  const crossUp = (va: number, vb: number, level: number): number => (vb === va ? 0.5 : Math.max(0, Math.min(1, (level - va) / (vb - va))));
  /** …where a falling one does */
  const crossDown = (va: number, vb: number, level: number): number => (vb === va ? 0.5 : Math.max(0, Math.min(1, (va - level) / (va - vb))));
  const rgbAt = (x: number, y: number): EyeRGB => { const i = (Math.max(0, Math.min(zh - 1, Math.round(y))) + Y0) * w + (Math.max(0, Math.min(zw - 1, Math.round(x))) + X0); return [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]; };
  /** c for a small square A·c = b, b appended to each row (Gauss–Jordan with pivoting) */
  const linSolve = (A: number[][]): number[] => {
    const m = A.length, M2 = A.map((row) => [...row]);
    for (let c = 0; c < m; c++) {
      let p = c;
      for (let r = c + 1; r < m; r++) if (Math.abs(M2[r]![c]!) > Math.abs(M2[p]![c]!)) p = r;
      [M2[c], M2[p]] = [M2[p], M2[c]];
      if (Math.abs(M2[c]![c]!) < 1e-12) M2[c]![c] = 1e-12;
      for (let r = 0; r < m; r++) { if (r === c) continue; const f = M2[r]![c]! / M2[c]![c]!; for (let k = c; k <= m; k++) M2[r]![k]! -= f * M2[c]![k]!; }
    }
    return M2.map((row, r) => row[m]! / M2[r]![r]!);
  };
  interface Fit { b: number[]; v: number; w?: number }
  /** the least-squares combination of the `b` columns that gives the values `v` */
  const lsq = (rows: Fit[]): number[] => {
    const m = rows[0]!.b.length, A = Array.from({ length: m }, () => new Array<number>(m + 1).fill(0));
    for (const { b, v, w = 1 } of rows) for (let r = 0; r < m; r++) { for (let c = 0; c < m; c++) A[r]![c]! += w * b[r]! * b[c]!; A[r]![m]! += w * b[r]! * v; }
    return linSolve(A);
  };

  // ---- the iris: a dark, cool piece — the lash line above it is as dark, but warm --------------
  const zoneL = quantile(Array.from(L), 0.8);
  const irisCols = new Uint8Array(zw);
  let cx0: number;
  { const bin = new Float32Array(n);
    for (let o = 0; o < n; o++) if (L[o]! < 0.72 * zoneL && RG[o]! < 17) bin[o] = 1;
    const { lab, comps } = components(bin, zw, zh);
    let best: { size: number; label: number } | null = null;
    for (const c of comps) if (c.size >= 60 && (!best || c.size > best.size)) best = c;
    if (!best) throw new Error(`portraitEye: no iris was found in and around the box (${box.join(',')}) — nothing there is dark and cool as an iris is`);
    // its middle: the middle of the columns its dark body fills — the lid's shade on the sclera
    // beside it is dark and cool too, and joined to it, but never as dark
    const deep = new Int32Array(zw);
    for (let o = 0; o < n; o++) if (lab[o] === best.label) { irisCols[o % zw] = 1; if (L[o]! < 0.5 * zoneL) deep[o % zw]!++; }
    let da = -1, db = -1;
    for (let x = 0; x < zw; x++) if (deep[x]! >= 3) { if (da < 0) da = x; db = x; }
    if (da < 0) throw new Error(`portraitEye: the iris found in and around the box (${box.join(',')}) has no dark body`);
    cx0 = (da + db + 1) / 2;
  }

  // ---- column by column: the lid's line, and what lies under it --------------------------------
  interface Col { x: number; yIn: number; darkY: number; dark: number; lid: number; lower: number; iris: boolean; skin: number; content: number }
  const cols: Col[] = [];
  // why a column is not part of the opening: 2 the content under the lid is not cooler than skin · 3 the lids' gap · 4 no line (a column read is 1)
  const why = new Uint8Array(zw);
  for (let x = 3; x < zw - 3; x++) {
    let whyNot = 4;
    // every dark line of the column from the top — a line, not a fold: well below the skin
    // over it — the lid is the first with an eye under it
    let y = 2;
    let found: Col | null = null;
    while (y < zh - 16 && !found) {
      while (y < zh - 16 && !(L[at(x, y)] < 125 && L[at(x, y + 1)] < 135)) y++;
      if (y >= zh - 16) break;
      const yIn = y;
      let darkY = yIn, dark = Infinity;
      for (let k = yIn; k <= yIn + 5; k++) { const v = L[at(x, k)]; if (v < dark) { dark = v; darkY = k; } }
      const skin = mean([9, 10, 11, 12, 13].map((k) => L[at(x, Math.max(0, yIn - k))]));
      if (skin - dark < 60) { y = yIn + 1; whyNot = 4; continue; }
      const iris = irisCols[x] === 1;
      let lid = NaN, lower = NaN, content = 0;
      if (iris) {
        // the iris's own level: a low quartile of its rows, so the reflections in it do not
        // lift it. The lower lid is skin — light and warm; a reflection is light and grey
        const rows = Array.from({ length: 13 }, (_, k) => L[at(x, Math.min(zh - 1, darkY + 4 + k))]).filter((v) => v < 0.72 * zoneL);
        if (!rows.length) { y = darkY + 6; whyNot = 3; continue; }
        const core = quantile(rows, 0.25);
        let k = darkY + 6;
        while (k < zh - 3 && !(L[at(x, k)] >= core + 28 && RG[at(x, k)] >= 24 && L[at(x, k + 1)] >= core + 28)) k++;
        if (k >= zh - 3) { y = darkY + 6; whyNot = 3; continue; }
        lower = (k - 1) + crossUp(L[at(x, k - 1)], L[at(x, k)], core + 28);
        content = zoneL;
      } else {
        // the line's bottom: where the dark ends
        let yb = darkY;
        while (yb < zh - 16 && L[at(x, yb + 1)] < dark + 18) yb++;
        if (yb >= darkY + 10 || yb >= zh - 16) { y = yb + 1; whyNot = 4; continue; }
        lid = yb + crossUp(L[at(x, yb)], L[at(x, yb + 1)], dark + 18);
        // what is under the lid, at its coolest within twelve rows; the lid's own skin
        // is what the R−G comes to eight to twelve rows further down — and its lit skin
        // is what lies over the line
        const y0 = Math.round(lid) + 1;
        let kmin = y0, rmin = Infinity;
        for (let k = y0; k <= y0 + 11 && k < zh; k++) { const rg = RG[at(x, k)]; if (rg < rmin) { rmin = rg; kmin = k; } }
        const skinRG = median([8, 9, 10, 11, 12].map((k) => RG[at(x, Math.min(zh - 1, kmin + k))]));
        const litRG = median([9, 10, 11, 12, 13].map((k) => RG[at(x, Math.max(0, yIn - k))]));
        // an eye under it: the content is cooler than the lid's skin, below and above — the
        // sclera plainly, the pink of the inner corner by a little. The shade under a line
        // is cooler than the lit skin below it too, but only a little, and never cooler than
        // the lid's lit skin over the line by much: skin under a brow is warm all the way
        if (!(skinRG - rmin >= 5 && litRG - rmin >= 8)) whyNot = 2;
        else {
          const lev = rmin + 0.5 * (skinRG - rmin);
          for (let k = kmin + 1; k <= kmin + 14 && k < zh - 1; k++) if (RG[at(x, k - 1)] < lev && RG[at(x, k)] >= lev) { lower = (k - 1) + crossUp(RG[at(x, k - 1)], RG[at(x, k)], lev); break; }
          if (Number.isNaN(lower)) whyNot = 2;
          else for (let k = Math.round(lid) + 2; k < lower; k++) content = Math.max(content, L[at(x, k)]);
        }
        if (Number.isNaN(lower)) { y = yb + 1; continue; }
      }
      const gap = lower - (Number.isNaN(lid) ? darkY : lid);
      if (!(gap >= 2.5 && gap <= 46)) { y = Math.round(lower) + 1; whyNot = 3; continue; }
      found = { x, yIn, darkY, dark, lid, lower, iris, skin, content };
    }
    why[x] = found ? 1 : whyNot;
    if (found) cols.push(found);
  }
  if (cols.length < 12) throw new Error(`portraitEye: no eye's opening was found in and around the box (${box.join(',')})`);

  // the opening: the longest run of columns read. A gap of one or two columns —
  // the one column where the iris's edge meets the lid, read as neither — is
  // bridged: its edges are the curves fitted through the columns beside it,
  // and its lash line is the previous column's.
  const bridged: Col[] = [];
  let bestA = 0, bestB = -1;
  for (let k = 0, a = 0; k <= cols.length; k++) {
    const gap = k > 0 && k < cols.length ? cols[k]!.x - cols[k - 1]!.x : 0;
    for (let x = cols[Math.max(0, k - 1)]!.x + 1; gap > 1 && gap <= 3 && x < cols[k]!.x; x++) bridged.push({ ...cols[k - 1]!, x, lid: NaN, lower: NaN });
    if (k === cols.length || gap > 3) {
      if (bridged.length - a > bestB - bestA) { bestA = a; bestB = bridged.length - 1; }
      a = bridged.length;
    }
    if (k < cols.length) bridged.push(cols[k]!);
  }
  const run = bridged.slice(bestA, bestB + 1);
  // …and its ends: the content under the lid light enough to be an eye's — the shade of a
  // corner is as cool as sclera, but dark. The sclera's own level is the run's bright columns
  const lit = run.filter((c) => !c.iris).map((c) => c.content);
  const scleraLit = quantile(lit, 0.85);
  { const level = 0.5 * scleraLit;
    while (run.length > 12 && !run[0]!.iris && run[0]!.content < level) run.shift();
    while (run.length > 12 && !run[run.length - 1]!.iris && run[run.length - 1]!.content < level) run.pop();
  }
  const xa = run[0]!.x, xb = run[run.length - 1]!.x, len = xb - xa + 1;
  const lidRaw = new Float32Array(len), lowerRaw = new Float32Array(len), darks = new Float32Array(len), skins = new Float32Array(len), isIris = new Uint8Array(len), darkYs = new Int32Array(len);
  run.forEach((c) => { const i = c.x - xa; lidRaw[i] = c.lid; lowerRaw[i] = c.lower; darks[i] = c.dark; skins[i] = c.skin; isIris[i] = c.iris ? 1 : 0; darkYs[i] = c.darkY; });

  // ---- each edge: a smooth curve through the columns where it was read, everywhere -------------
  // one quadratic through the opening first: it stands in where a column could not be read —
  // the lid over the iris — and shows the columns that were read a pixel and a half off
  const quadFit = (raw: Float32Array): number[] => {
    const pts: Fit[] = [];
    for (let i = 0; i < len; i++) if (!Number.isNaN(raw[i])) pts.push({ b: [1, (i + 0.5) / len - 0.5], v: raw[i]! });
    for (const p of pts) p.b.push(p.b[1]! * p.b[1]!);
    let fit = [0, 0, 0];
    for (let round = 0; round < 4 && pts.length >= 3; round++) {
      fit = lsq(pts);
      // every point a pixel and a half off the curve goes (a corner column read low), while enough stay to fit
      const keep = pts.filter((p) => Math.abs(fit[0]! + fit[1]! * p.b[1]! + fit[2]! * p.b[2]! - p.v) <= 1.5);
      if (keep.length >= 8 && keep.length < pts.length) pts.splice(0, pts.length, ...keep); else break;
    }
    return fit;
  };
  { const lidQ = quadFit(lidRaw), lowerQ = quadFit(lowerRaw);
    for (let i = 0; i < len; i++) {
      const u = (i + 0.5) / len - 0.5;
      if (Number.isNaN(lidRaw[i])) lidRaw[i] = lidQ[0]! + lidQ[1]! * u + lidQ[2]! * u * u;
      if (Number.isNaN(lowerRaw[i])) lowerRaw[i] = lowerQ[0]! + lowerQ[1]! * u + lowerQ[2]! * u * u;
    } }
  /** at every column a quadratic through the columns around it, weighted toward the middle: an edge bends toward a corner where one quadratic through the whole opening would not follow */
  const localQuad = (raw: Float32Array, half: number): Float32Array => {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const rows: Fit[] = [];
      const order = Math.min(i, len - 1 - i) >= 3 ? 2 : 1;
      for (let j = Math.max(0, i - half); j <= Math.min(len - 1, i + half); j++) { const t = j - i; rows.push({ b: order === 2 ? [1, t, t * t] : [1, t], v: raw[j]!, w: (1 - (t / (half + 1)) ** 2) ** 2 }); }
      out[i] = lsq(rows)[0]!;
    }
    return out;
  };
  /** the curve, with the columns a pixel and a quarter off it brought onto it */
  const edge = (raw: Float32Array): Float32Array => {
    let out = localQuad(raw, 10);
    for (let pass = 0; pass < 2; pass++) out = localQuad(Float32Array.from(raw, (v, i) => (Math.abs(v - out[i]!) > 1.25 ? out[i]! : v)), 10);
    return out;
  };
  const lid = edge(lidRaw), lower = edge(lowerRaw);

  /** a curve over the opening's columns: a median along x, then a Gaussian */
  const smoothCurve = (raw: Float32Array, med: number, sigma: number): Float32Array => {
    const mid = new Float32Array(len);
    for (let i = 0; i < len; i++) { const v: number[] = []; for (let k = -med; k <= med; k++) { const j = Math.max(0, Math.min(len - 1, i + k)); if (!Number.isNaN(raw[j])) v.push(raw[j]!); } mid[i] = median(v); }
    const R = Math.max(1, Math.ceil(sigma * 3)), ker: number[] = []; let ks = 0;
    for (let k = -R; k <= R; k++) { const v = Math.exp(-(k * k) / (2 * sigma * sigma)); ker.push(v); ks += v; }
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) { let s = 0; for (let k = -R; k <= R; k++) s += ker[k + R]! * mid[Math.max(0, Math.min(len - 1, i + k))]!; out[i] = s / ks; }
    return out;
  };

  // ---- the lash band: from the lid's edge up to where the lid's own skin shows --------------
  const band = new Float32Array(len);
  const crease = new Float32Array(len).fill(NaN);
  { const raw = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const x = xa + i, thr = darks[i]! + 0.25 * (skins[i]! - darks[i]!);
      let k = darkYs[i]!;
      while (k > 1 && L[at(x, k)] >= thr) k--;
      while (k > 1 && L[at(x, k - 1)] < thr) k--;
      raw[i] = Math.max(0, lid[i]! - (k - crossUp(L[at(x, k - 1)], L[at(x, k)], thr)));
    }
    // over the iris the band's top is not to be read: the iris is as dark as the line, and the
    // top lands where the iris's own darkness ends — a band of nothing, over the middle of the
    // lid. The band is the lid's and runs on: there it is the columns beside the iris, joined
    for (let i = 0; i < len; ) {
      if (isIris[i] !== 1) { i++; continue; }
      let j = i;
      while (j < len && isIris[j] === 1) j++;
      const from = raw[i - 1], to = raw[j];
      for (let k = i; k < j; k++) raw[k] = from !== undefined && to !== undefined ? from + (to - from) * ((k - i + 1) / (j - i + 1)) : (from ?? to)!;
      i = j;
    }
    band.set(smoothCurve(raw, 2, 1.2));
  }

  // ---- the crease: the fold above the lid's platform -----------------------------------------
  // The lid's skin between its line and its fold is the brightest skin over the eye, and it
  // darkens again above the fold (the fold's own shade, the brow's): the fold is where, going
  // up from the brightest row, a tenth of that light is gone. A dark line sought there instead
  // is the top of the lash line, which has nothing light under it.
  { const raw = new Float32Array(len).fill(NaN);
    for (let i = 0; i < len; i++) {
      const x = xa + i, top = Math.round(lid[i]! - band[i]!), yA = Math.max(3, top - 26), yB = top - 3;
      let by = -1, bl = -Infinity;
      for (let y = yA; y <= yB; y++) { const v = (L[at(x, y - 1)] + L[at(x, y)] + L[at(x, y + 1)]) / 3; if (v > bl) { bl = v; by = y; } }
      if (by <= yA || by >= yB || bl < 120) continue;
      for (let y = by; y > Math.max(3, by - 14); y--) { const v = (L[at(x, y - 1)] + L[at(x, y)] + L[at(x, y + 1)]) / 3; if (v <= bl - 10) { raw[i] = y; break; } }
    }
    let valid = 0;
    for (let i = 0; i < len; i++) if (!Number.isNaN(raw[i])) valid++;
    if (valid >= len * 0.35) crease.set(smoothCurve(raw, 4, 2.2));
  }

  // ---- the corners: where the two margins meet ------------------------------------------------
  // Each margin's line through the opening's last eight columns, followed outward until the
  // two close: the shade of a corner hides the last few columns. How far it may be followed
  // depends on why the opening ended there (below).
  const corner = (end: 0 | 1, reach: number): { x: number; y: number } => {
    const i0 = end ? len - 1 : 0, sgn = end ? -1 : 1, lim = Math.min(8, len);
    const line = (curve: Float32Array): [number, number] => {
      const rows: Fit[] = [];
      for (let k = 0; k < lim; k++) rows.push({ b: [1, sgn * k], v: curve[i0 + sgn * k]!, w: 1 - k / (lim + 1) });
      const f = lsq(rows);
      return [f[1]!, f[0]!];
    };
    const [ml, yl] = line(lid), [mu, yu] = line(lower);
    let t = 0, gap = yu - yl;
    for (; -sgn * t < reach && gap > 0.5; t -= 0.25 * sgn) gap = (yu + mu * t) - (yl + ml * t);
    if (gap > 0.5 || !Number.isFinite(gap)) return { x: xa + i0 + 0.5 + X0, y: (lid[i0]! + lower[i0]!) / 2 + Y0 };
    const y = yl + ml * t;
    return { x: xa + i0 + 0.5 + t + X0, y: Math.max(Math.min(yl, yu), Math.min(Math.max(yl, yu), y)) + Y0 };
  };
  // How far the margins may be followed outward depends on why the opening ended there: past
  // the shade of an outer corner — the columns beyond were read and left out for their
  // darkness — sixteen columns; past the fold of an inner corner, where what lies under the
  // lid is no cooler than skin, two; otherwise eight
  const reach = (end: 0 | 1): number => {
    const out = (k: number): number => why[end ? xb + k : xa - k] ?? 0;
    for (let k = 1; k <= 3; k++) if (out(k) === 1) return 16;
    for (let k = 1; k <= 3; k++) if (out(k) === 2) return 2;
    return 8;
  };
  const corners: [{ x: number; y: number }, { x: number; y: number }] = [corner(0, reach(0)), corner(1, reach(1))];

  // ---- the iris: a circle through its sides, row by row ----------------------------------------
  // From the iris's middle each row goes outward to the sclera — past the reflections, which
  // are lighter than the iris but never as light as the sclera — and each side lies halfway
  // between the iris's own level and the sclera's beside it. Where the sclera beside it lies
  // in the lid's shade the edge is read badly, and the row counts the less for it.
  // Pixels are counted from their centres: pixel (x, y) lies at (x + 0.5, y + 0.5).
  let cx = cx0, cy = NaN, r = 0;
  { const sides: Array<{ left: number; right: number; y: number; w: number }> = [];
    const icx = Math.round(cx0);
    const yA = Math.round(lid[icx - xa]!) + 3, yB = Math.round(lower[icx - xa]!) - 2, reach = Math.round(0.4 * len);
    for (let y = yA; y <= yB; y++) {
      const core = quantile(Array.from({ length: 9 }, (_, k) => L[at(icx - 4 + k, y)]), 0.3);
      const lim = core + 0.5 * (scleraLit - core);
      let l = icx, q = icx;
      while (l > 1 && icx - l < reach && L[at(l, y)] < lim) l--;
      while (q < zw - 2 && q - icx < reach && L[at(q, y)] < lim) q++;
      if ((l === icx || L[at(l, y)] < lim) || (q === icx || L[at(q, y)] < lim)) continue;
      const sl = mean([L[at(l - 1, y)], L[at(l - 2, y)]]), sr = mean([L[at(q + 1, y)], L[at(q + 2, y)]]);
      // the lighter the sclera beside it, the surer the edge: in the lid's shade the half-level
      // lies lower, and the edge is read too far out. Beside sclera a fifth below the eye's own
      // level a row says nothing
      const w = Math.min(sl, sr) < 0.8 * scleraLit ? 0 : Math.max(0, Math.min(1, (Math.min(sl, sr) - core - 45) / 60));
      if (w <= 0) continue;
      const levL = (core + sl) / 2, levR = (core + sr) / 2;
      while (L[at(l + 1, y)] >= levL) l++;
      while (L[at(q - 1, y)] >= levR) q--;
      sides.push({ left: l + 0.5 + crossDown(L[at(l, y)], L[at(l + 1, y)], levL), right: q - 0.5 + crossUp(L[at(q - 1, y)], L[at(q, y)], levR), y: y + 0.5, w });
    }
    if (sides.length < 3) throw new Error(`portraitEye: the iris's sides were not found (box ${box.join(',')}; the opening x ${xa + X0}..${xb + X0}, the iris from column ${Math.round(cx0 + X0)}, the lid there y ${(lid[icx - xa]! + Y0).toFixed(1)}, the lower lid ${(lower[icx - xa]! + Y0).toFixed(1)})`);
    const pts: Array<{ x: number; y: number; w: number }> = [];
    for (const s of sides) { pts.push({ x: s.left, y: s.y, w: s.w }, { x: s.right, y: s.y, w: s.w }); }
    // a circle through the sides, the sides a pixel and a half off it left out, twice over
    let keep = pts;
    for (let round = 0; round < 3; round++) {
      const fit = lsq(keep.map((p) => ({ b: [p.x, p.y, 1], v: -(p.x * p.x + p.y * p.y), w: p.w })));
      cx = -fit[0]! / 2; cy = -fit[1]! / 2; r = Math.sqrt(Math.max(0, cx * cx + cy * cy - fit[2]!));
      const next = pts.filter((p) => Math.abs(Math.hypot(p.x - cx, p.y - cy) - r) <= 1.5);
      if (next.length < 6 || next.length === keep.length) break;
      keep = next;
    }
    // the circle's seat: the sides are read below the lid only, and the lower rows run a little
    // narrow (the lower lid's shade on the sclera beside them), which seats the circle high —
    // so its middle is the middle of its widest rows
    const sure = sides.filter((s) => s.w >= 0.6), rows = sure.length >= 3 ? sure : sides;
    const wide = Math.max(...rows.map((s) => s.right - s.left));
    cy = mean(rows.filter((s) => s.right - s.left >= wide - 0.35).map((s) => s.y));
    // the iris's top lies under the lid: a circle whose top shows below the lid's edge is seated low
    if (cy - r > lid[icx - xa]! + 1) cy = lid[icx - xa]! + 1 + r;
    if (!(r > 4 && r < len * 0.5 && cy > lid[icx - xa]! - r && cy < lower[icx - xa]! + r)) throw new Error(`portraitEye: the iris does not close into a circle (box ${box.join(',')}; centre (${(cx + X0).toFixed(1)}, ${(cy + Y0).toFixed(1)}), r ${r.toFixed(1)}, the opening ${len} columns)`);
  }

  // ---- what lies inside the iris --------------------------------------------------------------
  const lidUnder = (x: number): number => lid[Math.max(0, Math.min(len - 1, Math.round(x) - xa))]!;
  const inIris = (x: number, y: number): boolean => Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r * 0.9 && y + 0.5 > lidUnder(x) + 1.2;
  // the pupil sits at the iris's centre. Its radius is the luma's rise outward — the median
  // round the circle, so the reflections beside it do not count — where there is a rise to
  // read; an iris as dark as its pupil leaves none, and the radius stays the prior's
  const pupil: NonNullable<PortraitEyeMeasure['pupil']> = { cx, cy, r: 0.25 * r, measured: false };
  { const prof = (rho: number): number => {
      const v: number[] = [];
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2, x = cx + rho * Math.cos(a), y = cy + rho * Math.sin(a);
        if (y > lidUnder(x) + 1.5 && x >= 1.5 && x < zw - 1.5 && y >= 1.5 && y < zh - 1.5) v.push(L[at(Math.round(x - 0.5), Math.round(y - 0.5))]);
      }
      return median(v);
    };
    const p0 = prof(0.6), p1 = prof(0.55 * r);
    if (p1 - p0 >= 8) {
      const lev = p0 + 0.5 * (p1 - p0);
      for (let rho = 1; rho < 0.5 * r; rho += 0.25) if (prof(rho) >= lev) { pupil.r = rho; pupil.measured = true; break; }
    }
  }
  const pupilMask = new Uint8Array(zw * zh);
  for (let y = Math.max(0, Math.round(cy - r)); y <= Math.min(zh - 1, Math.round(cy + r)); y++) for (let x = Math.max(0, Math.round(cx - r)); x <= Math.min(zw - 1, Math.round(cx + r)); x++) if (inIris(x, y) && Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= pupil.r) pupilMask[at(x, y)] = 1;
  const glints: PortraitEyeMeasure['glints'] = [];
  { const mids: number[] = [];
    for (let y = Math.round(cy - r); y <= cy + r; y++) for (let x = Math.round(cx - r); x <= cx + r; x++) if (x >= 1 && x < zw - 1 && y >= 1 && y < zh - 1 && inIris(x, y) && !pupilMask[at(x, y)] && L[at(x, y)] < 100) mids.push(L[at(x, y)]);
    const bin = new Float32Array(zw * zh);
    for (let y = Math.round(cy - r); y <= cy + r; y++) for (let x = Math.round(cx - r); x <= cx + r; x++) {
      if (x < 1 || x >= zw - 1 || y < 1 || y >= zh - 1 || !inIris(x, y) || pupilMask[at(x, y)]) continue;
      // a reflection is light and cool; the lid's margin under the iris is warm
      if (L[at(x, y)] > median(mids) + 28 && RG[at(x, y)] < 20) bin[at(x, y)] = 1;
    }
    const { lab, comps } = components(bin, zw, zh);
    for (const c of comps.slice(0, 3)) {
      if (c.size < 8) break;
      let x0 = zw, y0 = zh, x1 = -1, y1 = -1, sr = 0, sg = 0, sb = 0;
      for (let o = 0; o < zw * zh; o++) if (lab[o] === c.label) { const x = o % zw, y = (o - x) / zw; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); const c3 = rgbAt(x, y); sr += c3[0]; sg += c3[1]; sb += c3[2]; }
      glints.push({ x0: x0 + X0, y0: y0 + Y0, x1: x1 + X0, y1: y1 + Y0, color: [sr / c.size, sg / c.size, sb / c.size] });
    }
  }

  // ---- the colours, each where the thing it colours is ---------------------------------------
  const mix = (px: EyeRGB[]): EyeRGB => ([0, 1, 2].map((k) => mean(px.map((c) => c[k]))) as EyeRGB);
  const lashPx: EyeRGB[] = [], skinPx: EyeRGB[] = [], scleraPx: EyeRGB[] = [], rimPx: EyeRGB[] = [], shadowPx: EyeRGB[] = [], creasePx: EyeRGB[] = [], irisRimPx: EyeRGB[] = [], irisMidPx: EyeRGB[] = [], pupilPx: EyeRGB[] = [];
  // what lies under the lid a few columns inside each end — the pink of the inner corner is one of them
  const endPx: [EyeRGB[], EyeRGB[]] = [[], []];
  for (let i = 0; i < len; i++) {
    const x = xa + i;
    for (let y = Math.round(lid[i]! - band[i]! + 0.5); y < lid[i]!; y++) lashPx.push(rgbAt(x, y));
    for (let y = Math.round(lid[i]! - band[i]! - 13); y <= lid[i]! - band[i]! - 8; y++) skinPx.push(rgbAt(x, y));
    if (!Number.isNaN(crease[i])) creasePx.push(rgbAt(x, crease[i]!));
    if (!isIris[i]) {
      for (let y = Math.round(lid[i]! + 5); y <= lower[i]! - 2; y++) if (L[at(x, y)] >= 150 && RG[at(x, y)] < 22) scleraPx.push(rgbAt(x, y));
      if (i >= 3 && i <= 7 || i >= len - 8 && i <= len - 4) for (let y = Math.round(lid[i]! + 2); y <= lower[i]! - 2; y++) endPx[i < len / 2 ? 0 : 1]!.push(rgbAt(x, y));
    }
    for (let y = lower[i]! + 0.5; y <= lower[i]! + 2; y++) rimPx.push(rgbAt(x, y));
    { let by = Math.round(lower[i]! + 1), bl = Infinity; for (let y = Math.round(lower[i]! + 1); y <= lower[i]! + 8 && y < zh; y++) if (L[at(x, y)] < bl) { bl = L[at(x, y)]; by = y; } shadowPx.push(rgbAt(x, by)); }
  }
  for (let y = Math.round(cy - r); y <= cy + r; y++) for (let x = Math.round(cx - r); x <= cx + r; x++) {
    if (x < 1 || x >= zw - 1 || y < 1 || y >= zh - 1) continue;
    const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    if (dist > r * 0.98 || !inIris(x, y)) continue;
    if (pupilMask[at(x, y)]) { pupilPx.push(rgbAt(x, y)); continue; }
    if (glints.some((q) => x + X0 >= q.x0 && x + X0 <= q.x1 && y + Y0 >= q.y0 && y + Y0 <= q.y1)) continue;
    if (dist >= r * 0.78) irisRimPx.push(rgbAt(x, y)); else if (dist >= r * 0.4) irisMidPx.push(rgbAt(x, y));
  }

  const out: PortraitEyeMeasure = {
    xa: xa + X0, xb: xb + X0,
    lid: Float32Array.from(lid, (v) => v + Y0), lower: Float32Array.from(lower, (v) => v + Y0), band,
    crease: Float32Array.from(crease, (v) => (Number.isNaN(v) ? NaN : v + Y0)),
    dark: darks,
    corners,
    ends: [mix(endPx[0]!.length ? endPx[0]! : scleraPx), mix(endPx[1]!.length ? endPx[1]! : scleraPx)],
    iris: { cx: cx + X0, cy: cy + Y0, r },
    pupil: { cx: pupil.cx + X0, cy: pupil.cy + Y0, r: pupil.r, measured: pupil.measured },
    glints,
    colours: { lash: mix(lashPx), lidSkin: mix(skinPx), sclera: mix(scleraPx), irisRim: mix(irisRimPx), irisMid: mix(irisMidPx), pupil: mix(pupilPx), rim: mix(rimPx), shadow: mix(shadowPx), crease: mix(creasePx) },
    note: '',
  };
  const mid = Math.floor(len / 2);
  out.note = `eye over x ${out.xa}..${out.xb}, its corners (${corners[0]!.x.toFixed(1)},${corners[0]!.y.toFixed(1)}) and (${corners[1]!.x.toFixed(1)},${corners[1]!.y.toFixed(1)}): the lid's edge y ${out.lid[0]!.toFixed(1)} | ${Math.min(...out.lid).toFixed(1)} | ${out.lid[len - 1]!.toFixed(1)}, the lower lid ${out.lower[0]!.toFixed(1)} | ${Math.max(...out.lower).toFixed(1)} | ${out.lower[len - 1]!.toFixed(1)}, the lash band ${median([...band]).toFixed(1)} px, the iris c ${(cx + X0).toFixed(1)},${(cy + Y0).toFixed(1)} r ${r.toFixed(1)}, the pupil r ${pupil.r.toFixed(1)}${pupil.measured ? '' : ' (the prior\'s)'}, ${glints.length} reflections, the crease ${Number.isNaN(crease[mid]) ? 'not found' : `y ${Math.round(crease[mid]! + Y0)}`}`;
  return out;
}
