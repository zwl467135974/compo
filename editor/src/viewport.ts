/**
 * Canvas viewport: draws the cached composite with zoom/pan, checkerboard
 * alpha, a document border and the pixel grid at high zoom (PS behavior).
 * Recomposition happens on document change only — pan/zoom just redraws.
 */
import type { DocumentModel } from './document.js';

export interface ViewportEvents {
  onCursor(docX: number, docY: number): void;
  onZoomChange(): void;
}

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 32;
const PIXEL_GRID_ZOOM = 8;

export class Viewport {
  zoom = 1;
  panX = 0;
  panY = 0;
  spacePressed = false;
  /** extra overlays (selection ants, brush cursor, shape preview) */
  overlayDrawer: ((ctx: CanvasRenderingContext2D) => void) | null = null;

  private readonly ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private ro: ResizeObserver;

  constructor(
    private readonly canvas: HTMLCanvasElement,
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
    this.width = host.clientWidth;
    this.height = host.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(this.width * dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  toScreen(docX: number, docY: number): { x: number; y: number } {
    return { x: docX * this.zoom + this.panX, y: docY * this.zoom + this.panY };
  }

  toDoc(screenX: number, screenY: number): { x: number; y: number } {
    return { x: (screenX - this.panX) / this.zoom, y: (screenY - this.panY) / this.zoom };
  }

  zoomAt(factor: number, screenX: number, screenY: number): void {
    const before = this.toDoc(screenX, screenY);
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    // keep the doc point under the cursor fixed
    this.panX = screenX - before.x * this.zoom;
    this.panY = screenY - before.y * this.zoom;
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
    this.panX += dx;
    this.panY += dy;
    this.draw();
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

  draw(): void {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    const m = this.doc.manifest;
    if (!m || !this.doc.composite) return;

    const W = m.canvas.width * this.zoom;
    const H = m.canvas.height * this.zoom;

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

    // composite
    ctx.imageSmoothingEnabled = this.zoom < 4;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.doc.composite, this.panX, this.panY, W, H);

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

    if (this.overlayDrawer) this.overlayDrawer(this.ctx);

    this.events.onZoomChange();
  }

  reportCursor(screenX: number, screenY: number): void {
    const p = this.toDoc(screenX, screenY);
    this.events.onCursor(Math.floor(p.x), Math.floor(p.y));
  }
}
