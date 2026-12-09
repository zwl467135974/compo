/**
 * The paint engine's wasm shell loader (T11 slice 2): instantiates
 * `compo_paint_wasm.wasm` and exposes the strokePath v2 core to the editor —
 * the same deterministic engine the native CLI runs, so editor strokes and
 * agent replays agree bit-for-bit (paint-direction items 36–38).
 *
 * The ABI is the no-bindgen surface wasm_lib.rs exports: wasm_alloc /
 * wasm_free / wasm_stroke_safe (panic → -1; damage packed into an i64) /
 * wasm_abi_version. Memory views MUST be re-created after every call — the
 * Rust allocator may grow the wasm memory mid-stroke (detach invalidates old
 * TypedArrays).
 *
 * The engine runs on the main thread for now (the composite is tile-local,
 * the same way the legacy TS brush paints); worker offload lands with the
 * perf ticket (T19) if the latency budget demands it.
 */

export interface PaintDamage {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** One paint session over a fixed RGBA8 buffer (the layer's raster). */
export interface PaintSession {
  /** The buffer's document-pixel size. */
  readonly width: number;
  readonly height: number;
  /** The RGBA8 bytes (straight, not premultiplied) — a FRESH view over the
   *  wasm memory on every access (the Rust allocator may grow the memory
   *  mid-stroke, detaching older views). Read after painting; commit back to
   *  the layer on stroke end. */
  readonly bytes: Uint8Array;
  /** Paint one stroke (the strokePath v2 op shape: { brush, points, seed? },
   *  with what the stroke is painted under beside the brush — `symmetry`,
   *  `lockAlpha`, `selection`, `grain`). Returns the damaged rect. Re-creates
   *  the memory view internally, so the `bytes` reference stays valid.
   *  `context` is what the stroke is painted under — the layer-local
   *  selection plane (`width × height` bytes, 0..255) and the transparency
   *  lock; without it the op's own `lockAlpha` and `selection` fields are
   *  read, as before. */
  stroke(op: { brush: unknown; points: unknown[]; seed?: number; symmetry?: unknown; lockAlpha?: unknown; selection?: unknown; grain?: unknown }, context?: { selection?: Uint8Array | null; lockAlpha?: boolean }): PaintDamage;
  /** Release the engine-side buffer. The session is dead after this. */
  free(): void;
}

export interface PaintEngine {
  readonly abiVersion: number;
  /** Begin a session over a fresh buffer initialized from `pixels`. */
  session(pixels: Uint8Array, width: number, height: number): PaintSession;
  /** Begin an incremental live stroke: create the persistent renderer, adopt
   *  the buffer (seeded by the caller with the layer's raster), push points
   *  as they come, composite the changed tiles into the buffer. Synchronous —
   *  the instance is already loaded. */
  liveStroke(pixels: Uint8Array, width: number, height: number, brush: unknown, colorChannels?: number): LiveStroke;
  /** The built-in preset list (names + groups). */
  presets(): Array<{ name: string; group: string }>;
  /** One preset's full brush JSON by name (case-insensitive); null when not found. */
  presetBrush(name: string): Record<string, unknown> | null;
}

export interface LiveStroke {
  /** Push new points (any chunking gives the same dabs). */
  push(points: unknown[]): void;
  /** Composite the changed tiles into the buffer; returns the damage rect. */
  composite(): PaintDamage;
  /** End the stroke (smoothing tail) and composite the tail. */
  finish(): PaintDamage;
  /** What every composite after this is gated by: the layer-local selection
   *  plane (`width × height` bytes, 0..255; null: not clipped) and the lock. */
  context(selection: Uint8Array | null, lockAlpha: boolean): void;
  /** Drop the engine-side renderer. */
  free(): void;
  readonly bytes: Uint8Array;
}

interface WasmExports {
  memory: { buffer: ArrayBuffer | SharedArrayBuffer };
  wasm_abi_version(): number;
  wasm_alloc(len: number): number;
  wasm_free(ptr: number, len: number): void;
  wasm_stroke_safe(buf: number, w: number, h: number, op: number, opLen: number): bigint;
  wasm_stroke_safe_ctx?(buf: number, w: number, h: number, op: number, opLen: number, sel: number, lockAlpha: number): bigint;
  wasm_renderer_new(brush: number, brushLen: number, w: number, h: number, colorChannels: number): bigint;
  wasm_renderer_push(handle: bigint, points: number, pointsLen: number): number;
  wasm_renderer_finish(handle: bigint): number;
  wasm_renderer_adopt(handle: bigint, buf: number): number;
  wasm_renderer_context?(handle: bigint, sel: number, lockAlpha: number): number;
  wasm_renderer_composite(handle: bigint, buf: number): bigint;
  wasm_renderer_free(handle: bigint): void;
  wasm_debug_parse(op: number, opLen: number): bigint;
  wasm_debug_echo(op: number, opLen: number): number;
  wasm_presets(): bigint;
  wasm_preset_brush(name: number, nameLen: number): bigint;
}

export const PAINT_WASM_DEV_URL = '/assets/compo-paint.wasm';

/** Instantiate from wasm bytes. */
export async function loadPaintEngineFromBytes(bytes: ArrayBuffer | Uint8Array): Promise<PaintEngine> {
  // Node Buffers are pooled views over a larger ArrayBuffer — slice to the
  // exact wasm bytes before instantiation.
  const exact = bytes instanceof Uint8Array
    ? (bytes.buffer as ArrayBuffer).slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    : bytes;
  return wrap(await modInstantiate(exact));
}

/** Instantiate from a URL (the dev server route or the Tauri asset). */
export async function loadPaintEngine(url = PAINT_WASM_DEV_URL): Promise<PaintEngine> {
  const bytes = await fetch(url).then((r) => {
    if (!r.ok) throw new Error(`paint wasm: ${url} → ${r.status}`);
    return r.arrayBuffer();
  });
  return loadPaintEngineFromBytes(bytes);
}

async function modInstantiate(bytes: ArrayBuffer): Promise<WasmExports> {
  const mod = await WebAssembly.instantiate(bytes, {});
  const e = mod.instance.exports as unknown as WasmExports;
  if (typeof e.wasm_abi_version !== 'function' || typeof e.wasm_stroke_safe !== 'function') {
    throw new Error('paint wasm: missing ABI exports');
  }
  return e;
}

function unpackDamage(packed: number): PaintDamage {
  const big = BigInt(packed);
  return {
    x0: Number((big >> 48n) & 0xffffn),
    y0: Number((big >> 32n) & 0xffffn),
    x1: Number((big >> 16n) & 0xffffn),
    y1: Number(big & 0xffffn),
  };
}

function wrap(e: WasmExports): PaintEngine {

  const alloc = (len: number): { ptr: number; view: Uint8Array } => {
    const ptr = e.wasm_alloc(len);
    if (!ptr) throw new Error('paint wasm: alloc failed');
    return { ptr, view: new Uint8Array(e.memory.buffer, ptr, len) };
  };
  return {
    abiVersion: e.wasm_abi_version(),
    liveStroke(pixels, width, height, brush, colorChannels = 3) {
      const brushBytes = new TextEncoder().encode(JSON.stringify(brush));
      const { ptr: brushPtr, view: brushView } = alloc(brushBytes.length);
      brushView.set(brushBytes);
      const handle = e.wasm_renderer_new(brushPtr, brushBytes.length, width, height, colorChannels);
      e.wasm_free(brushPtr, brushBytes.length);
      if (handle === 0n) throw new Error('paint wasm: renderer creation failed');
      const len = width * height * 4;
      const { ptr } = alloc(len);
      new Uint8Array(e.memory.buffer, ptr, len).set(pixels.subarray(0, Math.min(pixels.length, len)));
      e.wasm_renderer_adopt(handle, ptr);
      let dead = false;
      const writeJson = (value: unknown): { ptr: number; len: number } => {
        const b = new TextEncoder().encode(JSON.stringify(value));
        const { ptr: p2, view: v2 } = alloc(b.length);
        v2.set(b);
        return { ptr: p2, len: b.length };
      };
      // the selection plane into the engine's memory: w·h bytes, freed by the caller
      const contextBytes = (selection: Uint8Array): { ptr: number; len: number } => {
        if (selection.length !== width * height) throw new Error(`paint wasm: the selection is ${selection.length} bytes; the layer is ${width}×${height}`);
        const { ptr } = alloc(selection.length);
        new Uint8Array(e.memory.buffer, ptr, selection.length).set(selection);
        return { ptr, len: selection.length };
      };
      const stroke: LiveStroke = {
        push(points: unknown[]) {
          if (dead) throw new Error('live stroke: freed');
          const { ptr: pp, len: pl } = writeJson(points);
          e.wasm_renderer_push(handle, pp, pl);
          e.wasm_free(pp, pl);
        },
        composite() {
          if (dead) throw new Error('live stroke: freed');
          const packed = Number(e.wasm_renderer_composite(handle, ptr));
          if (packed < 0) throw new Error('paint wasm: composite failed');
          return unpackDamage(packed);
        },
        finish() {
          if (dead) throw new Error('live stroke: freed');
          e.wasm_renderer_finish(handle);
          return stroke.composite();
        },
        context(selection, lockAlpha) {
          if (dead) throw new Error('live stroke: freed');
          if (!e.wasm_renderer_context) throw new Error('paint wasm: this shell predates stroke context (ABI 1) — rebuild it with npm run engine:wasm');
          const sel = selection ? contextBytes(selection) : { ptr: 0, len: 0 };
          try {
            if (e.wasm_renderer_context(handle, sel.ptr, lockAlpha ? 1 : 0) !== 1) throw new Error('paint wasm: the renderer took no context');
          } finally {
            if (sel.len) e.wasm_free(sel.ptr, sel.len);
          }
        },
        free() {
          if (dead) return;
          dead = true;
          e.wasm_renderer_free(handle);
          e.wasm_free(ptr, len);
        },
        get bytes(): Uint8Array {
          if (dead) throw new Error('live stroke: freed');
          return new Uint8Array(e.memory.buffer, ptr, len);
        },
      };
      return stroke;
    },
    presets(): Array<{ name: string; group: string }> {
      const packed = e.wasm_presets();
      const ptr = Number(packed >> 32n);
      const len = Number(packed & 0xffffffffn);
      return JSON.parse(new TextDecoder().decode(new Uint8Array(e.memory.buffer, ptr, len)));
    },
    presetBrush(name: string): Record<string, unknown> | null {
      const nb = new TextEncoder().encode(name);
      const np = e.wasm_alloc(nb.length);
      new Uint8Array(e.memory.buffer, np, nb.length).set(nb);
      const packed = e.wasm_preset_brush(np, nb.length);
      e.wasm_free(np, nb.length);
      if (packed === 0n) return null;
      const p2 = Number(packed >> 32n);
      const l2 = Number(packed & 0xffffffffn);
      const value = JSON.parse(new TextDecoder().decode(new Uint8Array(e.memory.buffer, p2, l2))) as Record<string, unknown>;
      // wasm_preset_brush hands back the whole preset — { name, group, builtin,
      // brush } — read here as the brush it was asked for: taken whole, every
      // field the brush dialog mirrored came out undefined and a picked
      // preset was the defaults under its own name
      const brush = value.brush;
      return brush && typeof brush === 'object' ? (brush as Record<string, unknown>) : value;
    },
    session(pixels, width, height) {
      const len = width * height * 4;
      const { ptr } = alloc(len);
      {
        // seed the buffer with the layer's pre-stroke pixels (a fresh view:
        // the alloc itself may have grown the memory)
        new Uint8Array(e.memory.buffer, ptr, len).set(
          pixels.subarray(0, Math.min(pixels.length, len)));
      }
      let dead = false;
      const session: PaintSession = {
        width,
        height,
        get bytes(): Uint8Array {
          if (dead) throw new Error('paint session: freed');
          return new Uint8Array(e.memory.buffer, ptr, len);
        },
        stroke(op, context) {
          if (dead) throw new Error('paint session: freed');
          const opBytes = new TextEncoder().encode(JSON.stringify(op));
          const { ptr: opPtr, view: opView } = alloc(opBytes.length);
          opView.set(opBytes);
          let packed: number;
          try {
            if (context === undefined) {
              // i64 ABI: read as BigInt, convert once
              packed = Number(e.wasm_stroke_safe(ptr, width, height, opPtr, opBytes.length));
            } else {
              if (!e.wasm_stroke_safe_ctx) throw new Error('paint wasm: this shell predates stroke context (ABI 1) — rebuild it with npm run engine:wasm');
              let selPtr = 0;
              let selLen = 0;
              if (context.selection) {
                if (context.selection.length !== width * height) throw new Error(`paint wasm: the selection is ${context.selection.length} bytes; the layer is ${width}×${height}`);
                ({ ptr: selPtr } = alloc(context.selection.length));
                selLen = context.selection.length;
                new Uint8Array(e.memory.buffer, selPtr, selLen).set(context.selection);
              }
              try {
                packed = Number(e.wasm_stroke_safe_ctx(ptr, width, height, opPtr, opBytes.length, selPtr, context.lockAlpha ? 1 : 0));
              } finally {
                if (selLen) e.wasm_free(selPtr, selLen);
              }
            }
          } finally {
            e.wasm_free(opPtr, opBytes.length);
          }
          if (packed < 0) throw new Error('paint wasm: the stroke failed (bad op or a panic)');
          const x0 = Number((BigInt(packed) >> 48n) & 0xffffn);
          const y0 = Number((BigInt(packed) >> 32n) & 0xffffn);
          const x1 = Number((BigInt(packed) >> 16n) & 0xffffn);
          const y1 = Number(BigInt(packed) & 0xffffn);
          return { x0, y0, x1, y1 };
        },
        free() {
          if (dead) return;
          dead = true;
          e.wasm_free(ptr, len);
        },
      };
      return session;
    },
  };
}
