/**
 * A layer's recipe in the editor (the iteration list's 3.10): what made it,
 * as a dialog wrote it or an op stamped it — to read, to copy as the op batch
 * that makes it again, and, for the two dialogs that write one, to open that
 * dialog again set from it. Nothing here touches the layer: a re-run writes
 * a new layer beside it.
 */
import { reopenable, rerunBatch, rerunIsExact } from '../../src/recipe.js';
import type { Layer } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import { openShell } from './dialogs.js';

export interface RecipeDeps {
  doc: DocumentModel;
  toast: (text: string, holdMs?: number) => void;
  /** opens the dialog that wrote this recipe, set from it (it writes a NEW layer) */
  reopen: (layer: Layer) => void;
}

/** 图层 › 配方… — the recipe of one layer. */
export function openRecipeDialog(deps: RecipeDeps, layerId: string): void {
  const layer = deps.doc.layers.find((l) => l.id === layerId);
  const recipe = layer?.recipe;
  if (!layer || !recipe) return;
  const { body, close } = openShell('配方');
  // a dialog that changes nothing has no 确定; the shell's 取消 closes it
  (body.closest('.dialog')!.querySelector('[data-act="ok"]') as HTMLElement | null)?.remove();
  (body.closest('.dialog')!.querySelector('[data-act="cancel"]') as HTMLElement | null)?.addEventListener('click', close);
  const facts: Array<[string, string]> = [
    ['图层', layer.name ?? layer.id],
    ['操作', recipe.op + (recipe.part ? ` · ${recipe.part}` : '')],
    ['谁', recipe.by === 'owner' ? 'owner（在编辑器里）' : 'agent'],
    ['何时', recipe.at ? new Date(recipe.at).toLocaleString() : '—'],
    ...(recipe.seed !== undefined ? [['种子', String(recipe.seed)] as [string, string]] : []),
  ];
  for (const [k, v] of facts) {
    const r = document.createElement('div');
    r.className = 'dlg-row';
    r.style.marginBottom = '4px';
    const s = document.createElement('span');
    s.style.cssText = 'width:64px; color:var(--text-dim); flex:none;';
    s.textContent = k;
    const v2 = document.createElement('span');
    v2.textContent = v;
    r.append(s, v2);
    body.append(r);
  }
  const pre = document.createElement('pre');
  pre.style.cssText = 'margin:6px 0; padding:8px; max-height:38vh; overflow:auto; background:var(--bg); border:1px solid var(--line); border-radius:3px; font-size:12px; line-height:1.45; user-select:text; white-space:pre;';
  pre.textContent = JSON.stringify(recipe.params, null, 2);
  body.append(pre);

  const line = document.createElement('div');
  line.className = 'dlg-inline';
  const copy = document.createElement('button');
  copy.textContent = '复制为 op';
  copy.title = '把「再做一遍」的 op 批次复制到剪贴板：同一个操作、记下的参数、一个新的图层 id';
  copy.addEventListener('click', () => {
    const json = JSON.stringify(rerunBatch(recipe, layer.id), null, 2);
    const picked = (): void => {
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    };
    // the dev page and the shell both allow the clipboard; a page that does not gets the text selected
    navigator.clipboard?.writeText(json).then(
      () => deps.toast('已复制：重跑这个配方的 op 批次（id 是新的）', 3500),
      () => { picked(); deps.toast('剪贴板不可用——参数已选中，按 Ctrl+C 复制', 5000); },
    );
  });
  line.append(copy);
  const dialogOp = reopenable(recipe);
  if (dialogOp) {
    line.append(document.createTextNode(' '));
    const again = document.createElement('button');
    again.textContent = dialogOp === 'fieldStrokes' ? '重新打开「顺着场铺笔触」…' : '重新打开「色调分带」…';
    again.title = '用这份配方的设置再打开那个对话框——改几个数，写入一个新的图层';
    again.addEventListener('click', () => {
      close();
      deps.reopen(layer);
    });
    line.append(again);
  }
  body.append(line);
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = rerunIsExact(recipe)
    ? '这个操作读的是别的图层或文件：批次原样重跑，得到的是同一层（种子相同的话）。'
    : '这个操作变换的是图层自己的像素：配方记下了变换和它的参数，输入是项目更早的状态——把它交给当时那一层的副本，或者用快照回去。';
  body.append(hint);
}
