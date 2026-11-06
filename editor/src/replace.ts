/**
 * Color Replacement tool (Shift+B family) and Background Eraser (Shift+E) —
 * the shared kernels' interactive fronts (src/paint/replace.ts,
 * src/paint/erase.ts): strokes recolour pixels matching the sample through
 * Hue/Saturation/Color/Luminosity against the foreground colour, or — as the
 * background eraser — erase them through the tolerance falloff (the edge
 * preservation). Works layer-local like the convolution brushes; matching
 * samples the PRE-STROKE snapshot so earlier dabs of the same stroke still
 * match.
 */
import { tileCoordsFor, tileKey, TILE } from '../../src/paint/tiles.js';
import { replaceStamp, type ReplaceSettings, type ReplaceStroke } from '../../src/paint/replace.js';
import { eraseStamp, type EraseSettings, type EraseStroke } from '../../src/paint/erase.js';
import type { DocumentModel } from './document.js';
import type { Selection } from './selection.js';

interface ActiveStroke {
  layerId: string;
  st: ReplaceStroke | EraseStroke;
  erase: boolean;
  display: Map<string, Uint8ClampedArray>;
  before: Map<string, Uint8ClampedArray>;
  touched: Set<string>;
  last: { x: number; y: number } | null;
}

export class ReplaceTool {
  /** options-bar settings (mirrors the op params); colour comes from fg */
  settings: Omit<ReplaceSettings, 'color' | 'background'> = {
    mode: 'color',
    sampling: 'continuous',
    limits: 'contiguous',
    tolerance: 0.3,
    antiAlias: true,
  };
  /** the background eraser keeps its own options (PS's per-tool defaults:
   *  tolerance 50, no find-edges, Protect Foreground Color off) */
  eraseSettings: Omit<EraseSettings, 'color' | 'background'> = {
    sampling: 'continuous',
    limits: 'contiguous',
    tolerance: 0.5,
    antiAlias: true,
    protectForeground: false,
  };
  /** 'replace' = 颜色替换, 'erase' = 背景橡皮擦 (set by the active tool) */
  mode: 'replace' | 'erase' = 'replace';
  private active: ActiveStroke | null = null;

  constructor(
    private readonly doc: DocumentModel,
    private readonly selection: Selection,
    private readonly state: { size: number; hardness: number; opacity: number; fg: [number, number, number]; bg: [number, number, number] },
  ) {}

  pointerDown(docX: number, docY: number, layerId: string | null): boolean {
    if (!layerId || this.active) return false;
    const store = this.doc.getRaster(layerId);
    const local = this.doc.docToLocal(layerId, docX, docY);
    if (!store || !local) return false;
    const W = store.width;
    const H = store.height;
    const pre = new Uint8ClampedArray(W * H * 4);
    store.exportTo(pre, W);
    // the selection remapped layer-local — localSelectionFor's math (each
    // local pixel centre maps to doc space and samples the selection mask)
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
    const erase = this.mode === 'erase';
    this.active = {
      layerId,
      erase,
      st: erase ? {
        settings: {
          ...this.eraseSettings,
          color: this.state.fg,
          background: this.state.bg,
        },
        pre,
        preW: W,
        once: null,
        radius: (this.state.size / 2) * local.scale,
        hardness: this.state.hardness,
        alphaScale: 1,
        selLocal,
      } : {
        settings: {
          ...this.settings,
          color: this.state.fg,
          background: this.state.bg,
        },
        pre,
        preW: W,
        once: null,
        radius: (this.state.size / 2) * local.scale,
        hardness: this.state.hardness,
        alphaScale: 1,
        selLocal,
      },
      display: new Map(),
      before: new Map(),
      touched: new Set(),
      last: { x: local.x, y: local.y },
    };
    this.stampAt(local.x, local.y);
    this.flush(true);
    return true;
  }

  pointerMove(docX: number, docY: number, pressure = 1): void {
    if (!this.active) return;
    const local = this.doc.docToLocal(this.active.layerId, docX, docY);
    if (!local) return;
    const a = this.active;
    a.st.alphaScale = pressure * this.state.opacity;
    const from = a.last ?? { x: local.x, y: local.y };
    const dist = Math.hypot(local.x - from.x, local.y - from.y);
    const spacing = Math.max(1, (2 * a.st.radius) * 0.15);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this.stampAt(from.x + (local.x - from.x) * t, from.y + (local.y - from.y) * t);
    }
    a.last = { x: local.x, y: local.y };
    this.flush(false);
  }

  pointerUp(): void {
    if (!this.active) return;
    const { layerId, before, display, touched } = this.active;
    const wasErase = this.active.erase;
    const store = this.doc.getRaster(layerId);
    if (store) {
      const after = new Map<string, Uint8ClampedArray>();
      for (const key of touched) {
        const tile = display.get(key)!;
        store.tiles.set(key, tile);
        after.set(key, tile);
      }
      if (touched.size) {
        this.doc.pushPaintHistory(layerId, wasErase ? '背景橡皮擦' : '颜色替换', before, after, [...touched]);
      }
    }
    this.active = null;
    this.doc.endStrokeVisual(layerId, 'pixels');
  }

  cancel(): void {
    if (!this.active) return;
    this.doc.endStrokeVisual(this.active.layerId, 'pixels');
    this.active = null;
  }

  private stampAt(lx: number, ly: number): void {
    const a = this.active;
    if (!a) return;
    const store = this.doc.getRaster(a.layerId)!;
    // capture baselines before the stamp mutates anything
    for (const [tx, ty] of tileCoordsFor(lx - a.st.radius, ly - a.st.radius, lx + a.st.radius, ly + a.st.radius)) {
      if (tx < 0 || ty < 0 || tx * TILE >= store.width || ty * TILE >= store.height) continue;
      const key = tileKey(tx, ty);
      if (!a.before.has(key)) a.before.set(key, store.peek(tx, ty)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
    }
    if (a.erase) {
      eraseStamp(store, a.st as EraseStroke, lx, ly);
    } else {
      replaceStamp(store, a.st as ReplaceStroke, lx, ly);
    }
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

  /** pushes touched tiles to the live compositor */
  private flush(initial: boolean): void {
    if (!this.active) return;
    this.doc.strokeTilesUpdated(this.active.layerId, [...this.active.touched], this.active.display, 'pixels');
    void initial;
  }
}
