/**
 * Multi-stop gradient ramp evaluation — shared by the gradient tool's
 * pixel walk, its op twin (paintGradient) and stop-driven UI previews.
 * Stops carry optional per-stop alpha (0..1, default 1): a transparent
 * stop makes the painted region's alpha follow the ramp, PS-style.
 * Pure math, no DOM, no node APIs.
 */

export interface GradStop {
  /** 0..1 along the ramp */
  pos: number;
  color: [number, number, number];
  /** 0..1, default 1 */
  alpha?: number;
}

export const sortStops = (stops: GradStop[]): GradStop[] =>
  [...stops].sort((a, b) => a.pos - b.pos);

/** Evaluates the (assumed sorted) ramp at t (clamped): before the first
 *  stop → the first, after the last → the last, linear between neighbours.
 *  Returns straight [r, g, b, a255]. */
export function evalRamp(stops: GradStop[], t: number): [number, number, number, number] {
  if (!stops.length) return [0, 0, 0, 255];
  const tt = Math.min(1, Math.max(0, t));
  if (tt <= stops[0].pos) {
    const s = stops[0];
    return [s.color[0], s.color[1], s.color[2], Math.round((s.alpha ?? 1) * 255)];
  }
  for (let i = 1; i < stops.length; i++) {
    if (tt <= stops[i].pos) {
      const a = stops[i - 1];
      const b = stops[i];
      const span = b.pos - a.pos || 1;
      const k = (tt - a.pos) / span;
      const aa = a.alpha ?? 1;
      const ba = b.alpha ?? 1;
      return [
        Math.round(a.color[0] + (b.color[0] - a.color[0]) * k),
        Math.round(a.color[1] + (b.color[1] - a.color[1]) * k),
        Math.round(a.color[2] + (b.color[2] - a.color[2]) * k),
        Math.round((aa + (ba - aa) * k) * 255),
      ];
    }
  }
  const s = stops[stops.length - 1];
  return [s.color[0], s.color[1], s.color[2], Math.round((s.alpha ?? 1) * 255)];
}
