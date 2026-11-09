/**
 * PS Wave — the displacement kernel, formula-for-formula with photocraft's
 * algo::distort (MIT, read as a spec): N seeded generators, each with a
 * wavelength/amplitude drawn from [min,max] by a deterministic integer hash
 * and two random phases; every destination pixel's x displaces by the wave
 * driven along y and its y by the wave along x, averaged over the
 * generators. Shapes: sine / triangle / square. Undefined areas clamp to
 * the edge, wrap, or go transparent. Both engines run the same integer
 * hash, so the same seed displaces identically everywhere.
 */

export type WaveShape = 'sine' | 'triangle' | 'square';
export type WaveUndefined = 'clamp' | 'wrap' | 'transparent';

export interface WaveAdj {
  generators?: number; // 1..64 (default 4)
  wavelength: [number, number]; // min..max px, both >= 1
  amplitude: [number, number]; // min..max px, 0..999
  shape?: WaveShape;
  undefinedAreas?: WaveUndefined;
  seed?: number;
}

const TAU = Math.PI * 2;

/** u32 avalanche hash → [0,1): the same integer math both engines run. */
function hash01(x: number, y: number, c: number, seed: number): number {
  let h = (
    Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^
    Math.imul(c, 0xcb1ab31f) ^ Math.imul(seed, 0x9e3779b9)
  ) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h >>> 8) / 16777216; // 2^24
}

function waveShape(kind: WaveShape, phase: number): number {
  if (kind === 'sine') return Math.sin(phase);
  const p = (((phase % TAU) + TAU) % TAU) / TAU;
  if (kind === 'triangle') return 1 - 4 * Math.abs(p - 0.5);
  return p < 0.5 ? 1 : -1;
}

/** Displaces `plane` (premultiplied float, in place) through the wave map. */
export function wavePlane(plane: Float32Array, W: number, H: number, adj: WaveAdj): void {
  const n = Math.max(1, Math.min(64, Math.round(adj.generators ?? 4)));
  const lerp = (ab: [number, number], t: number): number => ab[0] + Math.max(ab[1] - ab[0], 0) * t;
  const seed = adj.seed ?? 7;
  const kind = adj.shape ?? 'sine';
  const edge: WaveUndefined = adj.undefinedAreas ?? 'clamp';
  const gens: Array<[number, number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    const r = (k: number): number => hash01(i, k, 7, seed);
    gens.push([
      Math.max(1, lerp(adj.wavelength, r(1))),
      lerp(adj.amplitude, r(2)),
      r(3) * TAU,
      r(4) * TAU,
    ]);
  }
  const src = plane.slice();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let dx = 0, dy = 0;
      for (const [len, amp, p1, p2] of gens) {
        dx += amp * waveShape(kind, (TAU * y) / len + p1);
        dy += amp * waveShape(kind, (TAU * x) / len + p2);
      }
      const sx = Math.round(x + dx / n);
      const sy = Math.round(y + dy / n);
      const o = (y * W + x) * 4;
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) {
        if (edge === 'transparent') {
          plane[o] = plane[o + 1] = plane[o + 2] = plane[o + 3] = 0;
          continue;
        }
        const cx = edge === 'wrap' ? (((sx % W) + W) % W) : Math.min(W - 1, Math.max(0, sx));
        const cy = edge === 'wrap' ? (((sy % H) + H) % H) : Math.min(H - 1, Math.max(0, sy));
        const j = (cy * W + cx) * 4;
        plane[o] = src[j]; plane[o + 1] = src[j + 1]; plane[o + 2] = src[j + 2]; plane[o + 3] = src[j + 3];
        continue;
      }
      const j = (sy * W + sx) * 4;
      plane[o] = src[j]; plane[o + 1] = src[j + 1]; plane[o + 2] = src[j + 2]; plane[o + 3] = src[j + 3];
    }
  }
}
