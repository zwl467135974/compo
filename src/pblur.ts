/**
 * Progressive Blur — a blur whose strength ramps along a line (or outwards
 * from a point), as a live adjustment kind. A faithful CPU port of the
 * reference's CIMaskedVariableBlur approach: ONE blur pass whose per-pixel
 * radius is the ramp value (From at the line's start, To at its end and past
 * it; before the start it stays at From — the gradient mask clamps), scaled
 * so the strongest radius is exactly max(From, To).
 *
 * The kernel: three box passes (H+V each) with per-pixel window widths from
 * a radius map — the same 3-box ≈ Gaussian our gaussian-blur rides, but with
 * the window gathered from per-row/col prefix sums because the width varies
 * per pixel. Windows clamp at the buffer's edges (the reference extends edge
 * pixels onward — same behavior). Operates on a premultiplied RGBA float
 * plane, any scale, so the 8-bit path (255-scale premultiplied scratch) and
 * the deep pipeline (0..1 premultiplied) share one implementation.
 */

export interface ProgressiveBlurSpec {
  /** Blur radius at the line's start, px (0..250). */
  from: number;
  /** Blur radius at the line's end and past it, px (0..250). */
  to: number;
  /** The line, canvas px; omitted → sharp at 35% down, blurred at the foot. */
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  /** Ramp outwards from the start to the circle through the end, not along the line. */
  radial?: boolean;
  /** From and To the other way round. */
  inverted?: boolean;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Blurs `plane` (premultiplied RGBA, alpha included) in place. */
export function progressiveBlurPlane(plane: Float32Array, W: number, H: number, spec: ProgressiveBlurSpec): void {
  let from = spec.from;
  let to = spec.to;
  if (spec.inverted) {
    const swap = from;
    from = to;
    to = swap;
  }
  const strongest = Math.max(from, to);
  if (strongest <= 0) return;
  const sx = spec.startX ?? W / 2;
  const sy = spec.startY ?? H * 0.35;
  let ex = spec.endX ?? W / 2;
  let ey = spec.endY ?? H;
  // a degenerate line (<1 px) becomes a 1 px line pointing down, as there
  if (Math.hypot(ex - sx, ey - sy) < 1) {
    ex = sx;
    ey = sy + 1;
  }
  const dx = ex - sx, dy = ey - sy;

  // the per-pixel radius map: From at/before the start, To at/past the end
  const rad = new Float32Array(W * H);
  const len2 = dx * dx + dy * dy;
  const span = Math.sqrt(len2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = spec.radial
        ? clamp01(Math.hypot(x - sx, y - sy) / span)
        : clamp01(((x - sx) * dx + (y - sy) * dy) / len2);
      rad[y * W + x] = from + (to - from) * t;
    }
  }

  // three box passes (H then V) at radius/√3 each ≈ one Gaussian
  const n = plane.length;
  const tmp = new Float32Array(n);
  const inv = 1 / Math.sqrt(3);
  const pref = new Float64Array((Math.max(W, H) + 1) * 4);
  for (let pass = 0; pass < 3; pass++) {
    // horizontal: plane → tmp
    for (let y = 0; y < H; y++) {
      const row = y * W;
      pref[0] = pref[1] = pref[2] = pref[3] = 0;
      for (let x = 0; x < W; x++) {
        const p = (row + x) * 4;
        pref[(x + 1) * 4] = pref[x * 4] + plane[p];
        pref[(x + 1) * 4 + 1] = pref[x * 4 + 1] + plane[p + 1];
        pref[(x + 1) * 4 + 2] = pref[x * 4 + 2] + plane[p + 2];
        pref[(x + 1) * 4 + 3] = pref[x * 4 + 3] + plane[p + 3];
      }
      for (let x = 0; x < W; x++) {
        const rr = rad[row + x] * inv;
        const a = Math.max(0, Math.round(x - rr));
        const b = Math.min(W - 1, Math.round(x + rr));
        const k = 1 / (b - a + 1);
        const o = (row + x) * 4;
        tmp[o] = (pref[(b + 1) * 4] - pref[a * 4]) * k;
        tmp[o + 1] = (pref[(b + 1) * 4 + 1] - pref[a * 4 + 1]) * k;
        tmp[o + 2] = (pref[(b + 1) * 4 + 2] - pref[a * 4 + 2]) * k;
        tmp[o + 3] = (pref[(b + 1) * 4 + 3] - pref[a * 4 + 3]) * k;
      }
    }
    // vertical: tmp → plane
    for (let x = 0; x < W; x++) {
      pref[0] = pref[1] = pref[2] = pref[3] = 0;
      for (let y = 0; y < H; y++) {
        const p = (y * W + x) * 4;
        pref[(y + 1) * 4] = pref[y * 4] + tmp[p];
        pref[(y + 1) * 4 + 1] = pref[y * 4 + 1] + tmp[p + 1];
        pref[(y + 1) * 4 + 2] = pref[y * 4 + 2] + tmp[p + 2];
        pref[(y + 1) * 4 + 3] = pref[y * 4 + 3] + tmp[p + 3];
      }
      for (let y = 0; y < H; y++) {
        const rr = rad[y * W + x] * inv;
        const a = Math.max(0, Math.round(y - rr));
        const b = Math.min(H - 1, Math.round(y + rr));
        const k = 1 / (b - a + 1);
        const o = (y * W + x) * 4;
        plane[o] = (pref[(b + 1) * 4] - pref[a * 4]) * k;
        plane[o + 1] = (pref[(b + 1) * 4 + 1] - pref[a * 4 + 1]) * k;
        plane[o + 2] = (pref[(b + 1) * 4 + 2] - pref[a * 4 + 2]) * k;
        plane[o + 3] = (pref[(b + 1) * 4 + 3] - pref[a * 4 + 3]) * k;
      }
    }
  }
}
