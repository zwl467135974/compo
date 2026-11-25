/**
 * Probe: the agent's eyes. Renders in memory and returns exact pixel values
 * (points) or region statistics (mean/min/max/coverage). This is how an
 * agent verifies its work without a vision model — objective, free, exact.
 *
 * The render is content-keyed (probe-cache.ts): a repeated probe of an
 * unchanged document re-reads the cached composite instead of re-rendering.
 * On a cache miss, a kernel-free document whose asks fit a small region
 * composites ONLY that region (the sparse path) — every canvas-space input
 * to the 8-bit walk (transform, mask placement, blends, clip coverage) is
 * per-pixel, so a region-shifted manifest reproduces the window's pixels
 * exactly; any adjustment layer or effect (the spatial kernels) falls back
 * to the full render.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { compose, type ComposePlatform } from './compose.js';
import { composeDeep } from './deepcompose.js';
import { loadProject } from './loader.js';
import { renderProjectCanvas } from './render.js';
import { memoGet, memoPut, projectKey, probeCacheCounters, sidecarGet, sidecarPut } from './probe-cache.js';
import type { Layer, Manifest } from './types.js';

const platform: ComposePlatform = { createCanvas };
/** a region this small a fraction of the canvas isn't worth the sparse path */
const SPARSE_MAX_FRACTION = 0.5;

export interface ProbePoint { x: number; y: number; r: number; g: number; b: number; a: number }

export interface ProbeRegionStats {
  x: number; y: number; w: number; h: number;
  /** Arithmetic mean over pixels with a > 0 (transparent pixels excluded). */
  mean: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
  /** Fraction of pixels with alpha > 127. */
  coverage: number;
}

/** Subject statistics — the sprite-repair measurements an agent needs:
 *  where the opaque subject sits, where its feet are, how tall its core is.
 *  Derived from the same 8-bit composite, alpha threshold 60. */
export interface ProbeSubject {
  /** opaque-subject bounding box (inclusive), null when the canvas is empty */
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  /** centroid x of the feet band (bottom 28% of the subject, alpha-weighted)
   *  — the anchor walk/idle animations pin to */
  feetX: number;
  /** lowest opaque row (the baseline the feet stand on) */
  feetY: number;
  /** height of the rows holding ≥25% of the max row mass — overhead weapon
   *  arcs drop out, so this tracks the torso scale */
  coreHeight: number;
  /** opaque pixel count and mean luminance/saturation over the subject */
  pixels: number;
  luminance: number;
  saturation: number;
  /** subject touches the canvas edge (clipping risk) */
  edge: boolean;
}

export interface ProbeOptions {
  points?: Array<{ x: number; y: number }>;
  regions?: Array<{ x: number; y: number; w: number; h: number }>;
  /** add subject statistics (bbox / feet / core height / color) to the result */
  subject?: boolean;
  /** Deep readout: values come from the float composite — 0..1 floats with
   *  HDR above 1 (extended sRGB), alpha 0..1 — instead of the dithered
   *  8-bit view. For agents verifying HDR/precision work. */
  deep?: boolean;
}

export interface ProbeResult {
  canvas: { width: number; height: number };
  points: ProbePoint[];
  regions: ProbeRegionStats[];
  subject?: ProbeSubject;
}

function subjectStats(d: Uint8ClampedArray, W: number, H: number, alpha = 60): ProbeSubject {
  let minX = W, minY = H, maxX = -1, maxY = -1, pixels = 0;
  const rowMass = new Int32Array(H);
  let lumSum = 0, satSum = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (d[i + 3] > alpha) {
        rowMass[y]++;
        pixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (d[i + 3] > 200) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          satSum += mx > 0 ? (mx - mn) / mx : 0;
        }
      }
    }
  }
  if (maxY < 0) {
    return { bbox: null, feetX: 0, feetY: 0, coreHeight: 0, pixels: 0, luminance: 0, saturation: 0, edge: false };
  }
  const bandTop = Math.max(minY, maxY - Math.max(12, Math.round((maxY - minY) * 0.28)));
  let fx = 0, fw = 0;
  for (let y = bandTop; y <= maxY; y++) {
    for (let x = 0; x < W; x++) {
      const a = d[(y * W + x) * 4 + 3];
      if (a > alpha) { fx += x * a; fw += a; }
    }
  }
  let maxRow = 0;
  for (let y = 0; y < H; y++) maxRow = Math.max(maxRow, rowMass[y]);
  let cTop = -1, cBot = -1;
  for (let y = minY; y <= maxY; y++) {
    if (rowMass[y] >= maxRow * 0.25) { if (cTop < 0) cTop = y; cBot = y; }
  }
  const solid = pixels || 1;
  return {
    bbox: { x0: minX, y0: minY, x1: maxX, y1: maxY },
    feetX: Math.round((fw ? fx / fw : (minX + maxX) / 2) * 10) / 10,
    feetY: maxY,
    coreHeight: cBot >= cTop ? cBot - cTop + 1 : maxY - minY + 1,
    pixels,
    luminance: Math.round((lumSum / solid) * 10) / 10,
    saturation: Math.round((satSum / solid) * 1000) / 1000,
    edge: minX <= 1 || minY <= 1 || maxX >= W - 2 || maxY >= H - 2,
  };
}

function statsForRegion(
  d: Uint8ClampedArray, W: number, region: { x: number; y: number; w: number; h: number },
): ProbeRegionStats {
  const { x, y, w, h } = region;
  const min: [number, number, number] = [255, 255, 255];
  const max: [number, number, number] = [0, 0, 0];
  const sum: [number, number, number] = [0, 0, 0];
  let counted = 0, covered = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * W + xx) * 4;
      if (d[i + 3] > 127) {
        covered++;
        for (let ch = 0; ch < 3; ch++) {
          const v = d[i + ch];
          sum[ch] += v;
          if (v < min[ch]) min[ch] = v;
          if (v > max[ch]) max[ch] = v;
        }
        counted++;
      }
    }
  }
  return {
    x, y, w, h,
    mean: counted ? [sum[0] / counted, sum[1] / counted, sum[2] / counted] : [0, 0, 0],
    min, max,
    coverage: (w * h) === 0 ? 0 : covered / (w * h),
  };
}

function round5(v: number): number {
  return Math.round(v * 1e5) / 1e5;
}

/** Region statistics over the float plane (straight color 0..1, HDR > 1). */
function statsForRegionDeep(
  plane: Float32Array, W: number, region: { x: number; y: number; w: number; h: number },
): ProbeRegionStats {
  const { x, y, w, h } = region;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const sum: [number, number, number] = [0, 0, 0];
  let counted = 0, covered = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * W + xx) * 4;
      if (plane[i + 3] > 0.5) {
        covered++;
        const a = plane[i + 3];
        for (let ch = 0; ch < 3; ch++) {
          const v = a > 0 ? plane[i + ch] / a : 0;
          sum[ch] += v;
          if (v < min[ch]) min[ch] = v;
          if (v > max[ch]) max[ch] = v;
        }
        counted++;
      }
    }
  }
  return {
    x, y, w, h,
    mean: counted ? [round5(sum[0] / counted), round5(sum[1] / counted), round5(sum[2] / counted)] : [0, 0, 0],
    min: counted ? [round5(min[0]), round5(min[1]), round5(min[2])] : [0, 0, 0],
    max: counted ? [round5(max[0]), round5(max[1]), round5(max[2])] : [0, 0, 0],
    coverage: (w * h) === 0 ? 0 : covered / (w * h),
  };
}

/** An ask rect (validated, integer, canvas coordinates). */
interface Region { x: number; y: number; w: number; h: number }

/** Whether a region-shifted compose reproduces the window's pixels exactly.
 *  Every canvas-space input to the 8-bit walk (transform, mask placement,
 *  blends, clip coverage, mask luma) is per-pixel; the exceptions are the
 *  spatial kernels — an adjustment reads the backdrop around it (blur
 *  context), an effect's reach crosses the region edge, a folder mask
 *  stretches to the CANVAS bounds (canvas-relative scaling, not
 *  shift-invariant), and a painted spot channel overprints at DOCUMENT
 *  coordinates in compose(). */
export function regionShiftExact(manifest: Manifest): boolean {
  for (const l of manifest.layers) {
    if (l.kind === 'adjustment') return false;
    // a solid covers whatever canvas it is composed into, and its mask keeps
    // its own placement — a region render would move the colour, not the mask
    if (l.kind === 'solid') return false;
    if (l.effects) return false;
    if (l.isGroup === true && l.mask?.enabled) return false;
  }
  if (manifest.spotChannels?.some((sp) => sp.color)) return false;
  return true;
}

/** The probe's asks reduced to one bounding region, or null when the full
 *  render is the right shape (subject statistics, no asks, asks covering
 *  half the canvas or more, or any spatial kernel in the stack). Asks are
 *  NOT validated here — out-of-canvas asks just fall out of the clamped
 *  bbox and throw in the mapping step below, exactly as they always did. */
function sparseRegion(
  manifest: Manifest, W: number, H: number, subject: boolean,
  points: Array<{ x: number; y: number }>, regions: Array<{ x: number; y: number; w: number; h: number }>,
): Region | null {
  if (subject || (!points.length && !regions.length)) return null;
  if (!regionShiftExact(manifest)) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    const x = Math.round(p.x), y = Math.round(p.y);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  for (const r of regions) {
    x0 = Math.min(x0, Math.floor(r.x)); y0 = Math.min(y0, Math.floor(r.y));
    x1 = Math.max(x1, Math.ceil(r.x + r.w) - 1); y1 = Math.max(y1, Math.ceil(r.y + r.h) - 1);
  }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0);
  x1 = Math.min(W - 1, x1); y1 = Math.min(H - 1, y1);
  if (x1 < x0 || y1 < y0) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if ((w * h) / (W * H) > SPARSE_MAX_FRACTION) return null;
  return { x: x0, y: y0, w, h };
}

/** Region-shifted manifest: the same layer stack drawn into a region-sized
 *  canvas. The two canvas-space placements (transform, unlinked-mask
 *  placement) shift; blends, clip coverage, mask luma and group isolation
 *  are per-pixel math and need no shift. A layer with no transform sits at
 *  the document origin implicitly — the shift materializes one. */
export function shiftLayer(layer: Layer, rx: number, ry: number): Layer {
  const out = { ...layer };
  out.transform = { ...(out.transform ?? {}), x: (out.transform?.x ?? 0) - rx, y: (out.transform?.y ?? 0) - ry };
  if (out.mask?.maskPlacement) {
    out.mask = { ...out.mask, maskPlacement: { ...out.mask.maskPlacement, x: out.mask.maskPlacement.x - rx, y: out.mask.maskPlacement.y - ry } };
  }
  return out;
}

export async function probeProject(root: string, opts: ProbeOptions): Promise<ProbeResult> {
  const raw = (() => {
    try { return readFileSync(join(root, 'manifest.json')); } catch { return null; }
  })();
  const key = raw ? projectKey(root, raw) : null;
  const entry = key ? memoGet(root, key) : undefined;

  // nothing asked: today's code rendered anyway; the dims are known without it
  if (!opts.subject && !opts.points?.length && !opts.regions?.length) {
    const w = entry?.width ?? (raw ? (JSON.parse(raw.toString('utf8')) as Manifest).canvas.width : 0);
    const h = entry?.height ?? (raw ? (JSON.parse(raw.toString('utf8')) as Manifest).canvas.height : 0);
    if (w > 0 && h > 0) return { canvas: { width: w, height: h }, points: [], regions: [] };
  }

  if (opts.deep) {
    let plane = entry?.plane;
    let W: number, H: number;
    let region: Region | null = null;
    if (plane && entry) {
      probeCacheCounters.memoHits++;
      W = entry.width; H = entry.height;
    } else {
      const project = loadProject(root);
      W = project.manifest.canvas.width; H = project.manifest.canvas.height;
      // the region FIRST (it drives the row-ranged asset decodes): the float
      // walk is document-space per-pixel everywhere except the
      // canvas-relative geometry the refusal set already covers (adjustment
      // masks, vignette centers, folder-mask stretch) — the same region
      // shift as the 8-bit path is exact here too
      region = sparseRegion(project.manifest, W, H, false, opts.points ?? [], opts.regions ?? []);
      const { preloadAssetsDeep } = await import('./render.js');
      let rowRanges: Map<string, { rowStart: number; rowEnd: number }> | undefined;
      if (region) {
        // map the region's doc rows into each 16-bit PNG's asset rows
        // (through the layer transform; the union over layers using the file)
        rowRanges = new Map();
        const { pngInfo } = await import('./png16.js');
        for (const l of project.manifest.layers) {
          if (l.kind !== 'image' || !l.imageFile || !l.imageFile.toLowerCase().endsWith('.png')) continue;
          const abs = join(root, l.imageFile);
          const info = pngInfo(new Uint8Array(readFileSync(abs)));
          if (!info || info.bitDepth !== 16) continue;
          const vh = info.height;
          const t = l.transform;
          const ty = t?.y ?? 0;
          const th = t?.height ?? vh;
          const sy = th / vh;
          const a0 = Math.max(0, Math.floor((region.y - ty) / sy));
          const a1 = Math.min(vh, Math.ceil((region.y + region.h - ty) / sy));
          if (a1 <= a0) continue;
          const prev = rowRanges.get(l.imageFile);
          if (prev) {
            prev.rowStart = Math.min(prev.rowStart, a0);
            prev.rowEnd = Math.max(prev.rowEnd, a1);
          } else {
            rowRanges.set(l.imageFile, { rowStart: a0, rowEnd: Math.max(a1, a0 + 1) });
          }
        }
      }
      const { assets, deepAssets } = await preloadAssetsDeep(project, rowRanges);
      if (region) {
        const rgn = region; // narrowed once — the map callback runs later
        const sub: Manifest = {
          ...project.manifest,
          canvas: { ...project.manifest.canvas, width: rgn.w, height: rgn.h },
          layers: project.manifest.layers.map((l) => shiftLayer(l, rgn.x, rgn.y)),
        };
        plane = composeDeep(sub, assets, deepAssets, platform);
        probeCacheCounters.sparseRenders++;
      } else {
        const { renderProjectDeep } = await import('./render.js');
        plane = await renderProjectDeep(project);
        if (key) memoPut(root, { key, width: W, height: H, bytes: plane.byteLength, plane });
      }
    }
    const rw = region?.w ?? W;
    const rx = region?.x ?? 0, ry = region?.y ?? 0;
    const points: ProbePoint[] = (opts.points ?? []).map((p) => {
      const x = Math.round(p.x), y = Math.round(p.y);
      if (x < 0 || y < 0 || x >= W || y >= H) {
        throw new Error(`probe point (${x}, ${y}) is outside the ${W}×${H} canvas`);
      }
      const i = ((y - ry) * rw + (x - rx)) * 4;
      const a = plane[i + 3];
      return {
        x, y,
        r: round5(a > 0 ? plane[i] / a : 0),
        g: round5(a > 0 ? plane[i + 1] / a : 0),
        b: round5(a > 0 ? plane[i + 2] / a : 0),
        a: round5(a),
      };
    });
    const regions: ProbeRegionStats[] = (opts.regions ?? []).map((r, i) => {
      const { x, y, w, h } = r;
      if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > W || y + h > H) {
        throw new Error(`probe region ${i} (${x}, ${y}, ${w}, ${h}) is outside the ${W}×${H} canvas`);
      }
      const stats = statsForRegionDeep(plane, rw, {
        x: Math.round(x) - rx, y: Math.round(y) - ry, w: Math.round(w), h: Math.round(h),
      });
      // the result echoes the ASK's coordinates, not the sparse canvas's
      return region ? { ...stats, x: Math.round(x), y: Math.round(y) } : stats;
    });
    return { canvas: { width: W, height: H }, points, regions };
  }

  let canvas: Canvas | null = entry?.canvas ?? null;
  let W: number, H: number;
  let region: Region | null = null;
  if (canvas && entry) {
    probeCacheCounters.memoHits++;
    W = entry.width; H = entry.height;
  } else {
    const fromDisk = key ? await sidecarGet(root, key) : null;
    if (fromDisk) {
      probeCacheCounters.sidecarHits++;
      canvas = fromDisk;
      W = canvas.width; H = canvas.height;
      if (key) memoPut(root, { key, width: W, height: H, bytes: W * H * 4, canvas });
    } else {
      const project = loadProject(root);
      W = project.manifest.canvas.width;
      H = project.manifest.canvas.height;
      const { preloadAssetsDeep } = await import('./render.js');
      const { assets, deepAssets } = await preloadAssetsDeep(project);
      region = deepAssets.size === 0
        ? sparseRegion(project.manifest, W, H, opts.subject === true, opts.points ?? [], opts.regions ?? [])
        : null; // deep documents render through the float walk, not compose()
      if (region) {
        const rgn = region; // narrowed once — the map callback runs later
        const sub: Manifest = {
          ...project.manifest,
          canvas: { ...project.manifest.canvas, width: rgn.w, height: rgn.h },
          layers: project.manifest.layers.map((l) => shiftLayer(l, rgn.x, rgn.y)),
        };
        canvas = compose(sub, assets, platform) as Canvas;
        probeCacheCounters.sparseRenders++;
      } else {
        canvas = await renderProjectCanvas(project);
        probeCacheCounters.fullRenders++;
        if (key) {
          memoPut(root, { key, width: W, height: H, bytes: W * H * 4, canvas });
          sidecarPut(key, canvas);
        }
      }
    }
  }

  // region-space reads: the sparse canvas holds [region.x, region.y] onward
  const rw = region?.w ?? W;
  const ctx = canvas.getContext('2d');
  const full = ctx.getImageData(0, 0, rw, region?.h ?? H);
  const d = full.data;
  const at = (x: number, y: number) => {
    const i = (y * rw + x) * 4;
    return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] };
  };

  const subject = opts.subject && !region ? subjectStats(d, W, H) : undefined;

  const points: ProbePoint[] = (opts.points ?? []).map((p) => {
    const x = Math.round(p.x), y = Math.round(p.y);
    if (x < 0 || y < 0 || x >= W || y >= H) {
      throw new Error(`probe point (${x}, ${y}) is outside the ${W}×${H} canvas`);
    }
    return { x, y, ...at(x - (region?.x ?? 0), y - (region?.y ?? 0)) };
  });

  const regions: ProbeRegionStats[] = (opts.regions ?? []).map((r, i) => {
    const { x, y, w, h } = r;
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > W || y + h > H) {
      throw new Error(`probe region ${i} (${x}, ${y}, ${w}, ${h}) is outside the ${W}×${H} canvas`);
    }
    const stats = statsForRegion(d, rw, {
      x: Math.round(x) - (region?.x ?? 0), y: Math.round(y) - (region?.y ?? 0),
      w: Math.round(w), h: Math.round(h),
    });
    // the result echoes the ASK's coordinates, not the sparse canvas's
    return region ? { ...stats, x: Math.round(x), y: Math.round(y) } : stats;
  });

  return { canvas: { width: W, height: H }, points, regions, subject };
}
