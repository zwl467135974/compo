/**
 * Path boolean ops (format v10) — the shared kernel in src/paint/pathfill.ts
 * and the shape rasterizer that renders through it: PS's four path
 * operations compose at fill time, the first subpath always combines
 * (a lone "subtract" still draws), and the manifest validates subpaths +
 * document paths. Run: npx tsx test/shape-boolean.test.ts
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rasterizeSubpathsCoverage } from '../src/paint/pathfill.js';
import { rasterizeShapePixels } from '../editor/src/shape.js';
import { validateProject, CompoValidationError, loadProject } from '../src/loader.js';
import { applyOps } from '../src/ops.js';
import { probeProject } from '../src/probe.js';
import { renderProjectPng } from '../src/render.js';
import type { LayerShape, PathOp } from '../src/types.js';

let passed = 0, failed = 0;
function test(name: string, fn: () => void | Promise<void>): void {
  void (async () => {
    try {
      await fn();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (e) {
      failed++;
      console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (passed + failed === planned) finish();
    }
  })();
}
const planned = 8;
function finish(): void {
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}
function assert(cond: unknown, msg = 'assertion failed'): asserts cond {
  if (!cond) throw new Error(msg);
}

// two overlapping squares, well away from each other's edges for exact pixels:
// A = (2,2)-(20,20), B = (10,10)-(28,28); overlap = (10,10)-(20,20)
const sq = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
const A = sq(2, 2, 20, 20);
const B = sq(10, 10, 28, 28);
const W = 32, H = 32;

const covAt = (op: PathOp, x: number, y: number): number => {
  const cov = rasterizeSubpathsCoverage([
    { op: 'combine', points: A },
    { op, points: B },
  ], W, H)!;
  return cov[y * W + x];
};

test('kernel: the four PS ops compose at fill time', () => {
  // probe points: (5,5) A-only, (24,24) B-only, (15,15) overlap, (30,30) outside
  assert(covAt('combine', 5, 5) === 1, 'combine: A-only filled');
  assert(covAt('combine', 24, 24) === 1, 'combine: B-only filled');
  assert(covAt('combine', 15, 15) === 1, 'combine: overlap filled');
  assert(covAt('combine', 30, 30) === 0, 'combine: outside blank');

  assert(covAt('subtract', 5, 5) === 1, 'subtract: A-only survives');
  assert(covAt('subtract', 15, 15) === 0, 'subtract: overlap punched out');
  assert(covAt('subtract', 24, 24) === 0, 'subtract: B-only never draws');

  assert(covAt('intersect', 5, 5) === 0, 'intersect: A-only gone');
  assert(covAt('intersect', 15, 15) === 1, 'intersect: overlap kept');
  assert(covAt('intersect', 24, 24) === 0, 'intersect: B-only gone');

  assert(covAt('exclude', 5, 5) === 1, 'exclude: A-only survives');
  assert(covAt('exclude', 15, 15) === 0, 'exclude: overlap removed (xor)');
  assert(covAt('exclude', 24, 24) === 1, 'exclude: B-only survives');
});

test('kernel: the first subpath always combines (PS effective_op)', () => {
  const cov = rasterizeSubpathsCoverage([{ op: 'subtract', points: A }], W, H)!;
  assert(cov[5 * W + 5] === 1, 'a lone subtract subpath still draws');
  // zero-area (collinear) geometry paints nothing
  const none = rasterizeSubpathsCoverage([
    { op: 'combine', points: [{ x: 0.5, y: 0.5 }, { x: 1.5, y: 0.5 }, { x: 2.5, y: 0.5 }] },
  ], 4, 4);
  assert(none === null, 'degenerate path paints nothing');
});

test('rasterizer: subpath shapes render color through the kernel', () => {
  const d = new Uint8ClampedArray(W * H * 4);
  const shape: LayerShape = {
    kind: 'path', x0: 0, y0: 0, x1: W, y1: H, color: [7, 8, 9],
    subpaths: [
      { op: 'combine', points: A },
      { op: 'subtract', points: B },
    ],
  };
  rasterizeShapePixels(d, W, H, shape);
  const at = (x: number, y: number): number => d[(y * W + x) * 4 + 3];
  assert(at(5, 5) === 255, 'A-only filled');
  assert(d[(5 * W + 5) * 4] === 7 && d[(5 * W + 5) * 4 + 2] === 9, 'shape color written');
  assert(at(15, 15) === 0, 'overlap punched out (subtract)');
  assert(at(24, 24) === 0, 'B-only blank');
});

const root = mkdtempSync(join(tmpdir(), 'compo-bool-'));
mkdirSync(join(root, 'images'), { recursive: true });
writeFileSync(join(root, 'images', 'a.png'), '');

test('loader: v10 validates subpaths + doc paths; bad ones rejected', () => {
  validateProject(root, {
    format: 'compo-project', version: 10,
    canvas: { width: 64, height: 64 },
    layers: [{
      id: 'l1', kind: 'image', imageFile: 'images/a.png',
      shape: {
        kind: 'path', x0: 0, y0: 0, x1: 32, y1: 32, color: [0, 0, 0],
        subpaths: [{ op: 'subtract', points: sq(0, 0, 8, 8) }],
      },
    }],
    paths: [{ id: 'p1', name: '轮廓 1', subpaths: [{ op: 'combine', points: sq(1, 1, 9, 9) }] }],
  });
  const bad = (doc: unknown): string => {
    try {
      validateProject(root, doc);
      return '';
    } catch (e) {
      assert(e instanceof CompoValidationError);
      return e.issues.join('\n');
    }
  };
  assert(bad({
    format: 'compo-project', version: 10, canvas: { width: 8, height: 8 }, layers: [{
      id: 'l', kind: 'image', imageFile: 'images/a.png',
      shape: { kind: 'path', x0: 0, y0: 0, x1: 8, y1: 8, color: [0, 0, 0], subpaths: [{ op: 'union', points: sq(0, 0, 4, 4) }] },
    }],
  }).includes('op must be'), 'unknown op rejected');
  // T16: doc paths carry STROKES now — 2 anchors are valid (a PowerStroke
  // ribbon / an erase split); a single anchor is still rejected
  assert(!bad({
    format: 'compo-project', version: 10, canvas: { width: 8, height: 8 }, layers: [],
    paths: [{ id: 'p', name: 'x', subpaths: [{ op: 'combine', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] }],
  }), 'two-anchor doc path accepted (T16 vector strokes)');
  assert(bad({
    format: 'compo-project', version: 10, canvas: { width: 8, height: 8 }, layers: [],
    paths: [{ id: 'p', name: 'x', subpaths: [{ op: 'combine', points: [{ x: 0, y: 0 }] }] }],
  }).includes('>= 2 anchors'), 'single-anchor subpath rejected');
  assert(bad({
    format: 'compo-project', version: 10, canvas: { width: 8, height: 8 }, layers: [],
    paths: [
      { id: 'p', name: 'x', subpaths: [{ op: 'combine', points: sq(0, 0, 4, 4) }] },
      { id: 'p', name: 'y', subpaths: [{ op: 'combine', points: sq(0, 0, 4, 4) }] },
    ],
  }).includes('duplicated'), 'duplicate path ids rejected');
});

test('ops: updateLayer with shape.subpaths bumps the file to v10', async () => {
  const proj = join(root, 'p.compo');
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'images', 'a.png'), '');
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: 64, height: 64 },
    layers: [{ id: 'l1', kind: 'image', imageFile: 'images/a.png' }],
  }));
  // a zero-byte png fails the image decode — swap in nothing; patch-only apply
  // is asset-free, but loadProject decodes images... use validate-only via ops
  // on a manifest whose layer has no imageFile dependency? ops require valid
  // images. Instead: a real 1x1 png.
  const { createCanvas } = await import('@napi-rs/canvas');
  const cv = createCanvas(1, 1);
  writeFileSync(join(proj, 'images', 'a.png'), cv.toBuffer('image/png'));
  await applyOps(proj, [{
    op: 'updateLayer', id: 'l1',
    patch: {
      shape: {
        kind: 'path', x0: 0, y0: 0, x1: 32, y1: 32, color: [0, 0, 0],
        subpaths: [{ op: 'combine', points: sq(0, 0, 8, 8) }],
      },
    },
  }]);
  const m = loadProject(proj).manifest;
  assert(m.version === 10, `version bumped to 10 (got ${String(m.version)})`);
});

test('ops: document paths — add/update/delete + pathToMask gates the layer', async () => {
  const proj = join(root, 'paths.compo');
  mkdirSync(join(proj, 'images'), { recursive: true });
  const { createCanvas } = await import('@napi-rs/canvas');
  // a solid red 64×48 photo layer
  const cv = createCanvas(64, 48);
  const c2 = cv.getContext('2d');
  c2.fillStyle = '#ff0000';
  c2.fillRect(0, 0, 64, 48);
  writeFileSync(join(proj, 'images', 'a.png'), cv.toBuffer('image/png'));
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: 64, height: 48 },
    layers: [{ id: 'l1', kind: 'image', imageFile: 'images/a.png', madeBy: 'agent' }],
  }));
  // addPath: doc-px geometry, version bumps to 10
  await applyOps(proj, [{ op: 'addPath', path: { id: 'ring', name: '圆环', subpaths: [
    { op: 'combine', points: sq(4, 4, 44, 44) },
    { op: 'subtract', points: sq(14, 14, 34, 34) },
  ] } }]);
  let m = loadProject(proj).manifest;
  assert(m.version === 10, `addPath bumps to v10 (got ${String(m.version)})`);
  assert(m.paths?.length === 1 && m.paths[0].name === '圆环', 'path stored');
  // duplicate id rejected, batch atomic
  let threw = false;
  try {
    await applyOps(proj, [{ op: 'addPath', path: { id: 'ring', name: 'dup', subpaths: [{ op: 'combine', points: sq(0, 0, 8, 8) }] } }]);
  } catch { threw = true; }
  assert(threw, 'duplicate path id rejected');
  // updatePath: rename + replace geometry (still a ring, tighter)
  await applyOps(proj, [
    { op: 'updatePath', id: 'ring', name: ' renamed ring ' },
    { op: 'updatePath', id: 'ring', subpaths: [
      { op: 'combine', points: sq(8, 8, 40, 40) },
      { op: 'subtract', points: sq(18, 18, 30, 30) },
    ] },
  ]);
  m = loadProject(proj).manifest;
  assert(m.paths?.[0].name === ' renamed ring ', 'rename stored verbatim');
  assert(m.paths?.[0].subpaths.length === 2, 'subpaths replaced');
  // pathToMask: ring mask — inside visible, hole hidden, outside hidden
  await applyOps(proj, [{ op: 'pathToMask', pathId: 'ring', layerId: 'l1' }]);
  const p = await probeProject(proj, { points: [{ x: 10, y: 10 }, { x: 24, y: 24 }, { x: 60, y: 40 }] });
  const [inA, hole, out] = p.points;
  assert(inA.r === 255 && inA.a === 255, `inside the ring visible (got ${inA.r},${inA.a})`);
  assert(hole.a === 0, `the subtract hole hides (got alpha ${hole.a})`);
  assert(out.a === 0, `outside the path hides (got alpha ${out.a})`);
  const layer = loadProject(proj).manifest.layers[0];
  assert(layer.mask?.file === 'images/l1.mask.png' && layer.mask.enabled, 'mask attached');
  // deletePath removes; deleting the last drops the array
  await applyOps(proj, [{ op: 'deletePath', id: 'ring' }]);
  m = loadProject(proj).manifest;
  assert(m.paths === undefined, 'paths array dropped when empty');
  void renderProjectPng;
});

test('shape stroke: align bands + dash gates (PS 图层 › 描边)', () => {
  const W = 40, H = 40;
  const draw = (stroke: Partial<import('../src/types.js').ShapeStrokeSpec>): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(W * H * 4);
    rasterizeShapePixels(d, W, H, {
      kind: 'path', x0: 0, y0: 0, x1: W, y1: H, color: [255, 255, 255],
      points: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }],
      stroke: { width: 6, color: [255, 0, 0], align: 'center', style: 'solid', ...stroke } as import('../src/types.js').ShapeStrokeSpec,
    });
    return d;
  };
  const at = (d: Uint8ClampedArray, x: number, y: number): number[] => [d[(y * W + x) * 4], d[(y * W + x) * 4 + 1], d[(y * W + x) * 4 + 2], d[(y * W + x) * 4 + 3]];
  // inside: the band recolours the fill's rim; nothing appears outside
  const inside = draw({ align: 'inside' });
  assert(JSON.stringify(at(inside, 20, 11)) === JSON.stringify([255, 0, 0, 255]), 'inside: rim is stroke colour');
  assert(JSON.stringify(at(inside, 20, 20)) === JSON.stringify([255, 255, 255, 255]), 'inside: interior stays fill');
  assert(JSON.stringify(at(inside, 20, 7)) === JSON.stringify([0, 0, 0, 0]), 'inside: nothing outside the shape');
  // outside: coverage grows past the boundary, all of it stroke colour
  const outside = draw({ align: 'outside' });
  assert(JSON.stringify(at(outside, 20, 8)) === JSON.stringify([255, 0, 0, 255]), 'outside: band outside the shape');
  assert(JSON.stringify(at(outside, 20, 20)) === JSON.stringify([255, 255, 255, 255]), 'outside: interior stays fill');
  assert(JSON.stringify(at(outside, 20, 5)) === JSON.stringify([0, 0, 0, 0]), 'outside: beyond the band blank');
  // center spans both sides
  const center = draw({ align: 'center' });
  assert(JSON.stringify(at(center, 20, 8)) === JSON.stringify([255, 0, 0, 255]), 'center: outer half');
  assert(JSON.stringify(at(center, 20, 11)) === JSON.stringify([255, 0, 0, 255]), 'center: inner half');
  // dashed: gaps along the edge (top edge y=10; probe two x positions — the
  // 3w/2w pattern guarantees an off-span within the first 30px)
  const dashed = draw({ style: 'dashed', width: 4 });
  const row: number[][] = [];
  for (let x = 10; x < 30; x++) row.push(at(dashed, x, 10));
  assert(row.some((c) => c[3] === 255 && c[1] === 0), 'dashed: some on-spans');
  assert(row.some((c) => c[3] === 255 && c[1] === 255), 'dashed: some off-spans (fill shows through)');
});

test('ops: a failed subpath batch changes nothing (atomicity holds)', async () => {
  const proj = join(root, 'q.compo');
  mkdirSync(join(proj, 'images'), { recursive: true });
  const { createCanvas } = await import('@napi-rs/canvas');
  writeFileSync(join(proj, 'images', 'a.png'), createCanvas(1, 1).toBuffer('image/png'));
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 2,
    canvas: { width: 64, height: 64 },
    layers: [{ id: 'l1', kind: 'image', imageFile: 'images/a.png' }],
  }));
  let threw = false;
  try {
    await applyOps(proj, [
      { op: 'updateLayer', id: 'l1', patch: { name: 'renamed' } },
      {
        op: 'updateLayer', id: 'l1',
        patch: { shape: { kind: 'path', x0: 0, y0: 0, x1: 8, y1: 8, color: [0, 0, 0], subpaths: [{ op: 'xor' as never, points: sq(0, 0, 4, 4) }] } },
      },
    ]);
  } catch {
    threw = true;
  }
  assert(threw, 'invalid op rejected');
  const raw = JSON.parse(await import('node:fs').then((f) => f.readFileSync(join(proj, 'manifest.json'), 'utf8')));
  assert(raw.layers[0].name === undefined, 'first op rolled back too');
  assert(raw.version === 2, 'version untouched');
});

process.on('exit', () => { rmSync(root, { recursive: true, force: true }); });
