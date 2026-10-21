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
import { applyEffectsSplit } from './effects.js';
import type { BlendMode, Layer, Manifest } from './types.js';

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
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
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
  'soft-light': 'soft-light',
  'hard-light': 'hard-light',
  exclusion: 'exclusion',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
};

/** Blend modes without a Canvas2D operator — exact per-pixel math (identical
 *  across targets by construction; follows the W3C compositing formula). */
const CUSTOM_BLEND = new Set(['linear-burn', 'linear-dodge', 'vivid-light', 'linear-light', 'pin-light', 'hard-mix', 'subtract', 'divide']);

const colorDodge = (d: number, s: number): number => (s >= 1 ? 1 : Math.min(1, d / (1 - s)));
const colorBurn = (d: number, s: number): number => (s <= 0 ? 0 : 1 - Math.min(1, (1 - d) / s));

function blendChannel(mode: string, d: number, s: number): number {
  switch (mode) {
    case 'linear-burn': return Math.max(0, s + d - 1);
    case 'linear-dodge': return Math.min(1, s + d);
    case 'vivid-light': return s <= 0.5 ? colorBurn(d, 2 * s) : colorDodge(d, 2 * s - 1);
    case 'linear-light': return Math.min(1, Math.max(0, s + 2 * d - 1));
    case 'pin-light': return s <= 0.5 ? Math.min(d, 2 * s) : Math.max(d, 2 * s - 1);
    case 'hard-mix': return (s <= 0.5 ? colorBurn(d, 2 * s) : colorDodge(d, 2 * s - 1)) >= 0.5 ? 1 : 0;
    case 'subtract': return Math.max(0, d - s);
    case 'divide': return s >= 1 ? (d > 0 ? 1 : 0) : Math.min(1, d / (1 - s));
    default: return d;
  }
}

/** Backdrop-blend compositing (W3C): αo = αs + αb(1−αs);
 *  Co = ((1−αb)αs·Cs + (1−αs)αb·Cb + αs·αb·B(Cb,Cs)) / αo. */
function blendCustom(
  actx: Ctx2D,
  flat: Surface,
  mode: string,
  layerAlpha: number,
  W: number,
  H: number,
): void {
  const back = actx.getImageData(0, 0, W, H);
  const src = flat.getContext('2d').getImageData(0, 0, W, H).data;
  const b = back.data;
  for (let i = 0; i < b.length; i += 4) {
    const as = (src[i + 3] / 255) * layerAlpha;
    const ab = b[i + 3] / 255;
    const ao = as + ab * (1 - as);
    if (ao <= 0) {
      b[i] = b[i + 1] = b[i + 2] = b[i + 3] = 0;
      continue;
    }
    for (let ch = 0; ch < 3; ch++) {
      const cs = src[i + ch] / 255;
      const cb = b[i + ch] / 255;
      const mixed = ((1 - ab) * as * cs + (1 - as) * ab * cb + as * ab * blendChannel(mode, cb, cs)) / ao;
      b[i + ch] = mixed * 255;
    }
    b[i + 3] = ao * 255;
  }
  actx.putImageData(back as never, 0, 0);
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
 *  high-quality kernel bleeds a row where Chromium copies exactly.
 *  Exported for the deep compositor, which reuses the placement math for
 *  8-bit assets (masks, patterns, effect inputs). */
export function drawWithTransform(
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

/** Multiplies a surface's alpha channel by a 0..255 plane, in ImageData —
 *  canvas destination-in rounds on GPU-premultiplied surfaces and diverges
 *  across targets; straight-alpha math here is exact and identical. */
function multiplyAlpha(ctx: Ctx2D, plane: Uint8ClampedArray | Float32Array, W: number, H: number): void {
  const id = ctx.getImageData(0, 0, W, H);
  const d = id.data;
  for (let p = 0, i = 3; p < plane.length; p++, i += 4) {
    d[i] = (d[i] * plane[p]) / 255;
  }
  ctx.putImageData(id as never, 0, 0);
}

/** Renders an image layer's pixels (transform + mask applied) onto a
 *  document-size surface. Returns null when the layer has no pixels. */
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
      if (layer.mask.maskLinked === false && layer.mask.maskPlacement) {
        // unlinked: the mask keeps its own document-space placement
        const mp = layer.mask.maskPlacement;
        mctx.imageSmoothingEnabled = mp.width !== mimg.width || mp.height !== mimg.height;
        mctx.imageSmoothingQuality = 'high';
        mctx.drawImage(mimg, mp.x, mp.y, mp.width, mp.height);
      } else {
        drawWithTransform(mctx, mimg, layer, mimg.width, mimg.height);
      }
      // white = reveal: the mask's luma plane scales the layer's alpha
      const mid = mctx.getImageData(0, 0, W, H).data;
      const plane = new Uint8ClampedArray(W * H);
      for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
        plane[p] = 0.2126 * mid[i] + 0.7152 * mid[i + 1] + 0.0722 * mid[i + 2];
      }
      multiplyAlpha(lctx, plane, W, H);
    }
  }
  return lcv;
}

interface FlattenCtx {
  manifest: Manifest;
  assets: AssetMap;
  platform: ComposePlatform;
  W: number;
  H: number;
  byId: Map<string, Layer>;
  memo: Map<string, FlatUnit | null>;
  /** layer id -> signature of the layer AS IT WAS when memo was filled, so a
   *  later pass can tell a real edit from a no-op without the old object */
  sigs: Map<string, string>;
  /** pattern-overlay tile cache (path → decoded pixels) */
  patterns?: Map<string, { data: Uint8ClampedArray; width: number; height: number }>;
}

/** What a flattened unit actually depends on. Visibility and the layer's name
 *  are read at DRAW time (renderSubtree skips hidden layers, the panel shows
 *  names), so toggling an eye must never drop the cache — on a 773-layer
 *  document that was a 26-second freeze per click. */
function unitSignature(layer: Layer): string {
  return JSON.stringify(layer, (k, v) => (k === 'visible' || k === 'name' ? undefined : v));
}

/** Decodes the pattern-overlay tile (cached by file path on the ctx). */
function patternPixels(effects: Layer['effects'], fx: FlattenCtx): { data: Uint8ClampedArray; width: number; height: number } | undefined {
  const file = effects?.patternOverlay?.patternFile;
  if (!file || effects.patternOverlay?.enabled === false) return undefined;
  const cached = fx.patterns?.get(file);
  if (cached) return cached;
  const draw = fx.assets.get(file);
  if (!draw) return undefined;
  const cv = fx.platform.createCanvas(draw.width, draw.height);
  const cctx = cv.getContext('2d');
  cctx.drawImage(draw as CanvasImageSource, 0, 0);
  const id = cctx.getImageData(0, 0, draw.width, draw.height);
  const pixels = { data: id.data as unknown as Uint8ClampedArray, width: draw.width, height: draw.height };
  if (!fx.patterns) fx.patterns = new Map();
  fx.patterns.set(file, pixels);
  return pixels;
}

/** A flattened layer split for backdrop blending: `body` is what the layer
 *  itself draws (base + interior effects), `under` the colorized under-effects
 *  (shadow, outer glow, outer stroke, outer-bevel shading) that must blend
 *  against the document backdrop with their own modes, `full` the pre-blended
 *  unit used where only coverage matters (clip / live-mask sources). */
interface FlatUnit {
  body: Surface;
  under: Array<{ surf: Surface; blend?: BlendMode }>;
  full: Surface;
}

/** Flattens a layer including its effects and clipping chain (memoized).
 *  Clipping sources contribute their coverage — pixels, transform, raster
 *  mask, opacity and their own clip chains — regardless of visibility. */
function flattenWithDeps(layer: Layer, fx: FlattenCtx, depth = 0): FlatUnit | null {
  if (depth > 256) return null;
  const memoHit = fx.memo.get(layer.id);
  if (memoHit !== undefined) return memoHit;
  fx.memo.set(layer.id, null); // cycle guard; replaced below

  const surf = flattenLayer(layer, fx.assets, fx.platform, fx.W, fx.H);
  let out: FlatUnit | null = null;
  if (surf) {
    const ctx = surf.getContext('2d');
    let under: FlatUnit['under'] = [];
    if (layer.effects) {
      const id = ctx.getImageData(0, 0, fx.W, fx.H);
      const split = applyEffectsSplit(id.data as unknown as Uint8ClampedArray, fx.W, fx.H, layer.effects,
        patternPixels(layer.effects, fx));
      const im = ctx.createImageData(fx.W, fx.H);
      im.data.set(split.base);
      ctx.putImageData(im as never, 0, 0);
      under = split.under.map(u => {
        const s = fx.platform.createCanvas(fx.W, fx.H);
        const sctx = s.getContext('2d');
        const uim = sctx.createImageData(fx.W, fx.H);
        uim.data.set(u.buf);
        sctx.putImageData(uim as never, 0, 0);
        return { surf: s, blend: u.blend };
      });
    }
    // PS "Fill Opacity": scales the layer's own pixels AFTER the effects have
    // been computed from the full-alpha shape (a fill-opacity-0 layer keeps
    // its shadow/glow but loses its colour).
    if (layer.fillOpacity !== undefined && layer.fillOpacity < 1) {
      const plane = new Float32Array(fx.W * fx.H).fill(Math.max(0, layer.fillOpacity) * 255);
      multiplyAlpha(ctx, plane, fx.W, fx.H);
    }
    const maskUnit = (): void => {
      if (layer.clipTo) {
        const src = fx.byId.get(layer.clipTo);
        if (src && src.kind === 'image') {
          const srcUnit = flattenWithDeps(src, fx, depth + 1);
          if (srcUnit) {
            // coverage of the source (its own opacity included) scales alpha
            const sid = srcUnit.full.getContext('2d').getImageData(0, 0, fx.W, fx.H).data;
            const srcOpacity = src.opacity ?? 1;
            const plane = new Uint8ClampedArray(fx.W * fx.H);
            for (let p = 0, i = 3; p < plane.length; p++, i += 4) {
              plane[p] = (sid[i] * srcOpacity * 255) / 255;
            }
            for (const u of under) multiplyAlpha(u.surf.getContext('2d'), plane, fx.W, fx.H);
            multiplyAlpha(ctx, plane, fx.W, fx.H);
          }
        }
      }
      if (layer.maskSourceId) {
        const src = fx.byId.get(layer.maskSourceId);
        if (src && src.kind === 'image' && src.id !== layer.id) {
          // live mask (v4): the source's document-space premultiplied luma
          // (white = reveal) scales this layer's alpha — exact ImageData math,
          // re-evaluated on every compose so source edits flow through live
          const srcUnit = flattenWithDeps(src, fx, depth + 1);
          if (srcUnit) {
            const sid = srcUnit.full.getContext('2d').getImageData(0, 0, fx.W, fx.H).data;
            const plane = new Uint8ClampedArray(fx.W * fx.H);
            for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
              plane[p] = ((0.2126 * sid[i] + 0.7152 * sid[i + 1] + 0.0722 * sid[i + 2]) * sid[i + 3]) / 255;
            }
            for (const u of under) multiplyAlpha(u.surf.getContext('2d'), plane, fx.W, fx.H);
            multiplyAlpha(ctx, plane, fx.W, fx.H);
          }
        }
      }
    };
    maskUnit();
    let full = surf;
    if (under.length) {
      full = fx.platform.createCanvas(fx.W, fx.H);
      const fctx = full.getContext('2d');
      for (const u of under) {
        fctx.save();
        fctx.globalCompositeOperation = u.blend ?? 'source-over';
        fctx.drawImage(u.surf, 0, 0);
        fctx.restore();
      }
      fctx.drawImage(surf, 0, 0);
    }
    out = { body: surf, under, full };
  }
  fx.memo.set(layer.id, out);
  fx.sigs.set(layer.id, unitSignature(layer));
  return out;
}

/** Renders the subtree of `parentId` (null = root) onto ctx, in array order.
 *  Groups are pass-through (like the source project's folders): their opacity
 *  multiplies into every descendant's own opacity, and children blend against
 *  the backdrop below the group — no isolation scratch. */
function renderSubtree(
  actx: Ctx2D,
  fx: FlattenCtx,
  parentId: string | null,
  inheritedOpacity: number,
  depth = 0,
): void {
  if (depth > 64) return;
  for (const layer of fx.manifest.layers) {
    if (layer.visible === false) continue;
    if ((layer.parentId ?? null) !== parentId) continue;
    if (layer.isGroup === true) {
      const groupOpacity = inheritedOpacity * (layer.opacity ?? 1);
      const mimg = layer.mask?.enabled ? fx.assets.get(layer.mask.file) : undefined;
      if (!mimg) {
        // pass-through: no isolation scratch — a 100% group is bit-identical
        // to the same layers ungrouped
        renderSubtree(actx, fx, layer.id, groupOpacity, depth + 1);
        continue;
      }
      // masked group (v3): isolate the subtree onto a scratch surface, then
      // let the mask's luma plane scale the group's alpha (exact ImageData
      // math, same as image-layer masks). A folder mask may carry its own
      // document rect (maskPlacement) — a group has no bounds, so stretching
      // the mask to the canvas moves every edge of it.
      const scratch = fx.platform.createCanvas(fx.W, fx.H);
      const sctx = scratch.getContext('2d');
      renderSubtree(sctx, fx, layer.id, 1, depth + 1);
      const mcv = fx.platform.createCanvas(fx.W, fx.H);
      const mctx = mcv.getContext('2d');
      mctx.imageSmoothingEnabled = mimg.width !== fx.W || mimg.height !== fx.H;
      mctx.imageSmoothingQuality = 'high';
      const mp = layer.mask?.maskLinked === false ? layer.mask.maskPlacement : undefined;
      if (mp) mctx.drawImage(mimg, mp.x, mp.y, mp.width, mp.height);
      else mctx.drawImage(mimg, 0, 0, fx.W, fx.H);
      const mid = mctx.getImageData(0, 0, fx.W, fx.H).data;
      const plane = new Uint8ClampedArray(fx.W * fx.H);
      for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
        plane[p] = 0.2126 * mid[i] + 0.7152 * mid[i + 1] + 0.0722 * mid[i + 2];
      }
      multiplyAlpha(sctx, plane, fx.W, fx.H);
      actx.save();
      actx.globalAlpha = groupOpacity;
      actx.drawImage(scratch, 0, 0);
      actx.restore();
      continue;
    }
    if (layer.kind === 'adjustment') {
      const eff = inheritedOpacity * (layer.opacity ?? 1);
      if (eff <= 0) continue;
      // clip coverage: PS clips the adjustment to the base layer's pixels —
      // the base's own opacity is part of the coverage
      let clip: Uint8ClampedArray | null = null;
      if (layer.clipTo) {
        const src = fx.byId.get(layer.clipTo);
        if (src && src.kind === 'image') {
          const srcUnit = flattenWithDeps(src, fx, depth + 1);
          if (srcUnit) {
            const sid = srcUnit.full.getContext('2d').getImageData(0, 0, fx.W, fx.H).data;
            const srcOpacity = src.opacity ?? 1;
            clip = new Uint8ClampedArray(fx.W * fx.H);
            for (let p = 0, i = 3; p < clip.length; p++, i += 4) clip[p] = sid[i] * srcOpacity;
          }
        }
      }
      const docLinear = fx.manifest.canvas.linear === true;
      const docGray = fx.manifest.canvas.gray === true;
      const adjMode = layer.blendMode ?? 'normal';
      if (!CUSTOM_BLEND.has(adjMode) && (BLEND_TO_GCO[adjMode] ?? 'source-over') === 'source-over') {
        if (eff === (layer.opacity ?? 1)) {
          applyAdjustmentLayer(actx, layer, fx.assets, fx.platform, fx.W, fx.H, clip, docLinear, docGray);
        } else {
          // group opacity scales the adjustment strength
          const scaled: Layer = { ...layer, opacity: eff };
          applyAdjustmentLayer(actx, scaled, fx.assets, fx.platform, fx.W, fx.H, clip, docLinear, docGray);
        }
        continue;
      }
      // blended adjustment (PS): adjust a snapshot of the current backdrop,
      // then composite it back through the shared blend paths — opacity
      // doubles as the adjustment strength, so it bakes into the snapshot
      const adjusted = fx.platform.createCanvas(fx.W, fx.H);
      const adjctx = adjusted.getContext('2d');
      adjctx.drawImage(actx.canvas, 0, 0);
      applyAdjustmentLayer(adjctx, layer, fx.assets, fx.platform, fx.W, fx.H, clip, docLinear, docGray);
      if (CUSTOM_BLEND.has(adjMode)) {
        blendCustom(actx, adjusted, adjMode, eff, fx.W, fx.H);
      } else {
        actx.save();
        actx.globalAlpha = eff;
        actx.globalCompositeOperation = BLEND_TO_GCO[adjMode];
        actx.drawImage(adjusted, 0, 0);
        actx.restore();
      }
      continue;
    }
    const flat = flattenWithDeps(layer, fx, depth);
    if (!flat) continue;
    const alpha = inheritedOpacity * (layer.opacity ?? 1);
    const mode = layer.blendMode ?? 'normal';
    // under-effects blend against the document backdrop with their own modes
    // (a screen glow lightens what sits below the layer)
    for (const u of flat.under) {
      actx.save();
      actx.globalAlpha = alpha;
      actx.globalCompositeOperation = u.blend ?? 'source-over';
      actx.drawImage(u.surf, 0, 0);
      actx.restore();
    }
    if (CUSTOM_BLEND.has(mode)) {
      blendCustom(actx, flat.body, mode, alpha, fx.W, fx.H);
      continue;
    }
    actx.save();
    actx.globalAlpha = alpha;
    actx.globalCompositeOperation = BLEND_TO_GCO[mode];
    actx.drawImage(flat.body, 0, 0);
    actx.restore();
  }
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
  /** clip-mask coverage (0..255 per pixel) — PS clips an adjustment to its
   *  base layer's pixels, which scales the strength exactly like a mask */
  clipCoverage?: Uint8ClampedArray | null,
  /** the document's samples are linear (32-bit import) */
  linear = false,
  /** the document is GRAYSCALE (its samples live in the gray working space) */
  gray = false,
): void {
  if (layer.kind !== 'adjustment' || !layer.adjustment) return;
  const opacity = layer.opacity ?? 1;
  const snapshot = actx.getImageData(0, 0, W, H);
  const orig = new Uint8ClampedArray(snapshot.data);
  applyAdjustment(snapshot.data, layer.adjustment, 1, W, H, linear, gray);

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
  const clip = clipCoverage ?? null;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const s = opacity * (maskLuma ? maskLuma[p] / 255 : 1) * (clip ? clip[p] / 255 : 1);
    if (s >= 1) continue; // full-strength pixel already holds the adjusted color
    for (let ch = 0; ch < 3; ch++) d[i + ch] = orig[i + ch] + (d[i + ch] - orig[i + ch]) * s;
  }
  actx.putImageData(snapshot, 0, 0);
}

/** Tree renderer: the shared compositing walk (groups, clipping, effects,
 *  adjustments) over a persistent flatten cache. compose() uses a fresh
 *  instance; the editor's live compositor reuses one and invalidates
 *  targeted layers. */
/** clipTo → dependents, for targeted invalidation. */
function clipDepsOf(manifest: Manifest): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  for (const layer of manifest.layers) {
    if (!layer.clipTo) continue;
    const set = deps.get(layer.clipTo) ?? new Set<string>();
    set.add(layer.id);
    deps.set(layer.clipTo, set);
  }
  return deps;
}

export class TreeRenderer {
  private fx: FlattenCtx;
  /** clipTo chain dependents, for targeted invalidation */
  private clipDependents: Map<string, Set<string>>;

  constructor(manifest: Manifest, assets: AssetMap, platform: ComposePlatform) {
    this.fx = {
      manifest,
      assets,
      platform,
      W: manifest.canvas.width,
      H: manifest.canvas.height,
      byId: new Map(manifest.layers.map((l) => [l.id, l])),
      memo: new Map(),
      sigs: new Map(),
    };
    this.clipDependents = clipDepsOf(manifest);
  }

  /** Re-points this renderer at the document's current state, dropping only
   *  the flattens whose layer really changed. Returns false when the layer
   *  structure moved (the caller must build a fresh renderer): an id added,
   *  removed or reordered invalidates every group walk, not just one unit.
   *
   *  This is what keeps an edit on a huge document affordable. The previous
   *  behaviour — throw the whole renderer away on every manifest history push
   *  — re-flattened all 773 layers of the 640 MB popup on every eye click
   *  (26 s of frozen UI), when a visibility toggle changes nothing cached. */
  reconcile(manifest: Manifest, assets: AssetMap): boolean {
    const prev = this.fx.manifest;
    if (prev.canvas.width !== manifest.canvas.width || prev.canvas.height !== manifest.canvas.height) return false;
    const n = manifest.layers.length;
    if (prev.layers.length !== n) return false;
    for (let i = 0; i < n; i++) if (prev.layers[i].id !== manifest.layers[i].id) return false;
    for (const layer of manifest.layers) {
      const cached = this.fx.sigs.get(layer.id);
      if (cached === undefined) continue;              // not flattened yet: nothing to keep
      if (cached !== unitSignature(layer)) this.invalidate(layer.id);
    }
    this.fx.manifest = manifest;
    this.fx.assets = assets;
    this.fx.byId = new Map(manifest.layers.map((l) => [l.id, l]));
    this.clipDependents = clipDepsOf(manifest);
    return true;
  }

  /** The layer's fully flattened unit (effects, clip chain, mask applied) —
   *  the pre-blended pixels an exporter writes out. */
  flattenedUnit(layerId: string): Surface | null {
    const layer = this.fx.byId.get(layerId);
    if (!layer) return null;
    return flattenWithDeps(layer, this.fx)?.full ?? null;
  }

  /** Drops flatten caches for a layer, its ancestors and its clip targets. */
  invalidate(layerId?: string): void {
    if (layerId === undefined) {
      this.fx.memo.clear();
      this.fx.sigs.clear();
      return;
    }
    const visited = new Set<string>();
    const kill = (id: string, depth = 0): void => {
      if (depth > 64 || visited.has(id)) return;
      visited.add(id);
      this.fx.memo.delete(id);
      this.fx.sigs.delete(id);
      const layer = this.fx.byId.get(id);
      if (layer?.parentId) kill(layer.parentId, depth + 1);
      if (layer?.clipTo) kill(layer.clipTo, depth + 1);
      const deps = this.clipDependents.get(id);
      if (deps) for (const d of deps) kill(d, depth + 1);
    };
    kill(layerId);
  }

  renderTo(actx: Ctx2D): void {
    renderSubtree(actx, this.fx, null, 1);
  }
}

/** Composites the manifest onto a fresh canvas. Sync — both targets are sync.
 *  Groups render their subtree into a scratch first; clipping and effects are
 *  part of each layer's flatten (memoized across the document). */
export function compose(manifest: Manifest, assets: AssetMap, platform: ComposePlatform): Surface {
  const { canvas: c } = manifest;
  const W = c.width, H = c.height;
  const acc = platform.createCanvas(W, H);
  const actx = acc.getContext('2d');
  new TreeRenderer(manifest, assets, platform).renderTo(actx);
  return acc;
}
