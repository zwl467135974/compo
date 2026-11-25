/**
 * Render views — what the agent is allowed to look at (the iteration list's
 * 3.1). A rect at a scale, a layer subset, a mask or an alpha channel as
 * grey: the crop-and-zoom a person does with the navigator and Alt+click,
 * as one call that answers with pixels.
 *
 * A rect is composed directly at the region's size when every input is
 * per-pixel (regionShiftExact) — the same region-shifted walk the probe
 * uses, so the crop is exact and costs only its own pixels. Spatial kernels
 * (adjustments, effects), deep pixels and timelines fall back to the full
 * render and a crop.
 */
import { resolve } from 'node:path';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { compose } from './compose.js';
import { hasTransparency, rescale } from './image-reply.js';
import { regionShiftExact, shiftLayer } from './probe.js';
import { preloadAssetsDeep, renderProjectCanvas } from './render.js';
import type { Layer, Manifest } from './types.js';
import type { LoadedProject } from './loader.js';

export interface RenderView {
  /** document-space crop; default the whole canvas */
  rect?: { x: number; y: number; w: number; h: number };
  /** output px per document px, (0, 16]; 1 by default. At 1 and above
   *  pixels stay crisp (nearest); below 1 the downscale averages */
  scale?: number;
  /** render only these layers, solo semantics: a named group brings its
   *  children; a clip base or live-mask source outside the set is not
   *  applied. Default: the whole stack */
  layers?: string[];
  /** 'composite' (default); 'mask' — the one named layer's mask as grey,
   *  white = revealed; 'alpha' — its own transparency as grey */
  channel?: 'composite' | 'mask' | 'alpha';
  /** what shows through transparent pixels. 'checker' (default): the view
   *  is composited over a two-grey checkerboard, the way an editor shows a
   *  layer — what a person sees is what the composite contributes, and an
   *  edge pixel of alpha 1..3/255 (whose stored colour 8-bit quantization
   *  can make garish) reads as the nothing it is. 'none' keeps the raw
   *  straight-alpha pixels; 'white' | 'black' | 'grey' flatten over a colour */
  backdrop?: 'none' | 'checker' | 'white' | 'black' | 'grey';
}

export interface RenderViewResult {
  canvas: Canvas;
  /** the rect actually rendered (integer, inside the canvas) */
  rect: { x: number; y: number; w: number; h: number };
  scale: number;
  /** the layers that were rendered, bottom to top */
  layers: string[];
  /** 'region': composed at the region's size; 'full': cropped from a full
   *  render; 'plane': a mask or alpha plane */
  path: 'region' | 'full' | 'plane';
  /** the backdrop actually composited under transparent pixels ('none'
   *  when the view is opaque or asked for raw pixels) */
  backdrop: 'none' | 'checker' | 'white' | 'black' | 'grey';
}

const platform = { createCanvas };

/** The manifest reduced to the named layers and whatever sits inside named
 *  groups, in stack order. A named layer is shown whatever its eye icon —
 *  "look at this layer" is the request, and a hidden reference photo under a
 *  painting is the usual case (the compositor skips hidden layers). A layer
 *  whose group is not in the set is promoted to the root. */
function subsetManifest(m: Manifest, ids: Set<string>): Manifest {
  const kept = new Set<string>();
  for (const l of m.layers) {
    const named = ids.has(l.id);
    const follows = !named && l.parentId !== undefined && kept.has(l.parentId); // what sits inside a named group
    if (!named && !follows) continue;
    kept.add(l.id);
  }
  const layers = m.layers.filter((l) => kept.has(l.id)).map((l): Layer => {
    let out: Layer = ids.has(l.id) && l.visible === false ? { ...l, visible: true } : l;
    if (out.parentId && !kept.has(out.parentId)) {
      const { parentId: _drop, ...rest } = out;
      out = rest as Layer;
    }
    return out;
  });
  return { ...m, layers };
}

/** A document-sized grey plane: the layer's mask, or its own alpha. The
 *  placements are the compositor's (compose.ts renderMaskPlane): a linked
 *  mask lies on the layer's rect — its transform, or the raster's own size
 *  at the origin — an unlinked one on its placement. */
async function greyPlane(project: LoadedProject, layer: Layer, channel: 'mask' | 'alpha'): Promise<Canvas> {
  if (layer.transform?.rotation) throw new Error(`render view: the channel view of "${layer.id}" refuses a rotated layer (rotation must be 0)`);
  const cw = project.manifest.canvas.width;
  const ch = project.manifest.canvas.height;
  const file = channel === 'mask' ? layer.mask?.file : layer.imageFile;
  if (!file) {
    throw new Error(channel === 'mask'
      ? `render view: layer "${layer.id}" has no mask`
      : `render view: layer "${layer.id}" has no pixels — "alpha" needs an image layer`);
  }
  const img = await loadImage(resolve(project.root, file));
  const t = layer.transform;
  const p = layer.mask?.maskLinked === false ? layer.mask.maskPlacement : undefined;
  const rect: [number, number, number, number] = channel === 'mask' && p
    ? [p.x, p.y, p.width, p.height]
    : [t?.x ?? 0, t?.y ?? 0, t?.width ?? img.width, t?.height ?? img.height];
  const cv = createCanvas(cw, ch);
  const cx = cv.getContext('2d');
  cx.imageSmoothingEnabled = rect[2] !== img.width || rect[3] !== img.height;
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(img, ...rect);
  // a mask file may keep its black transparent — the compositor reads the
  // premultiplied luma either way; the plane a person looks at is opaque grey
  const d = cx.getImageData(0, 0, cw, ch);
  for (let i = 0; i < d.data.length; i += 4) {
    if (channel === 'alpha') d.data[i] = d.data[i + 1] = d.data[i + 2] = d.data[i + 3];
    d.data[i + 3] = 255;
  }
  cx.putImageData(d, 0, 0);
  return cv;
}

/** The named layers alone, composed at document size over nothing — the
 *  `layers` view's semantics (a named group brings what sits inside it, a
 *  named layer shows whatever its eye icon), with only their own files
 *  decoded. The cone preview of `applyOps` renders through here. */
export async function renderSubset(project: LoadedProject, ids: string[]): Promise<{ canvas: Canvas; layers: string[] }> {
  const m = project.manifest;
  for (const id of ids) if (!m.layers.some((l) => l.id === id)) throw new Error(`render view: no layer with id "${id}"`);
  const sub = ids.length ? subsetManifest(m, new Set(ids)) : m;
  const scoped: LoadedProject = sub === m ? project : { ...project, manifest: sub };
  return { canvas: await renderProjectCanvas(scoped), layers: sub.layers.map((l) => l.id) };
}

export async function renderViewCanvas(project: LoadedProject, view: RenderView = {}): Promise<RenderViewResult> {
  const m = project.manifest;
  const cw = m.canvas.width;
  const ch = m.canvas.height;
  const channel = view.channel ?? 'composite';
  const ids = view.layers ?? [];
  for (const id of ids) if (!m.layers.some((l) => l.id === id)) throw new Error(`render view: no layer with id "${id}"`);
  if (channel !== 'composite' && ids.length !== 1) {
    throw new Error(`render view: channel "${channel}" takes exactly one layer in \`layers\` (got ${ids.length})`);
  }
  const ask = view.rect ?? { x: 0, y: 0, w: cw, h: ch };
  if (![ask.x, ask.y, ask.w, ask.h].every((n) => Number.isFinite(n)) || ask.w <= 0 || ask.h <= 0) {
    throw new Error('render view: rect is { x, y, w, h } with w and h above 0');
  }
  const x0 = Math.max(0, Math.floor(ask.x));
  const y0 = Math.max(0, Math.floor(ask.y));
  const x1 = Math.min(cw, Math.ceil(ask.x + ask.w));
  const y1 = Math.min(ch, Math.ceil(ask.y + ask.h));
  if (x1 <= x0 || y1 <= y0) throw new Error(`render view: the rect [${ask.x}, ${ask.y}, ${ask.w}, ${ask.h}] lies outside the ${cw}×${ch} canvas`);
  const rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const scale = view.scale ?? 1;
  if (!(scale > 0) || scale > 16) throw new Error('render view: scale must be above 0 and at most 16');

  const sub = ids.length && channel === 'composite' ? subsetManifest(m, new Set(ids)) : m;
  const layers = (channel === 'composite' ? sub.layers.map((l) => l.id) : ids);
  let base: Canvas;
  let path: RenderViewResult['path'];
  if (channel !== 'composite') {
    const layer = m.layers.find((l) => l.id === ids[0]) as Layer;
    base = createCanvas(rect.w, rect.h);
    base.getContext('2d').drawImage(await greyPlane(project, layer, channel), rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    path = 'plane';
  } else {
    const scoped: LoadedProject = sub === m ? project : { ...project, manifest: sub };
    const { assets, deepAssets } = await preloadAssetsDeep(project);
    if (!m.timeline && deepAssets.size === 0 && regionShiftExact(sub)) {
      const region: Manifest = {
        ...sub,
        canvas: { width: rect.w, height: rect.h },
        layers: sub.layers.map((l) => shiftLayer(l, rect.x, rect.y)),
      };
      base = compose(region, assets, platform) as Canvas;
      path = 'region';
    } else {
      const full = await renderProjectCanvas(scoped);
      base = createCanvas(rect.w, rect.h);
      base.getContext('2d').drawImage(full, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
      path = 'full';
    }
  }
  // what a person sees is what the composite contributes: transparent pixels
  // go over a backdrop unless the raw pixels were asked for
  const backdrop = view.backdrop ?? 'checker';
  const shown = backdrop !== 'none' && hasTransparency(base) ? overBackdrop(base, backdrop) : base;
  // a zoom is a look at the pixels, not a resample of them; a reduction averages
  const canvas = scale === 1 ? shown : rescale(shown, rect.w * scale, rect.h * scale, scale < 1);
  return { canvas, rect, scale, layers, path, backdrop: shown === base ? 'none' : backdrop };
}

const CHECKER = ['#6e6e6e', '#969696'];
const FLAT = { white: '#ffffff', black: '#000000', grey: '#808080' } as const;

/** the canvas composited over a two-grey checkerboard (8px cells, as the
 *  receipts' thumbnails) or a flat colour — opaque */
function overBackdrop(src: Canvas, backdrop: 'checker' | 'white' | 'black' | 'grey'): Canvas {
  const out = createCanvas(src.width, src.height);
  const ox = out.getContext('2d');
  if (backdrop === 'checker') {
    for (let y = 0, j = 0; y < src.height; y += 8, j++) {
      for (let x = 0, i = 0; x < src.width; x += 8, i++) {
        ox.fillStyle = CHECKER[(i + j) & 1];
        ox.fillRect(x, y, 8, 8);
      }
    }
  } else {
    ox.fillStyle = FLAT[backdrop];
    ox.fillRect(0, 0, src.width, src.height);
  }
  ox.drawImage(src, 0, 0);
  return out;
}
