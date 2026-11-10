/**
 * Channel extraction + grayscale blending — the Calculations/Apply-Image
 * machinery (PS Calculations / Apply Image, v1: RGB components, luminosity
 * and alpha as the channel set, grayscale masks as the target). The same
 * functions run in both engines.
 */
export type ChannelId = 'luminosity' | 'red' | 'green' | 'blue' | 'alpha';

/** One channel of a straight RGBA buffer as a 0..255 gray plane. */
export function channelPlane(
  rgba: Uint8ClampedArray, W: number, H: number, channel: ChannelId,
): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let p = 0, i = 0; p < out.length; p++, i += 4) {
    switch (channel) {
      case 'red': out[p] = rgba[i]; break;
      case 'green': out[p] = rgba[i + 1]; break;
      case 'blue': out[p] = rgba[i + 2]; break;
      case 'alpha': out[p] = rgba[i + 3]; break;
      case 'luminosity':
        out[p] = Math.round(0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]);
        break;
    }
  }
  return out;
}

/** The grayscale blend set the mask ops accept (PS Calculations' blend
 *  menu, compo-curated). `d` is the existing mask, `s` the incoming
 *  channel, both 0..255; returns the blended 0..255. */
export const GRAY_BLEND_MODES = [
  'normal', 'multiply', 'screen', 'add', 'subtract',
  'darker', 'lighter', 'difference', 'overlay', 'hard-light', 'soft-light',
] as const;
export type GrayBlendMode = (typeof GRAY_BLEND_MODES)[number];

export function grayBlend(mode: GrayBlendMode, d: number, s: number): number {
  const D = d / 255, S = s / 255;
  let out: number;
  switch (mode) {
    case 'normal': out = S; break;
    case 'multiply': out = D * S; break;
    case 'screen': out = D + S - D * S; break;
    case 'add': out = D + S; break;
    case 'subtract': out = D - S; break;
    case 'darker': out = Math.min(D, S); break;
    case 'lighter': out = Math.max(D, S); break;
    case 'difference': out = Math.abs(D - S); break;
    case 'overlay': out = D <= 0.5 ? 2 * D * S : 1 - 2 * (1 - D) * (1 - S); break;
    case 'hard-light': out = S <= 0.5 ? 2 * D * S : 1 - 2 * (1 - D) * (1 - S); break;
    case 'soft-light': out = D <= 0.5
      ? D - (1 - 2 * S) * D * (1 - D)
      : D + (2 * S - 1) * ((D <= 0.25 ? ((16 * D - 12) * D + 4) * D : Math.sqrt(D)) - D);
      break;
  }
  return out * 255;
}
