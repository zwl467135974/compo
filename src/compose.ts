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
import { applyAdjustment, grainCellPlane, type PlanePlace } from './adjustments.js';
import { applyEffectsSplit } from './effects.js';
import { throwIfCancelled } from './cancel.js';
import type { Adjustment, BlendMode, Layer, Manifest } from './types.js';

/** A document-space rectangle; renderTo can repaint only this. */
export interface RenderRect { x: number; y: number; w: number; h: number }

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
  drawImage(image: any, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw?: number, dh?: number): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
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
const CUSTOM_BLEND = new Set(['linear-burn', 'linear-dodge', 'vivid-light', 'linear-light', 'pin-light', 'hard-mix', 'subtract', 'divide', 'dissolve', 'darker-color', 'lighter-color']);

/** Dissolve's dither — a document-coordinate hash (photocraft's
 *  dissolve_noise, MIT): stable under tiling, identical in both engines. */
function dissolveNoise(x: number, y: number): number {
  let h = (Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ 0x9e3779b9) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h = (h ^ (h >>> 12)) >>> 0;
  return (h & 0xffff) / 65536;
}

const colorDodge = (d: number, s: number): number => (s >= 1 ? 1 : Math.min(1, d / (1 - s)));
const colorBurn = (d: number, s: number): number => (s <= 0 ? 0 : 1 - Math.min(1, (1 - d) / s));

/** PS Blend If: the per-pixel gray-range gate (the luminosityMask window
 *  pattern) — reveals [black, white], feather softens both edges. */
export function blendIfGate(l: number, range: NonNullable<Layer['blendIf']>['this']): number {
  const black = range?.black ?? 0;
  const white = range?.white ?? 255;
  const f = Math.max(0, range?.feather ?? 0);
  const up = (v: number, a: number, b: number): number => b <= a ? (v >= b ? 1 : 0) : Math.min(1, Math.max(0, (v - a) / (b - a)));
  return up(l, black, black + f) * (1 - up(l, white - f, white));
}

function blendChannel(mode: string, d: number, s: number): number {
  switch (mode) {
    case 'multiply': return d * s;
    case 'screen': return d + s - d * s;
    case 'darken': return Math.min(d, s);
    case 'lighten': return Math.max(d, s);
    case 'color-dodge': return s >= 1 ? 1 : Math.min(1, d / (1 - s));
    case 'color-burn': return s <= 0 ? 0 : 1 - Math.min(1, (1 - d) / s);
    case 'overlay': return d <= 0.5 ? 2 * d * s : 1 - 2 * (1 - d) * (1 - s);
    case 'soft-light': return d <= 0.5 ? d - (1 - 2 * s) * d * (1 - d) : d + (2 * s - 1) * ((d <= 0.25 ? ((16 * d - 12) * d + 4) * d : Math.sqrt(d)) - d);
    case 'hard-light': return s <= 0.5 ? 2 * d * s : 1 - 2 * (1 - d) * (1 - s);
    case 'difference': return Math.abs(d - s);
    case 'exclusion': return d + s - 2 * d * s;
    case 'normal': return s;
    case 'linear-burn': return Math.max(0, s + d - 1);
    case 'linear-dodge': return Math.min(1, s + d);
    case 'vivid-light': return s <= 0.5 ? colorBurn(d, 2 * s) : colorDodge(d, 2 * s - 1);
    case 'linear-light': return Math.min(1, Math.max(0, 2 * s + d - 1)); // PS/W3C: Cb + 2·Cs − 1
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
  flat: Bounded,
  mode: string,
  layerAlpha: number,
): void {
  const back = actx.getImageData(flat.x, flat.y, flat.w, flat.h);
  const src = flat.surf.getContext('2d').getImageData(0, 0, flat.w, flat.h).data;
  const b = back.data;
  for (let i = 0; i < b.length; i += 4) {
    let as = (src[i + 3] / 255) * layerAlpha;
    const ab = b[i + 3] / 255;
    const ao = as + ab * (1 - as);
    if (ao <= 0) {
      b[i] = b[i + 1] = b[i + 2] = b[i + 3] = 0;
      continue;
    }
    if (mode === 'dissolve' || mode === 'darker-color' || mode === 'lighter-color') {
      // whole-pixel modes: dissolve dithers the effective alpha to 0/1 at
      // the doc-coordinate hash (PS's random dither), darker/lighter pick
      // the whole color by the channel-sum comparison (W3C)
      if (mode === 'dissolve') {
        const px = i / 4;
        const keep = dissolveNoise(flat.x + (px % flat.w), flat.y + Math.floor(px / flat.w)) < as;
        as = keep ? 1 : 0;
        if (keep) {
          b[i] = src[i]; b[i + 1] = src[i + 1]; b[i + 2] = src[i + 2];
        } else if (ab <= 0) {
          b[i] = b[i + 1] = b[i + 2] = 0;
        }
        b[i + 3] = (keep ? 1 + ab * 0 : ab) * 255;
        continue;
      }
      const sumS = src[i] + src[i + 1] + src[i + 2];
      const sumB = b[i] + b[i + 1] + b[i + 2];
      const pick = mode === 'darker-color' ? (sumS < sumB ? src : b) : (sumS > sumB ? src : b);
      b[i] = pick[i]; b[i + 1] = pick[i + 1]; b[i + 2] = pick[i + 2];
      b[i + 3] = ao * 255;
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
  actx.putImageData(back as never, flat.x, flat.y);
}

/** Photoshop's "Blend Text Colors Using Gamma" (default 1.45): mixes text
 *  coverage and blend output in linear light raised to 1/1.45, matching
 *  Photoshop on non-normal blend modes and partial opacity where the 1D
 *  TEXT_COVERAGE alpha remap cannot act on opaque glyph interiors. */
const TEXT_GAMMA = 1.45;
const TEXT_ENCODE_LUT = (() => {
  const lut = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    const lin = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    lut[i] = Math.pow(lin, 1 / TEXT_GAMMA);
  }
  return lut;
})();

function textEncode(v: number): number {
  const c = Math.max(0, Math.min(1, v));
  const lin = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return Math.pow(lin, 1 / TEXT_GAMMA);
}

function textDecode(v: number): number {
  const lin = Math.pow(Math.max(0, v), TEXT_GAMMA);
  return lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
}

const TEXT_GAMMA_SKIP = new Set(['dissolve', 'darker-color', 'lighter-color', 'hue', 'saturation', 'color', 'luminosity']);

function blendTextGamma(
  actx: Ctx2D,
  flat: Bounded,
  mode: string,
  layerAlpha: number,
): void {
  const back = actx.getImageData(flat.x, flat.y, flat.w, flat.h);
  const src = flat.surf.getContext('2d').getImageData(0, 0, flat.w, flat.h).data;
  const b = back.data;
  for (let i = 0; i < b.length; i += 4) {
    const as = (src[i + 3] / 255) * layerAlpha;
    if (as <= 0) continue;
    const ab = b[i + 3] / 255;
    const ao = as + ab * (1 - as);
    if (ao <= 0) {
      b[i] = b[i + 1] = b[i + 2] = b[i + 3] = 0;
      continue;
    }
    const wb = ((1 - as) * ab) / ao;
    const ws = ((1 - ab) * as) / ao;
    const wbs = (as * ab) / ao;
    for (let ch = 0; ch < 3; ch++) {
      const s8 = src[i + ch];
      const b8 = b[i + ch];
      const cs = s8 / 255;
      const cb = b8 / 255;
      const gb = TEXT_ENCODE_LUT[b8];
      const gs = TEXT_ENCODE_LUT[s8];
      const gbl = mode === 'normal' ? gs : textEncode(blendChannel(mode, cb, cs));
      b[i + ch] = textDecode(wb * gb + ws * gs + wbs * gbl) * 255;
    }
    b[i + 3] = ao * 255;
  }
  actx.putImageData(back as never, flat.x, flat.y);
}

/** PS Blend If: the whole-pixel composite with gray-range gates — the
 *  gates multiply into the effective source alpha (this from the source's
 *  luminance/channel, under from the backdrop's), then the W3C formula
 *  runs with the mode's B function (blendChannel now covers every
 *  separable mode). Non-separable modes refuse upstream. */
function blendIfCustom(
  actx: Ctx2D,
  flat: Bounded,
  mode: string,
  layerAlpha: number,
  blendIf: NonNullable<Layer['blendIf']>,
): void {
  const back = actx.getImageData(flat.x, flat.y, flat.w, flat.h);
  const src = flat.surf.getContext('2d').getImageData(0, 0, flat.w, flat.h).data;
  const b = back.data;
  const ch = blendIf.channel ?? 'gray';
  const gateAt = (which: 'this' | 'under', r: number, g: number, bl: number): number => {
    const range = which === 'this' ? blendIf.this : blendIf.under;
    if (!range) return 1;
    const v = ch === 'gray' ? 0.2126 * r + 0.7152 * g + 0.0722 * bl : (ch === 'red' ? r : ch === 'green' ? g : bl);
    return blendIfGate(v, range);
  };
  for (let i = 0; i < b.length; i += 4) {
    let as = (src[i + 3] / 255) * layerAlpha;
    const ab = b[i + 3] / 255;
    const gate = gateAt('this', src[i], src[i + 1], src[i + 2]) * gateAt('under', b[i], b[i + 1], b[i + 2]);
    as *= gate;
    const ao = as + ab * (1 - as);
    if (ao <= 0) {
      b[i] = b[i + 1] = b[i + 2] = b[i + 3] = 0;
      continue;
    }
    for (let c = 0; c < 3; c++) {
      const cs = src[i + c] / 255;
      const cb = b[i + c] / 255;
      const mixed = ((1 - ab) * as * cs + (1 - as) * ab * cb + as * ab * blendChannel(mode, cb, cs)) / ao;
      b[i + c] = mixed * 255;
    }
    b[i + 3] = ao * 255;
  }
  actx.putImageData(back as never, flat.x, flat.y);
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

/** A surface that covers part of the document, plus where it sits in it.
 *
 *  Layers used to flatten onto a FULL-CANVAS surface. On the 1624×1000
 *  production popup that is 6.5 MB of pixels per layer, 771 layers, and every
 *  effect pass walked all 1.6 M pixels of it — 19.5 s to compose a document
 *  whose layers are mostly a few hundred pixels wide (with effects stripped
 *  the same stack composes in 79 ms). Bounding each flatten to the layer's
 *  own rect plus its effect reach makes the work proportional to the pixels
 *  the layer actually owns. */
export interface Bounded {
  surf: Surface;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How far a layer's effects can paint outside its own rect. PS "sizes" are
 *  radii (blur / glow / bevel reach about twice the size); a shadow adds its
 *  offset on top. Over-estimating only costs area; under-estimating clips. */
export function effectsMargin(effects: Layer['effects']): number {
  if (!effects) return 0;
  const e = effects;
  let m = 0;
  if (e.stroke && e.stroke.enabled !== false) {
    const pos = e.stroke.position ?? (e.stroke.inside ? 'inside' : 'outside');
    m = Math.max(m, pos === 'outside' ? e.stroke.size : pos === 'center' ? e.stroke.size / 2 : 0);
  }
  if (e.shadow && e.shadow.enabled !== false) m = Math.max(m, e.shadow.distance + e.shadow.blur * 2);
  if (e.outerGlow && e.outerGlow.enabled !== false) m = Math.max(m, e.outerGlow.size * 2);
  if (e.bevelEmboss && e.bevelEmboss.enabled !== false) m = Math.max(m, e.bevelEmboss.size * 2);
  return Math.ceil(m) + 2;
}

/** The layer's document rect (rotation included), grown by `margin` and
 *  clamped to the canvas; null when it falls entirely outside. */
export function layerRect(
  layer: Layer,
  naturalW: number,
  naturalH: number,
  W: number,
  H: number,
  margin: number,
): { x: number; y: number; w: number; h: number } | null {
  const t = layer.transform;
  const w = t?.width ?? naturalW;
  const h = t?.height ?? naturalH;
  const x = t?.x ?? 0;
  const y = t?.y ?? 0;
  let x0 = x;
  let y0 = y;
  let x1 = x + w;
  let y1 = y + h;
  const rot = t?.rotation ?? 0;
  if (rot) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rad = (rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
    for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]] as const) {
      const dx = px - cx;
      const dy = py - cy;
      const rx = cx + dx * cos - dy * sin;
      const ry = cy + dx * sin + dy * cos;
      x0 = Math.min(x0, rx); y0 = Math.min(y0, ry);
      x1 = Math.max(x1, rx); y1 = Math.max(y1, ry);
    }
  }
  x0 = Math.max(0, Math.floor(x0 - margin));
  y0 = Math.max(0, Math.floor(y0 - margin));
  x1 = Math.min(W, Math.ceil(x1 + margin));
  y1 = Math.min(H, Math.ceil(y1 + margin));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** True of the two kinds that hold pixels of their own — an image layer
 *  and a solid layer. They can be a clip base, a live-mask source, a mask
 *  target; an adjustment layer can be none of these. */
export const hasPixels = (layer: Layer): boolean => layer.kind === 'image' || layer.kind === 'solid';

/** Renders an image layer's pixels (transform + mask applied) onto a surface
 *  covering just that layer — and a solid layer's flat colour, over its
 *  transform's rectangle or the whole canvas. Returns null when the layer
 *  has no pixels. */
export function flattenLayer(
  layer: Layer,
  assets: AssetMap,
  platform: ComposePlatform,
  W: number,
  H: number,
): Bounded | null {
  if (layer.kind === 'solid') {
    // a number, not a full-size image: a 1×1 source of the colour, placed
    // through the same transform math as any picture
    const colour = layer.solid?.color ?? [0, 0, 0];
    const nw = layer.transform?.width ?? W;
    const nh = layer.transform?.height ?? H;
    const rect = layerRect(layer, nw, nh, W, H, effectsMargin(layer.effects));
    if (!rect) return null;
    const src = platform.createCanvas(1, 1);
    const sctx = src.getContext('2d');
    const dot = sctx.createImageData(1, 1);
    dot.data[0] = Math.round(colour[0]);
    dot.data[1] = Math.round(colour[1]);
    dot.data[2] = Math.round(colour[2]);
    dot.data[3] = 255;
    sctx.putImageData(dot, 0, 0);
    const scv = platform.createCanvas(rect.w, rect.h);
    const sctx2 = scv.getContext('2d');
    sctx2.save();
    sctx2.translate(-rect.x, -rect.y);
    drawWithTransform(sctx2, src, layer, nw, nh);
    sctx2.restore();
    // the surface is opaque where the colour landed: straight alpha of the
    // drawn dot is the colour itself
    if (layer.mask?.enabled) {
      const plane = renderMaskPlane(layer, assets, platform, rect);
      if (plane) multiplyAlpha(sctx2, plane.plane, rect.w, rect.h);
    }
    return { surf: scv, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  }
  if (layer.kind !== 'image' || !layer.imageFile) return null;
  const img = assets.get(layer.imageFile);
  if (!img) return null;
  const rect = layerRect(layer, img.width, img.height, W, H, effectsMargin(layer.effects));
  if (!rect) return null;
  const lcv = platform.createCanvas(rect.w, rect.h);
  const lctx = lcv.getContext('2d');
  lctx.save();
  lctx.translate(-rect.x, -rect.y);
  drawWithTransform(lctx, img, layer, img.width, img.height);
  lctx.restore();

  if (layer.mask?.enabled) {
    const plane = renderMaskPlane(layer, assets, platform, rect);
    if (plane) multiplyAlpha(lctx, plane.plane, rect.w, rect.h);
  }
  return { surf: lcv, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
}

export interface MaskPlane {
  /** the 8-bit reveal plane (row-major), rect-sized */
  plane: Uint8ClampedArray;
  rect: { x: number; y: number; w: number; h: number };
}

/** Renders a layer's MASK as an 8-bit reveal plane over its document-space
 *  rect (linked masks follow the layer transform; unlinked keep their own
 *  placement). Extracted (T20) so the PSD writer can emit REAL mask channels
 *  while flattenLayer keeps compositing with it. null = no enabled mask or
 *  no mask pixels. */
export function renderMaskPlane(
  layer: Layer,
  assets: AssetMap,
  platform: ComposePlatform,
  rect: { x: number; y: number; w: number; h: number },
): MaskPlane | null {
  if (!hasPixels(layer) || !layer.mask?.enabled) return null;
  const mimg = assets.get(layer.mask.file);
  if (!mimg) return null;
  const mcv = platform.createCanvas(rect.w, rect.h);
  const mctx = mcv.getContext('2d');
  mctx.save();
  mctx.translate(-rect.x, -rect.y);
  if (layer.mask.maskLinked === false && layer.mask.maskPlacement) {
    // unlinked: the mask keeps its own document-space placement
    const mp = layer.mask.maskPlacement;
    mctx.imageSmoothingEnabled = mp.width !== mimg.width || mp.height !== mimg.height;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(mimg, mp.x, mp.y, mp.width, mp.height);
  } else {
    drawWithTransform(mctx, mimg, layer, mimg.width, mimg.height);
  }
  mctx.restore();
  // white = reveal: the mask's luma plane scales the layer's alpha
  const mid = mctx.getImageData(0, 0, rect.w, rect.h).data;
  const plane = new Uint8ClampedArray(rect.w * rect.h);
  for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
    plane[p] = 0.2126 * mid[i] + 0.7152 * mid[i + 1] + 0.0722 * mid[i + 2];
  }
  return { plane, rect };
}

/** Takes a cleared W×H scratch from the pool (or builds one); release()
 *  returns it. The clear is what makes reuse safe — a fresh canvas starts
 *  transparent, so the pool must reproduce that exactly. */
function acquireScratch(fx: FlattenCtx, w: number, h: number): { surf: Surface; release(): void } {
  const pool = (fx.scratchPool ??= { idle: [] });
  const i = pool.idle.findIndex((c) => c.w === w && c.h === h);
  const surf = i >= 0 ? pool.idle.splice(i, 1)[0].surf : fx.platform.createCanvas(w, h);
  surf.getContext('2d').clearRect(0, 0, w, h);
  return { surf, release: () => { if (pool.idle.length < 8) pool.idle.push({ surf, w, h }); } };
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
  /** adjustment-mask luma planes, keyed by mask file. The image identity
   *  catches a swapped asset; a painted mask invalidates through invalidate(). */
  maskLuma?: Map<string, { img: DrawableImage; luma: Uint8ClampedArray }>;
  /** grain layers' cell planes for the region path, keyed by layer id with the
   *  adjustment and the plane they were built for. A changed layer, or
   *  invalidate(), drops them; a whole-plane render builds its own. */
  grainCells?: Map<string, { sig: string; cells: Float32Array }>;
  /** transient full-canvas scratch surfaces (masked-group isolation, mask
   *  luma reads), pooled by size: acquire clears, callers release right
   *  after their last read — memoized units NEVER ride this pool */
  scratchPool?: { idle: Array<{ surf: Surface; w: number; h: number }> };
  /** frame playback pick for animated layers (v7); absent → frame 0. The
   *  editor's live compositor and GIF export pass one; compose() doesn't,
   *  so plain renders stay deterministic on the still frame. */
  animationFrame?: (layer: Layer) => number;
  /** one-shot export mode: retain only layers referenced by another layer
   *  (`clipTo` / `maskSourceId`) so flattening a large stack never holds
   *  every layer's pixels in memory at once. */
  ephemeral?: boolean;
  sharedIds?: Set<string>;
}

/** The file an animated layer draws at the picked frame (frame 0 = the
 *  still-frame fallback every plain render uses). */
function animFileOf(layer: Layer, pick: number): string {
  const frames = layer.animation?.frames;
  if (!frames?.length) return layer.imageFile!;
  const i = Math.max(0, Math.min(frames.length - 1, pick));
  return frames[i].file ?? layer.imageFile!;
}

/** What a flattened unit actually depends on. Visibility and the layer's name
 *  are read at DRAW time (renderSubtree skips hidden layers, the panel shows
 *  names), so toggling an eye must never drop the cache — on a 773-layer
 *  document that was a 26-second freeze per click. */
function unitSignature(layer: Layer): string {
  // provenance and locks are metadata: neither changes a flatten
  return JSON.stringify(layer, (k, v) => (k === 'visible' || k === 'name' || k === 'madeBy' || k === 'touchedBy' || k === 'locked' || k === 'lockAlpha' ? undefined : v));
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
  body: Bounded;
  under: Array<{ surf: Surface; blend?: BlendMode }>;
  full: Bounded;
}

/** Flattens a layer including its effects and clipping chain (memoized).
 *  Clipping sources contribute their coverage — pixels, transform, raster
 *  mask, opacity and their own clip chains — regardless of visibility. */
function flattenWithDeps(layer: Layer, fx: FlattenCtx, depth = 0): FlatUnit | null {
  if (depth > 256) return null;
  const memoHit = fx.memo.get(layer.id);
  if (memoHit !== undefined) return memoHit;
  fx.memo.set(layer.id, null); // cycle guard; replaced below

  // animated layer: draw the picked frame's file (same transform/mask — the
  // decoder materializes every frame full-canvas, so rects never differ)
  const flat = fx.animationFrame && layer.animation
    ? flattenLayer({ ...layer, imageFile: animFileOf(layer, fx.animationFrame(layer)) }, fx.assets, fx.platform, fx.W, fx.H)
    : flattenLayer(layer, fx.assets, fx.platform, fx.W, fx.H);
  const unit = flat;
  let out: FlatUnit | null = null;
  if (unit) {
    const { surf, w, h } = unit;
    const ctx = surf.getContext('2d');
    let under: FlatUnit['under'] = [];
    if (layer.effects) {
      const id = ctx.getImageData(0, 0, w, h);
      const split = applyEffectsSplit(id.data as unknown as Uint8ClampedArray, w, h, layer.effects,
        patternPixels(layer.effects, fx));
      const im = ctx.createImageData(w, h);
      im.data.set(split.base);
      ctx.putImageData(im as never, 0, 0);
      under = split.under.map(u => {
        const s = fx.platform.createCanvas(w, h);
        const sctx = s.getContext('2d');
        const uim = sctx.createImageData(w, h);
        uim.data.set(u.buf);
        sctx.putImageData(uim as never, 0, 0);
        return { surf: s, blend: u.blend };
      });
    }
    // PS "Fill Opacity": scales the layer's own pixels AFTER the effects have
    // been computed from the full-alpha shape (a fill-opacity-0 layer keeps
    // its shadow/glow but loses its colour).
    if (layer.fillOpacity !== undefined && layer.fillOpacity < 1) {
      const plane = new Float32Array(w * h).fill(Math.max(0, layer.fillOpacity) * 255);
      multiplyAlpha(ctx, plane, w, h);
    }
    /** Samples another unit's coverage into this unit's own rect. The source
     *  is a different rectangle of the document (and may be smaller, bigger
     *  or not overlap at all), so only the overlap is read. */
    const coveragePlane = (src: Bounded, kind: 'alpha' | 'luma', opacity: number): Uint8ClampedArray => {
      const plane = new Uint8ClampedArray(w * h);
      const ix0 = Math.max(unit.x, src.x);
      const iy0 = Math.max(unit.y, src.y);
      const ix1 = Math.min(unit.x + w, src.x + src.w);
      const iy1 = Math.min(unit.y + h, src.y + src.h);
      if (ix1 <= ix0 || iy1 <= iy0) return plane; // no overlap: coverage 0
      const cw = ix1 - ix0;
      const ch = iy1 - iy0;
      const sid = src.surf.getContext('2d').getImageData(ix0 - src.x, iy0 - src.y, cw, ch).data;
      for (let yy = 0; yy < ch; yy++) {
        const row = (iy0 - unit.y + yy) * w + (ix0 - unit.x);
        for (let xx = 0; xx < cw; xx++) {
          const si = (yy * cw + xx) * 4;
          plane[row + xx] = kind === 'alpha'
            ? sid[si + 3] * opacity
            : ((0.2126 * sid[si] + 0.7152 * sid[si + 1] + 0.0722 * sid[si + 2]) * sid[si + 3]) / 255;
        }
      }
      return plane;
    };
    const maskUnit = (): void => {
      // A source with no unit has no pixel on this canvas, so it reveals
      // nothing. Skipping the gate there painted the layer UNGATED — a base
      // wholly off-canvas showed its clipped layers in full, and a region
      // render that did not contain the base did the same (a one-point probe
      // beside a clip's base read the unclipped pixel).
      const gated = (sourceId: string | undefined, kind: 'alpha' | 'luma', opacity: number): void => {
        const src = fx.byId.get(sourceId!);
        if (!src || !hasPixels(src) || src.id === layer.id) return;
        const srcUnit = flattenWithDeps(src, fx, depth + 1);
        const plane = srcUnit
          ? coveragePlane(kind === 'alpha' ? srcUnit.body : srcUnit.full, kind, opacity)
          : new Uint8ClampedArray(w * h);
        for (const u of under) multiplyAlpha(u.surf.getContext('2d'), plane, w, h);
        multiplyAlpha(ctx, plane, w, h);
      };
      if (layer.clipTo) {
        // coverage of the source (its own opacity included) scales alpha.
        // PS clips to the base's OWN pixels — its raster mask applies but
        // under-effects (outer stroke, shadow) do NOT extend the region
        // clipped layers may paint in, so measure the body, not the full
        // unit with its effect planes
        gated(layer.clipTo, 'alpha', fx.byId.get(layer.clipTo)?.opacity ?? 1);
      }
      // live mask (v4): the source's document-space premultiplied luma
      // (white = reveal) scales this layer's alpha — exact ImageData math,
      // re-evaluated on every compose so source edits flow through live
      if (layer.maskSourceId) gated(layer.maskSourceId, 'luma', 1);
    };
    maskUnit();
    let full = unit;
    if (under.length) {
      const fsurf = fx.platform.createCanvas(w, h);
      const fctx = fsurf.getContext('2d');
      for (const u of under) {
        fctx.save();
        fctx.globalCompositeOperation = u.blend ?? 'source-over';
        fctx.drawImage(u.surf, 0, 0);
        fctx.restore();
      }
      fctx.drawImage(surf, 0, 0);
      full = { surf: fsurf, x: unit.x, y: unit.y, w, h };
    }
    out = { body: unit, under, full };
  }
  if (!fx.ephemeral || fx.sharedIds?.has(layer.id)) {
    fx.memo.set(layer.id, out);
    fx.sigs.set(layer.id, unitSignature(layer));
  } else {
    fx.memo.delete(layer.id);
  }
  return out;
}

/** tree.rs's clips_fold_shape: a plain image clip child over a plain
 *  visible image base (no effects, masks or blend) — the shape psd-import
 *  flags clipFold and the render folds. */
function foldsIntoBase(layer: Layer, fx: FlattenCtx): boolean {
  return layer.clipFold === true && clipsFoldShape(layer, fx);
}

/** tree.rs's clips_fold_shape: a plain image clip child over a plain
 *  visible image base (no effects, masks or blend) — the shape psd-import
 *  flags clipFold and the render folds. */
function clipsFoldShape(layer: Layer, fx: FlattenCtx): boolean {
  if (layer.kind !== 'image' || layer.visible === false) return false;
  if (layer.effects !== undefined || layer.mask !== undefined || layer.maskSourceId !== undefined) return false;
  if ((layer.blendMode ?? 'normal') !== 'normal') return false;
  const base = fx.byId.get(layer.clipTo ?? '');
  if (!base || base.kind !== 'image' || base.visible === false || base.clipTo !== undefined) return false;
  return true;
}

/** V8's round-ties-even clamped to a byte — the mirror of main.rs's
 *  ties_even_u8_f64 (Math.round is half-up; the fold's mid-values differ). */
function tiesEvenU8(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  const f = Math.floor(v);
  const diff = v - f;
  return diff > 0.5 ? f + 1 : diff < 0.5 ? f : f % 2 === 0 ? f : f + 1;
}

/** tree.rs's fold_clip_children: each folded clip child composites over the
 *  base in premultiplied space and only the fold's straight color is
 *  adopted at the base's own alpha — the child's ink replaces the base
 *  color inside it, its own alpha and opacity consumed by the fold. The
 *  child's unit is the plain flatten (its clip multiply included — the
 *  corpus-verified shape; the same bytes tree.rs's fold reads). */
function foldClipChildren(bctx: Ctx2D, body: Bounded, base: Layer, fx: FlattenCtx): void {
  for (const layer of fx.manifest.layers) {
    if (layer.clipTo !== base.id || !foldsIntoBase(layer, fx)) continue;
    const cu = flattenWithDeps(layer, fx, 1);
    if (!cu) continue;
    const cop = (layer.opacity ?? 1) * (layer.fillOpacity ?? 1);
    const ix0 = Math.max(body.x, cu.body.x);
    const iy0 = Math.max(body.y, cu.body.y);
    const ix1 = Math.min(body.x + body.w, cu.body.x + cu.body.w);
    const iy1 = Math.min(body.y + body.h, cu.body.y + cu.body.h);
    const cw = ix1 - ix0;
    const ch = iy1 - iy0;
    if (cw <= 0 || ch <= 0) continue;
    const bid = bctx.getImageData(ix0 - body.x, iy0 - body.y, cw, ch);
    const cid = cu.body.surf.getContext('2d').getImageData(ix0 - cu.body.x, iy0 - cu.body.y, cw, ch);
    const bd = bid.data;
    const cd = cid.data;
    for (let yy = 0; yy < ch; yy++) {
      for (let xx = 0; xx < cw; xx++) {
        const i = (yy * cw + xx) * 4;
        const baRaw = bd[i + 3] / 255;
        const ca = (cd[i + 3] / 255) * cop;
        const fa = ca + (1 - ca) * baRaw;
        for (let c = 0; c < 3; c++) {
          // emit the straight byte whose canvas premultiplied form IS the
          // fold's PM byte (ties_even(fold · baRaw/fa) — tree.rs writes PM
          // directly): the composite then reads the same bytes both engines.
          // fa=0 or alpha=0 carry no ink.
          if (fa <= 0 || bd[i + 3] === 0) {
            bd[i + c] = 0;
            continue;
          }
          const pm = tiesEvenU8((ca * cd[i + c] + (1 - ca) * baRaw * bd[i + c]) * (baRaw / fa));
          bd[i + c] = Math.round((pm * 255) / bd[i + 3]);
        }
      }
    }
    bctx.putImageData(bid, ix0 - body.x, iy0 - body.y);
  }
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
  rect: RenderRect | null = null,
): void {
  if (depth > 64) return;
  for (const layer of fx.manifest.layers) {
    throwIfCancelled();
    if (layer.visible === false) continue;
    if ((layer.parentId ?? null) !== parentId) continue;
    if (layer.isGroup === true) {
      const groupOpacity = inheritedOpacity * (layer.opacity ?? 1);
      const mimg = layer.mask?.enabled ? fx.assets.get(layer.mask.file) : undefined;
      if (!mimg) {
        // pass-through: no isolation scratch — a 100% group is bit-identical
        // to the same layers ungrouped
        renderSubtree(actx, fx, layer.id, groupOpacity, depth + 1, rect);
        continue;
      }
      // masked group (v3): isolate the subtree onto a scratch surface, then
      // let the mask's luma plane scale the group's alpha (exact ImageData
      // math, same as image-layer masks). A folder mask may carry its own
      // document rect (maskPlacement) — a group has no bounds, so stretching
      // the mask to the canvas moves every edge of it.
      const scratch = acquireScratch(fx, fx.W, fx.H);
      const sctx = scratch.surf.getContext('2d');
      renderSubtree(sctx, fx, layer.id, 1, depth + 1, rect);
      const mcv = acquireScratch(fx, fx.W, fx.H);
      const mctx = mcv.surf.getContext('2d');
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
      actx.drawImage(scratch.surf, 0, 0);
      actx.restore();
      mcv.release();
      scratch.release();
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
        if (src && hasPixels(src)) {
          const srcUnit = flattenWithDeps(src, fx, depth + 1);
          if (srcUnit) {
            // scatter the source's alpha into a document-space plane
            const sid = srcUnit.full.surf.getContext('2d').getImageData(0, 0, srcUnit.full.w, srcUnit.full.h).data;
            const srcOpacity = src.opacity ?? 1;
            clip = new Uint8ClampedArray(fx.W * fx.H);
            for (let yy = 0; yy < srcUnit.full.h; yy++) {
              const row = (srcUnit.full.y + yy) * fx.W + srcUnit.full.x;
              for (let xx = 0; xx < srcUnit.full.w; xx++) {
                clip[row + xx] = sid[(yy * srcUnit.full.w + xx) * 4 + 3] * srcOpacity;
              }
            }
          }
        }
      }
      const docLinear = fx.manifest.canvas.linear === true;
      const docGray = fx.manifest.canvas.gray === true;
      const adjMode = layer.blendMode ?? 'normal';
      if (!CUSTOM_BLEND.has(adjMode) && (BLEND_TO_GCO[adjMode] ?? 'source-over') === 'source-over') {
        if (eff === (layer.opacity ?? 1)) {
          applyAdjustmentLayer(actx, layer, fx, fx.W, fx.H, clip, docLinear, docGray, rect);
        } else {
          // group opacity scales the adjustment strength
          const scaled: Layer = { ...layer, opacity: eff };
          applyAdjustmentLayer(actx, scaled, fx, fx.W, fx.H, clip, docLinear, docGray, rect);
        }
        continue;
      }
      // blended adjustment (PS): adjust a snapshot of the current backdrop,
      // then composite it back through the shared blend paths — opacity
      // doubles as the adjustment strength, so it bakes into the snapshot
      const adjusted = fx.platform.createCanvas(fx.W, fx.H);
      const adjctx = adjusted.getContext('2d');
      adjctx.drawImage(actx.canvas, 0, 0);
      applyAdjustmentLayer(adjctx, layer, fx, fx.W, fx.H, clip, docLinear, docGray, rect);
      if (CUSTOM_BLEND.has(adjMode)) {
        blendCustom(actx, { surf: adjusted, x: 0, y: 0, w: fx.W, h: fx.H }, adjMode, eff);
      } else {
        actx.save();
        actx.globalAlpha = eff;
        actx.globalCompositeOperation = BLEND_TO_GCO[adjMode];
        actx.drawImage(adjusted, 0, 0);
        actx.restore();
      }
      continue;
    }
    // a folded clip child rides in its base's source (clipFold) — it never
    // paints as a layer of its own (tree.rs render_subtree's skip)
    if (foldsIntoBase(layer, fx)) continue;
    const flat = flattenWithDeps(layer, fx, depth);
    if (!flat) continue;
    // fold its children onto a COPY: the memoized body is also read un-folded
    // for clip coverage (alpha-only) and live-mask luma (folded colors would
    // leak in — tree.rs folds a fresh unit per render too). The copy is a
    // PRIVATE canvas, never the pooled scratch: a released scratch is reused
    // (and re-folded) by later layers while this drawImage is still pending
    // on it — the deferred raster would read THEIR ink (@napi-rs/canvas
    // reads the surface's bytes at rasterization, not at draw call time).
    let bodyDraw = flat.body;
    let foldedSurf: Surface | null = null;
    if (fx.manifest.layers.some((l) => l.clipTo === layer.id && foldsIntoBase(l, fx))) {
      const surf = fx.platform.createCanvas(flat.body.w, flat.body.h);
      const sctx = surf.getContext('2d');
      sctx.drawImage(flat.body.surf, 0, 0);
      foldClipChildren(sctx, flat.body, layer, fx);
      bodyDraw = { surf, x: flat.body.x, y: flat.body.y, w: flat.body.w, h: flat.body.h };
      foldedSurf = surf;
    }
    const alpha = inheritedOpacity * (layer.opacity ?? 1);
    const mode = layer.blendMode ?? 'normal';
    // under-effects blend against the document backdrop with their own modes
    // (a screen glow lightens what sits below the layer)
    for (const u of flat.under) {
      actx.save();
      actx.globalAlpha = alpha;
      actx.globalCompositeOperation = u.blend ?? 'source-over';
      actx.drawImage(u.surf, flat.body.x, flat.body.y);
      actx.restore();
    }
    if (layer.blendIf && (layer.blendIf.this || layer.blendIf.under)) {
      if (mode === 'hue' || mode === 'saturation' || mode === 'color' || mode === 'luminosity') {
        throw new Error(`blend-if: the ${mode} mode is non-separable — switch to a separable mode`);
      }
      blendIfCustom(actx, bodyDraw, mode, alpha, layer.blendIf);
      continue;
    }
    if (layer.text && !layer.effects && (mode !== 'normal' || alpha < 1) && !TEXT_GAMMA_SKIP.has(mode)) {
      blendTextGamma(actx, bodyDraw, mode, alpha);
      continue;
    }
    if (CUSTOM_BLEND.has(mode)) {
      blendCustom(actx, bodyDraw, mode, alpha);
      continue;
    }
    actx.save();
    actx.globalAlpha = alpha;
    actx.globalCompositeOperation = BLEND_TO_GCO[mode];
    actx.drawImage(bodyDraw.surf, bodyDraw.x, bodyDraw.y);
    actx.restore();
  }
}

/** grain's cell plane for the whole canvas, kept per layer for the region path
 *  and rebuilt when the adjustment or the plane changes (src/adjustments.ts,
 *  `grainCellPlane` — the same sequence a whole-plane render runs). */
function grainPlaneFor(fx: FlattenCtx, layer: Layer, W: number, H: number): Float32Array {
  const adj = layer.adjustment as Extract<Adjustment, { type: 'grain' }>;
  const sig = `${adj.seed ?? 1}|${adj.size}|${adj.amount}|${W}x${H}`;
  const kept = fx.grainCells?.get(layer.id);
  if (kept && kept.sig === sig) return kept.cells;
  const cells = grainCellPlane(adj, W, H);
  if (!fx.grainCells) fx.grainCells = new Map();
  fx.grainCells.set(layer.id, { sig, cells });
  return cells;
}

/** Applies an adjustment layer to the accumulator in place (strength =
 *  layer opacity × mask luma, alpha untouched). Shared by both targets. */
export function applyAdjustmentLayer(
  actx: Ctx2D,
  layer: Layer,
  fx: FlattenCtx,
  W: number,
  H: number,
  /** clip-mask coverage (0..255 per pixel) — PS clips an adjustment to its
   *  base layer's pixels, which scales the strength exactly like a mask */
  clipCoverage?: Uint8ClampedArray | null,
  /** the document's samples are linear (32-bit import) */
  linear = false,
  /** the document is GRAYSCALE (its samples live in the gray working space) */
  gray = false,
  rect?: RenderRect | null,
): void {
  if (layer.kind !== 'adjustment' || !layer.adjustment) return;
  const opacity = layer.opacity ?? 1;
  const rx = rect?.x ?? 0;
  const ry = rect?.y ?? 0;
  const rw = rect?.w ?? W;
  const rh = rect?.h ?? H;
  const snapshot = actx.getImageData(rx, ry, rw, rh);
  const orig = new Uint8ClampedArray(snapshot.data);
  // a rect tells the kernel where it sits in the plane (PlanePlace); grain
  // reads a cell plane built once per layer instead of running its seeded
  // sequence out on every repaint
  let place: PlanePlace | null = null;
  if (rect) {
    place = { x: rx, y: ry, W, H };
    if (layer.adjustment.type === 'grain') place.grainCells = grainPlaneFor(fx, layer, W, H);
  }
  applyAdjustment(snapshot.data, layer.adjustment, 1, rw, rh, linear, gray, place);

  // Strength per pixel = layer opacity × mask luma. The mix happens in
  // ImageData and is put back directly: routing it through canvas
  // source-over compositing would fatten soft edges (α_out = α + α·(1−α)),
  // violating "adjustments remap color only — alpha is never touched".
  let maskLuma: Uint8ClampedArray | null = null;
  if (layer.mask?.enabled) {
    const mimg = fx.assets.get(layer.mask.file);
    if (mimg) {
      const cached = fx.maskLuma?.get(layer.mask.file);
      let fullLuma: Uint8ClampedArray;
      if (cached && cached.img === mimg) {
        fullLuma = cached.luma;
      } else {
        const mcv = acquireScratch(fx, W, H);
        const mctx = mcv.surf.getContext('2d');
        mctx.imageSmoothingEnabled = mimg.width !== W || mimg.height !== H; // stretch = resample
        mctx.imageSmoothingQuality = 'high';
        mctx.drawImage(mimg, 0, 0, W, H); // stretch to canvas
        fullLuma = lumaPlane(mctx.getImageData(0, 0, W, H).data);
        mcv.release();
        if (!fx.maskLuma) fx.maskLuma = new Map();
        fx.maskLuma.set(layer.mask.file, { img: mimg, luma: fullLuma });
      }
      if (rect) {
        // the mask's luma is a full-canvas plane; slice the rect out of it
        maskLuma = new Uint8ClampedArray(rw * rh);
        for (let y = 0; y < rh; y++) {
          maskLuma.set(fullLuma.subarray((ry + y) * W + rx, (ry + y) * W + rx + rw), y * rw);
        }
      } else {
        maskLuma = fullLuma;
      }
    }
  }

  const d = snapshot.data;
  const clip = clipCoverage ?? null;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const cp = clip ? clip[(ry + Math.floor(p / rw)) * W + rx + (p % rw)] : 255;
    const s = opacity * (maskLuma ? maskLuma[p] / 255 : 1) * (cp / 255);
    if (s >= 1) continue; // full-strength pixel already holds the adjusted color
    for (let ch = 0; ch < 3; ch++) d[i + ch] = orig[i + ch] + (d[i + ch] - orig[i + ch]) * s;
  }
  actx.putImageData(snapshot, rx, ry);
}

/** Tree renderer: the shared compositing walk (groups, clipping, effects,
 *  adjustments) over a persistent flatten cache. compose() uses a fresh
 *  instance; the editor's live compositor reuses one and invalidates
 *  targeted layers. */
/** The adjustments a rect can be evaluated on alone. Most are pure per-pixel:
 *  each pixel from its own value, whatever the plane's size or the pixel's
 *  place in it. Five count from the plane's origin and size — the vignettes,
 *  dither, scanlines, grain — and take a rect because applyAdjustmentLayer
 *  hands the kernel the rect's place in the plane (PlanePlace): they answer
 *  for the pixel's true place, as a full render would. What is left out
 *  reads its neighbours (the blurs, bloom, sharpen, the denoisers,
 *  camera-raw's shadows), is built from the whole plane's statistics
 *  (camera-raw), takes a whole cell's mean (halftone), or is one seeded
 *  sequence over the pixels with no way to resume it at a corner (add-noise)
 *  — on a rect alone it answers for a picture the size of the rect, and a
 *  stroke under it showed those bytes until the next full recompose. A type
 *  not named here keeps the full canvas: a new one is slow before it is wrong.
 *  test/compose-region.test.ts holds this list against every type there is. */
const RECT_ADJUSTMENT_TYPES: ReadonlySet<Adjustment['type']> = new Set<Adjustment['type']>([
  'black-white', 'brightness-contrast', 'calibration', 'channel-mixer', 'color-balance', 'curves',
  'defringe', 'exposure', 'gradient-map', 'hue-saturation', 'invert', 'levels', 'photo-filter',
  'posterize', 'selective-color', 'threshold', 'tonal-contrast', 'vibrance',
  'dither', 'grain', 'lens-vignette', 'scanlines', 'vignette',
]);
/** The region path is only correct for an adjustment a rect can be evaluated
 *  on alone, with no clip and normal blending; everything else keeps the full
 *  canvas. Masked adjustments take the region path too: their mask luma is a
 *  full-canvas plane, sliced to the rect before the strength mix. */
function needsFullCanvasRender(manifest: Manifest): boolean {
  for (const layer of manifest.layers) {
    if (layer.visible === false) continue;
    if (layer.isGroup === true && layer.mask?.enabled) return true;
    if (layer.kind !== 'adjustment' || !layer.adjustment) continue;
    if ((layer.blendMode ?? 'normal') !== 'normal') return true;
    if (layer.clipTo) return true;
    if (!RECT_ADJUSTMENT_TYPES.has(layer.adjustment.type)) return true;
  }
  return false;
}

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
  private regionBlocked: boolean;

  constructor(manifest: Manifest, assets: AssetMap, platform: ComposePlatform, opts?: { animationFrame?: (layer: Layer) => number; ephemeral?: boolean }) {
    let sharedIds: Set<string> | undefined;
    if (opts?.ephemeral) {
      sharedIds = new Set<string>();
      for (const l of manifest.layers) {
        if (l.clipTo) sharedIds.add(l.clipTo);
        if (l.maskSourceId) sharedIds.add(l.maskSourceId);
      }
    }
    this.fx = {
      manifest,
      assets,
      platform,
      W: manifest.canvas.width,
      H: manifest.canvas.height,
      byId: new Map(manifest.layers.map((l) => [l.id, l])),
      memo: new Map(),
      sigs: new Map(),
      animationFrame: opts?.animationFrame,
      ephemeral: opts?.ephemeral,
      sharedIds,
    };
    this.clipDependents = clipDepsOf(manifest);
    this.regionBlocked = needsFullCanvasRender(manifest);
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
    this.regionBlocked = needsFullCanvasRender(manifest);
    this.fx.assets = assets;
    this.fx.byId = new Map(manifest.layers.map((l) => [l.id, l]));
    this.clipDependents = clipDepsOf(manifest);
    return true;
  }

  /** The layer's fully flattened unit in its tight document-space rect (no
   *  full-canvas allocation) — for streaming exporters that trim directly. */
  flattenedUnitTight(layerId: string): { surf: Surface; x: number; y: number; w: number; h: number } | null {
    const layer = this.fx.byId.get(layerId);
    if (!layer) return null;
    const unit = flattenWithDeps(layer, this.fx)?.full;
    if (!unit) return null;
    return { surf: unit.surf, x: unit.x, y: unit.y, w: unit.w, h: unit.h };
  }

  /** The layer's fully flattened unit (effects, clip chain, mask applied) —
   *  the pre-blended pixels an exporter writes out. Document-sized, because
   *  the PSD writer measures ink bounds in document coordinates. */
  flattenedUnit(layerId: string): Surface | null {
    const layer = this.fx.byId.get(layerId);
    if (!layer) return null;
    const unit = flattenWithDeps(layer, this.fx)?.full;
    if (!unit) return null;
    const { W, H } = this.fx;
    if (unit.x === 0 && unit.y === 0 && unit.w === W && unit.h === H) return unit.surf;
    const full = this.fx.platform.createCanvas(W, H);
    full.getContext('2d').drawImage(unit.surf, unit.x, unit.y);
    return full;
  }

  /** Drops flatten caches for a layer, its ancestors and its clip targets. */
  invalidate(layerId?: string): void {
    if (layerId === undefined) {
      this.fx.memo.clear();
      this.fx.sigs.clear();
      this.fx.maskLuma?.clear();
      this.fx.grainCells?.clear();
      return;
    }
    const visited = new Set<string>();
    const kill = (id: string, depth = 0): void => {
      if (depth > 64 || visited.has(id)) return;
      visited.add(id);
      this.fx.memo.delete(id);
      this.fx.sigs.delete(id);
      const layer = this.fx.byId.get(id);
      if (layer?.mask) this.fx.maskLuma?.delete(layer.mask.file);
      this.fx.grainCells?.delete(id);
      if (layer?.parentId) kill(layer.parentId, depth + 1);
      if (layer?.clipTo) kill(layer.clipTo, depth + 1);
      const deps = this.clipDependents.get(id);
      if (deps) for (const d of deps) kill(d, depth + 1);
    };
    kill(layerId);
  }

  /** Repaints the whole canvas, or only `rect` when every visible layer can
   *  be evaluated region-wise. Returns whether the region path was used;
   *  a fallback clears and repaints the full canvas itself. */
  renderTo(actx: Ctx2D, rect?: RenderRect): boolean {
    if (rect && !this.regionBlocked) {
      actx.save();
      actx.beginPath();
      actx.rect(rect.x, rect.y, rect.w, rect.h);
      actx.clip();
      renderSubtree(actx, this.fx, null, 1, 0, rect);
      actx.restore();
      return true;
    }
    if (rect) actx.clearRect(0, 0, this.fx.W, this.fx.H);
    renderSubtree(actx, this.fx, null, 1);
    return false;
  }

  /** Bytes held by the flatten cache — the floor the asset LRU can evict
   *  down to (a memoized layer re-renders without its source bitmap). */
  memoBytes(): number {
    let bytes = 0;
    for (const unit of this.fx.memo.values()) {
      if (!unit) continue;
      bytes += unit.body.w * unit.body.h * 4;
      for (const u of unit.under) bytes += unit.body.w * unit.body.h * 4;
    }
    return bytes;
  }

  /** Layer ids whose flatten units are cached. */
  memoizedIds(): Set<string> {
    const ids = new Set<string>();
    for (const [id, unit] of this.fx.memo) if (unit) ids.add(id);
    return ids;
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
  // the spot-channel overprint: each inked spot paints its display color at
  // the ink's density over the composite (PS's spot preview; photocraft
  // #10276). Density = the spot PNG's gray; color absence = unpainted.
  for (const spot of manifest.spotChannels ?? []) {
    if (!spot.color) continue; // a colorless spot is preserved data only
    const img = assets.get(spot.file);
    if (!img) continue;
    const scv = platform.createCanvas(img.width, img.height);
    const sctx = scv.getContext('2d');
    sctx.drawImage(img as never, 0, 0);
    const sp = sctx.getImageData(0, 0, img.width, img.height).data;
    const d = actx.getImageData(0, 0, W, H);
    const b = d.data;
    for (let y = 0; y < H; y++) {
      const sy = Math.min(img.height - 1, y);
      for (let x = 0; x < W; x++) {
        const sx = Math.min(img.width - 1, x);
        const dens = sp[(sy * img.width + sx) * 4] / 255;
        if (dens <= 0) continue;
        const o = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          b[o + ch] = b[o + ch] * (1 - dens) + spot.color[ch] * dens;
        }
      }
    }
    actx.putImageData(d as never, 0, 0);
  }
  return acc;
}
