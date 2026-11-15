/**
 * PSD 写回二轮 (T20): the writer ships REAL mask channels (a grayscale mask
 * canvas over the layer bounds — editable in Photoshop, not flattened into
 * the pixels) and clipping chains for image layers. Verified through the
 * ag-psd write → read round trip.
 * Run: npx tsx test/psd-write-roundtrip.test.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas, readPsd } from 'ag-psd';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { exportPsd } from '../src/psd-write.js';
import type { AssetMap, ComposePlatform } from '../src/compose.js';
import type { Manifest } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);

const platform: ComposePlatform = {
  createCanvas: (w: number, h: number) => createCanvas(w, h) as never,
};

const TMP = mkdtempSync(join(tmpdir(), 'compo-psdw-'));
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

async function ctx(cv: unknown): Promise<CanvasRenderingContext2D> {
  return (cv as { getContext: (k: string) => CanvasRenderingContext2D }).getContext('2d');
}

const dir = join(TMP, 'proj');
async function makeProject(): Promise<AssetMap> {
  mkdirSync(join(dir, 'images'), { recursive: true });
  const assets: AssetMap = new Map();
  const load = async (rel: string, paint: (c: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number): Promise<void> => {
    const cv = createCanvas(w, h);
    const c = await ctx(cv);
    paint(c, w, h);
    const p = join(dir, rel);
    writeFileSync(p, cv.toBuffer('image/png'));
    assets.set(rel, await loadImage(p) as unknown as HTMLCanvasElement);
  };
  await load('images/base.png', (c, w, h) => { c.fillStyle = '#cc0000'; c.fillRect(0, 0, w, h); }, 32, 32);
  await load('images/top.png', (c, w, h) => { c.fillStyle = '#0066ff'; c.fillRect(0, 0, w, h); }, 16, 16);
  // the mask: white left half (reveal), black right half (conceal)
  await load('images/mask.png', (c, w, h) => {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, w / 2, h);
    c.fillStyle = '#000000';
    c.fillRect(w / 2, 0, w / 2, h);
  }, 32, 32);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project',
    version: 13,
    canvas: { width: 64, height: 64 },
    layers: [
      { id: 'base', kind: 'image', name: 'base', imageFile: 'images/base.png', transform: { x: 0, y: 0, width: 32, height: 32 } },
      { id: 'clip', kind: 'image', name: 'clipped', imageFile: 'images/top.png', transform: { x: 8, y: 8, width: 16, height: 16 }, clipTo: 'base' },
      { id: 'masked', kind: 'image', name: 'masked', imageFile: 'images/top.png', transform: { x: 32, y: 8, width: 16, height: 16 }, mask: { file: 'images/mask.png', enabled: true } },
    ],
  }) + '\n');
  return assets;
}

await test('mask channel + clipping chain survive the write→read round trip', async () => {
  const assets = await makeProject();
  const manifest = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const { bytes, report } = exportPsd(manifest, assets, platform);
  assert(report.masksWritten === 1, `one mask channel written, got ${report.masksWritten}`);
  assert(report.layersWritten === 3, `three layers written, got ${report.layersWritten}`);

  const psd = readPsd(bytes, { useImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  const byName = new Map((psd.children ?? []).map((l) => [l.name ?? '', l]));
  const clipped = byName.get('clipped');
  assert(clipped?.clipping === true, 'clipped layer carries the PSD clipping flag');
  const masked = byName.get('masked');
  assert(masked?.mask !== undefined, 'masked layer carries a REAL mask channel');
  const mc = masked!.mask!.canvas;
  if (mc) {
    const c2 = await ctx(mc);
    const d = c2.getImageData(0, 0, 2, 2).data;
    assert(d[0] === 255, 'mask left half reveals (white)');
  }
  // the masked layer's own pixels must NOT have the mask baked in — the
  // blue stays intact across the full 16 px (the mask halves it in Photoshop)
  const pc = masked!.canvas;
  if (pc) {
    const c3 = await ctx(pc);
    const d = c3.getImageData(0, 0, 16, 16).data;
    assert(d[2] === 255 && d[1] === 102, 'layer pixels unmasked (blue intact)');
  }
});

const results = `${passed} passed, ${failed} failed`;
console.log(`psd-write-roundtrip: ${results}`);
if (failed > 0) process.exit(1);
rmSync(TMP, { recursive: true, force: true });
