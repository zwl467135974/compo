/**
 * measureProject — the measuring side of `compo probe` (the iteration
 * list's 3.2): statistics inside a mask, the difference against a reference
 * layer, row and column profiles, a line tracked through the picture, and
 * the direction field — all at document resolution over a rect. The pixels
 * come from the render views: the composite for a rect, a named layer
 * alone, a layer's mask or alpha as a weight plane.
 */
import { loadProject } from './loader.js';
import { renderViewCanvas, type RenderView } from './render-view.js';
import {
  diffStats, directionField, flowAscii, histogram, profile, statsOf, trackLine,
  type PlaneChannel, type Rect, type TrackAsk,
} from './paint/measure.js';

/** what a profile, a track or a field reads: the composite by default, or one layer's own pixels */
export interface Source {
  /** document-space rect; default the whole canvas */
  rect?: Rect;
  /** this layer alone (hidden ones are fine) instead of the composite */
  layer?: string;
  /** count only pixels under this plane (a layer's mask, or its alpha) */
  mask?: { layer: string; channel?: 'mask' | 'alpha' };
}

export interface StatsAsk extends Source {
  /** the layer whose own pixels are subtracted from the render, pixel for pixel */
  reference?: string;
  /** histogram bins, 8..256 (default 32) */
  bins?: number;
}

export interface ProfileAsk extends Source {
  axis: 'x' | 'y';
  channel?: PlaneChannel;
}

export type MeasureTrackAsk = Source & TrackAsk;

export interface FieldAsk extends Source {
  /** px between samples (default: about 48 across the rect) */
  step?: number;
  /** the structure tensor's averaging radius in px (default: half the step, at least 1) */
  radius?: number;
}

export interface MeasureAsks {
  stats?: StatsAsk[];
  profiles?: ProfileAsk[];
  tracks?: MeasureTrackAsk[];
  fields?: FieldAsk[];
}

interface Pixels { data: Uint8ClampedArray; w: number; h: number; rect: Rect }

const whole = (m: { canvas: { width: number; height: number } }): Rect => ({ x: 0, y: 0, w: m.canvas.width, h: m.canvas.height });

/** the ask's rect, integer and inside the canvas; a rect wholly outside is an error */
function normRect(ask: Rect | undefined, canvas: { width: number; height: number }, what: string): Rect {
  const r = ask ?? { x: 0, y: 0, w: canvas.width, h: canvas.height };
  if (![r.x, r.y, r.w, r.h].every((n) => Number.isFinite(n)) || r.w <= 0 || r.h <= 0) {
    throw new Error(`${what}: rect is { x, y, w, h } with w and h above 0`);
  }
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(canvas.width, Math.ceil(r.x + r.w));
  const y1 = Math.min(canvas.height, Math.ceil(r.y + r.h));
  if (x1 <= x || y1 <= y) throw new Error(`${what}: the rect [${r.x}, ${r.y}, ${r.w}, ${r.h}] lies outside the ${canvas.width}×${canvas.height} canvas`);
  return { x, y, w: x1 - x, h: y1 - y };
}

const MAX_SAMPLES = 4096; // a profile, a track or a field stays a readable reply

/** a float32 plane as rows of plain numbers — the float32 storage leaves tails (131.6000061) that JSON would carry */
function rowsOf(plane: Float32Array, cols: number, rows: number, scale: number): number[][] {
  return Array.from({ length: rows }, (_, j) => Array.from(plane.subarray(j * cols, (j + 1) * cols), (v) => Math.round(v * scale) / scale));
}

export async function measureProject(root: string, asks: MeasureAsks): Promise<Record<string, unknown>> {
  const project = loadProject(root);
  const m = project.manifest;
  const canvas = m.canvas;
  const ids = new Set(m.layers.map((l) => l.id));
  for (const id of [...(asks.stats ?? []).flatMap((a) => [a.layer, a.mask?.layer, a.reference]),
    ...(asks.profiles ?? []).flatMap((a) => [a.layer, a.mask?.layer]),
    ...(asks.tracks ?? []).flatMap((a) => [a.layer, a.mask?.layer]),
    ...(asks.fields ?? []).flatMap((a) => [a.layer, a.mask?.layer])]) {
    if (id !== undefined && !ids.has(id)) throw new Error(`measure: no layer with id "${id}"`);
  }
  // one render per distinct view
  const cache = new Map<string, Promise<Pixels>>();
  const pixelsOf = (rect: Rect, view: Omit<RenderView, 'rect'>): Promise<Pixels> => {
    const key = JSON.stringify([rect, view]);
    let p = cache.get(key);
    if (!p) {
      p = renderViewCanvas(project, { ...view, rect, backdrop: 'none' }).then((v) => ({
        data: v.canvas.getContext('2d').getImageData(0, 0, v.canvas.width, v.canvas.height).data,
        w: v.canvas.width,
        h: v.canvas.height,
        rect,
      }));
      cache.set(key, p);
    }
    return p;
  };
  const picture = (src: Source, rect: Rect, what: string): Promise<Pixels> =>
    pixelsOf(rect, src.layer ? { layers: [src.layer] } : {}).catch((e: Error) => { throw new Error(`${what}: ${e.message}`); });
  const weightOf = async (src: Source, rect: Rect, what: string): Promise<Uint8Array | null> => {
    if (!src.mask) return null;
    const plane = await pixelsOf(rect, { layers: [src.mask.layer], channel: src.mask.channel ?? 'mask' }).catch((e: Error) => { throw new Error(`${what}: ${e.message}`); });
    const weight = new Uint8Array(plane.w * plane.h);
    for (let p = 0; p < weight.length; p++) weight[p] = plane.data[p * 4];
    return weight;
  };
  const doc = (rect: Rect, along: number, across: number, axis: 'x' | 'y'): [number, number] =>
    axis === 'x' ? [rect.x + along, rect.y + across] : [rect.x + across, rect.y + along];

  const out: Record<string, unknown> = {};

  if (asks.stats?.length) {
    out.stats = [];
    for (const [i, ask] of asks.stats.entries()) {
      const what = `stats[${i}]`;
      const rect = normRect(ask.rect, canvas, what);
      const img = await picture(ask, rect, what);
      const weight = await weightOf(ask, rect, what);
      const bins = Math.max(8, Math.min(256, Math.round(ask.bins ?? 32)));
      const full = histogram(img.data, img.w, img.h, weight, 256);
      const shown = bins === 256 ? full : histogram(img.data, img.w, img.h, weight, bins);
      let black = 0;
      let white = 0;
      for (let v = 0; v <= 2; v++) black += full.luma[v];
      for (let v = 253; v < 256; v++) white += full.luma[v];
      const entry: Record<string, unknown> = {
        rect,
        source: ask.layer ?? 'composite',
        ...(ask.mask ? { mask: ask.mask } : {}),
        pixels: full.count,
        luma: statsOf(full.luma),
        r: statsOf(full.r),
        g: statsOf(full.g),
        b: statsOf(full.b),
        /** the share of pixels at the very bottom / top of the range */
        clipped: { black: Math.round((black / Math.max(1, full.count)) * 10000) / 10000, white: Math.round((white / Math.max(1, full.count)) * 10000) / 10000 },
        histogram: { bins, luma: shown.luma },
      };
      if (ask.reference) {
        const ref = await pixelsOf(rect, { layers: [ask.reference] });
        entry.difference = { reference: ask.reference, ...diffStats(img.data, ref.data, img.w, img.h, weight) };
      }
      (out.stats as unknown[]).push(entry);
    }
  }

  if (asks.profiles?.length) {
    out.profiles = [];
    for (const [i, ask] of asks.profiles.entries()) {
      const what = `profiles[${i}]`;
      const rect = normRect(ask.rect, canvas, what);
      if ((ask.axis === 'x' ? rect.w : rect.h) > MAX_SAMPLES) throw new Error(`${what}: the rect is longer than ${MAX_SAMPLES} px along ${ask.axis} — narrow it`);
      const img = await picture(ask, rect, what);
      const weight = await weightOf(ask, rect, what);
      const values = profile(img.data, img.w, img.h, { x: 0, y: 0, w: img.w, h: img.h }, ask.axis, ask.channel ?? 'luma', weight);
      (out.profiles as unknown[]).push({
        rect,
        axis: ask.axis,
        channel: ask.channel ?? 'luma',
        source: ask.layer ?? 'composite',
        /** the document coordinate of values[0] along the axis; a null is a line with nothing to read */
        start: ask.axis === 'x' ? rect.x : rect.y,
        values,
      });
    }
  }

  if (asks.tracks?.length) {
    out.tracks = [];
    for (const [i, ask] of asks.tracks.entries()) {
      const what = `tracks[${i}]`;
      const rect = normRect(ask.rect, canvas, what);
      if (Math.abs(ask.to - ask.from) > MAX_SAMPLES) throw new Error(`${what}: from..to spans more than ${MAX_SAMPLES} px — shorten the walk`);
      if (!(ask.window >= 0) || ask.window > 256) throw new Error(`${what}: window must be 0..256`);
      const img = await picture(ask, rect, what);
      const weight = await weightOf(ask, rect, what);
      // the walk is given in document coordinates; the raster starts at the rect
      const toRaster = (v: number): number => v - (ask.axis === 'x' ? rect.x : rect.y);
      const across = (v: number): number => v - (ask.axis === 'x' ? rect.y : rect.x);
      const r = trackLine(img.data, img.w, img.h, { ...ask, from: toRaster(ask.from), to: toRaster(ask.to), start: across(ask.start) }, weight);
      (out.tracks as unknown[]).push({
        rect,
        axis: ask.axis,
        find: ask.find ?? 'min',
        channel: ask.ch ?? 'luma',
        source: ask.layer ?? 'composite',
        from: ask.from,
        to: ask.to,
        window: ask.window,
        /** the line in document coordinates [x, y], smoothed */
        points: r.points.map(([along, across2]) => doc(rect, along, across2, ask.axis)),
        /** the perpendicular extent in document coordinates */
        range: [r.range[0] + (ask.axis === 'x' ? rect.y : rect.x), r.range[1] + (ask.axis === 'x' ? rect.y : rect.x)],
        jitter: r.jitter,
      });
    }
  }

  if (asks.fields?.length) {
    out.fields = [];
    for (const [i, ask] of asks.fields.entries()) {
      const what = `fields[${i}]`;
      const rect = normRect(ask.rect, canvas, what);
      for (const [name, v] of [['step', ask.step], ['radius', ask.radius]] as Array<[string, number | undefined]>) {
        if (v !== undefined && (!Number.isFinite(v) || v <= 0)) throw new Error(`${what}: ${name} must be above 0`);
      }
      const step = Math.max(1, Math.round(ask.step ?? Math.max(2, Math.ceil(Math.max(rect.w, rect.h) / 48))));
      const cols = Math.ceil(rect.w / step);
      const rows = Math.ceil(rect.h / step);
      if (cols * rows > MAX_SAMPLES) throw new Error(`${what}: ${cols}×${rows} samples is more than ${MAX_SAMPLES} — raise step (at least ${Math.ceil(Math.sqrt((rect.w * rect.h) / MAX_SAMPLES))})`);
      const img = await picture(ask, rect, what);
      const weight = await weightOf(ask, rect, what);
      const f = directionField(img.data, img.w, img.h, { x: 0, y: 0, w: img.w, h: img.h }, step, Math.max(1, Math.round(ask.radius ?? Math.max(1, step / 2))), weight);
      (out.fields as unknown[]).push({
        rect,
        step,
        cols: f.cols,
        rows: f.rows,
        /** document coordinates of the first sample; sample (c, r) is at x0 + c·step, y0 + r·step */
        x0: rect.x + f.x0,
        y0: rect.y + f.y0,
        source: ask.layer ?? 'composite',
        /** degrees 0..179 along the structure, +x towards +y; 0 where nothing was measured */
        angle: rowsOf(f.angle, f.cols, f.rows, 10),
        /** 0..1; below 0.4 the direction is noise */
        coherence: rowsOf(f.coherence, f.cols, f.rows, 1000),
        ascii: flowAscii(f),
      });
    }
  }
  return out;
}
