import { colorRangeMask } from '../../src/paint/color-range.js';
import { expandContractMask, featherMask, guidedFeatherMask } from '../../src/paint/selection-mods.js';

/**
 * Selections — a document-size 0..255 coverage mask with PS-style boolean
 * ops (Shift add / Alt subtract), rect & ellipse marquees, freehand lasso,
 * magic-wand flood fill over the composite, feather (3× box blur ≈ gaussian)
 * and invert. All/None/Ctrl+D included.
 */
export class Selection {
  mask: Uint8Array | null = null; // null = no selection (everything selected)

  constructor(
    public width: number,
    public height: number,
  ) {}

  /** Re-target to a new document size (drops the mask — session state). */
  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.mask = null;
  }

  get active(): boolean {
    return this.mask !== null;
  }

  valueAt(x: number, y: number): number {
    if (!this.mask) return 255;
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.mask[y * this.width + x];
  }

  private ensure(): Uint8Array {
    if (!this.mask) this.mask = new Uint8Array(this.width * this.height); // empty = nothing selected
    return this.mask;
  }

  setAll(v: number): void {
    this.mask = v === 255 ? new Uint8Array(this.width * this.height).fill(255) : v === 0 ? null : this.ensure().fill(v);
  }

  all(): void {
    this.setAll(255);
  }

  none(): void {
    this.mask = null;
  }

  invert(): void {
    if (!this.mask) {
      this.setAll(0);
      return;
    }
    for (let i = 0; i < this.mask.length; i++) this.mask[i] = 255 - this.mask[i];
  }

  /** public alias for smart-selection modules */
  combinePublic(next: Uint8Array, mode: number): void {
    this.combine(next, mode);
  }

  /** public mask readout (定义图案's bbox scan; smart modules combine via
   *  combinePublic) */
  getMask(): Uint8Array | null {
    return this.mask;
  }

  /** mode: 0 replace, 1 add (shift), 2 subtract (alt), 3 intersect (alt+shift) */
  private combine(next: Uint8Array, mode: number): void {
    if ((mode === 2 || mode === 3) && !this.mask) return; // subtract/intersect nothing: no-op
    if (mode === 0 || !this.mask) {
      this.mask = next;
      return;
    }
    const cur = this.mask;
    if (mode === 1) {
      for (let i = 0; i < cur.length; i++) cur[i] = Math.max(cur[i], next[i]); // add
    } else if (mode === 3) {
      for (let i = 0; i < cur.length; i++) cur[i] = Math.min(cur[i], next[i]); // intersect
    } else {
      for (let i = 0; i < cur.length; i++) cur[i] = Math.min(cur[i], 255 - next[i]); // subtract
    }
  }

  selectRect(x0: number, y0: number, x1: number, y1: number, mode: number): void {
    const next = new Uint8Array(this.width * this.height);
    const lx = Math.max(0, Math.floor(Math.min(x0, x1)));
    const ly = Math.max(0, Math.floor(Math.min(y0, y1)));
    const hx = Math.min(this.width, Math.ceil(Math.max(x0, x1)));
    const hy = Math.min(this.height, Math.ceil(Math.max(y0, y1)));
    for (let y = ly; y < hy; y++) next.fill(255, y * this.width + lx, y * this.width + hx);
    this.combine(next, mode);
  }

  selectEllipse(x0: number, y0: number, x1: number, y1: number, mode: number): void {
    const next = new Uint8Array(this.width * this.height);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = Math.abs(x1 - x0) / 2;
    const ry = Math.abs(y1 - y0) / 2;
    if (rx < 0.5 || ry < 0.5) return this.selectRect(x0, y0, x1, y1, mode);
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.height, Math.ceil(y1)); y++) {
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.width, Math.ceil(x1)); x++) {
        const nx = (x + 0.5 - cx) / rx;
        const ny = (y + 0.5 - cy) / ry;
        if (nx * nx + ny * ny <= 1) next[y * this.width + x] = 255;
      }
    }
    this.combine(next, mode);
  }

  selectPolygon(points: Array<{ x: number; y: number }>, mode: number): void {
    if (points.length < 3) return;
    const next = new Uint8Array(this.width * this.height);
    // even-odd scanline fill
    const ys = points.map((p) => p.y);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const y1 = Math.min(this.height, Math.ceil(Math.max(...ys)));
    for (let y = y0; y < y1; y++) {
      const yc = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        if ((a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc)) {
          xs.push(a.x + ((yc - a.y) / (b.y - a.y)) * (b.x - a.x));
        }
      }
      xs.sort((m, n) => m - n);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const sx = Math.max(0, Math.ceil(xs[i] - 0.5));
        const ex = Math.min(this.width, Math.ceil(xs[i + 1] - 0.5));
        next.fill(255, y * this.width + sx, y * this.width + ex);
      }
    }
    this.combine(next, mode);
  }

  /** Magic wand: contiguous flood fill over composited RGBA with tolerance. */
  wandFrom(seedX: number, seedY: number, rgba: Uint8ClampedArray, tolerance: number, mode: number): void {
    const W = this.width;
    const H = this.height;
    if (seedX < 0 || seedY < 0 || seedX >= W || seedY >= H) return;
    const si = (seedY * W + seedX) * 4;
    const sr = rgba[si], sg = rgba[si + 1], sb = rgba[si + 2], sa = rgba[si + 3];
    const tol2 = tolerance * tolerance * 4;
    const next = new Uint8Array(W * H);
    const stack: number[] = [seedY * W + seedX];
    const seen = new Uint8Array(W * H);
    seen[seedY * W + seedX] = 1;
    const near = (i: number): boolean => {
      const j = i * 4;
      const dr = rgba[j] - sr, dg = rgba[j + 1] - sg, db = rgba[j + 2] - sb, da = rgba[j + 3] - sa;
      return dr * dr + dg * dg + db * db + da * da <= tol2;
    };
    while (stack.length) {
      const i = stack.pop()!;
      if (!near(i)) continue;
      next[i] = 255;
      const x = i % W;
      const y = (i / W) | 0;
      if (x > 0 && !seen[i - 1]) { seen[i - 1] = 1; stack.push(i - 1); }
      if (x < W - 1 && !seen[i + 1]) { seen[i + 1] = 1; stack.push(i + 1); }
      if (y > 0 && !seen[i - W]) { seen[i - W] = 1; stack.push(i - W); }
      if (y < H - 1 && !seen[i + W]) { seen[i + W] = 1; stack.push(i + W); }
    }
    this.combine(next, mode);
  }

  /** Color Range (PS Select ▸ Color Range): coverage from RGB distance to a
   *  sampled composite color. Fuzziness 0..100 maps to a soft distance band. */
  colorRange(rgba: Uint8ClampedArray, sample: [number, number, number], fuzziness: number, mode: number): void {
    this.combine(colorRangeMask(rgba, this.width, this.height, sample, fuzziness), mode);
  }

  /** install a mask outright (the op-side kernels' entry in tests and tools) */
  setMask(mask: Uint8Array): void {
    this.mask = mask;
  }

  /** Edge-aware feather (guided matte, Select-and-Mask style): blur the
   *  boundary like feather(), but pixels sitting ON a strong image edge keep
   *  their hard value — hair/foliage/building silhouettes stay crisp while
   *  flat areas go soft. `edgeThreshold` is a Sobel magnitude cutoff. The
   *  kernel is the `refineMask` op's (src/paint/selection-mods.ts). */
  guidedFeather(rgba: Uint8ClampedArray, radius: number, edgeThreshold = 120): void {
    if (!this.mask || radius < 1) return;
    this.mask = guidedFeatherMask(this.mask, rgba, this.width, this.height, radius, edgeThreshold);
  }

  /** 3× box blur ≈ gaussian feather with radius r (PS-style soft edge). The
   *  kernel is the `refineMask` op's (src/paint/selection-mods.ts). */
  feather(radius: number): void {
    if (!this.mask || radius < 1) return;
    this.mask = featherMask(this.mask, this.width, this.height, radius);
  }

  /** Nudges the selection outline (arrow keys, audit ✗48). */
  translate(dx: number, dy: number): void {
    if (!this.mask || (dx === 0 && dy === 0)) return;
    const W = this.width;
    const H = this.height;
    const next = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const sy = y - dy;
      if (sy < 0 || sy >= H) continue;
      for (let x = 0; x < W; x++) {
        const sx = x - dx;
        if (sx < 0 || sx >= W) continue;
        next[y * W + x] = this.mask[sy * W + sx];
      }
    }
    this.mask = next;
  }

  /** Expand (delta > 0) or contract (delta < 0) the selection by binary
   *  morphology on the >=128 threshold (separable running max/min, O(n)).
   *  Soft edges quantize — feather afterwards if needed. The kernel is the
   *  `refineMask` op's (src/paint/selection-mods.ts). */
  modify(delta: number): void {
    if (!this.mask || delta === 0) return;
    this.mask = expandContractMask(this.mask, this.width, this.height, delta);
    // fully contracted away → no selection
    for (let i = 0; i < this.mask.length; i++) {
      if (this.mask[i] > 0) return;
    }
    this.mask = null;
  }

  /** Boundary path pixels for the ants overlay: mask segments where the
   *  selection crosses 0.5. Returns [x0,y0,x1,y1] segments in doc coords. */
  boundarySegments(): number[] {
    if (!this.mask) return [];
    const W = this.width;
    const H = this.height;
    const m = this.mask;
    const out: number[] = [];
    const on = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < H && m[y * W + x] >= 128;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const c = on(x, y);
        if (c !== on(x - 1, y)) out.push(x, y, x, y + 1);
        if (c !== on(x, y - 1)) out.push(x, y, x + 1, y);
      }
    }
    return out;
  }
}
