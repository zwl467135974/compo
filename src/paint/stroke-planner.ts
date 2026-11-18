/**
 * stroke-planner — the STROKE PLANNING module (P4.3, paint-direction):
 * turns the reference field + measured geometry into planned v2 brush
 * strokes — the bridge from "airbrushed fitted render" to "brush-painted
 * portrait". The paint engine executes everything (P0–P4 built it); this
 * module DECIDES what each stroke paints, where, in which colour.
 *
 * Deterministic: the same seed produces the same plan (mulberry32), so
 * plans are data (strokes-as-data) and replays are bit-identical.
 *
 * Coarse→fine, the painters' order: hair masses → hair strands →
 * flyaways → brows → lash clusters → iris strokes → lip masses →
 * shading accents. Every stroke's colour is sampled from the reference
 * field along its own path (the reference is read as data, never copied).
 */


export interface PlannerField {
  cell: number;
  cols: number;
  rows: number;
  rgb: number[];
  cov: number[];
  /** hair flow angle per cell (radians) — strands follow it */
  flow?: number[];
  /** high-frequency residual per cell (0..1) — strands concentrate here */
  residual?: number[];
}
export interface PlannerRegion {
  W: number;
  H: number;
  fcx: number;
  yHairline: number;
  faceH: number;
  yChin: number;
  /** the ear window — strands pass BEHIND it (outside earOut) */
  earTop?: number;
  earBot?: number;
  earOut?: number;
  /** the PER-SIDE ear windows (v19, pixel rows): an exposed ear is a
   *  keep-out — strands/locks/glints never paint over it */
  earWinL?: { top: number; bot: number } | null;
  earWinR?: { top: number; bot: number } | null;
  /** the PER-SIDE brow boxes (v21, pixel coords): the hairs plan inside
   *  the measured mask span instead of the analytic ±0.30·maxHalf band */
  browBoxL?: { x0: number; x1: number; top: number; bot: number } | null;
  browBoxR?: { x0: number; x1: number; top: number; bot: number } | null;
  /** face-skin half width at y (the strands stay outside it) */
  faceHalf: (y: number, side: 1 | -1) => number;
  /** head/hair silhouette half width at y */
  hairHalf: (y: number, side: 1 | -1) => number;
  /** the hairline ARCH: skin starts (per column x) at this y — a point
   *  below it and inside the face lies ON the forehead (strands die) */
  hairlineYAt?: (x: number) => number;
  /** the parting x at the crown (hair flows away from it) */
  partX: number;
  eyeDX: number;
  eyeYL: number;
  eyeYR: number;
  eyeHW: number;
  EH: number;
  yBrow: number;
  yMouth: number;
  mouthHW: number;
  yNose: number;
  noseHW: number;
  yEyes: number;
}
export interface PlannerPalette {
  hair: { lit: [number, number, number]; base: [number, number, number]; dark: [number, number, number] };
  skin: { lit: [number, number, number]; mid: [number, number, number]; shadow: [number, number, number] };
  brow: [number, number, number];
  lip: { up: [number, number, number]; lo: [number, number, number] };
}
export interface PlannerStroke {
  brush: Record<string, unknown>;
  points: Array<{ x: number; y: number; pressure: number }>;
  seed: number;
}

/** mulberry32 — deterministic, portable, seeded per stroke */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix = (a: number[], b: number[], t: number): [number, number, number] =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export class StrokePlanner {
  private rng: () => number;
  constructor(
    private region: PlannerRegion,
    private field: PlannerField,
    private palette: PlannerPalette,
    seed: number,
  ) {
    this.rng = mulberry32(seed);
  }
  private rnd(): number { return this.rng(); }

  /** bilinear field sample (rgb 0..255, cov 0..1) */
  fieldAt(x: number, y: number): { cov: number; rgb: [number, number, number] } {
    const f = this.field;
    const fx = Math.min(f.cols - 1.001, Math.max(0, x / f.cell - 0.5));
    const fy = Math.min(f.rows - 1.001, Math.max(0, y / f.cell - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const i00 = y0 * f.cols + x0;
    const at = (i: number, k: number): number => f.rgb[i * 3 + k];
    const cov = (f.cov[i00] * (1 - tx) + (f.cov[i00 + 1] ?? 0) * tx) * (1 - ty)
      + ((f.cov[i00 + f.cols] ?? 0) * (1 - tx) + (f.cov[i00 + f.cols + 1] ?? 0) * tx) * ty;
    const rgb: [number, number, number] = [0, 1, 2].map((k) =>
      (at(i00, k) * (1 - tx) + at(i00 + 1, k) * tx) * (1 - ty)
      + (at(i00 + f.cols, k) * (1 - tx) + at(i00 + f.cols + 1, k) * tx) * ty) as [number, number, number];
    return { cov, rgb };
  }

  private stroke(points: Array<{ x: number; y: number; pressure: number }>, o: {
    size: number; hardness: number; color: [number, number, number]; opacity?: number; flow?: number;
  }): PlannerStroke {
    return {
      brush: {
        size: Math.round(o.size * 10) / 10,
        hardness: o.hardness,
        // engine-native straight RGBA in 0..1 floats (the planner's colours
        // are authored 0..255 and normalized here)
        color: [+(o.color[0] / 255).toFixed(4), +(o.color[1] / 255).toFixed(4), +(o.color[2] / 255).toFixed(4), 1],
        opacity: o.opacity ?? 1,
        flow: o.flow ?? 1,
        spacing: 0.04,
        pressure_size: true,
      },
      points,
      seed: Math.floor(this.rnd() * 2147483647),
    };
  }

  /** a flow curve down the hair: starts near the parting, drifts outward.
   *  All lengths are faceH fractions — the plan is resolution-free. */
  private hairPath(side: 1 | -1, yTop: number, yBot: number, spread: number, drift: number): Array<{ x: number; y: number }> {
    const pts: Array<{ x: number; y: number }> = [];
    const N = 14;
    const F = this.region.faceH;
    const x0 = this.region.partX + side * spread;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const y = yTop + t * (yBot - yTop);
      // drift: outward as it falls, with a gentle S (hair never falls straight)
      const x = x0 + side * (drift * t * t + 0.018 * F * Math.sin(t * Math.PI + this.rnd() * 0.2));
      pts.push({ x, y });
    }
    return pts;
  }

  planHairMasses(count: number): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { fcx, yHairline, faceH, yChin, faceHalf, hairHalf } = this.region;
    const F = faceH;
    for (let i = 0; i < count; i++) {
      const side: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const spread = F * (0.05 + this.rnd() * 0.08);
      const yTop = yHairline - F * 0.18 + this.rnd() * F * 0.12;
      const yBot = yHairline + F * (0.55 + this.rnd() * 0.4);
      const path = this.hairPath(side, yTop, yBot, spread, F * (0.05 + this.rnd() * 0.11) * side);
      // colour: field sample at the path's middle, pulled toward a palette tone
      const mid = path[Math.floor(path.length / 2)];
      const { rgb, cov } = this.fieldAt(mid.x, mid.y);
      if (cov < 0.3) continue;
      const tone = this.palette.hair;
      const pickT = this.rnd() < 0.3 ? tone.lit : this.rnd() < 0.5 ? tone.dark : tone.base;
      const color = mix(rgb, pickT, 0.55);
      const pts = path.map((q) => ({ x: q.x, y: q.y, pressure: 0.5 + 0.4 * this.rnd() }));
      out.push(this.stroke(pts, { size: F * (0.11 + this.rnd() * 0.10), hardness: 0.18, color, opacity: 0.22, flow: 0.6 }));
      void fcx; void faceHalf; void hairHalf; void yChin;
    }
    return out;
  }

  /** the flow angle at (x, y) — from the field when present, the analytic
   *  fallback otherwise (away from the parting, bending down) */
  private flowAt(x: number, y: number): number {
    const f = this.field;
    if (f.flow) {
      const cx = Math.min(f.cols - 1, Math.max(0, Math.floor(x / f.cell)));
      const cy = Math.min(f.rows - 1, Math.max(0, Math.floor(y / f.cell)));
      return f.flow[cy * f.cols + cx] ?? Math.PI / 2;
    }
    return Math.PI / 2;
  }
  private residualAt(x: number, y: number): number {
    const f = this.field;
    if (!f.residual) return 0.5;
    const cx = Math.min(f.cols - 1, Math.max(0, Math.floor(x / f.cell)));
    const cy = Math.min(f.rows - 1, Math.max(0, Math.floor(y / f.cell)));
    return f.residual[cy * f.cols + cx] ?? 0.5;
  }

  planHairStrands(count: number): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { yHairline, faceH, hairHalf, faceHalf, fcx, yChin, earWinL, earWinR, hairlineYAt } = this.region;
    const F = faceH;
    for (let i = 0; i < count; i++) {
      // strands start IN THE CURTAIN ANNULUS (outside the face, inside the
      // hair): the centre-part strands would descend onto the exposed
      // forehead (this subject has no bangs — the photo shows skin there)
      let x = fcx + (this.rnd() * 2 - 1) * (hairHalf(yHairline + F * 0.1, 1) * 0.9);
      let y = yHairline - F * (0.1 + this.rnd() * 0.2);
      {
        const fh0 = faceHalf(y, 1) + 0.045 * F;
        if (Math.abs(x - fcx) < fh0) x = fcx + (Math.sign(x - fcx) || 1) * fh0;
      }
      const steps = 10 + Math.floor(this.rnd() * 8);
      const stepLen = (F * 0.9) / steps;
      const pts: Array<{ x: number; y: number; pressure: number }> = [];
      for (let t = 0; t <= steps; t++) {
        const hwL = hairHalf(y, -1) - 0.026 * F;
        const hwR = hairHalf(y, 1) - 0.026 * F;
        // the strand floor sits clear of the face edge: ON it read as dark
        // scratches over skin (the base curtain already paints the seam)
        const fhL = faceHalf(y, -1) + 0.045 * F;
        const fhR = faceHalf(y, 1) + 0.045 * F;
        // keep inside the hair, outside the face (below the hairline)
        if (x > fcx + hwR) x = fcx + hwR;
        if (x < fcx - hwL) x = fcx - hwL;
        // the hairline ARCH: below it and inside the face is FOREHEAD —
        // a strand that walks onto the skin stops, EXCEPT over the temple
        // sweep band (hair over hair — the photo's sweep lies on the face
        // edge at the temple rows)
        const tStrand = (y - yHairline) / F;
        // per-side fitted halves (v17): gate on the point's OWN side — the
        // fixed right half let left-side strands slip the face guard
        const side = x >= fcx ? 1 : -1;
        const inFace = Math.abs(x - fcx) < faceHalf(y, side);
        const sweepBand = inFace
          && Math.abs(x - fcx) > faceHalf(y, side) - 0.085 * F
          && tStrand > 0.30 && tStrand < 0.52;
        if (hairlineYAt && y > hairlineYAt(x) + 0.004 * F && inFace && !sweepBand) break;
        // the EAR WINDOWS (v19, per side): the photo's ears are EXPOSED —
        // a strand point inside the side's window paints hair OVER the ear
        // (the base render cuts the curtain there on purpose). Stop the
        // strand at the band: it may fall above or below the ear, not on it
        const win = side < 0 ? earWinL : earWinR;
        // the EAR SLAB keep-out (v21c): only the ear's own region — between
        // the smooth cheek line and the silhouette edge. A band-wide
        // keep-out left a strand-free rectangle in the curtain (the base
        // without its strands = a hard-edged dark patch the eye catches).
        // The hair above/behind the ear keeps its strands.
        if (win && y > win.top && y < win.bot) {
          const fTop = faceHalf(win.top - 2, side);
          const fBot = faceHalf(win.bot + 5, side);
          const cheekY = fTop + (fBot - fTop) * ((y - win.top) / (win.bot - win.top));
          const xIn = (x - fcx) * side - cheekY;
          if (xIn > 0.002 * F && xIn < 0.11 * F) break;
        }
        pts.push({ x, y, pressure: Math.min(1, 0.5 + 0.45 * (1 - t / steps) + 0.2 * this.rnd()) });
        // per-step wander: hair never falls in a perfectly straight line
        const a = this.flowAt(x, y) + (this.rnd() - 0.5) * 0.4;
        x += Math.cos(a) * stepLen * (0.8 + this.rnd() * 0.4);
        y += Math.sin(a) * stepLen * (0.8 + this.rnd() * 0.4);
        if (y > yChin - 0.016 * F) break;
      }
      if (pts.length < 5) continue;
      // colour sample OUTSIDE the ear windows AND outside the face-edge
      // bleed band (the inner-band field cells average hair+skin: a strand
      // tinted there reads as a bright dash on the dark curtain — the same
      // lesson the glints' 0.05F margin learned)
      const inWin = (q: { x: number; y: number }): boolean => {
        const w = q.x >= fcx ? earWinR : earWinL;
        return !!(w && q.y > w.top && q.y < w.bot);
      };
      const inBleed = (q: { x: number; y: number }): boolean =>
        Math.abs(q.x - fcx) < faceHalf(q.y, q.x >= fcx ? 1 : -1) + 0.05 * F;
      const mid = [...pts].reverse().find((q) => !inWin(q) && !inBleed(q));
      if (!mid) continue; // the whole strand lives in the bleed band — no honest colour
      const { rgb, cov } = this.fieldAt(mid.x, mid.y);
      if (cov < 0.3) continue;
      const tone = this.palette.hair;
      const r = this.rnd();
      const pickT = r < 0.28 ? tone.lit : r < 0.62 ? tone.dark : tone.base;
      // in LIT field cells the photo's own tone wins (the crown highlight
      // must survive: pickT pulled every strand toward base/dark and
      // darkened the lit crown back down); in shadow the strand tone
      // variation carries the texture
      const ml = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
      const k = ml > 85 ? 0.25 + 0.25 * this.rnd() : 0.6 + 0.3 * this.rnd();
      const color = mix(rgb, pickT, k);
      out.push(this.stroke(pts, { size: F * (0.008 + this.rnd() * 0.0105), hardness: 0.9, color, opacity: 0.30 + this.rnd() * 0.28, flow: 0.85 }));
    }
    return out;
  }

  /** HAIR LOCKS (发缕组): strands organized into clumps — each lock follows
   *  one flow-walking root path, carries ONE tone (the photo's hair bands
   *  by lock), and fans 2-4 strands around it (core thickest); 30% of
   *  locks fork mid-way into two diverging sub-locks. Every offset point
   *  re-clamps to the hair silhouette — offsets must not wire across the
   *  face. Same seed = same plan, like every planner pass. */
  planHairLocks(locks: number): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { yHairline, faceH, hairHalf, faceHalf, fcx, yChin, earWinL, earWinR, hairlineYAt } = this.region;
    const F = faceH;
    const clampPt = (px: number, py: number): { x: number; y: number; dead: boolean } => {
      let qx = px, qy = py;
      const hwL = hairHalf(qy, -1) - 0.026 * F;
      const hwR = hairHalf(qy, 1) - 0.026 * F;
      const fhL = faceHalf(qy, -1) + 0.045 * F;
      const fhR = faceHalf(qy, 1) + 0.045 * F;
      if (qx > fcx + hwR) qx = fcx + hwR;
      if (qx < fcx - hwL) qx = fcx - hwL;
      // face interior below the arch = forehead/skin: dead, except over the
      // temple sweep band (hair over hair)
      const tS = (qy - yHairline) / F;
      const qSide = qx >= fcx ? 1 : -1; // per-side fitted halves (v17)
      const inFace = Math.abs(qx - fcx) < faceHalf(qy, qSide);
      const sweepBand = inFace
        && Math.abs(qx - fcx) > faceHalf(qy, qSide) - 0.085 * F
        && tS > 0.30 && tS < 0.52;
      const onSkin = !!(hairlineYAt && qy > hairlineYAt(qx) + 0.004 * F && inFace && !sweepBand);
      // the EAR WINDOWS (v19, per side): a lock point inside the side's
      // window paints hair over the exposed ear — dead
      const qWin = qSide < 0 ? earWinL : earWinR;
      const onSeam = !!(qWin && qy > qWin.top && qy < qWin.bot && (() => {
        const fTop = faceHalf(qWin.top - 2, qSide);
        const fBot = faceHalf(qWin.bot + 5, qSide);
        const cheekY = fTop + (fBot - fTop) * ((qy - qWin.top) / (qWin.bot - qWin.top));
        const xIn = (qx - fcx) * qSide - cheekY;
        return xIn > 0.002 * F && xIn < 0.11 * F;
      })());
      const dead = onSkin || onSeam;
      if (dead) return { x: qx, y: qy, dead };
      if (qy > yHairline + 0.016 * F && !sweepBand) {
        if (qx >= fcx && qx < fcx + fhR) qx = fcx + fhR;
        if (qx < fcx && qx > fcx - fhL) qx = fcx - fhL;
      }
      return { x: qx, y: qy, dead };
    };
    for (let i = 0; i < locks; i++) {
      let x = fcx + (this.rnd() * 2 - 1) * (hairHalf(yHairline + F * 0.1, 1) * 0.85);
      let y = yHairline - F * (0.08 + this.rnd() * 0.22);
      {
        const fh0 = faceHalf(y, 1) + 0.045 * F;
        if (Math.abs(x - fcx) < fh0) x = fcx + (Math.sign(x - fcx) || 1) * fh0;
      }
      const steps = 12 + Math.floor(this.rnd() * 8);
      const stepLen = (F * 0.95) / steps;
      const root: Array<{ x: number; y: number }> = [];
      for (let t = 0; t <= steps; t++) {
        const c = clampPt(x, y);
        if (c.dead) break;
        root.push({ x: c.x, y: c.y });
        const a = this.flowAt(c.x, c.y) + (this.rnd() - 0.5) * 0.3;
        x = c.x + Math.cos(a) * stepLen * (0.85 + this.rnd() * 0.3);
        y = c.y + Math.sin(a) * stepLen * (0.85 + this.rnd() * 0.3);
        if (y > yChin - 0.016 * F) break;
      }
      if (root.length < 8) continue;
      // one tone per lock, sampled OUTSIDE the ear windows and the face-edge
      // bleed band (same lesson as the strands': inner-band cells average
      // hair+skin and tint the lock pale)
      const inWin = (q: { x: number; y: number }): boolean => {
        const w = q.x >= fcx ? earWinR : earWinL;
        return !!(w && q.y > w.top && q.y < w.bot);
      };
      const inBleed = (q: { x: number; y: number }): boolean =>
        Math.abs(q.x - fcx) < faceHalf(q.y, q.x >= fcx ? 1 : -1) + 0.05 * F;
      const samplePt = [...root].reverse().find((q) => !inWin(q) && !inBleed(q));
      if (!samplePt) continue;
      const { rgb, cov } = this.fieldAt(samplePt.x, samplePt.y);
      if (cov < 0.3) continue;
      const tone = this.palette.hair;
      const r = this.rnd();
      const pickT = r < 0.28 ? tone.lit : r < 0.62 ? tone.dark : tone.base;
      const lockTone = mix(rgb, pickT, 0.6 + 0.25 * this.rnd());
      const per = 3 + Math.floor(this.rnd() * 3); // 3-5 strands per lock
      const fork = this.rnd() < 0.3;
      const forkAt = 0.45 + this.rnd() * 0.2;
      for (let sIdx = 0; sIdx < per; sIdx++) {
        const core = (per - 1) / 2;
        const taper = 1 - Math.abs(sIdx - core) / (core || 1); // 1 at the core
        const offF = (sIdx - core) * (0.007 + this.rnd() * 0.006) * F;
        const forkDir = sIdx % 2 === 0 ? 1 : -1;
        const pts: Array<{ x: number; y: number; pressure: number }> = [];
        for (let t = 0; t < root.length; t++) {
          const p = root[t];
          const jx = offF * (0.6 + 0.4 * Math.sin(t * 0.9 + sIdx * 2.1));
          const forkShift = fork && t > root.length * forkAt
            ? forkDir * 0.020 * F * ((t - root.length * forkAt) / (root.length * (1 - forkAt)))
            : 0;
          const c = clampPt(p.x + jx + forkShift, p.y);
          if (c.dead) break;
          pts.push({ x: c.x, y: c.y, pressure: (0.45 + 0.5 * taper) * (1 - 0.65 * t / root.length) });
        }
        if (pts.length < 5) continue;
        out.push(this.stroke(pts, {
          size: F * (0.007 + 0.005 * taper + this.rnd() * 0.002), hardness: 0.9,
          color: lockTone, opacity: 0.26 + 0.22 * taper + this.rnd() * 0.08, flow: 0.85,
        }));
      }
    }
    return out;
  }

  planFlyaways(count: number): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { yHairline, faceH, hairHalf, fcx, earTop, earBot } = this.region;
    const F = faceH;
    for (let i = 0; i < count; i++) {
      const side: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const y = yHairline + F * (0.05 + this.rnd() * 0.55);
      // the ear-window rows: the edge there is the EAR, not the curtain —
      // a flyaway crossing it hung over the background as a stray wire
      if (earTop !== undefined && earBot !== undefined && y > earTop && y < earBot) continue;
      const hw = hairHalf(y, side);
      // a short arc crossing the silhouette edge. DARK and THIN: the
      // photo's wisps are sparse dark strands against the light background
      // — the old lit-colour fat arcs read as gray wires on the paper
      // (the ablation render isolated them)
      const pts: Array<{ x: number; y: number; pressure: number }> = [];
      const len = F * (0.04 + this.rnd() * 0.07);
      for (let t = 0; t <= 5; t++) {
        const q = t / 5;
        pts.push({ x: fcx + side * (hw - 0.014 * F + q * 0.032 * F), y: y - len / 2 + q * len, pressure: 0.5 + 0.4 * Math.sin(q * Math.PI) });
      }
      const tone = this.rnd() < 0.5 ? this.palette.hair.dark : this.palette.hair.base;
      out.push(this.stroke(pts, { size: F * (0.004 + this.rnd() * 0.003), hardness: 1, color: tone, opacity: 0.35 + this.rnd() * 0.25, flow: 0.9 }));
    }
    return out;
  }

  /** GLINTS (墙A — the anisotropic hair shine as data): the photo's falls
   *  carry lit streaks running ALONG the hair (Kajiya-Kay: the specular
   *  band shifts with the tangent); stroke-based rendering places
   *  elongated lit strokes guided by the field. Lit hair cells (luma band,
   *  off the face, on the curtain) become short lit streaks walking the
   *  flow direction — sampled from the field, not invented. */
  planGlints(count: number): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { yHairline, faceH, fcx, faceHalf, hairHalf, earWinL, earWinR } = this.region;
    const F = faceH;
    const cell = this.field.cell;
    type Cand = { x: number; y: number; rgb: [number, number, number] };
    const cands: Cand[] = [];
    for (let cy = 0; cy < this.field.rows; cy++) {
      for (let cx = 0; cx < this.field.cols; cx++) {
        const i = cy * this.field.cols + cx;
        if (this.field.cov[i] < 0.55) continue;
        const x = cx * cell + cell / 2, y = cy * cell + cell / 2;
        const rgb = [this.field.rgb[i * 3], this.field.rgb[i * 3 + 1], this.field.rgb[i * 3 + 2]] as [number, number, number];
        const l = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
        // the lit band: brighter than the falls' base, darker than skin
        if (l < 92 || l > 150) continue;
        const t = (y - yHairline) / F;
        if (t < 0.10 || t > 0.60) continue; // the photo's lit streaks: the falls' upper band, none at the jaw
        // 0.05F in from the face edge: the inner-band field cells average
        // hair+skin (the 6px low-pass) and their luma lands in the lit band
        // without the photo showing any streak there — bright dashes on
        // dark hair (the grid/eye caught them at the jaw rows)
        if (Math.abs(x - fcx) < faceHalf(y, 1) + 0.05 * F) continue; // on the face or its bleed band
        if (Math.abs(x - fcx) > hairHalf(y, 1) - 0.01 * F) continue; // off the curtain
        // never on the exposed ears (v19 per-side windows)
        const gwin = x >= fcx ? earWinR : earWinL;
        if (gwin && y > gwin.top && y < gwin.bot) continue;
        cands.push({ x, y, rgb });
      }
    }
    // greedy spread: seeded shuffle, then take cells ≥0.055F apart
    const order = cands.map((c) => ({ c, k: this.rnd() })).sort((a, b) => a.k - b.k);
    const picked: Cand[] = [];
    for (const { c } of order) {
      if (picked.length >= count) break;
      if (picked.every((p) => Math.hypot(p.x - c.x, p.y - c.y) > 0.055 * F)) picked.push(c);
    }
    for (const p of picked) {
      const len = F * (0.10 + this.rnd() * 0.07);
      const steps = 6;
      const pts: Array<{ x: number; y: number; pressure: number }> = [];
      const a0 = this.flowAt(p.x, p.y);
      // start half a length up-flow, walk DOWN the strand — the flow
      // re-sampled at each step so the streak bends with the hair
      let x = p.x - Math.cos(a0) * len / 2;
      let y = p.y - Math.sin(a0) * len / 2;
      for (let i = 0; i <= steps; i++) {
        pts.push({ x, y, pressure: 0.4 + 0.5 * Math.sin((i / steps) * Math.PI) });
        const a = this.flowAt(x, y) + (this.rnd() - 0.5) * 0.16;
        const d = len / steps;
        x += Math.cos(a) * d;
        y += Math.sin(a) * d;
      }
      const color = mix(p.rgb, this.palette.hair.lit, 0.45);
      out.push(this.stroke(pts, { size: F * (0.006 + this.rnd() * 0.004), hardness: 0.9, color, opacity: 0.3 + this.rnd() * 0.25, flow: 0.9 }));
    }
    return out;
  }

  /** brows: strokes following the growth, inner→outer, slight upward fan —
   *  many fine hairs that melt into the base brow (few fat ones read as
   *  dashes on top of it) */
  planBrows(): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const F = this.region.faceH;
    for (const s of [-1, 1] as const) {
      // the MEASURED brow box (v21, the parse mask's own span) when the fit
      // carries it — the analytic band sat up to 9px inward of the real
      // brows; otherwise the analytic band serves
      const box = s < 0 ? this.region.browBoxL : this.region.browBoxR;
      const bx = box ? (box.x0 + box.x1) / 2 : this.region.fcx + s * this.region.eyeDX;
      const spanHalf = box ? (box.x1 - box.x0) / 2 : this.region.eyeHW * 1.6;
      const yCenter = box ? (box.top + box.bot) / 2 - 0.004 * F : this.region.yBrow - 0.006 * F;
      const N = 26;
      for (let i = 0; i < N; i++) {
        const u = -0.9 + (1.8 * i) / (N - 1);
        const cx0 = bx + s * u * spanHalf;
        // growth direction: inner hairs up-outward, outer hairs down-outward
        const dir = s * (u < 0 ? -0.25 : 0.1 + u * 0.2);
        // the strokes must live INSIDE the base's brow band (the measured
        // mask box, or top ≈ yBrow−0.034F analytic): hairs starting higher
        // dotted a second line above the filled brow
        const len = F * (0.010 + this.rnd() * 0.007) * (1 - Math.abs(u) * 0.25);
        const pts: Array<{ x: number; y: number; pressure: number }> = [];
        for (let t = 0; t <= 3; t++) {
          const q = t / 3;
          pts.push({ x: cx0 + s * q * len * 0.6, y: yCenter + dir * q * len - (u < 0 ? q * 0.004 * F : -q * 0.002 * F), pressure: 0.4 + 0.5 * Math.sin(q * Math.PI) });
        }
        out.push(this.stroke(pts, { size: F * (0.005 + this.rnd() * 0.003), hardness: 0.95, color: mix(this.palette.brow, [40, 30, 26], 0.3), opacity: 0.26 + this.rnd() * 0.18, flow: 0.9 }));
      }
    }
    return out;
  }

  /** lash accents: 3 clusters per eye on the outer half — soft curved
   *  strokes melting into the base's lash line (4 stiff triplets read as
   *  insect legs on top of it) */
  planLashClusters(): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { eyeDX, eyeHW, EH, eyeYL, eyeYR, faceH } = this.region;
    for (const s of [-1, 1] as const) {
      const ecx = this.region.fcx + s * eyeDX;
      const eyeY = s < 0 ? eyeYL : eyeYR;
      for (let c = 0; c < 3; c++) {
        const u = s * (0.35 + 0.55 * (c / 2)) + (this.rnd() - 0.5) * 0.10;
        const cx0 = ecx + u * eyeHW;
        const len = EH * (0.38 + 0.20 * (c / 2)) * (0.8 + this.rnd() * 0.5);
        const bend = s * (0.55 + this.rnd() * 0.3);
        const pts: Array<{ x: number; y: number; pressure: number }> = [];
        for (let t = 0; t <= 4; t++) {
          const q = t / 4;
          // rise from the lash line and curve outward as it lifts
          pts.push({
            x: cx0 + bend * q * len * 0.6,
            y: eyeY - EH * 0.55 - q * len * (1 - 0.25 * q * q),
            pressure: (1 - q * 0.7) * 0.75,
          });
        }
        out.push(this.stroke(pts, { size: 0.005 * faceH, hardness: 1, color: [24, 18, 16], opacity: 0.55, flow: 1 }));
      }
    }
    return out;
  }

  /** iris strokes: short radial darks around the pupil + 2 light streaks */
  planIrisStrokes(): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { eyeDX, eyeHW, EH, eyeYL, eyeYR, faceH } = this.region;
    void eyeHW;
    const rI = EH;
    for (const s of [-1, 1] as const) {
      const ecx = this.region.fcx + s * eyeDX;
      const eyeY = s < 0 ? eyeYL : eyeYR;
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + s + this.rnd() * 0.3;
        const r0 = rI * 0.35, r1 = rI * 0.75; // stay inside the lid line
        const pts = [r0, (r0 + r1) / 2, r1].map((r) => ({
          x: ecx + Math.cos(a) * r, y: eyeY + Math.sin(a) * r, pressure: 0.6,
        }));
        out.push(this.stroke(pts, { size: 0.0073 * faceH, hardness: 1, color: [36, 24, 20], opacity: 0.5, flow: 1 }));
      }
      // 2 light streaks
      for (const off of [-0.5, 0.4]) {
        const a = s + off;
        const pts = [0.35, 0.6, 0.85].map((q) => ({
          x: ecx + Math.cos(a) * rI * q, y: eyeY + Math.sin(a) * rI * q, pressure: 0.35,
        }));
        out.push(this.stroke(pts, { size: 0.0065 * faceH, hardness: 1, color: [150, 110, 80], opacity: 0.5, flow: 1 }));
      }
    }
    return out;
  }

  /** lips: a whisper of gloss over the lower lip — the base paints the
   *  masses AND the seam (a planned straight seam stroke drew a dark rod
   *  right across the painted cupid's bow) */
  planLipsDetail(): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { yMouth, mouthHW, faceH, fcx } = this.region;
    const F = faceH;
    out.push(this.stroke(
      [fcx - mouthHW * 0.4, fcx, fcx + mouthHW * 0.4].map((x) => ({ x, y: yMouth + 0.034 * F, pressure: 0.3 })),
      { size: 0.018 * F, hardness: 0.3, color: [228, 160, 150], opacity: 0.18, flow: 0.7 }));
    return out;
  }

  /** shading accents: soft wide strokes along the terminator curves — the
   *  painter's soft-blend pass over the analytic shading */
  planShadingAccents(count: number): PlannerStroke[] {
    const out: PlannerStroke[] = [];
    const { yHairline, faceH, fcx, faceHalf, yChin } = this.region;
    const F = faceH;
    for (let i = 0; i < count; i++) {
      const side: 1 | -1 = (i % 2 === 0 ? 1 : -1);
      const y = yHairline + F * (0.30 + this.rnd() * 0.45);
      const fh = faceHalf(y, side);
      // the terminator lives near the silhouette; sweep along it
      const y2 = y + F * (0.06 + this.rnd() * 0.08);
      const fh2 = faceHalf(Math.min(y2, yChin - 0.016 * F), side);
      const pts = [0, 0.5, 1].map((q) => ({
        x: fcx + side * (fh * (1 - q) + fh2 * q) * (0.88 + 0.06 * q),
        y: y * (1 - q) + y2 * q,
        pressure: 0.5,
      }));
      out.push(this.stroke(pts, { size: F * (0.13 + this.rnd() * 0.10), hardness: 0.15, color: mix(this.palette.skin.shadow, [120, 70, 55], 0.3), opacity: 0.10 + this.rnd() * 0.06, flow: 0.5 }));
    }
    return out;
  }

  /** the detail plan — the BASE (the fitted renderHead) already carries the
   *  colour masses and shading; strokes add what a brush adds over a base:
   *  strand texture (locks ADD accent clumps on top of the plain strands —
   *  alone they read as sparse wires), flyaways, brow hairs, lash clusters,
   *  iris accents, the lip gloss. */
  planAll(opts?: { hairStrands?: number; hairLocks?: number; flyaways?: number; glints?: number }): PlannerStroke[] {
    // explicit undefined keys must not kill the defaults (the op layer
    // spreads its optional params straight through)
    const o = {
      hairStrands: opts?.hairStrands ?? 64,
      hairLocks: opts?.hairLocks,
      flyaways: opts?.flyaways ?? 10,
      glints: opts?.glints ?? 22,
    };
    return [
      ...this.planHairStrands(o.hairStrands),
      ...(o.hairLocks ? this.planHairLocks(o.hairLocks) : []),
      ...this.planFlyaways(o.flyaways),
      ...this.planGlints(o.glints),
      ...this.planBrows(),
      ...this.planLashClusters(),
      ...this.planIrisStrokes(),
      ...this.planLipsDetail(),
    ];
  }
}

