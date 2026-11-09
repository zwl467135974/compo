/**
 * Probe benchmarks — the agent's verification loop (apply → render → probe)
 * lives or dies on probe latency, so the probe path is budgeted like the
 * kernels: `npx tsx scripts/bench-probe.ts [--runs 5]`.
 *
 * Fixtures are deterministic (seeded): a 60-layer 1600×1200 stack twice —
 * once kernel-free (the sparse-eligible shape) and once with adjustments +
 * an effect (the full-render fallback shape) — plus the real corpora. The
 * phase rows (load / decode / compose / readout) break the cost up; the
 * end-to-end row is what the agent actually pays.
 *
 * Run: npx tsx scripts/bench-probe.ts [--runs N]
 */
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { loadProject } from '../src/loader.js';
import { preloadAssetsDeep } from '../src/render.js';
import { compose, type ComposePlatform } from '../src/compose.js';
import { composeDeep } from '../src/deepcompose.js';
import { encodePng16 } from '../src/png16.js';
import { probeProject } from '../src/probe.js';
import { probeCacheInfo, resetProbeCache } from '../src/probe-cache.js';
import { FORMAT_ID, FORMAT_VERSION, type BlendMode, type Manifest } from '../src/types.js';

const args = process.argv.slice(2);
const runs = Math.max(1, Number(args[args.indexOf('--runs') + 1]) || 5);

const W = 1600, H = 1200, LAYERS = 60;
const platform: ComposePlatform = { createCanvas };

/** deterministic LCG — same fixtures every run of the script */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 320×220 gradient + seeded noise with one soft disc — enough texture that
 *  blend modes have something to bite on */
function layerPng(seed: number): Buffer {
  const w = 320, h = 220;
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(w, h);
  const r = rng(seed);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const dx = x - w * 0.6, dy = y - h * 0.35;
      const disc = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 70);
      id.data[i] = Math.min(255, (x / w) * 200 + r() * 40 + disc * 90);
      id.data[i + 1] = Math.min(255, (y / h) * 180 + r() * 40 + disc * 60);
      id.data[i + 2] = Math.min(255, ((x + y) / (w + h)) * 160 + r() * 40);
      id.data[i + 3] = Math.min(255, 200 + disc * 55);
    }
  }
  ctx.putImageData(id as never, 0, 0);
  return cv.toBuffer('image/png');
}

/** writes a deterministic 60-layer project; `spatial` adds adjustment layers
 *  and a drop shadow (the sparse-ineligible shape) */
function buildFixture(dir: string, spatial: boolean, seedBase = 7): Manifest {
  mkdirSync(join(dir, 'images'), { recursive: true });
  const layers: Manifest['layers'] = [];
  const blends: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'linear-dodge'];
  const r = rng(seedBase);
  for (let k = 0; k < LAYERS; k++) {
    const file = `images/l${k}.png`;
    writeFileSync(join(dir, file), layerPng(seedBase + k * 13 + 1));
    layers.push({
      id: `l${k}`,
      kind: 'image',
      imageFile: file,
      name: `l${k}`,
      visible: true,
      opacity: 0.45 + r() * 0.55,
      blendMode: blends[k % blends.length],
      transform: { x: Math.round(r() * (W - 300)), y: Math.round(r() * (H - 200)) },
    });
  }
  if (spatial) {
    writeFileSync(join(dir, 'images/shadowed.png'), layerPng(999));
    layers.unshift({
      id: 'shadowed', kind: 'image', imageFile: 'images/shadowed.png', name: 'shadowed', visible: true,
      opacity: 1, transform: { x: 200, y: 150 },
      effects: { shadow: { angle: 135, distance: 12, blur: 10, color: [0, 0, 0], opacity: 0.6 } },
    });
    layers.push(
      { id: 'adj-curves', kind: 'adjustment', name: 'curves', visible: true, opacity: 1,
        adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 128, y: 138 }, { x: 255, y: 255 }] } },
      { id: 'adj-blur', kind: 'adjustment', name: 'gaussian', visible: true, opacity: 1,
        adjustment: { type: 'gaussian-blur', radius: 6 } },
    );
  }
  const manifest: Manifest = {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: W, height: H }, layers,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

/** a 16-bit RGBA gradient+noise+disc plane, the deep fixture's texture */
async function deep16(w: number, h: number, seed: number): Promise<Uint8Array> {
  const r = rng(seed);
  const plane = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const dx = x - w * 0.6, dy = y - h * 0.35;
      const disc = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / (w * 0.2));
      plane[i] = Math.min(2, (x / w) * 0.9 + r() * 0.25 + disc * 0.6);
      plane[i + 1] = Math.min(2, (y / h) * 0.8 + r() * 0.25 + disc * 0.4);
      plane[i + 2] = Math.min(2, ((x + y) / (w + h)) * 0.7 + r() * 0.25);
      plane[i + 3] = Math.min(1, 0.85 + disc * 0.15);
    }
  }
  const u16 = new Uint16Array(plane.length);
  for (let i = 0; i < plane.length; i++) u16[i] = Math.round(plane[i] * 65535);
  return await encodePng16(u16, w, h);
}

/** the deep fixture: three 16-bit layers (one full-canvas), kernel-free */
async function buildDeepFixture(dir: string): Promise<Manifest> {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'images', 'dbase.png'), await deep16(W, H, 31));
  writeFileSync(join(dir, 'images', 'd1.png'), await deep16(800, 600, 57));
  writeFileSync(join(dir, 'images', 'd2.png'), await deep16(700, 500, 83));
  const manifest: Manifest = {
    format: FORMAT_ID, version: FORMAT_VERSION, canvas: { width: W, height: H },
    layers: [
      { id: 'dbase', kind: 'image', imageFile: 'images/dbase.png', name: 'dbase', visible: true },
      { id: 'd1', kind: 'image', imageFile: 'images/d1.png', name: 'd1', visible: true,
        opacity: 0.9, blendMode: 'multiply', transform: { x: 1150, y: 700 } },
      { id: 'd2', kind: 'image', imageFile: 'images/d2.png', name: 'd2', visible: true,
        opacity: 0.8, blendMode: 'screen', transform: { x: 300, y: 200 } },
    ],
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

const PROBE_POINTS = Array.from({ length: 8 }, (_, k) => ({ x: 200 + k * 150, y: 300 + (k % 4) * 180 }));
const PROBE_REGIONS = [
  { x: 0, y: 0, w: 10, h: 10 },
  { x: 100, y: 100, w: 240, h: 180 },
  { x: 900, y: 500, w: 320, h: 240 },
  { x: 1300, y: 900, w: 200, h: 200 },
];
/** the wide asks' bbox covers ~86% of the canvas — sparse refuses, so the
 *  e2e row below stays the full-render path on every fixture */
/** a corner ask set whose bbox is 4% of the canvas — the sparse tier's shape */
const SPARSE_ASKS = {
  points: [{ x: 1050, y: 750 }, { x: 1280, y: 900 }],
  regions: [{ x: 1000, y: 700, w: 320, h: 240 }],
};

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
async function timeN(fn: () => unknown | Promise<unknown>): Promise<number> {
  const xs: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    await fn();
    xs.push(performance.now() - t0);
  }
  return median(xs);
}

async function main(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'compo-bench-probe-'));
  process.env.COMPO_PROBE_CACHE = join(tmp, 'sidecar'); // keep the bench's writes out of the user's cache
  const rows: Array<{ name: string; load: number; decode: number; compose: number; readout: number; e2e: number }> = [];
  const tierRows: Array<{ name: string; coldFull: number; coldSparse: number; warm: number; sidecar: number; warmDecodeSparse: number }> = [];
  try {
    for (const spatial of [false, true]) {
      const dir = join(tmp, spatial ? 'spatial' : 'free');
      buildFixture(dir, spatial);
      const project = loadProject(dir);
      const assets = (await preloadAssetsDeep(project)).assets; // warm the decode cache
      const load = await timeN(() => loadProject(dir));
      const decode = await timeN(() => preloadAssetsDeep(loadProject(dir)));
      const composeMs = await timeN(() => compose(project.manifest, assets, platform));
      const cv0 = compose(project.manifest, assets, platform);
      const readout = await timeN(() => {
        const ctx = cv0.getContext('2d');
        const full = ctx.getImageData(0, 0, W, H);
        for (const rg of PROBE_REGIONS) {
          let sum = 0, n = 0;
          for (let yy = rg.y; yy < rg.y + rg.h; yy += 2) {
            for (let xx = rg.x; xx < rg.x + rg.w; xx += 2) {
              const i = (yy * W + xx) * 4;
              sum += full.data[i] + full.data[i + 1] + full.data[i + 2];
              n++;
            }
          }
          if (n === -1) console.log(sum);
        }
        for (const p of PROBE_POINTS) {
          const i = (p.y * W + p.x) * 4;
          if (full.data[i] === 1) console.log(i);
        }
      });
      // wide asks: sparse refuses (86% bbox) → full render every iteration,
      // each on a fresh revision (the sidecar write-through included)
      const coldFull = await timeN(() => {
        utimesSync(join(dir, 'images/l0.png'), new Date(), new Date());
        return probeProject(dir, { points: PROBE_POINTS, regions: PROBE_REGIONS });
      });
      const e2e = coldFull;
      // corner asks: sparse (kernel-free) / full fallback (spatial) each iteration
      resetProbeCache();
      const coldSparse = await timeN(() => {
        utimesSync(join(dir, 'images/l0.png'), new Date(), new Date());
        return probeProject(dir, SPARSE_ASKS);
      });
      // sparse with the decode cache warm (fresh revision so no sidecar
      // entry exists either: kernel-free → true sparse; spatial → refused,
      // pays the full render)
      resetProbeCache();
      const warmDecodeSparse = await timeN(() => {
        utimesSync(join(dir, 'images/l0.png'), new Date(), new Date());
        resetProbeCache();
        return probeProject(dir, SPARSE_ASKS);
      });
      // one full render primes BOTH tiers at this revision (sparse never
      // fills the memo — it holds a partial render)
      utimesSync(join(dir, 'images/l0.png'), new Date(), new Date());
      await probeProject(dir, { points: PROBE_POINTS, regions: PROBE_REGIONS });
      const warm = await timeN(() => probeProject(dir, SPARSE_ASKS));
      const sidecar = await timeN(() => {
        resetProbeCache(); // cold process simulation: memo empty, sidecar only
        return probeProject(dir, SPARSE_ASKS);
      });
      rows.push({
        name: spatial ? 'stress spatial (60 img + curves + blur + shadow)' : 'stress kernel-free (60 img)',
        load, decode, compose: composeMs, readout, e2e,
      });
      tierRows.push({
        name: spatial ? 'stress spatial' : 'stress kernel-free',
        coldFull, coldSparse, warm, sidecar, warmDecodeSparse,
      });
    }
    for (const dir of ['demo/sunset.compo', 'cases/parity-opaque.compo']) {
      const m = loadProject(dir).manifest;
      const w = m.canvas.width, h = m.canvas.height;
      const pts = Array.from({ length: 8 }, (_, k) => ({ x: Math.round((w - 1) * (0.1 + 0.1 * (k % 8))), y: Math.round((h - 1) * (0.15 + 0.2 * (k % 4))) }));
      const rgs = [{ x: 0, y: 0, w: Math.max(1, w >> 3), h: Math.max(1, h >> 3) }];
      // every iteration a true cold probe: fresh memo (the manifest bytes
      // don't change, but an empty memo forces the full render each time)
      const e2e = await timeN(() => {
        resetProbeCache();
        return probeProject(dir, { points: pts, regions: rgs });
      });
      rows.push({ name: `${dir} (${w}×${h})`, load: 0, decode: 0, compose: 0, readout: 0, e2e });
    }
    // ---- the deep fixture: the float walk's sparse tiers ----
    {
      const dir = join(tmp, 'deep');
      await buildDeepFixture(dir);
      const project = loadProject(dir);
      const { assets, deepAssets } = await preloadAssetsDeep(project);
      const load = await timeN(() => loadProject(dir));
      // the honest decode cost: each iteration re-decodes the big 16-bit
      // asset (a revision bump really does force this)
      const decode = await timeN(() => {
        utimesSync(join(dir, 'images/dbase.png'), new Date(), new Date());
        return preloadAssetsDeep(loadProject(dir));
      });
      const composeMs = await timeN(() => composeDeep(project.manifest, assets, deepAssets, platform));
      const plane = composeDeep(project.manifest, assets, deepAssets, platform);
      const readout = await timeN(() => {
        let acc = 0;
        for (const rg of PROBE_REGIONS) {
          for (let yy = rg.y; yy < Math.min(rg.y + rg.h, H); yy += 2) {
            for (let xx = rg.x; xx < Math.min(rg.x + rg.w, W); xx += 2) {
              const i = (yy * W + xx) * 4;
              acc += plane[i] + plane[i + 1] + plane[i + 2] + plane[i + 3];
            }
          }
        }
        if (acc === -1) console.log(acc);
      });
      // wide asks force the full float walk every iteration
      resetProbeCache();
      const coldFull = await timeN(() => {
        utimesSync(join(dir, 'images/dbase.png'), new Date(), new Date());
        return probeProject(dir, { deep: true, points: PROBE_POINTS, regions: PROBE_REGIONS });
      });
      // corner asks on the d1 layer (6% bbox) — sparse deep
      const DEEP_ASKS = {
        deep: true,
        points: [{ x: 1200, y: 800 }, { x: 1500, y: 1000 }],
        regions: [{ x: 1150, y: 750, w: 300, h: 220 }],
      };
      resetProbeCache();
      const coldSparse = await timeN(() => {
        utimesSync(join(dir, 'images/dbase.png'), new Date(), new Date());
        return probeProject(dir, DEEP_ASKS);
      });
      // sparse with the decode cache warm (memo empty, no revision bump) —
      // the compose-only cost the MCP session pays between applies
      resetProbeCache();
      const warmDecodeSparse = await timeN(() => {
        resetProbeCache();
        return probeProject(dir, DEEP_ASKS);
      });
      utimesSync(join(dir, 'images/dbase.png'), new Date(), new Date());
      await probeProject(dir, { deep: true, points: PROBE_POINTS, regions: PROBE_REGIONS });
      const warm = await timeN(() => probeProject(dir, DEEP_ASKS));
      rows.push({ name: 'stress deep (3×16-bit, 2000×1400)', load, decode, compose: composeMs, readout, e2e: coldFull });
      tierRows.push({ name: 'stress deep', coldFull, coldSparse, warm, sidecar: -1, warmDecodeSparse });
    }
    const fmt = (v: number): string => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
    console.log(`\nprobe bench — median of ${runs}, ${W}×${H}, ${LAYERS} layers (warm process, warm asset cache)`);
    console.log('| fixture | load | decode | compose | readout | probe e2e (full render) |');
    console.log('|---|---:|---:|---:|---:|---:|');
    for (const r of rows) {
      console.log(`| ${r.name} | ${fmt(r.load)} | ${fmt(r.decode)} | ${fmt(r.compose)} | ${fmt(r.readout)} | ${fmt(r.e2e)} |`);
    }
    console.log('\nprobe tiers — same fixtures, corner asks (sparse-eligible shape)');
    console.log('| fixture | cold full | cold sparse (fresh revision) | sparse, warm decode | warm (memo) | sidecar hit |');
    console.log('|---|---:|---:|---:|---:|---:|');
    for (const r of tierRows) {
      const sc = r.sidecar < 0 ? '—' : fmt(r.sidecar);
      console.log(`| ${r.name} | ${fmt(r.coldFull)} | ${fmt(r.coldSparse)} | ${fmt(r.warmDecodeSparse)} | ${fmt(r.warm)} | ${sc} |`);
    }
    console.log(`\ncounters: ${JSON.stringify(probeCacheInfo())}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
