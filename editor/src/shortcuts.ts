/**
 * PS-default keymap, held as data so it stays remappable. Handlers are
 * registered by main.ts; text inputs swallow everything.
 */
import type { DocumentModel } from './document.js';
import type { Viewport } from './viewport.js';
import type { Tools } from './tools.js';
import { isOpacityDigit } from './opacity-digits.js';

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
  definePattern(): void;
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
  newDoc(): void;
  clearPixels(): void;
  openSettings(): void;
  toggleZen(): void;
  cycleScreenMode(): void;
  brushHardnessStep(delta: number): void;
  setSelectionMode(mode: number): void;
  get selectionMode(): number;
  get activeTool(): string;
  penCancel(): void;
  /** 0–9 keys: an opacity in Photoshop's keys — tens, or the exact percent typed in two digits */
  typeOpacityDigit(digit: number): void;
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

/** Whether a key event belongs to a control the user is typing in — a text
 *  field, a menu, a contenteditable: the document's shortcuts stand back. A
 *  checkbox, a radio button or a select is not typed in: with Ctrl or ⌘ held
 *  the shortcuts run from there too (Ctrl+Z after ticking a box in the
 *  options bar). A plain key stays the control's own. */
export function isTypingTarget(e: Event): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const key = e as KeyboardEvent;
  const type = el.tagName === 'INPUT' ? (el as HTMLInputElement).type : '';
  if ((key.ctrlKey || key.metaKey) && (el.tagName === 'SELECT' || type === 'checkbox' || type === 'radio')) return false;
  return el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
}

export function wireShortcuts(
  doc: DocumentModel,
  viewport: Viewport,
  tools: Tools,
  actions: ShortcutActions,
  /** Direct-Selection hook: Delete removes selected path anchors first */
  pathSelect?: { mode: 'path' | 'direct'; selected: Set<number>; deleteSelected(): Promise<boolean> },
  onPathDelete?: () => void,
): void {
  window.addEventListener('keydown', (e) => {
    if (isTypingTarget(e)) return;
    const ctrl = e.ctrlKey || e.metaKey;

    if (e.code === 'Space') {
      viewport.spacePressed = true;
      return;
    }

    if (e.altKey && (e.key === '[' || e.key === ']')) return; // reserved

    // PS global keys (audit ✗44): Tab hides all panels; 0–9 set an opacity
    // — which one is the tool's to say (actions.typeOpacityDigit)
    if (e.key === 'Tab' && !ctrl) {
      e.preventDefault();
      document.body.classList.toggle('hide-panels');
      viewport.draw();
      return;
    }
    if (isOpacityDigit(e, tools.transforming)) {
      e.preventDefault();
      actions.typeOpacityDigit(Number(e.key));
      return;
    }

    if (tools.transforming) {
      if (e.key === 'Enter') { e.preventDefault(); actions.commitTransform(); return; }
      if (e.key === 'Escape') { e.preventDefault(); actions.cancelTransform(); return; }
      // Ctrl+Z inside transform mode reverts the transform step (PS), never
      // the global history — the global undo would delete layers the user
      // only meant to back out of a drag
      if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        tools.undoTransformStep();
        return;
      }
    } else {
      // Shift held, the key is the keymap's own: Shift+Delete deletes the
      // layers (删除图层) — the bare key never does (PS)
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.shiftKey) {
        e.preventDefault();
        // the keymap dispatcher below this handler binds Delete too — without
        // this stop it runs the clear twice (two undo entries, the second a
        // content-identical no-op)
        e.stopImmediatePropagation();
        // Direct Selection first: Delete removes the selected ANCHORS (PS),
        // and only falls through to pixel clearing when none are selected
        if (pathSelect?.mode === 'direct' && pathSelect.selected.size) {
          void pathSelect.deleteSelected().then((acted) => { if (acted) onPathDelete?.(); });
          return;
        }
        if (e.altKey) actions.fillFg();
        else if (e.ctrlKey) actions.fillBg();
        else actions.clearPixels(); // PS: clear selection pixels, never the layer
        return;
      }
      if (e.key === 'Escape') {
        // PS habit: Esc with Rotate View resets the angle
        if (actions.activeTool === 'rotate-view') { actions.rotateViewReset(); return; }
        // Esc on the pen tool discards the working path (paths otherwise
        // survive tool switches — ✗71)
        if (actions.activeTool === 'pen') { actions.penCancel(); return; }
        // PS: a bare Esc with nothing pending leaves the toolbar alone
        // (audit ✗57 — it used to force the move tool, killing your brush)
        return;
      }
    }

    // everything else lives in the remappable keymap (main.ts's dispatcher
    // runs after this handler); only modifier-chord behaviors keymap can't
    // express stay here
    if (e.altKey && e.shiftKey && BLEND_KEYS[e.code]) {
      e.preventDefault();
      actions.setBlendMode(BLEND_KEYS[e.code]);
      return;
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') viewport.spacePressed = false;
  });
}
