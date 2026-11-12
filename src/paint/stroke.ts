/**
 * Stroke engine — the density-integration brush model: a stroke accumulates
 * optical density D per pixel (stamps along the path contribute
 * falloff(d)·spacing), coverage = 1−exp(−D) saturates smoothly, so
 * self-intersections and corners never crease and the whole stroke caps at
 * the opacity setting regardless of overlap. Hardness 1 keeps a ~1px
 * antialiased silhouette.
 *
 * Strokes are non-destructive until commit: the stroke owns display tiles
 * (base ⊕ stroke, rendered incrementally as density changes), commit is a
 * memcpy of display tiles into the base store plus the per-tile baselines
 * captured at first touch (undo data). Dual-target: no DOM, no node APIs.
 */
import { RasterStore, TILE, tileCoordsFor, tileKey } from './tiles.js';

export interface TipParams {
  /** tip diameter in document pixels */
  diameter: number;
  /** 0 = fully soft, 1 = hard edge with ~1px antialiasing */
  hardness: number;
}

/** Deterministic brush dynamics — per-dab variation driven by a seeded
 *  integer hash (the wave hash), so a stroke replays identically on both
 *  engines and in the editor. PS's Size/Opacity Jitter + Minimum Diameter,
 *  compo-native in the replay sense: the "pressure" is the seed, not a pen. */
export interface StrokeDynamics {
  /** per-dab diameter variation, 0..1 of the base size (default 0) */
  sizeJitter?: number;
  /** the smallest dab as a share of the base size, 0..1 (default 0) */
  minSize?: number;
  /** per-dab density multiplier floor as a share, 0..1 (default 0):
   *  dab pressure × (1 − jitter × rand) */
  opacityJitter?: number;
  /** the jitter seed (default 0) */
  seed?: number;
}

export interface StrokeParams {
  opacity: number; // 0..1 cap for the whole stroke
  eraser: boolean;
  color: [number, number, number];
  /** deterministic per-dab dynamics (absent = the legacy fixed-tip stroke) */
  dynamics?: StrokeDynamics;
  /** 0..255 selection mask in the SAME frame as the stroke coordinates, or
   *  null. selectionWidth is the mask's row width — required for non-square
   *  masks (sqrt(length) guesses wrong the moment width ≠ height). */
  selection: Uint8Array | null;
  selectionWidth?: number;
}

const SPACING_FRACTION = 0.025; // of diameter — the source project's soft-tip spacing
const DENSITY_MAX = 10; // coverage(10) = 0.99995 — saturate the LUT here
const COVERAGE_LUT_N = 2048;
/** density beyond which coverage ≈ 1 — the render's saturated fast path */
const DENSITY_SAT = 6.92;

const COVERAGE_LUT = (() => {
  const lut = new Float32Array(COVERAGE_LUT_N + 1);
  for (let i = 0; i <= COVERAGE_LUT_N; i++) {
    lut[i] = 1 - Math.exp((-DENSITY_MAX * i) / COVERAGE_LUT_N);
  }
  return lut;
})();

/** density → LUT index scale, hoisted so the per-pixel reads multiply
 *  instead of dividing (a non-power-of-two divide is ~15 cycles). */
const LUT_SCALE = COVERAGE_LUT_N / DENSITY_MAX;

/** Alpha LUT cache keyed by opacity (×1000) — coverage·op·255 as Uint8, so
 *  the blank-tile paint path is one multiply + one read per pixel. */
const alphaLutCache = new Map<number, Uint8Array>();
function alphaLut(opacity: number): Uint8Array {
  const key = Math.round(opacity * 1000);
  let lut = alphaLutCache.get(key);
  if (!lut) {
    lut = new Uint8Array(COVERAGE_LUT_N + 1);
    for (let i = 0; i <= COVERAGE_LUT_N; i++) lut[i] = COVERAGE_LUT[i] * opacity * 255;
    alphaLutCache.set(key, lut);
  }
  return lut;
}

function coverage(density: number): number {
  if (density <= 0) return 0;
  return COVERAGE_LUT[Math.min(COVERAGE_LUT_N, (density * COVERAGE_LUT_N) / DENSITY_MAX) | 0];
}

interface TileBounds { minX: number; minY: number; maxX: number; maxY: number }

/** The falloff kernel both stroke engines stamp with — exported so the
 *  GPU engine builds the identical tip (falloff × spacing, the AA band). */
export function buildTipKernel(tip: TipParams): { kernel: Float32Array; size: number; spacing: number } {
  const r = tip.diameter / 2;
  const core = Math.max(0, Math.min(tip.hardness * r, r - 1)); // keep an AA band
  const size = Math.max(1, Math.ceil(r) * 2 + 1);
  const kernel = new Float32Array(size * size);
  const spacing = Math.max(tip.diameter * SPACING_FRACTION, 1);
  const band = Math.max(r - core, 0.5);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.sqrt((x - size / 2 + 0.5) ** 2 + (y - size / 2 + 0.5) ** 2);
      if (d < r) kernel[y * size + x] = (d <= core ? 1 : 1 - (d - core) / band) * spacing;
    }
  }
  return { kernel, size, spacing };
}

function dynHash(dab: number, seed: number, k: number): number {
  let h = (Math.imul(dab + 1, 0x8da6b343) ^ Math.imul(k, 0xd8163841) ^ Math.imul(seed, 0x9e3779b9)) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h = (h ^ (h >>> 12)) >>> 0;
  return (h & 0xffff) / 65536;
}

export class Stroke {
  /** optical density per tile (Float32, tile-local) */
  private readonly density = new Map<string, Float32Array>();
  private readonly bounds = new Map<string, TileBounds>();
  /** tiles the stroke has touched (any density added) */
  readonly touched = new Set<string>();
  /** display tiles (base ⊕ stroke), rendered incrementally */
  readonly display = new Map<string, Uint8ClampedArray>();
  /** pristine baselines captured at first write, for undo */
  private readonly baselines = new Map<string, Uint8ClampedArray>();

  private readonly kernel: Float32Array;
  private readonly kernelSize: number;
  private readonly spacing: number;
  /** the dynamics (absent = the legacy fixed-tip stroke) */
  private readonly dyn: StrokeDynamics | null;
  private readonly hard: number;
  /** per-dab counter (determinism: the hash keys on it) */
  private dab = 0;
  /** per-diameter tip kernel cache (size jitter quantizes to 0.5 px) */
  private readonly kernelCache = new Map<number, { kernel: Float32Array; size: number }>();
  private readonly maxTx: number;
  private readonly maxTy: number;
  private lastX: number | null = null;
  private lastY: number | null = null;
  /** bbox of the most recent segment expanded by the kernel radius — exactly
   *  the region whose density (and therefore display) changed this update */
  lastSegmentBounds: { x0: number; y0: number; x1: number; y1: number } | null = null;

  constructor(
    private readonly base: RasterStore,
    private readonly params: StrokeParams,
    tip: TipParams,
  ) {
    this.maxTx = Math.ceil(base.width / TILE) - 1;
    this.maxTy = Math.ceil(base.height / TILE) - 1;
    const tipKernel = buildTipKernel(tip);
    this.kernel = tipKernel.kernel;
    this.kernelSize = tipKernel.size;
    this.spacing = tipKernel.spacing;
    this.hard = Math.min(1, Math.max(0, tip.hardness));
    const d0 = params.dynamics;
    this.dyn = d0 && ((d0.sizeJitter ?? 0) > 0 || (d0.opacityJitter ?? 0) > 0) ? d0 : null;
  }

  /** The tip for one dab: the base kernel, or the jittered diameter's
   *  cached kernel (quantized to 0.5 px so the cache stays small). */
  private tipFor(): { kernel: Float32Array; size: number } {
    const j = this.dyn?.sizeJitter ?? 0;
    if (!this.dyn || j <= 0) return { kernel: this.kernel, size: this.kernelSize };
    const min = Math.min(1, Math.max(0, this.dyn.minSize ?? 0));
    const diam = Math.max(1, this.kernelSize * (min + (1 - min) * dynHash(this.dab, this.dyn.seed ?? 0, 1)));
    const q = Math.round(diam * 2) / 2;
    let k = this.kernelCache.get(q);
    if (!k) {
      const built = buildTipKernel({ diameter: q, hardness: this.hard });
      k = { kernel: built.kernel, size: built.size };
      this.kernelCache.set(q, k);
    }
    return k;
  }

  /** the per-dab pressure multiplier from the opacity jitter */
  private pressureFor(): number {
    const j = this.dyn?.opacityJitter ?? 0;
    return 1 - j * dynHash(this.dab, this.dyn?.seed ?? 0, 2);
  }

  private densityTile(tx: number, ty: number): Float32Array {
    const key = tileKey(tx, ty);
    let t = this.density.get(key);
    if (!t) {
      t = new Float32Array(TILE * TILE);
      this.density.set(key, t);
    }
    return t;
  }

  private addStamp(cx: number, cy: number, pressure = 1): void {
    const tip = this.tipFor();
    const kernel = tip.kernel;
    const k = tip.size;
    const eff = pressure * this.pressureFor();
    this.dab++;
    const x0 = Math.floor(cx - k / 2);
    const y0 = Math.floor(cy - k / 2);
    for (const [tx, ty] of tileCoordsFor(x0, y0, x0 + k, y0 + k)) {
      if (tx < 0 || ty < 0 || tx > this.maxTx || ty > this.maxTy) continue;
      const key = tileKey(tx, ty);
      const arr = this.densityTile(tx, ty);
      const ox = x0 - tx * TILE; // kernel origin in tile-local coords (may be negative)
      const oy = y0 - ty * TILE;
      // intersection of kernel rect [ox, ox+k) with the tile [0, TILE)
      const startX = Math.max(0, ox);
      const startY = Math.max(0, oy);
      const endX = Math.min(TILE, ox + k);
      const endY = Math.min(TILE, oy + k);
      for (let y = startY; y < endY; y++) {
        const kRow = (y - oy) * k;
        const tRow = y * TILE;
        for (let x = startX; x < endX; x++) {
          arr[tRow + x] += kernel[kRow + (x - ox)] * eff;
        }
      }
      const b = this.bounds.get(key);
      if (b) {
        if (startX < b.minX) b.minX = startX;
        if (endX - 1 > b.maxX) b.maxX = endX - 1;
        if (startY < b.minY) b.minY = startY;
        if (endY - 1 > b.maxY) b.maxY = endY - 1;
      } else {
        this.bounds.set(key, { minX: startX, minY: startY, maxX: endX - 1, maxY: endY - 1 });
      }
      this.touched.add(key);
    }
  }

  /** One dab exactly at (x, y) — strokePath's `discrete` option (no
   *  segment walk). Returns the deduplicated tile keys whose display
   *  rendering is now stale. */
  stampAt(x: number, y: number, pressure = 1): string[] {
    const stale = new Set<string>();
    const r = this.kernelSize / 2;
    for (const [tx, ty] of tileCoordsFor(x - r, y - r, x + r, y + r)) {
      if (tx >= 0 && ty >= 0 && tx <= this.maxTx && ty <= this.maxTy) stale.add(tileKey(tx, ty));
    }
    this.addStamp(x, y, pressure);
    return [...stale];
  }

  /** Extends the stroke to (x, y), stamping along the segment. Returns the
   *  deduplicated tile keys whose display rendering is now stale. */
  lineTo(x: number, y: number, pressure = 1): string[] {
    const stale = new Set<string>();
    const mark = (px: number, py: number): void => {
      const r = this.kernelSize / 2;
      for (const [tx, ty] of tileCoordsFor(px - r, py - r, px + r, py + r)) {
        if (tx >= 0 && ty >= 0 && tx <= this.maxTx && ty <= this.maxTy) stale.add(tileKey(tx, ty));
      }
    };
    if (this.lastX === null || this.lastY === null) {
      this.addStamp(x, y, pressure);
      mark(x, y);
      this.lastX = x;
      this.lastY = y;
      const r = this.kernelSize / 2;
      this.lastSegmentBounds = { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
      return [...stale];
    }
    const lx = this.lastX;
    const ly = this.lastY;
    const dx = x - lx;
    const dy = y - ly;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const steps = Math.max(1, Math.ceil(dist / this.spacing));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this.addStamp(lx + dx * t, ly + dy * t, pressure);
    }
    // every tile in the swept capsule needs re-render (density changed there)
    const r = this.kernelSize / 2;
    this.lastSegmentBounds = { x0: Math.min(lx, x) - r, y0: Math.min(ly, y) - r, x1: Math.max(lx, x) + r, y1: Math.max(ly, y) + r };
    for (const [tx, ty] of tileCoordsFor(this.lastSegmentBounds.x0, this.lastSegmentBounds.y0, this.lastSegmentBounds.x1, this.lastSegmentBounds.y1)) {
      if (tx >= 0 && ty >= 0 && tx <= this.maxTx && ty <= this.maxTy) stale.add(tileKey(tx, ty));
    }
    this.lastX = x;
    this.lastY = y;
    return [...stale];
  }

  private captureBaseline(key: string): void {
    if (this.baselines.has(key)) return;
    const [tx, ty] = key.split(',').map(Number);
    const base = this.base.peek(tx, ty);
    this.baselines.set(key, base ? base.slice() : new Uint8ClampedArray(TILE * TILE * 4));
  }

  /** Renders base ⊕ stroke for one tile into the stroke's display set and
   *  returns it. With a sub-rect (this update's segment bounds), only that
   *  region is recomputed — display tiles accumulate incrementally and stay
   *  exact because density outside the segment bounds is unchanged. */
  renderTile(
    tx: number,
    ty: number,
    sub?: { x0: number; y0: number; x1: number; y1: number },
  ): Uint8ClampedArray {
    const key = tileKey(tx, ty);
    this.captureBaseline(key);
    const base = this.base.peek(tx, ty);
    let out = this.display.get(key);
    let fresh = false;
    if (!out) {
      out = new Uint8ClampedArray(TILE * TILE * 4);
      if (base) out.set(base); // regions outside the density bounds show base
      this.display.set(key, out);
      fresh = true;
    }
    const dens = this.density.get(key);
    let b = this.bounds.get(key);

    // regions outside the density bounds are plain base (or nothing)
    if (!dens || !b) {
      return out;
    }
    if (sub && !fresh) {
      // clip the render window to the segment bounds — outside them the
      // display is already up to date. Fresh tiles render fully.
      const sx0 = Math.max(b.minX, Math.floor(sub.x0 - tx * TILE), 0);
      const sy0 = Math.max(b.minY, Math.floor(sub.y0 - ty * TILE), 0);
      const sx1 = Math.min(b.maxX, Math.ceil(sub.x1 - tx * TILE), TILE - 1);
      const sy1 = Math.min(b.maxY, Math.ceil(sub.y1 - ty * TILE), TILE - 1);
      if (sx0 > sx1 || sy0 > sy1) return out;
      b = { minX: sx0, minY: sy0, maxX: sx1, maxY: sy1 };
    }

    const [r, g, bl] = this.params.color;
    const op = this.params.opacity;
    const sel = this.params.selection;
    const selW = sel ? this.params.selectionWidth ?? Math.sqrt(sel.length) | 0 : 0;
    const bx = tx * TILE;
    const by = ty * TILE;
    // clamp the render window to the canvas — tiles at the edge are partial
    const clipW = Math.min(TILE, this.base.width - bx);
    const clipH = Math.min(TILE, this.base.height - by);
    if (clipW <= 0 || clipH <= 0) {
      return out;
    }
    const maxX = Math.min(b.maxX, clipW - 1);
    const maxY = Math.min(b.maxY, clipH - 1);

    if (!this.params.eraser && !base && !sel) {
      // paint onto a blank tile: the dominant benchmark path — no reads.
      // RGB is constant, so each pixel is one packed u32 store (little-endian
      // RGBA) instead of four byte stores — 2.3× on this loop.
      const alut = alphaLut(op);
      const out32 = new Uint32Array(out.buffer, out.byteOffset, out.length >> 2);
      const solid = r | (g << 8) | (bl << 16);
      for (let y = b.minY; y <= maxY; y++) {
        const row = y * TILE;
        let p = row + b.minX;
        for (let x = b.minX; x <= maxX; x++, p++) {
          const d = dens[row + x];
          if (d <= 0) continue;
          out32[p] = solid | (alut[d >= DENSITY_MAX ? COVERAGE_LUT_N : (d * LUT_SCALE) | 0] << 24);
        }
      }
      return out;
    }

    const out32 = new Uint32Array(out.buffer, out.byteOffset, out.length >> 2);
    const solidOpaque = r | (g << 8) | (bl << 16) | 0xff000000;
    for (let y = b.minY; y <= maxY; y++) {
      const row = y * TILE;
      for (let x = b.minX; x <= maxX; x++) {
        const d = dens[row + x];
        const i = (row + x) * 4;
        if (d <= 0) continue;
        // saturated interior: coverage ≈ 1 regardless of overlap — skip the LUT
        let a = d >= DENSITY_SAT ? op : COVERAGE_LUT[d >= DENSITY_MAX ? COVERAGE_LUT_N : (d * LUT_SCALE) | 0] * op;
        if (sel) a *= sel[(by + y) * selW + (bx + x)] / 255;
        if (a <= 0) continue;
        if (this.params.eraser) {
          if (a >= 0.9995) {
            out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0;
            continue;
          }
          const ba = base ? base[i + 3] / 255 : 0;
          const na = ba * (1 - a);
          if (ba > 0) {
            const k = na / ba;
            out[i] = base![i] * k; out[i + 1] = base![i + 1] * k; out[i + 2] = base![i + 2] * k;
          } else {
            out[i] = out[i + 1] = out[i + 2] = 0;
          }
          out[i + 3] = na * 255;
        } else {
          if (a >= 0.9995) {
            // the saturated interior writes one packed u32 like the blank path
            out32[i >> 2] = solidOpaque;
            continue;
          }
          // one reciprocal + hoisted weights: the un-premultiply used to be
          // four divisions per pixel, which is what the blend path was
          // throughput-bound on
          const ba = base ? base[i + 3] * (1 / 255) : 0;
          const na = a + ba * (1 - a);
          if (na > 0) {
            const inv = 1 / na;
            const w = ba * (1 - a);
            out[i] = (r * a + (base ? base[i] : 0) * w) * inv;
            out[i + 1] = (g * a + (base ? base[i + 1] : 0) * w) * inv;
            out[i + 2] = (bl * a + (base ? base[i + 2] : 0) * w) * inv;
          }
          out[i + 3] = na * 255;
        }
      }
    }
    return out;
  }

  /** Bakes display tiles into the base store; returns undo/redo tile data. */
  commit(): { before: Map<string, Uint8ClampedArray>; after: Map<string, Uint8ClampedArray>; keys: string[] } {
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const keys: string[] = [];
    for (const key of this.touched) {
      this.captureBaseline(key);
      before.set(key, this.baselines.get(key)!);
      let tile = this.display.get(key);
      if (!tile) {
        const [tx, ty] = key.split(',').map(Number);
        tile = this.renderTile(tx, ty);
      }
      this.base.tiles.set(key, tile);
      after.set(key, tile);
      keys.push(key);
    }
    return { before, after, keys };
  }

  cancel(): void {
    // base was never touched during the stroke — nothing to restore
  }
}

export { coverage };
export { COVERAGE_LUT, COVERAGE_LUT_N, DENSITY_MAX, DENSITY_SAT, LUT_SCALE };
