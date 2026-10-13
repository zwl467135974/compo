/**
 * Layer effects — stroke, drop/inner shadow, color overlay, gradient overlay,
 * satin, bevel & emboss, outer/inner glow. Pure CPU pixel ops over the layer's
 * flattened doc-size RGBA (straight alpha): silhouettes are the alpha plane;
 * blur is the shared 3-pass box blur; dilation/erosion are blur + levels
 * approximations. Deterministic and identical across Node and browser — same
 * contract as the compositor core.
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

/** Exact binary dilation of the silhouette by `px` pixels — a separable
 *  sliding-window presence counter (O(n)). Blur+level approximations lose
 *  small radii entirely: a box blur's neighbor values fall below any useful
 *  threshold once the stroke size drops under ~4px. */
function dilateSilhouette(sil: Float32Array, W: number, H: number, px: number): Float32Array {
  if (px < 1) return sil.slice();
  const r = Math.round(px);
  const pass = (src: Uint8Array, w: number, h: number): Uint8Array => {
    const dst = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let count = 0;
      for (let x = 0; x < w + r; x++) {
        if (x < w && src[row + x]) count++;
        if (x - r - 1 >= 0 && src[row + x - r - 1]) count--;
        if (x >= r && count > 0) dst[row + x - r] = 1;
      }
    }
    return dst;
  };
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < bin.length; i++) bin[i] = sil[i] >= 128 ? 1 : 0;
  const horiz = pass(bin, W, H);
  // transpose the second pass by running `pass` on the column-major view
  const colMajor = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) colMajor[x * H + y] = horiz[y * W + x];
  const vertCol = pass(colMajor, H, W);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = vertCol[x * H + y] ? 255 : 0;
  return out;
}

/** Colorizes an alpha plane into an RGBA buffer (straight alpha). */
function colorize(plane: Float32Array, color: [number, number, number], opacity: number, out: Uint8ClampedArray, colors?: Uint8Array): void {
  for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
    if (colors) {
      out[i] = colors[p * 3];
      out[i + 1] = colors[p * 3 + 1];
      out[i + 2] = colors[p * 3 + 2];
    } else {
      out[i] = color[0]; out[i + 1] = color[1]; out[i + 2] = color[2];
    }
    out[i + 3] = clamp(plane[p] * opacity, 0, 255);
  }
}

/** Linear-gradient sample of sorted stops (pos 0..1) — gradient-map's convention. */
function sampleStops(stops: Array<{ pos: number; color: [number, number, number] }>, t: number): [number, number, number] {
  if (t <= stops[0].pos) return stops[0].color;
  const last = stops[stops.length - 1];
  if (t >= last.pos) return last.color;
  for (let s = 1; s < stops.length; s++) {
    if (t <= stops[s].pos) {
      const a = stops[s - 1];
      const b = stops[s];
      const k = b.pos === a.pos ? 0 : (t - a.pos) / (b.pos - a.pos);
      return [a.color[0] + (b.color[0] - a.color[0]) * k, a.color[1] + (b.color[1] - a.color[1]) * k, a.color[2] + (b.color[2] - a.color[2]) * k];
    }
  }
  return last.color;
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
  /** Per-pixel RGB (plane.length × 3), overriding `color` when present —
   *  used by gradient overlay, whose color varies across the layer. */
  colors?: Uint8Array;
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
  /** decoded pixels of effects.patternOverlay.patternFile (compose supplies;
   *  absent → the effect silently skips, matching a missing asset) */
  pattern?: { data: Uint8ClampedArray; width: number; height: number },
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
    under.push({ plane: shifted, color: e.color, opacity: e.opacity });
  }
  if (on(effects.outerGlow)) {
    const e = effects.outerGlow!;
    const plane = alphaPlaneOf(base);
    blurPlane(plane, W, H, e.size / 2);
    levelPlane(plane, 0, 1.6); // re-solidify the blurred silhouette
    under.push({ plane, color: e.color, opacity: e.opacity });
  }
  if (on(effects.stroke) && !effects.stroke!.inside) {
    const e = effects.stroke!;
    const dil = dilateSilhouette(sil, W, H, e.size);
    for (let i = 0; i < dil.length; i++) dil[i] = clamp(dil[i] - sil[i], 0, 255); // outside only
    under.push({ plane: dil, color: e.color, opacity: e.opacity });
  }

  if (on(effects.colorOverlay)) {
    const e = effects.colorOverlay!;
    over.push({ plane: sil, color: e.color, opacity: e.opacity });
  }
  if (on(effects.gradientOverlay)) {
    const e = effects.gradientOverlay!;
    // gradient axis across the layer bounds: 0° runs left→right
    const rad = (e.angle * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = -Math.sin(rad);
    const extent = W * Math.abs(ux) + H * Math.abs(uy);
    const cx = W / 2;
    const cy = H / 2;
    const colors = new Uint8Array(sil.length * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = extent > 0 ? clamp(((x - cx) * ux + (y - cy) * uy) / extent + 0.5, 0, 1) : 0;
        const [r, g, b] = sampleStops(e.stops, t);
        const p3 = (y * W + x) * 3;
        colors[p3] = r;
        colors[p3 + 1] = g;
        colors[p3 + 2] = b;
      }
    }
    over.push({ plane: sil, color: e.stops[0].color, opacity: e.opacity, colors });
  }
  if (on(effects.patternOverlay) && pattern) {
    // PS pattern overlay: the tile fills the layer's coverage, clipped to
    // the silhouette, at `scale` percent of its native pixel size
    const e = effects.patternOverlay!;
    const s = Math.max(0.05, e.scale / 100);
    const pw = Math.max(1, pattern.width);
    const ph = Math.max(1, pattern.height);
    const colors = new Uint8Array(sil.length * 3);
    for (let y = 0; y < H; y++) {
      const py = Math.floor((((y / s) % ph) + ph) % ph);
      for (let x = 0; x < W; x++) {
        const px = Math.floor((((x / s) % pw) + pw) % pw);
        const si = (py * pw + px) * 4;
        const p3 = (y * W + x) * 3;
        colors[p3] = pattern.data[si];
        colors[p3 + 1] = pattern.data[si + 1];
        colors[p3 + 2] = pattern.data[si + 2];
      }
    }
    over.push({ plane: sil, color: [0, 0, 0], opacity: e.opacity, colors });
  }
  if (on(effects.satin)) {
    // two offset copies of the blurred silhouette, subtracted: smooth glossy
    // bands across the interior (PS satin's cheap cousin)
    const e = effects.satin!;
    const rad = (e.angle * Math.PI) / 180;
    const soft = alphaPlaneOf(base);
    blurPlane(soft, W, H, Math.max(1, e.blur));
    const dx = Math.round(Math.cos(rad) * e.distance);
    const dy = Math.round(-Math.sin(rad) * e.distance);
    const a = offsetPlane(soft, W, H, dx, dy);
    const b = offsetPlane(soft, W, H, -dx, -dy);
    const bands = new Float32Array(sil.length);
    for (let i = 0; i < bands.length; i++) bands[i] = clamp(Math.abs(a[i] - b[i]), 0, 255);
    over.push({ plane: bands, color: e.color, opacity: e.opacity });
  }
  if (on(effects.bevelEmboss)) {
    const e = effects.bevelEmboss!;
    const rad = (e.angle * Math.PI) / 180;
    const height = alphaPlaneOf(base);
    blurPlane(height, W, H, e.size);
    const step = Math.max(1, Math.round(e.size / 2));
    // A = the drop-shadow displacement direction at this angle; slopes facing
    // -A face the light, so the highlight lands opposite the shadow
    const A = offsetPlane(height, W, H, Math.round(Math.cos(rad) * step), -Math.round(Math.sin(rad) * step)); // A(x) = h(x - d)
    const k = (e.depth / 100) * 2.5;
    const hi = new Float32Array(sil.length);
    const sh = new Float32Array(sil.length);
    for (let i = 0; i < sil.length; i++) {
      hi[i] = clamp((height[i] - A[i]) * k, 0, 255);
      sh[i] = clamp((A[i] - height[i]) * k, 0, 255);
    }
    const outside = e.style === 'outer' || e.style === 'emboss';
    const inside = e.style === 'inner' || e.style === 'emboss';
    if (outside) {
      const hiOut = new Float32Array(sil.length);
      const shOut = new Float32Array(sil.length);
      for (let i = 0; i < sil.length; i++) {
        if (sil[i] < 128) {
          hiOut[i] = hi[i];
          shOut[i] = sh[i];
        }
      }
      under.push({ plane: shOut, color: e.shadowColor, opacity: e.opacity });
      under.push({ plane: hiOut, color: e.highlightColor, opacity: e.opacity });
    }
    if (inside) {
      const hiIn = new Float32Array(sil.length);
      const shIn = new Float32Array(sil.length);
      for (let i = 0; i < sil.length; i++) {
        if (sil[i] >= 128) {
          hiIn[i] = hi[i];
          shIn[i] = sh[i];
        }
      }
      over.push({ plane: hiIn, color: e.highlightColor, opacity: e.opacity });
      over.push({ plane: shIn, color: e.shadowColor, opacity: e.opacity });
    }
  }
  if (on(effects.innerShadow)) {
    const e = effects.innerShadow!;
    const rad = (e.angle * Math.PI) / 180;
    const occ = alphaPlaneOf(base);
    blurPlane(occ, W, H, e.blur);
    const shifted = offsetPlane(occ, W, H, Math.round(Math.cos(rad) * e.distance), -Math.round(Math.sin(rad) * e.distance));
    for (let i = 0; i < shifted.length; i++) shifted[i] = clamp(sil[i] - shifted[i], 0, 255); // inside, unoccluded
    over.push({ plane: shifted, color: e.color, opacity: e.opacity });
  }
  if (on(effects.innerGlow)) {
    const e = effects.innerGlow!;
    const eroded = alphaPlaneOf(base);
    blurPlane(eroded, W, H, e.size / 2);
    levelPlane(eroded, 255 / (1 + e.size / 3), 1 + e.size / 3); // ≈ erosion
    for (let i = 0; i < eroded.length; i++) eroded[i] = clamp(sil[i] - eroded[i], 0, 255);
    over.push({ plane: eroded, color: e.color, opacity: e.opacity });
  }
  if (on(effects.stroke) && effects.stroke!.inside) {
    const e = effects.stroke!;
    // inner stroke = the base edge band: erode the silhouette by `size` px
    // (invert-dilate-invert) and keep the shell
    const inv = new Float32Array(sil.length);
    for (let i = 0; i < sil.length; i++) inv[i] = sil[i] >= 128 ? 0 : 255;
    const erodedInv = dilateSilhouette(inv, W, H, e.size);
    const band = new Float32Array(sil.length);
    for (let i = 0; i < band.length; i++) {
      band[i] = sil[i] >= 128 && erodedInv[i] === 0 ? 255 : 0;
    }
    over.push({ plane: band, color: e.color, opacity: e.opacity });
  }

  const out = new Uint8ClampedArray(base.length);
  const tmp = new Uint8ClampedArray(base.length);
  for (const u of under) {
    colorize(u.plane, u.color, u.opacity, tmp, u.colors);
    overInPlace(out, tmp);
  }
  overInPlace(out, base);
  const baseAlpha = alphaPlaneOf(base);
  for (const o of over) {
    const clipped = new Float32Array(o.plane.length);
    for (let i = 0; i < o.plane.length; i++) clipped[i] = Math.min(o.plane[i], baseAlpha[i]);
    colorize(clipped, o.color, o.opacity, tmp, o.colors);
    overInPlace(out, tmp);
  }
  return out;
}
