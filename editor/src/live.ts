/**
 * Live compositor — the editor's incremental path. Caches per-layer flatten
 * canvases (built by the SHARED flattenLayer, so bit-parity with compose() is
 * structural) and rebuilds the composite by blending the stack; only
 * invalidated layers re-flatten. Paint strokes invalidate one layer.
 */
import {
  applyAdjustmentLayer,
  flattenLayer,
  type ComposePlatform,
  type Ctx2D,
  type DrawableImage,
} from '../../src/compose.js';
import { TILE, type RasterStore } from '../../src/paint/tiles.js';
import type { Layer, Manifest } from '../../src/types.js';

export interface PaintedLayer {
  store: RasterStore; // merged base pixels (after commit)
  /** live stroke display tiles overriding `store` while a stroke is active */
  strokeDisplay: Map<string, Uint8ClampedArray> | null;
  /** doc-size canvas assembled from tiles */
  canvas: HTMLCanvasElement;
  dirtyTiles: Set<string>;
}

export class LiveCompositor {
  /** layer id → flattened doc-size canvas (transform + mask applied) */
  private readonly flatten = new Map<string, HTMLCanvasElement>();
  private readonly invalid = new Set<string>();
  private allInvalid = true;

  constructor(
    private readonly platform: ComposePlatform,
    private readonly getState: () => {
      manifest: Manifest;
      assets: Map<string, DrawableImage>;
      painted: Map<string, PaintedLayer>;
    },
  ) {}

  invalidateLayer(id: string): void {
    this.invalid.add(id);
  }

  invalidateAll(): void {
    this.allInvalid = true;
    this.invalid.clear();
  }

  /** Copies dirty tiles (live stroke display first, merged base otherwise)
   *  into the painted layer's pixel canvas. */
  private syncPaintedCanvas(p: PaintedLayer, W: number, H: number): void {
    if (p.dirtyTiles.size === 0) return;
    const ctx = p.canvas.getContext('2d')!;
    for (const key of p.dirtyTiles) {
      const [tx, ty] = key.split(',').map(Number);
      const tile = p.strokeDisplay?.get(key) ?? p.store.tiles.get(key);
      const px0 = tx * TILE;
      const py0 = ty * TILE;
      const cols = Math.max(0, Math.min(TILE, W - px0));
      const rows = Math.max(0, Math.min(TILE, H - py0));
      if (cols <= 0 || rows <= 0) continue;
      if (!tile) {
        ctx.clearRect(px0, py0, cols, rows);
        continue;
      }
      const clipped = cols === TILE && rows === TILE
        ? tile
        : tile.slice(0, cols * 4 * rows);
      ctx.putImageData(new ImageData(new Uint8ClampedArray(clipped), cols, rows), px0, py0);
    }
    p.dirtyTiles.clear();
  }

  private flattenOf(layer: Layer): HTMLCanvasElement | null {
    const { manifest, assets, painted } = this.getState();
    const cached = this.flatten.get(layer.id);
    if (cached && !this.allInvalid && !this.invalid.has(layer.id)) return cached;

    const W = manifest.canvas.width;
    const H = manifest.canvas.height;
    const p = painted.get(layer.id);
    let effectiveAssets = assets;
    if (p) {
      this.syncPaintedCanvas(p, W, H);
      effectiveAssets = new Map(assets);
      effectiveAssets.set(layer.imageFile ?? '', p.canvas);
    }
    const surf = flattenLayer(layer, effectiveAssets, this.platform, W, H);
    if (!surf) {
      this.flatten.delete(layer.id);
      return null;
    }
    this.flatten.set(layer.id, surf as HTMLCanvasElement);
    return surf as HTMLCanvasElement;
  }

  /** Rebuilds the composite canvas from the cached stack. */
  render(acc: HTMLCanvasElement): void {
    const { manifest, assets } = this.getState();
    const W = manifest.canvas.width;
    const H = manifest.canvas.height;
    if (acc.width !== W || acc.height !== H) {
      acc.width = W;
      acc.height = H;
      this.allInvalid = true;
    }
    const actx = acc.getContext('2d')! as unknown as Ctx2D;
    actx.clearRect(0, 0, W, H);

    for (const layer of manifest.layers) {
      if (layer.visible === false) continue;
      if (layer.kind === 'adjustment') {
        applyAdjustmentLayer(actx, layer, assets, this.platform, W, H);
        continue;
      }
      const flat = this.flattenOf(layer);
      if (!flat) continue;
      actx.save();
      actx.globalAlpha = layer.opacity ?? 1;
      actx.globalCompositeOperation = (layer.blendMode ?? 'normal') === 'normal'
        ? 'source-over'
        : (layer.blendMode as string);
      actx.drawImage(flat, 0, 0);
      actx.restore();
    }
    this.allInvalid = false;
    this.invalid.clear();
  }
}
