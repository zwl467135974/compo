/**
 * Tiled raster store — dual-target (no DOM, no node APIs). 256×256 RGBA8
 * tiles keyed "tx,ty"; the brush engine and the editor's live compositor both
 * build on this. Straight (non-premultiplied) alpha, sRGB, like the format.
 */
export const TILE = 256;

export type TileMap = Map<string, Uint8ClampedArray>;

export const tileKey = (tx: number, ty: number): string => `${tx},${ty}`;

export function tileCoordsFor(x0: number, y0: number, x1: number, y1: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y1 - 1) / TILE); ty++) {
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x1 - 1) / TILE); tx++) {
      out.push([tx, ty]);
    }
  }
  return out;
}

/** A layer's base pixels as lazily-materialized tiles. */
export class RasterStore {
  readonly tiles: TileMap = new Map();

  constructor(
    public readonly width: number,
    public readonly height: number,
  ) {}

  tile(tx: number, ty: number): Uint8ClampedArray {
    const key = tileKey(tx, ty);
    let t = this.tiles.get(key);
    if (!t) {
      t = new Uint8ClampedArray(TILE * TILE * 4);
      this.tiles.set(key, t);
    }
    return t;
  }

  peek(tx: number, ty: number): Uint8ClampedArray | undefined {
    return this.tiles.get(tileKey(tx, ty));
  }

  /** Copies pixels from an RGBA buffer (full-canvas) into tiles. */
  loadFrom(src: Uint8ClampedArray, srcW: number): void {
    for (let ty = 0; ty * TILE < this.height; ty++) {
      for (let tx = 0; tx * TILE < this.width; tx++) {
        const t = this.tile(tx, ty);
        for (let y = 0; y < TILE; y++) {
          const dy = ty * TILE + y;
          if (dy >= this.height) break;
          const cols = Math.min(TILE, this.width - tx * TILE);
          const srcRow = (dy * srcW + tx * TILE) * 4;
          t.set(src.subarray(srcRow, srcRow + cols * 4), y * TILE * 4);
        }
      }
    }
  }

  /** Reads tiles back into a full-canvas RGBA buffer. */
  exportTo(dst: Uint8ClampedArray, dstW: number): void {
    for (const [key, t] of this.tiles) {
      const [tx, ty] = key.split(',').map(Number);
      for (let y = 0; y < TILE; y++) {
        const dy = ty * TILE + y;
        if (dy >= this.height) break;
        const cols = Math.min(TILE, this.width - tx * TILE);
        const row = t.subarray(y * TILE * 4, y * TILE * 4 + cols * 4);
        dst.set(row, (dy * dstW + tx * TILE) * 4);
      }
    }
  }
}
