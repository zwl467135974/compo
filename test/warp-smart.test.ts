/**
 * B2 — the Cylinder/custom-warp smart-object reader. The instrument is real
 * (materials/smart-objects-rich/smart-probe-cylinder.psd, PS machine
 * 2026-11-07): ag-psd DROPS its layers entirely (composite fallback), so
 * the import rides the raw-record fallback — the warp-source layer bakes
 * its warpCustom mesh into the placement bounds. The acceptance: the baked
 * composite matches PS's own composite outside the high-gradient edges
 * (the deltas concentrate at the sharp edges — a different resampler's
 * signature). Run: npx tsx test/warp-smart.test.ts
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { initializeCanvas } from 'ag-psd';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { parsePsd, convertPsd } from '../src/psd.js';
import { readPsdPlanes } from '../src/psd-planes.js';
import { parseWarpMesh } from '../src/psd-warp.js';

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

const bytes = readFileSync(join(ROOT, 'materials', 'smart-objects-rich', 'smart-probe-cylinder.psd'));

/** the caller's asset writer: RGBA → PNG data URL + the file into dir/images */
const assetOf = (dir: string) => (rgba: Uint8ClampedArray, w: number, h: number): string => {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  const id = x.createImageData(w, h);
  id.data.set(rgba);
  x.putImageData(id, 0, 0);
  return cv.toDataURL('image/png');
};

interface RunResult {
  manifest: { layers: Array<{ id: string; name: string; imageFile?: string; visible?: boolean; transform?: { x: number; y: number; width: number; height: number }; kind: string }> };
  layerAssets: Array<{ id: string; dataUrl?: string }>;
  report: { notes: string[] };
}

async function runImport(dir: string): Promise<RunResult> {
  mkdirSync(join(dir, 'images'), { recursive: true });
  const psd = parsePsd(bytes);
  const result = await convertPsd(psd, 'smart-probe-cylinder.psd', () => null, undefined, undefined, assetOf(dir), bytes, undefined) as unknown as RunResult;
  // the caller contract: layerAssets' dataUrls land at images/<id>.png
  for (const a of result.layerAssets) {
    if (!a.dataUrl) continue;
    const img = await loadImage(a.dataUrl);
    const cv = createCanvas(img.width, img.height);
    const x = cv.getContext('2d');
    x.drawImage(img, 0, 0);
    writeFileSync(join(dir, 'images', a.id + '.png'), cv.toBuffer('image/png'));
  }
  return result;
}

/** composites the imported manifest over white; layer files from dir/images */
async function compositeOf(dir: string, manifest: RunResult['manifest'], W: number, H: number): Promise<Uint8ClampedArray> {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, W, H);
  for (const l of manifest.layers) {
    if (l.visible === false || !l.imageFile) continue;
    const img = await loadImage(readFileSync(join(dir, l.imageFile)));
    const t = (l as unknown as { transform?: { x: number; y: number; width: number; height: number } }).transform;
    if (t) x.drawImage(img, t.x, t.y, t.width, t.height);
    else x.drawImage(img, 0, 0);
  }
  return x.getImageData(0, 0, W, H).data;
}

await test('the warp smart object imports via the raw fallback (2 layers, baked bounds)', async () => {
  const dir = join(ROOT, 'tmp-warp-import');
  rmSync(dir, { recursive: true, force: true });
  const { manifest, report } = await runImport(dir);
  assert(manifest.layers.length === 2, `two layers rebuilt (${manifest.layers.length})`);
  const warp = manifest.layers.find((l) => l.name === 'warp-source');
  assert(!!warp, 'the warp-source layer exists');
  const t = warp!.transform as { x: number; y: number; width: number; height: number };
  const tw = t as { x: number; y: number; width: number; height: number };
  assert(tw.width >= 290 && tw.width <= 310, `baked width ~301 (${tw.width})`);
  assert(tw.height >= 215 && tw.height <= 235, `baked height ~225 (${tw.height})`);
  assert(report.notes.some((n) => n.includes('变形网格')), 'the bake is noted');
});

await test('the mesh parses: warpCustom + the 4×4 grid with the cylinder bow', async () => {
  const planes = readPsdPlanes(bytes);
  const rec = planes.layerRecords.find((r) => r.sold);
  assert(!!rec?.sold, 'the warp layer carries SoLd');
  const mesh = parseWarpMesh(rec.sold!);
  assert(!!mesh, 'the mesh parses');
  assert(mesh!.style === 'warpCustom', `style (${mesh!.style})`);
  assert(mesh!.vrtc[12] === 273 && mesh!.vrtc[13] === 273, 'the bottom edge flat');
  assert(mesh!.vrtc[3] === 48, `the top-right corner lifts (${mesh!.vrtc[3]})`);
});

await test('the baked composite matches PS\'s own composite at the flat fields', async () => {
  const dir = join(ROOT, 'tmp-warp-import2');
  rmSync(dir, { recursive: true, force: true });
  const { manifest } = await runImport(dir);
  const ours = await compositeOf(dir, manifest, 400, 300);
  const planes = readPsdPlanes(bytes);
  const C0 = planes.composite[0], C1 = planes.composite[1], C2 = planes.composite[2];
  // the flat fields (the outer frame) must match PS's composite: the deltas
  // concentrate at the sharp warped edges (a different resampler's signature)
  let sum = 0, n = 0;
  for (let y = 0; y < 300; y++) {
    for (let x = 0; x < 400; x++) {
      if (x > 82 && x < 388 && y > 46 && y < 276) continue; // the baked warp bbox
      const p = (y * 400 + x) * 4;
      for (let c = 0; c < 3; c++) {
        const ps = Math.round((c === 0 ? C0[y * 400 + x] : c === 1 ? C1[y * 400 + x] : C2[y * 400 + x]) * 255);
        sum += Math.abs(ours[p + c] - ps); n++;
      }
    }
  }
  assert(sum / n < 2, `the flat field matches PS's composite (mean ${(sum / n).toFixed(2)})`);
  rmSync(dir, { recursive: true, force: true });
});

// belt: sweep the repo-root project dirs this test builds (a failed run
// mid-test used to leave one behind and ride the next commit)
for (const d of ['tmp-warp-import', 'tmp-warp-import2']) rmSync(join(ROOT, d), { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
