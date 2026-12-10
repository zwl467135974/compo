/**
 * Editor bootstrap: backend detection, document/viewport/tools/panels wiring,
 * PS keymap, status bar. Dev hook `window.__compo` (DEV only) exposes state
 * and the raw composite for tests.
 */
import './style.css';
import { detectBackend, withOverwriteGuard, type ImportedFile, type McpClientId, type McpHostInfo } from './backend.js';
import { buildMcpSnippets, DEFAULT_BRUSH_PREFS, loadBrushPrefs, loadNewDocPrefs, resetEditorPrefs, saveBrushPrefs, saveNewDocPrefs } from './prefs.js';
import { DocumentModel } from './document.js';
import { removalClosure, removeLayers, toggleClip } from '../../src/clip-stack.js';
import { Viewport } from './viewport.js';
import { LayersPanel, BLEND_LABELS } from './layers-panel.js';
import { Tools } from './tools.js';
import { PaintTools, type PaintState, type PixelTool, type SessionStrokeRecord } from './tools2d.js';
import { journalAppend, journalClear, journalPopTail, journalRead, journalStrokeOf } from './journal.js';
import { copyEngineStroke, handSummary, isConv, replayDensity, strokeOf } from '../../src/paint/hand-strokes.js';
import { maskPlane, versionToCarry } from '../../src/paint/stroke-context.js';
import { armMark, disarmMark, drawMarks, markArmed, markPointerDown, markPointerMove, markPointerUp, openMarksPanel, openRevisions, openSubmitCorrection, type ReviewDeps, handToolLabel } from './review.js';
import { openSolidColorDialog, openToneBandsDialog, type ToneBandsDeps } from './solid.js';
import { openFieldStrokesDialog } from './field-strokes.js';
import { openPaintedPortraitDialog } from './painted-portrait.js';
import { loadSnapshots, restoreSnapshot, snapshotSection, takeSnapshot } from './snapshots.js';
import { openHygieneDialog } from './hygiene.js';
import { openRecipeDialog, type RecipeDeps } from './recipe.js';
import { reopenable } from '../../src/recipe.js';
import { initV2, symmetryAxes } from './v2-brush.js';
import { validatePerspective, assistantRays } from './perspective.js';
import { flattenPathAnchors } from './shape.js';
import { Selection } from './selection.js';
import { adjustmentKindMenu, defaultAdjustment, openAdjustmentDialog, openEffectsDialog, openDirectFilterDialog, openColorRangeDialog, openShapeDialog, openTextRunsDialog } from './dialogs.js';
import { Navigator, Rulers, CommandPalette, toggleFullscreen, type PaletteCommand } from './navigator.js';
import { openHelp } from './help.js';
import { parsePsdFlattened, type ConversionReport } from '../../src/psd.js';
import { openFacePaintPanel } from './face-paint-panel.js';
import { parsePsb, type PsbCanvas } from '../../src/psb.js';
import { decodeCameraBytes, isDecodedImportExt } from './raw-decode.js';
import type { Layer, Manifest, PerspectiveAssist } from '../../src/types.js';
import { planMergeDown } from '../../src/merge-down.js';
import type { ReconcileResult, Side } from './reconcile.js';
import { ANIM_DELAY_MS, LIMITS } from '../../src/types.js';
import { initializeCanvas } from 'ag-psd';
import { wireShortcuts, isTypingTarget, type ShortcutActions } from './shortcuts.js';
import { typedPercent, type DigitBuffer } from './opacity-digits.js';
import { PenInput, afterThePress, penEraserEnd, penPressure, watchPenInput } from './pen-input.js';
import { BOX_RING } from './transform-geometry.js';
import { Keymap } from './keymap.js';
import { TextTool } from './text-tool.js';
import { CloneTools } from './clone.js';
import { ReplaceTool } from './replace.js';
import { HistoryBrush } from './history-brush.js';
import { PatternStamp } from './pattern-stamp.js';
import { PathSelectTool } from './path-select.js';
import { WARP_PRESETS, WARP_LABELS } from './text-warp.js';
import { GRADIENT_BUILTIN_STOPS, loadGradientPresets, saveGradientPreset } from './dialogs.js';
import * as liquifyMod from '../../src/paint/liquify.js';
import { PuppetSession, type PuppetSessionOpts } from './puppet-session.js';
import { refineSelectionMask, type RefineParams } from '../../src/paint/refine-mask.js';
import { snapMaskToEdges } from '../../src/paint/selection-mods.js';
import { CompareView, GridHeat, openCompareDialog, openGridCompareDialog, type GridCompareResult } from './compare.js';
import { openHistogramPanel } from './histogram.js';
import { infoMove, openInfoPanel } from './info-panel.js';
import { traceMaskToSubpaths } from '../../src/paint/trace.js';
import { LENS_DB } from '../../src/lens-data.js';
import { findLens, profileAt, applyLensProfileRGBA } from '../../src/lensfun.js';
import { selectObject, selectSubject, contentAwareFill } from './smart.js';
import { encodePdf } from '../../src/pdf.js';

/** CompressionStream('deflate') emits zlib-wrapped bytes — exactly what PDF
 *  FlateDecode wants, matching node's deflateSync. */
async function browserDeflate(u8: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([u8 as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}
import { openCameraRaw } from './camera-raw.js';
import { openGeometryDialog, openCmykProofDialog, makeScrubbable } from './dialogs.js';
import { showContextMenu, closeContextMenu, type MenuItem } from './context-menu.js';
import { detectUpright } from './upright.js';
import { pngWithDpi } from '../../src/png-dpi.js';
import { mlSubjectMask } from './ml-subject.js';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

const backend = withOverwriteGuard(detectBackend(), (rel) => doc.beforeOverwrite(rel));
const status = {
  tool: $('st-tool'),
  zoom: $('st-zoom'),
  doc: $('st-doc'),
  pos: $('st-pos'),
  history: $('st-history'),
  project: $('st-project'),
};

let viewport: Viewport;
let tools: Tools;
let paint: PaintTools;
let panel: LayersPanel;
let selection: Selection;
let compare: CompareView;
let gridHeat: GridHeat;
let navigator: Navigator;
let rulers: Rulers;
let palette: CommandPalette;
let textTool: TextTool;
let cloneTools: CloneTools;
let replaceTool: ReplaceTool;
let historyBrush: HistoryBrush;
let patternStamp: PatternStamp;
let pathSelectTool: PathSelectTool;
const keymap = new Keymap();

/** the convolution drags of the session, as the conv export and the face-paint
 *  panel read them (one store of stroke records since 2026-11-30; these are
 *  its `kind: "conv"` members) */
type ConvRecord = Extract<SessionStrokeRecord, { kind: 'conv' }>;
const convRecordsOf = (state: PaintState): ConvRecord[] => state.strokeRecords.filter((r): r is ConvRecord => r.kind === 'conv');
/** the paint engine's own records of the session, the v2 export's */
type EngineRecord = Extract<SessionStrokeRecord, { kind?: undefined }>;
const engineRecordsOf = (state: PaintState): EngineRecord[] => state.strokeRecords.filter((r): r is EngineRecord => r.kind === undefined);

const paintState: PaintState = {
  // PS ships black/white — the D reset and this default must agree (✗11)
  fg: [0, 0, 0],
  bg: [255, 255, 255],
  size: 40,
  hardness: 0.8,
  opacity: 1,
  tolerance: 32,
  featherRadius: 4,
  shapeFill: true,
  shapeAlign: true,
  smoothing: 0.5,
  smoothingMode: 'ease',
  symmetryMode: 'off',
  perspectiveSnap: false,
  bucketContiguous: true,
  bucketGapClose: 0,
  bucketExpand: 0,
  bucketSampleAll: false,
  quickMask: false,
  recentColors: [],
  importedPresets: [],
  flow: 0.5,
  v2Extras: {},
  strokeRecords: [],
  selectionMode: 0,
  lineW: 2,
  lineStyle: 'solid',
  lineCap: 'butt',
  cropRatio: null,
  gradientStops: null,
  gradientType: 'linear',
  gradientReverse: false,
  wandSampleAll: false,
  penOp: 'new',
};

function saveBrushPrefsNow(): void {
  saveBrushPrefs(localStorage, {
    size: paintState.size,
    hardness: paintState.hardness,
    opacity: paintState.opacity,
    flow: paintState.flow,
    // the stored field older builds read; its one source is the dialog's size control
    pressureSize: sizeFollowsPen(paintState.v2Extras as Record<string, unknown>),
    smoothing: paintState.smoothing,
    smoothingMode: paintState.smoothingMode,
    v2Extras: (paintState.v2Extras ?? {}) as Record<string, unknown>,
  });
}

function syncBrushControlsFromState(): void {
  const setVal = (id: string, val: string, labelId?: string, labelText?: string): void => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (el) el.value = val;
    if (labelId && labelText !== undefined) {
      const lbl = document.getElementById(labelId);
      if (lbl) lbl.textContent = labelText;
    }
  };
  setVal('opt-size', String(paintState.size), 'opt-size-v', String(paintState.size));
  const hd = Math.round(paintState.hardness * 100);
  setVal('opt-hardness', String(hd), 'opt-hardness-v', `${hd}%`);
  const op = Math.round(paintState.opacity * 100);
  setVal('opt-opacity', String(op), 'opt-opacity-v', `${op}%`);
  const fl = Math.round(paintState.flow * 100);
  setVal('opt-flow', String(fl), 'opt-flow-v', `${fl}%`);
  const ps = document.getElementById('opt-pressure-size') as HTMLInputElement | null;
  if (ps) ps.checked = sizeFollowsPen(paintState.v2Extras as Record<string, unknown>);
  const po = document.getElementById('opt-pressure-opacity') as HTMLInputElement | null;
  if (po) po.checked = opacityFollowsPen(paintState.v2Extras as Record<string, unknown> | undefined);
  const sm = Math.round(paintState.smoothing * 100);
  setVal('opt-smoothing', String(sm), 'opt-smoothing-v', `${sm}%`);
  setVal('opt-smoothing-mode', paintState.smoothingMode);
}

/** Whether the brush takes its size from the pen: the 设置 dialog's size
 *  control — which the options bar's 压感尺寸 box reads and writes too, so
 *  there is one setting — or a drawn size curve with no control chosen (the
 *  curve implies its control in translateExtras). */
function sizeFollowsPen(ex: Record<string, unknown> | undefined): boolean {
  if (!ex) return false;
  return ex.sizeControl === 'penPressure' || (ex.sizeControl === undefined && Array.isArray(ex.sizeCurve));
}

/** Whether the brush takes its opacity from the pen: the 设置 dialog's opacity
 *  control, or a drawn opacity curve with no control chosen (the curve implies
 *  its control in translateExtras). */
function opacityFollowsPen(ex: Record<string, unknown> | undefined): boolean {
  if (!ex) return false;
  return ex.opacityControl === 'penPressure' || (ex.opacityControl === undefined && Array.isArray(ex.opacityCurve));
}

/** The pressure buttons beside Size and Opacity, as Photoshop has them — but
 *  only for someone with a pen: they stay away until one has been seen since
 *  the editor loaded (Compositor `BrushControls`, `PenInput`). */
function syncPenButtons(tool: string = paint.tool): void {
  const show = PenInput.seen && (tool === 'brush' || tool === 'eraser');
  for (const id of ['lbl-pressure-size', 'lbl-pressure-opacity'] as const) {
    const el = $(id) as HTMLElement | null;
    if (el) el.hidden = !show;
  }
}

{
  const savedBrush = loadBrushPrefs(localStorage);
  paintState.size = savedBrush.size;
  paintState.hardness = savedBrush.hardness;
  paintState.opacity = savedBrush.opacity;
  paintState.flow = savedBrush.flow;
  paintState.smoothing = savedBrush.smoothing;
  paintState.smoothingMode = savedBrush.smoothingMode;
  paintState.v2Extras = savedBrush.v2Extras;
  // a tick saved by an older build is the dialog's size control now
  if (savedBrush.pressureSize === true && savedBrush.v2Extras.sizeControl === undefined) savedBrush.v2Extras.sizeControl = 'penPressure';
}

const doc = new DocumentModel(backend, () => renderChrome());

/** last title pushed to the OS window (✗67) — dedupes IPC per render */
let lastWinTitle = '';

/** move tool's 显示变换控件 checkbox (audit ✗14) */
let moveShowBounds = false;

/** internal clipboard (Ctrl+C/X → Ctrl+V — audit ✗26): pixels as a
 *  content-trimmed canvas, centered on paste like PS's default paste */
let clipCanvas: HTMLCanvasElement | null = null;

function copyActivePixels(): boolean {
  const layer = doc.activeLayer();
  if (!layer || layer.kind !== 'image' || layer.isGroup) {
    doc.onStatusHint?.('拷贝：先选中一个普通图像图层');
    return false;
  }
  const rendered = doc.renderLayers([layer.id]);
  if (!rendered) return false;
  const ctx = rendered.getContext('2d')!;
  if (selection?.active) {
    // clip to the selection: the mask's alpha is the reveal strength
    const maskCv = document.createElement('canvas');
    maskCv.width = rendered.width;
    maskCv.height = rendered.height;
    const mctx = maskCv.getContext('2d')!;
    const img = mctx.createImageData(rendered.width, rendered.height);
    const m = selection.mask!;
    const sw = selection.width;
    for (let y = 0; y < rendered.height; y++) {
      for (let x = 0; x < rendered.width; x++) {
        img.data[(y * rendered.width + x) * 4 + 3] = m[y * sw + x] ?? 0;
      }
    }
    mctx.putImageData(img, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(maskCv, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }
  // trim to the content bbox so paste sizes to the pixels, not the canvas
  const d = ctx.getImageData(0, 0, rendered.width, rendered.height).data;
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < rendered.height; y++) {
    for (let x = 0; x < rendered.width; x++) {
      if (d[(y * rendered.width + x) * 4 + 3] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) {
    doc.onStatusHint?.('拷贝：选区/图层内没有不透明像素');
    return false;
  }
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d')!.drawImage(rendered, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  clipCanvas = out;
  doc.onStatusHint?.(`已拷贝 ${out.width} × ${out.height}px`);
  return true;
}

function cutActivePixels(): void {
  const layer = doc.activeLayer();
  if (!layer || layer.kind !== 'image' || layer.isGroup) {
    doc.onStatusHint?.('剪切：先选中一个普通图像图层');
    return;
  }
  if (!copyActivePixels()) return;
  doc.applyPixelsToLayer(
    layer.id,
    '剪切',
    (d) => {
      for (let i = 3; i < d.length; i += 4) d[i] = 0;
    },
    selection?.active ? selection.mask : null,
  );
  renderChrome();
}

/** Arrow-key nudging (audit ✗48): selection tools nudge the OUTLINE,
 *  everything else nudges the active/selected layers. Shift = 10px. Alt
 *  moves a copy instead — of the layers, by the same step, the originals
 *  where they were, one undo step (Compositor's `duplicateAndNudgeLayer`). */
/** The one shape layer in the selection, when the selection is exactly one
 *  layer and it is a shape. */
function soleShapeLayer(): Layer | null {
  const ids = doc.selectionIds();
  if (ids.length !== 1) return null;
  const layer = doc.layers.find((l) => l.id === ids[0]);
  return layer?.shape ? layer : null;
}

/** While the options bar's 对齐边缘 is being applied to the selected layer:
 *  the box keeps what was ticked until the layer says so. */
let shapeAlignBusy = false;

/** The options bar's 对齐边缘 shows the selected shape layer's own flag, and
 *  the next shape's when nothing or several are selected. */
function syncShapeAlignBox(): void {
  if (shapeAlignBusy) return;
  const input = $('opt-shape-align') as HTMLInputElement | null;
  if (!input) return;
  const layer = soleShapeLayer();
  input.checked = layer ? layer.shape!.alignEdges === true : paintState.shapeAlign;
  input.parentElement!.title = layer
    ? '对齐边缘——这个形状图层的开关：渲染时把它画出的范围贴到整像素上（一步撤销）'
    : '对齐边缘：下一个形状图层渲染时把画出的范围贴到整像素上——落在像素边界上的边保持锐利，曲线照旧抗锯齿';
}

function nudgeActive(dx: number, dy: number, big: boolean, alt = false): void {
  const step = big ? 10 : 1;
  const d = dx * step;
  const e = dy * step;
  const selTool = ['marquee', 'ellipse-marquee', 'lasso', 'poly-lasso', 'wand'].includes(paint.tool);
  if (selTool && selection?.active) {
    selection.translate(d, e);
    renderChrome();
    return;
  }
  // PS: with a mask target active, arrows nudge the unlinked mask alone
  if (paint.paintTarget === 'mask') {
    const ml = doc.activeLayer();
    if (ml?.mask?.maskLinked === false && ml.mask.maskPlacement) {
      doc.withUndo('微移蒙版', (mm) => {
        const layer = mm.layers.find((x) => x.id === ml.id)!;
        layer.mask!.maskPlacement!.x += d;
        layer.mask!.maskPlacement!.y += e;
      });
      doc.recompose();
      renderChrome();
      return;
    }
  }
  const ids = doc.selectedIds.size ? [...doc.selectedIds] : doc.activeLayerId ? [doc.activeLayerId] : [];
  // pixels and solids both: a solid's box is the canvas until it is moved
  const targets = ids
    .map((id) => doc.layers.find((l) => l.id === id))
    .filter((l): l is NonNullable<typeof l> => !!l && (l.kind === 'image' || l.kind === 'solid') && !l.isGroup && !l.locked);
  if (!targets.length) return;
  if (alt) {
    void doc.duplicateLayers(targets.map((t) => t.id), undefined, { dx: d, dy: e }).then(renderChrome).catch(showError);
    return;
  }
  doc.withUndo('微移图层', (mm) => {
    for (const t of targets) {
      const layer = mm.layers.find((l) => l.id === t.id)!;
      layer.transform = layer.transform ?? { x: 0, y: 0, width: mm.canvas.width, height: mm.canvas.height };
      layer.transform.x = (layer.transform.x ?? 0) + d;
      layer.transform.y = (layer.transform.y ?? 0) + e;
    }
  });
  doc.recompose();
  renderChrome();
}

/** The selected layers' opacity — the active layer's when none is selected
 *  (`activeOnly`: the active layer's whatever is selected) — one undo entry. */
function setLayersOpacity(value: number, activeOnly = false): void {
  const ids = activeOnly || doc.selectedIds.size === 0 ? (doc.activeLayerId ? [doc.activeLayerId] : []) : doc.selectionIds();
  const targets = ids.map((id) => doc.layers.find((l) => l.id === id)).filter((l): l is NonNullable<typeof l> => !!l);
  if (!targets.length) return;
  doc.withUndo('设置不透明度', (m) => {
    for (const t of targets) m.layers.find((x) => x.id === t.id)!.opacity = value;
  });
  doc.recompose();
  renderChrome();
}

async function pasteClipboard(): Promise<void> {
  if (!clipCanvas || !doc.manifest) return;
  const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-p`).slice(0, 8);
  const rel = `images/${id}.png`;
  const dataUrl = clipCanvas.toDataURL('image/png');
  const dir = await doc.backendDir();
  if (!dir) return;
  await doc.backendWriteImage(rel, dataUrl);
  doc.attachAsset(rel, dataUrl);
  const before = doc.snapshot();
  const m = doc.manifest;
  m.layers.push({
    id, name: '粘贴的图层', kind: 'image', imageFile: rel,
    transform: {
      x: Math.round((m.canvas.width - clipCanvas.width) / 2),
      y: Math.round((m.canvas.height - clipCanvas.height) / 2),
      width: clipCanvas.width, height: clipCanvas.height,
    },
  });
  doc.pushManifestHistory(before, '粘贴');
  doc.activeLayerId = id;
  doc.recompose();
  renderChrome();
}

function renderChrome(): void {
  const m = doc.manifest;
  $('doc-title').textContent = m ? `${doc.dir?.split(/[\\/]/).pop() ?? ''} — compo` : 'compo';
  $('doc-dirty').textContent = doc.dirty ? '●' : '';
  status.zoom.textContent = `${Math.round(viewport.zoom * 100)}%`;
  status.doc.textContent = m ? `${m.canvas.width} × ${m.canvas.height}` : '';
  status.history.textContent = `撤销 ${doc.pastCount} · 重做 ${doc.futureCount}`;
  status.project.textContent = doc.dir ?? '';
  // OS window title tracks the document and zoom (PS: filename @ zoom%)
  const winTitle = m
    ? `${doc.dir?.split(/[\\/]/).pop() ?? 'untitled'}${doc.dirty ? ' *' : ''} @ ${Math.round(viewport.zoom * 100)}% — compo`
    : 'compo';
  if (winTitle !== lastWinTitle) {
    lastWinTitle = winTitle;
    backend.setWindowTitle(winTitle);
  }
  panel.render();
  renderPathList();
  viewport.draw();
  refreshTimeline();
  renderTabs(); // active-tab dirty dot (✗41)
  // the transform bar follows the transform itself, not the canvas tool:
  // Ctrl+T opens a transform inside the Move tool and never switched tools
  const transformBar = $('opt-transform') as HTMLElement | null;
  if (transformBar) transformBar.hidden = !tools?.transforming;
  if (tools?.transforming) syncTransformBar();
  // the shape tools' and the pen's 对齐边缘 follows the selection
  if (paint && (paint.tool.startsWith('shape-') || paint.tool === 'pen')) syncShapeAlignBox();
  // no-document state shows the welcome screen, not dead editor chrome (✗33)
  document.body.classList.toggle('no-doc', !m);
  window.dispatchEvent(new CustomEvent('compo:doc-changed'));
  // selecting a text layer with the type tool mirrors its properties into
  // the options bar (audit ✗9 — no session needed)
  if (paint && textTool && paint.tool === 'type' && !textTool.active) {
    const l = doc.activeLayer();
    if (l?.text) {
      textTool.adoptSpec(l.text);
      (window as unknown as { __syncTextBar?: () => void }).__syncTextBar?.();
    }
  }
}

let lastKnownStat: { mtimeMs: number; size: number } | null = null;
// our own saves race the external watcher: it polls every 1.5s and can see
// the new mtime BEFORE lastKnownStat catches up, read it as an agent's write
// and reload the doc mid-edit (undo stack wiped, view reset — artists saw
// the canvas flick to unexpected content). Saves claim a guard window the
// watcher must silently adopt through.
let selfSaveGuardUntil = 0;
// …and a slow save (every painted layer's PNG is written first) outlives
// that window: the flag holds the watcher off until the save has re-read
// the file's stats, or it would adopt our own write as an external one.
let selfSaveInFlight = false;

/** Saves the document and re-syncs the watch. Resolves false when an external
 *  write is still waiting for the owner (nothing was saved); true when disk
 *  and document are one — what a snapshot needs before it is taken. */
async function saveAndSync(silent = false): Promise<boolean> {
  selfSaveGuardUntil = Date.now() + 4000;
  selfSaveInFlight = true;
  try {
    // a background import write may still be flushing PNGs to disk — the
    // manifest must not land before the files it references exist
    if (doc.pendingAssetWrites) await doc.pendingAssetWrites;
    // never clobber a concurrent external write: if the disk manifest moved
    // since our last sync, another hand wrote it — merge that write first,
    // per layer, and save the result. Saving here as-is would silently
    // destroy it.
    if (doc.dir) {
      const st = await backend.statManifest(doc.dir).catch(() => null);
      if (st && lastKnownStat && (st.mtimeMs !== lastKnownStat.mtimeMs || st.size !== lastKnownStat.size)) {
        selfSaveGuardUntil = 0; // watcher may ask on its next poll
        const settled = await syncExternal();
        if (!settled) {
          showToast('检测到外部修改，等你确认后再保存');
          return false;
        }
        // a merge can leave the document equal to the disk
        if (!doc.dirty) return true;
      }
    }
    await doc.save();
    if (doc.dir) lastKnownStat = await backend.statManifest(doc.dir).catch(() => null);
    if (!silent) showToast('已保存');
    return true;
  } finally {
    selfSaveInFlight = false;
  }
}

/** 图层 › 历史记录… › 创建快照: what is on disk is what is kept, so save first */
async function takeSnapshotAction(name: string): Promise<void> {
  if (!doc.dir || !doc.manifest) return;
  if (!(await saveAndSync(true))) {
    showToast('有外部修改等你确认——处理之后再建快照', 5000);
    return;
  }
  await loadSnapshots(doc);
  const before = doc.snapshots?.length ?? 0;
  const s = await takeSnapshot(doc, name || `快照 ${before + 1}`, doc.historyLabels().past.at(-1));
  showToast(`已创建快照「${s.name}」`, 3000);
}

/** 图层 › 历史记录… › 回到: the state being left is kept as a snapshot of
 *  its own, then the project is put back and reopened from disk — the undo
 *  stack starts again at the snapshot. */
async function restoreSnapshotAction(id: string): Promise<void> {
  if (!doc.dir || !doc.manifest) return;
  if (!(await saveAndSync(true))) {
    showToast('有外部修改等你确认——处理之后再回到快照', 5000);
    return;
  }
  await loadSnapshots(doc);
  const target = doc.snapshots?.find((s) => s.id === id);
  if (!target) {
    showToast('找不到这个快照', 4000);
    return;
  }
  await takeSnapshot(doc, `回到「${target.name}」之前`, doc.historyLabels().past.at(-1));
  const report = await restoreSnapshot(doc, id);
  const dir = doc.dir;
  await openProject(dir);
  if (report.missing.length) {
    showError(`已回到快照「${target.name}」，但 ${report.missing.length} 个文件没有留住旧版本（快照之后被编辑器之外的操作改写过），它们还是现在的像素：\n${report.missing.join('\n')}`);
  } else {
    showToast(`已回到快照「${target.name}」；离开时的状态存成了快照「回到「${target.name}」之前」`, 6000);
  }
}

type NoticeTone = 'neutral' | 'info' | 'good' | 'warn' | 'bad';

/** Transient status pill — structured non-modal notice supporting tones
 *  (neutral/info/good/warn/bad). Errors keep using showError: they must persist. */
function showToast(text: string, holdMs = 1600, tone: NoticeTone = 'info'): void {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.append(el);
  }
  el.textContent = text;
  el.className = `show tone-${tone}`;
  clearTimeout((el as HTMLElement & { __t?: ReturnType<typeof setTimeout> }).__t);
  (el as HTMLElement & { __t?: ReturnType<typeof setTimeout> }).__t =
    setTimeout(() => el!.classList.remove('show'), holdMs);
}

function hideToast(): void {
  const el = document.getElementById('toast');
  if (el) {
    clearTimeout((el as HTMLElement & { __t?: ReturnType<typeof setTimeout> }).__t);
    el.classList.remove('show');
  }
}

async function openProject(dir: string): Promise<void> {
  const data = await backend.readProject(dir).catch((e: unknown) => {
    const s = e instanceof Error ? e.message : String(e);
    // the raw Rust error ("…manifest.json: 系统找不到指定的文件") reads like
    // an app bug to artists — explain what a project folder is instead
    if (s.includes('manifest.json')) {
      throw new Error(`「${dir.split(/[\\/]/).pop() ?? dir}」不是 compo 项目：文件夹里缺少 manifest.json。\n打开 PSD / 图片请用「打开图片 / PSD…」，或从欢迎页「新建」。`);
    }
    throw e;
  });
  await doc.load(data);
  const canvas = (data.manifest as { canvas: { width: number; height: number } }).canvas;
  selection.resize(canvas.width, canvas.height);
  viewport.resetRotation();
  // saved guides reappear (they were written on every edit but never read
  // back — half of audit ✗31's destructive editing story)
  const savedGuides = (data.manifest as { guides?: Array<{ axis: 'horizontal' | 'vertical'; position: number }> }).guides;
  rulers.guides = (savedGuides ?? []).map((g) => ({ axis: g.axis, position: g.position }));
  lastKnownStat = await backend.statManifest(dir).catch(() => null);
  viewport.fit();
  renderChrome();
  $('start-overlay').hidden = true;
  pushRecent(dir);
  pushTab(dir);
  // strokes the last session painted into this project and never saved
  void recoverJournal(dir);
}

/** The project directory is the truth — never let edits live only in memory.
 *  Autosaves dirty docs every few seconds and re-syncs the external-watch
 *  baseline so our own writes don't look like an agent's change. */
function startAutosave(): void {
  setInterval(() => {
    if (!doc.dirty || !doc.manifest) return;
    // never write mid-gesture or under a modal (audit ✗52): PS never
    // auto-overwrites the working file while a stroke/transform/dialog
    // live-preview is in flight
    if (document.querySelector('.dialog-wrap') || textTool?.active || paint?.strokeActive || tools?.dragActive) return;
    void saveAndSync().catch(() => {});
  }, 3000);
  // best-effort flush on window close — the interval is the real net
  window.addEventListener('beforeunload', () => {
    if (doc.dirty && doc.manifest) void saveAndSync().catch(() => {});
  });
}

/** External-change watch (M6): agents write the project while it is open.
 *  The write is merged per layer (reconcile.ts) instead of being offered as
 *  the whole document to one side: the other hand's layers apply, the
 *  owner's unsaved work stays, and what both changed is put to the owner by
 *  name. The merge is one undo step — 撤销 rejects it. */
let externalAsking = false;
let externalBusy = false;
async function checkExternal(): Promise<void> {
  if (!doc.dir || externalAsking || externalBusy) return;
  const stat = await backend.statManifest(doc.dir).catch(() => null);
  if (!stat) return;
  if (!lastKnownStat) {
    lastKnownStat = stat;
    return;
  }
  if (stat.mtimeMs === lastKnownStat.mtimeMs && stat.size === lastKnownStat.size) return;
  if (selfSaveInFlight || Date.now() < selfSaveGuardUntil) return; // our own write is in flight — re-check next tick (NEVER baseline here: an external write during the window would be swallowed forever)
  await syncExternal();
}

function startExternalWatch(): void {
  setInterval(() => { void checkExternal(); }, 1500);
}

/** the document follows an adopted external write: the canvas may have changed size */
function afterExternalSync(): void {
  const canvas = doc.manifest?.canvas;
  if (canvas && (selection.width !== canvas.width || selection.height !== canvas.height)) {
    selection.resize(canvas.width, canvas.height);
  }
  renderChrome();
}

/** Merges the external write now on disk into the open document. Resolves
 *  false while the owner is still being asked; true once disk and document
 *  are settled — merged, or the owner kept their own version of everything. */
async function syncExternal(): Promise<boolean> {
  if (!doc.dir || !doc.manifest || externalBusy) return false;
  externalBusy = true;
  try {
    const theirs = (await backend.readManifest(doc.dir).catch(() => null)) as Manifest | null;
    const stat = await backend.statProject(doc.dir).catch(() => null);
    if (!theirs || !stat?.manifest) return true; // unreadable: nothing to merge, and not ours to fix
    const r = await doc.adoptExternal(theirs, stat);
    if (!r.conflicts.length) {
      lastKnownStat = stat.manifest;
      afterExternalSync();
      showToast(r.applied.length ? `已合并外部的 ${r.applied.length} 处修改（可撤销）` : '已同步外部修改', 2600, 'good');
      return true;
    }
    if (externalAsking) return false;
    externalAsking = true;
    let answers: Record<string, Side> | null;
    try {
      answers = await openReconcileDialog(r);
    } finally {
      externalAsking = false;
    }
    lastKnownStat = stat.manifest;
    if (answers === null) {
      // the owner's version wins: nothing is adopted, the next save is theirs
      doc.dirty = true;
      showToast('已忽略外部修改——下次保存以你的版本为准');
      return true;
    }
    const merged = await doc.adoptExternal(theirs, stat, answers);
    afterExternalSync();
    const kept = merged.conflicts.filter((c) => answers![c.key] !== 'theirs').length;
    showToast(kept ? `已合并外部的修改，${kept} 处保留了你的设置（可撤销）` : `已合并外部的 ${merged.applied.length} 处修改（可撤销）`);
    return true;
  } catch (e) {
    showError(`合并外部修改失败：${e instanceof Error ? e.message : String(e)}`);
    return true; // re-baselined by the caller's next successful poll
  } finally {
    externalBusy = false;
  }
}

/** The owner's half of a merge the manifest could not finish: what will be
 *  adopted, and each conflict with both hands. Resolves with the answers, or
 *  null when the owner keeps their own version of everything (nothing is
 *  adopted — the next save is theirs). */
function openReconcileDialog(r: ReconcileResult): Promise<Record<string, Side> | null> {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const box = document.createElement('div');
    box.className = 'dialog reconcile';
    box.innerHTML = `<div class="dialog-head"><span>外部修改</span><span class="dialog-actions">
        <button data-act="theirs" title="每一处都采用 agent 的">全部采用</button>
        <button data-act="ok">合并</button>
        <button data-act="mine" title="不合并：下次保存以你的版本为准">全部保留我的</button>
      </span></div>
      <div class="dialog-body"><p class="dlg-msg"></p><div class="reconcile-list"></div></div>`;
    box.querySelector('.dlg-msg')!.textContent = '工程被外部修改（agent？）。能直接合并的会合并；两边都改了的，由你定。合并之后可以撤销。';
    const list = box.querySelector('.reconcile-list')!;
    const section = (title: string): void => {
      const h = document.createElement('div');
      h.className = 'dlg-section';
      h.textContent = title;
      list.append(h);
    };
    if (r.applied.length) {
      section(`直接合并（${r.applied.length} 处）`);
      const ul = document.createElement('ul');
      ul.className = 'reconcile-notes';
      for (const note of r.applied) {
        const li = document.createElement('li');
        li.textContent = note;
        ul.append(li);
      }
      list.append(ul);
    }
    section(`需要你定（${r.conflicts.length} 处）`);
    const pick: Record<string, Side> = {};
    const rows = new Map<string, HTMLElement>();
    const paint = (key: string): void => {
      for (const b of rows.get(key)!.querySelectorAll('button')) b.classList.toggle('on', b.dataset.side === pick[key]);
    };
    for (const c of r.conflicts) {
      pick[c.key] = 'mine'; // the owner's work is never dropped by a default
      const row = document.createElement('div');
      row.className = 'reconcile-row';
      row.innerHTML = `<span class="what"></span><span class="pick"><button data-side="mine">保留我的</button><button data-side="theirs">采用 agent 的</button></span>`;
      row.querySelector('.what')!.textContent = c.what;
      for (const b of row.querySelectorAll('button')) {
        b.addEventListener('click', () => { pick[c.key] = b.dataset.side as Side; paint(c.key); });
      }
      rows.set(c.key, row);
      list.append(row);
    }
    for (const key of Object.keys(pick)) paint(key);
    const done = (v: Record<string, Side> | null): void => {
      wrap.remove();
      window.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    box.querySelector('[data-act="ok"]')!.addEventListener('click', () => done({ ...pick }));
    box.querySelector('[data-act="theirs"]')!.addEventListener('click', () => {
      for (const key of Object.keys(pick)) pick[key] = 'theirs';
      done({ ...pick });
    });
    box.querySelector('[data-act="mine"]')!.addEventListener('click', () => done(null));
    const onKey = (e: KeyboardEvent): void => {
      e.stopPropagation();
      if (e.key === 'Enter') done({ ...pick });
      else if (e.key === 'Escape') done(null);
    };
    window.addEventListener('keydown', onKey, true);
    wrap.append(box);
    document.body.append(wrap);
    (box.querySelector('[data-act="ok"]') as HTMLElement).focus();
  });
}

/** Per-tool options-bar composition (audit ✗1/✗3/✗7/✗29): every paint-tip
 *  tool gets the size/hardness/opacity controls it actually consumes, the
 *  gradient/view/hint groups cover the rest — no tool shows a blank bar. */
const TIP_TOOLS = new Set(['brush', 'eraser', 'clone', 'heal', 'spot-heal', 'color-replace', 'background-eraser', 'pattern-stamp', 'history']);
const STRENGTH_TOOLS = new Set(['blur', 'smudge', 'warp', 'dodge', 'burn', 'sponge']); // opacity = 强度

/** Per-tool canvas cursors (audit ✗47): PS gives every tool its precise
 *  cursor — the paint family keeps its on-canvas circle and takes a
 *  crosshair, view tools take grab/zoom, type takes the I-beam. */
const TOOL_CURSORS: Record<string, string> = {
  move: 'default',
  eyedropper: 'crosshair',
  hand: 'grab',
  zoom: 'zoom-in',
  crop: 'crosshair',
  brush: 'crosshair', eraser: 'crosshair', blur: 'crosshair', smudge: 'crosshair', warp: 'crosshair',
  dodge: 'crosshair', burn: 'crosshair', sponge: 'crosshair',
  clone: 'crosshair', heal: 'crosshair', 'spot-heal': 'crosshair', 'color-replace': 'crosshair', 'background-eraser': 'crosshair', 'pattern-stamp': 'crosshair', history: 'crosshair',
  marquee: 'crosshair', 'ellipse-marquee': 'crosshair', lasso: 'crosshair', 'poly-lasso': 'crosshair', bucket: 'crosshair', 'lasso-fill': 'crosshair',
  wand: 'crosshair', gradient: 'crosshair', pen: 'crosshair',
  'shape-rect': 'crosshair', 'shape-roundrect': 'crosshair', 'shape-ellipse': 'crosshair', 'shape-line': 'crosshair',
  type: 'text',
  'rotate-view': 'grab',
  transform: 'move',
};

function setToolUI(tool: string): void {
  document.querySelectorAll('#toolbar .tool').forEach((b) => {
    (b as HTMLElement).classList.toggle('active', (b as HTMLElement).dataset.tool === tool);
  });
  status.tool.textContent = tool;
  ($('viewport') as HTMLCanvasElement).style.cursor = TOOL_CURSORS[tool] ?? 'default';
  const tip = TIP_TOOLS.has(tool) || STRENGTH_TOOLS.has(tool);
  ($('opt-brush') as HTMLElement).hidden = !tip;
  // clone/heal/spot-heal paint with size+hardness+opacity; blur/smudge/warp
  // have no tip hardness and no stroke smoothing — hide what they ignore
  ($('lbl-hardness') as HTMLElement).hidden = STRENGTH_TOOLS.has(tool);
  ($('lbl-smoothing') as HTMLElement).hidden = tool !== 'brush' && tool !== 'eraser';
  ($('lbl-smoothing-mode') as HTMLElement).hidden = tool !== 'brush' && tool !== 'eraser';
  ($('lbl-symmetry') as HTMLElement).hidden = tool !== 'brush';
  const bucketShow = tool === 'bucket';
  for (const id of ['lbl-bucket-contiguous', 'lbl-bucket-gap', 'lbl-bucket-expand', 'lbl-bucket-sampleall'] as const) {
    ($(id) as HTMLElement).hidden = !bucketShow;
  }
  ($('lbl-persp-snap') as HTMLElement).hidden = tool !== 'brush';
  // brush engine controls apply to both brush and eraser routes; the pressure
  // buttons only once a pen has been seen
  const v2Show = tool === 'brush' || tool === 'eraser';
  for (const id of ['lbl-flow', 'opt-v2-settings'] as const) {
    ($(id) as HTMLElement).hidden = !v2Show;
  }
  syncPenButtons(tool);
  $('lbl-opacity-name').textContent = STRENGTH_TOOLS.has(tool) ? '强度' : '不透明度';
  ($('opt-grad') as HTMLElement).hidden = tool !== 'gradient';
  ($('opt-view') as HTMLElement).hidden = !(tool === 'zoom' || tool === 'hand');
  const HINTS: Record<string, string> = {
    'eyedropper': '点击取前景色 · Alt+点击取背景色（画布上有取样圆环）',
    'pen': '点击落点 · 拖动曲率 · 回到起点/Enter/双击闭合为选区 · Esc 取消',
    'rotate-view': '拖动旋转视图 · Esc 复位',
    'hand': '拖动平移（空格随时同效）',
    'zoom': '点击放大 · Alt+点击缩小',
  };
  const hint = $('opt-hint') as HTMLElement;
  hint.hidden = !(tool in HINTS) || tool === 'hand' || tool === 'zoom';
  if (!hint.hidden) hint.textContent = HINTS[tool];
  // 油漆桶共用魔棒组（容差+采样——PS 油漆桶同样有这两项）
  ($('opt-wand') as HTMLElement).hidden = tool !== 'wand' && tool !== 'bucket';
  ($('opt-spot') as HTMLElement).hidden = tool !== 'spot-heal';
  const isReplace = tool === 'color-replace' || tool === 'background-eraser';
  replaceTool.mode = tool === 'background-eraser' ? 'erase' : 'replace';
  ($('opt-replace') as HTMLElement | null)!.hidden = !isReplace;
  // the shared panel reshapes per tool: the colour mode and find-edges are
  // colour-replace-only, Protect Foreground Color is background-eraser-only;
  // the tolerance slider follows each tool's stored value (PS keeps per-tool)
  ($('opt-replace-mode-row') as HTMLElement | null)!.hidden = tool !== 'color-replace';
  ($('opt-replace-finde') as HTMLElement | null)!.hidden = tool !== 'color-replace';
  ($('opt-bg-erase-protect-row') as HTMLElement | null)!.hidden = tool !== 'background-eraser';
  if (isReplace) {
    const tol = Math.round((tool === 'background-eraser' ? replaceTool.eraseSettings.tolerance : replaceTool.settings.tolerance) * 100);
    ($('opt-replace-tol') as HTMLInputElement).value = String(tol);
    ($('opt-replace-tol-v') as HTMLElement).textContent = `${tol}%`;
    if (tool === 'background-eraser') ($('opt-bg-erase-protect') as HTMLInputElement).checked = replaceTool.eraseSettings.protectForeground;
    const lim = $('opt-replace-limits') as HTMLSelectElement;
    if ((lim.value === 'find-edges') && tool !== 'color-replace') lim.value = 'contiguous';
  }
  ($('opt-history') as HTMLElement | null)!.hidden = tool !== 'history';
  if (tool === 'history') {
    ($('opt-history-src') as HTMLElement | null)!.textContent = `源：${historyBrush.sourceLabel}`;
    const ht = Math.round(historyBrush.tolerance * 100);
    ($('opt-history-tol') as HTMLInputElement).value = String(ht);
    ($('opt-history-tol-v') as HTMLElement).textContent = String(ht);
  }
  ($('opt-pattern') as HTMLElement | null)!.hidden = tool !== 'pattern-stamp';
  if (tool === 'pattern-stamp') {
    const sel = $('opt-pattern-file') as HTMLSelectElement;
    const cands = patternStamp.candidates();
    const prev = patternStamp.pattern;
    sel.innerHTML = cands.map((c) => `<option value="${c}">${c.replace(/^images\//, '')}</option>`).join('');
    if (!cands.length) {
      patternStamp.pattern = null;
      sel.innerHTML = '<option value="">（先放一张图像进项目）</option>';
    } else {
      if (!prev || !cands.includes(prev)) patternStamp.pattern = cands[0];
      if (patternStamp.pattern) sel.value = patternStamp.pattern;
    }
    ($('opt-pattern-aligned') as HTMLInputElement).checked = patternStamp.aligned;
    ($('opt-pattern-mode') as HTMLSelectElement).value = patternStamp.mode;
  }
  ($('opt-paths') as HTMLElement | null)!.hidden = tool !== 'path-select';
  if (tool === 'path-select') {
    ($('ps-path') as HTMLElement).classList.toggle('active', pathSelectTool.mode === 'path');
    ($('ps-direct') as HTMLElement).classList.toggle('active', pathSelectTool.mode === 'direct');
  }
  ($('opt-selmode') as HTMLElement | null)!.hidden = !(tool === 'marquee' || tool === 'ellipse-marquee' || tool === 'wand' || tool === 'lasso' || tool === 'poly-lasso');
  ($('opt-shape') as HTMLElement).hidden = !tool.startsWith('shape-');
  ($('opt-pen') as HTMLElement | null)!.hidden = tool !== 'pen';
  ($('opt-line-opts') as HTMLElement | null)!.hidden = tool !== 'shape-line';
  ($('opt-align') as HTMLElement | null)!.hidden = !(tool.startsWith('shape-') || tool === 'pen');
  ($('opt-text') as HTMLElement).hidden = tool !== 'type';
  ($('opt-move') as HTMLElement | null)!.hidden = !(tool === 'move' || tool === 'transform');
  // the PS transform options bar (✗35) — numeric workbench + visible ✓/✗ — is
  // shown by renderChrome while a transform is open: no key, button or menu
  // ever selected "transform" as the canvas tool, and read off that tool the
  // bar was unreachable from the day it was built
  ($('opt-crop') as HTMLElement | null)!.hidden = tool !== 'crop';
}

/** fills the transform bar from the active layer's transform, or from the
 *  unlinked mask's placement while the mask target is selected */
function syncTransformBar(): void {
  const l = doc.activeLayer();
  const mask = tools.maskTransformTarget();
  const t = mask ?? l?.transform;
  if (!t) return;
  // a field being typed in keeps what is typed: its live edit already moved the layer
  const set = (id: string, v: number): void => {
    const field = $(id) as HTMLInputElement;
    if (document.activeElement !== field) field.value = String(v);
  };
  set('tf-x', Math.round((t.x ?? 0) * 10) / 10);
  set('tf-y', Math.round((t.y ?? 0) * 10) / 10);
  const asset = doc.assets.get(l?.imageFile ?? '');
  set('tf-w', Math.round((t.width ?? asset?.width ?? 0) * 10) / 10);
  set('tf-h', Math.round((t.height ?? asset?.height ?? 0) * 10) / 10);
  set('tf-r', Math.round(((t as { rotation?: number }).rotation ?? 0) * 10) / 10);
  ($('tf-r') as HTMLInputElement).disabled = !!mask;
}

/** The cursor a live transform set on the canvas, '' when it set none. */
let transformCursor = '';

/** The pointer over a live transform: a resize arrow on a corner, the rotate
 *  pointer just outside one, the move pointer elsewhere — the one its press
 *  started with, held through the drag (Tools.cursorAt). The tool's own
 *  pointer comes back once the transform has ended. */
function syncTransformCursor(x: number, y: number): void {
  const canvas = $('viewport') as HTMLCanvasElement;
  if (!tools.transforming) {
    if (transformCursor) {
      transformCursor = '';
      canvas.style.cursor = TOOL_CURSORS[paint.tool] ?? 'default';
    }
    return;
  }
  const css = tools.cursorAt(x, y);
  if (css !== transformCursor) {
    transformCursor = css;
    canvas.style.cursor = css;
  }
}

function hexToRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/** Topmost text layer whose rendered glyph box contains the doc point
 *  (measured line extents — the layer transform is canvas-sized, useless
 *  for hit-testing). PS: the type tool clicks INTO existing text. */
function findTextAt(docX: number, docY: number): { id: string } | null {
  const measure = document.createElement('canvas').getContext('2d')!;
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const l = doc.layers[i];
    if (l.kind !== 'image' || !l.text || l.visible === false) continue;
    const spec = l.text;
    if (spec.path) continue; // path text has no box — edit via the panel
    measure.font = `${spec.italic ? 'italic ' : ''}${spec.bold ? '700 ' : ''}${spec.size}px ${spec.font}`;
    const lines = spec.content.split('\n');
    const w = Math.max(24, ...lines.map((line) => measure.measureText(line).width));
    const h = lines.length * spec.size * (spec.lineHeight ?? 1.25);
    const ox = spec.originX ?? 32;
    const oy = spec.originY ?? 32;
    if (spec.direction === 'vertical') {
      // 直排: columns march LEFT from the origin; a generous box beats
      // replicating the wrap math here
      const pitch = spec.size * (spec.lineHeight ?? 1.25);
      const cols = Math.max(1, Math.ceil(spec.content.length / Math.max(1, Math.floor((spec.boxH ?? 800) / spec.size))));
      if (docX >= ox - cols * pitch - 6 && docX <= ox + 30 && docY >= oy - 4 && docY <= oy + (spec.boxH ?? 800) + 8) return { id: l.id };
      continue;
    }
    if (spec.warp) {
      // warped glyphs can leave the unwarped box entirely (an up-arc lifts
      // the middle by up to ~60% of the width) — a generous box keeps the
      // click-on-glyphs edit path working
      const lift = w * 0.7;
      if (docX >= ox - 6 && docX <= ox + w + 10 && docY >= oy - lift && docY <= oy + h + lift) return { id: l.id };
      continue;
    }
    if (docX >= ox - 6 && docX <= ox + w + 10 && docY >= oy - 4 && docY <= oy + h + 8) return { id: l.id };
  }
  return null;
}

/** PS 路径文字 entry: with a pen-path shape layer ACTIVE, clicking on the
 *  path with the type tool starts a path-text session along it. */
function activePathAt(docX: number, docY: number): Array<{ x: number; y: number }> | null {
  const l = doc.layers.find((x) => x.id === doc.activeLayerId);
  const t = l?.transform;
  if (!l?.shape || l.shape.kind !== 'path' || !l.shape.points?.length || !t) return null;
  const tw = t.width ?? l.shape.x1;
  const th = t.height ?? l.shape.y1;
  const sx = tw / (l.shape.x1 || tw);
  const sy = th / (l.shape.y1 || th);
  const pts = l.shape.points.map((p) => ({ x: (t.x ?? 0) + p.x * sx, y: (t.y ?? 0) + p.y * sy }));
  const dist2 = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
    const vx = bx - ax, vy = by - ay;
    const tt = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / ((vx * vx + vy * vy) || 1)));
    return (px - ax - vx * tt) ** 2 + (py - ay - vy * tt) ** 2;
  };
  for (let i = 1; i < pts.length; i++) {
    if (dist2(docX, docY, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= 12 * 12) return pts;
  }
  return null;
}

function wireCanvas(): void {
  // the options bar overflows horizontally on narrow windows (it scrolls,
  // but a plain wheel can't move it) — route the wheel to its x axis
  const opt = $('options-bar') as HTMLElement;
  opt.addEventListener('wheel', (e) => {
    if (opt.scrollWidth <= opt.clientWidth) return;
    if (e.deltaY === 0) return;
    opt.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });

  const canvas = $('viewport') as HTMLCanvasElement;

  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointers have none */ }
    // a mark being dragged out owns the gesture (the iteration list's 3.7)
    if (markPointerDown(e, reviewDeps())) return;
    if (viewport.spacePressed || e.button === 1) return; // pan
    // locked layers refuse pixel edits (v8): stamp/convolution/gradient tools
    // write into the layer, the type tool re-rasterizes it — selection tools,
    // eyedropper, hand/zoom and shape-LAYER creation stay available
    const lockGuardTools = ['brush', 'eraser', 'blur', 'smudge', 'warp', 'dodge', 'burn', 'sponge', 'gradient', 'clone', 'heal', 'spot-heal', 'color-replace', 'background-eraser', 'pattern-stamp', 'history', 'type', 'transform'];
    // the pen's eraser end erases under the brush or the eraser (pen-input.ts):
    // it is a press of that tool's as far as the gate and the lock go
    const paints = e.button === 0 || ((paint.tool === 'brush' || paint.tool === 'eraser') && penEraserEnd(e));
    if (paints && lockGuardTools.includes(paint.tool) && doc.activeLayer()?.locked) {
      showToast('图层已锁定——点击图层面板的锁图标解锁');
      return;
    }
    if (tools.transforming) {
      // a live transform owns the canvas — PS disables other tools meanwhile
      tools.pointerDown(e.offsetX, e.offsetY, e.button, { ctrl: e.ctrlKey });
      syncTransformCursor(e.offsetX, e.offsetY);
      renderChrome();
      return;
    }
    if (paint.tool === 'type' && !textTool.active) {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      // PS: with the type tool, clicking ON existing text edits it; clicking
      // a pen path (active path layer) starts 路径文字; a plain click starts
      // point text on release; a PRESS-DRAG first defines a paragraph box
      // (段落文字) whose width the text wraps at
      const hit = findTextAt(p.x, p.y);
      if (hit) {
        textTool.open(p.x, p.y, hit.id);
        (window as unknown as { __syncTextBar?: () => void }).__syncTextBar?.();
        return;
      }
      const path = activePathAt(p.x, p.y);
      if (path) {
        textTool.open(path[0].x, path[0].y, null, undefined, path);
        (window as unknown as { __syncTextBar?: () => void }).__syncTextBar?.();
        return;
      }
      textTool.beginBoxDrag(p.x, p.y);
      return;
    }
    if ((paint.tool === 'clone' || paint.tool === 'heal' || paint.tool === 'spot-heal') && e.button === 0) {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      cloneTools.tool = paint.tool === 'heal' ? 'heal' : paint.tool === 'spot-heal' ? 'spot-heal' : 'clone';
      cloneTools.pointerDown(p.x, p.y, e.altKey, doc.activeLayerId);
      doc.beginHandTrail(paint.tool, p.x, p.y, paintState.size, paintState.opacity);
      renderChrome();
      return;
    }
    if (paint.tool === 'path-select' && e.button === 0) {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      pathSelectTool.pointerDown(p, e.altKey, e.shiftKey);
      renderChrome();
      return;
    }
    if ((paint.tool === 'color-replace' || paint.tool === 'background-eraser') && e.button === 0) {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      replaceTool.pointerDown(p.x, p.y, doc.activeLayerId);
      doc.beginHandTrail(paint.tool, p.x, p.y, paintState.size, paintState.opacity);
      renderChrome();
      return;
    }
    if (paint.tool === 'history' && e.button === 0) {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      historyBrush.pointerDown(p.x, p.y, doc.activeLayerId);
      doc.beginHandTrail(paint.tool, p.x, p.y, paintState.size, paintState.opacity);
      renderChrome();
      return;
    }
    if (paint.tool === 'pattern-stamp' && e.button === 0) {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      patternStamp.pointerDown(p.x, p.y, doc.activeLayerId);
      doc.beginHandTrail(paint.tool, p.x, p.y, paintState.size, paintState.opacity);
      renderChrome();
      return;
    }
    if (paints && paint.pointerDown(e)) {
      renderChrome();
      return;
    }
    tools.pointerDown(e.offsetX, e.offsetY, e.button);
  });

  let panLast: { x: number; y: number } | null = null;
  canvas.addEventListener('pointermove', (e) => {
    viewport.reportCursor(e.offsetX, e.offsetY);
    if (markPointerMove(e, reviewDeps())) return;
    if (viewport.spacePressed || e.buttons === 4) {
      if (panLast) viewport.panBy(e.offsetX - panLast.x, e.offsetY - panLast.y);
      panLast = { x: e.offsetX, y: e.offsetY };
      return;
    }
    panLast = null;
    if (tools.transforming) {
      tools.pointerMove(e.offsetX, e.offsetY, { shift: e.shiftKey, alt: e.altKey });
      viewport.draw();
      syncTransformCursor(e.offsetX, e.offsetY);
      return;
    }
    syncTransformCursor(e.offsetX, e.offsetY); // a transform that just ended hands the pointer back
    if (paint.tool === 'type' && !textTool.active && textTool.boxDragging) {
      if (e.buttons === 1) {
        const p = viewport.toDoc(e.offsetX, e.offsetY);
        textTool.dragBoxTo(p.x, p.y);
      }
      viewport.draw();
      return;
    }
    if (paint.tool === 'clone' || paint.tool === 'heal' || paint.tool === 'spot-heal') {
      if (e.buttons === 1) {
        const p = viewport.toDoc(e.offsetX, e.offsetY);
        cloneTools.pointerMove(p.x, p.y, penPressure(e));
        doc.handTrailMove(p.x, p.y, penPressure(e));
      }
      // always redraw: the sampling crosshair follows the pointer
      viewport.draw();
      return;
    }
    if (paint.tool === 'path-select') {
      if (e.buttons === 1) {
        const p = viewport.toDoc(e.offsetX, e.offsetY);
        pathSelectTool.pointerMove(p);
      }
      renderChrome();
      return;
    }
    if (paint.tool === 'color-replace' || paint.tool === 'background-eraser') {
      if (e.buttons === 1) {
        const p = viewport.toDoc(e.offsetX, e.offsetY);
        replaceTool.pointerMove(p.x, p.y, penPressure(e));
        doc.handTrailMove(p.x, p.y, penPressure(e));
      }
      viewport.draw();
      return;
    }
    if (paint.tool === 'history') {
      if (e.buttons === 1) {
        const p = viewport.toDoc(e.offsetX, e.offsetY);
        historyBrush.pointerMove(p.x, p.y, penPressure(e));
        doc.handTrailMove(p.x, p.y, penPressure(e));
      }
      viewport.draw();
      return;
    }
    if (paint.tool === 'pattern-stamp') {
      if (e.buttons === 1) {
        const p = viewport.toDoc(e.offsetX, e.offsetY);
        patternStamp.pointerMove(p.x, p.y, penPressure(e));
        doc.handTrailMove(p.x, p.y, penPressure(e));
      }
      viewport.draw();
      return;
    }
    const pixelTool = ['brush', 'eraser', 'blur', 'smudge', 'warp', 'dodge', 'burn', 'sponge', 'rotate-view', 'marquee', 'ellipse-marquee', 'lasso', 'wand', 'gradient', 'shape-rect', 'shape-ellipse', 'shape-line', 'pen', 'eyedropper', 'hand', 'zoom', 'crop'];
    if (pixelTool.includes(paint.tool)) {
      paint.pointerMove(e);
      if (e.buttons === 1 || paint.tool === 'brush' || paint.tool === 'eraser' || paint.tool === 'blur' || paint.tool === 'smudge' || paint.tool === 'warp' || paint.tool === 'dodge' || paint.tool === 'burn' || paint.tool === 'sponge' || paint.tool === 'pen') viewport.draw();
      return;
    }
    if (e.buttons === 1) tools.pointerMove(e.offsetX, e.offsetY);
  });

  // pointerup AND pointercancel share the same end-of-gesture body — a
  // canceled pointer (OS gesture takeover, driver hiccup) must still commit
  // the in-flight stroke, not leave it dangling half-open
  const endPointerGesture = (e: PointerEvent) => {
    panLast = null;
    if (markPointerUp(e, reviewDeps())) return;
    if (tools.transforming) {
      tools.pointerUp();
      renderChrome();
      return;
    }
    if (paint.tool === 'type' && !textTool.active && textTool.boxDragging) {
      textTool.endBoxDrag();
      (window as unknown as { __syncTextBar?: () => void }).__syncTextBar?.();
      renderChrome();
      return;
    }
    if (paint.tool === 'clone' || paint.tool === 'heal' || paint.tool === 'spot-heal') {
      cloneTools.pointerUp();
      doc.endHandTrail();
      renderChrome();
      return;
    }
    if (paint.tool === 'color-replace' || paint.tool === 'background-eraser') {
      replaceTool.pointerUp();
      doc.endHandTrail();
      renderChrome();
      return;
    }
    if (paint.tool === 'history') {
      historyBrush.pointerUp();
      doc.endHandTrail();
      renderChrome();
      return;
    }
    if (paint.tool === 'pattern-stamp') {
      patternStamp.pointerUp();
      doc.endHandTrail();
      renderChrome();
      return;
    }
    if (paint.tool === 'path-select') {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      void pathSelectTool.pointerUp(p).then(() => renderChrome());
      return;
    }
    if (paint.tool !== 'move' && paint.tool !== 'transform') {
      paint.pointerUp(e);
      renderChrome();
      return;
    }
    tools.pointerUp();
  };
  canvas.addEventListener('pointerup', endPointerGesture);
  canvas.addEventListener('pointercancel', endPointerGesture);

  canvas.addEventListener('pointerleave', () => {
    status.pos.textContent = '';
  });

  canvas.addEventListener('dblclick', () => {
    // PS pen: double-click closes the in-progress path
    if (paint.tool === 'pen') {
      paint.penCommit();
      renderChrome();
    }
    // PS view tools: double-click hand = fit, double-click zoom = 100% (✗56)
    if (paint.tool === 'hand') {
      viewport.fit();
      renderChrome();
    } else if (paint.tool === 'zoom') {
      viewport.setZoom(1);
      renderChrome();
    }
  });

  // zoom tool: Alt flips the cursor to zoom-out (the click already honors Alt)
  canvas.addEventListener('keydown', (e) => {
    if (paint.tool === 'zoom' && e.key === 'Alt') canvas.style.cursor = 'zoom-out';
  });
  window.addEventListener('keyup', (e) => {
    if (paint.tool === 'zoom' && e.key === 'Alt') canvas.style.cursor = 'zoom-in';
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    // wheel UP (negative deltaY) zooms IN — the PS/mainstream convention
    const factor = Math.pow(0.998, e.deltaY);
    viewport.zoomAt(factor, e.offsetX, e.offsetY);
    renderChrome();
  }, { passive: false });
}

/** marching-ants phase (✗39): a low-fps timer advances it only while a
 *  selection is active, redrawing just enough to make the dashes march */
let antsPhase = 0;
function startAntsTimer(): void {
  setInterval(() => {
    if (!selection?.active || document.hidden) return;
    antsPhase = (antsPhase + 1) % 4;
    viewport.draw();
  }, 160);
}

function drawOverlays(): void {
  viewport.overlayDrawer = (ctx) => {    const W = viewport.docWidth;
    const H = viewport.docHeight;
    ctx.save();
    ctx.lineWidth = 1;

    // PS 显示变换控件 (move-tool option, audit ✗14): display-only bounds
    // + handles on the active layer — presence without entering transform
    if (paint && paint.tool === 'move' && moveShowBounds && !tools.transforming) {
      const corners = viewport.layerCornersScreen();
      if (corners && corners.length === 4) {
        ctx.strokeStyle = 'rgba(120,170,255,0.9)';
        ctx.beginPath();
        // the corners come TL, TR, BL, BR: round the sides, not in that order
        BOX_RING.forEach((k, i) => (i === 0 ? ctx.moveTo(corners[k].x, corners[k].y) : ctx.lineTo(corners[k].x, corners[k].y)));
        ctx.closePath();
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#4a7dc9';
        for (const c of corners) {
          ctx.fillRect(c.x - 3, c.y - 3, 6, 6);
          ctx.strokeRect(c.x - 3, c.y - 3, 6, 6);
        }
      }
    }

    // selection boundary — marching ants (audit ✗39): the white dash
    // marches along the boundary; antsPhase advances on a low-fps timer
    if (selection?.active && W && H) {
      const seg = selection.boundarySegments();
      ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.beginPath();
      for (let i = 0; i < seg.length; i += 4) {
        const a = viewport.toScreen(seg[i], seg[i + 1]);
        const b = viewport.toScreen(seg[i + 2], seg[i + 3]);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.setLineDash([1, 3]);
      ctx.lineDashOffset = -antsPhase;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    }

    // lasso path / marquee preview / shape preview
    const ov = paint.overlay;
    if (ov.lasso.length > 1) {
      ctx.strokeStyle = '#fff';
      ctx.beginPath();
      ov.lasso.forEach((p, i) => {
        const s = viewport.toScreen(p.x, p.y);
        i === 0 ? ctx.moveTo(s.x, s.y) : ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
    }
    // pen path: placed anchors + rubber band to the cursor; the first
    // anchor grows a square marker — clicking it closes the path. Curved
    // anchors (press-drag handles) preview through the flattened geometry.
    // Points survive tool switches (✗71) but only draw while the pen is active.
    // path-select: the active path's anchors (filled = selected, hollow =
    // not) and the live marquee — PS's black/white arrow affordances
    if (paint.tool === 'path-select') {
      const got = paint.docAnchors();
      if (got) {
        got.anchors.forEach((a, i) => {
          const s2 = viewport.toScreen(a.x, a.y);
          ctx.strokeStyle = '#1473e6';
          if (pathSelectTool.mode === 'direct' && pathSelectTool.selected.has(i)) {
            ctx.fillStyle = '#fff';
            ctx.fillRect(s2.x - 3.5, s2.y - 3.5, 7, 7);
            ctx.strokeRect(s2.x - 3.5, s2.y - 3.5, 7, 7);
          } else {
            ctx.strokeRect(s2.x - 3.5, s2.y - 3.5, 7, 7);
          }
        });
      }
      const m = pathSelectTool.marquee;
      if (m) {
        const a1 = viewport.toScreen(m.x, m.y);
        const a2 = viewport.toScreen(m.x + m.w, m.y + m.h);
        ctx.strokeStyle = '#fff';
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(a1.x, a1.y, a2.x - a1.x, a2.y - a1.y);
        ctx.setLineDash([]);
      }
    }
    if (ov.pen.length && paint.tool === 'pen') {
      ctx.strokeStyle = '#1473e6';
      ctx.beginPath();
      flattenPathAnchors(ov.pen as never).forEach((q, i) => {
        const s = viewport.toScreen(q.x, q.y);
        i === 0 ? ctx.moveTo(s.x, s.y) : ctx.lineTo(s.x, s.y);
      });
      if (ov.cursor) {
        const c = viewport.toScreen(ov.cursor.x, ov.cursor.y);
        ctx.lineTo(c.x, c.y);
      }
      ctx.stroke();
      ov.pen.forEach((p, i) => {
        const s = viewport.toScreen(p.x, p.y);
        for (const key of ['h1', 'h2'] as const) {
          const h = (p as { h1?: { x: number; y: number }; h2?: { x: number; y: number } })[key];
          if (!h) continue;
          const hs = viewport.toScreen(h.x, h.y);
          ctx.strokeStyle = 'rgba(20,115,230,0.6)';
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(hs.x, hs.y);
          ctx.stroke();
          ctx.fillStyle = '#1473e6';
          ctx.beginPath();
          ctx.arc(hs.x, hs.y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (i === 0) {
          ctx.fillStyle = '#1473e6';
          ctx.fillRect(s.x - 4, s.y - 4, 8, 8);
        }
        ctx.fillStyle = '#fff';
        ctx.fillRect(s.x - 2.5, s.y - 2.5, 5, 5);
      });
    }
    // anchor-level editing: the ACTIVE path layer's anchors + handles
    const pa = paint.penAnchorsOverlay;
    if (pa?.length) {
      ctx.strokeStyle = 'rgba(20,115,230,0.9)';
      ctx.beginPath();
      flattenPathAnchors(pa).forEach((q, i) => {
        const s = viewport.toScreen(q.x, q.y);
        i === 0 ? ctx.moveTo(s.x, s.y) : ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.stroke();
      for (const a of pa) {
        const s = viewport.toScreen(a.x, a.y);
        for (const key of ['h1', 'h2'] as const) {
          const h = a[key];
          if (!h) continue;
          const hs = viewport.toScreen(h.x, h.y);
          ctx.strokeStyle = 'rgba(120,120,120,0.8)';
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(hs.x, hs.y);
          ctx.stroke();
          ctx.fillStyle = '#888';
          ctx.beginPath();
          ctx.arc(hs.x, hs.y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#1473e6';
        ctx.fillRect(s.x - 3, s.y - 3, 6, 6);
        ctx.strokeRect(s.x - 3, s.y - 3, 6, 6);
      }
    }
    // pending type-tool paragraph box (PS 段落文字 drag preview)
    const pbox = textTool.pendingBox;
    if (pbox) {
      const a = viewport.toScreen(pbox.x, pbox.y);
      const b = viewport.toScreen(pbox.x + pbox.w, pbox.y + pbox.h);
      ctx.strokeStyle = '#1473e6';
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.setLineDash([]);
    }
    if (ov.dragStart && ov.cursor && (ov.tool === 'marquee' || ov.tool === 'ellipse-marquee' || ov.tool.startsWith('shape-') || ov.tool === 'gradient' || ov.tool === 'crop')) {
      const a = viewport.toScreen(ov.dragStart.x, ov.dragStart.y);
      const b = viewport.toScreen(ov.cursor.x, ov.cursor.y);
      // gradient drags draw a direction LINE with endpoints (audit ✗59) —
      // the line IS the angle and range; a rect preview told nothing
      if (ov.tool === 'gradient') {
        ctx.strokeStyle = '#1473e6';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        for (const p of [a, b]) {
          ctx.fillStyle = '#fff';
          ctx.strokeStyle = '#1473e6';
          ctx.beginPath();
          ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      } else {
      ctx.strokeStyle = '#1473e6';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      if (ov.tool === 'ellipse-marquee') {
        ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
      } else if (ov.tool === 'crop') {
        // mirror the crop tool's ratio fit so the preview IS the result
        let dw = Math.abs(b.x - a.x);
        let dh = Math.abs(b.y - a.y);
        const ratio = paintState.cropRatio;
        if (ratio && ratio > 0 && dw > 0 && dh > 0) {
          if (dw / dh > ratio) dw = dh * ratio;
          else dh = dw / ratio;
        }
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        // PS darkens everything OUTSIDE the crop (✗60): what remains is
        // the picture
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillRect(0, 0, ctx.canvas.width, Math.max(0, cy - dh / 2));
        ctx.fillRect(0, cy + dh / 2, ctx.canvas.width, Math.max(0, ctx.canvas.height - (cy + dh / 2)));
        ctx.fillRect(0, Math.max(0, cy - dh / 2), Math.max(0, cx - dw / 2), dh);
        ctx.fillRect(cx + dw / 2, Math.max(0, cy - dh / 2), Math.max(0, ctx.canvas.width - (cx + dw / 2)), dh);
        ctx.strokeRect(cx - dw / 2, cy - dh / 2, dw, dh);
      } else {
        ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      }
      ctx.stroke();
      ctx.setLineDash([]);
      }
    }

    // pen close hint (audit ✗61): a circle on the first anchor when the
    // cursor is close enough to close the path
    if (paint.tool === 'pen' && ov.pen.length >= 2 && ov.cursor) {
      const first = viewport.toScreen(ov.pen[0].x, ov.pen[0].y);
      const c = viewport.toScreen(ov.cursor.x, ov.cursor.y);
      if (Math.hypot(first.x - c.x, first.y - c.y) <= 10) {
        ctx.strokeStyle = '#7cff7c';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(first.x, first.y, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1;
      }
    }

    // eyedropper sample ring: a thick swatch ring at the last Alt-click pick
    if (paint.sampleRing && W && H) {
      const s = viewport.toScreen(paint.sampleRing.x, paint.sampleRing.y);
      const [pr, pg, pb] = paint.sampleRing.color;
      ctx.strokeStyle = `rgb(${pr},${pg},${pb})`;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 14.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(s.x, s.y, 7.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // brush cursor circle (paint-family tools)
    if (ov.cursor && (ov.tool === 'brush' || ov.tool === 'eraser' || ov.tool === 'blur' || ov.tool === 'smudge' || ov.tool === 'warp' || ov.tool === 'spot-heal')) {
      const c = viewport.toScreen(ov.cursor.x, ov.cursor.y);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath();
      ctx.arc(c.x, c.y, (ov.brushSize * viewport.zoom) / 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.beginPath();
      ctx.arc(c.x, c.y, (ov.brushSize * viewport.zoom) / 2 + 1, 0, Math.PI * 2);
      ctx.stroke();
    }

    // a live spot-heal stroke shows its region (PS's darkened smear)
    if (cloneTools?.spotPreview) {
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      for (const d of cloneTools.spotPreview) {
        const c = viewport.toScreen(d.x, d.y);
        ctx.beginPath();
        ctx.arc(c.x, c.y, d.r * viewport.zoom, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // progressive-blur ramp line of the active adjustment (move tool):
    // solid handle marks the sharp end, ringed the blurred one
    if (tools?.mode === 'move' && doc.manifest) {
      const layer = doc.activeLayer();
      if (layer?.kind === 'adjustment' && layer.adjustment?.type === 'progressive-blur') {
        const adj = layer.adjustment;
        const cv = doc.manifest.canvas;
        const a = viewport.toScreen(adj.startX ?? cv.width / 2, adj.startY ?? cv.height * 0.35);
        const b = viewport.toScreen(adj.endX ?? cv.width / 2, adj.endY ?? cv.height);
        if (adj.radial) {
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(0,0,0,0.5)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(a.x, a.y, Math.hypot(b.x - a.x, b.y - a.y), 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(a.x, a.y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.beginPath();
        ctx.arc(b.x, b.y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(b.x, b.y, 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(b.x, b.y, 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // the crop tool's committed rect: darkened outside, rule-of-thirds
    // guides inside, Enter/Esc affordance (PS crop)
    if (paint.cropRect && W && H) {
      const c = paint.cropRect;
      const a = viewport.toScreen(c.x, c.y);
      const b = viewport.toScreen(c.x + c.w, c.y + c.h);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath();
      ctx.rect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      for (let i = 1; i < 3; i++) {
        const gx = a.x + ((b.x - a.x) * i) / 3;
        const gy = a.y + ((b.y - a.y) * i) / 3;
        ctx.beginPath(); ctx.moveTo(gx, a.y); ctx.lineTo(gx, b.y); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(a.x, gy); ctx.lineTo(b.x, gy); ctx.stroke();
      }
    }

    // clone-stamp sampling crosshair (PS shows the source point while picking)
    if (cloneTools?.samplingAt && W && H) {
      const c = viewport.toScreen(cloneTools.samplingAt.x, cloneTools.samplingAt.y);
      ctx.strokeStyle = '#1473e6';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(c.x - 9, c.y); ctx.lineTo(c.x + 9, c.y);
      ctx.moveTo(c.x, c.y - 9); ctx.lineTo(c.x, c.y + 9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(c.x, c.y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // transform-mode box + handles (float preview / multi union / distort
    // corners / single-layer boundary all draw from Tools.drawOverlay), and
    // the size or angle beside the pointer while a drag runs
    tools?.drawOverlay(ctx);
    tools?.drawHud(ctx);

    // 绘画对称轴线（T13）：v2 笔刷开启对称时画轴（延伸到画布边界）
    if (paintState.symmetryMode !== 'off' && W && H && doc.manifest) {
      const m = doc.manifest;
      const target = doc.ensurePaintTarget();
      const c = target ? doc.docToLocal(target, m.canvas.width / 2, m.canvas.height / 2) : null;
      if (c) {
        ctx.strokeStyle = 'rgba(140,190,255,0.55)';
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        for (const seg of symmetryAxes({ mode: paintState.symmetryMode, center: [c.x, c.y] }, m.canvas.width, m.canvas.height)) {
          const a = viewport.toScreen(seg[0][0], seg[0][1]);
          const b = viewport.toScreen(seg[1][0], seg[1][1]);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 快速蒙版叠加（T14）：红色半透明蒙版仓，随文档变换
    {
      const qmc = paint?.quickMaskCanvas?.();
      if (qmc) {
        ctx.save();
        ctx.globalAlpha = 0.5;
        viewport.applyDocTransform(ctx);
        ctx.drawImage(qmc, 0, 0);
        ctx.restore();
      }
    }

    // 透视助手射线（T13）：每个消失点过画布四角的射线 + 视平线
    if (doc.manifest?.perspective && W && H) {
      ctx.strokeStyle = 'rgba(255,190,90,0.4)';
      ctx.beginPath();
      for (const seg of assistantRays(doc.manifest.perspective, W, H)) {
        const a = viewport.toScreen(seg[0][0], seg[0][1]);
        const b = viewport.toScreen(seg[1][0], seg[1][1]);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }

    // soft proof badge (the reference's ProofBadge): what the view proofs
    if (doc.proof && W && H) {
      const label = `${doc.proof.proofsColors ? 'CMYK 校样' : '溢色警告'} · ${doc.proof.name}`;
      ctx.font = '12px system-ui, sans-serif';
      const tw = ctx.measureText(label).width;
      const a = viewport.toScreen(0, 0);
      const bx = Math.max(a.x, 8), by = Math.max(a.y - 22, 8);
      ctx.fillStyle = 'rgba(20,20,20,0.75)';
      ctx.fillRect(bx, by, tw + 16, 20);
      ctx.fillStyle = '#ffd60a';
      ctx.fillText(label, bx + 8, by + 14);
    }

    // review marks and the mark being dragged out (the iteration list's 3.7)
    drawMarks(ctx, viewport, doc.manifest);
    ctx.restore();
  };
}

/** what the review module needs from the app (the iteration list's 3.7) */
/** the tone-band dialog's view of the editor (图层 › 色调分带…) */
function toneDeps(): ToneBandsDeps {
  return {
    doc,
    activeLayerId: () => doc.activeLayerId,
    selectionPlane: async () => (selection?.active ? selection.mask : null),
    toast: showToast,
  };
}

/** the recipe dialog's view of the editor (图层 › 配方…) */
function recipeDeps(): RecipeDeps {
  return {
    doc,
    toast: showToast,
    reopen: (layer) => {
      const recipe = layer.recipe!;
      const again = reopenable(recipe);
      if (again === 'fieldStrokes') openFieldStrokesDialog(toneDeps(), { recipe, layerName: layer.name ?? layer.id });
      else if (again === 'toneBands') openToneBandsDialog(toneDeps(), { recipe });
    },
  };
}

function reviewDeps(): ReviewDeps {
  return {
    doc, viewport, backend,
    strokes: () => paintState.strokeRecords,
    prompt: promptText,
    save: async () => { await saveAndSync(); },
    toast: showToast,
    activeLayerId: () => doc.activeLayerId,
    render: renderChrome,
  };
}

function wireActions(): ShortcutActions {
  return {
    open: async () => {
      const dir = await backend.pickProject();
      if (dir) await openProject(dir).catch(showError);
    },
    save: () => saveAndSync().catch(showError) as Promise<void>,
    saveAs: async () => {
      if (!doc.manifest) return;
      const dst = await backend.pickSaveDir();
      if (!dst) {
        // dev/browser backend has no directory picker — say so instead of
        // silently doing nothing
        status.tool.textContent = '此环境不支持另存为（桌面版可用）';
        return;
      }
      // flush first: the copy must reflect the saved state, and the disk
      // fallback below reads the project directory
      if (doc.dirty) await saveAndSync().catch(showError);
      const files: Record<string, string> = {};
      const missing: string[] = [];
      for (const layer of doc.layers) {
        for (const rel of [layer.kind === 'image' ? layer.imageFile : null, layer.mask?.file ?? null]) {
          if (!rel || files[rel] !== undefined) continue;
          const url = doc.dataUrls.get(rel);
          if (url) files[rel] = url;
          else missing.push(rel); // big imports keep no data URLs — pixels live on disk
        }
      }
      if (missing.length && doc.dir) {
        const onDisk = await backend.readProject(doc.dir).catch(() => null);
        if (onDisk) for (const rel of missing) if (onDisk.files[rel]) files[rel] = onDisk.files[rel];
      }
      await backend.saveProjectAs(dst, JSON.stringify(doc.manifest, null, 2) + '\n', files);
      await openProject(dst);
    },
    undo: () => { if (paint?.quickMaskUndo()) { return; } doc.undo(); renderChrome(); },
    redo: () => { doc.redo(); renderChrome(); },
    duplicate: () => {
      void doc.duplicateLayers(workedLayerIds()).catch(showError);
    },
    deleteLayer: () => deleteLayers(workedLayerIds()),
    enterTransform: () => {
      if (doc.activeLayer()?.locked) {
        showToast('图层已锁定——点击图层面板的锁图标解锁');
        return;
      }
      tools.setTool('transform');
    },
    commitTransform: () => { tools.commitTransform(); syncTransformCursor(-1, -1); },
    cancelTransform: () => { tools.cancelTransform(); syncTransformCursor(-1, -1); },
    fit: () => { viewport.fit(); renderChrome(); },
    zoom100: () => { viewport.setZoom(1); renderChrome(); },
    zoomStep: (factor) => { viewport.zoomAt(factor, viewport.widthHalf, viewport.heightHalf); renderChrome(); },
    setMoveTool: () => { paint.setTool('move'); tools.setTool('move'); setToolUI('move'); },
    setPixelTool: (tool) => {
      paint.cancelStroke();
      paint.setTool(tool as PixelTool);
      setToolUI(tool);
    },
    brushSizeStep: (factor) => {
      // PS's preset ladder: brackets step through familiar sizes, not raw
      // multiples — 40 goes to 45, not 63
      const ladder = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 120, 140, 160, 180, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800];
      let next: number;
      if (factor > 1) {
        next = ladder.find((v) => v > paintState.size) ?? Math.min(800, Math.round(paintState.size * 1.25));
      } else {
        next = [...ladder].reverse().find((v) => v < paintState.size) ?? Math.max(1, Math.round(paintState.size * 0.8));
      }
      paintState.size = next;
      ($('opt-size') as HTMLInputElement).value = String(paintState.size);
      $('opt-size-v').textContent = String(paintState.size);
    },
    brushHardnessStep: (delta) => {
      paintState.hardness = Math.max(0, Math.min(1, Math.round((paintState.hardness + delta) * 20) / 20));
      ($('opt-hardness') as HTMLInputElement).value = String(Math.round(paintState.hardness * 100));
      $('opt-hardness-v').textContent = `${Math.round(paintState.hardness * 100)}%`;
    },
    swapColors: () => {
      [paintState.fg, paintState.bg] = [paintState.bg, paintState.fg];
      ($('fg-color') as HTMLInputElement).value = rgbToHex(paintState.fg);
      ($('bg-color') as HTMLInputElement).value = rgbToHex(paintState.bg);
    },
    defaultColors: () => {
      paintState.fg = [0, 0, 0];
      paintState.bg = [255, 255, 255];
      ($('fg-color') as HTMLInputElement).value = '#000000';
      ($('bg-color') as HTMLInputElement).value = '#ffffff';
    },
    fillFg: () => paint.fillFg(),
    fillBg: () => paint.fillBg(),
    definePattern: () => void (async () => {
      // PS Edit › Define Pattern: the active layer's pixels (the selection's
      // bbox when a selection exists) bake to a project PNG the pattern
      // stamp / pattern overlay reference by path
      const layer = doc.activeLayer();
      const store = layer && layer.kind === 'image' && !layer.isGroup ? doc.getRaster(layer.id) : null;
      if (!layer || !store) { status.tool.textContent = '定义图案：需要一个像素图层'; return; }
      const W = store.width, H = store.height;
      const buf = new Uint8ClampedArray(W * H * 4);
      store.exportTo(buf, W);
      let rx = 0, ry = 0, rw = W, rh = H;
      if (selection?.active) {
        // the selection's bbox in DOC px, mapped into layer px through the
        // transform (axis-aligned only — rotated/flipped layers fall back
        // to the opaque bbox)
        const t = layer.transform;
        if (t && !(t.rotation ?? 0)) { // axis-aligned only — rotated layers fall back to the opaque bbox
          const tx0 = t.x ?? 0, ty0 = t.y ?? 0;
          const mask = selection.getMask();
          let minX = selection.width, minY = selection.height, maxX = -1, maxY = -1;
          for (let y = 0; y < selection.height; y++) {
            for (let x = 0; x < selection.width; x++) {
              if (mask && mask[y * selection.width + x] > 0) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
            }
          }
          if (maxX >= 0) {
            const sx = W / (t.width || W), sy = H / (t.height || H);
            rx = Math.max(0, Math.floor((minX - tx0) * sx));
            ry = Math.max(0, Math.floor((minY - ty0) * sy));
            rw = Math.max(1, Math.min(W - rx, Math.ceil((maxX - minX + 1) * sx)));
            rh = Math.max(1, Math.min(H - ry, Math.ceil((maxY - minY + 1) * sy)));
          }
        }
      } else {
        // the opaque bounding box (alpha > 12)
        let minX = W, minY = H, maxX = -1, maxY = -1;
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            if (buf[(y * W + x) * 4 + 3] > 12) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < 0) { status.tool.textContent = '定义图案：图层没有不透明像素'; return; }
        rx = minX; ry = minY; rw = maxX - minX + 1; rh = maxY - minY + 1;
      }
      if (rx >= W || ry >= H || rw < 1 || rh < 1) { status.tool.textContent = '定义图案：选区与图层不相交'; return; }
      const tile = document.createElement('canvas');
      tile.width = rw;
      tile.height = rh;
      const tctx = tile.getContext('2d')!;
      const id = tctx.createImageData(rw, rh);
      for (let y = 0; y < rh; y++) {
        for (let x = 0; x < rw; x++) {
          const si = ((ry + y) * W + (rx + x)) * 4;
          const di = (y * rw + x) * 4;
          id.data[di] = buf[si]; id.data[di + 1] = buf[si + 1];
          id.data[di + 2] = buf[si + 2]; id.data[di + 3] = buf[si + 3];
        }
      }
      tctx.putImageData(id, 0, 0);
      const rel = `images/${layer.id}.pattern.png`;
      await backend.writeImage(doc.dir!, rel, tile.toDataURL('image/png'));
      status.tool.textContent = `图案已定义：${rel}（${rw}×${rh}）`;
      renderChrome();
    })(),
    selectAll: () => { selection?.all(); renderChrome(); },
    deselect: () => { selection?.none(); renderChrome(); },
    invertSelection: () => { selection?.invert(); renderChrome(); },
    featherSelection: () => { selection?.feather(paintState.featherRadius); renderChrome(); },
    addEmptyLayer: () => void doc.addEmptyLayer().catch(showError),
    flipCanvasH: () => doc.flipCanvas('x'),
    flipCanvasV: () => doc.flipCanvas('y'),
    mergeDown: () => void doc.mergeDown().catch(showError),
    invertMask: () => void doc.invertMask().catch(showError),
    copyMerged: async () => {
      const blob = await doc.copyMergedBlob();
      if (blob && (globalThis.navigator as unknown as { clipboard?: unknown }).clipboard && 'ClipboardItem' in window) {
        await (globalThis.navigator as unknown as { clipboard: { write(items: unknown[]): Promise<void> } }).clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }
    },
    expandSelection: (px: number) => { selection?.modify(px); renderChrome(); },
    contractSelection: (px: number) => { selection?.modify(-px); renderChrome(); },
    cycleLasso: () => paint.setTool(paint.tool === 'lasso' ? 'poly-lasso' : 'lasso'),
    objectSelectAt: (docX: number, docY: number) => {
      const c = doc.composite;
      if (!c) return;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      selectObject({ data: d, width: c.width, height: c.height }, selection, docX, docY, paintState.tolerance * 1.5, 0);
      renderChrome();
    },
    subjectSelect: () => {
      const c = doc.composite;
      if (!c) return;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const heuristic = (): void => {
        selectSubject({ data: d, width: c.width, height: c.height }, selection, paintState.tolerance);
        renderChrome();
      };
      // ML-first with heuristic fallback: the selected bundled tier runs on
      // WASM (see ml-subject.ts); null = unavailable/offline → region-grow.
      // The heavy tiers load 88–114 MB and take tens of seconds — say so.
      const tierBox = $('opt-ml-tier') as HTMLSelectElement | null;
      const tier = (tierBox?.value ?? 'u2netp') as Parameters<typeof mlSubjectMask>[3];
      if (tier !== 'u2netp') showToast(`正在加载 ${tier} 模型并推理（WASM，可能要几十秒）…`, 120000);
      void mlSubjectMask(d, c.width, c.height, tier).then((mask) => {
        if (tier !== 'u2netp') hideToast();
        if (mask) {
          selection.combinePublic(mask, 0);
          renderChrome();
        } else {
          if (tier !== 'u2netp') showToast(`${tier} 不可用，已退回区域生长`);
          heuristic();
        }
      });
    },
    contentAwareFill: () => {
      const layerId = doc.activeLayerId;
      const store = layerId ? doc.getRaster(layerId) : null;
      if (!layerId || !store || !selection.active) return;
      // the fill kernel runs in LOCAL space with a local-space target mask
      const mask = paint.localSelectionFor(layerId, store);
      if (!mask) return;
      let ok = true;
      doc.applyPixelsToLayer(
        layerId,
        '内容感知填充',
        (data, w, h) => {
          ok = contentAwareFill(data, w, h, mask);
        },
        null, // mask already gates the kernel; skip the doc-space strength gate
      );
      if (!ok) showError(new Error('选区外没有可用的不透明像素——请缩小选区，或在周围保留一些图像。'));
    },
    openCanvasSize: () => promptCanvasSize(),
    openImageSize: () => promptImageSize(),
    cropToSelection: () => {
      if (!selection?.active) return;
      const m = selection.mask!;
      const W = selection.width;
      const H = selection.height;
      let minX = W, minY = H, maxX = -1, maxY = -1;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (m[y * W + x] >= 128) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) return;
      doc.crop(minX, minY, maxX - minX + 1, maxY - minY + 1);
      selection.none();
      renderChrome();
    },
    trimCanvas: () => doc.trim(),
    groupLayers: () => groupSelectedLayers(),
    ungroupLayer: () => ungroupSelectedLayer(),
    setBlendMode: (mode: string) => {
      const layer = doc.activeLayer();
      if (!layer || layer.isGroup) return;
      doc.withUndo(`混合模式：${BLEND_LABELS[mode] ?? mode}`, (m) => {
        const target = m.layers.find((l) => l.id === layer.id)!;
        target.blendMode = mode as Layer['blendMode'];
      });
    },
    invertPixels: () => {
      const id = doc.activeLayerId;
      if (!id) return;
      doc.applyPixelsToLayer(
        id,
        '像素反相',
        (d) => {
          for (let i = 0; i < d.length; i += 4) {
            d[i] = 255 - d[i];
            d[i + 1] = 255 - d[i + 1];
            d[i + 2] = 255 - d[i + 2];
          }
        },
        selection?.active ? selection.mask : null,
      );
      renderChrome();
    },
    autoLevels: () => {
      const id = doc.activeLayerId;
      if (!id) return;
      doc.autoLevels(id, selection?.active ? selection.mask : null);
      renderChrome();
    },
    openDirectFilter: () => {
      openDirectFilterDialog(doc, selection?.active ? selection.mask : null, () => renderChrome());
    },
    rotateViewReset: () => viewport.resetRotation(),
    penCancel: () => paint.penCancel(),
    /** PS 0–9 keys: one digit is tens (0 = 100%), a second within a second
     *  the exact percent. Which opacity they set is the tool's to say: a
     *  paint tool's own; with Move, Transform and the selection tools the
     *  selected layers'; with any other tool the active layer's, tens only. */
    typeOpacityDigit: (digit: number) => {
      const now = performance.now();
      if (['brush', 'eraser', 'clone', 'heal', 'spot-heal', 'blur', 'smudge'].includes(paint.tool)) {
        const value = typedPercent(digitState, digit, now);
        paintState.opacity = Math.max(0.01, Math.min(1, value / 100));
        ($('opt-opacity') as HTMLInputElement).value = String(Math.round(paintState.opacity * 100));
        $('opt-opacity-v').textContent = `${Math.round(paintState.opacity * 100)}%`;
        return;
      }
      if (['move', 'transform', 'marquee', 'ellipse-marquee', 'lasso', 'poly-lasso', 'wand'].includes(paint.tool)) {
        setLayersOpacity(typedPercent(layerDigitState, digit, now) / 100);
        return;
      }
      setLayersOpacity(digit === 0 ? 1 : digit / 10, true);
    },
    closeActiveTab: () => { if (activeTabDir) void closeTab(activeTabDir); },
    newDoc: () => void openNewDocDialog(),
    clearPixels: () => {
      if (selection?.active) {
        paint.clearSelection();
        renderChrome();
      } else {
        status.history.textContent = 'Delete：先建立选区（清除选区内像素）；删除图层用 Shift+Delete';
      }
    },
    openSettings: () => openSettingsHub(),
    toggleZen: () => {
      document.getElementById('app')!.classList.toggle('zen');
      document.getElementById('app')!.classList.remove('zen-right');
      viewport.draw();
    },
    cycleScreenMode: () => cycleScreenMode(),
    setSelectionMode: (mode) => {
      paintState.selectionMode = mode;
      syncSelmodeButtons();
    },
    get selectionMode() {
      return paintState.selectionMode;
    },
    get activeTool() {
      return paint.tool;
    },
  };
}

function isTypingTargetEvent(e: Event): boolean {
  return isTypingTarget(e);
}

/** The layers a command works on: the rows selected in the panel, or the active one. */
function workedLayerIds(): string[] {
  return doc.selectedIds.size ? [...doc.selectedIds] : doc.activeLayerId ? [doc.activeLayerId] : [];
}

/** Whether every layer a duplicate works on can be: pixels with a file, a solid, an adjustment — not a folder. */
function canDuplicate(): boolean {
  const ids = workedLayerIds();
  return ids.length > 0 && ids.every((id) => {
    const l = doc.layers.find((x) => x.id === id);
    return !!l && !l.isGroup && (l.kind !== 'image' || !!l.imageFile);
  });
}

/** Delete, one undo step. A folder goes with everything under it. What was clipped to a layer taken, or cut
 *  off by its going, is released — the same function the op channel's `removeLayer` runs (src/clip-stack.ts).
 *  An id of a layer that is already gone — the active layer after an earlier delete — is not a deletion. */
function deleteLayers(ids: string[]): void {
  const here = ids.filter((id) => doc.layers.some((l) => l.id === id));
  if (!here.length) return;
  // a locked layer anywhere inside a folder being deleted refuses the whole delete
  const gone = removalClosure(doc.layers, here);
  if (doc.layers.some((l) => gone.includes(l.id) && l.locked)) {
    showToast('图层已锁定——点击图层面板的锁图标解锁');
    return;
  }
  const order = doc.layers.map((l) => l.id);
  const lowest = order.findIndex((id) => gone.includes(id));
  const wasActive = gone.includes(doc.activeLayerId ?? '');
  doc.withUndo('删除图层', (m) => removeLayers(m.layers, gone));
  // the deleted rows leave the selection, and when the active layer was among
  // them the row under the lowest — the top one, when the bottom row went —
  // becomes the active layer, as Photoshop's does (until 2026-12-09 the id
  // stayed on a deleted layer until another was chosen)
  for (const id of gone) doc.selectedIds.delete(id);
  if (wasActive) {
    const below = doc.layers.filter((l) => order.indexOf(l.id) < lowest).at(-1);
    doc.activeLayerId = (below ?? doc.layers[0])?.id ?? null;
  }
}

/** Group the active layer (with any children) under a new group marker. */
function groupSelectedLayers(): void {
  const active = doc.activeLayer();
  if (!active) return;
  if (active.parentId) {
    // silent refusals read as a broken shortcut (audit ✗43) — say why
    doc.onStatusHint?.('所选图层已在组内——先解组才能重新成组');
    return;
  }
  const gid = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-g`).slice(0, 8);
  // PS names groups 组 1, 组 2… (✗40) — count past the highest existing
  const n = doc.layers.filter((l) => l.isGroup && /^组( \d+)?$/.test(l.name ?? '')).length + 1;
  doc.withUndo('成组', (m) => {
    const index = m.layers.findIndex((l) => l.id === active.id);
    m.layers.splice(index, 0, { id: gid, name: `组 ${n}`, kind: 'image', isGroup: true });
    const layer = m.layers.find((l) => l.id === active.id)!;
    layer.parentId = gid;
    const subtreeIds = new Set<string>([gid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const l of m.layers) {
        if (l.parentId && subtreeIds.has(l.parentId) && !subtreeIds.has(l.id)) {
          subtreeIds.add(l.id);
          grew = true;
        }
      }
    }
    // move the children to sit contiguously above the group marker
    const subtree = m.layers.filter((l) => subtreeIds.has(l.id) && l.id !== gid);
    const rest = m.layers.filter((l) => !subtreeIds.has(l.id) || l.id === gid);
    const gi = rest.findIndex((l) => l.id === gid);
    if (gi >= 0) rest.splice(gi + 1, 0, ...subtree);
    m.layers = rest;
  });
  doc.recompose();
}

function ungroupSelectedLayer(): void {
  const active = doc.activeLayer();
  if (!active) return;
  const groupId = active.isGroup ? active.id : active.parentId;
  if (!groupId) return;
  doc.withUndo('解组', (m) => {
    let firstChild: string | null = null;
    for (const l of m.layers) {
      if (l.parentId === groupId) {
        delete l.parentId;
        firstChild ??= l.id;
      }
    }
    const gi = m.layers.findIndex((l) => l.id === groupId);
    if (gi >= 0) m.layers.splice(gi, 1);
    // the group id dies with the group — a dangling activeLayerId makes the
    // next delete/merge silently no-op
    if (doc.activeLayerId === groupId && firstChild) doc.activeLayerId = firstChild;
  });
  doc.recompose();
}

const RECENTS_KEY = 'compo.recents.v1';

function pushRecent(dir: string): void {
  // headless/scratch projects are working litter — never a designer's recent
  if (dir.split(/[\\/]/).includes('scratch')) return;
  try {
    const list: string[] = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]');
    localStorage.setItem(RECENTS_KEY, JSON.stringify([dir, ...list.filter((d) => d !== dir)].slice(0, 10)));
  } catch { /* storage unavailable — recents are best-effort */ }
}

function getRecents(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]');
  } catch {
    return [];
  }
}

/** Welcome screen (PS home): real buttons + recents, shown whenever no
 *  document is open. Rendered fresh on every show so the recents list is
 *  never stale. */
function renderWelcome(): void {
  const isTauri = !!(window as unknown as { __TAURI__?: unknown }).__TAURI__;
  ($('wc-devhint') as HTMLElement).hidden = isTauri;
  const recents = getRecents().filter((d) => !d.split(/[\\/]/).includes('scratch'));
  ($('wc-recents') as HTMLElement).hidden = !recents.length;
  const host = $('wc-recent-list');
  host.replaceChildren();
  for (const dir of recents) {
    const b = document.createElement('button');
    // project name in the row, full path in the tooltip (audit ✗32: raw
    // paths — and headless-session scratch litter — have no place here)
    b.textContent = dir.split(/[\\/]/).pop() ?? dir;
    b.title = dir;
    b.addEventListener('click', () => void openProject(dir).catch(showError));
    host.append(b);
  }
}

function showWelcome(): void {
  $('start-overlay').hidden = false;
  renderWelcome();
}

// ---- project tabs -------------------------------------------------------
// A tab remembers an open project; switching auto-saves the current one and
// reloads the target from disk (the document is the truth — undo stacks are
// per-view, not carried across switches).
interface ProjectTab { dir: string }
let openTabs: ProjectTab[] = [];
let activeTabDir: string | null = null;

function renderTabs(): void {
  const host = document.getElementById('project-tabs')!;
  host.replaceChildren();
  for (const tab of openTabs) {
    const el = document.createElement('div');
    el.className = 'ptab' + (tab.dir === activeTabDir ? ' active' : '');
    const name = document.createElement('span');
    name.textContent = (tab.dir.split(/[\/]/).pop() ?? tab.dir) + (tab.dir === activeTabDir && doc.dirty ? ' ●' : '');
    el.append(name);
    const close = document.createElement('span');
    close.className = 'close';
    close.textContent = '×';
    close.title = '关闭标签 (Ctrl+W)';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      void closeTab(tab.dir);
    });
    el.append(close);
    el.addEventListener('click', () => void switchTab(tab.dir));
    host.append(el);
  }
}

/** PS close semantics (audit ✗36): dirty documents ask 保存 / 不保存 / 取消
 *  instead of silently force-saving. */
function askSaveDiscardCancel(): Promise<'save' | 'discard' | 'cancel'> {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.innerHTML = `<div class="dialog-head"><span>关闭前保存？</span><span class="dialog-actions"><button data-act="save">保存</button><button data-act="discard">不保存</button><button data-act="cancel">取消</button></span></div>
      <div class="dialog-body"><p class="dlg-msg">当前文档有未保存的修改。</p>        <p class="hint" id="sp-width-hint" style="display:none">PowerStroke：宽度沿节点线性插值成变宽缎带（与 paintPowerStroke op 同一条栅格化）。</p>
      </div>`;
    wrap.append(box);
    document.body.append(wrap);
    const done = (r: 'save' | 'discard' | 'cancel'): void => { wrap.remove(); resolve(r); };
    box.querySelector('[data-act="save"]')!.addEventListener('click', () => done('save'));
    box.querySelector('[data-act="discard"]')!.addEventListener('click', () => done('discard'));
    box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => done('cancel'));
  });
}

async function switchTab(dir: string): Promise<void> {
  if (dir === activeTabDir) return;
  if (doc.dirty) await saveAndSync().catch(showError);
  // stash this tab's session (undo/redo + view + selection — ✗54)
  if (activeTabDir) stashTabSession(activeTabDir);
  activeTabDir = dir;
  await openProject(dir).catch(showError);
  restoreTabSession(dir);
}

/** Per-tab session state (✗54): undo stacks, zoom/pan/rotation, selection,
 *  animation playheads, panel selection. */
interface TabSession {
  history: { past: import('./document.js').HistoryEntry[]; future: import('./document.js').HistoryEntry[] };
  zoom: number; panX: number; panY: number; rotation: number;
  selection: { mask: Uint8Array; width: number; height: number } | null;
  playheads: Array<[string, number]>;
  activeLayerId: string | null;
  selectedIds: string[];
}
const tabSessions = new Map<string, TabSession>();

function stashTabSession(dir: string): void {
  tabSessions.set(dir, {
    history: doc.exportHistory(),
    zoom: viewport.zoom,
    panX: viewport.panX,
    panY: viewport.panY,
    rotation: viewport.rotation,
    selection: selection?.active && selection.mask
      ? { mask: selection.mask.slice(), width: selection.width, height: selection.height }
      : null,
    playheads: [...doc.animFrames.entries()],
    activeLayerId: doc.activeLayerId,
    selectedIds: [...doc.selectedIds],
  });
}

function restoreTabSession(dir: string): void {
  const s = tabSessions.get(dir);
  if (!s) return;
  doc.restoreHistory(s.history);
  viewport.zoom = s.zoom;
  viewport.panX = s.panX;
  viewport.panY = s.panY;
  viewport.rotation = s.rotation;
  if (selection && s.selection) {
    selection.mask = s.selection.mask.slice();
    selection.width = s.selection.width;
    selection.height = s.selection.height;
  }
  doc.animFrames.clear();
  for (const [k, v] of s.playheads) doc.animFrames.set(k, v);
  // panel selection round-trips too (the ✗54 diff's first catch); ids that
  // no longer exist on disk (an external edit landed mid-switch) drop out
  const ids = new Set(doc.layers.map((l) => l.id));
  doc.selectedIds.clear();
  for (const id of s.selectedIds) if (ids.has(id)) doc.selectedIds.add(id);
  if (s.activeLayerId && ids.has(s.activeLayerId)) doc.activeLayerId = s.activeLayerId;
  renderChrome();
}

/** ✗54's exhaustive per-view state diff — the tab-isolation harness (dev
 *  only). With two projects, mutates each tab's view state (history depth,
 *  viewport, selection, playheads, panel selection), round-trips switches
 *  and diffs snapshots field by field; every mismatch is reported. The
 *  active TOOL is global-by-design (PS keeps one tool across documents) and
 *  is asserted shared rather than isolated. */
async function tabStateDiff(dirA: string, dirB: string): Promise<{ pass: boolean; diffs: string[] }> {
  const startedIn = activeTabDir;
  const diffs: string[] = [];
  const hashU8 = (u: Uint8Array): string => {
    let x = 2166136261;
    for (let i = 0; i < u.length; i += 7) {
      x ^= u[i];
      x = Math.imul(x, 16777619) >>> 0;
    }
    return `${u.length}:${x >>> 0}`;
  };
  const hashStr = (s: string): string => {
    let x = 2166136261;
    for (let i = 0; i < s.length; i += 3) {
      x ^= s.charCodeAt(i);
      x = Math.imul(x, 16777619) >>> 0;
    }
    return `${s.length}:${x >>> 0}`;
  };
  const histId = (e: import('./document.js').HistoryEntry): string =>
    e.type === 'paint' ? `p:${e.label}:${e.layerId}:${e.keys.join('|')}` : `m:${e.label}:${hashStr(e.before)}→${hashStr(e.after)}`;
  const snap = (): Record<string, unknown> => {
    const h = doc.exportHistory();
    return {
      history: h.past.map(histId),
      future: h.future.map(histId),
      zoom: viewport.zoom,
      panX: viewport.panX,
      panY: viewport.panY,
      rotation: viewport.rotation,
      selection: selection?.mask ? `${selection.width}×${selection.height}#${hashU8(selection.mask)}` : null,
      playheads: [...doc.animFrames.entries()].map(([k, v]) => `${k}:${v}`).sort(),
      activeLayerId: doc.activeLayerId,
      selectedIds: [...doc.selectedIds].sort(),
      layers: `${doc.layers.length}:${doc.layers.map((l) => l.id).join(',')}`,
      tool: paint.tool,
    };
  };
  const diffSnap = (want: Record<string, unknown>, got: Record<string, unknown>, label: string): void => {
    for (const k of Object.keys(want)) {
      if (k === 'tool') continue; // global-by-design, checked separately
      const a = JSON.stringify(want[k]);
      const b = JSON.stringify(got[k]);
      if (a !== b) diffs.push(`${label}: ${k} ${a} ≠ ${b}`);
    }
  };
  // give the tab a distinctive, exhaustive view state
  const mutate = (tag: string, zoom: number, withSelection: boolean): void => {
    viewport.zoom = zoom;
    viewport.panX = zoom * 10;
    viewport.panY = zoom * 20;
    viewport.rotation = tag === 'A' ? 0.1 : 0.2;
    doc.withUndo(`✗54-${tag}`, () => {});
    if (withSelection && selection) selection.mask = new Uint8Array(selection.width * selection.height).fill(255);
    else selection?.none();
    // the SECOND layer — load picks the top one, so an unrestored
    // activeLayerId cannot pass by coincidence
    const lid = doc.layers[1]?.id ?? doc.layers[0]?.id ?? null;
    if (lid) {
      doc.animFrames.set(lid, tag === 'A' ? 2 : 1);
      doc.activeLayerId = lid;
      doc.selectedIds.clear();
      doc.selectedIds.add(lid);
    }
    renderChrome();
  };

  if (activeTabDir !== dirA) await switchTab(dirA);
  mutate('A', 2, true);
  const snapA = snap();
  await switchTab(dirB); // stashes A on the way out
  mutate('B', 4, false);
  const snapB = snap();
  // the two tabs must hold DIFFERENT view state or the diff proves nothing
  if (snapA.zoom === snapB.zoom) diffs.push('setup: zoom not distinctive — fixture broken');
  if (snapA.selection === snapB.selection) diffs.push('setup: selection not distinctive — fixture broken');

  await switchTab(dirA);
  diffSnap(snapA, snap(), 'A after 1 round-trip');
  await switchTab(dirB);
  diffSnap(snapB, snap(), 'B after 1 round-trip');
  await switchTab(dirA);
  diffSnap(snapA, snap(), 'A after 2 round-trips');

  // global-by-design: the tool travels WITH the user, not the document
  if (snapA.tool !== snapB.tool) diffs.push('tool: expected shared across tabs');

  if (startedIn && startedIn !== dirA) await switchTab(startedIn);
  return { pass: diffs.length === 0, diffs };
}

async function closeTab(dir: string): Promise<void> {  const i = openTabs.findIndex((t) => t.dir === dir);
  if (i < 0) return;
  if (doc.dirty && dir === activeTabDir) {
    const choice = await askSaveDiscardCancel();
    if (choice === 'cancel') return;
    if (choice === 'save') await saveAndSync().catch(showError);
    // discard: the in-memory edits die with the switch below (disk is truth)
    doc.dirty = false;
  }
  openTabs.splice(i, 1);
  if (dir === activeTabDir) {
    const next = openTabs[i] ?? openTabs[i - 1];
    if (next) {
      activeTabDir = next.dir;
      await openProject(next.dir).catch(showError);
      restoreTabSession(next.dir);
    } else {
      activeTabDir = null;
      showWelcome();
    }
  }
  tabSessions.delete(dir);
  try { localStorage.setItem('compo.tabs', JSON.stringify({ tabs: openTabs.map((t) => t.dir), active: activeTabDir })); } catch { /* best-effort */ }
  renderTabs();
}

function pushTab(dir: string): void {
  if (!openTabs.some((t) => t.dir === dir)) openTabs.push({ dir });
  activeTabDir = dir;
  try { localStorage.setItem('compo.tabs', JSON.stringify({ tabs: openTabs.map((t) => t.dir), active: activeTabDir })); } catch { /* best-effort */ }
  renderTabs();
}

/** Restores the last session's tabs (PS remembers open documents too). */
function restoreTabs(): void {
  try {
    const saved = JSON.parse(localStorage.getItem('compo.tabs') ?? 'null') as { tabs?: string[]; active?: string } | null;
    if (saved?.tabs?.length) {
      openTabs = saved.tabs.map((dir) => ({ dir }));
      renderTabs();
    }
  } catch { /* corrupted store → none */ }
}

/** Non-blocking error surface — alert() freezes the renderer's main thread
 *  (every keystroke, animation AND automation stalls until dismissal), and
 *  a queue keeps one error from swallowing the next. */
const errorQueue: string[] = [];
let errorShown = false;
function showError(e: unknown): void {
  console.error(e);
  errorQueue.push(e instanceof Error ? e.message : String(e));
  if (errorShown) return;
  errorShown = true;
  const next = (): void => {
    const message = errorQueue.shift();
    if (message === undefined) { errorShown = false; return; }
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.innerHTML = `<div class="dialog-head"><span>出错了</span><span class="dialog-actions"><button data-act="ok">确定</button></span></div><div class="dialog-body"><p class="error-text"></p></div>`;
    box.querySelector('.error-text')!.textContent = message;
    wrap.append(box);
    document.body.append(wrap);
    box.querySelector('[data-act="ok"]')!.addEventListener('click', () => { wrap.remove(); next(); }, { once: true });
  };
  next();
}

/** Small size-prompt helper (T2 stopgap; proper dialogs later). */
/** Remappable keymap dialog: click a row, press a new combo, saved to localStorage. */
function openKeymapDialog(): void {
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>快捷键</span><span class="dialog-actions"><button data-act="reset">重置全部</button><button data-act="ok">关闭</button></span></div><div class="dialog-body keymap-list"></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const list = box.querySelector('.keymap-list')!;
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = '点击某行的快捷键，再按新组合；点 ⊗ 清除该快捷键。';
  list.before(hint);
  let listening: string | null = null;
  const render = (): void => {
    list.replaceChildren();
    for (const b of keymap.all()) {
      const row = document.createElement('div');
      row.className = 'dlg-row';
      const label = document.createElement('span');
      label.textContent = b.label;
      const keyBtn = document.createElement('button');
      keyBtn.textContent = listening === b.id ? '按下新组合…' : b.key || '（无）';
      const def = keymap.binding(b.id);
      if (def.key !== keymap.defaultKey(b.id)) keyBtn.style.fontWeight = 'bold';
      keyBtn.addEventListener('click', () => {
        listening = b.id;
        render();
      });
      row.append(label, keyBtn);
      // while recording a row that still has a chord, ⊗ removes it outright
      if (listening === b.id && b.key) {
        const clearBtn = document.createElement('button');
        clearBtn.textContent = '⊗';
        clearBtn.title = '清除该快捷键';
        clearBtn.addEventListener('click', () => {
          keymap.clear(listening!);
          listening = null;
          render();
        });
        row.append(clearBtn);
      }
      list.append(row);
    }
  };
  render();
  const onKey = (e: KeyboardEvent): void => {
    if (!listening) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      listening = null;
      render();
      return;
    }
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('ctrl');
    if (e.shiftKey) parts.push('shift');
    const k = e.key.toLowerCase();
    if (k !== 'shift' && k !== 'control' && k !== 'meta' && k !== 'alt') parts.push(k);
    if (parts.length) {
      keymap.rebind(listening, parts.join('+'));
      listening = null;
      render();
    }
  };
  window.addEventListener('keydown', onKey, { capture: true });
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    window.removeEventListener('keydown', onKey, { capture: true } as EventListenerOptions);
    wrap.remove();
  });
  box.querySelector('[data-act="reset"]')!.addEventListener('click', () => {
    keymap.reset();
    render();
  });
}

/** 路径面板 (v10) — the document's named paths. 存储形状 pulls the active
 *  path layer's geometry into a doc-px path (layer untouched); 载入选区
 *  rasterizes through the shared subpath kernel; rows rename on dblclick. */
let activePathId: string | null = null;
function renderPathList(): void {
  const list = $('path-list') as HTMLElement | null;
  if (!list) return;
  const paths = doc.docPaths;
  list.innerHTML = '';
  if (!doc.manifest) return;
  if (!activePathId && paths.length) activePathId = paths[0].id;
  if (activePathId && !paths.some((p) => p.id === activePathId)) activePathId = paths[0]?.id ?? null;
  for (const p of paths) {
    const row = document.createElement('div');
    row.className = 'path-row' + (p.id === activePathId ? ' active' : '');
    const name = document.createElement('span');
    name.className = 'path-name';
    name.textContent = p.name;
    const meta = document.createElement('span');
    meta.className = 'path-meta';
    meta.textContent = `${p.subpaths.length} 子路径`;
    row.append(name, meta);
    row.addEventListener('click', () => {
      activePathId = p.id;
      renderPathList();
    });
    row.addEventListener('dblclick', () => {
      void promptText('重命名路径', p.name).then((v) => {
        if (v && v.trim()) doc.renameDocPath(p.id, v.trim());
      });
    });
    list.append(row);
  }
  if (!paths.length) {
    const empty = document.createElement('div');
    empty.className = 'path-row';
    empty.style.color = 'var(--fg-dim, #768390)';
    empty.textContent = '无路径 — 用钢笔画一个形状后点「存储形状」';
    list.append(empty);
  }
  (list.parentElement?.querySelector('#btn-path-select') as HTMLButtonElement | null)!.disabled = !activePathId;
  (list.parentElement?.querySelector('#btn-path-del') as HTMLButtonElement | null)!.disabled = !activePathId;
}

/** A proper in-app input dialog — window.prompt is unreliable in webviews
 *  and untestable from automation (same debt family as alert()). Resolves
 *  null on cancel/Escape, the trimmed input on OK/Enter. */
function promptText(title: string, defaultValue: string): Promise<string | null> {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.innerHTML = `<div class="dialog-head"><span></span><span class="dialog-actions"><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div>
      <div class="dialog-body"><input class="dlg-input" type="text"></div>`;
    box.querySelector('.dialog-head span')!.textContent = title;
    const input = box.querySelector('input')!;
    input.value = defaultValue;
    const done = (v: string | null): void => {
      wrap.remove();
      window.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const ok = (): void => done(input.value.trim());
    box.querySelector('[data-act="ok"]')!.addEventListener('click', ok);
    box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => done(null));
    const onKey = (e: KeyboardEvent): void => {
      e.stopPropagation();
      if (e.key === 'Enter') ok();
      else if (e.key === 'Escape') done(null);
    };
    window.addEventListener('keydown', onKey, true);
    input.addEventListener('keydown', (e) => e.stopPropagation());
    wrap.append(box);
    document.body.append(wrap);
    input.focus();
    input.select();
  });
}

/** A proper in-app confirm — window.confirm is untestable from automation
 *  and can freeze webviews (same debt family as prompt/alert). Resolves
 *  true on OK/Enter, false on cancel/Escape. */
/** 图像大小… (audit ✗27): PS-shaped dialog — W/H with aspect lock and a
 *  percent quick-entry; resizeImage resamples every layer. */
function promptImageSize(): void {
  const m = doc.manifest;
  if (!m) return;
  const W0 = m.canvas.width;
  const H0 = m.canvas.height;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>图像大小</span><span class="dialog-actions"><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div>
    <div class="dialog-body">
      <label class="dlg-row"><span>宽度</span><input id="is-w" type="number" min="1" max="30000" value="${W0}" style="width:90px"> px</label>
      <label class="dlg-row"><span>高度</span><input id="is-h" type="number" min="1" max="30000" value="${H0}" style="width:90px"> px</label>
      <label class="dlg-row"><span>缩放</span><input id="is-pct" type="number" min="1" max="3200" value="100" style="width:70px"> %</label>
      <label class="dlg-row"><span></span><label class="dlg-inline"><input id="is-lock" type="checkbox" checked> 约束比例</label></label>
      <p class="hint">当前 ${W0} × ${H0}px — 图像大小会重采样所有图层。</p>
    </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const wIn = box.querySelector('#is-w') as HTMLInputElement;
  const hIn = box.querySelector('#is-h') as HTMLInputElement;
  const pctIn = box.querySelector('#is-pct') as HTMLInputElement;
  const lock = box.querySelector('#is-lock') as HTMLInputElement;
  wIn.addEventListener('input', () => { if (lock.checked) hIn.value = String(Math.max(1, Math.round(Number(wIn.value) * H0 / W0))); });
  hIn.addEventListener('input', () => { if (lock.checked) wIn.value = String(Math.max(1, Math.round(Number(hIn.value) * W0 / H0))); });
  pctIn.addEventListener('input', () => {
    const p = Number(pctIn.value);
    if (Number.isFinite(p) && p > 0) {
      wIn.value = String(Math.max(1, Math.round(W0 * p / 100)));
      hIn.value = String(Math.max(1, Math.round(H0 * p / 100)));
    }
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => wrap.remove());
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    const w = Math.max(1, Math.min(30000, Number(wIn.value) || W0));
    const h = Math.max(1, Math.min(30000, Number(hIn.value) || H0));
    wrap.remove();
    void doc.resizeImage(w, h).catch(showError);
    renderChrome();
  });
}

/** 画布大小… (audit ✗27): W/H plus PS's 3×3 anchor grid — where the old
 *  content sits inside the new canvas. */
function promptCanvasSize(): void {
  const m = doc.manifest;
  if (!m) return;
  const W0 = m.canvas.width;
  const H0 = m.canvas.height;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>画布大小</span><span class="dialog-actions"><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div>
    <div class="dialog-body">
      <label class="dlg-row"><span>宽度</span><input id="cs-w" type="number" min="1" max="30000" value="${W0}" style="width:90px"> px</label>
      <label class="dlg-row"><span>高度</span><input id="cs-h" type="number" min="1" max="30000" value="${H0}" style="width:90px"> px</label>
      <label class="dlg-row"><span>锚点</span><div id="cs-anchor" class="anchor-grid"></div></label>
      <p class="hint">当前 ${W0} × ${H0}px — 画布大小保留像素，按锚点摆放。</p>
    </div>`;
  wrap.append(box);
  document.body.append(wrap);
  // 3×3 anchor: (col,row) 0..2 → anchorX/Y 0|0.5|1 (resizeCanvas's contract)
  const anchorDiv = box.querySelector('#cs-anchor') as HTMLElement;
  const cells: HTMLButtonElement[] = [];
  let ax = 0.5, ay = 0.5;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.style.width = '26px';
      b.style.height = '26px';
      b.title = col === 0 ? '左' : col === 1 ? '中' : '右';
      const setActive = (): void => cells.forEach((c, i) => c.classList.toggle('active', Math.floor(i / 3) === row && i % 3 === col));
      b.addEventListener('click', () => {
        ax = col / 2;
        ay = row / 2;
        setActive();
      });
      if (row === 1 && col === 1) b.classList.add('active');
      anchorDiv.append(b);
      cells.push(b);
    }
  }
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => wrap.remove());
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    const w = Math.max(1, Math.min(30000, Number((box.querySelector('#cs-w') as HTMLInputElement).value) || W0));
    const h = Math.max(1, Math.min(30000, Number((box.querySelector('#cs-h') as HTMLInputElement).value) || H0));
    wrap.remove();
    doc.resizeCanvas(w, h, ax as 0 | 0.5 | 1, ay as 0 | 0.5 | 1);
    renderChrome();
  });
}

let psdCanvasReady = false;
function ensurePsdCanvas(): void {
  if (psdCanvasReady) return;
  // the factory receives the canvas dims ag-psd needs — ignoring them leaves
  // every layer canvas at the DOM default 300×150 (garbage pixels, wrong transforms)
  initializeCanvas((w: number, h: number) => {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    return cv;
  });
  psdCanvasReady = true;
}

// the error text promises GIF / BMP too — the browser decodes both natively, so map them
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };

/** Rasterizes an SVG in-page (browser-native decoder): the imported layer
 *  is a plain PNG from here on, identical to any other image layer. Falls
 *  back to the viewBox when width/height are missing. */
async function rasterizeSvg(bytesB64: string): Promise<{ dataUrl: string; width: number; height: number } | null> {
  const text = atob(bytesB64);
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') return null;
  const num = (v: string | null): number => (v ? Number(v) : NaN);
  let w = num(svg.getAttribute('width'));
  let h = num(svg.getAttribute('height'));
  if ((!Number.isFinite(w) || !Number.isFinite(h)) && svg.getAttribute('viewBox')) {
    const vb = svg.getAttribute('viewBox')!.split(/[ ,]+/).map(Number);
    if (vb.length === 4 && Number.isFinite(vb[2]) && Number.isFinite(vb[3])) {
      w = vb[2];
      h = vb[3];
    }
  }
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    w = 512;
    h = 512;
  }
  const img = new Image();
  img.src = `data:image/svg+xml;base64,${bytesB64}`;
  await img.decode();
  const cv = document.createElement('canvas');
  cv.width = Math.round(w);
  cv.height = Math.round(h);
  cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height);
  return { dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height };
}

/** Import tail shared by SVG rasterization and camera RAW / HEIF decode:
 *  stage the PNG asset, add a fit-scaled image layer, one undo entry. */
async function addPngLayer(name: string, dataUrl: string): Promise<void> {
  if (!doc.manifest) return;
  const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-v`).slice(0, 8);
  const rel = `images/${id}.png`;
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = Math.min(1, doc.manifest.canvas.width / bitmap.width, doc.manifest.canvas.height / bitmap.height);
  await backend.writeImage(doc.dir!, rel, dataUrl);
  doc.dataUrls.set(rel, dataUrl);
  doc.assets.set(rel, bitmap);
  doc.withUndo(`导入 ${name}`, (m) => {
    m.layers.push({
      id, name, kind: 'image', imageFile: rel,
      transform: { x: 0, y: 0, width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) },
    });
  });
  doc.activeLayerId = id;
  doc.recompose();
}

/** One decode for both input kinds — the Tauri pick hands over base64
 *  (IPC), drag-drop hands raw bytes. The tight loop (not Uint8Array.from's
 *  per-char callback) keeps a 100 MB decode under a couple of seconds. */
function decodeImportBytes(bytes: Uint8Array | string): Uint8Array {
  return typeof bytes !== 'string' ? bytes : b64ToBytes(bytes);
}

/** Chunked bytes→base64 (a spread or per-char concat blows the arg/string
 *  limits on multi-MB files — SVG is the only caller today). */
function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Very large PSD/PSB: importing every layer can outgrow the webview's
 *  memory (all decoded canvases exist at once). Ask which mode to use. */
function askBigPsdImport(name: string, sizeBytes: number): Promise<'full' | 'flatten' | 'cancel'> {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const box = document.createElement('div');
    box.className = 'dialog';
    const mb = (sizeBytes / 1024 / 1024).toFixed(0);
    box.innerHTML = `<div class="dialog-head"><span>大文件导入 — ${name}</span></div>
      <div class="dialog-body">
        <p>文件约 ${mb} MB：完整导入所有图层需要大量内存，可能在导入中途崩溃。</p>
        <label class="dlg-row"><span>模式</span>
          <select id="big-psd-mode">
            <option value="flatten">拼合为单层（安全，保留合成外观）</option>
            <option value="full">完整导入所有图层（有崩溃风险）</option>
          </select></label>
        <p class="hint">拼合后的文档仍可正常编辑，只是没有分层。大文件导入期间界面可能短暂无响应，请耐心等待。</p>
      </div>
      <div class="dialog-actions"><button data-act="ok">导入</button><button data-act="cancel">取消</button></div>`;
    wrap.append(box);
    document.body.append(wrap);
    const sel = box.querySelector('#big-psd-mode') as HTMLSelectElement;
    box.querySelector('[data-act="ok"]')!.addEventListener('click', () => { wrap.remove(); resolve(sel.value as 'full' | 'flatten'); });
    box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => { wrap.remove(); resolve('cancel'); });
  });
}

const psbCanvasFactory = (w: number, h: number): PsbCanvas => {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  return cv as unknown as PsbCanvas;
};

/** Offloads PSD/PSB parsing and conversion to a worker so the main thread
 *  stays responsive. Returns a promise that resolves when the worker posts
 *  its final message. */
/** Import cancelled by the user — unwinds silently (nothing was written). */
class ImportCancelled extends Error {}

/** Raw pixels streamed from the import worker (transferred buffers). */
interface StreamedPixels {
  rel?: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

type PsdImportResult =
  | { type: 'flatten'; asset: { bytes: Uint8Array } }
  | {
      type: 'done';
      /** project-relative path → raw pixels (the worker sends no bitmaps:
       *  every ImageBitmap born in the worker went stale after its first
       *  draw, so the main thread owns bitmap creation) */
      assets: Map<string, StreamedPixels>;
      manifest: any;
      report: ConversionReport;
      groupId: string;
      anchorId: string;
      hasAnchor: boolean;
    };

/** Runs the PSD import worker. Pixels stream in as transferred ImageData
 *  buffers; the worker is terminated the moment the promise settles, freeing
 *  its copy of the parsed file immediately. */
function runPsdImportWorker(
  name: string,
  bytes: Uint8Array,
  ext: string,
  onProgress: (done: number, total: number) => void,
  onStage: (stage: string) => void,
): { promise: Promise<PsdImportResult>; cancel: () => void } {
  const assets = new Map<string, StreamedPixels>();
  const worker = new Worker(new URL('./worker/psd-import.worker.ts', import.meta.url), { type: 'module' });
  let settled = false;
  let rejectOuter: ((e: Error) => void) | null = null;
  const promise = new Promise<PsdImportResult>((resolve, reject) => {
    rejectOuter = reject;
    worker.onmessage = (e: MessageEvent) => {
      const d: StreamedPixels & { type: string; done?: number; total?: number; stage?: string; message?: string; manifest?: any; report?: ConversionReport; groupId?: string; anchorId?: string; hasAnchor?: boolean; bytes?: Uint8Array } = e.data;
      if (d.type === 'progress') onProgress(d.done!, d.total!);
      else if (d.type === 'stage') onStage(d.stage!);
      else if (d.type === 'asset' && d.rel) assets.set(d.rel, { rel: d.rel, width: d.width, height: d.height, rgba: d.rgba });
      else if (d.type === 'flatten') {
        settled = true;
        resolve({ type: 'flatten', asset: { bytes: d.bytes! } });
      } else if (d.type === 'done') {
        settled = true;
        resolve({ type: 'done', assets, manifest: d.manifest, report: d.report!, groupId: d.groupId!, anchorId: d.anchorId!, hasAnchor: !!d.hasAnchor });
      } else if (d.type === 'error') {
        settled = true;
        reject(new Error(`"${name}" 解析失败：${d.message}`));
      }
    };
    worker.onerror = (err) => {
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    worker.postMessage({ name, bytes, ext }, [bytes.buffer]);
  }).finally(() => worker.terminate());
  return {
    promise,
    // cancel is a hard kill: the manifest is never pushed, so the document
    // stays exactly as it was
    cancel: () => {
      if (settled) return;
      settled = true;
      worker.terminate();
      rejectOuter?.(new ImportCancelled());
    },
  };
}

/** Background PNG encode + disk write of freshly imported pixels — the
 *  document renders from the (few) wrapped bitmaps long before this
 *  finishes, but saves wait for it so the manifest never references files
 *  that are not on disk yet. off-thread encode (convertToBlob); each raw
 *  buffer is dropped as soon as its PNG exists. The promise registers on
 *  the document BEFORE the first recompose, so no save or lazy read can
 *  slip in ahead of the writer. */
function flushImportWrites(dir: string, doc: DocumentModel, entries: Array<{ rel: string; rgba: Uint8ClampedArray; width: number; height: number }>): Promise<void> {
  const isDev = !(window as unknown as { __TAURI__?: unknown }).__TAURI__;
  const run: Promise<void> = (async (): Promise<void> => {
    let batch: Array<{ rel: string; dataUrl: string }> = [];
    const drainTauri = async (): Promise<void> => {
      if (!batch.length) return;
      await backend.writeImages(dir, batch);
      batch = [];
    };
    for (let i = 0; i < entries.length; i++) {
      const { rel, rgba, width, height } = entries[i];
      const cv = new OffscreenCanvas(width, height);
      const ctx = cv.getContext('2d')!;
      ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
      entries[i] = null as never; // the raw buffer is garbage from here on
      const blob = await cv.convertToBlob({ type: 'image/png' });
      cv.width = 0;
      if (isDev) {
        const res = await fetch(`/dev-api/write-image-bytes?dir=${encodeURIComponent(dir)}&rel=${encodeURIComponent(rel)}`, {
          method: 'POST',
          body: blob,
        });
        if (!res.ok) throw new Error(`${rel}: 写入失败 (${res.status})`);
      } else {
        const png = new Uint8Array(await blob.arrayBuffer());
        batch.push({ rel, dataUrl: 'data:image/png;base64,' + bytesToB64(png) });
        if (batch.length >= 32) await drainTauri();
      }
    }
    await drainTauri();
  })().finally(() => {
    // identity check: a newer import may have registered its own flush
    if (doc.pendingAssetWrites === run) doc.pendingAssetWrites = null;
  });
  doc.pendingAssetWrites = run;
  return run;
}

/** Flatten a PSD/PSB to a single PNG layer — the huge-file choice AND the
 *  fallback for files saved without a layer section. */
async function importFlattenedOf(name: string, buf: Uint8Array, ext: string): Promise<void> {
  const flat = ext === 'psb'
    ? parsePsb(buf, psbCanvasFactory, { flattenOnly: true })
    : parsePsdFlattened(buf.buffer as ArrayBuffer);
  const cv = (flat as { canvas?: HTMLCanvasElement | null }).canvas;
  if (!cv) throw new Error(`${name}: 文件里既没有图层也没有合成图，无法导入`);
  const dataUrl = cv.toDataURL('image/png');
  (flat as { canvas?: HTMLCanvasElement | null }).canvas = undefined;
  cv.width = 0;
  await importOne(`${name.replace(/\.(psd|psb)$/i, '')}-拼合.png`, dataUrl.slice(dataUrl.indexOf(',') + 1), { grow: true });
}

/** Materializes a picked file's bytes. Browser pickers already hold them;
 *  the desktop picker returns disk paths — pull the content in bounded
 *  chunks so a multi-GB file never becomes one IPC string (the webview's
 *  max string length is far below what big PSDs need). */
async function resolveImportBytes(file: ImportedFile, label = file.name): Promise<Uint8Array> {
  if (file.bytes) return file.bytes;
  if (!file.path) throw new Error(`${file.name}: 没有文件内容`);
  const total = file.size ?? 0;
  const out = new Uint8Array(total);
  const CH = 8 * 1024 * 1024;
  const progress = document.createElement('div');
  progress.id = 'read-progress';
  progress.textContent = `读取 ${label}… 0%`;
  document.body.append(progress);
  try {
    for (let off = 0; off < total; off += CH) {
      const len = Math.min(CH, total - off);
      const b64 = await backend.readBytesChunk(file.path, off, len);
      const bin = atob(b64);
      if (bin.length !== len) throw new Error(`${file.name}: 分块读取长度不符`);
      for (let i = 0; i < bin.length; i++) out[off + i] = bin.charCodeAt(i);
      progress.textContent = `读取 ${label}… ${Math.round(((off + len) / total) * 100)}%`;
    }
  } finally {
    progress.remove();
  }
  return out;
}

/** Imports one file (by name + base64 bytes) as layers — shared by the pick
 *  dialog and window drag-drop. `guard:false` when the caller already asked
 *  the big-file question — asking twice reads as a bug to users. `grow` places
 *  raster imports at 1:1 and expands the canvas to contain them (the
 *  flattened-PSD path: the composite IS the document, PS sizing rules). */
async function importOne(name: string, bytes: Uint8Array | string, opts?: { guard?: boolean; grow?: boolean }): Promise<void> {
  if (!doc.manifest) return;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'psd' || ext === 'psb') {
    ensurePsdCanvas();
    // huge documents can hold dozens of full-size layer canvases at once —
    // more than a webview process survives. Ask BEFORE decoding anything:
    // the base64 decode itself is seconds of main-thread time at this size.
    const sizeHint = typeof bytes === 'string' ? bytes.length * 0.75 : bytes.length;
    if (opts?.guard !== false && sizeHint > 120 * 1024 * 1024) {
      const choice = await askBigPsdImport(name, sizeHint);
      if (choice === 'cancel') return;
      if (choice === 'flatten') {
        await importFlattenedOf(name, decodeImportBytes(bytes), ext);
        return;
      }
    }
    const buf = decodeImportBytes(bytes);
    const progress = document.createElement('div');
    progress.id = 'import-progress';
    const stageEl = document.createElement('span');
    stageEl.textContent = '准备解析…';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = '取消';
    progress.append(`正在导入 ${name}… `, stageEl, cancelBtn);
    document.body.append(progress);
    const STAGES: Record<string, string> = {
      parse: '解析图层结构…',
      anchor: '读取合成图…',
      convert: '转换图层…',
      encode: '编码图片…',
    };
    const run = runPsdImportWorker(
      name,
      buf,
      ext,
      (done, total) => {
        stageEl.textContent = `已编码 ${done}/${total} 张图片`;
      },
      (s) => {
        stageEl.textContent = STAGES[s] ?? s;
      },
    );
    cancelBtn.addEventListener('click', () => run.cancel());
    let result: PsdImportResult;
    try {
      result = await run.promise;
    } catch (e) {
      if (e instanceof ImportCancelled) return; // silent: nothing was written
      throw e;
    } finally {
      progress.remove();
    }
    if (result.type === 'flatten') {
      await importOne(`${name.replace(/\.(psd|psb)$/i, '')}-拼合.png`, result.asset.bytes, { grow: true });
      return;
    }
    const { assets, manifest: psdManifest, report, groupId, anchorId, hasAnchor } = result;
    doc.withUndo(`导入 ${name}`, (m) => {
      // the PSD's own canvas is the frame Photoshop shows — an import into a
      // smaller document must grow the canvas, not clip the content
      if (psdManifest.canvas.width > m.canvas.width || psdManifest.canvas.height > m.canvas.height) {
        m.canvas.width = Math.max(m.canvas.width, psdManifest.canvas.width);
        m.canvas.height = Math.max(m.canvas.height, psdManifest.canvas.height);
        report.notes.push(`画布已扩展到 ${m.canvas.width}×${m.canvas.height}（PSD 画幅）`);
      }
      // the manifest arrives pre-remapped (fresh non-colliding ids, final
      // imageFile/mask paths) — the worker needed those paths up front
      if (hasAnchor) {
        for (const layer of psdManifest.layers) {
          if (!layer.parentId) layer.parentId = groupId; // tuck roots under the hidden group
        }
        m.layers.push({ id: groupId, name: `PSD 图层 — ${name}`, kind: 'image', isGroup: true, visible: false }, ...psdManifest.layers);
        m.layers.push({
          id: anchorId,
          name: 'PS 合成图（编辑图层时请隐藏此层）',
          kind: 'image',
          imageFile: `images/${anchorId}.png`,
        });
        report.notes.push('默认显示 PS 合成图（与 Photoshop 打开所见一致）；编辑分层请显示「PSD 图层」组并隐藏合成图');
      } else {
        m.layers.push(...psdManifest.layers);
      }
    });
    // bitmap creation happens HERE, from the raw streamed pixels — every
    // ImageBitmap born inside the worker rendered blank after its first
    // draw, but main-thread bitmaps are stable for the session. Only what
    // the default view renders gets wrapped; hidden layers stay on disk
    // and the lazy asset cache decodes them on reveal.
    const neededNow = doc.neededRels();
    const toFlush: Array<{ rel: string; rgba: Uint8ClampedArray; width: number; height: number }> = [];
    stageEl.textContent = '生成位图…';
    document.body.append(progress);
    try {
      let n = 0;
      for (const [rel, a] of assets) {
        toFlush.push({ rel, rgba: a.rgba, width: a.width, height: a.height });
        if (neededNow.has(rel)) {
          doc.installAsset(rel, await createImageBitmap(new ImageData(a.rgba as Uint8ClampedArray<ArrayBuffer>, a.width, a.height)));
        }
        assets.delete(rel); // the raw buffer is owned by the flush from here
        if (++n % 16 === 0) await new Promise((r) => setTimeout(r, 0)); // keep the UI alive
      }
    } finally {
      progress.remove();
    }
    doc.live.invalidateAll();
    // register the flush before the first recompose: an autosave ticking in
    // the next tick must find it and wait, and lazy reads gate on it too
    const flush = doc.dir && toFlush.length ? flushImportWrites(doc.dir, doc, toFlush) : null;
    doc.recompose();
    showReport(report);
    // PNG files for the project dir encode in the background — the document
    // is already usable from the bitmaps. importOne itself waits so its
    // caller's immediate save writes a manifest whose files exist.
    if (flush) await flush;
  } else if (ext === 'pdf') {
    // PDF: every page its own layer, rasterized at 300 DPI (Compositor
    // 1.5.4 semantics); into an open canvas each page fits like an image
    const { renderPdfPages } = await import('./pdf-import.js');
    const { loadPdfjs } = await import('./pdf-import-ui.js');
    const pages = await renderPdfPages(decodeImportBytes(bytes), await loadPdfjs(), (w: number, h: number) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      return c as never;
    });
    if (!pages.length) throw new Error(`${name}: PDF 里没有页面`);
    const base = name.replace(/\.pdf$/i, '');
    for (let i = 0; i < pages.length; i++) {
      await addPngLayer(pages.length > 1 ? `${base} · 页 ${i + 1}` : base, pages[i].dataUrl);
    }
  } else if (ext === 'gif') {
    // animated import (v7): every frame composites to a full-canvas PNG —
    // the layer carries the timeline, imageFile mirrors frame 0 (still view)
    const bin = decodeImportBytes(bytes);
    const { decodeGif, GifError } = await import('../../src/gif.js');
    let g: ReturnType<typeof decodeGif>;
    try {
      g = decodeGif(bin, { maxFrames: LIMITS.animMaxFrames, maxTotalPixels: LIMITS.animMaxFramePixels });
    } catch (e) {
      if (e instanceof GifError) throw new Error(`${name}: GIF 导入失败（${e.message.replace(/^GIF: /, '')}）`);
      throw e;
    }
    const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-g`).slice(0, 8);
    const framesMeta: Array<{ file: string; delayMs: number }> = [];
    const toFlush: Array<{ rel: string; rgba: Uint8ClampedArray; width: number; height: number }> = [];
    for (let k = 0; k < g.frames.length; k++) {
      const rel = `images/${id}.f${k}.png`;
      toFlush.push({ rel, rgba: g.frames[k].rgba, width: g.width, height: g.height });
      const cv = document.createElement('canvas');
      cv.width = g.width;
      cv.height = g.height;
      cv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(g.frames[k].rgba), g.width, g.height), 0, 0);
      doc.assets.set(rel, await createImageBitmap(cv));
      framesMeta.push({ file: rel, delayMs: Math.max(ANIM_DELAY_MS.min, g.frames[k].delayMs || 100) });
    }
    const animated = g.frames.length > 1;
    const scale = opts?.grow ? 1 : Math.min(1, doc.manifest.canvas.width / g.width, doc.manifest.canvas.height / g.height);
    const flush = doc.dir ? flushImportWrites(doc.dir, doc, toFlush) : null;
    doc.withUndo(`导入 ${name}`, (m) => {
      if (animated && m.version < 7) m.version = 7;
      if (opts?.grow && (g.width > m.canvas.width || g.height > m.canvas.height)) {
        m.canvas.width = Math.max(m.canvas.width, g.width);
        m.canvas.height = Math.max(m.canvas.height, g.height);
      }
      m.layers.push({
        id, name, kind: 'image', imageFile: framesMeta[0].file,
        ...(animated ? { animation: { frames: framesMeta, loopCount: g.loopCount } } : {}),
        transform: { x: 0, y: 0, width: Math.round(g.width * scale), height: Math.round(g.height * scale) },
      });
    });
    doc.activeLayerId = id;
    doc.recompose();
    refreshTimeline();
    if (flush) await flush;
  } else if (ext === 'svg') {
    const raster = await rasterizeSvg(typeof bytes === 'string' ? bytes : bytesToB64(bytes));
    if (!raster) throw new Error(`${name}: 不是有效的 SVG 文件`);
    await addPngLayer(name, raster.dataUrl);
  } else if (isDecodedImportExt(`.${ext}`)) {
    const bin = decodeImportBytes(bytes);
    const decoded = await decodeCameraBytes(bin, `.${ext}`);
    const cv = document.createElement('canvas');
    cv.width = decoded.width;
    cv.height = decoded.height;
    cv.getContext('2d')!.putImageData(new ImageData(decoded.rgba, decoded.width, decoded.height), 0, 0);
    await addPngLayer(name, cv.toDataURL('image/png'));
  } else if (MIME[ext]) {
    // normal images arrive as base64 from the Tauri pick or raw from
    // drag-drop — build the blob from whichever we got
    const blob = typeof bytes === 'string'
      ? await (await fetch(`data:${MIME[ext]};base64,${bytes}`)).blob()
      : new Blob([bytes as unknown as BlobPart], { type: MIME[ext] });
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-i`).slice(0, 8);
    const rel = `images/${id}.${ext}`;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    } catch {
      throw new Error(`${name}: 不是有效的图片文件（解码失败）`);
    }
    const scale = opts?.grow ? 1 : Math.min(1, doc.manifest.canvas.width / bitmap.width, doc.manifest.canvas.height / bitmap.height);
    await backend.writeImage(doc.dir!, rel, dataUrl);
    doc.dataUrls.set(rel, dataUrl);
    doc.assets.set(rel, bitmap);
    doc.withUndo(`导入 ${name}`, (m) => {
      if (opts?.grow && (bitmap.width > m.canvas.width || bitmap.height > m.canvas.height)) {
        m.canvas.width = Math.max(m.canvas.width, bitmap.width);
        m.canvas.height = Math.max(m.canvas.height, bitmap.height);
      }
      m.layers.push({
        id, name, kind: 'image', imageFile: rel,
        transform: { x: 0, y: 0, width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) },
      });
    });
    doc.activeLayerId = id;
    doc.recompose();
  } else {
    // silent no-ops read as "the app ignored me" — say what IS supported
    throw new Error(`暂不支持导入 ${name}。支持 PNG / JPEG / WebP / GIF / BMP / SVG / PSD / PSB 及常见相机 RAW。`);
  }
}

/** Picker-path import: the desktop picker knows the file SIZE up front, so
 *  the big-file guard fires before a single byte is pulled off disk (and
 *  only here — importOne must not ask again). */
async function importPicked(file: ImportedFile): Promise<void> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const size = file.bytes?.length ?? file.size ?? 0;
  let r: void;
  if ((ext === 'psd' || ext === 'psb') && size > 120 * 1024 * 1024) {
    const choice = await askBigPsdImport(file.name, size);
    if (choice === 'cancel') return;
    const bytes = await resolveImportBytes(file);
    if (choice === 'flatten') r = await importFlattenedOf(file.name, bytes, ext);
    else r = await importOne(file.name, bytes, { guard: false });
  } else {
    r = await importOne(file.name, await resolveImportBytes(file));
  }
  // persist immediately — imported layers lived only in memory before, and
  // closing the window (or a crash) silently discarded the whole import
  await saveAndSync().catch(showError);
}

async function importFiles(): Promise<void> {
  // artists hit 导入 with no project open (cold start) — route them through
  // the file-opening flow instead of silently doing nothing
  if (!doc.manifest) return openImagesAsProject();
  const files = await backend.pickImportFiles();
  if (!files.length) return;
  // per-file isolation: one bad/unusable file must not abort the rest
  for (const file of files) await importPicked(file).catch(showError);
}

// ---------- 动画时间轴（v7 GIF 图层） ----------
const tlEl = $('timeline');
const tlPlayBtn = $('tl-play') as HTMLButtonElement;
const tlFramesEl = $('tl-frames');
const tlDelayInput = $('tl-delay') as HTMLInputElement;
const tlDupBtn = $('tl-dup') as HTMLButtonElement;
const tlDelBtn = $('tl-del') as HTMLButtonElement;
const tlLeftBtn = $('tl-left') as HTMLButtonElement;
const tlRightBtn = $('tl-right') as HTMLButtonElement;
const tlLoopEl = $('tl-loop');

/** Which layer the strip shows: the active one when animated, else the
 *  topmost visible animated layer (PS's frame panel follows the timeline). */
function timelineLayer(): Layer | null {
  const active = doc.layers.find((l) => l.id === doc.activeLayerId);
  if (active?.animation) return active;
  return [...doc.layers].reverse().find((l) => l.animation && l.visible !== false) ?? null;
}

let tlTimer: number | null = null;
let tlClock = 0;
let tlLast = 0;
let tlSig = '';

function playheadOf(layerId: string, len: number): number {
  return Math.min(Math.max(doc.animFrames.get(layerId) ?? 0, 0), Math.max(0, len - 1));
}

function setPlayhead(layerId: string, k: number): void {
  doc.animFrames.set(layerId, k);
  doc.live.invalidateLayer(layerId);
  doc.recompose();
  viewport.draw();
  refreshTimeline();
}

function stopPlay(): void {
  if (tlTimer !== null) {
    window.clearInterval(tlTimer);
    tlTimer = null;
  }
  tlPlayBtn.textContent = '▶';
}

/** Rebuilds the strip when the timeline it shows actually changed (the
 *  signature guard keeps per-tick playback refreshes cheap). */
function refreshTimeline(): void {
  const layer = timelineLayer();
  if (!layer?.animation || !doc.manifest) {
    if (tlTimer !== null) stopPlay(); // layer deleted / animation stripped
    if (tlEl.hidden && tlSig === '') return;
    tlSig = '';
    tlEl.hidden = true;
    return;
  }
  const anim = layer.animation;
  const k = playheadOf(layer.id, anim.frames.length);
  const sig = `${doc.activeLayerId}|${layer.id}|${anim.frames.length}|${k}|${anim.frames.map((f) => f.file).join(',')}|${anim.frames.map((f) => f.delayMs).join(',')}|${anim.loopCount}|${doc.pixelRev}`;
  if (sig === tlSig && !tlEl.hidden) return;
  tlSig = sig;
  tlEl.hidden = false;
  tlFramesEl.innerHTML = '';
  const TH_H = 36;
  const tw = Math.max(24, Math.round(layer.transform?.width && layer.transform?.height
    ? TH_H * (layer.transform.width / layer.transform.height) : 48));
  anim.frames.forEach((f, i) => {
    const cell = document.createElement('button');
    cell.className = 'tl-frame' + (i === k ? ' active' : '');
    cell.title = `第 ${i + 1} 帧 · ${(f.delayMs / 1000).toFixed(2)}s`;
    const cv = document.createElement('canvas');
    cv.width = tw;
    cv.height = TH_H;
    const cctx = cv.getContext('2d')!;
    // the ACTIVE frame of the ACTIVE layer renders through the compositor
    // so painted pixels show up (audit ✗62 — thumbs used to stay stale)
    const bmp = i === k && doc.activeLayerId === layer.id
      ? doc.renderLayers([layer.id]) ?? doc.assets.get(f.file)
      : doc.assets.get(f.file);
    if (bmp) {
      const s = Math.min(tw / bmp.width, TH_H / bmp.height);
      const dw = bmp.width * s;
      const dh = bmp.height * s;
      cctx.drawImage(bmp as CanvasImageSource, (tw - dw) / 2, (TH_H - dh) / 2, dw, dh);
    }
    const badge = document.createElement('span');
    badge.textContent = String(i + 1);
    cell.append(cv, badge);
    cell.addEventListener('click', () => {
      if (doc.activeLayerId !== layer.id) {
        doc.activeLayerId = layer.id;
        renderChrome();
      }
      setPlayhead(layer.id, i);
    });
    tlFramesEl.append(cell);
  });
  tlDelayInput.value = (anim.frames[k].delayMs / 1000).toFixed(2);
  tlLoopEl.textContent = anim.loopCount === 0 ? '循环：无限' : `循环：${anim.loopCount} 次`;
}

/** The play clock advances every animated layer on its own schedule — all
 *  timelines share one clock so multi-GIF documents stay in sync. */
function tickPlay(): void {
  const now = performance.now();
  tlClock += now - tlLast;
  tlLast = now;
  let changed = false;
  for (const layer of doc.layers) {
    if (!layer.animation || layer.visible === false) continue;
    const total = layer.animation.frames.reduce((a, f) => a + f.delayMs, 0) || 1;
    let t = tlClock % total;
    let k = 0;
    for (; k < layer.animation.frames.length - 1; k++) {
      t -= layer.animation.frames[k].delayMs;
      if (t < 0) break;
    }
    if ((doc.animFrames.get(layer.id) ?? 0) !== k) {
      doc.animFrames.set(layer.id, k);
      doc.live.invalidateLayer(layer.id);
      changed = true;
    }
  }
  if (changed) {
    doc.recompose();
    viewport.draw();
    refreshTimeline();
  }
}

tlPlayBtn.addEventListener('click', () => {
  if (tlTimer !== null) {
    stopPlay();
    return;
  }
  tlClock = 0;
  tlLast = performance.now();
  tlTimer = window.setInterval(tickPlay, 40);
  tlPlayBtn.textContent = '⏸';
});

tlDelayInput.addEventListener('change', () => {
  const layer = timelineLayer();
  if (!layer?.animation) return;
  const k = playheadOf(layer.id, layer.animation.frames.length);
  const sec = Math.min(655, Math.max(0.02, Number(tlDelayInput.value) || 0.1));
  const ms = Math.round(sec * 1000);
  if (ms === layer.animation.frames[k].delayMs) return;
  doc.withUndo('调整帧延时', (m) => {
    const l = m.layers.find((x) => x.id === layer.id);
    if (l?.animation) l.animation.frames[k].delayMs = ms;
  });
  refreshTimeline();
});

tlDupBtn.addEventListener('click', () => {
  void (async () => {
    const layer = timelineLayer();
    if (!layer?.animation || !doc.dir) return;
    const k = playheadOf(layer.id, layer.animation.frames.length);
    const f = layer.animation.frames[k];
    const bmp = doc.assets.get(f.file);
    if (!bmp) {
      showToast('帧图片还在解码，稍后再试');
      return;
    }
    const cv = document.createElement('canvas');
    cv.width = bmp.width;
    cv.height = bmp.height;
    cv.getContext('2d')!.drawImage(bmp as CanvasImageSource, 0, 0);
    const dataUrl = cv.toDataURL('image/png');
    const uid = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-f`).slice(0, 8);
    const newRel = `images/${layer.id}.${uid}.png`;
    await backend.writeImage(doc.dir, newRel, dataUrl);
    doc.dataUrls.set(newRel, dataUrl);
    doc.assets.set(newRel, bmp); // same pixels: one bitmap serves both entries
    const dupMs = f.delayMs;
    doc.withUndo('复制帧', (m) => {
      const l = m.layers.find((x) => x.id === layer.id);
      if (l?.animation) l.animation.frames.splice(k + 1, 0, { file: newRel, delayMs: dupMs });
    });
    setPlayhead(layer.id, k + 1);
  })().catch(showError);
});

tlDelBtn.addEventListener('click', () => {
  const layer = timelineLayer();
  if (!layer?.animation) return;
  if (layer.animation.frames.length <= 1) {
    showToast('至少保留一帧');
    return;
  }
  const k = playheadOf(layer.id, layer.animation.frames.length);
  doc.withUndo('删除帧', (m) => {
    const l = m.layers.find((x) => x.id === layer.id);
    if (!l?.animation) return;
    l.animation.frames.splice(k, 1);
    if (k === 0) l.imageFile = l.animation.frames[0].file;
  });
  setPlayhead(layer.id, Math.min(k, layer.animation.frames.length - 2));
});

/** Reorder is the one timeline edit the playhead travels WITH: the moved
 *  frame keeps its position under the cursor (PS's frame panel). */
function moveFrame(delta: -1 | 1): void {
  const layer = timelineLayer();
  if (!layer?.animation) return;
  const anim = layer.animation;
  const k = playheadOf(layer.id, anim.frames.length);
  const j = k + delta;
  if (j < 0 || j >= anim.frames.length) return;
  doc.withUndo(delta < 0 ? '帧左移' : '帧右移', (m) => {
    const l = m.layers.find((x) => x.id === layer.id);
    if (!l?.animation) return;
    const [fr] = l.animation.frames.splice(k, 1);
    l.animation.frames.splice(j, 0, fr);
    // imageFile mirrors frame 0 (the still view) — keep it honest when the
    // head slot changes hands
    if (k === 0 || j === 0) l.imageFile = l.animation.frames[0].file;
  });
  setPlayhead(layer.id, j);
}
tlLeftBtn.addEventListener('click', () => moveFrame(-1));
tlRightBtn.addEventListener('click', () => moveFrame(1));

/** PS-style 文件→打开 for images/PSD: works with no project open. Sizes an
 *  untitled project from the first file (PSD header peek / bitmap decode),
 *  then imports everything as layers. */
async function openImagesAsProject(): Promise<void> {
  const files = await backend.pickImportFiles();
  if (!files.length) return;
  const createdHere = !doc.manifest;
  if (createdHere) {
    const ext = files[0].name.split('.').pop()?.toLowerCase() ?? '';
    let w = 1920;
    let h = 1080;
    if (ext === 'psd' || ext === 'psb') {
      // 64 bytes is the whole header — never pull the file just to size the doc
      const head = files[0].bytes
        ? files[0].bytes.subarray(0, 64)
        : b64ToBytes(await backend.readBytesChunk(files[0].path!, 0, 64));
      if (head.length >= 36 && head[0] === 0x38 && head[1] === 0x42 && head[2] === 0x50) {
        const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
        if (head[3] === 0x42) {
          h = dv.getUint32(20); // '8BPB': 8-byte fields — low words at +4
          w = dv.getUint32(28);
        } else {
          h = dv.getUint32(14); // PSD header: height @14, width @18 (both BE)
          w = dv.getUint32(18);
        }
      }
    } else {
      files[0].bytes = await resolveImportBytes(files[0]); // reused by importPicked below
      const first = files[0];
      const ext0 = first.name.split('.').pop()?.toLowerCase() ?? '';
      try {
        if (ext0 === 'pdf') {
          const { renderPdfPages } = await import('./pdf-import.js');
          const { loadPdfjs } = await import('./pdf-import-ui.js');
          const pages = await renderPdfPages(decodeImportBytes(first.bytes as Uint8Array), await loadPdfjs(), (pw: number, ph: number) => {
            const c = document.createElement('canvas');
            c.width = pw; c.height = ph;
            return c as never;
          }, 4e6 /* sizing probe: fast, low-res is enough */);
          if (pages.length) { w = pages[0].width; h = pages[0].height; }
        } else if (ext0 === 'svg') {
          const raster = await rasterizeSvg(bytesToB64(first.bytes as Uint8Array));
          if (raster) { w = raster.width; h = raster.height; }
        } else if (isDecodedImportExt(`.${ext0}`)) {
          // size the document from the decode (importOne decodes again — a RAW
          // import is not a hot loop, and a right-sized canvas beats saving it)
          const decoded = await decodeCameraBytes(decodeImportBytes(first.bytes as Uint8Array), `.${ext0}`);
          w = decoded.width;
          h = decoded.height;
        } else {
          const bmp = await createImageBitmap(new Blob([first.bytes as unknown as BlobPart]));
          w = bmp.width;
          h = bmp.height;
          bmp.close();
        }
      } catch {
        // undecodable first file (garbage/corrupt): default the untitled doc
        // and let the per-file import surface ITS error — cold start must not
        // die inside canvas sizing
      }
    }
    w = Math.max(1, Math.min(30000, w));
    h = Math.max(1, Math.min(30000, h));
    const manifest = { format: 'compo-project', version: 5, canvas: { width: w, height: h }, layers: [] as unknown[] };
    // never interrupt with a save-folder dialog mid-open — park the untitled
    // project under 文档/compo silently (另存为 moves it later)
    let dst: string | null = await backend.defaultProjectsDir().catch(() => null);
    if (dst) dst = `${dst.replace(/[\\/]$/, '')}/untitled-${Date.now()}`;
    else dst = `scratch/untitled-${Date.now()}`;
    await backend.saveProjectAs(dst, JSON.stringify(manifest, null, 2), {});
    await openProject(dst).catch(showError);
  }
  for (const file of files) await importPicked(file).catch(showError);
  // every import cancelled/failed — don't strand the user in an empty
  // untitled document that also litters 文档/compo and the recents list
  if (createdHere && doc.layers.length === 0 && doc.dir) await closeTab(doc.dir).catch(() => {});
}

/** Window-level drag-drop import (files land as layers, PSD included). */
function wireDropImport(): void {
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = e.dataTransfer?.files;
    if (!files?.length || !doc.manifest) return;
    void (async () => {
      for (const file of Array.from(files)) {
        // straight to bytes — any base64 round-trip of ~100 MB files
        // (string concat or atob) blocks or kills the renderer
        await importOne(file.name, new Uint8Array(await file.arrayBuffer())).catch(showError);
      }
      await saveAndSync().catch(showError); // imports must survive the window closing
    })();
  });
}

function showReport(report: ConversionReport): void {
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>转换报告 — ${report.file}</span><button data-act="ok">确定</button></div><div class="dialog-body"><p>${report.layersCreated} 个图层 · ${report.groupsCreated} 个组 · ${report.masksImported} 个蒙版</p><ul>${report.notes.map((n) => `<li>${n}</li>`).join('') || '<li>全部 1:1 映射</li>'}</ul></div>`;
  wrap.append(box);
  document.body.append(wrap);
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => wrap.remove());
}

async function openExportDialog(): Promise<void> {
  if (!doc.manifest || !doc.composite) return;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  const deepDoc = doc.deepAssets.size > 0;
  const hasAnim = doc.layers.some((l) => l.animation);
  box.innerHTML = `<div class="dialog-head"><span>导出</span><span class="dialog-actions"><button data-act="ok">导出</button><button data-act="cancel">取消</button></span></div>
    <div class="dialog-body">
      <label class="dlg-row"><span>格式</span><select id="exp-format"><option value="png">PNG</option><option value="jpeg">JPEG</option><option value="pdf">PDF</option>${hasAnim ? '<option value="gif">GIF（动画）</option>' : ''}<option value="psd">PSD（分层交付）</option><option value="channel-pack">Channel Pack（RGBA 打包）</option><option value="cmyk-tiff">CMYK TIFF（印刷）</option><option value="cmyk-jpeg">CMYK JPEG</option><option value="cmyk-pdf">CMYK PDF（印刷）</option>${deepDoc ? '<option value="png16">PNG（16-bit）</option><option value="exr">EXR（HDR）</option><option value="hdr">HDR（Radiance）</option>' : ''}</select></label>
      <label class="dlg-row" id="exp-cmyk-row" style="display:none"><span>配置文件</span><select id="exp-cmyk-profile"><option value="">（加载中…）</option></select></label>
      <label class="dlg-row" id="exp-quality-row"><span>质量</span><input id="exp-quality" type="range" min="1" max="100" value="90"><span id="exp-quality-v">90</span></label>
      <label class="dlg-row" id="exp-scale-row"><span>缩放</span><select id="exp-scale" title="导出尺寸（PNG / JPEG）">
        <option value="1">100%</option>
        <option value="2">200%</option>
        <option value="0.5">50%</option>
        <option value="0.25">25%</option>
      </select></label>
      <div class="dlg-row" id="exp-preview-row"><span>预览</span><img id="exp-preview" alt="导出预览" style="max-width:220px; max-height:140px; border:1px solid var(--line); border-radius:3px; background:repeating-conic-gradient(#3c3c3c 0 25%, #2c2c2c 0 50%) 0 0/10px 10px;"></div>
      <label class="dlg-row" id="exp-dpi-row"><span>DPI（PNG 物理尺寸元数据）</span><input id="exp-dpi" type="number" min="1" max="10000" value="72"></label>
      <div id="exp-pack-row" class="dlg-row" style="display:none"><span>通道打包</span><div id="exp-pack-channels"></div></div>
      <p id="exp-size" class="hint"></p>
    </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const format = box.querySelector('#exp-format') as HTMLSelectElement;
  const quality = box.querySelector('#exp-quality') as HTMLInputElement;
  const sizeOut = box.querySelector('#exp-size') as HTMLElement;
  const dpiInput = box.querySelector('#exp-dpi') as HTMLInputElement;
  const cmykRow = box.querySelector('#exp-cmyk-row') as HTMLElement;
  const cmykProfile = box.querySelector('#exp-cmyk-profile') as HTMLSelectElement;
  const isCmyk = (): boolean => format.value.startsWith('cmyk');
  const scaleRow = box.querySelector('#exp-scale-row') as HTMLElement;
  const previewRow = box.querySelector('#exp-preview-row') as HTMLElement;
  const previewImg = box.querySelector('#exp-preview') as HTMLImageElement;
  const setPreview = (url: string): void => {
    if (url) { previewImg.src = url; previewRow.style.display = 'flex'; }
    else previewRow.style.display = 'none';
  };
  let cmykListed = false;
  void backend.cmykProfiles().then((list) => {
    if (!document.body.contains(box)) return; // dialog closed meanwhile
    if (!list.length) {
      cmykProfile.innerHTML = '<option value="">（未找到 CMYK 配置文件）</option>';
      return;
    }
    cmykProfile.innerHTML = '';
    for (const p of list) {
      const o = document.createElement('option');
      o.value = p.name;
      o.textContent = `${p.name} (${(p.size / 1024).toFixed(0)} KB)`;
      cmykProfile.append(o);
    }
    if (!list.some((p) => p.name === 'RSWOP') && list.length) cmykProfile.value = list[0].name;
    cmykListed = true;
    if (isCmyk()) current = renderPreview(); // a CMYK format was picked while loading
  }).catch((e) => { cmykProfile.innerHTML = `<option value="">${String(e)}</option>`; });
  const cmykProfileCache = new Map<string, import('../../src/icc.js').IccProfile>();
  const scaleFactor = (): number => Number((box.querySelector('#exp-scale') as HTMLSelectElement).value);
  /** 高质量缩放后的合成画布（缩放=1 时原样返回）。 */
  const scaledComposite = (): HTMLCanvasElement => {
    const src = doc.composite!;
    const scale = scaleFactor();
    if (scale === 1) return src;
    const scaled = document.createElement('canvas');
    scaled.width = Math.max(1, Math.round(src.width * scale));
    scaled.height = Math.max(1, Math.round(src.height * scale));
    const sctx = scaled.getContext('2d')!;
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(src, 0, 0, scaled.width, scaled.height);
    return scaled;
  };
  /** Separates the composite to ink bytes through the chosen profile. */
  const separateInks = async (name: string, src: HTMLCanvasElement): Promise<{ inks: Uint8Array; w: number; h: number } | null> => {
    let profile = cmykProfileCache.get(name);
    if (!profile) {
      try {
        const b64 = await backend.cmykProfileBytes(name);
        const { parseIcc } = await import('../../src/cmyk.js');
        profile = parseIcc(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      } catch {
        return null;
      }
      cmykProfileCache.set(name, profile);
    }
    const { rgbToInks } = await import('../../src/cmyk.js');
    const cv = src;
    const w = cv.width, h = cv.height;
    const d = cv.getContext('2d')!.getImageData(0, 0, w, h).data;
    const inks = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const a = d[i * 4 + 3] / 255;
      const [c, m, y, k] = rgbToInks(profile,
        d[i * 4] * a + 255 * (1 - a), d[i * 4 + 1] * a + 255 * (1 - a), d[i * 4 + 2] * a + 255 * (1 - a));
      inks[i * 4] = Math.round(c * 2.55);
      inks[i * 4 + 1] = Math.round(m * 2.55);
      inks[i * 4 + 2] = Math.round(y * 2.55);
      inks[i * 4 + 3] = Math.round(k * 2.55);
    }
    return { inks, w, h };
  };
  let pendingPdf: string | null = null;
  let pendingDeep: { bytes: Uint8Array; ext: string } | null = null;
  let pendingCmyk: { bytes: Uint8Array; ext: string } | null = null;
  const renderPreview = (): string => {
    const jpeg = format.value === 'jpeg';
    const raster = format.value === 'png' || format.value === 'jpeg';
    (box.querySelector('#exp-quality-row') as HTMLElement).style.display = jpeg || format.value === 'cmyk-jpeg' || format.value === 'cmyk-pdf' ? 'flex' : 'none';
    // 缩放/预览 covers every pixel-delivery format (✗17 follow-through);
    // layered (psd) and channel-pack exports stay at document size
    const scalable = raster || format.value === 'pdf' || format.value === 'gif'
      || format.value === 'png16' || format.value === 'exr' || format.value === 'hdr' || isCmyk();
    scaleRow.style.display = scalable ? 'flex' : 'none';
    (box.querySelector('#exp-dpi-row') as HTMLElement).style.display = format.value === 'png' ? 'flex' : 'none';
    cmykRow.style.display = isCmyk() ? 'flex' : 'none';
    if (isCmyk()) {
      // ink separation runs the ICC pipeline per pixel — async, like deep
      pendingCmyk = null;
      if (!cmykProfile.value) {
        sizeOut.textContent = '加载配置文件…';
        return '';
      }
      sizeOut.textContent = cmykListed ? '分离油墨中…' : '加载配置文件…';
      void separateInks(cmykProfile.value, scaledComposite()).then(async (out) => {
        if (!isCmyk()) return;
        if (!out) { sizeOut.textContent = '配置文件加载失败'; return; }
        const q = Number(quality.value);
        if (format.value === 'cmyk-tiff') {
          const { writeTiffCmyk } = await import('../../src/tiff.js');
          pendingCmyk = { bytes: writeTiffCmyk(out.inks, out.w, out.h), ext: '-cmyk.tif' };
        } else {
          const { encodeCmykJpeg } = await import('../../src/jpeg.js');
          const jpg = encodeCmykJpeg(out.inks, out.w, out.h, q);
          if (format.value === 'cmyk-jpeg') pendingCmyk = { bytes: jpg, ext: '-cmyk.jpg' };
          else {
            const { encodePdfDct } = await import('../../src/pdf.js');
            pendingCmyk = { bytes: encodePdfDct(jpg, out.w, out.h, true), ext: '-cmyk.pdf' };
          }
        }
        sizeOut.textContent = `约 ${(pendingCmyk.bytes.length / 1024).toFixed(0)} KB`;
      });
      return '';
    }
    if (format.value === 'gif') {
      const tl = timelineLayer();
      const s = scaleFactor();
      sizeOut.textContent = tl?.animation
        ? `${tl.animation.frames.length} 帧 · ${Math.max(1, Math.round(doc.manifest!.canvas.width * s))}×${Math.max(1, Math.round(doc.manifest!.canvas.height * s))}`
        : '';
      return current;
    }
    if (format.value === 'pdf') {
      const src = scaledComposite();
      const data = src.getContext('2d')!.getImageData(0, 0, src.width, src.height).data;
      void encodePdf(data, src.width, src.height, browserDeflate).then((bytes) => {
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        pendingPdf = `data:application/pdf;base64,${btoa(bin)}`;
        sizeOut.textContent = `约 ${(bytes.length / 1024).toFixed(0)} KB`;
      });
      return pendingPdf ?? '';
    }
    if (format.value === 'png16' || format.value === 'exr' || format.value === 'hdr') {
      // deep formats come from the float composite (async encode)
      pendingDeep = null;
      sizeOut.textContent = '编码中…';
      void doc.exportDeep(format.value, scaleFactor()).then((out) => {
        if (!out) return;
        pendingDeep = out;
        sizeOut.textContent = `约 ${(out.bytes.length / 1024).toFixed(0)} KB`;
      });
      return '';
    }
    const url = (() => {
      // raster paths honor 缩放 (✗17): re-render the composite at the
      // chosen factor with high-quality smoothing
      const src = scaledComposite();
      return src.toDataURL(jpeg ? 'image/jpeg' : 'image/png', Number(quality.value) / 100);
    })();
    const outW = Math.round(doc.composite!.width * scaleFactor());
    const outH = Math.round(doc.composite!.height * scaleFactor());
    sizeOut.textContent = `${outW}×${outH} · 约 ${(url.length * 0.75 / 1024).toFixed(0)} KB`;
    return url;
  };
  // channel-pack picker: R/G/B/A each take a layer's luma, or solid black
  // (white for alpha — an unused alpha leaves the texture opaque). Layers
  // named r/red/g/green/… pre-pick themselves (Compositor's heuristic).
  const packRow = box.querySelector('#exp-pack-row') as HTMLElement;
  const packChannels = box.querySelector('#exp-pack-channels') as HTMLElement;
  const packNames: Array<[string, RegExp, string]> = [
    ['R', /^(r|red|metallic)$/i, 'black'],
    ['G', /^(g|green|ao|ambient)$/i, 'black'],
    ['B', /^(b|blue|detail)$/i, 'black'],
    ['A', /^(a|alpha|smooth)$/i, 'white'],
  ];
  {
    const layers = doc.layers.filter((l) => l.kind === 'image' && l.isGroup !== true);
    packNames.forEach(([label, re, solid], i) => {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.gap = '6px';
      row.style.alignItems = 'center';
      row.style.marginBottom = '4px';
      const name = document.createElement('span');
      name.textContent = label;
      name.style.width = '14px';
      const sel = document.createElement('select');
      const add = (v: string, t: string): void => {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = t;
        sel.append(o);
      };
      add(solid, solid === 'white' ? '（白）' : '（黑）');
      let pre: string | null = null;
      for (const l of layers) {
        add(l.id, l.name ?? l.id);
        if (!pre && re.test((l.name ?? '').trim())) pre = l.id;
      }
      if (pre) sel.value = pre;
      else sel.value = solid;
      row.append(name, sel);
      packChannels.append(row);
      void i;
    });
  }
  const syncPackRow = (): void => {
    packRow.style.display = format.value === 'channel-pack' ? 'flex' : 'none';
  };
  syncPackRow();
  let current = renderPreview();
  setPreview(current);
  format.addEventListener('change', () => { syncPackRow(); current = renderPreview(); setPreview(current); });
  (box.querySelector('#exp-scale') as HTMLSelectElement).addEventListener('change', () => {
    current = renderPreview();
    setPreview(current);
  });
  cmykProfile.addEventListener('change', () => { current = renderPreview(); setPreview(current); });
  quality.addEventListener('input', () => {
    (box.querySelector('#exp-quality-v') as HTMLElement).textContent = quality.value;
    current = renderPreview();
    setPreview(current);
  });
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    if (format.value === 'png16' || format.value === 'exr' || format.value === 'hdr') {
      if (pendingDeep) {
        const suffix = format.value === 'exr' ? '.exr' : format.value === 'hdr' ? '.hdr' : '-16.png';
        const name = (doc.dir?.split(/[\\/]/).pop() ?? 'export') + suffix;
        let s = '';
        const b = pendingDeep.bytes;
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
        void backend.exportFile(name, `data:application/octet-stream;base64,${btoa(s)}`);
      }
      wrap.remove();
      return;
    }
    if (isCmyk()) {
      if (pendingCmyk) {
        const name = (doc.dir?.split(/[\\/]/).pop() ?? 'export') + pendingCmyk.ext;
        let s = '';
        const b = pendingCmyk.bytes;
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
        void backend.exportFile(name, `data:application/octet-stream;base64,${btoa(s)}`);
      }
      wrap.remove();
      return;
    }
    if (format.value === 'channel-pack') {
      // game textures: four grayscale maps packed into one PNG's RGBA —
      // the PNG is written by hand so color survives under alpha 0
      void (async () => {
        const { TreeRenderer } = await import('../../src/compose.js');
        const { packChannelPng, lumaPlane } = await import('../../src/channel-pack.js');
        const m = doc.manifest!;
        const platform = { createCanvas: (w: number, h: number) => document.createElement('canvas') } as never;
        const renderer = new TreeRenderer(m, doc.assets, platform);
        const pick = (sel: HTMLSelectElement): Uint8Array | null => {
          if (sel.value === 'black' || sel.value === 'white') return null;
          const unit = renderer.flattenedUnit(sel.value);
          if (!unit) return null;
          return lumaPlane(unit.getContext('2d').getImageData(0, 0, unit.width, unit.height).data);
        };
        const chans = box.querySelector('#exp-pack-channels') as HTMLElement;
        const sels = [...chans.querySelectorAll('select')] as HTMLSelectElement[];
        const bytes = await packChannelPng(
          { r: pick(sels[0]), g: pick(sels[1]), b: pick(sels[2]), a: pick(sels[3]) },
          m.canvas.width, m.canvas.height,
        );
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const name = (doc.dir?.split(/[\/]/).pop() ?? 'export') + '-pack.png';
        void backend.exportFile(name, `data:image/png;base64,${btoa(bin)}`);
        showToast('已导出 Channel Pack');
      })().catch(showError);
      wrap.remove();
      return;
    }
    if (format.value === 'gif') {
      // animated delivery: the engine's writer over the live session assets
      // (same path the CLI's render -o out.gif uses)
      void (async () => {
        const layer = timelineLayer() ?? doc.layers.find((l) => l.animation);
        if (!layer?.animation) throw new Error('没有动画图层');
        if (doc.deepAssets.size > 0) throw new Error('GIF 导出暂不支持深色文档（请先转为 8 位）');
        stopPlay();
        const m = doc.manifest!;
        const { TreeRenderer } = await import('../../src/compose.js');
        const { encodeGif } = await import('../../src/gif.js');
        const picks = new Map(doc.animFrames);
        const renderer = new TreeRenderer(m, doc.assets, {
          createCanvas: (w: number, h: number) => {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            return c;
          },
        } as never, { animationFrame: (l) => picks.get(l.id) ?? 0 });
        const cv = document.createElement('canvas');
        const gscale = scaleFactor();
        cv.width = Math.max(1, Math.round(m.canvas.width * gscale));
        cv.height = Math.max(1, Math.round(m.canvas.height * gscale));
        const ctx = cv.getContext('2d')!;
        const out: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
        for (let k = 0; k < layer.animation.frames.length; k++) {
          picks.set(layer.id, k);
          for (const l of m.layers) if (l.animation) renderer.invalidate(l.id);
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, cv.width, cv.height);
          // render at document size, sampled into the scaled canvas
          ctx.setTransform(gscale, 0, 0, gscale, 0, 0);
          renderer.renderTo(ctx as never);
          out.push({ rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, cv.width, cv.height).data), delayMs: layer.animation.frames[k].delayMs });
          await new Promise((r) => setTimeout(r, 0)); // keep the UI alive
        }
        const bytes = encodeGif(cv.width, cv.height, out, { loopCount: layer.animation.loopCount });
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const name = (doc.dir?.split(/[\\/]/).pop() ?? 'export') + '.gif';
        void backend.exportFile(name, `data:image/gif;base64,${btoa(s)}`);
        showToast(`已导出 GIF（${layer.animation.frames.length} 帧）`);
      })().catch(showError);
      wrap.remove();
      return;
    }
    if (format.value === 'psd') {
      // layered delivery: the engine's PSD writer over the live session
      // assets (same path the CLI's export-psd uses)
      void (async () => {
        const { exportPsd } = await import('../../src/psd-write.js');
        const { bytes, report } = exportPsd(doc.manifest!, doc.assets, {
          createCanvas: (w: number, h: number) => Object.assign(document.createElement('canvas'), { width: w, height: h }),
        } as never);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const name = (doc.dir?.split(/[\/]/).pop() ?? 'export') + '.psd';
        void backend.exportFile(name, `data:image/vnd.adobe.photoshop;base64,${btoa(bin)}`);
        showToast(`已导出 PSD（${report.layersWritten} 层）`);
      })().catch(showError);
      wrap.remove();
      return;
    }
    const ext = format.value === 'jpeg' ? '.jpg' : format.value === 'pdf' ? '.pdf' : '.png';
    const name = (doc.dir?.split(/[\\/]/).pop() ?? 'export') + ext;
    let payload = format.value === 'pdf' ? (pendingPdf ?? current) : current;
    // PNG only: bake the DPI into a pHYs chunk (pixels untouched)
    const dpi = Math.round(Number(dpiInput.value) || 72);
    if (format.value === 'png' && dpi !== 72) {
      const bin = atob(payload.slice(payload.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const tagged = pngWithDpi(bytes, dpi);
      let s = '';
      for (let i = 0; i < tagged.length; i += 0x8000) s += String.fromCharCode(...tagged.subarray(i, i + 0x8000));
      payload = `data:image/png;base64,${btoa(s)}`;
    }
    void backend.exportFile(name, payload);
    wrap.remove();
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => wrap.remove());
}

/** Digit→opacity input state (PS: type 5 then 5 again within a second = 55):
 *  one buffer for the paint tools' opacity, one for the layers'. */
const digitState: DigitBuffer = { buffer: '', ts: 0 };
const layerDigitState: DigitBuffer = { buffer: '', ts: 0 };

/** PS screen modes on F: standard → panels hidden → panels hidden + full
 *  screen → back to standard. */
let screenMode = 0;
function cycleScreenMode(): void {
  screenMode = (screenMode + 1) % 3;
  const app = document.getElementById('app')!;
  app.classList.toggle('zen', screenMode >= 1);
  if (screenMode === 2) void document.documentElement.requestFullscreen?.().catch(() => { /* denied: stay two-state */ });
  else if (document.fullscreenElement) void document.exitFullscreen?.();
  viewport.draw();
}

function syncSelmodeButtons(): void {
  const ids = ['sel-new', 'sel-add', 'sel-sub', 'sel-xor'];
  ids.forEach((id, i) => {
    document.getElementById(id)?.classList.toggle('active', paintState.selectionMode === i);
  });
}

/** 设置 (Ctrl+K, PS's preferences slot): 常规偏好与 AI / MCP 一键接入中心。 */
function openSettingsHub(initialTab: 'general' | 'mcp' = 'general'): void {
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog settings-dialog';
  const nd = loadNewDocPrefs(localStorage);
  box.innerHTML = `<div class="dialog-head"><span>设置</span><span class="dialog-actions"><button data-act="ok">关闭</button></span></div>
    <div class="settings-tabs">
      <button type="button" class="settings-tab${initialTab === 'general' ? ' active' : ''}" data-tab="general">常规</button>
      <button type="button" class="settings-tab${initialTab === 'mcp' ? ' active' : ''}" data-tab="mcp">AI / MCP 接入</button>
    </div>
    <div class="dialog-body settings-pane" data-pane="general"${initialTab === 'general' ? '' : ' hidden'}>
      <label class="dlg-row"><span>快捷键</span><button data-act="keys">自定义…</button></label>
      <label class="dlg-row"><span>命令面板</span><button data-act="pal">打开 (Ctrl+Shift+P)</button></label>
      <hr class="settings-sep">
      <div class="dlg-row"><span>上次新建画幅</span><span class="hint" id="set-nd-summary">${nd.width} × ${nd.height} ${nd.unit} @ ${nd.dpi} DPI</span></div>
      <div class="dlg-row"><span>笔刷设置记忆</span><span class="hint" id="set-br-summary">尺寸 ${paintState.size} · 流量 ${Math.round(paintState.flow * 100)}% · 压感尺寸 ${sizeFollowsPen(paintState.v2Extras as Record<string, unknown>) ? '开' : '关'}</span></div>
      <div class="dlg-row"><span>恢复默认偏好</span><button data-act="reset-prefs">重置新建与笔刷记忆</button></div>
    </div>
    <div class="dialog-body settings-pane" data-pane="mcp"${initialTab === 'mcp' ? '' : ' hidden'}>
      <label class="dlg-row"><span>允许外部 AI 通过 MCP 控制 compo</span><input type="checkbox" id="mcp-allow" checked></label>
      <p class="hint" id="mcp-engine-hint">正在检测本机 MCP 引擎与 AI 客户端…</p>
      <div class="dlg-row">
        <span>Agent 共享目录</span>
        <span class="mcp-path" id="mcp-agent-dir">—</span>
      </div>
      <div class="dlg-row">
        <span></span>
        <span class="mcp-inline-actions">
          <button type="button" data-act="pick-agent-dir">更改目录…</button>
          <button type="button" data-act="reset-agent-dir">恢复默认</button>
        </span>
      </div>
      <div class="mcp-cards" id="mcp-cards"></div>
      <p class="hint mcp-status" id="mcp-status"></p>
    </div>`;
  wrap.append(box);
  document.body.append(wrap);

  const tabs = box.querySelectorAll<HTMLButtonElement>('.settings-tab');
  const panes = box.querySelectorAll<HTMLElement>('.settings-pane');
  const switchTab = (name: 'general' | 'mcp'): void => {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    panes.forEach((p) => { p.hidden = p.dataset.pane !== name; });
  };
  tabs.forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab === 'mcp' ? 'mcp' : 'general')));

  box.querySelector('[data-act="keys"]')!.addEventListener('click', () => { wrap.remove(); openKeymapDialog(); });
  box.querySelector('[data-act="pal"]')!.addEventListener('click', () => { wrap.remove(); palette.open(); });
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => wrap.remove());
  box.querySelector('[data-act="reset-prefs"]')!.addEventListener('click', () => {
    resetEditorPrefs(localStorage);
    paintState.size = DEFAULT_BRUSH_PREFS.size;
    paintState.hardness = DEFAULT_BRUSH_PREFS.hardness;
    paintState.opacity = DEFAULT_BRUSH_PREFS.opacity;
    paintState.flow = DEFAULT_BRUSH_PREFS.flow;
    paintState.smoothing = DEFAULT_BRUSH_PREFS.smoothing;
    paintState.smoothingMode = DEFAULT_BRUSH_PREFS.smoothingMode;
    paintState.v2Extras = {};
    syncBrushControlsFromState();
    const ndSum = box.querySelector('#set-nd-summary');
    if (ndSum) ndSum.textContent = '1920 × 1080 px @ 72 DPI（已恢复默认）';
    const brSum = box.querySelector('#set-br-summary');
    if (brSum) brSum.textContent = `尺寸 ${paintState.size} · 流量 ${Math.round(paintState.flow * 100)}% · 压感尺寸 关（已恢复默认）`;
  });

  const allowEl = box.querySelector('#mcp-allow') as HTMLInputElement;
  const engineHint = box.querySelector('#mcp-engine-hint') as HTMLElement;
  const agentDirEl = box.querySelector('#mcp-agent-dir') as HTMLElement;
  const cardsEl = box.querySelector('#mcp-cards') as HTMLElement;
  const statusEl = box.querySelector('#mcp-status') as HTMLElement;

  const setStatus = (msg: string): void => { statusEl.textContent = msg; };
  const copyText = async (text: string, label: string): Promise<void> => {
    try {
      const clip = (navigator as unknown as { clipboard?: { writeText(v: string): Promise<void> } }).clipboard;
      if (!clip) throw new Error('clipboard unavailable');
      await clip.writeText(text);
      setStatus(`已复制 ${label} 配置到剪贴板。`);
    } catch {
      setStatus(`请手动复制：${text}`);
    }
  };

  let hostInfo: McpHostInfo | null = null;
  const renderMcp = (info: McpHostInfo): void => {
    hostInfo = info;
    allowEl.checked = info.enabled;
    agentDirEl.textContent = info.agentDir;
    agentDirEl.title = info.agentDir;
    engineHint.textContent = info.isNative
      ? `原生引擎（零运行时依赖）：${info.binaryPath}`
      : `开发模式 MCP 入口：${info.binaryPath}`;
    cardsEl.classList.toggle('dimmed', !info.enabled);
    const snippets = buildMcpSnippets({ binaryPath: info.binaryPath, isNative: info.isNative });
    const clientRows: Array<{
      id: McpClientId | 'claudeCode';
      title: string;
      desc: string;
      copyLabel: string;
      copyPayload: string;
    }> = [
      {
        id: 'claudeCode',
        title: 'Claude Code',
        desc: '复制终端命令粘贴执行即可注册 compo MCP。',
        copyLabel: 'Claude Code 命令',
        copyPayload: snippets.claudeCodeCmd,
      },
      {
        id: 'codex',
        title: 'Codex / ChatGPT',
        desc: `写入 ${info.clients.codex.configPath}（首次改写自动保留 .compo.bak 备份）。`,
        copyLabel: 'Codex TOML',
        copyPayload: snippets.codexToml,
      },
      {
        id: 'claudeDesktop',
        title: 'Claude Desktop',
        desc: `写入 ${info.clients.claudeDesktop.configPath}（首次改写自动备份）。`,
        copyLabel: 'Claude Desktop JSON',
        copyPayload: snippets.jsonConfig,
      },
      {
        id: 'cursor',
        title: 'Cursor / ZCode / 通用 MCP',
        desc: `一键写入 Cursor（${info.clients.cursor.configPath}），或复制标准 JSON 给 ZCode 等客户端。`,
        copyLabel: 'MCP JSON',
        copyPayload: snippets.jsonConfig,
      },
    ];
    cardsEl.innerHTML = '';
    for (const row of clientRows) {
      const card = document.createElement('div');
      card.className = 'mcp-card';
      const st = row.id === 'claudeCode' ? null : info.clients[row.id];
      const badge = st
        ? `<span class="mcp-badge${st.connected ? ' on' : ''}">${st.connected ? '已连接' : st.detected ? '未连接' : '未检测到'}</span>`
        : '<span class="mcp-badge">命令行</span>';
      const connectBtn = st
        ? `<button type="button" data-connect="${row.id}" ${info.enabled ? '' : 'disabled'}>${st.connected ? '断开连接' : '一键连接'}</button>`
        : '';
      card.innerHTML = `<div class="mcp-card-head"><strong>${row.title}</strong>${badge}</div>
        <div class="hint">${row.desc}</div>
        <div class="mcp-card-actions">${connectBtn}<button type="button" data-copy="1">复制配置</button></div>`;
      card.querySelector('[data-copy="1"]')!.addEventListener('click', () => void copyText(row.copyPayload, row.copyLabel));
      const cBtn = card.querySelector<HTMLButtonElement>('[data-connect]');
      if (cBtn && st && row.id !== 'claudeCode') {
        const cid = row.id;
        cBtn.addEventListener('click', () => void (async () => {
          if (!backend.connectMcpClient || !backend.mcpInfo) return;
          cBtn.disabled = true;
          try {
            const res = await backend.connectMcpClient(cid, !st.connected);
            setStatus(res.message);
            renderMcp(await backend.mcpInfo());
          } catch (e) {
            setStatus(`操作失败：${e instanceof Error ? e.message : String(e)}`);
            cBtn.disabled = false;
          }
        })());
      }
      cardsEl.append(card);
    }
  };

  allowEl.addEventListener('change', () => void (async () => {
    if (!backend.setMcpSettings) return;
    try {
      const next = await backend.setMcpSettings({ enabled: allowEl.checked });
      renderMcp(next);
      setStatus(next.enabled ? '已开启外部 AI MCP 控制。' : '已关闭外部 AI MCP 控制（运行中的 MCP 会话也将立即被拒收）。');
    } catch (e) {
      setStatus(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  })());

  box.querySelector('[data-act="pick-agent-dir"]')!.addEventListener('click', () => void (async () => {
    if (!backend.setMcpSettings) return;
    let chosen: string | null = backend.pickAgentDir ? await backend.pickAgentDir() : null;
    if (!chosen) {
      chosen = await promptText('Agent 共享工作目录路径', hostInfo?.agentDir ?? '');
    }
    if (!chosen || !chosen.trim()) return;
    try {
      const next = await backend.setMcpSettings({ agentDir: chosen.trim() });
      renderMcp(next);
      setStatus(`Agent 共享目录已设为：${next.agentDir}`);
    } catch (e) {
      setStatus(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  })());

  box.querySelector('[data-act="reset-agent-dir"]')!.addEventListener('click', () => void (async () => {
    if (!backend.setMcpSettings) return;
    try {
      const next = await backend.setMcpSettings({ agentDir: '' });
      renderMcp(next);
      setStatus(`已恢复默认 Agent 共享目录：${next.agentDir}`);
    } catch (e) {
      setStatus(`恢复失败：${e instanceof Error ? e.message : String(e)}`);
    }
  })());

  if (backend.mcpInfo) {
    void backend.mcpInfo().then(renderMcp).catch((e) => {
      engineHint.textContent = `无法读取本机 MCP 配置：${e instanceof Error ? e.message : String(e)}`;
    });
  } else {
    engineHint.textContent = '当前环境未挂载 MCP 宿主接口。';
  }
}

/** 文件 › 新建 (Ctrl+N): blank document at a chosen folder (Tauri) or a
 *  repo-local scratch folder in browser dev. */
function openNewDocDialog(): void {
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  // PS-shaped new-doc fields (audit ✗6): preset, width/height with units,
  // resolution (drives cm/inch→px), orientation, background contents
  const savedNd = loadNewDocPrefs(localStorage);
  box.innerHTML = `<div class="dialog-head"><span>新建文档</span><span class="dialog-actions"><button data-act="ok">创建</button><button data-act="cancel">取消</button></span></div>
    <div class="dialog-body">
      <label class="dlg-row"><span>预设</span><select id="nd-preset">
        <option value="1920,1080">1920 × 1080（全高清）</option>
        <option value="1080,1080">1080 × 1080（方形）</option>
        <option value="1080,1920">1080 × 1920（竖屏）</option>
        <option value="1280,720">1280 × 720</option>
        <option value="800,600">800 × 600</option>
        <option value="2480,3508">A4 竖版 @300dpi</option>
        <option value="custom" selected>自定义</option>
      </select></label>
      <label class="dlg-row"><span>宽度</span><input id="nd-w" type="number" min="1" max="30000" value="${savedNd.width}" style="width:90px">
        <select id="nd-unit"><option value="px"${savedNd.unit === 'px' ? ' selected' : ''}>像素</option><option value="cm"${savedNd.unit === 'cm' ? ' selected' : ''}>厘米</option><option value="in"${savedNd.unit === 'in' ? ' selected' : ''}>英寸</option></select></label>
      <label class="dlg-row"><span>高度</span><input id="nd-h" type="number" min="1" max="30000" value="${savedNd.height}" style="width:90px"></label>
      <label class="dlg-row"><span>分辨率</span><input id="nd-dpi" type="number" min="18" max="2400" value="${savedNd.dpi}" style="width:70px"> DPI<span class="hint" style="margin-left:8px">厘米/英寸按此换算</span></label>
      <label class="dlg-row"><span>方向</span><select id="nd-orient"><option value="h"${savedNd.orient === 'h' ? ' selected' : ''}>横向</option><option value="v"${savedNd.orient === 'v' ? ' selected' : ''}>纵向</option></select></label>
      <label class="dlg-row"><span>背景</span><select id="nd-bg"><option value="transparent"${savedNd.bg === 'transparent' ? ' selected' : ''}>透明</option><option value="white"${savedNd.bg === 'white' ? ' selected' : ''}>白色</option><option value="black"${savedNd.bg === 'black' ? ' selected' : ''}>黑色</option><option value="fg"${savedNd.bg === 'fg' ? ' selected' : ''}>前景色</option></select></label>
      <p class="hint">浏览器开发模式将创建到仓库 scratch/ 目录。</p>
    </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const wIn = box.querySelector('#nd-w') as HTMLInputElement;
  const hIn = box.querySelector('#nd-h') as HTMLInputElement;
  const unitSel = box.querySelector('#nd-unit') as HTMLSelectElement;
  const presetSel = box.querySelector('#nd-preset') as HTMLSelectElement;
  // switching units converts the current value, not reinterprets it
  let lastUnit: string = savedNd.unit;
  unitSel.addEventListener('change', () => {
    const dpi = Math.max(18, Number((box.querySelector('#nd-dpi') as HTMLInputElement).value) || 72);
    const conv = (v: number, from: string, to: string): number => {
      const px = from === 'px' ? v : v * (from === 'cm' ? dpi / 2.54 : dpi);
      return to === 'px' ? Math.round(px) : Math.round((to === 'cm' ? px * 2.54 / dpi : px / dpi) * 100) / 100;
    };
    wIn.value = String(conv(Number(wIn.value) || 1920, lastUnit, unitSel.value));
    hIn.value = String(conv(Number(hIn.value) || 1080, lastUnit, unitSel.value));
    lastUnit = unitSel.value;
  });
  presetSel.addEventListener('change', () => {
    if (presetSel.value === 'custom') return;
    const [w, h] = presetSel.value.split(',').map(Number);
    wIn.value = String(w);
    hIn.value = String(h);
    (box.querySelector('#nd-orient') as HTMLSelectElement).value = w >= h ? 'h' : 'v';
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    wrap.remove();
    if (!doc.manifest) showWelcome(); // cancelled at the welcome screen → stay there
  });
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => void (async () => {
    const dpi = Math.max(18, Number((box.querySelector('#nd-dpi') as HTMLInputElement).value) || 72);
    const toPx = (v: number): number => {
      const px = unitSel.value === 'px' ? v : v * (unitSel.value === 'cm' ? dpi / 2.54 : dpi);
      return Math.max(1, Math.min(30000, Math.round(px)));
    };
    let W = toPx(Number(wIn.value) || 1920);
    let H = toPx(Number(hIn.value) || 1080);
    if ((box.querySelector('#nd-orient') as HTMLSelectElement).value === 'v' && W > H) [W, H] = [H, W];
    const bgSel = (box.querySelector('#nd-bg') as HTMLSelectElement).value as 'transparent' | 'white' | 'black' | 'fg';
    const orientVal = (box.querySelector('#nd-orient') as HTMLSelectElement).value as 'h' | 'v';
    saveNewDocPrefs(localStorage, {
      width: Number(wIn.value) || 1920,
      height: Number(hIn.value) || 1080,
      unit: unitSel.value as 'px' | 'cm' | 'in',
      dpi,
      orient: orientVal,
      bg: bgSel,
    });
    const manifest = { format: 'compo-project', version: 5, canvas: { width: W, height: H }, layers: [] as unknown[] };
    let dst: string | null = await backend.pickSaveDir();
    if (!dst) dst = `scratch/untitled-${Date.now()}`;
    const files: Record<string, string> = {};
    // PS never leaves a new document layerless: white gets a 背景, even
    // transparent gets 图层 1 (an empty canvas panel reads as "nothing works")
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    if (bgSel !== 'transparent') {
      const cx = cv.getContext('2d')!;
      cx.fillStyle = bgSel === 'white' ? '#fff' : bgSel === 'black' ? '#000' : `rgb(${paintState.fg.join(',')})`;
      cx.fillRect(0, 0, W, H);
    }
    files['images/background.png'] = cv.toDataURL('image/png');
    (manifest.layers as Array<Record<string, unknown>>).push({
      id: 'background', name: bgSel === 'transparent' ? '图层 1' : '背景', kind: 'image', imageFile: 'images/background.png',
    });
    await backend.saveProjectAs(dst, JSON.stringify(manifest, null, 2), files);
    wrap.remove();
    await openProject(dst).catch(showError);
  })());
}

/** Lens profile library — the bundled lensfun calibration (1250+ lenses):
 *  pick maker/model/focal, apply distortion/TCA/vignetting correction
 *  (baked into the active layer, one undo entry). */
function openLensProfileDialog(): void {
  const layer = doc.activeLayer();
  if (!layer || layer.kind !== 'image' || layer.isGroup) return;
  const makers = [...new Set(LENS_DB.lenses.map((l) => l.m))].sort();
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>镜头配置库（lensfun · ${LENS_DB.lenses.length} 支标定镜头）</span><span class="dialog-actions"><button data-act="apply">应用</button><button data-act="cancel">关闭</button></span></div>
  <div class="dialog-body">
    <div class="dlg-row"><span>品牌</span><select id="lp-maker">${makers.map((mk) => `<option value="${mk}">${mk}</option>`).join('')}</select></div>
    <div class="dlg-row"><span>型号</span><input id="lp-model" list="lp-models" placeholder="输入或选择镜头型号…" style="width:280px"><datalist id="lp-models"></datalist></div>
    <div class="dlg-row"><span>焦距 (mm)</span><input id="lp-focal" type="number" min="1" max="1200" step="0.5" style="width:80px"></div>
    <div class="dlg-row"><span>校正</span>
      <label><input id="lp-dist" type="checkbox" checked> 畸变</label>
      <label><input id="lp-tca" type="checkbox" checked> 色散</label>
      <label><input id="lp-vig" type="checkbox" checked> 暗角</label>
    </div>
    <div class="dlg-row"><span id="lp-status"></span></div>
  </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const makerSel = box.querySelector('#lp-maker') as HTMLSelectElement;
  const modelIn = box.querySelector('#lp-model') as HTMLInputElement;
  const modelList = box.querySelector('#lp-models') as HTMLDataListElement;
  const focalIn = box.querySelector('#lp-focal') as HTMLInputElement;
  const statusEl = box.querySelector('#lp-status') as HTMLElement;
  const fillModels = (): void => {
    const mk = makerSel.value;
    modelList.replaceChildren(...LENS_DB.lenses
      .filter((l) => l.m === mk)
      .slice(0, 500)
      .map((l) => Object.assign(document.createElement('option'), { value: l.n })));
  };
  fillModels();
  makerSel.addEventListener('change', fillModels);
  const close = (): void => wrap.remove();
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  box.querySelector('[data-act="apply"]')!.addEventListener('click', () => {
    const hits = findLens(modelIn.value, makerSel.value);
    if (!hits.length) { statusEl.textContent = `没有匹配「${modelIn.value}」的标定镜头`; return; }
    const rows = hits[0].d ?? hits[0].v ?? hits[0].t;
    if (!rows) { statusEl.textContent = '该镜头没有标定数据'; return; }
    const focal = Number(focalIn.value) || (rows[0][0] + rows[rows.length - 1][0]) / 2;
    const profile = profileAt(hits[0].n, focal, hits[0].m);
    if (!profile) { statusEl.textContent = '插值失败'; return; }
    const rc = doc.renderLayers([layer.id]);
    if (!rc) { statusEl.textContent = '图层像素尚未就绪'; return; }
    const rctx = rc.getContext('2d')!;
    const id = rctx.getImageData(0, 0, rc.width, rc.height);
    applyLensProfileRGBA(id.data, rc.width, rc.height, profile, {
      distortion: (box.querySelector('#lp-dist') as HTMLInputElement).checked,
      tca: (box.querySelector('#lp-tca') as HTMLInputElement).checked,
      vignette: (box.querySelector('#lp-vig') as HTMLInputElement).checked,
    });
    rctx.putImageData(id, 0, 0);
    const before = doc.snapshot();
    void doc.writeLayerPixels(layer.id, rc.toDataURL('image/png')).then(() => {
      doc.pushManifestHistory(before, `镜头校正 — ${hits[0].n} @ ${focal}mm`);
      doc.recompose();
      renderChrome();
      statusEl.textContent = `已应用：${hits[0].n} @ ${focal}mm`;
    });
  });
}

/** Liquify dialog — PS's filter panel: brush tools edit a dense
 *  displacement field over the ACTIVE layer's raster (the shared kernel,
 *  src/paint/liquify.ts — the op runs the identical replayable walk);
 *  OK resamples once and commits as one paint-history entry. */
function openLiquifyDialog(): void {
  const layer = doc.activeLayer();
  if (!layer || layer.kind !== 'image' || layer.isGroup) return;
  const store = doc.getRaster(layer.id);
  if (!store) { status.tool.textContent = '液化：该图层的像素尚未就绪，稍候再试'; return; }
  const W = store.width;
  const H = store.height;
  const srcFull = new Uint8ClampedArray(W * H * 4);
  store.exportTo(srcFull, W);
  // preview buffer: capped at 512 on the long side (live resample stays cheap)
  const ps = Math.min(1, 512 / Math.max(W, H));
  const pw = Math.max(1, Math.round(W * ps));
  const ph = Math.max(1, Math.round(H * ps));
  const srcSmall = new Uint8ClampedArray(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const x0 = Math.floor(x / ps); const x1 = Math.max(x0 + 1, Math.floor((x + 1) / ps));
      const y0 = Math.floor(y / ps); const y1 = Math.max(y0 + 1, Math.floor((y + 1) / ps));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < H; yy++) for (let xx = x0; xx < x1 && xx < W; xx++) {
        const q = (yy * W + xx) * 4;
        r += srcFull[q]; g += srcFull[q + 1]; b += srcFull[q + 2]; a += srcFull[q + 3]; n++;
      }
      const q = (y * pw + x) * 4;
      srcSmall[q] = r / n; srcSmall[q + 1] = g / n; srcSmall[q + 2] = b / n; srcSmall[q + 3] = a / n;
    }
  }
  const field = new liquifyMod.LiquifyField(0, 0, W, H, liquifyMod.autoCell(W, H));
  let tool: liquifyMod.LiquifyToolId = 'forward';
  let size = 80;
  let pressure = 100;
  let rate = 50;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog liquify-box';
  const TOOLS: Array<[liquifyMod.LiquifyToolId, string]> = [
    ['forward', '⇷ 向前变形'], ['twirl-cw', '↻ 顺旋'], ['twirl-ccw', '↺ 逆旋'],
    ['pucker', '⊙ 收缩'], ['bloat', '⊗ 膨胀'], ['push-left', '⇠ 左推'],
    ['reconstruct', '⟲ 重建'], ['smooth', '≈ 平滑'], ['freeze', '❄ 冻结'], ['thaw', '☀ 解冻'],
  ];
  box.innerHTML = `<div class="dialog-head"><span>液化 — ${layer.name ?? layer.id}</span><span class="dialog-actions">
    <button data-act="freeze-all" title="冻结全部">全冻</button>
    <button data-act="thaw-all" title="解冻全部">全解</button>
    <button data-act="invert-freeze" title="反选冻结">反选冻结</button>
    <button data-act="reconstruct-all" title="整体重建 50%">重建50%</button>
    <button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div>
  <div class="liquify-tools">${TOOLS.map(([t, label], i) => `<button data-tool="${t}" class="${i === 0 ? 'active' : ''}">${label}</button>`).join('')}</div>
  <div class="liquify-opts">
    <label>大小 <input id="lq-size" type="range" min="4" max="400" value="${size}"><span>${size}</span></label>
    <label>压力 <input id="lq-pressure" type="range" min="0" max="100" value="${pressure}"><span>${pressure}</span></label>
    <label>速率 <input id="lq-rate" type="range" min="0" max="100" value="${rate}"><span>${rate}</span></label>
  </div>
  <div class="liquify-canvas-wrap"><canvas class="liquify-canvas" width="${pw}" height="${ph}"></canvas></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const cvs = box.querySelector('.liquify-canvas') as HTMLCanvasElement;
  const cctx = cvs.getContext('2d')!;
  let raf = 0;
  // scaled preview resample: the field is in NATURAL px; each preview pixel
  // samples the field at its natural point and reads the displaced preview
  // source (bilinear field + nearest source — the COMMIT uses the full cubic)
  const drawScaled = (): void => {
    const img = cctx.createImageData(pw, ph);
    const d = img.data;
    for (let y = 0; y < ph; y++) {
      const gy = field.toGridY((y + 0.5) / ps);
      for (let x = 0; x < pw; x++) {
        const gx = field.toGridX((x + 0.5) / ps);
        const [dx, dy] = field.sampleBilinear(gx, gy);
        const q = (y * pw + x) * 4;
        if (dx === 0 && dy === 0) {
          d[q] = srcSmall[q]; d[q + 1] = srcSmall[q + 1]; d[q + 2] = srcSmall[q + 2]; d[q + 3] = srcSmall[q + 3];
          continue;
        }
        const sx = Math.min(pw - 1, Math.max(0, Math.round(x + dx * ps)));
        const sy = Math.min(ph - 1, Math.max(0, Math.round(y + dy * ps)));
        const s = (sy * pw + sx) * 4;
        d[q] = srcSmall[s]; d[q + 1] = srcSmall[s + 1]; d[q + 2] = srcSmall[s + 2]; d[q + 3] = srcSmall[s + 3];
      }
    }
    cctx.putImageData(img, 0, 0);
  };
  const schedule = (): void => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; drawScaled(); });
  };
  drawScaled();
  box.querySelectorAll('.liquify-tools [data-tool]').forEach((b) => {
    b.addEventListener('click', () => {
      box.querySelectorAll('.liquify-tools [data-tool]').forEach((q) => q.classList.remove('active'));
      b.classList.add('active');
      tool = (b as HTMLElement).dataset.tool as typeof tool;
    });
  });
  for (const [id, setter] of [
    ['lq-size', (v: number) => { size = v; }],
    ['lq-pressure', (v: number) => { pressure = v; }],
    ['lq-rate', (v: number) => { rate = v; }],
  ] as Array<[string, (v: number) => void]>) {
    const el = box.querySelector(`#${id}`) as HTMLInputElement;
    const label = el.nextElementSibling as HTMLElement;
    el.addEventListener('input', () => {
      setter(Number(el.value));
      label.textContent = el.value;
    });
  }
  const toDoc = (e: PointerEvent): [number, number] => {
    const r = cvs.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  let stroking = false;
  cvs.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    cvs.setPointerCapture(e.pointerId);
    stroking = true;
    field.strokeBegin({ tool, size, pressure, rate, points: [] }, toDoc(e));
    schedule();
  });
  cvs.addEventListener('pointermove', (e) => {
    if (!stroking) return;
    const prev = lastDocPoint;
    const p = toDoc(e);
    // the kernel's cursor handles both continuous segments (same point
    // chain) and jumps; feed it a segment from the last seen point
    field.strokeSegment({ tool, size, pressure, rate, points: [] }, prev ?? p, p);
    lastDocPoint = p;
    schedule();
  });
  let lastDocPoint: [number, number] | null = null;
  cvs.addEventListener('pointerdown', () => { lastDocPoint = null; });
  cvs.addEventListener('pointerup', () => { stroking = false; lastDocPoint = null; });
  const global = (t: liquifyMod.LiquifyToolId): void => {
    field.applyStroke({ tool: t, size, pressure, points: [] });
    drawScaled();
  };
  box.querySelector('[data-act="freeze-all"]')!.addEventListener('click', () => global('freeze-all'));
  box.querySelector('[data-act="thaw-all"]')!.addEventListener('click', () => global('thaw-all'));
  box.querySelector('[data-act="invert-freeze"]')!.addEventListener('click', () => global('invert-freeze'));
  box.querySelector('[data-act="reconstruct-all"]')!.addEventListener('click', () => global('reconstruct-all'));
  const close = (): void => { if (raf) cancelAnimationFrame(raf); wrap.remove(); };
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    if (!field.isIdentity()) {
      const out = liquifyMod.applyLiquifyToRGBA(srcFull, W, H, field);
      store.loadFrom(out, W);
      const before = new Map<string, Uint8ClampedArray>();
      const after = new Map<string, Uint8ClampedArray>();
      const keys: string[] = [];
      for (const [k, t] of store.tiles) {
        before.set(k, new Uint8ClampedArray(t.length));
        after.set(k, t);
        keys.push(k);
      }
      doc.pushPaintHistory(layer.id, '液化', before, after, keys);
      for (const k of keys) doc.paintedLayer(layer.id)?.dirtyTiles.add(k);
      doc.recompose();
      renderChrome();
    }
    close();
  });
}

/** Puppet Warp (操控变形, D9) — the editor surface of the puppetWarp op:
 *  the mesh overlays the layer, click adds a pin, drag deforms (ARAP live
 *  preview, rAF-throttled), Enter/OK bakes the raster exactly like the op
 *  (old pixels outside the deformed mesh vacate). */
function openPuppetWarpDialog(): void {
  const layer = doc.activeLayer();
  if (!layer || layer.kind !== 'image' || layer.isGroup) return;
  if (layer.locked) { status.tool.textContent = '操控变形：图层已锁定'; return; }
  if ((layer.blendMode ?? 'normal') !== 'normal' || layer.effects || layer.clipTo || layer.maskSourceId || layer.animation) {
    status.tool.textContent = '操控变形：请先栅格化/拼合（仅普通正常混合像素图层）';
    return;
  }
  const store = doc.getRaster(layer.id);
  if (!store) { status.tool.textContent = '操控变形：该图层的像素尚未就绪，稍候再试'; return; }
  const W = store.width;
  const H = store.height;
  const srcFull = new Uint8ClampedArray(W * H * 4);
  store.exportTo(srcFull, W);
  const coverage = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) coverage[i] = srcFull[i * 4 + 3] > 12 ? 255 : 0;
  const opts: PuppetSessionOpts = { mode: 'normal', density: 'normal', expansion: 2 };
  const session = new PuppetSession(coverage, W, H, opts);
  if (session.isEmpty) { status.tool.textContent = '操控变形：图层没有不透明区域'; return; }

  // fit the layer into the dialog canvas (long side ≤ 70vh / 900 px)
  const fit = Math.min(1, 900 / Math.max(W, H), (window.innerHeight * 0.7) / Math.max(W, H));
  const pw = Math.max(1, Math.round(W * fit));
  const ph = Math.max(1, Math.round(H * fit));
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog liquify-box';
  box.innerHTML = `<div class="dialog-head"><span>操控变形 — ${layer.name ?? layer.id}</span><span class="dialog-actions">
    <button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div>
  <div class="liquify-opts">
    <label>模式 <select id="pp-mode">
      <option value="normal" selected>正常</option><option value="rigid">刚硬</option><option value="distort">扭曲</option>
    </select></label>
    <label>密度 <select id="pp-density">
      <option value="normal" selected>正常</option><option value="fewer">点较少</option><option value="more">点较多</option>
    </select></label>
    <label>扩展 <input id="pp-expansion" type="range" min="0" max="10" value="2"><span>2</span></label>
    <span class="hint">点击加图钉 · 拖动变形 · Alt+点击删图钉（${session.pins.length}/64）</span>
  </div>
  <div class="liquify-canvas-wrap"><canvas class="liquify-canvas" width="${pw}" height="${ph}"></canvas></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const cvs = box.querySelector('.liquify-canvas') as HTMLCanvasElement;
  const cctx = cvs.getContext('2d')!;
  const hint = box.querySelector('.hint') as HTMLElement;
  const statusText = (): string => `点击加图钉 · 拖动变形 · Alt+点击删图钉（${session.pins.length}/64）`;
  hint.textContent = statusText();

  // the full-scale deformed raster, drawn scaled into the dialog canvas
  const display = document.createElement('canvas');
  display.width = W;
  display.height = H;
  const dctx = display.getContext('2d')!;
  let raf = 0;
  const redraw = (): void => {
    const deformed = session.pins.length ? session.render(srcFull) : srcFull;
    const img = dctx.createImageData(W, H);
    img.data.set(deformed);
    dctx.putImageData(img, 0, 0);
    cctx.clearRect(0, 0, pw, ph);
    cctx.drawImage(display, 0, 0, pw, ph);
    // the mesh: thin triangle edges (subsampled — every triangle is small)
    cctx.strokeStyle = 'rgba(20,120,255,0.35)';
    cctx.lineWidth = 0.5;
    cctx.beginPath();
    for (const [a, b, c] of session.mesh.tris) {
      const va = session.mesh.verts[a], vb = session.mesh.verts[b], vc = session.mesh.verts[c];
      cctx.moveTo(va[0] * fit, va[1] * fit);
      cctx.lineTo(vb[0] * fit, vb[1] * fit);
      cctx.lineTo(vc[0] * fit, vc[1] * fit);
      cctx.closePath();
    }
    cctx.stroke();
    // the pins: PS-yellow dots, the src position ghosted when dragged
    for (const p of session.pins) {
      cctx.fillStyle = '#ffd24d';
      cctx.beginPath();
      cctx.arc(p.dst[0] * fit, p.dst[1] * fit, 4, 0, Math.PI * 2);
      cctx.fill();
      cctx.strokeStyle = '#8a6a00';
      cctx.stroke();
    }
  };
  const schedule = (): void => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; redraw(); });
  };
  redraw();

  const toDoc = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = cvs.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  const HIT = 10 / Math.max(fit, 1e-6); // ~10 screen px in doc units
  let dragging = -1;
  cvs.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const p = toDoc(e);
    const hit = session.hitPin(p, HIT);
    if (e.altKey) {
      if (hit >= 0) {
        session.removePin(hit);
        hint.textContent = statusText();
        schedule();
      }
      return;
    }
    try { cvs.setPointerCapture(e.pointerId); } catch { /* synthetic events have no active pointer */ }
    dragging = hit >= 0 ? hit : session.addPin(p);
    if (dragging >= 0) hint.textContent = statusText();
    schedule();
  });
  cvs.addEventListener('pointermove', (e) => {
    if (dragging < 0) return;
    session.movePin(dragging, toDoc(e));
    schedule();
  });
  cvs.addEventListener('pointerup', () => (dragging = -1));
  cvs.addEventListener('dblclick', (e) => {
    const p = toDoc(e);
    const hit = session.hitPin(p, HIT);
    if (hit >= 0) {
      session.removePin(hit);
      hint.textContent = statusText();
      schedule();
    }
  });
  for (const [id, key] of [['pp-mode', 'mode'], ['pp-density', 'density']] as const) {
    (box.querySelector(`#${id}`) as HTMLSelectElement).addEventListener('change', (ev) => {
      const v = (ev.target as HTMLSelectElement).value;
      if (key === 'mode') opts.mode = v as PuppetSessionOpts['mode'];
      else opts.density = v as PuppetSessionOpts['density'];
      session.rebuild(coverage, opts);
      schedule();
    });
  }
  {
    const el = box.querySelector('#pp-expansion') as HTMLInputElement;
    const label = el.nextElementSibling as HTMLElement;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      label.textContent = el.value;
      if (v !== opts.expansion) {
        opts.expansion = v;
        session.rebuild(coverage, opts);
        schedule();
      }
    });
  }
  const close = (): void => { if (raf) cancelAnimationFrame(raf); wrap.remove(); };
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    if (session.pins.length) {
      const out = session.render(srcFull);
      store.loadFrom(out, W);
      const before = new Map<string, Uint8ClampedArray>();
      const after = new Map<string, Uint8ClampedArray>();
      const keys: string[] = [];
      for (const [k, t] of store.tiles) {
        before.set(k, new Uint8ClampedArray(t.length));
        after.set(k, t);
        keys.push(k);
      }
      doc.pushPaintHistory(layer.id, '操控变形', before, after, keys);
      for (const k of keys) doc.paintedLayer(layer.id)?.dirtyTiles.add(k);
      // the metadata rides the layer exactly like the op's
      layer.puppetWarp = { pins: session.pins.map((p) => ({ src: [Math.round(p.src[0]), Math.round(p.src[1])], dst: [Math.round(p.dst[0]), Math.round(p.dst[1])] })), mode: opts.mode, density: opts.density, expansion: opts.expansion };
      doc.recompose();
      renderChrome();
    }
    close();
  });
}

/** what the face-paint panel may do to the document the user is looking at */
const panelHooks = {
  loadSelection: (mask: Uint8Array): void => {
    selection.combinePublic(mask, 0);
    renderChrome();
  },
  /** the face panel's grid compare draws its heat over the canvas (never into a layer) */
  gridHeat: (r: GridCompareResult, rect: { x: number; y: number; w: number; h: number }): void => {
    gridHeat.set(r, rect);
  },
  /** the active selection's box, in a layer's own pixels — the face panel's
   *  parse runs on that box (the op's `rect`); null without a selection */
  selectionBox: (layerId: string): { x: number; y: number; w: number; h: number } | null => {
    const m = doc.manifest;
    if (!m || !selection?.active || !selection.mask || selection.mask.length < m.canvas.width * m.canvas.height) return null;
    const W = m.canvas.width, H = m.canvas.height;
    const mask = selection.mask;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (mask[y * W + x] <= 0) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (x1 < 0) return null;
    // opposite corners through the layer transform (a flip swaps them)
    const a = doc.docToLocal(layerId, x0, y0);
    const b = doc.docToLocal(layerId, x1 + 1, y1 + 1);
    if (!a || !b) return null;
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  },
};

/** 选择并遮住 (PS Select-and-Mask) — the refine workspace over the active
 *  selection: smooth/shift-edge/contrast/feather transform the selection
 *  mask live (a red overlay previews the deselected region, 黑白 shows the
 *  mask itself), 吸附边缘 moves the outline onto image edges, and OK
 *  replaces the selection or bakes it as the layer's mask. The preview
 *  opens on the selection at pixel zoom and pans and zooms freely — a mask
 *  is judged at its pixels. The kernels are the `refineMask` op's. */
function openRefineMaskDialog(): void {
  if (!selection?.active) { status.tool.textContent = '选择并遮住：先建立一个选区'; return; }
  const layer = doc.activeLayer();
  const W = selection.width;
  const H = selection.height;
  const src = selection.getMask()!;
  const params: RefineParams = { smooth: 0, contrast: 1, shiftEdge: 0, feather: 0 };
  let snap = 0;
  let viewMode: 'overlay' | 'mask' = 'overlay';
  const fit = Math.min(1, 760 / Math.max(W, H), (window.innerHeight * 0.62) / Math.max(W, H));
  const pw = Math.max(1, Math.round(W * fit));
  const ph = Math.max(1, Math.round(H * fit));
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog liquify-box';
  box.innerHTML = `<div class="dialog-head"><span>选择并遮住</span><span class="dialog-actions">
    <button data-act="apply-mask">输出为图层蒙版</button>
    <button data-act="ok">应用到选区</button><button data-act="cancel">取消</button></span></div>
  <div class="liquify-opts">
    <label>平滑 <input id="rf-smooth" type="range" min="0" max="10" value="0"><span>0</span></label>
    <label>移动边缘 <input id="rf-shift" type="range" min="-20" max="20" value="0"><span>0</span></label>
    <label>对比 <input id="rf-contrast" type="range" min="1" max="5" step="0.1" value="1"><span>1</span></label>
    <label>羽化 <input id="rf-feather" type="range" min="0" max="20" value="0"><span>0</span></label>
    <label>吸附边缘 <input id="rf-snap" type="range" min="0" max="20" value="0"><span>0</span></label>
    <span class="hint">红色 = 排除区域；确定替换当前选区</span>
  </div>
  <div class="liquify-opts">
    <label>视图 <select id="rf-viewmode"><option value="overlay">叠加</option><option value="mask">黑白</option></select></label>
    <label>缩放 <select id="rf-zoom"><option value="selection">选区</option><option value="fit">整个画布</option><option value="1">100%</option><option value="2">200%</option><option value="4">400%</option><option value="8">800%</option><option value="custom" hidden>—</option></select></label>
    <span class="hint">拖动平移，滚轮缩放</span>
  </div>
  <div class="liquify-canvas-wrap"><canvas class="liquify-canvas refine-canvas" width="${pw}" height="${ph}"></canvas></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const cvs = box.querySelector('.liquify-canvas') as HTMLCanvasElement;
  const cctx = cvs.getContext('2d')!;
  // the composite the dialog shows (document size)
  const view = document.createElement('canvas');
  view.width = W;
  view.height = H;
  const vctx = view.getContext('2d')!;
  const comp = doc.composite;
  if (comp) vctx.drawImage(comp, 0, 0);
  const tmp = document.createElement('canvas');
  tmp.width = pw;
  tmp.height = ph;
  const tctx = tmp.getContext('2d')!;
  // the viewport: which document rect the preview shows (doc px × scale = preview px)
  const vp = { scale: 1, ox: 0, oy: 0 };
  const show = (x0: number, y0: number, x1: number, y1: number, maxScale: number): void => {
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
    vp.scale = Math.max(0.01, Math.min(maxScale, pw / w, ph / h));
    vp.ox = (x0 + x1) / 2 - pw / vp.scale / 2;
    vp.oy = (y0 + y1) / 2 - ph / vp.scale / 2;
  };
  const boundsOf = (m: Uint8Array): [number, number, number, number] => {
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (m[y * W + x] < 128) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    return x1 < 0 ? [0, 0, W, H] : [x0, y0, x1 + 1, y1 + 1];
  };
  let raf = 0;
  let compPixels: Uint8ClampedArray | null = null;
  const refinedNow = (): Uint8Array => {
    let mask = refineSelectionMask(src, W, H, params);
    if (snap >= 1) {
      // edges are read from the composite the dialog shows — the pixels the wand sees
      compPixels ??= vctx.getImageData(0, 0, W, H).data;
      mask = snapMaskToEdges(mask, compPixels, W, H, snap);
    }
    return mask;
  };
  const redraw = (): void => {
    const mask = refinedNow();
    const s = vp.scale;
    const vw = pw / s, vh = ph / s; // the document rect on show
    cctx.clearRect(0, 0, pw, ph);
    cctx.imageSmoothingEnabled = s < 1; // zoomed in, pixels stay pixels
    if (viewMode === 'overlay') cctx.drawImage(view, vp.ox, vp.oy, vw, vh, 0, 0, pw, ph);
    const ov = cctx.createImageData(pw, ph);
    for (let y = 0; y < ph; y++) {
      const row = Math.min(H - 1, Math.max(0, Math.floor(vp.oy + ((y + 0.5) * vh) / ph))) * W;
      for (let x = 0; x < pw; x++) {
        const m = mask[row + Math.min(W - 1, Math.max(0, Math.floor(vp.ox + ((x + 0.5) * vw) / pw)))];
        const di = (y * pw + x) * 4;
        if (viewMode === 'mask') {
          ov.data[di] = ov.data[di + 1] = ov.data[di + 2] = m;
          ov.data[di + 3] = 255;
        } else if (m < 255) {
          // red over the DESELECTED part (255 - mask), so the kept region
          // reads as the picture and the cut region glows
          ov.data[di] = 220; ov.data[di + 1] = 30; ov.data[di + 2] = 30;
          ov.data[di + 3] = (255 - m) * 0.45;
        }
      }
    }
    tctx.putImageData(ov, 0, 0);
    cctx.drawImage(tmp, 0, 0);
    // the edge line: the mask's 128 contour approximated by sampling, one
    // step every ~2 preview px, over the part of the document on show
    cctx.strokeStyle = viewMode === 'mask' ? 'rgba(30,144,255,0.9)' : 'rgba(255,255,255,0.8)';
    cctx.lineWidth = 1;
    cctx.beginPath();
    const step = Math.max(1, Math.round(2 / s));
    const xa = Math.max(0, Math.floor(vp.ox / step) * step);
    const xb = Math.min(W - step, Math.ceil(vp.ox + vw));
    const ya = Math.max(0, Math.floor(vp.oy / step) * step);
    const yb = Math.min(H - step, Math.ceil(vp.oy + vh));
    for (let y = ya; y < yb; y += step) {
      for (let x = xa; x < xb; x += step) {
        const a = mask[y * W + x], b = mask[(y + step) * W + x];
        if ((a > 128) !== (b > 128)) {
          cctx.moveTo((x - vp.ox) * s, (y - vp.oy) * s);
          cctx.lineTo((x - vp.ox) * s, (y + step - vp.oy) * s);
        }
        const c2 = mask[y * W + x], d2 = mask[y * W + x + step];
        if ((c2 > 128) !== (d2 > 128)) {
          cctx.moveTo((x - vp.ox) * s, (y - vp.oy) * s);
          cctx.lineTo((x + step - vp.ox) * s, (y - vp.oy) * s);
        }
      }
    }
    cctx.stroke();
  };
  const schedule = (): void => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; redraw(); });
  };
  const zoomSel = box.querySelector('#rf-zoom') as HTMLSelectElement;
  const applyZoom = (): void => {
    const v = zoomSel.value;
    if (v === 'fit') {
      show(0, 0, W, H, 8);
    } else if (v === 'selection') {
      show(...boundsOf(src), 8);
    } else if (v !== 'custom') {
      // a preset scale keeps the centre of the view where it was
      const s = Number(v);
      const cx = vp.ox + pw / vp.scale / 2;
      const cy = vp.oy + ph / vp.scale / 2;
      vp.scale = s;
      vp.ox = cx - pw / s / 2;
      vp.oy = cy - ph / s / 2;
    }
    schedule();
  };
  zoomSel.addEventListener('change', applyZoom);
  // pan by drag; the canvas may be scaled by CSS, so pointer travel is mapped through its rect
  let drag: { x: number; y: number; ox: number; oy: number } | null = null;
  const previewPerCss = (): number => pw / cvs.getBoundingClientRect().width;
  cvs.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, ox: vp.ox, oy: vp.oy };
    cvs.classList.add('dragging');
    cvs.setPointerCapture(e.pointerId);
  });
  cvs.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = previewPerCss();
    vp.ox = drag.ox - ((e.clientX - drag.x) * k) / vp.scale;
    vp.oy = drag.oy - ((e.clientY - drag.y) * k) / vp.scale;
    schedule();
  });
  const endDrag = (): void => {
    drag = null;
    cvs.classList.remove('dragging');
  };
  cvs.addEventListener('pointerup', endDrag);
  cvs.addEventListener('pointercancel', endDrag);
  cvs.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = cvs.getBoundingClientRect();
    const k = previewPerCss();
    const mx = (e.clientX - rect.left) * k, my = (e.clientY - rect.top) * k;
    const next = Math.max(0.02, Math.min(16, vp.scale * (e.deltaY < 0 ? 1.25 : 0.8)));
    // the document point under the cursor stays under the cursor
    const cx = vp.ox + mx / vp.scale, cy = vp.oy + my / vp.scale;
    vp.scale = next;
    vp.ox = cx - mx / next;
    vp.oy = cy - my / next;
    (zoomSel.querySelector('option[value="custom"]') as HTMLOptionElement).textContent = `${Math.round(next * 100)}%`;
    zoomSel.value = 'custom';
    schedule();
  }, { passive: false });
  for (const [id, key, scale] of [
    ['rf-smooth', 'smooth', 1], ['rf-shift', 'shiftEdge', 1],
    ['rf-contrast', 'contrast', 1], ['rf-feather', 'feather', 1],
  ] as Array<[string, keyof RefineParams, number]>) {
    const el = box.querySelector(`#${id}`) as HTMLInputElement;
    const label = el.nextElementSibling as HTMLElement;
    el.addEventListener('input', () => {
      const v = Number(el.value);
      label.textContent = el.value;
      (params[key] as number) = v * scale;
      schedule();
    });
  }
  const snapEl = box.querySelector('#rf-snap') as HTMLInputElement;
  snapEl.addEventListener('input', () => {
    snap = Number(snapEl.value);
    (snapEl.nextElementSibling as HTMLElement).textContent = snapEl.value;
    schedule();
  });
  (box.querySelector('#rf-viewmode') as HTMLSelectElement).addEventListener('change', (e) => {
    viewMode = (e.target as HTMLSelectElement).value as typeof viewMode;
    schedule();
  });
  // open on the selection, at pixels when it is small enough to fill the preview
  zoomSel.value = 'selection';
  applyZoom();
  redraw();
  const close = (): void => { if (raf) cancelAnimationFrame(raf); wrap.remove(); };
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    selection.combinePublic(refinedNow(), 0);
    close();
    renderChrome();
  });
  box.querySelector('[data-act="apply-mask"]')!.addEventListener('click', () => {
    const id = doc.activeLayerId;
    if (!id || !layer) { status.tool.textContent = '选择并遮住：没有活动图层可挂蒙版'; return; }
    if (layer.kind !== 'image' || layer.isGroup) { status.tool.textContent = '选择并遮住：当前图层不是普通图像层'; return; }
    doc.applySelectionAsMask(id, refinedNow());
    close();
    selection.none();
    renderChrome();
  });
}

/** Gradient stop editor — the tool's 停停靠点 (pos/colour/alpha per
 *  stop) with a live preview strip; saving writes into the preset store
 *  shared with the gradient-map dialog. */
function openGradStopsEditor(onSaved: () => void): void {
  let stops: Array<{ pos: number; color: [number, number, number]; alpha?: number }> =
    paintState.gradientStops?.map((q) => ({ ...q, color: [...q.color] as [number, number, number] }))
    ?? [{ pos: 0, color: [...paintState.fg] as [number, number, number], alpha: 1 }, { pos: 1, color: [...paintState.bg] as [number, number, number], alpha: 1 }];
  stops.sort((a, b) => a.pos - b.pos);
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>渐变停靠点</span><span class="dialog-actions"><button data-act="add">添加</button><button data-act="save">存为预设</button><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div>
  <div class="dialog-body"><canvas class="grad-preview" width="360" height="26"></canvas><div class="grad-stops"></div></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const list = box.querySelector('.grad-stops') as HTMLElement;
  const preview = box.querySelector('.grad-preview') as HTMLCanvasElement;
  const hex = (c: [number, number, number]): string => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  const render = (): void => {
    stops.sort((a, b) => a.pos - b.pos);
    const pctx = preview.getContext('2d')!;
    const grad = pctx.createLinearGradient(0, 0, preview.width, 0);
    for (const st of stops) grad.addColorStop(st.pos, `rgba(${st.color.join(',')},${st.alpha ?? 1})`);
    pctx.fillStyle = grad;
    pctx.fillRect(0, 0, preview.width, preview.height);
    list.replaceChildren(...stops.map((st, i) => {
      const row = document.createElement('div');
      row.className = 'dlg-row';
      const pos = document.createElement('input');
      pos.type = 'number'; pos.min = '0'; pos.max = '1'; pos.step = '0.01'; pos.value = String(st.pos);
      pos.addEventListener('change', () => { stops[i].pos = Math.min(1, Math.max(0, Number(pos.value) || 0)); render(); });
      const col = document.createElement('input');
      col.type = 'color'; col.value = hex(st.color);
      col.addEventListener('input', () => {
        const v = col.value;
        st.color = [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)];
        render();
      });
      const alpha = document.createElement('input');
      alpha.type = 'range'; alpha.min = '0'; alpha.max = '100'; alpha.value = String(Math.round((st.alpha ?? 1) * 100));
      alpha.title = '不透明度';
      alpha.addEventListener('input', () => { stops[i].alpha = Number(alpha.value) / 100; render(); });
      const del = document.createElement('button');
      del.textContent = '删'; del.title = '删除停靠点';
      del.disabled = stops.length <= 2;
      del.addEventListener('click', () => { stops.splice(i, 1); render(); });
      row.append(pos, col, alpha, del);
      return row;
    }));
  };
  render();
  const close = (): void => wrap.remove();
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    paintState.gradientStops = stops.length >= 2 ? stops.map((q) => ({ ...q })) : null;
    close();
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
  box.querySelector('[data-act="add"]')!.addEventListener('click', () => {
    stops.push({ pos: 0.5, color: [128, 128, 128], alpha: 1 });
    render();
  });
  box.querySelector('[data-act="save"]')!.addEventListener('click', () => {
    if (stops.length >= 2) saveGradientPreset(stops);
    onSaved();
  });
}

/** Warp Text dialog — one of PS's fifteen preset envelopes with
 *  bend/horizontal/vertical distortion, previewed live on the open text
 *  session (the committed spec re-renders through the same kernel). */
function openTextWarpDialog(): void {
  if (!textTool.active) {
    status.tool.textContent = '变形文字：先双击文字层或用文字工具开一个会话';
    return;
  }
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  const cur = textTool.sessionWarp ?? { style: 'arc' as const, bend: 50, hDistort: 0, vDistort: 0 };
  box.innerHTML = `<div class="dialog-head"><span>变形文字</span><span class="dialog-actions"><button data-act="clear">清除</button><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div>
  <div class="dialog-body">
    <div class="dlg-row"><span>样式</span><select id="warp-style">${WARP_PRESETS.map((k) => `<option value="${k}"${k === cur.style ? ' selected' : ''}>${WARP_LABELS[k]}</option>`).join('')}</select></div>
    <div class="dlg-row"><span>弯曲</span><input id="warp-bend" type="range" min="-100" max="100" value="${cur.bend}"><span id="warp-bend-v">${cur.bend}</span></div>
    <div class="dlg-row"><span>水平扭曲</span><input id="warp-h" type="range" min="-100" max="100" value="${cur.hDistort}"><span id="warp-h-v">${cur.hDistort}</span></div>
    <div class="dlg-row"><span>垂直扭曲</span><input id="warp-v" type="range" min="-100" max="100" value="${cur.vDistort}"><span id="warp-v-v">${cur.vDistort}</span></div>
  </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const styleSel = box.querySelector('#warp-style') as HTMLSelectElement;
  const bend = box.querySelector('#warp-bend') as HTMLInputElement;
  const hd = box.querySelector('#warp-h') as HTMLInputElement;
  const vd = box.querySelector('#warp-v') as HTMLInputElement;
  const read = (): { style: import('../../src/types.js').TextWarpStyle; bend: number; hDistort: number; vDistort: number } => ({
    style: styleSel.value as import('../../src/types.js').TextWarpStyle,
    bend: Number(bend.value), hDistort: Number(hd.value), vDistort: Number(vd.value),
  });
  const live = (): void => {
    box.querySelector('#warp-bend-v')!.textContent = bend.value;
    box.querySelector('#warp-h-v')!.textContent = hd.value;
    box.querySelector('#warp-v-v')!.textContent = vd.value;
    textTool.applyWarp(read());
  };
  for (const el of [styleSel, bend, hd, vd]) el.addEventListener('input', live);
  const close = (): void => { wrap.remove(); };
  box.querySelector('[data-act="ok"]')!.addEventListener('click', close);
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    textTool.applyWarp(textTool.sessionWarp); // cancel restores nothing further — the live edits already applied; PS behaves the same
    close();
  });
  box.querySelector('[data-act="clear"]')!.addEventListener('click', () => {
    textTool.applyWarp(null);
    close();
  });
}
/** PS history panel (compact dialog form; the status-bar readout, the
 *  设置 menu and the palette all open it — audit ✗53's real gap was
 *  discoverability, the panel itself existed behind the status text). */
function openHistoryDialog(): void {
  if (!doc.manifest) return;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>历史记录</span><span class="dialog-actions"><button data-act="cancel">关闭</button></span></div><div class="dialog-body"><div class="hist-list"></div></div>`;
  const list = box.querySelector('.hist-list') as HTMLElement;
  // the snapshots sit above the linear history: they are what outlives it
  box.querySelector('.dialog-body')!.prepend(snapshotSection({
    doc,
    take: takeSnapshotAction,
    restore: restoreSnapshotAction,
  }));
  const render = (): void => {
    const { past, future } = doc.historyLabels();
    const rows: Array<{ label: string; target: number; state: 'past' | 'now' | 'future' }> = [];
    // PS's history panel opens with the document-open snapshot row (the
    // history brush's default source) — jumpToPast(0) = undo everything
    rows.push({ label: '打开时', target: 0, state: 'past' });
    past.forEach((label, i) => rows.push({ label, target: i + 1, state: 'past' }));
    rows.push({ label: '当前状态', target: past.length, state: 'now' });
    [...future].reverse().forEach((label, i) => rows.push({ label, target: past.length + future.length - i, state: 'future' }));
    list.replaceChildren(...rows.map((row) => {
      const row2 = document.createElement('div');
      row2.className = 'hist-rowwrap';
      const pick = document.createElement('button');
      pick.className = 'hist-src' + (historyBrush.sourceState === row.target ? ' on' : '');
      pick.title = '设为历史记录画笔的源 (Y)';
      pick.textContent = '⬚';
      pick.addEventListener('click', (ev) => {
        ev.stopPropagation();
        historyBrush.sourceState = row.target;
        historyBrush.sourceLabel = row.label;
        status.tool.textContent = `历史画笔源：${row.label}`;
        render();
      });
      const btn = document.createElement('button');
      btn.className = 'hist-row' + (row.state === 'now' ? ' now' : '');
      btn.textContent = (row.state === 'future' ? '↷ ' : '') + row.label;
      btn.addEventListener('click', () => {
        doc.jumpToPast(row.target);
        renderChrome();
        render();
      });
      row2.append(pick, btn);
      return row2;
    }));
  };
  render();
  wrap.append(box);
  document.body.append(wrap);
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => { wrap.remove(); renderChrome(); });
}

/** PS-style menu bar: every entry is an existing action; keys shown match
 *  the remappable keymap. Items carry an enable predicate evaluated when
 *  the menu opens (audit ✗4 — PS dims what cannot run), and the command
 *  palette's feature tier lives here too (audit ✗5/✗24 — nothing is
 *  menu-less). */
function buildMenuBar(): void {
  const bar = $('menubar');
  const actions = wireActionsCache!;
  const hintOf = (id: string): string => {
    const key = keymap.binding(id)?.key ?? '';
    if (!key) return '';
    // single letters display uppercase, PS menu style (Ctrl+N)
    const parts = key.split('+').map((part, i) => i === key.split('+').length - 1 && part.length === 1 ? part.toUpperCase() : part);
    return parts.map((part) => /^f\d+$/.test(part) ? part.toUpperCase() : part.replace('ctrl', 'Ctrl').replace('shift', 'Shift').replace('alt', 'Alt')).join('+');
  };
  const hasDoc = (): boolean => !!doc.manifest;
  const hasSel = (): boolean => !!selection?.active;
  const activeImage = (): boolean => {
    const l = doc.activeLayer();
    return !!l && l.kind === 'image' && !l.isGroup;
  };
  // a pixel-carrying layer: an image or a solid (the iteration list's 3.8)
  const activePixels = (): boolean => {
    const l = doc.activeLayer();
    return !!l && (l.kind === 'image' || l.kind === 'solid') && !l.isGroup;
  };
  // Entry: [label, run, keymap id?, enabled?]
  type Entry = [string, (() => void) | undefined, string?, (() => boolean)?];
  const menus = (): Array<{ title: string; items: Entry[] }> => {
    const recents = getRecents().filter((d) => !d.split(/[\\/]/).includes('scratch')).slice(0, 5);
    const recentItems: Entry[] = recents.length
      ? [['sep', undefined], ...recents.map((d): Entry => [
        `打开最近 — ${d.split(/[\\/]/).pop() ?? d}`, () => void openProject(d).catch(showError), undefined,
      ])]
      : [];
    return [
    { title: '文件', items: [
      ['新建…', () => void openNewDocDialog(), 'newDoc'],
      ['打开…', () => void actions.open(), 'open'],
      ['打开图片 / PSD…', () => void openImagesAsProject(), undefined],
      ['sep', undefined],
      ['保存', () => void actions.save(), 'save', hasDoc],
      ['另存为…', () => void actions.saveAs(), 'saveAs', hasDoc],
      ['sep', undefined],
      ['导入图像…', () => void importFiles(), undefined, hasDoc],
      ['导出…', () => void openExportDialog(), undefined, hasDoc],
      ['导出笔画记录…', () => exportStrokeRecords(), undefined, () => engineRecordsOf(paintState).some((r) => r.dir === (doc.dir ?? '') && !r.undone)],
      ['导出柔化记录…', () => exportConvRecords(), undefined, () => paintState.strokeRecords.some((r) => r.dir === (doc.dir ?? '') && !r.undone && isConv(r))],
      ['项目卫生…', () => openHygieneDialog(doc, showToast), undefined, hasDoc],
      ...recentItems,
    ] },
    { title: '编辑', items: [
      ['定义图案', () => actions.definePattern(), undefined, activeImage],
      ['sep', undefined],
      ['撤销', () => actions.undo(), 'undo', () => doc.canUndo],
      ['重做', () => actions.redo(), 'redo', () => doc.canRedo],
      ['sep', undefined],
      ['剪切', () => cutActivePixels(), 'cut', activeImage],
      ['拷贝', () => copyActivePixels(), 'copy', activeImage],
      ['粘贴', () => void pasteClipboard(), 'paste', hasDoc],
      ['拷贝合并', () => void actions.copyMerged(), 'copyMerged', hasDoc],
      ['sep', undefined],
      ['填充前景色', () => actions.fillFg(), undefined, activeImage],
      ['填充背景色', () => actions.fillBg(), undefined, activeImage],
      ['描边选区…（前景色）', () => {
        if (!selection?.active) { showError(new Error('先建立一个选区（选框/套索/魔棒）')); return; }
        void promptText('描边宽度（像素，居中于选区边界）', '3').then((v) => {
          const w = Number(v);
          if (v !== null && Number.isFinite(w) && w >= 1 && w <= 200) paint.strokeSelection(Math.round(w));
        });
      }, undefined, hasSel],
      ['清除（选区）', () => actions.clearPixels(), 'clearPixels', activeImage],
      ['sep', undefined],
      ['自由变换', () => actions.enterTransform(), 'transform', activeImage],
      ['像素反相', () => actions.invertPixels(), 'invertPixels', activeImage],
      ['自动色阶', () => actions.autoLevels(), 'autoLevels', activeImage],
    ] },
    { title: '图像', items: [
      ['图像大小…', () => actions.openImageSize(), undefined, hasDoc],
      ['画布大小…', () => actions.openCanvasSize(), undefined, hasDoc],
      ['裁剪到选区', () => actions.cropToSelection(), undefined, hasSel],
      ['裁掉透明边', () => actions.trimCanvas(), undefined, hasDoc],
      ['sep', undefined],
      ['水平翻转画布', () => actions.flipCanvasH(), undefined, hasDoc],
      ['垂直翻转画布', () => actions.flipCanvasV(), undefined, hasDoc],
    ] },
    { title: '图层', items: [
      ['新建图层', () => void actions.addEmptyLayer(), 'addLayer', hasDoc],
      ['纯色…', () => openSolidColorDialog(doc, { fg: paintState.fg }), undefined, hasDoc],
      ['色调分带…', () => openToneBandsDialog(toneDeps()), undefined, hasDoc],
      ['顺着场铺笔触…', () => openFieldStrokesDialog(toneDeps()), undefined, hasDoc],
      ['手绘肖像…', () => openPaintedPortraitDialog(toneDeps()), undefined, hasDoc],
      ['面部绘画…', () => openFacePaintPanel(doc, convRecordsOf(paintState), panelHooks), undefined, hasDoc],
      ['复制图层', () => actions.duplicate(), 'duplicate', canDuplicate],
      ['删除图层', () => actions.deleteLayer(), undefined, () => !!doc.activeLayer()],
      ['sep', undefined],
      ['成组', () => actions.groupLayers(), 'groupLayers', () => {
        const l = doc.activeLayer();
        return !!l && !l.parentId;
      }],
      ['解组', () => actions.ungroupLayer(), undefined, () => {
        const l = doc.activeLayer();
        return !!(l && (l.isGroup || l.parentId));
      }],
      ['合并向下', () => actions.mergeDown(), 'mergeDown', () => {
        // the plan doc.mergeDown runs: grayed exactly when the command would refuse
        return planMergeDown(doc.layers, doc.activeLayerId).ok;
      }],
      ['sep', undefined],
      ['对齐 — 左边', () => doc.alignLayers('left', null), undefined, () => doc.selectedIds.size >= 2],
      ['对齐 — 水平居中', () => doc.alignLayers('hcenter', null), undefined, () => doc.selectedIds.size >= 2],
      ['对齐 — 右边', () => doc.alignLayers('right', null), undefined, () => doc.selectedIds.size >= 2],
      ['对齐 — 顶边', () => doc.alignLayers('top', null), undefined, () => doc.selectedIds.size >= 2],
      ['对齐 — 垂直居中', () => doc.alignLayers('vcenter', null), undefined, () => doc.selectedIds.size >= 2],
      ['对齐 — 底边', () => doc.alignLayers('bottom', null), undefined, () => doc.selectedIds.size >= 2],
      ['sep', undefined],
      ['分布 — 水平中心', () => doc.distributeLayers('hcenters'), undefined, () => doc.selectedIds.size >= 3],
      ['分布 — 垂直中心', () => doc.distributeLayers('vcenters'), undefined, () => doc.selectedIds.size >= 3],
      ['分布 — 水平等间距', () => doc.distributeLayers('hspacing'), undefined, () => doc.selectedIds.size >= 3],
      ['分布 — 垂直等间距', () => doc.distributeLayers('vspacing'), undefined, () => doc.selectedIds.size >= 3],
      ['sep', undefined],
      ['蒙版反相', () => actions.invertMask(), undefined, () => {
        const l = doc.activeLayer();
        return !!l && (l.kind === 'image' || l.kind === 'solid') && !!l.mask;
      }],
      ['添加图层蒙版', () => {
        const id = doc.activeLayerId;
        if (!id) return;
        // a blank mask attached; painting on it is the mask button's job
        const done = doc.getMaskRaster(id);
        if (!done) showError(new Error('当前图层不能挂蒙版'));
        renderChrome();
      }, undefined, () => activePixels() && !doc.activeLayer()?.mask],
      ['选区 → 图层蒙版', () => {
        const id = doc.activeLayerId;
        if (!id || !selection?.active) { showError(new Error('先建立一个选区（选框/套索/魔棒/选择主体）')); return; }
        const layer = doc.layers.find((l) => l.id === id);
        if (!layer || (layer.kind !== 'image' && layer.kind !== 'solid') || layer.isGroup) { showError(new Error('当前图层不是带像素的图层，无法挂蒙版')); return; }
        doc.applySelectionAsMask(id, selection.mask!);
        selection.none();
        renderChrome();
      }, undefined, () => activePixels() && hasSel()],
      ['文字：按行着色…', () => {
        const layer = doc.activeLayer();
        if (layer?.text) openTextRunsDialog(doc, layer, () => renderChrome());
      }, undefined, () => !!doc.activeLayer()?.text],
      ['sep', undefined],
      // correction as a protocol (the iteration list's 3.7)
      ['提交修正…', () => openSubmitCorrection(reviewDeps()), undefined, () => hasDoc() && !!doc.dir],
      ['修订…', () => openRevisions(reviewDeps()), undefined, hasDoc],
      ['审阅标记', () => openMarksPanel(reviewDeps()), undefined, hasDoc],
      ['添加审阅标记', () => {
        armMark();
        showToast('在画布上拖出一个区域，松手后写一句话（Esc 取消）', 4000);
      }, undefined, hasDoc],
      ['sep', undefined],
      ...liveMaskCommands().map((c): Entry => [c.label, c.run, undefined]),
    ] },
    { title: '选择', items: [
      ['全选', () => actions.selectAll(), 'selectAll', hasDoc],
      ['取消选择', () => actions.deselect(), 'deselect', hasSel],
      ['反选', () => actions.invertSelection(), 'invertSelection', hasSel],
      ['选择并遮住…', () => openRefineMaskDialog(), undefined, () => activeImage() && hasSel()],
      ['sep', undefined],
      ['羽化…', () => {
        void promptText('羽化半径（像素）', String(paintState.featherRadius)).then((v) => {
          const r = Number(v);
          if (v === null || !Number.isFinite(r) || r < 0) return;
          paintState.featherRadius = Math.round(r);
          actions.featherSelection();
        });
      }, undefined, hasSel],
      ['羽化（边缘感知）…', () => {
        if (!selection?.active) return;
        void promptText('羽化半径（边缘处保持硬边）', '6').then((v) => {
          const r = Number(v);
          if (v === null || !Number.isFinite(r) || r < 1) return;
          const c = doc.composite;
          if (!c) return;
          const rgba = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          selection.guidedFeather(rgba, Math.round(r));
          renderChrome();
        });
      }, undefined, hasSel],
      ['扩展…', () => {
        void promptText('扩展选区（像素）', '4').then((v) => {
          const n = Number(v);
          if (v !== null && Number.isFinite(n) && n > 0) actions.expandSelection(Math.round(n));
        });
      }, undefined, hasSel],
      ['收缩…', () => {
        void promptText('收缩选区（像素）', '4').then((v) => {
          const n = Number(v);
          if (v !== null && Number.isFinite(n) && n > 0) actions.contractSelection(Math.round(n));
        });
      }, undefined, hasSel],
      ['sep', undefined],
      ['色彩范围…（按前景色）', () => openColorRangeDialog(doc, selection, paintState.fg, () => renderChrome()), undefined, hasDoc],
      ['选择主体', () => actions.subjectSelect(), undefined, hasDoc],
    ] },
    { title: '滤镜', items: [
      ['操控变形…（Puppet Warp）', () => openPuppetWarpDialog(), undefined, activeImage],
      ['液化…（网格位移场）', () => openLiquifyDialog(), undefined, activeImage],
      ['镜头配置库（lensfun）…', () => openLensProfileDialog(), undefined, activeImage],
      ['直接滤镜…（烘进像素）', () => actions.openDirectFilter(), 'directFilter', activeImage],
      ['sep', undefined],
      ['Camera Raw 调整…', () => openCameraRaw(doc, () => renderChrome()), undefined, hasDoc],
      ['几何校正（活动图层）…', () => openGeometryDialog(doc, () => renderChrome()), undefined, activeImage],
      ['自动 Upright（检测透视）…', () => {
        const layer = doc.activeLayer();
        const c = doc.composite;
        if (!layer || layer.kind !== 'image' || !c) return;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        const found = detectUpright(d, c.width, c.height);
        openGeometryDialog(doc, () => renderChrome(), found);
      }, undefined, activeImage],
      ['sep', undefined],
      ['内容感知填充（需选区）', () => actions.contentAwareFill(), undefined, () => activeImage() && hasSel()],
      ['移除主体（内容感知填充）', () => {
        const paintable = [...doc.layers].reverse().find((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
        if (!paintable) return;
        doc.activeLayerId = paintable.id;
        void (async () => {
          actions.subjectSelect();
          for (let i = 0; i < 600 && !selection?.active; i++) await new Promise((r) => setTimeout(r, 50));
          if (selection?.active) {
            actions.contentAwareFill();
            selection.none();
            renderChrome();
          }
        })();
      }, undefined, hasDoc],
    ] },
    { title: '视图', items: [
      ['放大', () => actions.zoomStep(1.25), 'zoomIn', hasDoc],
      ['缩小', () => actions.zoomStep(0.8), 'zoomOut', hasDoc],
      ['适配画布', () => actions.fit(), 'fit', hasDoc],
      ['实际像素', () => actions.zoom100(), 'zoom100', hasDoc],
      ['sep', undefined],
      ['标尺与参考线 开/关', () => rulers.toggle(), undefined, hasDoc],
      ['新建参考线…', () => {
        void promptText('参考线 — 方向和位置', '水平 200（或 垂直 320）').then((v) => {
          if (v === null) return;
          const m = v.match(/(水平|垂直|h|v)?\D*(\d+(?:\.\d+)?)/i);
          if (!m) return;
          const vertical = /垂直|v/i.test(m[1] ?? '') && !/水平/i.test(m[1] ?? '') || /^v$/i.test(m[1] ?? '');
          const pos = Number(m[2]);
          rulers.addGuide(vertical ? 'vertical' : 'horizontal', pos);
        });
      }, undefined, hasDoc],
      ['清除参考线', () => rulers.clearGuides(), undefined, () => hasDoc() && rulers.guides.length > 0],
      ['网格 开/关', () => {
        viewport.gridEnabled = !viewport.gridEnabled;
        try { localStorage.setItem('compo.grid', JSON.stringify({ on: viewport.gridEnabled, spacing: viewport.gridSpacing })); } catch { /* best-effort */ }
        viewport.draw();
      }, undefined, hasDoc],
      ['网格间距…', () => {
        void promptText('网格间距（文档像素）', String(viewport.gridSpacing)).then((v) => {
          const n = Number(v);
          if (v !== null && Number.isFinite(n) && n >= 2 && n <= 1024) {
            viewport.gridSpacing = Math.round(n);
            viewport.gridEnabled = true;
            try { localStorage.setItem('compo.grid', JSON.stringify({ on: true, spacing: viewport.gridSpacing })); } catch { /* best-effort */ }
            viewport.draw();
          }
        });
      }, undefined, hasDoc],
      ['sep', undefined],
      ['快速蒙版 开/关 (Q)', () => paint.toggleQuickMask(), undefined, hasDoc],
      ['悬浮参考窗…', () => openReferenceWindow(), undefined, hasDoc],
      ['sep', undefined],
      ['对照图层…', () => openCompareDialog(doc, compare), undefined, hasDoc],
      ...(['blink', 'wipe', 'difference'] as const).map((k): Entry => [
        `对照：${({ blink: '闪烁', wipe: '擦除', difference: '差值' })[k]}${compare.mode === k ? ' ✓' : ''}`,
        () => compare.toggle(k), undefined, () => hasDoc() && compare.referenceId !== null,
      ]),
      ['关闭对照', () => compare.set('off'), undefined, () => compare.mode !== 'off'],
      ['网格对比…', () => openGridCompareDialog(doc, viewport, selection, gridHeat), undefined, hasDoc],
      ['网格热图 开/关', () => gridHeat.set(gridHeat.on ? null : gridHeat.last), undefined, () => hasDoc() && gridHeat.last !== null],
      ['sep', undefined],
      ['直方图', () => openHistogramPanel(doc, selection), undefined, hasDoc],
      ['信息面板', () => openInfoPanel({ doc, viewport }), undefined, hasDoc],
      ['退出快速蒙版并放弃', () => paint.exitQuickMask(false), undefined, () => hasDoc() && paint.quickMaskActive()],
      ['透视助手…', () => openPerspectiveDialog(), undefined, hasDoc],
      ['sep', undefined],
      ['视图翻转 水平（画布不变）', () => { viewport.setFlip(!viewport.flipH, viewport.flipV); }, undefined, hasDoc],
      ['视图翻转 垂直（画布不变）', () => { viewport.setFlip(viewport.flipH, !viewport.flipV); }, undefined, hasDoc],
      ['视图复位（旋转+翻转）', () => viewport.resetView(), undefined, hasDoc],
      ['sep', undefined],
      ['CMYK 软打样…', () => openCmykProofDialog(doc, backend, () => renderChrome()), undefined, hasDoc],
    ] },
    { title: '设置', items: [
      ['首选项 / 设置…', () => openSettingsHub('general'), 'settings'],
      ['AI / MCP 接入…', () => openSettingsHub('mcp'), undefined],
      ['sep', undefined],
      ['历史记录…', () => openHistoryDialog(), undefined, hasDoc],
      ['快捷键…', () => openKeymapDialog(), undefined],
      ['命令面板', () => palette.open(), 'palette'],
    ] },
    { title: '帮助', items: [
      ['操作手册…', () => openHelp(), 'help'],
    ] },
    ];
  };
  let openDrop: HTMLDivElement | null = null;
  const closeDrop = (): void => { openDrop?.remove(); openDrop = null; bar.querySelectorAll('.menu-title').forEach((t) => t.classList.remove('open')); };
  const openMenu = (title: HTMLElement, menu: { title: string; items: Entry[] }): void => {
    closeDrop();
    closeContextMenu();
    const drop = document.createElement('div');
    drop.className = 'menu-drop';
    for (const [label, run, id, enabled] of menu.items) {
      if (label === 'sep') {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        drop.append(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.className = 'ctx-item';
      // evaluated at open time so the menu reflects the CURRENT document
      btn.disabled = enabled ? !enabled() : false;
      const name = document.createElement('span');
      name.textContent = label;
      btn.append(name);
      const hint = id ? hintOf(id) : '';
      if (hint) {
        const h = document.createElement('span');
        h.className = 'ctx-hint';
        h.textContent = hint;
        btn.append(h);
      }
      btn.addEventListener('click', () => { if (btn.disabled) return; closeDrop(); run?.(); });
      drop.append(btn);
    }
    document.body.append(drop);
    const r = title.getBoundingClientRect();
    drop.style.left = `${r.left}px`;
    drop.style.top = `${r.bottom}px`;
    title.classList.add('open');
    openDrop = drop;
    // keyboard navigation (audit ✗64): arrows walk the items, Enter runs,
    // Esc closes — the context menus already had this
    const entries = [...drop.querySelectorAll('.ctx-item')] as HTMLButtonElement[];
    let focusIdx = -1;
    const moveFocus = (delta: number): void => {
      for (const e of entries) e.classList.remove('focus');
      focusIdx = (focusIdx + delta + entries.length) % entries.length;
      entries[focusIdx].classList.add('focus');
      entries[focusIdx].focus();
    };
    drop.tabIndex = -1;
    drop.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') { ev.preventDefault(); moveFocus(1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(-1); }
      else if (ev.key === 'Escape') { ev.preventDefault(); closeDrop(); }
    });
  };
  for (const menu of menus()) {
    const title = document.createElement('span');
    title.className = 'menu-title';
    title.textContent = menu.title;
    title.addEventListener('click', () => {
      if (openDrop && title.classList.contains('open')) closeDrop();
      else openMenu(title, menus().find((m) => m.title === menu.title)!);
    });
    title.addEventListener('pointerenter', () => {
      if (openDrop && !title.classList.contains('open')) openMenu(title, menus().find((m) => m.title === menu.title)!);
    });
    bar.append(title);
  }
  window.addEventListener('pointerdown', (e) => {
    if (openDrop && !openDrop.contains(e.target as Node) && !bar.contains(e.target as Node)) closeDrop();
  }, { capture: true });
}

/** Canvas right-click (PS habit): selection/fill ops plus layer picking. */
function wireCanvasContextMenu(): void {
  const canvas = $('viewport') as HTMLCanvasElement;
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const actions = wireActionsCache!;
    const p = viewport.toDoc(e.offsetX, e.offsetY);
    const items: MenuItem[] = [];
    if (doc.activeLayer()) {
      items.push(
        { label: '填充前景色', hint: 'Alt+Backspace', run: actions.fillFg },
        { label: '填充背景色', hint: 'Ctrl+Delete', run: actions.fillBg },
      );
      if (selection?.active) items.push({ label: '清除选区像素', hint: 'Delete', run: () => actions.clearPixels() });
      items.push({ label: '', sep: true });
    }
    if (selection?.active) {
      items.push(
        { label: '取消选择', hint: 'Ctrl+D', run: actions.deselect },
        { label: '反选', hint: 'Ctrl+Shift+I', run: actions.invertSelection },
      );
      const sel = doc.activeLayer();
      if (sel && sel.kind === 'image' && !sel.isGroup) {
        items.push({ label: '选区 → 图层蒙版', run: () => {
          doc.applySelectionAsMask(sel.id, selection.mask!);
          selection.none();
          renderChrome();
        } });
      }
    } else {
      items.push(
        { label: '全选', hint: 'Ctrl+A', run: actions.selectAll },
        { label: '选择主体', run: actions.subjectSelect },
      );
    }
    items.push({ label: '', sep: true });
    items.push({ label: '选择此处的图层', run: () => actions.objectSelectAt(p.x, p.y) });
    items.push({ label: '剪贴到下层', run: () => document.getElementById('btn-clip')!.click() });
    showContextMenu(e.clientX, e.clientY, items);
  });
}

/** Options-bar numeric fields: scrub the slider (PS) or double-click the
 *  value to type an exact number. */
function wireScrubbableOptions(): void {
  const specs: Array<[string, string, number, number, number, (v: number) => void]> = [
    ['opt-size', 'opt-size-v', 1, 1, 800, (v) => { paintState.size = v; saveBrushPrefsNow(); }],
    ['opt-hardness', 'opt-hardness-v', 1, 0, 100, (v) => { paintState.hardness = v / 100; saveBrushPrefsNow(); }],
    ['opt-opacity', 'opt-opacity-v', 1, 1, 100, (v) => { paintState.opacity = v / 100; saveBrushPrefsNow(); }],
    ['opt-smoothing', 'opt-smoothing-v', 1, 0, 100, (v) => { paintState.smoothing = v / 100; saveBrushPrefsNow(); }],
    ['opt-flow', 'opt-flow-v', 1, 1, 100, (v) => { paintState.flow = v / 100; saveBrushPrefsNow(); }],
  ];
  for (const [inputId, valueId, step, min, max, apply] of specs) {
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    const value = document.getElementById(valueId);
    if (!input || !value) continue;
    makeScrubbable(input);
    value.addEventListener('dblclick', () => {
      const edit = document.createElement('input');
      edit.type = 'number';
      edit.min = String(min);
      edit.max = String(max);
      edit.value = input.value;
      edit.style.width = '56px';
      value.replaceWith(edit);
      edit.focus();
      edit.select();
      let done = false; // Enter commits, then blur fires again — once only
      const commit = (): void => {
        if (done) return;
        done = true;
        const v = Math.max(min, Math.min(max, Number(edit.value) || min));
        input.value = String(v);
        apply(v);
        edit.replaceWith(value);
      };
      edit.addEventListener('blur', commit);
      edit.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') commit();
        if (ev.key === 'Escape') edit.replaceWith(value);
        ev.stopPropagation();
      });
    });
  }
}

/** v2 笔刷选项：v2 是正常路径；勾掉后用兼容的旧版密度笔刷。
 * 这个选择持久化到 localStorage，旧项目和旧配方不受它影响。 */
function currentV2Extras(): Record<string, unknown> {
  return (paintState.v2Extras ?? {}) as Record<string, unknown>;
}

function wireV2BrushOptions(): void {
  syncBrushControlsFromState();
  const flow = document.getElementById('opt-flow') as HTMLInputElement | null;
  const flowV = document.getElementById('opt-flow-v');
  if (flow && flowV) {
    flow.addEventListener('input', () => {
      paintState.flow = Number(flow.value) / 100;
      flowV.textContent = `${flow.value}%`;
      saveBrushPrefsNow();
    });
  }
  const ps = document.getElementById('opt-pressure-size') as HTMLInputElement | null;
  if (ps) {
    ps.addEventListener('change', () => {
      // the 设置 dialog's size control seen from the options bar: on is pen
      // pressure; off is written as off — one setting, whichever way it is set
      paintState.v2Extras = { ...currentV2Extras(), sizeControl: ps.checked ? 'penPressure' : 'off' };
      saveBrushPrefsNow();
    });
  }
  const po = document.getElementById('opt-pressure-opacity') as HTMLInputElement | null;
  if (po) {
    po.addEventListener('change', () => {
      // the 设置 dialog's opacity control seen from the options bar: on is pen
      // pressure; off is written as off, which wins over a drawn curve
      paintState.v2Extras = { ...currentV2Extras(), opacityControl: po.checked ? 'penPressure' : 'off' };
      saveBrushPrefsNow();
    });
  }
  // the pressure buttons wait for a pen; a pen coming near the tablet counts.
  // Revealing them can add a line to the options bar and move the canvas, so a
  // pen whose first event is a press gets them when that gesture ends
  watchPenInput(window, (e) => afterThePress(window, e, () => syncPenButtons()));
  const settingsBtn = document.getElementById('opt-v2-settings');
  settingsBtn?.addEventListener('click', () => {
    void import('./v2-brush-dialog.js').then(({ openV2BrushDialog }) => {
      openV2BrushDialog(currentV2Extras(), {
        importedPresets: () => paintState.importedPresets,
        importAbr: async (file) => {
          const { parseAbr, mapToPresets } = await import('../../src/abr.js');
          const bytes = new Uint8Array(await file.arrayBuffer());
          const parsed = parseAbr(bytes);
          const { presets, warnings } = mapToPresets(parsed, file.name.replace(/\.abr$/i, ''));
          paintState.importedPresets.push(...presets);
          return { count: presets.length, warnings: warnings.length, fileVersion: parsed.version };
        },
        onClosed: (ex) => {
          paintState.v2Extras = ex as Record<string, unknown>;
          saveBrushPrefsNow();
          // the options bar's two pressure boxes follow the dialog's controls
          syncBrushControlsFromState();
        },
        onPreset: (brush) => {
          // 预设即规格基础：对话框把笔刷字段镜像进 extras 并刷新控件；这里
          // 只把尺寸同步进选项栏（PS 换笔刷即换尺寸）
          const size = (brush as { size?: number }).size;
          if (typeof size === 'number' && size > 0) {
            paintState.size = Math.round(size);
            const slider = document.getElementById('opt-size') as HTMLInputElement | null;
            const out = document.getElementById('opt-size-v');
            if (slider) slider.value = String(paintState.size);
            if (out) out.textContent = String(paintState.size);
            saveBrushPrefsNow();
          }
        },
      });
    });
  });
}


/** 打开项目后的崩溃 journal 恢复 (T21): 上次会话画进本项目、还没保存的 v2
 *  笔画记录经 wasm 逐条重放回图层（精确重放），每层一条撤销；或丢弃清空
 *  journal。恢复出的笔画重新进入会话记录和 journal——它们仍然没有保存。
 *  journal 在每次保存成功时清空，所以这里的记录只会是保存之后画的。 */
async function recoverJournal(dir: string): Promise<void> {
  const entry = journalRead(localStorage, dir);
  if (!entry) return;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>崩溃恢复</span><span class="dialog-actions"><button data-act="ok">恢复 ${entry.records.length} 笔</button><button data-act="cancel">丢弃</button></span></div>
    <div class="dialog-body"><p class="hint">发现上次会话未保存的 ${entry.records.length} 条笔画记录（${new Date(entry.ts).toLocaleString()}）。恢复会重放到对应图层，每个图层生成一条撤销。</p></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const close = (): void => wrap.remove();
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    journalClear(localStorage);
    close();
  });
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    close();
    void (async () => {
      const { v2SessionFor } = await import('./v2-brush.js');
      // only the engine's own records need the engine; the default brush's replay through the density brush
      const firstEngine = entry.records.find((rec) => rec.kind === undefined);
      if (firstEngine) {
        const first = firstEngine.target === 'mask' ? doc.getMaskRaster(firstEngine.layerId) : doc.getRaster(firstEngine.layerId);
        const probe = first ? v2SessionFor(first, firstEngine.target === 'mask') : null;
        if (!probe) {
          showToast('绘画引擎尚未就绪，记录保留，稍后再试');
          return;
        }
        probe.free();
      }
      // strokes on different layers — or a layer's pixels vs its mask — do not
      // read each other, so replaying per (layer, target) in record order is
      // the same picture
      const byTarget = new Map<string, { layerId: string; isMask: boolean; recs: typeof entry.records }>();
      for (const rec of entry.records) {
        const isMask = rec.target === 'mask';
        if (!(isMask ? doc.getMaskRaster(rec.layerId) : doc.getRaster(rec.layerId))) continue;
        const k = `${rec.layerId}\0${isMask ? 'm' : 'p'}`;
        const bucket = byTarget.get(k);
        if (bucket) bucket.recs.push(rec);
        else byTarget.set(k, { layerId: rec.layerId, isMask, recs: [rec] });
      }
      // what follows re-journals every recovered stroke as it is registered
      journalClear(localStorage);
      let applied = 0;
      for (const { layerId, isMask, recs } of byTarget.values()) {
        const store = (isMask ? doc.getMaskRaster(layerId) : doc.getRaster(layerId))!;
        const targetLayer = isMask ? doc.paintedMaskLayers.get(layerId) : doc.paintedLayer(layerId);
        const before = new Map<string, Uint8ClampedArray>();
        const after = new Map<string, Uint8ClampedArray>();
        const keys = new Set<string>();
        const seqs: number[] = [];
        for (const rec of recs) {
          if (rec.kind === 'density') {
            // the shared density brush replays it, and its commit gives the
            // tiles before and after (a stroke painted inside a selection
            // comes back whole: the selection is not in the record)
            const tiles = replayDensity(store, rec).commit();
            for (const key of tiles.keys) {
              if (!before.has(key)) before.set(key, tiles.before.get(key)!.slice());
              after.set(key, tiles.after.get(key)!.slice());
              keys.add(key);
              targetLayer?.dirtyTiles.add(key);
            }
            seqs.push(paint.registerStrokeRecord(layerId, rec));
            applied++;
            continue;
          }
          const session = v2SessionFor(store, isMask);
          if (!session) continue;
          try {
            // the record as the journal kept it — the brush, the points, and every condition the stroke was painted under.
            // A mask stroke always paints under lockAlpha over its normalized opaque gray plane.
            const record = copyEngineStroke(rec);
            const dmg = session.stroke(isMask ? { ...record, lockAlpha: true } : record);
            const src = isMask ? (() => { const b = session.bytes.slice(); maskPlane(b); return b; })() : session.bytes;
            const x0i = Math.max(0, Math.floor(dmg.x0 / 256));
            const y0i = Math.max(0, Math.floor(dmg.y0 / 256));
            const x1i = Math.floor(Math.min(store.width - 1, Math.max(dmg.x1 - 1, dmg.x0)) / 256);
            const y1i = Math.floor(Math.min(store.height - 1, Math.max(dmg.y1 - 1, dmg.y0)) / 256);
            for (let ty = y0i; ty <= y1i; ty++) {
              for (let tx = x0i; tx <= x1i; tx++) {
                const key = `${tx},${ty}`;
                if (!before.has(key)) before.set(key, store.tiles.get(key)?.slice() ?? new Uint8ClampedArray(256 * 256 * 4));
                const cols = Math.min(256, store.width - tx * 256);
                const rows = Math.min(256, store.height - ty * 256);
                const tile = new Uint8ClampedArray(256 * 256 * 4);
                for (let y = 0; y < rows; y++) {
                  const from = ((ty * 256 + y) * store.width + tx * 256) * 4;
                  for (let x = 0; x < cols; x++) {
                    tile[(y * 256 + x) * 4] = src[from + x * 4];
                    tile[(y * 256 + x) * 4 + 1] = src[from + x * 4 + 1];
                    tile[(y * 256 + x) * 4 + 2] = src[from + x * 4 + 2];
                    tile[(y * 256 + x) * 4 + 3] = src[from + x * 4 + 3];
                  }
                }
                store.tiles.set(key, tile);
                targetLayer?.dirtyTiles.add(key);
                after.set(key, tile);
                keys.add(key);
              }
            }
            // back into the session as the record it was — what the stroke was painted under included
            seqs.push(paint.registerStrokeRecord(layerId, record));
            applied++;
          } finally {
            session.free();
          }
        }
        if (keys.size) {
          doc.live.invalidateLayer(layerId);
          doc.pushPaintHistory(layerId, '崩溃恢复', before, after, [...keys], isMask, seqs);
        }
      }
      if (applied > 0) doc.recompose();
      else journalClear(localStorage);
      showToast(`已恢复 ${applied} 条笔画记录`);
    })().catch(showError);
  });
}

/** 视图 › 悬浮参考窗… (T15): the floating reference image with eyedropper.
 *  Workspace paths read through the dev fs jail when present. */
function openReferenceWindow(): void {
  void import('./reference-window.js').then(({ openReferenceWindow: open }) => {
    open({
      getFg: () => paintState.fg,
      setFg: (c) => {
        paintState.fg = c;
        const input = $('fg-color') as HTMLInputElement;
        input.value = `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
        paint.pushRecentPublic();
      },
      readWorkspaceFile: (rel) => {
        const dir = doc.dir;
        if (!dir) return Promise.resolve(null);
        return fetch(`/dev-api/read-file?path=${encodeURIComponent(`${dir}/${rel}`)}`)
          .then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : null))
          .catch(() => null);
      },
    });
  });
}

/** 视图 › 透视助手… (T13): one/two/three-point perspective — mode, horizon
 *  and the vanishing points as numbers; saved additive onto the manifest
 *  (a painting aid like guides, never rendered) and drawn as rays. The
 *  stroke snap reads it when 透视吸附 is on. */
function openPerspectiveDialog(): void {
  if (!doc.manifest) return;
  const cur = doc.manifest.perspective ?? { mode: 'two' as const, horizon: doc.manifest.canvas.height / 2, vanishingPoints: [{ x: doc.manifest.canvas.width * 0.25, y: doc.manifest.canvas.height / 2 }, { x: doc.manifest.canvas.width * 0.75, y: doc.manifest.canvas.height / 2 }] };
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>透视助手</span><span class="dialog-actions"><button data-act="ok">确定</button><button data-act="clear">清除</button><button data-act="cancel">取消</button></span></div>
    <div class="dialog-body">
      <label class="dlg-row"><span>模式</span><select id="pa-mode"><option value="one">一点透视</option><option value="two">两点透视</option><option value="three">三点透视</option></select></label>
      <label class="dlg-row"><span>视平线 y</span><input id="pa-horizon" type="number" step="1"></label>
      <div id="pa-vps"></div>
      <p class="hint">消失点在文档像素坐标；三点透视的第三个点可离地平线（天点/地点）。保存后叠加层画辅助射线，画笔可开 透视吸附。</p>
    </div>`;
  wrap.append(box);
  document.body.append(wrap);
  const modeSel = box.querySelector('#pa-mode') as HTMLSelectElement;
  const horizon = box.querySelector('#pa-horizon') as HTMLInputElement;
  const vpsBox = box.querySelector('#pa-vps') as HTMLElement;
  const value = (): PerspectiveAssist => ({
    mode: modeSel.value as PerspectiveAssist['mode'],
    horizon: Number(horizon.value) || 0,
    vanishingPoints: [...vpsBox.querySelectorAll('input[data-vp]')].map((el) => {
      const inp = el as HTMLInputElement;
      return { x: Number(inp.dataset.vx) || 0, y: Number(inp.dataset.vy) || 0 };
    }),
  });
  const renderVps = (): void => {
    const v = value();
    const need = v.mode === 'one' ? 1 : v.mode === 'two' ? 2 : 3;
    vpsBox.innerHTML = '';
    for (let i = 0; i < need; i++) {
      const vp = cur.vanishingPoints[i] ?? { x: doc.manifest!.canvas.width / 2, y: cur.horizon };
      const row = document.createElement('label');
      row.className = 'dlg-row';
      row.innerHTML = `<span>消失点 ${i + 1}</span><input data-vp data-vx="${vp.x}" data-vy="${vp.y}" value="x ${vp.x} · y ${vp.y}" style="flex:1">`;
      const inp = row.querySelector('input') as HTMLInputElement;
      const sync = (): void => {
        const m = inp.value.match(/x\s*(-?[\d.]+).*y\s*(-?[\d.]+)/i);
        if (m) {
          inp.dataset.vx = m[1];
          inp.dataset.vy = m[2];
        }
      };
      inp.addEventListener('input', sync);
      sync();
      vpsBox.append(row);
    }
  };
  modeSel.value = cur.mode;
  horizon.value = String(Math.round(cur.horizon));
  modeSel.addEventListener('change', renderVps);
  horizon.addEventListener('change', renderVps);
  renderVps();
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    const v = value();
    try {
      validatePerspective(v);
    } catch (e) {
      showError(e as Error);
      return;
    }
    doc.manifest!.perspective = v;
    doc.dirty = true;
    wrap.remove();
    renderChrome();
    viewport.draw();
  });
  box.querySelector('[data-act="clear"]')!.addEventListener('click', () => {
    delete doc.manifest!.perspective;
    doc.dirty = true;
    wrap.remove();
    renderChrome();
    viewport.draw();
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => wrap.remove());
}

/** 文件 › 导出笔画记录（v2, item 37 human→data): write this session's v2
 *  strokes as v13 replay records ({brush, points, seed, symmetry} per layer;
 *  a record carrying what it was painted under — the lock, the selection —
 *  makes it a v27 file, a mask record's v28, a canvas-grain record's v30,
 *  src/paint/stroke-context.ts) — the
 *  agent side can re-render them bit-identically through the strokePath op
 *  (the seed is pinned at stroke start). Caveat stated in the file: a
 *  replay assumes the layer's strokes re-apply over the same base raster
 *  (strokes-as-data), not over an arbitrary mid-history state. */
function exportStrokeRecords(): void {
  // this document only, and only strokes still on the canvas (an undone one
  // never returns: its history entry is gone the moment anything new lands)
  const projectDir = doc.dir ?? '';
  const mine = paintState.strokeRecords.filter((r) => r.dir === projectDir);
  const live = mine.filter((r) => !r.undone);
  const engine = engineRecordsOf(paintState).filter((r) => r.dir === projectDir && !r.undone);
  const undone = mine.filter((r) => r.undone).length;
  // the strokes other engines painted are records too, each with its own
  // replayer (src/paint/hand-strokes.ts): said out loud, so nobody reads this
  // file as the whole session — the correction revision carries them
  const others = handSummary(live.filter((r) => r.kind !== undefined));
  if (engine.length === 0) {
    showToast('本文档还没有可导出的笔画记录（用画笔画几笔）');
    return;
  }
  // a record that carries what it was painted under makes this v27, a mask
  // record v28, a canvas-grain record v30 (src/paint/stroke-context.ts)
  const json = JSON.stringify({
    format: 'compo-strokes',
    version: versionToCarry(13, ...engine) ?? 13,
    caveat: 'strokes replay over the layer base raster in recorded order (strokes-as-data)',
    strokes: engine.map((r) => ({
      layer: r.layerId, ...copyEngineStroke(r),
    })),
    ...(others.total ? { otherEngines: { note: 'strokes the paint engine did not paint — each kind replays through its own engine (src/paint/hand-strokes.ts); 提交修正… carries them', ...others } } : {}),
    ...(undone ? { undone: { note: 'strokes undone and never redone — not in this file', count: undone } } : {}),
  }, null, 2);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  void backend.exportFile('compo-strokes.json', `data:application/json;base64,${btoa(bin)}`);
  const missing = [others.total ? `${others.total} 笔经别的引擎（${others.tools.map((t) => `${handToolLabel(t.tool)} ${t.count}`).join('、')}）` : '', undone ? `${undone} 笔已撤销` : ''].filter(Boolean).join('，');
  showToast(`已导出 ${engine.length} 条笔画记录${missing ? `（另有${missing}，未含）` : ''}`, missing ? 6000 : 1600);
}

/** 文件 › 导出柔化记录 (v16, human→data): write this session's convolution
 *  drags as a ready-to-apply convStrokes ops file — the agent replays the
 *  artist's softening pass bit-identically through the same TS kernels
 *  (smudge carries its colour buffer dab-to-dab, so order is preserved). */
function exportConvRecords(): void {
  // this document only — the session store outlives a tab switch
  const records = convRecordsOf(paintState).filter((r) => r.dir === (doc.dir ?? '') && !r.undone);
  if (records.length === 0) {
    showToast('本会话还没有柔化记录（用模糊/涂抹/液化画几笔）');
    return;
  }
  const byLayer = new Map<string, typeof records>();
  for (const r of records) {
    const list = byLayer.get(r.layerId) ?? [];
    list.push(r);
    byLayer.set(r.layerId, list);
  }
  const ops = [...byLayer.entries()].map(([layer, list]) => ({
    op: 'convStrokes',
    id: layer,
    strokes: list.map((r) => ({ tool: r.tool, points: r.points, size: r.size, strength: r.strength })),
  }));
  const json = JSON.stringify({
    format: 'compo-conv',
    version: 16,
    caveat: 'records replay over the layer pixels in recorded order (convolution-as-data; smudge carries its colour buffer)',
    ops,
  }, null, 2);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  void backend.exportFile('compo-conv.json', `data:application/json;base64,${btoa(bin)}`);
  showToast(`已导出 ${records.length} 条柔化记录`);
}

function paletteCommands(): PaletteCommand[] {
  const actions = wireActionsCache!;
  return [
    { label: '打开项目 (Ctrl+O)', run: () => void actions.open() },
    { label: '保存 (Ctrl+S)', run: () => void actions.save() },
    { label: '导出 PNG/JPEG', run: () => void openExportDialog() },
    { label: '导入图像 / PSD', run: () => void importFiles() },
    { label: '新建图层 (Ctrl+N)', run: actions.addEmptyLayer },
    { label: '纯色图层…', run: () => openSolidColorDialog(doc, { fg: paintState.fg }) },
    { label: '色调分带…', run: () => openToneBandsDialog(toneDeps()) },
    { label: '顺着场铺笔触…', run: () => openFieldStrokesDialog(toneDeps()) },
    { label: '手绘肖像…', run: () => openPaintedPortraitDialog(toneDeps()) },
    { label: '面部绘画…', run: () => openFacePaintPanel(doc, convRecordsOf(paintState)) },
    { label: '复制图层 (Ctrl+J)', run: actions.duplicate },
    { label: '删除图层', run: actions.deleteLayer },
    { label: '成组', run: () => document.getElementById('btn-group')!.click() },
    { label: '解组', run: () => document.getElementById('btn-ungroup')!.click() },
    { label: '剪贴到下层', run: () => document.getElementById('btn-clip')!.click() },
    { label: '图层效果', run: () => document.getElementById('btn-fx')!.click() },
    { label: '在蒙版上绘画/像素绘画 (切换)', run: () => document.getElementById('btn-mask-paint')!.click() },
    { label: '拷贝 (Ctrl+C)', run: () => copyActivePixels() },
    { label: '剪切 (Ctrl+X)', run: () => cutActivePixels() },
    { label: '粘贴 (Ctrl+V)', run: () => void pasteClipboard() },
    { label: '羽化选区', run: actions.featherSelection },
    { label: '全选 (Ctrl+A)', run: actions.selectAll },
    { label: '取消选择 (Ctrl+D)', run: actions.deselect },
    { label: '反选 (Ctrl+Shift+I)', run: actions.invertSelection },
    { label: '填充前景色 (Alt+Backspace)', run: actions.fillFg },
    { label: '填充背景色 (Ctrl+Delete)', run: actions.fillBg },
    { label: '描边选区…（前景色）', run: () => {
      if (!selection?.active) { showError(new Error('先建立一个选区（选框/套索/魔棒）')); return; }
      void promptText('描边宽度（像素，居中于选区边界）', '3').then((v) => {
        const w = Number(v);
        if (v !== null && Number.isFinite(w) && w >= 1 && w <= 200) paint.strokeSelection(Math.round(w));
      });
    } },
    { label: '适配画布 (Ctrl+0)', run: actions.fit },
    { label: '100% 缩放 (Ctrl+1)', run: actions.zoom100 },
    { label: '撤销 (Ctrl+Z)', run: actions.undo },
    { label: '重做 (Ctrl+Shift+Z / Ctrl+Y)', run: actions.redo },
    { label: '标尺/参考线开关', run: () => rulers.toggle() },
    { label: '全屏 (F)', run: toggleFullscreen },
    { label: '翻转画布 · 水平', run: actions.flipCanvasH },
    { label: '翻转画布 · 垂直', run: actions.flipCanvasV },
    { label: '向下合并', run: actions.mergeDown },
    { label: '蒙版反相', run: actions.invertMask },
    { label: '拷贝合并 (Ctrl+Shift+C)', run: () => void actions.copyMerged() },
    { label: '扩展选区 4px', run: () => actions.expandSelection(4) },
    { label: '收缩选区 4px', run: () => actions.contractSelection(4) },
    { label: '多边形套索 (Shift+L)', run: actions.cycleLasso },
    { label: '羽化选区 4px', run: actions.featherSelection },
    { label: '羽化（边缘感知）…', run: () => {
      if (!selection?.active) return;
      void promptText('羽化半径（边缘处保持硬边）', '6').then((v) => {
        const r = Number(v);
        if (v === null || !Number.isFinite(r) || r < 1) return;
        const c = doc.composite;
        if (!c) return;
        const rgba = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        selection.guidedFeather(rgba, Math.round(r));
        renderChrome();
      });
    } },
    { label: '选区 → 图层蒙版', run: () => {
      const id = doc.activeLayerId;
      if (!id || !selection?.active) return;
      const layer = doc.layers.find((l) => l.id === id);
      if (!layer || layer.kind !== 'image' || layer.isGroup) return;
      doc.applySelectionAsMask(id, selection.mask!);
      selection.none();
      renderChrome();
    } },
    { label: '画布大小…', run: actions.openCanvasSize },
    { label: '图像大小…', run: actions.openImageSize },
    { label: '裁剪到选区', run: actions.cropToSelection },
    { label: '裁切透明像素 (Trim)', run: actions.trimCanvas },
    { label: '变换精确值…', run: () => tools.openExactValues() },
    { label: '历史记录…', run: () => openHistoryDialog() },
    { label: '项目卫生…', run: () => openHygieneDialog(doc, showToast) },
    { label: '提交修正…', run: () => openSubmitCorrection(reviewDeps()) },
    { label: '修订…', run: () => openRevisions(reviewDeps()) },
    { label: '审阅标记', run: () => openMarksPanel(reviewDeps()) },
    { label: '添加审阅标记', run: () => { armMark(); showToast('在画布上拖出一个区域，松手后写一句话（Esc 取消）', 4000); } },
    { label: '快捷键设置…', run: () => openKeymapDialog() },
    { label: '主体选择', run: actions.subjectSelect },
    { label: '移除主体（内容感知填充）', run: () => {
      // pixel ops need a paintable target — fall back to the topmost image
      // layer when the active layer is an adjustment/group
      const paintable = [...doc.layers].reverse().find((l) => l.kind === 'image' && !l.isGroup && l.imageFile);
      if (!paintable) return;
      doc.activeLayerId = paintable.id;
      void (async () => {
        actions.subjectSelect(); // ML path is async — wait for the selection
        for (let i = 0; i < 600 && !selection?.active; i++) await new Promise((r) => setTimeout(r, 50));
        if (selection?.active) {
          actions.contentAwareFill();
          selection.none();
          renderChrome();
        }
      })();
    } },
    { label: '网格 开/关', run: () => {
      viewport.gridEnabled = !viewport.gridEnabled;
      try { localStorage.setItem('compo.grid', JSON.stringify({ on: viewport.gridEnabled, spacing: viewport.gridSpacing })); } catch { /* best-effort */ }
      viewport.draw();
    } },
    { label: '网格间距…', run: () => {
      void promptText('网格间距（文档像素）', String(viewport.gridSpacing)).then((v) => {
        const n = Number(v);
        if (v !== null && Number.isFinite(n) && n >= 2 && n <= 1024) {
          viewport.gridSpacing = Math.round(n);
          viewport.gridEnabled = true;
          try { localStorage.setItem('compo.grid', JSON.stringify({ on: true, spacing: viewport.gridSpacing })); } catch { /* best-effort */ }
          viewport.draw();
        }
      });
    } },
    { label: '内容感知填充（需选区）', run: actions.contentAwareFill },
    { label: 'Camera Raw 调整…', run: () => openCameraRaw(doc, () => renderChrome()) },
    { label: '几何校正（活动图层）…', run: () => openGeometryDialog(doc, () => renderChrome()) },
    { label: '自动 Upright（检测透视，预填几何滑杆）…', run: () => {
      const layer = doc.activeLayer();
      const c = doc.composite;
      if (!layer || layer.kind !== 'image' || !c) return;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const found = detectUpright(d, c.width, c.height);
      openGeometryDialog(doc, () => renderChrome(), found);
    } },
    { label: '色彩范围…（按前景色）', run: () => openColorRangeDialog(doc, selection, paintState.fg, () => renderChrome()) },
    { label: '文字：按行着色…', run: () => {
      const layer = doc.activeLayer();
      if (layer?.text) openTextRunsDialog(doc, layer, () => renderChrome());
    } },
    { label: '直接滤镜…（烘进像素）', run: actions.openDirectFilter },
    { label: '自动色阶 (Ctrl+Shift+L)', run: actions.autoLevels },
    { label: '像素反相 (Ctrl+I)', run: actions.invertPixels },
    { label: '模糊画笔', run: () => actions.setPixelTool('blur') },
    { label: '颜色替换工具', run: () => actions.setPixelTool('color-replace') },
    { label: '背景橡皮擦（边缘感知）', run: () => actions.setPixelTool('background-eraser') },
    { label: '历史记录画笔（在历史记录面板选取源）', run: () => actions.setPixelTool('history') },
    { label: '艺术历史画笔（选项栏调容差）', run: () => actions.setPixelTool('history') },
    { label: '图案图章（选项栏选图案）', run: () => actions.setPixelTool('pattern-stamp') },
    { label: '路径选择（A 循环 整路径/锚点）', run: () => actions.setPixelTool('path-select') },
    { label: '涂抹工具', run: () => actions.setPixelTool('smudge') },
    { label: '斑点修复画笔（内容识别，Shift+J）', run: () => actions.setPixelTool('spot-heal') },
    { label: '液化（向前变形笔刷）', run: () => actions.setPixelTool('warp') },
    { label: '旋转视图 (R 拖动 · Esc 复位)', run: () => actions.setPixelTool('rotate-view') },
    { label: '视图旋转复位', run: actions.rotateViewReset },
    { label: '成组 (Ctrl+G)', run: actions.groupLayers },
    { label: '解组 (Ctrl+Shift+G)', run: actions.ungroupLayer },
    // live masks (v4): dynamic entries — one per eligible source layer
    ...liveMaskCommands(),
    ...getRecents().map((dir) => ({
      label: `打开最近：${dir.split(/[\\/]/).pop() ?? dir}`,
      run: () => void openProject(dir).catch(showError),
    })),
  ];
}

/** Live-mask palette entries for the active layer: one "mask by layer X"
 *  command per eligible pixel layer, plus a clear command when linked.
 *  Cycles are checked here the same way the ops path checks them. */
function liveMaskCommands(): PaletteCommand[] {
  const active = doc.layers.find((l) => l.id === doc.activeLayerId);
  if (!active || active.isGroup === true) return [];
  const out: PaletteCommand[] = [];
  const activeName = active.name ?? active.id;
  for (const cand of doc.layers) {
    if (cand.id === active.id || cand.kind !== 'image' || cand.isGroup === true) continue;
    const candName = cand.name ?? cand.id;
    out.push({
      label: `活蒙版：用 "${candName}" 作为 "${activeName}" 的蒙版`,
      run: () => {
        let cur = cand;
        for (let hop = 0; hop < 256; hop++) {
          if (cur.maskSourceId === active.id) {
            showError(new Error('会形成活蒙版循环——先取消链上的其他活蒙版。'));
            return;
          }
          const next = cur.maskSourceId ? doc.layers.find((l) => l.id === cur.maskSourceId) : undefined;
          if (!next) break;
          cur = next;
        }
        doc.withUndo('设置活蒙版', (m) => {
          const target = m.layers.find((l) => l.id === active.id)!;
          target.maskSourceId = cand.id;
          if (m.version < 4) m.version = 4;
        });
        doc.recompose();
        renderChrome();
      },
    });
  }
  if (active.maskSourceId) {
    out.push({
      label: `取消活蒙版（${activeName}）`,
      run: () => {
        doc.withUndo('取消活蒙版', (m) => {
          const target = m.layers.find((l) => l.id === active.id)!;
          delete target.maskSourceId;
        });
        doc.recompose();
        renderChrome();
      },
    });
  }
  return out;
}

let wireActionsCache: ShortcutActions | null = null;
const actionsRef = { get setMoveTool() { return wireActionsCache!.setMoveTool; }, get setPixelTool() { return wireActionsCache!.setPixelTool; }, get defaultColors() { return wireActionsCache!.defaultColors; }, get swapColors() { return wireActionsCache!.swapColors; }, get brushSizeStep() { return wireActionsCache!.brushSizeStep; }, get zoomStep() { return wireActionsCache!.zoomStep; } } as const;

function flip(axis: 'flipX' | 'flipY'): void {
  const layer = doc.activeLayer();
  if (!layer || !doc.manifest) return;
  if (layer.kind !== 'image' || !layer.imageFile) {
    status.tool.textContent = '翻转：当前图层没有可翻转的像素（调整层）——请选择图像图层';
    return;
  }
  doc.withUndo(axis === 'flipX' ? '水平翻转' : '垂直翻转', (m) => {
    const t = m.layers.find((l) => l.id === layer.id)!;
    if (!t.transform) {
      // unttransformed layers draw at natural size — pin that geometry so the
      // flip has an axis to mirror around (display is unchanged before the bit)
      const a = doc.assets.get(t.imageFile!);
      const w = a?.width ?? m.canvas.width;
      const h = a?.height ?? m.canvas.height;
      t.transform = { x: 0, y: 0, width: w, height: h };
    }
    t.transform![axis] = !t.transform![axis];
  });
}

async function boot(): Promise<void> {
  viewport = new Viewport($('viewport') as HTMLCanvasElement, doc, {
    onCursor: (x, y) => {
      status.pos.textContent = `${x}, ${y}`;
      infoMove(x, y);
    },
    onZoomChange: () => (status.zoom.textContent = `${Math.round(viewport.zoom * 100)}%`),
  });
  selection = new Selection(1, 1); // resized on open; PaintTools keeps this reference
  // the linked comparison and the grid heat draw over the composite; the
  // divider of a wipe is dragged on the canvas before the paint tools see it
  compare = new CompareView(doc, viewport);
  gridHeat = new GridHeat(viewport);
  viewport.compareDrawer = (ctx) => compare.draw(ctx);
  viewport.topDrawer = (ctx) => gridHeat.draw(ctx);
  $('viewport').addEventListener('pointerdown', (e) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (compare.grabDivider(e.clientX - rect.left, e.clientY - rect.top)) {
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
  tools = new Tools(doc, viewport, (t) => (status.tool.textContent = t), selection);
  panel = new LayersPanel(
    doc,
    (ids, gap) => void doc.duplicateLayers(ids, gap).catch(showError),
    deleteLayers,
    {
      openSolidEditor: (layerId) => openSolidColorDialog(doc, { layerId }),
      openRecipe: (layerId) => openRecipeDialog(recipeDeps(), layerId),
      addAdjustment: (kind) => {
        if (!doc.manifest) return;
        const id = (crypto.randomUUID instanceof Function ? crypto.randomUUID() : `${Date.now()}-a`).slice(0, 8);
        const label = adjustmentKindMenu().find((k) => k.kind === kind)?.label ?? kind;
        doc.withUndo('新建调整图层', (m) => {
          const index = m.layers.findIndex((l) => l.id === doc.activeLayerId);
          m.layers.splice(index + 1, 0, {
            id, name: `调整 — ${label}`, kind: 'adjustment',
            adjustment: defaultAdjustment(kind as never),
          });
        });
        doc.activeLayerId = id;
        doc.recompose();
        // PS opens the new adjustment's panel immediately; the double-click
        // convention alone hides the editor from first-time users. The
        // Camera Raw kind has no rows in the generic dialog: its panel opens
        // on the new layer
        const layer = doc.layers.find((l) => l.id === id);
        if (layer?.adjustment?.type === 'camera-raw') openCameraRaw(doc, () => renderChrome(), layer);
        else if (layer) openAdjustmentDialog(doc, layer, () => renderChrome());
      },
      groupLayers: () => groupSelectedLayers(),
      ungroupLayer: () => ungroupSelectedLayer(),
      mergeDown: () => wireActionsCache!.mergeDown(),
      toggleClip: () => {
        const active = doc.activeLayer();
        // adjustments clip just like image layers (PS: 调整层剪贴到下层是
        // 标准的局部调色工作流) — only groups are excluded
        if (!active || !doc.manifest || active.isGroup || (active.kind !== 'image' && active.kind !== 'adjustment' && active.kind !== 'solid')) return;
        // Photoshop's Option-click: clipped to the sibling directly below — that
        // layer, or the base it is clipped to (src/clip-stack.ts)
        const before = doc.snapshot();
        toggleClip(doc.manifest.layers, active.id);
        if (doc.snapshot() === before) doc.onStatusHint?.('下方没有可以剪贴到的图层');
        else doc.pushManifestHistory(before, '切换剪贴蒙版');
      },
      openEffects: () => {
        const active = doc.activeLayer();
        if (active && (active.kind === 'image' || active.kind === 'solid') && !active.isGroup) {
          openEffectsDialog(doc, active, () => renderChrome());
        }
      },
      toggleMaskTarget: () => {
        paint.paintTarget = paint.paintTarget === 'mask' ? 'pixels' : 'mask';
        if (tools) tools.moveMaskOnly = paint.paintTarget === 'mask';
        setToolUI(paint.tool);
        document.getElementById('btn-mask-paint')?.classList.toggle('active', paint.paintTarget === 'mask');
        status.tool.textContent = paint.paintTarget === 'mask' ? '蒙版绘制' : '像素绘制';
      },
      isMaskTarget: () => paint.paintTarget === 'mask',
      openTextEditor: (layerId) => {
        const layer = doc.layers.find((l) => l.id === layerId);
        if (layer?.text) {
          // open at the text's visual origin (use the layer transform origin)
          const t = layer.transform;
          textTool.open(t?.x ?? 32, t?.y ?? 32, layerId);
        }
      },
      openShapeEditor: (layerId) => {
        const layer = doc.layers.find((l) => l.id === layerId);
        if (layer?.shape) openShapeDialog(doc, layer, () => renderChrome());
      },
      selectionFromLayer: (layerId) => {
        // Ctrl+click thumbnail: layer alpha → selection (✗51)
        const m = doc.manifest;
        const rendered = doc.renderLayers([layerId]);
        if (!m || !rendered) return;
        const d = rendered.getContext('2d')!.getImageData(0, 0, rendered.width, rendered.height).data;
        const mask = new Uint8Array(m.canvas.width * m.canvas.height);
        for (let y = 0; y < m.canvas.height && y < rendered.height; y++) {
          for (let x = 0; x < m.canvas.width && x < rendered.width; x++) {
            mask[y * m.canvas.width + x] = d[(y * rendered.width + x) * 4 + 3] >= 8 ? 255 : 0;
          }
        }
        selection.combinePublic(mask, 0);
        renderChrome();
      },
      openAdjustment: (layerId) => {
        const layer = doc.layers.find((l) => l.id === layerId);
        if (!layer?.adjustment) return;
        // the Camera Raw kind opens its full panel (tables + sections), on
        // this layer — its values in, its values out, no other layer touched
        if (layer.adjustment.type === 'camera-raw') {
          openCameraRaw(doc, () => renderChrome(), layer);
          return;
        }
        openAdjustmentDialog(doc, layer, () => renderChrome());
      },
    },
  );
  // adjustment double-click opens its editor
  void adjustmentKindMenu;
  paint = new PaintTools(doc, selection, viewport, paintState, (t) => (status.tool.textContent = t));
  // the strokes are durable in the layer pixels the moment a save lands —
  // what the crash journal still holds would be replayed twice by a recovery
  doc.onSaved = () => journalClear(localStorage);
  // the data form follows the canvas: undoing a stroke's history entry marks
  // its record undone (the export and 提交修正 skip it) and takes it back out
  // of the crash journal; redoing puts both back
  // a stamp tool's drag is recorded with the entry its pointerUp pushes (the
  // paint state's registry is the one every route writes to)
  doc.recordHandStroke = (layerId, stroke) => paint.registerStrokeRecord(layerId, stroke);
  doc.onStrokeFlip = (seqs, dir) => {
    const projectDir = doc.dir ?? '';
    const of = (seq: number): SessionStrokeRecord | undefined => {
      for (let i = paintState.strokeRecords.length - 1; i >= 0; i--) {
        if (paintState.strokeRecords[i].seq === seq) return paintState.strokeRecords[i];
      }
      return undefined;
    };
    const tail: Array<{ layerId: string; seq: number }> = [];
    for (const seq of seqs) {
      const rec = of(seq);
      if (!rec) continue;
      tail.push({ layerId: rec.layerId, seq });
      if (dir === 'undo') rec.undone = true;
      else {
        delete rec.undone;
        // what can be replayed off the page goes back into the journal: the engine's record, or the density brush's
        const journaled = journalStrokeOf(rec.layerId, seq, strokeOf(rec));
        if (journaled) journalAppend(localStorage, projectDir, journaled);
      }
    }
    if (dir === 'undo') journalPopTail(localStorage, projectDir, tail);
  };
  // the per-tool session objects MUST exist before setToolUI — the options
  // bar reads replaceTool/patternStamp/historyBrush (the cold-boot
  // setToolUI used to run before these constructions and killed boot with
  // "Cannot set properties of undefined (setting 'mode')": static chrome
  // only, no welcome screen, no document, no __compo)
  textTool = new TextTool(doc, viewport, () => paintState.fg, () => renderChrome());
  cloneTools = new CloneTools(doc, viewport, selection, paintState);
  replaceTool = new ReplaceTool(doc, selection, paintState);
  historyBrush = new HistoryBrush(doc, selection, paintState);
  patternStamp = new PatternStamp(doc, selection, paintState);
  pathSelectTool = new PathSelectTool(doc, paint);
  historyBrush.onHint = (text) => { status.tool.textContent = text; };
  cloneTools.onHint = (text) => { status.tool.textContent = text; };
  // cold boot: options bar must match the default tool, not the HTML's last state
  setToolUI(paint.tool);
  drawOverlays();
  wireCanvas();
  wireDropImport();

  // Camera Raw measured tables (Photoshop-exact slider colors): fetch +
  // gunzip + reconstruct once at startup; a document already using them
  // recomposes when the tables land
  void (async () => {
    try {
      const res = await fetch('/assets/camera-raw-tables.gz');
      if (!res.ok) return;
      const { gzipInflate } = await import('../../src/zwrap.js');
      const { reconstructCrtTables, setCrtTables } = await import('../../src/crt.js');
      setCrtTables(reconstructCrtTables(await gzipInflate(new Uint8Array(await res.arrayBuffer()))));
      if (doc.manifest?.layers.some((l) => l.adjustment?.type === 'camera-raw')) doc.recompose();
    } catch { /* camera-raw layers refuse loudly when tables are missing */ }
  })();

  doc.onStatusHint = (text) => { status.tool.textContent = text; };
  navigator = new Navigator(doc, viewport, $('canvas-host'), () => renderChrome());
  rulers = new Rulers(doc, viewport, $('canvas-host'), () => renderChrome());
  // move/transform snapping includes guides + the editor grid (audit ✗68)
  tools.guideSource = (axis) => {
    const out: number[] = [];
    for (const g of rulers.allGuides()) out.push(g.position);
    if (viewport.gridEnabled && doc.manifest) {
      const extent = axis === 'x' ? doc.manifest.canvas.width : doc.manifest.canvas.height;
      for (let v = 0; v <= extent; v += viewport.gridSpacing) out.push(v);
    }
    return out;
  };
  palette = new CommandPalette(() => paletteCommands());
  // extend the viewport overlay with rulers + navigator refresh
  const prevDrawer = viewport.overlayDrawer;
  viewport.overlayDrawer = (ctx) => {
    prevDrawer?.(ctx);
    rulers.drawRulers(ctx);
    navigator.draw();
  };

  const actions = wireActions();

  $('btn-open').addEventListener('click', () => void actions.open());
  $('btn-save').addEventListener('click', () => void saveAndSync().catch(showError));
  $('btn-import').addEventListener('click', () => void importFiles().catch(showError));
  $('wc-new').addEventListener('click', () => { $('start-overlay').hidden = true; openNewDocDialog(); });
  $('wc-open').addEventListener('click', () => void actions.open());
  $('wc-import').addEventListener('click', () => void openImagesAsProject().catch(showError));
  $('btn-export').addEventListener('click', () => void openExportDialog().catch(showError));
  $('btn-cmyk').addEventListener('click', () => openCmykProofDialog(doc, backend, () => renderChrome()));
  $('btn-new-layer').addEventListener('click', () => void actions.addEmptyLayer());
  $('btn-feather').addEventListener('click', () => {
    // PS asks for the radius (audit ✗28) — prefill the last-used value
    void promptText('羽化半径（像素）', String(paintState.featherRadius)).then((v) => {
      const r = Number(v);
      if (v === null || !Number.isFinite(r) || r < 0) return;
      paintState.featherRadius = Math.round(r);
      actions.featherSelection();
    });
  });
  $('btn-flip-h').addEventListener('click', () => flip('flipX'));
  $('btn-flip-v').addEventListener('click', () => flip('flipY'));
  $('btn-fit').addEventListener('click', () => { viewport.fit(); renderChrome(); });
  // PS history panel (compact form): the status readout is the entry point
  $('st-history').addEventListener('click', () => openHistoryDialog());
  document.querySelectorAll<HTMLButtonElement>('#toolbar .tool').forEach((b) => {
    b.addEventListener('click', () => actions.setPixelTool(b.dataset.tool!));
  });
  document.querySelector('[data-tool="move"]')!.addEventListener('click', () => actions.setMoveTool());

  // 拾色器 (T15): the toolbar swatches open the HSV wheel picker — the
  // native color input stays as the value carrier
  const colorHooks = {
    recent: {
      get list(): string[] { return paintState.recentColors; },
      set list(v: string[]) { paintState.recentColors = v; },
      push(hex: string): void {
        const list = paintState.recentColors;
        const at = list.indexOf(hex);
        if (at === 0) return;
        if (at > 0) list.splice(at, 1);
        list.unshift(hex);
        if (list.length > 16) list.length = 16;
      },
    },
    swatches: {
      palettes(): Array<{ name: string; colors: string[] }> {
        return doc.manifest?.swatches ?? [];
      },
      addTo(name: string, hex: string): void {
        doc.withUndo('色板加色', (m) => {
          const pal = (m.swatches ??= []).find((p) => p.name === name);
          if (pal && !pal.colors.includes(hex)) pal.colors.push(hex);
        });
        renderChrome();
      },
      create(name: string, hex: string): void {
        doc.withUndo('新建调色盘', (m) => {
          (m.swatches ??= []).push({ name, colors: [hex] });
        });
        renderChrome();
      },
    },
  };
  const openPicker = (which: 'fg' | 'bg'): void => {
    void import('./color-panel.js').then(({ openColorPicker, rgbToHex, hexToRgb }) => {
      const cur = which === 'fg' ? paintState.fg : paintState.bg;
      openColorPicker(cur, colorHooks, (c) => {
        if (which === 'fg') paintState.fg = c;
        else paintState.bg = c;
        const input = $(which === 'fg' ? 'fg-color' : 'bg-color') as HTMLInputElement;
        input.value = rgbToHex(c);
        void rgbToHex;
        void hexToRgb;
      });
    });
  };
  const fg = $('fg-color') as HTMLInputElement;
  const bg = $('bg-color') as HTMLInputElement;
  bg.addEventListener('click', (e) => { e.preventDefault(); openPicker('bg'); });
  fg.addEventListener('input', () => (paintState.fg = hexToRgb(fg.value)));
  fg.addEventListener('click', (e) => { e.preventDefault(); openPicker('fg'); });
  bg.addEventListener('input', () => (paintState.bg = hexToRgb(bg.value)));

  const bindSlider = (id: string, out: string, apply: (v: number) => void, fmt: (v: number) => string = String): void => {
    const el = $(id) as HTMLInputElement;
    el.addEventListener('input', () => {
      apply(Number(el.value));
      $(out).textContent = fmt(Number(el.value));
    });
  };
  bindSlider('opt-size', 'opt-size-v', (v) => { paintState.size = v; saveBrushPrefsNow(); });
  bindSlider('opt-hardness', 'opt-hardness-v', (v) => { paintState.hardness = v / 100; saveBrushPrefsNow(); }, (v) => `${v}%`);
  bindSlider('opt-opacity', 'opt-opacity-v', (v) => { paintState.opacity = v / 100; saveBrushPrefsNow(); }, (v) => `${v}%`);
  bindSlider('opt-tolerance', 'opt-tolerance-v', (v) => (paintState.tolerance = v));
  ($('opt-wand-sample') as HTMLSelectElement).addEventListener('change', (e) => {
    paintState.wandSampleAll = (e.target as HTMLSelectElement).value === 'all';
  });
  bindSlider('opt-smoothing', 'opt-smoothing-v', (v) => { paintState.smoothing = v / 100; saveBrushPrefsNow(); }, (v) => `${v}%`);
  // 平滑模式（防抖三档）：无/缓动/拉线——v2 笔刷在引擎游走内部做平滑（确定性、
  // 可回放）；legacy TS 笔刷沿用采集时低通
  const smMode = document.getElementById('opt-smoothing-mode') as HTMLSelectElement | null;
  smMode?.addEventListener('change', () => {
    paintState.smoothingMode = smMode.value as 'off' | 'ease' | 'pulled' | 'oneEuro';
    saveBrushPrefsNow();
  });

  // 绘画对称（v2 笔刷：引擎按 pass 反射 + 联合合成；叠加层画轴线）
  const symSel = document.getElementById('opt-symmetry') as HTMLSelectElement | null;
  symSel?.addEventListener('change', () => {
    paintState.symmetryMode = symSel.value as typeof paintState.symmetryMode;
    viewport.draw();
  });

  // 透视吸附（采集时投影到最近消失点辅助线）
  const psnap = document.getElementById('opt-persp-snap') as HTMLInputElement | null;
  psnap?.addEventListener('change', () => {
    paintState.perspectiveSnap = psnap.checked;
  });

  // 油漆桶选项（T14）：连续/间隙闭合/扩展/所有图层取样（容差共用 wand 滑杆）
  const bc = document.getElementById('opt-bucket-contiguous') as HTMLInputElement | null;
  bc?.addEventListener('change', () => { paintState.bucketContiguous = bc.checked; });
  const bgap = document.getElementById('opt-bucket-gap') as HTMLInputElement | null;
  bgap?.addEventListener('change', () => { paintState.bucketGapClose = Math.min(16, Math.max(0, Number(bgap.value) || 0)); });
  const bexp = document.getElementById('opt-bucket-expand') as HTMLInputElement | null;
  bexp?.addEventListener('change', () => { paintState.bucketExpand = Math.min(16, Math.max(0, Number(bexp.value) || 0)); });
  const bsa = document.getElementById('opt-bucket-sampleall') as HTMLInputElement | null;
  bsa?.addEventListener('change', () => { paintState.bucketSampleAll = bsa.checked; });
  ($('opt-shape-fill') as HTMLInputElement).addEventListener('change', (e) => {
    paintState.shapeFill = (e.target as HTMLInputElement).checked;
  });
  ($('ps-path') as HTMLElement).addEventListener('click', () => { pathSelectTool.mode = 'path'; renderChrome(); });
  ($('ps-direct') as HTMLElement).addEventListener('click', () => { pathSelectTool.mode = 'direct'; renderChrome(); });
  ($('opt-history-mode') as HTMLSelectElement).addEventListener('change', (e) => {
    historyBrush.mode = (e.target as HTMLSelectElement).value as HistoryBrush['mode'];
  });
  ($('opt-history-tol') as HTMLInputElement).addEventListener('input', () => {
    // 艺术历史容差 — 0 keeps the plain history brush
    const el = $('opt-history-tol') as HTMLInputElement;
    historyBrush.tolerance = Number(el.value) / 100;
    ($('opt-history-tol-v') as HTMLElement).textContent = el.value;
  });
  ($('opt-pattern-file') as HTMLSelectElement).addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    patternStamp.pattern = v || null;
  });
  ($('opt-pattern-aligned') as HTMLInputElement).addEventListener('change', (e) => {
    patternStamp.aligned = (e.target as HTMLInputElement).checked;
  });
  ($('opt-pattern-mode') as HTMLSelectElement).addEventListener('change', (e) => {
    patternStamp.mode = (e.target as HTMLSelectElement).value as PatternStamp['mode'];
  });
  ($('opt-replace-mode') as HTMLSelectElement).addEventListener('change', (e) => {
    replaceTool.settings.mode = (e.target as HTMLSelectElement).value as ReplaceTool['settings']['mode'];
  });
  ($('opt-replace-sampling') as HTMLSelectElement).addEventListener('change', (e) => {
    // the shared panel serves both tools — write the active one's settings
    const v = (e.target as HTMLSelectElement).value;
    if (replaceTool.mode === 'erase') {
      replaceTool.eraseSettings.sampling = v as ReplaceTool['eraseSettings']['sampling'];
    } else {
      replaceTool.settings.sampling = v as ReplaceTool['settings']['sampling'];
    }
  });
  ($('opt-replace-limits') as HTMLSelectElement).addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (replaceTool.mode === 'erase') {
      replaceTool.eraseSettings.limits = v as ReplaceTool['eraseSettings']['limits'];
    } else {
      replaceTool.settings.limits = v as ReplaceTool['settings']['limits'];
    }
  });
  const repTol = $('opt-replace-tol') as HTMLInputElement;
  const repTolV = $('opt-replace-tol-v') as HTMLElement;
  repTol.addEventListener('input', () => {
    if (replaceTool.mode === 'erase') {
      replaceTool.eraseSettings.tolerance = Number(repTol.value) / 100;
    } else {
      replaceTool.settings.tolerance = Number(repTol.value) / 100;
    }
    repTolV.textContent = `${repTol.value}%`;
  });
  ($('opt-bg-erase-protect') as HTMLInputElement).addEventListener('change', (e) => {
    replaceTool.eraseSettings.protectForeground = (e.target as HTMLInputElement).checked;
  });
  ($('opt-spot-mode') as HTMLSelectElement).addEventListener('change', (e) => {
    cloneTools.spotMode = Number((e.target as HTMLSelectElement).value);
  });
  // layers panel: drag-resize + collapse (audit ✗63), persisted
  const setPanelW = (w: number): void => {
    const clamped = Math.max(190, Math.min(460, Math.round(w)));
    document.documentElement.style.setProperty('--panel-w', `${clamped}px`);
    try { localStorage.setItem('compo.panelW', String(clamped)); } catch { /* best-effort */ }
  };
  try {
    const saved = Number(localStorage.getItem('compo.panelW'));
    if (Number.isFinite(saved) && saved >= 190 && saved <= 460) setPanelW(saved);
    if (localStorage.getItem('compo.panelCollapsed') === '1') document.body.classList.add('layers-collapsed');
  } catch { /* best-effort */ }
  const resizer = $('panel-resize');
  let panelDrag: { startX: number; startW: number } | null = null;
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    panelDrag = { startX: e.clientX, startW: parseFloat(getComputedStyle(document.getElementById('layers-panel')!).width) };
  });
  resizer.addEventListener('pointermove', (e) => {
    if (panelDrag) setPanelW(panelDrag.startW - (e.clientX - panelDrag.startX));
  });
  resizer.addEventListener('pointerup', () => (panelDrag = null));
  $('btn-panel-collapse').addEventListener('click', () => {
    const collapsed = document.body.classList.toggle('layers-collapsed');
    try { localStorage.setItem('compo.panelCollapsed', collapsed ? '1' : '0'); } catch { /* best-effort */ }
    viewport.draw();
  });

  // gradient options (类型/反向 — audit ✗45's core)
  const gradStopsSel = $('opt-grad-stops') as HTMLSelectElement;
  const rebuildGradStops = (): void => {
    const v = gradStopsSel.value;
    if (v === 'fgbg') paintState.gradientStops = null;
    else if (v === 'fga0') paintState.gradientStops = [{ pos: 0, color: [...paintState.fg] as [number, number, number], alpha: 1 }, { pos: 1, color: [...paintState.fg] as [number, number, number], alpha: 0 }];
    else if (v.startsWith('b:')) {
      const p = GRADIENT_BUILTIN_STOPS.find((q) => q.name === v.slice(2));
      paintState.gradientStops = p ? p.stops.map((q) => ({ ...q })) : null;
    } else if (v.startsWith('c:')) {
      const p = loadGradientPresets().list.find((q) => q.name === v.slice(2));
      paintState.gradientStops = p ? p.stops.map((q) => ({ ...q })) : null;
    }
  };
  const fillGradStopsSel = (keep?: string): void => {
    const cur = keep ?? gradStopsSel.value ?? 'fgbg';
    gradStopsSel.replaceChildren(
      Object.assign(document.createElement('option'), { value: 'fgbg', textContent: '前景→背景' }),
      Object.assign(document.createElement('option'), { value: 'fga0', textContent: '前景→透明' }),
      ...GRADIENT_BUILTIN_STOPS.map((p) => Object.assign(document.createElement('option'), { value: `b:${p.name}`, textContent: p.name })),
      ...loadGradientPresets().list.map((p) => Object.assign(document.createElement('option'), { value: `c:${p.name}`, textContent: p.name })),
    );
    gradStopsSel.value = [...gradStopsSel.options].some((o) => o.value === cur) ? cur : 'fgbg';
    rebuildGradStops();
  };
  fillGradStopsSel('fgbg');
  gradStopsSel.addEventListener('change', rebuildGradStops);
  ($('opt-grad-edit') as HTMLButtonElement).addEventListener('click', () => {
    openGradStopsEditor(() => fillGradStopsSel(gradStopsSel.value));
  });
  ($('opt-grad-type') as HTMLSelectElement).addEventListener('change', (e) => {
    paintState.gradientType = (e.target as HTMLSelectElement).value as 'linear' | 'radial';
  });
  ($('opt-grad-rev') as HTMLInputElement).addEventListener('change', (e) => {
    paintState.gradientReverse = (e.target as HTMLInputElement).checked;
  });
  // PS 显示变换控件: display-only bounds on the active layer under move
  ($('opt-show-bounds') as HTMLInputElement).addEventListener('change', (e) => {
    moveShowBounds = (e.target as HTMLInputElement).checked;
    renderChrome();
  });
  // PS 自动选择 (off by default — the drag moves the ACTIVE layer, ✗49)
  ($('opt-auto-select') as HTMLInputElement).addEventListener('change', (e) => {
    tools.autoSelect = (e.target as HTMLInputElement).checked;
  });
  // transform options bar: live numeric editing + visible ✓/✗ (✗35)
  const tfApply = (key: 'x' | 'y' | 'width' | 'height' | 'rotation', raw: string): void => {
    const l = doc.activeLayer();
    const mask = tools.maskTransformTarget();
    const t = mask ?? l?.transform;
    const v = Number(raw);
    if (!t || !Number.isFinite(v) || (mask && key === 'rotation')) return;
    if (key === 'rotation') (t as { rotation?: number }).rotation = v;
    else t[key] = Math.round(v);
    doc.dirty = true;
    doc.recompose();
  };
  // An edit commits as its own undo step when the field is left (its change
  // event): it used to leave no entry, so Ctrl+Z walked past it. The step
  // opens at the transform's own when one is open — a gesture shares it —
  // and at the edit otherwise.
  let tfBefore: string | null = null;
  const tfCommit = (): void => {
    const before = tfBefore;
    tfBefore = null;
    if (before === null || doc.snapshot() === before) return;
    doc.pushManifestHistory(before, tools.maskTransformTarget() ? '变换蒙版' : '变换图层');
  };
  for (const [id, key] of [['tf-x', 'x'], ['tf-y', 'y'], ['tf-w', 'width'], ['tf-h', 'height'], ['tf-r', 'rotation']] as const) {
    const field = $(id) as HTMLInputElement;
    field.addEventListener('focus', () => { tfBefore = tools.stepBefore() ?? doc.snapshot(); });
    field.addEventListener('input', () => tfApply(key, field.value));
    field.addEventListener('change', tfCommit);
  }
  $('tf-ok').addEventListener('click', () => { tools.commitTransform(); actions.setMoveTool(); });
  $('tf-cancel').addEventListener('click', () => { tools.cancelTransform(); actions.setMoveTool(); });
  // zoom/hand options bar: the view quick buttons (PS zoom bar)
  $('view-zoom-in').addEventListener('click', () => actions.zoomStep(1.25));
  $('view-zoom-out').addEventListener('click', () => actions.zoomStep(0.8));
  $('view-100').addEventListener('click', () => actions.zoom100());
  $('view-fit').addEventListener('click', () => actions.fit());

  // line-shape stroke options
  const lineWIn = $('opt-line-w') as HTMLInputElement;
  const lineStyleSel = $('opt-line-style') as HTMLSelectElement;
  const lineCapSel = $('opt-line-cap') as HTMLSelectElement;
  lineWIn.addEventListener('input', () => { paintState.lineW = Math.max(1, Math.min(5000, Number(lineWIn.value) || 2)); });
  lineStyleSel.addEventListener('change', () => { paintState.lineStyle = lineStyleSel.value as 'solid' | 'dashed' | 'dotted'; });
  lineCapSel.addEventListener('change', () => { paintState.lineCap = lineCapSel.value as 'butt' | 'round' | 'square' });

  // 对齐边缘 (Align Edges): the next shape's — and, with one shape layer
  // selected, that layer's own, re-rendered in place as one undo step
  ($('opt-shape-align') as HTMLInputElement).addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    paintState.shapeAlign = on;
    const layer = soleShapeLayer();
    if (!layer || (layer.shape!.alignEdges === true) === on) return;
    shapeAlignBusy = true;
    void doc.setShapeAlignEdges(layer.id, on)
      .catch(showError)
      .finally(() => { shapeAlignBusy = false; renderChrome(); });
  });

  // pen path operation (PS 路径操作 / 合并形状)
  const penOpSel = $('opt-pen-op') as HTMLSelectElement;
  penOpSel.addEventListener('change', () => {
    paintState.penOp = penOpSel.value as typeof paintState.penOp;
  });

  // 路径面板 (v10): store the active shape's geometry as a named doc path,
  // load one as the selection, delete one
  ($('btn-path-save') as HTMLButtonElement).addEventListener('click', () => {
    const subs = doc.activeShapeAsDocSubpaths();
    if (!subs) {
      doc.onStatusHint?.('活动图层不是路径形状');
      return;
    }
    const l = doc.activeLayer();
    doc.addDocPath(subs, l?.name ? `${l.name} 路径` : undefined);
  });
  ($('btn-path-from-sel') as HTMLButtonElement).addEventListener('click', () => {
    const sel = selection;
    const m = doc.manifest;
    if (!sel?.active || !sel.mask || !m) {
      doc.onStatusHint?.('没有活动选区');
      return;
    }
    const subs = traceMaskToSubpaths(sel.mask, m.canvas.width, m.canvas.height);
    if (!subs.length) {
      doc.onStatusHint?.('选区太小，追踪不到轮廓');
      return;
    }
    doc.addDocPath(subs, `选区 ${doc.docPaths.length + 1}`);
  });
  ($('btn-path-stroke') as HTMLButtonElement).addEventListener('click', () => {
    const path = doc.docPaths.find((p) => p.id === activePathId);
    const layer = doc.activeLayer();
    if (!path) { doc.onStatusHint?.('先选中一条路径'); return; }
    if (!layer || layer.kind !== 'image' || layer.isGroup) { doc.onStatusHint?.('描边需要一个位图图层'); return; }
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.innerHTML = `<div class="dialog-head"><span>描边路径 — ${path.name}</span><span class="dialog-actions"><button data-act="ok">描边</button><button data-act="cancel">取消</button></span></div>
      <div class="dialog-body">
        <div class="dlg-row"><span>工具</span><select id="sp-tool"><option value="brush">画笔（前景色）</option><option value="eraser">橡皮</option><option value="powerstroke">PowerStroke（逐节点宽度）</option></select></div>
        <div class="dlg-row"><span>大小</span><input id="sp-size" type="number" min="1" max="5000" step="1" value="${Math.round(paintState.size)}" style="width:70px"> px</div>
        <div class="dlg-row" id="sp-width-row" style="display:none"><span>节点宽度</span><input id="sp-widths" style="flex:1" title="逗号分隔的 px 直径，按序循环应用到每条子路径的锚点（不足则重复末值）"><button id="sp-width-save" title="把节点宽度写入路径（保存，重描/重放都保留）">存入路径</button></div>
        <div class="dlg-row"><span>硬度</span><input id="sp-hard" type="number" min="0" max="100" step="1" value="${Math.round(paintState.hardness * 100)}" style="width:70px"> %</div>
        <div class="dlg-row"><span>不透明度</span><input id="sp-op" type="number" min="1" max="100" step="1" value="${Math.round(paintState.opacity * 100)}" style="width:70px"> %</div>
      </div>`;
    wrap.append(box);
    document.body.append(wrap);
    const close = (): void => wrap.remove();
    box.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
    const toolSel = box.querySelector('#sp-tool') as HTMLSelectElement;
    const widthRow = box.querySelector('#sp-width-row') as HTMLElement;
    const widthHint = box.querySelector('#sp-width-hint') as HTMLElement;
    toolSel.addEventListener('change', () => {
      const ps = toolSel.value === 'powerstroke';
      widthRow.style.display = ps ? 'flex' : 'none';
      widthHint.style.display = ps ? 'block' : 'none';
    });
    (box.querySelector('#sp-width-save') as HTMLButtonElement).addEventListener('click', () => {
      const widths = ((box.querySelector('#sp-widths') as HTMLInputElement).value || '').split(/[,，\s]+/).map(Number).filter((q) => Number.isFinite(q) && q > 0);
      if (!widths.length) { doc.onStatusHint?.('先填节点宽度'); return; }
      doc.withUndo('路径节点宽度', (m) => {
        const p = m.paths?.find((q) => q.id === path.id);
        if (!p) return;
        p.subpaths.forEach((sp) => sp.points.forEach((a, k) => {
          a.width = widths[Math.min(widths.length - 1, k % widths.length)];
        }));
      });
      doc.onStatusHint?.('节点宽度已存入路径');
    });
    box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
      const mode = (box.querySelector('#sp-tool') as HTMLSelectElement).value;
      const size = Math.max(1, Number((box.querySelector('#sp-size') as HTMLInputElement).value) || 8);
      const hardness = Math.min(1, Math.max(0, (Number((box.querySelector('#sp-hard') as HTMLInputElement).value) || 65) / 100));
      const opacity = Math.min(1, Math.max(0.01, (Number((box.querySelector('#sp-op') as HTMLInputElement).value) || 100) / 100));
      close();
      if (mode === 'powerstroke') {
        // widths saved into the path ride first; else the list box (pad to
        // the anchor count by repeating the last value — the cyclic map)
        const saved = path.subpaths.some((sp) => sp.points.some((a) => a.width !== undefined));
        const widths = saved
          ? []
          : ((box.querySelector('#sp-widths') as HTMLInputElement).value || '').split(/[,，\s]+/).map(Number).filter((q) => Number.isFinite(q) && q > 0);
        const polys = path.subpaths.map((sp) => sp.points.map((a) => ({ x: a.x, y: a.y, ...(a.width !== undefined ? { width: a.width } : {}) })));
        const ok = paint.strokeDocPathWidths(layer.id, polys, {
          widths: widths.length ? widths : [size],
          size,
          opacity,
          color: paintState.fg,
        });
        doc.onStatusHint?.(ok ? '描边路径（PowerStroke）' : '描边没有落到像素上');
        return;
      }
      const eraser = mode === 'eraser';
      const polys = path.subpaths.map((s) => flattenPathAnchors(s.points).map((q) => ({ x: q.x, y: q.y })));
      const ok = paint.strokeDocPath(layer.id, polys, { eraser, size, hardness, opacity, color: paintState.fg });
      doc.onStatusHint?.(ok ? (eraser ? '描边路径（橡皮）' : '描边路径') : '描边没有落到像素上');
    });
    (box.querySelector('#sp-size') as HTMLInputElement).focus();
  });
  ($('btn-path-select') as HTMLButtonElement).addEventListener('click', () => {
    if (!activePathId) return;
    const cov = doc.pathCoverageDoc(activePathId);
    if (!cov) return;
    selection?.combinePublic(cov, 0);
    renderChrome();
  });
  ($('btn-path-del') as HTMLButtonElement).addEventListener('click', () => {
    if (activePathId) doc.deleteDocPath(activePathId);
  });
  // 按交点擦除 (T16)：武装一次画布点击（画笔大小的一半为半径），Esc 取消
  ($('btn-path-erase') as HTMLButtonElement).addEventListener('click', () => {
    if (!activePathId) { doc.onStatusHint?.('先选中一条路径'); return; }
    paint.pathEraseArm = activePathId;
    doc.onStatusHint?.('按交点擦除：点画布执行（半径=画笔大小一半）· Esc 取消');
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && paint.pathEraseArm) {
      paint.pathEraseArm = null;
      doc.onStatusHint?.('按交点擦除已取消');
    }
    // a mark waiting to be dragged out is cancelled the same way
    if (e.key === 'Escape' && markArmed()) {
      disarmMark();
      viewport.draw();
      doc.onStatusHint?.('审阅标记已取消');
    }
  });

  // crop ratios: 自由/画布/预设/自定义(w:h)
  const cropSel = $('opt-crop-ratio') as HTMLSelectElement;
  cropSel.addEventListener('change', () => {
    const v = cropSel.value;
    if (v === 'custom') {
      void promptText('自定义裁剪比例 — 宽:高', '16:9').then((r) => {
        if (r === null) { cropSel.value = ''; paintState.cropRatio = null; return; }
        const parts = r.split(/[^0-9.]+/).filter(Boolean).map(Number);
        if (parts.length >= 2 && parts[0] > 0 && parts[1] > 0) {
          paintState.cropRatio = parts[0] / parts[1];
          // reflect the resolved ratio (no matching option — keep 自定义 selected)
          return;
        }
        cropSel.value = '';
        paintState.cropRatio = null;
      });
      return;
    }
    paintState.cropRatio = v === '' ? null
      : v === 'canvas' ? (doc.manifest ? doc.manifest.canvas.width / doc.manifest.canvas.height : null)
      : Number(v);
  });

  // Align & Distribute (a port of Compositor's LayerAlign, MIT): one button,
  // a panel of kinds — moves stop nothing, a move in progress commits first
  const alignPopover = (): void => {
    const selBox = (() => {
      if (!selection?.active || !selection.mask) return null;
      const W = selection.width, H = selection.height, m = selection.mask;
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (m[y * W + x] >= 128) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
      return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    })();
    const n = doc.selectionIds().length;
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    wrap.style.background = 'rgba(0,0,0,0.25)';
    const box = document.createElement('div');
    box.className = 'dialog';
    box.style.maxWidth = '360px';
    const kinds: Array<[string, string, () => void, boolean]> = [
      ['⇤', '左对齐', () => doc.alignLayers('left', selBox), n >= 1],
      ['↔', '水平居中', () => doc.alignLayers('hcenter', selBox), n >= 1],
      ['⇥', '右对齐', () => doc.alignLayers('right', selBox), n >= 1],
      ['⇧', '顶对齐', () => doc.alignLayers('top', selBox), n >= 1],
      ['↕', '垂直居中', () => doc.alignLayers('vcenter', selBox), n >= 1],
      ['⇩', '底对齐', () => doc.alignLayers('bottom', selBox), n >= 1],
      ['⁝⁞⁝', '水平分布（中心）', () => doc.distributeLayers('hcenters'), n > 2],
      ['⁞⁝⁞', '垂直分布（中心）', () => doc.distributeLayers('vcenters'), n > 2],
      ['▤', '水平分布（等间距）', () => doc.distributeLayers('hspacing'), n > 2],
      ['▥', '垂直分布（等间距）', () => doc.distributeLayers('vspacing'), n > 2],
    ];
    box.innerHTML = '<div class="dialog-head"><span>对齐与分布</span><span class="dialog-actions"><button data-act="cancel">关闭</button></span></div><div class="dialog-body"><div class="align-grid"></div><p class="hint">对齐目标：选区 → 单个图层时画布 → 否则所选整体的包围盒。分布需 ≥3 项。</p></div>';
    const grid = box.querySelector('.align-grid') as HTMLElement;
    for (const [icon, label, run, enabled] of kinds) {
      const b = document.createElement('button');
      b.className = 'align-cell';
      b.title = label;
      b.innerHTML = `<span class="ic">${icon}</span><span class="lb">${label}</span>`;
      if (!enabled) b.disabled = true;
      b.addEventListener('click', () => { run(); wrap.remove(); renderChrome(); });
      grid.append(b);
    }
    box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => wrap.remove());
    wrap.append(box);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) wrap.remove(); });
    document.body.append(wrap);
  };
  ($('btn-align-layers') as HTMLElement).addEventListener('click', alignPopover);

  // text options bar: feeds the type tool's session (new text picks the
  // values up; an open session applies them live via applyOptions)
  const wireTextOptions = (): void => {
    const fontSel = $('opt-text-font') as HTMLSelectElement;
    const sizeIn = $('opt-text-size') as HTMLInputElement;
    const colorIn = $('opt-text-color') as HTMLInputElement;
    const alignBtns = ['l', 'c', 'r'].map((k) => $(`opt-align-${k}`) as HTMLButtonElement);
    const linehIn = $('opt-lineh') as HTMLInputElement;
    const spacingIn = $('opt-spacing') as HTMLInputElement;
    const boldBtn = $('opt-bold') as HTMLButtonElement;
    const italicBtn = $('opt-italic') as HTMLButtonElement;
    const vertBtn = $('opt-vertical') as HTMLButtonElement;
    // per-control dispatch: a change carries ONLY its own field — the type
    // tool styles a live selection from these calls, so a leading tweak must
    // not re-send colour/font/size onto the selected characters
    fontSel.addEventListener('change', () => textTool.applyOptions({ font: fontSel.value }));
    // system fonts (audit ✗66): Chromium's Local Font Access API enumerates
    // every installed font on first dropdown open (needs the user gesture);
    // failure quietly keeps the built-in nine
    let sysFontsLoaded = false;
    fontSel.addEventListener('pointerdown', () => {
      if (sysFontsLoaded) return;
      const q = (window as unknown as { queryLocalFonts?: () => Promise<Array<{ family: string }>> }).queryLocalFonts;
      if (!q) return;
      q().then((fonts) => {
        const families = [...new Set(fonts.map((f) => f.family))].sort((a, b) => a.localeCompare(b, 'zh'));
        if (!families.length) return;
        sysFontsLoaded = true;
        const have = new Set([...fontSel.options].map((o) => o.textContent));
        for (const fam of families) {
          if (have.has(fam)) continue;
          const opt = document.createElement('option');
          opt.value = fam.includes(' ') ? `"${fam}"` : fam;
          opt.textContent = fam;
          opt.style.fontFamily = opt.value;
          fontSel.append(opt);
        }
      }).catch(() => { /* permission denied → built-in list stays */ });
    });
    sizeIn.addEventListener('input', () => textTool.applyOptions({ size: Number(sizeIn.value) || 48 }));
    colorIn.addEventListener('input', () => textTool.applyOptions({ color: hexToRgb(colorIn.value) }));
    linehIn.addEventListener('input', () => textTool.applyOptions({ lineHeight: Number(linehIn.value) || 1.25 }));
    spacingIn.addEventListener('input', () => textTool.applyOptions({ letterSpacing: Number(spacingIn.value) || 0 }));
    alignBtns.forEach((btn, i) => btn.addEventListener('click', () => {
      alignBtns.forEach((b) => b.classList.toggle('active', b === btn));
      textTool.applyOptions({ align: (['left', 'center', 'right'] as const)[i] });
    }));
    boldBtn.addEventListener('click', () => {
      const on = !boldBtn.classList.contains('active');
      boldBtn.classList.toggle('active', on);
      textTool.applyOptions({ bold: on });
    });
    italicBtn.addEventListener('click', () => {
      const on = !italicBtn.classList.contains('active');
      italicBtn.classList.toggle('active', on);
      textTool.applyOptions({ italic: on });
    });
    const underlineBtn = $('opt-underline') as HTMLButtonElement;
    underlineBtn.addEventListener('click', () => {
      const on = !underlineBtn.classList.contains('active');
      underlineBtn.classList.toggle('active', on);
      textTool.applyOptions({ underline: on });
    });
    const strikeBtn = $('opt-strike') as HTMLButtonElement;
    strikeBtn.addEventListener('click', () => {
      const on = !strikeBtn.classList.contains('active');
      strikeBtn.classList.toggle('active', on);
      textTool.applyOptions({ strike: on });
    });
    ($('opt-warp') as HTMLButtonElement).addEventListener('click', () => openTextWarpDialog());
    vertBtn.addEventListener('click', () => {
      const on = !vertBtn.classList.contains('active');
      vertBtn.classList.toggle('active', on);
      textTool.applyOptions({ direction: on ? 'vertical' : 'horizontal' });
    });
    // re-editing seeds the session from the spec — reflect it into the bar
    (window as unknown as Record<string, unknown>).__syncTextBar = (): void => {
      const st = textTool.sessionStyle;
      if (st.font && [...fontSel.options].some((o) => o.value === st.font)) fontSel.value = st.font;
      if (st.size) sizeIn.value = String(st.size);
      if (st.color) colorIn.value = `#${st.color.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
      const ai = st.align ? ['left', 'center', 'right'].indexOf(st.align) : 0;
      alignBtns.forEach((b, i) => b.classList.toggle('active', i === ai));
      if (st.lineHeight) linehIn.value = String(st.lineHeight);
      if (st.letterSpacing !== null && st.letterSpacing !== undefined) spacingIn.value = String(st.letterSpacing);
      boldBtn.classList.toggle('active', st.bold === true);
      italicBtn.classList.toggle('active', st.italic === true);
      vertBtn.classList.toggle('active', st.direction === 'vertical');
    };
  };
  wireTextOptions();

  wireActionsCache = actions;
  wireShortcuts(doc, viewport, tools, actions, pathSelectTool, () => renderChrome());
  // remappable bindings (设置 > 快捷键) take priority over the defaults
  window.addEventListener('keydown', (e) => {
    if (isTypingTarget(e)) return;
    const id = keymap.match(e);
    if (!id) return;
    const a = wireActionsCache!;
    const consumed = (() => {
      switch (id) {
        case 'open': return (e.preventDefault(), true);
        case 'toolMove': return (actionsRef!.setMoveTool(), true);
        case 'toolBrush': return (actionsRef!.setPixelTool('brush'), true);
        case 'toolEraser': return (actionsRef!.setPixelTool('eraser'), true);
        case 'toolPatternStamp': {
          // Shift+S cycles the stamp family: clone ↔ pattern stamp (PS keeps
          // both under S)
          const next = paint.tool === 'clone' ? 'pattern-stamp' : paint.tool === 'pattern-stamp' ? 'clone' : 'pattern-stamp';
          return (actionsRef!.setPixelTool(next), true);
        }
        case 'toolBackgroundEraser': {
          // Shift+E cycles eraser ↔ background-eraser (PS's eraser family)
          const next = paint.tool === 'eraser' ? 'background-eraser' : paint.tool === 'background-eraser' ? 'eraser' : 'background-eraser';
          return (actionsRef!.setPixelTool(next), true);
        }
        case 'toolMarquee': return (actionsRef!.setPixelTool('marquee'), true);
        case 'toolEllipseMarquee': {
          // PS family cycling (audit ✗70): Shift+M toggles marquee ↔ ellipse
          const next = paint.tool === 'marquee' ? 'ellipse-marquee' : paint.tool === 'ellipse-marquee' ? 'marquee' : 'ellipse-marquee';
          return (actionsRef!.setPixelTool(next), true);
        }
        case 'toolLasso': return (actionsRef!.setPixelTool('lasso'), true);
        case 'toolPolyLasso': {
          // Shift+L toggles lasso ↔ poly-lasso (audit ✗70)
          const next = paint.tool === 'lasso' ? 'poly-lasso' : paint.tool === 'poly-lasso' ? 'lasso' : 'poly-lasso';
          return (actionsRef!.setPixelTool(next), true);
        }
        case 'toolWand': return (actionsRef!.setPixelTool('wand'), true);
        case 'quickMask': return (paint.toggleQuickMask(), true);
        case 'toolGradient': return (actionsRef!.setPixelTool('gradient'), true);
        case 'toolShapeRect': return (actionsRef!.setPixelTool('shape-rect'), true);
        case 'toolShapeRoundrect': {
          // Shift+U cycles rect → roundrect → ellipse → line (audit ✗70)
          const fam = ['shape-rect', 'shape-roundrect', 'shape-ellipse', 'shape-line'];
          const next = fam[(fam.indexOf(paint.tool) + 1) % fam.length] ?? 'shape-roundrect';
          return (actionsRef!.setPixelTool(next), true);
        }
        case 'toolPen': return (actionsRef!.setPixelTool('pen'), true);
        case 'toolType': return (actionsRef!.setPixelTool('type'), true);
        case 'toolClone': return (actionsRef!.setPixelTool('clone'), true);
        case 'toolHeal': return (actionsRef!.setPixelTool('heal'), true);
        case 'toolSpotHeal': return (actionsRef!.setPixelTool('spot-heal'), true);
        case 'toolWarp': return (actionsRef!.setPixelTool('warp'), true);
        case 'toolBlur': {
          // Shift+B cycles 模糊 ↔ 颜色替换 (PS's brush-family cycling)
          const next = paint.tool === 'blur' ? 'color-replace' : paint.tool === 'color-replace' ? 'blur' : 'blur';
          return (actionsRef!.setPixelTool(next), true);
        }
        case 'toolColorReplace': return (actionsRef!.setPixelTool('color-replace'), true);
        case 'toolHistory': return (actionsRef!.setPixelTool('history'), true);
        case 'toolPathSelect': {
          // A cycles 路径选择 ↔ 直接选择 (PS's two arrows, one key)
          const next = pathSelectTool.mode === 'path' ? 'direct' : 'path';
          pathSelectTool.mode = next;
          actionsRef!.setPixelTool('path-select');
          return true;
        }
        case 'toolDodge': {
          // PS: O cycles 减淡 → 加深 → 海绵 (✗15/✗70 family cycling)
          const fam = ['dodge', 'burn', 'sponge'];
          const next = fam[(fam.indexOf(paint.tool) + 1) % fam.length] ?? 'dodge';
          return (actionsRef!.setPixelTool(next), true);
        }
        case 'toolBurn': return (actionsRef!.setPixelTool('burn'), true);
        case 'toolSmudge': return (actionsRef!.setPixelTool('smudge'), true);
        case 'copy': return (e.preventDefault(), copyActivePixels(), true);
        case 'cut': return (e.preventDefault(), cutActivePixels(), true);
        case 'paste': return (e.preventDefault(), void pasteClipboard(), true);
        case 'closeTab': return (e.preventDefault(), wireActionsCache!.closeActiveTab(), true);
        case 'nudgeLeft': case 'nudgeLeft10': return (e.preventDefault(), nudgeActive(-1, 0, e.shiftKey, e.altKey), true);
        case 'nudgeRight': case 'nudgeRight10': return (e.preventDefault(), nudgeActive(1, 0, e.shiftKey, e.altKey), true);
        case 'nudgeUp': case 'nudgeUp10': return (e.preventDefault(), nudgeActive(0, -1, e.shiftKey, e.altKey), true);
        case 'nudgeDown': case 'nudgeDown10': return (e.preventDefault(), nudgeActive(0, 1, e.shiftKey, e.altKey), true);
        case 'colorsDefault': return (actionsRef!.defaultColors(), true);
        case 'colorsSwap': return (actionsRef!.swapColors(), true);
        case 'brushSmaller': return (actionsRef!.brushSizeStep(1 / 1.25), true);
        case 'brushBigger': return (actionsRef!.brushSizeStep(1.25), true);
        case 'brushSofter': return (wireActionsCache!.brushHardnessStep(-0.05), true);
        case 'brushHarder': return (wireActionsCache!.brushHardnessStep(0.05), true);
        case 'toolEyedropper': return (actionsRef!.setPixelTool('eyedropper'), true);
        case 'toolHand': return (actionsRef!.setPixelTool('hand'), true);
        case 'toolZoom': return (actionsRef!.setPixelTool('zoom'), true);
        case 'toolCrop': return (actionsRef!.setPixelTool('crop'), true);
        case 'palette': return (palette.open(), true);
        case 'settings': return (openSettingsHub(), true);
        case 'newDoc': return (void openNewDocDialog(), true);
        case 'clearPixels': return (wireActionsCache!.clearPixels(), true);
        case 'zoomIn': return (actionsRef!.zoomStep(1.25), true);
        case 'zoomOut': return (actionsRef!.zoomStep(0.8), true);
        case 'save': return (e.preventDefault(), void a.save(), true);
        case 'saveAs': return (e.preventDefault(), void a.saveAs(), true);
        case 'undo': return (a.undo(), true);
        case 'redo': return (a.redo(), true);
        case 'duplicate': return (a.duplicate(), true);
        case 'deleteLayer': return (a.deleteLayer(), true);
        case 'transform': return (a.enterTransform(), true);
        case 'fit': return (a.fit(), true);
        case 'zoom100': return (a.zoom100(), true);
        case 'selectAll': return (a.selectAll(), true);
        case 'deselect': return (a.deselect(), true);
        case 'invertSelection': return (a.invertSelection(), true);
        case 'addLayer': return (void a.addEmptyLayer(), true);
        case 'copyMerged': return (e.preventDefault(), void a.copyMerged(), true);
        case 'mergeDown': return (a.mergeDown(), true);
        case 'groupLayers': return (a.groupLayers(), true);
        case 'ungroupLayers': return (a.ungroupLayer(), true);
        case 'invertPixels': return (a.invertPixels(), true);
        case 'autoLevels': return (a.autoLevels(), true);
        case 'directFilter': return (a.openDirectFilter(), true);
        default: return false;
      }
    })();
    void consumed;
  });
  window.addEventListener('keydown', (e) => {
    if (isTypingTargetEvent(e)) return;
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
      // PS: Tab hides all chrome, Shift+Tab only the right panels
      e.preventDefault();
      const app = document.getElementById('app')!;
      if (e.shiftKey) app.classList.toggle('zen-right');
      else app.classList.toggle('zen');
      app.classList.remove(e.shiftKey ? 'zen' : 'zen-right');
      viewport.draw();
      return;
    }
    if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.altKey && !paint.painting) {
      e.preventDefault();
      cycleScreenMode();
      return;
    }
    if (paint.tool === 'crop') {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        if (e.key === 'Escape') paint.cancelCrop();
        else paint.applyCrop();
        selection?.none();
        renderChrome();
        return;
      }
    }
    if (paint.tool === 'pen') {
      // PS pen: Enter closes the path into a shape layer, Esc discards it
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        if (e.key === 'Escape') paint.penCancel();
        else paint.penCommit();
        renderChrome();
        return;
      }
    }
  });

  // external-change watch (M6): agents write the project while it's open.
  // Never silently replace unsaved human edits — ask.
  const param = new URLSearchParams(location.search).get('project');
  if (param) {
    await openProject(param).catch((e) => {
      showError(e);
      showWelcome();
    });
  } else if ((window as unknown as { __TAURI__?: unknown }).__TAURI__) {
    // PS habit: reopen the last session's active document. First run (or the
    // folder is gone) lands on the welcome screen — never a bare folder
    // picker, where an artist's PSD/images are all grayed out
    let lastActive: string | null = null;
    try {
      lastActive = (JSON.parse(localStorage.getItem('compo.tabs') ?? 'null') as { active?: string } | null)?.active ?? null;
    } catch { /* corrupted store → welcome */ }
    if (lastActive && await backend.statManifest(lastActive).catch(() => null)) {
      await openProject(lastActive).catch(() => showWelcome());
    } else {
      showWelcome();
    }
  } else {
    showWelcome();
  }

  startAutosave();
  startAntsTimer();
  startExternalWatch();
  restoreTabs();
  buildMenuBar();
  wireCanvasContextMenu();
  wireScrubbableOptions();
  wireV2BrushOptions();
  // the wasm paint engine's boot prewarm — WITHOUT this the module handle
  // stays null forever and every v2-checked stroke silently falls back to
  // the legacy TS brush (no records, the export item never enables — the
  // latent break since T11 slice 4 that only a live pen session could see)
  initV2();
  for (const [id, mode] of [['sel-new', 0], ['sel-add', 1], ['sel-sub', 2], ['sel-xor', 3]] as const) {
    document.getElementById(id)?.addEventListener('click', () => {
      paintState.selectionMode = mode;
      syncSelmodeButtons();
    });
  }
  syncSelmodeButtons();
  try {
    const g = JSON.parse(localStorage.getItem('compo.grid') ?? 'null') as { on?: boolean; spacing?: number } | null;
    if (g?.spacing) viewport.gridSpacing = Math.max(2, Math.min(1024, Math.round(g.spacing)));
    if (g?.on) viewport.gridEnabled = true;
  } catch { /* corrupted store → defaults */ }

  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__compo = {
      get state() {
        return {
          layerCount: doc.layers.length,
          activeLayerId: doc.activeLayerId,
          dirty: doc.dirty,
          canUndo: doc.canUndo,
          canRedo: doc.canRedo,
          zoom: viewport.zoom,
          tool: paint.tool,
          selectionActive: selection?.active ?? false,
          paintedLayers: [...doc.painted.keys()],
        };
      },
      get compositeDataURL() {
        return doc.composite?.toDataURL('image/png') ?? null;
      },
      postNotice: (text: string, tone: NoticeTone = 'info', holdMs = 2400) => {
        showToast(text, holdMs, tone);
        return { text, tone, holdMs };
      },
      uiRects: () => {
        const rectOf = (el: Element | null): [number, number, number, number] | null => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return null;
          return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)];
        };
        const out: Record<string, [number, number, number, number]> = {};
        for (const [key, sel] of [
          ['canvas', '#viewport'],
          ['topbar', '#topbar'],
          ['statusbar', '#statusbar'],
          ['toast', '#toast.show'],
        ] as const) {
          const r = rectOf(document.querySelector(sel));
          if (r) out[key] = r;
        }
        document.querySelectorAll('.dialog').forEach((d, idx) => {
          const r = rectOf(d);
          if (r) out[`dialog.${idx}`] = r;
        });
        return out;
      },
      doc,
      paint,
      selection: () => selection,
      /** test support: a deterministic mask stroke in document coordinates */
      paintMaskStroke(pts: Array<[number, number]>, color: [number, number, number]): void {
        const target = doc.activeLayerId;
        if (!target) return;
        paint.paintTarget = 'mask';
        paint.setTool('brush');
        paint.state.fg = color;
        const store = doc.getMaskRaster(target)!;
        const luma = Math.round(0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]);
        const gray: [number, number, number] = [luma, luma, luma];
        void store; void gray; void pts;
        paint.debugMaskStroke(pts);
      },
      get viewport() {
        return viewport;
      },
      get textSession() {
        return { ...textTool.sessionStyle, active: textTool.active, editing: textTool.editingTarget };
      },
      get tools() {
        return tools;
      },
      get actions() {
        return wireActionsCache;
      },
      openProject: (dir: string) => openProject(dir),
      get historyBrush() { return historyBrush; },
      /** ✗54 harness: exhaustive per-view state diff across two tabs */
      tabStateDiff: (dirA: string, dirB: string) => tabStateDiff(dirA, dirB),
    };
  }
}

boot();
