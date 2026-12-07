/**
 * Pen input end to end, through the paint tools and the real engine: what a
 * pointer event says becomes the stroke's record and the engine's pixels.
 * A mouse is not a pen — its 0.5 used to reach the engine as half pressure,
 * so a mouse stroke came out thin or faint whenever a pressure control was
 * on; a pen's tilt, barrel rotation and wheel now reach the engine and ride
 * in the record (whose point shape has carried them since format v13), so a
 * replay paints the stroke the engine saw. Brush Pose lets a mouse try the
 * same dynamics without a tablet.
 * Run: npx tsx test/pen-record.test.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PaintTools, type SessionStrokeRecord } from '../editor/src/tools2d.js';
import { injectV2Engine, translateExtras, v2SessionFor, buildV2Brush } from '../editor/src/v2-brush.js';
import { loadPaintEngineFromBytes } from '../editor/src/paint-engine.js';
import { RasterStore } from '../src/paint/tiles.js';
import type { V2StrokeRecord } from '../editor/src/v2-brush.js';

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

const W = 200, H = 200;
const engine = await loadPaintEngineFromBytes(
  readFileSync(resolve('engine-rs', 'target', 'wasm32-unknown-unknown', 'release', 'compo_paint_wasm.wasm')));
injectV2Engine(engine);

/** PaintTools over a blank layer and the real engine, as the editor holds it (no display). */
function harness(): { paint: PaintTools; state: Record<string, unknown>; store: RasterStore } {
  const store = new RasterStore(W, H);
  const maskStore = new RasterStore(W, H);
  const dirtyTiles = new Set<string>();
  const doc = {
    dir: '/headless', layers: [{ id: 'paint', lockAlpha: false }], activeLayerId: 'paint', manifest: { canvas: { width: W, height: H } },
    ensurePaintTarget: () => 'paint',
    getRaster: () => store,
    getMaskRaster: () => maskStore,
    docToLocal: (_id: string, x: number, y: number) => ({ x, y, scale: 1 }),
    localToDoc: (_id: string, x: number, y: number) => ({ x, y }),
    paintedLayer: () => ({ dirtyTiles }),
    live: { invalidateLayer() { /* headless: nothing composited */ } },
    pushPaintHistory() { /* headless: no undo stack */ },
    endStrokeVisual() { /* no display overlay */ },
    strokeTilesUpdated() { /* no display overlay */ },
    recompose() { /* no display */ },
  };
  const state: Record<string, unknown> = {
    fg: [255, 0, 0], bg: [255, 255, 255], size: 100, hardness: 1, opacity: 1, flow: 1,
    pressureSize: false, v2Extras: {},
    strokeRecords: [] as SessionStrokeRecord[],
    recentColors: [], smoothing: 0, smoothingMode: 'off', symmetryMode: 'off', perspectiveSnap: false, quickMask: false,
  };
  const paint = new PaintTools(
    doc as unknown as ConstructorParameters<typeof PaintTools>[0],
    { active: false, mask: null, width: W, height: H } as unknown as ConstructorParameters<typeof PaintTools>[1],
    { toDoc: (x: number, y: number) => ({ x, y }) } as unknown as ConstructorParameters<typeof PaintTools>[2],
    state as unknown as ConstructorParameters<typeof PaintTools>[3],
    () => { /* status */ },
  );
  paint.setTool('brush');
  return { paint, state, store };
}

type Fake = Record<string, unknown>;
/** what Chromium reports: a mouse 0.5 while its button is held; a pen its own pressure and pose */
const mouseEvent = (x: number, y: number, buttons: number): Fake => ({ offsetX: x, offsetY: y, pressure: buttons ? 0.5 : 0, button: 0, buttons, altKey: false, shiftKey: false, pointerType: 'mouse', tiltX: 0, tiltY: 0, twist: 0, tangentialPressure: 0 });
const penEvent = (x: number, y: number, pressure: number, buttons: number, tiltX = 0): Fake => ({ offsetX: x, offsetY: y, pressure, button: 0, buttons, altKey: false, shiftKey: false, pointerType: 'pen', tiltX, tiltY: 0, twist: 0, tangentialPressure: 0 });

/** one horizontal stroke at row 100, left to right */
function stroke(h: { paint: PaintTools }, ev: (x: number, y: number, buttons: number) => Fake): void {
  h.paint.pointerDown(ev(30, 100, 1) as unknown as PointerEvent);
  for (let i = 1; i <= 13; i++) h.paint.pointerMove(ev(30 + (140 * i) / 13, 100, 1) as unknown as PointerEvent);
  h.paint.pointerUp(ev(170, 100, 0) as unknown as PointerEvent);
}

const lastRecord = (h: { state: Record<string, unknown> }): V2StrokeRecord => {
  const recs = h.state.strokeRecords as SessionStrokeRecord[];
  const last = recs[recs.length - 1] as unknown as V2StrokeRecord | undefined;
  assert(last, 'the stroke left a record');
  return last!;
};

/** rows painted through column `x` of a straight-RGBA8 buffer, alpha over 127 */
function rows(bytes: ArrayLike<number>, x: number): number {
  let n = 0;
  for (let y = 0; y < H; y++) if (bytes[(y * W + x) * 4 + 3] > 127) n++;
  return n;
}
/** the layer as the editor keeps it — tiles are 256 px wide, so read them back through the store */
function painted(h: { store: RasterStore }): Uint8ClampedArray {
  const out = new Uint8ClampedArray(W * H * 4);
  h.store.exportTo(out, W);
  return out;
}

/** the engine's one-shot render of a record over a blank layer */
function replay(rec: V2StrokeRecord): { bytes: Uint8Array; rows: (x: number) => number } {
  const session = v2SessionFor(new RasterStore(W, H))!;
  session.stroke(JSON.parse(JSON.stringify(rec)));
  const bytes = session.bytes.slice();
  session.free();
  return { bytes, rows: (x) => rows(bytes, x) };
}

await test('a mouse paints at full pressure, and its record says so', () => {
  const h = harness();
  h.state.pressureSize = true;
  stroke(h, mouseEvent);
  const upright = rows(painted(h), 100);
  const rec = lastRecord(h);
  assert(rec.points.every((p) => p.pressure === 1), 'every point of a mouse stroke carries full pressure — not the 0.5 Chromium reports');
  assert(rec.points.every((p) => Object.keys(p).join() === 'x,y,pressure'), "a mouse's record carries no pose: the same three keys as before");
  assert(upright >= 90, `pressure size on, a mouse stroke is the full 100 px: got ${upright} rows`);
});

await test('a pen is followed: its pressure sets the size, and the record keeps it', () => {
  const h = harness();
  h.state.pressureSize = true;
  stroke(h, (x, y, b) => penEvent(x, y, 0.4, b));
  const thin = rows(painted(h), 100);
  const rec = lastRecord(h);
  assert(rec.points.every((p) => p.pressure === 0.4), 'the pen\'s pressure is the record\'s');
  assert(thin >= 30 && thin <= 50, `two fifths of the pressure is about two fifths of the size: got ${thin} rows`);
});

await test('a pen\'s tilt reaches the engine and rides in the record; the replay paints the same line', () => {
  const h = harness();
  h.state.v2Extras = { sizeControl: 'penTilt' };
  stroke(h, (x, y, b) => penEvent(x, y, 1, b, 90));
  const flat = rows(painted(h), 100);
  const rec = lastRecord(h);
  assert(rec.points.every((p) => p.tiltX === 90), 'a flat pen is in every point of the record');
  assert((rec.brush.shapeDynamics as Record<string, Record<string, unknown>>).size.control === 'penTilt', 'the brush the engine ran takes its size from the tilt');
  const upright = replay({ ...rec, points: rec.points.map((p) => ({ x: p.x, y: p.y, pressure: 1 })) });
  assert(flat * 4 < upright.rows(100), `a flat pen paints a thin line, an upright one the full tip: ${flat} against ${upright.rows(100)} rows`);
  // the stroke as painted is the record replayed
  const again = replay(JSON.parse(JSON.stringify(rec)));
  assert(again.rows(100) === flat && again.bytes.every((v, i) => v === painted(h)[i]), 'the record replays to the pixels the stroke painted');
});

await test('with symmetry the mirrored pass is tilted too, and the record carries the pose into it', () => {
  const h = harness();
  h.state.v2Extras = { sizeControl: 'penTilt' };
  h.state.symmetryMode = 'vertical';
  stroke(h, (x, y, b) => penEvent(x, y, 1, b, 60));
  const layer = painted(h);
  const centre = W / 2;
  const near = rows(layer, 60);
  const mirrored = rows(layer, 2 * centre - 60);
  assert(near >= 10 && near <= 80, `a pen at 60° paints under the full tip: got ${near} rows`);
  assert(Math.abs(mirrored - near) <= 2, `the mirrored stroke is as tilted as the stroke: ${mirrored} against ${near} rows`);
});

await test('Brush Pose gives a mouse the pen\'s tilt and pressure — the record stays a mouse\'s', () => {
  const h = harness();
  h.state.v2Extras = { sizeControl: 'penTilt', pose: { enabled: true, tiltX: 90, overrideTiltX: true } };
  stroke(h, mouseEvent);
  const posed = rows(painted(h), 100);
  const rec = lastRecord(h);
  assert(rec.points.every((p) => Object.keys(p).join() === 'x,y,pressure'), 'no pose in the points: it is in the brush');
  assert(posed * 4 < 100, `a flat Brush Pose thins a mouse stroke: got ${posed} rows`);
  const g = harness();
  g.state.v2Extras = { sizeControl: 'penPressure', pose: { enabled: true, pressure: 0.4, overridePressure: true } };
  stroke(g, mouseEvent);
  const half = rows(painted(g), 100);
  assert(half >= 30 && half <= 50, `a Brush Pose of 40 % pressure paints 40 % of the tip: got ${half} rows`);
});

await test('关 is off: with a linear opacity curve drawn, the control the dialog chose is the one the engine runs', () => {
  const render = (extras: Record<string, unknown>): number => {
    const session = v2SessionFor(new RasterStore(W, H))!;
    const points = Array.from({ length: 14 }, (_, i) => ({ x: 30 + (140 * i) / 13, y: 100, pressure: 0.5 }));
    session.stroke({ brush: buildV2Brush({ size: 100, hardness: 1, opacity: 1, flow: 1, color: [255, 0, 0], erase: false, pressureSize: false, extras }), points, seed: 1 });
    const a = session.bytes[(100 * W + 100) * 4 + 3];
    session.free();
    return a;
  };
  const linear = [[0, 0], [1, 1]];
  const off = render({ opacityControl: 'off', opacityCurve: linear });
  const on = render({ opacityControl: 'penPressure', opacityCurve: linear });
  assert(off === 255, `关 with a curve drawn: a half-pressure pen paints opaque — got alpha ${off}`);
  assert(on >= 120 && on <= 136, `笔压力 with the same curve: half pressure, half opacity — got alpha ${on}`);
  assert(translateExtras({ opacityControl: 'off', opacityCurve: linear }).transfer !== undefined, 'the chosen off is in the brush JSON');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
