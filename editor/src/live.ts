/**
 * Live compositor — a thin shell over the SHARED TreeRenderer (groups,
 * clipping, effects, adjustments — bit-identical to compose() by
 * construction). Keeps one renderer per manifest structure; targeted
 * invalidation drops flatten caches for the changed layer's whole dependency
 * cone. Paint strokes surface their tile canvas through a live asset view.
 */
import { TreeRenderer, type ComposePlatform, type DrawableImage } from '../../src/compose.js';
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
  private rendererManifest: Manifest | null = null;

  constructor(
    private readonly platform: ComposePlatform,
    private readonly getState: () => {
      manifest: Manifest;
      assets: Map<string, DrawableImage>;
      painted: Map<string, PaintedLayer>;
    },
  ) {}

  invalidateLayer(id: string): void {
    this.renderer?.invalidate(id);
  }

  invalidateAll(): void {
    this.rendererManifest = null; // forces rebuild on next render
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

  /** Rebuilds the composite canvas from the cached stack. */
  render(acc: HTMLCanvasElement): void {
    const state = this.getState();
    const { manifest, assets, painted } = state;
    const maskLayers = this.getMaskLayers();
    const W = manifest.canvas.width;
    const H = manifest.canvas.height;
    if (acc.width !== W || acc.height !== H) {
      acc.width = W;
      acc.height = H;
      this.rendererManifest = null;
    }
    if (!this.renderer || this.rendererManifest !== manifest) {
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
      this.renderer = new TreeRenderer(manifest, view, this.platform);
      this.rendererManifest = manifest;
    }
    // sync dirty paint tiles into their canvases before rendering
    for (const [, p] of painted) this.syncPaintedCanvas(p, W, H);
    for (const [, p] of maskLayers) this.syncPaintedCanvas(p, W, H);
    const actx = acc.getContext('2d')!;
    actx.clearRect(0, 0, W, H);
    this.renderer.renderTo(actx as never);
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
