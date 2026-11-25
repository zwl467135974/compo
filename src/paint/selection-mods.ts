/**
 * Selection modifications shared by the editor's Select menu and the
 * `refineMask` op — one kernel, two surfaces. Expand / contract (PS
 * Select › Modify: binary morphology at the 128 threshold), feather (three
 * box passes ≈ a gaussian), the edge-aware feather (选择并遮住's smart
 * radius: the boundary softens except across strong image edges), and the
 * boundary snap (the magnetic rule: inside a radius the outline moves onto
 * the nearest image edge). Pure functions over a 0..255 mask; the input is
 * never modified. The box extremes are O(n) at any radius (a deque per
 * line), so the op and the dialog stay usable on large documents.
 */

/** Box erosion (grow = false) or dilation (grow = true) with a (2r+1)²
 *  window; a new array comes back. Separable: each line slides a deque
 *  whose front is the window's min or max. Step k emits index k−r, whose
 *  window is [k−2r, k]. */
export function boxMinMax(src: Uint8Array, W: number, H: number, r: number, grow: boolean): Uint8Array {
  if (r <= 0) return new Uint8Array(src);
  const along = (v: Uint8Array, stride: number, lines: number, lineLen: number, lead: number): Uint8Array => {
    const out = new Uint8Array(v.length);
    const deq: number[] = [];
    for (let line = 0; line < lines; line++) {
      deq.length = 0;
      const base = line * stride;
      for (let k = 0; k < lineLen + r; k++) {
        // only the window rule pops the front: emptying the deque past the
        // line's end before emitting (the editor's old copy did) zeroed the
        // last r columns and rows of every selection
        while (deq.length && k - deq[0] > 2 * r) deq.shift();
        if (k < lineLen) {
          while (deq.length && (grow ? v[base + deq[deq.length - 1] * lead] <= v[base + k * lead] : v[base + deq[deq.length - 1] * lead] >= v[base + k * lead])) deq.pop();
          deq.push(k);
        }
        if (k >= r) out[base + (k - r) * lead] = v[base + deq[0] * lead];
      }
    }
    return out;
  };
  return along(along(src, W, H, W, 1), 1, W, H, W);
}

/** PS Select › Modify: expand (delta > 0) or contract (delta < 0) by
 *  binary morphology on the >= 128 threshold, a (2|delta|+1)² window. Soft
 *  edges quantize — feather afterwards when a soft edge is wanted. */
export function expandContractMask(mask: Uint8Array, W: number, H: number, delta: number): Uint8Array {
  const r = Math.abs(Math.round(delta));
  if (r === 0) return new Uint8Array(mask);
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < bin.length; i++) bin[i] = mask[i] >= 128 ? 1 : 0;
  const out = boxMinMax(bin, W, H, r, delta > 0);
  for (let i = 0; i < out.length; i++) out[i] = out[i] ? 255 : 0;
  return out;
}

/** Three box-blur passes ≈ a gaussian feather of radius r (the editor's
 *  Select › 羽化). Values truncate to 8 bit after every pass, as always —
 *  the op and the editor share this exact rounding. */
export function featherMask(mask: Uint8Array, W: number, H: number, radius: number): Uint8Array {
  if (radius < 1) return new Uint8Array(mask);
  const r = Math.round(radius);
  let src = new Uint8Array(mask);
  let dst = new Uint8Array(W * H);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += src[row + Math.min(W - 1, Math.max(0, x))];
      for (let x = 0; x < W; x++) {
        dst[row + x] = sum / (2 * r + 1);
        sum += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += dst[Math.min(H - 1, Math.max(0, y)) * W + x];
      for (let y = 0; y < H; y++) {
        src[y * W + x] = sum / (2 * r + 1);
        sum += dst[Math.min(H - 1, y + r + 1) * W + x] - dst[Math.max(0, y - r) * W + x];
      }
    }
  }
  return src;
}

/** Sobel magnitude of the luma over `rgba` (alpha ignored) at or above
 *  `edgeThreshold`: 1 on an edge pixel, 0 elsewhere (the 1px border reads 0). */
function edgeMap(rgba: Uint8ClampedArray, W: number, H: number, edgeThreshold: number): Uint8Array {
  const lum = (p: number): number => {
    const j = p * 4;
    return 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2];
  };
  const edge = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx = lum(i - W + 1) + 2 * lum(i + 1) + lum(i + W + 1) - lum(i - W - 1) - 2 * lum(i - 1) - lum(i + W - 1);
      const gy = lum(i + W - 1) + 2 * lum(i + W) + lum(i + W + 1) - lum(i - W - 1) - 2 * lum(i - W) - lum(i - W + 1);
      edge[i] = Math.hypot(gx, gy) >= edgeThreshold ? 1 : 0;
    }
  }
  return edge;
}

/** Edge-aware feather (选择并遮住's smart radius): the boundary blurs like
 *  `featherMask`, but pixels on a strong image edge — and their 8
 *  neighbours, so anti-aliased edge pixels count too — keep their hard
 *  value. Hair, foliage and building silhouettes stay crisp while flat
 *  areas go soft. `rgba` is the image the edges are read from, in the
 *  mask's space. */
export function guidedFeatherMask(mask: Uint8Array, rgba: Uint8ClampedArray, W: number, H: number, radius: number, edgeThreshold = 120): Uint8Array {
  const hard = edgeMap(rgba, W, H, edgeThreshold);
  const wide = boxMinMax(hard, W, H, 1, true);
  const out = featherMask(mask, W, H, radius);
  for (let i = 0; i < out.length; i++) if (wide[i]) out[i] = mask[i];
  return out;
}

/** The magnetic rule: within `radius` px of the boundary, the outline moves
 *  onto the image edges it reaches. The eroded core floods outward through
 *  pixels that are not edges, an edge pixel being a wall, never further
 *  than `radius` px of the old outline; an edge pixel the flood comes up
 *  against is a contact. A pixel of the band changes only when a contact
 *  edge lies within `radius` of it — so an outline that overshoots an edge
 *  is pulled back onto it, one that stops short is grown out to it, an
 *  edge the band cannot reach moves nothing, and where no edge is in reach
 *  the outline stays put. The contact edge line itself joins the result.
 *  Inside the core and outside the band values are kept; where the outline
 *  moved it comes out hard — feather afterwards for a soft edge. */
export function snapMaskToEdges(mask: Uint8Array, rgba: Uint8ClampedArray, W: number, H: number, radius: number, edgeThreshold = 120): Uint8Array {
  const r = Math.max(1, Math.round(radius));
  const bin = new Uint8Array(W * H);
  let any = false;
  for (let i = 0; i < bin.length; i++) {
    bin[i] = mask[i] >= 128 ? 1 : 0;
    if (bin[i]) any = true;
  }
  if (!any) return new Uint8Array(mask);
  const core = boxMinMax(bin, W, H, r, false);
  const limit = boxMinMax(bin, W, H, r, true);
  const edge = edgeMap(rgba, W, H, edgeThreshold);
  const reach = new Uint8Array(W * H);
  const queue = new Int32Array(W * H);
  let head = 0, tail = 0;
  for (let i = 0; i < core.length; i++) if (core[i]) { reach[i] = 1; queue[tail++] = i; }
  while (head < tail) {
    const i = queue[head++];
    const x = i % W;
    // 4-neighbour flood through open pixels only — an edge pixel is a wall
    if (x > 0) enter(i - 1);
    if (x < W - 1) enter(i + 1);
    if (i >= W) enter(i - W);
    if (i < W * (H - 1)) enter(i + W);
  }
  const contact = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!edge[i]) continue;
      contact[i] = reach[i - 1] | reach[i + 1] | reach[i - W] | reach[i + W] | reach[i - W - 1] | reach[i - W + 1] | reach[i + W - 1] | reach[i + W + 1];
    }
  }
  // an edge the band cannot reach is no contact: moving toward it and
  // stopping short would leave the outline hanging between two places
  const nearContact = boxMinMax(contact, W, H, r, true);
  const out = new Uint8Array(mask);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (core[i] || !limit[i] || !nearContact[i]) continue; // inside the core, outside the band, or no contact edge in reach
      out[i] = reach[i] || contact[i] ? 255 : 0;
    }
  }
  return out;

  function enter(j: number): void {
    // the image's 1px border carries no edge reading (Sobel needs
    // neighbours) — left open it let the flood round every wall
    if (reach[j] || !limit[j] || edge[j] || j % W === 0 || j % W === W - 1 || j < W || j >= W * (H - 1)) return;
    reach[j] = 1;
    queue[tail++] = j;
  }
}
