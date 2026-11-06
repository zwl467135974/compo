/**
 * History Brush (Y) — paint pixels FROM an earlier history state back onto
 * the active layer (PS's 历史记录画笔). The source state is picked in the
 * history dialog (each row's ⬚ button, PS's left square; default 0 = the
 * document as opened) and is captured ONCE per stroke, so the stroke always
 * samples the state it started from. Building the source raster is async
 * (replaying history / decoding an older file), so pointer events arriving
 * before it resolves are buffered and replayed — a click that ends before
 * the source is ready still paints its dab. Dab math is the shared
 * aligned-source stamp (src/paint/restore.ts) — the op's 'stamp' tool runs
 * the same kernel headlessly.
 */
import { tileCoordsFor, tileKey, TILE } from '../../src/paint/tiles.js';
import { restoreStamp, type RestoreMode, type RestoreStroke } from '../../src/paint/restore.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';

interface ActiveStroke {
  layerId: string;
  st: RestoreStroke;
  display: Map<string, Uint8ClampedArray>;
  before: Map<string, Uint8ClampedArray>;
  touched: Set<string>;
  last: { x: number; y: number } | null;
}

export class HistoryBrush {
  /** which history state supplies the pixels (0 = at open; set by the
   * history dialog's row button) */
  sourceState = 0;
  /** its label, for the status bar */
  sourceLabel = '打开时';
  mode: RestoreMode = 'normal';
  /** art-history gate 0..1 — paint only where the current pixel differs
   *  from the source by more than this (0 = the plain history brush) */
  tolerance = 0;
  private active: ActiveStroke | null = null;
  /** events buffered while the source raster builds (async) */
  private pending: { layerId: string; pts: Array<{ x: number; y: number; p: number }>; done: boolean } | null = null;
  /** set when a stroke cannot start (layer absent at the source state…) */
  onHint: ((text: string) => void) | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly selection: Selection,
    private readonly state: { size: number; hardness: number; opacity: number },
  ) {}

  pointerDown(docX: number, docY: number, layerId: string | null): boolean {
    if (!layerId || this.active || this.pending) return false;
    const store = this.doc.getRaster(layerId);
    const local = this.doc.docToLocal(layerId, docX, docY);
    if (!store || !local) return false;
    this.pending = { layerId, pts: [{ x: docX, y: docY, p: 1 }], done: false };
    void this.begin(layerId);
    return true;
  }

  private async begin(layerId: string): Promise<void> {
    const pend = this.pending;
    if (!pend || pend.layerId !== layerId) return;
    const store = this.doc.getRaster(layerId)!;
    const local = this.doc.docToLocal(layerId, pend.pts[0].x, pend.pts[0].y);
    const src = await this.doc.rasterAtState(layerId, this.sourceState);
    if (!this.pending || this.pending !== pend) return; // cancelled meanwhile
    if (!src || !local) {
      this.pending = null;
      this.onHint?.('历史记录画笔：该步骤无法重建此图层的像素源');
      return;
    }
    const W = store.width;
    const H = store.height;
    const srcBuf = new Uint8ClampedArray(W * H * 4);
    if (src.width === W && src.height === H) {
      src.exportTo(srcBuf, W);
    } else {
      // the layer was a different size at that state — the old raster keeps
      // its own origin (top-left); pixels outside it stay transparent
      const own = new Uint8ClampedArray(src.width * src.height * 4);
      src.exportTo(own, src.width);
      const cw = Math.min(W, src.width);
      const ch = Math.min(H, src.height);
      for (let y = 0; y < ch; y++) {
        srcBuf.set(own.subarray(y * src.width * 4, (y * src.width + cw) * 4), y * W * 4);
      }
    }
    let selLocal: Uint8Array | null = null;
    if (this.selection.active && this.selection.mask) {
      const sel = this.selection.mask;
      const docW = this.selection.width;
      const docH = this.selection.height;
      selLocal = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const d = this.doc.localToDoc(layerId, x + 0.5, y + 0.5);
          if (!d || d.x < 0 || d.y < 0 || d.x >= docW || d.y >= docH) continue;
          selLocal[y * W + x] = sel[(d.y | 0) * docW + (d.x | 0)];
        }
      }
    }
    this.active = {
      layerId,
      st: {
        src: srcBuf,
        srcW: W,
        mode: this.mode,
        radius: (this.state.size / 2) * local.scale,
        hardness: this.state.hardness,
        alphaScale: 1,
        selLocal,
        ...(this.tolerance > 0 ? { tolerance: this.tolerance } : {}),
      },
      display: new Map(),
      before: new Map(),
      touched: new Set(),
      last: null,
    };
    // replay everything that arrived while the source was building
    for (const q of pend.pts) this.walkTo(q.x, q.y, q.p);
    this.pending = null;
    if (this.active) this.doc.strokeTilesUpdated(layerId, [...this.active.touched], this.active.display, 'pixels');
    if (pend.done) this.pointerUp(); // the click already ended
  }

  pointerMove(docX: number, docY: number, pressure = 1): void {
    if (this.pending) {
      this.pending.pts.push({ x: docX, y: docY, p: pressure > 0 ? pressure : 1 });
      return;
    }
    this.walkTo(docX, docY, pressure);
    if (this.active) this.doc.strokeTilesUpdated(this.active.layerId, [...this.active.touched], this.active.display, 'pixels');
  }

  private walkTo(docX: number, docY: number, pressure: number): void {
    const a = this.active;
    if (!a) return;
    const local = this.doc.docToLocal(a.layerId, docX, docY);
    if (!local) return;
    a.st.alphaScale = pressure * this.state.opacity;
    const from = a.last ?? { x: local.x, y: local.y };
    const dist = Math.hypot(local.x - from.x, local.y - from.y);
    const spacing = Math.max(1, (2 * a.st.radius) * 0.15);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    for (let i = (a.last ? 1 : 0); i <= steps; i++) {
      const t = i / steps;
      this.stampAt(from.x + (local.x - from.x) * t, from.y + (local.y - from.y) * t);
    }
    a.last = { x: local.x, y: local.y };
  }

  pointerUp(): void {
    if (this.pending) {
      this.pending.done = true;
      return;
    }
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
        this.doc.pushPaintHistory(layerId, this.tolerance > 0 ? '艺术历史画笔' : '历史记录画笔', before, after, [...touched]);
      }
    }
    this.active = null;
    this.doc.endStrokeVisual(layerId, 'pixels');
  }

  cancel(): void {
    this.pending = null;
    if (!this.active) return;
    this.doc.endStrokeVisual(this.active.layerId, 'pixels');
    this.active = null;
  }

  private stampAt(lx: number, ly: number): void {
    const a = this.active;
    if (!a) return;
    const store = this.doc.getRaster(a.layerId)!;
    for (const [tx, ty] of tileCoordsFor(lx - a.st.radius, ly - a.st.radius, lx + a.st.radius, ly + a.st.radius)) {
      if (tx < 0 || ty < 0 || tx * TILE >= store.width || ty * TILE >= store.height) continue;
      const key = tileKey(tx, ty);
      if (!a.before.has(key)) a.before.set(key, store.peek(tx, ty)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
    }
    restoreStamp(store, a.st, lx, ly);
    for (const [tx, ty] of tileCoordsFor(lx - a.st.radius, ly - a.st.radius, lx + a.st.radius, ly + a.st.radius)) {
      if (tx < 0 || ty < 0 || tx * TILE >= store.width || ty * TILE >= store.height) continue;
      const key = tileKey(tx, ty);
      const t = store.peek(tx, ty);
      if (t) {
        a.display.set(key, t);
        a.touched.add(key);
      }
    }
  }
}
