/**
 * The owner's hand as data — one record per stroke the editor paints,
 * whichever engine painted it (the iteration list's 3.7, made whole
 * 2026-11-30). Until then only the experimental v2 brush left a record; the
 * default brush, the GPU engine and every other tool painted in silence, and
 * a correction reached the agent as a count and a picture.
 *
 * A record says which engine painted the stroke and what replays it:
 *
 *   (no `kind`)   the paint engine's own record (format v13): the brush spec
 *                 it ran, the points, the pinned seed. Replays exactly through
 *                 the engine (`compo-rs paint-strokes`, `strokePath { brush }`).
 *   `density`     the shared density brush — the default brush and the
 *                 eraser, the GPU engine included: the `strokePath` tool's own
 *                 parameters. Replays exactly through the density `Stroke`
 *                 (the GPU route to within a level: its arithmetic is f32).
 *   `conv`        the convolution tools (blur, smudge, warp, dodge, burn,
 *                 sponge): the path, the size, the strength — the v16 record.
 *                 Replays exactly through `convStrokes`.
 *   `stamp`       clone, heal, spot heal, colour replace, background eraser,
 *                 pattern stamp, history brush: the path and the settings,
 *                 and `replay: "none"` with the reason — they read a source
 *                 (the clone source, a pattern, a history state) that the
 *                 record does not carry.
 *
 * The two brush models are not one record in two clothes: a density stroke
 * is not expressible as an engine record (the project's decision D2 — two ink
 * models; the same plan paints 7,396 px through the engine and 3,844 through
 * the density brush). Each kind is replayed by its own engine, exactly.
 *
 * Points are in the space `space` names: layer-local for pixels (what the
 * engine was fed — the CPU-replay source), document space for a mask (it
 * stretches with the layer). Engine records are layer-local for pixels and in
 * document space for a mask (`target: "mask"`); conv records are layer-local;
 * a stamp's points are in document space.
 *
 * Dual-target: pure functions over planes; the editor and the agent surface
 * read the same records.
 */
import type { ConvKind } from './conv.js';
import { Stroke } from './stroke.js';
import { RasterStore, TILE } from './tiles.js';
import { grainProblem, selectionProblem, type SelectionRle, type StrokeGrain } from './stroke-context.js';

export type StrokeKind = 'engine' | 'density' | 'conv' | 'stamp';
/** whether a record makes its stroke again: to the pixel, to a level, or not */
export type Replay = 'exact' | 'approx' | 'none';

/** a point as a brush was fed it */
export interface HandPoint {
  x: number;
  y: number;
  pressure: number;
}

/** The paint engine's record (format v13), as the editor's v2 routes write it. */
export interface EngineStroke {
  /** absent — the engine's record is the one without a kind; declared so the union narrows on `kind` */
  kind?: undefined;
  brush: Record<string, unknown>;
  points: HandPoint[];
  seed: number;
  symmetry?: unknown;
  /** written only when the stroke was painted under them (format v27) */
  lockAlpha?: true;
  selection?: SelectionRle;
  /** written only when the stroke painted a layer mask (format v28): its brush is gray — the colour's luma —, its eraser a black brush, and its raster a mask */
  target?: 'mask';
  /** written only when the stroke was painted under the canvas grain (format v30): what the engine folds into the stroke's gate */
  grain?: StrokeGrain;
}

/** An engine stroke's record as an independent copy, with exactly the fields
 *  the format knows: the brush, the points, the seed, and every condition the
 *  stroke was painted under. The one place that names them — whoever hands a
 *  record on (the crash journal, the recovery, the export, the card's
 *  verifier) copies it through here. Each of those named the fields at its
 *  own site, and when the record gained the grain all four dropped it: a
 *  recovered or exported stroke came back untextured, its record saying
 *  nothing. */
export function copyEngineStroke(s: EngineStroke): EngineStroke {
  return {
    brush: structuredClone(s.brush), points: s.points.map((p) => ({ ...p })), seed: s.seed,
    ...(s.symmetry !== undefined ? { symmetry: structuredClone(s.symmetry) } : {}),
    ...(s.lockAlpha ? { lockAlpha: true as const } : {}),
    ...(s.selection ? { selection: structuredClone(s.selection) } : {}),
    ...(s.target === 'mask' ? { target: 'mask' as const } : {}),
    ...(s.grain ? { grain: { ...s.grain } } : {}),
  };
}
// a field `EngineStroke` gains and the copy above does not name fails the typecheck here
type UnnamedField = Exclude<keyof EngineStroke, 'kind' | 'brush' | 'points' | 'seed' | 'symmetry' | 'lockAlpha' | 'selection' | 'target' | 'grain'>;
const everyFieldIsNamed: UnnamedField extends never ? true : never = true;
void everyFieldIsNamed;

/** A stroke of the shared density brush: what `strokePath { tool }` takes. */
export interface DensityStroke {
  kind: 'density';
  tool: 'brush' | 'eraser';
  points: HandPoint[];
  /** the tip's diameter, in the points' space */
  size: number;
  hardness: number;
  opacity: number;
  color: [number, number, number];
  /** what the stroke painted */
  target: 'pixels' | 'mask';
  space: 'layer' | 'doc';
  /** painted inside an active selection: exact again only under the same one */
  selection: boolean;
  /** the layer's lock-alpha was on: the replayer gates the same way */
  lockAlpha: boolean;
  /** which engine rendered it as it was painted — the GPU route is f32 where the CPU is f64 */
  rendered: 'cpu' | 'gpu';
  replay: 'exact' | 'approx';
}

/** A drag of a convolution tool — the record a layer's `conv` holds (format v16). */
export interface ConvStrokeRecord {
  kind: 'conv';
  tool: ConvKind;
  points: Array<{ x: number; y: number }>;
  size: number;
  strength: number;
  replay: 'exact';
}

/** A drag of a tool that reads a source the record does not carry. */
export interface StampStroke {
  kind: 'stamp';
  tool: string;
  /** document space */
  points?: HandPoint[];
  size?: number;
  opacity?: number;
  replay: 'none';
  why: string;
}

export type HandStroke = EngineStroke | DensityStroke | ConvStrokeRecord | StampStroke;

/** The stroke a session record carries, without the session's own fields
 *  (`layerId`, `dir`, `seq`, `undone`) — what a revision or the crash journal
 *  keeps of it. */
export function strokeOf(rec: HandStroke): HandStroke {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) if (key !== 'layerId' && key !== 'dir' && key !== 'seq' && key !== 'undone') out[key] = value;
  return out as unknown as HandStroke;
}

/** a stroke as a revision carries it: with whose hand it is */
export type RevisionStroke = HandStroke & { by: 'owner' };

/** Why a stamp tool's stroke cannot be replayed from its record, by the
 *  editor's tool id. The tools that read pixels elsewhere (the clone source,
 *  the pixels round a hole), a pattern or a history state; colour replace
 *  and the background eraser are kernels of settings the record does not
 *  carry. */
export const STAMP_WHY: Readonly<Record<string, string>> = {
  clone: 'reads its source: the clone offset and the pixels under it at the time',
  heal: 'reads its source: the sample offset and the pixels under it at the time',
  'spot-heal': 'builds its fill from the pixels round the hole',
  'color-replace': 'its settings (range, tolerance, mode) are not in the record',
  'background-eraser': 'its settings (limits, tolerance, mode) are not in the record',
  'pattern-stamp': 'reads its pattern',
  history: 'reads a history state',
};

export const strokeKind = (s: HandStroke): StrokeKind => s.kind ?? 'engine';
export const replayOf = (s: HandStroke): Replay => (s.kind === undefined ? 'exact' : s.replay);
export const isDensity = (s: HandStroke): s is DensityStroke => s.kind === 'density';
export const isConv = (s: HandStroke): s is ConvStrokeRecord => s.kind === 'conv';
export const isStamp = (s: HandStroke): s is StampStroke => s.kind === 'stamp';
export const isEngine = (s: HandStroke): s is EngineStroke => s.kind === undefined;

/** the tool a record names, for the summaries — on a mask the engine's eraser is recorded as a black brush (`erase: false`, `target: "mask"`), so it counts under `brush` */
export const toolOf = (s: HandStroke): string => (s.kind === undefined ? ((s.brush as { erase?: unknown }).erase === true ? 'eraser' : 'brush') : s.tool);
/** the space a record's points are in */
export const spaceOf = (s: HandStroke): 'layer' | 'doc' => (s.kind === 'density' ? s.space : s.kind === 'stamp' ? 'doc' : s.kind === undefined && s.target === 'mask' ? 'doc' : 'layer');

// ---------------------------------------------------------------- checked ----

const CONV_TOOLS: readonly string[] = ['blur', 'smudge', 'warp', 'dodge', 'burn', 'sponge'];
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const oneOf = (v: unknown, words: readonly string[]): boolean => typeof v === 'string' && words.includes(v);

const pointsProblem = (pts: unknown, what: string): string | null => {
  if (!Array.isArray(pts) || pts.length === 0) return `${what} must be a non-empty array of points`;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i] as Record<string, unknown> | null;
    if (!p || typeof p !== 'object' || !num(p.x) || !num(p.y) || (p.pressure !== undefined && !num(p.pressure))) return `${what}[${i}] must be { x, y, pressure? } of finite numbers`;
  }
  return null;
};

/** What is wrong with a stroke record read as untyped input — `what` names
 *  it in the answer — or null when it reads as one. The loader asks this of
 *  every stroke a revision carries; a misspelt kind or a missing field is
 *  refused here rather than ignored by whoever replays it. */
export function handStrokeProblem(v: unknown, what = 'stroke'): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${what} must be an object`;
  const s = v as Record<string, unknown>;
  if (s.kind === undefined) {
    if (!s.brush || typeof s.brush !== 'object' || Array.isArray(s.brush)) return `${what}: an engine record needs brush (the brush spec it ran)`;
    return pointsProblem(s.points, `${what}.points`)
      ?? (num(s.seed) ? null : `${what}.seed must be a finite number`)
      ?? (s.target === undefined || s.target === 'mask' ? null : `${what}.target must be "mask" (an engine record's target is written only for a mask stroke)`)
      ?? (s.lockAlpha === undefined || s.lockAlpha === true ? null : `${what}.lockAlpha must be true (written only when the stroke was painted under the lock)`)
      ?? (s.selection === undefined || s.selection === null ? null : selectionProblem(s.selection, `${what}.selection`))
      ?? (s.grain === undefined || s.grain === null ? null : grainProblem(s.grain, `${what}.grain`));
  }
  if (s.kind === 'density') {
    if (!oneOf(s.tool, ['brush', 'eraser'])) return `${what}.tool must be "brush" or "eraser" (a density stroke)`;
    const pts = pointsProblem(s.points, `${what}.points`);
    if (pts) return pts;
    for (const key of ['size', 'hardness', 'opacity']) if (!num(s[key])) return `${what}.${key} must be a finite number`;
    if (!Array.isArray(s.color) || s.color.length !== 3 || !s.color.every(num)) return `${what}.color must be [r, g, b]`;
    if (!oneOf(s.target, ['pixels', 'mask'])) return `${what}.target must be "pixels" or "mask"`;
    if (!oneOf(s.space, ['layer', 'doc'])) return `${what}.space must be "layer" or "doc"`;
    if (typeof s.selection !== 'boolean' || typeof s.lockAlpha !== 'boolean') return `${what}.selection and .lockAlpha must be true or false`;
    if (!oneOf(s.rendered, ['cpu', 'gpu'])) return `${what}.rendered must be "cpu" or "gpu"`;
    return oneOf(s.replay, ['exact', 'approx']) ? null : `${what}.replay must be "exact" or "approx"`;
  }
  if (s.kind === 'conv') {
    if (!oneOf(s.tool, CONV_TOOLS)) return `${what}.tool must be one of ${CONV_TOOLS.join(', ')} (a conv stroke)`;
    const pts = pointsProblem(s.points, `${what}.points`);
    if (pts) return pts;
    if (!num(s.size) || !num(s.strength)) return `${what}.size and .strength must be finite numbers`;
    return s.replay === 'exact' ? null : `${what}.replay must be "exact" (a conv stroke replays through convStrokes)`;
  }
  if (s.kind === 'stamp') {
    if (typeof s.tool !== 'string' || !s.tool) return `${what}.tool must name the tool`;
    if (s.points !== undefined && (!Array.isArray(s.points) || pointsProblem(s.points, `${what}.points`))) return `${what}.points must be an array of { x, y, pressure? }`;
    if (s.size !== undefined && !num(s.size)) return `${what}.size must be a finite number`;
    if (s.opacity !== undefined && !num(s.opacity)) return `${what}.opacity must be a finite number`;
    if (s.replay !== 'none') return `${what}.replay must be "none" (a stamp reads a source the record does not carry)`;
    return typeof s.why === 'string' && s.why.trim() ? null : `${what}.why must say why it cannot be replayed`;
  }
  return `${what}.kind "${String(s.kind)}" is not one of density, conv, stamp (absent: the paint engine's record)`;
}

// ---------------------------------------------------------- replayed ----

/** A density record as a live stroke over `store` — the shared density brush
 *  fed the recorded points, in order. Nothing is committed until the caller
 *  commits (`stroke.commit()` gives the tiles before and after). A stroke
 *  painted inside a selection is exact again only when `selection` is that
 *  same plane; lock-alpha is the caller's to gate (the editor gates on the
 *  layer's flag). */
export function replayDensity(store: RasterStore, rec: DensityStroke, selection: Uint8Array | null = null, selectionWidth = 0): Stroke {
  const stroke = new Stroke(store, { opacity: rec.opacity, eraser: rec.tool === 'eraser', color: [rec.color[0], rec.color[1], rec.color[2]], selection, selectionWidth }, { diameter: rec.size, hardness: rec.hardness });
  for (const p of rec.points) stroke.lineTo(p.x, p.y, p.pressure);
  return stroke;
}

/** The density strokes among `strokes` painted alone, over nothing: their
 *  own pixels in the points' space, at `width`×`height`. What a stroke adds
 *  to whatever it was painted on — the picture of the hand without the
 *  canvas under it. Erasers paint nothing here; other kinds are not density
 *  strokes and paint nothing either. */
export function densityStrokesAlone(strokes: readonly HandStroke[], width: number, height: number): Uint8ClampedArray {
  const store = new RasterStore(width, height);
  for (const s of strokes) {
    if (!isDensity(s) || s.tool === 'eraser') continue;
    replayDensity(store, s).commit();
  }
  const out = new Uint8ClampedArray(width * height * 4);
  store.exportTo(out, width);
  return out;
}

// ----------------------------------------------------------- summary ----

/** How many strokes, of what, and whether they can be made again — what the
 *  agent reads of a revision at a glance; the records themselves are in the
 *  manifest. */
export interface HandSummary {
  total: number;
  exact: number;
  approx: number;
  none: number;
  byKind: Record<StrokeKind, number>;
  /** strokes per tool, in order of first appearance */
  tools: Array<{ tool: string; count: number }>;
  /** the spaces the points are in */
  spaces: Array<'layer' | 'doc'>;
  /** where the strokes lie — the bounding box of every point, when they all
   *  share one space (layer-local and document points cannot be boxed together) */
  bounds: { space: 'layer' | 'doc'; box: [number, number, number, number] } | null;
  /** each reason a stroke cannot be replayed, once */
  noneWhy: string[];
}

export function handSummary(strokes: readonly HandStroke[]): HandSummary {
  const out: HandSummary = {
    total: strokes.length, exact: 0, approx: 0, none: 0,
    byKind: { engine: 0, density: 0, conv: 0, stamp: 0 }, tools: [], spaces: [], bounds: null, noneWhy: [],
  };
  const boxes = new Map<'layer' | 'doc', [number, number, number, number]>();
  for (const s of strokes) {
    out.byKind[strokeKind(s)]++;
    if (replayOf(s) === 'exact') out.exact++;
    else if (replayOf(s) === 'approx') out.approx++;
    else {
      out.none++;
      if (isStamp(s) && !out.noneWhy.includes(s.why)) out.noneWhy.push(s.why);
    }
    const tool = toolOf(s);
    const row = out.tools.find((t) => t.tool === tool);
    if (row) row.count++;
    else out.tools.push({ tool, count: 1 });
    const space = spaceOf(s);
    if (!out.spaces.includes(space)) out.spaces.push(space);
    if (s.points && s.points.length) {
      const box = boxes.get(space) ?? [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of s.points) {
        box[0] = Math.min(box[0], p.x);
        box[1] = Math.min(box[1], p.y);
        box[2] = Math.max(box[2], p.x);
        box[3] = Math.max(box[3], p.y);
      }
      boxes.set(space, box);
    }
  }
  if (boxes.size === 1) {
    const [space, box] = [...boxes][0]!;
    out.bounds = { space, box };
  }
  return out;
}

// ------------------------------------------------------------- delta ----

/** a history entry's tiles, as the editor keeps them: the touched tiles
 *  before and after the stroke, in the layer's raster (or its mask's) */
export interface TileEdit {
  before: Map<string, Uint8ClampedArray>;
  after: Map<string, Uint8ClampedArray>;
  /** true when the tiles belong to the layer's mask raster */
  mask?: boolean;
  /** true when the stroke erases (the eraser, the background eraser): where it
   *  took alpha away is marked, not shown as a colour */
  erase?: boolean;
}

/** The colours the overlay marks the hand by: a pixel erased, and a stroke
 *  painted on the mask. */
export const HAND_ERASED: readonly [number, number, number, number] = [255, 59, 48, 235];
export const HAND_MASK: readonly [number, number, number, number] = [0, 190, 255, 255];

/** What the hand changed on a raster, stroke by stroke: for every pixel
 *  whose bytes differ between a tile before and after a stroke, the pixel as
 *  it is now — red where an erasing stroke took its alpha away, cyan when the
 *  stroke painted the mask. (Only an erasing stroke marks alpha it took away:
 *  a blur spreads alpha thin at an edge and a clone stamp replaces it whole,
 *  and neither is an erasure.) A later stroke over an earlier one wins, as it
 *  did on the canvas; a pixel a stroke touched and a later one painted back
 *  stays marked, for the hand was there. This is the overlay of a
 *  correction: the owner's strokes alone, not the layer under them. */
export function strokeDelta(edits: readonly TileEdit[], width: number, height: number): { rgba: Uint8ClampedArray; changed: number; erased: number } {
  const out = new Uint8ClampedArray(width * height * 4);
  // what has been marked already — a pixel the hand came back to counts once
  const marked = new Uint8Array(width * height);
  const gone = new Uint8Array(width * height);
  let changed = 0;
  let erased = 0;
  for (const edit of edits) {
    for (const [key, after] of edit.after) {
      const before = edit.before.get(key);
      const [tx, ty] = key.split(',').map(Number) as [number, number];
      const x0 = tx * TILE;
      const y0 = ty * TILE;
      const cols = Math.min(TILE, width - x0);
      const rows = Math.min(TILE, height - y0);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const s = (y * TILE + x) * 4;
          if (before && before[s] === after[s] && before[s + 1] === after[s + 1] && before[s + 2] === after[s + 2] && before[s + 3] === after[s + 3]) continue;
          const px = (y0 + y) * width + (x0 + x);
          if (!marked[px]) {
            marked[px] = 1;
            changed++;
          }
          const d = px * 4;
          if (edit.mask) {
            out.set(HAND_MASK, d);
          } else if (edit.erase && after[s + 3] < (before ? before[s + 3] : 255)) {
            out.set(HAND_ERASED, d);
            if (!gone[px]) {
              gone[px] = 1;
              erased++;
            }
          } else {
            out[d] = after[s];
            out[d + 1] = after[s + 1];
            out[d + 2] = after[s + 2];
            out[d + 3] = after[s + 3];
          }
        }
      }
    }
  }
  return { rgba: out, changed, erased };
}
