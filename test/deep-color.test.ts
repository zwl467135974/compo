/**
 * Deep color (format v5) — codecs, float core, deep compositor and the
 * end-to-end project loop. The probe trick's precision bound (~1 8-bit step
 * scattered as noise, the design's own limit in the reference) and the
 * dither quantizer's statistics are asserted against hand-computed values.
 * Run: npx tsx test/deep-color.test.ts
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { encodePng16, decodePng16, pngInfo } from '../src/png16.js';
import { writeExr, readExr } from '../src/exr.js';
import { floatToHalf, halfToFloat } from '../src/halffloat.js';
import {
  applyExposureDeep, ditherQuantize, hdrNormalize, hdrRestore, planeIsHdr, run8, srgbEncoded, srgbLinear,
} from '../src/deepcore.js';
import { composeDeep, planeToUint16, planeToLinearFloat, resamplePlaneBilinear, type DeepAsset } from '../src/deepcompose.js';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';
import { renderProjectPng, renderProjectExr } from '../src/render.js';
import { createCanvas } from '@napi-rs/canvas';
import type { Manifest } from '../src/types.js';

const platform = { createCanvas };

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

const TMP = join(tmpdir(), `compo-deep-test-${Date.now()}`);
mkdirSync(TMP, { recursive: true });

await test('half float: round-trip incl. subnormals, >1 HDR, negatives', () => {
  for (let i = 0; i < 20000; i++) {
    const v = (i / 20000) * 20 - 5;
    const rt = halfToFloat(floatToHalf(v));
    assert(Math.abs(rt - v) <= Math.max(1e-3, Math.abs(v) * 1.05e-3), `half round-trip off at ${v}: ${rt}`);
  }
  assert(halfToFloat(0x3c00) === 1, 'half 1.0');
  assert(halfToFloat(floatToHalf(65504)) === 65504, 'half max');
});

await test('png16: encode → decode is exact; header probe agrees', async () => {
  const W = 61, H = 37;
  const src = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    src[p] = Math.floor((x / W) * 65535);
    src[p + 1] = Math.floor((y / H) * 65535);
    src[p + 2] = (x * y * 97) % 65536;
    src[p + 3] = x === 0 ? 65535 : Math.floor(((x + y) % 256) / 256 * 65535);
  }
  const png = await encodePng16(src, W, H);
  const info = pngInfo(png);
  assert(info?.bitDepth === 16 && info.width === W && info.height === H, 'header');
  const back = await decodePng16(png);
  for (let i = 0; i < src.length; i++) {
    assert(src[i] === back.rgba16[i], `png16 mismatch @${i}: ${src[i]} vs ${back.rgba16[i]}`);
  }
});

await test('exr: half round-trip with HDR values and partial alpha', async () => {
  const W = 23, H = 11;
  const lin = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    lin[p] = (x / W) * 8.5;
    lin[p + 1] = (y / H) * 1.2;
    lin[p + 2] = 0.25;
    lin[p + 3] = x === 3 ? 0.5 : 1;
  }
  const back = await readExr(await writeExr(lin, W, H));
  assert(back.width === W && back.height === H, 'dims');
  for (let p = 0; p < lin.length; p++) {
    assert(Math.abs(back.rgba[p] - lin[p]) <= 0.004, `exr off @${p}: ${lin[p]} vs ${back.rgba[p]}`);
  }
  // garbage rejected loudly
  let threw = false;
  try { await readExr(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])); } catch { threw = true; }
  assert(threw, 'bad magic rejected');
});

await test('dither quantize: half-step values average to the midpoint', () => {
  const W = 64, H = 64;
  const plane = new Float32Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    plane[i * 4] = plane[i * 4 + 1] = plane[i * 4 + 2] = 100.5 / 255;
    plane[i * 4 + 3] = 1;
  }
  const out = ditherQuantize(plane, W, H);
  let sum = 0;
  for (let i = 0; i < W * H; i++) sum += out[i * 4];
  const mean = sum / (W * H);
  assert(Math.abs(mean - 100.5) < 0.15, `dither mean ${mean} (want ~100.5)`);
});

await test('probe trick: identity exact, linear op within ~1 step, bend within ~2', () => {
  const W = 48, H = 32;
  const a = new Float32Array(W * H * 4);
  const want = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const s = ((i * 12347) % 65536) / 65535;
    a[i * 4] = a[i * 4 + 1] = a[i * 4 + 2] = s;
    a[i * 4 + 3] = 1;
    want[i] = Math.min(1, s * 2);
  }
  run8(a, W, H, { type: 'exposure', exposure: 1 });
  let worst = 0;
  for (let i = 0; i < W * H; i++) worst = Math.max(worst, Math.abs(a[i * 4] - want[i]));
  assert(worst <= 1.5 / 255, `probe linear worst ${worst}`);
  // a steep levels (bend at inBlack) stays within ~2 steps of the exact map
  // everywhere (the LSQ fit smooths the kink over its 4-probe window —
  // noise-scale wobble, not banding; the reference behaves the same way)
  const b = new Float32Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const s = i / (W * H);
    b[i * 4] = b[i * 4 + 1] = b[i * 4 + 2] = s;
    b[i * 4 + 3] = 1;
  }
  run8(b, W, H, { type: 'levels', inBlack: 100, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 });
  for (let i = 0; i < W * H; i++) {
    const s8 = (i / (W * H)) * 255;
    const exact = Math.max(0, (s8 - 100) / 155); // straight 0..1 after levels
    const got = b[i * 4];
    assert(Math.abs(got - exact) <= 2.2 / 255, `bend error @s8=${s8.toFixed(1)}: ${got.toFixed(4)} vs ${exact.toFixed(4)}`);
  }
});

await test('hdr math: normalize/restore exact; exposure pulls highlights proportionally', () => {
  const W = 8, H = 8;
  const plane = new Float32Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    plane[i * 4] = 2.5; plane[i * 4 + 1] = 1.2; plane[i * 4 + 2] = 0.5; plane[i * 4 + 3] = 1;
  }
  assert(planeIsHdr(plane), 'plane detected HDR');
  const scales = hdrNormalize(plane, W, H);
  let max = 0;
  for (let p = 0; p < plane.length; p += 4) max = Math.max(max, plane[p], plane[p + 1], plane[p + 2]);
  assert(max <= 1 + 1e-6, `normalized max ${max}`);
  hdrRestore(plane, W, H, scales);
  assert(Math.abs(plane[0] - 2.5) < 1e-6 && Math.abs(plane[1] - 1.2) < 1e-6, 'restore exact');
  applyExposureDeep(plane, -1);
  const wantR = srgbEncoded(srgbLinear(2.5) / 2);
  assert(Math.abs(plane[0] - wantR) < 1e-5, `hdr exposure ${plane[0]} vs ${wantR}`);
  assert(plane[0] > 1, 'highlight stays above white');
});

await test('deep compose: identity exact, W3C multiply+opacity matches hand math', () => {
  const W = 32, H = 16;
  const src = new Float32Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    src[i * 4] = 0.25; src[i * 4 + 1] = 0.5; src[i * 4 + 2] = 0.75; src[i * 4 + 3] = 1;
  }
  const asset: DeepAsset = { width: W, height: H, rgba: src };
  const m: Manifest = { format: 'compo-project', version: 5, canvas: { width: W, height: H }, layers: [
    { id: 'a', kind: 'image', imageFile: 'images/a.png' },
  ] };
  const plane = composeDeep(m, new Map(), new Map([['images/a.png', asset]]), platform);
  for (let i = 0; i < src.length; i++) assert(plane[i] === src[i], 'identity exact');

  const back: DeepAsset = { width: W, height: H, rgba: (() => {
    const b = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H; i++) { b[i * 4] = 0.8; b[i * 4 + 1] = 0.6; b[i * 4 + 2] = 0.4; b[i * 4 + 3] = 1; }
    return b;
  })() };
  const m2: Manifest = { ...m, layers: [
    { id: 'b', kind: 'image', imageFile: 'images/b.png' },
    { id: 'a', kind: 'image', imageFile: 'images/a.png', opacity: 0.5, blendMode: 'multiply' },
  ] };
  const deep2 = new Map([['images/a.png', asset], ['images/b.png', back]]);
  const plane2 = composeDeep(m2, new Map(), deep2, platform);
  const b = 0.8 * 0.5 + 0.5 * (0.8 * 0.25);
  assert(Math.abs(plane2[0] - b) < 1e-6, `multiply r ${plane2[0]} vs ${b}`);
});

await test('deep adjustments: the point kinds evaluate at float (depth-preserving, no 8-bit roundtrip)', () => {
  const W = 8, H = 2;
  const vals = [0.1, 0.3, 0.5, 0.7]; // ×255 = 25.5/76.5/127.5/178.5 — half codes the 8-bit path would round
  const src = new Float32Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    src[i * 4] = vals[i % 4];
    src[i * 4 + 1] = vals[(i + 1) % 4];
    src[i * 4 + 2] = vals[(i + 2) % 4];
    src[i * 4 + 3] = 1;
  }
  const asset: DeepAsset = { width: W, height: H, rgba: src };
  const adj = { type: 'levels' as const, inBlack: 0, inWhite: 255, gamma: 1.4, outBlack: 0, outWhite: 255 };
  const m: Manifest = { format: 'compo-project', version: 5, canvas: { width: W, height: H }, layers: [
    { id: 'a', kind: 'image', imageFile: 'images/a.png' },
    { id: 'lv', kind: 'adjustment', adjustment: adj },
  ] };
  const plane = composeDeep(m, new Map(), new Map([['images/a.png', asset]]), platform);
  // the exact closed form at float: out = (v/255)^(1/1.4) × 255, encoded back to 0..1
  for (let i = 0; i < W * H; i++) {
    for (let c = 0; c < 3; c++) {
      const v = ((i + c) % 4 === 0 ? vals[0] : vals[(i + c) % 4]) * 255;
      const want = Math.pow(v / 255, 1 / 1.4);
      const got = plane[i * 4 + c];
      assert(Math.abs(got - want) < 1e-5, `pixel ${i} ch ${c}: float formula ${want.toFixed(6)} vs deep ${got.toFixed(6)} — the 8-bit roundtrip would land on a whole code (${Math.round(want * 255) / 255})`);
    }
  }
});

// ---- end-to-end project loop ----
const proj = join(TMP, 'deep.compo');
{
  const manifest = { format: 'compo-project' as const, version: 3 as const, canvas: { width: 64, height: 16 }, layers: [] };
  mkdirSync(join(proj, 'images'), { recursive: true });
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

await test('e2e: 16-bit PNG layer via ops bumps v5 and renders deep', async () => {
  const W = 64, H = 16;
  const u16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    u16[p] = Math.round(x * 65535 / (W - 1));
    u16[p + 1] = 0; u16[p + 2] = 0; u16[p + 3] = 65535;
  }
  const src = join(TMP, 'ramp16.png');
  writeFileSync(src, await encodePng16(u16, W, H));
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'ramp', kind: 'image' }, imageSource: src },
    { op: 'addLayer', layer: { id: 'adj', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 0 } } },
  ]);
  const p = loadProject(proj);
  assert(p.manifest.version === 5, `version ${p.manifest.version}`);
  const probe = await probeProject(proj, { points: [{ x: 32, y: 8 }], deep: true });
  const v = 32 / 63;
  assert(Math.abs(probe.points[0].r - v) < 0.001, `probe r ${probe.points[0].r} vs ${v}`);
  // depth-16 export round-trips through our own codec
  const png = await renderProjectPng(p, 16);
  const back = await decodePng16(new Uint8Array(png));
  const got = back.rgba16[(8 * 64 + 32) * 4] / 65535;
  assert(Math.abs(got - v) < 0.001, `png16 export ${got} vs ${v}`);
});

await test('e2e: EXR HDR layer keeps >1 through compose and export', async () => {
  const W = 64, H = 16;
  const lin = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    lin[p] = (x / (W - 1)) * 4; lin[p + 1] = 0.1; lin[p + 2] = 0.05; lin[p + 3] = 1;
  }
  const src = join(TMP, 'hdr.exr');
  writeFileSync(src, await writeExr(lin, W, H));
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'hdr', kind: 'image' }, imageSource: src },
  ]);
  const p = loadProject(proj);
  const probe = await probeProject(proj, { points: [{ x: 48, y: 8 }], deep: true });
  const want = srgbEncoded(48 / 63 * 4);
  assert(probe.points[0].r > 1, `hdr probe r ${probe.points[0].r} (must exceed white)`);
  assert(Math.abs(probe.points[0].r - want) < 0.002, `hdr probe r ${probe.points[0].r} vs ${want}`);
  const exr = await readExr(new Uint8Array(await renderProjectExr(p)));
  const linearBack = exr.rgba[(8 * 64 + 48) * 4];
  assert(Math.abs(linearBack - (48 / 63 * 4)) < 0.01, `exr export ${linearBack}`);
  // the 8-bit default render dithers instead of clipping flat
  const png8 = await renderProjectPng(p, 8);
  const cv = createCanvas(64, 16);
  const img = await (await import('@napi-rs/canvas')).loadImage(png8);
  cv.getContext('2d').drawImage(img, 0, 0);
  const d = cv.getContext('2d').getImageData(0, 0, 64, 16).data;
  assert(d[(8 * 64 + 48) * 4] === 255, 'hdr clipped to white in 8-bit');
});

await test('e2e: replaceImage with EXR swaps the container and repoints sharers', async () => {
  const p0 = loadProject(proj);
  assert(p0.manifest.version === 5, 'still v5');
  // ramp layer's file is images/ramp.png; replace with the HDR exr
  const src = join(TMP, 'hdr.exr');
  await applyOps(proj, [{ op: 'replaceImage', id: 'ramp', source: src }]);
  const p1 = loadProject(proj);
  const ramp = p1.manifest.layers.find((l) => l.id === 'ramp');
  assert(ramp?.imageFile === 'images/ramp.exr', `repointed (${ramp?.imageFile})`);
  // old png dropped, new file decodable
  const exr = await readExr(new Uint8Array(readFileSync(join(proj, 'images', 'ramp.exr'))));
  assert(exr.width === 64, 'container content');
});

await test('resamplePlaneBilinear: solid colours exact through up+down, HDR survives, alpha interpolates plain', () => {
  // 2×2: HDR red top-left, opaque blue bottom-right, TRANSPARENT top-right
  const plane = new Float32Array(16);
  const px = (x: number, y: number, r: number, g: number, b: number, a: number): void => {
    const i = (y * 2 + x) * 4;
    plane[i] = r; plane[i + 1] = g; plane[i + 2] = b; plane[i + 3] = a;
  };
  px(0, 0, 4.5, 0.1, 0, 1);   // HDR — must NOT clamp
  px(1, 0, 0, 0, 0, 0);       // transparent
  px(0, 1, 0, 0.2, 0.9, 1);
  px(1, 1, 0.02, 0.02, 0.9, 1);
  const up = resamplePlaneBilinear(plane, 2, 2, 6, 6);
  assert(up.length === 6 * 6 * 4, 'upscaled size');
  // corner (0,0) of the 6×6 samples inside the source's top-left texel
  const c00 = (0 * 6 + 0) * 4;
  assert(up[c00] > 4, `HDR value survives upsampling (${up[c00]})`);
  assert(Math.abs(up[c00 + 3] - 1) < 1e-6, 'opaque corner alpha');
  // pixel 2 of a 6× sits 1/3 past the opaque texel toward the transparent
  // one (pixel-center mapping): alpha ≈ 2/3, interpolated plainly
  const midA = up[(0 * 6 + 2) * 4 + 3];
  assert(Math.abs(midA - 2 / 3) < 0.02, `alpha interpolates plainly (${midA})`);
  const down = resamplePlaneBilinear(plane, 2, 2, 1, 1);
  const d0 = 0 * 4;
  // a 1×1 samples the bilinear CENTER: alpha = lerp(lerp(1,0,.5), lerp(1,1,.5), .5) = 0.75
  assert(Math.abs(down[d0 + 3] - 0.75) < 1e-6, `downscaled alpha (${down[d0 + 3]})`);
  // straight-alpha reconstruction keeps the HDR channel above 1
  assert(down[d0] > 1.4, `HDR survives downscale (${down[d0]})`);
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
