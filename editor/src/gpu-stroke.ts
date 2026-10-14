/**
 * WebGPU brush acceleration — opt-in (设置 › 性能, default off). The CPU
 * stroke engine in src/paint/stroke.ts stays the baseline and the
 * authority; when this engages, one stroke runs stamps and tile rendering
 * as compute shaders over doc-wide GPU buffers (density f32, base and out
 * RGBA), reading the swept capsule back into the display tiles
 * asynchronously — typically within the same frame.
 *
 * Same algorithm, same stamp order; the arithmetic is f32 on GPU vs f64 on
 * CPU, so soft-edge alpha can differ by a level now and then (this is why
 * it is opt-in, like Photoshop's GPU mode). Selections stay on the CPU
 * engine. Any failure — no adapter, lost device, oversized document —
 * falls back silently; strokes never depend on the GPU existing.
 */
import { buildTipKernel, COVERAGE_LUT, COVERAGE_LUT_N, DENSITY_MAX, DENSITY_SAT, LUT_SCALE } from '../../src/paint/stroke.js';
import { RasterStore, TILE, tileKey } from '../../src/paint/tiles.js';

const STORAGE_KEY = 'compo-gpu-paint';

export function gpuPaintEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setGpuPaintEnabled(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch { /* settings just won't persist */ }
  if (on) void warmGpu();
}

/* ---- the device (warmed once, shared by every stroke) ---- */

interface Gpu {
  device: GPUDevice;
  stampPipe: GPUComputePipeline;
  renderPipe: GPUComputePipeline;
  lutBuffer: GPUBuffer;
}

let gpu: Gpu | null = null;
let warming: Promise<Gpu | null> | null = null;

const STAMP_WGSL = `
struct P { rect: vec4<i32>, misc: vec4<f32> }; // x0, y0, kSize, W | pressure, H, 0, 0
@group(0) @binding(0) var<storage, read_write> density: array<f32>;
@group(0) @binding(1) var<storage, read> kernel: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x = p.rect.x + i32(gid.x);
  let y = p.rect.y + i32(gid.y);
  if (x < 0 || y < 0 || x >= p.rect.w || y >= i32(p.misc.y)) { return; }
  let k = kernel[gid.y * u32(p.rect.z) + gid.x];
  let i = u32(y * p.rect.w + x);
  density[i] = density[i] + k * p.misc.x;
}`;

const RENDER_WGSL = `
struct P {
  rect: vec4<i32>,   // x0, y0, x1, y1 (exclusive)
  color: vec4<f32>,  // r, g, b, opacity
  misc: vec4<i32>,   // W, H, eraser, 0
};
@group(0) @binding(0) var<storage, read> density: array<f32>;
@group(0) @binding(1) var<storage, read> base: array<u32>;
@group(0) @binding(2) var<storage, read_write> out: array<u32>;
@group(0) @binding(3) var<storage, read> lut: array<f32>;
@group(0) @binding(4) var<uniform> p: P;

fn coverageOf(d: f32) -> f32 {
  if (d >= ${DENSITY_MAX.toFixed(1)}) { return 1.0; }
  let idx = i32(d * ${LUT_SCALE.toFixed(6)});
  return lut[idx];
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x = p.rect.x + i32(gid.x);
  let y = p.rect.y + i32(gid.y);
  if (x < p.rect.x || y < p.rect.y || x >= p.rect.z || y >= p.rect.w) { return; }
  let i = u32(y * p.misc.x + x);
  let d = density[i];
  let b = base[i];
  if (d <= 0.0) { out[i] = b; return; } // untouched pixels carry the base through
  var a = 0.0;
  if (d >= ${DENSITY_SAT.toFixed(6)}) { a = p.color.w; } else { a = coverageOf(d) * p.color.w; }
  if (a <= 0.0) { out[i] = b; return; }
  if (p.misc.z != 0) {
    // eraser: scale the base's premultiplied RGB down with its alpha
    let ba = f32((b >> 24u) & 255u) * (1.0 / 255.0);
    let na = ba * (1.0 - a);
    var rgb = 0u;
    if (ba > 0.0) {
      let k = na / ba;
      rgb = u32(clamp(f32((b >> 0u) & 255u) * k, 0.0, 255.0))
          | (u32(clamp(f32((b >> 8u) & 255u) * k, 0.0, 255.0)) << 8u)
          | (u32(clamp(f32((b >> 16u) & 255u) * k, 0.0, 255.0)) << 16u);
    }
    out[i] = rgb | (u32(na * 255.0 + 0.5) << 24u);
    return;
  }
  if (a >= 0.9995) {
    out[i] = u32(p.color.x) | (u32(p.color.y) << 8u) | (u32(p.color.z) << 16u) | 0xff000000u;
    return;
  }
  let ba = f32((b >> 24u) & 255u) * (1.0 / 255.0);
  let na = a + ba * (1.0 - a);
  var px = 0u;
  if (na > 0.0) {
    let inv = 1.0 / na;
    let w = ba * (1.0 - a);
    px = u32(clamp((p.color.x * a + f32((b >> 0u) & 255u) * w) * inv, 0.0, 255.0))
       | (u32(clamp((p.color.y * a + f32((b >> 8u) & 255u) * w) * inv, 0.0, 255.0)) << 8u)
       | (u32(clamp((p.color.z * a + f32((b >> 16u) & 255u) * w) * inv, 0.0, 255.0)) << 16u);
  }
  out[i] = px | (u32(na * 255.0 + 0.5) << 24u);
}`;

/** Warms the device and pipelines; safe to call repeatedly. */
export async function warmGpu(): Promise<Gpu | null> {
  if (gpu) return gpu;
  if (warming) return warming;
  warming = (async (): Promise<Gpu | null> => {
    try {
      // globalThis rather than navigator: the node-side project also
      // type-checks this file and has no DOM lib
      const nav = (globalThis as unknown as { navigator?: { gpu?: GPU } }).navigator;
      if (!nav?.gpu) return null;
      const adapter = await nav.gpu.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const stampModule = device.createShaderModule({ code: STAMP_WGSL });
      const renderModule = device.createShaderModule({ code: RENDER_WGSL });
      const lutBuffer = device.createBuffer({
        size: COVERAGE_LUT.length * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const lutBytes = new Uint8Array(COVERAGE_LUT.byteLength);
      new Float32Array(lutBytes.buffer).set(COVERAGE_LUT);
      writeBuf(device, lutBuffer, lutBytes);
      const stampPipe = device.createComputePipeline({
        layout: 'auto',
        compute: { module: stampModule, entryPoint: 'main' },
      });
      const renderPipe = device.createComputePipeline({
        layout: 'auto',
        compute: { module: renderModule, entryPoint: 'main' },
      });
      gpu = { device, stampPipe, renderPipe, lutBuffer };
      device.lost.then(() => { gpu = null; warming = null; });
      return gpu;
    } catch {
      return null;
    }
  })();
  return warming;
}

/* ---- the engine (one live stroke) ---- */

export interface StrokeParamsGpu {
  opacity: number;
  eraser: boolean;
  color: [number, number, number];
}

const MAX_PIXELS = 32 * 1024 * 1024; // keeps each doc-wide buffer under the 128 MB default cap

/** writeBuffer via the ArrayBuffer overload — the typed-array overloads in
 *  @webgpu/types predate TS's generic ArrayBuffer typing. */
function writeBuf(device: GPUDevice, target: GPUBuffer, view: Float32Array | Int32Array | Uint8Array, offset = 0): void {
  device.queue.writeBuffer(target, offset, view.buffer as ArrayBuffer, view.byteOffset, view.byteLength);
}

/** One GPU-driven stroke. tryCreate returns null whenever the fast path
 *  can't engage — the caller then runs the CPU engine as always. */
export class GpuStrokeEngine {
  private constructor(
    private readonly g: Gpu,
    private readonly store: RasterStore,
    private readonly params: StrokeParamsGpu,
    private readonly kernel: Float32Array,
    private readonly kernelSize: number,
    private readonly spacing: number,
    private readonly density: GPUBuffer,
    private readonly baseBuf: GPUBuffer,
    private readonly outBuf: GPUBuffer,
    private readonly kernelBuf: GPUBuffer,
    private readonly stampUniform: GPUBuffer,
    private readonly renderUniform: GPUBuffer,
  ) {}

  static tryCreate(store: RasterStore, params: StrokeParamsGpu, diameter: number, hardness: number): GpuStrokeEngine | null {
    if (!gpu) return null;
    if (store.width * store.height > MAX_PIXELS) return null;
    const { kernel, size, spacing } = buildTipKernel({ diameter, hardness });
    try {
      const g = gpu;
      const px = store.width * store.height;
      const mk = (sizeBytes: number, usage: GPUBufferUsageFlags): GPUBuffer =>
        g.device.createBuffer({ size: Math.ceil(sizeBytes / 4) * 4, usage });
      const density = mk(px * 4, GPUBufferUsage.STORAGE);
      const baseBuf = mk(px * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      const outBuf = mk(px * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
      const kernelBuf = mk(kernel.length * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      writeBuf(g.device, kernelBuf, kernel);
      return new GpuStrokeEngine(g, store, params, kernel, size, spacing,
        density, baseBuf, outBuf, kernelBuf,
        mk(32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
        mk(48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST));
    } catch {
      return null;
    }
  }

  /** tiles whose display content the last update changed */
  onTiles: ((tiles: Array<{ key: string; tile: Uint8ClampedArray }>) => void) | null = null;

  private lastX: number | null = null;
  private lastY: number | null = null;
  private stale = new Set<string>();
  private readonly display = new Map<string, Uint8ClampedArray>();
  private readonly baselines = new Map<string, Uint8ClampedArray>();
  private pending: Promise<void>[] = [];
  /** rows of the base buffer already uploaded (the capsule only grows along
   *  a stroke; re-uploading overlap would be pure waste) */
  private baseUploadedY0 = Infinity;
  private baseUploadedY1 = -Infinity;
  broken = false;

  /** The per-update pipeline: stamp the segment, render the capsule, read
   *  it back into display tiles. Mirrors Stroke.lineTo + applyStale. */
  lineTo(x: number, y: number, pressure = 1): string[] {
    if (this.broken) return [];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(this.kernelSize)) {
      this.broken = true;
      return [];
    }
    try {
      if (this.lastX === null || this.lastY === null) {
        this.stamp(x, y, pressure);
        this.lastX = x; this.lastY = y;
        this.renderCapsule(x, y, x, y);
        return this.markStale(x, y, x, y);
      }
      const lx = this.lastX, ly = this.lastY;
      const dist = Math.hypot(x - lx, y - ly);
      const steps = Math.max(1, Math.ceil(dist / this.spacing));
      for (let i = 1; i <= steps; i++) {
        this.stamp(lx + (x - lx) * (i / steps), ly + (y - ly) * (i / steps), pressure);
      }
      this.lastX = x; this.lastY = y;
      this.renderCapsule(Math.min(lx, x), Math.min(ly, y), Math.max(lx, x), Math.max(ly, y));
      return this.markStale(Math.min(lx, x), Math.min(ly, y), Math.max(lx, x), Math.max(ly, y));
    } catch {
      this.broken = true;
      return [];
    }
  }

  /** bbox of the most recent segment expanded by the kernel radius */
  lastSegmentBounds: { x0: number; y0: number; x1: number; y1: number } | null = null;

  private stamp(cx: number, cy: number, pressure: number): void {
    const k = this.kernelSize;
    const x0 = Math.floor(cx - k / 2);
    const y0 = Math.floor(cy - k / 2);
    const x1 = Math.min(this.store.width, x0 + k);
    const y1 = Math.min(this.store.height, y0 + k);
    if (x1 <= 0 || y1 <= 0) return;
    const rx0 = Math.max(0, x0), ry0 = Math.max(0, y0);
    const gx = Math.ceil((x1 - rx0) / 8), gy = Math.ceil((y1 - ry0) / 8);
    // fully outside the raster or degenerate (NaN guards the dispatch call)
    if (!(gx > 0) || !(gy > 0)) return;
    const u = new Int32Array([rx0, ry0, k, this.store.width, 0, 0, 0, 0]);
    const f = new Float32Array(u.buffer);
    f[4] = pressure; f[5] = this.store.height; // the misc vec4 starts at byte 16
    writeBuf(this.g.device, this.stampUniform, u);
    const bind = this.g.device.createBindGroup({
      layout: this.g.stampPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.density } },
        { binding: 1, resource: { buffer: this.kernelBuf } },
        { binding: 2, resource: { buffer: this.stampUniform } },
      ],
    });
    const encoder = this.g.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.g.stampPipe);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(gx, gy);
    pass.end();
    this.g.device.queue.submit([encoder.finish()]);
  }

  /** Uploads any newly swept base rows, renders the capsule, reads it back
   *  into display tiles. `sx0…sy1` is the segment bbox (no radius). */
  private renderCapsule(sx0: number, sy0: number, sx1: number, sy1: number): void {
    const r = this.kernelSize / 2;
    const cx0 = Math.max(0, Math.floor(Math.min(sx0, this.lastSegmentBounds?.x0 ?? sx0) - r));
    const cy0 = Math.max(0, Math.floor(Math.min(sy0, this.lastSegmentBounds?.y0 ?? sy0) - r));
    const cx1 = Math.min(this.store.width, Math.ceil(Math.max(sx1, this.lastSegmentBounds?.x1 ?? sx1) + r));
    const cy1 = Math.min(this.store.height, Math.ceil(Math.max(sy1, this.lastSegmentBounds?.y1 ?? sy1) + r));
    // the whole capsule sits outside the raster (clamped empty) — nothing to render
    if (cx1 <= cx0 || cy1 <= cy0) return;
    this.lastSegmentBounds = { x0: cx0, y0: cy0, x1: cx1, y1: cy1 };
    // newly swept base rows: previous capsule's columns can widen too, so
    // re-upload the widened bands — v1 keeps it simple and correct
    const W = this.store.width;
    if (cy0 < this.baseUploadedY0 || cy1 > this.baseUploadedY1) {
      const uy0 = Math.max(0, Math.min(cy0, this.baseUploadedY0 === Infinity ? cy0 : this.baseUploadedY0));
      const uy1 = Math.min(this.store.height, Math.max(cy1, this.baseUploadedY1 === -Infinity ? cy1 : this.baseUploadedY1));
      const rows = new Uint8Array((uy1 - uy0) * W * 4);
      this.readBaseRows(uy0, uy1, rows);
      writeBuf(this.g.device, this.baseBuf, rows, uy0 * W * 4);
      this.baseUploadedY0 = uy0;
      this.baseUploadedY1 = uy1;
    }

    const u = new Int32Array([
      cx0, cy0, cx1, cy1,
      0, 0, 0, 0,
      W, this.store.height, this.params.eraser ? 1 : 0, 0,
    ]);
    const f = new Float32Array(u.buffer);
    f[4] = this.params.color[0]; f[5] = this.params.color[1]; f[6] = this.params.color[2]; f[7] = this.params.opacity;
    writeBuf(this.g.device, this.renderUniform, u);
    const bind = this.g.device.createBindGroup({
      layout: this.g.renderPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.density } },
        { binding: 1, resource: { buffer: this.baseBuf } },
        { binding: 2, resource: { buffer: this.outBuf } },
        { binding: 3, resource: { buffer: this.g.lutBuffer } },
        { binding: 4, resource: { buffer: this.renderUniform } },
      ],
    });
    const capsuleW = cx1 - cx0, capsuleH = cy1 - cy0;
    const staging = this.g.device.createBuffer({
      size: capsuleW * capsuleH * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = this.g.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.g.renderPipe);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(capsuleW / 8), Math.ceil(capsuleH / 8));
    pass.end();
    for (let y = 0; y < capsuleH; y++) {
      encoder.copyBufferToBuffer(this.outBuf, ((cy0 + y) * W + cx0) * 4, staging, y * capsuleW * 4, capsuleW * 4);
    }
    this.g.device.queue.submit([encoder.finish()]);

    const promise = (async (): Promise<void> => {
      try {
        await staging.mapAsync(GPUMapMode.READ);
        const rows = new Uint32Array(staging.getMappedRange());
        const tiles = this.writeDisplay(cx0, cy0, cx1, cy1, capsuleW, rows);
        staging.unmap();
        staging.destroy();
        this.onTiles?.(tiles);
      } catch {
        this.broken = true;
      }
    })();
    this.pending.push(promise);
  }

  /** Copies rows from the store's tiles into one packed strip. */
  private readBaseRows(y0: number, y1: number, out: Uint8Array): void {
    const W = this.store.width;
    for (let y = y0; y < y1; y++) {
      const ty = Math.floor(y / TILE);
      const row = y - ty * TILE;
      let off = (y - y0) * W * 4;
      for (let tx = 0; tx * TILE < W; tx++) {
        const t = this.store.peek(tx, ty);
        const span = Math.min(TILE, W - tx * TILE) * 4;
        if (t) {
          out.set(t.subarray(row * TILE * 4, row * TILE * 4 + span), off);
        } else {
          out.fill(0, off, off + span);
        }
        off += span;
      }
    }
  }

  /** Slices the readback capsule into (or as fresh) display tiles. */
  private writeDisplay(cx0: number, cy0: number, cx1: number, cy1: number, capsuleW: number, rows: Uint32Array): Array<{ key: string; tile: Uint8ClampedArray }> {
    const W = this.store.width;
    const out: Array<{ key: string; tile: Uint8ClampedArray }> = [];
    const tx0 = Math.floor(cx0 / TILE), ty0 = Math.floor(cy0 / TILE);
    const tx1 = Math.floor((cx1 - 1) / TILE), ty1 = Math.floor((cy1 - 1) / TILE);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = tileKey(tx, ty);
        if (!this.baselines.has(key)) {
          const base = this.store.peek(tx, ty);
          this.baselines.set(key, base ? base.slice() : new Uint8ClampedArray(TILE * TILE * 4));
        }
        let tile = this.display.get(key);
        if (!tile) {
          const base = this.store.peek(tx, ty);
          tile = new Uint8ClampedArray(TILE * TILE * 4);
          if (base) tile.set(base);
          this.display.set(key, tile);
        }
        const tile32 = new Uint32Array(tile.buffer, tile.byteOffset, tile.length >> 2);
        const localX0 = Math.max(0, cx0 - tx * TILE);
        const localY0 = Math.max(0, cy0 - ty * TILE);
        const localX1 = Math.min(TILE, cx1 - tx * TILE);
        const localY1 = Math.min(TILE, cy1 - ty * TILE);
        for (let y = localY0; y < localY1; y++) {
          const srcBase = (ty * TILE + y - cy0) * capsuleW + (tx * TILE + localX0 - cx0);
          const dst = y * TILE + localX0;
          const count = localX1 - localX0;
          for (let i = 0; i < count; i++) tile32[dst + i] = rows[srcBase + i];
        }
        out.push({ key, tile });
      }
    }
    return out;
  }

  private markStale(sx0: number, sy0: number, sx1: number, sy1: number): string[] {
    const r = this.kernelSize / 2;
    const b = this.lastSegmentBounds ?? { x0: sx0, y0: sy0, x1: sx1, y1: sy1 };
    const keys: string[] = [];
    for (let ty = Math.floor(Math.max(0, b.y0 - r) / TILE); ty * TILE < Math.min(this.store.height, b.y1 + r); ty++) {
      for (let tx = Math.floor(Math.max(0, b.x0 - r) / TILE); tx * TILE < Math.min(this.store.width, b.x1 + r); tx++) {
        if (tx < 0 || ty < 0) continue;
        const key = tileKey(tx, ty);
        if (!this.stale.has(key)) { this.stale.add(key); keys.push(key); }
        else keys.push(key);
      }
    }
    return keys;
  }

  /** Drains pending readbacks (call before commit). */
  async settle(): Promise<void> {
    while (this.pending.length) {
      const p = this.pending;
      this.pending = [];
      await Promise.all(p);
    }
    await this.g.device.queue.onSubmittedWorkDone();
  }

  /** Like Stroke.commit: bakes display tiles into the store with undo data.
   *  Call settle() first so every capsule has landed. */
  commit(): { before: Map<string, Uint8ClampedArray>; after: Map<string, Uint8ClampedArray>; keys: string[] } {
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const keys: string[] = [];
    for (const key of this.stale) {
      let tile = this.display.get(key);
      if (!tile) {
        const [tx, ty] = key.split(',').map(Number);
        const base = this.store.peek(tx, ty);
        tile = base ? base.slice() : new Uint8ClampedArray(TILE * TILE * 4);
        this.display.set(key, tile);
      }
      if (!this.baselines.has(key)) {
        const [tx, ty] = key.split(',').map(Number);
        const base = this.store.peek(tx, ty);
        this.baselines.set(key, base ? base.slice() : new Uint8ClampedArray(TILE * TILE * 4));
      }
      this.store.tiles.set(key, tile);
      before.set(key, this.baselines.get(key)!);
      after.set(key, tile);
      keys.push(key);
    }
    this.destroy();
    return { before, after, keys };
  }

  destroy(): void {
    for (const b of [this.density, this.baseBuf, this.outBuf, this.kernelBuf, this.stampUniform, this.renderUniform]) {
      try { b.destroy(); } catch { /* already gone */ }
    }
  }
}
