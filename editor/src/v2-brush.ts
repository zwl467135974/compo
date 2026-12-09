/**
 * The editor's brush engine route (T11/T12): hand-painted brush and eraser
 * strokes run through the wasm paint engine (`paint-engine.ts` →
 * compo_paint_wasm.wasm) — pressure→size, flow, scatter, the coverage-with-cap
 * ink model. The legacy TS density brush (src/paint/stroke.ts) stays under the
 * hood only for historical `density` records / old recipes (D2) and the narrow
 * fallback cases (unloaded wasm, over-cap selections).
 *
 * `tryCreate` at pointer-down (engine pre-warmed at boot; until it resolves
 * the first strokes fall back to the TS engine), `lineTo` per move feeds the
 * persistent renderer and composites the changed tiles into display copies
 * handed to `onTiles`, `finish` settles the tail and `tools2d` bakes the tiles
 * into the store with before/after undo data.
 *
 * What a stroke is painted under — the layer's transparency lock, and the
 * selection it is clipped to — goes with it (format v27; `context` on the
 * spec): the live renderers take the plane as bytes, and the record and the
 * one-shot op carry it in its record form (`src/paint/stroke-context.ts`), so
 * a replay is the same pixels. A mask-target stroke (format v28; `target:
 * 'mask'`) seeds from the normalized opaque gray mask plane (`maskPlane`),
 * paints under the transparency lock with the colour's luma (the eraser a
 * black brush), and carries `target: 'mask'` without `lockAlpha`. Only a
 * selection too large for both delta1 and zlib falls back to the TS engine.
 * The mixer and the canvas grain paint through the one-shot session entry at
 * pen-up (`tools2d`'s `mixerStroke`: the live renderers have no mixing
 * semantics, and a preview without the texture would misreport the stroke) —
 * on pixels and on a mask alike; the grain rides beside `brush` as the op's
 * own field (`v2Grain`, format v30), and on a mask the mixer paints as the
 * plain brush, the engine's own rule. The buffer seeds from store.peek tiles.
 */
import { RasterStore, TILE, tileKey } from '../../src/paint/tiles.js';
import { loadPaintEngine, type PaintEngine, type PaintSession, type PaintDamage, type LiveStroke } from './paint-engine.js';
import { type PenPose } from './pen-input.js';
import { maskPlane, type SelectionRle, type StrokeGrain } from '../../src/paint/stroke-context.js';

/** Pre-warmed at editor boot; null until resolved (or on failure). */
let enginePromise: Promise<PaintEngine | null> | null = null;

export function warmV2(): Promise<PaintEngine | null> {
  if (!enginePromise) {
    enginePromise = loadPaintEngine().catch(() => null);
  }
  return enginePromise;
}

export interface V2BrushSpec {
  size: number;
  hardness: number;
  opacity: number;
  flow: number;
  color: [number, number, number];
  erase: boolean;
  pressureSize: boolean;
  /** The 设置 dialog's extras (flat keys) — translateExtras reshapes them
   *  into the engine's section-shaped brush JSON. */
  extras?: Record<string, unknown>;
  /** Stroke smoothing (PS Smoothing): applied INSIDE the engine walk, so
   *  the stroke record's raw points replay exactly. */
  smoothing?: { enabled: boolean; amount: number; pulledString: boolean; oneEuro?: boolean };
  /** Paint symmetry (T13): the stroke's mirror passes. */
  symmetry?: V2Symmetry;
  /** What the stroke is painted under (format v27): the layer's transparency
   *  lock, and the selection — its record form for the record and the
   *  one-shot op, its bytes (w·h, 0..255) for the live renderers. */
  context?: { lockAlpha?: boolean; selection?: SelectionRle | null; plane?: Uint8Array | null };
  /** Present when the stroke paints a layer mask (format v28): opaque gray
   *  plane, painted under the lock with the colour's luma (eraser = black). */
  target?: 'mask';
}

const clamp01 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** What may drive a dynamic (the engine's `Control`, minus the two direction
 *  controls, which are angle's alone). */
const CONTROLS = new Set(['off', 'fade', 'penPressure', 'penTilt', 'stylusWheel', 'rotation']);
const isControl = (v: unknown): v is string => typeof v === 'string' && CONTROLS.has(v);
/** Angle takes the two direction controls as well: the first segment's, and
 *  the stroke's current one. */
const ANGLE_CONTROLS = new Set([...CONTROLS, 'initialDirection', 'direction']);
const isAngleControl = (v: unknown): v is string => typeof v === 'string' && ANGLE_CONTROLS.has(v);

/**
 * Sample the engine's monotone cubic (Fritsch–Carlson) through `raw` —
 * sanitised the same way as curve.rs: clamp, sort, one point per input
 * (later output wins), monotone outputs, FC tangents with the 3-limiter.
 * Null = fewer than two usable points = linear. Exported for the tests and
 * the dialog's curve editor preview.
 */
export function fcSample(raw: [number, number][], steps: number): [number, number][] | null {
  const pts = raw
    .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map((p) => [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const dedup: [number, number][] = [];
  for (const p of pts) {
    const last = dedup[dedup.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 1e-6) last[1] = p[1];
    else dedup.push([p[0], p[1]]);
  }
  if (dedup.length > 16) dedup.length = 16;
  let prev = 0;
  for (const p of dedup) {
    prev = Math.max(p[1], prev);
    p[1] = prev;
  }
  const n = dedup.length;
  if (n < 2) return null;
  const d: number[] = [];
  for (let k = 0; k < n - 1; k++) d.push((dedup[k + 1][1] - dedup[k][1]) / (dedup[k + 1][0] - dedup[k][0]));
  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let k = 1; k < n - 1; k++) m[k] = d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2;
  for (let k = 0; k < n - 1; k++) {
    if (d[k] === 0) {
      m[k] = 0;
      m[k + 1] = 0;
      continue;
    }
    const a = m[k] / d[k];
    const b = m[k + 1] / d[k];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[k] = t * a * d[k];
      m[k + 1] = t * b * d[k];
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const x = dedup[0][0] + ((dedup[n - 1][0] - dedup[0][0]) * i) / steps;
    let k = 0;
    while (k < n - 2 && dedup[k + 1][0] <= x) k++;
    const [xa, ya, ma] = [dedup[k][0], dedup[k][1], m[k]];
    const [xb, yb, mb] = [dedup[k + 1][0], dedup[k + 1][1], m[k + 1]];
    const h = xb - xa || 1e-9;
    const t = (x - xa) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    let y = (2 * t3 - 3 * t2 + 1) * ya + (t3 - 2 * t2 + t) * h * ma + (-2 * t3 + 3 * t2) * yb + (t3 - t2) * h * mb;
    y = Math.min(Math.max(y, Math.min(ya, yb)), Math.max(ya, yb));
    out.push([x, y]);
  }
  return out;
}

type Json = Record<string, unknown>;

const isJsonObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The options bar's and the tool's own — `buildV2Brush` writes them after
 *  the extras, from the bar and the tool. `locks` is preset-switch state
 *  (which sections survive the next pick), not a brush's behaviour. */
const NOT_CARRIED = new Set(['size', 'hardness', 'opacity', 'flow', 'color', 'erase', 'pressureSize', 'seed', 'locks', 'carry']);
/** Written by `translateExtras` from the flat keys: `applyPreset` mirrors a
 *  preset's values into them, so a preset has nothing left to carry here. */
const FLAT_OWNED = new Set(['spacing', 'spacingEnabled', 'spacingInRadii', 'wetEdges', 'noise', 'tip', 'pose']);
/** Per section, the leaves `translateExtras` writes from the flat keys. The
 *  rest of a section the preset has switched on is carried; a section it has
 *  switched off is not carried at all — switched on in the dialog, that one
 *  starts from the dialog's defaults and not from another preset's numbers. */
const SECTION_OWNED: Record<string, string[]> = {
  scattering: ['enabled', 'bothAxes', 'scatter.jitter'],
  shapeDynamics: [
    'enabled', 'flipXJitter', 'flipYJitter', 'tiltScale', 'brushProjection',
    'size.jitter', 'size.control', 'size.fadeSteps', 'size.curve', 'size.minimum',
    'angle.jitter', 'angle.control', 'angle.fadeSteps',
    'roundness.jitter', 'roundness.control', 'roundness.fadeSteps', 'roundness.minimum',
  ],
  transfer: ['enabled', 'opacity.control', 'opacity.curve', 'opacity.fadeSteps', 'flow.control', 'flow.curve', 'flow.fadeSteps', 'wetness.jitter'],
  colorDynamics: ['enabled', 'hueJitter', 'saturationJitter'],
  texture: ['enabled', 'scale', 'depth', 'mode', 'pattern.procedural.style', 'pattern.procedural.size', 'pattern.procedural.seed'],
  dualBrush: ['enabled', 'size', 'hardness', 'spacing', 'scatter'],
};

/** A section minus the leaves at `owned` (dotted paths); null when nothing is left. */
function unowned(src: Json, owned: string[], prefix = ''): Json | null {
  const out: Json = {};
  for (const [k, v] of Object.entries(src)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (owned.includes(path)) continue;
    const inner = isJsonObject(v) ? unowned(v, owned, path) : null;
    if (inner) out[k] = inner;
    else if (!isJsonObject(v)) out[k] = structuredClone(v);
  }
  return Object.keys(out).length ? out : null;
}

/** What a picked preset carries that neither the bar nor the dialog's
 *  controls write: the tip's angle, roundness and flips, the blend mode, the
 *  smoothing, a scatter count, a foreground/background jitter, a texture's
 *  brightness, a dual brush's mode, and every section the dialog never heard
 *  of — the rest of the spec the controls edit (预设即规格基础). It rides the
 *  extras as `carry`, and `translateExtras` writes it back under what the
 *  controls wrote. Until 2026-12-09 a pick mirrored what had a control and
 *  dropped the rest. Exported for the tests. */
export function v2Carry(preset: Json): Json {
  const carry: Json = {};
  for (const [k, v] of Object.entries(preset)) {
    if (NOT_CARRIED.has(k) || FLAT_OWNED.has(k)) continue;
    const owned = SECTION_OWNED[k];
    if (owned) {
      if (!isJsonObject(v) || v.enabled !== true) continue;
      const rest = unowned(v, owned);
      if (rest) carry[k] = rest;
      continue;
    }
    carry[k] = structuredClone(v);
  }
  return carry;
}

/** The carried fields under what the controls wrote: a carried leaf never
 *  replaces one of theirs, and a section they left off is not opened. */
function fillCarry(out: Json, carry: Json): void {
  for (const [k, v] of Object.entries(carry)) {
    const have = out[k];
    // a section the controls left off stays off: its carried leaves alone
    // would be a section without `enabled`
    if (k in SECTION_OWNED && !isJsonObject(have)) continue;
    if (!isJsonObject(v)) {
      if (have === undefined) out[k] = v;
      continue;
    }
    if (have === undefined) out[k] = structuredClone(v);
    else if (isJsonObject(have)) fillCarry(have, v);
  }
}

/**
 * The dialog's flat extras keys → the engine's section-shaped brush JSON
 * (serde camelCase). Every dynamics section carries `enabled: true` when
 * written — the engine gates each section on it. A drawn curve implies its
 * control (pen pressure), since a curve without a control never applies —
 * unless the control was set to off, which is written as such and wins.
 * Exported for the tests.
 */
export function translateExtras(ex: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const num = (k: string): number | undefined => (typeof ex[k] === 'number' && Number.isFinite(ex[k]) ? (ex[k] as number) : undefined);

  if (num('spacing') !== undefined) {
    out.spacing = Math.min(1, Math.max(0.01, ex.spacing as number));
    out.spacingEnabled = true;
  }
  if (ex.spacingEnabled === false) out.spacingEnabled = false;

  // Shape dynamics: size/angle/roundness jitter, their controls (fade / pen
  // pressure / pen tilt / barrel rotation / wheel; angle also the two direction
  // controls), the size curve, the minimums, flip jitter, tilt scale, projection.
  // One fade length for every channel that fades (Photoshop has one per row).
  const fadeSteps = (): number => Math.round(num('fadeSteps') ?? 60);
  const sizeDyn: Record<string, unknown> = {};
  const sd: Record<string, unknown> = {};
  if (num('sizeJitter') !== undefined) sizeDyn.jitter = clamp01(ex.sizeJitter);
  // the control as chosen, written as chosen: an explicit 'off' must win over
  // "a drawn curve implies its control" below
  if (isControl(ex.sizeControl)) sizeDyn.control = ex.sizeControl;
  if (ex.sizeControl === 'fade') sizeDyn.fadeSteps = fadeSteps();
  // Photoshop's Minimum Diameter: how far the control and the jitter may thin the tip
  if (num('sizeMinimum') !== undefined) sizeDyn.minimum = clamp01(ex.sizeMinimum);
  if (Array.isArray(ex.sizeCurve) && ex.sizeCurve.length >= 2) {
    sizeDyn.curve = ex.sizeCurve;
    if (!sizeDyn.control) {
      // the full Shape Dynamics row, not the pressureSize shortcut — it wins
      // over it in the engine and carries the curve
      sizeDyn.control = 'penPressure';
    }
  }
  if (Object.keys(sizeDyn).length > 0) {
    sd.enabled = true;
    sd.size = sizeDyn;
  }
  // Angle Jitter: the engine adds the control's angle and the jitter's share of
  // ±180° (an angle control ignores a response curve, so none is carried)
  const angleDyn: Record<string, unknown> = {};
  if (num('angleJitter') !== undefined) angleDyn.jitter = clamp01(ex.angleJitter);
  if (isAngleControl(ex.angleControl)) {
    angleDyn.control = ex.angleControl;
    if (ex.angleControl === 'fade') angleDyn.fadeSteps = fadeSteps();
  }
  if (Object.keys(angleDyn).length > 0) {
    sd.enabled = true;
    sd.angle = angleDyn;
  }
  // Roundness Jitter: the control runs from Minimum Roundness up to the tip's own
  const roundDyn: Record<string, unknown> = {};
  if (num('roundnessJitter') !== undefined) roundDyn.jitter = clamp01(ex.roundnessJitter);
  if (isControl(ex.roundnessControl)) {
    roundDyn.control = ex.roundnessControl;
    if (ex.roundnessControl === 'fade') roundDyn.fadeSteps = fadeSteps();
  }
  if (num('roundnessMinimum') !== undefined) roundDyn.minimum = clamp01(ex.roundnessMinimum);
  if (Object.keys(roundDyn).length > 0) {
    sd.enabled = true;
    sd.roundness = roundDyn;
  }
  // Flip Jitter: every dab takes the tip mirrored or not, at random
  if (ex.flipXJitter === true) {
    sd.enabled = true;
    sd.flipXJitter = true;
  }
  if (ex.flipYJitter === true) {
    sd.enabled = true;
    sd.flipYJitter = true;
  }
  // Tilt Scale (0..2 = 0–200 %) and Brush Projection: the engine reads them
  // when a tilt is in play — a pen's, or Brush Pose's
  if (num('tiltScale') !== undefined) {
    sd.enabled = true;
    sd.tiltScale = Math.min(2, Math.max(0, ex.tiltScale as number));
  }
  if (ex.brushProjection === true) {
    sd.enabled = true;
    sd.brushProjection = true;
  }
  if (Object.keys(sd).length > 0) out.shapeDynamics = sd;

  // Scattering
  if (ex.scatterEnabled === true || num('scatterJitter') !== undefined) {
    const sc: Record<string, unknown> = { enabled: true, scatter: { jitter: clamp01(ex.scatterJitter) } };
    if (ex.scatterBothAxes === true) sc.bothAxes = true;
    out.scattering = sc;
  }

  // Color dynamics
  const cd: Record<string, unknown> = {};
  if (num('hueJitter') !== undefined) cd.hueJitter = clamp01(ex.hueJitter);
  if (num('saturationJitter') !== undefined) cd.saturationJitter = clamp01(ex.saturationJitter);
  if (Object.keys(cd).length > 0) out.colorDynamics = { enabled: true, ...cd };

  // Transfer: opacity/flow controls + curves (fade rides the same fade length)
  const dyn = (ctrlKey: string, curveKey: string): Record<string, unknown> | null => {
    const d: Record<string, unknown> = {};
    if (isControl(ex[ctrlKey])) {
      d.control = ex[ctrlKey];
      if (ex[ctrlKey] === 'fade') d.fadeSteps = fadeSteps();
    }
    if (Array.isArray(ex[curveKey]) && (ex[curveKey] as unknown[]).length >= 2) {
      d.curve = ex[curveKey];
      if (!d.control) d.control = 'penPressure';
    }
    return Object.keys(d).length > 0 ? d : null;
  };
  const tr: Record<string, unknown> = {};
  const opDyn = dyn('opacityControl', 'opacityCurve');
  const flowDyn = dyn('flowControl', 'flowCurve');
  if (opDyn) tr.opacity = opDyn;
  if (flowDyn) tr.flow = flowDyn;
  // 混色笔的逐 dab 湿度抖动 (T17)——引擎仅在 transfer 启用时读取
  if (num('wetnessJitter') !== undefined) tr.wetness = { jitter: clamp01(ex.wetnessJitter) };
  if (Object.keys(tr).length > 0) out.transfer = { enabled: true, ...tr };

  if (ex.wetEdges === true) out.wetEdges = true;
  if (ex.noise === true) out.noise = true;
  // 对数空间间距 (T19)：按半径计步——大笔尖步数减半
  if (ex.spacingInRadii === true) out.spacingInRadii = true;

  // Texture (procedural patterns; an explicit tile rides the same shape)
  if (ex.textureEnabled === true) {
    out.texture = {
      enabled: true,
      pattern: { procedural: { style: typeof ex.textureStyle === 'string' ? ex.textureStyle : 'noise', size: 128, seed: 1 } },
      scale: typeof ex.textureScale === 'number' && ex.textureScale > 0 ? ex.textureScale : 1,
      depth: typeof ex.textureDepth === 'number' ? clamp01(ex.textureDepth) || 0.01 : 1,
      ...(typeof ex.textureMode === 'string' ? { mode: ex.textureMode } : {}),
    };
  }

  // Image tip (the engine's GrayTile serde form: base64 of little-endian u16)
  const tip = ex.tipImage as { width: number; height: number; data: string } | undefined;
  if (tip && typeof tip.width === 'number' && typeof tip.height === 'number' && typeof tip.data === 'string') {
    out.tip = { sampled: { width: tip.width, height: tip.height, data: tip.data } };
  }

  // Dual brush
  if (ex.dualEnabled === true) {
    out.dualBrush = {
      enabled: true,
      size: Math.max(1, num('dualSize') ?? 20),
      hardness: typeof ex.dualHardness === 'number' ? clamp01(ex.dualHardness) : 1,
      spacing: Math.min(1, Math.max(0.01, num('dualSpacing') ?? 0.25)),
      scatter: clamp01(ex.dualScatter),
    };
  }

  // Pass through engine-shaped fields the dialog doesn't manage (a picked
  // preset carries them). The options-bar-owned core (size/hardness/opacity/
  // flow/color) deliberately does NOT pass through — those come from the spec.
  for (const k of ['mode', 'aliased', 'angle', 'roundness', 'flipX', 'flipY', 'smoothing', 'pose', 'mixer', 'protectTexture', 'locks', 'background']) {
    if (ex[k] !== undefined) out[k] = ex[k];
  }
  // what a picked preset carries beyond the controls, under what they wrote
  if (isJsonObject(ex.carry)) fillCarry(out, ex.carry);
  return out;
}

/** The canvas grain a stroke is painted under (T17 slice 2), as the op carries
 *  it — and its record beside `brush` (format v30): the dialog's flat keys
 *  reshaped, null unless it is switched on. It is not a brush field: the
 *  engine folds it into the stroke's gate, so only the ink is textured — the
 *  raster under it stays, the eraser removes by it, and on a mask it shows as
 *  luma. Exported for the tests. */
export function v2Grain(ex: Record<string, unknown>): StrokeGrain | null {
  if (ex.grainEnabled !== true) return null;
  const style = ex.grainStyle;
  return {
    style: style === 'noise' || style === 'paper' || style === 'dots' ? style : 'canvas',
    size: typeof ex.grainSize === 'number' && ex.grainSize >= 8 ? Math.round(ex.grainSize) : 128,
    seed: 1,
    depth: typeof ex.grainDepth === 'number' ? clamp01(ex.grainDepth) || 0.01 : 0.5,
  };
}

/** One sample as the engine was fed it. `pressure` is always there; the pose
 *  fields are written only when a pen reported them and they are not the rest
 *  pose, so a mouse's record reads exactly as it did before (the record's
 *  point shape has carried them since format v13). */
export interface V2StrokePoint {
  x: number;
  y: number;
  pressure: number;
  tiltX?: number;
  tiltY?: number;
  rotation?: number;
  wheel?: number;
}

/** One sample as the engine was fed it — the live route (`lineTo`) and the
 *  one-shot routes (`tools2d`'s mixer and canvas grain) both build theirs
 *  here, so a record replays the stroke the engine saw whichever way it
 *  painted. */
export function v2Sample(x: number, y: number, pressure: number, pose?: PenPose): V2StrokePoint {
  return pose ? { x, y, pressure, ...pose } : { x, y, pressure };
}

/** One stroke's replay record (v13 strokes-as-data): the exact brush JSON
 *  the engine ran (seed pinned) + the points fed. */
export interface V2StrokeRecord {
  brush: Record<string, unknown>;
  points: V2StrokePoint[];
  seed: number;
  /** Present when the stroke painted with symmetry — a replay without it
   *  would render only one side. */
  symmetry?: V2Symmetry;
  /** Present when the stroke was painted under the lock, or inside a
   *  selection — the record carries what it needs to replay as it was painted. */
  lockAlpha?: true;
  selection?: SelectionRle;
  /** Present when the stroke painted a layer mask (format v28); never paired
   *  with `lockAlpha` (the lock is part of being a mask stroke). */
  target?: 'mask';
  /** Present when the stroke was painted under the canvas grain (format v30) —
   *  at the record's top level, never inside the brush: a replay without it
   *  would paint the stroke untextured. */
  grain?: StrokeGrain;
}

// ---------- 绘画对称（T13；引擎 symmetry.rs 的 TS 同式移植） ----------

export interface V2Symmetry {
  mode: 'vertical' | 'horizontal' | 'dual' | 'diagonal';
  /** 轴心（文档/图层局部坐标——与 points 同帧） */
  center: [number, number];
  /** 顺时针度数，相对模式初始方向 */
  rotation?: number;
}

const initialDir = (mode: V2Symmetry['mode']): number => (mode === 'horizontal' ? 0 : mode === 'diagonal' ? 45 : 90);

/** The axis directions (ports of PresetSymmetry::directions). */
export function symmetryDirections(mode: V2Symmetry['mode'], rotation = 0): Array<[number, number]> {
  const a = ((initialDir(mode) + rotation) * Math.PI) / 180;
  const first: [number, number] = [Math.cos(a), Math.sin(a)];
  return mode === 'dual' ? [first, [-first[1], first[0]]] : [first];
}

export function symmetryMirrorCount(mode: V2Symmetry['mode']): number {
  return mode === 'dual' ? 3 : 1;
}

/** Union of two damage rects (the pass damages merge for one landing). */
function unionDmg(a: PaintDamage, b: PaintDamage): PaintDamage {
  if (b.x1 <= b.x0 && b.y1 <= b.y0) return a;
  if (a.x1 <= a.x0 && a.y1 <= a.y0) return b;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

/** All reflected point sets — port of PresetSymmetry::reflected_passes:
 *  one per axis direction, plus the central inversion for dual. Pass i of
 *  the live mirrors corresponds to entry i. */
export function mirrorPasses(points: V2StrokePoint[], sym: V2Symmetry): V2StrokePoint[][] {
  // the position is reflected; the pressure and the pose ride along unchanged
  const reflect = (p: V2StrokePoint, d: [number, number]): V2StrokePoint => {
    const dx = p.x - sym.center[0];
    const dy = p.y - sym.center[1];
    const along = dx * d[0] + dy * d[1];
    return { ...p, x: sym.center[0] + 2 * along * d[0] - dx, y: sym.center[1] + 2 * along * d[1] - dy };
  };
  const copies = symmetryDirections(sym.mode, sym.rotation).map((d) => points.map((p) => reflect(p, d)));
  if (sym.mode === 'dual') {
    copies.push(points.map((p) => ({ ...p, x: 2 * sym.center[0] - p.x, y: 2 * sym.center[1] - p.y })));
  }
  return copies;
}

/** Clip the infinite axes to document bounds (port of PresetSymmetry::segments)
 *  — the overlay draws these. */
export function symmetryAxes(sym: V2Symmetry, w: number, h: number): Array<[[number, number], [number, number]]> {
  return symmetryDirections(sym.mode, sym.rotation)
    .map((d) => {
      let lo = -Infinity;
      let hi = Infinity;
      const origins: [number, number] = sym.center;
      const extents: [number, number] = [w, h];
      for (let k = 0; k < 2; k++) {
        const o = origins[k];
        const dir = d[k];
        const extent = extents[k];
        if (Math.abs(dir) < 1e-12) {
          if (o < 0 || o > extent) return null;
        } else {
          const a = -o / dir;
          const b = (extent - o) / dir;
          lo = Math.max(lo, Math.min(a, b));
          hi = Math.min(hi, Math.max(a, b));
        }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
      return [
        [sym.center[0] + lo * d[0], sym.center[1] + lo * d[1]],
        [sym.center[0] + hi * d[0], sym.center[1] + hi * d[1]],
      ] as [[number, number], [number, number]];
    })
    .filter((s): s is [[number, number], [number, number]] => s !== null);
}

/** A session over the store's CURRENT raster (the mixer's session painter and
 *  crash recovery; freed by the caller). With `mask: true`, normalizes the
 *  seed to an opaque gray plane (`maskPlane`). null when the engine isn't
 *  loaded. */
export function v2SessionFor(store: RasterStore, mask = false): import('./paint-engine.js').PaintSession | null {
  if (!v2Engine) return null;
  const len = store.width * store.height * 4;
  const seed = new Uint8Array(len);
  seedFromStore(store, seed);
  if (mask) maskPlane(seed);
  return v2Engine.session(seed, store.width, store.height);
}

/** Copy the store's tiles into a fresh doc-space RGBA8 buffer (the session
 *  seed). */
function seedFromStore(store: RasterStore, seed: Uint8Array): void {
  for (let ty = 0; ty * TILE < store.height; ty++) {
    for (let tx = 0; tx * TILE < store.width; tx++) {
      const base = store.peek(tx, ty);
      if (!base) continue;
      const cols = Math.min(TILE, store.width - tx * TILE);
      const rows = Math.min(TILE, store.height - ty * TILE);
      for (let y = 0; y < rows; y++) {
        const src = y * TILE * 4;
        const dst = ((ty * TILE + y) * store.width + tx * TILE) * 4;
        for (let x = 0; x < cols; x++) {
          seed[dst + x * 4] = base[src + x * 4];
          seed[dst + x * 4 + 1] = base[src + x * 4 + 1];
          seed[dst + x * 4 + 2] = base[src + x * 4 + 2];
          seed[dst + x * 4 + 3] = base[src + x * 4 + 3];
        }
      }
    }
  }
}

/** Build the engine brush JSON from the spec (core fields + the translated
 *  extras + smoothing + a PINNED jitter seed — the engine otherwise derives
 *  it from Rust Debug formatting, which TS cannot reproduce). Shared by the
 *  live path and the mixer's session painter. */
export function buildV2Brush(spec: V2BrushSpec): Record<string, unknown> {
  const isMask = spec.target === 'mask';
  const extras = translateExtras(spec.extras ?? {});
  if (isMask) {
    // mask strokes are gray luma on an opaque gray plane: the mixer is no mask
    // tool (the engine would paint it as the plain brush), and colour dynamics
    // / background do not apply
    delete extras.mixer;
    delete extras.colorDynamics;
    delete extras.background;
  }
  const color: [number, number, number, number] = isMask
    ? (() => {
        if (spec.erase) return [0, 0, 0, 1];
        const l = spec.color[0] === spec.color[1] && spec.color[1] === spec.color[2]
          ? spec.color[0] / 255
          : Math.min(1, Math.max(0, (0.2126 * spec.color[0] + 0.7152 * spec.color[1] + 0.0722 * spec.color[2]) / 255));
        return [l, l, l, 1];
      })()
    : [spec.color[0] / 255, spec.color[1] / 255, spec.color[2] / 255, 1];
  return {
    size: spec.size,
    hardness: spec.hardness,
    opacity: spec.opacity,
    flow: spec.flow,
    color,
    erase: isMask ? false : spec.erase,
    pressureSize: spec.pressureSize,
    spacing: 0.02,
    // the dialog's extras over the defaults (a preset carries its own
    // size/spacing — the preset IS the spec basis)
    ...extras,
    // smoothing rides the engine's Smoother (exponential catch-up or
    // pulled string) — raw points in, deterministic path out
    ...(spec.smoothing ? { smoothing: spec.smoothing } : {}),
    seed: (Math.random() * 0xffffffff) >>> 0,
  };
}

/** what a stroke is painted under, as the engine object keeps it */
export interface StrokeCtx {
  lockAlpha: boolean;
  selection: SelectionRle | null;
}

export class V2StrokeEngine {
  /** tiles whose display content the last update changed */
  onTiles: ((tiles: Array<{ key: string; tile: Uint8ClampedArray }>) => void) | null = null;
  broken = false;
  private readonly ls: LiveStroke;
  private readonly store: RasterStore;
  private readonly brush: Record<string, unknown>;
  private readonly sym: V2Symmetry | null;
  private readonly ctx: StrokeCtx;
  private readonly isMask: boolean;
  /** One live renderer per reflected pass (symmetry); pass i mirrors onto
   *  mirrorPasses(pts, sym)[i]. */
  private readonly mirrors: LiveStroke[];
  /** The exact union re-render's tiles (filled at finish by commitExact). */
  private exactTiles: Map<string, Uint8ClampedArray> | null = null;
  private readonly pts: V2StrokePoint[] = [];
  private readonly baselines = new Map<string, Uint8ClampedArray>();
  private readonly touched = new Set<string>();
  private lastX: number | null = null;
  private lastY: number | null = null;

  private constructor(ls: LiveStroke, store: RasterStore, brush: Record<string, unknown>, sym: V2Symmetry | null, mirrors: LiveStroke[], ctx: StrokeCtx, isMask: boolean) {
    this.ls = ls;
    this.store = store;
    this.brush = brush;
    this.sym = sym;
    this.mirrors = mirrors;
    this.ctx = ctx;
    this.isMask = isMask;
  }

  static tryCreate(store: RasterStore, spec: V2BrushSpec): V2StrokeEngine | null {
    if (!v2Engine) return null;
    // the live renderers made so far: freed when a later step throws, so a
    // fallback (a shell without the context entry) leaks no renderer
    const made: LiveStroke[] = [];
    try {
      const isMask = spec.target === 'mask';
      const brush = buildV2Brush(spec);
      const len = store.width * store.height * 4;
      const seed = new Uint8Array(len);
      seedFromStore(store, seed);
      if (isMask) maskPlane(seed);
      const ls = v2Engine.liveStroke(seed, store.width, store.height, brush, 3);
      made.push(ls);
      // symmetry mirrors (T13): one live renderer per reflected pass, each
      // seeded with the same pre-stroke raster. The LIVE preview composites
      // the passes independently (max-alpha merge in tilePixels — axis
      // overlaps read slightly darker than final); the COMMIT re-renders the
      // exact union through the op path (commitExact), so what lands on the
      // layer — and what the record replays — is always exact.
      const sym = spec.symmetry;
      const mirrors: LiveStroke[] = [];
      if (sym) {
        for (let i = 0; i < symmetryMirrorCount(sym.mode); i++) {
          const mirror = v2Engine.liveStroke(seed, store.width, store.height, brush, 3);
          made.push(mirror);
          mirrors.push(mirror);
        }
      }
      // what the stroke is painted under, on every renderer before the first
      // point: a shell without the entry throws here, and the stroke is the
      // TS engine's (the caller falls back). A mask stroke always paints under
      // the lock (the plane stays opaque gray), while its record carries
      // `target: "mask"` instead of `lockAlpha`.
      const ctx = spec.context;
      const lockAlpha = isMask || ctx?.lockAlpha === true;
      if (lockAlpha || ctx?.plane) {
        for (const r of [ls, ...mirrors]) r.context(ctx?.plane ?? null, lockAlpha);
      }
      return new V2StrokeEngine(ls, store, brush, sym ?? null, mirrors, { lockAlpha: isMask ? false : ctx?.lockAlpha === true, selection: ctx?.selection ?? null }, isMask);
    } catch (e) {
      for (const r of made) r.free();
      console.warn('[v2] tryCreate threw → legacy fallback:', e);
      return null;
    }
  }


  /** Feed one pointer sample; composites the changed tiles and hands them to
   *  `onTiles`. Mirrors GpuStrokeEngine.lineTo. `pose` is what a pen reported
   *  (`penPose`); it reaches the live renderers and the record alike, so a
   *  replay sees the stroke the engine saw. */
  lineTo(x: number, y: number, pressure = 1, pose?: PenPose): void {
    if (this.broken) return;
    try {
      const sample = v2Sample(x, y, pressure, pose);
      const pts = [sample];
      this.pts.push(sample);
      this.ls.push(pts);
      // the mirror passes get their reflected feed (each pass's own Smoother
      // smooths it — replay-exact again)
      if (this.sym && this.mirrors.length) {
        const refl = mirrorPasses(pts, this.sym);
        refl.forEach((rp, i) => this.mirrors[i]?.push(rp));
      }
      let dmg = this.ls.composite();
      for (const m of this.mirrors) {
        const d = m.composite();
        dmg = unionDmg(dmg, d);
      }
      if (dmg.x1 <= dmg.x0 && dmg.y1 <= dmg.y0) {
        this.lastX = x;
        this.lastY = y;
        return;
      }
      this.lastX = x;
      this.lastY = y;
      this.landDamage(dmg.x0, dmg.y0, dmg.x1, dmg.y1);
    } catch (e) {
      console.warn('[v2] lineTo threw → stroke broken:', e);
      this.broken = true;
    }
  }

  /** End of stroke: the dabs that ending adds land — a lone first point
   *  above all; with symmetry the EXACT union re-render replaces the
   *  approximate live merge. Returns touched keys. */
  finish(): string[] {
    if (this.broken) return [...this.touched];
    try {
      // finish() composites what ending the stroke adds and says where. That
      // lands here and only here: a composite() after it reports nothing new,
      // so a click with no drag left no dot (measured: a stroke with moves adds
      // nothing at finish — off, ease, pulled string and One-Euro alike)
      let dmg = this.ls.finish();
      for (const m of this.mirrors) {
        dmg = unionDmg(dmg, m.finish());
      }
      if (dmg.x1 > dmg.x0 || dmg.y1 > dmg.y0) this.landDamage(dmg.x0, dmg.y0, dmg.x1, dmg.y1);
      if (this.sym) this.commitExact();
    } catch {
      this.broken = true;
    }
    return [...this.touched];
  }

  /** Release the engine-side live renderers and their wasm buffers. Call after
   *  committed tiles have been copied out (`tilePixels` / `baselinePixels`), or
   *  when cancelling a stroke. Idempotent. */
  free(): void {
    this.ls.free();
    for (const m of this.mirrors) m.free();
  }

  /** Re-render the whole stroke through the op path WITH the symmetry field
   *  — composite_union_many engine-side, one opacity ceiling on the axis.
   *  Runs on the PRE-stroke raster (the store is untouched until
   *  pushPaintHistory), so the committed tiles are exactly what an agent
   *  replay of the record produces. */
  private commitExact(): void {
    if (!v2Engine || this.pts.length === 0) return;
    try {
      const len = this.store.width * this.store.height * 4;
      const pre = new Uint8Array(len);
      seedFromStore(this.store, pre);
      if (this.isMask) maskPlane(pre);
      const session = v2Engine.session(pre, this.store.width, this.store.height);
      // the context rides the op as a record carries it: the one-shot entry reads both.
      // A mask stroke always runs under lockAlpha so the opaque gray plane stays opaque.
      const op: { brush: unknown; points: unknown[]; seed?: number; symmetry?: V2Symmetry; lockAlpha?: true; selection?: SelectionRle } = {
        brush: this.brush,
        points: this.pts,
        seed: this.brush.seed as number,
        ...(this.sym ? { symmetry: this.sym } : {}),
        ...(this.isMask || this.ctx.lockAlpha ? { lockAlpha: true as const } : {}),
        ...(this.ctx.selection ? { selection: this.ctx.selection } : {}),
      };
      const dmg = session.stroke(op);
      const out = this.isMask ? (() => { const b = session.bytes.slice(); maskPlane(b); return b; })() : session.bytes;
      this.exactTiles = new Map();
      const x0i = Math.max(0, Math.floor(dmg.x0 / TILE));
      const y0i = Math.max(0, Math.floor(dmg.y0 / TILE));
      const x1i = Math.floor(Math.min(this.store.width - 1, Math.max(dmg.x1 - 1, dmg.x0)) / TILE);
      const y1i = Math.floor(Math.min(this.store.height - 1, Math.max(dmg.y1 - 1, dmg.y0)) / TILE);
      for (let ty = y0i; ty <= y1i; ty++) {
        for (let tx = x0i; tx <= x1i; tx++) {
          const key = tileKey(tx, ty);
          this.touched.add(key);
          this.exactTiles.set(key, this.readTileFrom(out, tx, ty));
        }
      }
      session.free();
    } catch {
      // the exact re-render failed — the live merge stands (documented
      // approximation), the commit stays conservative
    }
  }

  /** The touched tiles' pixels (straight RGBA8) for the undo commit. */
  /** The stroke's replay record (v13 strokes-as-data): the exact brush JSON
   *  the engine ran + the points fed. Null before any point. */
  exportRecord(): V2StrokeRecord | null {
    if (this.pts.length === 0) return null;
    return {
      brush: { ...this.brush },
      points: this.pts.map((p) => ({ ...p })),
      seed: this.brush.seed as number,
      ...(this.sym ? { symmetry: { ...this.sym } } : {}),
      ...(!this.isMask && this.ctx.lockAlpha ? { lockAlpha: true as const } : {}),
      ...(this.ctx.selection ? { selection: this.ctx.selection } : {}),
      ...(this.isMask ? { target: 'mask' as const } : {}),
    };
  }

  /** The touched tiles' pixels (straight RGBA8) for the undo commit — the
   *  exact union re-render when symmetry ran, else pass 0's buffer. */
  tilePixels(key: string): Uint8ClampedArray {
    const exact = this.exactTiles?.get(key);
    if (exact) return exact;
    const [tx, ty] = key.split(',').map(Number);
    const x0 = tx * TILE, y0 = ty * TILE;
    const cols = Math.min(TILE, this.store.width - x0);
    const rows = Math.min(TILE, this.store.height - y0);
    const bufs = [this.ls.bytes, ...this.mirrors.map((m) => m.bytes)];
    const tile = new Uint8ClampedArray(TILE * TILE * 4);
    if (this.isMask) {
      // mask buffers are opaque gray planes (alpha is always 255): with symmetry
      // passes, pick the pass whose luma moved farthest from the baseline tile
      const base = bufs.length > 1 ? this.store.peek(tx, ty) : undefined;
      for (let y = 0; y < rows; y++) {
        const src = ((y0 + y) * this.store.width + x0) * 4;
        const dst = y * TILE * 4;
        for (let x = 0; x < cols; x++) {
          let bi = 0;
          if (bufs.length > 1) {
            const p = dst + x * 4;
            const baseL = base ? Math.round(0.2126 * base[p] + 0.7152 * base[p + 1] + 0.0722 * base[p + 2]) : 0;
            let bestDelta = -1;
            for (let i = 0; i < bufs.length; i++) {
              const d = Math.abs(bufs[i][src + x * 4] - baseL);
              if (d > bestDelta) {
                bestDelta = d;
                bi = i;
              }
            }
          }
          const r = bufs[bi][src + x * 4];
          const g = bufs[bi][src + x * 4 + 1];
          const b = bufs[bi][src + x * 4 + 2];
          const l = r === g && g === b ? r : Math.min(255, Math.max(0, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
          tile[dst + x * 4] = l;
          tile[dst + x * 4 + 1] = l;
          tile[dst + x * 4 + 2] = l;
          tile[dst + x * 4 + 3] = 255;
        }
      }
      return tile;
    }
    // merge the passes' buffers per pixel: max alpha wins (with its color) —
    // a display-time approximation of the engine's coverage union that never
    // reads darker than any single pass
    for (let y = 0; y < rows; y++) {
      const src = ((y0 + y) * this.store.width + x0) * 4;
      const dst = y * TILE * 4;
      for (let x = 0; x < cols; x++) {
        let best = 0;
        let bi = 0;
        for (let i = 0; i < bufs.length; i++) {
          const a = bufs[i][src + x * 4 + 3];
          if (a > best) {
            best = a;
            bi = i;
          }
        }
        tile[dst + x * 4] = bufs[bi][src + x * 4];
        tile[dst + x * 4 + 1] = bufs[bi][src + x * 4 + 1];
        tile[dst + x * 4 + 2] = bufs[bi][src + x * 4 + 2];
        tile[dst + x * 4 + 3] = best;
      }
    }
    return tile;
  }

  /** Copy one tile out of a full-canvas RGBA8 buffer. */
  private readTileFrom(buf: Uint8Array, tx: number, ty: number): Uint8ClampedArray {
    const x0 = tx * TILE, y0 = ty * TILE;
    const cols = Math.min(TILE, this.store.width - x0);
    const rows = Math.min(TILE, this.store.height - y0);
    const tile = new Uint8ClampedArray(TILE * TILE * 4);
    for (let y = 0; y < rows; y++) {
      const src = ((y0 + y) * this.store.width + x0) * 4;
      const dst = y * TILE * 4;
      for (let x = 0; x < cols; x++) {
        tile[dst + x * 4] = buf[src + x * 4];
        tile[dst + x * 4 + 1] = buf[src + x * 4 + 1];
        tile[dst + x * 4 + 2] = buf[src + x * 4 + 2];
        tile[dst + x * 4 + 3] = buf[src + x * 4 + 3];
      }
    }
    return tile;
  }

  /** Baseline (pre-stroke) tile pixels — the undo commit's `before`. */
  baselinePixels(key: string): Uint8ClampedArray {
    const [tx, ty] = key.split(',').map(Number);
    const base = this.store.peek(tx, ty);
    return base ? base.slice() : new Uint8ClampedArray(TILE * TILE * 4);
  }

  private landDamage(x0: number, y0: number, x1: number, y1: number): void {
    const tiles: Array<{ key: string; tile: Uint8ClampedArray }> = [];
    const x0i = Math.max(0, Math.floor(x0 / TILE));
    const y0i = Math.max(0, Math.floor(y0 / TILE));
    const x1i = Math.floor(Math.min(this.store.width - 1, x1 - 1) / TILE);
    const y1i = Math.floor(Math.min(this.store.height - 1, y1 - 1) / TILE);
    for (let ty = y0i; ty <= y1i; ty++) {
      for (let tx = x0i; tx <= x1i; tx++) {
        const key = tileKey(tx, ty);
        this.touched.add(key);
        // at finish nobody is shown tiles (onTiles is null); the tile is touched
        // all the same, and finish() names it for the caller to land
        if (this.onTiles) tiles.push({ key, tile: this.tilePixels(key) });
      }
    }
    if (this.onTiles && tiles.length) this.onTiles(tiles);
  }
}

let v2Engine: PaintEngine | null = null;
let v2Warm = false;

/** The brush dialog reads the built-in presets off the page — the list and
 *  one preset's brush — where the caller that injected the engine was to put
 *  them. Until 2026-12-09 nothing wrote them: the dialog's 内置笔刷 dropdown
 *  was empty from the day it was built, the engine's list never reaching it. */
function publishPresets(engine: PaintEngine | null): void {
  const g = globalThis as unknown as {
    __compoV2Presets?: () => Array<{ name: string; group: string }>;
    __compoV2PresetBrush?: (name: string) => Record<string, unknown> | null;
  };
  if (engine) {
    g.__compoV2Presets = () => engine.presets();
    g.__compoV2PresetBrush = (name: string) => engine.presetBrush(name);
  } else {
    delete g.__compoV2Presets;
    delete g.__compoV2PresetBrush;
  }
}

/** Boot-time hook: resolve the engine promise into the sync-ready handle. */
export function initV2(): void {
  void warmV2().then((eng) => {
    v2Engine = eng;
    v2Warm = true;
    publishPresets(eng);
  });
}

/** Hand the module an engine it did not load itself — the headless tests
 *  (the wasm read from disk) and a host that already holds an instance. */
export function injectV2Engine(engine: PaintEngine | null): void {
  v2Engine = engine;
  v2Warm = engine !== null;
  publishPresets(engine);
}

/** Is the engine in hand — may a stroke land through the one-shot session entry?
 *  Without it the mixer and the grain routes step aside for the regular one,
 *  whose `tryCreate` falls back to the density brush. */
export function v2EngineLoaded(): boolean {
  return v2Engine !== null;
}
