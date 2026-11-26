/**
 * Project hygiene — the editor side (the iteration list's 3.10): the image
 * files under images/ that no manifest field names, as a list to look at and
 * a button that deletes the ticked ones. The listing is the point. The
 * portrait's folder held twelve such files: nine leftovers, three inputs a
 * later stage read as files — nothing here assumes a file the manifest does
 * not name is junk. The list is read against the document in memory, so a
 * layer not saved yet keeps its file.
 */
import { referencedFiles, unreferencedFrom, type Unreferenced } from '../../src/hygiene.js';
import type { DocumentModel } from './document.js';

const mb = (n: number): string => `${(n / 1048576).toFixed(2)} MB`;

/** 文件 › 项目卫生… */
export function openHygieneDialog(doc: DocumentModel, toast: (text: string, holdMs?: number) => void): void {
  const m = doc.manifest;
  if (!m || !doc.dir) return;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>项目卫生</span><span class="dialog-actions"><button data-act="del" disabled>删除所选</button><button data-act="cancel">关闭</button></span></div><div class="dialog-body"><p class="dlg-msg"></p><div class="reconcile-list"></div><p class="hint total"></p></div>`;
  const list = box.querySelector('.reconcile-list') as HTMLElement;
  const total = box.querySelector('.total') as HTMLElement;
  const del = box.querySelector('[data-act="del"]') as HTMLButtonElement;
  box.querySelector('.dlg-msg')!.textContent = 'images/ 里没有被清单引用的文件。它们多半是废弃的图层素材，但也可能是后续阶段按文件读取的输入——先看，再勾选要删的。';
  wrap.append(box);
  document.body.append(wrap);

  const ticked = new Set<string>();
  const listing = async (): Promise<Unreferenced[]> => {
    if (!doc.manifest) return [];
    const stats = await doc.projectFileStats();
    return unreferencedFrom(Object.entries(stats).map(([rel, s]) => [rel, s.size, s.mtimeMs] as [string, number, number]), referencedFiles(doc.manifest));
  };
  const syncButton = (): void => {
    del.disabled = ticked.size === 0;
    del.textContent = ticked.size ? `删除所选（${ticked.size}）` : '删除所选';
  };
  const render = (files: Unreferenced[]): void => {
    list.replaceChildren();
    if (!files.length) {
      const p = document.createElement('p');
      p.className = 'reconcile-notes';
      p.textContent = 'images/ 里的每个文件都被清单引用着。';
      list.append(p);
    }
    for (const f of files) {
      const row = document.createElement('label');
      row.className = 'reconcile-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = ticked.has(f.rel);
      cb.addEventListener('change', () => {
        if (cb.checked) ticked.add(f.rel);
        else ticked.delete(f.rel);
        syncButton();
      });
      const what = document.createElement('div');
      what.className = 'what';
      const rel = document.createElement('span');
      rel.textContent = f.rel;
      const meta = document.createElement('span');
      meta.style.cssText = 'color:var(--text-dim); font-size:12px; margin-left:8px;';
      meta.textContent = `${(f.size / 1024).toFixed(1)} KB · ${new Date(f.mtimeMs).toLocaleDateString()}`;
      what.append(rel, meta);
      row.append(cb, what);
      list.append(row);
    }
    const sum = files.reduce((s, f) => s + f.size, 0);
    total.textContent = files.length
      ? `${files.length} 个未被引用的文件，共 ${mb(sum)}。删除后无法撤销——agent 侧的同一份清单是 compo prune。`
      : '';
    syncButton();
  };
  let run = 0;
  const refresh = async (): Promise<void> => {
    const my = ++run;
    const files = await listing().catch((e: unknown) => { toast(`读取项目文件失败：${e instanceof Error ? e.message : String(e)}`, 6000); return []; });
    if (my !== run) return;
    for (const rel of [...ticked]) if (!files.some((f) => f.rel === rel)) ticked.delete(rel);
    render(files);
  };
  void refresh();
  del.addEventListener('click', () => {
    if (!ticked.size || !doc.dir) return;
    del.disabled = true;
    const n = ticked.size;
    void (async () => {
      let removed = 0;
      for (const rel of [...ticked]) {
        // one failure is reported and the rest go on: each file stands alone
        try {
          await doc.deleteProjectPath(rel);
          ticked.delete(rel);
          removed++;
        } catch (e) {
          toast(`没能删除 ${rel}：${e instanceof Error ? e.message : String(e)}`, 6000);
        }
      }
      toast(removed === n ? `已删除 ${removed} 个文件` : `已删除 ${removed} 个文件（共勾选 ${n} 个）`, 4000);
      await refresh();
    })();
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => { wrap.remove(); });
}
