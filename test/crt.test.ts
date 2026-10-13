/**
 * Camera Raw measured tables — reconstruction, stage composition, the
 * camera-raw adjustment kind end-to-end (8-bit + deep), and validation.
 * Ground truth: the tables themselves (exposure +1 on 128 = 182 at the
 * source cell) plus monotonic/structural expectations from Photoshop's
 * behavior. Run: npx tsx test/crt.test.ts
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { ensureCrtTables } from '../src/crt-node.js';
import { getCrtTables, crtStages, composeCrtLut, crtLookup, crtStatistics, CRT_SIZE } from '../src/crt.js';
import { encodePng16 } from '../src/png16.js';
import { applyOps } from '../src/ops.js';
import { loadProject, validateProject, CompoValidationError } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';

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
const near = (a: number, b: number, tol: number, msg: string): void => {
  if (Math.abs(a - b) > tol) throw new Error(`${msg}: ${a} vs ${b} (±${tol})`);
};

ensureCrtTables();
const TABLES = getCrtTables()!;

await test('reconstruction: exposure-0 table ≈ identity within the tables\' step', () => {
  const ENTRIES = CRT_SIZE ** 3 * 3;
  const at = (table: number, r: number, g: number, b: number): number[] => {
    const i = table * ENTRIES + ((r * CRT_SIZE + g) * CRT_SIZE + b) * 3;
    return [TABLES[i], TABLES[i + 1], TABLES[i + 2]];
  };
  const level = (i: number): number => Math.round((i * 255) / (CRT_SIZE - 1));
  for (const i of [0, 4, 8, 12, 16]) {
    const v = at(91, i, 4, 9); // exposure 0 table
    near(v[0], level(i), 3, `identity r@${i}`);
    near(v[1], level(4), 3, `identity g@${i}`);
    near(v[2], level(9), 3, `identity b@${i}`);
  }
  // +1 stop brightens, −1 darkens, monotonically across the run
  assert(at(93, 8, 8, 8)[0] > at(91, 8, 8, 8)[0], '+1 brighter');
  assert(at(89, 8, 8, 8)[0] < at(91, 8, 8, 8)[0], '-1 darker');
});

await test('compose: exposure +1 on 128 lands on the measured 182', () => {
  const stats = crtStatistics(new Uint8ClampedArray([128, 128, 128, 255]));
  const lut = composeCrtLut(TABLES, crtStages({ exposure: 1 }, stats));
  const [r, g, b] = crtLookup(lut, 128, 128, 128);
  near(r, 182, 2.5, 'exposure+1 r');
  near(g, 182, 2.5, 'exposure+1 g');
  near(b, 182, 2.5, 'exposure+1 b');
});

await test('temperature −100 cools (blue rises over red)', () => {
  const stats = crtStatistics(new Uint8ClampedArray([128, 128, 128, 255]));
  const lut = composeCrtLut(TABLES, crtStages({ temperature: -100 }, stats));
  const [r, , b] = crtLookup(lut, 200, 150, 100);
  assert(b > r + 20, `expected blue-dominant cooling, got r=${r} b=${b}`);
});

await test('mixer: orange hue +100 moves orange, leaves blue alone', () => {
  const stats = crtStatistics(new Uint8ClampedArray([128, 128, 128, 255]));
  const lut = composeCrtLut(TABLES, crtStages({ mixer: { hue: [0, 100, 0, 0, 0, 0, 0, 0] } }, stats));
  const orange = crtLookup(lut, 230, 140, 40);
  const blue = crtLookup(lut, 40, 80, 220);
  const dOrange = Math.abs(orange[0] - 230) + Math.abs(orange[1] - 140);
  const dBlue = Math.abs(blue[0] - 40) + Math.abs(blue[1] - 80) + Math.abs(blue[2] - 220);
  assert(dOrange > 30, `orange should shift (Δ=${dOrange.toFixed(1)})`);
  assert(dBlue < 6, `blue should barely move (Δ=${dBlue.toFixed(1)})`);
});

await test('adaptive: contrast +50 differs on dark vs bright images', () => {
  const dark = crtStatistics(new Uint8ClampedArray([40, 40, 40, 255]));
  const bright = crtStatistics(new Uint8ClampedArray([220, 220, 220, 255]));
  const lutDark = composeCrtLut(TABLES, crtStages({ contrast: 50 }, dark));
  const lutBright = composeCrtLut(TABLES, crtStages({ contrast: 50 }, bright));
  const onMid = (lut: Uint8Array): number => crtLookup(lut, 128, 128, 128)[0];
  assert(Math.abs(onMid(lutDark) - onMid(lutBright)) > 1, `adaptive contrast must depend on brightness (${onMid(lutDark)} vs ${onMid(lutBright)})`);
});

const TMP = join(tmpdir(), `compo-crt-test-${Date.now()}`);
mkdirSync(TMP, { recursive: true });
const W = 64, H = 32;

async function buildDoc(name: string, deep: boolean, extra: object): Promise<string> {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3, canvas: { width: W, height: H }, layers: [],
  }, null, 2) + '\n');
  // both docs carry the SAME quantized ramp (the 16-bit one at ×257), so the
  // comparison measures the pipeline, not canvas-gradient quantization noise
  const v8 = new Uint8Array(W);
  for (let x = 0; x < W; x++) v8[x] = Math.round((x / (W - 1)) * 255);
  if (deep) {
    const u16 = new Uint16Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      const v = v8[x] * 257;
      u16[p] = v; u16[p + 1] = v; u16[p + 2] = v; u16[p + 3] = 65535;
    }
    const src = join(TMP, 'ramp16.png');
    writeFileSync(src, await encodePng16(u16, W, H));
    await applyOps(dir, [
      { op: 'addLayer', layer: { id: 'ramp', kind: 'image' }, imageSource: src },
      { op: 'addLayer', layer: { id: 'cr', kind: 'adjustment', adjustment: { type: 'camera-raw', ...extra } } },
    ]);
    return dir;
  }
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  for (let x = 0; x < W; x++) {
    ctx.fillStyle = `rgb(${v8[x]},${v8[x]},${v8[x]})`;
    ctx.fillRect(x, 0, 1, H);
  }
  const src = join(TMP, 'ramp8.png');
  writeFileSync(src, await cv.encode('png'));
  await applyOps(dir, [
    { op: 'addLayer', layer: { id: 'ramp', kind: 'image' }, imageSource: src },
    { op: 'addLayer', layer: { id: 'cr', kind: 'adjustment', adjustment: { type: 'camera-raw', ...extra } } },
  ]);
  return dir;
}

await test('e2e 8-bit: exposure +1 through ops, render and probe', async () => {
  const dir = await buildDoc('e2e8', false, { exposure: 1 });
  const probe = await probeProject(dir, { points: [{ x: 32, y: 16 }] });
  // input 128.5 → measured ≈ 182 (allow the 8-bit pipeline's rounding)
  near(probe.points[0].r, 182, 4, 'probe r after exposure +1');
  near(probe.points[0].g, 182, 4, 'probe g');
});

await test('e2e deep: same LUT at float coords; 8-bit and deep views agree ≤2', async () => {
  const dir8 = await buildDoc('deep8', false, { exposure: 1, temperature: -40, saturation: 30 });
  const dirDeep = await buildDoc('deep16', true, { exposure: 1, temperature: -40, saturation: 30 });
  const a = await (async () => {
    const img = await loadImage(await renderProjectPng(loadProject(dir8)));
    const cv = createCanvas(W, H);
    cv.getContext('2d').drawImage(img, 0, 0);
    return cv.getContext('2d').getImageData(0, 0, W, H).data;
  })();
  const b = await (async () => {
    const img = await loadImage(await renderProjectPng(loadProject(dirDeep)));
    const cv = createCanvas(W, H);
    cv.getContext('2d').drawImage(img, 0, 0);
    return cv.getContext('2d').getImageData(0, 0, W, H).data;
  })();
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  assert(worst <= 2, `8-bit vs deep differ by ${worst}`);
});

await test('e2e: grading global red wheel tints neutrals redward', async () => {
  const dir = await buildDoc('grade', false, { grading: { global: { hue: 0, saturation: 60 } } });
  const probe = await probeProject(dir, { points: [{ x: 32, y: 16 }] });
  assert(probe.points[0].r > probe.points[0].b + 2, `global red wheel should push r>b (${JSON.stringify(probe.points[0])}`);
});

await test('validation: ranges and array shapes enforced', () => {
  const mk = (adj: object): object => ({
    format: 'compo-project', version: 5, canvas: { width: 8, height: 8 },
    layers: [{ id: 'a', kind: 'adjustment', adjustment: { type: 'camera-raw', ...adj } }],
  });
  const bad: Array<[object, string]> = [
    [{ exposure: 6 }, 'exposure out of range'],
    [{ contrast: 101 }, 'contrast out of range'],
    [{ mixer: { hue: [0, 0, 0, 0, 0, 0, 0] } }, 'mixer array of 7'],
    [{ grading: { global: { hue: 400 } } }, 'wheel hue out of range'],
    [{ grading: { blending: 101 } }, 'blending out of range'],
  ];
  for (const [adj, why] of bad) {
    let threw = false;
    try { validateProject(TMP, mk(adj)); } catch (e) { threw = e instanceof CompoValidationError; }
    assert(threw, `must reject: ${why}`);
  }
  validateProject(TMP, mk({ exposure: 1, mixer: { hue: [0, 0, 0, 0, 0, 0, 0, 0] }, grading: { blending: 50 } }));
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
