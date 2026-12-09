/**
 * Strokes as data on EVERY brush route (the live-path gate behind the
 * iteration list's 3.7 — "its strokes as data"). The unit suite could not
 * see the editor's live path, and it had drifted: the mixer and the canvas
 * grain painted through the op channel itself but never wrote a record, and
 * the eraser never rode the v2 engine at all. The owner's first hand-painted
 * card came back with whole strokes missing from its export.
 *
 * Here PaintTools runs headless over the real wasm engine and a real raster
 * store: plain, mixer, grain and eraser strokes each leave one record, the
 * records replayed over the same base reproduce the store byte for byte.
 * Since 2026-11-30 every route leaves one (src/paint/hand-strokes.ts): the
 * default brush and the eraser a `density` record — the points as fed, which
 * replay through the shared density brush to the same bytes —, the
 * convolution tools a `conv` record on their history entry (dodge, burn and
 * sponge drag and commit like blur), and a record flips with its entry.
 * Since 2026-12-01 (the brush's part 2b) a stroke under lock-alpha or inside
 * a selection is the engine's as well: its record carries what it was painted
 * under (format v27, src/paint/stroke-context.ts) and replays as it was
 * painted. The density brush keeps the strokes whose context cannot be
 * carried — a selection too large to record — and every stroke while the
 * engine is not loaded.
 * Since 2026-12-08 (the reference unit 7b) the canvas grain is the engine's
 * own gate: a grain stroke paints textured on pixels, under the eraser and on
 * a mask alike, and its record carries the grain beside the brush (format
 * v30) — `grain` at the record's top level, never inside the brush, which is
 * where it had sat unseen by the engine since it was built.
 * Run: npx tsx test/stroke-records.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PaintTools, type SessionStrokeRecord } from '../editor/src/tools2d.js';
import { copyEngineStroke, replayDensity } from '../src/paint/hand-strokes.js';
import { decodeSelection, encodeSelection, maskPlane, versionToCarry } from '../src/paint/stroke-context.js';
import { injectV2Engine } from '../editor/src/v2-brush.js';
import { loadPaintEngineFromBytes } from '../editor/src/paint-engine.js';
import { RasterStore } from '../src/paint/tiles.js';
import { localMappingOf } from '../src/paint/selection-map.js';
import { verifyHumanCard } from '../scripts/verify-human-card.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}

const W = 64, H = 64;
const engine = await loadPaintEngineFromBytes(
  readFileSync(resolve('engine-rs', 'target', 'wasm32-unknown-unknown', 'release', 'compo_paint_wasm.wasm')));
injectV2Engine(engine);

/** an opaque white buffer, straight RGBA8 */
function white(len = W * H * 4): Uint8ClampedArray {
  return new Uint8ClampedArray(len).fill(255);
}

type Rec = SessionStrokeRecord;

/** `sel`: the document-space selection (a `size`×`size` plane, 0..255) the strokes paint inside; `size`: the store's side (64 unless a test needs a plane of its own); `scale`: the layer's — its store then covers a `scale`× larger piece of the document */
function harness(opts: { sel?: Uint8Array; size?: number; scale?: number } = {}): { paint: PaintTools; state: Record<string, unknown>; store: RasterStore; maskStore: RasterStore; layers: Array<{ id: string; lockAlpha?: boolean }>; history: string[]; entries: Array<{ label: string; mask: boolean; seqs?: number[] }>; doc: { onStrokeFlip?: (seqs: number[], dir: 'undo' | 'redo') => void } } {
  const S = opts.size ?? W;
  const scale = opts.scale ?? 1;
  const store = new RasterStore(S, S);
  store.loadFrom(white(S * S * 4), S);
  const maskStore = new RasterStore(S, S);
  maskStore.loadFrom(white(S * S * 4), S);
  const layers = [{ id: 'paint' as const, lockAlpha: false }];
  const history: string[] = [];
  const entries: Array<{ label: string; mask: boolean; seqs?: number[] }> = [];
  const dirtyTiles = new Set<string>();
  const maskDirtyTiles = new Set<string>();
  const paintedMaskLayers = new Map([['paint', { store: maskStore, strokeDisplay: null, canvas: null, dirtyTiles: maskDirtyTiles }]]);
  const doc = {
    dir: '/headless', layers, activeLayerId: 'paint', manifest: { canvas: { width: S, height: S } },
    ensurePaintTarget: () => 'paint',
    getRaster: () => store,
    getMaskRaster: () => maskStore,
    docToLocal: (_id: string, x: number, y: number) => ({ x: x / scale, y: y / scale, scale }),
    localToDoc: (_id: string, x: number, y: number) => ({ x: x * scale, y: y * scale }),
    // the placing localToDoc maps by, resolved once (src/paint/selection-map.ts): the store covers a `scale`× larger piece
    localMapping: () => localMappingOf({ width: S * scale, height: S * scale }, S, S),
    paintedLayer: () => ({ dirtyTiles }),
    paintedMaskLayers,
    live: { invalidateLayer() { /* headless: nothing composited */ } },
    onStrokeFlip: undefined as undefined | ((seqs: number[], dir: 'undo' | 'redo') => void),
    pushPaintHistory: (_id: string, label: string, _b?: unknown, _a?: unknown, _k?: unknown, mask = false, seqs?: number[]) => { history.push(label); entries.push({ label, mask, ...(seqs ? { seqs } : {}) }); },
    endStrokeVisual() { /* no display overlay */ },
    strokeTilesUpdated() { /* no display overlay */ },
    recompose() { /* no display */ },
  };
  const state: Record<string, unknown> = {
    fg: [0, 0, 0], bg: [255, 255, 255], size: 16, hardness: 0.8, opacity: 1, flow: 1,
    v2Extras: {},
    strokeRecords: [] as Rec[],
    recentColors: [], smoothing: 0, smoothingMode: 'off', symmetryMode: 'off', perspectiveSnap: false, quickMask: false,
  };
  const viewport = { toDoc: (x: number, y: number) => ({ x, y }) };
  const paint = new PaintTools(
    doc as unknown as ConstructorParameters<typeof PaintTools>[0],
    { active: !!opts.sel, mask: opts.sel ?? null, width: S, height: S } as unknown as ConstructorParameters<typeof PaintTools>[1],
    viewport as unknown as ConstructorParameters<typeof PaintTools>[2],
    state as unknown as ConstructorParameters<typeof PaintTools>[3],
    () => { /* status */ },
  );
  return { paint, state, store, maskStore, layers, history, entries, doc };
}

// a pen's event: since 2026-12-07 only a pen's pressure is followed (a mouse's
// 0.5 is not — editor/src/pen-input.ts), so an event that carries a pressure
// has to say it is a pen's
const ev = (x: number, y: number, pressure: number, buttons: number): PointerEvent =>
  ({ offsetX: x, offsetY: y, pressure, button: buttons ? 0 : 0, buttons, altKey: false, shiftKey: false, pointerType: 'pen' }) as unknown as PointerEvent;

/** one horizontal stroke at row `y`, left to right, constant pressure */
function stroke(h: { paint: PaintTools }, y: number, pressure = 0.6): void {
  h.paint.pointerDown(ev(8, y, pressure, 1));
  for (let i = 1; i <= 12; i++) h.paint.pointerMove(ev(8 + (48 * i) / 12, y, pressure, 1));
  h.paint.pointerUp(ev(56, y, 0, 0));
}

const records = (h: { state: Record<string, unknown> }): Rec[] => h.state.strokeRecords as Rec[];
/** the records the paint engine wrote (the v2 routes) — what the first tests replay through the engine */
const engineRecords = (h: { state: Record<string, unknown> }): Array<Extract<Rec, { kind?: undefined }>> => records(h).filter((r): r is Extract<Rec, { kind?: undefined }> => r.kind === undefined);
/** a record's canvas grain, as it rides at the top level (format v30) */
const hasGrain = (rec: Extract<Rec, { kind?: undefined }>): boolean => !!rec.grain && typeof rec.grain === 'object';
const brief = (r: unknown): string => JSON.stringify(r).slice(0, 160);
/** the op a record replays as: its brush and points under everything it was painted with (a mask's always under the lock) */
const opOf = (rec: Extract<Rec, { kind?: undefined }>, mask = false): { brush: unknown; points: unknown[]; seed?: number; lockAlpha?: unknown; selection?: unknown; symmetry?: unknown; grain?: unknown } => ({
  brush: rec.brush, points: rec.points, seed: rec.seed,
  ...(mask || rec.lockAlpha ? { lockAlpha: true } : {}),
  ...(rec.selection ? { selection: rec.selection } : {}),
  ...(rec.grain ? { grain: rec.grain } : {}),
  ...(rec.symmetry ? { symmetry: rec.symmetry } : {}),
});

await test('plain, mixer, grain and eraser strokes each leave one record', () => {
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 10);
  h.state.v2Extras = { mixer: { enabled: true } };
  stroke(h, 26);
  h.state.v2Extras = { grainEnabled: true };
  stroke(h, 42);
  h.state.v2Extras = {};
  h.paint.setTool('eraser');
  stroke(h, 10, 0.9);
  const recs = engineRecords(h);
  assert(recs.length === 4 && records(h).length === 4, `four records, all the engine's, got ${recs.length} / ${records(h).length}`);
  const flag = (i: number, key: string): boolean => Boolean((recs[i].brush[key] as { enabled?: boolean } | undefined)?.enabled ?? recs[i].brush[key]);
  assert(!flag(0, 'mixer') && !flag(0, 'grain') && !recs[0].brush.erase, 'the first is a plain stroke');
  assert(flag(1, 'mixer'), 'the mixer stroke carries mixer.enabled');
  assert(hasGrain(recs[2]) && !('grain' in recs[2].brush), `the grain stroke carries its grain beside the brush, not inside it (format v30): ${brief(recs[2])}`);
  assert(recs[3].brush.erase === true, 'the eraser stroke carries erase: true');
});

await test('the eraser really erases on the live path', () => {
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 10);
  const at = (x: number, y: number): number[] => {
    const tile = h.store.tiles.get('0,0')!;
    const i = (y * 256 + x) * 4;
    return [tile[i + 3]];
  };
  assert(at(32, 10)[0] === 255, 'the line is opaque');
  h.paint.setTool('eraser');
  stroke(h, 10, 0.9);
  assert(at(32, 10)[0] === 0, `erased to transparent, got alpha ${at(32, 10)[0]}`);
});

await test('the records replayed over the same base reproduce the store byte for byte', () => {
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 10);
  h.state.v2Extras = { mixer: { enabled: true } };
  stroke(h, 26);
  h.state.v2Extras = { grainEnabled: true };
  stroke(h, 42);
  h.state.v2Extras = {};
  h.paint.setTool('eraser');
  stroke(h, 10, 0.9);
  const session = engine.session(new Uint8Array(white()), W, H);
  for (const r of engineRecords(h)) session.stroke(opOf(r));
  const replay = session.bytes.slice();
  session.free();
  const painted = new Uint8ClampedArray(W * H * 4);
  h.store.exportTo(painted, W);
  let diff = 0;
  for (let i = 0; i < painted.length; i++) if (painted[i] !== replay[i]) diff++;
  assert(diff === 0, `${diff} bytes differ between the store and the replay`);
});

/** an opaque white base with a transparent vertical band (x0..x1) — what the lock has to keep clear */
function whiteWithBand(size = W, x0 = 40, x1 = 48): Uint8ClampedArray {
  const px = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) for (let x = x0; x < x1; x++) px.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 4);
  return px;
}
/** a rectangular selection: columns x0..x1, hard */
const rectSel = (size: number, x0: number, x1: number): Uint8Array => {
  const m = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) m.fill(255, y * size + x0, y * size + x1);
  return m;
};
/** the same rectangle with a four-step feather on each side (grey values a run cannot hide behind) */
const softSel = (size: number, x0: number, x1: number): Uint8Array => {
  const m = new Uint8Array(size * size);
  const ramp = [64, 128, 192];
  for (let y = 0; y < size; y++) {
    m.fill(255, y * size + x0, y * size + x1);
    ramp.forEach((v, i) => { m[y * size + x0 - 1 - i] = v; m[y * size + x1 + i] = v; });
  }
  return m;
};
/** the alpha of (x, y) in a 64×64 store */
const alphaAt = (store: RasterStore, x: number, y: number): number => store.tiles.get('0,0')![(y * 256 + x) * 4 + 3];
/** its red channel — on an opaque base it is what a black stroke moves */
const redAt = (store: RasterStore, x: number, y: number): number => store.tiles.get('0,0')![(y * 256 + x) * 4];
const isOn = (rec: Extract<Rec, { kind?: undefined }>, key: string): boolean => Boolean((rec.brush[key] as { enabled?: boolean } | undefined)?.enabled ?? rec.brush[key]);
/** what a stroke's centreline put down — the red channel of row `y` at x = 20..44: black ink over white, so it is how much ink landed */
const inkAlong = (store: RasterStore, y: number): number[] => { const v: number[] = []; for (let x = 20; x <= 44; x++) v.push(redAt(store, x, y)); return v; };
const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);
/** replay records over `base` through the wasm one-shot entry and compare with a store, byte for byte */
const replaysTo = (recs: Array<Extract<Rec, { kind?: undefined }>>, base: Uint8ClampedArray, store: RasterStore, mask = false): string | null => {
  const seed = new Uint8Array(base);
  if (mask) maskPlane(seed);
  const session = engine.session(seed, W, H);
  for (const r of recs) session.stroke(opOf(r, mask));
  const replay = session.bytes.slice();
  session.free();
  if (mask) maskPlane(replay);
  const painted = exportOf(store);
  let diff = 0;
  for (let i = 0; i < painted.length; i++) if (painted[i] !== replay[i]) diff++;
  return diff === 0 ? null : `${diff} bytes differ between the store and the replay`;
};

await test('a stroke under lock-alpha is the engine\'s record now, and carries the lock (format v27)', () => {
  const h = harness();
  h.store.loadFrom(whiteWithBand(), W);
  h.layers[0].lockAlpha = true;
  h.paint.setTool('brush');
  stroke(h, 26);
  const rec = records(h)[0];
  assert(records(h).length === 1 && rec?.kind === undefined && rec.lockAlpha === true && rec.selection === undefined, `one engine record carrying the lock and no selection, got ${brief(rec)}`);
  assert(alphaAt(h.store, 32, 26) === 255, `over the opaque base the stroke paints, got alpha ${alphaAt(h.store, 32, 26)}`);
  assert(alphaAt(h.store, 44, 26) === 0, `the transparent band stays transparent under the lock, got alpha ${alphaAt(h.store, 44, 26)}`);
});

await test('the eraser under lock-alpha leaves the alpha where it was (the reference engines\' rule), and its record says so', () => {
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 10);
  h.layers[0].lockAlpha = true;
  h.paint.setTool('eraser');
  stroke(h, 10, 0.9);
  const rec = records(h)[1];
  assert(rec?.kind === undefined && rec.brush.erase === true && rec.lockAlpha === true, `an eraser record carrying the lock, got ${brief(rec)}`);
  assert(alphaAt(h.store, 32, 10) === 255, `under the lock the eraser does not open the pixels, got alpha ${alphaAt(h.store, 32, 10)}`);
});

await test('a stroke inside a selection is the engine\'s record, clipped by it, and carries the selection in its record form', () => {
  const sel = rectSel(W, 24, 40);
  const h = harness({ sel });
  h.store.loadFrom(new Uint8ClampedArray(W * H * 4), W);
  h.paint.setTool('brush');
  stroke(h, 10);
  const rec = records(h)[0];
  assert(records(h).length === 1 && rec?.kind === undefined && rec.lockAlpha === undefined && typeof rec.selection === 'object', `one engine record carrying the selection and no lock, got ${brief(rec)}`);
  assert(rec.selection?.enc === 'delta1' && rec.selection.w === W && rec.selection.h === H, `the record form: ${brief(rec.selection)}`);
  const plane = decodeSelection(rec.selection!)!;
  let diff = 0;
  for (let i = 0; i < plane.length; i++) if (plane[i] !== sel[i]) diff++;
  assert(diff === 0, `${diff} bytes of the decoded selection differ from what was selected`);
  const got = [16, 32, 48].map((x) => alphaAt(h.store, x, 10));
  assert(got.join() === '0,255,0', `painted inside the selection only (alpha at x 16/32/48), got ${got.join()}`);
});

await test('the mixer and the grain ride the engine under a lock and inside a selection too, and honour them', () => {
  const h = harness({ sel: rectSel(W, 24, 40) });
  h.store.loadFrom(whiteWithBand(), W);
  h.layers[0].lockAlpha = true;
  h.paint.setTool('brush');
  h.state.v2Extras = { mixer: { enabled: true } };
  stroke(h, 26);
  h.state.v2Extras = { grainEnabled: true };
  stroke(h, 42);
  const [mixer, grain] = engineRecords(h);
  assert(mixer && grain, `two engine records, got ${records(h).length}`);
  assert(isOn(mixer, 'mixer') && mixer.lockAlpha === true && typeof mixer.selection === 'object', `the mixer record carries the mixer, the lock and the selection: ${brief(mixer)}`);
  assert(hasGrain(grain) && grain.lockAlpha === true && typeof grain.selection === 'object', `the grain record likewise: ${brief(grain)}`);
  assert(alphaAt(h.store, 44, 26) === 0 && alphaAt(h.store, 44, 42) === 0, `the band stays transparent under the lock for both, got ${alphaAt(h.store, 44, 26)} / ${alphaAt(h.store, 44, 42)}`);
  assert(redAt(h.store, 16, 26) === 255 && redAt(h.store, 16, 42) === 255, `outside the selection neither paints, got red ${redAt(h.store, 16, 26)} / ${redAt(h.store, 16, 42)}`);
});

await test('the records that carry a context — lock, selection, both, eraser, mixer, grain — replay to the store byte for byte', () => {
  const h = harness({ sel: softSel(W, 24, 40) });
  const base = whiteWithBand();
  h.store.loadFrom(base.slice(), W);
  h.layers[0].lockAlpha = true;
  h.paint.setTool('brush');
  stroke(h, 10);
  h.paint.setTool('eraser');
  stroke(h, 10, 0.9);
  h.paint.setTool('brush');
  h.state.v2Extras = { mixer: { enabled: true } };
  stroke(h, 26);
  h.state.v2Extras = { grainEnabled: true };
  stroke(h, 42);
  h.state.v2Extras = {};
  h.layers[0].lockAlpha = false;
  stroke(h, 52);
  const recs = engineRecords(h);
  assert(recs.length === 5 && recs.every((r) => typeof r.selection === 'object') && recs.slice(0, 4).every((r) => r.lockAlpha === true) && recs[4].lockAlpha === undefined, `four records under lock and selection, the last under the selection alone: ${recs.map((r) => `${r.lockAlpha}/${typeof r.selection}`).join(' ')}`);
  const session = engine.session(new Uint8Array(base), W, H);
  for (const r of recs) session.stroke(opOf(r));
  const replay = session.bytes.slice();
  session.free();
  const painted = new Uint8ClampedArray(W * H * 4);
  h.store.exportTo(painted, W);
  let diff = 0;
  for (let i = 0; i < painted.length; i++) if (painted[i] !== replay[i]) diff++;
  assert(diff === 0, `${diff} bytes differ between the store and the replay`);
  // the same records without their context are NOT the picture: the lock and the selection did something
  const bare = engine.session(new Uint8Array(base), W, H);
  for (const r of recs) bare.stroke({ brush: r.brush, points: r.points, seed: r.seed });
  let moved = 0;
  for (let i = 0; i < painted.length; i++) if (painted[i] !== bare.bytes[i]) moved++;
  bare.free();
  assert(moved > 0, 'a replay that drops the context differs from the store');
});

await test('a selection too large to carry is the density brush\'s, and its record says so', () => {
  const S = 600;
  // full-entropy bytes: delta1 and zlib both stay over the cap (a patterned noise does
  // not — zlib carries the LCG's 0/255 in about 1 % of its size)
  const sel = new Uint8Array(randomBytes(S * S));
  assert(encodeSelection(sel, S, S) === null, 'the fixture: this selection is over the cap');
  const h = harness({ sel, size: S });
  h.paint.setTool('brush');
  stroke(h, 10);
  const rec = records(h)[0];
  assert(records(h).length === 1 && rec?.kind === 'density' && rec.selection === true && rec.lockAlpha === false && rec.replay === 'exact', `a density record that says it painted inside a selection: ${brief(rec)}`);
});

await test('with the engine not loaded, a locked stroke and a selected one land through the density brush, and their records say so', () => {
  injectV2Engine(null);
  try {
    const h = harness({ sel: rectSel(W, 24, 40) });
    h.layers[0].lockAlpha = true;
    h.paint.setTool('brush');
    stroke(h, 10);
    const rec = records(h)[0];
    assert(records(h).length === 1 && rec?.kind === 'density' && rec.lockAlpha === true && rec.selection === true && rec.replay === 'exact', `a density record that says what it was painted under: ${brief(rec)}`);
    assert(h.history.length === 1, `one history entry, got ${h.history.length}`);
  } finally {
    injectV2Engine(engine);
  }
});

await test('with v2 on and the engine not loaded, the stroke lands through the density brush and its record says so', () => {
  injectV2Engine(null);
  try {
    const h = harness();
    h.paint.setTool('brush');
    stroke(h, 10);
    const rec = records(h)[0];
    assert(records(h).length === 1 && rec?.kind === 'density' && rec.replay === 'exact' && rec.target === 'pixels' && rec.lockAlpha === false && rec.tool === 'brush', `the fallback stroke is a density record that says so, got ${JSON.stringify(rec)}`);
    const at = (x: number, y: number): number[] => {
      const tile = h.store.tiles.get('0,0')!;
      const i = (y * 256 + x) * 4;
      return [tile[i + 3]];
    };
    assert(at(32, 10)[0] === 255, `the line is opaque, got alpha ${at(32, 10)[0]}`);
    assert(h.history.length === 1, `one history entry, got ${h.history.length}`);
  } finally {
    injectV2Engine(engine);
  }
});

const exportOf = (store: RasterStore): Uint8ClampedArray => {
  const out = new Uint8ClampedArray(W * H * 4);
  store.exportTo(out, W);
  return out;
};
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray, what: string): void => {
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  assert(diff === 0, `${diff} bytes differ: ${what}`);
};

await test('when the engine is absent, fallback brush and eraser strokes each leave one density record — the points as fed — and replay byte for byte', () => {
  injectV2Engine(null);
  try {
    const h = harness();
    h.paint.setTool('brush');
    stroke(h, 10);
    h.paint.setTool('eraser');
    stroke(h, 10, 0.9);
    const recs = records(h);
    assert(recs.length === 2, `two records, got ${recs.length}`);
    const [brush, eraser] = recs as Array<Extract<Rec, { kind: 'density' }>>;
    assert(brush?.kind === 'density' && brush.tool === 'brush' && brush.rendered === 'cpu' && brush.replay === 'exact' && brush.target === 'pixels' && brush.space === 'layer' && brush.selection === false && brush.lockAlpha === false, `the brush's record, got ${JSON.stringify(brush)}`);
    assert(brush.size === 16 && brush.hardness === 0.8 && brush.opacity === 1 && brush.color.join() === '0,0,0' && brush.points.length === 13 && brush.points[0].x === 8 && brush.points[0].pressure === 0.6, `what it was fed, got ${JSON.stringify(brush)}`);
    assert(eraser?.kind === 'density' && eraser.tool === 'eraser' && eraser.points.length === 13, `the eraser's record, got ${JSON.stringify(eraser)}`);
    // over the same base, through the shared density brush: the same bytes
    const store = new RasterStore(W, H);
    store.loadFrom(white(), W);
    for (const r of [brush, eraser]) replayDensity(store, r).commit();
    same(exportOf(store), exportOf(h.store), 'the store the fallback density brush painted, and the replay of its records');
    assert(h.history.join() === '笔刷,橡皮', `one history entry each, got ${h.history}`);
    assert(h.entries.every((e) => e.seqs?.length === 1), 'each history entry carries its record');
  } finally {
    injectV2Engine(engine);
  }
});

await test('a blur drag leaves one conv record on its history entry', () => {
  const h = harness();
  h.paint.setTool('blur');
  stroke(h, 10);
  const blur = records(h)[0];
  assert(blur?.kind === 'conv' && blur.tool === 'blur' && blur.points.length >= 12 && blur.replay === 'exact' && blur.size === 16 && blur.strength === 1, `the blur's record, got ${JSON.stringify(blur)}`);
  assert(h.entries.length === 1 && h.entries[0].label === '模糊画笔' && h.entries[0].seqs?.length === 1, `one entry, carrying it, got ${JSON.stringify(h.entries)}`);
});

await test('dodge, burn and sponge drag like blur: a trail, one history entry, one record', () => {
  const labels = { dodge: '减淡', burn: '加深', sponge: '海绵' } as const;
  for (const tool of ['dodge', 'burn', 'sponge'] as const) {
    const h = harness();
    // dodge and burn move a mid-grey; the sponge moves saturation, which a grey has none of — a red base for it
    const base = tool === 'sponge' ? [200, 60, 60] : [128, 128, 128];
    const px = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < px.length; i += 4) px.set([base[0]!, base[1]!, base[2]!, 255], i);
    h.store.loadFrom(px, W);
    h.paint.setTool(tool);
    stroke(h, 10);
    const tile = h.store.tiles.get('0,0')!;
    const red = (x: number, y: number): number => tile[(y * 256 + x) * 4];
    assert(h.history.join() === labels[tool], `${tool}: one history entry for the drag, got ${h.history}`);
    assert(red(50, 10) !== base[0] && red(50, 12) !== base[0], `${tool}: the trail reaches the end of the drag, got ${red(50, 10)}`);
    assert(red(32, 40) === base[0], `${tool}: off the trail nothing moved`);
    const rec = records(h)[0];
    assert(rec?.kind === 'conv' && rec.tool === tool && rec.points.length >= 12 && h.entries[0]?.seqs?.length === 1, `${tool}: its record on the entry, got ${JSON.stringify(rec)}`);
  }
});

await test('undo flips a stroke\'s record with its history entry; redo brings it back', () => {
  const h = harness();
  // the editor marks records undone in doc.onStrokeFlip — the same wiring, in miniature
  h.doc.onStrokeFlip = (seqs, dir) => {
    for (const r of records(h)) if (seqs.includes(r.seq)) { if (dir === 'undo') r.undone = true; else delete r.undone; }
  };
  h.paint.setTool('brush');
  stroke(h, 10);
  stroke(h, 26);
  const [a, b] = records(h);
  assert(h.entries.length === 2 && h.entries[0].seqs?.[0] === a.seq && h.entries[1].seqs?.[0] === b.seq, 'each entry carries its record');
  h.doc.onStrokeFlip(h.entries[1].seqs!, 'undo');
  assert(a.undone === undefined && b.undone === true, 'the undone stroke\'s record is marked, the other untouched');
  h.doc.onStrokeFlip(h.entries[1].seqs!, 'redo');
  assert(b.undone === undefined, 'redoing brings the record back');
});

await test('a mask stroke (brush and eraser) rides the paint engine, paints opaque gray luma, leaves target "mask" without lockAlpha, and leaves layer pixels untouched (format v28)', () => {
  const h = harness();
  // start with a translucent mask (alpha 128) and lockAlpha set on the layer:
  // the mask normalizes to opaque gray and the record carries no lockAlpha
  const initMask = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < initMask.length; i += 4) initMask.set([255, 255, 255, 128], i);
  h.maskStore.loadFrom(initMask, W);
  h.layers[0].lockAlpha = true;
  h.paint.paintTarget = 'mask';
  h.state.fg = [220, 40, 90]; // luma = 82
  h.paint.setTool('brush');
  stroke(h, 14);
  h.paint.setTool('eraser');
  stroke(h, 44, 0.9);
  const recs = engineRecords(h);
  assert(recs.length === 2 && records(h).length === 2, `two engine records, got ${recs.length} / ${records(h).length}`);
  assert(recs[0].target === 'mask' && recs[0].lockAlpha === undefined && recs[0].brush.erase === false, `brush mask record: ${brief(recs[0])}`);
  assert(recs[1].target === 'mask' && recs[1].lockAlpha === undefined && recs[1].brush.erase === false, `eraser mask record (black brush): ${brief(recs[1])}`);
  const mpx = (x: number, y: number): number[] => {
    const t = h.maskStore.tiles.get('0,0')!;
    const i = (y * 256 + x) * 4;
    return [t[i], t[i + 1], t[i + 2], t[i + 3]];
  };
  const b = mpx(32, 14);
  assert(b[0] === b[1] && b[1] === b[2] && Math.abs(b[0] - 82) <= 1 && b[3] === 255, `brush painted opaque gray luma ~82, got ${b}`);
  const e = mpx(32, 44);
  assert(e.join() === '0,0,0,255', `eraser painted opaque black on mask, got ${e}`);
  const untouched = mpx(32, 28);
  assert(untouched.join() === '255,255,255,255', `untouched pixel normalized to opaque white, got ${untouched}`);
  // layer pixels did not move a single byte
  same(exportOf(h.store), white(), 'layer pixels stay untouched when painting the mask');
  assert(h.entries.length === 2 && h.entries.every((x) => x.mask === true), `both history entries are mask entries: ${JSON.stringify(h.entries)}`);
});

await test('a mask stroke inside a selection and a symmetric mask stroke ride the engine, and all mask records replay byte-for-byte on both wasm and native paint-strokes --mask', async () => {
  const sel = softSel(W, 20, 44);
  const h = harness({ sel });
  const base = white();
  h.maskStore.loadFrom(base.slice(), W);
  h.paint.paintTarget = 'mask';
  h.state.fg = [220, 40, 90];
  h.paint.setTool('brush');
  stroke(h, 12);
  h.paint.setTool('eraser');
  stroke(h, 28, 0.9);
  // clear selection for a symmetric vertical stroke on the left half (mirrors to the right half)
  const selObj = (h.paint as unknown as { selection: { active: boolean; mask: Uint8Array | null } }).selection;
  selObj.active = false;
  selObj.mask = null;
  h.state.symmetryMode = 'vertical';
  h.state.fg = [0, 0, 0];
  h.paint.setTool('brush');
  h.paint.pointerDown(ev(14, 48, 0.8, 1));
  h.paint.pointerMove(ev(18, 48, 0.8, 1));
  h.paint.pointerUp(ev(18, 48, 0, 0));

  const recs = engineRecords(h);
  assert(recs.length === 3 && recs.every((r) => r.target === 'mask' && r.lockAlpha === undefined), `three mask engine records, got ${recs.length}`);
  assert(typeof recs[0].selection === 'object' && typeof recs[1].selection === 'object' && recs[2].selection === undefined, 'first two carry selection, third free');
  assert(recs[2].symmetry !== undefined, 'third carries doc-space symmetry');
  // selection clipped stroke 0 outside x 20..44 (at x=8 mask stayed 255)
  assert(redAt(h.maskStore, 8, 12) === 255 && redAt(h.maskStore, 32, 12) < 100, `selection clipped mask stroke: x=8→${redAt(h.maskStore, 8, 12)}, x=32→${redAt(h.maskStore, 32, 12)}`);
  // symmetry mirrored x=16 to x=48
  assert(redAt(h.maskStore, 16, 48) < 40 && redAt(h.maskStore, 48, 48) < 40, `symmetry painted both halves of mask: x=16→${redAt(h.maskStore, 16, 48)}, x=48→${redAt(h.maskStore, 48, 48)}`);

  // wasm session replay (lockAlpha: true over maskPlane(base))
  const seed = new Uint8Array(base);
  maskPlane(seed);
  const session = engine.session(seed, W, H);
  for (const r of recs) {
    session.stroke({
      brush: r.brush, points: r.points, seed: r.seed, lockAlpha: true,
      ...(r.symmetry ? { symmetry: r.symmetry } : {}),
      ...(r.selection ? { selection: r.selection } : {}),
    });
  }
  const wasmReplay = session.bytes.slice();
  session.free();
  maskPlane(wasmReplay);
  const editorMask = exportOf(h.maskStore);
  same(editorMask, new Uint8ClampedArray(wasmReplay), 'editor mask store vs wasm session replay');

  // native CLI replay (`compo-rs paint-strokes --mask`)
  const exe = process.env.COMPO_NATIVE_ENGINE
    ?? resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  const tmp = mkdtempSync(join(tmpdir(), 'compo-mask-replay-'));
  try {
    const png = join(tmp, 'mask.png');
    const cv = createCanvas(W, H);
    const cx = cv.getContext('2d');
    cx.fillStyle = '#ffffff';
    cx.fillRect(0, 0, W, H);
    writeFileSync(png, cv.toBuffer('image/png'));
    const list = join(tmp, 'records.json');
    writeFileSync(list, JSON.stringify(recs.map((r) => ({
      brush: r.brush, points: r.points, seed: r.seed, target: 'mask',
      ...(r.symmetry ? { symmetry: r.symmetry } : {}),
      ...(r.selection ? { selection: r.selection } : {}),
    }))));
    const run = spawnSync(exe, ['paint-strokes', png, list, '--mask'], { encoding: 'utf8' });
    assert(run.status === 0, `compo-rs paint-strokes --mask failed: ${run.stderr}`);
    const outCv = createCanvas(W, H);
    outCv.getContext('2d').drawImage(await loadImage(readFileSync(png)), 0, 0);
    const nativeReplay = outCv.getContext('2d').getImageData(0, 0, W, H).data;
    same(editorMask, nativeReplay, 'editor mask store vs native compo-rs paint-strokes --mask');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

/** the canvas grain the grain tests paint with: the canvas weave at full depth, the tile 64 px (the store's own side, so the weave lands the same way everywhere) */
const GRAIN = { grainEnabled: true, grainStyle: 'canvas', grainSize: 64, grainDepth: 1 };

await test('the canvas grain on a mask rides the engine and shows as luma — the eraser under it too — and the mixer on a mask is the plain brush', () => {
  const h = harness();
  const base = white();
  h.paint.paintTarget = 'mask';
  h.paint.setTool('brush');
  stroke(h, 12); // the plain brush, to compare the mixer's stroke with
  h.state.v2Extras = GRAIN;
  stroke(h, 28);
  h.state.v2Extras = { mixer: { enabled: true, wet: 0.6, mix: 0.5 } };
  stroke(h, 44);
  h.state.v2Extras = GRAIN;
  h.paint.setTool('eraser');
  stroke(h, 56, 0.9);
  const recs = engineRecords(h);
  assert(recs.length === 4 && recs.every((r) => r.target === 'mask' && r.lockAlpha === undefined), `four mask records, none carrying the lock: ${recs.map((r) => `${r.target}/${r.lockAlpha}`).join(' ')}`);
  assert(!hasGrain(recs[0]) && hasGrain(recs[1]) && !hasGrain(recs[2]) && hasGrain(recs[3]), 'the grain rides the two grain records');
  assert(!('mixer' in recs[2].brush), `the mixer's mask record carries no mixer: ${brief(recs[2])}`);
  assert(recs[3].brush.erase === false, 'the eraser on a mask is a black brush');
  const plainInk = inkAlong(h.maskStore, 12);
  assert(plainInk.every((l) => l <= 1), `without the grain the centreline is black: ${plainInk.slice(0, 6).join()}`);
  const grained = inkAlong(h.maskStore, 28);
  assert(spread(grained) > 20, `with it the mask's luma varies along the centreline: ${grained.slice(0, 10).join()}`);
  // the engine dithers as it quantises to 8 bits, so one stroke of one line reads a level apart from its twin's
  const mixedInk = inkAlong(h.maskStore, 44);
  assert(mixedInk.every((l, i) => Math.abs(l - plainInk[i]!) <= 1), `the mixer on a mask painted what the plain brush paints: ${mixedInk.slice(0, 6).join()} vs ${plainInk.slice(0, 6).join()}`);
  const erased = inkAlong(h.maskStore, 56);
  assert(spread(erased) > 20 && erased.every((l) => l < 255), `the eraser under the grain takes luma off unevenly: ${erased.slice(0, 10).join()}`);
  assert(alphaAt(h.maskStore, 32, 28) === 255 && alphaAt(h.maskStore, 32, 56) === 255, 'the texture is luma: the mask plane stays opaque');
  same(exportOf(h.store), white(), 'layer pixels stay untouched when painting the mask');
  assert(h.history.join() === '笔刷,画布纹理,笔刷,画布纹理' && h.entries.every((x) => x.mask === true), `the history names the strokes, 混色笔 only when it ran: ${h.history.join()}`);
  const diff = replaysTo(recs, base, h.maskStore, true);
  assert(diff === null, `${diff} (mask records, the grain among them)`);
  // without the engine in hand a mask stroke — under the grain too — is the density brush's
  injectV2Engine(null);
  try {
    h.state.v2Extras = GRAIN;
    h.paint.setTool('brush');
    stroke(h, 20);
    const fallback = records(h)[4];
    assert(fallback?.kind === 'density' && fallback.target === 'mask' && fallback.space === 'doc', `unloaded engine on mask falls back to density: ${brief(fallback)}`);
  } finally {
    injectV2Engine(engine);
  }
});

await test('under the grain the eraser removes by the same factor, and the stroke keeps the brush\'s opacity and the layer\'s scale', () => {
  // (1) the eraser: over a line laid down plain, erased with the grain on
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 12);
  assert(alphaAt(h.store, 32, 12) === 255, 'the line is opaque');
  h.state.v2Extras = GRAIN;
  h.paint.setTool('eraser');
  stroke(h, 12, 0.9);
  const erased: number[] = [];
  for (let x = 20; x <= 44; x++) erased.push(alphaAt(h.store, x, 12));
  assert(spread(erased) > 20, `the eraser removes unevenly along the line: ${erased.slice(0, 10).join()}`);
  const recs = engineRecords(h);
  assert(recs.length === 2 && recs[1].brush.erase === true && hasGrain(recs[1]) && recs[1].lockAlpha === undefined, `an eraser record carrying the grain: ${brief(recs[1])}`);
  assert(h.history.join() === '笔刷,画布纹理', `the history: ${h.history.join()}`);
  assert(replaysTo(recs, white(), h.store) === null, 'the eraser record replays byte for byte');
  // (2) opacity: at half opacity no pixel of the grain stroke takes more than half the ink
  const o = harness();
  o.state.opacity = 0.5;
  o.state.v2Extras = GRAIN;
  o.paint.setTool('brush');
  stroke(o, 20);
  const least = Math.min(...inkAlong(o.store, 20));
  assert(least >= 126, `at half opacity the most ink is half: red ${least}`);
  assert(spread(inkAlong(o.store, 20)) > 10, `and the texture still shows: ${inkAlong(o.store, 20).slice(0, 10).join()}`);
  assert(replaysTo(engineRecords(o), white(), o.store) === null, 'the half-opacity grain record replays byte for byte');
  // (3) scale: a layer shown at 2× — the brush is 16 doc px, so 8 px of its own store
  const s = harness({ scale: 2 });
  s.state.v2Extras = GRAIN;
  s.paint.setTool('brush');
  stroke(s, 24); // doc row 24 is the store's row 12
  const rec = engineRecords(s)[0];
  assert(rec?.brush.size === 8, `the record's brush is in the layer's own px: size ${String(rec?.brush.size)}`);
  let row9 = 255;
  for (let x = 20; x <= 28; x++) row9 = Math.min(row9, redAt(s.store, x, 9));
  assert(row9 < 255, `3 px from the centreline the stroke painted (red ${row9})`);
  let row4 = 255;
  for (let x = 20; x <= 28; x++) row4 = Math.min(row4, redAt(s.store, x, 4));
  assert(row4 === 255, `8 px from the centreline it did not — at the document's size the tip would reach: red ${row4}`);
  assert(replaysTo(engineRecords(s), white(), s.store) === null, 'the scaled grain record replays byte for byte');
});

await test('a grain stroke takes the brush\'s smoothing and symmetry, carries them on its record, and replays byte for byte', () => {
  const h = harness();
  h.state.v2Extras = GRAIN;
  h.state.symmetryMode = 'vertical';
  h.state.smoothing = 60;
  h.state.smoothingMode = 'pulled';
  h.paint.setTool('brush');
  // a zigzag on the left half: its mirror lands on the right one
  h.paint.pointerDown(ev(10, 20, 0.8, 1));
  h.paint.pointerMove(ev(16, 26, 0.8, 1));
  h.paint.pointerMove(ev(22, 20, 0.8, 1));
  h.paint.pointerUp(ev(24, 24, 0, 0));
  const recs = engineRecords(h);
  assert(recs.length === 1 && hasGrain(recs[0]) && recs[0].symmetry !== undefined && typeof recs[0].brush.smoothing === 'object', `one grain record carrying the symmetry and the smoothing: ${brief(recs[0])}`);
  let mirrored = 0;
  for (let x = 40; x <= 54; x++) for (let y = 18; y <= 28; y++) if (redAt(h.store, x, y) < 255) mirrored++;
  assert(mirrored > 0, 'the mirror pass painted the right half');
  assert(replaysTo(recs, white(), h.store) === null, 'the symmetric, smoothed grain record replays byte for byte');
});

await test('the pen\'s eraser end under the grain erases along the whole drag — and its record says eraser', () => {
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 12);
  h.state.v2Extras = GRAIN;
  // the eraser end: a pen whose every sample carries the eraser's bit (32), the tool still the brush
  h.paint.pointerDown(ev(8, 12, 0.9, 32));
  for (let i = 1; i <= 12; i++) h.paint.pointerMove(ev(8 + (48 * i) / 12, 12, 0.9, 32));
  h.paint.pointerUp(ev(56, 12, 0, 0));
  const recs = engineRecords(h);
  assert(recs.length === 2 && recs[1].brush.erase === true && hasGrain(recs[1]) && recs[1].points.length >= 13, `an eraser record carrying the grain and the whole drag: ${recs[1]?.points.length} points`);
  let far = 0;
  for (let x = 44; x <= 52; x++) if (alphaAt(h.store, x, 12) < 255) far++;
  assert(far > 0, `the drag's far end was erased: ${far} pixels`);
  assert(replaysTo(recs, white(), h.store) === null, 'and it replays byte for byte');
});

await test('a tilted pen\'s pose reaches the record on the one-shot routes as it does on the live one', () => {
  const h = harness();
  h.paint.setTool('brush');
  // a pen held at a tilt and twisted: every sample reports tiltX and twist, no tiltY, no wheel
  const tilted = (x: number, y: number, buttons: number): PointerEvent =>
    ({ offsetX: x, offsetY: y, pressure: 0.6, button: 0, buttons, altKey: false, shiftKey: false, pointerType: 'pen', tiltX: 30, tiltY: 0, twist: 45, tangentialPressure: 0 } as unknown as PointerEvent);
  const drag = (y: number): void => {
    h.paint.pointerDown(tilted(8, y, 1));
    for (let i = 1; i <= 12; i++) h.paint.pointerMove(tilted(8 + (48 * i) / 12, y, 1));
    h.paint.pointerUp(tilted(56, y, 0));
  };
  h.state.v2Extras = GRAIN;
  drag(10);
  h.state.v2Extras = { mixer: { enabled: true } };
  drag(26);
  h.state.v2Extras = {};
  drag(42);
  const recs = engineRecords(h);
  assert(recs.length === 3, `three records, got ${recs.length}`);
  // each route's first two samples: tiltX/rotation/tiltY/wheel, "-" where the field is absent
  const pose = (i: number): string => (recs[i].points as Array<{ tiltX?: number; tiltY?: number; rotation?: number; wheel?: number }>).slice(0, 2)
    .map((q) => `${q.tiltX ?? '-'}/${q.rotation ?? '-'}/${q.tiltY ?? '-'}/${q.wheel ?? '-'}`).join(';');
  assert(pose(2) === '30/45/-/-;30/45/-/-', `the live route's record carries the pose on its points, and only what the pen reported: ${pose(2)}`);
  assert(pose(0) === '30/45/-/-;30/45/-/-', `the grain stroke's record carries the same pose: ${pose(0)}`);
  assert(pose(1) === '30/45/-/-;30/45/-/-', `the mixer's too: ${pose(1)}`);
  assert(recs[0].points.length === 13 && recs[1].points.length === 13, `one sample per event — the press and its 12 moves — on the one-shot routes: ${recs[0].points.length} / ${recs[1].points.length}`);
  assert(replaysTo(recs, white(), h.store) === null, 'and they replay byte for byte');
});

await test('fed as the live route is fed: every coalesced sample, the perspective snap, the pen\'s pose — three routes, one set of points', () => {
  // a pen that tilts as it goes; its moves arrive as Chromium batches them, a
  // few samples to an event, and wander off the row the assistant's ray runs along
  const pen = (x: number, y: number, buttons: number, tiltX: number): PointerEvent =>
    ({ offsetX: x, offsetY: y, pressure: 0.6, button: 0, buttons, altKey: false, shiftKey: false, pointerType: 'pen', tiltX, tiltY: 0, twist: 0, tangentialPressure: 0 } as unknown as PointerEvent);
  const batch = (x: number, y: number, buttons: number, inner: Array<[number, number, number]>): PointerEvent => {
    const e = pen(x, y, buttons, 5) as PointerEvent & { getCoalescedEvents?: () => PointerEvent[] };
    e.getCoalescedEvents = () => inner.map(([ix, iy, it]) => pen(ix, iy, buttons, it));
    return e;
  };
  const feed = (extras: Record<string, unknown>): Extract<Rec, { kind?: undefined }> => {
    const h = harness();
    // one vanishing point far to the left on row 40: every sample snaps onto that row
    (h.doc as unknown as { manifest: { perspective: unknown } }).manifest.perspective = { mode: 'one', horizon: 40, vanishingPoints: [{ x: -400, y: 40 }] };
    h.state.perspectiveSnap = true;
    h.state.smoothing = 60;
    h.state.smoothingMode = 'pulled';
    h.state.v2Extras = extras;
    h.paint.setTool('brush');
    h.paint.pointerDown(pen(8, 40, 1, 0));
    h.paint.pointerMove(batch(26, 47, 1, [[14, 44, 20], [20, 36, 35], [26, 47, 35]]));
    h.paint.pointerMove(pen(32, 41, 1, 30));
    h.paint.pointerMove(batch(44, 45, 1, [[38, 33, 10], [44, 45, 10]]));
    h.paint.pointerUp(pen(44, 45, 0, 10));
    const recs = engineRecords(h);
    assert(recs.length === 1, `one record, got ${recs.length}`);
    return recs[0];
  };
  const plain = feed({});
  const grain = feed(GRAIN);
  const mixer = feed({ mixer: { enabled: true } });
  const pts = (r: Extract<Rec, { kind?: undefined }>): string => JSON.stringify(r.points);
  const want = JSON.stringify([
    { x: 8, y: 40, pressure: 0.6 }, { x: 14, y: 40, pressure: 0.6, tiltX: 20 }, { x: 20, y: 40, pressure: 0.6, tiltX: 35 }, { x: 26, y: 40, pressure: 0.6, tiltX: 35 },
    { x: 32, y: 40, pressure: 0.6, tiltX: 30 }, { x: 38, y: 40, pressure: 0.6, tiltX: 10 }, { x: 44, y: 40, pressure: 0.6, tiltX: 10 },
  ]);
  assert(pts(plain) === want, `the live route's record: the press, all five batched samples and the lone one, each snapped onto the row, with its tilt: ${pts(plain)}`);
  assert(pts(grain) === want, `the grain stroke's record holds the same points: ${pts(grain)}`);
  assert(pts(mixer) === want, `the mixer's too: ${pts(mixer)}`);
  // a grain stroke's record is the plain stroke's record plus its grain (the jitter seed is drawn per stroke)
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
    : (v && typeof v === 'object') ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
  const shape = (r: Extract<Rec, { kind?: undefined }>): string => {
    const copy = canon(JSON.parse(JSON.stringify(r))) as Record<string, unknown>;
    delete copy.seed;
    delete (copy.brush as Record<string, unknown>).seed;
    delete copy.grain;
    return JSON.stringify(copy);
  };
  assert(shape(grain) === shape(plain), `the grain record without its grain is the plain record — brush, points, smoothing, symmetry alike: ${shape(grain)} vs ${shape(plain)}`);
});

await test('with the engine not loaded, the mixer\'s and the grain\'s strokes land through the density brush too — painted, each with a record and a history entry', () => {
  injectV2Engine(null);
  try {
    const h = harness();
    h.paint.setTool('brush');
    const ink = (x: number, y: number): number => {
      const tile = h.store.tiles.get('0,0')!;
      const i = (y * 256 + x) * 4;
      return Math.round((tile[i] + tile[i + 1] + tile[i + 2]) / 3);
    };
    h.state.v2Extras = { mixer: { enabled: true } };
    stroke(h, 10);
    assert(ink(32, 10) < 128, `the mixer's stroke painted — the line is dark: luma ${ink(32, 10)}`);
    h.state.v2Extras = GRAIN;
    stroke(h, 26);
    assert(ink(32, 26) < 128, `the grain's stroke painted: luma ${ink(32, 26)}`);
    h.paint.setTool('eraser');
    stroke(h, 10, 0.9);
    const recs = records(h);
    assert(recs.length === 3 && recs.every((r) => r.kind === 'density'), `three density records, got ${recs.map((r) => r.kind ?? 'engine').join(', ')}`);
    assert(h.history.join() === '笔刷,笔刷,橡皮', `a history entry each: ${h.history}`);
    assert(h.entries.every((e) => e.seqs?.length === 1), 'each history entry carries its record');
  } finally {
    injectV2Engine(engine);
  }
});

await test('verifyHumanCard splits pixel records (addStrokes) and mask records (paint-strokes --mask) and verifies both byte-for-byte — the canvas grain carried', async () => {
  const h = harness();
  h.paint.setTool('brush');
  h.state.fg = [40, 120, 200];
  stroke(h, 16);
  h.paint.paintTarget = 'mask';
  h.state.fg = [220, 40, 90];
  stroke(h, 24);
  h.paint.setTool('eraser');
  stroke(h, 44, 0.9);
  // strokes under the canvas grain, on the mask and on pixels (format v30): a card that dropped the grain would replay them solid
  h.paint.setTool('brush');
  h.state.v2Extras = GRAIN;
  stroke(h, 36);
  h.paint.paintTarget = 'pixels';
  h.state.fg = [10, 200, 60];
  stroke(h, 30);
  const recs = engineRecords(h);
  const isMask = (r: Extract<Rec, { kind?: undefined }>): boolean => r.target === 'mask';
  assert(recs.length === 5 && [0, 4].every((i) => !isMask(recs[i])) && [1, 2, 3].every((i) => isMask(recs[i])), 'a plain pixel record, two plain mask records, a grained mask record and a grained pixel record');
  assert(hasGrain(recs[3]) && hasGrain(recs[4]) && !hasGrain(recs[0]) && !hasGrain(recs[1]) && !hasGrain(recs[2]), 'the grain rides the two grained records alone');

  const tmp = mkdtempSync(join(tmpdir(), 'compo-verify-card-'));
  try {
    mkdirSync(join(tmp, 'images'), { recursive: true });
    const writeStore = (store: RasterStore, path: string): void => {
      const buf = exportOf(store);
      const cv = createCanvas(W, H);
      const img = cv.getContext('2d').createImageData(W, H);
      img.data.set(buf);
      cv.getContext('2d').putImageData(img, 0, 0);
      writeFileSync(path, cv.toBuffer('image/png'));
    };
    writeStore(h.store, join(tmp, 'images', 'paint.png'));
    writeStore(h.maskStore, join(tmp, 'images', 'paint.mask.png'));
    writeFileSync(join(tmp, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 30, canvas: { width: W, height: H },
      layers: [{ id: 'paint', kind: 'image', name: 'paint', imageFile: 'images/paint.png', mask: { file: 'images/paint.mask.png', enabled: true, linked: true } }],
    }));
    // the card as 文件 › 导出笔画记录 writes it: each record under its layer's id, through the one copy, at the version the records need
    const strokesFile = join(tmp, 'compo-strokes.json');
    writeFileSync(strokesFile, JSON.stringify({
      format: 'compo-strokes', version: versionToCarry(13, ...recs) ?? 13,
      strokes: recs.map((r) => ({ layer: 'paint', ...copyEngineStroke(r) })),
    }));
    assert(JSON.parse(readFileSync(strokesFile, 'utf8')).version === 30, 'a card with a grained record is a v30 file');
    const res = await verifyHumanCard(tmp, strokesFile, () => { /* quiet */ });
    assert(res.pixelRecords === 2 && res.maskRecords === 3 && res.pixelDiff === 0 && res.maskDiff === 0, `both rasters byte-identical, grained strokes included, got ${JSON.stringify(res)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

const results = `${passed} passed, ${failed} failed`;
console.log(`stroke-records: ${results}`);
if (failed > 0) process.exit(1);
