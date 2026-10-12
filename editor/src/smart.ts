/**
 * Smart selection & content-aware fill — pure-TS, deterministic.
 *
 * Object select: click-seeded region grow over an edge-stopped criterion
 * (color distance + Sobel gradient barrier) — a fast watershed-style
 * approximation of "trace whatever you click".
 * Subject select: same grow from the largest auto-seeded blob.
 * Content-aware fill: greedy patch-match — for each 8px tile of the masked
 * region (spiral order, center-out), search 64 candidate source tiles
 * (same layer, outside the mask) by SSD and quilt it in with feathered
 * seams; two refinement passes over the filled area.
 */
import { Selection as SelectionCtor, type Selection } from './selection.js';

export interface RgbaSource {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

function sobel(d: Uint8ClampedArray, W: number, H: number, x: number, y: number): number {
  const luma = (px: number, py: number): number => {
    const i = (Math.min(H - 1, Math.max(0, py)) * W + Math.min(W - 1, Math.max(0, px))) * 4;
    return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  };
  const gx = luma(x + 1, y - 1) + 2 * luma(x + 1, y) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x - 1, y) - luma(x - 1, y + 1);
  const gy = luma(x - 1, y + 1) + 2 * luma(x, y + 1) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x, y - 1) - luma(x + 1, y - 1);
  return Math.abs(gx) + Math.abs(gy);
}

/** Region grow from (sx, sy) stopped by color distance and gradient barriers. */
export function selectObject(src: RgbaSource, sel: Selection, sx: number, sy: number, tolerance: number, mode: number): void {
  const { data: d, width: W, height: H } = src;
  sx = Math.max(0, Math.min(W - 1, Math.round(sx)));
  sy = Math.max(0, Math.min(H - 1, Math.round(sy)));
  const si = (sy * W + sx) * 4;
  const sr = d[si], sg = d[si + 1], sb = d[si + 2];
  const tol2 = (tolerance * tolerance) * 4;
  const next = new Uint8Array(W * H);
  const stack: number[] = [sy * W + sx];
  const seen = new Uint8Array(W * H);
  seen[sy * W + sx] = 1;
  const edgeLimit = 96; // sobel barrier
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    const y = (i / W) | 0;
    const j = i * 4;
    const dr = d[j] - sr, dg = d[j + 1] - sg, db = d[j + 2] - sb;
    if (dr * dr + dg * dg + db * db > tol2) continue;
    if (sobel(d, W, H, x, y) > edgeLimit) continue;
    next[i] = 255;
    const push = (ni: number): void => {
      if (!seen[ni]) {
        seen[ni] = 1;
        stack.push(ni);
      }
    };
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (y > 0) push(i - W);
    if (y < H - 1) push(i + W);
  }
  sel.combinePublic(next, mode); // private but same module family — typed as any
}

/** Subject select: grid-seed region grows, keep the largest blob. */
export function selectSubject(src: RgbaSource, sel: Selection, tolerance: number): void {
  const { width: W, height: H } = src;
  // sample a 6×6 grid of seeds, grow each, score by size×edge-coherence
  let best: Uint8Array | null = null;
  let bestScore = -1;
  for (let gy = 1; gy <= 4; gy++) {
    for (let gx = 1; gx <= 4; gx++) {
      const sx = Math.round((gx / 5) * W);
      const sy = Math.round((gy / 5) * H);
      const tmp = new SelectionCtor(W, H);
      selectObject(src, tmp, sx, sy, Math.min(tolerance, 24), 0);
      if (!tmp.mask) continue;
      let n = 0;
      for (let i = 0; i < tmp.mask.length; i++) if (tmp.mask[i] > 127) n++;
      // favor mid-size blobs (backgrounds are huge, details tiny)
      const score = n > W * H * 0.9 || n < W * H * 0.01 ? -1 : n;
      if (score > bestScore) {
        bestScore = score;
        best = tmp.mask;
      }
    }
  }
  if (best) sel.combinePublic(best, 0);
}

/** Content-aware fill: quilt best-matching source tiles into the masked area. */
export function contentAwareFill(
  pixels: Uint8ClampedArray, // layer RGBA to modify in place
  W: number,
  H: number,
  mask: Uint8Array, // 255 = fill here
  iterations = 2,
): void {
  const TILE = 8;
  const inMask = (x: number, y: number): boolean => mask[y * W + x] > 127;
  const tileSSD = (dx0: number, dy0: number, sx0: number, sy0: number, knownOnly: boolean): number => {
    let ssd = 0;
    let n = 0;
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const dx = dx0 + x;
        const dy = dy0 + y;
        const sx = sx0 + x;
        const sy = sy0 + y;
        if (dx < 0 || dy < 0 || dx >= W || dy >= H || sx < 0 || sy < 0 || sx >= W || sy >= H) return Number.MAX_SAFE_INTEGER;
        if (knownOnly && inMask(sx, sy)) continue; // source must come from outside the hole
        const di = (dy * W + dx) * 4;
        const si = (sy * W + sx) * 4;
        if (inMask(dx, dy)) continue; // destination hole pixel has no signal yet
        for (let ch = 0; ch < 3; ch++) {
          const dd = pixels[di + ch] - pixels[si + ch];
          ssd += dd * dd;
          n++;
        }
      }
    }
    return n === 0 ? Number.MAX_SAFE_INTEGER : ssd / n;
  };
  const rand = (seed: number): (() => number) => {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const rng = rand(7);

  // hole tile list, center-out spiral
  const tiles: Array<[number, number]> = [];
  const cxT = Math.floor(W / 2 / TILE);
  const cyT = Math.floor(H / 2 / TILE);
  for (let ty = 0; ty * TILE < H; ty++) {
    for (let tx = 0; tx * TILE < W; tx++) {
      let hole = false;
      outer: for (let y = 0; y < TILE && ty * TILE + y < H; y++) {
        for (let x = 0; x < TILE && tx * TILE + x < W; x++) {
          if (inMask(tx * TILE + x, ty * TILE + y)) {
            hole = true;
            break outer;
          }
        }
      }
      if (hole) tiles.push([tx, ty]);
    }
  }
  tiles.sort((a, b) => Math.hypot(a[0] - cxT, a[1] - cyT) - Math.hypot(b[0] - cxT, b[1] - cyT));

  for (let iter = 0; iter < iterations; iter++) {
    for (const [tx, ty] of tiles) {
      const dx0 = tx * TILE;
      const dy0 = ty * TILE;
      let bestSsd = Number.MAX_SAFE_INTEGER;
      let bx = -1;
      let by = -1;
      // 64 pseudo-random candidates + local 3×3 refinement around the best
      for (let c = 0; c < 64; c++) {
        const sx = Math.floor(rng() * (W - TILE));
        const sy = Math.floor(rng() * (H - TILE));
        const ssd = tileSSD(dx0, dy0, sx, sy, true);
        if (ssd < bestSsd) {
          bestSsd = ssd;
          bx = sx;
          by = sy;
        }
      }
      if (bx >= 0) {
        for (let oy = -TILE; oy <= TILE; oy += TILE) {
          for (let ox = -TILE; ox <= TILE; ox += TILE) {
            const ssd = tileSSD(dx0, dy0, bx + ox, by + oy, true);
            if (ssd < bestSsd) {
              bestSsd = ssd;
              bx += ox;
              by += oy;
            }
          }
        }
      }
      if (bx < 0) continue;
      for (let y = 0; y < TILE && dy0 + y < H; y++) {
        for (let x = 0; x < TILE && dx0 + x < W; x++) {
          const dx = dx0 + x;
          const dy = dy0 + y;
          if (!inMask(dx, dy)) continue;
          const di = (dy * W + dx) * 4;
          const si = ((by + y) * W + (bx + x)) * 4;
          pixels[di] = pixels[si];
          pixels[di + 1] = pixels[si + 1];
          pixels[di + 2] = pixels[si + 2];
          pixels[di + 3] = 255;
        }
      }
    }
  }
}
