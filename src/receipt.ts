/**
 * Receipts — what a batch did to each layer it touched. The portrait line's
 * first colouring pass shipped a mask that revealed 94% of the head while
 * applyOps answered with a count: a mutation's reply has to carry the
 * result. The numbers read the layer's own raster and mask (exact, in
 * raster space); the ASCII map prints a reveal so a terminal can see its
 * shape; the thumbnail is the layer's visible pixels over grey, as MCP
 * image content.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage, type Canvas, type ImageData } from '@napi-rs/canvas';
import type { Layer, Manifest } from './types.js';

export interface Box { x: number; y: number; w: number; h: number }

export interface MaskReceipt {
  file: string;
  width: number;
  height: number;
  /** 'layer' when the mask raster is the layer's own size, 'document' when it is the canvas's */
  space: 'layer' | 'document';
  /** mean luma / 255 — the share of the raster the mask reveals */
  reveal: number;
  /** bounds of luma > 127, null when nothing is revealed */
  bbox: Box | null;
  /** the reveal as rows of ' .:-=+*#%@' (clear → dense), top row first */
  ascii?: string[];
}

export interface LayerReceipt {
  id: string;
  kind: 'image' | 'adjustment' | 'solid' | 'group';
  name?: string;
  adjustment?: string;
  /** solid layers: the flat colour, 0..255 */
  solid?: { color: [number, number, number] };
  /** group layers: direct children */
  children?: number;
  /** raster size in px */
  width?: number;
  height?: number;
  /** set when the pixels have no canvas decoder here (EXR / HDR / DPX) */
  pixels?: 'undecodable';
  /** raster space: bounds of alpha > 0, null when the raster is empty */
  bbox?: Box | null;
  /** share of the raster with alpha > 127 */
  coverage?: number;
  /** alpha-weighted mean colour */
  mean?: [number, number, number];
  /** the same bbox in document space (absent when the layer is rotated) */
  doc?: Box;
  mask?: MaskReceipt;
  /** base64 PNG of the visible pixels over grey, ≤ 128 px a side */
  thumb?: string;
  /** provenance: who made the layer and who has written to it (absent when never stamped) */
  madeBy?: 'owner' | 'agent';
  touchedBy?: Array<'owner' | 'agent'>;
}

/** Every file under `dir`, keyed by its path with `prefix` in front → "mtime-ns:size". */
export function stampTree(dir: string, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (abs: string, rel: string): void => {
    for (const name of readdirSync(abs)) {
      const a = join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = statSync(a, { bigint: true });
      if (st.isDirectory()) walk(a, r);
      else out.set(r, `${st.mtimeMs}:${st.size}`);
    }
  };
  if (existsSync(dir)) walk(dir, prefix);
  return out;
}

/** Files a batch wrote or created: new keys, or a stamp that moved. */
export function writtenBetween(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [rel, stamp] of after) if (before.get(rel) !== stamp) out.push(rel);
  return out;
}

const RAMP = ' .:-=+*#%@';

/** A 0..1 field as text, block-averaged. Character cells are about twice as
 *  tall as they are wide, so the rows are halved to keep the proportions. */
export function asciiMap(at: (i: number) => number, w: number, h: number, cols = 32): string[] {
  const rows = Math.max(1, Math.round((cols * h) / w / 2));
  const out: string[] = [];
  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor((r * h) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * h) / rows));
    let line = '';
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * w) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * w) / cols));
      let sum = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sum += at(y * w + x); n++; }
      line += RAMP[Math.min(RAMP.length - 1, Math.round((sum / n) * (RAMP.length - 1)))];
    }
    out.push(line);
  }
  return out;
}

const round = (v: number, d = 3): number => Math.round(v * 10 ** d) / 10 ** d;

/** bounds and share of a 0..255 plane above `threshold` */
function bounds(d: Uint8ClampedArray, w: number, h: number, channel: number, threshold: number): { box: Box | null; share: number } {
  let minX = w, minY = h, maxX = -1, maxY = -1, on = 0;
  for (let y = 0, i = channel; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (d[i] > threshold) {
        on++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    box: maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
    share: w * h ? on / (w * h) : 0,
  };
}

type CanvasLike = Canvas;

/** a canvas's content scaled into a small ImageData */
function scaled(src: CanvasLike, tw: number, th: number): ImageData {
  const cv = createCanvas(tw, th);
  const cx = cv.getContext('2d');
  cx.drawImage(src as never, 0, 0, tw, th);
  return cx.getImageData(0, 0, tw, th);
}

/** the layer's visible pixels (alpha × mask luma) over mid-grey, ≤ 128 px a side.
 *  A document-space mask is stretched onto the raster: a sketch of the
 *  reveal, the numbers above are the exact ones. */
function thumbnail(pixels: CanvasLike, pw: number, ph: number, mask: CanvasLike | null, mw: number, mh: number): string {
  const s = 128 / Math.max(pw, ph);
  const tw = Math.max(1, Math.round(pw * s));
  const th = Math.max(1, Math.round(ph * s));
  const pd = scaled(pixels, tw, th).data;
  const md = mask ? scaled(mask, tw, th).data : null;
  const out = createCanvas(tw, th);
  const ox = out.getContext('2d');
  const od = ox.createImageData(tw, th);
  for (let i = 0, p = 0; i < pd.length; i += 4, p++) {
    const a = (pd[i + 3] / 255) * (md ? md[i] / 255 : 1);
    // a checker of two greys so "transparent" reads as transparent
    const tile = (((p % tw) >> 3) + (Math.floor(p / tw) >> 3)) & 1;
    const bg = tile ? 150 : 110;
    od.data[i] = pd[i] * a + bg * (1 - a);
    od.data[i + 1] = pd[i + 1] * a + bg * (1 - a);
    od.data[i + 2] = pd[i + 2] * a + bg * (1 - a);
    od.data[i + 3] = 255;
  }
  ox.putImageData(od, 0, 0);
  return out.toBuffer('image/png').toString('base64');
}

export interface ReceiptOptions {
  /** project-relative files the batch wrote — only those layers get a map or a thumbnail */
  written?: Iterable<string>;
  /** ASCII maps to attach (default 4, 0 = none) */
  maps?: number;
  /** thumbnails to attach (default 4, 0 = none) */
  thumbs?: number;
}

async function one(root: string, manifest: Manifest, layer: Layer, written: Set<string>, maps: () => boolean, thumbs: () => boolean): Promise<LayerReceipt> {
  const r: LayerReceipt = { id: layer.id, kind: layer.isGroup ? 'group' : layer.kind };
  if (layer.name) r.name = layer.name;
  if (r.kind === 'group') {
    r.children = manifest.layers.filter((l) => l.parentId === layer.id).length;
    return r;
  }
  if (layer.adjustment) r.adjustment = layer.adjustment.type;
  if (layer.madeBy !== undefined) r.madeBy = layer.madeBy;
  if (layer.touchedBy) r.touchedBy = [...layer.touchedBy];

  let pixels: CanvasLike | null = null;
  let pw = 0, ph = 0;
  if (layer.kind === 'solid') {
    // no raster to read: the numbers are the colour and the rectangle it covers
    const colour = layer.solid?.color ?? [0, 0, 0];
    r.solid = { color: [colour[0], colour[1], colour[2]] };
    const t = layer.transform;
    pw = Math.round(t?.width ?? manifest.canvas.width);
    ph = Math.round(t?.height ?? manifest.canvas.height);
    r.width = pw;
    r.height = ph;
    r.bbox = { x: 0, y: 0, w: pw, h: ph };
    r.coverage = 1;
    r.mean = [round(colour[0], 1), round(colour[1], 1), round(colour[2], 1)];
    r.doc = { x: round(t?.x ?? 0, 1), y: round(t?.y ?? 0, 1), w: pw, h: ph };
    // a 1×1 swatch stands in for the raster a thumbnail would scale
    pixels = createCanvas(1, 1);
    const cx = pixels.getContext('2d');
    const dot = cx.createImageData(1, 1);
    dot.data[0] = Math.round(colour[0]);
    dot.data[1] = Math.round(colour[1]);
    dot.data[2] = Math.round(colour[2]);
    dot.data[3] = 255;
    cx.putImageData(dot, 0, 0);
  } else if (layer.imageFile) {
    try {
      const img = await loadImage(resolve(root, layer.imageFile));
      pw = img.width;
      ph = img.height;
      pixels = createCanvas(pw, ph);
      const cx = pixels.getContext('2d');
      cx.drawImage(img, 0, 0);
      const d = cx.getImageData(0, 0, pw, ph).data;
      r.width = pw;
      r.height = ph;
      const all = bounds(d, pw, ph, 3, 0);
      r.bbox = all.box;
      r.coverage = round(bounds(d, pw, ph, 3, 127).share);
      let wr = 0, wg = 0, wb = 0, wa = 0;
      for (let i = 0; i < d.length; i += 4) {
        const a = d[i + 3];
        if (a === 0) continue;
        wr += d[i] * a; wg += d[i + 1] * a; wb += d[i + 2] * a; wa += a;
      }
      r.mean = wa ? [round(wr / wa, 1), round(wg / wa, 1), round(wb / wa, 1)] : [0, 0, 0];
      if (all.box) {
        const t = layer.transform;
        if (!t?.rotation) {
          const sx = (t?.width ?? pw) / pw;
          const sy = (t?.height ?? ph) / ph;
          r.doc = {
            x: round((t?.x ?? 0) + all.box.x * sx, 1), y: round((t?.y ?? 0) + all.box.y * sy, 1),
            w: round(all.box.w * sx, 1), h: round(all.box.h * sy, 1),
          };
        }
      }
    } catch {
      r.pixels = 'undecodable'; // deep containers have no canvas decoder; the compositor reads them
    }
  }

  let mask: CanvasLike | null = null;
  let mw = 0, mh = 0;
  if (layer.mask?.file) {
    try {
      const img = await loadImage(resolve(root, layer.mask.file));
      mw = img.width;
      mh = img.height;
      mask = createCanvas(mw, mh);
      const cx = mask.getContext('2d');
      cx.drawImage(img, 0, 0);
      const d = cx.getImageData(0, 0, mw, mh).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i];
      const b = bounds(d, mw, mh, 0, 127);
      const mr: MaskReceipt = {
        file: layer.mask.file,
        width: mw,
        height: mh,
        space: mw === pw && mh === ph ? 'layer' : 'document',
        reveal: round(sum / (d.length / 4) / 255),
        bbox: b.box,
      };
      if (written.has(layer.mask.file) && maps()) mr.ascii = asciiMap((i) => d[i * 4] / 255, mw, mh);
      r.mask = mr;
    } catch {
      // an unreadable mask is validation's error to raise, not the receipt's
    }
  }

  const painted = (pixels !== null && layer.imageFile !== undefined && written.has(layer.imageFile)) || (mask !== null && layer.mask !== undefined && written.has(layer.mask.file));
  if (pixels && painted && (r.coverage ?? 0) > 0 && thumbs()) r.thumb = thumbnail(pixels, pw, ph, mask, mw, mh);
  return r;
}

/** Receipts for the layers a batch touched. Never throws: the batch has
 *  already landed when this runs, and a receipt is a reading, not a gate. */
export async function layerReceipts(root: string, manifest: Manifest, ids: string[], opts: ReceiptOptions = {}): Promise<LayerReceipt[]> {
  const written = new Set(opts.written ?? []);
  let maps = opts.maps ?? 4;
  let thumbs = opts.thumbs ?? 4;
  const out: LayerReceipt[] = [];
  for (const id of ids) {
    const layer = manifest.layers.find((l) => l.id === id);
    if (!layer) continue; // added and removed again inside the batch
    try {
      out.push(await one(root, manifest, layer, written, () => maps-- > 0, () => thumbs-- > 0));
    } catch {
      out.push({ id, kind: layer.isGroup ? 'group' : layer.kind });
    }
  }
  return out;
}
