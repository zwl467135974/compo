/**
 * A layer's local pixels → document space, resolved once: the per-point math
 * of the editor's `localToDoc` (flip, uniform scale, offset) with the layer
 * lookup and the scale taken out of the loop. `mapSelectionLocal` walks a
 * whole raster through it — until 2026-12-09 that walk asked `localToDoc` per
 * pixel, and each call searched the layer list again. Dual-target: no Node or
 * DOM imports.
 */

/** The transform a raster of `nw × nh` pixels is placed by. */
export interface LocalMapping {
  flipX: boolean;
  flipY: boolean;
  /** the raster's natural size — what a flip mirrors across */
  nw: number;
  nh: number;
  /** document pixels per raster pixel, the same on both axes */
  s: number;
  tx: number;
  ty: number;
}

/** Null when the transform scales the axes apart: such a layer is not
 *  paintable, and every one of its points maps nowhere. */
export function localMappingOf(
  t: { x?: number; y?: number; width?: number; height?: number; flipX?: boolean; flipY?: boolean } | undefined,
  nw: number,
  nh: number,
): LocalMapping | null {
  const sx = (t?.width ?? nw) / nw;
  const sy = (t?.height ?? nh) / nh;
  if (Math.abs(sx - sy) > 1e-6) return null;
  return { flipX: t?.flipX === true, flipY: t?.flipY === true, nw, nh, s: sx, tx: t?.x ?? 0, ty: t?.y ?? 0 };
}

/** One layer-local point → document space. */
export function mapPoint(m: LocalMapping, lx: number, ly: number): { x: number; y: number } {
  return {
    x: (m.flipX ? m.nw - lx : lx) * m.s + m.tx,
    y: (m.flipY ? m.nh - ly : ly) * m.s + m.ty,
  };
}

/** A rect of the layer's raster → the document rect that holds it: both
 *  corners mapped, a pixel out on every side for the rounding and the
 *  resampling at a fractional scale, and what falls outside the canvas cut
 *  off. The rect the editor repaints after a stroke's tiles change. */
export function mapRectLocal(
  m: LocalMapping,
  rect: { x: number; y: number; w: number; h: number },
  docW: number,
  docH: number,
): { x: number; y: number; w: number; h: number } {
  const a = mapPoint(m, rect.x, rect.y);
  const b = mapPoint(m, rect.x + rect.w, rect.y + rect.h);
  const x = Math.max(0, Math.floor(Math.min(a.x, b.x)) - 1);
  const y = Math.max(0, Math.floor(Math.min(a.y, b.y)) - 1);
  return {
    x,
    y,
    w: Math.max(0, Math.min(docW, Math.ceil(Math.max(a.x, b.x)) + 1) - x),
    h: Math.max(0, Math.min(docH, Math.ceil(Math.max(a.y, b.y)) + 1) - y),
  };
}

/** A document-space selection sampled into a layer's local frame — the mask
 *  a local stroke clips against: each local pixel's centre is mapped and reads
 *  the selection there; a centre that lands outside the selection's plane
 *  reads 0. The mapping is separable (x from x, y from y), so each column and
 *  each row is resolved once. */
export function mapSelectionLocal(
  sel: Uint8Array,
  docW: number,
  docH: number,
  m: LocalMapping,
  outW: number,
  outH: number,
): Uint8Array {
  const out = new Uint8Array(outW * outH);
  const col = new Int32Array(outW);
  for (let x = 0; x < outW; x++) {
    const dx = (m.flipX ? m.nw - (x + 0.5) : x + 0.5) * m.s + m.tx;
    col[x] = dx < 0 || dx >= docW ? -1 : dx | 0;
  }
  const row = new Int32Array(outH);
  for (let y = 0; y < outH; y++) {
    const dy = (m.flipY ? m.nh - (y + 0.5) : y + 0.5) * m.s + m.ty;
    row[y] = dy < 0 || dy >= docH ? -1 : dy | 0;
  }
  for (let y = 0; y < outH; y++) {
    const r = row[y];
    if (r < 0) continue;
    const from = r * docW;
    const to = y * outW;
    for (let x = 0; x < outW; x++) {
      const c = col[x];
      if (c >= 0) out[to + x] = sel[from + c];
    }
  }
  return out;
}
