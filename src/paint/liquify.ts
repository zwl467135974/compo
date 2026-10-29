/**
 * Liquify — a dense displacement field on a regular grid (one node per
 * `cell` px), edited by replayable brush strokes, then resampled onto the
 * layer once. Ported from a clean-room reference measured against
 * Photoshop's Liquify: the field stores, per node, the offset d such that
 * OUTPUT pixel p shows the source at p + d(p) (an inverse map — applying it
 * never leaves holes). Every brush tool is written as "where does the new
 * output at p come from in the current output" — q = M(p) — so the new
 * field is d'(p) = q + d(q) − p, sampled bilinearly from the field as it
 * was before the dab. Strokes are plain data; replaying the same strokes on
 * the same bounds reproduces the field bit for bit (the op and the dialog
 * run the identical walk). Pure TS, no DOM, no node APIs.
 */

export type LiquifyToolId =
  | 'forward' | 'twirl-cw' | 'twirl-ccw' | 'pucker' | 'bloat' | 'push-left'
  | 'reconstruct' | 'smooth' | 'freeze' | 'thaw'
  | 'reconstruct-all' | 'freeze-all' | 'thaw-all' | 'invert-freeze';

export interface LiquifyStroke {
  tool: LiquifyToolId;
  /** brush diameter in doc px */
  size: number;
  /** 0..100 — the strength cap */
  pressure: number;
  /** 0..100 — stationary tools' per-dab turn/scale rate (default 50) */
  rate?: number;
  /** 0..100 — falloff mix: 0 feathered (1−t²)³, 100 dense (1−t⁴)² */
  density?: number;
  /** x, y(, per-point pressure 0..1) along the stroke */
  points: Array<[number, number] | [number, number, number]>;
  /** reconstruct-all: 0..100 */
  amount?: number;
}

const STATIONARY = new Set<LiquifyToolId>(['twirl-cw', 'twirl-ccw', 'pucker', 'bloat', 'reconstruct', 'smooth', 'freeze', 'thaw']);
const GLOBAL = new Set<LiquifyToolId>(['reconstruct-all', 'freeze-all', 'thaw-all', 'invert-freeze']);

/** Dabs per distance: a twentieth of the radius (a drag is many small
 *  pushes; its edge stays smooth). */
const dabSpacing = (r: number): number => Math.max(r * 0.05, 0.5);

/** Per-dab strength of a stationary tool while moving, scaled to the
 *  spacing so its effect per distance travelled stays constant. */
const movingWeight = (r: number): number => dabSpacing(r) / Math.max(r * 0.2, 0.5);

/** Brush falloff: feathered (1−t²)³ blended toward dense (1−t⁴)². */
export function falloff(t2: number, density: number): number {
  const t = Math.min(1, Math.max(0, t2));
  const dens = Number.isNaN(density) ? 0.5 : Math.min(1, Math.max(0, density));
  const feathered = Math.pow(1 - t, 3);
  const dense = Math.pow(1 - t * t, 2);
  return feathered + (dense - feathered) * dens;
}

interface Cursor {
  end: [number, number];
  lastDab: [number, number];
  carry: number;
}

/** The default field resolution for a bounds area: 2 px per node up to
 *  4.2 MP, 4 px beyond. */
export function autoCell(w: number, h: number): number {
  return w * h <= 4_200_000 ? 2 : 4;
}

export class LiquifyField {
  readonly w: number;
  readonly h: number;
  readonly cell: number;
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  readonly freeze: Float32Array;
  private cursor: Cursor | null = null;

  constructor(
    /** integer pixel bounds the field covers */
    public readonly x0: number,
    public readonly y0: number,
    public readonly bw: number,
    public readonly bh: number,
    cell: number,
  ) {
    this.cell = Math.min(64, Math.max(1, cell));
    this.w = Math.ceil(bw / this.cell) + 2;
    this.h = Math.ceil(bh / this.cell) + 2;
    this.dx = new Float32Array(this.w * this.h);
    this.dy = new Float32Array(this.w * this.h);
    this.freeze = new Float32Array(this.w * this.h);
  }

  nodeX(i: number): number { return this.x0 + 0.5 + i * this.cell; }
  nodeY(j: number): number { return this.y0 + 0.5 + j * this.cell; }

  toGridX(x: number): number { return (x - this.x0 - 0.5) / this.cell; }
  toGridY(y: number): number { return (y - this.y0 - 0.5) / this.cell; }

  isIdentity(): boolean {
    for (let i = 0; i < this.dx.length; i++) if (this.dx[i] !== 0 || this.dy[i] !== 0) return false;
    return true;
  }

  maxDisplacement(): number {
    let m = 0;
    for (let i = 0; i < this.dx.length; i++) m = Math.max(m, Math.hypot(this.dx[i], this.dy[i]));
    return m;
  }

  /** Bilinear displacement at a doc point (zero outside the grid). */
  sampleBilinear(gx: number, gy: number): [number, number] {
    if (gx < 0 || gy < 0 || gx > this.w - 1 || gy > this.h - 1) return [0, 0];
    const i = Math.min(this.w - 2, Math.max(0, Math.floor(gx)));
    const j = Math.min(this.h - 2, Math.max(0, Math.floor(gy)));
    const fx = gx - i;
    const fy = gy - j;
    const at = (ii: number, jj: number): [number, number] => [this.dx[jj * this.w + ii], this.dy[jj * this.w + ii]];
    const a = at(i, j);
    const b = at(i + 1, j);
    const c = at(i, j + 1);
    const d = at(i + 1, j + 1);
    return [
      (a[0] * (1 - fx) + b[0] * fx) * (1 - fy) + (c[0] * (1 - fx) + d[0] * fx) * fy,
      (a[1] * (1 - fx) + b[1] * fx) * (1 - fy) + (c[1] * (1 - fx) + d[1] * fx) * fy,
    ];
  }

  /** One full stroke (the replayable form). */
  applyStroke(s: LiquifyStroke): void {
    this.cursor = null;
    if (GLOBAL.has(s.tool)) {
      if (s.tool === 'reconstruct-all') {
        const k = Math.min(1, Math.max(0, (s.amount ?? 100) / 100));
        for (let i = 0; i < this.dx.length; i++) {
          const m = 1 - k * (1 - this.freeze[i]);
          this.dx[i] *= m;
          this.dy[i] *= m;
        }
      } else if (s.tool === 'freeze-all') {
        this.freeze.fill(1);
      } else if (s.tool === 'thaw-all') {
        this.freeze.fill(0);
      } else {
        for (let i = 0; i < this.freeze.length; i++) this.freeze[i] = 1 - this.freeze[i];
      }
      return;
    }
    const pts = s.points.filter((p): p is [number, number] | [number, number, number] =>
      Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!pts.length) return;
    this.strokeBegin(s, pts[0]);
    for (let i = 1; i < pts.length; i++) this.strokeSegment(s, pts[i - 1], pts[i]);
  }

  strokeBegin(s: LiquifyStroke, p: [number, number] | [number, number, number]): void {
    this.cursor = { end: [p[0], p[1]], lastDab: [p[0], p[1]], carry: 0 };
    const press = p.length >= 3 ? (p[2] as number | undefined) ?? 1 : 1;
    if (STATIONARY.has(s.tool)) this.dab(s, [p[0], p[1]], [0, 0], press, 1);
  }

  strokeSegment(s: LiquifyStroke, a: [number, number] | [number, number, number], b: [number, number] | [number, number, number]): void {
    const pa = (a.length >= 3 ? a[2] : undefined) ?? 1;
    const pb = (b.length >= 3 ? b[2] : undefined) ?? 1;
    const stationary = STATIONARY.has(s.tool);
    const cur: Cursor = this.cursor && this.cursor.end[0] === a[0] && this.cursor.end[1] === a[1]
      ? this.cursor
      : { end: [a[0], a[1]] as [number, number], lastDab: [a[0], a[1]] as [number, number], carry: 0 };
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len === 0) {
      this.cursor = cur;
      if (stationary) this.dab(s, [b[0], b[1]], [0, 0], pb, 1);
      return;
    }
    if (!Number.isFinite(len)) {
      this.cursor = null;
      return;
    }
    const r = Math.max(s.size / 2, 0.5);
    const spacing = dabSpacing(r);
    const weight = stationary ? movingWeight(r) : 1;
    const first = Math.min(spacing, Math.max(0, spacing - cur.carry));
    const slack = spacing * 1e-6;
    if (first > len + slack) {
      this.cursor = { end: [b[0], b[1]] as [number, number], lastDab: cur.lastDab, carry: cur.carry + len };
      return;
    }
    const lastK = Math.max(0, Math.floor((len - first + slack) / spacing));
    const at = (dist: number): [number, number] => [a[0] + (dx * dist) / len, a[1] + (dy * dist) / len] as [number, number];
    let prev: [number, number] = cur.lastDab;
    for (let k = 0; k <= lastK; k++) {
      const dist = Math.min(first + k * spacing, len);
      const c = at(dist);
      const delta: [number, number] = [c[0] - prev[0], c[1] - prev[1]];
      // Forward Warp centres the dab where the brush was — it drags what
      // is under it; stationary tools act where they sit
      const centre = stationary ? c : prev;
      this.dab(s, centre, delta, pa + ((pb - pa) * dist) / len, weight);
      prev = c;
    }
    const last = Math.min(first + lastK * spacing, len);
    this.cursor = { end: [b[0], b[1]] as [number, number], lastDab: at(last), carry: Math.min(spacing, Math.max(0, len - last)) };
  }

  /** One dab at `c` with brush motion `delta` (doc px), strength scaled by
   *  `weight`. The affected nodes are computed against a SNAPSHOT of the
   *  field as it was before this dab (reads around the writes). */
  dab(s: LiquifyStroke, c: [number, number], delta: [number, number], pointPressure: number, weight: number): void {
    const r = Math.max(s.size / 2, 0.5);
    const strength = Math.min(1, Math.max(0, s.pressure / 100)) * Math.min(1, Math.max(0, pointPressure)) * weight;
    const rate = Math.min(1, Math.max(0, (s.rate ?? 50) / 100));
    const density = Math.min(1, Math.max(0, (s.density ?? 50) / 100));
    if (strength <= 0) return;
    const gx0 = Math.max(0, Math.floor(this.toGridX(c[0] - r)));
    const gy0 = Math.max(0, Math.floor(this.toGridY(c[1] - r)));
    const gx1 = Math.min(this.w - 1, Math.ceil(this.toGridX(c[0] + r)));
    const gy1 = Math.min(this.h - 1, Math.ceil(this.toGridY(c[1] + r)));
    if (gx1 < gx0 || gy1 < gy0) return;

    // snapshot with a margin: q can read the field up to k·|delta| away
    const m = Math.ceil((Math.max(Math.abs(delta[0]), Math.abs(delta[1])) + r * 0.2) / this.cell) + 2;
    const si0 = Math.max(0, gx0 - m);
    const sj0 = Math.max(0, gy0 - m);
    const si1 = Math.min(this.w - 1, gx1 + m);
    const sj1 = Math.min(this.h - 1, gy1 + m);
    const sw = si1 - si0 + 1;
    const sh = sj1 - sj0 + 1;
    const snapX = new Float32Array(sw * sh);
    const snapY = new Float32Array(sw * sh);
    for (let j = sj0; j <= sj1; j++) {
      for (let i = si0; i <= si1; i++) {
        const k = (j - sj0) * sw + (i - si0);
        snapX[k] = this.dx[j * this.w + i];
        snapY[k] = this.dy[j * this.w + i];
      }
    }
    const old = (gx: number, gy: number): [number, number] => {
      if (gx >= si0 && gy >= sj0 && gx <= si1 && gy <= sj1) {
        return sampleBilinearArrays(snapX, snapY, sw, sh, gx - si0, gy - sj0);
      }
      return this.sampleBilinear(gx, gy);
    };

    const invCell = 1 / this.cell;
    for (let j = gy0; j <= gy1; j++) {
      for (let i = gx0; i <= gx1; i++) {
        const px = this.nodeX(i);
        const py = this.nodeY(j);
        const ddx = px - c[0];
        const ddy = py - c[1];
        const t2 = (ddx * ddx + ddy * ddy) / (r * r);
        if (t2 >= 1) continue;
        const fall = falloff(t2, density);
        const idx = j * this.w + i;
        const kRaw = strength * fall;
        if (s.tool === 'freeze' || s.tool === 'thaw') {
          const f = this.freeze[idx];
          this.freeze[idx] = s.tool === 'freeze' ? Math.min(1, f + kRaw) : Math.max(0, f - kRaw);
          continue;
        }
        const k = kRaw * (1 - this.freeze[idx]);
        if (k <= 0) continue;
        const cx = this.dx[idx];
        const cy = this.dy[idx];
        if (s.tool === 'reconstruct') {
          const a = 1 - k * (0.1 + 0.4 * rate);
          this.dx[idx] = cx * a;
          this.dy[idx] = cy * a;
          continue;
        }
        if (s.tool === 'smooth') {
          let mx = 0;
          let my = 0;
          for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]] as Array<[number, number]>) {
            const x = Math.min(sw - 1, Math.max(0, i - si0 + ox));
            const y = Math.min(sh - 1, Math.max(0, j - sj0 + oy));
            const q = y * sw + x;
            mx += snapX[q] / 8;
            my += snapY[q] / 8;
          }
          const a = k * (0.1 + 0.4 * rate);
          this.dx[idx] = cx + (mx - cx) * a;
          this.dy[idx] = cy + (my - cy) * a;
          continue;
        }
        let qx: number;
        let qy: number;
        switch (s.tool) {
          case 'forward':
            qx = px - k * delta[0];
            qy = py - k * delta[1];
            break;
          case 'push-left':
            // left of the stroke direction (y down): (dx, dy) → (dy, −dx)
            qx = px - k * delta[1];
            qy = py + k * delta[0];
            break;
          case 'twirl-cw':
          case 'twirl-ccw': {
            const th = k * rate * 0.12 * (s.tool === 'twirl-cw' ? 1 : -1);
            const sn = Math.sin(-th);
            const cs = Math.cos(-th);
            qx = c[0] + ddx * cs - ddy * sn;
            qy = c[1] + ddx * sn + ddy * cs;
            break;
          }
          case 'pucker': {
            const a = 1 + k * rate * 0.06;
            qx = c[0] + ddx * a;
            qy = c[1] + ddy * a;
            break;
          }
          default: { // bloat
            const a = 1 - k * rate * 0.06;
            qx = c[0] + ddx * a;
            qy = c[1] + ddy * a;
            break;
          }
        }
        const dq = old((qx - px) * invCell + i, (qy - py) * invCell + j);
        this.dx[idx] = qx + dq[0] - px;
        this.dy[idx] = qy + dq[1] - py;
      }
    }
  }
}

function sampleBilinearArrays(ax: Float32Array, ay: Float32Array, w: number, h: number, gx: number, gy: number): [number, number] {
  const i = Math.min(w - 2, Math.max(0, Math.floor(gx)));
  const j = Math.min(h - 2, Math.max(0, Math.floor(gy)));
  const fx = gx - i;
  const fy = gy - j;
  const at = (ii: number, jj: number): [number, number] => [ax[jj * w + ii], ay[jj * w + ii]];
  const a = at(i, j);
  const b = at(i + 1, j);
  const c = at(i, j + 1);
  const d = at(i + 1, j + 1);
  return [
    (a[0] * (1 - fx) + b[0] * fx) * (1 - fy) + (c[0] * (1 - fx) + d[0] * fx) * fy,
    (a[1] * (1 - fx) + b[1] * fx) * (1 - fy) + (c[1] * (1 - fx) + d[1] * fx) * fy,
  ];
}

// ---- resampling ------------------------------------------------------------

const catmullRom = (t: number): [number, number, number, number] => {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1,
    -1.5 * t3 + 2 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2,
  ];
};

/** Catmull-Rom field sample at grid coords. */
function sampleCubic(f: LiquifyField, gx: number, gy: number): [number, number] {
  const clamp = (v: number, hi: number): number => Math.min(hi, Math.max(0, v));
  const i0 = clamp(Math.floor(gx) - 1, f.w - 4);
  const j0 = clamp(Math.floor(gy) - 1, f.h - 4);
  const wx = catmullRom(gx - (i0 + 1));
  const wy = catmullRom(gy - (j0 + 1));
  let sx = 0;
  let sy = 0;
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const wgt = wx[i] * wy[j];
      sx += wgt * f.dx[(j0 + j) * f.w + (i0 + i)];
      sy += wgt * f.dy[(j0 + j) * f.w + (i0 + i)];
    }
  }
  return [sx, sy];
}

/** Bicubic (Catmull-Rom) sample of a PREMULTIPLIED straight-RGBA buffer. */
function bicubicPremul(d: Uint8ClampedArray, w: number, h: number, x: number, y: number): [number, number, number, number] {
  const cx = Math.min(w - 2, Math.max(1, Math.round(x))) - 1;
  const cy = Math.min(h - 2, Math.max(1, Math.round(y))) - 1;
  const tx = x - (cx + 1);
  const ty = y - (cy + 1);
  const wx = catmullRom(tx);
  const wy = catmullRom(ty);
  const out = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) {
    const yy = Math.min(h - 1, Math.max(0, cy + j));
    for (let i = 0; i < 4; i++) {
      const xx = Math.min(w - 1, Math.max(0, cx + i));
      const wgt = wx[i] * wy[j];
      const q = (yy * w + xx) * 4;
      const a = d[q + 3] / 255;
      out[0] += wgt * d[q] * a;
      out[1] += wgt * d[q + 1] * a;
      out[2] += wgt * d[q + 2] * a;
      out[3] += wgt * d[q + 3];
    }
  }
  const aOut = out[3];
  if (aOut > 0.5) {
    return [out[0] * 255 / aOut, out[1] * 255 / aOut, out[2] * 255 / aOut, aOut];
  }
  return [0, 0, 0, aOut];
}

/** Applies the field to a straight-RGBA buffer of `w × h` pixels whose
 *  (0,0) is the field's (x0, y0). Returns a NEW buffer; identity fields
 *  return the source untouched (same reference). */
export function applyLiquifyToRGBA(src: Uint8ClampedArray, w: number, h: number, f: LiquifyField): Uint8ClampedArray {
  if (f.isIdentity()) return src;
  const out = new Uint8ClampedArray(src);
  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    const gy = f.toGridY(py);
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const gx = f.toGridX(px);
      const [dx, dy] = sampleCubic(f, gx, gy);
      if (dx === 0 && dy === 0) continue;
      const c = bicubicPremul(src, w, h, px + dx - 0.5, py + dy - 0.5);
      const q = (y * w + x) * 4;
      out[q] = c[0];
      out[q + 1] = c[1];
      out[q + 2] = c[2];
      out[q + 3] = c[3];
    }
  }
  return out;
}
