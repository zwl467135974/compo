/**
 * The Puppet Warp session — the 操控变形 dialog's engine side. The mesh is
 * built once from the layer's opaque silhouette; pins are added, dragged
 * and removed in doc-space; every change re-solves the ARAP and
 * re-rasterizes (src/paint + ops.ts puppetWarp's render, verbatim). The
 * dialog is display + gestures around this; OK bakes the final render into
 * the layer raster the same way 液化 commits.
 */
import { buildPuppetMesh } from '../../src/paint/puppet-mesh.js';
import { PuppetSolver } from '../../src/paint/puppet-solve.js';

export type PuppetMode = 'rigid' | 'normal' | 'distort';
export type PuppetDensity = 'fewer' | 'normal' | 'more';

export interface PuppetPin {
  src: [number, number];
  dst: [number, number];
}

export interface PuppetSessionOpts {
  mode: PuppetMode;
  density: PuppetDensity;
  expansion: number;
}

export const PUPPET_MAX_PINS = 64;

export class PuppetSession {
  readonly w: number;
  readonly h: number;
  mesh: ReturnType<typeof buildPuppetMesh>;
  readonly pins: PuppetPin[] = [];
  opts: PuppetSessionOpts;
  private solver: PuppetSolver | null = null;

  constructor(coverage: Uint8Array, w: number, h: number, opts: PuppetSessionOpts) {
    this.w = w;
    this.h = h;
    this.opts = opts;
    this.mesh = buildPuppetMesh(coverage, w, h, { density: opts.density, expansion: opts.expansion });
    if (this.mesh.verts.length > 0) this.rebuildSolver();
  }

  get isEmpty(): boolean {
    return this.mesh.verts.length === 0;
  }

  private rebuildSolver(): void {
    this.solver = new PuppetSolver(
      { verts: this.mesh.verts, tris: this.mesh.tris, spacing: this.mesh.spacing },
      this.pins.map((p) => p.src),
    );
  }

  /** Adds a pin (src = dst = p); returns the pin index, or -1 at the cap or
   *  with no mesh. */
  addPin(p: [number, number]): number {
    if (this.isEmpty || this.pins.length >= PUPPET_MAX_PINS) return -1;
    this.pins.push({ src: [p[0], p[1]], dst: [p[0], p[1]] });
    this.rebuildSolver();
    return this.pins.length - 1;
  }

  removePin(i: number): void {
    if (i < 0 || i >= this.pins.length) return;
    this.pins.splice(i, 1);
    this.rebuildSolver();
  }

  movePin(i: number, to: [number, number]): void {
    const p = this.pins[i];
    if (!p) return;
    p.dst = [to[0], to[1]];
  }

  /** Nearest pin within `radius` doc px of p (squared search), else -1. */
  hitPin(p: [number, number], radius: number): number {
    let best = -1;
    let bestD = radius * radius;
    for (let i = 0; i < this.pins.length; i++) {
      const d = this.pins[i].dst;
      const dd = (d[0] - p[0]) ** 2 + (d[1] - p[1]) ** 2;
      if (dd <= bestD) { bestD = dd; best = i; }
    }
    return best;
  }

  /** Re-densifies the mesh (mode/density/expansion changed); pins survive. */
  rebuild(coverage: Uint8Array, opts: PuppetSessionOpts): void {
    this.opts = opts;
    this.mesh = buildPuppetMesh(coverage, this.w, this.h, { density: opts.density, expansion: opts.expansion });
    if (this.mesh.verts.length > 0) this.rebuildSolver();
  }

  /** Deforms the source raster through the current pins (ops.ts puppetWarp's
   *  rasterization verbatim; old pixels outside the deformed mesh vacate). */
  render(src: Uint8ClampedArray): Uint8ClampedArray {
    const { w, h } = this;
    if (!this.solver || this.pins.length === 0) return src.slice();
    const out = new Uint8ClampedArray(src.length); // start transparent
    const deformed = this.solver.solve(this.pins.map((p) => p.dst), this.opts.mode, 40);
    for (let t = 0; t < this.mesh.tris.length; t++) {
      const [i0, i1, i2] = this.mesh.tris[t];
      const src3 = [this.mesh.verts[i0], this.mesh.verts[i1], this.mesh.verts[i2]];
      const dst3 = [deformed[i0], deformed[i1], deformed[i2]];
      const minX = Math.max(0, Math.floor(Math.min(dst3[0][0], dst3[1][0], dst3[2][0])));
      const maxX = Math.min(w - 1, Math.ceil(Math.max(dst3[0][0], dst3[1][0], dst3[2][0])));
      const minY = Math.max(0, Math.floor(Math.min(dst3[0][1], dst3[1][1], dst3[2][1])));
      const maxY = Math.min(h - 1, Math.ceil(Math.max(dst3[0][1], dst3[1][1], dst3[2][1])));
      const det = (dst3[1][0] - dst3[0][0]) * (dst3[2][1] - dst3[0][1]) - (dst3[2][0] - dst3[0][0]) * (dst3[1][1] - dst3[0][1]);
      if (Math.abs(det) < 1e-12) continue;
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5, py = y + 0.5;
          const l1 = ((px - dst3[0][0]) * (dst3[2][1] - dst3[0][1]) - (dst3[2][0] - dst3[0][0]) * (py - dst3[0][1])) / det;
          const l2 = ((dst3[1][0] - dst3[0][0]) * (py - dst3[0][1]) - (px - dst3[0][0]) * (dst3[1][1] - dst3[0][1])) / det;
          const l0 = 1 - l1 - l2;
          if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
          const sx = l0 * src3[0][0] + l1 * src3[1][0] + l2 * src3[2][0];
          const sy = l0 * src3[0][1] + l1 * src3[1][1] + l2 * src3[2][1];
          if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
          const si = (Math.floor(sy) * w + Math.floor(sx)) * 4;
          const di = (y * w + x) * 4;
          out[di] = src[si];
          out[di + 1] = src[si + 1];
          out[di + 2] = src[si + 2];
          out[di + 3] = src[si + 3];
        }
      }
    }
    return out;
  }

  /** The identity render (no pins yet — the dialog shows the source). */
  identity(src: Uint8ClampedArray): Uint8ClampedArray {
    return src.slice();
  }
}
