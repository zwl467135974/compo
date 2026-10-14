/**
 * Spot healing's Create Texture and Proximity Match modes — a TypeScript
 * port of Compositor's HealPixels.c. (Content-Aware, its mode 0, is the
 * shared multi-scale PatchMatch in patchfill.ts; when that fill has no
 * image to rebuild from it falls back to mode 1 here, as in the C.)
 *
 * Create Texture fills the spot smoothly from its own edges and adds grain
 * matched to the detail around it. Proximity Match copies texture from the
 * nearby patch whose ring of pixels best matches the ring around the spot.
 * Both blend the copied texture so it meets the surrounding tone exactly:
 * the difference along the spot's edge is spread smoothly across it — a
 * membrane solved by relaxation, coarse copies first so a large area
 * settles in few passes.
 *
 * Pixels arrive and leave premultiplied RGBA (the stroke commit converts
 * its straight-alpha layer buffer around the call). `coverage` is one byte
 * per pixel over the whole layer, 0–255; the result replaces the original
 * by coverage × opacity. Returns false when the spot has no ring at all
 * (nothing around it to work from).
 */

const OUTSIDE = 0;
const RING = 1;
const HOLE = 2;

function hash(x: number): number {
  x >>>= 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}
function unit(key: number): number {
  return (hash(key) >>> 8) / 16777216;
}

/** Half-open bounds of nonzero coverage over the whole layer. */
function coverageBounds(coverage: Uint8Array, width: number, height: number): [number, number, number, number] {
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!coverage[row + x]) continue;
      if (x < x0) x0 = x;
      if (x + 1 > x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y + 1 > y1) y1 = y + 1;
    }
  }
  if (x1 <= x0 || y1 <= y0) return [0, 0, 0, 0];
  return [x0, y0, x1, y1];
}

/** Mean squared difference between the ring around the spot and the ring
 *  around the patch offset by (dx, dy). Infinite when the patch would
 *  overlap the spot or leave the image. */
function score(rgba: Uint8ClampedArray, role: Uint8Array, wx0: number, wy0: number,
               ww: number, wh: number, dx: number, dy: number, W: number, H: number): number {
  if (Math.abs(dx) < ww && Math.abs(dy) < wh) return Infinity;
  if (wx0 + dx < 0 || wy0 + dy < 0 || wx0 + ww + dx > W || wy0 + wh + dy > H) return Infinity;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      if (role[y * ww + x] !== RING) continue;
      const t = ((wy0 + y) * W + wx0 + x) * 4;
      const s = ((wy0 + y + dy) * W + wx0 + x + dx) * 4;
      for (let c = 0; c < 4; c++) { const d = rgba[t + c] - rgba[s + c]; sum += d * d; }
      n++;
    }
  }
  return n ? sum / n : Infinity;
}

/** Smooth values over HOLE pixels, fixed to the RING values around them.
 *  A coarser copy is solved first and used as the starting point, so a
 *  large area settles in few passes. */
function membrane(value: Float32Array, role: Uint8Array, w: number, h: number, depth: number): void {
  let iterations = 300;
  if (w > 32 && h > 32 && depth < 16) {
    const cw = (w + 1) >> 1, ch = (h + 1) >> 1;
    const coarse = new Float32Array(cw * ch * 4);
    const coarseRole = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        let known = 0, hole = 0;
        const knownSum = [0, 0, 0, 0], holeSum = [0, 0, 0, 0];
        for (let j = 0; j < 2; j++) {
          for (let i = 0; i < 2; i++) {
            const fx = x * 2 + i, fy = y * 2 + j;
            if (fx >= w || fy >= h) continue;
            const p = fy * w + fx;
            if (role[p] === RING) { known++; for (let c = 0; c < 4; c++) knownSum[c] += value[p * 4 + c]; }
            else if (role[p] === HOLE) { hole++; for (let c = 0; c < 4; c++) holeSum[c] += value[p * 4 + c]; }
          }
        }
        const q = y * cw + x;
        if (known) { coarseRole[q] = RING; for (let c = 0; c < 4; c++) coarse[q * 4 + c] = knownSum[c] / known; }
        else if (hole) { coarseRole[q] = HOLE; for (let c = 0; c < 4; c++) coarse[q * 4 + c] = holeSum[c] / hole; }
      }
    }
    membrane(coarse, coarseRole, cw, ch, depth + 1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x, q = (y >> 1) * cw + (x >> 1);
        if (role[p] === HOLE && coarseRole[q] === HOLE) {
          for (let c = 0; c < 4; c++) value[p * 4 + c] = coarse[q * 4 + c];
        }
      }
    }
    iterations = 40;
  }
  const omega = 1.8;
  for (let it = 0; it < iterations; it++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (role[p] !== HOLE) continue;
        const sum = [0, 0, 0, 0];
        let n = 0;
        const neighbors = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
        for (let k = 0; k < 4; k++) {
          const nx = neighbors[k][0], ny = neighbors[k][1];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (role[q] === OUTSIDE) continue;
          for (let c = 0; c < 4; c++) sum[c] += value[q * 4 + c];
          n++;
        }
        if (!n) continue;
        for (let c = 0; c < 4; c++) value[p * 4 + c] += omega * (sum[c] / n - value[p * 4 + c]);
      }
    }
  }
}

/**
 * @param rgba   premultiplied RGBA, width×height, modified in place
 * @param coverage one byte per pixel marking what to heal (0–255)
 * @param mode   1 Create Texture, 2 Proximity Match; 0 behaves as 2 with a
 *               wider source search (Content-Aware's fallback)
 */
export function spotHeal(rgba: Uint8ClampedArray, coverage: Uint8Array, width: number, height: number,
                         opacity: number, mode: number, seed: number): boolean {
  const W = width, H = height;
  const bounds = coverageBounds(coverage, W, H);
  if (bounds[2] <= bounds[0]) return true;
  const bw = bounds[2] - bounds[0], bh = bounds[3] - bounds[1];
  const size = Math.max(bw, bh);
  let ring = Math.floor(size / 8);
  if (ring < 2) ring = 2;
  if (ring > 16) ring = 16;
  // Work box: the spot plus its ring, clipped to the image.
  const wx0 = Math.max(0, bounds[0] - ring), wy0 = Math.max(0, bounds[1] - ring);
  const wx1 = Math.min(W, bounds[2] + ring), wy1 = Math.min(H, bounds[3] + ring);
  const ww = wx1 - wx0, wh = wy1 - wy0, wn = ww * wh;

  const role = new Uint8Array(wn);
  const near = new Uint8Array(wn);
  const prefix = new Int32Array(Math.max(ww, wh) + 1);
  const value = new Float32Array(wn * 4);
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      role[y * ww + x] = coverage[(wy0 + y) * W + (wx0 + x)] ? HOLE : OUTSIDE;
    }
  }
  // The ring: pixels within `ring` of the spot (a square dilation, row pass then column pass).
  for (let y = 0; y < wh; y++) {
    prefix[0] = 0;
    for (let x = 0; x < ww; x++) prefix[x + 1] = prefix[x] + (role[y * ww + x] === HOLE ? 1 : 0);
    for (let x = 0; x < ww; x++) {
      const lo = Math.max(0, x - ring), hi = Math.min(ww, x + ring + 1);
      near[y * ww + x] = prefix[hi] - prefix[lo] > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < ww; x++) {
    prefix[0] = 0;
    for (let y = 0; y < wh; y++) prefix[y + 1] = prefix[y] + near[y * ww + x];
    for (let y = 0; y < wh; y++) {
      const lo = Math.max(0, y - ring), hi = Math.min(wh, y + ring + 1);
      if (role[y * ww + x] === OUTSIDE && prefix[hi] - prefix[lo] > 0) role[y * ww + x] = RING;
    }
  }
  let ringCount = 0;
  for (let p = 0; p < wn; p++) ringCount += role[p] === RING ? 1 : 0;
  if (!ringCount) return false;

  // Source patch: the nearby offset whose ring best matches the spot's.
  let ox = 0, oy = 0;
  let haveSource = false;
  if (mode !== 1) {
    const factors = [1.05, 1.35, 1.75, 2.25, 2.8];
    const count = mode === 2 ? 2 : 5;
    let best = Infinity;
    for (let f = 0; f < count; f++) {
      for (let a = 0; a < 24; a++) {
        const angle = a * Math.PI / 12;
        const dx = Math.round(Math.cos(angle) * factors[f] * ww);
        const dy = Math.round(Math.sin(angle) * factors[f] * wh);
        let s = score(rgba, role, wx0, wy0, ww, wh, dx, dy, W, H);
        if (!isFinite(s)) continue;
        s *= mode === 2 ? 1 + 0.6 * f : 1 + 0.1 * f; // nearer patches win ties
        if (s < best) { best = s; ox = dx; oy = dy; }
      }
    }
    if (isFinite(best)) {
      // Fine-tune the alignment so repeating texture lines up.
      const cx = ox, cy = oy;
      let refined = score(rgba, role, wx0, wy0, ww, wh, cx, cy, W, H);
      for (let j = -3; j <= 3; j++) {
        for (let i = -3; i <= 3; i++) {
          const s = score(rgba, role, wx0, wy0, ww, wh, cx + i, cy + j, W, H);
          if (s < refined) { refined = s; ox = cx + i; oy = cy + j; }
        }
      }
      haveSource = true;
    }
  }

  // Membrane: the edge difference between the original and the patch (or
  // the original itself for a smooth fill), spread across the spot.
  const mean = [0, 0, 0, 0];
  const detail = [0, 0, 0];
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const p = y * ww + x;
      if (role[p] !== RING) continue;
      const ix = wx0 + x, iy = wy0 + y;
      const t = (iy * W + ix) * 4;
      const s = haveSource ? ((iy + oy) * W + ix + ox) * 4 : -1;
      for (let c = 0; c < 4; c++) {
        value[p * 4 + c] = rgba[t + c] - (s >= 0 ? rgba[s + c] : 0);
        mean[c] += value[p * 4 + c];
      }
      if (!haveSource) {
        // Fine detail around the spot: each pixel against the average of its neighbours.
        for (let c = 0; c < 3; c++) {
          let around = 0, n = 0;
          const offsets = [[ix - 1, iy], [ix + 1, iy], [ix, iy - 1], [ix, iy + 1]];
          for (let k = 0; k < 4; k++) {
            const nx = offsets[k][0], ny = offsets[k][1];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            around += rgba[(ny * W + nx) * 4 + c];
            n++;
          }
          if (n) { const d = rgba[t + c] - around / n; detail[c] += d * d; }
        }
      }
    }
  }
  for (let c = 0; c < 4; c++) mean[c] /= ringCount;
  for (let p = 0; p < wn; p++) {
    if (role[p] === HOLE) for (let c = 0; c < 4; c++) value[p * 4 + c] = mean[c];
  }
  membrane(value, role, ww, wh, 0);
  for (let c = 0; c < 3; c++) detail[c] = Math.sqrt(detail[c] / ringCount) * 0.9;

  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const p = y * ww + x;
      if (role[p] !== HOLE) continue;
      const ix = wx0 + x, iy = wy0 + y;
      const t = (iy * W + ix) * 4;
      const s = haveSource ? ((iy + oy) * W + ix + ox) * 4 : -1;
      const amount = coverage[iy * W + ix] / 255 * opacity;
      let grain = 0;
      if (!haveSource) {
        const key = hash(seed ^ hash(iy * W + ix));
        const u1 = unit(key), u2 = unit(key ^ 0x68e31da4);
        grain = Math.sqrt(-2 * Math.log(1 - u1)) * Math.cos(2 * Math.PI * u2);
      }
      const out = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const healed = (s >= 0 ? rgba[s + c] : 0) + value[p * 4 + c] + (c < 3 ? grain * detail[c] : 0);
        out[c] = rgba[t + c] + (healed - rgba[t + c]) * amount;
      }
      const alpha = Math.min(255, Math.max(0, out[3]));
      rgba[t + 3] = Math.round(alpha);
      for (let c = 0; c < 3; c++) {
        const v = Math.min(alpha, Math.max(0, out[c]));
        rgba[t + c] = Math.round(v);
      }
    }
  }
  return true;
}
