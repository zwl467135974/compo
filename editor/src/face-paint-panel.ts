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
import { fitFace, planStrokesForFace, scaleFit, faceDetailRender, headSpecFromFit, planBoundarySoften, type FaceFitData } from '../../src/paint/face-fit.js';
import { renderHead } from '../../src/paint/facetemplate.js';
import { warmV2 } from './v2-brush.js';
import type { DocumentModel } from './document.js';

let panel: { body: HTMLDivElement; close: () => void } | null = null;
let lastFit: FaceFitData | null = null;

export function openFacePaintPanel(doc: DocumentModel, convTrail?: Array<{ layerId: string; tool: string; points: Array<{ x: number; y: number }>; size: number; strength: number }>): void {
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

  const locks = document.createElement('input');
  locks.type = 'number'; locks.value = '26';
  locks.style.cssText = 'flex:1;';
  row('发缕数（0=平铺发丝）', locks);

  const glints = document.createElement('input');
  glints.type = 'number'; glints.value = '22';
  glints.style.cssText = 'flex:1;';
  row('反光条数（发流方向的亮条）', glints);

  const detailBoxes: Array<{ name: string; el: HTMLInputElement }> = [];
  const detailRow = document.createElement('div');
  detailRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;font-size:12px;';
  for (const name of ['eyeL', 'eyeR', 'earL', 'earR', 'mouth', 'nose']) {
    const l = document.createElement('label');
    l.style.cssText = 'display:flex;align-items:center;gap:2px;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = name.startsWith('ear') || name === 'mouth';
    l.append(cb, document.createTextNode(name));
    detailRow.append(l);
    detailBoxes.push({ name, el: cb });
  }
  body.append(detailRow);

  const detailScale = document.createElement('input');
  detailScale.type = 'number'; detailScale.value = '3'; detailScale.min = '2'; detailScale.max = '6';
  detailScale.style.cssText = 'flex:1;';
  row('重绘倍率', detailScale);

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
        ...headSpecFromFit(sfit),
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

  const strokeBtn = btn('③ 规划笔画（发缕/眉/睫毛簇/唇 — 笔画数据化）');
  body.append(strokeBtn);
  strokeBtn.addEventListener('click', async () => {
    try {
      strokeBtn.disabled = true;
      if (!fit) throw new Error('先执行 ① 面部读取拟合');
      const engine = await warmV2();
      if (!engine) throw new Error('绘画引擎未加载（wasm 缺失）');
      const cw = doc.manifest?.canvas.width ?? fit.W, ch = doc.manifest?.canvas.height ?? fit.H;
      const locksN = Number(locks.value) || 0;
      const strokes = planStrokesForFace(scaleFit(fit, cw, ch), Number(seed.value) || 20261117, {
        ...(locksN > 0 ? { hairLocks: locksN } : { hairStrands: 64 }), flyaways: 10, glints: Number(glints.value) || 0,
      });
      const { buf, w, h } = pixelsOf(paintSel.value);
      const session = engine.session(buf as unknown as Uint8Array, w, h);
      for (const st of strokes) session.stroke({ brush: st.brush, points: st.points, seed: st.seed });
      const bytes = session.bytes;
      doc.applyPixelsToLayer(paintSel.value, '面部笔画', (data) => { data.set(bytes.subarray(0, data.length)); });
      session.free();
      say(`${strokes.length} 笔已画出（${locksN > 0 ? `发缕 ${locksN} 组` : '平铺发丝'}——笔画即数据，可撤销/重放）`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      strokeBtn.disabled = false;
    }
  });

  const detailBtn = btn('④ 局部高精度重绘（勾选区域 × 倍率，超采样回写底图）');
  body.append(detailBtn);
  detailBtn.addEventListener('click', () => {
    try {
      detailBtn.disabled = true;
      if (!fit) throw new Error('先执行 ① 面部读取拟合');
      const regions = detailBoxes.filter((b) => b.el.checked).map((b) => b.name);
      if (!regions.length) throw new Error('至少勾选一个区域');
      const { buf, w, h } = pixelsOf(paintSel.value);
      const S = Math.max(2, Math.min(6, Number(detailScale.value) || 3));
      // faceDetailRender scales the fit to the canvas itself
      faceDetailRender(buf, w, h, fit, regions, S);
      const ok = doc.applyPixelsToLayer(paintSel.value, '局部高精度重绘', (data) => { data.set(buf.subarray(0, data.length)); });
      if (!ok) throw new Error('底图图层没有像素');
      say(`已重绘 ${regions.join(', ')} @${S}×（超采样回写——只动勾选的区域）`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      detailBtn.disabled = false;
    }
  });

  // ⑤ 边界柔化 (v16/v17): small blur records walking the MEASURED
  // silhouette edges (face outline per side, curtains, the hairline sweep)
  // through the shared conv kernels — the same records convStrokes
  // persists, so the agent replays the exact pass
  const softenBtn = btn('⑤ 边界柔化（实测轮廓/发幕/发际线行走的模糊——软焦收尾）');
  body.append(softenBtn);
  softenBtn.addEventListener('click', async () => {
    try {
      softenBtn.disabled = true;
      if (!fit) throw new Error('先执行 ① 面部读取拟合');
      const w = doc.manifest?.canvas.width ?? 0, h = doc.manifest?.canvas.height ?? 0;
      if (!w || !h) throw new Error('无打开的文档');
      const records = planBoundarySoften(scaleFit(fit, w, h));
      const { buf, w: bw, h: bh } = pixelsOf(paintSel.value);
      const { RasterStore } = await import('../../src/paint/tiles.js');
      const { convStamp } = await import('../../src/paint/conv.js');
      const store = new RasterStore(bw, bh);
      store.loadFrom(buf, bw);
      for (const cr of records) {
        const st: import('../../src/paint/conv.js').ConvStroke = {
          kind: cr.tool,
          radius: Math.max(1, cr.size / 2),
          strength: cr.strength,
          spacing: Math.max(2, cr.size * 0.15),
          last: null, selLocal: null,
          before: new Map(), touched: new Set(),
          tip: null, tipW: 0, tipH: 0,
        };
        const pts = cr.points;
        convStamp(store, st, pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / st.spacing));
          for (let k = 1; k <= steps; k++) {
            convStamp(store, st, a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
          }
        }
      }
      store.exportTo(buf, bw);
      const ok = doc.applyPixelsToLayer(paintSel.value, '边界柔化', (data) => { data.set(buf.subarray(0, data.length)); });
      if (!ok) throw new Error('底图图层没有像素');
      // the human→data trail: the export writes these as convStrokes ops
      if (convTrail) {
        for (const cr of records) convTrail.push({ layerId: paintSel.value, tool: cr.tool, points: cr.points, size: cr.size, strength: cr.strength });
      }
      say(`${records.length} 条柔化记录已应用（轮廓/发幕/发际线 ${records.reduce((s2, r) => s2 + r.points.length, 0)} 点——记录随导出走 convStrokes）`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      softenBtn.disabled = false;
    }
  });

  body.append(status);

  panel = { body, close: () => { panel = null; } };
}
