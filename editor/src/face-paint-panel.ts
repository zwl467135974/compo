/**
 * face-paint-panel — 面部绘画 (P4.3, the Genesis face line's editor UI):
 * the three-step face-paint loop over the open document, all client-side —
 * ① 面部读取拟合 (matte + dense read + parameter fit), ② 生成底图 (our own
 * pipeline renders the fitted face), ③ 规划笔画 (the stroke planner's
 * detail strokes painted through the v2 engine). The strokes are data —
 * they replay bit-identically and the fit parameters persist on the layer.
 *
 * The heavy modules (face-fit / stroke-planner / facetemplate) are pure TS —
 * no canvas, no Node — shared with the CLI/MCP ops verbatim.
 */
import { openShell } from './dialogs.js';
import { mlSubjectMask } from './ml-subject.js';
import { fitFace, planStrokesForFace, scaleFit, type FaceFitData } from '../../src/paint/face-fit.js';
import { renderHead } from '../../src/paint/facetemplate.js';
import { warmV2 } from './v2-brush.js';
import type { DocumentModel } from './document.js';

let panel: { body: HTMLDivElement; close: () => void } | null = null;
let lastFit: FaceFitData | null = null;

export function openFacePaintPanel(doc: DocumentModel): void {
  if (panel) { panel.close(); return; }
  panel = openShell('面部绘画 — 读取拟合 → 底图 → 笔画');
  const body = panel.body;
  body.style.minWidth = '320px';

  const status = document.createElement('div');
  status.style.cssText = 'margin:8px 0;font-size:12px;color:#666;min-height:16px;white-space:pre-wrap;';
  const say = (msg: string): void => { status.textContent = msg; };

  const row = (label: string, el: HTMLElement): HTMLDivElement => {
    const r = document.createElement('div');
    r.style.cssText = 'display:flex;align-items:center;gap:8px;margin:6px 0;';
    const l = document.createElement('span');
    l.textContent = label;
    l.style.cssText = 'min-width:88px;font-size:12px;';
    r.append(l, el);
    body.append(r);
    return r;
  };
  const select = (): HTMLSelectElement => {
    const s = document.createElement('select');
    s.style.cssText = 'flex:1;';
    return s;
  };
  const fillLayers = (sel: HTMLSelectElement, filter: (kind: string, group: boolean) => boolean): void => {
    sel.innerHTML = '';
    for (const l of doc.layers) {
      if (!filter(l.kind, l.isGroup === true)) {
        const o = document.createElement('option');
        o.value = l.id; o.textContent = l.name || l.id;
        sel.append(o);
      }
    }
  };

  const photoSel = select();
  fillLayers(photoSel, () => true);
  const paintSel = select();
  fillLayers(paintSel, (kind, group) => kind === 'image' && !group);

  row('照片图层', photoSel);
  row('底图图层', paintSel);

  const seed = document.createElement('input');
  seed.type = 'number'; seed.value = '20261117';
  seed.style.cssText = 'flex:1;';
  row('种子', seed);

  const density = document.createElement('input');
  density.type = 'range'; density.min = '20'; density.max = '140'; density.value = '64';
  density.style.cssText = 'flex:1;';
  row('发丝密度', density);
  const densityV = document.createElement('span');
  densityV.textContent = '64';
  densityV.style.cssText = 'font-size:11px;width:24px;';
  row('', densityV);
  density.addEventListener('input', () => { densityV.textContent = density.value; });

  const paletteRow = document.createElement('div');
  paletteRow.style.cssText = 'display:flex;gap:4px;margin:8px 0;min-height:20px;';
  body.append(paletteRow);
  const showPalette = (fit: FaceFitData): void => {
    paletteRow.innerHTML = '';
    for (const c of [fit.skin.lit, fit.skin.mid, fit.skin.shadow, fit.skin.deep, fit.hair.lit, fit.hair.base]) {
      const chip = document.createElement('div');
      chip.style.cssText = `width:26px;height:16px;background:rgb(${c[0]},${c[1]},${c[2]});border:1px solid #999;`;
      paletteRow.append(chip);
    }
  };

  const btn = (label: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'width:100%;padding:6px;margin:4px 0;';
    return b;
  };

  const pixelsOf = (layerId: string): { buf: Uint8ClampedArray; w: number; h: number } => {
    const store = doc.getRaster(layerId);
    if (!store) throw new Error('该图层没有像素（先栅格化/选择有像素的图层）');
    const buf = new Uint8ClampedArray(store.width * store.height * 4);
    store.exportTo(buf, store.width);
    return { buf, w: store.width, h: store.height };
  };

  const fitBtn = btn('① 面部读取拟合（抠图 + 密集读取 + 参数拟合）');
  body.append(fitBtn);
  let fit: FaceFitData | null = lastFit;
  fitBtn.addEventListener('click', async () => {
    try {
      fitBtn.disabled = true;
      const { buf, w, h } = pixelsOf(photoSel.value);
      say('抠图 + 密集读取中…');
      const matte = await mlSubjectMask(buf, w, h, 'u2netp');
      fit = fitFace({ W: w, H: h, data: buf }, matte, {});
      showPalette(fit);
      say(`拟合完成：肤色四档 + 光网格 ${fit.gcols}×${fit.grows} + 场 ${fit.fcols}×${fit.frows}${fit.landmarksUsed ? '（YuNet 行）' : '（实测行）'}`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      fitBtn.disabled = false;
    }
  });

  const baseBtn = btn('② 生成底图（我们的管线 × 拟合参数）');
  body.append(baseBtn);
  baseBtn.addEventListener('click', () => {
    try {
      baseBtn.disabled = true;
      if (!fit) throw new Error('先执行 ① 面部读取拟合');
      const w = doc.manifest?.canvas.width ?? 0, h = doc.manifest?.canvas.height ?? 0;
      if (!w || !h) throw new Error('无打开的文档');
      // scale the fitted parameters to the document (ratios travel, cells follow)
      const sfit = scaleFit(fit, w, h);
      const buf = new Uint8ClampedArray(w * h * 4);
      renderHead(buf, w, h, {
        w, h, mode: 'render', turn: 0, lightDeg: 90, elev: 25, ambient: 0.62,
        faceH: sfit.faceH, rowRatios: sfit.rows, eyeOffset: sfit.eyeOffset,
        fit: {
          skin: sfit.skin, hair: sfit.hair,
          grid: { cell: sfit.gcell, cols: sfit.gcols, rows: sfit.grows, mult: sfit.mult },
          residual: sfit.residual, fcell: sfit.fcell, fcols: sfit.fcols, frows: sfit.frows,
        },
      });
      const ok = doc.applyPixelsToLayer(paintSel.value, '面部底图', (data) => { data.set(buf.subarray(0, data.length)); });
      if (!ok) throw new Error('底图图层没有像素（新建空图层后先画一笔，或选择有像素的图层）');
      say('底图已生成（渲染自拟合参数——零照片像素）');
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      baseBtn.disabled = false;
    }
  });

  const strokeBtn = btn('③ 规划笔画（发丝/眉/睫毛簇/唇 — 笔画数据化）');
  body.append(strokeBtn);
  strokeBtn.addEventListener('click', async () => {
    try {
      strokeBtn.disabled = true;
      if (!fit) throw new Error('先执行 ① 面部读取拟合');
      const engine = await warmV2();
      if (!engine) throw new Error('绘画引擎未加载（wasm 缺失）');
      const cw = doc.manifest?.canvas.width ?? fit.W, ch = doc.manifest?.canvas.height ?? fit.H;
      const strokes = planStrokesForFace(scaleFit(fit, cw, ch), Number(seed.value) || 20261117, {
        hairStrands: Number(density.value) || 64, flyaways: 10,
      });
      const { buf, w, h } = pixelsOf(paintSel.value);
      const session = engine.session(buf as unknown as Uint8Array, w, h);
      for (const st of strokes) session.stroke({ brush: st.brush, points: st.points, seed: st.seed });
      const bytes = session.bytes;
      doc.applyPixelsToLayer(paintSel.value, '面部笔画', (data) => { data.set(bytes.subarray(0, data.length)); });
      session.free();
      say(`${strokes.length} 笔已画出（笔画即数据——可撤销/重放）`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      strokeBtn.disabled = false;
    }
  });

  body.append(status);

  panel = { body, close: () => { panel = null; } };
}
