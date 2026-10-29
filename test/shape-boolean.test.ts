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
import { validateProject, CompoValidationError } from '../src/loader.js';
import { applyOps } from '../src/ops.js';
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
const planned = 6;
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
  assert(bad({
    format: 'compo-project', version: 10, canvas: { width: 8, height: 8 }, layers: [],
    paths: [{ id: 'p', name: 'x', subpaths: [{ op: 'combine', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] }],
  }).includes('>= 3 anchors'), 'short subpath rejected');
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
  const { loadProject } = await import('../src/loader.js');
  const m = loadProject(proj).manifest;
  assert(m.version === 10, `version bumped to 10 (got ${String(m.version)})`);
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
