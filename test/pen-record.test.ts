/**
 * Pen input end to end, through the paint tools and the real engine: what a
 * pointer event says becomes the stroke's record and the engine's pixels.
 * A mouse is not a pen — its 0.5 used to reach the engine as half pressure,
 * so a mouse stroke came out thin or faint whenever a pressure control was
 * on; a pen's tilt, barrel rotation and wheel now reach the engine and ride
 * in the record (whose point shape has carried them since format v13), so a
 * replay paints the stroke the engine saw. Brush Pose lets a mouse try the
 * same dynamics without a tablet. Pressure size has one source — the dialog's
 * size control, which the options bar's box writes too — and a stroke made by
 * the pen's eraser end erases while the brush is active.
 * Run: npx tsx test/pen-record.test.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { penEraserEnd } from '../editor/src/pen-input.js';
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
    fg: [255, 0, 0], bg: [255, 255, 255], size: 100, hardness: 1, opacity: 1, flow: 1, v2Extras: {},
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

/** one horizontal stroke at row 100, left to right — through the editor's own gate: main.ts hands a press to the paint tools when its button is the primary one, or when the brush or the eraser is active and the pen's eraser end touched */
function stroke(h: { paint: PaintTools }, ev: (x: number, y: number, buttons: number) => Fake): void {
  const down = ev(30, 100, 1) as unknown as PointerEvent;
  if (down.button === 0 || ((h.paint.tool === 'brush' || h.paint.tool === 'eraser') && penEraserEnd(down))) h.paint.pointerDown(down);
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
  h.state.v2Extras = { sizeControl: 'penPressure' };
  stroke(h, mouseEvent);
  const upright = rows(painted(h), 100);
  const rec = lastRecord(h);
  assert(rec.points.every((p) => p.pressure === 1), 'every point of a mouse stroke carries full pressure — not the 0.5 Chromium reports');
  assert(rec.points.every((p) => Object.keys(p).join() === 'x,y,pressure'), "a mouse's record carries no pose: the same three keys as before");
  assert(upright >= 90, `pressure size on, a mouse stroke is the full 100 px: got ${upright} rows`);
});

await test('a pen is followed: its pressure sets the size, and the record keeps it', () => {
  const h = harness();
  h.state.v2Extras = { sizeControl: 'penPressure' };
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

/** the pixels that pass a test, and the box of the painted ones: [minX, minY, maxX, maxY] */
function tally(bytes: ArrayLike<number>): { white: number; red: number; box: number[] } {
  let white = 0, red = 0;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (bytes[i + 3] <= 127) continue;
    if (bytes[i] > 127 && bytes[i + 1] > 127) white++;
    if (bytes[i] > 127 && bytes[i + 1] < 128) red++;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { white, red, box: [x0, y0, x1, y1] };
}
const boxSize = (b: number[]): [number, number] => [b[2] - b[0] + 1, b[3] - b[1] + 1];

/** the pen's eraser end as Chromium reports it: button 5 on the press, the eraser bit 32 while it touches; its pressure is its own */
const eraserEndEvent = (x: number, y: number, buttons: number): Fake => ({ offsetX: x, offsetY: y, pressure: buttons ? 0.6 : 0, button: buttons ? 5 : -1, buttons: buttons ? 32 : 0, altKey: false, shiftKey: false, pointerType: 'pen', tiltX: 0, tiltY: 0, twist: 0, tangentialPressure: 0 });

/** a harness with a white line on row 100, its records cleared, the colour back to red */
function overWhiteLine(): { paint: PaintTools; state: Record<string, unknown>; store: RasterStore } {
  const h = harness();
  h.state.fg = [255, 255, 255];
  stroke(h, mouseEvent);
  (h.state.strokeRecords as SessionStrokeRecord[]).length = 0;
  h.state.fg = [255, 0, 0];
  return h;
}

await test('pressure size has one source: the row the box writes now paints what the old shortcut painted, to the byte', () => {
  for (const pressure of [0.4, 0.75, 1]) {
    const h = harness();
    h.state.v2Extras = { sizeControl: 'penPressure' };
    stroke(h, (x, y, b) => penEvent(x, y, pressure, b));
    const rec = lastRecord(h);
    const brush = rec.brush as Record<string, unknown>;
    assert(brush.pressureSize === false, "the engine's shortcut is never set from the editor");
    assert((brush.shapeDynamics as Record<string, Record<string, unknown>>).size.control === 'penPressure', 'the size row carries it instead');
    // the same stroke as an older build wrote it: the shortcut, no shape dynamics
    const older: Record<string, unknown> = { ...brush, pressureSize: true };
    delete older.shapeDynamics;
    const again = replay({ ...rec, brush: older });
    assert(again.rows(100) === rows(painted(h), 100) && again.bytes.every((v, i) => v === painted(h)[i]), `at pressure ${pressure}: a record written by the old shortcut replays to the same pixels`);
  }
});

await test("the pen's eraser end erases while the brush is active — the tool stays the brush, and the tip paints again", () => {
  const h = overWhiteLine();
  stroke(h, eraserEndEvent);
  const after = tally(painted(h));
  assert(after.white === 0 && after.red === 0, `the white line is gone and nothing was painted: white ${after.white}, red ${after.red}`);
  assert(h.paint.tool === 'brush', 'the tool is still the brush');
  const rec = lastRecord(h);
  assert((rec.brush as Record<string, unknown>).erase === true, 'the record says it erased');
  assert(rec.points.length === 14 && rec.points.every((p) => p.pressure === 0.6), 'every move of the eraser end reached the stroke, at its own pressure');
  stroke(h, (x, y, b) => penEvent(x, y, 1, b));
  assert(tally(painted(h)).red > 1000, 'the tip end paints with the brush colour again');
  const g = harness();
  g.state.fg = [255, 0, 0];
  const barrel = (x: number, y: number, buttons: number): Fake => ({ ...penEvent(x, y, 1, buttons), button: 2, buttons: buttons ? 2 : 0 });
  stroke(g, barrel);
  assert((g.state.strokeRecords as SessionStrokeRecord[]).length === 0 && tally(painted(g)).red === 0, 'a barrel button is not the eraser end: the gate lets no press of it through');
  // the eraser tool too: the end was dead there as well (its press is button 5), and its moves carry
  // the eraser's bit, which the eraser tool has to keep reading as held
  const e = overWhiteLine();
  e.paint.setTool('eraser');
  stroke(e, eraserEndEvent);
  const erased = tally(painted(e));
  assert(erased.white === 0 && erased.red === 0, `with the eraser tool active the eraser end erases the whole line too: white ${erased.white} left`);
  assert(e.paint.tool === 'eraser' && (lastRecord(e).brush as Record<string, unknown>).erase === true, 'and the tool stays the eraser, the record saying it erased');
});

/** one dab where the pen touches */
function dab(h: { paint: PaintTools }, ev: Fake): void {
  h.paint.pointerDown(ev as unknown as PointerEvent);
  h.paint.pointerUp({ ...ev, buttons: 0, pressure: 0 } as unknown as PointerEvent);
}

await test('a lone click leaves its dab: one point, on the layer and in the record, replaying to the byte', () => {
  for (const symmetry of ['off', 'vertical'] as const) {
    const h = harness();
    h.state.symmetryMode = symmetry;
    dab(h, penEvent(100, 100, 1, 1));
    const layer = painted(h);
    const paintedPixels = tally(layer).red + tally(layer).white;
    const rec = lastRecord(h);
    assert(rec.points.length === 1, `symmetry ${symmetry}: one point in the record`);
    assert(paintedPixels > 1000, `symmetry ${symmetry}: the dab is on the layer — ${paintedPixels} pixels (it used to be none without symmetry)`);
    const again = replay(JSON.parse(JSON.stringify(rec)));
    assert(again.bytes.every((v, i) => v === layer[i]), `symmetry ${symmetry}: and the record replays to it, to the byte`);
  }
});

await test("tilt turns and flattens the tip through the dialog's keys, as the engine's own JSON does", () => {
  const plain = harness();
  dab(plain, penEvent(100, 100, 1, 1, 60));
  const dyn = harness();
  dyn.state.v2Extras = { angleControl: 'penTilt', roundnessControl: 'penTilt', roundnessMinimum: 0.3 };
  dab(dyn, penEvent(100, 100, 1, 1, 60));
  const round = boxSize(tally(painted(plain)).box);
  assert(round[0] === 100 && round[1] === 100, `no dynamics: a round dab — got ${round.join(' × ')}`);
  // tilted 60° along +X the pen is two thirds of the way up from flat: roundness = 0.3 + 0.7 × (1 − 60/90) ≈ 0.53, the long axis along X
  const flat = boxSize(tally(painted(dyn)).box);
  assert(flat[0] >= 97 && flat[0] <= 101 && flat[1] >= 48 && flat[1] <= 58, `angle and roundness ← pen tilt: the dab is flattened along the tilt — got ${flat.join(' × ')}`);
  const rec = lastRecord(dyn);
  const sd = rec.brush.shapeDynamics as Record<string, Record<string, unknown>>;
  assert(sd.angle.control === 'penTilt' && sd.roundness.control === 'penTilt' && sd.roundness.minimum === 0.3, 'the brush the engine ran carries both controls');
  const again = replay(JSON.parse(JSON.stringify(rec)));
  assert(again.bytes.every((v, i) => v === painted(dyn)[i]), 'and the record replays to the pixels the stroke painted');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
