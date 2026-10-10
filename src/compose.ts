/**
 * Dual-target compositor core: the same layer-stack math runs in Node
 * (@napi-rs/canvas) and in the editor's WebView (HTMLCanvasElement) — both
 * implement Canvas2D. Node-only pieces (asset loading, PNG encode) live in
 * render.ts; the editor imports this module directly.
 *
 * Pipeline per layer (bottom-to-top):
 *   image layer:   offscreen canvas ← drawImage(transform) → mask (destination-in)
 *                  → accumulator (blendMode, opacity)
 *   adjustment:    snapshot accumulator → per-pixel adjust → strength mix
 *                  (opacity × mask luma) written back in place — alpha untouched
 *
 * Mask placement: image-layer masks are linked (they follow the layer
 * transform); adjustment-layer masks stretch to the full canvas.
 */
import { applyAdjustment } from './adjustments.js';
import type { Layer, Manifest } from './types.js';

/* Structural Canvas2D dialect both targets satisfy. The `any`s mark where
 * napi-rs and lib.dom type the same operation differently (drawImage sources,
 * composite-operation strings); the values are identical at runtime. */
export interface Surface {
  width: number;
  height: number;
  getContext(type: '2d'): Ctx2D;
}

export interface Ctx2D {
  canvas: { width: number; height: number };
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
  putImageData(imageData: { data: Uint8ClampedArray }, x: number, y: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: any, dx: number, dy: number, dw?: number, dh?: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;
  globalAlpha: number;
  globalCompositeOperation: string;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
}

/** Any canvas-drawable with intrinsic size (napi Img, HTMLCanvasElement, ImageBitmap…). */
export interface DrawableImage {
  width: number;
  height: number;
}

export interface ComposePlatform {
  createCanvas(width: number, height: number): Surface;
}

/** Pixels keyed by manifest-relative path (imageFile / mask.file). */
export type AssetMap = Map<string, DrawableImage>;

const BLEND_TO_GCO: Record<string, string> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  difference: 'difference',
  'color-dodge': 'color-dodge',
  'color-burn': 'color-burn',
};

/** luma → alpha, in place, on whatever is already drawn on the context. */
function grayToAlphaMask(ctx: Ctx2D): void {
  const { width: w, height: h } = ctx.canvas;
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const luma = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    d[i] = 255; d[i + 1] = 255; d[i + 2] = 255;
    d[i + 3] = luma;
  }
  ctx.putImageData(id, 0, 0);
}

/** Luma plane (0..255 per pixel) from straight RGBA data. */
function lumaPlane(data: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length / 4);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    out[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  return out;
}

/** Draws a source onto ctx using the layer's document-space transform.
 *  Smoothing is enabled only when the draw actually resamples (scale/rotate);
 *  filtered identity copies diverge across Canvas2D implementations — Skia's
 *  high-quality kernel bleeds a row where Chromium copies exactly. */
function drawWithTransform(
  ctx: Ctx2D,
  source: DrawableImage,
  layer: Layer,
  naturalW: number,
  naturalH: number,
): void {
  const t = layer.transform;
  const w = t?.width ?? naturalW;
  const h = t?.height ?? naturalH;
  const cx = (t?.x ?? 0) + w / 2;
  const cy = (t?.y ?? 0) + h / 2;
  const resampling = w !== naturalW || h !== naturalH || (t?.rotation ?? 0) !== 0;
  ctx.imageSmoothingEnabled = resampling;
  ctx.imageSmoothingQuality = 'high';
  ctx.save();
  ctx.translate(cx, cy);
  if (t?.rotation) ctx.rotate((t.rotation * Math.PI) / 180);
  ctx.scale(t?.flipX ? -1 : 1, t?.flipY ? -1 : 1);
  ctx.drawImage(source, -w / 2, -h / 2, w, h);
  ctx.restore();
}

/** Renders an image layer's pixels (transform + mask applied) onto a
 *  document-size surface. Shared by compose() and the editor's live
 *  compositor — the single definition of the per-layer raster path, so the
 *  two targets stay bit-identical. Returns null when the layer has no pixels. */
export function flattenLayer(
  layer: Layer,
  assets: AssetMap,
  platform: ComposePlatform,
  W: number,
  H: number,
): Surface | null {
  if (layer.kind !== 'image' || !layer.imageFile) return null;
  const img = assets.get(layer.imageFile);
  if (!img) return null;
  const lcv = platform.createCanvas(W, H);
  const lctx = lcv.getContext('2d');
  drawWithTransform(lctx, img, layer, img.width, img.height);

  if (layer.mask?.enabled) {
    const mimg = assets.get(layer.mask.file);
    if (mimg) {
      const mcv = platform.createCanvas(W, H);
      const mctx = mcv.getContext('2d');
      drawWithTransform(mctx, mimg, layer, mimg.width, mimg.height);
      grayToAlphaMask(mctx);
      lctx.globalCompositeOperation = 'destination-in';
      lctx.drawImage(mcv, 0, 0);
      lctx.globalCompositeOperation = 'source-over';
    }
  }
  return lcv;
}

/** Applies an adjustment layer to the accumulator in place (strength =
 *  layer opacity × mask luma, alpha untouched). Shared by both targets. */
export function applyAdjustmentLayer(
  actx: Ctx2D,
  layer: Layer,
  assets: AssetMap,
  platform: ComposePlatform,
  W: number,
  H: number,
): void {
  if (layer.kind !== 'adjustment' || !layer.adjustment) return;
  const opacity = layer.opacity ?? 1;
  const snapshot = actx.getImageData(0, 0, W, H);
  const orig = new Uint8ClampedArray(snapshot.data);
  applyAdjustment(snapshot.data, layer.adjustment, 1);

  // Strength per pixel = layer opacity × mask luma. The mix happens in
  // ImageData and is put back directly: routing it through canvas
  // source-over compositing would fatten soft edges (α_out = α + α·(1−α)),
  // violating "adjustments remap color only — alpha is never touched".
  let maskLuma: Uint8ClampedArray | null = null;
  if (layer.mask?.enabled) {
    const mimg = assets.get(layer.mask.file);
    if (mimg) {
      const mcv = platform.createCanvas(W, H);
      const mctx = mcv.getContext('2d');
      mctx.imageSmoothingEnabled = mimg.width !== W || mimg.height !== H; // stretch = resample
      mctx.imageSmoothingQuality = 'high';
      mctx.drawImage(mimg, 0, 0, W, H); // stretch to canvas
      maskLuma = lumaPlane(mctx.getImageData(0, 0, W, H).data);
    }
  }

  const d = snapshot.data;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const s = opacity * (maskLuma ? maskLuma[p] / 255 : 1);
    if (s >= 1) continue; // full-strength pixel already holds the adjusted color
    for (let ch = 0; ch < 3; ch++) d[i + ch] = orig[i + ch] + (d[i + ch] - orig[i + ch]) * s;
  }
  actx.putImageData(snapshot, 0, 0);
}

/** Composites the manifest onto a fresh canvas. Sync — both targets are sync. */
export function compose(manifest: Manifest, assets: AssetMap, platform: ComposePlatform): Surface {
  const { canvas: c, layers } = manifest;
  const W = c.width, H = c.height;
  const acc = platform.createCanvas(W, H);
  const actx = acc.getContext('2d');

  for (const layer of layers) {
    if (layer.visible === false) continue;
    const opacity = layer.opacity ?? 1;

    // ---- adjustment layer: remap what's below, optionally through a mask ----
    if (layer.kind === 'adjustment') {
      applyAdjustmentLayer(actx, layer, assets, platform, W, H);
      continue;
    }

    // ---- image layer: blend the flattened pixels ----
    const lcv = flattenLayer(layer, assets, platform, W, H);
    if (!lcv) continue;
    actx.save();
    actx.globalAlpha = opacity;
    actx.globalCompositeOperation = BLEND_TO_GCO[layer.blendMode ?? 'normal'];
    actx.drawImage(lcv, 0, 0);
    actx.restore();
  }
  return acc;
}
