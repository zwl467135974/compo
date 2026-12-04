/**
 * Free-transform geometry, pure: which gesture a press starts on the box (a
 * corner handle, the rotate zone just outside a corner, or a move), the way
 * the rotate pointer faces, and what the HUD beside the pointer says. Points
 * are screen space in CSS px; the box is its four corners, TL, TR, BL, BR.
 * The rules are Compositor's (`TransformOverlayGeometry.hit`,
 * `TransformDrag.updated`): outside the box a press rotates only within
 * `ROTATION_REACH` of a corner and moves elsewhere, a drag lands on whole
 * degrees, Shift steps the rotation by 15°.
 */
export interface Pt {
  x: number;
  y: number;
}

export type TransformHit = { kind: 'resize'; index: number } | { kind: 'rotate' } | { kind: 'move' } | null;

/** Screen px around a corner handle. */
export const HANDLE_REACH = 10;
/** How far past a corner, outside the box, a press rotates rather than moves. */
export const ROTATION_REACH = 26;

/** The corners of a box as the tools give them — TL, TR, BL, BR — in an order
 *  that walks round the sides. (An outline drawn in the given order crossed
 *  the box twice and drew no sides: the transform box showed as a bow-tie.) */
export const BOX_RING = [0, 1, 3, 2] as const;

/** Whether `p` lies in the convex polygon `ring` (either winding). */
function inPolygon(ring: Pt[], p: Pt): boolean {
  let sign = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (cross === 0) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Whether `p` lies in the box: its corners as the tools give them, read round the sides (`BOX_RING`). */
export function insideQuad(corners: Pt[], p: Pt): boolean {
  return inPolygon(BOX_RING.map((k) => corners[k]), p);
}

/** The gesture a press at `p` starts on the box: a corner scales (the
 *  handle's index), just outside a corner rotates, the box itself — and the
 *  canvas beyond the rotate zones — moves. */
export function transformHit(corners: Pt[], p: Pt): TransformHit {
  let index = -1;
  corners.forEach((c, i) => {
    if (Math.hypot(c.x - p.x, c.y - p.y) <= HANDLE_REACH) index = i;
  });
  if (index >= 0) return { kind: 'resize', index };
  if (insideQuad(corners, p)) return { kind: 'move' };
  if (corners.some((c) => Math.hypot(c.x - p.x, c.y - p.y) <= ROTATION_REACH)) return { kind: 'rotate' };
  return null;
}

/** The way the rotate pointer faces beside `p`: out from the box's middle
 *  through its nearest corner, as an angle in screen space (y down). */
export function rotateFacing(corners: Pt[], p: Pt): number {
  const middle = {
    x: (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4,
    y: (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4,
  };
  let corner = corners[0];
  for (const c of corners) {
    if (Math.hypot(c.x - p.x, c.y - p.y) < Math.hypot(corner.x - p.x, corner.y - p.y)) corner = c;
  }
  return Math.atan2(corner.y - middle.y, corner.x - middle.x);
}

/** The resize pointer for corner `index` of a box whose top edge runs from
 *  `corners[0]` to `corners[1]`: the double arrow nearest that corner's
 *  diagonal, so a box turned 45° shows the single arrows. */
export function resizeCursor(corners: Pt[], index: number): string {
  const angle = Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x);
  const offsets = [Math.PI / 4, (3 * Math.PI) / 4, (3 * Math.PI) / 4, Math.PI / 4];
  const direction = (Math.round((angle + (offsets[index] ?? 0)) / (Math.PI / 4)) % 4 + 4) % 4;
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][direction];
}

/** Whole units, a half away from zero (Swift's `rounded()`; Math.round sends a half up, so −7.5 would read −7). */
function rounded(v: number): number {
  return Math.sign(v) * Math.round(Math.abs(v));
}

/** A rotation after a drag: the origin plus the angle turned, on whole
 *  degrees — Shift keeps it to steps of 15°. Typed values stay exact. */
export function draggedRotation(origin: number, delta: number, shift: boolean): number {
  const r = origin + delta;
  return rounded(shift ? rounded(r / 15) * 15 : r);
}

/** The angle the HUD shows beside the pointer: −180° to 180°. */
export function hudAngle(degrees: number): string {
  return `${(((rounded(degrees) + 180) % 360) + 360) % 360 - 180}°`;
}

/** The size the HUD shows beside the pointer while a corner is dragged. */
export function hudSize(width: number, height: number): string {
  return `${Math.round(Math.abs(width))} × ${Math.round(Math.abs(height))} px`;
}
