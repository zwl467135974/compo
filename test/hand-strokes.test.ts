/**
 * The owner's hand as data (src/paint/hand-strokes.ts): one record per stroke
 * whichever engine painted it. Checked here, headless:
 *
 *   the four kinds read as records, and a broken one is named field by field
 *   a density record replays through the shared density brush
 *   the summary counts what can be made again, and boxes what shares a space
 *   the delta of a few strokes marks what the hand changed — erased and mask
 *   strokes apart — and nothing else
 *   an engine record is handed on whole, every condition it was painted under
 *   (`copyEngineStroke` — the one copy the journal, the recovery, the export
 *   and the card's verifier go through), and nothing else
 *
 * Run: npx tsx test/hand-strokes.test.ts
 */
import { Stroke } from '../src/paint/stroke.js';
import { RasterStore, TILE } from '../src/paint/tiles.js';
import { HAND_ERASED, HAND_MASK, copyEngineStroke, densityStrokesAlone, handStrokeProblem, handSummary, replayDensity, strokeDelta, type DensityStroke, type EngineStroke, type HandStroke } from '../src/paint/hand-strokes.js';
import { encodeSelection } from '../src/paint/stroke-context.js';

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

const line = (y: number, n = 12): Array<{ x: number; y: number; pressure: number }> => Array.from({ length: n + 1 }, (_, i) => ({ x: 8 + (48 * i) / n, y, pressure: 0.6 }));

const ENGINE: HandStroke = { brush: { size: 6, hardness: 1, color: [0, 0, 0, 1] }, points: line(10), seed: 11 };
const DENSITY: DensityStroke = { kind: 'density', tool: 'brush', points: line(20), size: 8, hardness: 1, opacity: 1, color: [255, 0, 0], target: 'pixels', space: 'layer', selection: false, lockAlpha: false, rendered: 'cpu', replay: 'exact' };
const ERASER: DensityStroke = { ...DENSITY, tool: 'eraser', points: line(30) };
const CONV: HandStroke = { kind: 'conv', tool: 'blur', points: [{ x: 1, y: 1 }, { x: 40, y: 41 }], size: 12, strength: 0.4, replay: 'exact' };
const STAMP: HandStroke = { kind: 'stamp', tool: 'clone', points: [{ x: 2, y: 2, pressure: 1 }], size: 20, opacity: 1, replay: 'none', why: 'reads its source' };

await test('the four kinds read as records; a broken one is named field by field', () => {
  for (const s of [ENGINE, DENSITY, ERASER, CONV, STAMP]) assert(handStrokeProblem(s) === null, `a whole record reads: ${JSON.stringify(s).slice(0, 60)} → ${handStrokeProblem(s)}`);
  const broken: Array<[unknown, string]> = [
    [null, 'object'],
    [[], 'object'],
    [{ brush: { size: 4 }, points: line(1) }, 'seed'],
    [{ brush: { size: 4 }, points: [], seed: 1 }, 'points'],
    [{ brush: { size: 4 }, points: [{ x: 'a', y: 1 }], seed: 1 }, 'points[0]'],
    [{ points: line(1), seed: 1 }, 'brush'],
    [{ ...DENSITY, tool: 'blur' }, 'tool'],
    [{ ...DENSITY, size: Number.NaN }, 'size'],
    [{ ...DENSITY, color: [255, 0] }, 'color'],
    [{ ...DENSITY, space: 'canvas' }, 'space'],
    [{ ...DENSITY, replay: 'none' }, 'replay'],
    [{ ...CONV, tool: 'clone' }, 'tool'],
    [{ ...CONV, replay: 'approx' }, 'replay'],
    [{ ...STAMP, replay: 'exact' }, 'replay'],
    [{ ...STAMP, why: '  ' }, 'why'],
    [{ kind: 'foo', points: line(1) }, 'kind'],
  ];
  for (const [v, word] of broken) {
    const p = handStrokeProblem(v, 'strokes[3]');
    assert(p !== null && p.startsWith('strokes[3]') && p.includes(word), `${JSON.stringify(v).slice(0, 70)} → ${p}`);
  }
});

await test('a density record replays through the shared density brush — the stroke alone over nothing, an eraser nothing', () => {
  const W = 64, H = 64;
  const alone = densityStrokesAlone([DENSITY, ERASER, CONV, STAMP], W, H);
  const px = (x: number, y: number): number => alone[(y * W + x) * 4 + 3];
  assert(px(32, 20) > 0 && alone[(20 * W + 32) * 4] === 255 && alone[(20 * W + 32) * 4 + 1] === 0, `red where the brush went, got ${[...alone.slice((20 * W + 32) * 4, (20 * W + 32) * 4 + 4)]}`);
  assert(px(0, 0) === 0 && px(32, 30) === 0 && px(32, 40) === 0, 'nothing where no density brush went');
  // over a base: the record and the same stroke painted straight are one picture
  if (DENSITY.kind !== 'density') throw new Error('fixture');
  const base = new Uint8ClampedArray(W * H * 4).fill(128);
  const replayed = new RasterStore(W, H);
  replayed.loadFrom(base.slice(), W);
  replayDensity(replayed, DENSITY).commit();
  const straight = new RasterStore(W, H);
  straight.loadFrom(base.slice(), W);
  const s = new Stroke(straight, { opacity: DENSITY.opacity, eraser: false, color: DENSITY.color, selection: null }, { diameter: DENSITY.size, hardness: DENSITY.hardness });
  for (const p of DENSITY.points) s.lineTo(p.x, p.y, p.pressure);
  s.commit();
  const a = new Uint8ClampedArray(W * H * 4);
  const b = new Uint8ClampedArray(W * H * 4);
  replayed.exportTo(a, W);
  straight.exportTo(b, W);
  assert(a.every((v, i) => v === b[i]), 'the record replays to the pixels the same points painted straight');
});

await test('the summary counts what can be made again, names the tools, and boxes what shares a space', () => {
  const s = handSummary([ENGINE, DENSITY, ERASER, CONV, STAMP]);
  assert(s.total === 5 && s.exact === 4 && s.approx === 0 && s.none === 1, `counts, got ${JSON.stringify(s)}`);
  assert(s.byKind.engine === 1 && s.byKind.density === 2 && s.byKind.conv === 1 && s.byKind.stamp === 1, 'by kind');
  assert(JSON.stringify(s.tools) === JSON.stringify([{ tool: 'brush', count: 2 }, { tool: 'eraser', count: 1 }, { tool: 'blur', count: 1 }, { tool: 'clone', count: 1 }]), `tools in order of first appearance, got ${JSON.stringify(s.tools)}`);
  assert(JSON.stringify(s.noneWhy) === JSON.stringify(['reads its source']), 'why, once');
  assert(s.bounds === null && s.spaces.join() === 'layer,doc', 'layer-local and document points are not boxed together');
  const one = handSummary([DENSITY, CONV]);
  assert(one.bounds?.space === 'layer' && one.bounds.box.join() === '1,1,56,41', `the box of the points, got ${JSON.stringify(one.bounds)}`);
  const gpuStroke: DensityStroke = { ...DENSITY, rendered: 'gpu', replay: 'approx' };
  const gpu = handSummary([gpuStroke]);
  assert(gpu.approx === 1 && gpu.exact === 0, 'the GPU route is named approximate');
  const empty = handSummary([]);
  assert(empty.total === 0 && empty.bounds === null && empty.tools.length === 0, 'nothing is a summary too');
});

await test('the delta marks what the hand changed — an erased pixel red, a mask stroke cyan — and nothing else', () => {
  const W = TILE + 44, H = 20;
  const blank = (): Uint8ClampedArray => new Uint8ClampedArray(TILE * TILE * 4);
  const put = (tile: Uint8ClampedArray, x: number, y: number, rgba: number[]): void => { tile.set(rgba, (y * TILE + x) * 4); };
  // stroke one: a pixel painted, one left as it was
  const b1 = blank(), a1 = blank();
  put(a1, 5, 5, [10, 20, 30, 255]);
  put(a1, 6, 5, [0, 0, 0, 0]);
  // stroke two: an eraser took half of a pixel's alpha away
  const b2 = blank(), a2 = blank();
  put(b2, 7, 5, [0, 0, 0, 200]);
  put(a2, 7, 5, [0, 0, 0, 100]);
  // stroke three: the first pixel painted over again — the later stroke wins
  const b3 = blank(), a3 = blank();
  put(b3, 5, 5, [10, 20, 30, 255]);
  put(a3, 5, 5, [200, 0, 0, 128]);
  // stroke four, in the next tile over
  const b4 = blank(), a4 = blank();
  put(a4, 3, 4, [1, 2, 3, 255]);
  // a mask stroke
  const b5 = blank(), a5 = blank();
  put(a5, 9, 9, [255, 255, 255, 255]);
  const d = strokeDelta([
    { before: new Map([['0,0', b1]]), after: new Map([['0,0', a1]]) },
    { before: new Map([['0,0', b2]]), after: new Map([['0,0', a2]]), erase: true },
    { before: new Map([['0,0', b3]]), after: new Map([['0,0', a3]]) },
    { before: new Map([['1,0', b4]]), after: new Map([['1,0', a4]]) },
    { before: new Map([['0,0', b5]]), after: new Map([['0,0', a5]]), mask: true },
  ], W, H);
  assert(d.changed === 4 && d.erased === 1, `four pixels touched, one of them erased, got ${d.changed} / ${d.erased}`);
  const at = (x: number, y: number): number[] => [...d.rgba.slice((y * W + x) * 4, (y * W + x) * 4 + 4)];
  assert(at(5, 5).join() === '200,0,0,128', `the later stroke wins, got ${at(5, 5)}`);
  assert(at(7, 5).join() === HAND_ERASED.join(), `an erased pixel is marked, got ${at(7, 5)}`);
  assert(at(TILE + 3, 4).join() === '1,2,3,255', 'a tile that is not the first is placed where it lies');
  assert(at(9, 9).join() === HAND_MASK.join(), `a mask stroke is marked apart, got ${at(9, 9)}`);
  assert(at(6, 5).join() === '0,0,0,0' && at(8, 5).join() === '0,0,0,0' && at(5, 6).join() === '0,0,0,0', 'a pixel the hand did not change stays empty');
  // the same alpha taken away by a stroke that is not an eraser (a blur at an edge, a clone stamp) is shown, not called an erasure
  const shown = strokeDelta([{ before: new Map([['0,0', b2]]), after: new Map([['0,0', a2]]) }], W, H);
  const at2 = (x: number, y: number): number[] => [...shown.rgba.slice((y * W + x) * 4, (y * W + x) * 4 + 4)];
  assert(shown.erased === 0 && at2(7, 5).join() === '0,0,0,100' && shown.changed === 1, `shown as it is, got ${at2(7, 5)} / ${shown.erased}`);
});

await test('an engine record may carry its context; a broken one is refused naming the field', () => {
  const half = new Uint8Array(16);
  for (let i = 0; i < 8; i++) half[i] = 255;
  const good = { brush: {}, points: [{ x: 1, y: 2 }], seed: 1, lockAlpha: true, selection: encodeSelection(half, 4, 4) };
  assert(handStrokeProblem(good) === null, `a carried context: ${handStrokeProblem(good)}`);
  assert(/lockAlpha must be true/.test(handStrokeProblem({ ...good, lockAlpha: false }) ?? ''), 'lockAlpha is written only as true');
  assert(/enc "brotli" is not known here/.test(handStrokeProblem({ ...good, selection: { w: 4, h: 4, enc: 'brotli', data: 'AAAA' } }) ?? ''), 'an encoding this build cannot read');
  const sel = good.selection!;
  assert(/selection\.data/.test(handStrokeProblem({ ...good, selection: { ...sel, data: sel.data.slice(0, 3) } }) ?? ''), 'a torn plane');
  // the grain a record carries (format v30): read as the engine reads it, and refused naming the field it fails
  const grain = { style: 'canvas', size: 64, seed: 3, depth: 1 };
  assert(handStrokeProblem({ ...good, grain }) === null, `a record carrying grain: ${handStrokeProblem({ ...good, grain })}`);
  assert(handStrokeProblem({ ...good, grain: null }) === null, 'a null grain is no grain');
  assert(/strokes\[3\]\.grain\.depth must be a number in 0\.\.1/.test(handStrokeProblem({ ...good, grain: { style: 'paper' } }, 'strokes[3]') ?? ''), 'a grain without its depth');
  assert(/strokes\[3\]\.grain\.style must be noise, canvas, paper or dots/.test(handStrokeProblem({ ...good, grain: { style: 'silk', depth: 0.5 } }, 'strokes[3]') ?? ''), 'a style the engine does not know');
  assert(/strokes\[3\]\.grain must be an object/.test(handStrokeProblem({ ...good, grain: 7 }, 'strokes[3]') ?? ''), 'a grain that is not an object');
});

await test('a mask stroke\'s record says so with target "mask", nothing else may say a target, and its space is doc', () => {
  const mask = { brush: {}, points: [{ x: 1, y: 2 }], seed: 1, target: 'mask' };
  assert(handStrokeProblem(mask) === null, `a mask record: ${handStrokeProblem(mask)}`);
  assert(/target must be "mask"/.test(handStrokeProblem({ ...mask, target: 'pixels' }) ?? ''), 'an engine record\'s target is written only for a mask stroke');
  // a mask engine record lives in document space (its bounds box with other doc-space records, not layer-local ones)
  const maskRec: HandStroke = { brush: { size: 12, color: [0, 0, 0, 1], erase: false }, points: line(15), seed: 2, target: 'mask' };
  const s = handSummary([maskRec]);
  assert(s.total === 1 && s.exact === 1 && s.byKind.engine === 1, `summary counts the mask stroke as exact engine, got ${JSON.stringify(s)}`);
  assert(s.spaces.join() === 'doc' && s.bounds?.space === 'doc', `mask engine record is in doc space, got ${JSON.stringify(s)}`);
  assert(JSON.stringify(s.tools) === JSON.stringify([{ tool: 'brush', count: 1 }]), `mask strokes (including black-brush erasers) count under brush, got ${JSON.stringify(s.tools)}`);
  const mixed = handSummary([ENGINE, maskRec]);
  assert(mixed.spaces.join() === 'layer,doc' && mixed.bounds === null, `pixel and mask engine records live in different spaces, got ${JSON.stringify(mixed)}`);
});

await test('copyEngineStroke hands an engine record on whole — every condition it was painted under — as its own copy, and nothing else', () => {
  const half = new Uint8Array(16);
  for (let i = 0; i < 8; i++) half[i] = 255;
  const selection = encodeSelection(half, 4, 4)!;
  const grain = { style: 'paper' as const, size: 96, seed: 3, depth: 0.5 };
  const full: EngineStroke = { brush: { size: 8, color: [0, 0, 0, 1] }, points: [{ x: 1, y: 2, pressure: 0.5 }], seed: 7, symmetry: { mode: 'vertical', center: [32, 32] }, lockAlpha: true, selection, grain };
  const copy = copyEngineStroke(full);
  assert(JSON.stringify(copy) === JSON.stringify(full), `every field, as it was: ${JSON.stringify(copy)}`);
  assert(copy !== full && copy.brush !== full.brush && copy.points[0] !== full.points[0] && copy.selection !== full.selection && copy.grain !== full.grain, 'its own copy — nothing shared with the original');
  assert(handStrokeProblem(copy) === null, `and the copy is a record: ${handStrokeProblem(copy)}`);
  const mask: EngineStroke = { brush: { size: 8 }, points: [{ x: 1, y: 2, pressure: 1 }], seed: 2, target: 'mask', selection, grain };
  const maskCopy = copyEngineStroke(mask);
  assert(maskCopy.target === 'mask' && !('lockAlpha' in maskCopy) && JSON.stringify(maskCopy.grain) === JSON.stringify(grain), `a mask record keeps its target and its grain: ${JSON.stringify(maskCopy)}`);
  assert(handStrokeProblem(maskCopy) === null, `and is a record: ${handStrokeProblem(maskCopy)}`);
  // what the session wraps around a record never rides along: the export and the journal hand on the record alone
  const inSession = { ...copyEngineStroke(full), layerId: 'paint', dir: '/p', seq: 4, undone: true };
  const again = copyEngineStroke(inSession);
  assert(!('layerId' in again) && !('dir' in again) && !('seq' in again) && !('undone' in again), `only the record: ${Object.keys(again).join()}`);
  const bare = copyEngineStroke({ brush: {}, points: [], seed: 1 });
  assert(Object.keys(bare).join() === 'brush,points,seed', `a bare record gains nothing: ${Object.keys(bare).join()}`);
});

console.log(`hand-strokes: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
