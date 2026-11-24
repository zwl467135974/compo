// Colour rebuild, stage E — the features, painted from measured shapes.
// Every shape below is read off the photo (where the sclera / the lid / the
// iris / the lip edges ARE), every colour is a measured tone: the painting
// is then drawn as clean vector fills on ONE features layer.
//   brows  — the brow's own darkness map (skin luma → brow luma) as a soft
//            alpha under its class zone, filled with the measured brow colour
//   eyes   — the lid curve from the sclera's top (quadratic across the iris
//            columns), the lower lid from the first skin run, the iris from
//            the dark blob under the lid, the lash band's thickness measured
//            per column; sclera + lid shadow + iris + catchlights + crease
//   lips   — the parser's upper/lower lip outlines, the parting line at the
//            per-column luma minimum, corner dimples, the lower-lip sheen
// Usage: npx tsx demo/paint/e-features.ts [--inspect]
import { loadRgba, labelsAtDoc, CLS, DOC_W, DOC_H, ROOT, luma, blurField, smoothBinary, erode, dilate, components, fillHoles, keepLargest, writeFileSync, Pad, pathOf, polylinePath, smooth1D, classBBoxes, clamp, gaussFloat } from './lib.js';
import { traceMaskToSubpaths } from '../../src/paint/trace.js';
import { createCanvas, Path2D, type SKRSContext2D } from '@napi-rs/canvas';
import { applyOps, type Op } from '../../src/ops.js';
import { loadProject } from '../../src/loader.js';
import { renderProjectPng } from '../../src/render.js';

const N = DOC_W * DOC_H;
const photo = await loadRgba(ROOT + '/images/photo-base.png');
const P = photo.d;
const labels = await labelsAtDoc();
const BB = classBBoxes(labels);
for (const c of [CLS.browA, CLS.browB, CLS.eyeA, CLS.eyeB, CLS.nose, CLS.lipUpper, CLS.lipLower]) console.log('class', c, 'bbox', BB.get(c)?.join(','));
const inspect = process.argv.includes('--inspect');
const F = createCanvas(DOC_W, DOC_H);
const fx = F.getContext('2d');

// the parser's side labels are not reliable on this photo (class 2 spans both
// brows) — so features are split by CONNECTED PIECE, left to right
interface Part { bbox: [number, number, number, number]; mask: Float32Array }
function parts(classes: number[], minSize: number): Part[] {
  const set = new Set(classes);
  const bin = new Float32Array(N);
  for (let i = 0; i < N; i++) bin[i] = set.has(labels[i]) ? 1 : 0;
  const { lab, comps } = components(bin, DOC_W, DOC_H);
  const out: Part[] = [];
  for (const c of comps) {
    if (c.size < minSize) continue;
    const mask = new Float32Array(N);
    let x0 = DOC_W, y0 = DOC_H, x1 = -1, y1 = -1;
    for (let i = 0; i < N; i++) if (lab[i] === c.label) {
      mask[i] = 1; const x = i % DOC_W, y = (i - x) / DOC_W;
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
    }
    out.push({ bbox: [x0, y0, x1, y1], mask });
  }
  return out.sort((a, b) => a.bbox[0] - b.bbox[0]);
}

// ---------------------------------------------------------------- brows ----
function paintBrow(part: Part, side: string): void {
  const [x0, y0, x1, y1] = part.bbox;
  const m = 18;
  const zx0 = x0 - m, zy0 = y0 - m, zw = x1 - x0 + 1 + 2 * m, zh = y1 - y0 + 1 + 2 * m;
  const own = new Float32Array(zw * zh), face = new Float32Array(zw * zh), Lz = new Float32Array(zw * zh);
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
    const i = (zy0 + y) * DOC_W + zx0 + x, o = y * zw + x;
    Lz[o] = luma(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]);
    if (part.mask[i]) own[o] = 1;
    else if (labels[i] === CLS.face) face[o] = 1;
  }
  // the zone the brow may occupy: its class shape grown 6px, with a soft
  // rounded falloff (a hard square zone cut the brows into boxes)
  const allow = blurField(dilate(smoothBinary(own, zw, zh, 1.5), zw, zh, 6), zw, zh, 4);
  const pick = (mask: Float32Array, f: number): number => {
    const v: number[] = [];
    for (let o = 0; o < zw * zh; o++) if (mask[o]) v.push(Lz[o]);
    v.sort((a, b) => a - b);
    return v[Math.min(v.length - 1, Math.floor(f * v.length))] ?? 200;
  };
  const faceL = pick(face, 0.6), coreL = pick(own, 0.04);
  const a = new Float32Array(zw * zh);
  let r = 0, g = 0, b = 0;
  // a haze floor (the lid's own shade is not brow) and a firmer core than
  // the photo's soft powder
  for (let o = 0; o < zw * zh; o++) a[o] = Math.pow(clamp((((faceL - Lz[o]) / (faceL - coreL)) * 1.12 - 0.16) / 0.84, 0, 1), 0.8) * Math.min(1, allow[o] * 1.25);
  // the brow colour: the mean of the class pixels in its dark band
  { let sr = 0, sg = 0, sb = 0, k = 0;
    for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
      const o = y * zw + x, i = (zy0 + y) * DOC_W + zx0 + x;
      if (own[o] && Lz[o] < coreL + 0.3 * (faceL - coreL)) { sr += P[i * 4]; sg += P[i * 4 + 1]; sb += P[i * 4 + 2]; k++; }
    }
    if (k) { r = sr / k; g = sg / k; b = sb / k; }
  }
  // The thickness already equals the photo's dark core (14-18 rows a column,
  // measured); what read as "twice as thick" was the look — a flat slab with
  // a hard base. Now a soft edge and a top-to-bottom gradient (dark at the
  // base, fading upward), the way a real brow grows.
  const as = blurField(a, zw, zh, 1.1);
  const pad = new Pad(zx0, zy0, zw, zh);
  const id = pad.ctx.createImageData(zw, zh);
  const topRow = new Int32Array(zw).fill(-1), botRow = new Int32Array(zw).fill(-1);
  for (let x = 0; x < zw; x++) for (let y = 0; y < zh; y++) if (as[y * zw + x] > 0.2) { if (topRow[x] < 0) topRow[x] = y; botRow[x] = y; }
  for (let o = 0; o < zw * zh; o++) {
    const x = o % zw, y = Math.floor(o / zw);
    const grad = botRow[x] > topRow[x] ? 0.6 + 0.4 * clamp((botRow[x] - y) / (botRow[x] - topRow[x]), 0, 1) : 1;
    as[o] *= grad;
    id.data[o * 4] = Math.round(r * 0.84); id.data[o * 4 + 1] = Math.round(g * 0.84); id.data[o * 4 + 2] = Math.round(b * 0.84); id.data[o * 4 + 3] = Math.round(as[o] * 255 * 0.96);
  }
  pad.ctx.putImageData(id, 0, 0);
  pad.commit(fx);
  console.log(`${side} brow: zone (${zx0},${zy0}) ${zw}x${zh} faceL ${faceL.toFixed(0)} coreL ${coreL.toFixed(0)} colour (${r.toFixed(0)},${g.toFixed(0)},${b.toFixed(0)})`);
}

// ----------------------------------------------------------------- eyes ----
interface Eye {
  zx0: number; zy0: number; zw: number; zh: number; Lz: Float32Array;
  xa: number; xb: number; top: Float32Array<ArrayBufferLike>; bot: Float32Array<ArrayBufferLike>; th: Float32Array<ArrayBufferLike>;
  iris: { cx: number; cy: number; r: number; blob: Float32Array };
  glints: Array<{ x: number; y: number; r: number }>;
  /** the dark run that starts under the lid skin, per zone column (−1: none) and its length — the corner wings are read off them */
  lashTop: Int32Array; dlen: Int32Array;
}
function analyseEye(part: Part): Eye {
  const [x0, y0, x1, y1] = part.bbox;
  const m = 30;
  const zx0 = x0 - m, zy0 = y0 - m, zw = x1 - x0 + 1 + 2 * m, zh = y1 - y0 + 1 + 2 * m;
  const Lz = new Float32Array(zw * zh);
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
    const i = (zy0 + y) * DOC_W + zx0 + x;
    Lz[y * zw + x] = luma(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]);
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
  const warmAt = (zx: number, zy: number): number => { const i = (zy0 + zy) * DOC_W + zx0 + zx; return P[i * 4] - P[i * 4 + 2]; };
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
      if (inspect) console.log('sclera candidate x', ax0, '..', ax1, 'y', ay0, '..', ay1, 'size', c.size);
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
      const w = 1 / (1 + Math.min(Math.abs(px + xc - gx0), Math.abs(px + xc - gx1)) * 0.12);
      s0 += w; s1 += w * px; s2 += w * px * px; s3 += w * px ** 3; s4 += w * px ** 4;
      t0 += w * py; t1 += w * py * px; t2 += w * py * px * px;
    }
    const det = (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number): number => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    const dm = det(s0, s1, s2, s1, s2, s3, s2, s3, s4) || 1;
    // the rows are [Σw, Σwu, Σwu²]… = the unknown order [c, b, a]
    const c = det(t0, s1, s2, t1, s2, s3, t2, s3, s4) / dm;
    const b = det(s0, t0, s2, s1, t1, s3, s2, t2, s4) / dm;
    const a = det(s0, s1, t0, s1, s2, t1, s2, s3, t2) / dm;
    if (inspect) console.log('lid fit: pts', pts.length, pts.map((p) => p[0].toFixed(0) + ':' + p[1]).join(' '), '| a', a.toFixed(4), 'b', b.toFixed(4), 'c', c.toFixed(2), 'xc', xc);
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
    top[i] = zy0 + (inIris ? lidFit(x) : lashTop[x] + dlen[x]); // doc y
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
    bot[i] = zy0 + y; // doc y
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
  const a0 = openIdx[0], a1 = openIdx[openIdx.length - 1];
  const len = a1 - a0 + 1;
  const xa = zx0 + cols[a0];
  top = top.slice(a0, a1 + 1); bot = bot.slice(a0, a1 + 1); th = th.slice(a0, a1 + 1);
  // no end taper here: the painter thins the band toward the inner corner and
  // lets it run on into the outer wing (a taper at both ends broke the band
  // off from the wing with a pale gap)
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
  blob = blurField(smoothBinary(blob, zw, zh, 1.1), zw, zh, 0.7);
  let ix0 = zw, iy0 = zh, ix1 = -1, iy1 = -1;
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) if (blob[y * zw + x] > 0.5) { ix0 = Math.min(ix0, x); iy0 = Math.min(iy0, y); ix1 = Math.max(ix1, x); iy1 = Math.max(iy1, y); }
  // the radius is the widest chord at least 3px below the lid line (near the
  // lid the dark run still carries lash pixels)
  const iCx = Math.round(zx0 + (ix0 + ix1 + 1) / 2 - xa);
  const lidC = Math.max(0, Math.min(len - 1, iCx));
  let chord = 0, chordX = (ix0 + ix1 + 1) / 2;
  for (let y = Math.ceil(top[lidC] - zy0 + 3); y <= iy1; y++) {
    let a0 = -1, a1 = -1;
    for (let x = 0; x < zw; x++) if (blob[y * zw + x] > 0.5) { if (a0 < 0) a0 = x; a1 = x; }
    if (a1 - a0 + 1 > chord) { chord = a1 - a0 + 1; chordX = (a0 + a1 + 1) / 2; }
  }
  const r = Math.max(3, Math.min((ix1 - ix0 + 1) / 2, chord / 2));
  const hMax = Math.max(...Array.from(bot, (b, i) => b - top[i]));
  if (inspect) console.log('dlen profile x ' + (zx0 + cols[0]) + '..: ' + Array.from(dlen.subarray(Math.max(0, cols[0] - 6), Math.min(zw, cols[cols.length - 1] + 7))).join(' '));
  // the iris sits ON the lower lid: its dark blob ends a px or two above
  // the lid line (the photo blurs its lower rim), which left a white gap
  // the lower lid meets the iris all along its bottom: the disc painted below
  // is seated on this line, and where the lid rose faster than the disc a
  // white sliver showed under the iris
  { const R0 = Math.max(11, r * 0.88), cB0 = bot[Math.max(0, Math.min(len - 1, iCx))] - 0.3;
    for (let i = 0; i < len; i++) {
      const dx = xa + i - (zx0 + chordX);
      if (Math.abs(dx) >= R0 - 1) continue;
      const disc = cB0 - R0 + Math.sqrt(R0 * R0 - dx * dx);
      bot[i] = Math.max(bot[i], Math.min(disc + 0.6, bot[i] + 2.5));
    }
  }
  const eye: Eye = { zx0, zy0, zw, zh, Lz, xa, xb: xa + len - 1, top, bot, th, iris: { cx: zx0 + chordX, cy: bot[Math.max(0, Math.min(len - 1, iCx))] - r - 0.3, r, blob }, glints, lashTop, dlen };
  console.log(`eye at (${x0},${y0}): span x ${eye.xa}..${eye.xb} (${len}px), lid y ${Math.min(...top).toFixed(1)}..${Math.max(...top).toFixed(1)}, opening h max ${hMax.toFixed(1)}, iris x ${zx0 + gx0}..${zx0 + gx1} c (${eye.iris.cx.toFixed(1)},${eye.iris.cy.toFixed(1)}) r ${r.toFixed(1)}, lash th ${Math.min(...th).toFixed(1)}..${Math.max(...th).toFixed(1)}, glints ${glints.map((gl) => `(${gl.x.toFixed(0)},${gl.y.toFixed(0)} r${gl.r.toFixed(1)})`).join(' ')}`);
  return eye;
}

function paintEye(e: Eye, inner: 'left' | 'right'): void {
  const { xa, xb, top, bot, th, zx0, zy0, zw, zh, iris } = e;
  const len = xb - xa + 1;
  const topPts = Array.from({ length: len }, (_, i) => [xa + i, top[i]] as [number, number]);
  const botPts = topPts.map(([x], i) => [x, bot[i]] as [number, number]).reverse();
  // the opening as ONE closed outline: down the lid, back along the lower lid
  const open = new Path2D();
  { const t = polylinePath(topPts);
    open.addPath(t);
    for (let i = 0; i < botPts.length; i++) open.lineTo(botPts[i][0], botPts[i][1]); // botPts already runs xb → xa
    open.closePath(); }
  // the eye parts that must stay inside the opening are drawn under a clip.
  // (Masking afterwards would need destination-in, which the canvas engine
  //  mishandles under the pad's translation; `clip(path, 'evenodd')` is a
  //  no-op there too — so the outline is one consistently wound loop and the
  //  clip takes the default rule.)
  const inside = (pad: Pad, path: Path2D, draw: () => void): void => {
    pad.ctx.save();
    pad.ctx.clip(path);
    draw();
    pad.ctx.restore();
  };
  // --- 1. the opening: sclera
  const sharp = new Pad(zx0, zy0, zw, zh);
  sharp.ctx.fillStyle = 'rgb(202,192,190)'; // the photo's sclera plateaus at luma 185–207: a shaded grey-pink, not paper white
  sharp.ctx.fill(open);
  sharp.commit(fx, { blur: 0.7 }); // a soft sclera edge, not a cut-out
  // --- 2. the iris: a dark brown disc under the lid's shadow
  { const ip = new Pad(zx0, zy0, zw, zh);
    inside(ip, open, () => {
      // a touch smaller than the dark blob (its blurred rim reads wide), and
      // a brown iris with a small pupil and a dark limbal ring — a large
      // near-black disc read as "a staring eye" to both cold judges
      const R = Math.max(11, iris.r * 0.88);
      const cy = iris.cy + (iris.r - R); // seated on the lower lid with its own radius (no white sliver under it)
      const gr = ip.ctx.createRadialGradient(iris.cx, cy, 0, iris.cx, cy, R);
      // the photo's iris measures (55–70, 40–52, 43–55): a very dark, COOL
      // brown (blue ≥ green). A warm mid-brown here read as a button.
      gr.addColorStop(0, 'rgb(20,17,19)'); gr.addColorStop(0.3, 'rgb(26,22,24)'); gr.addColorStop(0.42, 'rgb(56,44,46)');
      gr.addColorStop(0.8, 'rgb(50,40,42)'); gr.addColorStop(1, 'rgb(34,28,29)');
      ip.ctx.fillStyle = gr;
      ip.ctx.beginPath(); ip.ctx.arc(iris.cx, cy, R, 0, Math.PI * 2); ip.ctx.fill();
      // the lid's shadow over the iris's upper part
      const lidY = top[Math.max(0, Math.min(len - 1, Math.round(iris.cx - xa)))];
      const gs = ip.ctx.createLinearGradient(0, lidY - 1, 0, lidY + R * 1.05);
      gs.addColorStop(0, 'rgba(20,13,12,0.55)'); gs.addColorStop(0.5, 'rgba(20,13,12,0.2)'); gs.addColorStop(1, 'rgba(20,13,12,0)');
      ip.ctx.fillStyle = gs;
      ip.ctx.fillRect(iris.cx - R - 2, lidY - 2, R * 2 + 4, R * 1.2 + 3);
      // the catchlights
      if (e.glints.length) {
        for (const [k, gl] of e.glints.entries()) {
          ip.ctx.fillStyle = k === 0 ? 'rgb(248,245,244)' : 'rgba(244,236,233,0.85)';
          ip.ctx.beginPath(); ip.ctx.arc(gl.x, gl.y, Math.max(1.6, gl.r), 0, Math.PI * 2); ip.ctx.fill();
        }
      } else {
        // none measured: the conventional pair, upper-outer of the pupil
        const dx = (inner === 'right' ? -1 : 1) * R * 0.34;
        ip.ctx.fillStyle = 'rgb(248,245,244)';
        ip.ctx.beginPath(); ip.ctx.arc(iris.cx + dx, lidY + R * 0.42, 2.1, 0, Math.PI * 2); ip.ctx.fill();
        ip.ctx.fillStyle = 'rgba(244,236,233,0.7)';
        ip.ctx.beginPath(); ip.ctx.arc(iris.cx - dx * 0.8, cy + R * 0.5, 1.2, 0, Math.PI * 2); ip.ctx.fill();
      }
    });
    ip.commit(fx);
  }
  // --- 3. the lid's shadow on the sclera, column by column as the photo has
  // it: deep and long on the inner side (luma 113 right under the lid,
  // brightening over ~60% of the opening), short on the outer side (bright
  // again within 4px). One band over 62% of the opening left the eye grey.
  { const sh = new Pad(zx0, zy0, zw, zh);
    inside(sh, open, () => {
      for (let i = 0; i < len; i++) {
        const u = i / (len - 1), toInner = inner === 'right' ? 1 - u : u;
        const reach = Math.max(1, bot[i] - top[i]) * (0.25 + 0.45 * toInner);
        const gr = sh.ctx.createLinearGradient(0, top[i], 0, top[i] + reach);
        gr.addColorStop(0, `rgba(96,70,66,${(0.5 + 0.25 * toInner).toFixed(3)})`);
        gr.addColorStop(1, 'rgba(96,70,66,0)');
        sh.ctx.fillStyle = gr;
        sh.ctx.fillRect(xa + i, top[i] - 1, 1.02, reach + 1);
      }
    });
    sh.commit(fx, { blur: 0.8 });
    // the lower lid's shadow too (measured: the sclera falls from ~200 to
    // ~160 over the last 8px above the lower lid — left bright, those wedges
    // read as "white triangles at the lower corners")
    { const lo = new Pad(zx0, zy0, zw, zh);
      inside(lo, open, () => {
        for (let i = 0; i < len; i++) {
          const gr = lo.ctx.createLinearGradient(0, bot[i] - 8, 0, bot[i]);
          gr.addColorStop(0, 'rgba(140,104,98,0)'); gr.addColorStop(1, 'rgba(140,104,98,0.45)');
          lo.ctx.fillStyle = gr;
          lo.ctx.fillRect(xa + i, bot[i] - 8, 1.02, 8.5);
        }
      });
      lo.commit(fx, { blur: 0.8 });
    }
    // the corners run a little pink
    const car = new Pad(zx0, zy0, zw, zh);
    inside(car, open, () => {
      for (const end of [0, len - 1]) {
        const ex = xa + end, ey = (top[end] + bot[end]) / 2;
        const g = car.ctx.createRadialGradient(ex, ey, 0, ex, ey, 7);
        g.addColorStop(0, 'rgba(206,132,128,0.8)'); g.addColorStop(1, 'rgba(206,132,128,0)');
        car.ctx.fillStyle = g;
        car.ctx.fillRect(ex - 8, ey - 8, 16, 16);
      }
    });
    car.commit(fx, { alpha: 0.6 });
  }
  // --- 4. the lash band: a downward gradient, skin at the root to black
  // along the lid line — measured at x 620 the photo's band runs luma 163,
  // 143, 123, 103, 91, 84, 70, 58, 53 over its 9 rows. Thick at the outer
  // end, thinning toward the inner corner, gone where the opening has closed.
  // (One flat near-black block read as heavy eyeliner; a flat mid-brown
  // band with a thin dark edge read as eyeshadow + liner — "smoky".)
  { const lash = new Pad(zx0, zy0, zw, zh);
    for (let i = 0; i < len; i++) {
      const u = i / (len - 1);
      const toInner = inner === 'right' ? 1 - u : u;
      // thinning only toward the inner corner: at the outer end the band runs
      // straight on into the corner wing (a taper there left a visible gap)
      const taper = Math.min(1, toInner / 0.42);
      const closed = Math.min(1, Math.max(0, (bot[i] - top[i] + 3.5) / 3));
      const up = th[i] * taper * closed + 0.15;
      const gr = lash.ctx.createLinearGradient(0, top[i] - up, 0, top[i] + 0.2);
      gr.addColorStop(0, 'rgba(50,34,30,0)'); gr.addColorStop(1, 'rgba(50,34,30,1)');
      lash.ctx.fillStyle = gr;
      lash.ctx.fillRect(xa + i, top[i] - up, 1.02, up + 0.4);
    }
    lash.commit(fx, { blur: 0.6 });
  }
  // --- 4b. the outer corner: the lid lines run on past the opening as a long
  // tapering wing — its upper edge is the photo's own lash-line top, its
  // thickness falls from the opening's end to the tip
  { const oe = inner === 'right' ? 0 : len - 1; // the opening's outer end
    const dir = inner === 'right' ? -1 : 1;
    const ox = xa + oe;
    const up: Array<[number, number]> = [[ox, top[oe] - Math.max(0.6, th[oe])]];
    const lo: Array<[number, number]> = [[ox, bot[oe] + 0.3]];
    const WING = 34;
    // the wing starts as thick as the lid band over the opening's outer third
    const third = th.subarray(oe === 0 ? 0 : Math.floor((len * 2) / 3), oe === 0 ? Math.ceil(len / 3) : len);
    const rootTh = Math.max(3.5, ...third);
    for (let k = 1; k <= WING; k++) {
      const zi = ox + dir * k - zx0;
      if (zi < 0 || zi >= zw || e.lashTop[zi] < 0 || e.dlen[zi] < 2) break;
      const thick = Math.max(0.8, rootTh * (1 - (k / WING) * 1.12));
      up.push([ox + dir * k, zy0 + e.lashTop[zi]]);
      lo.push([ox + dir * k, zy0 + e.lashTop[zi] + thick]);
    }
    if (up.length > 4) {
      const corner = new Pad(zx0, zy0, zw, zh);
      const p = new Path2D();
      p.addPath(polylinePath(up));
      for (let k = lo.length - 1; k >= 0; k--) p.lineTo(lo[k][0], lo[k][1]);
      p.closePath();
      corner.ctx.fillStyle = 'rgb(60,43,37)';
      corner.ctx.fill(p);
      corner.commit(fx, { blur: 1.1 });
      console.log(`eye at x ${xa}: outer wing ${up.length - 1}px, tip (${up[up.length - 1][0].toFixed(0)},${up[up.length - 1][1].toFixed(0)})`);
      // a shadowed sliver of sclera still shows at the corner's root
      const sl = new Pad(zx0, zy0, zw, zh);
      const mid = (top[oe] + bot[oe]) / 2;
      const t = new Path2D();
      t.moveTo(ox + dir * Math.min(13, up.length - 2), mid + 2.5);
      t.lineTo(ox - dir * 2, top[oe] + 1.2);
      t.lineTo(ox - dir * 2, bot[oe] - 0.8);
      t.closePath();
      sl.ctx.fillStyle = 'rgba(176,158,154,0.85)';
      sl.ctx.fill(t);
      sl.commit(fx, { blur: 1.3 });
    }
  }
  // --- 5. the crease + the lower lid
  { const soft = new Pad(zx0, zy0, zw, zh);
    const i0 = Math.floor(len * 0.12), i1 = Math.ceil(len * 0.9);
    const crease: Array<[number, number]> = [];
    for (let i = i0; i < i1; i++) {
      const u = (i - i0) / Math.max(1, i1 - i0 - 1);
      crease.push([xa + i, top[i] - th[i] - 1.5 - 8 * Math.pow(Math.sin(Math.PI * u), 0.5)]);
    }
    soft.ctx.strokeStyle = 'rgb(158,108,100)';
    soft.ctx.lineWidth = 1.9;
    soft.ctx.lineCap = 'round';
    soft.ctx.stroke(polylinePath(crease));
    soft.commit(fx, { blur: 1.5, alpha: 0.45 });
    const live = (i: number): boolean => bot[i] - top[i] > 3.5;
    const low: Array<[number, number]> = [], low2: Array<[number, number]> = [];
    for (let i = 0; i < len; i++) if (live(i)) { low.push([xa + i, bot[i] + 0.9]); low2.push([xa + i, bot[i] + 2.8]); }
    const p2 = new Pad(zx0, zy0, zw, zh);
    p2.ctx.strokeStyle = 'rgb(188,132,122)';
    p2.ctx.lineWidth = 3.6;
    p2.ctx.lineCap = 'round';
    p2.ctx.stroke(polylinePath(low2));
    p2.commit(fx, { blur: 1.9, alpha: 0.32 });
    // the lid's own edge: a soft darker line right under the opening (the
    // photo's is luma 106–140 against 150–190 around it)
    const p1 = new Pad(zx0, zy0, zw, zh);
    p1.ctx.strokeStyle = 'rgb(150,104,96)';
    p1.ctx.lineWidth = 2.2;
    p1.ctx.lineCap = 'round';
    p1.ctx.stroke(polylinePath(low.map(([x, y]) => [x, y + 0.3] as [number, number])));
    p1.commit(fx, { blur: 1.2, alpha: 0.55 });
    const p3 = new Pad(zx0, zy0, zw, zh);
    p3.ctx.strokeStyle = 'rgb(244,224,218)';
    p3.ctx.lineWidth = 1.0;
    p3.ctx.lineCap = 'round';
    p3.ctx.stroke(polylinePath(low));
    p3.commit(fx, { blur: 0.5, alpha: 0.38 });
  }
}

// ----------------------------------------------------------------- lips ----
function paintLips(): void {
  // The lips are measured straight off the photo's REDNESS (R − G), column by
  // column. The parser's lip classes were a few px off at both edges (its
  // upper lip started 5px above the real red edge; its upper|lower boundary
  // is a straight line where the photo's parting rises 7px toward the smiling
  // corners). Per column: the first and last red row = the lip's top and
  // bottom; the darkest row between them = the parting.
  const [ux0, uy0, ux1, uy1] = BB.get(CLS.lipUpper)!, [wx0, wy0, wx1, wy1] = BB.get(CLS.lipLower)!;
  const zx0 = Math.min(ux0, wx0) - 16, zy0 = Math.min(uy0, wy0) - 16, zx1 = Math.max(ux1, wx1) + 16, zy1 = Math.max(uy1, wy1) + 16;
  const zw = zx1 - zx0 + 1, zh = zy1 - zy0 + 1;
  const redAt = (x: number, y: number): number => { const i = ((zy0 + y) * DOC_W + zx0 + x) * 4; return P[i] - P[i + 1]; };
  const lumAt = (x: number, y: number): number => { const i = ((zy0 + y) * DOC_W + zx0 + x) * 4; return luma(P[i], P[i + 1], P[i + 2]); };
  // 1. THE MOUTH LINE, tracked from the lip centre outward: each column's
  //    darkest row within ±3 of the previous column's, while it stays dark.
  //    It runs on past the red (measured: x 636..800 against the red's
  //    651..777, rising ~3px toward each end) — that extension is the smile.
  //    (An earlier version searched each column between "bright red" rows:
  //    near the corners the upper lip turns dark by the crease, was missed,
  //    and the line landed 8px low — the corners drooped.)
  const cxC = Math.round((Math.min(ux0, wx0) + Math.max(ux1, wx1)) / 2) - zx0;
  const lineY = new Float32Array(zw).fill(-1);
  { let best = 255, by = -1;
    for (let y = 0; y < zh; y++) { const Lv = lumAt(cxC, y); if (Lv < best) { best = Lv; by = y; } }
    lineY[cxC] = by;
    for (const dir of [-1, 1]) {
      let prev = by;
      for (let x = cxC + dir; x >= 0 && x < zw; x += dir) {
        let b2 = 255, y2 = -1;
        for (let y = Math.round(prev) - 3; y <= Math.round(prev) + 3; y++) {
          if (y < 0 || y >= zh) continue;
          const Lv = lumAt(x, y);
          if (Lv < b2) { b2 = Lv; y2 = y; }
        }
        if (y2 < 0 || b2 > 172 || Math.abs(y2 - prev) > 4) break;
        lineY[x] = y2;
        prev = y2;
      }
    }
  }
  // 2. THE LIPS' EXTENT per column, from the line: up while the pixel is
  //    red (R − G > 58: the skin's own is ≈ 31–40), down the same.
  const top = new Float32Array(zw).fill(-1), bot = new Float32Array(zw).fill(-1);
  for (let x = 0; x < zw; x++) {
    const ly = lineY[x];
    if (ly < 0) continue;
    let t = -1;
    for (let y = Math.round(ly); y >= Math.max(0, Math.round(ly) - 34); y--) { if (redAt(x, y) > 58) t = y; else if (t >= 0 && redAt(x, y) < 40) break; }
    let b = -1;
    for (let y = Math.round(ly) + 1; y <= Math.min(zh - 1, Math.round(ly) + 40); y++) { if (redAt(x, y) > 58) b = y; else if (b >= 0 && redAt(x, y) < 40) break; }
    top[x] = t; bot[x] = b;
  }
  // the lips = the longest run of columns with both edges
  const runs: Array<[number, number]> = [];
  { let s = -1;
    for (let x = 0; x <= zw; x++) {
      const on = x < zw && top[x] >= 0 && bot[x] >= 0 && bot[x] - top[x] >= 6;
      if (on && s < 0) s = x;
      if (!on && s >= 0) { runs.push([s, x - 1]); s = -1; }
    }
    if (!runs.length) throw new Error('lips: the redness scan found no lips');
    runs.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
  }
  const xa = runs[0][0], len = runs[0][1] - runs[0][0] + 1;
  const T = new Float32Array(len), B = new Float32Array(len), Ln = new Float32Array(len);
  for (let i = 0; i < len; i++) { T[i] = top[xa + i]; B[i] = bot[xa + i]; Ln[i] = lineY[xa + i]; }
  const Ts = smooth1D(T, 7), Bs = smooth1D(B, 13);
  const Ls = smooth1D(Ln, 11); // the tracked line is per-column true but stepped; the crease is one graceful curve
  for (let i = 0; i < len; i++) Ls[i] = Math.min(Bs[i] - 1, Math.max(Ts[i] + 1, Ls[i]));
  const U = new Float32Array(zw * zh), W = new Float32Array(zw * zh);
  for (let i = 0; i < len; i++) {
    const x = xa + i, l = Math.round(Ls[i]);
    for (let y = Math.round(Ts[i]); y <= l; y++) U[y * zw + x] = 1;
    for (let y = l + 1; y <= Math.round(Bs[i]); y++) W[y * zw + x] = 1;
  }
  // the crease over its WHOLE tracked extent (document coordinates), and where
  // the lips sit on it
  const creaseCols: number[] = [];
  for (let x = 0; x < zw; x++) if (lineY[x] >= 0 && x >= xa - 34 && x <= xa + len + 33) creaseCols.push(x);
  // twice over 21 columns: the tracked line is per-column true but stepped —
  // and the photo's parting itself sits 3px lower across its middle 22px. In a
  // soft photo that reads as a gentle wave; drawn as a crisp line it was a
  // kink. The crease is ONE graceful curve within ~1.5px of the measured one.
  const creaseSm = smooth1D(smooth1D(new Float32Array(creaseCols.map((x) => lineY[x])), 21), 21);
  const crease: Array<[number, number]> = creaseCols.map((x, k) => [zx0 + x + 0.5, zy0 + creaseSm[k] + 0.5]);
  const lipAt: [number, number] = [creaseCols.indexOf(xa + 3), creaseCols.indexOf(xa + len - 4)];
  console.log(`lips: x ${zx0 + xa}..${zx0 + xa + len - 1}; the mouth line runs x ${zx0 + creaseCols[0]}..${zx0 + creaseCols[creaseCols.length - 1]}, y ${Math.min(...creaseSm).toFixed(1)} (ends) → ${Math.max(...creaseSm).toFixed(1)} (centre)`);
  const toDocPath = (m: Float32Array): Path2D => {
    const u8 = new Uint8Array(zw * zh);
    for (let o = 0; o < u8.length; o++) u8[o] = m[o] ? 255 : 0;
    const subs = traceMaskToSubpaths(u8, zw, zh, 128, 1.6);
    for (const sub of subs) for (const an of sub.points) {
      an.x += zx0; an.y += zy0;
      if (an.h1) { an.h1.x += zx0; an.h1.y += zy0; }
      if (an.h2) { an.h2.x += zx0; an.h2.y += zy0; }
    }
    return pathOf(subs);
  };
  const pU = toDocPath(U), pW = toDocPath(W);
  // the lip pixels 2px inside their edges (the blurred edge would dilute the
  // colour); for the upper lip only the rows clear of the crease
  const lumasOf = (m: Float32Array, clearOfCrease = false): Array<{ i: number; L: number }> => {
    const er = erode(Float32Array.from(m), zw, zh, 2), out: Array<{ i: number; L: number }> = [];
    for (let o = 0; o < zw * zh; o++) {
      if (!er[o]) continue;
      const x = o % zw, y = Math.floor(o / zw), li = x - xa;
      if (clearOfCrease && (li < 0 || li >= len || y > Ls[li] - 2.5)) continue;
      const i = (zy0 + y) * DOC_W + zx0 + x;
      out.push({ i, L: luma(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]) });
    }
    return out;
  };
  const meanOf = (px: Array<{ i: number }>): [number, number, number] => {
    let r = 0, g = 0, b = 0;
    for (const { i } of px) { r += P[i * 4]; g += P[i * 4 + 1]; b += P[i * 4 + 2]; }
    return px.length ? [r / px.length, g / px.length, b / px.length] : [205, 118, 110];
  };
  // measured on this photo: upper lip ≈ (198,117,110), the crease (175,67,67)
  // 6-8px tall, lower lip (208,114,114) rising to (235,132,135) at its centre
  const upPx = lumasOf(U, true), lowPx = lumasOf(W).sort((a, b) => a.L - b.L);
  const up = meanOf(upPx);
  const low = meanOf(lowPx);
  const sheen = meanOf(lowPx.slice(Math.floor(lowPx.length * 0.75)));
  console.log(`lips: x ${zx0 + xa}..${zx0 + xa + len - 1}, parting y ${Math.min(...Ls).toFixed(1)} (corners) → ${Math.max(...Ls).toFixed(1)} (centre); upper (${up.map((v) => v.toFixed(0)).join(',')}) lower (${low.map((v) => v.toFixed(0)).join(',')}) sheen (${sheen.map((v) => v.toFixed(0)).join(',')})`);

  const base = new Pad(zx0, zy0, zw, zh);
  base.ctx.fillStyle = `rgb(${up.map(Math.round).join(',')})`; base.ctx.fill(pU);
  base.ctx.fillStyle = `rgb(${low.map(Math.round).join(',')})`; base.ctx.fill(pW);
  base.commit(fx, { blur: 1.3 }); // the lips' edge is a soft transition in the photo, not a cut-out

  // the parting: the photo's crease is 6-8px of shadow — a soft band first,
  // then its dark core in three tapered passes (darkest in the middle)
  const part = crease.slice(Math.max(0, lipAt[0]), lipAt[1] + 1);
  const band = new Pad(zx0 - 34, zy0, zw + 68, zh);
  band.ctx.lineCap = 'round'; band.ctx.lineJoin = 'round';
  band.ctx.strokeStyle = 'rgba(150,58,56,0.42)'; band.ctx.lineWidth = 6;
  band.ctx.stroke(polylinePath(part.slice(Math.floor(part.length * 0.03), Math.ceil(part.length * 0.97))));
  band.commit(fx, { blur: 2 });
  const linePad = new Pad(zx0 - 34, zy0, zw + 68, zh);
  linePad.ctx.lineCap = 'round'; linePad.ctx.lineJoin = 'round';
  // the dark core, weighted like the photo's own line: darkest where it
  // leaves the lips into the smile's crease (measured luma 51–57 at x 646–655),
  // lighter across the middle (97–101). Three stacked passes darkest in the
  // MIDDLE had put the weight exactly the wrong way round.
  { const g = linePad.ctx.createLinearGradient(part[0][0], 0, part[part.length - 1][0], 0);
    for (const [t, a] of [[0, 0.8], [0.12, 0.62], [0.3, 0.46], [0.5, 0.42], [0.7, 0.46], [0.88, 0.62], [1, 0.8]] as Array<[number, number]>) g.addColorStop(t, `rgba(112,38,38,${a})`);
    linePad.ctx.strokeStyle = g; linePad.ctx.lineWidth = 1.9;
    linePad.ctx.stroke(polylinePath(part));
  }
  linePad.commit(fx, { blur: 0.6 });
  // beyond the lips the line runs on as a thin dark crease that rises a
  // little — the smile. Thick where it leaves the lip, tapering to nothing.
  const extensions: Array<{ anchor: [number, number]; ext: Array<[number, number]>; side: string }> = [
    { anchor: part[0], ext: crease.slice(0, Math.max(0, lipAt[0])).reverse(), side: 'left' },
    { anchor: part[part.length - 1], ext: crease.slice(lipAt[1] + 1), side: 'right' },
  ];
  for (const { anchor, ext, side } of extensions) {
    if (ext.length < 3) continue;
    const tp = new Pad(zx0 - 34, zy0, zw + 68, zh);
    tp.ctx.lineCap = 'round'; tp.ctx.lineJoin = 'round';
    tp.ctx.strokeStyle = 'rgba(112,44,42,0.5)'; tp.ctx.lineWidth = 1.7;
    tp.ctx.stroke(polylinePath([anchor, ...ext.slice(0, 6)]));
    tp.ctx.strokeStyle = 'rgba(116,52,48,0.36)'; tp.ctx.lineWidth = 1.0;
    tp.ctx.stroke(polylinePath(ext.slice(4)));
    tp.commit(fx, { blur: 0.6 });
    console.log(`the mouth line runs ${ext.length}px further ${side}`);
  }
  // the corner dimples
  { const d = new Pad(zx0, zy0, zw, zh);
    for (const end of [part[0], part[part.length - 1]]) {
      const g = d.ctx.createRadialGradient(end[0], end[1] + 0.5, 0, end[0], end[1] + 0.5, 2.4);
      g.addColorStop(0, 'rgba(124,62,58,0.7)'); g.addColorStop(1, 'rgba(124,62,58,0)');
      d.ctx.fillStyle = g; d.ctx.fillRect(end[0] - 4, end[1] - 4, 8, 8);
    }
    d.commit(fx, { blur: 1.1, alpha: 0.45 });
  }
  // the lower lip: its sheen + its rolled bottom edge
  fx.save(); fx.clip(pW);
  { let sx = 0, sy = 0, n = 0;
    for (const { i, L } of lowPx) if (L > lowPx[Math.floor(lowPx.length * 0.85)].L - 6) { sx += i % DOC_W; sy += Math.floor(i / DOC_W); n++; }
    const hx = n ? sx / n : zx0 + zw / 2, hy = n ? sy / n : zy0 + zh * 0.7;
    const lw = len;
    const s = new Pad(zx0, zy0, zw, zh);
    s.ctx.save(); s.ctx.translate(hx, hy); s.ctx.scale(1, 0.4); s.ctx.translate(-hx, -hy);
    const g = s.ctx.createRadialGradient(hx, hy, 0, hx, hy, lw * 0.27);
    g.addColorStop(0, `rgba(${sheen.map(Math.round).join(',')},0.95)`); g.addColorStop(1, `rgba(${sheen.map(Math.round).join(',')},0)`);
    s.ctx.fillStyle = g; s.ctx.beginPath(); s.ctx.arc(hx, hy, lw * 0.27, 0, Math.PI * 2); s.ctx.fill();
    s.ctx.restore();
    s.commit(fx, { alpha: 0.8 });
    const bottom: Array<[number, number]> = [];
    for (let i = 2; i < len - 2; i++) bottom.push([zx0 + xa + i + 0.5, zy0 + Bs[i] - 1.5]);
    const e = new Pad(zx0, zy0, zw, zh);
    e.ctx.strokeStyle = 'rgb(172,88,84)'; e.ctx.lineWidth = 3.8; e.ctx.lineCap = 'round';
    e.ctx.stroke(polylinePath(bottom));
    e.commit(fx, { blur: 2.4, alpha: 0.42 });
  }
  fx.restore();
  // the upper lip: the shadow over the parting (it turns down into the crease)
  fx.save(); fx.clip(pU);
  { const u = new Pad(zx0, zy0, zw, zh);
    u.ctx.strokeStyle = 'rgb(142,56,56)'; u.ctx.lineWidth = 3.6; u.ctx.lineCap = 'round';
    u.ctx.stroke(polylinePath(part.slice(Math.floor(part.length * 0.04), Math.ceil(part.length * 0.96)).map(([x, y]) => [x, y - 1.3] as [number, number])));
    u.commit(fx, { blur: 1.6, alpha: 0.3 });
  }
  fx.restore();
}

// ----------------------------------------------------------------- nose ----
// The nose is shading, not lines: the tip's two soft side shadows, the two
// nostril shadows (placed at the measured luma minima beside the columella)
// and the shadow under the tip.
function paintNose(): void {
  const [x0, , x1, y1] = BB.get(CLS.nose)!;
  const cx = (x0 + x1) / 2;
  const m = 14;
  const zx0 = x0 - m, zy0 = y1 - 44, zw = x1 - x0 + 1 + 2 * m, zh = 60;
  const Lz = new Float32Array(zw * zh);
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) { const i = (zy0 + y) * DOC_W + zx0 + x; Lz[y * zw + x] = luma(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]); }
  const Lb = blurField(Lz, zw, zh, 1.6, 255);
  // the nostril shadows: the darkest point of each side's inner lower wing
  const find = (side: -1 | 1): [number, number] => {
    let best = 1e9, bx = 0, by = 0;
    for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
      const dx = side * (zx0 + x - cx);
      if (dx < 7 || dx > 30) continue;
      const dy = y1 - (zy0 + y);
      if (dy < 2 || dy > 20) continue;
      if (Lb[y * zw + x] < best) { best = Lb[y * zw + x]; bx = zx0 + x; by = zy0 + y; }
    }
    return [bx, by];
  };
  const nl = find(-1), nr = find(1);

  console.log(`nose: tip box x ${x0}..${x1} base y ${y1}; nostrils L(${nl.join(',')}) R(${nr.join(',')})`);
  // the ball of the tip: its own shading is in the tone field; what is added
  // here are the nostrils, the alar creases and the shadow under the tip
  const ellipse = (g: SKRSContext2D, x: number, y: number, rx: number, ry: number, rot: number): void => {
    g.beginPath(); g.ellipse(x, y, rx, ry, (rot * Math.PI) / 180, 0, Math.PI * 2); g.fill();
  };
  // the nostrils: measured on the photo as a soft oval ~16x10px (R ≤ 175)
  // around a darker core ~10x5 (R 133–150 against the skin's 195) — two
  // passes, the core on top. One faint 8x4 dab left the nose undefined: at 4x
  // it read as two smudges under a button.
  for (const [rx, ry, a, b] of [[7.5, 4.5, 0.34, 3.0], [5.0, 2.7, 0.6, 1.8]] as Array<[number, number, number, number]>) {
    const np = new Pad(zx0, zy0, zw, zh);
    np.ctx.fillStyle = 'rgb(92,60,54)';
    for (const [nx, ny] of [nl, nr]) ellipse(np.ctx, nx, ny + 0.6, rx, ry, nx < cx ? -22 : 22);
    np.commit(fx, { blur: b, alpha: a });
  }
  // the alar creases: a soft short shadow on the outer side of each wing
  const crease = new Pad(zx0, zy0, zw, zh);
  crease.ctx.fillStyle = 'rgb(150,104,94)';
  for (const [nx, ny] of [nl, nr]) { const s = nx < cx ? -1 : 1; ellipse(crease.ctx, nx + s * 19, ny - 8, 9, 3, s * 62); }
  crease.commit(fx, { blur: 3.6, alpha: 0.12 });
  // under the tip: the columella's shadow (centred between the MEASURED
  // nostrils — the class box's centre sat right of the nose: the judge read
  // the tip 15px off the midline) + a lit tip and bridge at the measured
  // brightest point of the lower nose
  const ncx = (nl[0] + nr[0]) / 2;
  const base = new Pad(zx0, zy0, zw, zh);
  base.ctx.fillStyle = 'rgb(132,90,80)';
  ellipse(base.ctx, ncx, (nl[1] + nr[1]) / 2 + 5.5, 9, 2.6, 0);
  base.commit(fx, { blur: 2.6, alpha: 0.26 });
  let tx = ncx, ty = y1 - 20, bestL = -1;
  for (let y = y1 - 32; y <= y1 - 8; y++) for (let x = Math.round(ncx - 16); x <= Math.round(ncx + 16); x++) {
    const i = y * DOC_W + x;
    const Lv = luma(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]);
    if (Lv > bestL) { bestL = Lv; tx = x; ty = y; }
  }
  console.log('nose tip highlight at', tx, ty, 'luma', bestL.toFixed(0));
  // the bridge's sides: the photo's falloff (218 centre → 192-201 at ±25px,
  // measured) is already in the tone field; a painter accents the form
  { const br = new Pad(zx0, zy0, zw, zh);
    br.ctx.lineCap = 'round';
    for (const sgn of [-1, 1]) {
      br.ctx.strokeStyle = 'rgba(204,160,144,0.26)'; br.ctx.lineWidth = 7;
      br.ctx.beginPath(); br.ctx.moveTo(tx + sgn * 10, ty - 78); br.ctx.quadraticCurveTo(tx + sgn * 13, ty - 40, tx + sgn * 16, ty - 10); br.ctx.stroke();
    }
    br.commit(fx, { blur: 5 });
  }
  const light = new Pad(zx0, zy0, zw, zh);
  light.ctx.fillStyle = 'rgb(250,226,212)';
  ellipse(light.ctx, tx, ty, 7, 7, 0);
  ellipse(light.ctx, tx, ty - 22, 4.2, 12, 0);
  light.commit(fx, { blur: 4.5, alpha: 0.3 });
}

// ------------------------------------------------------------- jewellery ----
// The necklace: a thin silver chain from under each hair curtain down to a
// dark teardrop pendant (the points read off the photo at 2.4x); the
// earrings: the brightest speck in the lower third of each ear.
function paintJewellery(): void {
  // --- the ears: a touch redder than the face
  { const ears = new Float32Array(N);
    for (let i = 0; i < N; i++) ears[i] = labels[i] === CLS.earA || labels[i] === CLS.earB ? 1 : 0;
    const em = blurField(keepLargest(ears, DOC_W, DOC_H, 2, 60), DOC_W, DOC_H, 3);
    const pad = new Pad(0, 0, DOC_W, DOC_H);
    const id = pad.ctx.createImageData(DOC_W, DOC_H);
    for (let i = 0; i < N; i++) { id.data[i * 4] = 226; id.data[i * 4 + 1] = 138; id.data[i * 4 + 2] = 130; id.data[i * 4 + 3] = Math.round(Math.min(1, em[i] * 1.2) * 255 * 0.12); } // light: the blush layer already carries the ears' real redness
    pad.ctx.putImageData(id, 0, 0);
    pad.commit(fx);
    }
// The ear's own structure, measured: the concha (the darkest part of the
// ear in the photo) takes a soft shadow, the outer 5px rim — the helix — a
// light line. A flat pink ear was one of the judges' "unfinished" items.
{ const ears = new Float32Array(N);
  for (let i = 0; i < N; i++) ears[i] = labels[i] === CLS.earA || labels[i] === CLS.earB ? 1 : 0;
  const earBin = keepLargest(ears, DOC_W, DOC_H, 2, 60);
  const { comps, lab } = components(earBin, DOC_W, DOC_H);
  for (const c of comps) {
    // the pixels of this ear, sorted by the photo's luma
    const px: Array<{ x: number; y: number; L: number }> = [];
    for (let i = 0; i < N; i++) if (lab[i] === c.label) { const x = i % DOC_W, y = (i - x) / DOC_W; px.push({ x, y, L: luma(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]) }); }
    px.sort((a, b) => a.L - b.L);
    const dark = px.slice(0, Math.max(1, Math.floor(px.length * 0.2)));
    const concha = { x: dark.reduce((s, p) => s + p.x, 0) / dark.length, y: dark.reduce((s, p) => s + p.y, 0) / dark.length };
    let x0 = DOC_W, x1 = -1, y0 = DOC_H, y1 = -1;
    for (const p of px) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    console.log(`ear ${c.size}px box (${x0},${y0})-(${x1},${y1}), concha at (${concha.x.toFixed(0)},${concha.y.toFixed(0)})`);
    const pad = new Pad(x0 - 12, y0 - 12, x1 - x0 + 24, y1 - y0 + 24);
    const g = pad.ctx.createRadialGradient(concha.x, concha.y, 0, concha.x, concha.y, Math.max(9, (x1 - x0) * 0.42));
    g.addColorStop(0, 'rgba(176,118,108,0.55)'); g.addColorStop(0.6, 'rgba(190,130,118,0.28)'); g.addColorStop(1, 'rgba(190,130,118,0)');
    pad.ctx.fillStyle = g;
    pad.ctx.beginPath(); pad.ctx.ellipse(concha.x, concha.y, Math.max(9, (x1 - x0) * 0.42), Math.max(9, (x1 - x0) * 0.42) * 1.15, 0, 0, Math.PI * 2); pad.ctx.fill();
    pad.commit(fx, { blur: 3 });
  }
  // the helix: the ear minus its 5px interior, drawn as a light rim
  const rim = new Float32Array(N);
  const inner = erode(earBin, DOC_W, DOC_H, 5);
  for (let i = 0; i < N; i++) rim[i] = earBin[i] > 0.5 && inner[i] < 0.5 ? 1 : 0;
  const rimM = blurField(rim, DOC_W, DOC_H, 1.6);
  const pad = new Pad(0, 0, DOC_W, DOC_H);
  const id = pad.ctx.createImageData(DOC_W, DOC_H);
  for (let i = 0; i < N; i++) { id.data[i * 4] = 246; id.data[i * 4 + 1] = 206; id.data[i * 4 + 2] = 194; id.data[i * 4 + 3] = Math.round(rimM[i] * 255 * 0.22); }
  pad.ctx.putImageData(id, 0, 0);
  pad.commit(fx);
  // --- the earrings, one manner for both ears: crisp white stones with a
  // glint. Read off the photo at 4x: the left lobe carries a small cluster
  // (519,627), the right one a silver dangle from (897,629) to a bead at
  // (899,646). (A six-dot icon on one ear and a grey smudge on the other
  // read as "inconsistent" to a judge.)
  const stones = (cx: number, cy: number, list: Array<[number, number, number]>): void => {
    for (const [dx, dy, r] of list) {
      const s = new Pad(cx + dx - 6, cy + dy - 6, 12, 12);
      s.ctx.fillStyle = 'rgb(128,112,104)';
      s.ctx.beginPath(); s.ctx.arc(cx + dx, cy + dy + 0.3, r + 0.7, 0, Math.PI * 2); s.ctx.fill();
      s.commit(fx, { blur: 0.5 });
      const w = new Pad(cx + dx - 6, cy + dy - 6, 12, 12);
      w.ctx.fillStyle = 'rgb(226,220,214)';
      w.ctx.beginPath(); w.ctx.arc(cx + dx, cy + dy, r, 0, Math.PI * 2); w.ctx.fill();
      w.ctx.fillStyle = 'rgb(255,255,255)';
      w.ctx.beginPath(); w.ctx.arc(cx + dx - r * 0.3, cy + dy - r * 0.3, r * 0.45, 0, Math.PI * 2); w.ctx.fill();
      w.commit(fx, { blur: 0.2 });
    }
  };
  stones(519, 627, [[0, 0, 2.7]]);
  { const dg = new Pad(898 - 16, 640 - 20, 32, 44);
    dg.ctx.strokeStyle = 'rgba(206,208,214,0.95)';
    dg.ctx.lineWidth = 1.4;
    dg.ctx.lineCap = 'round';
    dg.ctx.beginPath(); dg.ctx.moveTo(897, 629); dg.ctx.lineTo(899, 644); dg.ctx.stroke();
    dg.commit(fx, { blur: 0.25 });
  }
  stones(899, 647, [[0, 0, 2.5]]);
}
  // --- the plum inner top seen inside the neckline, MEASURED: the cloth's
  // green deficit ((R+B)/2 − G: 2 on the black top, 4..12 on the plum). A
  // luma→colour curve cannot carry a hue, so this is a tint of its own, only
  // where the photo is dark (cloth) and green-poor.
  { const x0 = 600, y0 = 990, w = 250, h = 130;
    const m = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = ((y0 + y) * DOC_W + x0 + x) * 4;
      const dark = luma(P[i], P[i + 1], P[i + 2]) < 70;
      m[y * w + x] = dark ? clamp((((P[i] + P[i + 2]) / 2 - P[i + 1]) - 2.5) / 6.5, 0, 1) : 0;
    }
    const sm = gaussFloat(m, w, h, 2.0);
    const pt = new Pad(x0, y0, w, h), pd = pt.ctx.createImageData(w, h);
    for (let o = 0; o < w * h; o++) { pd.data[o * 4] = 46; pd.data[o * 4 + 1] = 12; pd.data[o * 4 + 2] = 50; pd.data[o * 4 + 3] = Math.round(sm[o] * 255 * 0.18); }
    pt.ctx.putImageData(pd, 0, 0);
    pt.commit(fx);
  }
  // --- the necklace
  { const x0 = 600, y0 = 960, w = 240, h = 150;
    const pad = new Pad(x0, y0, w, h);
    // ONE continuous fine chain from under each hair curtain down to the
    // pendant: a thin dark line where it crosses the skin, a thin silver
    // line over the black top, overlapping 2px at the neckline (the first
    // version broke there and left a grey smudge)
    const chain: Array<[number, number]> = [[630, 986], [659, 1005], [719, 1068]];
    const chainR: Array<[number, number]> = [[807, 986], [780, 1005], [727, 1068]];
    pad.ctx.lineCap = 'round';
    pad.ctx.lineJoin = 'round';
    // a gentle sag (the chain hangs), and ONE stroke per half whose colour
    // is a gradient along it: dark where it crosses the skin, silver over the
    // top, cross-fading around the neckline (a hard switch there read as a
    // break in the chain)
    const hang = (pts: Array<[number, number]>): Array<[number, number]> => {
      const [a, m, b] = pts;
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 7];
      void m;
      return [a, [(a[0] + mid[0]) / 2, (a[1] + mid[1]) / 2 + 1], mid, [(mid[0] + b[0]) / 2, (mid[1] + b[1]) / 2 - 1], b];
    };
    pad.ctx.lineCap = 'round';
    for (const raw of [chain, chainR]) {
      const pts = hang(raw);
      const path = polylinePath(pts);
      const gr = pad.ctx.createLinearGradient(raw[0][0], raw[0][1], raw[2][0], raw[2][1]);
      gr.addColorStop(0, 'rgba(92,68,60,0.95)');
      gr.addColorStop(0.2, 'rgba(140,124,118,0.95)');
      gr.addColorStop(0.42, 'rgba(206,208,214,0.95)');
      pad.ctx.strokeStyle = gr;
      pad.ctx.lineWidth = 1.3;
      pad.ctx.stroke(path);
    }
    pad.commit(fx, { blur: 0.2 });
    // the pendant: a silver cap over a dark teardrop
    const pe = new Pad(x0, y0, w, h);
    // the bail, the silver cap, then a SOLID teardrop ~16x18px with one lit
    // facet and a glint (the first version read as a hollow ring)
    pe.ctx.fillStyle = 'rgb(150,150,158)';
    pe.ctx.beginPath(); pe.ctx.ellipse(723, 1071, 1.6, 2.2, 0, 0, Math.PI * 2); pe.ctx.fill();
    pe.ctx.fillStyle = 'rgb(206,206,214)';
    pe.ctx.beginPath(); pe.ctx.ellipse(723, 1076.5, 5.2, 3.6, 0, 0, Math.PI * 2); pe.ctx.fill();
    pe.ctx.fillStyle = 'rgb(34,30,50)';
    pe.ctx.beginPath();
    pe.ctx.moveTo(723, 1078); pe.ctx.bezierCurveTo(718.5, 1081.5, 714.5, 1084.5, 714.5, 1088.5);
    pe.ctx.bezierCurveTo(714.5, 1093, 718.5, 1095.5, 723, 1095.5);
    pe.ctx.bezierCurveTo(727.5, 1095.5, 731.5, 1093, 731.5, 1088.5);
    pe.ctx.bezierCurveTo(731.5, 1084.5, 727.5, 1081.5, 723, 1078);
    pe.ctx.fill();
    pe.ctx.fillStyle = 'rgba(128,142,182,0.75)';
    pe.ctx.beginPath(); pe.ctx.moveTo(723, 1080.5); pe.ctx.bezierCurveTo(720, 1083.5, 717.5, 1086, 717.5, 1089); pe.ctx.bezierCurveTo(717.5, 1091.5, 719.5, 1093, 723, 1093.4); pe.ctx.closePath(); pe.ctx.fill();
    pe.ctx.fillStyle = 'rgba(255,255,255,0.85)';
    pe.ctx.beginPath(); pe.ctx.ellipse(720.6, 1086.2, 1.1, 1.9, -0.35, 0, Math.PI * 2); pe.ctx.fill();
    pe.commit(fx, { blur: 0.1 }); // crisp: a blurred pendant read as a photo cut-out
  }
}

// ------------------------------------------------------------------ run ----
const centreX = (BB.get(CLS.nose)![0] + BB.get(CLS.nose)![2]) / 2;
const brows = parts([CLS.browA, CLS.browB], 80), eyes = parts([CLS.eyeA, CLS.eyeB], 80);
console.log('brows:', brows.length, 'eyes:', eyes.length);
for (const b of brows) paintBrow(b, b.bbox[0] < centreX ? 'left' : 'right');
const [eA, eB] = eyes.map((p) => analyseEye(p));
if (inspect) {
  // the measured eye curves over the photo at 4x
  const S = 4, x0 = Math.min(eA.xa, eB.xa) - 10, y0 = Math.min(eA.zy0, eB.zy0) + 8, x1 = Math.max(eA.xb, eB.xb) + 10, y1 = Math.max(eA.zy0, eB.zy0) + Math.max(eA.zh, eB.zh) - 8;
  const w = x1 - x0, h = y1 - y0;
  const c = createCanvas(w * S, h * S); const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.drawImage(await (await import('@napi-rs/canvas')).loadImage(ROOT + '/images/photo-base.png'), x0, y0, w, h, 0, 0, w * S, h * S);
  g.scale(S, S); g.translate(-x0, -y0);
  g.lineWidth = 0.6;
  for (const e of [eA, eB]) {
    const len = e.xb - e.xa + 1;
    const pts = (f: (i: number) => number): Array<[number, number]> => Array.from({ length: len }, (_, i) => [e.xa + i, f(i)]);
    g.strokeStyle = 'cyan'; g.lineWidth = 0.5; g.stroke(polylinePath(pts((i) => e.top[i])));
    g.strokeStyle = 'yellow'; g.stroke(polylinePath(pts((i) => e.bot[i])));
    g.strokeStyle = 'magenta'; g.stroke(polylinePath(pts((i) => e.top[i] - e.th[i])));
    g.strokeStyle = 'lime'; g.beginPath(); g.arc(e.iris.cx, e.iris.cy, e.iris.r, 0, Math.PI * 2); g.stroke();
    for (const gl of e.glints) { g.fillStyle = 'white'; g.beginPath(); g.arc(gl.x, gl.y, gl.r, 0, Math.PI * 2); g.fill(); }
  }
  const out = `demo/genesis-face/eye-inspect-${Date.now() % 100000}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
}

for (const e of [eA, eB]) paintEye(e, e.xb < centreX ? 'right' : 'left');
paintLips();
paintNose();
paintJewellery();

writeFileSync('demo/genesis-face/p-features.png', F.toBuffer('image/png'));
const proj = loadProject(ROOT);
const have = proj.manifest.layers.some((l) => l.id === 'p-features');
const ops: Op[] = [{ op: 'importImage', as: 'p-features', source: 'demo/genesis-face/p-features.png' }];
// clipTo: undefined CLEARS a stale clip: the layer had once been clipped to
// the skin, which silently cut the pendant and the chain away over the top
if (have) ops.push({ op: 'updateLayer', id: 'p-features', patch: { visible: true, imageFile: 'images/p-features.png', clipTo: undefined } });
else ops.push({ op: 'addLayer', above: 'p-skin-t5', layer: { id: 'p-features', kind: 'image', name: '五官·眉眼鼻唇', visible: true, opacity: 1, imageFile: 'images/p-features.png' } });
ops.push({ op: 'updateLayer', id: 'photo-ref', patch: { visible: false } });
ops.push({ op: 'updateLayer', id: 'line-art', patch: { visible: true } });
await applyOps(ROOT, ops);
const withInk = await renderProjectPng(loadProject(ROOT));
writeFileSync('demo/genesis-face/paint-e-full.png', withInk);
const load = async (b: Buffer): Promise<import('@napi-rs/canvas').Image> => (await import('@napi-rs/canvas')).loadImage(b);
const img = await load(withInk);
const view = createCanvas(Math.round(DOC_W * 0.72), Math.round(DOC_H * 0.72));
view.getContext('2d').drawImage(img, 0, 0, view.width, view.height);
const out = `demo/genesis-face/paint-e-view-${Date.now() % 100000}.png`;
writeFileSync(out, view.toBuffer('image/png'));
// the face at 2.6x, with and without the ink
const S = 2.6, fx0 = 560, fy0 = 440, fw = 320, fh = 310;
await applyOps(ROOT, [{ op: 'updateLayer', id: 'line-art', patch: { visible: false } }]);
const noInk = await load(await renderProjectPng(loadProject(ROOT)));
await applyOps(ROOT, [{ op: 'updateLayer', id: 'line-art', patch: { visible: true } }]);
const sheet = createCanvas(Math.round(fw * S) * 2 + 8, Math.round(fh * S));
const sg = sheet.getContext('2d');
sg.fillStyle = '#303030'; sg.fillRect(0, 0, sheet.width, sheet.height);
sg.drawImage(img, fx0, fy0, fw, fh, 0, 0, Math.round(fw * S), Math.round(fh * S));
sg.drawImage(noInk, fx0, fy0, fw, fh, Math.round(fw * S) + 8, 0, Math.round(fw * S), Math.round(fh * S));
const out2 = `demo/genesis-face/paint-e-face-${Date.now() % 100000}.png`;
writeFileSync(out2, sheet.toBuffer('image/png'));
console.log(out);
console.log(out2);
