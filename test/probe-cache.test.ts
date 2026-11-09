/**
 * The probe render cache — content-keyed memo (MCP) + raw sidecar (CLI) +
 * the sparse region path. The gates that matter:
 *  - the sparse region composite is BIT-EXACT against the full render on a
 *    stack that exercises every per-pixel feature (blends, custom blends,
 *    masks, unlinked mask placement, clip chain, masked group);
 *  - a revision bump (any input pixel) re-renders; an unchanged revision
 *    memoizes;
 *  - the sidecar round-trip is exact, and skips below 1 MP;
 *  - adjustment layers refuse the sparse path (their blur reads the full
 *    backdrop) and fall back to the full render;
 *  - out-of-canvas asks throw identically on every tier.
 * Run: npx tsx test/probe-cache.test.ts
 */
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { probeProject } from '../src/probe.js';
import { probeCacheCounters, resetProbeCache } from '../src/probe-cache.js';
import { encodePng16 } from '../src/png16.js';
import { FORMAT_ID, FORMAT_VERSION, type Manifest } from '../src/types.js';

const tmp = mkdtempSync(join(tmpdir(), 'compo-probe-cache-'));
process.env.COMPO_PROBE_CACHE = join(tmp, 'sidecar'); // the tests' own sidecar dir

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

function layerPng(r: number, g: number, b: number, a = 255): Buffer {
  const cv = createCanvas(320, 220);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(320, 220);
  for (let i = 0; i < id.data.length; i += 4) {
    const x = (i / 4) % 320, y = Math.floor(i / 4 / 320);
    id.data[i] = Math.min(255, r + x / 4);
    id.data[i + 1] = Math.min(255, g + y / 4);
    id.data[i + 2] = b;
    id.data[i + 3] = a;
  }
  ctx.putImageData(id as never, 0, 0);
  return cv.toBuffer('image/png');
}

function writeProject(dir: string, manifest: Manifest): void {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

const CORNER_ASKS = {
  points: [{ x: 510, y: 260 }, { x: 700, y: 420 }],
  regions: [{ x: 480, y: 220, w: 260, h: 220 }], // 12% of the 800×600 canvas
};

await test('the sparse region composite is bit-exact against the full render', async () => {
  const dir = join(tmp, 'exact');
  mkdirSync(join(dir, 'images'), { recursive: true });
  const img = (n: string, r: number, g: number, b: number, a = 255): string => {
    writeFileSync(join(dir, 'images', `${n}.png`), layerPng(r, g, b, a));
    return `images/${n}.png`;
  };
  // every per-pixel feature the 8-bit walk has: std blends, a custom blend,
  // a linked mask, an unlinked mask with its own doc-space placement, and a
  // clip chain (masked groups are canvas-relative — the refusal test covers
  // them; the loader also pins group masks to version 3 exactly)
  writeProject(dir, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 800, height: 600 },
    layers: [
      { id: 'base', kind: 'image', imageFile: img('base', 40, 90, 160), name: 'base', visible: true, opacity: 1, transform: { x: 0, y: 0 } },
      { id: 'originless', kind: 'image', imageFile: img('orig', 150, 150, 40), name: 'originless', visible: true,
        opacity: 0.9, blendMode: 'multiply' }, // no transform: implicit doc origin, must still shift
      { id: 'multi', kind: 'image', imageFile: img('multi', 90, 200, 90), name: 'multi', visible: true,
        opacity: 0.9, blendMode: 'multiply', transform: { x: 380, y: 180 } },
      { id: 'unlinked', kind: 'image', imageFile: img('unl', 240, 220, 60), name: 'unlinked', visible: true,
        opacity: 1, transform: { x: 60, y: 60 },
        mask: { file: img('umask', 128, 128, 128), enabled: true, linked: true, maskLinked: false,
          maskPlacement: { x: 520, y: 300, width: 200, height: 160 } } },
      { id: 'linked', kind: 'image', imageFile: img('lnk', 60, 200, 210), name: 'linked', visible: true,
        opacity: 1, blendMode: 'soft-light', transform: { x: 300, y: 150 },
        mask: { file: img('lmask', 200, 200, 200), enabled: true, linked: true } },
      { id: 'clipbase', kind: 'image', imageFile: img('cb', 20, 20, 60), name: 'clipbase', visible: true,
        opacity: 1, transform: { x: 300, y: 350 } },
      { id: 'clipped', kind: 'image', imageFile: img('cl', 220, 40, 180), name: 'clipped', visible: true,
        clipTo: 'clipbase', opacity: 1, blendMode: 'linear-dodge', transform: { x: 330, y: 380 } },
    ],
  });
  resetProbeCache();
  const before = probeCacheCounters.sparseRenders;
  const sparse = await probeProject(dir, CORNER_ASKS);
  assert(probeCacheCounters.sparseRenders === before + 1, 'the corner asks took the sparse path');
  // the same asks with a whole-canvas region: bbox > 50% → the full render
  const full = await probeProject(dir, {
    ...CORNER_ASKS,
    regions: [...CORNER_ASKS.regions, { x: 0, y: 0, w: 800, h: 600 }],
  });
  assert(JSON.stringify(sparse.points) === JSON.stringify(full.points), 'points identical');
  assert(
    JSON.stringify(sparse.regions) === JSON.stringify(full.regions.slice(0, 1)),
    `region stats identical`,
  );
  assert(JSON.stringify(sparse.canvas) === JSON.stringify(full.canvas), 'canvas dims report the full document');
});

await test('an unchanged revision memoizes; a moved pixel re-renders', async () => {
  const dir = join(tmp, 'rev');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'a.png'), layerPng(10, 20, 30));
  // the gaussian-blur adjustment forces the full render (a kernel-free doc
  // with a single point would take the sparse path, which fills no cache)
  writeProject(dir, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 800, height: 600 },
    layers: [
      { id: 'a', kind: 'image', imageFile: 'images/a.png', name: 'a', visible: true, transform: { x: 400, y: 250 } },
      { id: 'adj', kind: 'adjustment', name: 'blur', visible: true, opacity: 1, adjustment: { type: 'gaussian-blur', radius: 2 } },
    ],
  });
  resetProbeCache();
  const r1 = await probeProject(dir, { points: [{ x: 500, y: 300 }] });
  const r2 = await probeProject(dir, { points: [{ x: 500, y: 300 }] });
  assert(probeCacheCounters.memoHits >= 1, 'second probe hit the memo');
  assert(JSON.stringify(r1) === JSON.stringify(r2), 'identical results');
  // the revision bump: rewrite the layer's pixels — same path, different color
  writeFileSync(join(dir, 'images', 'a.png'), layerPng(240, 30, 90));
  const r3 = await probeProject(dir, { points: [{ x: 500, y: 300 }] });
  assert(r3.points[0].r > 200, `re-render sees the new pixels (r=${r3.points[0].r})`);
  assert(r1.points[0].r < 100, 'the first result really held the old color');
});

await test('the sidecar round-trip is bit-identical (≥1 MP) and skipped below', async () => {
  const dir = join(tmp, 'bigdoc');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'big.png'), layerPng(30, 120, 200));
  // an adjustment keeps this off the sparse path so the full render (and
  // its sidecar write) actually happens
  writeProject(dir, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 1000, height: 1100 },
    layers: [
      { id: 'big', kind: 'image', imageFile: 'images/big.png', name: 'big', visible: true, transform: { x: 100, y: 90 } },
      { id: 'adj', kind: 'adjustment', name: 'curves', visible: true, opacity: 1, adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 255, y: 255 }] } },
    ],
  });
  const asks = { points: [{ x: 200, y: 200 }], regions: [{ x: 150, y: 150, w: 120, h: 90 }] };
  resetProbeCache();
  const first = await probeProject(dir, asks);
  assert(existsSync(process.env.COMPO_PROBE_CACHE!), 'sidecar dir created');
  const files = readdirSync(process.env.COMPO_PROBE_CACHE!).filter((f) => f.endsWith('.raw'));
  assert(files.length === 1, `one raw entry (${files.join(',')})`);
  resetProbeCache();
  const second = await probeProject(dir, asks);
  assert(probeCacheCounters.sidecarHits === 1, 'second probe read the sidecar');
  assert(JSON.stringify(first) === JSON.stringify(second), 'bit-identical through the raw round-trip');
  // a 256² document stays out of the sidecar
  const small = join(tmp, 'small');
  mkdirSync(join(small, 'images'), { recursive: true });
  writeFileSync(join(small, 'images', 's.png'), layerPng(1, 2, 3));
  writeProject(small, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 256, height: 256 },
    layers: [{ id: 's', kind: 'image', imageFile: 'images/s.png', name: 's', visible: true }],
  });
  resetProbeCache();
  await probeProject(small, { points: [{ x: 10, y: 10 }] });
  assert(readdirSync(process.env.COMPO_PROBE_CACHE!).filter((f) => f.endsWith('.raw')).length === 1, 'tiny document wrote no sidecar entry');
});

await test('adjustment layers and masked groups refuse the sparse path; a bad ask throws on every tier', async () => {
  const dir = join(tmp, 'spatial');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'p.png'), layerPng(140, 30, 200));
  writeFileSync(join(dir, 'images', 'gm.png'), layerPng(255, 255, 255));
  writeProject(dir, {
    format: FORMAT_ID, version: 3, canvas: { width: 800, height: 600 },
    layers: [
      { id: 'p', kind: 'image', imageFile: 'images/p.png', name: 'p', visible: true, transform: { x: 250, y: 200 } },
      { id: 'grp', kind: 'image', isGroup: true, name: 'grp', visible: true,
        mask: { file: 'images/gm.png', enabled: true, linked: true } },
      { id: 'ing', kind: 'image', imageFile: 'images/p.png', name: 'ing', visible: true,
        parentId: 'grp', transform: { x: 300, y: 240 } },
      { id: 'adj', kind: 'adjustment', name: 'blur', visible: true, opacity: 1, adjustment: { type: 'gaussian-blur', radius: 4 } },
    ],
  });
  resetProbeCache();
  const before = probeCacheCounters.sparseRenders;
  const res = await probeProject(dir, CORNER_ASKS);
  assert(probeCacheCounters.sparseRenders === before, 'no sparse render with an adjustment/masked group in the stack');
  const full = await probeProject(dir, { ...CORNER_ASKS, regions: [...CORNER_ASKS.regions, { x: 0, y: 0, w: 800, h: 600 }] });
  assert(JSON.stringify(res.points) === JSON.stringify(full.points), 'fallback results identical');
  // out-of-canvas asks throw with the same message on the hit path and the sparse path
  const bad = { points: [{ x: 5000, y: 10 }] };
  let hitMsg = '', sparseMsg = '';
  try { await probeProject(dir, bad); } catch (e) { hitMsg = (e as Error).message; }
  resetProbeCache();
  const dir2 = join(tmp, 'sparse-bad');
  mkdirSync(join(dir2, 'images'), { recursive: true });
  writeFileSync(join(dir2, 'images', 'q.png'), layerPng(5, 5, 5));
  writeProject(dir2, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 800, height: 600 },
    layers: [{ id: 'q', kind: 'image', imageFile: 'images/q.png', name: 'q', visible: true }],
  });
  resetProbeCache();
  await probeProject(dir2, { points: [{ x: 10, y: 10 }] }); // prime nothing — a fresh doc
  resetProbeCache();
  try { await probeProject(dir2, bad); } catch (e) { sparseMsg = (e as Error).message; }
  assert(hitMsg.length > 0 && hitMsg === sparseMsg, `same error both tiers ("${hitMsg}" vs "${sparseMsg}")`);
});

await test('deep probes memoize the float plane', async () => {
  const dir = join(tmp, 'deep');
  await writeDeep16(dir, 'd.png', 400, 300, (x, y) => [x / 400, y / 300, 0.3, 1]);
  writeProject(dir, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 400, height: 300 },
    layers: [{ id: 'd', kind: 'image', imageFile: 'images/d.png', name: 'd', visible: true }],
  });
  resetProbeCache();
  // the whole-canvas region refuses sparse (kernel-free 1-point asks would
  // take the sparse path, which fills no cache)
  const asks = { deep: true, points: [{ x: 200, y: 150 }], regions: [{ x: 0, y: 0, w: 400, h: 300 }] };
  const r1 = await probeProject(dir, asks);
  const hits = probeCacheCounters.memoHits;
  const r2 = await probeProject(dir, asks);
  assert(probeCacheCounters.memoHits === hits + 1, 'second deep probe hit the memo');
  assert(JSON.stringify(r1) === JSON.stringify(r2), 'identical float readout');
});

/** writes a 16-bit PNG whose plane the callback paints (straight sRGB 0..1) */
async function writeDeep16(
  dir: string, name: string, w: number, h: number,
  paint: (x: number, y: number) => [number, number, number, number],
): Promise<void> {
  mkdirSync(join(dir, 'images'), { recursive: true });
  const plane = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = paint(x, y);
      const i = (y * w + x) * 4;
      plane[i] = r; plane[i + 1] = g; plane[i + 2] = b; plane[i + 3] = a;
    }
  }
  const u16 = new Uint16Array(plane.length);
  for (let i = 0; i < plane.length; i++) u16[i] = Math.round(plane[i] * 65535);
  writeFileSync(join(dir, 'images', name), await encodePng16(u16, w, h));
}

await test('the deep sparse region walk is bit-exact against the full float render', async () => {
  const dir = join(tmp, 'deep-exact');
  await writeDeep16(dir, 'base.png', 800, 600, (x, y) => [x / 800, y / 600, 0.25, 1]);
  await writeDeep16(dir, 'top.png', 320, 220, (x, y) => [0.8 - y / 1100, 0.4 + x / 1600, 0.5, 0.85]);
  await writeDeep16(dir, 'um.png', 200, 160, (x) => [x < 100 ? 1 : 0.2, 0, 0, 1]);
  // blends + clip chain + an unlinked doc-space mask: every per-pixel
  // feature the float walk has (adjustments / effects / masked groups are
  // the refusal set and covered by the next test)
  writeProject(dir, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 800, height: 600 },
    layers: [
      { id: 'base', kind: 'image', imageFile: 'images/base.png', name: 'base', visible: true },
      { id: 'top', kind: 'image', imageFile: 'images/top.png', name: 'top', visible: true,
        opacity: 0.9, blendMode: 'multiply', transform: { x: 380, y: 180 } },
      { id: 'unl', kind: 'image', imageFile: 'images/top.png', name: 'unl', visible: true,
        transform: { x: 60, y: 60 },
        mask: { file: 'images/um.png', enabled: true, linked: true, maskLinked: false,
          maskPlacement: { x: 500, y: 280, width: 200, height: 160 } } },
      { id: 'cb', kind: 'image', imageFile: 'images/base.png', name: 'cb', visible: true, transform: { x: 460, y: 320 } },
      { id: 'cl', kind: 'image', imageFile: 'images/top.png', name: 'cl', visible: true,
        clipTo: 'cb', opacity: 1, blendMode: 'linear-dodge', transform: { x: 470, y: 330 } },
    ],
  });
  const asks = { deep: true, points: [{ x: 510, y: 260 }, { x: 700, y: 420 }], regions: [{ x: 480, y: 220, w: 260, h: 220 }] };
  resetProbeCache();
  const before = probeCacheCounters.sparseRenders;
  const sparse = await probeProject(dir, asks);
  assert(probeCacheCounters.sparseRenders === before + 1, 'deep corner asks took the sparse path');
  const full = await probeProject(dir, { ...asks, regions: [...asks.regions, { x: 0, y: 0, w: 800, h: 600 }] });
  assert(JSON.stringify(sparse.points) === JSON.stringify(full.points), 'float points identical');
  assert(JSON.stringify(sparse.regions) === JSON.stringify(full.regions.slice(0, 1)), 'float region stats identical');
  assert(JSON.stringify(sparse.canvas) === JSON.stringify(full.canvas), 'canvas dims report the full document');
});

await test('deep documents refuse the sparse path for adjustments', async () => {
  const dir = join(tmp, 'deep-refuse');
  await writeDeep16(dir, 'p.png', 800, 600, (x, y) => [x / 800, y / 600, 0.3, 1]);
  writeProject(dir, {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: 800, height: 600 },
    layers: [
      { id: 'p', kind: 'image', imageFile: 'images/p.png', name: 'p', visible: true },
      { id: 'adj', kind: 'adjustment', name: 'blur', visible: true, opacity: 1, adjustment: { type: 'gaussian-blur', radius: 4 } },
    ],
  });
  resetProbeCache();
  const before = probeCacheCounters.sparseRenders;
  const res = await probeProject(dir, { deep: true, points: [{ x: 510, y: 260 }], regions: [{ x: 480, y: 220, w: 260, h: 220 }] });
  assert(probeCacheCounters.sparseRenders === before, 'no sparse deep render with an adjustment in the stack');
  const full = await probeProject(dir, { deep: true, points: [{ x: 510, y: 260 }], regions: [{ x: 480, y: 220, w: 260, h: 220 }, { x: 0, y: 0, w: 800, h: 600 }] });
  assert(JSON.stringify(res.points) === JSON.stringify(full.points), 'fallback float results identical');
  // masked groups share the same refusal scan — the loader pins group masks
  // to version 3 exactly, so they can only coexist with 8-bit layers (the
  // 8-bit refusal test covers that arm)
});

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
