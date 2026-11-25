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
 * records replayed over the same base reproduce the store byte for byte, and
 * a route with no data form (lock-alpha is on) is COUNTED, not silent.
 * Run: npx tsx test/stroke-records.test.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PaintTools } from '../editor/src/tools2d.js';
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

type Rec = { layerId: string; brush: Record<string, unknown>; points: Array<{ x: number; y: number }>; seed: number };

function harness(): { paint: PaintTools; state: Record<string, unknown>; store: RasterStore; layers: Array<{ id: string; lockAlpha?: boolean }>; history: string[] } {
  const store = new RasterStore(W, H);
  store.loadFrom(white(), W);
  const layers = [{ id: 'paint' as const, lockAlpha: false }];
  const history: string[] = [];
  const dirtyTiles = new Set<string>();
  const doc = {
    dir: '/headless', layers, activeLayerId: 'paint', manifest: { canvas: { width: W, height: H } },
    ensurePaintTarget: () => 'paint',
    getRaster: () => store,
    docToLocal: (_id: string, x: number, y: number) => ({ x, y, scale: 1 }),
    paintedLayer: () => ({ dirtyTiles }),
    live: { invalidateLayer() { /* headless: nothing composited */ } },
    pushPaintHistory: (_id: string, label: string) => { history.push(label); },
    endStrokeVisual() { /* no display overlay */ },
    strokeTilesUpdated() { /* no display overlay */ },
    recompose() { /* no display */ },
  };
  const state: Record<string, unknown> = {
    fg: [0, 0, 0], bg: [255, 255, 255], size: 16, hardness: 0.8, opacity: 1, flow: 1,
    pressureSize: false, v2Brush: true, v2Extras: {},
    strokeRecords: [] as Rec[], unrecordedStrokes: [] as Array<{ layerId: string; tool: string; why: string }>,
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
  return { paint, state, store, layers, history };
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
  const recs = records(h);
  assert(recs.length === 4, `four records, got ${recs.length}`);
  const flag = (i: number, key: string): boolean => Boolean((recs[i].brush[key] as { enabled?: boolean } | undefined)?.enabled ?? recs[i].brush[key]);
  assert(!flag(0, 'mixer') && !flag(0, 'grain') && !recs[0].brush.erase, 'the first is a plain stroke');
  assert(flag(1, 'mixer'), 'the mixer stroke carries mixer.enabled');
  assert(flag(2, 'grain'), 'the grain stroke carries the grain channel');
  assert(recs[3].brush.erase === true, 'the eraser stroke carries erase: true');
  assert((h.state.unrecordedStrokes as unknown[]).length === 0, 'nothing unrecorded');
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
  for (const r of records(h)) session.stroke({ brush: r.brush, points: r.points, seed: r.seed });
  const replay = session.bytes.slice();
  session.free();
  const painted = new Uint8ClampedArray(W * H * 4);
  h.store.exportTo(painted, W);
  let diff = 0;
  for (let i = 0; i < painted.length; i++) if (painted[i] !== replay[i]) diff++;
  assert(diff === 0, `${diff} bytes differ between the store and the replay`);
});

await test('a route with no data form is counted, not silent (lock-alpha on)', () => {
  const h = harness();
  h.paint.setTool('brush');
  stroke(h, 10);
  assert(records(h).length === 1, 'recorded while lock-alpha was off');
  h.layers[0].lockAlpha = true;
  stroke(h, 26);
  assert(records(h).length === 1, 'the lock-alpha stroke leaves no record');
  const un = h.state.unrecordedStrokes as Array<{ layerId: string; tool: string; why: string }>;
  assert(un.length === 1 && un[0].why === 'lockAlpha' && un[0].layerId === 'paint', `named once, got ${JSON.stringify(un)}`);
});

const results = `${passed} passed, ${failed} failed`;
console.log(`stroke-records: ${results}`);
if (failed > 0) process.exit(1);
