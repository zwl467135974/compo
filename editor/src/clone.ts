/**
 * Clone stamp (S), spot healing (J) and content-aware spot healing
 * (Shift+J) — stamp-based tools over the tile store. Clone: Alt-click sets
 * the source offset; strokes stamp SOURCE pixels (aligned) into the active
 * layer through the density engine's coverage model — each stamp writes the
 * sampled color, so soft edges and opacity caps keep working. Healing: same
 * stamps, but the sampled neighborhood's low-frequency luma is replaced by
 * the destination's. Spot healing: sourceless — the stroke's dab region is
 * filled on release in one of PS's three modes (Content-Aware via the
 * shared multi-scale PatchMatch, Create Texture or Proximity Match via
 * heal.ts), blended back through the dabs' feathered coverage.
 */
import { TILE, tileCoordsFor, tileKey } from '../../src/paint/tiles.js';
import { patchFill } from './patchfill.js';
import { spotHeal } from './heal.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';
import type { Viewport } from './viewport.js';

interface CloneStroke {
  layerId: string;
  display: Map<string, Uint8ClampedArray>;
  before: Map<string, Uint8ClampedArray>;
  touched: Set<string>;
}

/** A spot-heal dab, in layer-local px (r already scaled). */
interface SpotDab {
  x: number;
  y: number;
  r: number;
  a: number;
}

export class CloneTools {
  tool: 'clone' | 'heal' | 'spot-heal' = 'clone';
  /** spot-heal type, PS's three: 0 Content-Aware, 1 Create Texture, 2 Proximity Match */
  spotMode = 0;
  /** aligned source offset (source = dest + offset); null until Alt-click */
  private offset: { dx: number; dy: number } | null = null;
  private active: CloneStroke | null = null;
  private lastDoc: { x: number; y: number } | null = null;
  /** a live spot-heal stroke: dabs accumulate until pointer-up fills */
  private spot: { layerId: string; dabs: SpotDab[]; preview: Array<{ x: number; y: number; r: number }>; last: { x: number; y: number } | null; lastDoc?: { x: number; y: number } } | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly viewport: Viewport,
    private readonly selection: Selection,
    private readonly state: { size: number; hardness: number; opacity: number },
  ) {}

  get hasSource(): boolean {
    return this.offset !== null;
  }

  /** The live spot-heal stroke's dabs (layer-local), for the canvas overlay. */
  get spotPreview(): Array<{ x: number; y: number; r: number }> | null {
    return this.spot?.preview ?? null;
  }

  pointerDown(docX: number, docY: number, altKey: boolean, layerId: string | null): boolean {
    if (!layerId) return false;
    const store = this.doc.getRaster(layerId);
    if (!store) return false;
    if (this.tool === 'spot-heal') {
      // sourceless: collect the stroke, content-aware fill on release
      const local = this.doc.docToLocal(layerId, docX, docY);
      if (!local) return false;
      this.spot = {
        layerId,
        dabs: [],
        preview: [],
        last: { x: local.x, y: local.y },
        lastDoc: { x: docX, y: docY },
      };
      this.addSpotDab(local.x, local.y, local.scale, 1, { x: docX, y: docY }, 1);
      return true;
    }
    if (altKey) {
      // PS: Alt+click picks the sampling source; the NEXT drag paints
      // immediately with the offset it implies
      this.offset = null;
      this.sampleAt = { x: docX, y: docY };
      return true; // consumed: sampling
    }
    if (this.sampleAt) {
      // the drag right after sampling anchors the offset AND paints — a
      // separate "anchor click" would eat the first stroke (the old
      // behavior read as a broken tool)
      this.offset = { dx: this.sampleAt.x - docX, dy: this.sampleAt.y - docY };
      this.sampleAt = null;
    }
    if (!this.offset) {
      // no source yet: a plain click must NOT silently re-enter sampling —
      // tell the user what's missing instead
      this.onHint?.('仿制图章：先 Alt+点击 设置采样源');
      return true;
    }
    this.active = { layerId, display: new Map(), before: new Map(), touched: new Set() };
    this.stampAt(docX, docY, layerId, store, 1);
    this.lastDoc = { x: docX, y: docY };
    return true;
  }

  /** Sampling-mode indicator source (crosshair position in doc coords). */
  get samplingAt(): { x: number; y: number } | null {
    return this.sampleAt;
  }

  private sampleAt: { x: number; y: number } | null = null;

  /** Transient hint line for the status bar (sampling instructions). */
  onHint: ((text: string) => void) | null = null;

  private addSpotDab(lx: number, ly: number, scale: number, pressure: number, doc?: { x: number; y: number }, docScale = 1): void {
    if (!this.spot) return;
    const r = (this.state.size / 2) * scale;
    const a = Math.max(0.05, Math.min(1, pressure * Math.max(0.05, this.state.opacity)));
    this.spot.dabs.push({ x: lx, y: ly, r, a });
    if (doc) this.spot.preview.push({ x: doc.x, y: doc.y, r: r / (docScale || 1) });
  }

  pointerMove(docX: number, docY: number, pressure = 1): void {
    if (this.spot) {
      const local = this.doc.docToLocal(this.spot.layerId, docX, docY);
      if (local) {
        const from = this.spot.last ?? { x: local.x, y: local.y };
        const dist = Math.hypot(local.x - from.x, local.y - from.y);
        const spacing = Math.max(1, this.state.size * 0.15 * local.scale);
        const steps = Math.max(1, Math.ceil(dist / spacing));
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          this.addSpotDab(
            from.x + (local.x - from.x) * t, from.y + (local.y - from.y) * t, local.scale, pressure,
            { x: docX + (docX - (this.spot.lastDoc?.x ?? docX)) * (t - 1), y: docY + (docY - (this.spot.lastDoc?.y ?? docY)) * (t - 1) },
            local.scale,
          );
        }
        this.spot.last = { x: local.x, y: local.y };
        this.spot.lastDoc = { x: docX, y: docY };
      }
      return;
    }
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
    if (this.spot) {
      this.finishSpotHeal();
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
        this.doc.pushPaintHistory(layerId, this.tool === 'heal' ? '修复' : '仿制图章', before, after, [...touched]);
      }
    }
    this.active = null;
    this.lastDoc = null;
    this.doc.endStrokeVisual(layerId, 'pixels');
  }

  cancel(): void {
    if (this.spot) {
      this.spot = null;
      return;
    }
    if (!this.active) return;
    this.doc.endStrokeVisual(this.active.layerId, 'pixels');
    this.active = null;
    this.lastDoc = null;
  }

  /** The spot-heal commit: coverage from the dabs, the hole filled by the
   *  stroke's mode — Content-Aware (multi-scale PatchMatch, falling back to
   *  a smooth fill when there is no image around to rebuild from), Create
   *  Texture or Proximity Match (heal.ts) — blended back through the dabs'
   *  feathered coverage. */
  private finishSpotHeal(): void {
    const stroke = this.spot;
    this.spot = null;
    if (!stroke || stroke.dabs.length === 0) return;
    const store = this.doc.getRaster(stroke.layerId);
    if (!store) return;
    const W = store.width;
    const H = store.height;
    // stroke bounds in layer px
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const d of stroke.dabs) {
      x0 = Math.min(x0, d.x - d.r);
      y0 = Math.min(y0, d.y - d.r);
      x1 = Math.max(x1, d.x + d.r);
      y1 = Math.max(y1, d.y + d.r);
    }
    x0 = Math.max(0, Math.floor(x0) - 2);
    y0 = Math.max(0, Math.floor(y0) - 2);
    x1 = Math.min(W, Math.ceil(x1) + 2);
    y1 = Math.min(H, Math.ceil(y1) + 2);
    if (x1 <= x0 || y1 <= y0) return;
    const bw = x1 - x0;
    const bh = y1 - y0;

    // feathered coverage (max over dabs) + the fill hole (its solid core)
    const cov = new Float32Array(bw * bh);
    const hardness = this.state.hardness;
    for (const d of stroke.dabs) {
      const core = hardness * d.r;
      const rx0 = Math.max(0, Math.floor(d.x - d.r - x0));
      const rx1 = Math.min(bw, Math.ceil(d.x + d.r - x0));
      const ry0 = Math.max(0, Math.floor(d.y - d.r - y0));
      const ry1 = Math.min(bh, Math.ceil(d.y + d.r - y0));
      for (let py = ry0; py < ry1; py++) {
        for (let px = rx0; px < rx1; px++) {
          const dist = Math.hypot(px + x0 + 0.5 - d.x, py + y0 + 0.5 - d.y);
          if (dist >= d.r) continue;
          const f = dist <= core ? 1 : 1 - (dist - core) / Math.max(d.r - core, 0.5);
          const a = f * d.a;
          const i = py * bw + px;
          if (a > cov[i]) cov[i] = a;
        }
      }
    }

    // full-layer buffer: fill the hole, keep the original for blending
    const buf = new Uint8ClampedArray(W * H * 4);
    store.exportTo(buf, W);
    const orig = new Uint8ClampedArray(buf);
    const covByte = new Uint8Array(W * H); // heal.ts works on the whole layer
    const hole = new Uint8Array(W * H);
    let any = false;
    for (let py = 0; py < bh; py++) {
      for (let px = 0; px < bw; px++) {
        const v = cov[py * bw + px];
        const i = (py + y0) * W + (px + x0);
        covByte[i] = Math.round(Math.min(1, v) * 255);
        if (v > 0.4) {
          hole[i] = 255;
          any = true;
        }
      }
    }
    if (!any) return;

    let healed: Uint8ClampedArray | null = null; // straight RGBA
    let healedPremultiplied = false;
    if (this.spotMode === 0) {
      const filled = new Uint8ClampedArray(buf);
      if (patchFill(filled, W, H, hole)) healed = filled;
    }
    if (!healed) {
      // Create Texture / Proximity Match — and Content-Aware's fallback when
      // its fill had no image around to rebuild from. heal.ts is
      // premultiplied; the stroke's opacity is already in the coverage.
      const prem = new Uint8ClampedArray(W * H * 4);
      for (let i = 0, n = W * H; i < n; i++) {
        const a = buf[i * 4 + 3] / 255;
        prem[i * 4] = buf[i * 4] * a;
        prem[i * 4 + 1] = buf[i * 4 + 1] * a;
        prem[i * 4 + 2] = buf[i * 4 + 2] * a;
        prem[i * 4 + 3] = buf[i * 4 + 3];
      }
      if (!spotHeal(prem, covByte, W, H, 1, this.spotMode, (Math.random() * 0x100000000) >>> 0)) return;
      healed = prem;
      healedPremultiplied = true;
    }

    // write the healed pixels back through the feathered coverage
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const touched: string[] = [];
    for (const [tx, ty] of tileCoordsFor(x0, y0, x1, y1)) {
      if (tx < 0 || ty < 0 || tx * TILE >= W || ty * TILE >= H) continue;
      const key = tileKey(tx, ty);
      before.set(key, store.peek(tx, ty)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
      const dest = store.peek(tx, ty)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4);
      for (let py = Math.max(0, y0 - ty * TILE); py < Math.min(TILE, y1 - ty * TILE); py++) {
        for (let px = Math.max(0, x0 - tx * TILE); px < Math.min(TILE, x1 - tx * TILE); px++) {
          const w = cov[(py + ty * TILE - y0) * bw + (px + tx * TILE - x0)];
          if (w <= 0.004) continue;
          const i = ((py + ty * TILE) * W + (px + tx * TILE)) * 4;
          const di = (py * TILE + px) * 4;
          const ha = healed[i + 3];
          for (let c = 0; c < 3; c++) {
            // heal.ts's result is premultiplied; unpremultiply it back
            const hv = healedPremultiplied ? (ha > 0 ? Math.min(255, healed[i + c] * 255 / ha) : 0) : healed[i + c];
            dest[di + c] = orig[i + c] + (hv - orig[i + c]) * w;
          }
          dest[di + 3] = orig[i + 3] + (healed[i + 3] - orig[i + 3]) * w;
        }
      }
      store.tiles.set(key, dest);
      after.set(key, dest);
      touched.push(key);
    }
    if (touched.length) {
      this.doc.pushPaintHistory(stroke.layerId, '斑点修复', before, after, touched);
      // the raster changed silently above — mark the tiles dirty and run the
      // end-of-stroke invalidation, or the healed pixels only appear at the
      // NEXT unrelated redraw (the preview ring lifts at the same moment, so
      // the fix looks like it did nothing). strokeTilesUpdated would pin its
      // `display` as strokeDisplay forever, shadowing later undo restores.
      const p = this.doc.paintedLayer(stroke.layerId);
      if (p) for (const key of touched) p.dirtyTiles.add(key);
      this.doc.endStrokeVisual(stroke.layerId);
    }
  }
}
