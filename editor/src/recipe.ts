/**
 * A layer's recipe in the editor (the iteration list's 3.10): what made it,
 * as a dialog wrote it or an op stamped it — to read, to copy as the op batch
 * that makes it again, and, for the two dialogs that write one, to open that
 * dialog again set from it (it writes a NEW layer). A raster transform's
 * recipe (warp, the content-aware ops, puppetWarp, cleanMatte,
 * applyLensProfile) re-runs IN PLACE (2026-11-28): over the pixels the op
 * read, with the parameters as the dialog shows them — editable. The editor
 * never calls the op channel: the step is the shared one
 * (`src/raster-transforms.ts`), and the layer is written through the
 * document the way a tool's bake is.
 */
import { findRecipeInput, reopenable, rerunBatch, rerunInPlace, rerunIsExact } from '../../src/recipe.js';
import { runRasterTransform, type RasterTransformOp } from '../../src/raster-transforms.js';
import type { Layer, LayerRecipe, RecipeInput } from '../../src/types.js';
import type { DocumentModel } from './document.js';
import { openShell } from './dialogs.js';
import { loadSnapshots } from './snapshots.js';

export interface RecipeDeps {
  doc: DocumentModel;
  toast: (text: string, holdMs?: number) => void;
  /** opens the dialog that wrote this recipe, set from it (it writes a NEW layer) */
  reopen: (layer: Layer) => void;
}

/** where the pixels a raster transform read still are, in this document's
 *  project (null: nowhere, or no project yet) */
async function whereIsInput(doc: DocumentModel, input: RecipeInput): Promise<{ rel: string; snapshot: { name: string } | null } | null> {
  if (!doc.dir) return null;
  const [stats, snapshots] = await Promise.all([doc.projectFileStats().catch(() => ({})), loadSnapshots(doc).catch(() => [])]);
  return findRecipeInput(input, stats, snapshots);
}

/** 配方… 的就地重跑: the pixels the op read → the shared step → this layer. */
async function rerunHere(deps: RecipeDeps, layer: Layer, recipe: LayerRecipe, params: HTMLElement, button: HTMLButtonElement, status: HTMLElement): Promise<void> {
  const { doc, toast } = deps;
  const input = recipe.input;
  if (!input || !rerunInPlace(recipe)) return;
  if (!doc.dir) { toast('先保存项目——重跑读的是项目里的文件'); return; }
  if (layer.locked) { toast('图层已锁定——先解锁再重跑'); return; }
  if (doc.needsPixelSave(layer.id)) { toast('这一层有还没保存的笔画——先保存，再重跑'); return; }
  let edited: Record<string, unknown>;
  try {
    const parsed = JSON.parse((params as HTMLTextAreaElement).value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    edited = parsed as Record<string, unknown>;
  } catch {
    toast('参数不是一段 JSON 对象——改回一个 { … }', 5000);
    return;
  }
  button.disabled = true;
  try {
    const found = await whereIsInput(doc, input);
    if (!found) {
      status.textContent = `找不到它读的那份像素：${input.file} 的印记不符，也没有快照留下它`;
      toast(status.textContent, 6000);
      return;
    }
    let pixels: Uint8ClampedArray;
    let w: number, h: number;
    try {
      const bitmap = await doc.readProjectBitmap(found.rel);
      const cv = document.createElement('canvas');
      cv.width = w = bitmap.width;
      cv.height = h = bitmap.height;
      const ctx = cv.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      pixels = ctx.getImageData(0, 0, w, h).data;
    } catch {
      status.textContent = `${found.rel} 读不出来`;
      toast(status.textContent, 6000);
      return;
    }
    let out: Awaited<ReturnType<typeof runRasterTransform>>;
    try {
      out = await runRasterTransform(recipe.op as RasterTransformOp, { pixels, width: w, height: h, transform: input.transform }, edited);
    } catch (e) {
      toast(`重跑被拒绝：${e instanceof Error ? e.message : String(e)}`, 6000);
      return;
    }
    // through a canvas, as the op channel writes it (its file is the step's
    // pixels through a premultiplied store): the same parameters give back
    // the layer as the op made it, pixel for pixel
    const ocv = document.createElement('canvas');
    ocv.width = out.width;
    ocv.height = out.height;
    ocv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(out.pixels), out.width, out.height), 0, 0);
    const dataUrl = ocv.toDataURL('image/png');
    // the layer is this recipe's work again, by the owner's hand this time
    const before = doc.snapshot();
    if (out.transform) layer.transform = { ...out.transform };
    if (out.puppetWarp) layer.puppetWarp = structuredClone(out.puppetWarp);
    layer.recipe = { ...recipe, params: structuredClone(edited), by: 'owner', at: Date.now() };
    if (layer.madeBy !== 'owner' && !layer.touchedBy?.includes('owner')) layer.touchedBy = [...(layer.touchedBy ?? []), 'owner'];
    if (doc.manifest && doc.manifest.version < 26) doc.manifest.version = 26;
    doc.pushManifestHistory(before, `就地重跑 ${recipe.op}`);
    await doc.writeLayerPixels(layer.id, dataUrl);
    doc.live.invalidateAll();
    doc.recompose();
    doc.notify();
    status.textContent = `已重跑：读的是${found.snapshot ? `快照「${found.snapshot.name}」留下的` : '磁盘上的'} ${input.file}`;
    toast(`已就地重跑 ${recipe.op}`, 4000);
  } finally {
    button.disabled = false;
  }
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
  // a raster transform's parameters are a re-run's, so they can be edited;
  // every other recipe's are shown
  const inPlace = rerunInPlace(recipe);
  const box = 'margin:6px 0; padding:8px; width:100%; box-sizing:border-box; max-height:38vh; overflow:auto; background:var(--bg); border:1px solid var(--line); border-radius:3px; font-size:12px; line-height:1.45; white-space:pre;';
  const pre: HTMLElement = inPlace
    ? Object.assign(document.createElement('textarea'), {
      value: JSON.stringify(recipe.params, null, 2), spellcheck: false,
      title: '就地重跑按这里的参数跑——改几个数再点',
    })
    : Object.assign(document.createElement('pre'), { textContent: JSON.stringify(recipe.params, null, 2) });
  pre.style.cssText = box + (inPlace ? 'font-family:monospace; color:var(--text); resize:vertical;' : 'user-select:text;');
  body.append(pre);

  const line = document.createElement('div');
  line.className = 'dlg-inline';
  const copy = document.createElement('button');
  copy.textContent = '复制为 op';
  copy.title = '把「再做一遍」的 op 批次复制到剪贴板：同一个操作、记下的参数、一个新的图层 id';
  copy.addEventListener('click', () => {
    const json = JSON.stringify(rerunBatch(recipe, layer.id), null, 2);
    const picked = (): void => {
      if (pre instanceof HTMLTextAreaElement) {
        pre.focus();
        pre.select();
        return;
      }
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
  const hint = document.createElement('p');
  hint.className = 'hint';
  body.append(line);
  if (inPlace) {
    line.append(document.createTextNode(' '));
    const run = document.createElement('button');
    run.textContent = '就地重跑';
    run.title = '用它当时读到的那份像素，按上面的参数把这一层重做一遍';
    line.append(run);
    const input = recipe.input;
    if (!input) {
      run.disabled = true;
      hint.textContent = '这份配方没有记下它读的那一份（2026-11-28 之前的配方）：重跑需要 op 之前的像素——把它交给当时那一层的副本，或用快照回去。';
    } else {
      // looked up as the dialog opens, and again on every click: the disk and the snapshots move
      const status = document.createElement('p');
      status.className = 'hint';
      status.textContent = `它读的是 ${input.file}——正在找…`;
      const describe = (found: Awaited<ReturnType<typeof whereIsInput>>): string => !found
        ? `找不到它读的那份像素：${input.file} 的印记不符，也没有快照留下它`
        : `它读的 ${input.file} ${found.snapshot ? `由快照「${found.snapshot.name}」留着` : '还在磁盘上'}——可以就地重跑`;
      void whereIsInput(deps.doc, input).then((found) => { status.textContent = describe(found); }, () => { status.textContent = describe(null); });
      run.addEventListener('click', () => { void rerunHere(deps, layer, recipe, pre, run, status); });
      body.append(status);
      hint.textContent = '这个操作变换的是图层自己的像素：重跑用它当时读到的那份、按上面的参数把这一层重做一遍，记一步历史（图层的位置、元数据和配方随之回退；像素以保存的文件为准，同 清理蒙版）。';
    }
  } else {
    hint.textContent = rerunIsExact(recipe)
      ? '这个操作读的是别的图层或文件：批次原样重跑，得到的是同一层（种子相同的话）。'
      : '这个操作变换的是图层自己的像素：配方记下了变换和它的参数，输入是项目更早的状态——把它交给当时那一层的副本，或者用快照回去。';
  }
  body.append(hint);
}
