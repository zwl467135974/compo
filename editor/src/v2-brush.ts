/**
 * The v2 brush engine route (T11 slice 3 / T12 slice 1): when 设置 ›
 * 实验性 v2 笔刷 is on, brush strokes run through the wasm paint engine
 * (`paint-engine.ts` → compo_paint_wasm.wasm) — pressure→size, flow,
 * scatter, the coverage-with-cap ink model — while the legacy TS brush
 * (src/paint/stroke.ts, density integration) stays untouched (D2).
 *
 * Interface mirrors GpuStrokeEngine: tryCreate at pointer-down (engine
 * pre-warmed at boot; until it resolves the first strokes fall back to the
 * TS engine — honest and documented), lineTo per move feeds the persistent
 * renderer and composites the changed tiles into display copies handed to
 * `onTiles` (tools2d lands them through the same strokeTilesUpdated path
 * the GPU engine uses), commit() bakes the tiles into the store with
 * before/after undo data.
 *
 * Deviations (documented): selection-masked strokes and mask-target strokes
 * fall back to the TS engine (the v2 shell composites per-pixel selection
 * later); the buffer seeds from store.peek tiles.
 */
import { RasterStore, TILE, tileKey } from '../../src/paint/tiles.js';
import { loadPaintEngine, type PaintEngine, type LiveStroke } from './paint-engine.js';

const STORAGE_KEY = 'compo-v2-brush';

export function v2BrushEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setV2BrushEnabled(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch { /* settings just won't persist */ }
}

/** Pre-warmed at editor boot; null until resolved (or on failure). */
let enginePromise: Promise<PaintEngine | null> | null = null;

export function warmV2(): Promise<PaintEngine | null> {
  if (!enginePromise) {
    enginePromise = loadPaintEngine().catch(() => null);
  }
  return enginePromise;
}

export interface V2BrushSpec {
  size: number;
  hardness: number;
  opacity: number;
  flow: number;
  color: [number, number, number];
  erase: boolean;
  pressureSize: boolean;
  /** The 设置 dialog's extras (flat keys) — translateExtras reshapes them
   *  into the engine's section-shaped brush JSON. */
  extras?: Record<string, unknown>;
}

const clamp01 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/**
 * Sample the engine's monotone cubic (Fritsch–Carlson) through `raw` —
 * sanitised the same way as curve.rs: clamp, sort, one point per input
 * (later output wins), monotone outputs, FC tangents with the 3-limiter.
 * Null = fewer than two usable points = linear. Exported for the tests and
 * the dialog's curve editor preview.
 */
export function fcSample(raw: [number, number][], steps: number): [number, number][] | null {
  const pts = raw
    .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map((p) => [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const dedup: [number, number][] = [];
  for (const p of pts) {
    const last = dedup[dedup.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 1e-6) last[1] = p[1];
    else dedup.push([p[0], p[1]]);
  }
  if (dedup.length > 16) dedup.length = 16;
  let prev = 0;
  for (const p of dedup) {
    prev = Math.max(p[1], prev);
    p[1] = prev;
  }
  const n = dedup.length;
  if (n < 2) return null;
  const d: number[] = [];
  for (let k = 0; k < n - 1; k++) d.push((dedup[k + 1][1] - dedup[k][1]) / (dedup[k + 1][0] - dedup[k][0]));
  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let k = 1; k < n - 1; k++) m[k] = d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2;
  for (let k = 0; k < n - 1; k++) {
    if (d[k] === 0) {
      m[k] = 0;
      m[k + 1] = 0;
      continue;
    }
    const a = m[k] / d[k];
    const b = m[k + 1] / d[k];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[k] = t * a * d[k];
      m[k + 1] = t * b * d[k];
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const x = dedup[0][0] + ((dedup[n - 1][0] - dedup[0][0]) * i) / steps;
    let k = 0;
    while (k < n - 2 && dedup[k + 1][0] <= x) k++;
    const [xa, ya, ma] = [dedup[k][0], dedup[k][1], m[k]];
    const [xb, yb, mb] = [dedup[k + 1][0], dedup[k + 1][1], m[k + 1]];
    const h = xb - xa || 1e-9;
    const t = (x - xa) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    let y = (2 * t3 - 3 * t2 + 1) * ya + (t3 - 2 * t2 + t) * h * ma + (-2 * t3 + 3 * t2) * yb + (t3 - t2) * h * mb;
    y = Math.min(Math.max(y, Math.min(ya, yb)), Math.max(ya, yb));
    out.push([x, y]);
  }
  return out;
}

/**
 * The dialog's flat extras keys → the engine's section-shaped brush JSON
 * (serde camelCase). Every dynamics section carries `enabled: true` when
 * written — the engine gates each section on it. A drawn curve implies its
 * control (pen pressure), since a curve without a control never applies.
 * Exported for the tests.
 */
export function translateExtras(ex: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const num = (k: string): number | undefined => (typeof ex[k] === 'number' && Number.isFinite(ex[k]) ? (ex[k] as number) : undefined);

  if (num('spacing') !== undefined) {
    out.spacing = Math.min(1, Math.max(0.01, ex.spacing as number));
    out.spacingEnabled = true;
  }
  if (ex.spacingEnabled === false) out.spacingEnabled = false;

  // Shape dynamics: size/angle jitter, size control (fade / pen pressure), size curve
  const sizeDyn: Record<string, unknown> = {};
  const sd: Record<string, unknown> = {};
  if (num('sizeJitter') !== undefined) sizeDyn.jitter = clamp01(ex.sizeJitter);
  if (ex.sizeControl === 'fade') {
    sizeDyn.control = 'fade';
    sizeDyn.fadeSteps = Math.round(num('fadeSteps') ?? 60);
  } else if (ex.sizeControl === 'penPressure') {
    // the full Shape Dynamics row, not the pressureSize shortcut — it wins
    // over it in the engine and carries the curve
    sizeDyn.control = 'penPressure';
  }
  if (Array.isArray(ex.sizeCurve) && ex.sizeCurve.length >= 2) {
    sizeDyn.curve = ex.sizeCurve;
    if (!sizeDyn.control) sizeDyn.control = 'penPressure';
  }
  if (Object.keys(sizeDyn).length > 0) {
    sd.enabled = true;
    sd.size = sizeDyn;
  }
  if (num('angleJitter') !== undefined) {
    sd.enabled = true;
    sd.angle = { jitter: clamp01(ex.angleJitter) };
  }
  if (Object.keys(sd).length > 0) out.shapeDynamics = sd;

  // Scattering
  if (ex.scatterEnabled === true || num('scatterJitter') !== undefined) {
    const sc: Record<string, unknown> = { enabled: true, scatter: { jitter: clamp01(ex.scatterJitter) } };
    if (ex.scatterBothAxes === true) sc.bothAxes = true;
    out.scattering = sc;
  }

  // Color dynamics
  const cd: Record<string, unknown> = {};
  if (num('hueJitter') !== undefined) cd.hueJitter = clamp01(ex.hueJitter);
  if (num('saturationJitter') !== undefined) cd.saturationJitter = clamp01(ex.saturationJitter);
  if (Object.keys(cd).length > 0) out.colorDynamics = { enabled: true, ...cd };

  // Transfer: opacity/flow controls + curves
  const dyn = (ctrlKey: string, curveKey: string): Record<string, unknown> | null => {
    const d: Record<string, unknown> = {};
    if (ex[ctrlKey] === 'penPressure') d.control = 'penPressure';
    if (Array.isArray(ex[curveKey]) && (ex[curveKey] as unknown[]).length >= 2) {
      d.curve = ex[curveKey];
      if (!d.control) d.control = 'penPressure';
    }
    return Object.keys(d).length > 0 ? d : null;
  };
  const tr: Record<string, unknown> = {};
  const opDyn = dyn('opacityControl', 'opacityCurve');
  const flowDyn = dyn('flowControl', 'flowCurve');
  if (opDyn) tr.opacity = opDyn;
  if (flowDyn) tr.flow = flowDyn;
  if (Object.keys(tr).length > 0) out.transfer = { enabled: true, ...tr };

  if (ex.wetEdges === true) out.wetEdges = true;
  if (ex.noise === true) out.noise = true;

  // Texture (procedural patterns; an explicit tile rides the same shape)
  if (ex.textureEnabled === true) {
    out.texture = {
      enabled: true,
      pattern: { procedural: { style: typeof ex.textureStyle === 'string' ? ex.textureStyle : 'noise', size: 128, seed: 1 } },
      scale: typeof ex.textureScale === 'number' && ex.textureScale > 0 ? ex.textureScale : 1,
      depth: typeof ex.textureDepth === 'number' ? clamp01(ex.textureDepth) || 0.01 : 1,
      ...(typeof ex.textureMode === 'string' ? { mode: ex.textureMode } : {}),
    };
  }

  // Image tip (the engine's GrayTile serde form: base64 of little-endian u16)
  const tip = ex.tipImage as { width: number; height: number; data: string } | undefined;
  if (tip && typeof tip.width === 'number' && typeof tip.height === 'number' && typeof tip.data === 'string') {
    out.tip = { sampled: { width: tip.width, height: tip.height, data: tip.data } };
  }

  // Dual brush
  if (ex.dualEnabled === true) {
    out.dualBrush = {
      enabled: true,
      size: Math.max(1, num('dualSize') ?? 20),
      hardness: typeof ex.dualHardness === 'number' ? clamp01(ex.dualHardness) : 1,
      spacing: Math.min(1, Math.max(0.01, num('dualSpacing') ?? 0.25)),
      scatter: clamp01(ex.dualScatter),
    };
  }

  // Pass through engine-shaped fields the dialog doesn't manage (a picked
  // preset carries them). The options-bar-owned core (size/hardness/opacity/
  // flow/color) deliberately does NOT pass through — those come from the spec.
  for (const k of ['mode', 'aliased', 'angle', 'roundness', 'flipX', 'flipY', 'smoothing', 'pose', 'mixer', 'protectTexture', 'locks', 'background']) {
    if (ex[k] !== undefined) out[k] = ex[k];
  }
  return out;
}

/** One stroke's replay record (v13 strokes-as-data): the exact brush JSON
 *  the engine ran (seed pinned) + the points fed. */
export interface V2StrokeRecord {
  brush: Record<string, unknown>;
  points: Array<{ x: number; y: number; pressure: number }>;
  seed: number;
}

export class V2StrokeEngine {
  /** tiles whose display content the last update changed */
  onTiles: ((tiles: Array<{ key: string; tile: Uint8ClampedArray }>) => void) | null = null;
  broken = false;
  private readonly ls: LiveStroke;
  private readonly store: RasterStore;
  private readonly brush: Record<string, unknown>;
  private readonly pts: Array<{ x: number; y: number; pressure: number }> = [];
  private readonly baselines = new Map<string, Uint8ClampedArray>();
  private readonly touched = new Set<string>();
  private lastX: number | null = null;
  private lastY: number | null = null;

  private constructor(ls: LiveStroke, store: RasterStore, brush: Record<string, unknown>) {
    this.ls = ls;
    this.store = store;
    this.brush = brush;
  }

  static tryCreate(store: RasterStore, spec: V2BrushSpec): V2StrokeEngine | null {
    if (!v2Engine) return null;
    try {
      // Seed the session buffer with the layer's current raster (store.peek
      // per tile; absent tiles stay transparent).
      const len = store.width * store.height * 4;
      const seed = new Uint8Array(len);
      for (let ty = 0; ty * TILE < store.height; ty++) {
        for (let tx = 0; tx * TILE < store.width; tx++) {
          const base = store.peek(tx, ty);
          if (!base) continue;
          const cols = Math.min(TILE, store.width - tx * TILE);
          const rows = Math.min(TILE, store.height - ty * TILE);
          for (let y = 0; y < rows; y++) {
            const src = y * TILE * 4;
            const dst = ((ty * TILE + y) * store.width + tx * TILE) * 4;
            for (let x = 0; x < cols; x++) {
              seed[dst + x * 4] = base[src + x * 4];
              seed[dst + x * 4 + 1] = base[src + x * 4 + 1];
              seed[dst + x * 4 + 2] = base[src + x * 4 + 2];
              seed[dst + x * 4 + 3] = base[src + x * 4 + 3];
            }
          }
        }
      }
      const brush: Record<string, unknown> = {
        size: spec.size,
        hardness: spec.hardness,
        opacity: spec.opacity,
        flow: spec.flow,
        color: [spec.color[0] / 255, spec.color[1] / 255, spec.color[2] / 255, 1],
        erase: spec.erase,
        pressureSize: spec.pressureSize,
        spacing: 0.02,
        // the dialog's extras over the defaults (a preset carries its own
        // size/spacing — the preset IS the spec basis)
        ...translateExtras(spec.extras ?? {}),
        // pin the jitter seed so the stroke replays bit-identically from its
        // record (the engine otherwise derives it from Rust Debug formatting,
        // which TS cannot reproduce)
        seed: (Math.random() * 0xffffffff) >>> 0,
      };
      const ls = v2Engine.liveStroke(seed, store.width, store.height, brush, 3);
      return new V2StrokeEngine(ls, store, brush);
    } catch {
      return null;
    }
  }

  /** Feed one pointer sample; composites the changed tiles and hands them to
   *  `onTiles`. Mirrors GpuStrokeEngine.lineTo. */
  lineTo(x: number, y: number, pressure = 1): void {
    if (this.broken) return;
    try {
      const pts = [{ x, y, pressure }];
      this.pts.push({ x, y, pressure });
      this.ls.push(pts);
      const dmg = this.ls.composite();
      if (dmg.x1 <= dmg.x0 && dmg.y1 <= dmg.y0) {
        this.lastX = x;
        this.lastY = y;
        return;
      }
      this.lastX = x;
      this.lastY = y;
      this.landDamage(dmg.x0, dmg.y0, dmg.x1, dmg.y1);
    } catch {
      this.broken = true;
    }
  }

  /** End of stroke: the smoothing tail lands. Returns touched tile keys. */
  finish(): string[] {
    if (this.broken) return [...this.touched];
    try {
      this.ls.finish();
      const dmg = this.ls.composite();
      if (dmg.x1 > dmg.x0 || dmg.y1 > dmg.y0) this.landDamage(dmg.x0, dmg.y0, dmg.x1, dmg.y1);
    } catch {
      this.broken = true;
    }
    return [...this.touched];
  }

  /** The touched tiles' pixels (straight RGBA8) for the undo commit. */
  /** The stroke's replay record (v13 strokes-as-data): the exact brush JSON
   *  the engine ran + the points fed. Null before any point. */
  exportRecord(): V2StrokeRecord | null {
    if (this.pts.length === 0) return null;
    return {
      brush: { ...this.brush },
      points: this.pts.map((p) => ({ ...p })),
      seed: this.brush.seed as number,
    };
  }

  tilePixels(key: string): Uint8ClampedArray {
    const [tx, ty] = key.split(',').map(Number);
    const tile = new Uint8ClampedArray(TILE * TILE * 4);
    const x0 = tx * TILE, y0 = ty * TILE;
    const cols = Math.min(TILE, this.store.width - x0);
    const rows = Math.min(TILE, this.store.height - y0);
    const b = this.ls.bytes;
    for (let y = 0; y < rows; y++) {
      const src = ((y0 + y) * this.store.width + x0) * 4;
      const dst = y * TILE * 4;
      for (let x = 0; x < cols; x++) {
        tile[dst + x * 4] = b[src + x * 4];
        tile[dst + x * 4 + 1] = b[src + x * 4 + 1];
        tile[dst + x * 4 + 2] = b[src + x * 4 + 2];
        tile[dst + x * 4 + 3] = b[src + x * 4 + 3];
      }
    }
    return tile;
  }

  /** Baseline (pre-stroke) tile pixels — the undo commit's `before`. */
  baselinePixels(key: string): Uint8ClampedArray {
    const [tx, ty] = key.split(',').map(Number);
    const base = this.store.peek(tx, ty);
    return base ? base.slice() : new Uint8ClampedArray(TILE * TILE * 4);
  }

  private landDamage(x0: number, y0: number, x1: number, y1: number): void {
    if (!this.onTiles) return;
    const tiles: Array<{ key: string; tile: Uint8ClampedArray }> = [];
    const x0i = Math.max(0, Math.floor(x0 / TILE));
    const y0i = Math.max(0, Math.floor(y0 / TILE));
    const x1i = Math.floor(Math.min(this.store.width - 1, x1 - 1) / TILE);
    const y1i = Math.floor(Math.min(this.store.height - 1, y1 - 1) / TILE);
    for (let ty = y0i; ty <= y1i; ty++) {
      for (let tx = x0i; tx <= x1i; tx++) {
        const key = tileKey(tx, ty);
        this.touched.add(key);
        tiles.push({ key, tile: this.tilePixels(key) });
      }
    }
    if (tiles.length) this.onTiles(tiles);
  }
}

let v2Engine: PaintEngine | null = null;
let v2Warm = false;

/** Boot-time hook: resolve the engine promise into the sync-ready handle. */
export function initV2(): void {
  void warmV2().then((eng) => {
    v2Engine = eng;
    v2Warm = true;
  });
}
