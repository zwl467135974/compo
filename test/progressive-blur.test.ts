/**
 * Progressive Blur (live adjustment kind) — behavior ported from the
 * reference's ProgressiveBlurTests: sharp before the line's start, monotone
 * softening along it, blurred past its end; From/To swap == inverted; radial
 * ramps outwards; the 8-bit and deep pipelines run the same float core.
 * Run: npx tsx test/progressive-blur.test.ts
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { encodePng16 } from '../src/png16.js';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { validateProject, CompoValidationError } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { progressiveBlurPlane } from '../src/pblur.js';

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
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const TMP = join(tmpdir(), `compo-pb-test-${Date.now()}`);
mkdirSync(TMP, { recursive: true });

const W = 200, H = 100;

/** 2-px black/white vertical stripes, as an 8-bit and a 16-bit PNG. */
function stripes16(): Uint16Array {
  const u16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    const v = ((x >> 1) & 1) === 0 ? 65535 : 0;
    u16[p] = v; u16[p + 1] = v; u16[p + 2] = v; u16[p + 3] = 65535;
  }
  return u16;
}
async function stripes8(): Promise<Buffer> {
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  for (let x = 0; x < W; x += 2) {
    ctx.fillStyle = (x >> 1 & 1) === 0 ? '#fff' : '#000';
    ctx.fillRect(x, 0, 2, H);
  }
  return cv.encode('png');
}

async function pixels(png: Buffer): Promise<Uint8ClampedArray> {
  const cv = createCanvas(W, H);
  cv.getContext('2d').drawImage(await loadImage(png), 0, 0);
  return cv.getContext('2d').getImageData(0, 0, W, H).data;
}

/** Mean |neighbor diff| of a row — the stripes' local contrast. */
function rowContrast(d: Uint8ClampedArray, y: number): number {
  let sum = 0;
  for (let x = 1; x < W; x++) sum += Math.abs(d[(y * W + x) * 4] - d[(y * W + x - 1) * 4]);
  return sum / (W - 1);
}

async function buildDoc(name: string, deep: boolean, extra: object = {}): Promise<string> {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3, canvas: { width: W, height: H }, layers: [],
  }, null, 2) + '\n');
  const src = join(TMP, deep ? 'stripes16.png' : 'stripes8.png');
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'stripes', kind: 'image' }, imageSource: src },
    { op: 'addLayer', layer: { id: 'pb', kind: 'adjustment', adjustment: { type: 'progressive-blur', from: 0, to: 30, ...extra } } },
  ]);
  return dir;
}

writeFileSync(join(TMP, 'stripes16.png'), await encodePng16(stripes16(), W, H));
writeFileSync(join(TMP, 'stripes8.png'), await stripes8());

await test('linear ramp: sharp before start, monotone softening, blurred past end', async () => {
  const dir = await buildDoc('linear', false);
  const d = await pixels(await renderProjectPng(loadProject(dir)));
  const top = rowContrast(d, 5);
  assert(top > 100, `sharp before start: contrast ${top}`);
  let ok = true;
  for (let y = 40; y < 96; y += 5) {
    if (rowContrast(d, y) > rowContrast(d, y - 5) + 3) ok = false;
  }
  assert(ok, 'contrast must soften (monotone within tolerance) along the line');
  assert(rowContrast(d, 95) < 40, `past the end blurred: contrast ${rowContrast(d, 95)}`);
});

await test('inverted swaps From/To exactly (byte-identical render)', async () => {
  const plain = await buildDoc('plain', false);
  const inv = await buildDoc('inv', false, { inverted: true, from: 30, to: 0 });
  const a = await pixels(await renderProjectPng(loadProject(plain)));
  const b = await pixels(await renderProjectPng(loadProject(inv)));
  for (let i = 0; i < a.length; i++) {
    assert(a[i] === b[i], `inverted mismatch @${i}: ${a[i]} vs ${b[i]}`);
  }
});

await test('radial: sharp at the start, blurred past the circle through the end', async () => {
  const dir = await buildDoc('radial', false, { startX: 100, startY: 50, endX: 100, endY: 150, radial: true });
  const d = await pixels(await renderProjectPng(loadProject(dir)));
  const localContrast = (x: number, y: number): number => {
    let sum = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x2 = x + dx * 2, y2 = y + dy;
      if (x2 < 1 || x2 >= W || y2 < 0 || y2 >= H) continue;
      sum += Math.abs(d[(y2 * W + x2) * 4] - d[(y2 * W + x2 - 1) * 4]);
      n++;
    }
    return sum / Math.max(1, n);
  };
  assert(localContrast(100, 50) > 100, `center sharp: ${localContrast(100, 50)}`);
  assert(localContrast(2, 2) < 40, `corner (outside r=100) blurred: ${localContrast(2, 2)}`);
});

await test('deep pipeline runs the same float core (≤2/255 apart on screen)', async () => {
  const dir8 = await buildDoc('same8', false);
  const dirDeep = await buildDoc('same16', true);
  const a = await pixels(await renderProjectPng(loadProject(dir8)));
  const b = await pixels(await renderProjectPng(loadProject(dirDeep)));
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  assert(worst <= 2, `8-bit vs deep screen view differ by ${worst}`);
});

await test('coverage spreads through the blur (alpha redistributed, edges extended)', () => {
  // core-level: a premultiplied plane, one opaque square region
  const P = 64;
  const plane = new Float32Array(P * P * 4);
  for (let y = 24; y < 40; y++) for (let x = 24; x < 40; x++) {
    const p = (y * P + x) * 4;
    plane[p] = plane[p + 1] = plane[p + 2] = plane[p + 3] = 1; // opaque white
  }
  progressiveBlurPlane(plane, P, P, { from: 8, to: 8, startX: 32, startY: 32, endX: 32, endY: 33 });
  // just outside the square the coverage has spread but stays ≤ 1
  const a = plane[(24 * P + 22) * 4 + 3];
  assert(a > 0 && a <= 1, `coverage spread past the edge: ${a}`);
  // premultiplied: color ≤ alpha everywhere
  for (let p = 0; p < plane.length; p += 4) {
    for (let c = 0; c < 3; c++) assert(plane[p + c] <= plane[p + 3] + 1e-6, `premultiplied bound @${p}`);
  }
});

await test('validation rejects out-of-range values', () => {
  const base = { format: 'compo-project', version: 5, canvas: { width: 8, height: 8 } };
  const cases: Array<[object, string]> = [
    [{ layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'progressive-blur', from: 0, to: 300 } }] }, 'to out of range'],
    [{ layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'progressive-blur', from: -1, to: 20 } }] }, 'from negative'],
    [{ layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'progressive-blur', from: 0, to: 20, radial: 1 } }] }, 'radial not boolean'],
    [{ layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'progressive-blur', from: 0, to: 20, startX: 'x' } }] }, 'startX not a number'],
  ];
  for (const [m, why] of cases) {
    let threw = false;
    try { validateProject(TMP, m); } catch (e) {
      threw = e instanceof CompoValidationError;
    }
    assert(threw, `must reject: ${why}`);
  }
  validateProject(TMP, { ...base, layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'progressive-blur', from: 0, to: 20 } }] });
});

await test('probe: opacity 0.5 mixes blurred and original', async () => {
  const dir = await buildDoc('half', false);
  await applyOps(dir, [{ op: 'updateLayer', id: 'pb', patch: { opacity: 0.5 } }]);
  const full = await pixels(await renderProjectPng(loadProject(join(TMP, 'linear'))));
  const half = await pixels(await renderProjectPng(loadProject(dir)));
  const cHalf = rowContrast(half, 95);
  const cFull = rowContrast(full, 95);
  assert(cHalf > cFull && cHalf < 127, `half-strength contrast between sharp stripes (≈127) and full blur: ${cHalf} vs ${cFull}`);
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
