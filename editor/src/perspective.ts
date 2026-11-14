/**
 * 透视助手 math (T13): pure functions over the manifest's
 * `perspective?: PerspectiveAssist` — validation, the overlay's ray
 * geometry, and stroke snap (project the pointer onto the nearest assistant
 * ray through the previous point, Krita-style). Snapping happens at CAPTURE,
 * so the recorded points are the snapped ones and replays stay exact.
 */

import type { PerspectiveAssist } from '../../src/types.js';

/** The manifest-op's validation, shared with the editor dialog. Throws with
 *  a user-facing message on bad input. */
export function validatePerspective(p: PerspectiveAssist): void {
  const need = p.mode === 'one' ? 1 : p.mode === 'two' ? 2 : 3;
  if (!Number.isFinite(p.horizon)) throw new Error('地平线必须是有限数值');
  if (!Array.isArray(p.vanishingPoints) || p.vanishingPoints.length !== need) {
    throw new Error(`模式 ${p.mode} 需要恰好 ${need} 个消失点`);
  }
  p.vanishingPoints.forEach((vp, i) => {
    if (!Number.isFinite(vp.x) || !Number.isFinite(vp.y) || Math.abs(vp.x) > 1e6 || Math.abs(vp.y) > 1e6) {
      throw new Error(`消失点 ${i + 1} 必须是 ±1e6 内的有限数值`);
    }
  });
}

/** Snap `p` onto the nearest assistant ray through `prev`: for each
 *  vanishing point, the ray VP→prev defines the perspective direction; the
 *  candidate is prev + the projection of (p−prev) onto that ray's direction.
 *  The nearest candidate wins. With no assist this is the identity. */
export function snapToAssistant(
  p: { x: number; y: number },
  prev: { x: number; y: number },
  assist: PerspectiveAssist | null | undefined,
): { x: number; y: number } {
  if (!assist || assist.vanishingPoints.length === 0) return p;
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (const vp of assist.vanishingPoints) {
    const dx = prev.x - vp.x;
    const dy = prev.y - vp.y;
    const len2 = dx * dx + dy * dy;
    // pointer ON the vanishing point: the ray is degenerate — leave p
    if (len2 < 1e-12) continue;
    const px = p.x - prev.x;
    const py = p.y - prev.y;
    const t = (px * dx + py * dy) / len2;
    const cx = prev.x + t * dx;
    const cy = prev.y + t * dy;
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d < bestD) {
      bestD = d;
      best = { x: cx, y: cy };
    }
  }
  return best ?? p;
}

/** The overlay's line segments: per vanishing point, the rays through the
 *  canvas corners extended beyond them, plus the horizon line. Document
 *  space, clipped to a generous radius so extreme zooms can't draw forever. */
export function assistantRays(
  assist: PerspectiveAssist,
  w: number,
  h: number,
): Array<[[number, number], [number, number]]> {
  const R = Math.hypot(w, h) * 2;
  const segs: Array<[[number, number], [number, number]]> = [];
  // the horizon
  segs.push([[0, assist.horizon], [w, assist.horizon]]);
  for (const vp of assist.vanishingPoints) {
    // rays through the four canvas corners (a frame the artist can read)
    for (const [cx, cy] of [[0, 0], [w, 0], [0, h], [w, h]] as const) {
      const dx = cx - vp.x;
      const dy = cy - vp.y;
      const len = Math.hypot(dx, dy) || 1;
      segs.push([
        [vp.x - (dx / len) * R, vp.y - (dy / len) * R],
        [vp.x + (dx / len) * R, vp.y + (dy / len) * R],
      ]);
    }
  }
  return segs;
}
