/**
 * deep-fixtures — builds the R6.5 parity fixtures (temp dir, one project
 * per deep feature). Run: node_modules/.bin/tsx scripts/deep-fixtures.ts <dir>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodePng16 } from '../src/png16.js';
import { copyFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname2 = dirname(fileURLToPath(import.meta.url));
import { createCanvas } from '@napi-rs/canvas';
import { writeExr } from '../src/exr.js';
import { writeHdr } from '../src/hdr.js';

const root = process.argv[2];
if (!root) throw new Error('usage: tsx scripts/deep-fixtures.ts <dir>');

function png8(w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]): Buffer {
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fill(x, y);
      const i = (y * w + x) * 4;
      id.data[i] = r; id.data[i + 1] = g; id.data[i + 2] = b; id.data[i + 3] = a;
    }
  }
  ctx.putImageData(id as never, 0, 0);
  return cv.toBuffer('image/png');
}

function project(name: string, canvas: { width: number; height: number }, layers: object[]): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 5, canvas, layers,
  }) + '\n');
  return dir;
}

/* A — png16-basic: a 16-bit gradient with partial alpha and exact 8-bit
 * levels (the dither must leave on-level tones exactly as they are). */
const WA = 48, HA = 36;
{
  const rgba16 = new Uint16Array(WA * HA * 4);
  for (let y = 0; y < HA; y++) {
    for (let x = 0; x < WA; x++) {
      const i = (y * WA + x) * 4;
      rgba16[i] = Math.round((x / (WA - 1)) * 65535);
      rgba16[i + 1] = Math.round((y / (HA - 1)) * 65535);
      rgba16[i + 2] = Math.round(((x + y) / (WA + HA - 2)) * 65535);
      // alpha: bottom half partial, a few rows exactly on 8-bit levels
      rgba16[i + 3] = y < HA / 2 ? 65535 : Math.round(((y - HA / 2) / (HA / 2)) * 65535 * 0.7);
    }
  }
  const dir = project('png16-basic', { width: WA, height: HA }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/grad16.png', opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'grad16.png'), Buffer.from(await encodePng16(rgba16, WA, HA)));
}

/* B — exr-hdr: linear half floats above white, an exposure adjustment
 * (exact in linear light) and a levels adjustment (run8 + normalize). */
{
  const W = 24, H = 24;
  const rgba = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = (x + y) / (W + H - 2);
      rgba[i] = 0.05 + 3.5 * t; // HDR > 1 in the lower-right
      rgba[i + 1] = 0.02 + 1.2 * t;
      rgba[i + 2] = 0.1 + 0.5 * (1 - t);
      rgba[i + 3] = 1;
    }
  }
  const dir = project('exr-hdr', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/sun.exr', opacity: 1 },
    { id: 'exp', kind: 'adjustment', name: 'exp', adjustment: { type: 'exposure', exposure: 0.8 }, opacity: 1 },
    { id: 'lvl', kind: 'adjustment', name: 'lvl', adjustment: { type: 'levels', inBlack: 0, inWhite: 240, gamma: 1, outBlack: 0, outWhite: 255 }, opacity: 0.85 },
  ]);
  writeFileSync(join(dir, 'images', 'sun.exr'), Buffer.from(await writeExr(rgba, W, H)));
}

/* C — hdr-container: RGBE round trip. */
{
  const W = 20, H = 14;
  const rgba = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = 0.01 * (x + 1);
      rgba[i + 1] = 2.0 * ((y + 1) / H);
      rgba[i + 2] = 0.3;
      rgba[i + 3] = 1;
    }
  }
  const dir = project('hdr-container', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/room.hdr', opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'room.hdr'), Buffer.from(writeHdr(rgba, W, H)));
}

/* D — kitchen sink (v5): 16-bit base through a transform (Catmull-Rom),
 * an 8-bit overlay on the color blend with partial opacity clipped to the
 * base, a rotated layer with a linked mask, an unlinked-placement mask
 * with a drop shadow, a camera-raw layer (float LUT + shadows) with a
 * linked mask and a curves layer blended hard-light (run8 on a snapshot).
 * (Group masks are v3-only and live masks v4-only per the loader — the
 * deep walk still implements them, but no valid deep document can carry
 * one, on either engine.) */
{
  const W = 64, H = 48;
  // 16-bit base photo-ish
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rgba16[i] = Math.round(((x * 7) % 256) / 255 * 65535);
      rgba16[i + 1] = Math.round(((y * 11) % 256) / 255 * 65535);
      rgba16[i + 2] = Math.round((((x + y) * 5) % 256) / 255 * 65535);
      rgba16[i + 3] = 65535;
    }
  }
  // 8-bit overlay (promoted path) with alpha
  const over = png8(W, H, (x, y) => [220 - y, 30 + x * 2, 90, x < W / 2 ? 255 : 160]);
  // luma mask (linked)
  const mask = png8(W, H, (x) => {
    const v = Math.round(255 * (x / (W - 1)));
    return [v, v, v, 255];
  });
  // placement mask (unlinked)
  const gmask = png8(32, 24, (_x, y) => {
    const v = Math.round(255 * (y / 23));
    return [v, v, v, 255];
  });
  const dir = project('kitchen', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/base16.png', opacity: 1, transform: { x: 4, y: 3, width: 56, height: 42 } },
    {
      id: 'ov', kind: 'image', name: 'ov', imageFile: 'images/over8.png',
      opacity: 0.7, blendMode: 'color', clipTo: 'bg',
    },
    {
      id: 'fx', kind: 'image', name: 'fx', imageFile: 'images/over8.png',
      opacity: 1, transform: { x: 8, y: 6, width: 40, height: 30 },
      mask: { enabled: true, file: 'images/gmask.png', maskLinked: false, maskPlacement: { x: 0, y: 0, width: 48, height: 36 } },
      effects: { dropShadow: { enabled: true, x: 3, y: 3, blur: 4, color: [0, 0, 0], opacity: 0.6 } },
    },
    {
      id: 'rot', kind: 'image', name: 'rot', imageFile: 'images/base16.png',
      opacity: 0.9, blendMode: 'multiply', transform: { x: 10, y: 8, width: 44, height: 33, rotation: 7 },
      mask: { enabled: true, file: 'images/mask.png', maskLinked: true },
    },
    { id: 'cam', kind: 'adjustment', name: 'cam', adjustment: { type: 'camera-raw', exposure: 0.25, contrast: 15, shadows: 0.4 }, opacity: 0.8, mask: { enabled: true, file: 'images/mask.png', maskLinked: true } },
    { id: 'adj', kind: 'adjustment', name: 'adj', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 128, y: 118 }, { x: 255, y: 255 }] }, opacity: 0.6, blendMode: 'hard-light' },
  ]);
  writeFileSync(join(dir, 'images', 'base16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
  writeFileSync(join(dir, 'images', 'over8.png'), over);
  writeFileSync(join(dir, 'images', 'mask.png'), mask);
  writeFileSync(join(dir, 'images', 'gmask.png'), gmask);
}
/* F — float-points: curves (composite + channel) + brightness-contrast +
 * posterize as the float-direct deep adjustments — half-code ramp values so
 * run8's probe (whole codes) and float-direct (fractions kept) differ, which
 * is what makes the 0-diff comparison meaningful. */
{
  const W = 32, H = 16;
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = ((x % 8) + 0.5) / 8; // half-code fractions on a repeating ramp
      rgba16[i] = Math.round((0.05 + 0.9 * t) * 65535);
      rgba16[i + 1] = Math.round((0.05 + 0.9 * (1 - t)) * 65535);
      rgba16[i + 2] = Math.round(0.5 * 65535);
      rgba16[i + 3] = 65535;
    }
  }
  const dir = project('float-points', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/ramp16.png', opacity: 1 },
    { id: 'cv', kind: 'adjustment', name: 'cv', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 128, y: 110 }, { x: 255, y: 255 }], channels: { red: [{ x: 0, y: 10 }, { x: 255, y: 245 }] } }, opacity: 1 },
    { id: 'bc', kind: 'adjustment', name: 'bc', adjustment: { type: 'brightness-contrast', brightness: 20, contrast: 15 }, opacity: 1 },
    { id: 'po', kind: 'adjustment', name: 'po', adjustment: { type: 'posterize', levels: 5 }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'ramp16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
}
/* W — wave: the displacement remap runs float on the premultiplied plane
 * in both engines — the seeded integer hash makes the remap bit-identical. */
{
  const W = 48, H = 32;
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rgba16[i] = Math.round(((x % 16) / 16) * 65535);
      rgba16[i + 1] = Math.round((y / H) * 65535);
      rgba16[i + 2] = Math.round(0.4 * 65535);
      rgba16[i + 3] = 65535;
    }
  }
  const dir = project('wave', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/w16.png', opacity: 1 },
    { id: 'wv', kind: 'adjustment', name: 'wv', adjustment: { type: 'wave', generators: 5, wavelength: [8, 40], amplitude: [2, 14], shape: 'triangle', undefinedAreas: 'clamp', seed: 11 }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'w16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
}
/* G — dpx: the REAL Nuke scan as the layer's deep asset (the acceptance
 * instrument travels with the fixtures) + a levels adjustment — both
 * engines decode the same 10-bit codes and carve the same plane. */
{
  const W = 512, H = 512;
  const dir = project('dpx', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/scan.dpx', opacity: 1 },
    { id: 'lvl', kind: 'adjustment', name: 'lvl', adjustment: { type: 'levels', inBlack: 0, inWhite: 255, gamma: 1.2, outBlack: 0, outWhite: 255 }, opacity: 0.9 },
  ]);
  mkdirSync(join(dir, 'images'), { recursive: true });
  copyFileSync(join(__dirname2, '..', 'test', 'fixtures', 'dpx', 'dpx_nuke_10bits_rgb.dpx'), join(dir, 'images', 'scan.dpx'));
}
/* H — deep-color: the four colour kinds run float-direct on the deep walk
 * (R7's 32-bit verdicts — HDR superwhites for black-white, unclipped photo
 * filter, chroma hue-saturation) — this is the case that pins the TS↔Rust
 * symmetry the run8 gap used to hide. */
{
  const W = 32, H = 16;
  const rgba = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = x / (W - 1);
      rgba[i] = 0.03 + 2.2 * t * t; // HDR superwhites rightward
      rgba[i + 1] = 0.04 + 0.8 * (1 - t);
      rgba[i + 2] = 0.02 + 1.1 * t * (1 - t);
      rgba[i + 3] = 1;
    }
  }
  const dir = project('deep-color', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/lights.exr', opacity: 1 },
    { id: 'hs', kind: 'adjustment', name: 'hs', adjustment: { type: 'hue-saturation', hue: 40, saturation: 35, lightness: 12 }, opacity: 1 },
    { id: 'sc', kind: 'adjustment', name: 'sc', adjustment: { type: 'selective-color', relative: false, ranges: { reds: [30, -10, 20, 0], yellows: [10, 0, -5, 0], greens: [0, 20, 0, -10], cyans: [-25, 15, 30, 10], blues: [-25, 15, 30, 10], magentas: [15, 0, -20, 5], whites: [0, 10, -15, 5], neutrals: [5, -5, 10, 0], blacks: [10, 0, -15, 5] } }, opacity: 1 },
    { id: 'bw', kind: 'adjustment', name: 'bw', adjustment: { type: 'black-white', red: 0.6, green: 1.0, blue: 0.7, reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80, tintColor: [90, 130, 200] }, opacity: 1 },
    { id: 'pf', kind: 'adjustment', name: 'pf', adjustment: { type: 'photo-filter', color: [220, 140, 60], density: 55, preserveLuminosity: true }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'lights.exr'), Buffer.from(await writeExr(rgba, W, H)));
}
console.log('fixtures built at', root);

/* I — deep-blur-sharpen: the runsAtSixteenBits class (the reference's
 * classification) as float-direct deep adjustments — gaussian/motion blur
 * and unsharp run straight on the premultiplied plane. A 16-bit gradient
 * with half-code-ish texture and partial alpha makes run8's quantized probe
 * round-trip visibly different from the float path, which is what the
 * 0-diff comparison pins. */
{
  const W = 48, H = 36;
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rgba16[i] = Math.round((x / (W - 1)) * 65535);
      rgba16[i + 1] = Math.round((y / (H - 1)) * 65535);
      rgba16[i + 2] = Math.round((((x * 7 + y * 3) % 16) / 16) * 65535);
      rgba16[i + 3] = y < H / 2 ? 65535 : Math.round(((y - H / 2) / (H / 2)) * 65535 * 0.7);
    }
  }
  const dir = project('deep-blur-sharpen', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/grad16.png', opacity: 1 },
    { id: 'gb', kind: 'adjustment', name: 'gb', adjustment: { type: 'gaussian-blur', radius: 4 }, opacity: 1 },
    { id: 'mb', kind: 'adjustment', name: 'mb', adjustment: { type: 'motion-blur', angle: 30, distance: 24 }, opacity: 0.9 },
    { id: 'sh', kind: 'adjustment', name: 'sh', adjustment: { type: 'sharpen', amount: 60, radius: 2 }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'grad16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
}

/* J — deep-colour2: color-balance + gradient-map + vibrance float-direct —
 * the closed-form fold, the ramp sampled at float luma and the linear-light
 * vibrance shape, all straight on the deep plane (a chroma-rich 16-bit
 * ramp so the three colour maths have something to bend). */
{
  const W = 48, H = 36;
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = x / (W - 1);
      const u = y / (H - 1);
      rgba16[i] = Math.round((0.15 + 0.7 * t) * 65535);
      rgba16[i + 1] = Math.round((0.1 + 0.75 * (1 - t) * (0.3 + 0.7 * u)) * 65535);
      rgba16[i + 2] = Math.round((0.2 + 0.6 * u) * 65535);
      rgba16[i + 3] = 65535;
    }
  }
  const dir = project('deep-colour2', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/col16.png', opacity: 1 },
    { id: 'cb', kind: 'adjustment', name: 'cb', adjustment: { type: 'color-balance', shadow: [-10, 5, 12], mid: [8, -4, -6], highlight: [0, 0, 6], preserveLuminosity: true }, opacity: 1 },
    { id: 'gm', kind: 'adjustment', name: 'gm', adjustment: { type: 'gradient-map', stops: [{ pos: 0, color: [16, 20, 48] }, { pos: 0.55, color: [180, 60, 90] }, { pos: 1, color: [250, 235, 200] }], smoothness: 0.4 }, opacity: 0.85 },
    { id: 'vb', kind: 'adjustment', name: 'vb', adjustment: { type: 'vibrance', vibrance: 35, saturation: 10 }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'col16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
}

/* K — deep-pointwise: the pointwise remainder float-direct — vignette,
 * lens-vignette (correction, unclipped), defringe, dither, scanlines and
 * tonal-contrast stacked on one chroma ramp with partial alpha; each is
 * the 8-bit kernel's same expressions on the premultiplied plane. */
{
  const W = 48, H = 36;
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = x / (W - 1);
      const u = y / (H - 1);
      rgba16[i] = Math.round((0.2 + 0.6 * t) * 65535);
      rgba16[i + 1] = Math.round((0.15 + 0.55 * Math.abs(t - u)) * 65535);
      rgba16[i + 2] = Math.round((0.25 + 0.5 * (1 - u)) * 65535);
      rgba16[i + 3] = y < H / 2 ? 65535 : Math.round(((y - H / 2) / (H / 2)) * 65535 * 0.8);
    }
  }
  const dir = project('deep-pointwise', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/pt16.png', opacity: 1 },
    { id: 'vg', kind: 'adjustment', name: 'vg', adjustment: { type: 'vignette', amount: 0.5, feather: 0.6 }, opacity: 1 },
    { id: 'lv', kind: 'adjustment', name: 'lv', adjustment: { type: 'lens-vignette', amount: -20, midpoint: 50 }, opacity: 1 },
    { id: 'df', kind: 'adjustment', name: 'df', adjustment: { type: 'defringe', purpleAmount: 30, purpleHueLow: 270, purpleHueHigh: 330, greenAmount: 10, greenHueLow: 60, greenHueHigh: 180 }, opacity: 1 },
    { id: 'dt', kind: 'adjustment', name: 'dt', adjustment: { type: 'dither', matrix: 'bayer4', strength: 0.4 }, opacity: 1 },
    { id: 'sl', kind: 'adjustment', name: 'sl', adjustment: { type: 'scanlines', spacing: 3, thickness: 1, opacity: 0.4 }, opacity: 1 },
    { id: 'tc', kind: 'adjustment', name: 'tc', adjustment: { type: 'tonal-contrast', highlight: 10, mid: 20, shadow: 12 }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'pt16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
}

/* M — deep-gen: the generators and rank/blur composites float-direct —
 * bloom (bright-pass + float box blur + screen), denoise (3x3 median on
 * the plane), grain and add-noise (the mulberry32 sequence is
 * seed-deterministic per engine), halftone (the generator, last in the
 * stack since it overwrites). */
{
  const W = 48, H = 36;
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = x / (W - 1);
      const u = y / (H - 1);
      rgba16[i] = Math.round((0.3 + 0.55 * t) * 65535);
      rgba16[i + 1] = Math.round((0.25 + 0.6 * (1 - u)) * 65535);
      rgba16[i + 2] = Math.round((0.2 + 0.65 * u) * 65535);
      rgba16[i + 3] = y < H / 2 ? 65535 : Math.round(((y - H / 2) / (H / 2)) * 65535 * 0.8);
    }
  }
  const dir = project('deep-gen', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/gen16.png', opacity: 1 },
    { id: 'bl', kind: 'adjustment', name: 'bl', adjustment: { type: 'bloom', size: 6, threshold: 140, intensity: 0.5 }, opacity: 1 },
    { id: 'dn', kind: 'adjustment', name: 'dn', adjustment: { type: 'denoise', strength: 50 }, opacity: 1 },
    { id: 'gr', kind: 'adjustment', name: 'gr', adjustment: { type: 'grain', amount: 18, size: 2, seed: 7 }, opacity: 1 },
    { id: 'an', kind: 'adjustment', name: 'an', adjustment: { type: 'add-noise', amount: 8, monochromatic: true, seed: 11 }, opacity: 1 },
    { id: 'ht', kind: 'adjustment', name: 'ht', adjustment: { type: 'halftone', size: 6, shape: 'circle', contrast: 10, color: [30, 32, 40], background: [235, 232, 225] }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'gen16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
}

/* N — deep-tail: the heavy tail float-direct — channel-mixer (the 32-bit
 * domain: percent-of-linear rows, const/200), lens-correction and
 * chromatic-aberration (geometry resamplers on the premultiplied plane),
 * denoise-nlm (the machinery at float) and rgb-split (the spectral march;
 * the 8-bit kernel already accumulates premultiplied-style). */
{
  const W = 48, H = 36;
  const rgba16 = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const t = x / (W - 1);
      const u = y / (H - 1);
      rgba16[i] = Math.round((0.2 + 0.6 * t) * 65535);
      rgba16[i + 1] = Math.round((0.15 + 0.6 * (1 - t) * (0.4 + 0.6 * u)) * 65535);
      rgba16[i + 2] = Math.round((0.25 + 0.5 * u) * 65535);
      rgba16[i + 3] = 65535;
    }
  }
  const dir = project('deep-tail', { width: W, height: H }, [
    { id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/tail16.png', opacity: 1 },
    { id: 'cm', kind: 'adjustment', name: 'cm', adjustment: { type: 'channel-mixer', red: { red: 110, green: -10, blue: 5, const: 0 }, green: { red: 8, green: 95, blue: 0, const: 0 }, blue: { red: 0, green: 12, blue: 105, const: 3 } }, opacity: 1 },
    { id: 'lc', kind: 'adjustment', name: 'lc', adjustment: { type: 'lens-correction', distortion: -18 }, opacity: 1 },
    { id: 'ca', kind: 'adjustment', name: 'ca', adjustment: { type: 'chromatic-aberration', amount: 8 }, opacity: 1 },
    { id: 'nm', kind: 'adjustment', name: 'nm', adjustment: { type: 'denoise-nlm', strength: 40, preserveDetails: 60, colorNoise: 40 }, opacity: 1 },
    { id: 'rs', kind: 'adjustment', name: 'rs', adjustment: { type: 'rgb-split', amount: 6, radial: false, blur: 2 }, opacity: 1 },
  ]);
  writeFileSync(join(dir, 'images', 'tail16.png'), Buffer.from(await encodePng16(rgba16, W, H)));
}
