/**
 * What the selection encoded to for the last stroke, kept while the selection
 * stands. A plane the row-delta form cannot carry is deflated (format v29),
 * and that is 50 ms on a 2000×1500 layer and more on a larger one — at every
 * pen-down, for as long as the selection is not touched. The kept copy of the
 * plane is what the next stroke is compared with: the editor remaps the
 * selection into a fresh array for each stroke and a selection can change in
 * place, so neither its identity nor its owner says whether it is the same.
 */
import { encodeSelection, type SelectionRle } from '../../src/paint/stroke-context.js';

export class SelectionRecordCache {
  private readonly encoder: (plane: Uint8Array, w: number, h: number) => SelectionRle | null;
  private entry: { plane: Uint8Array; w: number; h: number; record: SelectionRle | null } | null = null;

  constructor(encoder: (plane: Uint8Array, w: number, h: number) => SelectionRle | null = encodeSelection) {
    this.encoder = encoder;
  }

  /** The record form of the plane: the last one when nothing but the stroke changed. */
  encode(plane: Uint8Array, w: number, h: number): SelectionRle | null {
    const e = this.entry;
    if (e && e.w === w && e.h === h && e.plane.length === plane.length && samePlane(e.plane, plane)) return e.record;
    const record = this.encoder(plane, w, h);
    this.entry = { plane: plane.slice(), w, h, record };
    return record;
  }
}

function samePlane(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
