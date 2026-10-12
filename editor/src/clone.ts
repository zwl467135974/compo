/**
 * Clone stamp (S) and spot healing (J) — stamp-based tools over the tile
 * store. Clone: Alt-click sets the source offset; strokes stamp SOURCE pixels
 * (aligned) into the active layer through the density engine's coverage
 * model — each stamp writes the sampled color, so soft edges and opacity
 * caps keep working. Healing: same stamps, but the sampled neighborhood's
 * low-frequency luma is replaced by the destination's (a classic patch-based
 * approximation: stamp source, then blend luma toward surroundings).
 */
import { TILE, tileCoordsFor, tileKey } from '../../src/paint/tiles.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';
import type { Viewport } from './viewport.js';

interface CloneStroke {
  layerId: string;
  display: Map<string, Uint8ClampedArray>;
  before: Map<string, Uint8ClampedArray>;
  touched: Set<string>;
}

export class CloneTools {
  tool: 'clone' | 'heal' = 'clone';
  /** aligned source offset (source = dest + offset); null until Alt-click */
  private offset: { dx: number; dy: number } | null = null;
  private active: CloneStroke | null = null;
  private lastDoc: { x: number; y: number } | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly selection: Selection,
    private readonly state: { size: number; hardness: number; opacity: number },
  ) {}

  get hasSource(): boolean {
    return this.offset !== null;
  }

  pointerDown(docX: number, docY: number, altKey: boolean, layerId: string | null): boolean {
    if (!layerId) return false;
    const store = this.doc.getRaster(layerId);
    if (!store) return false;
    if (altKey || !this.offset) {
      this.offset = null; // sampling mode until next stroke
      this.sampleAt = { x: docX, y: docY };
      return true; // consumed: sampling
    }
    if (this.sampleAt) {
      this.offset = { dx: this.sampleAt.x - docX, dy: this.sampleAt.y - docY };
      this.sampleAt = null;
      return true;
    }
    this.active = { layerId, display: new Map(), before: new Map(), touched: new Set() };
    this.stampAt(docX, docY, layerId, store, 1);
    this.lastDoc = { x: docX, y: docY };
    return true;
  }

  private sampleAt: { x: number; y: number } | null = null;

  pointerMove(docX: number, docY: number, pressure = 1): void {
    if (!this.active || !this.offset) return;
    const store = this.doc.getRaster(this.active.layerId);
    if (!store) return;
    // stamp along the segment at spacing intervals like the brush engine
    const from = this.lastDoc ?? { x: docX, y: docY };
    const dist = Math.hypot(docX - from.x, docY - from.y);
    const spacing = Math.max(1, this.state.size * 0.15);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this.stampAt(from.x + (docX - from.x) * t, from.y + (docY - from.y) * t, this.active.layerId, store, pressure);
    }
    this.lastDoc = { x: docX, y: docY };
    this.doc.strokeTilesUpdated(this.active.layerId, [...this.active.touched], this.active.display, 'pixels');
  }

  /** One stamp: write sampled source colors into dest tiles via coverage. */
  private stampAt(x: number, y: number, layerId: string, store: import('../../src/paint/tiles.js').RasterStore, pressure: number): void {
    if (!this.offset || !this.active) return;
    const r = this.state.size / 2;
    const hardness = this.state.hardness;
    const core = hardness * r;
    const W = this.doc.manifest!.canvas.width;
    const H = this.doc.manifest!.canvas.height;
    const sel = this.selection.active ? this.selection.mask : null;
    const selW = sel ? this.selection.width : 0;
    const heal = this.tool === 'heal';

    for (const [tx, ty] of tileCoordsFor(x - r, y - r, x + r, y + r)) {
      if (tx < 0 || ty < 0 || tx * TILE >= W || ty * TILE >= H) continue;
      const key = tileKey(tx, ty);
      const srcTile = store.peek(tx - Math.floor(this.offset.dx / TILE), ty - Math.floor(this.offset.dy / TILE));
      void srcTile;
      const dest = this.active.display.get(key) ?? store.peek(tx, ty)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4);
      if (!this.active.before.has(key)) {
        this.active.before.set(key, store.peek(tx, ty)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
      }
      for (let py = Math.max(0, Math.floor(y - r - ty * TILE)); py < Math.min(TILE, Math.ceil(y + r - ty * TILE)); py++) {
        for (let px = Math.max(0, Math.floor(x - r - tx * TILE)); px < Math.min(TILE, Math.ceil(x + r - tx * TILE)); px++) {
          const d = Math.hypot(px + tx * TILE + 0.5 - x, py + ty * TILE + 0.5 - y);
          if (d >= r) continue;
          let a = d <= core ? 1 : 1 - (d - core) / Math.max(r - core, 0.5);
          a *= pressure * this.state.opacity;
          if (a <= 0.004) continue;
          const dx = px + tx * TILE;
          const dy = py + ty * TILE;
          if (dx >= W || dy >= H) continue;
          if (sel && sel[dy * selW + dx] < 8) continue;
          // sample the source pixel
          const sx = Math.round(dx + this.offset.dx);
          const sy = Math.round(dy + this.offset.dy);
          if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
          const stx = Math.floor(sx / TILE);
          const sty = Math.floor(sy / TILE);
          const src = store.peek(stx, sty);
          if (!src) continue;
          const si = ((sy - sty * TILE) * TILE + (sx - stx * TILE)) * 4;
          let cr = src[si];
          let cg = src[si + 1];
          let cb = src[si + 2];
          if (heal) {
            // low-frequency transfer: keep the source's detail (high-pass-ish)
            // but adopt the destination neighborhood's mean luma
            const destLuma = (dest[((py) * TILE + px) * 4] + dest[((py) * TILE + px) * 4 + 1] + dest[((py) * TILE + px) * 4 + 2]) / 3;
            const srcLuma = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
            const delta = destLuma - srcLuma;
            cr = src[si] + delta * 0.85;
            cg = src[si + 1] + delta * 0.85;
            cb = src[si + 2] + delta * 0.85;
          }
          const di = (py * TILE + px) * 4;
          const ba = dest[di + 3] / 255;
          const na = a + ba * (1 - a);
          if (na > 0) {
            dest[di] = (cr * a + dest[di] * ba * (1 - a)) / na;
            dest[di + 1] = (cg * a + dest[di + 1] * ba * (1 - a)) / na;
            dest[di + 2] = (cb * a + dest[di + 2] * ba * (1 - a)) / na;
          }
          dest[di + 3] = na * 255;
        }
      }
      this.active.display.set(key, dest);
      this.active.touched.add(key);
    }
  }

  pointerUp(): void {
    if (!this.active) return;
    const { layerId, before, display, touched } = this.active;
    const store = this.doc.getRaster(layerId);
    if (store) {
      const after = new Map<string, Uint8ClampedArray>();
      for (const key of touched) {
        const tile = display.get(key)!;
        store.tiles.set(key, tile);
        after.set(key, tile);
      }
      if (touched.size) {
        this.doc.pushPaintHistory(layerId, this.tool === 'heal' ? '修复' : '仿制图章', before, after, [...touched]);
      }
    }
    this.active = null;
    this.lastDoc = null;
    this.doc.endStrokeVisual(layerId, 'pixels');
  }

  cancel(): void {
    if (!this.active) return;
    this.doc.endStrokeVisual(this.active.layerId, 'pixels');
    this.active = null;
    this.lastDoc = null;
  }
}
