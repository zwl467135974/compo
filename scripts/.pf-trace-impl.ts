/**
 * Multi-scale PatchMatch fill — a TypeScript port of Compositor's
 * PatchPixels.c (Wexler, Shechtman & Irani 2007; Barnes et al. 2009), with
 * the texture term of Newson et al. 2014 and a membrane-solved color
 * adaptation from its HealPixels.c.
 *
 * Every pixel whose 7×7 patch touches the hole is a target. Each target
 * keeps the source patch (one lying wholly on usable image) that it best
 * resembles, found by PatchMatch: a match is passed along to the next
 * pixel, shifted by one, then improved by trying patches at random, nearer
 * and nearer. Each hole pixel then becomes the blend of what every target
 * patch covering it says it should be, closer matches counting for more,
 * and the matching runs again against that. Done first on a small copy, so
 * the hole's overall structure settles before its detail, then on each copy
 * twice the size, starting from the smaller one's matches.
 *
 * Patches are compared on texture as well as color: on color alone, the
 * early blurred guess at the hole matches the plainest parts of the image,
 * and a busy area is filled flat, leaving a seam where the picture ends.
 * The hole's texture comes from the patches it copies, never from its
 * blurred guess. The C original runs its sweeps in parallel row bands; this
 * port runs them sequentially (the band split existed only for dispatch).
 *
 * Pixels arrive straight-alpha and leave straight-alpha; internally the
 * color channels are premultiplied as the C engine assumes.
 */

const R = 3; // patch radius (7×7)
const CH = 6; // channels per pixel: RGBA + texture across/down
const TEXTURE_WEIGHT = 6.0;
const SHARP_FINISH = 8.0;
const MAX_LEVELS = 12;
/** Structure-guide weight: a 1-label mismatch costs like a ~63-level color
 *  difference per pixel — strong enough to steer patches to the analogous
 *  part of the source (lit side matches lit side, sleeve matches sleeve)
 *  without overriding color entirely. */
const GUIDE_WEIGHT = 4000;


function __trace(label: string, L: Level): void {
  const M = 0xffffffffffffffffn;
  const cb = new Uint32Array(L.color.buffer, L.color.byteOffset, L.color.length);
  let c = 0n; for (let i = 0; i < cb.length; i++) c = (c + BigInt(cb[i]) * BigInt(i + 1)) & M;
  const mb = new Uint32Array(L.match.buffer, L.match.byteOffset, L.match.length);
  let mm = 0n; for (let i = 0; i < mb.length; i++) mm = (mm + BigInt(mb[i]) * BigInt(i + 1)) & M;
  const db = new Uint32Array(L.distance.buffer, L.distance.byteOffset, L.distance.length);
  let d = 0n; for (let i = 0; i < db.length; i++) d = (d + BigInt(db[i]) * BigInt(i + 1)) & M;
  console.error('PF ' + label + ' ' + L.w + 'x' + L.h + ' color=' + c.toString(16).padStart(16, '0') + ' match=' + mm.toString(16).padStart(16, '0') + ' dist=' + d.toString(16).padStart(16, '0') + ' src=' + L.sourceCount);
}

class Level {
  w = 0;
  h = 0;
  color = new Float32Array(0); // RGBA 0–255 premultiplied + texture; the hole holds its current estimate
  /** optional structure labels (analogy synthesis): when present, patch
   *  matching also compares them, so a hole pixel declared "lit side of a
   *  sleeve" pulls its texture from pixels labeled the same way */
  guide: Float32Array | null = null;
  hole = new Uint8Array(0); // to fill
  known = new Uint8Array(0); // opaque and outside the hole: matched against and copied from
  source = new Uint8Array(0); // a patch centered here lies wholly on known pixels
  target = new Uint8Array(0); // a patch centered here touches the hole
  counts = new Uint8Array(0); // per target: pixels of its patch that count (known or hole)
  match = new Int32Array(0); // per target: the source center its patch matches
  distance = new Float32Array(0); // per target: mean squared difference to that match
  sources = new Int32Array(0); // every source center, for random picks
  sourceCount = 0;
}

function levelAlloc(L: Level, w: number, h: number): void {
  const n = w * h;
  L.w = w;
  L.h = h;
  L.color = new Float32Array(n * CH);
  L.hole = new Uint8Array(n);
  L.known = new Uint8Array(n);
  L.source = new Uint8Array(n);
  L.target = new Uint8Array(n);
  L.counts = new Uint8Array(n);
  L.match = new Int32Array(n);
  L.distance = new Float32Array(n);
  L.sources = new Int32Array(n);
  L.sourceCount = 0;
}

function nextRandom(state: number): number {
  let x = state | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  x |= 0;
  return x === 0 ? 0x9e3779b9 : x;
}

// Sources, targets and the pixel counts behind each target's distance, from `hole` and `known`.
function levelClassify(L: Level): void {
  const { w, h } = L;
  const stride = w + 1;
  const knownSAT = new Float64Array(stride * (h + 1));
  const holeSAT = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let knownRow = 0;
    let holeRow = 0;
    for (let x = 0; x < w; x++) {
      knownRow += L.known[y * w + x];
      holeRow += L.hole[y * w + x];
      knownSAT[(y + 1) * stride + x + 1] = knownSAT[y * stride + x + 1] + knownRow;
      holeSAT[(y + 1) * stride + x + 1] = holeSAT[y * stride + x + 1] + holeRow;
    }
  }
  const win = (sat: Float64Array, x0: number, y0: number, x1: number, y1: number): number =>
    sat[y1 * stride + x1] - sat[y0 * stride + x1] - sat[y1 * stride + x0] + sat[y0 * stride + x0];
  L.sourceCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const x0 = Math.max(0, x - R);
      const y0 = Math.max(0, y - R);
      const x1 = Math.min(w, x + R + 1);
      const y1 = Math.min(h, y + R + 1);
      const holes = win(holeSAT, x0, y0, x1, y1);
      L.target[p] = holes > 0 ? 1 : 0;
      L.counts[p] = holes + win(knownSAT, x0, y0, x1, y1);
      const inside = x >= R && y >= R && x + R < w && y + R < h;
      if (inside && win(knownSAT, x - R, y - R, x + R + 1, y + R + 1) === (2 * R + 1) * (2 * R + 1)) {
        L.source[p] = 1;
        L.sources[L.sourceCount++] = p;
      }
    }
  }
}

// Mean squared difference between the target patch at p and the source patch at q, over the target's
// pixels that count. Gives up, returning Infinity, once it can't beat `best`.
function patchDistance(L: Level, p: number, q: number, best: number): number {
  const { w, h, color, hole, known, counts, guide } = L;
  const px = p % w;
  const py = (p / w) | 0;
  const qx = q % w;
  const qy = (q / w) | 0;
  const limit = best === Infinity ? Infinity : best * counts[p];
  let sum = 0;
  for (let dy = -R; dy <= R; dy++) {
    const y = py + dy;
    if (y < 0 || y >= h) continue;
    const qrow = (qy + dy) * w;
    for (let dx = -R; dx <= R; dx++) {
      const x = px + dx;
      if (x < 0 || x >= w) continue;
      const a = y * w + x;
      if (!(hole[a] | known[a])) continue;
      const ti = a * CH;
      const si = (qrow + qx + dx) * CH;
      for (let c = 0; c < CH; c++) {
        const d = color[ti + c] - color[si + c];
        sum += d * d;
      }
      if (guide) {
        const g = guide[a] - guide[qrow + qx + dx];
        sum += g * g * GUIDE_WEIGHT;
      }
    }
    if (sum >= limit) return Infinity;
  }
  return counts[p] ? sum / counts[p] : Infinity;
}

// One PatchMatch sweep over every target, forward or backward: propagate the neighbors' matches
// shifted by one, then try patches at random around the best so far, nearer each time.
function patchmatchPass(L: Level, forward: boolean, seed: number): void {
  const { w, h } = L;
  const step = forward ? 1 : -1;
  const reach = w > h ? w : h;
  let state = (seed ^ 0x85ebca6b) | 0;
  const rand = (): number => {
    state = nextRandom(state);
    return state >>> 0;
  };
  for (let i = 0; i < h; i++) {
    const y = forward ? i : h - 1 - i;
    for (let j = 0; j < w; j++) {
      const x = forward ? j : w - 1 - j;
      const p = y * w + x;
      if (!L.target[p]) continue;
      let best = L.match[p];
      let bestDistance = L.distance[p];
      const nx = x - step;
      const ny = y - step;
      if (nx >= 0 && nx < w && L.target[y * w + nx]) {
        const m = L.match[y * w + nx];
        const c = m + step;
        if ((m % w) + step >= 0 && (m % w) + step < w && L.source[c] && c !== best) {
          const d = patchDistance(L, p, c, bestDistance);
          if (d < bestDistance) {
            best = c;
            bestDistance = d;
          }
        }
      }
      if (ny >= 0 && ny < h && L.target[ny * w + x]) {
        const m = L.match[ny * w + x];
        const c = m + step * w;
        if (((m / w) | 0) + step >= 0 && ((m / w) | 0) + step < h && L.source[c] && c !== best) {
          const d = patchDistance(L, p, c, bestDistance);
          if (d < bestDistance) {
            best = c;
            bestDistance = d;
          }
        }
      }
      for (let r = reach; r >= 1; r = (r / 2) | 0) {
        const bx = best % w;
        const by = (best / w) | 0;
        const cx = bx + (rand() % (2 * r + 1)) - r;
        const cyv = by + (rand() % (2 * r + 1)) - r;
        if (cx < 0 || cyv < 0 || cx >= w || cyv >= h) continue;
        const c = cyv * w + cx;
        if (!L.source[c] || c === best) continue;
        const d = patchDistance(L, p, c, bestDistance);
        if (d < bestDistance) {
          best = c;
          bestDistance = d;
        }
      }
      L.match[p] = best;
      L.distance[p] = bestDistance;
    }
  }
}

// Each hole pixel becomes the blend of what every target patch covering it says it is, a closer match
// counting for more, by `sharpness`: 1 while the matches settle; more for the last blend, where the
// best matches all but decide alone, as averaging patches that disagree (in busy texture, broken
// glass) smears it. Sources lie wholly outside the hole, so the hole can be rewritten as it's read.
function vote(L: Level, sharpness: number): void {
  const { w, h } = L;
  let total = 0;
  let count = 0;
  for (let p = 0, n = w * h; p < n; p++) {
    if (L.target[p] && L.distance[p] < Infinity) {
      total += L.distance[p];
      count++;
    }
  }
  const spread = (2 * (count ? total / count : 1) + 1) / sharpness;
  const sum = new Float64Array(CH);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = y * w + x;
      if (!L.hole[a]) continue;
      sum.fill(0);
      let weights = 0;
      for (let dy = -R; dy <= R; dy++) {
        const py = y - dy;
        if (py < 0 || py >= h) continue;
        for (let dx = -R; dx <= R; dx++) {
          const px = x - dx;
          if (px < 0 || px >= w) continue;
          const p = py * w + px;
          if (!L.target[p] || L.distance[p] === Infinity) continue;
          const q = L.match[p];
          const si = (((q / w) | 0) + dy) * w + (q % w) + dx;
          const weight = Math.exp(-L.distance[p] / spread);
          for (let c = 0; c < CH; c++) sum[c] += L.color[si * CH + c] * weight;
          weights += weight;
        }
      }
      if (weights > 0) {
        for (let c = 0; c < CH; c++) L.color[a * CH + c] = sum[c] / weights;
      }
    }
  }
}

// What the matches say the pixel at (x, y) should be, blended as `vote` blends them.
function predict(L: Level, x: number, y: number, spread: number, out: Float64Array): boolean {
  const { w, h } = L;
  out.fill(0);
  let weights = 0;
  for (let dy = -R; dy <= R; dy++) {
    const py = y - dy;
    if (py < 0 || py >= h) continue;
    for (let dx = -R; dx <= R; dx++) {
      const px = x - dx;
      if (px < 0 || px >= w) continue;
      const p = py * w + px;
      if (!L.target[p] || L.distance[p] === Infinity) continue;
      const q = L.match[p];
      const si = (((q / w) | 0) + dy) * w + (q % w) + dx;
      const weight = Math.exp(-L.distance[p] / spread);
      for (let c = 0; c < 4; c++) out[c] += L.color[si * CH + c] * weight;
      weights += weight;
    }
  }
  if (weights <= 0) return false;
  for (let c = 0; c < 4; c++) out[c] /= weights;
  return true;
}

const OUTSIDE = 0;
const RING = 1;
const HOLE = 2;

// Multigrid SOR solve of Laplace's equation over the hole, with ring values pinned.
function healMembrane(value: Float32Array, role: Uint8Array, w: number, h: number, depth: number): void {
  let iterations = 300;
  if (w > 32 && h > 32 && depth < 16) {
    const cw = (w + 1) >> 1;
    const ch = (h + 1) >> 1;
    const coarse = new Float32Array(cw * ch * 4);
    const coarseRole = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        let known = 0;
        let hole = 0;
        const knownSum = [0, 0, 0, 0];
        const holeSum = [0, 0, 0, 0];
        for (let j = 0; j < 2; j++) {
          for (let i = 0; i < 2; i++) {
            const fx = x * 2 + i;
            const fy = y * 2 + j;
            if (fx >= w || fy >= h) continue;
            const p = fy * w + fx;
            if (role[p] === RING) {
              known++;
              for (let c = 0; c < 4; c++) knownSum[c] += value[p * 4 + c];
            } else if (role[p] === HOLE) {
              hole++;
              for (let c = 0; c < 4; c++) holeSum[c] += value[p * 4 + c];
            }
          }
        }
        const q = y * cw + x;
        if (known) {
          coarseRole[q] = RING;
          for (let c = 0; c < 4; c++) coarse[q * 4 + c] = knownSum[c] / known;
        } else if (hole) {
          coarseRole[q] = HOLE;
          for (let c = 0; c < 4; c++) coarse[q * 4 + c] = holeSum[c] / hole;
        }
      }
    }
    healMembrane(coarse, coarseRole, cw, ch, depth + 1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        const q = ((y >> 1)) * cw + (x >> 1);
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
        const sum0 = [0, 0, 0, 0];
        let n = 0;
        for (let k = 0; k < 4; k++) {
          const nx = x + (k === 0 ? -1 : k === 1 ? 1 : 0);
          const ny = y + (k === 2 ? -1 : k === 3 ? 1 : 0);
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (role[q] === OUTSIDE) continue;
          for (let c = 0; c < 4; c++) sum0[c] += value[q * 4 + c];
          n++;
        }
        if (!n) continue;
        for (let c = 0; c < 4; c++) value[p * 4 + c] += omega * (sum0[c] / n - value[p * 4 + c]);
      }
    }
  }
}

// Matches its surroundings' tone, as the healing brush does: copied texture can come from somewhere a
// little lighter or darker (further along a sky's gradient, say), which leaves a visible rim. Along
// the hole's edge, the difference between the image and what the matches predict there is spread
// smoothly across the hole and added.
function adaptColor(L: Level): void {
  const { w, h } = L;
  const n = w * h;
  let total = 0;
  let count = 0;
  for (let p = 0; p < n; p++) {
    if (L.target[p] && L.distance[p] < Infinity) {
      total += L.distance[p];
      count++;
    }
  }
  const spread = 2 * (count ? total / count : 1) + 1;
  const role = new Uint8Array(n); // OUTSIDE elsewhere, RING on the edge (fixed), HOLE (solved)
  const offset = new Float32Array(n * 4);
  const mean = [0, 0, 0, 0];
  const predicted = new Float64Array(4);
  let edges = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (L.hole[p]) {
        role[p] = HOLE;
        continue;
      }
      if (!L.known[p]) continue;
      let touches = 0;
      for (let j = -1; j <= 1 && !touches; j++) {
        for (let i = -1; i <= 1; i++) {
          const qx = x + i;
          const qy = y + j;
          if (qx >= 0 && qy >= 0 && qx < w && qy < h && L.hole[qy * w + qx]) {
            touches = 1;
            break;
          }
        }
      }
      if (!touches || !predict(L, x, y, spread, predicted)) continue;
      role[p] = RING;
      for (let c = 0; c < 4; c++) {
        offset[p * 4 + c] = L.color[p * CH + c] - predicted[c];
        mean[c] += offset[p * 4 + c];
      }
      edges++;
    }
  }
  if (!edges) return;
  for (let p = 0; p < n; p++) {
    if (role[p] === HOLE) {
      for (let c = 0; c < 4; c++) offset[p * 4 + c] = mean[c] / edges;
    }
  }
  healMembrane(offset, role, w, h, 0);
  for (let p = 0; p < n; p++) {
    if (role[p] === HOLE) {
      for (let c = 0; c < 4; c++) L.color[p * CH + c] += offset[p * 4 + c];
    }
  }
}

// Distances for every target's current match.
function measure(L: Level): void {
  for (let p = 0, n = L.w * L.h; p < n; p++) {
    if (L.target[p]) L.distance[p] = patchDistance(L, p, L.match[p], Infinity);
  }
}

// The matching and blending, `iterations` times over.
function settle(L: Level, iterations: number, seed: number): void {
  for (let i = 0; i < iterations; i++) {
    patchmatchPass(L, i % 2 === 0, (seed + Math.imul(i, 0x632be5ab)) | 0);
    vote(L, 1);
    measure(L);
  }
}

// Each known pixel's texture: how sharply its brightness changes across and down, averaged over the
// 5×5 around it, in the two channels after its color. Hole pixels get theirs from what they copy.
function measureTexture(L: Level): void {
  const { w, h } = L;
  const stride = w + 1;
  const edge = new Float32Array(w * h * 2);
  const sat = new Float64Array(stride * (h + 1) * 3);
  const luma = (q: number): number => (L.color[q * CH] + L.color[q * CH + 1] + L.color[q * CH + 2]) / 3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!L.known[p]) continue;
      if (x > 0 && x + 1 < w && L.known[p - 1] && L.known[p + 1]) edge[p * 2] = Math.abs(luma(p + 1) - luma(p - 1)) / 2;
      if (y > 0 && y + 1 < h && L.known[p - w] && L.known[p + w]) edge[p * 2 + 1] = Math.abs(luma(p + w) - luma(p - w)) / 2;
    }
  }
  // Summed tables of the two edges and of how many known pixels there are, for 5×5 averages over
  // known pixels.
  for (let y = 0; y < h; y++) {
    const row = [0, 0, 0];
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      row[0] += edge[p * 2];
      row[1] += edge[p * 2 + 1];
      row[2] += L.known[p];
      for (let k = 0; k < 3; k++) {
        sat[((y + 1) * stride + x + 1) * 3 + k] = sat[(y * stride + x + 1) * 3 + k] + row[k];
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!L.known[p]) continue;
      const x0 = Math.max(0, x - 2);
      const y0 = Math.max(0, y - 2);
      const x1 = Math.min(w, x + 3);
      const y1 = Math.min(h, y + 3);
      const v = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        v[k] =
          sat[(y1 * stride + x1) * 3 + k] - sat[(y0 * stride + x1) * 3 + k] -
          sat[(y1 * stride + x0) * 3 + k] + sat[(y0 * stride + x0) * 3 + k];
      }
      L.color[p * CH + 4] = (v[0] / v[2]) * TEXTURE_WEIGHT;
      L.color[p * CH + 5] = (v[1] / v[2]) * TEXTURE_WEIGHT;
    }
  }
}

// A copy half the size: a pixel is hole if any of its four is, known if all of them are.
function downsample(F: Level, C: Level): void {
  const w = (F.w + 1) >> 1;
  const h = (F.h + 1) >> 1;
  levelAlloc(C, w, h);
  const all = new Float64Array(CH);
  const sure = new Float64Array(CH);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let present = 0;
      let known = 0;
      let hole = 0;
      all.fill(0);
      sure.fill(0);
      for (let j = 0; j < 2; j++) {
        for (let i = 0; i < 2; i++) {
          const fx = 2 * x + i;
          const fy = 2 * y + j;
          if (fx >= F.w || fy >= F.h) continue;
          const f = fy * F.w + fx;
          present++;
          known += F.known[f];
          hole |= F.hole[f];
          for (let c = 0; c < CH; c++) {
            all[c] += F.color[f * CH + c];
            if (F.known[f]) sure[c] += F.color[f * CH + c];
          }
        }
      }
      const p = y * w + x;
      C.hole[p] = hole;
      C.known[p] = !hole && known === present ? 1 : 0;
      for (let c = 0; c < CH; c++) C.color[p * CH + c] = known ? sure[c] / known : all[c] / present;
    }
  }
  if (F.guide) {
    C.guide = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let g = 0, n = 0;
        for (let j = 0; j < 2; j++) {
          for (let i = 0; i < 2; i++) {
            const fx = 2 * x + i, fy = 2 * y + j;
            if (fx >= F.w || fy >= F.h) continue;
            g += F.guide[fy * F.w + fx];
            n++;
          }
        }
        C.guide[y * w + x] = n ? g / n : 0;
      }
    }
  }
  // Texture stays as measured at full size, averaged down, rather than measured again here: shrunk,
  // busy texture blurs to a plain mid-tone, which would match the plainest parts of the image and
  // fill the hole flat.
  levelClassify(C);
}

// The coarsest hole's first guess: filled in from its edge inward, each pixel the average of the
// filled neighbors around it, and whatever no edge reaches the average of the known image.
function fillInward(L: Level): void {
  const { w, h } = L;
  const n = w * h;
  const done = new Uint8Array(n);
  const next = new Uint8Array(n);
  const mean = new Float64Array(CH);
  let known = 0;
  for (let p = 0; p < n; p++) {
    done[p] = L.known[p];
    if (L.known[p]) {
      known++;
      for (let c = 0; c < CH; c++) mean[c] += L.color[p * CH + c];
    }
  }
  for (let changed = 1; changed;) {
    changed = 0;
    next.set(done);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (!L.hole[p] || done[p]) continue;
        const sum = new Float64Array(CH);
        let around = 0;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            if (!i && !j) continue;
            const qx = x + i;
            const qy = y + j;
            if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
            if (!done[qy * w + qx]) continue;
            for (let c = 0; c < CH; c++) sum[c] += L.color[(qy * w + qx) * CH + c];
            around++;
          }
        }
        if (!around) continue;
        for (let c = 0; c < CH; c++) L.color[p * CH + c] = sum[c] / around;
        next[p] = 1;
        changed = 1;
      }
    }
    done.set(next);
  }
  for (let p = 0; p < n; p++) {
    if (L.hole[p] && !done[p]) {
      for (let c = 0; c < CH; c++) L.color[p * CH + c] = known ? mean[c] / known : 0;
    }
  }
}

function matchRandomly(L: Level, seed: number): void {
  let state = seed | 1;
  for (let p = 0, n = L.w * L.h; p < n; p++) {
    if (L.target[p]) {
      state = nextRandom(state);
      L.match[p] = L.sources[(state >>> 0) % L.sourceCount];
    }
  }
}

// The finer copy starts where the coarser one finished: its hole from the coarser estimate, each
// target's match from the coarser match, scaled up.
function upsample(C: Level, F: Level, seed: number): void {
  const { w } = F;
  let state = seed | 1;
  const rand = (): number => {
    state = nextRandom(state);
    return state >>> 0;
  };
  for (let y = 0; y < F.h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const c = (y >> 1) * C.w + (x >> 1);
      if (F.hole[p]) {
        for (let ch = 0; ch < CH; ch++) F.color[p * CH + ch] = C.color[c * CH + ch];
      }
      if (!F.target[p]) continue;
      let candidate = -1;
      if (C.target[c]) {
        const m = C.match[c];
        const mx = 2 * (m % C.w) + (x & 1);
        const my = 2 * ((m / C.w) | 0) + (y & 1);
        if (mx < w && my < F.h && F.source[my * w + mx]) candidate = my * w + mx;
      }
      F.match[p] = candidate >= 0 ? candidate : F.sources[rand() % F.sourceCount];
    }
  }
}

/**
 * Fill the hole (nonzero mask bytes) of `rgba` from matching patches of the
 * image around it. Returns false when there are no usable source pixels
 * (nothing opaque outside the hole); true otherwise, with the hole pixels
 * rewritten in place. Deterministic in `seed`.
 */
export function patchFill(
  rgba: Uint8ClampedArray,
  W: number,
  H: number,
  hole: Uint8Array,
  seed = 7,
  guide?: Float32Array,
  /** the final blend's sharpness: higher = the best patch alone nearly
   *  decides each pixel (flat, crisp copies) instead of averaging several
   *  (soft, ghosted). Pixel art wants it high: averaging mid-tones that the
   *  palette never contained reads as blur. Default keeps photo behavior. */
  finishSharpness = SHARP_FINISH,
): boolean {
  // Work on the hole and the image around it: room to find texture, without a whole large layer at
  // every size.
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!hole[y * W + x]) continue;
      if (x < x0) x0 = x;
      if (x + 1 > x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y + 1 > y1) y1 = y + 1;
    }
  }
  if (x1 <= x0) return true; // empty hole: nothing to do
  const size = x1 - x0 > y1 - y0 ? x1 - x0 : y1 - y0;
  const margin = size < 64 ? 64 : size;
  const bx0 = Math.max(0, x0 - margin);
  const by0 = Math.max(0, y0 - margin);
  const bx1 = Math.min(W, x1 + margin);
  const by1 = Math.min(H, y1 + margin);

  const levels: Level[] = [];
  for (let i = 0; i < MAX_LEVELS; i++) levels.push(new Level());
  const fine = levels[0];
  levelAlloc(fine, bx1 - bx0, by1 - by0);
  for (let y = 0; y < fine.h; y++) {
    for (let x = 0; x < fine.w; x++) {
      const si = ((by0 + y) * W + bx0 + x) * 4;
      const p = y * fine.w + x;
      fine.hole[p] = hole[(by0 + y) * W + bx0 + x] !== 0 ? 1 : 0;
      fine.known[p] = !fine.hole[p] && rgba[si + 3] === 255 ? 1 : 0;
      const a = rgba[si + 3] / 255;
      for (let c = 0; c < 4; c++) fine.color[p * CH + c] = rgba[si + c] * a; // premultiply
    }
  }
  levelClassify(fine);
  measureTexture(fine);
  __trace("init", fine);
  if (guide) {
    fine.guide = new Float32Array(fine.w * fine.h);
    for (let y = 0; y < fine.h; y++) {
      for (let x = 0; x < fine.w; x++) {
        fine.guide[y * fine.w + x] = guide[(by0 + y) * W + bx0 + x] ?? 0;
      }
    }
  }
  let count = 1;
  if (!fine.sourceCount) return false;
  // Halved until the hole is a couple of patches across, or the image too small to hold sources.
  for (let span = size; span > 4 * (2 * R + 1) && count < MAX_LEVELS; span = (span / 2) | 0) {
    const F = levels[count - 1];
    if (F.w < 8 * (2 * R + 1) || F.h < 8 * (2 * R + 1)) break;
    downsample(F, levels[count]);
    __trace("down" + count, levels[count]);
    if (!levels[count].sourceCount) break;
    count++;
  }
  const coarsest = levels[count - 1];
  fillInward(coarsest);
  __trace("fill", coarsest);
  matchRandomly(coarsest, seed);
  __trace("rand", coarsest);
  measure(coarsest);
  __trace("meas-c", coarsest);
  settle(coarsest, 12, seed);
  __trace("settle-c", coarsest);
  for (let i = count - 2; i >= 0; i--) {
    upsample(levels[i + 1], levels[i], (seed + i) | 0);
    __trace("up" + i, levels[i]);
    measure(levels[i]);
    __trace("meas" + i + "a", levels[i]);
    vote(levels[i], 1);
    __trace("vote" + i, levels[i]);
    measure(levels[i]);
    __trace("meas" + i + "b", levels[i]);
    settle(levels[i], i === 0 ? 4 : 6, (seed + 0x1000 * (i + 1)) | 0);
    __trace("settle" + i, levels[i]);
  }
  vote(fine, finishSharpness);
  __trace("votefinal", fine);
  adaptColor(fine);
  __trace("adapt", fine);
  for (let y = 0; y < fine.h; y++) {
    for (let x = 0; x < fine.w; x++) {
      const p = y * fine.w + x;
      if (!fine.hole[p]) continue;
      const t = ((by0 + y) * W + bx0 + x) * 4;
      const alpha = Math.min(255, Math.max(0, fine.color[p * CH + 3]));
      rgba[t + 3] = Math.round(alpha);
      for (let c = 0; c < 3; c++) {
        const prem = Math.min(alpha, Math.max(0, fine.color[p * CH + c]));
        rgba[t + c] = alpha > 0 ? (prem * 255) / alpha : 0; // un-premultiply
      }
    }
  }
  return true;
}
