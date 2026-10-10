/**
 * Layer effects — stroke, drop/inner shadow, color overlay, outer/inner glow.
 * Pure CPU pixel ops over the layer's flattened doc-size RGBA (straight
 * alpha): silhouettes are the alpha plane; blur is the shared 3-pass box
 * blur; dilation/erosion are blur + levels approximations. Deterministic and
 * identical across Node and browser — same contract as the compositor core.
 */
import type { LayerEffects } from './types.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** In-place 3-pass box blur on a single-channel plane. */
function blurPlane(plane: Float32Array, W: number, H: number, r: number): void {
  if (r < 0.5) return;
  const rr = Math.max(1, Math.round(r / Math.sqrt(3)));
  const win = 2 * rr + 1;
  const tmp = new Float32Array(plane.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let sum = 0;
      for (let x = -rr; x <= rr; x++) sum += plane[row + clamp(x, 0, W - 1)];
      for (let x = 0; x < W; x++) {
        tmp[row + x] = sum / win;
        sum += plane[row + Math.min(W - 1, x + rr + 1)] - plane[row + Math.max(0, x - rr)];
      }
    }
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let y = -rr; y <= rr; y++) sum += tmp[clamp(y, 0, H - 1) * W + x];
      for (let y = 0; y < H; y++) {
        plane[y * W + x] = sum / win;
        sum += tmp[Math.min(H - 1, y + rr + 1) * W + x] - tmp[Math.max(0, y - rr) * W + x];
      }
    }
  }
}

function alphaPlaneOf(rgba: Uint8ClampedArray): Float32Array {
  const n = rgba.length / 4;
  const plane = new Float32Array(n);
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) plane[p] = rgba[i + 3];
  return plane;
}

/** levels: remap plane through (v - black) * slope, clamped. */
function levelPlane(plane: Float32Array, black: number, slope: number): void {
  for (let i = 0; i < plane.length; i++) plane[i] = clamp((plane[i] - black) * slope, 0, 255);
}

function offsetPlane(plane: Float32Array, W: number, H: number, dx: number, dy: number): Float32Array {
  // content moves BY (dx, dy): out[x] samples the source at x-dx
  const out = new Float32Array(plane.length);
  for (let y = 0; y < H; y++) {
    const sy = clamp(y + dy, 0, H - 1);
    for (let x = 0; x < W; x++) {
      out[y * W + x] = plane[sy * W + clamp(x - dx, 0, W - 1)];
    }
  }
  return out;
}

/** Colorizes an alpha plane into an RGBA buffer (straight alpha). */
function colorize(plane: Float32Array, color: [number, number, number], opacity: number, out: Uint8ClampedArray): void {
  for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
    out[i] = color[0]; out[i + 1] = color[1]; out[i + 2] = color[2];
    out[i + 3] = clamp(plane[p] * opacity, 0, 255);
  }
}

/** Straight-alpha source-over of `src` onto `target`, in place. */
function overInPlace(target: Uint8ClampedArray, src: Uint8ClampedArray): void {
  for (let i = 0; i < target.length; i += 4) {
    const a = src[i + 3] / 255;
    const ba = target[i + 3] / 255;
    const na = a + ba * (1 - a);
    if (na > 0) {
      target[i] = (src[i] * a + target[i] * ba * (1 - a)) / na;
      target[i + 1] = (src[i + 1] * a + target[i + 1] * ba * (1 - a)) / na;
      target[i + 2] = (src[i + 2] * a + target[i + 2] * ba * (1 - a)) / na;
    }
    target[i + 3] = na * 255;
  }
}

interface PlaneEffect {
  plane: Float32Array;
  color: [number, number, number];
  opacity: number;
}

/**
 * Renders the effects stack for one layer's flattened pixels. Returns a new
 * RGBA buffer: [shadow / outer glow / outer stroke] → base →
 * [color overlay / inner shadow / inner glow / inner stroke, clipped to base].
 */
export function applyEffects(
  base: Uint8ClampedArray,
  W: number,
  H: number,
  effects: LayerEffects,
): Uint8ClampedArray {
  const on = (e?: { enabled?: boolean }): boolean => !!e && e.enabled !== false;
  const sil = alphaPlaneOf(base);
  const under: PlaneEffect[] = [];
  const over: PlaneEffect[] = [];

  if (on(effects.shadow)) {
    const e = effects.shadow!;
    const rad = (e.angle * Math.PI) / 180;
    const plane = alphaPlaneOf(base);
    blurPlane(plane, W, H, e.blur);
    const shifted = offsetPlane(plane, W, H, Math.round(Math.cos(rad) * e.distance), -Math.round(Math.sin(rad) * e.distance));
    under.push({ plane: shifted, color: e.color, opacity: e.opacity * 255 });
  }
  if (on(effects.outerGlow)) {
    const e = effects.outerGlow!;
    const plane = alphaPlaneOf(base);
    blurPlane(plane, W, H, e.size / 2);
    levelPlane(plane, 0, 1.6); // re-solidify the blurred silhouette
    under.push({ plane, color: e.color, opacity: e.opacity * 255 });
  }
  if (on(effects.stroke) && !effects.stroke!.inside) {
    const e = effects.stroke!;
    const dil = alphaPlaneOf(base);
    blurPlane(dil, W, H, e.size / 2);
    levelPlane(dil, 255 - 255 / (1 + e.size / 3), 1 + e.size / 3); // ≈ dilation
    for (let i = 0; i < dil.length; i++) dil[i] = clamp(dil[i] - sil[i], 0, 255); // outside only
    under.push({ plane: dil, color: e.color, opacity: e.opacity * 255 });
  }

  if (on(effects.colorOverlay)) {
    const e = effects.colorOverlay!;
    over.push({ plane: sil, color: e.color, opacity: e.opacity * 255 });
  }
  if (on(effects.innerShadow)) {
    const e = effects.innerShadow!;
    const rad = (e.angle * Math.PI) / 180;
    const occ = alphaPlaneOf(base);
    blurPlane(occ, W, H, e.blur);
    const shifted = offsetPlane(occ, W, H, Math.round(Math.cos(rad) * e.distance), -Math.round(Math.sin(rad) * e.distance));
    for (let i = 0; i < shifted.length; i++) shifted[i] = clamp(sil[i] - shifted[i], 0, 255); // inside, unoccluded
    over.push({ plane: shifted, color: e.color, opacity: e.opacity * 255 });
  }
  if (on(effects.innerGlow)) {
    const e = effects.innerGlow!;
    const eroded = alphaPlaneOf(base);
    blurPlane(eroded, W, H, e.size / 2);
    levelPlane(eroded, 255 / (1 + e.size / 3), 1 + e.size / 3); // ≈ erosion
    for (let i = 0; i < eroded.length; i++) eroded[i] = clamp(sil[i] - eroded[i], 0, 255);
    over.push({ plane: eroded, color: e.color, opacity: e.opacity * 255 });
  }
  if (on(effects.stroke) && effects.stroke!.inside) {
    const e = effects.stroke!;
    const dil = alphaPlaneOf(base);
    blurPlane(dil, W, H, e.size / 2);
    levelPlane(dil, 255 - 255 / (1 + e.size / 3), 1 + e.size / 3);
    // inner stroke = the base edge band: dilated ∩ base, minus the deep core
    const band = new Float32Array(dil.length);
    const core = Math.max(0, e.size * 4);
    for (let i = 0; i < band.length; i++) {
      band[i] = clamp(Math.min(dil[i], sil[i]) - Math.max(0, sil[i] - core), 0, 255);
    }
    over.push({ plane: band, color: e.color, opacity: e.opacity * 255 });
  }

  const out = new Uint8ClampedArray(base.length);
  const tmp = new Uint8ClampedArray(base.length);
  for (const u of under) {
    colorize(u.plane, u.color, u.opacity, tmp);
    overInPlace(out, tmp);
  }
  overInPlace(out, base);
  const baseAlpha = alphaPlaneOf(base);
  for (const o of over) {
    const clipped = new Float32Array(o.plane.length);
    for (let i = 0; i < o.plane.length; i++) clipped[i] = Math.min(o.plane[i], baseAlpha[i]);
    colorize(clipped, o.color, o.opacity, tmp);
    overInPlace(out, tmp);
  }
  return out;
}
