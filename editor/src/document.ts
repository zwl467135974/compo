/**
 * The editor's document model: a live manifest + loaded pixels, session-only
 * undo/redo over two history kinds (manifest snapshots and paint-tile
 * baselines), and the live compositor's cached composite. Pixels loaded from
 * PNGs stay read-only until a paint tool touches them — first paint
 * rasterizes the layer into tiles (bake-on-paint); save writes modified
 * pixels back to images/ BEFORE the manifest (the agent-write contract).
 */
import { compose, hasPixels, TreeRenderer, type ComposePlatform, type DrawableImage, type RenderRect } from '../../src/compose.js';
import { applyMergeDown, mergeDownSubset, planMergeDown } from '../../src/merge-down.js';
import { heldClips, relinkCopiedClipping, settleClipping, stackUnder } from '../../src/clip-stack.js';
import { alignOffset, distributeOffsets, ALIGN_LABELS, DISTRIBUTE_LABELS, type AlignKind, type DistributeKind, type Box } from './align.js';
import { RasterStore, TILE, tileCoordsFor, tileKey } from '../../src/paint/tiles.js';
import { STAMP_WHY, type HandPoint, type HandStroke } from '../../src/paint/hand-strokes.js';
import { localMappingOf, mapPoint, mapRectLocal, type LocalMapping } from '../../src/paint/selection-map.js';
import type { Layer, LayerShape, Manifest, DocPath, ShapeSubpath, ShapeStrokeSpec, PathAnchor } from '../../src/types.js';
import type { Backend, ProjectData, FileStat, ProjectStat } from './backend.js';
import { keepForSnapshots, loadSnapshots, type Snapshot } from './snapshots.js';
import { reconcile, sameRecord, type ReconcileResult, type Side } from './reconcile.js';
import { LiveCompositor, type PaintedLayer } from './live.js';
import { rasterizeTextToCanvas } from './text-tool.js';
import { rasterizeShapePixels, shapeSubpaths, strokeRoom } from './shape.js';
import { rasterizeSubpathsCoverage } from '../../src/paint/pathfill.js';
import { decodePng16, pngInfo, encodePng16 } from '../../src/png16.js';
import { readExr, writeExr } from '../../src/exr.js';
import { readHdr, writeHdr } from '../../src/hdr.js';
import { ditherQuantize, premultiply, srgbLinear, takePainted } from '../../src/deepcore.js';
import type { DeepAsset } from '../../src/deepcompose.js';
import { proofLookup, type ProofLookups } from '../../src/cmyk.js';

/** Loads a file's raw bytes from its data URL. */
async function dataUrlBytes(dataUrl: string): Promise<Uint8Array> {
  const blob = await (await fetch(dataUrl)).blob();
  return new Uint8Array(await blob.arrayBuffer());
}

/** Decodes deep container bytes (16-bit PNG / EXR / Radiance .hdr) to a
 *  straight sRGB float asset (EXR and .hdr arrive linear — encoded to
 *  extended sRGB here). */
async function decodeDeepAsset(bytes: Uint8Array, container: 'exr' | 'hdr' | 'png16'): Promise<DeepAsset> {
  if (container === 'exr' || container === 'hdr') {
    const { rgba, width, height } = container === 'exr' ? await readExr(bytes) : readHdr(bytes);
    const enc = new Float32Array(rgba.length);
    for (let i = 0; i < rgba.length; i++) {
      const v = rgba[i];
      const m = Math.abs(v);
      const e = m <= 0.0031308 ? m * 12.92 : 1.055 * Math.pow(m, 1 / 2.4) - 0.055;
      enc[i] = v < 0 ? -e : e;
    }
    return { width, height, rgba: enc };
  }
  const { rgba16, width, height } = await decodePng16(bytes);
  const rgba = new Float32Array(rgba16.length);
  for (let i = 0; i < rgba16.length; i++) rgba[i] = rgba16[i] / 65535;
  return { width, height, rgba };
}

/** Which deep container (if any) a project file is — its extension, or a
 *  16-bit PNG header when the extension says nothing. */
async function deepContainerOf(rel: string, bytes: () => Promise<Uint8Array>): Promise<'exr' | 'hdr' | 'png16' | null> {
  const lower = rel.toLowerCase();
  if (lower.endsWith('.exr')) return 'exr';
  if (lower.endsWith('.hdr')) return 'hdr';
  const info = pngInfo(await bytes());
  return info && info.bitDepth === 16 ? 'png16' : null;
}

/** The dithered 8-bit view of a deep asset, as an editable canvas (the
 *  reference's "dithered copy" — every tool works on it unchanged). */
function ditheredViewCanvas(asset: DeepAsset): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = asset.width;
  cv.height = asset.height;
  const id = new ImageData(asset.width, asset.height);
  id.data.set(ditherQuantize(premultiply(asset.rgba), asset.width, asset.height));
  cv.getContext('2d')!.putImageData(id, 0, 0);
  return cv as unknown as HTMLCanvasElement;
}

/* The browser platform: canvas elements satisfy the core's structural Canvas2D
 * dialect at runtime; the cast covers the type-level getContext-nullability
 * difference. First getContext call opts into readback-optimized storage
 * (compose does several getImageData passes per adjustment layer). */
const browserPlatform: ComposePlatform = {
  createCanvas(width: number, height: number) {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    c.getContext('2d');
    return c as unknown as ReturnType<ComposePlatform['createCanvas']>;
  },
};

const HISTORY_LIMIT = 100;

/** A decoded bitmap as a PNG data URL — how a cached layer goes back onto
 *  disk when an external write to it is rejected. */
function bitmapDataUrl(img: DrawableImage): string | null {
  const cv = document.createElement('canvas');
  cv.width = img.width;
  cv.height = img.height;
  const cx = cv.getContext('2d');
  if (!cx) return null;
  cx.drawImage(img as CanvasImageSource, 0, 0);
  return cv.toDataURL('image/png');
}

/** Raw file bytes in the data URL form the deep loaders take. */
function bytesDataUrl(bytes: Uint8Array, rel: string): string {
  const mime = /\.(exr|hdr)$/i.test(rel) ? 'application/octet-stream' : 'image/png';
  return `data:${mime};base64,${toBase64(bytes)}`;
}

async function loadBitmap(dataUrl: string): Promise<DrawableImage> {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A file another hand rewrote under the open document, with what the cache
 *  held on each side of the adoption — undo puts the pixels back, not just
 *  the manifest. `null`: never decoded here, so nothing to put back. */
export interface SyncFile {
  rel: string;
  before: DrawableImage | null;
  after: DrawableImage | null;
  /** the file's exact bytes on each side, when they were in hand (deep containers) */
  beforeUrl: string | null;
  afterUrl: string | null;
}

/** a session paint store the owner gave up to the other hand's pixels —
 *  kept by the entry, so that undo brings it back */
export interface DroppedPaint {
  id: string;
  mask: boolean;
  layer: PaintedLayer;
}

export type HistoryEntry =
  | { type: 'manifest'; label: string; before: string; after: string }
  | { type: 'sync'; label: string; before: string; after: string; files: SyncFile[]; dropped: DroppedPaint[] }
  | {
      type: 'paint';
      label: string;
      layerId: string;
      before: Map<string, Uint8ClampedArray>;
      after: Map<string, Uint8ClampedArray>;
      keys: string[];
      /** true when the tiles belong to the layer's mask raster */
      mask?: boolean;
      /** the session stroke records this entry committed (their ids in the
       *  paint state's strokeRecords) — undo/redo flips them through
       *  `onStrokeFlip`, so the data form tracks what is on the canvas */
      strokeSeqs?: number[];
    };

/** The document rect covered by a set of paint-tile keys. */
function tileBounds(keys: string[], W: number, H: number): RenderRect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const key of keys) {
    const [tx, ty] = key.split(',').map(Number);
    x0 = Math.min(x0, tx * TILE);
    y0 = Math.min(y0, ty * TILE);
    x1 = Math.max(x1, (tx + 1) * TILE);
    y1 = Math.max(y1, (ty + 1) * TILE);
  }
  const x = Math.max(0, x0);
  const y = Math.max(0, y0);
  return { x, y, w: Math.max(0, Math.min(W, x1) - x), h: Math.max(0, Math.min(H, y1) - y) };
}

/** An effect whose mark reaches past the layer's own box — a drop shadow, an
 *  outer glow, a stroke not on the inside: a change inside the box moves the
 *  composite outside it, and no rect around the change holds it. */
function effectSpills(layer: Layer): boolean {
  const fx = layer.effects;
  if (!fx) return false;
  if (fx.shadow && fx.shadow.enabled !== false) return true;
  if (fx.outerGlow && fx.outerGlow.enabled !== false) return true;
  return !!(fx.stroke && fx.stroke.enabled !== false && !fx.stroke.inside && fx.stroke.position !== 'inside');
}

/** V5b crisp-pass qualification, walked TOP-DOWN so each layer sees what
 *  paints above it: a shape layer may be re-rasterized at screen resolution
 *  over the composite when nothing above overlaps it (any overlapping layer,
 *  or any adjustment anywhere above, changes what its pixels land on) and it
 *  composites plainly — own shape geometry, no effects/mask/clip/blend, not
 *  painted on. Returns id -> effective (own × group-inherited) opacity. */
function crispCandidates(manifest: Manifest, painted: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  const kids = new Map<string | null, Layer[]>();
  for (const l of manifest.layers) {
    const key = l.parentId ?? null;
    const arr = kids.get(key) ?? [];
    arr.push(l);
    kids.set(key, arr);
  }
  let adjAbove = false;
  const above: Array<{ x: number; y: number; w: number; h: number }> = [];
  const overlap = (r: { x: number; y: number; w: number; h: number }): boolean =>
    above.some((a) => r.x < a.x + a.w + 1 && r.x + r.w + 1 > a.x && r.y < a.y + a.h + 1 && r.y + r.h + 1 > a.y);
  const walk = (parent: string | null, inherited: number): void => {
    for (const l of [...(kids.get(parent) ?? [])].reverse()) { // top first
      if (l.visible === false) continue;
      if (l.kind === 'adjustment') { adjAbove = true; continue; }
      if (l.isGroup) { walk(l.id, inherited * (l.opacity ?? 1)); continue; }
      if (l.kind !== 'image') continue;
      const t = l.transform;
      const rect = t ? { x: t.x ?? 0, y: t.y ?? 0, w: t.width ?? 0, h: t.height ?? 0 } : null;
      if (rect && rect.w > 0 && rect.h > 0) {
        const plain = !adjAbove
          && !!l.shape && !!l.imageFile
          && !l.effects && !l.mask && !l.clipTo && !l.maskSourceId && !l.animation
          && (l.blendMode === undefined || l.blendMode === 'normal')
          && !painted.has(l.id)
          && !overlap(rect);
        if (plain) out.set(l.id, (l.opacity ?? 1) * inherited);
        above.push(rect); // it occludes everything below, qualified or not
      }
    }
  };
  walk(null, 1);
  return out;
}

export class DocumentModel {
  dir: string | null = null;
  manifest: Manifest | null = null;
  assets = new Map<string, DrawableImage>();
  /** raw data URLs, kept so save-as can rewrite every referenced file */
  dataUrls = new Map<string, string>();
  /** deep layer planes (16-bit PNG / EXR sources), straight sRGB float */
  deepAssets = new Map<string, DeepAsset>();
  /** their dithered 8-bit base copies — paint merges diff against these */
  deepBases = new Map<string, Uint8ClampedArray>();
  /** layers with baked-in paint pixels, keyed by layer id */
  painted = new Map<string, PaintedLayer>();
  composite: HTMLCanvasElement | null = null;
  /** soft proof (View › CMYK): when set, the viewport shows the composite
   *  printed through this profile instead of its own colors */
  proof: { name: string; lookups: ProofLookups; proofsColors: boolean; warnsGamut: boolean } | null = null;
  private compositeProof: HTMLCanvasElement | null = null;
  activeLayerId: string | null = null;
  dirty = false;
  readonly live: LiveCompositor;

  private past: HistoryEntry[] = [];

  /** The project's history snapshots (the iteration list's 3.10), newest
   *  first; null until snapshots.ts reads the index. See that file. */
  snapshots: Snapshot[] | null = null;

  /** Copy-on-write for the history snapshots. Every write of a project file
   *  goes through a backend wrapped to call this first (withOverwriteGuard),
   *  so a snapshot that still shows the file's current bytes keeps them
   *  before they are replaced — wherever the write came from. The index is
   *  read on the first write of a document load: it used to be read only
   *  when the history dialog took or restored a snapshot, so a project
   *  opened with snapshots on disk went unprotected until then. */
  async beforeOverwrite(rel: string): Promise<void> {
    if (!this.dir) return;
    if (this.snapshots === null) await loadSnapshots(this);
    if (!this.snapshots?.length) return;
    await keepForSnapshots(this, rel);
  }

  listProjectFolder(rel: string): Promise<string[]> {
    return this.dir ? this.backend.listProjectDir(this.dir, rel).catch(() => []) : Promise.resolve([]);
  }

  deleteProjectPath(rel: string): Promise<void> {
    return this.dir ? this.backend.deleteProjectPath(this.dir, rel) : Promise.resolve();
  }

  copyProjectFile(src: string, dst: string): Promise<void> {
    return this.dir ? this.backend.copyImage(this.dir, src, dst) : Promise.resolve();
  }

  /** The manifest written to disk as given — a snapshot's, when it is restored */
  writeManifestJson(json: string): Promise<void> {
    return this.dir ? this.backend.writeManifest(this.dir, json) : Promise.resolve();
  }

  projectFileStats(): Promise<Record<string, FileStat>> {
    return this.dir ? this.backend.statProject(this.dir).then((s) => s?.files ?? {}) : Promise.resolve({});
  }

  /** A small project file as UTF-8 — a snapshot's own records. Null when it
   *  is not there or cannot be read. */
  async readProjectText(rel: string): Promise<string | null> {
    if (!this.dir) return null;
    try {
      return new TextDecoder().decode(await this.backend.readProjectImage(this.dir, rel));
    } catch {
      return null;
    }
  }

  /** A small project file written as UTF-8. The backends carry bytes, so the
   *  text rides their image write as an octet-stream data URL. */
  async writeProjectText(rel: string, text: string): Promise<void> {
    if (!this.dir) return;
    await this.backend.writeImage(this.dir, rel, `data:application/octet-stream;base64,${toBase64(new TextEncoder().encode(text))}`);
  }

  /** History panel surface: labels of the undo stack (oldest first) and the
   *  redo stack (newest first), plus the current position marker. */
  historyLabels(): { past: string[]; future: string[] } {
    return {
      past: this.past.map((e) => e.label),
      future: this.future.map((e) => e.label),
    };
  }

  /** Jump to a past-stack position (0 = the oldest entry's state AFTER it
   *  was applied). Walks undo/redo — entries carry their own before/after,
   *  so a walk lands exactly. */
  jumpToPast(steps: number): void {
    while (this.pastCount > steps) { if (!this.undo()) return; }
    while (this.pastCount < steps) { if (!this.redo()) return; }
  }

  /** Per-tab session stash (audit ✗54): the undo stacks travel with the
   *  tab — PS keeps per-document history across view switches. Entries are
   *  self-contained (manifest snapshots / raster tile maps keyed by
   *  layerId), so they survive the reload. */
  exportHistory(): { past: HistoryEntry[]; future: HistoryEntry[] } {
    return { past: this.past, future: this.future };
  }

  restoreHistory(h: { past: HistoryEntry[]; future: HistoryEntry[] }): void {
    this.past = h.past;
    this.future = h.future;
  }

  /** Text layers re-render their glyphs at the transformed box's
   *  resolution after a free-transform commit — scaling re-renders crisp
   *  type instead of resampling the baked PNG into blur. The re-render is
   *  its own undo step (imageFile swap) so 改稿 walks back cleanly. */
  async rerasterizeTextAt(layerId: string, from: { x: number; y: number; width: number; height: number }): Promise<void> {
    const layer = this.layers.find((l) => l.id === layerId);
    const t = layer?.transform;
    if (!layer?.text || !t || !this.dir) return;
    const sx = (t.width ?? from.width) / (from.width || 1);
    const sy = (t.height ?? from.height) / (from.height || 1);
    const scale = Math.max(Math.abs(sx), Math.abs(sy), 0.05);
    // per-run styling survives the scale (rasterizeTextToCanvas re-reads runs);
    // the paragraph box and tracking live in doc px — scale them with it, or
    // the re-render would wrap at the OLD box width
    const prev = layer.text;
    const spec = {
      ...prev,
      size: Math.max(4, Math.round(prev.size * scale)),
      ...(prev.boxW ? { boxW: Math.max(8, Math.round(prev.boxW * scale)) } : {}),
      ...(prev.boxH ? { boxH: Math.max(8, Math.round(prev.boxH * scale)) } : {}),
      ...(prev.letterSpacing !== undefined && prev.letterSpacing !== null ? { letterSpacing: prev.letterSpacing * scale } : {}),
      ...(prev.path ? { path: prev.path.map((p) => ({ x: p.x * sx, y: p.y * sy })) } : {}),
    };
    const boxW = Math.max(1, Math.round(t.width ?? from.width));
    const boxH = Math.max(1, Math.round(t.height ?? from.height));
    const originX = ((layer.text.originX ?? 32) - (t.x ?? 0));
    const originY = ((layer.text.originY ?? 32) - (t.y ?? 0));
    const cv = rasterizeTextToCanvas({ ...spec, originX, originY }, boxW, boxH, { x: originX, y: originY });
    const dataUrl = cv.toDataURL('image/png');
    const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-t`).slice(0, 8);
    const rel = `images/${layerId}.${id}.png`;
    await this.backendWriteImage(rel, dataUrl);
    this.dataUrls.set(rel, dataUrl);
    this.installAsset(rel, await loadBitmap(dataUrl));
    const label = layer.text.content.slice(0, 8);
    this.withUndo(`文字重排 ${label}`, (m) => {
      const target = m.layers.find((l) => l.id === layerId);
      if (!target) return;
      target.imageFile = rel;
      if (target.text) target.text = spec;
    });
    this.live.invalidateLayer(layerId);
    this.recompose();
  }

  /** Shape layers re-render their geometry at the transformed box's
   *  resolution after a free-transform commit — scaling re-renders crisp
   *  edges instead of resampling the baked PNG into blur (same contract as
   *  rerasterizeTextAt: new imageFile, own undo step). */
  async rerasterizeShapeAt(layerId: string, from: { x: number; y: number; width: number; height: number }): Promise<void> {
    const layer = this.layers.find((l) => l.id === layerId);
    const t = layer?.transform;
    if (!layer?.shape || !t || !this.dir) return;
    const w = Math.max(1, Math.round(t.width ?? from.width));
    const h = Math.max(1, Math.round(t.height ?? from.height));
    await this.reRasterShapeLayer(layerId, { w, h, fromW: from.width, fromH: from.height, label: `形状重排 ${layer.name ?? layer.id}`.slice(0, 24) });
  }

  /** Re-renders a shape layer's geometry at (w,h) with optional styling
   *  overrides, writing a NEW imageFile — rasters are immutable, so undo
   *  walks each edit back cleanly. Shared by the shape-edit dialog (color /
   *  size / radius) and the post-transform re-raster. `fromW/H` is the
   *  previous raster size when it differs from x1/y1 (lines keep segment
   * endpoints there). `before` overrides the undo snapshot — callers that
   * mutate the shape BEFORE calling (anchor edits) must pass the pre-edit
   * snapshot or undo would restore the already-mutated state. */
  async reRasterShapeLayer(layerId: string, opts: { w: number; h: number; fromW?: number; fromH?: number; color?: [number, number, number]; radius?: number; smooth?: boolean; lineWidth?: number; lineStyle?: 'solid' | 'dashed' | 'dotted'; lineCap?: 'butt' | 'round' | 'square'; label?: string; before?: string; replace?: LayerShape; origin?: { x: number; y: number }; stroke?: ShapeStrokeSpec | null; alignEdges?: boolean }): Promise<void> {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer?.shape || !this.dir) return;
    const prev = layer.shape;
    // the flag alone (`alignEdges`, the options bar's 对齐边缘): the raster
    // keeps its own size — the asset's, once loaded — and the geometry its frame
    const asset = opts.alignEdges === undefined ? undefined : this.assets.get(layer.imageFile ?? '');
    const w = Math.max(1, Math.round(opts.alignEdges === undefined ? opts.w : asset?.width ?? layer.transform?.width ?? prev.x1));
    const h = Math.max(1, Math.round(opts.alignEdges === undefined ? opts.h : asset?.height ?? layer.transform?.height ?? prev.y1));
    // a wholesale geometry swap (the pen's boolean merge) arrives already in
    // the new local frame — no rescale, just the raster + box move
    let shape: typeof prev;
    if (opts.alignEdges !== undefined) {
      // only the flag changes: nothing below is rescaled or padded, so the box keeps its place
      const rest: LayerShape = { ...prev };
      delete rest.alignEdges;
      shape = opts.alignEdges ? { ...rest, alignEdges: true } : rest;
    } else if (opts.replace) {
      shape = { ...opts.replace };
    } else {
      // vertices/segment live in the old raster's local space — rescale into
      // the new box so the geometry follows the size change
      const sx = w / (opts.fromW ?? (prev.x1 || 1));
      const sy = h / (opts.fromH ?? (prev.y1 || 1));
      shape = {
        ...prev, x1: w, y1: h,
        ...(opts.color ? { color: opts.color } : {}),
        ...(opts.radius !== undefined ? { radius: opts.radius } : {}),
        ...(opts.smooth !== undefined ? { smooth: opts.smooth } : {}),
        // the stroke width lives in local px — scale it with the box, or a
        // widened line would re-render at the OLD width
        ...(prev.lineWidth !== undefined ? { lineWidth: Math.max(1, prev.lineWidth * (w / (opts.fromW ?? (prev.x1 || w)))) } : {}),
        ...(opts.lineWidth !== undefined ? { lineWidth: opts.lineWidth } : {}),
        ...(opts.lineStyle !== undefined ? { lineStyle: opts.lineStyle } : {}),
        ...(opts.lineCap !== undefined ? { lineCap: opts.lineCap } : {}),
        // the shape stroke lives in local px — scale with the box, or the
        // widened shape would re-stroke at the OLD width
        ...(prev.stroke ? { stroke: { ...prev.stroke, width: Math.max(1, prev.stroke.width * (w / (opts.fromW ?? (prev.x1 || w)))) } } : {}),
        ...(opts.stroke !== undefined ? { stroke: opts.stroke ?? undefined } : {}),
      };
      if (shape.kind === 'path' && shape.points) {
        shape.points = shape.points.map((p) => ({
          x: p.x * sx, y: p.y * sy,
          ...(p.h1 ? { h1: { x: p.h1.x * sx, y: p.h1.y * sy } } : {}),
          ...(p.h2 ? { h2: { x: p.h2.x * sx, y: p.h2.y * sy } } : {}),
        }));
      }
      if (shape.kind === 'path' && shape.subpaths) {
        shape.subpaths = shape.subpaths.map((s) => ({
          op: s.op,
          points: s.points.map((p) => ({
            x: p.x * sx, y: p.y * sy,
            ...(p.h1 ? { h1: { x: p.h1.x * sx, y: p.h1.y * sy } } : {}),
            ...(p.h2 ? { h2: { x: p.h2.x * sx, y: p.h2.y * sy } } : {}),
          })),
        }));
      }
      if (shape.kind === 'line') {
        shape.x0 *= sx; shape.y0 *= sy; shape.x1 *= sx; shape.y1 *= sy;
      }
    }
    // a stroke that leaves the geometry (centre/outside) needs room outside
    // it: the raster is given what it lacks on each side and the geometry
    // moves in by as much. What it already has counts, so a re-raster at the
    // same size leaves the raster and the box where they were — until
    // 2026-12-09 half a stroke width was added on every pass, and each OK of
    // the shape dialog and each committed transform grew the layer and moved
    // its box out
    const room = opts.alignEdges === undefined && shape.kind === 'path' && shape.stroke && (shape.stroke.align ?? 'center') !== 'inside'
      ? strokeRoom(shape, w, h) : null;
    const padX = room?.left ?? 0;
    const padY = room?.top ?? 0;
    const pw = w + (room ? room.left + room.right : 0);
    const ph = h + (room ? room.top + room.bottom : 0);
    if (room && (padX || padY)) {
      const off = (p: PathAnchor): PathAnchor => ({
        x: p.x + padX, y: p.y + padY,
        ...(p.h1 ? { h1: { x: p.h1.x + padX, y: p.h1.y + padY } } : {}),
        ...(p.h2 ? { h2: { x: p.h2.x + padX, y: p.h2.y + padY } } : {}),
      });
      if (shape.points) shape.points = shape.points.map(off);
      if (shape.subpaths) shape.subpaths = shape.subpaths.map((s) => ({ op: s.op, points: s.points.map(off) }));
      shape.x0 += padX; shape.y0 += padY; shape.x1 = pw; shape.y1 = ph;
    }
    const cv = document.createElement('canvas');
    cv.width = pw;
    cv.height = ph;
    const idata = cv.getContext('2d')!.createImageData(pw, ph);
    rasterizeShapePixels(idata.data, pw, ph, shape);
    cv.getContext('2d')!.putImageData(idata, 0, 0);
    const dataUrl = cv.toDataURL('image/png');
    const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-t`).slice(0, 8);
    const rel = `images/${layerId}.${id}.png`;
    await this.backendWriteImage(rel, dataUrl);
    this.dataUrls.set(rel, dataUrl);
    this.installAsset(rel, await loadBitmap(dataUrl));
    const before = opts.before ?? this.snapshot();
    const apply = (): void => {
      const target = this.manifest!.layers.find((l) => l.id === layerId);
      if (!target) return;
      target.imageFile = rel;
      target.shape = shape;
      if (target.transform) target.transform = { ...target.transform, width: pw, height: ph };
      // the wider raster keeps the geometry at the same doc position
      if ((padX || padY) && target.transform) target.transform = { ...target.transform, x: (target.transform.x ?? 0) - padX, y: (target.transform.y ?? 0) - padY };
      if (opts.origin && target.transform) target.transform = { ...target.transform, x: opts.origin.x - padX, y: opts.origin.y - padY };
      // subpaths are the v10 form — first use bumps the file (readers ≤9 reject loudly)
      if (shape.subpaths && (this.manifest!.version as number) < 10) this.manifest!.version = 10;
    };
    apply();
    this.pushManifestHistory(before, opts.label ?? '编辑形状');
    this.live.invalidateLayer(layerId);
    this.recompose();
  }
  /** Align Edges ticked on or off on a shape layer: re-rendered under the
   *  flag in the raster it has — the same size, the same place — one undo step. */
  setShapeAlignEdges(layerId: string, on: boolean): Promise<void> {
    return this.reRasterShapeLayer(layerId, { w: 0, h: 0, alignEdges: on, label: '对齐边缘' });
  }
  private future: HistoryEntry[] = [];
  private acc: HTMLCanvasElement | null = null;

  lastLabel = '';

  /** Optional status-bar hook for non-fatal refusals (merge-down etc.) */
  onStatusHint: ((text: string) => void) | null = null;
  /** animation playhead per layer id (v7 GIF timelines) — transient, never
   *  in the manifest: plain renders stay on the still frame */
  animFrames = new Map<string, number>();

  constructor(
    private readonly backend: Backend,
    private readonly onChange: () => void,
  ) {
    this.live = new LiveCompositor(browserPlatform, () => ({
      manifest: this.manifest!,
      assets: this.assets,
      painted: this.painted,
      deepAssets: this.deepAssets,
      deepBases: this.deepBases,
      animFrames: this.animFrames,
    }));
    this.live.provideMasks(
      () => this.paintedMaskLayers,
      (file) => {
        for (const layer of this.layers) {
          if (layer.mask?.file === file) return true;
          // a mask created this session but not yet saved
          if (file === `images/${layer.id}.mask.png`) return true;
        }
        return false;
      },
    );
  }

  async load(data: ProjectData): Promise<void> {
    const manifest = data.manifest as Manifest;
    this.dir = data.dir;
    this.manifest = manifest;
    this.assets.clear();
    this.dataUrls.clear();
    this.deepAssets.clear();
    this.deepBases.clear();
    this.painted.clear();
    this.selectedIds.clear();
    this.animFrames.clear();
    for (const [rel, dataUrl] of Object.entries(data.files)) {
      // 8-bit pixels stay on disk; ensureAssets() decodes the visible set
      if (await deepContainerOf(rel, () => dataUrlBytes(dataUrl))) await this.installDeep(rel, dataUrl);
    }
    this.activeLayerId = manifest.layers.at(-1)?.id ?? null;
    this.past = [];
    this.future = [];
    // the snapshots are read again on demand: another hand may have added one
    this.snapshots = null;
    // what arrived from disk (the person's own earlier save, or an agent's
    // write) is the baseline: anything not in it at save time was made here
    this.knownLayerIds = new Set(manifest.layers.map((l) => l.id));
    // the base the next external write is merged on, and what every file
    // looked like at that moment
    this.baseJson = JSON.stringify(manifest);
    this.fileStats = (await this.backend.statProject(data.dir).catch(() => null))?.files ?? {};
    this.dirty = false;
    this.acc = null;
    this.live.invalidateAll();
    // 8-bit pixels stay on disk: the lazy asset cache decodes what the
    // visible stack actually reads (deep assets keep their eager path —
    // their float planes have no on-demand equivalent)
    await this.ensureAssets();
    this.recompose();
  }

  // ---- lazy asset cache ----------------------------------------------------

  /** set while imported pixels are still being written to the project dir —
   *  saves and asset reads await it, so a manifest never references missing
   *  files and on-demand decodes never race the writer */
  pendingAssetWrites: Promise<unknown> | null = null;

  /** rel → last-use stamp; the eviction order. Assets only live here when
   *  something actually rendered them — the floor for a 1035-layer document
   *  whose visible stack is 32 layers is those 32 bitmaps, not all 867. */
  private assetLru = new Map<string, number>();
  private lruClock = 0;
  private assetFetches = new Map<string, Promise<void>>();
  /** rels whose decode failed — retried on every recompose they would only
   *  spin the progressive loop forever */
  /** rels whose decode failed, with attempt counts — a TRANSIENT failure
   *  (read raced a flush, bitmap-creation hiccup under memory pressure) must
   *  not blacklist the layer for the whole session, so each rel gets three
   *  tries before it is treated as genuinely undecodable. */
  private failedAssets = new Map<string, number>();
  private static ASSET_MAX_TRIES = 3;

  /** True when the rel has exhausted its decode retries. */
  private assetGaveUp(rel: string): boolean {
    return (this.failedAssets.get(rel) ?? 0) >= DocumentModel.ASSET_MAX_TRIES;
  }
  /** decoded-bitmap ceiling; above it the LRU drops what the current render
   *  does not need (the flatten memo re-renders those layers without their
   *  sources, so eviction costs nothing until the layer is edited) */
  private static ASSET_BUDGET = 768 * 1024 * 1024;

  /** Registers a decoded asset with a fresh LRU stamp. */
  installAsset(rel: string, img: DrawableImage): void {
    this.assets.set(rel, img);
    this.assetLru.set(rel, ++this.lruClock);
  }

  /** Rels the next render of the current manifest may read: every rendered
   *  layer's pixels/mask/pattern tile, plus clip bases and live-mask sources
   *  (flattened regardless of their own visibility), plus whatever the
   *  active selection's tools may touch. Painted layers resolve through the
   *  live paint view, not the raw files. */
  neededRels(): Set<string> {
    const rels = new Set<string>();
    if (!this.manifest) return rels;
    const byId = new Map(this.layers.map((l) => [l.id, l]));
    const rendered = (l: Layer): boolean => {
      if (l.visible === false) return false;
      const parent = l.parentId ? byId.get(l.parentId) : undefined;
      return parent ? rendered(parent) : true;
    };
    const addPixels = (l: Layer | undefined, depth: number): void => {
      if (depth > 64 || !l) return;
      if (this.painted.has(l.id) || this.paintedMasks.has(l.id)) return;
      if (l.kind === 'image' && l.imageFile) rels.add(l.imageFile);
      // animation frames: playback and export pick any of them
      if (l.kind === 'image' && l.animation) for (const f of l.animation.frames) rels.add(f.file);
      if (l.mask?.enabled) rels.add(l.mask.file);
      const pattern = l.effects?.patternOverlay;
      if (pattern && pattern.enabled !== false && pattern.patternFile) rels.add(pattern.patternFile);
      // dependency closure: clip bases and live-mask sources are flattened
      // through their own pixels even when they are hidden themselves
      if (l.clipTo) addPixels(byId.get(l.clipTo), depth + 1);
      if (l.maskSourceId) addPixels(byId.get(l.maskSourceId), depth + 1);
    };
    for (const l of this.layers) {
      if (rendered(l)) addPixels(l, 0);
    }
    for (const id of this.selectionIds()) addPixels(byId.get(id)!, 0);
    return rels;
  }

  /** Decodes every missing needed asset off the project dir (bounded
   *  parallelism; a rel that fails is logged once and not retried).
   *  Returns how many bitmaps were added. `all` covers every referenced
   *  file regardless of visibility (export-style consumers). */
  async ensureAssets(all = false): Promise<number> {
    if (!this.dir) return 0;
    // an in-flight import write owns the disk — read only complete files
    if (this.pendingAssetWrites) {
      try {
        await this.pendingAssetWrites;
      } catch {
        /* the import flow surfaces the write error itself */
      }
    }
    const wanted = all
      ? new Set(this.layers.flatMap((l) => {
          const out: string[] = [];
          if (l.kind === 'image' && l.imageFile) out.push(l.imageFile);
          if (l.mask) out.push(l.mask.file);
          const pattern = l.effects?.patternOverlay;
          if (pattern?.patternFile) out.push(pattern.patternFile);
          return out;
        }))
      : this.neededRels();
    const queue = [...wanted].filter((rel) => !this.assets.has(rel) && !this.deepAssets.has(rel) && !this.assetGaveUp(rel));
    let decoded = 0;
    const lane = async (): Promise<void> => {
      for (;;) {
        const rel = queue.shift();
        if (!rel) return;
        let p = this.assetFetches.get(rel);
        if (!p) {
          p = (async () => {
            const bytes = await this.backend.readProjectImage(this.dir!, rel);
            const bitmap = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }));
            this.installAsset(rel, bitmap);
            this.failedAssets.delete(rel);
            decoded++;
          })()
            .catch((e) => {
              // ENOENT = the read raced the import flush — the file will land;
              // it must not consume a try. Anything else counts toward the cap.
              const msg = String((e as Error)?.message ?? e);
              if (!/ENOENT/.test(msg)) {
                this.failedAssets.set(rel, (this.failedAssets.get(rel) ?? 0) + 1);
                console.warn(`资产 ${rel} 解码失败（第 ${this.failedAssets.get(rel)} 次）：`, e);
              }
            })
            .finally(() => this.assetFetches.delete(rel));
          this.assetFetches.set(rel, p);
        }
        await p;
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, Math.max(1, queue.length)) }, lane));
    return decoded;
  }

  /** One project image decoded straight from disk, outside the asset cache:
   *  for pictures the document does not keep decoded or render — a HIDDEN
   *  layer used as a comparison's reference (the compositor skips hidden
   *  layers, and so does renderLayers). The caller owns the bitmap. */
  async readProjectBitmap(rel: string): Promise<ImageBitmap> {
    if (!this.dir) throw new Error('没有打开的项目');
    if (this.pendingAssetWrites) {
      try {
        await this.pendingAssetWrites;
      } catch {
        /* the import flow surfaces the write error itself */
      }
    }
    const bytes = await this.backend.readProjectImage(this.dir, rel);
    return createImageBitmap(new Blob([bytes as unknown as BlobPart]));
  }

  /** Drops least-recently-rendered assets that the current render does not
   *  read, until the decoded set fits the budget. Needed rels are never
   *  evicted — an over-budget visible stack is the honest floor, not a
   *  thrash source. */
  private evictOverBudget(): void {
    let total = 0;
    for (const a of this.assets.values()) total += a.width * a.height * 4;
    if (total <= DocumentModel.ASSET_BUDGET) return;
    const keep = this.neededRels();
    const order = [...this.assetLru.entries()].sort((a, b) => a[1] - b[1]);
    for (const [rel] of order) {
      if (total <= DocumentModel.ASSET_BUDGET) break;
      const a = this.assets.get(rel);
      if (!a || keep.has(rel) || this.deepAssets.has(rel)) continue;
      total -= a.width * a.height * 4;
      this.assets.delete(rel);
      this.assetLru.delete(rel);
    }
  }

  // ---- panel thumbnails ----------------------------------------------------

  /** ≤34px decodes for the layers panel — the full-res asset is exactly what
   *  the lazy cache keeps OFF memory, so thumbnails decode straight to
   *  thumbnail size and never enter doc.assets. */
  private thumbCache = new Map<string, DrawableImage>();
  private thumbQueue: string[] = [];
  private thumbLanes = 0;
  private thumbAttempts = new Map<string, number>();
  /** thumbnails that gave up — SEPARATE from failedAssets: a thumb read
   *  racing an import's disk writes must never block the layer's real
   *  decode (which failedAssets would, permanently) */
  private failedThumbs = new Set<string>();

  thumbFor(rel: string): DrawableImage | null {
    return this.thumbCache.get(rel) ?? null;
  }

  /** whether thumbnail decodes are queued or running (the panel refreshes
   *  only while this is true — otherwise a permanently-missing thumb would
   *  rebuild the list forever) */
  thumbsInFlight(): boolean {
    return this.thumbQueue.length > 0 || this.thumbLanes > 0;
  }

  /** Queues a thumbnail decode; resolved thumbs land in the cache for the
   *  next panel rebuild. */
  warmThumb(rel: string): void {
    if (!this.dir || this.thumbCache.has(rel) || this.failedThumbs.has(rel) || this.thumbQueue.includes(rel)) return;
    this.thumbQueue.push(rel);
    if (this.thumbLanes < 4) void this.drainThumbs();
  }

  private async drainThumbs(): Promise<void> {
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    this.thumbLanes++;
    try {
      for (;;) {
        const rel = this.thumbQueue.shift();
        if (!rel) return;
        try {
          if (this.pendingAssetWrites) {
            // the panel renders before an import's flush has registered or
            // finished — read only complete files, and let anything that
            // raced the writer retry once it settles
            try { await this.pendingAssetWrites; } catch { /* import surfaces it */ }
            this.failedThumbs.clear();
            this.thumbAttempts.delete(rel);
          }
          const bytes = await this.backend.readProjectImage(this.dir!, rel);
          const bmp = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }), { resizeHeight: 34, resizeQuality: 'low' });
          this.thumbCache.set(rel, bmp);
        } catch {
          // the first panel render beats the flush's registration, so an
          // absent file here usually means "not written YET" — back off and
          // retry instead of hammering the server (or giving up for good)
          const tries = (this.thumbAttempts.get(rel) ?? 0) + 1;
          this.thumbAttempts.set(rel, tries);
          if (this.pendingAssetWrites || tries < 3) {
            this.thumbQueue.push(rel);
            if (!this.pendingAssetWrites) await sleep(800);
          } else {
            this.failedThumbs.add(rel);
          }
        }
      }
    } finally {
      this.thumbLanes--;
    }
  }

  get layers(): Layer[] {
    return this.manifest?.layers ?? [];
  }

  /** Multi-selection (PS Shift/Ctrl click in the layers panel). Empty =
   *  single-selection: only activeLayerId. Consumers read selectionIds(). */
  selectedIds = new Set<string>();

  /** The layers a tool should act on: the explicit multi-selection when set,
   *  otherwise just the active layer. Stale ids (deleted layers) drop out. */
  selectionIds(): string[] {
    if (!this.selectedIds.size) {
      return this.activeLayerId && this.layers.some((l) => l.id === this.activeLayerId)
        ? [this.activeLayerId]
        : [];
    }
    const alive = [...this.selectedIds].filter((id) => this.layers.some((l) => l.id === id));
    if (alive.length !== this.selectedIds.size) this.selectedIds = new Set(alive);
    return alive;
  }

  activeLayer(): Layer | null {
    return this.layers.find((l) => l.id === this.activeLayerId) ?? null;
  }

  // ---- Align & Distribute (a port of Compositor's LayerAlign, MIT) -------
  // `selectionBox` (doc px) comes from the caller — the marquee owns it.
  // What moves: each selected layer on its own, each selected group's
  // contents as one unit (the upright box around them); a layer inside a
  // selected group moves with the group. Boxes are INK bounds (PS "layer
  // bounds" — canvas-sized text layers align by their glyphs, not the
  // canvas), falling back to the transform box when the raster is empty.

  /** one moving unit: member layer ids + its upright doc-space box */
  private alignItems(): Array<{ members: string[]; box: Box }> | null {
    const m = this.manifest;
    if (!m) return null;
    const sel = new Set(this.selectionIds());
    if (!sel.size) return null;
    const parent = new Map<string, string | undefined>();
    for (const l of m.layers) parent.set(l.id, l.parentId);
    const selectedAncestor = (id: string): string | null => {
      let cur = parent.get(id);
      for (let i = 0; i < 64 && cur; i++) {
        if (sel.has(cur)) return cur;
        cur = parent.get(cur);
      }
      return null;
    };
    // ink bounds via the dual-target renderer (same machine PSD export uses)
    const renderer = new TreeRenderer(m, this.assets, browserPlatform);
    const boxOf = (l: Layer): Box | null => {
      if (l.isGroup === true) return null;
      const t = l.transform;
      if (!t) return null;
      let box: Box | null = null;
      try {
        const unit = renderer.flattenedUnit(l.id);
        if (unit) {
          const ctx = unit.getContext('2d');
          const d = ctx.getImageData(0, 0, unit.width, unit.height).data;
          let x0 = unit.width, y0 = unit.height, x1 = -1, y1 = -1;
          for (let y = 0; y < unit.height; y++) for (let x = 0; x < unit.width; x++) {
            if (d[(y * unit.width + x) * 4 + 3] > 0) {
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              if (y > y1) y1 = y;
            }
          }
          if (x1 >= 0) {
            // flattenedUnit rasterizes in DOC space (PSD export reads these
            // bounds absolutely) — no transform offset on top
            box = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
          }
        }
      } catch { /* render hiccup → transform box */ }
      return box ?? { x: t.x ?? 0, y: t.y ?? 0, w: t.width ?? 0, h: t.height ?? 0 };
    };
    const groups = new Map<string, string[]>();
    const order: string[] = [];
    for (const l of m.layers) {
      if (l.kind !== 'image' || l.isGroup === true || l.visible === false) continue;
      let owner = sel.has(l.id) ? l.id : null;
      let ancestor = selectedAncestor(l.id);
      while (ancestor) {
        owner = ancestor;
        ancestor = selectedAncestor(ancestor);
      }
      if (!owner) continue;
      if (!groups.has(owner)) {
        groups.set(owner, []);
        order.push(owner);
      }
      groups.get(owner)!.push(l.id);
    }
    const out: Array<{ members: string[]; box: Box }> = [];
    for (const owner of order) {
      const members = groups.get(owner)!;
      const boxes = members
        .map((id) => m.layers.find((x) => x.id === id))
        .filter((l): l is Layer => !!l)
        .map(boxOf)
        .filter((b): b is Box => !!b);
      if (!boxes.length) continue;
      const x0 = Math.min(...boxes.map((b) => b.x));
      const y0 = Math.min(...boxes.map((b) => b.y));
      const x1 = Math.max(...boxes.map((b) => b.x + b.w));
      const y1 = Math.max(...boxes.map((b) => b.y + b.h));
      out.push({ members, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
    }
    return out;
  }

  alignLayers(kind: AlignKind, selectionBox?: Box | null): void {
    const items = this.alignItems();
    const m = this.manifest;
    if (!items?.length || !m) return;
    // target: the active selection, the canvas for a lone item, else the
    // union box around them all (PS semantics)
    const unionOf = (bs: Box[]): Box => ({
      x: Math.min(...bs.map((b) => b.x)),
      y: Math.min(...bs.map((b) => b.y)),
      w: Math.max(...bs.map((b) => b.x + b.w)) - Math.min(...bs.map((b) => b.x)),
      h: Math.max(...bs.map((b) => b.y + b.h)) - Math.min(...bs.map((b) => b.y)),
    });
    const target: Box = selectionBox
      ?? (items.length === 1
        ? { x: 0, y: 0, w: m.canvas.width, h: m.canvas.height }
        : unionOf(items.map((i) => i.box)));
    const moves = new Map<string, { dx: number; dy: number }>();
    items.forEach((it) => {
      const off = alignOffset(kind, it.box, target);
      if (off.dx || off.dy) for (const id of it.members) moves.set(id, off);
    });
    if (!moves.size) return;
    this.withUndo(`对齐 — ${ALIGN_LABELS[kind]}`, (mm) => {
      for (const l of mm.layers) {
        const off = moves.get(l.id);
        if (!off || !l.transform) continue;
        l.transform = { ...l.transform, x: (l.transform.x ?? 0) + off.dx, y: (l.transform.y ?? 0) + off.dy };
      }
    });
    this.recompose();
  }

  distributeLayers(kind: DistributeKind): void {
    const items = this.alignItems();
    if (!items || items.length < 3) return;
    const offs = distributeOffsets(kind, items.map((i) => i.box));
    const moves = new Map<string, { dx: number; dy: number }>();
    items.forEach((it, i) => {
      if (offs[i].dx || offs[i].dy) for (const id of it.members) moves.set(id, offs[i]);
    });
    if (!moves.size) return;
    this.withUndo(`分布 — ${DISTRIBUTE_LABELS[kind]}`, (mm) => {
      for (const l of mm.layers) {
        const off = moves.get(l.id);
        if (!off || !l.transform) continue;
        l.transform = { ...l.transform, x: (l.transform.x ?? 0) + off.dx, y: (l.transform.y ?? 0) + off.dy };
      }
    });
    this.recompose();
  }

  /** Anchored-PSD layer-name prefixes (composite-anchor import). */
  static readonly STACK_GROUP_PREFIX = 'PSD 图层';
  static readonly ANCHOR_PREFIX = 'PS 合成图';

  /** Anchored-PSD linkage, shared by the panel eye and paint targeting:
   *  revealing stack content lights its ancestor chain and dismisses the
   *  composite anchor (the anchor covers the editable stack), so what the
   *  artist just revealed is actually what they see. */
  revealChain(m: { layers: Array<{ id?: string; parentId?: string; isGroup?: boolean; name?: string; visible?: boolean }> }, layerId: string): void {
    const isStackGroup = (l: { isGroup?: boolean; name?: string }): boolean =>
      l.isGroup === true && (l.name ?? '').startsWith(DocumentModel.STACK_GROUP_PREFIX);
    const self = m.layers.find((l) => l.id === layerId);
    let inStack = self ? isStackGroup(self) : false;
    let p = self?.parentId;
    while (p) {
      const g = m.layers.find((l) => l.id === p);
      if (!g) break;
      if (isStackGroup(g)) inStack = true;
      g.visible = true;
      p = g.parentId;
    }
    if (inStack) {
      const anchor = m.layers.find((l) => !l.parentId && (l.name ?? '').startsWith(DocumentModel.ANCHOR_PREFIX));
      if (anchor && anchor.visible !== false) anchor.visible = false;
    }
  }

  /** A paintable raster for the pixel tools: the active layer when it is one,
   *  otherwise (group/adjustment/none selected, or hidden layer) a fresh
   *  doc-sized layer on top — PS parity without PS's blocking error dialog:
   *  the first stroke simply has somewhere to land. Returns the layer id. */
  ensurePaintTarget(): string | null {
    if (!this.manifest) return null;
    const active = this.activeLayer();
    if (active && active.kind === 'image' && (active.imageFile || this.painted.has(active.id))) {
      if (active.visible === false) {
        // painting a hidden layer is invisible — reveal it (and the chain)
        this.withUndo('显示图层', (m) => {
          const target = m.layers.find((l) => l.id === active.id);
          if (!target) return;
          target.visible = true;
          this.revealChain(m, target.id);
        });
      }
      return active.id;
    }
    const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-l`).slice(0, 8);
    const rel = `images/${id}.png`;
    this.withUndo('新建图层', (m) => {
      m.layers.push({ id, name: this.nextLayerName(m), kind: 'image', imageFile: rel });
    });
    this.registerEmptyLayer(id);
    this.activeLayerId = id;
    return id;
  }

  /** PS-style auto name — 图层 N with N above every 图层 <number> in use. */
  private nextLayerName(m: Manifest = this.manifest!): string {
    let max = 0;
    for (const l of m.layers) {
      const hit = /^图层 (\d+)$/.exec(l.name ?? '');
      if (hit) max = Math.max(max, Number(hit[1]));
    }
    return `图层 ${max + 1}`;
  }

  /** The compositor accumulator — created once per document size. */
  accumulator(): HTMLCanvasElement {
    if (!this.acc) {
      this.acc = document.createElement('canvas');
      this.acc.width = this.manifest!.canvas.width;
      this.acc.height = this.manifest!.canvas.height;
    }
    return this.acc;
  }

  snapshot(): string {
    return JSON.stringify(this.manifest);
  }

  /** Mutate the manifest with an undo point. */
  withUndo(label: string, fn: (m: Manifest) => void): void {
    if (!this.manifest) return;
    const before = this.snapshot();
    fn(this.manifest);
    this.pushManifestHistory(before, label);
  }

  // ---- document paths (v10, the 路径 panel) --------------------------------

  get docPaths(): DocPath[] {
    return this.manifest?.paths ?? [];
  }

  /** store a named doc-px path (first use bumps the file to v10) */
  addDocPath(subpaths: ShapeSubpath[], name?: string): string {
    const m = this.manifest;
    if (!m) return '';
    const used = new Set(m.paths?.map((p) => p.id) ?? []);
    let n = (m.paths?.length ?? 0) + 1;
    while (used.has(`path-${n}`)) n++;
    const entry: DocPath = { id: `path-${n}`, name: name ?? `路径 ${n}`, subpaths };
    this.withUndo('存储路径', (mm) => {
      mm.paths = [...(mm.paths ?? []), entry];
      if (mm.version < 10) mm.version = 10;
    });
    return entry.id;
  }

  renameDocPath(id: string, name: string): void {
    this.withUndo('重命名路径', (mm) => {
      const p = mm.paths?.find((q) => q.id === id);
      if (p) p.name = name;
    });
  }

  deleteDocPath(id: string): void {
    this.withUndo('删除路径', (mm) => {
      if (mm.paths) {
        mm.paths = mm.paths.filter((q) => q.id !== id);
        if (mm.paths.length === 0) delete mm.paths;
      }
    });
  }

  /** the active path shape layer's geometry in DOC px (its subpaths, ops kept) */
  activeShapeAsDocSubpaths(): ShapeSubpath[] | null {
    const l = this.layers.find((x) => x.id === this.activeLayerId);
    const shape = l?.shape;
    const t = l?.transform;
    if (!l || shape?.kind !== 'path' || !t || !(shape.points?.length || shape.subpaths?.length)) return null;
    const tw = t.width ?? shape.x1;
    const th = t.height ?? shape.y1;
    const sx = tw / (shape.x1 || tw);
    const sy = th / (shape.y1 || th);
    const toDoc = (a: PathAnchor): PathAnchor => ({
      x: (t.x ?? 0) + a.x * sx, y: (t.y ?? 0) + a.y * sy,
      ...(a.h1 ? { h1: { x: (t.x ?? 0) + a.h1.x * sx, y: (t.y ?? 0) + a.h1.y * sy } } : {}),
      ...(a.h2 ? { h2: { x: (t.x ?? 0) + a.h2.x * sx, y: (t.y ?? 0) + a.h2.y * sy } } : {}),
    });
    return shapeSubpaths(shape).map((s) => ({ op: s.op, points: s.points.map(toDoc) }));
  }

  /** coverage plane (0/255) of a stored path in DOC px — the selection feed */
  pathCoverageDoc(id: string): Uint8Array | null {
    const m = this.manifest;
    const p = m?.paths?.find((q) => q.id === id);
    if (!m || !p) return null;
    const cov = rasterizeSubpathsCoverage(p.subpaths, m.canvas.width, m.canvas.height);
    if (!cov) return null;
    const out = new Uint8Array(cov.length);
    for (let i = 0; i < cov.length; i++) out[i] = Math.round(cov[i] * 255);
    return out;
  }

  pushManifestHistory(before: string, label: string): void {
    if (!this.manifest) return;
    this.past.push({ type: 'manifest', label, before, after: this.snapshot() });
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.dirty = true;
    this.lastLabel = label;
    // NOT live.invalidateAll(): the renderer diffs the manifest itself and
    // keeps every flatten whose layer is unchanged (see TreeRenderer.reconcile)
    this.recompose();
  }

  /** Paint history: tile baselines captured by the stroke's commit. */
  /** Bumped on every raster commit — the GIF timeline's thumbnails key on
   *  it so painting a frame refreshes the strip (audit ✗62). */
  pixelRev = 0;

  pushPaintHistory(
    layerId: string,
    label: string,
    before: Map<string, Uint8ClampedArray>,
    after: Map<string, Uint8ClampedArray>,
    keys: string[],
    mask = false,
    strokeSeqs?: number[],
  ): void {
    let seqs = strokeSeqs;
    // a stamp tool's drag: the entry its pointerUp pushes carries the trail as
    // its record — the path and the settings, which do not replay it
    if (!seqs?.length && !mask && this.handTrail && STAMP_WHY[this.handTrail.tool]) {
      const trail = this.handTrail;
      const seq = this.recordHandStroke?.(layerId, { kind: 'stamp', tool: trail.tool, points: trail.points.map((p) => ({ ...p })), size: trail.size, opacity: trail.opacity, replay: 'none', why: STAMP_WHY[trail.tool]! });
      if (seq !== undefined) seqs = [seq];
    }
    this.past.push({ type: 'paint', label, layerId, before, after, keys, mask, ...(seqs && seqs.length ? { strokeSeqs: seqs } : {}) });
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.dirty = true;
    this.lastLabel = label;
    this.pixelRev++;
  }

  /** Called once a save has landed the manifest — synchronously, before the
   *  save's remaining bookkeeping awaits. */
  onSaved?: () => void;

  /** Called when undo/redo flips a paint entry that committed stroke
   *  records (`strokeSeqs`) — their data form must follow the canvas. */
  onStrokeFlip?: (seqs: number[], dir: 'undo' | 'redo') => void;

  /** Records a stroke of the owner's hand as the history entry that committed
   *  it is pushed — the paint state's registry (tools2d.ts), set by main.ts.
   *  Returns the record's id, which the entry keeps in `strokeSeqs`. */
  recordHandStroke?: (layerId: string, stroke: HandStroke) => number | undefined;
  /** a stamp tool's drag in progress (main.ts begins, feeds and ends it): the
   *  entry the tool's pointerUp pushes carries it as a `stamp` record */
  private handTrail: { tool: string; points: HandPoint[]; size: number; opacity: number } | null = null;

  /** main.ts, pointer down with a stamp tool (仿制图章, 修复, 斑点修复, 颜色替换,
   *  背景橡皮擦, 图案图章, 历史记录画笔): the drag is recorded with the entry it commits */
  beginHandTrail(tool: string, x: number, y: number, size: number, opacity: number): void {
    this.handTrail = { tool, points: [{ x, y, pressure: 1 }], size, opacity };
  }

  handTrailMove(x: number, y: number, pressure = 1): void {
    if (this.handTrail) this.handTrail.points.push({ x, y, pressure });
  }

  /** pointer up, after the tool committed: a trail the tool did not commit
   *  (Alt-click chose a clone source) leaves nothing */
  endHandTrail(): void {
    this.handTrail = null;
  }

  private restoreManifest(json: string): void {
    this.manifest = JSON.parse(json);
    if (!this.layers.some((l) => l.id === this.activeLayerId)) {
      this.activeLayerId = this.layers.at(-1)?.id ?? null;
    }
    this.dirty = true;
    // undo/redo hands back a fresh manifest OBJECT; reconcile() adopts it and
    // keeps the flattens whose layers match, so undoing an eye click is instant
    this.recompose();
  }

  undo(): boolean {
    const entry = this.past.pop();
    if (!entry || !this.manifest) return false;
    if (entry.type === 'manifest' || entry.type === 'sync') {
      this.future.push({ ...entry, before: entry.after, after: this.snapshot() });
      this.restoreManifest(entry.before);
      // rejecting an adopted external write puts its pixels back too
      if (entry.type === 'sync') this.rewindSync(entry, 'before');
    } else {
      const isMask = (entry as { mask?: boolean }).mask === true;
      const p = isMask ? this.paintedMaskLayers.get(entry.layerId) : this.painted.get(entry.layerId);
      if (p) {
        const current = new Map<string, Uint8ClampedArray>();
        for (const key of entry.keys) current.set(key, p.store.tiles.get(key)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
        for (const key of entry.keys) {
          const tile = entry.before.get(key);
          if (tile) p.store.tiles.set(key, tile);
          else p.store.tiles.delete(key);
          p.dirtyTiles.add(key);
        }
        this.future.push({ ...entry, before: current } as HistoryEntry);
        this.live.invalidateLayer(entry.layerId);
        this.dirty = true;
        this.recompose();
        if (entry.strokeSeqs?.length) this.onStrokeFlip?.(entry.strokeSeqs, 'undo');
      }
    }
    return true;
  }

  redo(): boolean {
    const entry = this.future.pop();
    if (!entry || !this.manifest) return false;
    if (entry.type === 'manifest' || entry.type === 'sync') {
      this.past.push({ ...entry, before: this.snapshot(), after: entry.after });
      this.restoreManifest(entry.after);
      if (entry.type === 'sync') this.rewindSync(entry, 'after');
    } else {
      const isMask = (entry as { mask?: boolean }).mask === true;
      const p = isMask ? this.paintedMaskLayers.get(entry.layerId) : this.painted.get(entry.layerId);
      if (p) {
        const current = new Map<string, Uint8ClampedArray>();
        for (const key of entry.keys) current.set(key, p.store.tiles.get(key)?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
        for (const key of entry.keys) {
          const tile = entry.after.get(key);
          if (tile) p.store.tiles.set(key, tile);
          else p.store.tiles.delete(key);
          p.dirtyTiles.add(key);
        }
        this.past.push({ ...entry, before: current } as HistoryEntry);
        this.live.invalidateLayer(entry.layerId);
        this.dirty = true;
        this.recompose();
        if (entry.strokeSeqs?.length) this.onStrokeFlip?.(entry.strokeSeqs, 'redo');
      }
    }
    return true;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get pastCount(): number {
    return this.past.length;
  }

  get futureCount(): number {
    return this.future.length;
  }

  // ---- paint infrastructure ----------------------------------------------

  /** The layer's tile store in LAYER-LOCAL space (the asset's natural size) —
   *  painted pixels live where the source pixels live; doc↔local mapping goes
   *  through the layer transform (see docToLocal / localToDoc). */
  getRaster(layerId: string): RasterStore | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image' || !layer.imageFile || !this.manifest) return null;
    let p = this.painted.get(layerId);
    if (p) return p.store;
    const bitmap = this.assets.get(layer.imageFile);
    if (!bitmap && this.dir && !this.assetGaveUp(layer.imageFile)) {
      // cold layer: its pixels are on disk but not decoded yet. Seeding an
      // empty store here would let a stroke commit over the layer's real
      // content — decode in the background and refuse this one call (the
      // next stroke attempt finds the bitmap in place).
      void this.ensureAssets();
      return null;
    }
    const nw = bitmap?.width ?? layer.transform?.width ?? this.manifest.canvas.width;
    const nh = bitmap?.height ?? layer.transform?.height ?? this.manifest.canvas.height;
    const store = new RasterStore(nw, nh);
    const canvas = document.createElement('canvas');
    canvas.width = nw;
    canvas.height = nh;
    if (bitmap) {
      const cv = document.createElement('canvas');
      cv.width = nw;
      cv.height = nh;
      const cx = cv.getContext('2d')!;
      cx.drawImage(bitmap as CanvasImageSource, 0, 0);
      store.loadFrom(cx.getImageData(0, 0, nw, nh).data, nw);
      canvas.getContext('2d')!.drawImage(bitmap as CanvasImageSource, 0, 0);
    }
    this.painted.set(layerId, { store, strokeDisplay: null, canvas, dirtyTiles: new Set() });
    return store;
  }

  /** The layer's raster as it stood after the first `n` history entries
   *  (0 = at open) — the History Brush's pixel source. Rebuilt by replaying
   *  this layer's paint entries backwards over the current tiles; an
   *  imageFile boundary loads the older file (editor commits write NEW
   *  files, so earlier pixels stay on disk). Null when the state cannot be
   *  rebuilt (the layer carried no pixels then / the old file is gone). */
  async rasterAtState(layerId: string, n: number): Promise<RasterStore | null> {
    const cur = this.getRaster(layerId);
    if (!cur || n < 0 || n > this.past.length) return null;
    const tiles = new Map<string, Uint8ClampedArray>();
    for (const [k, t] of cur.tiles) tiles.set(k, t.slice());
    for (let i = this.past.length - 1; i >= n; i--) {
      const e = this.past[i];
      if (e.type === 'paint') {
        if (e.layerId !== layerId || e.mask) continue;
        for (const key of e.keys) {
          const b = e.before.get(key);
          if (b) tiles.set(key, b.slice());
          else tiles.delete(key);
        }
        continue;
      }
      // manifest boundary: an imageFile change means every earlier state's
      // pixels are the older file verbatim
      const before = JSON.parse(e.before) as Manifest;
      const after = JSON.parse(e.after) as Manifest;
      const bl = before.layers.find((l) => l.id === layerId);
      const al = after.layers.find((l) => l.id === layerId);
      if (al?.imageFile !== bl?.imageFile) {
        if (!bl?.imageFile) return null;
        return await this.rasterFromFile(bl.imageFile);
      }
    }
    const store = new RasterStore(cur.width, cur.height);
    for (const [k, t] of tiles) store.tiles.set(k, t);
    return store;
  }

  /** A RasterStore from a project image (asset cache first, disk once). */
  private async rasterFromFile(rel: string): Promise<RasterStore | null> {
    let bmp = this.assets.get(rel);
    if (!bmp) {
      if (!this.dir) return null;
      try {
        const bytes = await this.backend.readProjectImage(this.dir, rel);
        const decoded = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }));
        this.installAsset(rel, decoded);
        bmp = decoded;
      } catch {
        return null;
      }
    }
    const nw = bmp.width;
    const nh = bmp.height;
    const store = new RasterStore(nw, nh);
    const cv = document.createElement('canvas');
    cv.width = nw;
    cv.height = nh;
    const cx = cv.getContext('2d')!;
    cx.drawImage(bmp as CanvasImageSource, 0, 0);
    store.loadFrom(cx.getImageData(0, 0, nw, nh).data, nw);
    return store;
  }

  /** Doc point → layer-local px (translate + scale + flip; rotation ignored
   *  for paint targeting — PS paints in the layer's unrotated frame too). */
  docToLocal(layerId: string, x: number, y: number): { x: number; y: number; scale: number } | null {    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image') return null;
    const p = this.painted.get(layerId);
    const asset = layer.imageFile ? this.assets.get(layer.imageFile) : undefined;
    const t = layer.transform;
    const nw = p?.store.width ?? asset?.width ?? t?.width ?? this.manifest?.canvas.width ?? 1;
    const nh = p?.store.height ?? asset?.height ?? t?.height ?? this.manifest?.canvas.height ?? 1;
    const tw = t?.width ?? nw;
    const th = t?.height ?? nh;
    const sx = tw / nw;
    const sy = th / nh;
    if (Math.abs(sx - sy) > 1e-6) return null; // anisotropic: not paint-targetable yet
    let lx = (x - (t?.x ?? 0)) / sx;
    let ly = (y - (t?.y ?? 0)) / sy;
    if (t?.flipX) lx = nw - lx;
    if (t?.flipY) ly = nh - ly;
    return { x: lx, y: ly, scale: sx };
  }

  /** The placing `localToDoc` maps a layer's raster by — flip, uniform
   *  scale, offset — resolved once, for code that walks a whole raster
   *  (src/paint/selection-map.ts) instead of looking the layer up per pixel.
   *  Null where every point maps nowhere: not a pixel layer, or anisotropic. */
  localMapping(layerId: string): LocalMapping | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image') return null;
    const p = this.painted.get(layerId);
    const asset = layer.imageFile ? this.assets.get(layer.imageFile) : undefined;
    const t = layer.transform;
    const nw = p?.store.width ?? asset?.width ?? t?.width ?? this.manifest?.canvas.width ?? 1;
    const nh = p?.store.height ?? asset?.height ?? t?.height ?? this.manifest?.canvas.height ?? 1;
    return localMappingOf(t, nw, nh); // anisotropic: not paintable
  }

  /** Layer-local px → doc point (inverse of docToLocal; uniform scale + flips). */
  localToDoc(layerId: string, lx: number, ly: number): { x: number; y: number } | null {
    const m = this.localMapping(layerId);
    return m ? mapPoint(m, lx, ly) : null;
  }

  /** Bakes a pixel-space filter directly into the layer's raster (PS "direct
   *  filter" / Ctrl+I / auto levels). The whole natural-size raster is
   *  materialized once — blur-family kernels need cross-tile neighbors — then
   *  re-tiled. One paint-history entry keeps it as undoable as a brush stroke.
   *  A doc-space selection, when active, gates per-pixel mixing strength. */
  applyPixelsToLayer(
    layerId: string,
    label: string,
    fn: (data: Uint8ClampedArray, w: number, h: number) => void,
    selection: Uint8Array | null = null,
  ): boolean {
    const store = this.getRaster(layerId);
    const p = this.painted.get(layerId);
    if (!store || !p) return false;
    const W = store.width;
    const H = store.height;
    const buffer = new Uint8ClampedArray(W * H * 4);
    store.exportTo(buffer, W);
    const before = new Uint8ClampedArray(buffer);
    fn(buffer, W, H);

    // selection lives in doc space: map it into the local frame once
    let selMix: Uint8Array | null = null;
    let selA = 0, selB = 0, selC = 0, selD = 0, selW = 0, selH = 0; // doc = a*lx + b, c*ly + d
    if (selection) {
      const t = this.layers.find((l) => l.id === layerId)?.transform;
      const sx = (t?.width ?? W) / W;
      const sy = (t?.height ?? H) / H;
      if (Math.abs(sx - sy) <= 1e-6) {
        selMix = selection;
        selW = this.manifest!.canvas.width;
        selH = this.manifest!.canvas.height;
        selA = t?.flipX ? -sx : sx;
        selB = t?.flipX ? (t.x ?? 0) + (t?.width ?? W) : t?.x ?? 0;
        selC = t?.flipY ? -sy : sy;
        selD = t?.flipY ? (t.y ?? 0) + (t?.height ?? H) : t?.y ?? 0;
      }
    }

    const beforeMap = new Map<string, Uint8ClampedArray>();
    const afterMap = new Map<string, Uint8ClampedArray>();
    const keys: string[] = [];
    let changed = false;
    for (const [tx, ty] of tileCoordsFor(0, 0, W, H)) {
      const key = tileKey(tx, ty);
      const base = store.tiles.get(key);
      const out = new Uint8ClampedArray(TILE * TILE * 4);
      if (base) out.set(base);
      const cols = Math.min(TILE, W - tx * TILE);
      const rows = Math.min(TILE, H - ty * TILE);
      let tileChanged = false;
      for (let y = 0; y < rows; y++) {
        const ly = ty * TILE + y;
        const rowOff = (ly * W + tx * TILE) * 4;
        for (let x = 0; x < cols; x++) {
          const lx = tx * TILE + x;
          const i = (y * TILE + x) * 4;
          const j = rowOff + x * 4;
          let strength = 1;
          if (selMix) {
            const dx = selA * (lx + 0.5) + selB;
            const dy = selC * (ly + 0.5) + selD;
            if (dx < 0 || dy < 0 || dx >= selW || dy >= selH) strength = 0;
            else strength = selMix[(dy | 0) * selW + (dx | 0)] / 255;
          }
          if (strength >= 1) {
            out[i] = buffer[j]; out[i + 1] = buffer[j + 1]; out[i + 2] = buffer[j + 2]; out[i + 3] = buffer[j + 3];
          } else if (strength > 0) {
            out[i] = before[j] + (buffer[j] - before[j]) * strength;
            out[i + 1] = before[j + 1] + (buffer[j + 1] - before[j + 1]) * strength;
            out[i + 2] = before[j + 2] + (buffer[j + 2] - before[j + 2]) * strength;
            out[i + 3] = before[j + 3] + (buffer[j + 3] - before[j + 3]) * strength;
          } else {
            continue;
          }
          tileChanged = true;
          changed = true;
        }
      }
      if (!tileChanged) continue; // untouched tile: no store or history entry
      beforeMap.set(key, base?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
      afterMap.set(key, out);
      store.tiles.set(key, out);
      p.dirtyTiles.add(key);
      keys.push(key);
    }
    if (!changed) return false;
    this.live.invalidateLayer(layerId);
    this.pushPaintHistory(layerId, label, beforeMap, afterMap, keys);
    this.recompose();
    return true;
  }

  /** PS Auto Levels: per-channel 0.1%..99.9% histogram stretch, baked in. */
  autoLevels(layerId: string, selection: Uint8Array | null = null): boolean {
    const store = this.getRaster(layerId);
    if (!store) return false;
    const W = store.width;
    const H = store.height;
    const buf = new Uint8ClampedArray(W * H * 4);
    store.exportTo(buf, W);
    const lo = [0, 0, 0];
    const hi = [255, 255, 255];
    for (let ch = 0; ch < 3; ch++) {
      const hist = new Uint32Array(256);
      let total = 0;
      for (let i = ch; i < buf.length; i += 4) {
        if (buf[i + 3] > 0) {
          hist[buf[i]]++;
          total++;
        }
      }
      const clip = Math.max(1, Math.floor(total * 0.001));
      let acc = 0;
      let j = 0;
      for (; j < 256; j++) {
        acc += hist[j];
        if (acc >= clip) break;
      }
      lo[ch] = j;
      acc = 0;
      j = 255;
      for (; j >= 0; j--) {
        acc += hist[j];
        if (acc >= clip) break;
      }
      hi[ch] = j;
      if (hi[ch] - lo[ch] < 2) {
        lo[ch] = 0;
        hi[ch] = 255;
      }
    }
    return this.applyPixelsToLayer(layerId, '自动色阶', (data) => {
      for (let i = 0; i < data.length; i += 4) {
        for (let ch = 0; ch < 3; ch++) {
          const l = lo[ch];
          const h = hi[ch];
          if (h > l) data[i + ch] = ((data[i + ch] - l) * 255) / (h - l);
        }
      }
    }, selection);
  }

  /** Floating-selection cut: moves the (≥50% selected) pixels of the layer
   *  into a doc-space canvas and clears them from the raster. No history yet —
   *  pasteFloating merges cut+paste into one entry (before = pre-cut tiles,
   *  after = post-paste tiles). Returns null when the layer isn't movable. */
  cutSelectedPixels(layerId: string, sel: Uint8Array): { floating: HTMLCanvasElement; cutBefore: Map<string, Uint8ClampedArray> } | null {
    const store = this.getRaster(layerId);
    const p = this.painted.get(layerId);
    if (!store || !p || !this.manifest) return null;
    const docW = this.manifest.canvas.width;
    const docH = this.manifest.canvas.height;
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) return null;
    const t = layer.transform;
    const sx = (t?.width ?? store.width) / store.width;
    const sy = (t?.height ?? store.height) / store.height;
    if (Math.abs(sx - sy) > 1e-6) return null; // anisotropic: not movable

    const floating = document.createElement('canvas');
    floating.width = docW;
    floating.height = docH;
    const fctx = floating.getContext('2d')!;
    const fimg = fctx.createImageData(docW, docH);
    const cutBefore = new Map<string, Uint8ClampedArray>();

    for (const [tx, ty] of tileCoordsFor(0, 0, store.width, store.height)) {
      const key = tileKey(tx, ty);
      const tile = store.tiles.get(key);
      if (!tile) continue;
      const cols = Math.min(TILE, store.width - tx * TILE);
      const rows = Math.min(TILE, store.height - ty * TILE);
      const snapshot = tile.slice();
      let touched = false;
      for (let y = 0; y < rows; y++) {
        const ly = ty * TILE + y;
        for (let x = 0; x < cols; x++) {
          const lx = tx * TILE + x;
          const i = (y * TILE + x) * 4;
          if (tile[i + 3] === 0) continue;
          // local → doc (uniform scale + flips, same affine as applyPixelsToLayer)
          const dx = (t?.flipX ? store.width - lx - 1 : lx) * sx + (t?.x ?? 0);
          const dy = (t?.flipY ? store.height - ly - 1 : ly) * sy + (t?.y ?? 0);
          if (dx < 0 || dy < 0 || dx >= docW || dy >= docH) continue;
          const di = ((dy | 0) * docW + (dx | 0)) * 4;
          if (sel[(dy | 0) * docW + (dx | 0)] < 128) continue;
          fimg.data[di] = tile[i];
          fimg.data[di + 1] = tile[i + 1];
          fimg.data[di + 2] = tile[i + 2];
          fimg.data[di + 3] = tile[i + 3];
          tile[i] = 0; tile[i + 1] = 0; tile[i + 2] = 0; tile[i + 3] = 0;
          touched = true;
        }
      }
      if (touched) {
        cutBefore.set(key, snapshot);
        p.dirtyTiles.add(key);
      }
    }
    fctx.putImageData(fimg, 0, 0);
    this.live.invalidateLayer(layerId);
    this.recompose();
    return { floating, cutBefore };
  }

  /** Pastes the floating canvas back at (dx,dy) doc px and pushes the single
   *  paint-history entry covering cut+paste. */
  pasteFloating(
    layerId: string,
    floating: HTMLCanvasElement,
    dx: number,
    dy: number,
    label: string,
    cutBefore: Map<string, Uint8ClampedArray> = new Map(),
  ): void {
    const store = this.getRaster(layerId);
    const p = this.painted.get(layerId);
    if (!store || !p || !this.manifest) return;
    const docW = this.manifest.canvas.width;
    const docH = this.manifest.canvas.height;
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const t = layer.transform;
    const sx = (t?.width ?? store.width) / store.width;
    const sy = (t?.height ?? store.height) / store.height;
    if (Math.abs(sx - sy) > 1e-6) return;

    const fctx = floating.getContext('2d')!;
    const src = fctx.getImageData(0, 0, docW, docH).data;
    // merged history: before = pre-cut tiles (cut) ∪ pre-paste tiles (others),
    // after = post-paste tiles — undo rewinds the whole move in one step
    const beforeMap = new Map<string, Uint8ClampedArray>(cutBefore);
    const afterMap = new Map<string, Uint8ClampedArray>();
    const keys = new Set<string>(cutBefore.keys());
    // paste footprint in doc space → local tiles
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let y = 0; y < docH; y++) {
      for (let x = 0; x < docW; x++) {
        if (src[(y * docW + x) * 4 + 3] === 0) continue;
        const px = x + dx, py = y + dy;
        if (px < 0 || py < 0 || px >= docW || py >= docH) continue;
        minX = Math.min(minX, px); maxX = Math.max(maxX, px);
        minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      }
    }
    if (minX === Infinity) {
      // nothing pasteable: still record the cut so undo can rewind it
      if (cutBefore.size) this.pushPaintHistory(layerId, label, beforeMap, new Map(cutBefore), [...cutBefore.keys()]);
      return;
    }
    const toLocal = (dxp: number, dyp: number): { x: number; y: number } => ({
      x: (t?.flipX ? store.width - (dxp - (t?.x ?? 0)) / sx : (dxp - (t?.x ?? 0)) / sx),
      y: (t?.flipY ? store.height - (dyp - (t?.y ?? 0)) / sy : (dyp - (t?.y ?? 0)) / sy),
    });
    const a = toLocal(minX, minY);
    const b = toLocal(maxX, maxY);
    // clamp the paste footprint to the raster grid — out-of-grid tiles would
    // corrupt exportTo and silently grow the layer
    const lx0 = Math.max(0, Math.floor(Math.min(a.x, b.x)) - 1);
    const ly0 = Math.max(0, Math.floor(Math.min(a.y, b.y)) - 1);
    const lx1 = Math.min(store.width, Math.ceil(Math.max(a.x, b.x)) + 1);
    const ly1 = Math.min(store.height, Math.ceil(Math.max(a.y, b.y)) + 1);
    if (lx1 <= lx0 || ly1 <= ly0) return;
    for (const [tx, ty] of tileCoordsFor(lx0, ly0, lx1, ly1)) {
      const key = tileKey(tx, ty);
      const base = store.tiles.get(key);
      const out = new Uint8ClampedArray(TILE * TILE * 4);
      if (base) out.set(base);
      const cols = Math.min(TILE, store.width - tx * TILE);
      const rows = Math.min(TILE, store.height - ty * TILE);
      let touched = false;
      for (let y = 0; y < rows; y++) {
        const ly = ty * TILE + y;
        for (let x = 0; x < cols; x++) {
          const lx = tx * TILE + x;
          const i = (y * TILE + x) * 4;
          // local → doc, then sample the floating canvas at (doc − offset)
          const ddx = (t?.flipX ? store.width - lx - 1 : lx) * sx + (t?.x ?? 0) - dx;
          const ddy = (t?.flipY ? store.height - ly - 1 : ly) * sy + (t?.y ?? 0) - dy;
          if (ddx < 0 || ddy < 0 || ddx >= docW || ddy >= docH) continue;
          const si = ((ddy | 0) * docW + (ddx | 0)) * 4;
          const fa = src[si + 3];
          if (fa === 0) continue;
          // source-over the floating pixel onto the raster
          const ba = out[i + 3] / 255;
          const ao = fa / 255 + ba * (1 - fa / 255);
          if (ao <= 0) continue;
          for (let ch = 0; ch < 3; ch++) {
            out[i + ch] = (src[si + ch] * (fa / 255) + out[i + ch] * ba * (1 - fa / 255)) / ao;
          }
          out[i + 3] = ao * 255;
          touched = true;
        }
      }
      if (touched) {
        if (!beforeMap.has(key)) beforeMap.set(key, base?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
        afterMap.set(key, out);
        store.tiles.set(key, out);
        p.dirtyTiles.add(key);
        keys.add(key);
      }
    }
    // cut-only tiles (moved away from) keep their cleared state as "after"
    for (const key of cutBefore.keys()) if (!afterMap.has(key)) afterMap.set(key, store.tiles.get(key)!);
    this.live.invalidateLayer(layerId);
    if (keys.size) this.pushPaintHistory(layerId, label, beforeMap, afterMap, [...keys]);
    this.recompose();
  }

  /** Applies the current selection as the layer's mask (one entry): black
   *  base, white inside the selection — the PS "make mask from selection"
   *  path. Creates the mask if the layer has none. */
  applySelectionAsMask(layerId: string, sel: Uint8Array): boolean {
    const layer = this.layers.find((l) => l.id === layerId);
    // a solid layer's mask is painted, inverted and made from a selection like any other
    if (!layer || !hasPixels(layer) || !this.manifest) return false;
    const store = this.getMaskRaster(layerId); // attaches a full-white mask if missing
    const p = this.paintedMaskLayers.get(layerId);
    if (!store || !p) return false;
    const W = this.manifest.canvas.width;
    const H = this.manifest.canvas.height;
    const before = new Map<string, Uint8ClampedArray>();
    const after = new Map<string, Uint8ClampedArray>();
    const keys: string[] = [];
    for (const [tx, ty] of tileCoordsFor(0, 0, W, H)) {
      const key = tileKey(tx, ty);
      const base = store.tiles.get(key);
      const out = new Uint8ClampedArray(TILE * TILE * 4);
      for (let y = 0; y < TILE; y++) {
        const dy = ty * TILE + y;
        if (dy >= H) break;
        for (let x = 0; x < TILE; x++) {
          const dx = tx * TILE + x;
          if (dx >= W) break;
          const v = sel[dy * W + dx];
          const i = (y * TILE + x) * 4;
          out[i] = out[i + 1] = out[i + 2] = v;
          out[i + 3] = 255;
        }
      }
      before.set(key, base?.slice() ?? new Uint8ClampedArray(TILE * TILE * 4));
      after.set(key, out);
      store.tiles.set(key, out);
      p.dirtyTiles.add(key);
      keys.push(key);
    }
    this.live.invalidateLayer(layerId);
    this.pushPaintHistory(layerId, '选区 → 蒙版', before, after, keys, true);
    this.recompose();
    return true;
  }

  /** Masks being painted, keyed by layer id (grayscale luma = reveal). */
  paintedMasks = new Map<string, RasterStore>();
  /** Full paint-layer structs for masks (canvas + dirty tiles) for live view. */
  paintedMaskLayers = new Map<string, PaintedLayer>();

  /** The layer's mask tile store — rasterized from its mask PNG, or created
   *  full-white (and attached to the manifest) on first mask paint. */
  getMaskRaster(layerId: string): RasterStore | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || !hasPixels(layer) || !this.manifest) return null;
    let store = this.paintedMasks.get(layerId);
    if (store) return store;
    store = new RasterStore(this.manifest.canvas.width, this.manifest.canvas.height);
    const canvas = document.createElement('canvas');
    canvas.width = this.manifest.canvas.width;
    canvas.height = this.manifest.canvas.height;
    const maskFile = layer.mask?.file;
    if (maskFile) {
      const bitmap = this.assets.get(maskFile);
      if (bitmap) {
        const cv = document.createElement('canvas');
        cv.width = bitmap.width;
        cv.height = bitmap.height;
        const cx = cv.getContext('2d')!;
        cx.drawImage(bitmap as CanvasImageSource, 0, 0);
        store.loadFrom(cx.getImageData(0, 0, bitmap.width, bitmap.height).data, bitmap.width);
        canvas.getContext('2d')!.drawImage(bitmap as CanvasImageSource, 0, 0);
      }
    } else {
      // attach a full-white canvas-size mask — reveal everything, then paint
      const white = new Uint8ClampedArray(TILE * TILE * 4);
      for (let i = 0; i < white.length; i += 4) white[i] = white[i + 1] = white[i + 2] = white[i + 3] = 255;
      for (const [tx, ty] of tileCoordsFor(0, 0, this.manifest.canvas.width, this.manifest.canvas.height)) {
        store.tiles.set(tileKey(tx, ty), white.slice());
      }
      canvas.getContext('2d')!.fillStyle = '#fff';
      canvas.getContext('2d')!.fillRect(0, 0, canvas.width, canvas.height);
      this.withUndo('新建蒙版', (m) => {
        const target = m.layers.find((l) => l.id === layerId)!;
        target.mask = { file: `images/${layerId}.mask.png`, enabled: true, linked: true };
        // folder masks are the v3 addition — masking a group bumps the file
        if (target.isGroup === true && m.version < 3) m.version = 3;
      });
    }
    this.paintedMasks.set(layerId, store);
    this.paintedMaskLayers.set(layerId, { store, strokeDisplay: null, canvas, dirtyTiles: new Set() });
    return store;
  }

  /** Exports a painted mask as a PNG data URL (grayscale luma). */
  exportMaskPng(layerId: string): string | null {
    const store = this.paintedMasks.get(layerId);
    if (!store || !this.manifest) return null;
    const buffer = new Uint8ClampedArray(this.manifest.canvas.width * this.manifest.canvas.height * 4);
    store.exportTo(buffer, this.manifest.canvas.width);
    const cv = document.createElement('canvas');
    cv.width = this.manifest.canvas.width;
    cv.height = this.manifest.canvas.height;
    cv.getContext('2d')!.putImageData(new ImageData(buffer, cv.width, cv.height), 0, 0);
    return cv.toDataURL('image/png');
  }

  paintedLayer(layerId: string): PaintedLayer | undefined {
    return this.painted.get(layerId);
  }

  /** The document rect a stroke's tiles cover — what the region repaint is
   *  given. The tiles are the layer's own, in its raster's frame. A mask's
   *  raster is the canvas, tile for tile; a pixel layer's raster is its
   *  natural box, and a placed one (an imported layer at its own offset,
   *  scaled, flipped) is not the canvas: the bounds are mapped through the
   *  placing, a pixel out for the rounding (mapRectLocal). Undefined — the
   *  whole canvas recomposed — where no rect can hold the change: a rotated
   *  layer, or a layer whose effect (a drop shadow, an outside stroke) puts
   *  its mark past its own box. Until 2026-12-09 the raster's bounds went as
   *  they were: on a placed layer, at a zoom of 100 % or less (the only
   *  zooms that take the rect), a stroke repainted the wrong block and did
   *  not show until the next full recompose. */
  strokeRect(layerId: string, target: 'pixels' | 'mask', keys: string[]): RenderRect | undefined {
    const W = this.manifest?.canvas.width ?? 0;
    const H = this.manifest?.canvas.height ?? 0;
    if (target === 'mask') return tileBounds(keys, W, H);
    const m = this.localMapping(layerId);
    const layer = this.layers.find((l) => l.id === layerId);
    if (!m || !layer || (layer.transform?.rotation ?? 0) !== 0 || effectSpills(layer)) return undefined;
    return mapRectLocal(m, tileBounds(keys, m.nw, m.nh), W, H);
  }

  /** Marks tiles changed by a live stroke and refreshes the composite. */
  strokeTilesUpdated(layerId: string, keys: string[], display: Map<string, Uint8ClampedArray>, target: 'pixels' | 'mask' = 'pixels'): void {
    const p = target === 'mask' ? this.paintedMaskLayers.get(layerId) : this.painted.get(layerId);
    if (!p) return;
    p.strokeDisplay = display;
    for (const key of keys) p.dirtyTiles.add(key);
    this.live.invalidateLayer(layerId);
    this.recompose(keys.length ? this.strokeRect(layerId, target, keys) : undefined);
  }

  /** Ends the visual stroke phase (display tiles merge at commit). `keys`
   *  names the tiles the stroke touched; omit it for a full recompose. */
  endStrokeVisual(layerId: string, target: 'pixels' | 'mask' = 'pixels', keys?: string[]): void {
    const p = target === 'mask' ? this.paintedMaskLayers.get(layerId) : this.painted.get(layerId);
    if (!p) return;
    p.strokeDisplay = null;
    // re-sync dirty tiles from the merged base
    this.live.invalidateLayer(layerId);
    if (keys && keys.length === 0) return; // display already equals the committed store
    this.recompose(keys?.length ? this.strokeRect(layerId, target, keys) : undefined);
  }

  /** True when the layer has paint pixels that differ from its on-disk PNG. */
  needsPixelSave(layerId: string): boolean {
    return this.painted.has(layerId);
  }

  /** Exports a painted layer's merged tiles as a PNG data URL. */
  exportPaintedPng(layerId: string): string | null {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer?.imageFile || !this.manifest) return null;
    const p = this.painted.get(layerId);
    if (!p) return null;
    const store = p.store;
    // natural size — the raster IS the asset's resolution; exporting at
    // canvas size would break the layer-local invariant on reload
    const buffer = new Uint8ClampedArray(store.width * store.height * 4);
    store.exportTo(buffer, store.width);
    const cv = document.createElement('canvas');
    cv.width = store.width;
    cv.height = store.height;
    cv.getContext('2d')!.putImageData(new ImageData(buffer, cv.width, cv.height), 0, 0);
    return cv.toDataURL('image/png');
  }

  /** Registers a freshly created empty layer (transparent PNG written on save). */
  registerEmptyLayer(layerId: string): void {
    if (!this.manifest) return;
    const store = new RasterStore(this.manifest.canvas.width, this.manifest.canvas.height);
    const canvas = document.createElement('canvas');
    canvas.width = this.manifest.canvas.width;
    canvas.height = this.manifest.canvas.height;
    this.painted.set(layerId, { store, strokeDisplay: null, canvas, dirtyTiles: new Set() });
  }

  /** Writes pixels for a layer whose PNG doesn't exist yet (new layers). */
  async materializeLayerPng(layerId: string): Promise<void> {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.kind !== 'image' || layer.imageFile || !this.dir || !this.manifest) return;
    const rel = `images/${layerId}.png`;
    const cv = document.createElement('canvas');
    cv.width = this.manifest.canvas.width;
    cv.height = this.manifest.canvas.height;
    const dataUrl = cv.toDataURL('image/png');
    await this.backend.writeImage(this.dir, rel, dataUrl);
    this.dataUrls.set(rel, dataUrl);
    this.installAsset(rel, await loadBitmap(dataUrl));
    this.withUndo('新建图层像素', (m) => {
      const target = m.layers.find((l) => l.id === layerId)!;
      target.imageFile = rel;
    });
  }

  /** Notify listeners (panels, status bar) without touching history. */
  notify(): void {
    this.onChange();
  }

  /** Full recomposition — the only path panels and tools trigger; strokes use
   *  targeted invalidation via strokeTilesUpdated. */
  recompose(rect?: RenderRect): void {
    if (!this.manifest) return;
    const region = rect && !this.crispOn && !this.proof && this.deepAssets.size === 0 ? rect : undefined;
    // lazy assets: render now with whatever is decoded, and backfill in the
    // background — a revealed hidden stack paints progressively instead of
    // freezing; the refill recomposes once more when its bitmaps land
    if (this.dir && [...this.neededRels()].some((rel) =>
      !this.assets.has(rel) && !this.deepAssets.has(rel) && !this.assetGaveUp(rel) && !this.assetFetches.has(rel))) {
      void this.ensureAssets().then(() => this.recompose());
    }
    const acc = this.accumulator();
    this.live.render(acc, undefined, region);
    this.composite = acc;
    // V5b: at zoom > 1 the viewport draws a bottom composite WITHOUT the
    // crisp shapes, then re-rasterizes them at screen resolution on top —
    // exact, because qualification guarantees nothing paints above them.
    // Soft proof and deep documents stay on the plain composite (the proof
    // re-colors everything; deep runs its own float walk).
    this.crispShapes = this.proof || this.deepAssets.size > 0
      ? new Map()
      : crispCandidates(this.manifest, new Set(this.painted.keys()));
    this.crispBottom = null;
    if (this.crispOn && this.crispShapes.size > 0) {
      const bottom = document.createElement('canvas');
      bottom.width = this.manifest.canvas.width;
      bottom.height = this.manifest.canvas.height;
      const hidden: Manifest = {
        ...this.manifest,
        layers: this.manifest.layers.map((l) => this.crispShapes.has(l.id) ? { ...l, visible: false } : l),
      };
      this.live.render(bottom, hidden);
      this.crispBottom = bottom;
    }
    // the accumulator canvas is reused in place, so identity-based caches
    // (the viewport's zoom-out mips) can't detect changes — bump the version
    this.compositeVersion++;
    this.refreshProof();
    this.evictOverBudget();
    this.onChange();
  }

  /** Increments on every recompose — mip/zoom caches key off this. */
  compositeVersion = 0;

  /** V5b viewport crisp pass: shape layers allowed to re-raster at screen
   *  resolution (id -> effective opacity), recomputed every recompose. */
  crispShapes = new Map<string, number>();
  private crispOn = false;
  private crispBottom: HTMLCanvasElement | null = null;

  /** The viewport calls this on zoom crossing 100% — recomposes into (or out
   *  of) the two-buffer crisp form. */
  setCrispZoom(active: boolean): void {
    if (this.crispOn === active) return;
    this.crispOn = active;
    this.recompose();
  }

  /** The composite with the crisp shapes REMOVED (zoom > 1 only) — the
   *  viewport draws this upscaled, then the shapes re-rasterized sharp. */
  get crispPicture(): HTMLCanvasElement | null {
    return this.crispOn && this.crispBottom ? this.crispBottom : null;
  }

  /** What the viewport draws: the proofed composite while a soft proof is
   *  on, the composite itself otherwise (and while a stroke is live, whose
   *  pixels haven't been proofed yet). */
  get displayComposite(): HTMLCanvasElement | null {
    return this.proof && this.compositeProof && !this.strokeLive() ? this.compositeProof : this.composite;
  }

  private strokeLive(): boolean {
    for (const p of this.painted.values()) if (p.strokeDisplay) return true;
    for (const p of this.paintedMaskLayers.values()) if (p.strokeDisplay) return true;
    return false;
  }

  /** Rebuilds the proofed view of the composite: printed through the
   *  profile on white paper, with gray where the profile can't hold a
   *  color when the gamut warning is on (the reference's three tables). */
  private refreshProof(): void {
    if (!this.proof || !this.composite) { this.compositeProof = null; return; }
    if (this.strokeLive()) return;
    const { proofsColors, warnsGamut, lookups } = this.proof;
    const table = proofsColors ? (warnsGamut ? lookups.warning : lookups.proof) : lookups.marked;
    const W = this.composite.width, H = this.composite.height;
    if (!this.compositeProof || this.compositeProof.width !== W || this.compositeProof.height !== H) {
      this.compositeProof = document.createElement('canvas');
      this.compositeProof.width = W;
      this.compositeProof.height = H;
    }
    const ctx = this.compositeProof.getContext('2d')!;
    ctx.fillStyle = '#fff'; // the press prints on paper: proof over white
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(this.composite, 0, 0);
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = proofLookup(table, d[i], d[i + 1], d[i + 2]);
      d[i] = r; d[i + 1] = g; d[i + 2] = b;
    }
    ctx.putImageData(img, 0, 0);
  }

  /** Legacy single-shot compose (used for the parity corpus check). */
  composeOnce(): HTMLCanvasElement {
    return compose(this.manifest!, this.assets, browserPlatform) as unknown as HTMLCanvasElement;
  }

  /** Renders just the given layers (clipboard copy source): a subset compose
   *  where each layer is hoisted to root (parentId/clipTo stripped — a
   *  grouped child copies as itself, not as its whole group). */
  renderLayers(layerIds: string[]): HTMLCanvasElement | null {
    if (!this.manifest) return null;
    const subset = this.manifest.layers
      .filter((l) => layerIds.includes(l.id))
      .map((l) => {
        const copy = { ...l } as typeof l;
        delete copy.parentId;
        delete copy.clipTo;
        return copy;
      });
    if (!subset.length) return null;
    const sub = { ...this.manifest, layers: subset } as Manifest;
    return compose(sub, this.assets, browserPlatform) as unknown as HTMLCanvasElement;
  }

  /** Float-plane export of a deep document (the export dialog's PNG-16,
   *  EXR and HDR formats). Returns null for 8-bit documents. */
  async exportDeep(kind: 'png16' | 'exr' | 'hdr', scale = 1): Promise<{ bytes: Uint8Array; ext: string } | null> {
    if (!this.manifest || this.deepAssets.size === 0) return null;
    const { composeDeep, planeToUint16, planeToLinearFloat, resamplePlaneBilinear } = await import('../../src/deepcompose.js');
    let plane = composeDeep(this.manifest, this.assets, this.live.effectiveDeepAssets(), browserPlatform);
    let W = this.manifest.canvas.width;
    let H = this.manifest.canvas.height;
    if (scale !== 1) {
      // resample in FLOAT space — scaling after the 8-bit dither (or after
      // the uint16 quantize) would spend precision we still have
      const w2 = Math.max(1, Math.round(W * scale));
      const h2 = Math.max(1, Math.round(H * scale));
      plane = resamplePlaneBilinear(plane, W, H, w2, h2);
      W = w2;
      H = h2;
    }
    if (kind === 'exr') {
      return { bytes: await writeExr(planeToLinearFloat(plane), W, H), ext: 'exr' };
    }
    if (kind === 'hdr') {
      return { bytes: writeHdr(planeToLinearFloat(plane), W, H), ext: 'hdr' };
    }
    return {
      bytes: await encodePng16(planeToUint16(plane), W, H),
      ext: 'png',
    };
  }

  async save(): Promise<void> {
    if (!this.manifest || !this.dir) return;
    // pixels first, manifest last — a reader never sees a torn state
    for (const layerId of this.painted.keys()) {
      const layer = this.layers.find((l) => l.id === layerId);
      if (!layer?.imageFile) continue;
      const deep = this.deepAssets.get(layer.imageFile);
      if (deep) {
        // deep layer: 8-bit paint patches merge onto the float base
        // (takePainted — untouched pixels keep deep precision), and the
        // container round-trips (PNG-16 / EXR) instead of flattening to 8
        const dataUrl = await this.exportPaintedDeep(layerId);
        if (dataUrl) await this.backend.writeImage(this.dir, layer.imageFile, dataUrl);
        continue;
      }
      const dataUrl = this.exportPaintedPng(layerId);
      if (dataUrl) await this.backend.writeImage(this.dir, layer.imageFile, dataUrl);
    }
    for (const layerId of this.paintedMasks.keys()) {
      const layer = this.layers.find((l) => l.id === layerId);
      if (!layer?.mask) continue;
      const dataUrl = this.exportMaskPng(layerId);
      if (dataUrl) await this.backend.writeImage(this.dir, layer.mask.file, dataUrl);
    }
    this.stampProvenance();
    await this.backend.writeManifest(this.dir, JSON.stringify(this.manifest, null, 2) + '\n');
    this.dirty = false;
    // synchronous, the moment the manifest has landed and before any further
    // await: a page torn down during an unload flush must not leave a crash
    // journal of strokes that are already on disk
    this.onSaved?.();
    this.baseJson = JSON.stringify(this.manifest);
    const stat = await this.backend.statProject(this.dir).catch(() => null);
    if (stat) this.fileStats = stat.files;
    this.onChange();
  }

  /** Provenance (additive fields — the document's version does not move),
   *  stamped when the document is saved: a layer that is not in the manifest
   *  as it was loaded or last saved was made here, by the person — and every
   *  layer they painted on (pixels or mask) carries their mark. The editor's
   *  own strokes are not stroke records, so the layer is where "the owner's
   *  work" lives. With this the agent's ops can refuse to rewrite what the
   *  person made; without it they could not tell. A layer that was already
   *  in the document when it loaded is left alone: its origin is not this
   *  session's to claim, and an unrecorded layer is protected anyway. */
  private knownLayerIds = new Set<string>();
  private stampProvenance(): void {
    const m = this.manifest;
    if (!m) return;
    for (const l of m.layers) {
      if (!this.knownLayerIds.has(l.id) && l.madeBy === undefined) l.madeBy = 'owner';
      // the maker painting on their own layer is no news — same rule as the ops
      if (l.madeBy !== 'owner' && (this.painted.has(l.id) || this.paintedMasks.has(l.id)) && !l.touchedBy?.includes('owner')) {
        l.touchedBy = [...(l.touchedBy ?? []), 'owner'];
      }
    }
    this.knownLayerIds = new Set(m.layers.map((l) => l.id));
  }

  // ---- an external write, merged (the iteration list's 3.6) ------------------

  /** The manifest as last read from disk or saved — the base an external
   *  write is merged on — and the stats of every file at that moment. */
  private baseJson = '';
  private fileStats: Record<string, FileStat> = {};

  /** every file the manifest points at */
  private referencedFiles(): Set<string> {
    const out = new Set<string>();
    for (const l of this.layers) {
      if (l.kind === 'image' && l.imageFile) out.add(l.imageFile);
      if (l.kind === 'image' && l.animation) for (const f of l.animation.frames) out.add(f.file);
      if (l.mask) out.add(l.mask.file);
      const pattern = l.effects?.patternOverlay;
      if (pattern?.patternFile) out.add(pattern.patternFile);
    }
    return out;
  }

  /** a deep layer's float plane + dithered 8-bit view for the tools */
  private async installDeep(rel: string, dataUrl: string): Promise<void> {
    const container = await deepContainerOf(rel, () => dataUrlBytes(dataUrl));
    if (!container) return;
    this.dataUrls.set(rel, dataUrl);
    const asset = await decodeDeepAsset(await dataUrlBytes(dataUrl), container);
    this.deepAssets.set(rel, asset);
    this.deepBases.set(rel, ditherQuantize(premultiply(asset.rgba), asset.width, asset.height));
    this.assets.set(rel, ditheredViewCanvas(asset) as unknown as DrawableImage);
  }

  /** Merge what another hand just wrote to disk into the open document. The
   *  base is the manifest as last read or saved: what only the other hand
   *  changed is adopted, what only this one changed stays. With conflicts and
   *  no answers nothing is applied — the caller puts them to the owner and
   *  calls again with the answers (an unanswered conflict keeps the owner's
   *  value). The adoption is one undo step: 撤销 rejects it, pixels included. */
  async adoptExternal(theirs: Manifest, now: ProjectStat, choices?: Record<string, Side>): Promise<ReconcileResult> {
    if (!this.manifest || !this.dir) throw new Error('没有打开的项目');
    const base = JSON.parse(this.baseJson || this.snapshot()) as Manifest;
    const changed = new Set<string>();
    for (const rel of new Set([...Object.keys(this.fileStats), ...Object.keys(now.files)])) {
      const a = this.fileStats[rel], b = now.files[rel];
      if (!a || !b || a.mtimeMs !== b.mtimeMs || a.size !== b.size) changed.add(rel);
    }
    const wasDirty = this.dirty;
    const r = reconcile(base, this.manifest, theirs, {
      choices,
      changedFiles: changed,
      painted: this.painted.keys(),
      paintedMasks: this.paintedMaskLayers.keys(),
    });
    if (r.conflicts.length && choices === undefined) return r;
    // nothing to adopt is not a step (the watcher can get here on our own save)
    if (r.applied.length === 0 && changed.size === 0 && sameRecord(this.manifest, theirs)) return r;
    const before = this.snapshot();
    const files: SyncFile[] = [...changed].map((rel) => ({
      rel, before: this.assets.get(rel) ?? null, after: null, beforeUrl: this.dataUrls.get(rel) ?? null, afterUrl: null,
    }));
    // Everything below up to the history entry is synchronous: a keystroke
    // that lands after it is the owner's own step, on top of the adoption.
    // A session store the owner gives up is kept by the entry, so undo brings
    // it back; the file itself belongs to the other hand for this state.
    const dropped: DroppedPaint[] = [];
    for (const id of r.dropPaint) {
      const layer = this.painted.get(id);
      if (layer) dropped.push({ id, mask: false, layer });
      this.painted.delete(id);
    }
    for (const id of r.dropPaintMasks) {
      const layer = this.paintedMaskLayers.get(id);
      if (layer) dropped.push({ id, mask: true, layer });
      this.paintedMaskLayers.delete(id);
    }
    this.manifest = r.manifest;
    if (!this.layers.some((l) => l.id === this.activeLayerId)) this.activeLayerId = this.layers.at(-1)?.id ?? null;
    for (const f of files) {
      this.assets.delete(f.rel);
      this.deepAssets.delete(f.rel);
      this.deepBases.delete(f.rel);
      this.dataUrls.delete(f.rel);
    }
    this.animFrames.clear();
    this.knownLayerIds = new Set(this.layers.map((l) => l.id));
    this.baseJson = JSON.stringify(theirs);
    this.fileStats = now.files;
    const n = r.applied.length;
    // `files` is shared with the entry: the reload below fills its `after` side
    this.past.push({ type: 'sync', label: n ? `同步外部修改（${n} 处）` : '同步外部修改', before, after: this.snapshot(), files, dropped });
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.lastLabel = '同步外部修改';
    // dirty while the document still differs from the disk: the owner's unsaved work,
    // or a conflict they answered "mine"
    this.dirty = wasDirty || !sameRecord(this.manifest, theirs);
    this.live.invalidateAll();
    this.recompose();

    const wanted = this.referencedFiles();
    for (const f of files) {
      if (!wanted.has(f.rel)) continue; // nothing reads it now
      try {
        const bytes = await this.backend.readProjectImage(this.dir, f.rel);
        // a deep container keeps its exact bytes — a re-encode would cost the precision
        if (await deepContainerOf(f.rel, () => Promise.resolve(bytes))) {
          await this.installDeep(f.rel, bytesDataUrl(bytes, f.rel));
        } else {
          this.installAsset(f.rel, await createImageBitmap(new Blob([bytes as unknown as BlobPart])));
        }
      } catch (e) {
        // the lazy cache reports an unreadable file on its own terms
        console.warn(`外部修改的文件 ${f.rel} 读取失败：`, e);
      }
      f.after = this.assets.get(f.rel) ?? null;
      f.afterUrl = this.dataUrls.get(f.rel) ?? null;
    }
    this.live.invalidateAll();
    this.recompose();
    return r;
  }

  /** Puts one side of an adopted external write back — the cache at once, so
   *  the canvas answers the keystroke; the files on disk follow, or a rejected
   *  write would be back on the next open. */
  private rewindSync(entry: Extract<HistoryEntry, { type: 'sync' }>, side: 'before' | 'after'): void {
    const { files, dropped } = entry;
    const baseJson = side === 'before' ? entry.before : entry.after;
    // a session store the owner gave up comes back with the rejection
    for (const d of dropped) {
      const stores = d.mask ? this.paintedMaskLayers : this.painted;
      if (side === 'before') stores.set(d.id, d.layer);
      else stores.delete(d.id);
    }
    const wanted = this.referencedFiles();
    for (const f of files) {
      const img = side === 'before' ? f.before : f.after;
      this.assets.delete(f.rel);
      this.deepAssets.delete(f.rel);
      this.deepBases.delete(f.rel);
      this.dataUrls.delete(f.rel);
      if (wanted.has(f.rel) && img) this.installAsset(f.rel, img);
    }
    this.baseJson = baseJson;
    this.knownLayerIds = new Set(this.layers.map((l) => l.id));
    this.animFrames.clear();
    this.live.invalidateAll();
    this.recompose();
    void this.settleSync(files, side).catch((e) => console.warn('外部修改的像素回写失败：', e));
  }

  private async settleSync(files: SyncFile[], side: 'before' | 'after'): Promise<void> {
    if (!this.dir) return;
    for (const f of files) {
      const url = side === 'before' ? f.beforeUrl : f.afterUrl;
      const img = side === 'before' ? f.before : f.after;
      if (url && (await deepContainerOf(f.rel, () => dataUrlBytes(url)))) await this.installDeep(f.rel, url);
      // what was never in hand cannot be put back: that file stays as the other hand wrote it
      const dataUrl = url ?? (img ? bitmapDataUrl(img) : null);
      if (dataUrl) await this.backend.writeImage(this.dir, f.rel, dataUrl);
    }
    const stat = await this.backend.statProject(this.dir).catch(() => null);
    if (stat) this.fileStats = stat.files;
    this.live.invalidateAll();
    this.recompose();
  }

  /** A painted deep layer saved back to its container (PNG-16 / EXR / .hdr). */
  async exportPaintedDeep(layerId: string): Promise<string | null> {    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer?.imageFile) return null;
    const base = this.deepAssets.get(layer.imageFile);
    const base8 = this.deepBases.get(layer.imageFile);
    const p = this.painted.get(layerId);
    if (!base || !p) return null;
    const painted = new Uint8ClampedArray(p.store.width * p.store.height * 4);
    p.store.exportTo(painted, p.store.width);
    let rgba: Float32Array;
    if (p.store.width === base.width && p.store.height === base.height && base8) {
      rgba = new Float32Array(base.rgba); // copy — untouched pixels keep deep values
      takePainted(rgba, painted, base8);
    } else {
      // geometry changed under the paint (rare): the raster becomes the layer
      rgba = new Float32Array(painted.length);
      for (let i = 0; i < painted.length; i++) rgba[i] = painted[i] / 255;
    }
    const container = layer.imageFile.toLowerCase().endsWith('.exr') ? 'exr'
      : layer.imageFile.toLowerCase().endsWith('.hdr') ? 'hdr' : 'png16';
    let bytes: Uint8Array;
    if (container !== 'png16') {
      const lin = new Float32Array(rgba.length);
      for (let i = 0; i < rgba.length; i++) lin[i] = srgbLinear(rgba[i]);
      bytes = container === 'exr'
        ? await writeExr(lin, base.width, base.height)
        : writeHdr(lin, base.width, base.height);
    } else {
      const u16 = new Uint16Array(rgba.length);
      for (let i = 0; i < rgba.length; i++) u16[i] = Math.round(Math.min(1, Math.max(0, rgba[i])) * 65535);
      bytes = await encodePng16(u16, base.width, base.height);
    }
    // refresh the session state so the next save diffs against the new base
    this.deepAssets.set(layer.imageFile, { width: base.width, height: base.height, rgba });
    const dithered = ditherQuantize(premultiply(rgba), base.width, base.height);
    this.deepBases.set(layer.imageFile, dithered);
    this.dataUrls.set(layer.imageFile, `data:application/octet-stream;base64,${toBase64(bytes)}`);
    return this.dataUrls.get(layer.imageFile)!;
  }

  /**
   * Ctrl+J, and the panel's Alt+drop: a copy of each of `ids`, as one step —
   * one right above its source, several together above the topmost of them,
   * or, given a gap, together directly above its `above`, in the sources' own
   * order. A pixel layer is copied with its pixels and its mask as they stand,
   * this session's paint included; a solid or an adjustment is cloned
   * as it stands; a folder, or pixels that have no file yet, is not
   * duplicated. Copies of a stack stay a stack (`relinkCopiedClipping`), a
   * copy right above its source takes over what was clipped to the source,
   * and over a stack the gap's side says whether the copies join it. The
   * copies become the selection. Returns their ids. `offset` (Alt+arrow)
   * moves each copy by that many document pixels in the same step.
   */
  async duplicateLayers(ids: string[], gap?: { above: string | null; side: 'join' | 'above' | null }, offset?: { dx: number; dy: number }): Promise<string[]> {
    const m = this.manifest;
    if (!m || !this.dir) return [];
    const sources = m.layers.filter((l) => ids.includes(l.id) && !l.isGroup && (l.kind !== 'image' || !!l.imageFile));
    const copiesOf = new Map<string, string>();
    const copies: Array<{ source: string; layer: Layer }> = [];
    const dir = this.dir;
    for (const layer of sources) {
      const newId = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-dup`).slice(0, 8);
      const copy: Layer = structuredClone(layer);
      copy.id = newId;
      copy.name = `${layer.name} 拷贝`;
      // A copy carries its pixels and its mask as they are now. A layer or a
      // mask painted on this session is not on disk until the next save — the
      // file still holds the last save's picture, and a mask made this session
      // has no file at all. Painted, the current picture is written to the
      // copy's own file as a save would write it; else the file is copied.
      const carry = async (src: string, dst: string, painted: string | null): Promise<void> => {
        if (painted) {
          await this.backendWriteImage(dst, painted);
          this.dataUrls.set(dst, painted);
          this.installAsset(dst, await loadBitmap(painted));
          return;
        }
        await this.backend.copyImage(dir, src, dst);
        // load the copy as an asset so redo after undo still renders; a cold
        // source simply stays lazy — the copy is on disk either way
        const dataUrl = this.dataUrls.get(src);
        if (dataUrl) this.dataUrls.set(dst, dataUrl);
        const asset = this.assets.get(src);
        if (asset) this.installAsset(dst, asset);
      };
      if (layer.imageFile) {
        const src = layer.imageFile;
        const dst = `images/${newId}${src.slice(src.lastIndexOf('.'))}`;
        await carry(src, dst, this.exportPaintedPng(layer.id));
        copy.imageFile = dst;
      }
      // a mask's file is its own — it is overwritten in place (`writeMaskPixels`,
      // the save) — and named as `addMask` names one (`images/<id>.mask.png`).
      // Until 2026-12-09 a copy was left on its source's file, and painting
      // one repainted the other
      const maskFile = layer.mask?.file;
      if (maskFile) {
        const maskDst = `images/${newId}.mask${maskFile.slice(maskFile.lastIndexOf('.'))}`;
        await carry(maskFile, maskDst, this.exportMaskPng(layer.id));
        copy.mask = { ...copy.mask!, file: maskDst };
      }
      copiesOf.set(layer.id, newId);
      copies.push({ source: layer.id, layer: copy });
    }
    if (!copies.length) return [];
    const was = heldClips(m.layers);
    const stack = gap?.side === 'join' && gap.above != null ? stackUnder(m.layers, gap.above) : null;
    const activeCopy = copies.find((c) => c.source === this.activeLayerId)?.layer.id ?? copies[0].layer.id;
    this.withUndo(offset ? '复制并微移' : '复制图层', (mm) => {
      const indexOf = (id: string) => mm.layers.findIndex((l) => l.id === id);
      if (!gap) {
        // one copy right above its source; several stack together, in their order,
        // above the topmost of their sources — as Photoshop's do
        if (copies.length === 1) mm.layers.splice(indexOf(copies[0].source) + 1, 0, copies[0].layer);
        else mm.layers.splice(Math.max(...copies.map((c) => indexOf(c.source))) + 1, 0, ...copies.map((c) => c.layer));
      } else {
        mm.layers.splice((gap.above == null ? -1 : indexOf(gap.above)) + 1, 0, ...copies.map((c) => c.layer));
      }
      if (offset) {
        for (const { layer } of copies) {
          layer.transform = layer.transform ?? { x: 0, y: 0, width: mm.canvas.width, height: mm.canvas.height };
          layer.transform.x = (layer.transform.x ?? 0) + offset.dx;
          layer.transform.y = (layer.transform.y ?? 0) + offset.dy;
        }
      }
      relinkCopiedClipping(mm.layers, copiesOf);
      // a copy that lands right above its source steps in for it, as Photoshop's does:
      // what was clipped to the source is clipped to the copy — alike at this moment,
      // and every clip still holds
      for (const { source, layer } of copies) {
        const i = mm.layers.indexOf(layer);
        if (i > 0 && mm.layers[i - 1].id === source) {
          for (const l of mm.layers) if (l.clipTo === source && l !== layer && was.has(l.id)) l.clipTo = layer.id;
        }
      }
      if (!gap) return;
      const copyIds = new Set(copiesOf.values());
      if (!gap.side) {
        // an ordinary gap: a copy of a stack member that no longer sits over its base
        // comes out unclipped; a clip that was already off its base is copied as written
        const now = heldClips(mm.layers);
        for (const { source, layer } of copies) {
          if (layer.clipTo && was.has(source) && !now.has(layer.id) && !copyIds.has(layer.clipTo)) delete layer.clipTo;
        }
        settleClipping(mm.layers, was);
        return;
      }
      // over a stack: joined, every copy is clipped to its base; above it, the
      // copies are unclipped there — save for the clipping they keep among themselves
      const under = gap.above == null ? undefined : mm.layers.find((l) => l.id === gap.above);
      for (const { layer } of copies) {
        if (!under || (layer.parentId ?? '') !== (under.parentId ?? '')) continue;
        if (stack) layer.clipTo = stack.base;
        else if (!copyIds.has(layer.clipTo ?? '')) delete layer.clipTo;
      }
      // and what the copies' landing cut, as a move's landing would, is released
      settleClipping(mm.layers, was);
    });
    this.selectedIds.clear();
    if (copies.length > 1) for (const { layer } of copies) this.selectedIds.add(layer.id);
    this.activeLayerId = activeCopy;
    this.recompose();
    return copies.map((c) => c.layer.id);
  }

  /** Mirror the whole canvas horizontally (PS Flip Canvas): every layer's
   *  transform flips and repositions around the canvas center. */
  flipCanvas(axis: 'x' | 'y'): void {
    if (!this.manifest) return;
    const W = this.manifest.canvas.width;
    const H = this.manifest.canvas.height;
    this.withUndo(axis === 'x' ? '翻转画布(水平)' : '翻转画布(垂直)', (m) => {
      for (const layer of m.layers) {
        if (layer.kind !== 'image' || !layer.transform) continue;
        const asset = this.assets.get(layer.imageFile ?? '');
        const w = layer.transform.width ?? asset?.width ?? 0;
        const h = layer.transform.height ?? asset?.height ?? 0;
        if (axis === 'x') {
          layer.transform.flipX = !layer.transform.flipX;
          layer.transform.x = W - (layer.transform.x ?? 0) - w;
        } else {
          layer.transform.flipY = !layer.transform.flipY;
          layer.transform.y = H - (layer.transform.y ?? 0) - h;
        }
      }
    });
  }

  /** Snapshot of assets with painted layers resolved to their live canvases. */
  snapshotAssets(): Map<string, DrawableImage> {
    const view = new Map(this.assets);
    for (const [id, p] of this.painted) {
      const layer = this.layers.find((l) => l.id === id);
      if (layer?.imageFile) view.set(layer.imageFile, p.canvas);
    }
    return view;
  }

  /** Merge Down (PS ⌘E): the active image or solid layer and the one below it
   * composited on their own into one pixel layer that replaces the lower one
   * — see src/merge-down.ts for what the result keeps (the lower layer's
   * name, blend mode, group, clip base and live mask) and what follows it. */
  async mergeDown(): Promise<void> {
    if (!this.manifest || !this.dir) return;
    const plan = planMergeDown(this.layers, this.activeLayerId);
    if (!plan.ok) {
      if (plan.why) this.onStatusHint?.(plan.why);
      return;
    }
    const { below, active } = plan;
    const { compose } = await import('../../src/compose.js');
    const sub = {
      ...this.manifest,
      layers: mergeDownSubset(this.layers, below, active),
    } as Manifest;
    const flattened = compose(sub, this.snapshotAssets(), browserPlatform) as unknown as HTMLCanvasElement;
    const newId = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-m`).slice(0, 8);
    const rel = `images/${newId}.png`;
    const dataUrl = flattened.toDataURL('image/png');
    await this.backend.writeImage(this.dir, rel, dataUrl);
    this.dataUrls.set(rel, dataUrl);
    this.installAsset(rel, await loadBitmap(dataUrl));
    // not withUndo: the composite was awaited, and the stack may have moved
    // under it — then nothing changes and there is no step to undo
    const before = this.snapshot();
    if (!applyMergeDown(this.manifest, below.id, active.id, { id: newId, imageFile: rel })) return;
    this.pushManifestHistory(before, '向下合并');
    this.activeLayerId = newId;
    this.recompose();
  }

  /** Inverts the active layer's mask pixels (creates a full-white mask if none). */
  async invertMask(): Promise<void> {
    const layer = this.activeLayer();
    if (!layer || !hasPixels(layer) || !this.manifest || !this.dir) return;
    const store = this.getMaskRaster(layer.id); // attaches a mask if missing
    if (!store) return;
    for (const [, tile] of store.tiles) {
      for (let i = 0; i < tile.length; i += 4) {
        const luma = 255 - Math.round(0.2126 * tile[i] + 0.7152 * tile[i + 1] + 0.0722 * tile[i + 2]);
        tile[i] = tile[i + 1] = tile[i + 2] = luma;
      }
    }
    const p = this.paintedMaskLayers.get(layer.id)!;
    for (const key of store.tiles.keys()) p.dirtyTiles.add(key);
    this.live.invalidateLayer(layer.id);
    this.dirty = true;
    this.recompose();
  }

  /** Copy Merged: the flattened composite as a PNG blob (browser clipboard). */
  copyMergedBlob(): Promise<Blob | null> | null {
    if (!this.composite) return null;
    return new Promise((resolve) => this.composite!.toBlob((b) => resolve(b), 'image/png'));
  }

  /** Canvas Size (PS semantics): resize the canvas around an anchor; layers
   *  keep their pixels, transforms shift by the offset. */
  resizeCanvas(newW: number, newH: number, anchorX: 0 | 0.5 | 1, anchorY: 0 | 0.5 | 1): void {
    if (!this.manifest) return;
    const oldW = this.manifest.canvas.width;
    const oldH = this.manifest.canvas.height;
    const dx = Math.round((oldW - newW) * anchorX);
    const dy = Math.round((oldH - newH) * anchorY);
    this.withUndo('画布大小', (m) => {
      m.canvas = { width: newW, height: newH };
      for (const layer of m.layers) {
        if (layer.kind !== 'image' || !layer.transform) continue;
        layer.transform.x = (layer.transform.x ?? 0) + dx;
        layer.transform.y = (layer.transform.y ?? 0) + dy;
      }
    });
  }

  /** Crop: canvas becomes rect, layer transforms shift by -x0/-y0. */
  crop(x0: number, y0: number, w: number, h: number): void {
    if (!this.manifest) return;
    this.withUndo('裁剪', (m) => {
      m.canvas = { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
      for (const layer of m.layers) {
        if (layer.kind !== 'image' || !layer.transform) continue;
        layer.transform.x = (layer.transform.x ?? 0) - x0;
        layer.transform.y = (layer.transform.y ?? 0) - y0;
      }
      if (m.guides) {
        for (const g of m.guides) g.position -= g.axis === 'vertical' ? x0 : y0;
      }
    });
  }

  /** Image Size: resample every layer's pixels (and masks) to a new scale. */
  async resizeImage(newW: number, newH: number): Promise<void> {
    if (!this.manifest || !this.dir) return;
    const oldW = this.manifest.canvas.width;
    const oldH = this.manifest.canvas.height;
    const sx = newW / oldW;
    const sy = newH / oldH;
    const writes: Array<{ layerId: string; dataUrl: string; w: number; h: number }> = [];
    this.withUndo('图像大小', (m) => {
      m.canvas = { width: Math.round(newW), height: Math.round(newH) };
    });
    for (const layer of this.layers) {
      if (layer.kind !== 'image' || layer.isGroup || !layer.imageFile || !layer.transform) continue;
      const src = this.painted.get(layer.id)?.canvas
        ?? (this.assets.get(layer.imageFile) as HTMLCanvasElement | ImageBitmap | undefined);
      if (!src) continue;
      const t = layer.transform;
      const oldWl = t.width ?? (src as ImageBitmap).width;
      const oldHl = t.height ?? (src as ImageBitmap).height;
      const nw = Math.max(1, Math.round(oldWl * sx));
      const nh = Math.max(1, Math.round(oldHl * sy));
      const cv = document.createElement('canvas');
      cv.width = nw;
      cv.height = nh;
      const c2 = cv.getContext('2d')!;
      c2.imageSmoothingQuality = 'high';
      c2.drawImage(src as CanvasImageSource, 0, 0, nw, nh);
      writes.push({ layerId: layer.id, dataUrl: cv.toDataURL('image/png'), w: nw, h: nh });
    }
    for (const w of writes) {
      const layer = this.layers.find((l) => l.id === w.layerId)!;
      await this.backend.writeImage(this.dir, layer.imageFile!, w.dataUrl);
      this.dataUrls.set(layer.imageFile!, w.dataUrl);
      this.installAsset(layer.imageFile!, await loadBitmap(w.dataUrl));
      layer.transform!.width = w.w;
      layer.transform!.height = w.h;
      layer.transform!.x = Math.round((layer.transform!.x ?? 0) * sx);
      layer.transform!.y = Math.round((layer.transform!.y ?? 0) * sy);
      this.painted.delete(w.layerId);
      this.paintedMasks.delete(w.layerId);
      this.paintedMaskLayers.delete(w.layerId);
    }
    for (const layer of this.layers) {
      if (layer.kind !== 'image' || !layer.mask) continue;
      const src = this.assets.get(layer.mask.file) as HTMLCanvasElement | ImageBitmap | undefined;
      if (!src) continue;
      const nw = Math.max(1, Math.round(newW));
      const nh = Math.max(1, Math.round(newH));
      const cv = document.createElement('canvas');
      cv.width = nw;
      cv.height = nh;
      const c2 = cv.getContext('2d')!;
      c2.imageSmoothingQuality = 'high';
      c2.drawImage(src as CanvasImageSource, 0, 0, nw, nh);
      const dataUrl = cv.toDataURL('image/png');
      await this.backend.writeImage(this.dir, layer.mask.file, dataUrl);
      this.dataUrls.set(layer.mask.file, dataUrl);
      this.installAsset(layer.mask.file, await loadBitmap(dataUrl));
    }
    this.live.invalidateAll();
    this.dirty = true;
    await this.save();
  }

  /** Trim (PS): crop away transparent borders of the composite. */
  trim(): void {
    if (!this.composite || !this.manifest) return;
    const W = this.manifest.canvas.width;
    const H = this.manifest.canvas.height;
    const d = this.composite.getContext('2d')!.getImageData(0, 0, W, H).data;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return; // fully transparent
    this.crop(minX, minY, maxX - minX + 1, maxY - minY + 1);
  }

  async backendDir(): Promise<string | null> {
    return this.dir;
  }

  async backendWriteImage(rel: string, dataUrl: string): Promise<void> {
    if (!this.dir) return;
    await this.backend.writeImage(this.dir, rel, dataUrl);
  }

  attachAsset(rel: string, dataUrl: string): void {
    this.dataUrls.set(rel, dataUrl);
    void (async () => {
      const container = await deepContainerOf(rel, () => dataUrlBytes(dataUrl));
      if (container) {
        const asset = await decodeDeepAsset(await dataUrlBytes(dataUrl), container);
        this.deepAssets.set(rel, asset);
        this.deepBases.set(rel, ditherQuantize(premultiply(asset.rgba), asset.width, asset.height));
        this.assets.set(rel, ditheredViewCanvas(asset) as unknown as DrawableImage);
      } else {
        this.installAsset(rel, await loadBitmap(dataUrl));
      }
      this.live.invalidateAll();
      this.recompose();
    })();
  }

  /** Overwrites a layer's pixels from a doc-size PNG data URL (text re-raster). */
  async writeLayerPixels(layerId: string, docSizeDataUrl: string): Promise<void> {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer?.imageFile || !this.dir) return;
    await this.backend.writeImage(this.dir, layer.imageFile, docSizeDataUrl);
    this.dataUrls.set(layer.imageFile, docSizeDataUrl);
    this.installAsset(layer.imageFile, await loadBitmap(docSizeDataUrl));
    // any paint tiles are stale now — pixels live in the saved PNG
    this.painted.delete(layerId);
    this.live.invalidateLayer(layerId);
  }

  /** Replaces a painted layer mask's PNG outright (distort bake path). */
  async writeMaskPixels(layerId: string, dataUrl: string): Promise<void> {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer?.mask?.file || !this.dir) return;
    await this.backend.writeImage(this.dir, layer.mask.file, dataUrl);
    this.dataUrls.set(layer.mask.file, dataUrl);
    this.installAsset(layer.mask.file, await loadBitmap(dataUrl));
    this.paintedMaskLayers.delete(layerId);
    this.live.invalidateAll();
  }

  /** Ctrl+T fallback: a layer without a transform (brush-painted, or a
   *  full-canvas import) gets one by cropping its current pixels to the ink
   *  bounds and writing them as the layer's PNG — PS shows a boundary box
   *  for any content; the transform mode needs the rect for its handles.
   *  False = nothing to transform right now. */
  async materializeTransformBox(layerId: string): Promise<boolean> {
    const layer = this.layers.find((l) => l.id === layerId);
    const m = this.manifest;
    if (!layer || layer.kind !== 'image' || !m || !this.dir) return false;
    if (layer.transform) return true;
    const W = m.canvas.width;
    const H = m.canvas.height;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const cx = cv.getContext('2d')!;
    const p = this.painted.get(layerId);
    if (p) {
      // painted tiles are the live truth; the base file may be a stale empty
      for (const [tx, ty] of tileCoordsFor(0, 0, W, H)) {
        const t = p.store.tiles.get(tileKey(tx, ty));
        if (t) cx.putImageData(new ImageData(t as Uint8ClampedArray<ArrayBuffer>, TILE, TILE), tx * TILE, ty * TILE);
      }
    } else if (layer.imageFile && this.assets.has(layer.imageFile)) {
      cx.drawImage(this.assets.get(layer.imageFile) as CanvasImageSource, 0, 0, W, H);
    } else {
      return false; // cold asset — nothing decodable to bound yet
    }
    const d = cx.getImageData(0, 0, W, H).data;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return false; // fully transparent
    const box = document.createElement('canvas');
    box.width = maxX - minX + 1;
    box.height = maxY - minY + 1;
    box.getContext('2d')!.drawImage(cv, minX, minY, box.width, box.height, 0, 0, box.width, box.height);
    const dataUrl = box.toDataURL('image/png');
    // never overwrite an imageFile other layers share (importImage reuse)
    const shared = this.layers.filter((l) => l.imageFile === layer.imageFile).length > 1;
    const rel = layer.imageFile && !shared ? layer.imageFile : `images/${layerId}${layer.imageFile ? '.x' : ''}.png`;
    await this.backendWriteImage(rel, dataUrl);
    this.dataUrls.set(rel, dataUrl);
    this.installAsset(rel, await loadBitmap(dataUrl));
    this.painted.delete(layerId);
    this.withUndo('自由变换（定界）', (mm) => {
      const target = mm.layers.find((l) => l.id === layerId)!;
      target.imageFile = rel;
      target.transform = { x: minX, y: minY, width: box.width, height: box.height };
    });
    this.live.invalidateLayer(layerId);
    return true;
  }

  /** Adds an empty image layer above the active one; PNG materializes on save. */
  async addEmptyLayer(): Promise<void> {
    if (!this.manifest || !this.dir) return;
    const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-l`).slice(0, 8);
    const index = this.layers.findIndex((l) => l.id === this.activeLayerId);
    this.withUndo('新建图层', (m) => {
      m.layers.splice(index + 1, 0, { id, name: this.nextLayerName(m), kind: 'image' });
    });
    this.registerEmptyLayer(id);
    this.activeLayerId = id;
    await this.materializeLayerPng(id);
    this.recompose();
  }
}

export { tileCoordsFor, tileKey };
