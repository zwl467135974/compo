/**
 * Editor bootstrap: backend detection, document/viewport/tools/panels wiring,
 * PS keymap, status bar. Dev hook `window.__compo` (DEV only) exposes state
 * and the raw composite for tests.
 */
import './style.css';
import { detectBackend } from './backend.js';
import { DocumentModel } from './document.js';
import { Viewport } from './viewport.js';
import { LayersPanel } from './layers-panel.js';
import { Tools } from './tools.js';
import { wireShortcuts, type ShortcutActions } from './shortcuts.js';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

const backend = detectBackend();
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
let panel: LayersPanel;

const doc = new DocumentModel(backend, () => renderChrome());

function renderChrome(): void {
  const m = doc.manifest;
  $('doc-title').textContent = m ? `${doc.dir?.split(/[\\/]/).pop() ?? ''} — compo` : 'compo';
  $('doc-dirty').textContent = doc.dirty ? '●' : '';
  status.zoom.textContent = `${Math.round(viewport.zoom * 100)}%`;
  status.doc.textContent = m ? `${m.canvas.width} × ${m.canvas.height}` : '';
  status.history.textContent = `撤销 ${doc.pastCount} · 重做 ${doc.futureCount}`;
  status.project.textContent = doc.dir ?? '';
  panel.render();
  viewport.draw();
}

async function openProject(dir: string): Promise<void> {
  const data = await backend.readProject(dir);
  await doc.load(data);
  viewport.fit();
  renderChrome();
}

function wireCanvas(): void {
  const canvas = $('viewport') as HTMLCanvasElement;

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (viewport.spacePressed || e.button === 1) return; // pan handled in move
    tools.pointerDown(e.offsetX, e.offsetY, e.button);
  });

  let panLast: { x: number; y: number } | null = null;
  canvas.addEventListener('pointermove', (e) => {
    viewport.reportCursor(e.offsetX, e.offsetY);
    if (viewport.spacePressed || e.buttons === 4) {
      if (panLast) viewport.panBy(e.offsetX - panLast.x, e.offsetY - panLast.y);
      panLast = { x: e.offsetX, y: e.offsetY };
      return;
    }
    panLast = null;
    if (e.buttons === 1) tools.pointerMove(e.offsetX, e.offsetY);
  });

  canvas.addEventListener('pointerup', () => {
    panLast = null;
    tools.pointerUp();
  });

  canvas.addEventListener('pointerleave', () => {
    status.pos.textContent = '';
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = Math.pow(0.998, -e.deltaY); // smooth for both wheel notches and trackpads
    viewport.zoomAt(factor, e.offsetX, e.offsetY);
    renderChrome();
  }, { passive: false });

  // redraw overlay (transform box) after the viewport's own draw
  const origDraw = viewport.draw.bind(viewport);
  viewport.draw = (): void => {
    origDraw();
    tools.drawOverlay(canvas.getContext('2d')!);
  };
}

function wireActions(): ShortcutActions {
  return {
    open: async () => {
      const dir = await backend.pickProject();
      if (dir) await openProject(dir).catch(showError);
    },
    save: () => doc.save().catch(showError) as Promise<void>,
    saveAs: async () => {
      if (!doc.manifest) return;
      const dst = await backend.pickSaveDir();
      if (!dst) return;
      const files: Record<string, string> = {};
      for (const layer of doc.layers) {
        if (layer.kind === 'image' && layer.imageFile) {
          const url = doc.dataUrls.get(layer.imageFile);
          if (url) files[layer.imageFile] = url;
        }
        if (layer.mask) {
          const url = doc.dataUrls.get(layer.mask.file);
          if (url) files[layer.mask.file] = url;
        }
      }
      await backend.saveProjectAs(dst, JSON.stringify(doc.manifest, null, 2) + '\n', files);
      await openProject(dst);
    },
    undo: () => { doc.undo(); },
    redo: () => { doc.redo(); },
    duplicate: () => {
      if (doc.activeLayerId) void doc.duplicateLayer(doc.activeLayerId).catch(showError);
    },
    deleteLayer: () => {
      const id = doc.activeLayerId;
      if (!id) return;
      doc.withUndo('删除图层', (m) => {
        const i = m.layers.findIndex((l) => l.id === id);
        if (i >= 0) m.layers.splice(i, 1);
      });
    },
    enterTransform: () => tools.setTool('transform'),
    commitTransform: () => tools.commitTransform(),
    cancelTransform: () => tools.cancelTransform(),
    fit: () => { viewport.fit(); renderChrome(); },
    zoom100: () => { viewport.setZoom(1); renderChrome(); },
    zoomStep: (factor) => { viewport.zoomAt(factor, viewport.widthHalf, viewport.heightHalf); renderChrome(); },
    setMoveTool: () => tools.setTool('move'),
  };
}

function showError(e: unknown): void {
  console.error(e);
  alert(e instanceof Error ? e.message : String(e));
}

async function boot(): Promise<void> {
  viewport = new Viewport($('viewport') as HTMLCanvasElement, doc, {
    onCursor: (x, y) => (status.pos.textContent = `${x}, ${y}`),
    onZoomChange: () => (status.zoom.textContent = `${Math.round(viewport.zoom * 100)}%`),
  });
  tools = new Tools(doc, viewport, (t) => (status.tool.textContent = t));
  panel = new LayersPanel(
    doc,
    (id) => void doc.duplicateLayer(id).catch(showError),
    (id) => {
      doc.withUndo('删除图层', (m) => {
        const i = m.layers.findIndex((l) => l.id === id);
        if (i >= 0) m.layers.splice(i, 1);
      });
    },
  );

  wireCanvas();

  $('btn-open').addEventListener('click', () => void wireActions().open());
  $('btn-save').addEventListener('click', () => void doc.save().catch(showError));
  $('btn-flip-h').addEventListener('click', () => flip('flipX'));
  $('btn-flip-v').addEventListener('click', () => flip('flipY'));
  $('btn-fit').addEventListener('click', () => { viewport.fit(); renderChrome(); });
  document.querySelector('[data-tool="move"]')!.addEventListener('click', () => tools.setTool('move'));

  wireShortcuts(doc, viewport, tools, wireActions());

  // dev: ?project=relative/path; tauri: pick via dialog button/Ctrl+O
  const param = new URLSearchParams(location.search).get('project');
  if (param) {
    await openProject(param).catch((e) => {
      showError(e);
      $('start-overlay').hidden = false;
    });
  } else if (!(window as unknown as { __TAURI__?: unknown }).__TAURI__) {
    $('start-overlay').hidden = false;
  } else {
    void wireActions().open();
  }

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
        };
      },
      get compositeDataURL() {
        return doc.composite?.toDataURL('image/png') ?? null;
      },
    };
  }
}

function flip(axis: 'flipX' | 'flipY'): void {
  const layer = doc.activeLayer();
  if (!layer || !layer.transform) return;
  doc.withUndo(axis === 'flipX' ? '水平翻转' : '垂直翻转', (m) => {
    const t = m.layers.find((l) => l.id === layer.id)!.transform!;
    t[axis] = !t[axis];
  });
}

boot();
