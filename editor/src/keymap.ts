/**
 * Remappable keymap (localStorage-persisted). The shortcut dispatcher reads
 * bindings from here; the editor's 设置 > 快捷键 dialog rebinds them.
 */
export interface Binding {
  id: string;
  label: string;
  /** e.g. 'ctrl+s', 'ctrl+shift+z', 'v', '[' */
  key: string;
}

const DEFAULTS: Binding[] = [
  { id: 'help', label: '打开操作手册', key: 'f1' },
  { id: 'open', label: '打开项目', key: 'ctrl+o' },
  { id: 'save', label: '保存', key: 'ctrl+s' },
  { id: 'saveAs', label: '另存为', key: 'ctrl+shift+s' },
  { id: 'undo', label: '撤销', key: 'ctrl+z' },
  { id: 'redo', label: '重做', key: 'ctrl+shift+z' },
  { id: 'duplicate', label: '复制图层', key: 'ctrl+j' },
  // Delete itself clears the selection's pixels (PS: never the layer), so
  // deleting layers takes the key with Shift
  { id: 'deleteLayer', label: '删除图层', key: 'shift+delete' },
  { id: 'transform', label: '自由变换', key: 'ctrl+t' },
  { id: 'fit', label: '适配画布', key: 'ctrl+0' },
  { id: 'zoom100', label: '实际像素', key: 'ctrl+1' },
  { id: 'zoomIn', label: '放大', key: 'ctrl+=' },
  { id: 'zoomOut', label: '缩小', key: 'ctrl+-' },
  { id: 'selectAll', label: '全选', key: 'ctrl+a' },
  { id: 'deselect', label: '取消选择', key: 'ctrl+d' },
  { id: 'invertSelection', label: '反选', key: 'ctrl+shift+i' },
  { id: 'addLayer', label: '新建图层', key: 'ctrl+shift+n' },
  { id: 'newDoc', label: '新建文档', key: 'ctrl+n' },
  { id: 'clearPixels', label: '清除（选区像素）', key: 'delete' },
  { id: 'settings', label: '设置', key: 'ctrl+k' },
  { id: 'copyMerged', label: '拷贝合并', key: 'ctrl+shift+c' },
  { id: 'copy', label: '拷贝', key: 'ctrl+c' },
  { id: 'cut', label: '剪切', key: 'ctrl+x' },
  { id: 'paste', label: '粘贴', key: 'ctrl+v' },
  { id: 'closeTab', label: '关闭当前标签', key: 'ctrl+w' },
  { id: 'nudgeLeft', label: '微移：左 1px（Shift=10px）', key: 'arrowleft' },
  { id: 'nudgeRight', label: '微移：右 1px（Shift=10px）', key: 'arrowright' },
  { id: 'nudgeUp', label: '微移：上 1px（Shift=10px）', key: 'arrowup' },
  { id: 'nudgeDown', label: '微移：下 1px（Shift=10px）', key: 'arrowdown' },
  { id: 'nudgeLeft10', label: '微移：左 10px', key: 'shift+arrowleft' },
  { id: 'nudgeRight10', label: '微移：右 10px', key: 'shift+arrowright' },
  { id: 'nudgeUp10', label: '微移：上 10px', key: 'shift+arrowup' },
  { id: 'nudgeDown10', label: '微移：下 10px', key: 'shift+arrowdown' },
  { id: 'mergeDown', label: '向下合并', key: 'ctrl+e' },
  { id: 'palette', label: '命令面板', key: 'ctrl+shift+p' },
  { id: 'toolMove', label: '工具：移动', key: 'v' },
  { id: 'toolEyedropper', label: '工具：吸管', key: 'i' },
  { id: 'toolHand', label: '工具：抓手', key: 'h' },
  { id: 'toolZoom', label: '工具：缩放', key: 'z' },
  { id: 'toolCrop', label: '工具：裁剪', key: 'c' },
  { id: 'toolBrush', label: '工具：画笔', key: 'b' },
  { id: 'toolEraser', label: '工具：橡皮', key: 'e' },
  { id: 'toolBackgroundEraser', label: '工具：背景橡皮擦（Shift+E 循环）', key: 'shift+e' },
  { id: 'toolPatternStamp', label: '工具：图案图章（Shift+S 循环）', key: 'shift+s' },
  { id: 'toolMarquee', label: '工具：矩形选框', key: 'm' },
  { id: 'toolEllipseMarquee', label: '工具：椭圆选框', key: 'shift+m' },
  { id: 'toolLasso', label: '工具：套索', key: 'l' },
  { id: 'toolPolyLasso', label: '工具：多边形套索', key: 'shift+l' },
  { id: 'toolWand', label: '工具：魔棒', key: 'w' },
  { id: 'quickMask', label: '快速蒙版 开/关', key: 'q' },
  { id: 'toolGradient', label: '工具：渐变', key: 'g' },
  { id: 'toolShapeRect', label: '工具：矩形', key: 'u' },
  { id: 'toolShapeRoundrect', label: '工具：圆角矩形', key: 'shift+u' },
  { id: 'toolPen', label: '工具：钢笔', key: 'p' },
  { id: 'toolType', label: '工具：文字', key: 't' },
  { id: 'toolClone', label: '工具：仿制图章', key: 's' },
  { id: 'toolHeal', label: '工具：修复画笔', key: 'j' },
  { id: 'toolSpotHeal', label: '工具：斑点修复（内容识别）', key: 'shift+j' },
  { id: 'toolWarp', label: '工具：液化（向前变形）', key: 'shift+w' },
  { id: 'toolBlur', label: '工具：模糊画笔', key: 'shift+b' },
  { id: 'toolColorReplace', label: '工具：颜色替换（Shift+B 循环）', key: '' },
  { id: 'toolHistory', label: '工具：历史记录画笔', key: 'y' },
  { id: 'toolPathSelect', label: '工具：路径选择（A 循环 整路径/直接选择）', key: 'a' },
  { id: 'toolDodge', label: '工具：减淡（O 循环 减淡→加深→海绵）', key: 'o' },
  { id: 'toolBurn', label: '工具：加深', key: 'shift+o' },
  { id: 'toolSmudge', label: '工具：涂抹', key: '' },
  { id: 'toolRotateView', label: '工具：旋转视图', key: 'r' },
  { id: 'groupLayers', label: '成组', key: 'ctrl+g' },
  { id: 'ungroupLayers', label: '解组', key: 'ctrl+shift+g' },
  { id: 'invertPixels', label: '像素反相', key: 'ctrl+i' },
  { id: 'autoLevels', label: '自动色阶', key: 'ctrl+shift+l' },
  { id: 'directFilter', label: '直接滤镜', key: 'ctrl+shift+f' },
  { id: 'colorsDefault', label: '默认前背景色', key: 'd' },
  { id: 'colorsSwap', label: '交换前背景色', key: 'x' },
  { id: 'brushSmaller', label: '缩小笔刷', key: '[' },
  { id: 'brushBigger', label: '放大笔刷', key: ']' },
  { id: 'brushSofter', label: '降低笔刷硬度', key: 'shift+[' },
  { id: 'brushHarder', label: '提高笔刷硬度', key: 'shift+]' },
];

const STORAGE_KEY = 'compo.keymap.v1';

/** A second key a command always answers to, besides the one the keymap
 *  binds: the manual and the command list name both for 重做, and only
 *  Ctrl+Shift+Z was bound (found 2026-11-30). An alias gives way to any
 *  binding that claims its key. */
const ALIASES: Record<string, string[]> = { redo: ['ctrl+y'] };

function load(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) for (const [id, key] of Object.entries(JSON.parse(raw) as Record<string, string>)) map.set(id, key);
  } catch { /* corrupted store → defaults */ }
  return map;
}

export class Keymap {
  private overrides = load();

  binding(id: string): Binding {
    // an unknown id must not throw: one typo in a menu entry would take the
    // whole dropdown down with it (found while wiring 帮助 › 操作手册)
    const def = DEFAULTS.find((b) => b.id === id);
    if (!def) return { id, label: id, key: '' };
    return { ...def, key: this.overrides.get(id) ?? def.key };
  }

  /** The factory key for a binding (the dialog bolds rows that differ). */
  defaultKey(id: string): string {
    return DEFAULTS.find((b) => b.id === id)?.key ?? '';
  }

  all(): Binding[] {
    return DEFAULTS.map((b) => this.binding(b.id));
  }

  rebind(id: string, key: string): void {
    this.overrides.set(id, key);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(this.overrides)));
  }

  /** Clears a binding: the command stays but matches no key — an explicit
   *  empty override, not a fallback to the default (Camera Raw's ⊗). */
  clear(id: string): void {
    this.overrides.set(id, '');
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(this.overrides)));
  }

  reset(): void {
    this.overrides.clear();
    localStorage.removeItem(STORAGE_KEY);
  }

  /** Finds the binding id whose key matches the event, null if none. */
  match(e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; key: string }): string | null {
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('ctrl');
    if (e.shiftKey) parts.push('shift');
    const k = e.key.toLowerCase();
    if (k !== 'shift' && k !== 'control' && k !== 'meta' && k !== 'alt') parts.push(k);
    const combo = parts.join('+');
    for (const b of this.all()) {
      if (combo && b.key === combo) return b.id;
    }
    for (const [id, keys] of Object.entries(ALIASES)) if (combo && keys.includes(combo)) return id;
    return null;
  }
}
