/**
 * What a stroke was painted under: the layer's transparency lock, and the
 * selection it was clipped to. The engine's core has taken both since it was
 * ported; this is the form they travel in on a stroke record, so that a replay
 * under the same context is the same pixels — and the one reading of that form,
 * shared by the loader, the review listing and the editor.
 *
 * The selection is a layer-local plane, one byte 0..255 per pixel. On a record
 * it rides as `{ w, h, enc: "delta1", data }`, `data` the base64 of the plane
 * under `encodeSelectionPlane`. `engine-rs/src/paint/stroke_context.rs` states
 * the format and is the other encoder; `test/stroke-context.test.ts` holds the
 * two to the same vectors.
 *
 * Dual-target: no host imports — `btoa` and `atob` are globals on both.
 */
export const SELECTION_ENC = 'delta1';
/** a plane that encodes to more than this many bytes is not carried — the editor paints that stroke with the legacy brush */
export const SELECTION_MAX_BYTES = 262144;
/** the format version a document needs to hold a record with a context */
export const CONTEXT_VERSION = 27;
/** …and to hold a mask stroke's record (`target: "mask"`) */
export const MASK_VERSION = 28;

export interface SelectionRle {
  w: number;
  h: number;
  enc: typeof SELECTION_ENC;
  /** base64 of the plane under `encodeSelectionPlane` */
  data: string;
}

/** the two fields a stroke record carries its context by — absent when neither applied */
export interface StrokeContext {
  lockAlpha?: true;
  selection?: SelectionRle;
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

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** The plane as a record carries it; null over `SELECTION_MAX_BYTES`. */
export function encodeSelection(mask: Uint8Array, w: number, h: number): SelectionRle | null {
  const bytes = encodeRows(mask, w, h, SELECTION_MAX_BYTES);
  if (!bytes) return null;
  return { w, h, enc: SELECTION_ENC, data: bytesToBase64(bytes) };
}

/** The plane behind a record's `selection`; null when it cannot be read. `w` and `h`, when given, must be the plane's. */
export function decodeSelection(sel: SelectionRle, w?: number, h?: number): Uint8Array | null {
  try {
    if (w !== undefined && (sel.w !== w || sel.h !== h)) return null;
    return decodeSelectionPlane(base64ToBytes(sel.data), sel.w, sel.h);
  } catch {
    return null;
  }
}

/** The record field's shape as the loaders check it; null when it is well-formed — and decodable. */
export function selectionProblem(v: unknown, what = 'selection'): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${what} must be an object { w, h, enc, data }`;
  const s = v as Record<string, unknown>;
  if (!Number.isInteger(s.w) || !Number.isInteger(s.h) || (s.w as number) < 1 || (s.h as number) < 1) return `${what}.w and .h must be positive integers`;
  if (s.enc !== SELECTION_ENC) return `${what}.enc ${JSON.stringify(s.enc)} is not known here — this record needs a newer compo (${SELECTION_ENC} is what it can read)`;
  if (typeof s.data !== 'string') return `${what}.data must be a base64 string`;
  try {
    decodeSelectionPlane(base64ToBytes(s.data), s.w as number, s.h as number);
    return null;
  } catch (e) {
    return `${what}.data is not a ${SELECTION_ENC} plane: ${e instanceof Error ? e.message : String(e)}`;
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

/**
 * The format a document moves to before it holds these records: 28 when one
 * of them is a mask stroke's, 27 when one carries a context and the document
 * is older, else null (it stays as it is). What a submitted correction writes
 * — one rule.
 */
export function versionToCarry(version: number, ...recs: unknown[]): 27 | 28 | null {
  if (recs.some(isMaskRecord)) return version < MASK_VERSION ? MASK_VERSION : null;
  return version < CONTEXT_VERSION && recs.some(carriesContext) ? CONTEXT_VERSION : null;
}

/**
 * A layer's `strokes` list rasterizes the layer's pixels, so a mask stroke's
 * record does not go into it: it travels in a revision and in the journal.
 * What the loader and the stroke-library ops check; null for any other record.
 * A `target` is written only for a mask stroke, so any engine record that
 * carries one is refused here, whatever it says.
 */
export function inStrokeListProblem(rec: Record<string, unknown>, what: string): string | null {
  if (rec.kind !== undefined || rec.target === undefined) return null;
  return `${what}: a mask stroke's record (target "mask") does not go into a layer's strokes — the list rasterizes the layer's pixels; it travels in a revision`;
}

/**
 * A stroke record's two context fields, their shape only — what the loaders
 * and the stroke-library ops (setStrokes, addStrokes) both check: `lockAlpha`
 * is written only as `true`, the selection decodes, and `target` is written
 * only as `"mask"`. Only the engine's record carries them; the other kinds
 * have rules of their own (handStrokeProblem).
 */
export function contextProblem(rec: Record<string, unknown>, what: string): string | null {
  if (rec.kind !== undefined) return null;
  if (rec.target !== undefined && rec.target !== 'mask') return `${what}.target must be "mask" (an engine record's target is written only for a mask stroke)`;
  if (rec.lockAlpha !== undefined && rec.lockAlpha !== true) return `${what}.lockAlpha must be true (it is written only when the stroke was painted under the lock)`;
  if (rec.selection !== undefined && rec.selection !== null) return selectionProblem(rec.selection, `${what}.selection`);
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
 * A stroke record's context and target as the loaders check them: their shape
 * (`contextProblem`), and the version a document needs to hold them — a
 * reader before it would replay the stroke unclipped, or onto the wrong raster.
 */
export function recordContextProblem(rec: Record<string, unknown>, what: string, version: number): string | null {
  const shape = contextProblem(rec, what);
  if (shape) return shape;
  if (carriesContext(rec) && version < CONTEXT_VERSION) return `${what}: lockAlpha and selection on a stroke record need version 27 (a reader before it would replay the stroke unclipped)`;
  if (isMaskRecord(rec) && version < MASK_VERSION) return `${what}: a mask stroke's record (target "mask") needs version 28 (a reader before it would paint the stroke onto the layer's pixels)`;
  return null;
}
