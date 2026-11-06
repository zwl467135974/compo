/**
 * Pattern Stamp (Shift+S cycle) — the stamp family's pattern painter: brush
 * a repeating project asset through the tip. The tile repeats in DOC space
 * on the SAME grid the strokePath op's 'stamp' tool anchors — aligned =
 * the document origin (PS's Aligned), unaligned = each stroke's first
 * point — so an editor stroke and an agent op lay the same grid (local px
 * centre → doc px, nearest-sample, half rounds up). The tiled source raster
 * builds once per stroke (the asset decodes async like the history brush's
 * state rebuild; events arriving early are buffered and replayed). Dab math
 * is the shared aligned-source stamp (src/paint/restore.ts) — the op runs
 * the same kernel headlessly. Patterns are project assets (layer images or
 * effect pattern files); PS's 编辑→定义图案 snapshot is a later UI batch.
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

export class PatternStamp {
  /** which project asset supplies the tile (set by the options bar) */
  pattern: string | null = null;
  /** false re-anchors the tile grid at each stroke's first point */
  aligned = true;
  mode: RestoreMode = 'normal';
  private active: ActiveStroke | null = null;
  /** events buffered while the tile raster builds (async) */
  private pending: { layerId: string; pts: Array<{ x: number; y: number; p: number }>; done: boolean } | null = null;
  /** set when a stroke cannot start (no pattern picked, deep asset…) */
  onHint: ((text: string) => void) | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly selection: Selection,
    private readonly state: { size: number; hardness: number; opacity: number },
  ) {}

  /** every asset the manifest references that can serve as a tile (layer
   *  images + effect pattern files) */
  candidates(): string[] {
    const m = this.doc.manifest;
    if (!m) return [];
    const out = new Set<string>();
    for (const l of m.layers) {
      if (l.kind === 'image' && l.imageFile) out.add(l.imageFile);
      const p = l.effects?.patternOverlay;
      if (p?.patternFile) out.add(p.patternFile);
    }
    return [...out];
  }

  pointerDown(docX: number, docY: number, layerId: string | null): boolean {
    if (!layerId || this.active || this.pending) return false;
    if (!this.pattern) {
      this.onHint?.('图案图章：先在选项栏选一个图案（项目里的图层图像 / 图案叠加文件）');
      return true;
    }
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
    const rel = this.pattern!;
    const store = this.doc.getRaster(layerId)!;
    const local = this.doc.docToLocal(layerId, pend.pts[0].x, pend.pts[0].y);
    if (!local) {
      this.pending = null;
      return;
    }
    try {
      await this.doc.ensureAssets(true);
    } catch {
      /* the read below reports the real failure */
    }
    const tileImg = this.doc.assets.get(rel);
    if (!this.pending || this.pending !== pend) return; // cancelled meanwhile
    if (!tileImg) {
      if (this.doc.deepAssets.has(rel)) {
        this.onHint?.('图案图章：16-bit/EXR 资产不做图案瓦片（用 8-bit PNG）');
      } else {
        this.onHint?.(`图案图章：图案资产 "${rel}" 无法解码`);
      }
      this.pending = null;
      return;
    }
    const W = store.width;
    const H = store.height;
    // the tile's pixels — any DrawableImage draws onto a 2d canvas
    const tw = tileImg.width;
    const th = tileImg.height;
    const tc = document.createElement('canvas');
    tc.width = tw;
    tc.height = th;
    const tctx = tc.getContext('2d', { willReadFrequently: true })!;
    // DrawableImage is the structural { width, height }; the runtime object
    // is the ImageBitmap the loader made
    tctx.drawImage(tileImg as unknown as CanvasImageSource, 0, 0);
    const tile = tctx.getImageData(0, 0, tw, th).data;
    // the tiled source raster — the op's grid: local px centre → doc px,
    // nearest doc sample (Math.round half-up), tile repeats mod (tw, th)
    const srcBuf = new Uint8ClampedArray(W * H * 4);
    const anchor = this.doc.localToDoc(layerId, local.x, local.y);
    const ax = Math.round(anchor?.x ?? 0);
    const ay = Math.round(anchor?.y ?? 0);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = this.doc.localToDoc(layerId, x + 0.5, y + 0.5);
        if (!d) continue;
        const col = ((((Math.round(d.x) - (this.aligned ? 0 : ax)) % tw) + tw) % tw);
        const row = ((((Math.round(d.y) - (this.aligned ? 0 : ay)) % th) + th) % th);
        srcBuf.set(tile.subarray((row * tw + col) * 4, (row * tw + col) * 4 + 4), (y * W + x) * 4);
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
          const dd = this.doc.localToDoc(layerId, x + 0.5, y + 0.5);
          if (!dd || dd.x < 0 || dd.y < 0 || dd.x >= docW || dd.y >= docH) continue;
          selLocal[y * W + x] = sel[(dd.y | 0) * docW + (dd.x | 0)];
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
        this.doc.pushPaintHistory(layerId, '图案图章', before, after, [...touched]);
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
