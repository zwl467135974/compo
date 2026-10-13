/**
 * Radiance HDR (.hdr) — the RGBE codec, its wiring into ops/render, and the
 * dither quantizer's skip-lattice rule (8-bit tones in a deep document stay
 * byte-exact on screen). Run: npx tsx test/hdr.test.ts
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readHdr, writeHdr } from '../src/hdr.js';
import { ditherQuantize, srgbEncoded } from '../src/deepcore.js';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';
import { renderProjectHdr, renderProjectPng } from '../src/render.js';
import { createCanvas } from '@napi-rs/canvas';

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

const TMP = join(tmpdir(), `compo-hdr-test-${Date.now()}`);
mkdirSync(TMP, { recursive: true });

await test('rgbe round-trip: HDR peaks, flat runs, black — within RGBE precision', () => {
  const W = 37, H = 19;
  const lin = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    lin[p] = (x / (W - 1)) * 9;        // ramp past white
    lin[p + 1] = Math.floor(x / 12) * 0.3; // plateaus — exercises the RLE runs
    lin[p + 2] = y === 3 ? 0 : 0.002;  // near-black and true black rows
    lin[p + 3] = 1;
  }
  const bytes = writeHdr(lin, W, H);
  assert(String.fromCharCode(...bytes.subarray(0, 10)) === '#?RADIANCE', 'magic');
  const back = readHdr(bytes);
  assert(back.width === W && back.height === H, `size ${back.width}x${back.height}`);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    const max = Math.max(lin[p], lin[p + 1], lin[p + 2], 1e-8);
    for (let c = 0; c < 3; c++) {
      // shared-exponent precision: every channel within ~0.5% of the pixel's max
      const err = Math.abs(back.rgba[p + c] - lin[p + c]);
      assert(err <= max * 0.005 + 1e-9, `pixel ${i} ch ${c}: ${back.rgba[p + c]} vs ${lin[p + c]}`);
    }
    assert(back.rgba[p + 3] === 1, 'alpha filled to 1');
  }
  // the written file really used RLE: a run-heavy plane compresses below flat
  assert(bytes.length < W * H * 4, `rle size ${bytes.length} vs flat ${W * H * 4}`);
});

await test('legacy flat scanlines decode (no RLE marker)', () => {
  // 1x2 image, hand-built flat: [(128,0,0,128), (0,255,255,129)]
  const head = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 1\n';
  const bytes = new Uint8Array(head.length + 8);
  for (let i = 0; i < head.length; i++) bytes[i] = head.charCodeAt(i);
  bytes.set([128, 0, 0, 128, 0, 255, 255, 129], head.length);
  const { rgba, width, height } = readHdr(bytes);
  assert(width === 1 && height === 2, `size ${width}x${height}`);
  const r0 = (128 + 0.5) / 256, g1 = (255 + 0.5) / 256 * 2;
  assert(Math.abs(rgba[0] - r0) < 1e-6, `p0 r ${rgba[0]} vs ${r0}`);
  assert(Math.abs(rgba[5] - g1) < 1e-5, `p1 g ${rgba[5]} vs ${g1}`);
  assert(Math.abs(rgba[6] - g1) < 1e-5, 'p1 b mirrors g');
});

await test('+Y stores bottom-to-top (vertical flip on read)', () => {
  const mk = (res: string, top: number, bottom: number): Uint8Array => {
    const head = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n${res}\n`;
    const b = new Uint8Array(head.length + 8);
    for (let i = 0; i < head.length; i++) b[i] = head.charCodeAt(i);
    b.set([top, 0, 0, 128, bottom, 0, 0, 128], head.length);
    return b;
  };
  const normal = readHdr(mk('-Y 2 +X 1', 10, 20));
  const flipped = readHdr(mk('+Y 2 +X 1', 10, 20));
  assert(Math.abs(normal.rgba[0] - 10.5 / 256) < 1e-9, 'normal keeps file order');
  assert(Math.abs(flipped.rgba[0] - 20.5 / 256) < 1e-9, 'flipped reads first stored row last');
});

await test('corrupt files rejected loudly', () => {
  let threw = false;
  try { readHdr(new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])); } catch { threw = true; }
  assert(threw, 'bad magic');
  const lin = new Float32Array(16 * 8 * 4).fill(0.5);
  for (let i = 3; i < lin.length; i += 4) lin[i] = 1;
  const good = writeHdr(lin, 16, 8);
  threw = false;
  try { readHdr(good.subarray(0, good.length - 10)); } catch { threw = true; }
  assert(threw, 'truncated pixel data');
});

await test('e2e: .hdr layer via ops bumps v5, probes HDR, exports .hdr and 8-bit', async () => {
  const proj = join(TMP, 'proj');
  {
    const manifest = { format: 'compo-project' as const, version: 3 as const, canvas: { width: 64, height: 16 }, layers: [] };
    mkdirSync(join(proj, 'images'), { recursive: true });
    writeFileSync(join(proj, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  const W = 64, H = 16;
  const lin = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    lin[p] = (x / (W - 1)) * 4; lin[p + 1] = 0.1; lin[p + 2] = 0.05; lin[p + 3] = 1;
  }
  const src = join(TMP, 'sky.hdr');
  writeFileSync(src, writeHdr(lin, W, H));
  await applyOps(proj, [{ op: 'addLayer', layer: { id: 'sky', kind: 'image' }, imageSource: src }]);
  const p = loadProject(proj);
  assert(p.manifest.version === 5, `version ${p.manifest.version}`);
  assert(p.manifest.layers[0].imageFile === 'images/sky.hdr', `staged ${p.manifest.layers[0].imageFile}`);
  const probe = await probeProject(proj, { points: [{ x: 48, y: 8 }], deep: true });
  const want = srgbEncoded(48 / 63 * 4);
  assert(probe.points[0].r > 1, `hdr probe r ${probe.points[0].r}`);
  assert(Math.abs(probe.points[0].r - want) < 0.006, `hdr probe r ${probe.points[0].r} vs ${want}`);
  // .hdr export round-trips the linear value through our own codec
  const exported = readHdr(new Uint8Array(await renderProjectHdr(p)));
  assert(Math.abs(exported.rgba[(8 * 64 + 48) * 4] - 48 / 63 * 4) < 0.02, `hdr export ${exported.rgba[(8 * 64 + 48) * 4]}`);
  // 8-bit view clips past-white to white
  const png8 = await renderProjectPng(p, 8);
  const cv = createCanvas(64, 16);
  const img = await (await import('@napi-rs/canvas')).loadImage(png8);
  cv.getContext('2d').drawImage(img, 0, 0);
  assert(cv.getContext('2d').getImageData(48, 8, 1, 1).data[0] === 255, 'hdr clipped to white in 8-bit');
});

await test('dither skip-lattice: exact 8-bit tones stay exact; between tones still dithers', () => {
  const W = 64, H = 8;
  const plane = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const k = 17 + (x % 7) * 31; // assorted exact tones (premultiplied, opaque)
    plane[i * 4] = plane[i * 4 + 1] = plane[i * 4 + 2] = k / 255;
    plane[i * 4 + 3] = 1;
  }
  const out = ditherQuantize(plane, W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const k = 17 + (x % 7) * 31;
    for (let c = 0; c < 3; c++) {
      assert(out[i * 4 + c] === k, `tone ${k} moved to ${out[i * 4 + c]} @${x},${y}`);
    }
  }
  // control: 100.5 — halfway between levels — splits across both neighbours
  const half = new Float32Array(256 * 2 * 4);
  for (let i = 0; i < 256 * 2; i++) {
    half[i * 4] = half[i * 4 + 1] = half[i * 4 + 2] = 100.5 / 255;
    half[i * 4 + 3] = 1;
  }
  const d = ditherQuantize(half, 256, 2);
  const seen = new Set<number>();
  let sum = 0;
  for (let i = 0; i < 256 * 2; i++) {
    seen.add(d[i * 4]);
    sum += d[i * 4];
  }
  assert(seen.has(100) && seen.has(101), `halfway split ${[...seen]}`);
  assert(Math.abs(sum / (256 * 2) - 100.5) < 0.15, `halfway mean ${sum / (256 * 2)}`);
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
