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
  const tierRows: Array<{ name: string; coldFull: number; coldSparse: number; warm: number; sidecar: number }> = [];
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
        coldFull, coldSparse, warm, sidecar,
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
    const fmt = (v: number): string => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
    console.log(`\nprobe bench — median of ${runs}, ${W}×${H}, ${LAYERS} layers (warm process, warm asset cache)`);
    console.log('| fixture | load | decode | compose | readout | probe e2e (full render) |');
    console.log('|---|---:|---:|---:|---:|---:|');
    for (const r of rows) {
      console.log(`| ${r.name} | ${fmt(r.load)} | ${fmt(r.decode)} | ${fmt(r.compose)} | ${fmt(r.readout)} | ${fmt(r.e2e)} |`);
    }
    console.log('\nprobe tiers — same fixtures, corner asks (sparse-eligible shape)');
    console.log('| fixture | cold full (+sidecar write) | cold sparse | warm (memo) | sidecar hit |');
    console.log('|---|---:|---:|---:|---:|');
    for (const r of tierRows) {
      const sparse = r.coldSparse > 0 ? fmt(r.coldSparse) : '—';
      console.log(`| ${r.name} | ${fmt(r.coldFull)} | ${sparse} | ${fmt(r.warm)} | ${fmt(r.sidecar)} |`);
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
