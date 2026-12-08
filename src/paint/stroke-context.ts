/**
 * What a stroke was painted under: the layer's transparency lock, and the
 * selection it was clipped to. The engine's core has taken both since it was
 * ported; this is the form they travel in on a stroke record, so that a replay
 * under the same context is the same pixels — and the one reading of that form,
 * shared by the loader, the review listing and the editor.
 *
 * The selection is a layer-local plane, one byte 0..255 per pixel. On a record
 * it rides as `{ w, h, enc, data }`: small planes use `enc: "delta1"`, the
 * row-delta format stated by `engine-rs/src/paint/stroke_context.rs`; a plane
 * whose delta1 bytes pass the cap uses `enc: "zlib"` (format v29), the base64 of
 * a zlib stream. `test/stroke-context.test.ts` holds the two engines to the same
 * planes.
 *
 * Dual-target: no host imports — `btoa` and `atob` are globals on both.
 */
import { zlibSync, Unzlib } from 'fflate';

export const SELECTION_ENC = 'delta1';
export const SELECTION_ZLIB_ENC = 'zlib';
/** a plane that encodes to more than this many bytes is not carried — the editor paints that stroke with the legacy brush */
export const SELECTION_MAX_BYTES = 262144;

/**
 * The ceiling on a plane's zlib stream: the larger of `SELECTION_MAX_BYTES`
 * and an eighth of the plane. The fixed cap alone stopped at about a 2 MP
 * document — the same feathered ellipse is 163 KB of zlib on 2000×1500 and
 * about 490 KB on 3000×2000, and fell to the legacy brush there. A stream
 * past an eighth of its plane is noise no encoding carries at a record's size.
 * `selection_zlib_max_bytes` in `engine-rs/src/paint/stroke_context.rs` is
 * the same rule.
 */
export function selectionZlibMaxBytes(w: number, h: number): number {
  return Math.max(SELECTION_MAX_BYTES, Math.ceil((w * h) / 8));
}
/** the format version a document needs to hold a record with a context */
export const CONTEXT_VERSION = 27;
/** …and to hold a mask stroke's record (`target: "mask"`) */
export const MASK_VERSION = 28;
/** …and to hold a zlib-compressed selection plane. */
export const ZLIB_VERSION = 29;
/** …and to hold a stroke record's `grain` — the canvas texture the stroke was painted under. */
export const GRAIN_VERSION = 30;

export interface SelectionRle {
  w: number;
  h: number;
  enc: typeof SELECTION_ENC | typeof SELECTION_ZLIB_ENC;
  /** base64 of the plane under `encodeSelectionPlane`, or of its zlib stream */
  data: string;
}

/**
 * The canvas texture a stroke was painted under, as an op (`strokePath`) and an
 * engine record carry it: a procedural pattern's tile (`style`, `size` in
 * pixels, `seed`) and how much of it the ink takes (`depth`, 0..1). The engine
 * reads it with `parse_grain` (`engine-rs/src/paint/op_core.rs`): the factor
 * `1 − depth + depth × pattern`, at the pixel's place in the layer, multiplies
 * what the stroke deposits there — only the ink, never the raster under it.
 */
export interface StrokeGrain {
  style?: 'noise' | 'canvas' | 'paper' | 'dots';
  size?: number;
  seed?: number;
  depth: number;
}

/** the fields a stroke record carries its context by — each absent when it did not apply */
export interface StrokeContext {
  lockAlpha?: true;
  selection?: SelectionRle;
  grain?: StrokeGrain;
}

function pushVarint(out: number[], n: number): void {
  let left = n;
  for (;;) {
    const b = left & 0x7f;
    left = Math.floor(left / 128);
    if (left === 0) {
      out.push(b);
      return;
    }
    out.push(b | 0x80);
  }
}

const zigzag = (d: number): number => (d >= 0 ? d * 2 : -d * 2 - 1);
const unzigzag = (z: number): number => (z % 2 === 0 ? z / 2 : -(z + 1) / 2);

/** The plane under `enc: "delta1"`, row by row — the same walk the Rust module states. */
export function encodeSelectionPlane(mask: Uint8Array, w: number, h: number): Uint8Array {
  return encodeRows(mask, w, h, Infinity)!;
}

/** `encodeSelectionPlane` under a ceiling: null once the bytes pass `maxBytes`, at the end of the row that crossed it — a selection too large to carry then costs a few rows on the pointer-down, not the whole plane. */
function encodeRows(mask: Uint8Array, w: number, h: number, maxBytes: number): Uint8Array | null {
  const out: number[] = [];
  let prev = new Uint8Array(w);
  for (let y = 0; y < h; y++) {
    const row = mask.subarray(y * w, (y + 1) * w);
    // a plain loop, not `every`: this runs on the pointer-down over a canvas-sized plane
    let same = true;
    for (let x = 0; x < w; x++) {
      if (row[x] !== prev[x]) {
        same = false;
        break;
      }
    }
    if (same) {
      out.push(0);
      if (out.length > maxBytes) return null;
      continue;
    }
    const body: number[] = [row[0]!];
    let lit: number[] = [];
    let litCount = 0;
    let zeros = 0;
    const flushLiterals = (): void => {
      if (litCount > 0) {
        body.push(litCount, ...lit);
        lit = [];
        litCount = 0;
      }
    };
    const flushZeros = (): void => {
      if (zeros > 0) {
        body.push(0);
        pushVarint(body, zeros);
        zeros = 0;
      }
    };
    for (let x = 1; x < w; x++) {
      const d = row[x]! - row[x - 1]!;
      if (d === 0) {
        flushLiterals();
        zeros++;
      } else {
        flushZeros();
        pushVarint(lit, zigzag(d));
        litCount++;
        if (litCount === 127) flushLiterals();
      }
    }
    flushLiterals();
    flushZeros();
    pushVarint(out, body.length);
    for (const b of body) out.push(b);
    if (out.length > maxBytes) return null;
    prev = row.slice();
  }
  return Uint8Array.from(out);
}

class Reader {
  constructor(
    private readonly b: Uint8Array,
    public i = 0,
  ) {}
  byte(): number {
    if (this.i >= this.b.length) throw new Error('the data ends early');
    return this.b[this.i++]!;
  }
  /** LEB128: seven bits per byte, low group first, the high bit says more */
  varint(): number {
    let n = 0;
    let shift = 0;
    for (;;) {
      const byte = this.byte();
      n += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return n;
      shift += 7;
      if (shift > 49) throw new Error('a varint is too long');
    }
  }
}

/** `encodeSelectionPlane`'s inverse; throws on every wrong way of the bytes, saying which. */
export function decodeSelectionPlane(bytes: Uint8Array, w: number, h: number): Uint8Array {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new Error('w and h must be positive integers');
  const plane = new Uint8Array(w * h);
  let prev = new Uint8Array(w);
  const r = new Reader(bytes);
  for (let y = 0; y < h; y++) {
    const n = r.varint();
    if (n === 0) {
      plane.set(prev, y * w);
      continue;
    }
    if (r.i + n > bytes.length) throw new Error("a row's body ends early");
    const body = new Reader(bytes.subarray(r.i, r.i + n));
    r.i += n;
    const row = new Uint8Array(w);
    row[0] = body.byte();
    let x = 1;
    while (x < w) {
      const t = body.byte();
      if (t === 0) {
        const k = body.varint();
        if (k < 1 || k > w - x) throw new Error('a zero run is empty or runs past the row');
        row.fill(row[x - 1]!, x, x + k);
        x += k;
      } else {
        if (t > w - x) throw new Error('a literal run runs past the row');
        for (let k = 0; k < t; k++) {
          const v = row[x - 1]! + unzigzag(body.varint());
          if (v < 0 || v > 255) throw new Error('a delta leaves 0..255');
          row[x] = v;
          x++;
        }
      }
    }
    if (body.i !== n) throw new Error("a row's body has bytes left over");
    plane.set(row, y * w);
    prev = row;
  }
  if (r.i !== bytes.length) throw new Error('the data has bytes left over');
  return plane;
}

/** Decode either selection encoding. */
export function decodeSelectionBytes(bytes: Uint8Array, w: number, h: number, enc: string): Uint8Array {
  if (enc === SELECTION_ENC) return decodeSelectionPlane(bytes, w, h);
  if (enc !== SELECTION_ZLIB_ENC) throw new Error(`unknown selection encoding ${JSON.stringify(enc)}`);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new Error('w and h must be positive integers');
  // The stream is fed in slices and the plane fills under a limit, as the Rust
  // reader's does: one push inflates all the input it is given, and a zlib
  // stream can grow a thousandfold, so a short record must not be free to
  // ask for the memory of a huge plane before its size is known to be wrong.
  const plane = new Uint8Array(w * h);
  let filled = 0;
  const inflate = new Unzlib();
  inflate.ondata = (chunk) => {
    if (filled + chunk.length > plane.length) throw new Error('the zlib plane has the wrong size');
    plane.set(chunk, filled);
    filled += chunk.length;
  };
  for (let at = 0; at < bytes.length; at += 2048) inflate.push(bytes.subarray(at, at + 2048), at + 2048 >= bytes.length);
  if (filled !== plane.length) throw new Error('the zlib plane has the wrong size');
  return plane;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** The plane as a record carries it. Delta1 stays the compact form for small
 *  planes; when it passes the cap, zlib is tried before the legacy fallback. */
export function encodeSelection(mask: Uint8Array, w: number, h: number): SelectionRle | null {
  const delta = encodeRows(mask, w, h, SELECTION_MAX_BYTES);
  if (delta) return { w, h, enc: SELECTION_ENC, data: bytesToBase64(delta) };
  const zlib = zlibSync(mask, { level: 6 });
  if (zlib.length > selectionZlibMaxBytes(w, h)) return null;
  return { w, h, enc: SELECTION_ZLIB_ENC, data: bytesToBase64(zlib) };
}

/** The plane behind a record's `selection`; null when it cannot be read. `w` and `h`, when given, must be the plane's. */
export function decodeSelection(sel: SelectionRle, w?: number, h?: number): Uint8Array | null {
  try {
    if (w !== undefined && (sel.w !== w || sel.h !== h)) return null;
    return decodeSelectionBytes(base64ToBytes(sel.data), sel.w, sel.h, sel.enc);
  } catch {
    return null;
  }
}

/** The record field's shape as the loaders check it; null when it is well-formed — and decodable. */
export function selectionProblem(v: unknown, what = 'selection'): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${what} must be an object { w, h, enc, data }`;
  const s = v as Record<string, unknown>;
  if (!Number.isInteger(s.w) || !Number.isInteger(s.h) || (s.w as number) < 1 || (s.h as number) < 1) return `${what}.w and .h must be positive integers`;
  if (s.enc !== SELECTION_ENC && s.enc !== SELECTION_ZLIB_ENC) return `${what}.enc ${JSON.stringify(s.enc)} is not known here — this record needs a newer compo (${SELECTION_ENC} and ${SELECTION_ZLIB_ENC} are what it can read)`;
  if (typeof s.data !== 'string') return `${what}.data must be a base64 string`;
  try {
    decodeSelectionBytes(base64ToBytes(s.data), s.w as number, s.h as number, s.enc as string);
    return null;
  } catch (e) {
    return `${what}.data is not a ${s.enc} plane: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Does this op or record carry a context — what both the validators and the record writers go by for the version? Only the paint engine's record (no `kind`) carries one: a `density` record has a `lockAlpha` and a `selection` of its own, booleans under its own rules. */
export function carriesContext(rec: unknown): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as Record<string, unknown>;
  if (r.kind !== undefined) return false;
  return r.lockAlpha === true || (r.selection !== undefined && r.selection !== null);
}

/**
 * The engine's record of a stroke that painted a layer mask (format v28): it
 * says so with `target: "mask"`. Its raster is a mask, not the layer's pixels;
 * its brush is gray — the colour's luma — and its eraser a black brush.
 */
export function isMaskRecord(rec: unknown): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as Record<string, unknown>;
  return r.kind === undefined && r.target === 'mask';
}

/** A zlib selection is the one context field an older reader cannot even
 *  decode; it takes the document to v29. */
export function selectionIsZlib(v: unknown): boolean {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as Record<string, unknown>).enc === SELECTION_ZLIB_ENC;
}

/**
 * A stroke record with the canvas grain it was painted under (format v30):
 * only the engine's record (no `kind`) carries it. A reader before it would
 * replay the stroke untextured, so a record that carries it takes the
 * document to 30.
 */
export function carriesGrain(rec: unknown): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as Record<string, unknown>;
  return r.kind === undefined && r.grain !== undefined && r.grain !== null;
}

/**
 * The record field's shape as the loaders check it; null when the engine can
 * read it. `grain_shape_problem` in `engine-rs/src/paint/stroke_context.rs`
 * words its refusals the same.
 */
export function grainProblem(v: unknown, what = 'grain'): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${what} must be an object { style?, size?, seed?, depth }`;
  const g = v as Record<string, unknown>;
  const styles: readonly unknown[] = ['noise', 'canvas', 'paper', 'dots'];
  if (g.style !== undefined && g.style !== null && !styles.includes(g.style)) return `${what}.style must be noise, canvas, paper or dots`;
  for (const key of ['size', 'seed'] as const) {
    const n = g[key];
    if (n !== undefined && n !== null && !(typeof n === 'number' && Number.isInteger(n) && n >= 0)) return `${what}.${key} must be a non-negative integer`;
  }
  const depth = g.depth;
  if (!(typeof depth === 'number' && depth >= 0 && depth <= 1)) return `${what}.depth must be a number in 0..1`;
  return null;
}

/**
 * The format a document moves to before it holds these records: 30 when one
 * carries grain, 29 when one carries a zlib selection, 28 when one is a mask
 * stroke's, 27 when one carries a context and the document is older, else null
 * (it stays as it is). What a submitted correction writes — one rule.
 */
export function versionToCarry(version: number, ...recs: unknown[]): 27 | 28 | 29 | 30 | null {
  let need = 0;
  for (const rec of recs) {
    if (!rec || typeof rec !== 'object') continue;
    const r = rec as Record<string, unknown>;
    if (selectionIsZlib(r.selection)) need = Math.max(need, ZLIB_VERSION);
    if (isMaskRecord(r)) need = Math.max(need, MASK_VERSION);
    if (carriesContext(r)) need = Math.max(need, CONTEXT_VERSION);
    if (carriesGrain(r)) need = Math.max(need, GRAIN_VERSION);
  }
  return need > version ? (need as 27 | 28 | 29 | 30) : null;
}

/**
 * A stroke record's context fields, their shape only — what the loaders and
 * the stroke-library ops (setStrokes, addStrokes) both check: `lockAlpha` is
 * written only as `true`, the selection decodes, `target` is written only as
 * `"mask"`, and the grain is one the engine can read. Only the engine's record
 * carries them; the other kinds have rules of their own (handStrokeProblem).
 */
export function contextProblem(rec: Record<string, unknown>, what: string): string | null {
  if (rec.kind !== undefined) return null;
  if (rec.target !== undefined && rec.target !== 'mask') return `${what}.target must be "mask" (an engine record's target is written only for a mask stroke)`;
  if (rec.lockAlpha !== undefined && rec.lockAlpha !== true) return `${what}.lockAlpha must be true (it is written only when the stroke was painted under the lock)`;
  if (rec.selection !== undefined && rec.selection !== null) return selectionProblem(rec.selection, `${what}.selection`);
  if (rec.grain !== undefined && rec.grain !== null) return grainProblem(rec.grain, `${what}.grain`);
  return null;
}

const MASK_KR = Math.fround(0.2126);
const MASK_KG = Math.fround(0.7152);
const MASK_KB = Math.fround(0.0722);

/**
 * A mask as the paint engine paints it: an opaque gray plane whose value is
 * each pixel's luma — the twin of Rust's `paint_v2::mask_plane` (f32
 * arithmetic, so a non-gray or translucent mask normalizes to the same bytes on
 * both sides).
 */
export function maskPlane(px: Uint8Array | Uint8ClampedArray): void {
  for (let i = 0; i < px.length; i += 4) {
    const l = Math.round(
      Math.fround(
        Math.fround(Math.fround(MASK_KR * px[i]!) + Math.fround(MASK_KG * px[i + 1]!))
        + Math.fround(MASK_KB * px[i + 2]!),
      ),
    );
    const v = l < 0 ? 0 : l > 255 ? 255 : l;
    px[i] = v;
    px[i + 1] = v;
    px[i + 2] = v;
    px[i + 3] = 255;
  }
}

/**
 * A stroke record's context, target and grain as the loaders check them: their
 * shape (`contextProblem`), and the version a document needs to hold them — a
 * reader before it would replay the stroke unclipped, onto the wrong raster,
 * or untextured.
 */
export function recordContextProblem(rec: Record<string, unknown>, what: string, version: number): string | null {
  const shape = contextProblem(rec, what);
  if (shape) return shape;
  if (selectionIsZlib(rec.selection) && version < ZLIB_VERSION) return `${what}: a zlib selection on a stroke record needs version 29 (a reader before it would not know how to decode the selection)`;
  if (isMaskRecord(rec) && version < MASK_VERSION) return `${what}: a mask stroke's record (target "mask") needs version 28 (a reader before it would paint the stroke onto the layer's pixels)`;
  if (carriesContext(rec) && version < CONTEXT_VERSION) return `${what}: lockAlpha and selection on a stroke record need version 27 (a reader before it would replay the stroke unclipped)`;
  if (carriesGrain(rec) && version < GRAIN_VERSION) return `${what}: grain on a stroke record needs version 30 (a reader before it would replay the stroke untextured)`;
  return null;
}
