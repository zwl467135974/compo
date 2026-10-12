/**
 * PS-default keymap, held as data so it stays remappable. Handlers are
 * registered by main.ts; text inputs swallow everything.
 */
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';
import type { Tools } from './tools.js';

export interface ShortcutActions {
  open(): void;
  save(): Promise<void>;
  saveAs(): Promise<void>;
  undo(): void;
  redo(): void;
  duplicate(): void;
  deleteLayer(): void;
  enterTransform(): void;
  commitTransform(): void;
  cancelTransform(): void;
  fit(): void;
  zoom100(): void;
  zoomStep(factor: number): void;
  setMoveTool(): void;
  setPixelTool(tool: string): void;
  brushSizeStep(factor: number): void;
  swapColors(): void;
  defaultColors(): void;
  fillFg(): void;
  fillBg(): void;
  selectAll(): void;
  deselect(): void;
  invertSelection(): void;
  featherSelection(): void;
  addEmptyLayer(): void;
  flipCanvasH(): void;
  flipCanvasV(): void;
  mergeDown(): void;
  invertMask(): void;
  copyMerged(): Promise<void>;
  expandSelection(px: number): void;
  contractSelection(px: number): void;
  cycleLasso(): void;
  objectSelectAt(docX: number, docY: number): void;
  subjectSelect(): void;
  contentAwareFill(): void;
  openCanvasSize(): void;
  openImageSize(): void;
  cropToSelection(): void;
  trimCanvas(): void;
  groupLayers(): void;
  ungroupLayer(): void;
  setBlendMode(mode: string): void;
  invertPixels(): void;
  autoLevels(): void;
  openDirectFilter(): void;
  rotateViewReset(): void;
  closeActiveTab(): void;
  get activeTool(): string;
}

/** PS blend-mode shortcuts: Shift+Alt+letter. Matched on e.code so Windows
 *  AltGr/dead-key layouts don't leak through e.key. */
const BLEND_KEYS: Record<string, string> = {
  KeyN: 'normal',
  KeyM: 'multiply',
  KeyS: 'screen',
  KeyO: 'overlay',
  KeyD: 'color-dodge',
  KeyB: 'color-burn',
  KeyK: 'darken',
  KeyG: 'lighten',
  KeyE: 'difference',
  KeyX: 'exclusion',
  KeyU: 'hue',
  KeyT: 'saturation',
  KeyC: 'color',
  KeyY: 'luminosity',
  KeyF: 'soft-light',
  KeyH: 'hard-light',
  KeyI: 'dissolve',
};

export function isTypingTarget(e: Event): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

export function wireShortcuts(
  doc: DocumentModel,
  viewport: Viewport,
  tools: Tools,
  actions: ShortcutActions,
): void {
  window.addEventListener('keydown', (e) => {
    if (isTypingTarget(e)) return;
    const ctrl = e.ctrlKey || e.metaKey;

    if (e.code === 'Space') {
      viewport.spacePressed = true;
      return;
    }

    if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); actions.open(); return; }
    if (ctrl && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (e.shiftKey) void actions.saveAs();
      else void actions.save();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) actions.redo();
      else actions.undo();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'y') { e.preventDefault(); actions.redo(); return; }
    if (ctrl && e.key.toLowerCase() === 'j') { e.preventDefault(); actions.duplicate(); return; }
    if (ctrl && e.key.toLowerCase() === 't') { e.preventDefault(); actions.enterTransform(); return; }
    if (ctrl && e.key === '0') { e.preventDefault(); actions.fit(); return; }
    if (ctrl && e.key === '1') { e.preventDefault(); actions.zoom100(); return; }
    if (ctrl && (e.key === '=' || e.key === '+')) { e.preventDefault(); actions.zoomStep(1.25); return; }
    if (ctrl && e.key === '-') { e.preventDefault(); actions.zoomStep(0.8); return; }

    if (tools.transforming) {
      if (e.key === 'Enter') { e.preventDefault(); actions.commitTransform(); return; }
      if (e.key === 'Escape') { e.preventDefault(); actions.cancelTransform(); return; }
    } else {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (e.altKey) actions.fillFg();
        else if (e.ctrlKey) actions.fillBg();
        else actions.deleteLayer();
        return;
      }
      if (e.key === 'Escape') {
        // PS habit: Esc with Rotate View resets the angle
        if (actions.activeTool === 'rotate-view') { actions.rotateViewReset(); return; }
        actions.setMoveTool();
        return;
      }
    }

    if (ctrl && e.key.toLowerCase() === 'a') { e.preventDefault(); actions.selectAll(); return; }
    if (ctrl && e.key.toLowerCase() === 'd') { e.preventDefault(); actions.deselect(); return; }
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'i') { e.preventDefault(); actions.invertSelection(); return; }
    if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'i') { e.preventDefault(); actions.invertPixels(); return; } // PS: Ctrl+I inverts pixels
    if (ctrl && e.key.toLowerCase() === 'n') { e.preventDefault(); actions.addEmptyLayer(); return; }
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); void actions.copyMerged(); return; }
    if (ctrl && e.key.toLowerCase() === 'e') { e.preventDefault(); actions.mergeDown(); return; }
    if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'g') { e.preventDefault(); actions.groupLayers(); return; } // PS: Ctrl+G
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'g') { e.preventDefault(); actions.ungroupLayer(); return; } // PS: Ctrl+Shift+G
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); actions.autoLevels(); return; } // PS: Ctrl+Shift+L
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); actions.openDirectFilter(); return; }
    if (e.altKey && e.shiftKey && BLEND_KEYS[e.code]) {
      e.preventDefault();
      actions.setBlendMode(BLEND_KEYS[e.code]);
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'w') { e.preventDefault(); actions.closeActiveTab(); return; } // PS/browser habit
    if (e.altKey && (e.key === '[' || e.key === ']')) return; // reserved

    if (!ctrl && !e.altKey) {
      switch (e.key.toLowerCase()) {
        case 'v': actions.setMoveTool(); return;
        case 'b': actions.setPixelTool('brush'); return;
        case 'e': actions.setPixelTool('eraser'); return;
        case 'm': actions.setPixelTool(e.shiftKey ? 'ellipse-marquee' : 'marquee'); return;
        case 'l': actions.setPixelTool(e.shiftKey ? 'poly-lasso' : 'lasso'); return;
        case 'w': actions.setPixelTool('wand'); return;
        case 'g': actions.setPixelTool('gradient'); return;
        case 'u': actions.setPixelTool(e.shiftKey ? 'shape-roundrect' : 'shape-rect'); return;
        case 't': actions.setPixelTool('type'); return;
        case 's': actions.setPixelTool('clone'); return;
        case 'j': actions.setPixelTool('heal'); return;
        case 'r': actions.setPixelTool('rotate-view'); return; // PS Rotate View
        case '[': actions.brushSizeStep(1 / 1.25); return;
        case ']': actions.brushSizeStep(1.25); return;
        case 'd': actions.defaultColors(); return;
        case 'x': actions.swapColors(); return;
        default: return;
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') viewport.spacePressed = false;
  });
}
