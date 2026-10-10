/**
 * Headless compositor. Renders a validated project to a canvas / PNG.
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
import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { resolve } from 'node:path';
import { applyAdjustment } from './adjustments.js';
import type { Layer, Manifest } from './types.js';
import type { LoadedProject } from './loader.js';

type Img = Awaited<ReturnType<typeof loadImage>>;

const BLEND_TO_GCO: Record<string, GlobalCompositeOperation> = {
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
function grayToAlphaMask(ctx: SKRSContext2D): void {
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

/** Draws a source onto ctx using the layer's document-space transform. */
function drawWithTransform(
  ctx: SKRSContext2D,
  source: Img,
  layer: Layer,
  naturalW: number,
  naturalH: number,
): void {
  const t = layer.transform;
  const w = t?.width ?? naturalW;
  const h = t?.height ?? naturalH;
  const cx = (t?.x ?? 0) + w / 2;
  const cy = (t?.y ?? 0) + h / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.save();
  ctx.translate(cx, cy);
  if (t?.rotation) ctx.rotate((t.rotation * Math.PI) / 180);
  ctx.scale(t?.flipX ? -1 : 1, t?.flipY ? -1 : 1);
  ctx.drawImage(source, -w / 2, -h / 2, w, h);
  ctx.restore();
}

async function preloadAssets(project: LoadedProject): Promise<Map<string, Img>> {
  const wanted = new Set<string>();
  for (const layer of project.manifest.layers) {
    if (layer.kind === 'image' && layer.imageFile) wanted.add(layer.imageFile);
    if (layer.mask?.enabled && layer.mask.file) wanted.add(layer.mask.file);
  }
  const map = new Map<string, Img>();
  for (const file of wanted) {
    map.set(file, await loadImage(resolve(project.root, file)));
  }
  return map;
}

/** Renders to a live canvas (probe/stats callers want pixels, not PNG). */
export async function renderProjectCanvas(project: LoadedProject) {
  const { canvas: c, layers } = project.manifest;
  const assets = await preloadAssets(project);
  const W = c.width, H = c.height;

  const acc = createCanvas(W, H);
  const actx = acc.getContext('2d');

  for (const layer of layers) {
    if (layer.visible === false) continue;
    const opacity = layer.opacity ?? 1;

    // ---- adjustment layer: remap what's below, optionally through a mask ----
    if (layer.kind === 'adjustment' && layer.adjustment) {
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
          const mcv = createCanvas(W, H);
          const mctx = mcv.getContext('2d');
          mctx.imageSmoothingEnabled = true;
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
      continue;
    }

    // ---- image layer: transform → mask → blend ----
    if (layer.kind === 'image' && layer.imageFile) {
      const img = assets.get(layer.imageFile);
      if (!img) continue;
      const lcv = createCanvas(W, H);
      const lctx = lcv.getContext('2d');
      drawWithTransform(lctx, img, layer, img.width, img.height);

      if (layer.mask?.enabled) {
        const mimg = assets.get(layer.mask.file);
        if (mimg) {
          const mcv = createCanvas(W, H);
          const mctx = mcv.getContext('2d');
          drawWithTransform(mctx, mimg, layer, mimg.width, mimg.height);
          grayToAlphaMask(mctx);
          lctx.globalCompositeOperation = 'destination-in';
          lctx.drawImage(mcv, 0, 0);
          lctx.globalCompositeOperation = 'source-over';
        }
      }

      actx.save();
      actx.globalAlpha = opacity;
      actx.globalCompositeOperation = BLEND_TO_GCO[layer.blendMode ?? 'normal'];
      actx.drawImage(lcv, 0, 0);
      actx.restore();
    }
  }
  return acc;
}

/** Renders and encodes to PNG bytes. */
export async function renderProjectPng(project: LoadedProject): Promise<Buffer> {
  const canvas = await renderProjectCanvas(project);
  return await canvas.encode('png');
}

export type { Manifest };
