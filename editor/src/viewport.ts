/**
 * Canvas viewport: draws the cached composite with zoom/pan, checkerboard
 * alpha, a document border and the pixel grid at high zoom (PS behavior).
 * Recomposition happens on document change only — pan/zoom just redraws.
 */
import type { DocumentModel } from './document.js';
import { rasterizeShapePixels, sampleStep, scaledShape } from './shape.js';
import { drawWithTransform } from '../../src/compose.js';

export interface ViewportEvents {
  onCursor(docX: number, docY: number): void;
  onZoomChange(): void;
}

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 32;
// pixel grid appears at 500%+ (PS shows its pixel grid around this zoom;
// audit ✗13 — 800% was too late)
const PIXEL_GRID_ZOOM = 5;

export class Viewport {
  zoom = 1;
  panX = 0;
  panY = 0;
  /** view rotation in degrees — PS Rotate View rotates around the viewport
   *  center; pan/zoom stay defined in the rotated frame. */
  rotation = 0;
  /** View mirror (PS Flip View Across/Vertically — Track D pull-forward,
   *  T13): flips the VIEW only, the document bytes stay untouched (the
   *  flip-a-canvas ops are separate). true = mirrored. */
  flipH = false;
  flipV = false;
  /** editor grid at a fixed doc-px spacing, visible at any zoom (settings
   *  persist in localStorage; PS View ▸ Show ▸ Grid). */
  gridEnabled = false;
  gridSpacing = 16;
  spacePressed = false;
  /** extra overlays (selection ants, brush cursor, shape preview) */
  overlayDrawer: ((ctx: CanvasRenderingContext2D) => void) | null = null;
  /** the linked comparison (compare.ts): drawn right after the composite,
   *  inside the view transform, so the reference lands on the same pixels */
  compareDrawer: ((ctx: CanvasRenderingContext2D) => void) | null = null;
  /** screen-space overlay above everything (the grid heat) */
  topDrawer: ((ctx: CanvasRenderingContext2D) => void) | null = null;

  private readonly ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private ro: ResizeObserver;

  constructor(
    public readonly canvas: HTMLCanvasElement,
    private readonly doc: DocumentModel,
    private readonly events: ViewportEvents,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement!);
    this.resize();
  }

  get docWidth(): number {
    return this.doc.manifest?.canvas.width ?? 0;
  }

  get docHeight(): number {
    return this.doc.manifest?.canvas.height ?? 0;
  }

  dispose(): void {
    this.ro.disconnect();
  }

  private resize(): void {
    const host = this.canvas.parentElement!;
    // remember whether the view sat at fit scale — a maximized/grown window
    // should reveal the doc at fit scale again (artists read an unchanged
    // small view as "resize doesn't work")
    const wasFit = this.doc.manifest ? Math.abs(this.zoom - this.fitZoom()) < 0.02 : false;
    this.width = host.clientWidth;
    this.height = host.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(this.width * dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (wasFit) this.fit();
    this.draw();
  }

  /** The zoom fit() would pick for the current host size. */
  private fitZoom(): number {
    const m = this.doc.manifest;
    if (!m || !this.width || !this.height) return 1;
    const pad = 40;
    return Math.min(
      (this.width - pad * 2) / m.canvas.width,
      (this.height - pad * 2) / m.canvas.height,
      MAX_ZOOM,
    );
  }

  /** screen = C + R(a)·F·(doc·zoom + pan − C), C = viewport center; F = the
   *  view mirror (diag of ±1). */
  private rot(): { c: number; s: number; cx: number; cy: number; fh: number; fv: number } {
    const a = (this.rotation * Math.PI) / 180;
    return {
      c: Math.cos(a), s: Math.sin(a), cx: this.width / 2, cy: this.height / 2,
      fh: this.flipH ? -1 : 1, fv: this.flipV ? -1 : 1,
    };
  }

  toScreen(docX: number, docY: number): { x: number; y: number } {
    const { c, s, cx, cy, fh, fv } = this.rot();
    const u = (docX * this.zoom + this.panX - cx) * fh;
    const v = (docY * this.zoom + this.panY - cy) * fv;
    return { x: cx + u * c - v * s, y: cy + u * s + v * c };
  }

  toDoc(screenX: number, screenY: number): { x: number; y: number } {
    const { c, s, cx, cy, fh, fv } = this.rot();
    const dx = screenX - cx;
    const dy = screenY - cy;
    const u = (dx * c + dy * s) / fh;
    const v = (-dx * s + dy * c) / fv;
    return { x: (u + cx - this.panX) / this.zoom, y: (v + cy - this.panY) / this.zoom };
  }

  zoomAt(factor: number, screenX: number, screenY: number): void {
    const before = this.toDoc(screenX, screenY);
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    // keep the doc point under the cursor fixed (in the rotated+mirrored frame)
    const { c, s, cx, cy, fh, fv } = this.rot();
    const dx = screenX - cx;
    const dy = screenY - cy;
    this.panX = cx + fh * (dx * c + dy * s) - before.x * this.zoom;
    this.panY = cy + fv * (-dx * s + dy * c) - before.y * this.zoom;
    this.events.onZoomChange();
    this.draw();
  }

  setZoom(z: number): void {
    this.zoomAt(z / this.zoom, this.width / 2, this.height / 2);
  }

  fit(): void {
    const m = this.doc.manifest;
    if (!m) return;
    const pad = 40;
    this.zoom = Math.min(
      (this.width - pad * 2) / m.canvas.width,
      (this.height - pad * 2) / m.canvas.height,
      MAX_ZOOM,
    );
    this.panX = (this.width - m.canvas.width * this.zoom) / 2;
    this.panY = (this.height - m.canvas.height * this.zoom) / 2;
    this.events.onZoomChange();
    this.draw();
  }

  panBy(dx: number, dy: number): void {
    // the drag delta lives in screen space; pan lives in the rotated+mirrored frame
    const { c, s, fh, fv } = this.rot();
    this.panX += fh * (dx * c + dy * s);
    this.panY += fv * (-dx * s + dy * c);
    this.draw();
  }

  rotateBy(deg: number): void {
    this.rotation = ((this.rotation + deg) % 360 + 360) % 360;
    this.draw();
  }

  snapRotation(step = 15): void {
    this.rotation = Math.round(this.rotation / step) * step % 360;
    this.draw();
  }

  resetRotation(): void {
    this.rotation = 0;
    this.draw();
  }

  /** PS Flip View: mirror the VIEW across (horizontally) or vertically —
   *  document bytes untouched. */
  setFlip(h: boolean, v: boolean): void {
    this.flipH = h;
    this.flipV = v;
    this.draw();
  }

  resetView(): void {
    this.rotation = 0;
    this.flipH = false;
    this.flipV = false;
    this.draw();
  }

  /** Mip chain for zoomed-out drawing: mips[0] = composite/2, mips[1] = /4…
   *  rebuilt only when the composite canvas identity changes. */
  private mips: HTMLCanvasElement[] = [];
  private mipsSource: HTMLCanvasElement | null = null;
  private mipsVersion = -1;

  private mipFor(zoom: number): HTMLCanvasElement | null {
    const src = this.doc.displayComposite; // proofed while a soft proof is on
    if (!src) return null;
    // identity alone can't detect updates — the accumulator canvas is reused
    // in place, so key off the composite version too (stale mips kept the
    // viewport showing the first render forever at zoomed-out fit views)
    if (this.mipsSource !== src || this.mipsVersion !== this.doc.compositeVersion) {
      this.mipsSource = src;
      this.mipsVersion = this.doc.compositeVersion;
      this.mips = [];
      let prev = src;
      // cap the chain at 6 levels — beyond that the border box dominates and
      // any level looks identical
      for (let i = 0; i < 6 && Math.max(prev.width, prev.height) > 64; i++) {
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.floor(prev.width / 2));
        cv.height = Math.max(1, Math.floor(prev.height / 2));
        const cx = cv.getContext('2d')!;
        cx.imageSmoothingEnabled = true;
        cx.imageSmoothingQuality = 'high';
        cx.drawImage(prev, 0, 0, cv.width, cv.height);
        this.mips.push(cv);
        prev = cv;
      }
    }
    if (!this.mips.length) return null;
    // pick the level whose resolution still covers the on-screen size
    const level = Math.min(this.mips.length - 1, Math.max(0, Math.floor(Math.log2(1 / zoom))));
    return this.mips[level] ?? null;
  }

  /** Full doc→screen transform for overlay drawing (caller restores): the
   *  C + R·F·(p·zoom + pan − C) mapping in canvas call order — F (the view
   *  mirror) sits between the rotation and T(−C), where coordinates are
   *  already viewport-center-relative, so a plain scale is the mirror. */
  applyDocTransform(ctx: CanvasRenderingContext2D): void {
    const { fh, fv } = this.rot();
    ctx.translate(this.widthHalf, this.heightHalf);
    ctx.rotate((this.rotation * Math.PI) / 180);
    ctx.scale(fh, fv);
    ctx.translate(-this.widthHalf, -this.heightHalf);
    ctx.translate(this.panX, this.panY);
    ctx.scale(this.zoom, this.zoom);
  }

  get widthHalf(): number {
    return this.width / 2;
  }

  get heightHalf(): number {
    return this.height / 2;
  }

  /** Topmost image layer whose (rotated) rect contains the doc point. */
  layerAt(docX: number, docY: number): string | null {
    for (let i = this.doc.layers.length - 1; i >= 0; i--) {
      const layer = this.doc.layers[i];
      if (layer.kind !== 'image' || layer.visible === false || !layer.transform) continue;
      const asset = this.doc.assets.get(layer.imageFile ?? '');
      const t = layer.transform;
      const w = t.width ?? asset?.width ?? 0;
      const h = t.height ?? asset?.height ?? 0;
      if (w <= 0 || h <= 0) continue;
      const cx = (t.x ?? 0) + w / 2;
      const cy = (t.y ?? 0) + h / 2;
      let lx = docX - cx;
      let ly = docY - cy;
      if (t.rotation) {
        const a = (-t.rotation * Math.PI) / 180;
        const rx = lx * Math.cos(a) - ly * Math.sin(a);
        ly = lx * Math.sin(a) + ly * Math.cos(a);
        lx = rx;
      }
      if (Math.abs(lx) <= w / 2 && Math.abs(ly) <= h / 2) return layer.id;
    }
    return null;
  }

  /** The active layer's rect corners in screen space (rotation applied). */
  layerCornersScreen(): Array<{ x: number; y: number }> | null {
    const layer = this.doc.activeLayer();
    if (!layer || layer.kind !== 'image' || !layer.transform) return null;
    const asset = this.doc.assets.get(layer.imageFile ?? '');
    const t = layer.transform;
    const w = t.width ?? asset?.width ?? 0;
    const h = t.height ?? asset?.height ?? 0;
    const cx = (t.x ?? 0) + w / 2;
    const cy = (t.y ?? 0) + h / 2;
    const a = ((t.rotation ?? 0) * Math.PI) / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    return [-1, 1].flatMap((sy) => [-1, 1].map((sx) => {
      const px = (cx + (sx * w * Math.cos(a) - sy * h * sin) / 2) * this.zoom + this.panX;
      const py = (cy + (sx * w * sin + sy * h * cos) / 2) * this.zoom + this.panY;
      return { x: px, y: py };
    }));
  }

  /** V5b crisp rasters, cached per layer (raster identity + scale key). */
  private crispCache = new Map<string, { file: string; k: number; cv: HTMLCanvasElement }>();

  draw(): void {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    const m = this.doc.manifest;
    // V5b: past 100% zoom, qualifying shape layers re-raster at screen
    // resolution over the shapes-less composite — vectors stay sharp
    this.doc.setCrispZoom(this.zoom > 1.0001);
    const crisp = this.zoom > 1.0001 ? this.doc.crispPicture : null;
    const picture = crisp ?? this.doc.displayComposite;
    if (!m || !picture) return;

    const W = m.canvas.width * this.zoom;
    const H = m.canvas.height * this.zoom;

    // everything doc-space rotates AND mirrors with the view; overlays draw
    // in screen space through toScreen() and stay outside this wrapper
    ctx.save();
    if (this.rotation || this.flipH || this.flipV) {
      const { fh, fv } = this.rot();
      const cx = this.widthHalf;
      const cy = this.heightHalf;
      ctx.translate(cx, cy);
      ctx.rotate((this.rotation * Math.PI) / 180);
      ctx.scale(fh, fv);
      ctx.translate(-cx, -cy);
    }

    // transparency checkerboard under the document
    const cell = 8;
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.panX, this.panY, W, H);
    ctx.clip();
    ctx.fillStyle = '#3c3c3c';
    ctx.fillRect(this.panX, this.panY, W, H);
    ctx.fillStyle = '#2e2e2e';
    for (let gy = 0; gy * cell < H; gy++) {
      for (let gx = 0; gx * cell < W; gx++) {
        if ((gx + gy) % 2 === 0) ctx.fillRect(this.panX + gx * cell, this.panY + gy * cell, cell, cell);
      }
    }
    ctx.restore();

    // composite — zoomed-out draws go through the mip chain: successive 2×
    // minifications cached per composite, so a 4000² document pans smoothly
    // at 15% instead of re-minifying the full-res image every frame
    ctx.imageSmoothingEnabled = this.zoom < 4;
    ctx.imageSmoothingQuality = 'high';
    const source = this.zoom < 0.5 ? this.mipFor(this.zoom) : null;
    ctx.drawImage(source ?? picture, this.panX, this.panY, W, H);
    if (crisp) this.drawCrispShapes(ctx);
    if (this.compareDrawer) this.compareDrawer(ctx);

    // document border
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.panX - 0.5, this.panY - 0.5, W + 1, H + 1);

    // pixel grid at high zoom (PS behavior)
    if (this.zoom >= PIXEL_GRID_ZOOM) {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      for (let x = 1; x < m.canvas.width; x++) {
        const sx = Math.round(this.panX + x * this.zoom) + 0.5;
        ctx.moveTo(sx, this.panY);
        ctx.lineTo(sx, this.panY + H);
      }
      for (let y = 1; y < m.canvas.height; y++) {
        const sy = Math.round(this.panY + y * this.zoom) + 0.5;
        ctx.moveTo(this.panX, sy);
        ctx.lineTo(this.panX + W, sy);
      }
      ctx.stroke();
    }
    // editor grid at a fixed doc-px spacing (independent of the pixel grid)
    if (this.gridEnabled && this.gridSpacing > 0) {
      ctx.strokeStyle = 'rgba(120,170,255,0.35)';
      ctx.beginPath();
      for (let x = this.gridSpacing; x < m.canvas.width; x += this.gridSpacing) {
        const sx = Math.round(this.panX + x * this.zoom) + 0.5;
        ctx.moveTo(sx, this.panY);
        ctx.lineTo(sx, this.panY + H);
      }
      for (let y = this.gridSpacing; y < m.canvas.height; y += this.gridSpacing) {
        const sy = Math.round(this.panY + y * this.zoom) + 0.5;
        ctx.moveTo(this.panX, sy);
        ctx.lineTo(this.panX + W, sy);
      }
      ctx.stroke();
    }
    ctx.restore();

    if (this.overlayDrawer) this.overlayDrawer(this.ctx);
    if (this.topDrawer) this.topDrawer(this.ctx);

    this.events.onZoomChange();
  }

  /** Re-rasterizes the qualifying shape layers at device resolution and
   *  draws them through their own transforms — pixel-exact by the
   *  qualification rules (nothing above, plain compositing). Rasters are
   *  cached per (imageFile, scale); pan reuses them, zoom steps rebuild. */
  private drawCrispShapes(ctx: CanvasRenderingContext2D): void {
    const dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.translate(this.panX, this.panY);
    ctx.scale(this.zoom, this.zoom);
    for (const [id, eff] of this.doc.crispShapes) {
      const layer = this.doc.layers.find((l) => l.id === id);
      if (!layer?.shape || !layer.transform?.width || !layer.imageFile) continue;
      const asset = this.doc.assets.get(layer.imageFile);
      if (!asset) continue;
      // cap the raster so extreme zooms can't allocate gigabytes — beyond
      // the cap the canvas upscales a capped-res raster (still sharper than
      // the doc-res composite)
      const kRaw = ((layer.transform.width ?? asset.width) / asset.width) * this.zoom * dpr;
      const kCap = Math.min(4096 / Math.max(asset.width, asset.height), Math.sqrt(16_000_000 / (asset.width * asset.height)));
      const k = Math.min(kRaw, Math.max(1, kCap));
      if (k < 1.05) continue;
      let e = this.crispCache.get(id);
      if (!e || e.file !== layer.imageFile || Math.abs(e.k - k) > 0.02) {
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(asset.width * k));
        cv.height = Math.max(1, Math.round(asset.height * k));
        const cctx = cv.getContext('2d')!;
        const idata = cctx.createImageData(cv.width, cv.height);
        // anti-aliased at device resolution only where the raster is small
        // enough to rebuild it per zoom step; beyond, the one centre sample
        rasterizeShapePixels(idata.data, cv.width, cv.height, scaledShape(layer.shape, k), sampleStep(cv.width * cv.height, 0, 65_536, 262_144));
        cctx.putImageData(idata, 0, 0);
        e = { file: layer.imageFile, k, cv };
        this.crispCache.set(id, e);
      }
      ctx.globalAlpha = eff;
      drawWithTransform(ctx as never, e.cv, layer, asset.width, asset.height);
    }
    ctx.restore();
  }

  reportCursor(screenX: number, screenY: number): void {
    const p = this.toDoc(screenX, screenY);
    this.events.onCursor(Math.floor(p.x), Math.floor(p.y));
  }
}
