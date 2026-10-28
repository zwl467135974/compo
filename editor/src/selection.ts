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
    const W = this.width;
    const H = this.height;
    const [sr, sg, sb] = sample;
    const band = Math.max(1, fuzziness * 2.55 * 1.5); // inner radius, RGB units
    const next = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      const dr = rgba[i] - sr;
      const dg = rgba[i + 1] - sg;
      const db = rgba[i + 2] - sb;
      const d = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
      if (d <= band) next[p] = 255;
      else if (d < band * 2) next[p] = Math.round(255 * (1 - (d - band) / band));
    }
    this.combine(next, mode);
  }

  /** Edge-aware feather (guided matte, Select-and-Mask style): blur the
   *  boundary like feather(), but pixels sitting ON a strong image edge keep
   * their hard value — hair/foliage/building silhouettes stay crisp while
   * flat areas go soft. `edgeThreshold` is a Sobel magnitude cutoff. */
  guidedFeather(rgba: Uint8ClampedArray, radius: number, edgeThreshold = 120): void {
    if (!this.mask || radius < 1) return;
    const W = this.width;
    const H = this.height;
    // Sobel magnitude over composite luma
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
    const hard = this.mask.slice();
    this.feather(radius);
    // dilate the edge map a touch so antialiased edge pixels also stay hard
    const hard2 = edge.slice();
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (edge[i]) continue;
        for (let dy = -1; dy <= 1 && !hard2[i]; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (edge[i + dy * W + dx]) {
              hard2[i] = 1;
              break;
            }
          }
        }
      }
    }
    for (let i = 0; i < this.mask.length; i++) {
      if (hard2[i]) this.mask[i] = hard[i];
    }
  }

  /** 3× box blur ≈ gaussian feather with radius r (PS-style soft edge). */
  feather(radius: number): void {
    if (!this.mask || radius < 1) return;
    const W = this.width;
    const H = this.height;
    let src = this.mask;
    let dst = new Uint8Array(W * H);
    const r = Math.round(radius);
    for (let pass = 0; pass < 3; pass++) {
      // horizontal
      for (let y = 0; y < H; y++) {
        let sum = 0;
        const row = y * W;
        for (let x = -r; x <= r; x++) sum += src[row + Math.min(W - 1, Math.max(0, x))];
        for (let x = 0; x < W; x++) {
          dst[row + x] = sum / (2 * r + 1);
          sum += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
        }
      }
      // vertical
      for (let x = 0; x < W; x++) {
        let sum = 0;
        for (let y = -r; y <= r; y++) sum += dst[Math.min(H - 1, Math.max(0, y)) * W + x];
        for (let y = 0; y < H; y++) {
          src[y * W + x] = sum / (2 * r + 1);
          sum += dst[Math.min(H - 1, y + r + 1) * W + x] - dst[Math.max(0, y - r) * W + x];
        }
      }
    }
    this.mask = src;
    void dst;
  }

  /** Expand (delta > 0) or contract (delta < 0) the selection by binary
   *  morphology on the >=128 threshold (separable running max/min, O(n)).
   *  Soft edges quantize — acceptable for T1; feather afterwards if needed. */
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

  modify(delta: number): void {
    if (!this.mask || delta === 0) return;
    const W = this.width;
    const H = this.height;
    const bin = new Uint8Array(W * H);
    for (let i = 0; i < bin.length; i++) bin[i] = this.mask[i] >= 128 ? 1 : 0;
    const r = Math.abs(Math.round(delta));
    const grow = delta > 0;
    const window = (src: Uint8Array, pick: (a: number, b: number) => number): Uint8Array => {
      const tmp = new Uint8Array(W * H);
      // horizontal
      for (let y = 0; y < H; y++) {
        const row = y * W;
        const deq: number[] = [];
        for (let x = 0; x < W + r; x++) {
          while (deq.length && (x - deq[0] > r || x >= W)) deq.shift();
          if (x < W) {
            while (deq.length && (grow ? src[row + deq[deq.length - 1]] <= src[row + x] : src[row + deq[deq.length - 1]] >= src[row + x])) deq.pop();
            deq.push(x);
          }
          if (x >= r) tmp[row + x - r] = src[row + deq[0]];
        }
      }
      // vertical
      const out = new Uint8Array(W * H);
      for (let x = 0; x < W; x++) {
        const deq: number[] = [];
        for (let y = 0; y < H + r; y++) {
          while (deq.length && (y - deq[0] > r || y >= H)) deq.shift();
          if (y < H) {
            while (deq.length && (grow ? tmp[deq[deq.length - 1] * W + x] <= tmp[y * W + x] : tmp[deq[deq.length - 1] * W + x] >= tmp[y * W + x])) deq.pop();
            deq.push(y);
          }
          if (y >= r) out[(y - r) * W + x] = tmp[deq[0] * W + x];
        }
      }
      return out;
    };
    const result = window(bin, grow ? Math.max : Math.min);
    for (let i = 0; i < this.mask.length; i++) this.mask[i] = result[i] ? 255 : 0;
    // fully contracted away → no selection
    let any = false;
    for (let i = 0; i < this.mask.length; i++) if (this.mask[i] > 0) { any = true; break; }
    if (!any) this.mask = null;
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
