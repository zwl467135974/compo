/**
 * Live compositor — a thin shell over the SHARED TreeRenderer (groups,
 * clipping, effects, adjustments — bit-identical to compose() by
 * construction). Keeps one renderer per manifest structure; targeted
 * invalidation drops flatten caches for the changed layer's whole dependency
 * cone. Paint strokes surface their tile canvas through a live asset view.
 */
import { TreeRenderer, type ComposePlatform, type DrawableImage, type RenderRect } from '../../src/compose.js';
import { composeDeep, type DeepAsset } from '../../src/deepcompose.js';
import { ditherQuantize, takePainted } from '../../src/deepcore.js';
import { TILE, type RasterStore } from '../../src/paint/tiles.js';
import type { Manifest } from '../../src/types.js';

export interface PaintedLayer {
  store: RasterStore; // merged base pixels (after commit)
  /** live stroke display tiles overriding `store` while a stroke is active */
  strokeDisplay: Map<string, Uint8ClampedArray> | null;
  /** doc-size canvas assembled from tiles */
  canvas: HTMLCanvasElement;
  dirtyTiles: Set<string>;
}

/** Map view where painted layers resolve to their live pixel (or mask) canvas. */
class PaintedAssetView extends Map<string, DrawableImage> {
  constructor(
    base: Map<string, DrawableImage>,
    private readonly resolve: () => Map<string, string>, // imageFile/maskFile -> layerId
    private readonly painted: () => Map<string, PaintedLayer>,
    private readonly maskLayers: () => Map<string, PaintedLayer>,
    private readonly isMaskFile: (file: string) => boolean,
  ) {
    super(base);
  }

  override get(key: string): DrawableImage | undefined {
    const layerId = this.resolve().get(key);
    if (layerId) {
      const p = this.isMaskFile(key)
        ? this.maskLayers().get(layerId)
        : this.painted().get(layerId);
      if (p) return p.canvas;
    }
    return super.get(key);
  }
}

export class LiveCompositor {
  private renderer: TreeRenderer | null = null;
  /** set by invalidateAll(): the next render must build a fresh renderer */
  private forceRebuild = false;

  constructor(
    private readonly platform: ComposePlatform,
    private readonly getState: () => {
      manifest: Manifest;
      assets: Map<string, DrawableImage>;
      painted: Map<string, PaintedLayer>;
      deepAssets: Map<string, DeepAsset>;
      deepBases: Map<string, Uint8ClampedArray>;
      animFrames?: Map<string, number>;
    },
  ) {}

  invalidateLayer(id: string): void {
    this.renderer?.invalidate(id);
  }

  /** Flatten-cache stats — the floor the asset LRU can evict down to. */
  memoStats(): { bytes: number; ids: Set<string> } {
    if (!this.renderer) return { bytes: 0, ids: new Set() };
    return { bytes: this.renderer.memoBytes(), ids: this.renderer.memoizedIds() };
  }

  invalidateAll(): void {
    this.forceRebuild = true; // a fresh renderer on the next render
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
      // tiles store TILE-wide rows: a partial edge tile must be copied
      // ROW BY ROW — one flat slice reads the next tile row's bytes into
      // every output row past the first, shearing the edge into streaks
      // (the dashed garbage across the right column of a 708px canvas)
      if (cols === TILE && rows === TILE) {
        ctx.putImageData(new ImageData(new Uint8ClampedArray(tile), cols, rows), px0, py0);
      } else {
        const clipped = new Uint8ClampedArray(cols * rows * 4);
        for (let y = 0; y < rows; y++) {
          clipped.set(tile.subarray(y * TILE * 4, y * TILE * 4 + cols * 4), y * cols * 4);
        }
        ctx.putImageData(new ImageData(clipped, cols, rows), px0, py0);
      }
    }
    p.dirtyTiles.clear();
  }

  /** Rebuilds the composite canvas from the cached stack. `manifestOverride`
   *  renders a view of the document with different visibility (the V5b
   *  viewport crisp pass hides its shape layers to draw them re-rasterized);
   *  visibility is not part of the flatten memo, so the caches stay warm. */
  render(acc: HTMLCanvasElement, manifestOverride?: Manifest, rect?: RenderRect): void {
    const state = this.getState();
    const { assets, painted } = state;
    const manifest = manifestOverride ?? state.manifest;
    const maskLayers = this.getMaskLayers();
    const W = manifest.canvas.width;
    const H = manifest.canvas.height;
    if (acc.width !== W || acc.height !== H) {
      acc.width = W;
      acc.height = H;
      this.forceRebuild = true; // canvas size is baked into every flatten
    }
    const resolve = (): Map<string, string> => {
      const map = new Map<string, string>();
      for (const layer of manifest.layers) {
        if (painted.has(layer.id) || maskLayers.has(layer.id)) {
          if (layer.imageFile) map.set(layer.imageFile, layer.id);
          if (layer.mask) map.set(layer.mask.file, layer.id);
        }
      }
      return map;
    };
    const view = new PaintedAssetView(assets, resolve, () => painted, () => maskLayers, this.isMaskFile());
    // Keep the cached flattens across edits: a document is edited far more
    // often than it is re-opened, and re-flattening 773 layers per eye click
    // froze the UI for 26 s on the 640 MB popup. reconcile() drops only the
    // layers whose pixels actually changed, and says when the structure moved
    // far enough that a new renderer is the honest answer.
    if (!this.renderer || this.forceRebuild || !this.renderer.reconcile(manifest, view)) {
      this.renderer = new TreeRenderer(manifest, view, this.platform, {
        animationFrame: (l) => this.getState().animFrames?.get(l.id) ?? 0,
      });
    }
    this.forceRebuild = false;
    // sync dirty paint tiles into their canvases before rendering
    for (const [, p] of painted) this.syncPaintedCanvas(p, W, H);
    for (const [, p] of maskLayers) this.syncPaintedCanvas(p, W, H);
    const region = manifestOverride ? undefined : rect;
    const actx = acc.getContext('2d')!;
    if (state.deepAssets.size > 0) {
      actx.clearRect(0, 0, W, H);
      this.renderDeep(actx, manifest, view, W, H);
      return;
    }
    if (region) {
      const r: RenderRect = {
        x: Math.max(0, Math.floor(region.x)),
        y: Math.max(0, Math.floor(region.y)),
        w: Math.min(W, Math.ceil(region.x + region.w)) - Math.max(0, Math.floor(region.x)),
        h: Math.min(H, Math.ceil(region.y + region.h)) - Math.max(0, Math.floor(region.y)),
      };
      if (r.w > 0 && r.h > 0) {
        actx.clearRect(r.x, r.y, r.w, r.h);
        this.renderer.renderTo(actx as never, r);
        return;
      }
    }
    actx.clearRect(0, 0, W, H);
    this.renderer.renderTo(actx as never);
  }

  /** The session's deep assets with painted strokes merged in (8-bit
   *  patches over the float base) — the input both the live deep render and
   *  the editor's deep export read. */
  effectiveDeepAssets(): Map<string, DeepAsset> {
    const state = this.getState();
    const { manifest, painted, deepAssets, deepBases } = state;
    const effective = new Map(deepAssets);
    for (const [layerId, p] of painted) {
      const layer = manifest.layers.find((l) => l.id === layerId);
      const file = layer?.imageFile;
      const base = file ? deepAssets.get(file) : undefined;
      const base8 = file ? deepBases.get(file) : undefined;
      if (!file || !base || !base8 || p.store.width !== base.width || p.store.height !== base.height) continue;
      const raster = new Uint8ClampedArray(p.store.width * p.store.height * 4);
      p.store.exportTo(raster, p.store.width);
      const merged = new Float32Array(base.rgba);
      takePainted(merged, raster, base8);
      effective.set(file, { width: base.width, height: base.height, rgba: merged });
    }
    return effective;
  }

  /** Deep documents composite through the shared float walk (identical to
   *  composeDeep in Node by construction) and land on the canvas through the
   *  dithered quantizer. */
  private renderDeep(
    actx: CanvasRenderingContext2D,
    manifest: Manifest,
    view: Map<string, DrawableImage>,
    W: number,
    H: number,
  ): void {
    const plane = composeDeep(manifest, view, this.effectiveDeepAssets(), this.platform);
    const id = actx.createImageData(W, H);
    id.data.set(ditherQuantize(plane, W, H));
    actx.putImageData(id, 0, 0);
  }

  private maskLayersProvider: () => Map<string, PaintedLayer> = () => new Map();
  private maskFileChecker: (file: string) => boolean = () => false;

  private getMaskLayers(): Map<string, PaintedLayer> {
    return this.maskLayersProvider();
  }

  private isMaskFile(): (file: string) => boolean {
    return this.maskFileChecker;
  }

  /** Registers the mask paint-layer provider (wired by DocumentModel). */
  provideMasks(provider: () => Map<string, PaintedLayer>, isMaskFile: (file: string) => boolean): void {
    this.maskLayersProvider = provider;
    this.maskFileChecker = isMaskFile;
  }
}
