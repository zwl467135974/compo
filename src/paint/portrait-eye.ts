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
