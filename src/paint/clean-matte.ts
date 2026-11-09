/**
 * Pixel-level matte cleanup — the cleanMatte op's algorithm, shared by the
 * op and the editor's 清理蒙版 action (both call this; identical bits by
 * construction). Two passes over straight RGBA:
 *   1. kill semi-transparent pixels that are desaturated AND dark (ground-
 *      shadow residue); saturated glow falloff survives
 *   2. recolor the remaining semi pixels from the nearest opaque pixel
 *      within `radius` (PS Layer > Matting > Defringe)
 */
export interface CleanMatteOptions {
  /** recolor search radius in px (default 3) */
  radius?: number;
  /** drop semi pixels whose saturation is below this fraction 0..1 (default 0.25) */
  minSaturation?: number;
  /** with minSaturation: also require luminance below this fraction 0..1 (default 0.45) */
  maxLuminance?: number;
}

export interface CleanMatteResult { killed: number; defringed: number }

export function cleanMattePixels(
  d: Uint8ClampedArray, W: number, H: number, opts: CleanMatteOptions = {},
): CleanMatteResult {
  const minSat = opts.minSaturation ?? 0.25;
  const maxLum = opts.maxLuminance ?? 0.45;
  const radius = Math.max(1, opts.radius ?? 3);
  const satAt = (i: number): number => {
    const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
    return mx > 0 ? (mx - mn) / mx : 0;
  };
  const lumAt = (i: number): number =>
    (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255;
  let killed = 0, defringed = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 8 && d[i + 3] <= 200 && satAt(i) < minSat && lumAt(i) < maxLum) {
      d[i + 3] = 0;
      killed++;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (d[i + 3] > 8 && d[i + 3] <= 200) {
        let found = -1;
        search: for (let r = 1; r <= radius; r++) {
          for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
              const nx = x + dx, ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
              const j = (ny * W + nx) * 4;
              if (d[j + 3] > 200) { found = j; break search; }
            }
          }
        }
        if (found >= 0) { d[i] = d[found]; d[i + 1] = d[found + 1]; d[i + 2] = d[found + 2]; defringed++; }
      }
    }
  }
  return { killed, defringed };
}
