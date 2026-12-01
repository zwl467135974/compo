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
 * Run: npx tsx test/stroke-records.test.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PaintTools, type SessionStrokeRecord } from '../editor/src/tools2d.js';
import { replayDensity } from '../src/paint/hand-strokes.js';
import { injectV2Engine } from '../editor/src/v2-brush.js';
import { loadPaintEngineFromBytes } from '../editor/src/paint-engine.js';
import { RasterStore } from '../src/paint/tiles.js';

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

function harness(v2Brush = true): { paint: PaintTools; state: Record<string, unknown>; store: RasterStore; layers: Array<{ id: string; lockAlpha?: boolean }>; history: string[]; entries: Array<{ label: string; seqs?: number[] }>; doc: { onStrokeFlip?: (seqs: number[], dir: 'undo' | 'redo') => void } } {
  const store = new RasterStore(W, H);
  store.loadFrom(white(), W);
  const layers = [{ id: 'paint' as const, lockAlpha: false }];
  const history: string[] = [];
  const entries: Array<{ label: string; seqs?: number[] }> = [];
  const dirtyTiles = new Set<string>();
  const doc = {
    dir: '/headless', layers, activeLayerId: 'paint', manifest: { canvas: { width: W, height: H } },
    ensurePaintTarget: () => 'paint',
    getRaster: () => store,
    docToLocal: (_id: string, x: number, y: number) => ({ x, y, scale: 1 }),
    paintedLayer: () => ({ dirtyTiles }),
    live: { invalidateLayer() { /* headless: nothing composited */ } },
    onStrokeFlip: undefined as undefined | ((seqs: number[], dir: 'undo' | 'redo') => void),
    pushPaintHistory: (_id: string, label: string, _b?: unknown, _a?: unknown, _k?: unknown, _mask?: boolean, seqs?: number[]) => { history.push(label); entries.push({ label, ...(seqs ? { seqs } : {}) }); },
    endStrokeVisual() { /* no display overlay */ },
    strokeTilesUpdated() { /* no display overlay */ },
    recompose() { /* no display */ },
  };
  const state: Record<string, unknown> = {
    fg: [0, 0, 0], bg: [255, 255, 255], size: 16, hardness: 0.8, opacity: 1, flow: 1,
    pressureSize: false, v2Brush, v2Extras: {},
    strokeRecords: [] as Rec[],
    recentColors: [], smoothing: 0, smoothingMode: 'off', symmetryMode: 'off', perspectiveSnap: false, quickMask: false,
  };
  const viewport = { toDoc: (x: number, y: number) => ({ x, y }) };
  const paint = new PaintTools(
    doc as unknown as ConstructorParameters<typeof PaintTools>[0],
    { active: false } as unknown as ConstructorParameters<typeof PaintTools>[1],
    viewport as unknown as ConstructorParameters<typeof PaintTools>[2],
    state as unknown as ConstructorParameters<typeof PaintTools>[3],
    () => { /* status */ },
  );
  return { paint, state, store, layers, history, entries, doc };
}

const ev = (x: number, y: number, pressure: number, buttons: number): PointerEvent =>
  ({ offsetX: x, offsetY: y, pressure, button: buttons ? 0 : 0, buttons, altKey: false, shiftKey: false }) as unknown as PointerEvent;

/** one horizontal stroke at row `y`, left to right, constant pressure */
function stroke(h: { paint: PaintTools }, y: number, pressure = 0.6): void {
  h.paint.pointerDown(ev(8, y, pressure, 1));
  for (let i = 1; i <= 12; i++) h.paint.pointerMove(ev(8 + (48 * i) / 12, y, pressure, 1));
  h.paint.pointerUp(ev(56, y, 0, 0));
}

const records = (h: { state: Record<string, unknown> }): Rec[] => h.state.strokeRecords as Rec[];
/** the records the paint engine wrote (the v2 routes) — what the first tests replay through the engine */
const engineRecords = (h: { state: Record<string, unknown> }): Array<Extract<Rec, { kind?: undefined }>> => records(h).filter((r): r is Extract<Rec, { kind?: undefined }> => r.kind === undefined);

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
  assert(flag(2, 'grain'), 'the grain stroke carries the grain channel');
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
  for (const r of engineRecords(h)) session.stroke({ brush: r.brush, points: r.points, seed: r.seed });
  const replay = session.bytes.slice();
  session.free();
  const painted = new Uint8ClampedArray(W * H * 4);
  h.store.exportTo(painted, W);
  let diff = 0;
  for (let i = 0; i < painted.length; i++) if (painted[i] !== replay[i]) diff++;
  assert(diff === 0, `${diff} bytes differ between the store and the replay`);
});

await test('a stroke under lock-alpha is a record too, and says so (v2 gives way to the density brush there)', () => {
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 10);
  assert(records(h).length === 1 && records(h)[0].kind === undefined, 'recorded by the engine while lock-alpha was off');
  h.layers[0].lockAlpha = true;
  stroke(h, 26);
  const rec = records(h)[1];
  assert(records(h).length === 2 && rec?.kind === 'density' && rec.lockAlpha === true && rec.replay === 'exact', `the lock-alpha stroke is a density record that says so, got ${JSON.stringify(rec)}`);
});

await test('with v2 on and the engine not loaded, the stroke lands through the density brush and its record says so', () => {
  injectV2Engine(null);
  try {
    const h = harness(true);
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

await test('the default brush and the eraser each leave one density record — the points as fed — and the records replay to the store byte for byte', () => {
  const h = harness(false);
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
  same(exportOf(store), exportOf(h.store), 'the store the default brush painted, and the replay of its records');
  assert(h.history.join() === '笔刷,橡皮', `one history entry each, got ${h.history}`);
  assert(h.entries.every((e) => e.seqs?.length === 1), 'each history entry carries its record');
});

await test('a blur drag leaves one conv record on its history entry', () => {
  const h = harness(false);
  h.paint.setTool('blur');
  stroke(h, 10);
  const blur = records(h)[0];
  assert(blur?.kind === 'conv' && blur.tool === 'blur' && blur.points.length >= 12 && blur.replay === 'exact' && blur.size === 16 && blur.strength === 1, `the blur's record, got ${JSON.stringify(blur)}`);
  assert(h.entries.length === 1 && h.entries[0].label === '模糊画笔' && h.entries[0].seqs?.length === 1, `one entry, carrying it, got ${JSON.stringify(h.entries)}`);
});

await test('dodge, burn and sponge drag like blur: a trail, one history entry, one record', () => {
  const labels = { dodge: '减淡', burn: '加深', sponge: '海绵' } as const;
  for (const tool of ['dodge', 'burn', 'sponge'] as const) {
    const h = harness(false);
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
  const h = harness(false);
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

const results = `${passed} passed, ${failed} failed`;
console.log(`stroke-records: ${results}`);
if (failed > 0) process.exit(1);
