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
}

export class V2StrokeEngine {
  /** tiles whose display content the last update changed */
  onTiles: ((tiles: Array<{ key: string; tile: Uint8ClampedArray }>) => void) | null = null;
  broken = false;
  private readonly ls: LiveStroke;
  private readonly store: RasterStore;
  private readonly baselines = new Map<string, Uint8ClampedArray>();
  private readonly touched = new Set<string>();
  private lastX: number | null = null;
  private lastY: number | null = null;

  private constructor(ls: LiveStroke, store: RasterStore) {
    this.ls = ls;
    this.store = store;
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
      const brush = {
        size: spec.size,
        hardness: spec.hardness,
        opacity: spec.opacity,
        flow: spec.flow,
        color: [spec.color[0] / 255, spec.color[1] / 255, spec.color[2] / 255, 1],
        erase: spec.erase,
        pressureSize: spec.pressureSize,
        spacing: 0.02,
      };
      const ls = v2Engine.liveStroke(seed, store.width, store.height, brush, 3);
      return new V2StrokeEngine(ls, store);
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
