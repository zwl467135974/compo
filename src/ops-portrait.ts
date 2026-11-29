/**
 * The painted-portrait ops (the iteration list's §5) — the stages of the
 * portrait line that had no op, each one kernel under `src/paint/`:
 *
 *   portraitTone      the three painting regions (skin, hair, cloth)
 *                     resolved against the photo, and each one's shading as
 *                     a tone curve laid down in flat colour layers — plus
 *                     the blush, and the measured fields kept as hidden
 *                     layers a later `fieldStrokes` reads
 *   portraitGlaze     a region's fine painting: the photo's own luminance,
 *                     features included, as flat grey value layers, and the
 *                     colour as multiply / screen glazes
 *   portraitFeatures  brows, eyes, lips and nose painted from shapes
 *                     measured on the photo, on one layer
 *   portraitInk       the line art reconciled with the paint by geometry,
 *                     and the under-jaw shadow
 *
 * `toneBands` (3.8) and `fieldStrokes` (3.9) are the line's other two
 * stages; `compo painted-portrait` lays them out as one batch
 * (`paintedPortraitOps` in painted-portrait.ts).
 *
 * Every layer these ops make carries its recipe (3.10), so it can be made
 * again. What they read is other layers — never a layer they write — so a
 * re-run from the project as it is gives the same pixels. Node-only (Skia
 * through portrait-node.ts); the kernels themselves are dual-target.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { writeProjectFile } from './hygiene-node.js';
import { dirname, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { Layer, Manifest } from './types.js';
import type { Op } from './ops.js';
import { renderSubset } from './render-view.js';
import { rleDecodeFaceParse } from './paint/face-parse-core.js';
import { dilate, gaussBlur } from './paint/portrait-fields.js';
import { grayPlane, type RGB } from './paint/tone-bands.js';
import { PARSE, planPortraitRegions, type PortraitRegionParams, type PortraitRegions } from './paint/portrait-regions.js';
import { measurePortraitTone, type PortraitToneParams } from './paint/portrait-tone.js';
import { paintPortraitFeatures, type PortraitFeatureParams, type PortraitJewellery } from './paint/portrait-features.js';
import { reconcilePortraitInk, type Box } from './paint/portrait-ink.js';
import { planPortraitGlaze, type PortraitGlazeParams } from './paint/portrait-glaze.js';
import { portraitPlatform } from './portrait-node.js';

export type PortraitToneOp = {
  source: string;
  /** the layers take the ids `<id>-cloth`, `<id>-hair`, `<id>-skin` and their `-t<k>` stops */
  id: string;
  /** the titles of the three regions in the layer names (default 上衣 / 头发 / 肤色) */
  names?: Partial<Record<'cloth' | 'hair' | 'skin', string>>;
  /** also keep where the skin takes strokes — the region less the features
   *  and `margin` px round them — as a hidden layer `<id>-skin-dabs`, for a
   *  skin stroke op's region (default true) */
  skinDabs?: boolean | { margin?: number };
  /** where the layers go (default: above the source) */
  above?: string | null;
  regions?: PortraitRegionParams;
} & PortraitToneParams;

export type PortraitFeaturesOp = {
  source: string;
  id: string;
  name?: string;
  above?: string | null;
} & PortraitFeatureParams;

export type PortraitInkOp = {
  /** the photo the regions are measured on (it carries the parse) */
  source: string;
  /** the line art to reconcile — read, never written: the original stays as it was drawn */
  ink: string;
  /** the reconciled line art's layer; the under-jaw shadow takes `<id>-shadow` */
  id: string;
  name?: string;
  above?: string | null;
  regions?: PortraitRegionParams;
  keep?: Box[];
  remove?: Box[];
  /** where the jaw line is looked for; false: the ink's jaw stroke goes and none is drawn — the paint carries the jaw */
  jaw?: { box: Box; x: number } | false;
  /** false: no ink over the skin region — a glaze paints its every edge (default: the skin's lines stay) */
  overSkin?: boolean;
  /** false: the neckline is not inked — the paint carries it (default inked) */
  neckline?: boolean;
  color?: RGB;
  /** the line layer's opacity (default 0.56) */
  opacity?: number;
  /** write the under-jaw shadow as a layer of its own (default true) */
  shadow?: boolean;
};

export type PortraitGlazeOp = {
  /** the photo the fields are measured on (it carries the parse) */
  source: string;
  /** the layers take the ids `<id>` (the darkest value), `<id>-v1…` (the values) and `<id>-rm`… (the glazes) */
  id: string;
  /** the title in the layer names (default 上衣 / 头发 / 肤色 by region) */
  name?: string;
  /** which painting region (default skin) */
  region?: 'cloth' | 'hair' | 'skin';
  /** where the layers go (default: above the source) */
  above?: string | null;
  /** or under this layer — the one that must show over them; which glaze comes out last is the region's to say */
  below?: string;
  /** the layer the values and glazes clip to — the region's base as `portraitTone` made it (default: none) */
  clipTo?: string;
  regions?: PortraitRegionParams;
} & PortraitGlazeParams;

type Region = 'cloth' | 'hair' | 'skin';
const REGIONS: Region[] = ['cloth', 'hair', 'skin'];

function fail(what: string, message: string): never {
  throw new Error(`${what}: ${message}`);
}
const shown = (v: unknown): string => JSON.stringify(v) ?? String(v);

/** a finite number in [lo, hi] */
function num(v: unknown, what: string, name: string, lo: number, hi: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) return fail(what, `${name} must be a number ${lo}..${hi} (got ${shown(v)})`);
  return v;
}
/** a whole number in [lo, hi] */
function int(v: unknown, what: string, name: string, lo: number, hi: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) return fail(what, `${name} must be a whole number ${lo}..${hi} (got ${shown(v)})`);
  return v;
}
/** an array, of `len` entries when a length is given */
function list(v: unknown, what: string, name: string, len: number | 'any' = 'any'): unknown[] {
  if (!Array.isArray(v)) return fail(what, `${name} must be an array`);
  if (len !== 'any' && v.length !== len) return fail(what, `${name} must have ${len} entries (got ${v.length})`);
  return v as unknown[];
}
function record(v: unknown, what: string, name: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(what, `${name} must be an object`);
  return v as Record<string, unknown>;
}
/** every key of a parameter object must be one the kernel reads: a misspelt one would be ignored, and the op would run with a default nobody asked for */
function onlyKeys(p: Record<string, unknown>, what: string, name: string, keys: readonly string[]): void {
  for (const key of Object.keys(p)) if (!keys.includes(key)) fail(what, `${name} has no "${key}" (its keys: ${keys.join(', ')})`);
}
/** a box [x0, y0, w, h] whole and inside the picture */
function rect(v: unknown, what: string, name: string, w: number, h: number): [number, number, number, number] {
  const a = list(v, what, name, 4);
  const x0 = int(a[0], what, `${name}[0]`, -1e6, 1e6), y0 = int(a[1], what, `${name}[1]`, -1e6, 1e6);
  const bw = int(a[2], what, `${name}[2]`, 0, 1e6), bh = int(a[3], what, `${name}[3]`, 0, 1e6);
  if (x0 + bw > w || y0 + bh > h) return fail(what, `${name} (${a.join(',')}) runs past the ${w}×${h} picture`);
  return [x0, y0, bw, bh];
}
/** a box [x0, y0, x1, y1] (inclusive) */
function box(v: unknown, what: string, name: string): Box {
  const a = list(v, what, name, 4);
  const [x0, y0, x1, y1] = [0, 1, 2, 3].map((k) => int(a[k], what, `${name}[${k}]`, -1e6, 1e6)) as [number, number, number, number];
  if (x1 < x0 || y1 < y0) return fail(what, `${name} (${a.join(',')}) is empty`);
  return [x0, y0, x1, y1];
}
function boxes(v: unknown, what: string, name: string): Box[] | undefined {
  return v === undefined ? undefined : list(v, what, name).map((b, k) => box(b, what, `${name}[${k}]`));
}
function colour(v: unknown, what: string, name: string): RGB {
  const a = list(v, what, name, 3);
  return [num(a[0], what, `${name}[0]`, 0, 255), num(a[1], what, `${name}[1]`, 0, 255), num(a[2], what, `${name}[2]`, 0, 255)];
}
/** a number of an object's optional keys, each checked */
function nums(p: Record<string, unknown>, what: string, name: string, lo: number, hi: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, v] of Object.entries(p)) out[key] = num(v, what, `${name}.${key}`, lo, hi);
  return out;
}

const REGION_KEYS = ['smooth', 'snapStep', 'snapOut', 'darkLuma', 'backdropLuma', 'clothKeep', 'notch', 'notchFromEars', 'frame', 'bottomProbe'] as const;

/** the region parameters, checked */
function regionParams(v: unknown, what: string, w: number, h: number): PortraitRegionParams {
  if (v === undefined) return {};
  const p = record(v, what, 'regions');
  onlyKeys(p, what, 'regions', REGION_KEYS);
  const out: Record<string, unknown> = {};
  for (const key of ['smooth', 'snapStep', 'snapOut', 'darkLuma', 'backdropLuma'] as const) {
    if (p[key] !== undefined) out[key] = num(p[key], what, `regions.${key}`, 0, 4000);
  }
  if (p.clothKeep !== undefined) {
    const c = list(p.clothKeep, what, 'regions.clothKeep', 2);
    out.clothKeep = [int(c[0], what, 'regions.clothKeep[0]', 1, 50), int(c[1], what, 'regions.clothKeep[1]', 0, 1e8)];
  }
  if (p.notch !== undefined) out.notch = boxes(p.notch, what, 'regions.notch');
  if (p.notchFromEars !== undefined) {
    if (typeof p.notchFromEars !== 'boolean') return fail(what, 'regions.notchFromEars must be true or false');
    out.notchFromEars = p.notchFromEars;
  }
  if (p.frame !== undefined) {
    if (p.frame !== 'auto' && p.frame !== 'none') return fail(what, 'regions.frame must be "auto" or "none"');
    out.frame = p.frame;
  }
  if (p.bottomProbe !== undefined) {
    const b = list(p.bottomProbe, what, 'regions.bottomProbe', 2);
    const x0 = int(b[0], what, 'regions.bottomProbe[0]', 0, w), x1 = int(b[1], what, 'regions.bottomProbe[1]', 0, w);
    if (x1 <= x0) return fail(what, 'regions.bottomProbe must widen to the right');
    out.bottomProbe = [x0, x1];
  }
  return out as PortraitRegionParams;
}

const TONE_KEYS = ['levels', 'skinSigma', 'hair', 'cloth', 'faceWeight', 'blush'] as const;

/** the tone parameters, checked */
function toneParams(op: PortraitToneOp, what: string): PortraitToneParams {
  const p = record(op, what, 'the tone parameters');
  onlyKeys(p, what, 'the tone parameters', [...TONE_KEYS, 'op', 'force', 'source', 'id', 'names', 'above', 'regions', 'skinDabs']);
  const out: PortraitToneParams = {};
  if (op.skinDabs !== undefined) {
    if (op.skinDabs === false) out.skinDabs = false;
    else {
      const sd = record(op.skinDabs, what, 'skinDabs');
      onlyKeys(sd, what, 'skinDabs', ['margin', 'slope']);
      out.skinDabs = { margin: num(sd.margin ?? 7, what, 'skinDabs.margin', 0, 200), slope: num(sd.slope ?? 0, what, 'skinDabs.slope', 0, 255) };
    }
  }
  if (op.levels !== undefined) {
    const lv: Partial<Record<Region, number[]>> = {};
    for (const key of REGIONS) {
      const given = (op.levels as Record<string, unknown>)[key];
      if (given === undefined) continue;
      const stops = list(given, what, `levels.${key}`);
      if (stops.length < 2 || stops.length > 12) return fail(what, `levels.${key} must be 2..12 ascending luma stops (got ${stops.length})`);
      lv[key] = stops.map((n, k) => num(n, what, `levels.${key}[${k}]`, 0, 255));
      if (lv[key]!.some((v, k) => k > 0 && v <= lv[key]![k - 1])) return fail(what, `levels.${key} must ascend (got ${stops.join(', ')})`);
    }
    out.levels = lv;
  }
  if (op.skinSigma !== undefined) out.skinSigma = num(op.skinSigma, what, 'skinSigma', 0, 400);
  if (op.hair !== undefined) {
    const hp = record(op.hair, what, 'hair');
    onlyKeys(hp, what, 'hair', ['rimSigma', 'rimErode', 'coreErode', 'blur']);
    out.hair = nums(hp, what, 'hair', 0, 400);
  }
  if (op.cloth !== undefined) {
    const cp = record(op.cloth, what, 'cloth');
    onlyKeys(cp, what, 'cloth', ['erode', 'sigma', 'blur']);
    out.cloth = nums(cp, what, 'cloth', 0, 400);
  }
  if (op.faceWeight !== undefined) {
    const fp = record(op.faceWeight, what, 'faceWeight');
    onlyKeys(fp, what, 'faceWeight', ['below', 'low', 'high']);
    out.faceWeight = {
      below: num(fp.below ?? 180, what, 'faceWeight.below', 0, 255),
      low: num(fp.low ?? 0.6, what, 'faceWeight.low', 0, 1),
      high: num(fp.high ?? 0.3, what, 'faceWeight.high', 0, 1),
    };
  }
  if (op.blush === false) out.blush = false;
  else if (op.blush !== undefined) {
    const bp = record(op.blush, what, 'blush');
    onlyKeys(bp, what, 'blush', ['low', 'span', 'sigma', 'color', 'opacity']);
    const n = nums({ low: bp.low ?? 4, span: bp.span ?? 12, sigma: bp.sigma ?? 4 }, what, 'blush', 0, 400);
    out.blush = {
      low: n.low, span: Math.max(0.01, n.span), sigma: n.sigma,
      ...(bp.color !== undefined ? { color: colour(bp.color, what, 'blush.color') } : {}),
      ...(bp.opacity !== undefined ? { opacity: num(bp.opacity, what, 'blush.opacity', 0, 1) } : {}),
    };
  }
  return out;
}

function point(p: unknown, what: string, name: string): [number, number] {
  const a = list(p, what, name, 2);
  return [num(a[0], what, `${name}[0]`, -1e6, 1e6), num(a[1], what, `${name}[1]`, -1e6, 1e6)];
}

/** the jewellery: points read off the photo by eye, checked for shape */
function jewellery(v: unknown, what: string): PortraitJewellery | undefined {
  if (v === undefined) return undefined;
  const j = record(v, what, 'jewellery');
  onlyKeys(j, what, 'jewellery', ['stones', 'dangles', 'chain']);
  const out: PortraitJewellery = {};
  if (j.stones !== undefined) {
    out.stones = list(j.stones, what, 'jewellery.stones').map((s, k) => {
      const o = record(s, what, `jewellery.stones[${k}]`);
      onlyKeys(o, what, `jewellery.stones[${k}]`, ['x', 'y', 'r']);
      return { x: num(o.x, what, `jewellery.stones[${k}].x`, -1e6, 1e6), y: num(o.y, what, `jewellery.stones[${k}].y`, -1e6, 1e6), r: num(o.r, what, `jewellery.stones[${k}].r`, 0.2, 200) };
    });
  }
  if (j.dangles !== undefined) {
    out.dangles = list(j.dangles, what, 'jewellery.dangles').map((d, k) => {
      const pair = list(d, what, `jewellery.dangles[${k}]`, 2);
      return [point(pair[0], what, `jewellery.dangles[${k}][0]`), point(pair[1], what, `jewellery.dangles[${k}][1]`)];
    });
  }
  if (j.chain !== undefined) {
    const c = record(j.chain, what, 'jewellery.chain');
    onlyKeys(c, what, 'jewellery.chain', ['left', 'right', 'pendant']);
    const half = (side: 'left' | 'right'): Array<[number, number]> => {
      const pts = list(c[side], what, `jewellery.chain.${side}`);
      if (pts.length < 2 || pts.length > 8) return fail(what, `jewellery.chain.${side} must be 2..8 points [x, y] (got ${pts.length})`);
      return pts.map((q, k) => point(q, what, `jewellery.chain.${side}[${k}]`));
    };
    out.chain = { left: half('left'), right: half('right'), pendant: point(c.pendant, what, 'jewellery.chain.pendant') };
  }
  return out;
}

interface Ctx { m: Manifest; root: string; w: number; h: number }

const layerAt = (m: Manifest, id: string): Layer => {
  const layer = m.layers.find((l) => l.id === id);
  if (!layer) fail('portrait', `no layer "${id}"`);
  return layer;
};

/** the picture a portrait op reads: the layer alone, at document size */
async function picture(ctx: Ctx, id: string, what: string): Promise<Uint8ClampedArray> {
  const shot = await renderSubset({ root: ctx.root, manifest: ctx.m }, [id]);
  const { width, height } = shot.canvas;
  if (width !== ctx.w || height !== ctx.h) fail(what, `layer "${id}" renders at ${width}×${height}, the document is ${ctx.w}×${ctx.h} — the portrait ops read a picture that sits untransformed at document size`);
  return shot.canvas.getContext('2d').getImageData(0, 0, width, height).data;
}

/** the parse of a layer, one label per document pixel */
function labelsOf(m: Manifest, layer: Layer, what: string, w: number, h: number): Uint8Array {
  const fp = layer.faceParse as { W: number; H: number; rle: number[] } | undefined;
  if (!fp) fail(what, `layer "${layer.id}" carries no faceParse — run faceParse on it first (a box round the subject parses cleaner: faceParse { id, rect })`);
  const labels = rleDecodeFaceParse(fp.rle, fp.W, fp.H);
  if (!labels) fail(what, `the label map on "${layer.id}" is inconsistent`);
  if (fp.W !== w || fp.H !== h) fail(what, `the parse on "${layer.id}" is ${fp.W}×${fp.H}, the document ${w}×${h} — parse the layer at document size`);
  return labels;
}

function writePlane(root: string, rel: string, plane: ArrayLike<number>, w: number, h: number): string {
  const cv = createCanvas(w, h);
  const cx = cv.getContext('2d');
  const id = cx.createImageData(w, h);
  id.data.set(grayPlane(plane, w, h));
  cx.putImageData(id, 0, 0);
  mkdirSync(dirname(resolve(root, rel)), { recursive: true });
  writeProjectFile(root, rel, cv.toBuffer('image/png'));
  return rel;
}

/** Where the skin takes strokes: the skin region less the features and a
 *  margin round them — they are painted shapes of their own, and a dab
 *  straddling one speckles — and, over `slope`, less wherever the skin's
 *  own shading turns fast: a stroke takes one colour for its whole path, so
 *  a broad one across a form shadow lays the mean of light and shade over
 *  both (measured 2026-11-29: 10-18 levels off under the jaw, the chin read
 *  round). White with that as its alpha, so a stroke op takes it as
 *  `mask: { layer, channel: "alpha" }`. */
function skinDabLayer(regions: PortraitRegions, labels: Uint8Array, w: number, h: number, margin = 7, field?: Float32Array, slope = 0): Uint8ClampedArray {
  const n = w * h;
  const feature = new Float32Array(n);
  for (let i = 0; i < n; i++) feature[i] = (labels[i] === PARSE.browA || labels[i] === PARSE.browB || labels[i] === PARSE.eyeA || labels[i] === PARSE.eyeB || labels[i] === PARSE.lipUpper || labels[i] === PARSE.lipLower) ? 1 : 0;
  const noDab = dilate(feature, w, h, margin);
  // how fast the shading turns, read on the skin's own tone field and
  // smoothed: calm where it turns under half the slope, shut from the slope
  let calm: Float32Array | null = null;
  if (slope > 0 && field) {
    const g = new Float32Array(n);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      g[i] = Math.hypot((field[i + 1] - field[i - 1]) / 2, (field[i + w] - field[i - w]) / 2);
    }
    const gs = gaussBlur(g, w, h, 4);
    calm = new Float32Array(n);
    for (let i = 0; i < n; i++) calm[i] = Math.min(1, Math.max(0, (slope - gs[i]) / (slope / 2)));
  }
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 255;
    out[i * 4 + 3] = noDab[i] > 0.5 ? 0 : Math.round(Math.min(1, Math.max(0, regions.skin[i])) * (calm ? calm[i] : 1) * 255);
  }
  return out;
}

function writeRgba(root: string, rel: string, rgba: Uint8ClampedArray, w: number, h: number): string {
  const cv = createCanvas(w, h);
  const cx = cv.getContext('2d');
  const id = cx.createImageData(w, h);
  id.data.set(rgba);
  cx.putImageData(id, 0, 0);
  mkdirSync(dirname(resolve(root, rel)), { recursive: true });
  writeProjectFile(root, rel, cv.toBuffer('image/png'));
  return rel;
}

/** The id an op makes its layers under must be free — `<id>` itself and
 *  every `<id>-…` — before the kernels run: a batch that will be refused
 *  should not cost its seven seconds first. */
function claimId(m: Manifest, id: string, what: string): void {
  const taken = m.layers.find((l) => l.id === id || l.id.startsWith(`${id}-`));
  if (taken) fail(what, `a layer "${taken.id}" already exists — this op makes the layers "${id}" and "${id}-…", so that id must be free (pass another id)`);
}

/** Every file an op is about to write must be free: a file written before
 *  the batch validates would not come back with a rejected batch. */
function claim(m: Manifest, root: string, _ids: string[], files: string[], what: string): void {
  const used = files.find((f) => m.layers.some((l) => l.imageFile === f || l.mask?.file === f));
  if (used !== undefined) fail(what, `"${used}" already belongs to a layer (pass another id)`);
  const present = files.find((f) => existsSync(resolve(root, f)));
  if (present !== undefined) fail(what, `"${present}" already exists in the project (pass another id)`);
}

const log = (what: string, lines: string[]): void => { for (const line of lines) console.error(`${what} ${line}`); };

/** what a re-run needs: the op as it was given (the id is the re-run's), and
 *  what it measured kept for the record */
function recipeOf(op: Record<string, unknown>, extra: Record<string, unknown>, part?: string): NonNullable<Layer['recipe']> {
  const { op: _op, id: _id, force: _force, ...params } = op;
  return { op: _op as string, ...(part ? { part } : {}), by: 'agent', at: Date.now(), params: structuredClone({ ...params, ...extra }) };
}

const insertAt = (m: Manifest, op: { above?: string | null }, source: string): number =>
  (op.above != null ? m.layers.findIndex((l) => l.id === op.above) + 1 : m.layers.findIndex((l) => l.id === source) + 1);

export async function applyPortraitTone(m: Manifest, root: string, op: PortraitToneOp): Promise<void> {
  const what = 'portraitTone';
  const ctx: Ctx = { m, root, w: m.canvas.width, h: m.canvas.height };
  const src = layerAt(m, op.source);
  if (src.kind !== 'image' || !src.imageFile) fail(what, `source "${op.source}" must be an image layer`);
  const regions = regionParams(op.regions, what, ctx.w, ctx.h);
  const tone = toneParams(op, what);
  const titles: Record<Region, string> = { cloth: op.names?.cloth ?? '上衣', hair: op.names?.hair ?? '头发', skin: op.names?.skin ?? '肤色' };
  if (op.above != null) layerAt(m, op.above);
  const dabs = tone.skinDabs === false ? null : (tone.skinDabs ?? { margin: 7, slope: 0 });

  claimId(m, op.id, what);
  const d = await picture(ctx, src.id, what);
  const labels = labelsOf(m, src, what, ctx.w, ctx.h);
  const planned = planPortraitRegions(d, labels, ctx.w, ctx.h, regions);
  const measured = measurePortraitTone(d, labels, ctx.w, ctx.h, planned, tone);

  const files: string[] = [];
  for (const key of REGIONS) {
    files.push(`images/${op.id}-${key}.region.png`, `images/${op.id}-${key}.field.png`);
    for (let k = 1; k < measured[key].levels.length; k++) files.push(`images/${op.id}-${key}-t${k}.mask.png`);
  }
  if (measured.blush) files.push(`images/${op.id}-skin.blush.png`);
  if (dabs) files.push(`images/${op.id}-skin-dabs.png`);
  const ids: string[] = [];
  for (const key of REGIONS) {
    ids.push(`${op.id}-${key}`, `${op.id}-${key}-field`);
    for (let k = 1; k < measured[key].levels.length; k++) ids.push(`${op.id}-${key}-t${k}`);
  }
  if (measured.blush) ids.push(`${op.id}-skin-blush`);
  if (dabs) ids.push(`${op.id}-skin-dabs`);
  claim(m, root, ids, files, what);

  const params = (part: string): NonNullable<Layer['recipe']> => recipeOf(
    op as unknown as Record<string, unknown>,
    {
      names: titles,
      curve: Object.fromEntries(REGIONS.map((key) => [key, measured[key].levels.map((level, k) => ({ level, color: measured[key].colors[k].map(Math.round) }))])),
    },
    part,
  );
  const solid = (id: string, name: string, color: RGB, file: string, part: string, clipTo?: string, opacity?: number): Layer => ({
    id, name, kind: 'solid', solid: { color: [color[0], color[1], color[2]] },
    ...(opacity !== undefined ? { opacity } : {}),
    mask: { file, enabled: true, linked: true },
    ...(clipTo ? { clipTo } : {}),
    recipe: params(part),
  });
  const made: Layer[] = [];
  for (const key of REGIONS) {
    const t = measured[key];
    const base = `${op.id}-${key}`;
    const region = key === 'skin' ? planned.skin : key === 'hair' ? planned.hair : planned.cloth;
    // the base: the darkest stop's colour over the whole region
    made.push(solid(base, `${titles[key]}·底色`, t.colors[0], writePlane(root, `images/${base}.region.png`, region, ctx.w, ctx.h), `${key} base`));
    for (let k = 1; k < t.levels.length; k++) {
      made.push(solid(`${base}-t${k}`, `${titles[key]}·色阶${Math.round(t.levels[k])}`, t.colors[k], writePlane(root, `images/${base}-t${k}.mask.png`, t.ramps[k - 1], ctx.w, ctx.h), `${key} tone ${k}`, base));
    }
    // the field the layers were cut from, kept for the stroke stage: a later
    // fieldStrokes reads it as its source, so its strokes follow the same shading
    made.push({
      id: `${base}-field`, name: `${titles[key]}·色调场`, kind: 'image', imageFile: `images/${base}-field.png`, visible: false,
      recipe: params(`${key} field`),
    });
    writePlane(root, `images/${base}-field.png`, t.field.map((v) => v / 255), ctx.w, ctx.h);
  }
  if (measured.blush) {
    made.push(solid(`${op.id}-skin-blush`, `${titles.skin}·红晕`, measured.blush.color, writePlane(root, `images/${op.id}-skin.blush.png`, measured.blush.mask, ctx.w, ctx.h), 'blush', `${op.id}-skin`, measured.blush.opacity));
  }
  if (dabs) {
    made.push({
      id: `${op.id}-skin-dabs`, name: `${titles.skin}·可落笔区`, kind: 'image', imageFile: `images/${op.id}-skin-dabs.png`, visible: false,
      recipe: recipeOf(op as unknown as Record<string, unknown>, {}, 'skin dabs'),
    });
    writeRgba(root, `images/${op.id}-skin-dabs.png`, skinDabLayer(planned, labels, ctx.w, ctx.h, dabs.margin, measured.skin.field, dabs.slope), ctx.w, ctx.h);
  }
  // the hidden layers (the fields, where the skin takes strokes) go under the
  // painting, out of its way in the stack: a stroke layer then hangs after
  // the last visible layer of its region and sits with its own group
  const visible = made.filter((l) => !l.id.endsWith('-field') && !l.id.endsWith('-dabs'));
  const hidden = made.filter((l) => l.id.endsWith('-field') || l.id.endsWith('-dabs'));
  const at = insertAt(m, op, src.id);
  m.layers.splice(at, 0, ...hidden, ...visible);
  if (m.version < 25) m.version = 25;
  log(what, [`${op.id}: ${visible.length} layers from the regions ${REGIONS.map((key) => `${key} ${measured[key].levels.length} stops`).join(', ')}`, ...planned.notes, ...measured.notes]);
}

export async function applyPortraitFeatures(m: Manifest, root: string, op: PortraitFeaturesOp): Promise<void> {
  const what = 'portraitFeatures';
  const ctx: Ctx = { m, root, w: m.canvas.width, h: m.canvas.height };
  const src = layerAt(m, op.source);
  if (src.kind !== 'image' || !src.imageFile) fail(what, `source "${op.source}" must be an image layer`);
  if (op.above != null) layerAt(m, op.above);
  const { features, ears, jewellery: jewels, hueTint } = op;
  if (features !== undefined && (typeof features !== 'object' || features === null || Object.values(features).some((v) => typeof v !== 'boolean'))) {
    fail(what, 'features must be { brows?, eyes?, lips?, nose? } of true / false');
  }
  if (ears !== undefined && typeof ears !== 'boolean') fail(what, 'ears must be true or false');
  claimId(m, op.id, what);
  const d = await picture(ctx, src.id, what);
  const labels = labelsOf(m, src, what, ctx.w, ctx.h);
  const params: PortraitFeatureParams = {
    ...(features !== undefined ? { features } : {}),
    ...(ears !== undefined ? { ears } : {}),
    ...(jewels !== undefined ? { jewellery: jewellery(jewels, what) } : {}),
    ...(hueTint !== undefined ? { hueTint: rect(hueTint, what, 'hueTint', ctx.w, ctx.h) } : {}),
  };
  const painted = paintPortraitFeatures(portraitPlatform, d, labels, ctx.w, ctx.h, params);
  const rel = `images/${op.id}.png`;
  claim(m, root, [op.id], [rel], what);
  writeRgba(root, rel, painted.rgba, ctx.w, ctx.h);
  const layer: Layer = {
    id: op.id, name: op.name ?? `${src.name ?? src.id}·五官`, kind: 'image', imageFile: rel,
    recipe: recipeOf(op as unknown as Record<string, unknown>, {}),
  };
  m.layers.splice(insertAt(m, op, src.id), 0, layer);
  log(what, [`${op.id}: painted (${op.name ?? layer.name})`, ...painted.notes]);
}

export async function applyPortraitInk(m: Manifest, root: string, op: PortraitInkOp): Promise<void> {
  const what = 'portraitInk';
  const ctx: Ctx = { m, root, w: m.canvas.width, h: m.canvas.height };
  const src = layerAt(m, op.source);
  if (src.kind !== 'image' || !src.imageFile) fail(what, `source "${op.source}" must be an image layer`);
  const ink = layerAt(m, op.ink);
  if (ink.kind !== 'image' || !ink.imageFile) fail(what, `ink "${op.ink}" must be an image layer`);
  if (op.above != null) layerAt(m, op.above);
  const regions = regionParams(op.regions, what, ctx.w, ctx.h);
  const keep = boxes(op.keep, what, 'keep');
  const remove = boxes(op.remove, what, 'remove');
  let jaw: PortraitInkOp['jaw'];
  let jawLine = true;
  if (op.jaw === false) { jaw = undefined; jawLine = false; }
  else if (op.jaw !== undefined) {
    const b = box(op.jaw?.box, what, 'jaw.box');
    const x = int(op.jaw?.x, what, 'jaw.x', -1e6, 1e6);
    if (x < b[0] || x > b[2]) fail(what, `jaw.x (${x}) lies outside jaw.box`);
    jaw = { box: b, x };
  }
  const color = op.color !== undefined ? colour(op.color, what, 'color') : undefined;
  const opacity = op.opacity !== undefined ? num(op.opacity, what, 'opacity', 0, 1) : 0.56;
  if (op.shadow !== undefined && typeof op.shadow !== 'boolean') fail(what, 'shadow must be true or false');
  if (op.overSkin !== undefined && typeof op.overSkin !== 'boolean') fail(what, 'overSkin must be true or false');
  if (op.neckline !== undefined && typeof op.neckline !== 'boolean') fail(what, 'neckline must be true or false');
  claimId(m, op.id, what);

  const d = await picture(ctx, src.id, what);
  const inkPx = await picture(ctx, ink.id, what);
  const labels = labelsOf(m, src, what, ctx.w, ctx.h);
  const planned = planPortraitRegions(d, labels, ctx.w, ctx.h, regions);
  const result = reconcilePortraitInk(portraitPlatform, inkPx, d, labels, planned, ctx.w, ctx.h, planned.frame, {
    ...(keep ? { keep } : {}), ...(remove ? { remove } : {}), ...(jaw ? { jaw } : {}), ...(jawLine ? {} : { jawLine: false }),
    ...(op.overSkin === false ? { overSkin: false } : {}), ...(op.neckline === false ? { neckline: false } : {}), ...(color ? { color } : {}),
  });
  const shadowId = `${op.id}-shadow`;
  const withShadow = op.shadow !== false && result.shadow !== null;
  claim(m, root, [op.id, ...(withShadow ? [shadowId] : [])], [`images/${op.id}.png`, ...(withShadow ? [`images/${shadowId}.png`] : [])], what);

  const name = op.name ?? `${ink.name ?? ink.id}·对齐稿`;
  const made: Layer[] = [];
  if (withShadow) {
    made.push({
      id: shadowId, name: `${name}·颌下阴影`, kind: 'image', imageFile: writeRgba(root, `images/${shadowId}.png`, result.shadow!, ctx.w, ctx.h),
      recipe: recipeOf(op as unknown as Record<string, unknown>, {}, 'shadow'),
    });
  }
  made.push({
    id: op.id, name, kind: 'image', imageFile: writeRgba(root, `images/${op.id}.png`, result.rgba, ctx.w, ctx.h), opacity,
    recipe: recipeOf(op as unknown as Record<string, unknown>, {}),
  });
  m.layers.splice(insertAt(m, op, ink.id), 0, ...made);
  log(what, [`${op.id}: the line art reconciled with the paint${withShadow ? ' and the under-jaw shadow' : ''} (the original "${op.ink}" is left as it was)`, ...planned.notes.filter((_, k) => k === planned.notes.length - 1), ...result.notes]);
}

/** the glaze parameters, checked */
function glazeParams(op: PortraitGlazeOp, what: string): PortraitGlazeParams {
  const p = record(op, what, 'the glaze parameters');
  onlyKeys(p, what, 'the glaze parameters', ['levels', 'step', 'sigma', 'range', 'glazes', 'edge', 'op', 'force', 'source', 'id', 'name', 'region', 'above', 'below', 'clipTo', 'regions']);
  const out: PortraitGlazeParams = {};
  if (op.levels !== undefined) {
    const stops = list(op.levels, what, 'levels');
    if (stops.length < 2 || stops.length > 40) return fail(what, `levels must be 2..40 ascending luma stops (got ${stops.length})`);
    out.levels = stops.map((n, k) => num(n, what, `levels[${k}]`, 0, 255));
    if (out.levels.some((v, k) => k > 0 && v <= out.levels![k - 1])) return fail(what, `levels must ascend (got ${stops.join(', ')})`);
  }
  if (op.step !== undefined) out.step = num(op.step, what, 'step', 2, 128);
  if (op.sigma !== undefined) out.sigma = num(op.sigma, what, 'sigma', 0.3, 40);
  if (op.range !== undefined) out.range = num(op.range, what, 'range', 0, 255);
  if (op.glazes !== undefined) {
    if (op.glazes !== false) return fail(what, 'glazes must be false (the values alone)');
    out.glazes = false;
  }
  if (op.edge !== undefined) out.edge = num(op.edge, what, 'edge', 0, 20);
  return out;
}

export async function applyPortraitGlaze(m: Manifest, root: string, op: PortraitGlazeOp): Promise<void> {
  const what = 'portraitGlaze';
  const ctx: Ctx = { m, root, w: m.canvas.width, h: m.canvas.height };
  const src = layerAt(m, op.source);
  if (src.kind !== 'image' || !src.imageFile) fail(what, `source "${op.source}" must be an image layer`);
  if (op.above != null && op.below !== undefined) fail(what, 'give above or below, not both');
  if (op.above != null) layerAt(m, op.above);
  if (op.below !== undefined) layerAt(m, op.below);
  if (op.clipTo !== undefined) {
    const base = layerAt(m, op.clipTo);
    if (base.isGroup) fail(what, `clipTo "${op.clipTo}" is a group — name the region's base layer`);
  }
  const key: Region = op.region ?? 'skin';
  if (!REGIONS.includes(key)) fail(what, `region must be one of ${REGIONS.join(', ')} (got ${shown(op.region)})`);
  const regions = regionParams(op.regions, what, ctx.w, ctx.h);
  const ask = glazeParams(op, what);
  const title = op.name ?? (key === 'skin' ? '肤色' : key === 'hair' ? '头发' : '上衣');
  claimId(m, op.id, what);

  const d = await picture(ctx, src.id, what);
  const labels = labelsOf(m, src, what, ctx.w, ctx.h);
  const planned = planPortraitRegions(d, labels, ctx.w, ctx.h, regions);
  // the photo is read over the whole painted subject: on a boundary
  // between regions a pixel is measured from both of its sides
  const subject = new Float32Array(ctx.w * ctx.h);
  for (let i = 0; i < subject.length; i++) subject[i] = planned.skin[i] >= 0.5 || planned.hair[i] >= 0.5 || planned.cloth[i] >= 0.5 ? 1 : 0;
  // …and each painting is complete under the regions that lie over it in
  // the stack (cloth, hair, skin): what shows through their edge feather is
  // the painting beneath, not a region's base colour
  const over = REGIONS.slice(REGIONS.indexOf(key) + 1);
  const under = over.length ? new Float32Array(subject.length) : undefined;
  if (under) for (let i = 0; i < under.length; i++) under[i] = over.some((r) => planned[r][i] >= 0.5) ? 1 : 0;
  const glaze = planPortraitGlaze(d, planned[key], ctx.w, ctx.h, ask, subject, under);

  const fileOf = (suffix: string): string => `images/${suffix ? `${op.id}${suffix}` : op.id}.mask.png`;
  claim(m, root, glaze.layers.map((g) => `${op.id}${g.suffix}`), glaze.layers.map((g) => fileOf(g.suffix)), what);

  // what a re-run needs: the op as it was given, with the stops the values
  // were cut at (measured when none were given)
  const params = (part: string): NonNullable<Layer['recipe']> => recipeOf(
    op as unknown as Record<string, unknown>,
    { levels: glaze.levels, ratios: glaze.ratios.map((q) => q.map((v) => Math.round(v * 1000) / 1000)) },
    part,
  );
  const made: Layer[] = glaze.layers.map((g) => {
    const id = `${op.id}${g.suffix}`;
    return {
      id, name: `${title}·${g.title}`, kind: 'solid', solid: { color: [g.color[0], g.color[1], g.color[2]] },
      ...(g.blend === 'normal' ? {} : { blendMode: g.blend }),
      mask: { file: fileOf(g.suffix), enabled: true, linked: true },
      ...(op.clipTo !== undefined ? { clipTo: op.clipTo } : {}),
      recipe: params(g.kind === 'glaze' ? `glaze ${g.suffix.slice(1)}` : g.kind),
    };
  });
  for (const g of glaze.layers) writePlane(root, fileOf(g.suffix), g.mask, ctx.w, ctx.h);
  const at = op.above != null ? m.layers.findIndex((l) => l.id === op.above) + 1
    : op.below !== undefined ? m.layers.findIndex((l) => l.id === op.below) : m.layers.findIndex((l) => l.id === src.id) + 1;
  m.layers.splice(at, 0, ...made);
  if (m.version < 25) m.version = 25;
  log(what, [`${op.id}: ${key} glazed — ${glaze.layers.length} layers (${title})`, ...planned.notes.filter((_, k) => k === planned.notes.length - 1), ...glaze.notes]);
}

/** the four ops' names, for the guards and the re-run rules elsewhere */
export const PORTRAIT_OPS = ['portraitTone', 'portraitGlaze', 'portraitFeatures', 'portraitInk'] as const;
export type PortraitOpName = typeof PORTRAIT_OPS[number];
export type PortraitOp = Extract<Op, { op: PortraitOpName }>;
