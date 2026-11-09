/**
 * Spot-channel import — the acceptance instrument is real:
 * materials/spot-channels/ (PS machine, 2026-11-07). The PSD's composite
 * extra planes and the TIFF's ExtraSamples carry the same two inks, so the
 * two instruments cross-verify each other: the extracted gray planes must
 * match the TIFF samples byte-for-byte. v1 preserves the data (manifest
 * metadata + gray assets) — the composite does not paint spot inks yet.
 * Run: npx tsx test/spot-channels.test.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readPsd, initializeCanvas } from 'ag-psd';
import { parsePsd, convertPsd } from '../src/psd.js';
import { readTiffRgbaExtras } from '../src/tiff.js';
import { readPsdPlanes } from '../src/psd-planes.js';

initializeCanvas((w: number, h: number) => createCanvas(w, h) as unknown as HTMLCanvasElement);

const ROOT = join(import.meta.dirname ?? '.', '..');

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

/** encodes a normalized plane as an opaque gray PNG data URL (the caller
 *  contract; @napi-rs on the Node path) */
const spotGrayOf = (plane: Float32Array, w: number, h: number): string => {
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d')!;
  const id = ctx.createImageData(w, h);
  for (let p = 0; p < w * h; p++) {
    const g = Math.min(255, Math.max(0, Math.round(plane[p] * 255)));
    id.data[p * 4] = g;
    id.data[p * 4 + 1] = g;
    id.data[p * 4 + 2] = g;
    id.data[p * 4 + 3] = 255;
  }
  ctx.putImageData(id as never, 0, 0);
  return 'data:image/png;base64,' + cv.toBuffer('image/png').toString('base64');
};

const psdBytes = readFileSync(join(ROOT, 'materials', 'spot-channels', 'spot-probe.psd'));

await test('PSD import carries the two spot channels (names, files, gray content)', async () => {
  const parsed = parsePsd(psdBytes);
  const { manifest, spotAssets, report } = await convertPsd(parsed, 'spot-probe.psd', () => null, undefined, undefined, undefined, psdBytes, spotGrayOf);
  assert((manifest.spotChannels?.length ?? 0) === 2, `two spot channels (${manifest.spotChannels?.length})`);
  assert(manifest.spotChannels![0].name === 'SPOT GREEN', `first is SPOT GREEN (${manifest.spotChannels![0].name})`);
  assert(manifest.spotChannels![1].name === 'SPOT AMBER', `second is SPOT AMBER (${manifest.spotChannels![1].name})`);
  assert(manifest.spotChannels![0].file === 'images/spot-1.png', `file 1 (${manifest.spotChannels![0].file})`);
  assert(manifest.spotChannels![1].file === 'images/spot-2.png', `file 2 (${manifest.spotChannels![1].file})`);
  assert(spotAssets.length === 2, `two staged assets (${spotAssets.length})`);
  // the instrument's paint structure: every plane carries the full-density
  // block (255), the 50%-density block (~128) and the empty field (0)
  for (const sa of spotAssets) {
    const img = await loadImage(sa.dataUrl);
    const cv = createCanvas(img.width, img.height);
    const ctx = cv.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height).data;
    const hist = new Map<number, number>();
    for (let i = 0; i < d.length; i += 4) {
      assert(d[i + 3] === 255, 'opaque gray');
      hist.set(d[i], (hist.get(d[i]) ?? 0) + 1);
      assert(d[i] === d[i + 1] && d[i] === d[i + 2], `gray (${d[i]},${d[i + 1]},${d[i + 2]})`);
    }
    const levels = [...hist.keys()].sort((a, b) => a - b);
    // the stored plane is BINARY — PS's per-channel density is a compositing
    // parameter, not a pixel value (the cross-instrument check pins the truth)
    assert(levels[levels.length - 1] === 255, `full level present (${levels.join(',')})`);
    assert(levels[0] === 0, `empty field present (${levels[0]})`);
    const painted = [...hist.entries()].filter(([v]) => v === 255).reduce((a, [, n]) => a + n, 0);
    assert(painted > (300 * 200) * 0.05, `substantial painted area (${painted})`);
  }
  assert(report.notes.some((n) => n.includes('专色通道')), 'report notes the preserved channels');
});

await test('cross-instrument: the PSD planes match the TIFF ExtraSamples byte-for-byte', async () => {
  const tiff = readTiffRgbaExtras(readFileSync(join(ROOT, 'materials', 'spot-channels', 'spot-probe.tiff')));
  assert(tiff.width === 300 && tiff.height === 200, `size (${tiff.width}x${tiff.height})`);
  assert(tiff.extraSamples.length === 2, `two extra samples (${tiff.extraSamples.length})`);
  assert(tiff.rgb.length === 300 * 200 * 3, 'rgb len');
  const planes = readPsdPlanes(psdBytes);
  assert(planes.composite.length === 5, `5 composite planes (${planes.composite.length})`);
  for (let e = 0; e < 2; e++) {
    const plane = planes.composite[3 + e];
    let diff = 0;
    for (let p = 0; p < 300 * 200; p++) {
      const a = Math.min(255, Math.max(0, Math.round(plane[p] * 255)));
      if (a !== tiff.extras[e][p]) diff++;
    }
    assert(diff === 0, `extra ${e}: ${diff} bytes differ between PSD plane and TIFF sample`);
  }
});

await test('a plain-RGB PSD produces no spotChannels field', async () => {
  const buf = readFileSync(join(ROOT, 'test', 'fixtures', 'smart-objects', 'smartobject-layer.psd'));
  const parsed = parsePsd(buf);
  const { manifest, spotAssets } = await convertPsd(parsed, 'smartobject-layer.psd', () => null);
  assert(!manifest.spotChannels, 'no spotChannels field');
  assert(spotAssets.length === 0, 'no spot assets');
});

import { rmSync } from 'node:fs';
rmSync(join(ROOT, 'scratch-spot-probe.ts'), { force: true });
rmSync(join(ROOT, 'scratch-tiff-probe.cjs'), { force: true });

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
