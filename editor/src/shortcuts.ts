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
}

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
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); actions.deleteLayer(); return; }
      if (e.key === 'Escape') { actions.setMoveTool(); return; }
    }

    if (!ctrl && e.key.toLowerCase() === 'v') actions.setMoveTool();
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') viewport.spacePressed = false;
  });
}
