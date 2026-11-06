/**
 * Lens Effects (a CPU port of Compositor's LensEffects.swift / LensOptics,
 * MIT): what light does inside a camera's lens and the filters in front of
 * it. Each effect is made from the picture's own light, in linear light as
 * optics work — only real light sources flare, nothing is pasted on.
 *
 * Their CoreImage graph becomes float-plane passes here (the
 * runs-for-everyone floor: no GPU, no CoreImage). Their squeeze-scale
 * streak collapses to a plain anisotropic separable gaussian
 * (σx = along, σy = across); big sigmas blur through a downsampled proxy —
 * a gaussian is a low-pass, so the proxy is visually the same pass.
 */

export type LensEffectKind = 'anamorphic' | 'starburst' | 'mist' | 'prism' | 'bokeh' | 'volumetric';
export type BokehShape = 'round' | 'hexagon' | 'oval' | 'cats-eye';

/** All parameters always present (Compositor's one-settings-struct model);
 * each effect reads its own subset. Ranges mirror LensEffectSettings. */
export interface LensEffectAdjustment {
  type: 'lens-effects';
  effect: LensEffectKind;
  threshold: number; // 50..100 — past 95, how big and solid a light is
  flareAmount: number; // 0..100
  flareLength: number; // 1..100 — % of the longer side
  flareBlue: number; // 0..100 — coating tint along the streak
  starAmount: number; // 0..100
  starLength: number; // 2..40
  starPoints: number; // 4|6|8|12|14
  starAngle: number; // -180..180
  mistStrength: number; // 0..100
  mistSize: number; // 0..100
  prismAmount: number; // 0..100
  prismCopies: number; // 1..8
  prismOffset: number; // 0..50 — % of the longer side
  prismAngle: number; // -180..180, counterclockwise from right
  prismBothWays: boolean;
  prismBlur: number; // 0..100
  prismFringe: number; // 0..100 — 30 splits copies 0.3% of the side
  bokehRadius: number; // 0.5..6 — % of the longer side
  bokehBrightness: number; // 0..100
  bokehRing: number; // 0..100 — light gathering at the disc's rim
  bokehShape: BokehShape;
  volumetricAmount: number; // 0..100
  volumetricDecay: number; // 0..100 — the shafts' per-step falloff (100 carries far)
  volumetricLength: number; // 1..100 — the shaft reach, % of the longer side
  volumetricX: number; // -1 = auto (the picture's own brightest source); else 0..1 relative
  volumetricY: number;
}

/** In-place lens effect on straight RGBA8. Alpha is never touched — the
 * light arithmetic runs on opaque colors; coverage is the layer's own. */
export function applyLensEffect(data: Uint8ClampedArray, W: number, H: number, adj: LensEffectAdjustment): void {
  const side = Math.max(W, H);
  const n = W * H;
  const img = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    img[0][p] = srgbToLinear(data[i] / 255);
    img[1][p] = srgbToLinear(data[i + 1] / 255);
    img[2][p] = srgbToLinear(data[i + 2] / 255);
  }
  let out: Float32Array[];
  switch (adj.effect) {
    case 'anamorphic': out = anamorphic(img, W, H, side, adj); break;
    case 'starburst': out = starburst(img, W, H, side, adj); break;
    case 'mist': out = mist(img, W, H, side, adj); break;
    case 'prism': out = prism(img, W, H, side, adj); break;
    case 'volumetric': out = volumetric(img, W, H, side, adj); break;
    default: out = bokeh(img, W, H, side, adj); break;
  }
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    data[i] = linearToSrgb(out[0][p]) * 255;
    data[i + 1] = linearToSrgb(out[1][p]) * 255;
    data[i + 2] = linearToSrgb(out[2][p]) * 255;
  }
}

// ---------------------------------------------------------------- optics math

const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linearToSrgb = (l: number): number => (l <= 0 ? 0 : l >= 1 ? 1 : (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055));

/** Piecewise-linear tone curve through sorted control points. */
function curveOf(points: Array<[number, number]>): (x: number) => number {
  return (x: number): number => {
    if (x <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      if (x <= points[i][0]) {
        const [x0, y0] = points[i - 1];
        const [x1, y1] = points[i];
        return y0 + (y1 - y0) * ((x - x0) / Math.max(1e-9, x1 - x0));
      }
    }
    return points[points.length - 1][1];
  };
}

/** Separable gaussian, clamped edges; σ > 8 goes through a 1/k proxy. */
function blur(plane: Float32Array, W: number, H: number, sx: number, sy: number): void {
  if (sx <= 0.05 && sy <= 0.05) return;
  const k = Math.max(1, Math.floor(Math.max(sx, sy) / 8));
  if (k > 1) {
    const w2 = Math.max(1, Math.ceil(W / k));
    const h2 = Math.max(1, Math.ceil(H / k));
    const small = new Float32Array(w2 * h2);
    resample(plane, W, H, small, w2, h2);
    blur1D(small, w2, h2, sx / k, true);
    blur1D(small, w2, h2, sy / k, false);
    const back = new Float32Array(W * H);
    resample(small, w2, h2, back, W, H);
    // keep the sharpest detail of the original where the proxy washes it out
    // is NOT done: a gaussian pass must low-pass, not preserve detail
    plane.set(back);
    return;
  }
  blur1D(plane, W, H, sx, true);
  blur1D(plane, W, H, sy, false);
}

function blur1D(plane: Float32Array, W: number, H: number, sigma: number, horizontal: boolean): void {
  if (sigma <= 0.05) return;
  const radius = Math.min(512, Math.max(1, Math.ceil(sigma * 3)));
  const weights = new Float32Array(radius + 1);
  let sum = 0;
  for (let i = 0; i <= radius; i++) {
    weights[i] = Math.exp(-(i * i) / (2 * sigma * sigma));
    sum += weights[i];
  }
  const norm = 1 / (2 * sum - weights[0]);
  for (let i = 0; i <= radius; i++) weights[i] *= norm;
  const len = horizontal ? W : H;
  const other = horizontal ? H : W;
  const tmp = new Float32Array(len);
  for (let o = 0; o < other; o++) {
    for (let i = 0; i < len; i++) {
      let acc = 0;
      for (let d = -radius; d <= radius; d++) {
        const j = Math.min(len - 1, Math.max(0, i + d));
        acc += weights[Math.abs(d)] * (horizontal ? plane[o * W + j] : plane[j * H + o]);
      }
      tmp[i] = acc;
    }
    for (let i = 0; i < len; i++) {
      if (horizontal) plane[o * W + i] = tmp[i];
      else plane[i * H + o] = tmp[i];
    }
  }
}

/** Bilinear resample (used both to shrink blur proxies and to grow them back). */
function resample(src: Float32Array, sw: number, sh: number, dst: Float32Array, dw: number, dh: number): void {
  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * sh / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = Math.max(0, Math.min(1, fy - y0));
    for (let x = 0; x < dw; x++) {
      const fx = (x + 0.5) * sw / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = Math.max(0, Math.min(1, fx - x0));
      const a = src[y0 * sw + x0] * (1 - wx) + src[y0 * sw + x1] * wx;
      const b = src[y1 * sw + x0] * (1 - wx) + src[y1 * sw + x1] * wx;
      dst[y * dw + x] = a * (1 - wy) + b * wy;
    }
  }
}

/** Rectangle min/max morphology, separable, O(n) monotonic deque. */
function morph(plane: Float32Array, W: number, H: number, kw: number, kh: number, max: boolean): void {
  if (kw > 1) morph1D(plane, W, H, kw, true, max);
  if (kh > 1) morph1D(plane, W, H, kh, false, max);
}

function morph1D(plane: Float32Array, W: number, H: number, k: number, horizontal: boolean, max: boolean): void {
  const len = horizontal ? W : H;
  const other = horizontal ? H : W;
  const half = (k - 1) >> 1;
  const dq = new Int32Array(len);
  const tmp = new Float32Array(len);
  const at = (i: number): number => (horizontal ? plane[o * W + i] : plane[i * H + o]);
  let o: number;
  for (o = 0; o < other; o++) {
    let head = 0, tail = 0; // indices; the window is [i - half, i + half]
    for (let i = 0; i < len; i++) {
      while (tail > head && (max ? at(i) >= at(dq[tail - 1]) : at(i) <= at(dq[tail - 1]))) tail--;
      dq[tail++] = i;
      if (dq[head] < i - half) head++;
      tmp[i] = at(dq[head]);
    }
    for (let i = 0; i < len; i++) {
      if (horizontal) plane[o * W + i] = tmp[i];
      else plane[i * H + o] = tmp[i];
    }
  }
}

/** Rotation about the center, bilinear, same-size buffer (spikes and ghosts
 * near the frame edge clip — CI's grown extent buys little for a flare). */
function rotatePlane(src: Float32Array, W: number, H: number, theta: number, dst: Float32Array): void {
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const cx = W / 2;
  const cy = H / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const sx = cx + dx * cos + dy * sin;
      const sy = cy - dx * sin + dy * cos;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const at = (xx: number, yy: number): number =>
        src[Math.max(0, Math.min(H - 1, yy)) * W + Math.max(0, Math.min(W - 1, xx))];
      dst[y * W + x] = at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy)
        + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
    }
  }
}

/** Subpixel translate by (dx, dy), bilinear, clamped edges. */
function translatePlane(src: Float32Array, W: number, H: number, dx: number, dy: number, dst: Float32Array): void {
  for (let y = 0; y < H; y++) {
    const sy = y - dy;
    const y0 = Math.floor(sy);
    const fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = x - dx;
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      const at = (xx: number, yy: number): number =>
        src[Math.max(0, Math.min(H - 1, yy)) * W + Math.max(0, Math.min(W - 1, xx))];
      dst[y * W + x] = at(x0, y0) * (1 - fx) * (1 - fy) + at(x0 + 1, y0) * fx * (1 - fy)
        + at(x0, y0 + 1) * (1 - fx) * fy + at(x0 + 1, y0 + 1) * fx * fy;
    }
  }
}

/** Light compressed smoothly toward `limit` (their softClip's fixed curve). */
function softClip(plane: Float32Array, limit: number): void {
  const curve = curveOf([[0, 0], [0.0625, 0.224], [0.125, 0.398], [0.25, 0.638], [1, 1]]);
  const scale = 1 / (4 * limit);
  for (let i = 0; i < plane.length; i++) {
    plane[i] = curve(Math.min(1, plane[i] * scale)) * limit;
  }
}

/** How far each pixel is above `t` in brightness, 0..1, as a mask. */
function brightnessAbove(img: Float32Array[], t: number, W: number, H: number): Float32Array {
  const tt = Math.min(0.95, Math.max(0, t));
  const k = 1 - tt;
  const curve = curveOf([[0, 0], [tt, 0], [tt + k * 0.4, 0.25], [tt + k * 0.75, 0.7], [1, 1]]);
  const mask = new Float32Array(W * H);
  for (let p = 0; p < mask.length; p++) {
    const luma = 0.2126 * img[0][p] + 0.7152 * img[1][p] + 0.0722 * img[2][p];
    mask[p] = curve(luma);
  }
  return mask;
}

/** The light brighter than `threshold`, in linear light, fading in above. */
function highlights(img: Float32Array[], t: number, W: number, H: number): Float32Array[] {
  const mask = brightnessAbove(img, t, W, H);
  return img.map((ch) => {
    const out = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) out[p] = ch[p] * mask[p];
    return out;
  });
}

/** The lights a flare or starburst is made from. Past 0.95 it is how big and
 * solid a bright spot is: a pixel stays where its surroundings are lit too,
 * measured against the picture's own strongest source. */
function sources(img: Float32Array[], W: number, H: number, side: number, threshold: number): Float32Array[] {
  const t = threshold / 100;
  if (t <= 0.95) return highlights(img, t, W, H);
  const density = Math.min(1, (t - 0.95) / 0.05);
  const lit = brightnessAbove(img, 0.95, W, H);
  const around = new Float32Array(lit);
  blur(around, W, H, side * 0.03 * density, side * 0.03 * density);
  let peak = 0;
  for (let p = 0; p < around.length; p++) peak = Math.max(peak, around[p]);
  if (peak <= 0.001) return highlights(img, 0.95, W, H);
  const cut = 0.25 + 0.6 * density;
  const soft = 0.05;
  const curve = curveOf([[0, 0], [Math.max(0, cut - soft), 0], [cut, 0.5], [cut + soft, 1], [1, 1]]);
  const whole = new Float32Array(around.length);
  for (let p = 0; p < around.length; p++) whole[p] = curve(Math.min(1, around[p] / peak));
  const r = Math.max(1, Math.round(side * 0.03 * density));
  morph(whole, W, H, 2 * r + 1, 2 * r + 1, true);
  return img.map((ch) => {
    const out = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) out[p] = ch[p] * lit[p] * whole[p];
    return out;
  });
}

/** Only the lights shorter than `height` px (top-hat): wide bright areas
 * drop out, lamps and glints stay. */
function compact(light: Float32Array[], W: number, H: number, height: number): Float32Array[] {
  const size = Math.max(3, Math.round(height) | 1);
  return light.map((ch) => {
    const opened = new Float32Array(ch);
    morph(opened, W, H, 1, size, false);
    morph(opened, W, H, 1, size, true);
    const out = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) out[p] = Math.max(0, ch[p] - opened[p]);
    return out;
  });
}

/** Streak: blur σx=along / σy=across after an optional horizontal spread.
 * An angle rotates in and back (about the center). */
function streak(img: Float32Array[], W: number, H: number, angle: number, along: number, across: number, spread = 0): Float32Array[] {
  let work = img;
  let tmp: Float32Array[] | null = null;
  if (angle !== 0) {
    tmp = img.map((ch) => {
      const t = new Float32Array(ch.length);
      rotatePlane(ch, W, H, -angle, t);
      return t;
    });
    work = tmp;
  }
  const acr = Math.max(0.5, across);
  const out = work.map((ch) => {
    const o = new Float32Array(ch);
    if (spread >= 3) {
      const kw = Math.min(301, Math.round(spread) | 1);
      morph(o, W, H, kw, 1, true);
    }
    blur(o, W, H, Math.max(along, acr), acr);
    return o;
  });
  if (angle === 0) return out;
  return out.map((ch) => {
    const t = new Float32Array(ch.length);
    rotatePlane(ch, W, H, angle, t);
    return t;
  });
}

const clamp = (v: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

// ---------------------------------------------------------------- the effects

function normalized(adj: LensEffectAdjustment): LensEffectAdjustment {
  const points = [4, 6, 8, 12, 14];
  return {
    ...adj,
    threshold: clamp(adj.threshold, 50, 100, 90),
    flareAmount: clamp(adj.flareAmount, 0, 100, 50),
    flareLength: clamp(adj.flareLength, 1, 100, 60),
    flareBlue: clamp(adj.flareBlue, 0, 100, 80),
    starAmount: clamp(adj.starAmount, 0, 100, 50),
    starLength: clamp(adj.starLength, 2, 40, 12),
    starPoints: points.includes(adj.starPoints) ? adj.starPoints : 6,
    starAngle: clamp(adj.starAngle, -180, 180, 15),
    mistStrength: clamp(adj.mistStrength, 0, 100, 50),
    mistSize: clamp(adj.mistSize, 0, 100, 30),
    prismAmount: clamp(adj.prismAmount, 0, 100, 80),
    prismCopies: Math.round(clamp(adj.prismCopies, 1, 8, 5)),
    prismOffset: clamp(adj.prismOffset, 0, 50, 6),
    prismAngle: clamp(adj.prismAngle, -180, 180, 180),
    prismBlur: clamp(adj.prismBlur, 0, 100, 0),
    prismFringe: clamp(adj.prismFringe, 0, 100, 30),
    bokehRadius: clamp(adj.bokehRadius, 0.5, 6, 2),
    bokehBrightness: clamp(adj.bokehBrightness, 0, 100, 50),
    bokehRing: clamp(adj.bokehRing, 0, 100, 100),
    volumetricAmount: clamp(adj.volumetricAmount, 0, 100, 60),
    volumetricDecay: clamp(adj.volumetricDecay, 0, 100, 70),
    volumetricLength: clamp(adj.volumetricLength, 1, 100, 45),
    volumetricX: Number.isFinite(adj.volumetricX) ? adj.volumetricX : -1,
    volumetricY: Number.isFinite(adj.volumetricY) ? adj.volumetricY : -1,
  };
}

/** Horizontal streaks as an anamorphic lens's cylindrical glass draws them:
 * a thin line from compact lights inside a softer band, a core and a veil;
 * near the light the streak keeps its color, along it the coatings turn it
 * blue. */
function anamorphic(img: Float32Array[], W: number, H: number, side: number, a0: LensEffectAdjustment): Float32Array[] {
  const a = normalized(a0);
  const reach = side * a.flareLength / 100;
  const thin = Math.max(0.5, side * 0.0008);
  const amount = a.flareAmount / 50;
  const blue = a.flareBlue / 100;
  const src = sources(img, W, H, side, a.threshold);
  for (const ch of src) blur(ch, W, H, side * 0.004, side * 0.004);
  // lifted = spread + 0.12; sources = spread × lifted × 1.6 (their multiply)
  const lifted = src.map((ch) => {
    const o = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) o[p] = ch[p] + 0.12;
    return o;
  });
  const boosted = src.map((ch, c) => {
    const o = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) o[p] = ch[p] * lifted[c][p] * 1.6;
    return o;
  });
  const lineSources = compact(boosted, W, H, side * 0.012);
  const lengths = [1 - 0.7 * blue, 1 - 0.4 * blue, 1];
  const coat = [1 - blue * 0.9, 1 - blue * 0.62, 1];
  const flare = [new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H)];
  for (let c = 0; c < 3; c++) {
    const line = streak(lineSources, W, H, 0, reach * lengths[c], thin)[c];
    for (let p = 0; p < line.length; p++) line[p] *= 4 * amount;
    softClip(line, 0.6);
    const band = new Float32Array(W * H);
    for (const [fraction, weight] of [[0.08, 0.8], [0.3, 0.35], [0.9, 0.15]] as const) {
      const along = reach * fraction * lengths[c];
      const gain = weight * Math.sqrt(along / (side * 0.08)) * amount;
      const st = streak(boosted, W, H, 0, along, side * 0.006)[c];
      for (let p = 0; p < band.length; p++) band[p] += st[p] * gain;
    }
    softClip(band, 0.7);
    for (let p = 0; p < line.length; p++) {
      flare[c][p] = line[p] * coat[c] + band[p] * coat[c];
    }
  }
  const core = streak(boosted, W, H, 0, side * 0.015, thin * 3);
  const veil = boosted.map((ch) => {
    const o = new Float32Array(ch);
    blur(o, W, H, side * 0.04, side * 0.04);
    return o;
  });
  for (let c = 0; c < 3; c++) {
    const veilGain = c === 2 ? 0.5 * amount : 0.5 * amount * coat[c];
    for (let p = 0; p < flare[c].length; p++) {
      flare[c][p] += core[c][p] * 1.2 * amount + veil[c][p] * veilGain;
    }
  }
  return img.map((ch, c) => {
    const o = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) o[p] = flare[c][p] + ch[p];
    return o;
  });
}

/** Thin spikes from each light, as an aperture's blades diffract it; a
 * little longer in red than in blue, as diffraction spreads longer waves. */
function starburst(img: Float32Array[], W: number, H: number, side: number, a0: LensEffectAdjustment): Float32Array[] {
  const a = normalized(a0);
  const light = sources(img, W, H, side, a.threshold);
  const reach = side * a.starLength / 100;
  const thin = Math.max(0.5, side * 0.0006);
  const spokes = Math.max(1, a.starPoints / 2);
  const rays = [new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H)];
  for (let spoke = 0; spoke < spokes; spoke++) {
    const theta = a.starAngle * Math.PI / 180 + spoke * Math.PI / spokes;
    const turned = light.map((ch) => {
      const t = new Float32Array(ch.length);
      rotatePlane(ch, W, H, -theta, t);
      return t;
    });
    const spikes = [new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H)];
    for (const [fraction, weight] of [[0.04, 1.8], [0.12, 0.9], [0.35, 0.35], [1.0, 0.1]] as const) {
      // each light drawn out along the spike first, so a small light spikes
      // as a big one does
      const width = Math.max(thin * 2, reach * fraction) * 0.8;
      const spread = width >= 3
        ? turned.map((ch) => {
          const o = new Float32Array(ch);
          morph(o, W, H, Math.min(301, Math.round(width) | 1), 1, true);
          return o;
        })
        : turned;
      const gain = weight * a.starAmount / 50;
      for (let c = 0; c < 3; c++) {
        const stretch = c === 0 ? 1 : c === 1 ? 0.9 : 0.8;
        const along = Math.max(thin * 2, reach * fraction * stretch);
        const st = streak(spread, W, H, 0, along, thin)[c];
        for (let p = 0; p < st.length; p++) spikes[c][p] += st[p] * gain;
      }
    }
    for (let c = 0; c < 3; c++) {
      const back = new Float32Array(spikes[c].length);
      rotatePlane(spikes[c], W, H, theta, back);
      for (let p = 0; p < back.length; p++) rays[c][p] += back[p];
    }
  }
  return img.map((ch, c) => {
    const o = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) o[p] = rays[c][p] + ch[p];
    return o;
  });
}

/** A black-mist diffusion filter: a share of every pixel's light scatters
 * into a near halo and a wide veil rather than being added; the brightest
 * lights scatter a little extra. */
function mist(img: Float32Array[], W: number, H: number, side: number, a0: LensEffectAdjustment): Float32Array[] {
  const a = normalized(a0);
  const scale = side * (0.2 + a.mistSize / 100 * 1.8) / 100;
  const near = img.map((ch) => {
    const o = new Float32Array(ch);
    blur(o, W, H, scale * 0.6, scale * 0.6);
    return o;
  });
  const far = img.map((ch) => {
    const o = new Float32Array(ch);
    blur(o, W, H, scale * 4, scale * 4);
    return o;
  });
  const glow = highlights(img, 0.75, W, H).map((ch) => {
    const o = new Float32Array(ch);
    blur(o, W, H, scale * 1.5, scale * 1.5);
    return o;
  });
  const strength = a.mistStrength / 100;
  const scatter = strength * 0.4;
  return img.map((ch, c) => {
    const o = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) {
      o[p] = ch[p] * (1 - scatter) + near[c][p] * (scatter * 0.6) + far[c][p] * (scatter * 0.4) + glow[c][p] * (strength * 0.35);
    }
    return o;
  });
}

/** A prism held before the lens: copies of the picture stepped along a
 * line, one way or both, each fainter than the last, with a color fringe
 * from the glass. A copy shows where it's brighter than what's behind it. */
function prism(img: Float32Array[], W: number, H: number, side: number, a0: LensEffectAdjustment): Float32Array[] {
  const a = normalized(a0);
  const theta = a.prismAngle * Math.PI / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  const shift = side * a.prismOffset / 100;
  const fringe = side * a.prismFringe / 10000;
  const ways = a.prismBothWays ? [1, -1] : [1];
  // farthest first, so each nearer copy shows over it
  let result = img.map((ch) => new Float32Array(ch));
  for (let copy = Math.round(a.prismCopies); copy >= 1; copy--) {
    const ghost = [new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H)];
    for (const way of ways) {
      const step = shift * copy * way;
      const offsets = fringe > 0 ? [step + fringe, step, step - fringe] : [step, step, step];
      for (let c = 0; c < 3; c++) {
        const moved = new Float32Array(W * H);
        translatePlane(img[c], W, H, dx * offsets[c], dy * offsets[c], moved);
        for (let p = 0; p < moved.length; p++) ghost[c][p] = Math.max(ghost[c][p], moved[p]);
      }
    }
    if (a.prismBlur > 0) {
      const sigma = side * a.prismBlur / 10000 * copy;
      for (const ch of ghost) blur(ch, W, H, sigma, sigma);
    }
    const fade = Math.pow(0.78, copy - 1) * a.prismAmount / 100;
    result = result.map((ch, c) => {
      const o = new Float32Array(ch.length);
      for (let p = 0; p < ch.length; p++) o[p] = Math.max(ghost[c][p] * fade, ch[p]);
      return o;
    });
  }
  return result;
}

/** The blur of a lens focused elsewhere: every point spreads into a disc of
 * the aperture's shape. Lights are boosted before their disc so a light's
 * disc stays bright. The discs are smooth, so the convolution runs on a
 * downsampled proxy; a Cat's Eye squeezes each disc by its field distance. */
function bokeh(img: Float32Array[], W: number, H: number, side: number, a0: LensEffectAdjustment): Float32Array[] {
  const a = normalized(a0);
  const radius = Math.max(1, side * a.bokehRadius / 100);
  const k = Math.max(1, Math.ceil(radius / 6));
  const w2 = Math.max(1, Math.ceil(W / k));
  const h2 = Math.max(1, Math.ceil(H / k));
  const r2 = radius / k;
  const ring = a.bokehRing / 100;
  // aperture kernel (unit shape × ring profile), supersampled ×3
  const K = Math.max(1, Math.ceil(r2));
  const kern = new Float32Array((2 * K + 1) * (2 * K + 1));
  let ksum = 0;
  for (let ky = -K; ky <= K; ky++) {
    for (let kx = -K; kx <= K; kx++) {
      let cover = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const px = kx + (sx - 1) / 3;
          const py = ky + (sy - 1) / 3;
          const d = Math.hypot(px, py) / r2;
          const inside = a.bokehShape === 'hexagon'
            ? hexDist(px / r2, py / r2) <= 1
            : a.bokehShape === 'oval'
              ? Math.hypot(px / r2, py / r2 / 1.35) <= 1
              : d <= 1;
          if (inside) cover++;
        }
      }
      const d = Math.hypot(kx, ky) / r2;
      const w = (cover / 9) * (1 + ring * Math.pow(Math.min(1, d), 4));
      kern[(ky + K) * (2 * K + 1) + (kx + K)] = w;
      ksum += w;
    }
  }
  if (ksum > 0) for (let i = 0; i < kern.length; i++) kern[i] /= ksum;
  const disc = (ch: Float32Array): Float32Array => {
    const small = new Float32Array(w2 * h2);
    resample(ch, W, H, small, w2, h2);
    const out = new Float32Array(small.length);
    const catseye = a.bokehShape === 'cats-eye';
    const fdx = w2 / 2;
    const fdy = h2 / 2;
    for (let y = 0; y < h2; y++) {
      for (let x = 0; x < w2; x++) {
        let acc = 0;
        let scale = 1;
        if (catseye) {
          const nx = (x - fdx) / fdx;
          const ny = (y - fdy) / fdy;
          scale = Math.max(0.25, 1 - 0.75 * (nx * nx + ny * ny) * 0.8);
        }
        const kk = Math.max(1, Math.round(K * scale));
        for (let ky = -kk; ky <= kk; ky++) {
          const yy = Math.min(h2 - 1, Math.max(0, y + ky));
          for (let kx = -kk; kx <= kk; kx++) {
            const xx = Math.min(w2 - 1, Math.max(0, x + kx));
            // resample the kernel at the squeezed scale (nearest level)
            const kx2 = Math.round(kx / scale);
            const ky2 = Math.round(ky / scale);
            const ki = (Math.min(K, Math.max(-K, ky2)) + K) * (2 * K + 1) + Math.min(K, Math.max(-K, kx2)) + K;
            acc += small[yy * w2 + xx] * kern[ki] * (kk / K);
          }
        }
        out[y * w2 + x] = acc;
      }
    }
    const back = new Float32Array(W * H);
    resample(out, w2, h2, back, W, H);
    return back;
  };
  // even at its least, lights open into clear discs: Brightness says how
  // much they glow, not whether
  const lights = highlights(img, 0.8, W, H).map((ch) => {
    const o = new Float32Array(ch.length);
    for (let p = 0; p < ch.length; p++) o[p] = ch[p] * (12 + a.bokehBrightness * 0.7);
    return o;
  });
  const discs = lights.map(disc);
  for (const ch of discs) softClip(ch, 0.8);
  const base = img.map(disc);
  return img.map((_, c) => {
    const o = new Float32Array(W * H);
    for (let p = 0; p < o.length; p++) o[p] = discs[c][p] + base[c][p];
    return o;
  });
}

/** Hexagon "distance" (flat-sided aperture): the max of |x|, |y| and the
 * two 60° axis projections, ≤1 inside. */
function hexDist(x: number, y: number): number {
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(x * 0.866 + y * 0.5), Math.abs(x * 0.866 - y * 0.5));
}

/** Volumetric light: shafts of haze lit where the straight line to the
 *  picture's own light passes through bright regions — the radial-scatter
 *  march (the classic godrays) over the image's own light mask, run on a
 *  downsampled proxy (shafts are smooth gradients) and tinted by the
 *  source's own color. The source is the brightness-weighted centroid of
 *  the picture's lights, unless the caller pins one (volumetricX/Y ≥ 0). */
function volumetric(img: Float32Array[], W: number, H: number, side: number, a0: LensEffectAdjustment): Float32Array[] {
  const a = normalized(a0);
  const light = sources(img, W, H, side, a.threshold);
  // the light's own color and position: brightness-weighted over the blurred
  // sources (the same probe the pin would otherwise need)
  const probe = light.map((ch) => {
    const o = new Float32Array(ch);
    blur(o, W, H, side * 0.02, side * 0.02);
    return o;
  });
  let sw = 0, sx = 0, sy = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const wgt = 0.2126 * probe[0][p] + 0.7152 * probe[1][p] + 0.0722 * probe[2][p];
      if (wgt > 0) {
        sw += wgt;
        sx += wgt * x;
        sy += wgt * y;
      }
    }
  }
  if (sw <= 0) return img; // no light in the picture — no shafts to make
  const lx = a.volumetricX >= 0 ? a.volumetricX * W : sx / sw;
  const ly = a.volumetricY >= 0 ? a.volumetricY * H : sy / sw;
  // the shafts march over the light mask (luma) and pick up its tint
  const mask = new Float32Array(W * H);
  let tr = 0, tg = 0, tb = 0, tw = 0;
  for (let p = 0; p < mask.length; p++) {
    mask[p] = 0.2126 * light[0][p] + 0.7152 * light[1][p] + 0.0722 * light[2][p];
    if (mask[p] > 0.05) {
      tr += light[0][p];
      tg += light[1][p];
      tb += light[2][p];
      tw++;
    }
  }
  const tint = tw > 0 ? [tr / tw / 0.7, tg / tw / 0.7, tb / tw / 0.7] : [1, 1, 1];
  // the proxy: shafts are smooth gradients, the march is T bilinear-free
  // nearest samples — a /k proxy is visually the same pass, as with bokeh
  const k = Math.max(1, Math.ceil(side / 420));
  const w2 = Math.max(1, Math.ceil(W / k));
  const h2 = Math.max(1, Math.ceil(H / k));
  const mask2 = new Float32Array(w2 * h2);
  resample(mask, W, H, mask2, w2, h2);
  const lx2 = lx / k;
  const ly2 = ly / k;
  const reach = side * a.volumetricLength / 100 / k;
  const T = 32;
  const decay = 1 - 0.55 * (a.volumetricDecay / 100); // 0.45..1 per step
  let norm = 0;
  for (let i = 0; i < T; i++) norm += Math.pow(decay, i);
  const shafts = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const dx = lx2 - x;
      const dy = ly2 - y;
      const dist = Math.hypot(dx, dy);
      const ux = dist > 0.5 ? dx / dist : 0;
      const uy = dist > 0.5 ? dy / dist : 0;
      let acc = 0;
      for (let i = 0; i < T; i++) {
        const step = Math.min(dist, ((i + 1) / T) * reach);
        const sxp = Math.max(0, Math.min(w2 - 1, Math.round(x + ux * step)));
        const syp = Math.max(0, Math.min(h2 - 1, Math.round(y + uy * step)));
        acc += mask2[syp * w2 + sxp] * Math.pow(decay, i);
        if (step >= dist) break; // reached the light
      }
      shafts[y * w2 + x] = (acc / norm) as number;
    }
  }
  const back = new Float32Array(W * H);
  resample(shafts, w2, h2, back, W, H);
  softClip(back, 0.7);
  const amount = a.volumetricAmount / 100;
  return img.map((ch, c) => {
    const o = new Float32Array(ch.length);
    const tc = Math.max(0, Math.min(1.5, tint[c]));
    for (let p = 0; p < o.length; p++) o[p] = ch[p] + back[p] * amount * tc * 1.5;
    return o;
  });
}
