/**
 * Probe: the agent's eyes. Renders in memory and returns exact pixel values
 * (points) or region statistics (mean/min/max/coverage). This is how an
 * agent verifies its work without a vision model — objective, free, exact.
 */
import { loadProject } from './loader.js';
import { renderProjectCanvas } from './render.js';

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

export interface ProbeOptions {
  points?: Array<{ x: number; y: number }>;
  regions?: Array<{ x: number; y: number; w: number; h: number }>;
  /** Deep readout: values come from the float composite — 0..1 floats with
   *  HDR above 1 (extended sRGB), alpha 0..1 — instead of the dithered
   *  8-bit view. For agents verifying HDR/precision work. */
  deep?: boolean;
}

export interface ProbeResult {
  canvas: { width: number; height: number };
  points: ProbePoint[];
  regions: ProbeRegionStats[];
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

export async function probeProject(root: string, opts: ProbeOptions): Promise<ProbeResult> {
  const project = loadProject(root);
  if (opts.deep) {
    const { renderProjectDeep } = await import('./render.js');
    const plane = await renderProjectDeep(project);
    const W = project.manifest.canvas.width, H = project.manifest.canvas.height;
    const points: ProbePoint[] = (opts.points ?? []).map((p) => {
      const x = Math.round(p.x), y = Math.round(p.y);
      if (x < 0 || y < 0 || x >= W || y >= H) {
        throw new Error(`probe point (${x}, ${y}) is outside the ${W}×${H} canvas`);
      }
      const i = (y * W + x) * 4;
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
      return statsForRegionDeep(plane, W, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
    });
    return { canvas: { width: W, height: H }, points, regions };
  }
  const canvas = await renderProjectCanvas(project);
  const { width: W, height: H } = canvas;
  const ctx = canvas.getContext('2d');
  const full = ctx.getImageData(0, 0, W, H);
  const d = full.data;
  const at = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] };
  };

  const points: ProbePoint[] = (opts.points ?? []).map((p) => {
    const x = Math.round(p.x), y = Math.round(p.y);
    if (x < 0 || y < 0 || x >= W || y >= H) {
      throw new Error(`probe point (${x}, ${y}) is outside the ${W}×${H} canvas`);
    }
    return { x, y, ...at(x, y) };
  });

  const regions: ProbeRegionStats[] = (opts.regions ?? []).map((r, i) => {
    const { x, y, w, h } = r;
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > W || y + h > H) {
      throw new Error(`probe region ${i} (${x}, ${y}, ${w}, ${h}) is outside the ${W}×${H} canvas`);
    }
    return statsForRegion(d, W, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
  });

  return { canvas: { width: W, height: H }, points, regions };
}
