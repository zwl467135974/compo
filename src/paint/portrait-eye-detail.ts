// ── the eye's detail: designed strokes on measured anchors (the detail stage, 2026-11-29) ──────
//
// `measurePortraitEye` says where everything is; this says how to paint it. The
// photo has no more to give at this scale — a lash is not in the file, a 4-pixel
// pupil and its iris are one darkness — so the detail is designed, on the
// measured anchors, and may be plainer than the photo:
//
//   over the lid   the crease; the lash band as the photo measured it; the lid's
//                  line, swelling toward the outer third and running a little
//                  past the outer corner; two rows of lashes — short and upright
//                  toward the inner corner, long and curled toward the outer one
//   the corners    the pink of the inner corner and its tear-duct light; the
//                  shade of the outer corner
//   the lower lid  its light rim, the shade under it that is its thickness, a
//                  few lower lashes toward the outer corner
//   the iris       the limbal ring, radial fibres light and dark, the collarette,
//                  the pupil, the measured reflections, a bounce light opposite
//   the sclera     the upper lid's shade on it
//
// Every length is a fraction of the iris's radius, so the design scales with the
// face; every opacity is scaled by `strength`. The strokes carry no pressure
// (every point is 1): what thins does so by narrower segments, which the
// engine's replay and the shared brush draw alike. Deterministic by seed.
// Dual-target: numbers in, strokes out.

import type { PlannedStroke } from './field-strokes.js';
import { mulberry32 } from './stroke-planner.js';
import type { EyeRGB, PortraitEyeMeasure } from './portrait-eye.js';

type Pt = [number, number];
type RGB = [number, number, number];

/** what the design was asked for, resolved (the op checks the caller's words) */
export interface PortraitEyeDetailParams {
  /** every opacity's scale, 0..1.5 */
  strength: number;
  crease: { opacity: number } | null;
  band: { opacity: number } | null;
  liner: { swell: number; wing: number; opacity: number } | null;
  lashes: { count: number; inner: number; outer: number; curl: number; opacity: number; under: number } | null;
  corner: { shadow: number; pink: number };
  lower: { rim: number; shadow: number; lashes: number } | null;
  sclera: { shadow: number } | null;
  iris: { fibres: number; ring: number; collarette: number; pupil: number; glints: number; bounce: number } | null;
  /** the pupil's radius as a fraction of the iris's, where an eye's own was not read */
  pupilRatio: number;
}

export const EYE_DETAIL_DEFAULTS: PortraitEyeDetailParams = {
  strength: 1,
  crease: { opacity: 0.42 },
  band: { opacity: 0.45 },
  liner: { swell: 1, wing: 1, opacity: 0.7 },
  lashes: { count: 16, inner: 0.3, outer: 0.58, curl: 1, opacity: 0.46, under: 0.6 },
  corner: { shadow: 0.7, pink: 1 },
  lower: { rim: 1, shadow: 1, lashes: 1 },
  sclera: { shadow: 1 },
  iris: { fibres: 1, ring: 1, collarette: 1, pupil: 1.2, glints: 1, bounce: 1 },
  pupilRatio: 0.25,
};

const mix = (a: EyeRGB, b: RGB, t: number): RGB => [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** One eye's detail. `inner` says which end of the opening is the inner corner —
 *  the measurement reads an eye on its own and cannot know. */
export function designPortraitEye(m: PortraitEyeMeasure, inner: 'left' | 'right', p: PortraitEyeDetailParams, seed: number): { strokes: PlannedStroke[]; notes: string[] } {
  const rnd = mulberry32(seed);
  const strokes: PlannedStroke[] = [];
  const notes: string[] = [];
  const c = m.colours;
  /** an opacity is at most 1 before the strength scales it: a fifth of the strength is a fifth of every stroke */
  const strength = (o: number): number => Math.max(0, Math.min(1, Math.min(1, o) * p.strength));
  const r = m.iris.r;
  const cIn = m.corners[inner === 'left' ? 0 : 1], cOut = m.corners[inner === 'left' ? 1 : 0];
  const dir = cOut.x > cIn.x ? 1 : -1;
  const span = Math.abs(cOut.x - cIn.x) || 1;
  const sAt = (x: number): number => (x - cIn.x) / (cOut.x - cIn.x);
  /** a column curve at a continuous x: linear between the columns' centres, and
   *  its end's slope beyond them (the margins were followed out to the corners) */
  const col = (arr: Float32Array, x: number): number => {
    const n = arr.length, f = x - 0.5 - m.xa;
    if (n === 0 || Number.isNaN(arr[0]!)) return NaN;
    if (f <= 0) return n > 1 ? arr[0]! + (arr[1]! - arr[0]!) * f : arr[0]!;
    if (f >= n - 1) return arr[n - 1]! + (arr[n - 1]! - arr[n - 2]!) * (f - (n - 1));
    const j = Math.floor(f), t = f - j;
    return arr[j]! * (1 - t) + arr[j + 1]! * t;
  };
  const lid = (x: number): number => col(m.lid, x), lower = (x: number): number => col(m.lower, x);
  const bandAt = (x: number): number => (x - 0.5 < m.xa + 0.5 || x - 0.5 > m.xa + m.band.length - 0.5 ? 0 : col(m.band, x));
  /** the lid's direction at x, toward the outer corner, and its normal, away from the eye */
  const tangent = (x: number): Pt => { const d = (lid(x + 1.2) - lid(x - 1.2)) / 2.4, L = Math.hypot(1, d); return [dir / L, (d * dir) / L]; };
  const normal = (t: Pt): Pt => [t[1] * dir, -t[0] * dir];

  const put = (pts: Pt[], width: number, color: RGB, opacity: number, hardness: number): void => {
    if (!(pts.length >= 2) || !(width > 0.05) || !(opacity > 0.004)) return;
    const flat = new Float32Array(pts.length * 2);
    pts.forEach((q, i) => { flat[2 * i] = q[0]; flat[2 * i + 1] = q[1]; });
    strokes.push({ pts: flat, press: new Float32Array(pts.length).fill(1), color, width, opacity, hardness });
  };
  /** a dot: the shortest stroke there is, round as the brush is */
  const dab = (x: number, y: number, size: number, color: RGB, opacity: number, hardness: number, along?: Pt): void => {
    const t: Pt = along ? [along[0] / Math.hypot(along[0], along[1]), along[1] / Math.hypot(along[0], along[1])] : [1, 0];
    put([[x - t[0] * 0.5, y - t[1] * 0.5], [x + t[0] * 0.5, y + t[1] * 0.5]], size, color, opacity, hardness);
  };
  /** a line along a curve, dot by dot, each as wide as the curve's own width there */
  const line = (s0: number, s1: number, at: (x: number, s: number) => Pt, width: (s: number) => number, color: RGB, opacity: number, hardness: number): void => {
    const a = Math.min(s0, s1), b = Math.max(s0, s1), step = Math.max(0.5, width((a + b) / 2) * 0.3) / span;
    for (let s = a; s <= b + 1e-9; s += step) { const q = at(cIn.x + (cOut.x - cIn.x) * s, s); dab(q[0], q[1], Math.max(0.6, width(s)), color, opacity, hardness); }
  };
  /** where the eye is open: below the lid's edge and above the lower lid */
  const open = (x: number, y: number): boolean => y > lid(x) + 0.06 * r && y < lower(x) - 0.03 * r;

  // ---- the crease: the fold's shade above the lid's platform, soft — a line here reads as drawn ----
  if (p.crease && m.crease.some((v) => !Number.isNaN(v))) {
    const color = mix(c.crease, [96, 60, 50], 0.5);
    let run: Pt[] = [];
    const flush = (): void => { put(run, 0.2 * r, color, strength(p.crease!.opacity * 0.55), 0.1); run = []; };
    for (let i = 0; i < m.crease.length; i++) {
      const x = m.xa + i + 0.5, s = sAt(x);
      if (s < 0.08 || s > 0.92 || Number.isNaN(m.crease[i])) { flush(); continue; }
      run.push([x, m.crease[i]!]);
    }
    flush();
  }

  // ---- the lash band: the lid's margin, as the photo measured it ------------------------------
  // Dark at its bottom, where the line is, and fading upward into the lid's skin. The photo
  // reads the band at a quarter of the way up from the line, and reads it too deep toward
  // the inner corner, where the lid's own shade joins it: so it is capped a little under its
  // median and thinned toward both corners. The lashes come out of its middle.
  const bandSorted = Float32Array.from(m.band).sort();
  const bandMed = bandSorted.length ? bandSorted[bandSorted.length >> 1]! : 0;
  const bandDepth = (x: number): number => {
    const s = sAt(x);
    // …and at the eye's own median: one eye's lid is the heavier in a photo (the card's right:
    // 7.8 px against 6.7), and the same strokes on both widen that
    return Math.min(bandAt(x), 0.85 * bandMed) * clamp01(0.4 + 0.6 * s / 0.25) * clamp01(0.35 + 0.65 * (1 - s) / 0.14);
  };
  if (p.band) {
    for (let x = cIn.x; dir * (x - cOut.x) <= 0; x += dir * 0.7) {
      const b = bandDepth(x);
      if (!(b > 0.8)) continue;
      dab(x, lid(x) - b * 0.28 + 0.2, b * 0.62 + 0.6, mix(c.lash, [34, 22, 18], 0.3), strength(0.62 * p.band.opacity), 0.4, tangent(x));
      dab(x, lid(x) - b * 0.72, b * 0.75 + 0.6, mix(c.lash, c.lidSkin, 0.22), strength(0.34 * p.band.opacity), 0.15, tangent(x));
    }
  }

  // ---- the outer corner's shade, the lid's shade on the sclera ---------------------------------
  if (p.corner.shadow > 0) {
    const color = mix(c.lash, c.lidSkin, 0.45);
    const t = tangent(cOut.x - dir * 1.5);
    const sx = cOut.x + dir * 0.08 * r, sy = cOut.y - 0.06 * r;
    dab(sx, sy, 0.46 * r, color, strength(0.3 * p.corner.shadow), 0.1);
    dab(cOut.x, cOut.y, 0.3 * r, color, strength(0.36 * p.corner.shadow), 0.15, t);
  }
  if (p.sclera) {
    const color = mix(c.sclera, [76, 60, 62], 0.5);
    for (let x = cIn.x; dir * (x - cOut.x) <= 0; x += dir * 0.7) {
      const s = sAt(x);
      if (s < 0.08 || s > 0.92) continue;
      const y = lid(x) + 0.14 * r;
      if (!open(x, y) || Math.hypot(x - m.iris.cx, y - m.iris.cy) < r * 1.12 || lower(x) - lid(x) < 0.5 * r) continue;
      dab(x, y, 0.22 * r, color, strength(0.34 * p.sclera.shadow), 0.15);
    }
  }

  // ---- the iris ------------------------------------------------------------------------------
  const { cx, cy } = m.iris;
  const pupilR = Math.max(1, (m.pupil.measured ? m.pupil.r / r : p.pupilRatio) * r * (p.iris?.pupil ?? 1));
  /** a dot of the iris, only where the eye is open all round it */
  const irisDab = (x: number, y: number, size: number, color: RGB, opacity: number, hardness: number): void => {
    if (open(x, y - size / 2 - 0.5) && open(x, y + size / 2 + 0.5) && open(x - size / 2 - 0.5, y) && open(x + size / 2 + 0.5, y)) dab(x, y, size, color, opacity, hardness);
  };
  if (p.iris) {
    const I = p.iris;
    /** the circle's visible arcs at a radius: each a stroke of its own */
    const arcs = (rho: number, width: number, color: RGB, opacity: number, hardness: number): void => {
      let run: Pt[] = [];
      const flush = (): void => { put(run, width, color, opacity, hardness); run = []; };
      for (let a = 0; a <= Math.PI * 2 + 1e-9; a += (Math.PI * 2) / 72) {
        const x = cx + rho * Math.cos(a), y = cy + rho * Math.sin(a);
        if (open(x, y)) run.push([x, y]); else flush();
      }
      flush();
    };
    // the limbal ring: a soft dark edge, not a drawn line
    arcs(r * 0.9, 0.16 * r, mix(c.irisRim, [22, 13, 11], 0.4), strength(0.55 * I.ring), 0.2);
    // radial fibres, light and dark, none quite like the next — length, width, turn and
    // weight all vary, so none is read as a spoke
    const dark = mix(c.irisMid, [34, 20, 16], 0.45), light = mix(c.irisMid, [168, 128, 106], 0.5);
    const n = Math.max(8, Math.round(40 * I.fibres));
    const a0 = rnd() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2 + (rnd() - 0.5) * (Math.PI * 2 / n) * 1.2;
      const twist = (rnd() < 0.5 ? -1 : 1) * (0.02 + 0.1 * rnd());
      const rho0 = pupilR + (0.05 + 0.2 * rnd()) * r, rho1 = Math.min(0.82 * r, rho0 + (0.2 + 0.35 * rnd()) * r);
      const pts: Pt[] = [];
      for (let k = 0; k <= 4; k++) { const t = k / 4, rho = rho0 + (rho1 - rho0) * t, ang = a + twist * t; pts.push([cx + rho * Math.cos(ang), cy + rho * Math.sin(ang)]); }
      // only what the open eye shows, from the centre outward
      const shown: Pt[] = [];
      for (const q of pts) { if (open(q[0], q[1])) shown.push(q); else if (shown.length) break; }
      if (shown.length < 2) continue;
      put(shown, (0.04 + 0.035 * rnd()) * r, rnd() < 0.5 ? dark : light, strength((0.12 + 0.26 * rnd()) * I.fibres), 0.5);
    }
    // the collarette: a faint lighter ring round the pupil's zone
    arcs(0.47 * r, 0.09 * r, light, strength(0.14 * I.collarette), 0.3);
  }
  // the pupil, the reflections, a bounce light opposite them
  if (p.iris) {
    const I = p.iris;
    irisDab(cx, cy, Math.max(2, 2 * pupilR), mix(c.pupil, [14, 8, 7], 0.6), strength(1), 0.6);
    let gx = 0, gy = 0;
    for (const g of m.glints) {
      const x0 = g.x0 + 0.6, x1 = g.x1 + 0.4, yc = (g.y0 + g.y1 + 1) / 2, hgt = g.y1 - g.y0 + 1;
      // the reflection as the photo shows it: a soft-edged window of light
      if (open((x0 + x1) / 2, yc - hgt / 2) && open((x0 + x1) / 2, yc + hgt / 2)) put([[x0, yc], [x1, yc]], hgt * 0.92, mix(g.color, [255, 255, 255], 0.62), strength(0.9 * I.glints), 0.4);
      gx += (x0 + x1) / 2 - cx; gy += yc - cy;
    }
    if (I.bounce > 0) {
      // opposite the reflections' middle; low on the iris when they straddle its centre
      const away = Math.hypot(gx, gy) > 0.15 * r ? Math.atan2(-gy, -gx) : Math.atan2(0.75, -0.66);
      irisDab(cx + 0.62 * r * Math.cos(away), cy + 0.62 * r * Math.sin(away), 0.1 * r, mix(c.sclera, [255, 255, 255], 0.3), strength(0.34 * I.bounce), 0.4);
    }
  }

  // ---- the lower lid -------------------------------------------------------------------------
  if (p.lower) {
    const L = p.lower;
    if (L.shadow > 0) line(0.06, 0.97, (x) => [x, lower(x) + 0.17 * r], () => 0.22 * r, mix(c.shadow, [96, 62, 55], 0.45), strength(0.3 * L.shadow), 0.12);
    // the rim is the lid's wet edge; in front of the iris it is what says the lid covers the
    // iris — and too bright there it reads as a ring drawn round the iris
    if (L.rim > 0) line(0.05, 0.95, (x) => [x, lower(x) - 0.05 * r], (s) => 0.11 * r * Math.sqrt(Math.sin(Math.PI * s)) + 0.3, mix(c.rim, [255, 236, 230], 0.2), strength(0.3 * L.rim), 0.15);
    if (L.lashes > 0) {
      const color = mix(c.lash, c.lidSkin, 0.25);
      for (let i = 0; i < 7; i++) {
        const s = 0.36 + 0.6 * (i / 6) + (rnd() - 0.5) * 0.05, x = cIn.x + (cOut.x - cIn.x) * s;
        const t = tangent(x), d: Pt = [t[0] * 0.45, 0.9], len = r * (0.12 + 0.1 * s) * (0.8 + 0.4 * rnd());
        const L2 = Math.hypot(d[0], d[1]), ux = d[0] / L2, uy = d[1] / L2, y0 = lower(x) + 0.05 * r;
        put([[x, y0], [x + ux * len * 0.55, y0 + uy * len * 0.55], [x + ux * len, y0 + uy * len]], 0.055 * r, color, strength(0.5 * L.lashes), 0.5);
      }
    }
  }

  // ---- the inner corner: the pink, the tear-duct light ----------------------------------------
  if (p.corner.pink > 0) {
    const pink = m.ends[inner === 'left' ? 0 : 1];
    const x = cIn.x + dir * 0.22 * r, y = (lid(x) + lower(x)) / 2;
    dab(x, y, 0.22 * r, mix(pink, [226, 150, 150], 0.4), strength(0.75 * p.corner.pink), 0.25);
    const x2 = cIn.x + dir * 0.1 * r;
    dab(x2, lid(x2) + 0.45 * (lower(x2) - lid(x2)), 0.09 * r, [242, 234, 230], strength(0.5 * p.corner.pink), 0.4);
  }

  // ---- the lid's line, and its wing past the outer corner --------------------------------------
  if (p.liner) {
    // the photo's own lash colour, a little darker: the line is crisper than the photo's, not blacker —
    // darker, and cold readers score it as heavy eyeliner (2026-11-29)
    const color = mix(c.lash, [22, 14, 12], 0.35), W = p.liner;
    const swell = (s: number): number => 0.06 + 0.07 * W.swell * Math.exp(-(((s - 0.72) / 0.3) ** 2));
    line(0, 1, (x) => [x, lid(x)], (s) => r * (swell(s) * clamp01(s / 0.04 + 0.35) * clamp01((1 - s) / 0.05 + 0.3)), color, strength(W.opacity), 0.75);
    if (W.wing > 0) {
      const t = tangent(cOut.x - dir * 2), x1 = m.xa + m.lid.length - 0.5, slope = (lid(x1) - lid(x1 - 1)) * dir;
      const len = 0.18 * r * W.wing, w0 = r * swell(1) * 0.3;
      for (let k = 0; k <= 4; k++) {
        const f = k / 4, x = cOut.x + dir * len * f, y = cOut.y + slope * len * f - 0.02 * r * f;
        dab(x, y, Math.max(0.6, w0 * (1 - f) + 0.6 * f), color, strength(W.opacity * (1 - 0.3 * f)), 0.75, t);
      }
    }
  }

  // ---- the lashes: two rows, short and upright toward the inner corner, long and curled toward the outer one
  if (p.lashes) {
    // a dark brown, not black: black spikes at a corner read as a smudge (four cold judges, 2026-11-29)
    const P = p.lashes, color = mix(c.lash, [34, 22, 18], 0.45);
    // from a little in from the inner corner to short of the outer one — the margin the photo read
    // ends there, and past it the lid's line is only followed, down into the corner
    const sA = Math.max(0.05, (m.xa + 1.5 - cIn.x) / (cOut.x - cIn.x)), sB = Math.min(0.95, (m.xb - 0.5 - cIn.x) / (cOut.x - cIn.x));
    const row = (count: number, phase: number, length: number, width: number, opacity: number): void => {
      for (let i = 0; i < count; i++) {
        const s = Math.max(sA, Math.min(sB, sA + (sB - sA) * ((i + phase) / count) + (rnd() - 0.5) * ((sB - sA) / count) * 1.3));
        const x = cIn.x + (cOut.x - cIn.x) * s, t = tangent(x), nm = normal(t);
        // no lash quite like the next: its length, its lean, its curl and its weight all wander
        const len = r * (P.inner + (P.outer - P.inner) * s ** 1.4) * length * (0.75 + 0.5 * rnd());
        // the lash leaves the top of the lid's margin nearly upright and turns toward the outer corner as
        // it goes — and never lies back along the lid (an angle of at most 83° from the upright)
        // …and no further than 62° from the upright: past that, where the lid turns down into the outer
        // corner, the lashes lie along the lid and clump into a fan of spikes
        const theta = (6 + 38 * s ** 1.6 + (rnd() - 0.5) * 20) * (Math.PI / 180), curl = (16 * P.curl) * (Math.PI / 180) * (0.6 + 0.8 * rnd());
        const w = width * (0.8 + 0.4 * rnd()), o = opacity * (0.7 + 0.6 * rnd());
        const pts: Pt[] = [];
        // out of the middle of the band, not its top: from the top, the dark above the lid's edge
        // (band and lashes) stood half again as tall as the photo's, and read as a clump (cold judges)
        let px = x, py = lid(x) - bandDepth(x) * 0.5 + 0.3 + (rnd() - 0.5);
        for (let j = 0; j <= 6; j++) {
          pts.push([px, py]);
          const a = Math.min(theta + curl * (j / 6) ** 2, 1.08), f = len / 6;
          let dx = Math.cos(a) * nm[0] + Math.sin(a) * t[0], dy = Math.cos(a) * nm[1] + Math.sin(a) * t[1];
          // where the lid turns down into a corner its own direction points down: a lash still rises —
          // at least a third of its length, whatever corner it grows by
          const m = Math.hypot(dx, dy);
          if (dy > -0.47 * m) { dy = -0.47 * m; dx = Math.sign(dx || 1) * Math.sqrt(m * m - dy * dy); }
          px += dx * f; py += dy * f;
        }
        put(pts.slice(0, 4), w, color, strength(o), 0.6);
        put(pts.slice(3, 6), w * 0.6, color, strength(o), 0.6);
        put(pts.slice(5, 7), w * 0.3, color, strength(o * 0.8), 0.6);
      }
    };
    const count = Math.max(4, Math.round(P.count));
    row(count, 0.5, 1, 0.065 * r, P.opacity);
    if (P.under > 0) row(Math.max(3, Math.round(count * 0.8)), 0, 0.5, 0.04 * r, P.opacity * 0.5 * P.under);
    notes.push(`${count} lashes and ${P.under > 0 ? Math.max(3, Math.round(count * 0.8)) : 0} under them, from ${(r * P.inner).toFixed(1)} to ${(r * P.outer).toFixed(1)} px`);
  }

  notes.unshift(`${strokes.length} strokes: the iris r ${r.toFixed(1)} at (${cx.toFixed(1)},${cy.toFixed(1)}), the pupil r ${pupilR.toFixed(1)}${m.pupil.measured ? '' : ` (${p.pupilRatio.toFixed(3)} of the iris, not read on this eye)`}, ${m.glints.length} reflections; the opening from (${cIn.x.toFixed(1)},${cIn.y.toFixed(1)}) to (${cOut.x.toFixed(1)},${cOut.y.toFixed(1)}); the ${inner} end is the inner corner`);
  return { strokes, notes };
}
