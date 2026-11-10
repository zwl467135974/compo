/**
 * The luminosity mask — the ⌘⌥2 semantic (the layer's own brightness IS
 * the reveal strength) generalized with an optional feathered brightness
 * range: pixels below `black` or above `white` fall out, `feather` softens
 * both edges in luma units. The cleanMatte/colorRange pattern: one shared
 * function, the op and the editor's action run it identically.
 */
export interface LuminosityOptions {
  /** luma below this reveals nothing (0..250, default 0) */
  black?: number;
  /** luma above this reveals nothing (5..255, default 255) */
  white?: number;
  /** edge softness in luma units (0..100, default 0) */
  feather?: number;
  /** soft flip (255 − v) */
  invert?: boolean;
}

const clamp255 = (v: number): number => Math.min(255, Math.max(0, v));

export function luminosityMask(
  rgba: Uint8ClampedArray, W: number, H: number, opts: LuminosityOptions = {},
): Uint8Array {
  const black = clamp255(opts.black ?? 0);
  const white = clamp255(opts.white ?? 255);
  const feather = Math.min(100, Math.max(0, opts.feather ?? 0));
  const out = new Uint8Array(W * H);
  const ramp = (v: number, a: number, b: number): number =>
    b <= a ? (v >= b ? 1 : 0) : Math.min(1, Math.max(0, (v - a) / (b - a)));
  for (let p = 0, i = 0; p < out.length; p++, i += 4) {
    const l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    const win = ramp(l, black, black + feather) * (1 - ramp(l, white - feather, white));
    const v = (l / 255) * win * 255;
    out[p] = Math.round(opts.invert ? 255 - v : v);
  }
  return out;
}
