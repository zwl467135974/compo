/**
 * Four-corner free distortion (Ctrl-drag a transform-box corner) — a port of
 * Compositor's DistortWarp (MIT, robbietilton/Compositor): the layer's four
 * corners move independently; on commit the pixels (and mask) are resampled
 * so their corners land on the dragged shape, leaving an ordinary
 * axis-aligned layer over the shape's whole-pixel bounds. A convex shape
 * warps through an exact perspective (homography); a folded one — a corner
 * dragged past its neighbours — warps as two triangles meeting along the
 * diagonal, each carried by its own affine map.
 */
import type { DocumentModel } from './document.js';

export type Pt = { x: number; y: number };

/** Handle order: top-left, top-right, bottom-right, bottom-left. */
export function isUsableCorners(c: Pt[]): boolean {
  if (c.length !== 4 || !c.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e6 && Math.abs(p.y) <= 1e6)) return false;
  return Math.abs(triArea(c[0], c[1], c[2])) > 0.01 && Math.abs(triArea(c[0], c[2], c[3])) > 0.01;
}

function triArea(a: Pt, b: Pt, c: Pt): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** A shape a perspective warp can take: convex, wound either way. */
export function isConvexCorners(c: Pt[]): boolean {
  if (!isUsableCorners(c)) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i];
    const b = c[(i + 1) % 4];
    const d = c[(i + 2) % 4];
    const cross = (b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x);
    if (Math.abs(cross) <= 0.01) return false;
    if (sign === 0) sign = cross < 0 ? -1 : 1;
    else if ((cross < 0) !== (sign < 0)) return false;
  }
  return true;
}

/** 3×3 matrix as rows; multiplies as homogeneous coordinates. */
type Mat3 = [number, number, number, number, number, number, number, number, number];

function mul3(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as unknown as Mat3;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return o;
}

function invert3(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = c * h - b * i;
  const C = b * f - c * e;
  const D = f * g - d * i;
  const E = a * i - c * g;
  const F = c * d - a * f;
  const G = d * h - e * g;
  const H = b * g - a * h;
  const I = a * e - b * d;
  const det = a * A + b * D + c * G;
  if (Math.abs(det) < 1e-12) return null;
  return [A / det, B / det, C / det, D / det, E / det, F / det, G / det, H / det, I / det];
}

/** Forward homography taking the unit square (corner order) onto `c`
 *  (Compositor's homography(): solve for the projective g,h, then a..e). */
export function homography(c: Pt[]): Mat3 {
  const sx = c[0].x - c[1].x + c[2].x - c[3].x;
  const sy = c[0].y - c[1].y + c[2].y - c[3].y;
  let g = 0;
  let h = 0;
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) {
    const dx1 = c[1].x - c[2].x;
    const dx2 = c[3].x - c[2].x;
    const dy1 = c[1].y - c[2].y;
    const dy2 = c[3].y - c[2].y;
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) > 1e-12) {
      g = (sx * dy2 - dx2 * sy) / den;
      h = (dx1 * sy - sx * dy1) / den;
    }
  }
  const a = c[1].x - c[0].x + g * c[1].x;
  const b = c[3].x - c[0].x + h * c[3].x;
  const d = c[1].y - c[0].y + g * c[1].y;
  const e = c[3].y - c[0].y + h * c[3].y;
  return [a, b, c[0].x, d, e, c[0].y, g, h, 1];
}

/** Affine map taking three source points onto three targets, as
 *  [x-coeffs..., y-coeffs...]: x' = m0·x + m1·y + m2; y' = m3·x + m4·y + m5
 *  (Compositor's affine(from:to:), CG semantics repacked row-wise). Null when
 *  degenerate. */
export function affineFrom3(src: [Pt, Pt, Pt], dst: [Pt, Pt, Pt]): [number, number, number, number, number, number] | null {
  const ux = src[1].x - src[0].x;
  const uy = src[1].y - src[0].y;
  const vx = src[2].x - src[0].x;
  const vy = src[2].y - src[0].y;
  const uux = dst[1].x - dst[0].x;
  const uuy = dst[1].y - dst[0].y;
  const vvx = dst[2].x - dst[0].x;
  const vvy = dst[2].y - dst[0].y;
  const det = ux * vy - vx * uy;
  if (Math.abs(det) < 1e-9) return null;
  const a = (uux * vy - vvx * uy) / det;
  const c = (vvx * ux - uux * vx) / det;
  const b = (uuy * vy - vvy * uy) / det;
  const d = (vvy * ux - uuy * vx) / det;
  return [a, c, dst[0].x - (a * src[0].x + c * src[0].y), b, d, dst[0].y - (b * src[0].x + d * src[0].y)];
}

function apply3(m: Mat3, x: number, y: number): Pt {
  const w = m[6] * x + m[7] * y + m[8];
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}

/** Bilinear sample of straight-alpha RGBA at continuous coord (px, py) where
 *  pixel (i, j) has its center at (i+0.5, j+0.5); outside → transparent. */
function sampleBilinear(src: Uint8ClampedArray, sw: number, sh: number, px: number, py: number, out: Uint8ClampedArray, di: number): void {
  const gx = px - 0.5;
  const gy = py - 0.5;
  if (gx < -0.5 || gy < -0.5 || gx > sw - 0.5 || gy > sh - 0.5) {
    out[di] = 0; out[di + 1] = 0; out[di + 2] = 0; out[di + 3] = 0;
    return;
  }
  const cx = Math.min(sw - 1, Math.max(0, gx));
  const cy = Math.min(sh - 1, Math.max(0, gy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(sw - 1, x0 + 1);
  const y1 = Math.min(sh - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  for (let ch = 0; ch < 4; ch++) {
    const a00 = src[(y0 * sw + x0) * 4 + ch];
    const a10 = src[(y0 * sw + x1) * 4 + ch];
    const a01 = src[(y1 * sw + x0) * 4 + ch];
    const a11 = src[(y1 * sw + x1) * 4 + ch];
    out[di + ch] = (a00 * (1 - fx) + a10 * fx) * (1 - fy) + (a01 * (1 - fx) + a11 * fx) * fy;
  }
}

/** Where each corner of the image's own pixels lands: a flipped layer shows
 *  its pixels mirrored, so they go to the opposite corners of the shape. */
export function imageCorners(c: Pt[], flipX: boolean, flipY: boolean): [Pt, Pt, Pt, Pt] {
  const pick = (x: number, y: number): Pt => {
    const u = flipX ? 1 - x : x;
    const v = flipY ? 1 - y : y;
    return c[[0, 1, 3, 2][v * 2 + u]];
  };
  return [pick(0, 0), pick(1, 0), pick(1, 1), pick(0, 1)];
}

export interface WarpedPixels {
  rgba: Uint8ClampedArray<ArrayBuffer>;
  /** doc-space placement of the warped raster */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `src` (natural-size pixels) resampled so its corners land on `corners`
 *  (doc space, handle order). Whole-pixel bounds of the shape; convex →
 *  exact perspective, folded → two triangles along the TL-BR diagonal. */
export function warpPixels(
  src: Uint8ClampedArray<ArrayBufferLike>,
  sw: number,
  sh: number,
  corners: Pt[],
  flipX = false,
  flipY = false,
): WarpedPixels | null {
  if (!isUsableCorners(corners)) return null;
  const minX = Math.floor(Math.min(...corners.map((p) => p.x)));
  const minY = Math.floor(Math.min(...corners.map((p) => p.y)));
  const maxX = Math.ceil(Math.max(...corners.map((p) => p.x)));
  const maxY = Math.ceil(Math.max(...corners.map((p) => p.y)));
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  const out = new Uint8ClampedArray(w * h * 4);
  const target = imageCorners(corners, flipX, flipY); // TL, TR, BR, BL of the pixels

  const convex = isConvexCorners(corners);
  let inv: Mat3 | null = null;
  if (convex) {
    // perspective: forward maps unit square → pixel corners; invert to sample
    inv = invert3(homography(target));
  }
  // folded halves: (TL,TR,BR) and (TL,BR,BL), source in pixel coordinates
  const srcC: [Pt, Pt, Pt, Pt] = [
    { x: 0, y: 0 }, { x: sw, y: 0 }, { x: sw, y: sh }, { x: 0, y: sh },
  ];
  const halves: Array<[[Pt, Pt, Pt], [Pt, Pt, Pt]]> = [
    [[srcC[0], srcC[1], srcC[2]], [target[0], target[1], target[2]]],
    [[srcC[0], srcC[2], srcC[3]], [target[0], target[2], target[3]]],
  ];
  // affines map TARGET doc points back onto source pixels (sampling needs
  // the inverse of source→target)
  const affines = halves.map(([from, to]) => affineFrom3(to, from));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = minX + x + 0.5;
      const dy = minY + y + 0.5;
      const di = (y * w + x) * 4;
      if (convex && inv) {
        const p = apply3(inv, dx, dy);
        // inv maps doc point → unit square → pixel scale
        sampleBilinear(src, sw, sh, p.x * sw, p.y * sh, out, di);
      } else {
        // point-in-triangle, first half wins the shared diagonal
        let done = false;
        for (let t = 0; t < 2 && !done; t++) {
          const [a, b, c] = halves[t][1];
          const d1 = triArea(a, b, { x: dx, y: dy });
          const d2 = triArea(b, c, { x: dx, y: dy });
          const d3 = triArea(c, a, { x: dx, y: dy });
          const neg = d1 < 0 || d2 < 0 || d3 < 0;
          const pos = d1 > 0 || d2 > 0 || d3 > 0;
          if (neg && pos) continue;
          const m = affines[t];
          if (!m) continue;
          sampleBilinear(src, sw, sh, m[0] * dx + m[1] * dy + m[2], m[3] * dx + m[4] * dy + m[5], out, di);
          done = true;
        }
        if (!done) {
          out[di] = 0; out[di + 1] = 0; out[di + 2] = 0; out[di + 3] = 0;
        }
      }
    }
  }
  return { rgba: out, x: minX, y: minY, w, h };
}

/** Camera-Raw-style geometry corrections, in the layer box's own frame
 *  (0..w × 0..h, y down): Compositor's outputCorners math with the
 *  perspective strength and the y-axis flip baked in. vertical narrows the
 *  top edge, horizontal narrows the bottom; rotate/aspect/scale/offset
 *  follow its slider ranges (-100..100, rotate -45..45). */
export interface GeometrySpec {
  vertical: number;
  horizontal: number;
  rotate: number;
  aspect: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export function geometryCorners(w: number, h: number, s: GeometrySpec): Pt[] {
  const v = (s.vertical / 100) * w * 0.18;
  const hz = (s.horizontal / 100) * h * 0.18;
  const shiftX = (s.offsetX / 100) * w * 0.15;
  const shiftY = (s.offsetY / 100) * h * 0.15;
  // Compositor computes in Core Image's y-up frame; flipping y gives the
  // top edge the vertical keystone and keeps screen orientation
  let tl: Pt = { x: -v + shiftX, y: -shiftY };
  let tr: Pt = { x: w + v + shiftX, y: -shiftY };
  let br: Pt = { x: w + hz + shiftX, y: h + shiftY };
  let bl: Pt = { x: -hz + shiftX, y: h + shiftY };
  const center: Pt = { x: w / 2 + shiftX, y: h / 2 + shiftY };
  const map = (f: (p: Pt) => Pt): void => {
    [tl, tr, br, bl] = [f(tl), f(tr), f(br), f(bl)];
  };
  const radians = (s.rotate * Math.PI) / 180; // positive = clockwise on screen, like the transform tool
  const cos = Math.cos(radians), sin = Math.sin(radians);
  map((p) => {
    const dx = p.x - center.x, dy = p.y - center.y;
    return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
  });
  const aspectScale = 1 + s.aspect / 200;
  if (aspectScale !== 1) {
    map((p) => ({ x: center.x + (p.x - center.x) * aspectScale, y: center.y + (p.y - center.y) / aspectScale }));
  }
  const zoom = 1 + s.scale / 100;
  if (zoom !== 1) {
    map((p) => ({ x: center.x + (p.x - center.x) * zoom, y: center.y + (p.y - center.y) * zoom }));
  }
  return [tl, tr, br, bl];
}

/** Commits a four-corner warp of the layer's pixels (and painted mask):
 *  bakes into an axis-aligned layer over the shape's bounds, one history
 *  entry under `label`. Corners are doc-space TL,TR,BR,BL. Returns false
 *  (manifest untouched) when the layer can't be warped — the caller
 *  restores its own snapshot in that case. Shared by the distort tool and
 *  the geometry dialog. */
export async function applyLayerWarp(
  doc: DocumentModel,
  layerId: string,
  corners: Pt[],
  label: string,
): Promise<boolean> {
  const layer = doc.layers.find((l) => l.id === layerId);
  const store = doc.getRaster(layerId);
  if (!layer || layer.kind !== 'image' || !layer.transform || !store) return false;
  const before = doc.snapshot();
  const t = layer.transform;
  const W = store.width;
  const H = store.height;
  const buf = new Uint8ClampedArray(W * H * 4);
  store.exportTo(buf, W);
  const warped = warpPixels(buf, W, H, corners, t.flipX === true, t.flipY === true);
  if (!warped) return false;
  // mask (when painted) follows through the same shape
  let maskDataUrl: string | null = null;
  const mp = doc.paintedMaskLayers.get(layerId);
  if (mp && layer.mask?.file) {
    const mb = new Uint8ClampedArray(mp.store.width * mp.store.height * 4);
    mp.store.exportTo(mb, mp.store.width);
    const mw = warpPixels(mb, mp.store.width, mp.store.height, corners, t.flipX === true, t.flipY === true);
    if (mw) {
      const cv = document.createElement('canvas');
      cv.width = mw.w;
      cv.height = mw.h;
      cv.getContext('2d')!.putImageData(new ImageData(mw.rgba, mw.w, mw.h), 0, 0);
      maskDataUrl = cv.toDataURL('image/png');
    }
  }
  layer.transform = { x: warped.x, y: warped.y, width: warped.w, height: warped.h };
  layer.visible = true;
  doc.pushManifestHistory(before, label);
  const cv = document.createElement('canvas');
  cv.width = warped.w;
  cv.height = warped.h;
  cv.getContext('2d')!.putImageData(new ImageData(warped.rgba, warped.w, warped.h), 0, 0);
  await doc.writeLayerPixels(layerId, cv.toDataURL('image/png'));
  if (maskDataUrl) await doc.writeMaskPixels(layerId, maskDataUrl);
  doc.live.invalidateAll();
  doc.recompose();
  doc.notify();
  return true;
}
