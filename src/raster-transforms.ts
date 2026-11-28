/**
 * The raster transforms — the ops whose whole effect on a layer is its
 * raster: pixels in (the layer's own file), pixels out (the same file, or a
 * new one beside it with the placement that follows). The pixel step of each
 * lives here, once. The op channel runs it from `src/ops.ts` and writes the
 * file; the editor's 配方… runs it from `editor/src/recipe.ts` to re-run a
 * recipe in place over the pixels the op read (the iteration list's open
 * unit, 2026-11-28). One step, so the two agree by construction.
 *
 * Dual-target: no DOM, no node — every kernel is a shared one.
 */
import type { Layer, Transform } from './types.js';

/** the ops whose recipe can be re-run in place */
export const RASTER_TRANSFORM_OPS = ['warp', 'contentAwareScale', 'contentAwareMove', 'puppetWarp', 'cleanMatte', 'applyLensProfile'] as const;
export type RasterTransformOp = (typeof RASTER_TRANSFORM_OPS)[number];

export const isRasterTransform = (op: string): op is RasterTransformOp =>
  (RASTER_TRANSFORM_OPS as readonly string[]).includes(op);

export interface RasterInput {
  /** the layer's file as the op reads it: straight RGBA at the raster's size */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  /** the layer's placement as it reads it: the raster's natural size at the
   *  origin when absent */
  transform?: Transform;
}

export interface RasterTransformOutput {
  /** the raster after the op */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  /** the placement after the op, when the op moves or resizes the raster */
  transform?: Transform;
  /** metadata the op leaves on the layer */
  puppetWarp?: NonNullable<Layer['puppetWarp']>;
  /** the layer's own file is rewritten, or the op channel writes a new one
   *  beside it (the file the op read stays where it is) */
  file: 'same' | { suffix: string };
  /** the op channel's log line */
  note: string;
  counts?: Record<string, number>;
}

type Params = Record<string, unknown>;

/** The pixel step of one raster transform over one raster, with the op's
 *  parameters as given (the other fields of the op — its name, its id,
 *  `force` — are not read). Refuses what the op refuses, in its words. */
export async function runRasterTransform(op: RasterTransformOp, input: RasterInput, params: Params): Promise<RasterTransformOutput> {
  const { pixels, width, height } = input;
  const same = (note = ''): RasterTransformOutput => ({ pixels, width, height, file: 'same', note });

  switch (op) {
    case 'cleanMatte': {
      // pixel-level matte cleanup: kills desaturated dark semi-transparent
      // residue, defringes the rest from the nearest opaque colour
      const { cleanMattePixels } = await import('./paint/clean-matte.js');
      const { killed, defringed } = cleanMattePixels(pixels, width, height, params);
      return { ...same(), counts: { killed, defringed } };
    }
    case 'applyLensProfile': {
      const { findLens, profileAt, applyLensProfileRGBA } = await import('./lensfun.js');
      const model = params.model as string;
      const maker = params.maker as string | undefined;
      const hits = findLens(model, maker);
      if (!hits.length) throw new Error(`applyLensProfile: no calibrated lens matches "${model}"`);
      const focalRows = hits[0].d ?? hits[0].v ?? hits[0].t!;
      const midFocal = (focalRows[0][0] + focalRows[focalRows.length - 1][0]) / 2;
      const focal = (params.focal as number | undefined) ?? midFocal;
      const profile = profileAt(model, focal, maker);
      if (!profile) throw new Error('applyLensProfile: interpolation failed');
      applyLensProfileRGBA(pixels, width, height, profile, (params.parts as { distortion?: boolean; tca?: boolean; vignette?: boolean } | undefined) ?? {});
      return same(`${profile.entry.m} ${profile.entry.n} @ ${focal}mm`);
    }
    case 'puppetWarp': {
      // PS Puppet Warp — the ARAP mesh deformation baked into the raster
      const pins = (params.pins ?? []) as Array<{ src: [number, number]; dst: [number, number] }>;
      if (pins.length < 1) throw new Error('puppetWarp: needs at least one pin');
      if (pins.length > 64) throw new Error('puppetWarp: at most 64 pins');
      for (let k = 0; k < pins.length; k++) {
        const p = pins[k];
        if (!Number.isFinite(p?.src?.[0]) || !Number.isFinite(p?.src?.[1]) || !Number.isFinite(p?.dst?.[0]) || !Number.isFinite(p?.dst?.[1]))
          throw new Error(`puppetWarp: pins[${k}] needs finite src [x,y] and dst [x,y]`);
      }
      const { buildPuppetMesh } = await import('./paint/puppet-mesh.js');
      const { PuppetSolver } = await import('./paint/puppet-solve.js');
      const nw = width, nh = height;
      // coverage: alpha > ~5%
      const coverage = new Uint8Array(nw * nh);
      for (let i = 0; i < nw * nh; i++) coverage[i] = pixels[i * 4 + 3] > 12 ? 255 : 0;
      const density = (params.density ?? 'normal') as 'fewer' | 'normal' | 'more';
      const expansion = (params.expansion ?? 2) as number;
      const mesh = buildPuppetMesh(coverage, nw, nh, { density, expansion });
      if (!mesh.verts.length) throw new Error('puppetWarp: no opaque region to deform');
      const pinSrc = pins.map((p) => [p.src[0], p.src[1]] as [number, number]);
      const pinDst = pins.map((p) => [p.dst[0], p.dst[1]] as [number, number]);
      const mode = (params.mode ?? 'normal') as 'rigid' | 'normal' | 'distort';
      const solver = new PuppetSolver(mesh, pinSrc);
      const deformed = solver.solve(pinDst, mode, 40);
      // triangle rasterization: for each deformed triangle, scan-line fill,
      // barycentric sample the source triangle (the same vertex indices at
      // the REST-pose positions)
      const out = new Uint8ClampedArray(pixels.length); // start transparent — old pixels outside the deformed mesh vacate
      for (let t = 0; t < mesh.tris.length; t++) {
        const [i0, i1, i2] = mesh.tris[t];
        const src3 = [mesh.verts[i0], mesh.verts[i1], mesh.verts[i2]];
        const dst3 = [deformed[i0], deformed[i1], deformed[i2]];
        // bounding box of the deformed triangle, clamped to the raster
        const minX = Math.max(0, Math.floor(Math.min(dst3[0][0], dst3[1][0], dst3[2][0])));
        const maxX = Math.min(nw - 1, Math.ceil(Math.max(dst3[0][0], dst3[1][0], dst3[2][0])));
        const minY = Math.max(0, Math.floor(Math.min(dst3[0][1], dst3[1][1], dst3[2][1])));
        const maxY = Math.min(nh - 1, Math.ceil(Math.max(dst3[0][1], dst3[1][1], dst3[2][1])));
        const det = (dst3[1][0] - dst3[0][0]) * (dst3[2][1] - dst3[0][1]) - (dst3[2][0] - dst3[0][0]) * (dst3[1][1] - dst3[0][1]);
        if (Math.abs(det) < 1e-12) continue;
        for (let y = minY; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5, py = y + 0.5;
            const l1 = ((px - dst3[0][0]) * (dst3[2][1] - dst3[0][1]) - (dst3[2][0] - dst3[0][0]) * (py - dst3[0][1])) / det;
            const l2 = ((dst3[1][0] - dst3[0][0]) * (py - dst3[0][1]) - (px - dst3[0][0]) * (dst3[1][1] - dst3[0][1])) / det;
            const l0 = 1 - l1 - l2;
            if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
            // rest-pose position (barycentric in the source triangle)
            const sx = l0 * src3[0][0] + l1 * src3[1][0] + l2 * src3[2][0];
            const sy = l0 * src3[0][1] + l1 * src3[1][1] + l2 * src3[2][1];
            if (sx < 0 || sy < 0 || sx >= nw || sy >= nh) continue;
            const si = (Math.floor(sy) * nw + Math.floor(sx)) * 4;
            const di = (y * nw + x) * 4;
            out[di] = pixels[si];
            out[di + 1] = pixels[si + 1];
            out[di + 2] = pixels[si + 2];
            out[di + 3] = pixels[si + 3];
          }
        }
      }
      return {
        pixels: out, width: nw, height: nh, file: 'same', note: '',
        // the metadata rides the layer
        puppetWarp: { pins: pins.map((p) => ({ src: p.src, dst: p.dst })), mode, density, expansion },
      };
    }
    case 'contentAwareMove': {
      // PS's Content-Aware Move: the region's pixels paste at the destination
      // and the source hole content-aware fills — the fill runs BEFORE the
      // paste, so it never samples the moved object. Layer-pixel coordinates.
      const { x: rx, y: ry, w: rw, h: rh } = params.region as { x: number; y: number; w: number; h: number };
      const to = params.to as { x: number; y: number };
      for (const [k, v] of [['region.x', rx], ['region.y', ry], ['region.w', rw], ['region.h', rh], ['to.x', to.x], ['to.y', to.y]] as const) {
        if (!Number.isInteger(v)) throw new Error(`contentAwareMove: ${k} must be an integer (got ${v})`);
      }
      if (rw < 1 || rh < 1 || rx < 0 || ry < 0 || rx + rw > width || ry + rh > height) {
        throw new Error(`contentAwareMove: region must sit fully inside the ${width}×${height} raster`);
      }
      // 1. the source block travels
      const block = new Uint8ClampedArray(rw * rh * 4);
      for (let y = 0; y < rh; y++) {
        for (let x = 0; x < rw; x++) {
          const bi = (y * rw + x) * 4;
          const si = ((ry + y) * width + rx + x) * 4;
          block[bi] = pixels[si]; block[bi + 1] = pixels[si + 1]; block[bi + 2] = pixels[si + 2]; block[bi + 3] = pixels[si + 3];
        }
      }
      // 2. the hole content-aware fills from the original surroundings
      const hole = new Uint8Array(width * height);
      for (let y = ry; y < ry + rh; y++) {
        for (let x = rx; x < rx + rw; x++) hole[y * width + x] = 255;
      }
      const { patchFill } = await import('../editor/src/patchfill.js');
      if (!patchFill(pixels, width, height, hole, (params.seed as number | undefined) ?? 7)) {
        throw new Error('contentAwareMove: the fill found no sources (region covers everything?)');
      }
      // 3. the block pastes at the destination, clipped at the raster
      const tx = to.x, ty = to.y;
      for (let y = 0; y < rh; y++) {
        const dy = ty + y;
        if (dy < 0 || dy >= height) continue;
        for (let x = 0; x < rw; x++) {
          const dx = tx + x;
          if (dx < 0 || dx >= width) continue;
          const bi = (y * rw + x) * 4;
          const di = (dy * width + dx) * 4;
          pixels[di] = block[bi]; pixels[di + 1] = block[bi + 1]; pixels[di + 2] = block[bi + 2]; pixels[di + 3] = block[bi + 3];
        }
      }
      return { pixels, width, height, file: { suffix: '.moved.png' }, note: '' };
    }
    case 'warp': {
      // four-corner free distortion (the editor's Ctrl-drag transform-box
      // corner runs the same kernel)
      const corners = (params.corners ?? []) as Array<{ x: number; y: number }>;
      if (corners.length !== 4) throw new Error('warp: needs exactly 4 corners (TL, TR, BR, BL)');
      const t = input.transform ?? {};
      const x0 = t.x ?? 0, y0 = t.y ?? 0;
      const target = corners.map((c) => ({ x: c.x - x0, y: c.y - y0 }));
      const { warpPixels } = await import('../editor/src/distort.js');
      const warped = warpPixels(pixels, width, height, target, t.flipX === true, t.flipY === true);
      if (!warped) throw new Error('warp: corners are degenerate (zero area or non-finite)');
      const transform = { x: x0 + warped.x, y: y0 + warped.y, width: warped.w, height: warped.h };
      return {
        pixels: warped.rgba, width: warped.w, height: warped.h, transform, file: { suffix: '.warped.png' },
        note: `resampled to ${warped.w}×${warped.h} at (${x0 + warped.x}, ${y0 + warped.y})`,
      };
    }
    case 'contentAwareScale': {
      // seam carving (Avidan-Shamir): low-energy seams removed/duplicated to
      // reach the target size — the placed scale resets (the new pixels ARE
      // the natural size at the same x/y)
      for (const [k, v] of [['width', params.width], ['height', params.height]] as const) {
        if (!Number.isInteger(v) || (v as number) < 2 || (v as number) > 30000) throw new Error(`contentAwareScale: ${k} must be an integer in [2, 30000]`);
        const cur = k === 'width' ? width : height;
        if (Math.abs((v as number) - cur) > cur * 2) throw new Error(`contentAwareScale: ${k} ${v} is beyond 2x of the current ${cur} — the carving quality collapses past that`);
      }
      const { contentAwareScaleRGBA } = await import('./cas.js');
      const out = contentAwareScaleRGBA(pixels, width, height, params.width as number, params.height as number);
      const t = input.transform ?? {};
      return {
        pixels: out.data, width: out.width, height: out.height,
        transform: { x: t.x ?? 0, y: t.y ?? 0, width: out.width, height: out.height },
        file: { suffix: '.cas.png' }, note: '',
      };
    }
  }
}
