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
import { parseFaceMaskWeb } from './ml-parse-web.js';
import { fitFace, planStrokesForFace, scaleFit, faceDetailRender, headSpecFromFit, planBoundarySoften, type FaceFitData } from '../../src/paint/face-fit.js';
import { renderHead } from '../../src/paint/facetemplate.js';
import { drawFaceOutline } from '../../src/paint/face-outline.js';
import { gridCompare } from '../../src/paint/grid-compare.js';
import { PARSE_OVERLAY_COLORS, faceParseClassIds, faceParseClassNames, faceParseCensus, rleDecodeFaceParse, rleEncodeFaceParse } from '../../src/paint/face-parse-core.js';
import { warmV2 } from './v2-brush.js';
import type { DocumentModel } from './document.js';
import type { GridCompareResult } from './compare.js';

let panel: { body: HTMLDivElement; close: () => void } | null = null;
let lastFit: FaceFitData | null = null;
/** the label map of the last parse run in this panel — until the document reloads */
let lastParse: { labels: Uint8Array; w: number; h: number; photoId: string } | null = null;

/** `hooks.loadSelection` receives a document-sized mask when 解析类别 → 载入选区 is pressed;
 *  `hooks.selectionBox` gives the active selection's box in a layer's own pixels — ⑥ parses
 *  that box when there is a selection (the op's `rect`), the whole layer when there is not. */
export function openFacePaintPanel(doc: DocumentModel, convTrail?: Array<{ layerId: string; tool: string; points: Array<{ x: number; y: number }>; size: number; strength: number }>, hooks?: { loadSelection?: (mask: Uint8Array) => void; gridHeat?: (r: GridCompareResult, rect: { x: number; y: number; w: number; h: number }) => void; selectionBox?: (layerId: string) => { x: number; y: number; w: number; h: number } | null }): void {
  if (panel) { panel.close(); return; }
  const shell = openShell('面部绘画 — 读取拟合 → 底图 → 笔画');
  const body = shell.body;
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
  // `filter` true = listed. (It was inverted from the panel's first day: the
  // photo list came out empty and the paint list held everything but images,
  // so no button could reach a layer.)
  const fillLayers = (sel: HTMLSelectElement, filter: (kind: string, group: boolean) => boolean, topmost = false): void => {
    sel.innerHTML = '';
    for (const l of doc.layers) {
      if (filter(l.kind, l.isGroup === true)) {
        const o = document.createElement('option');
        o.value = l.id; o.textContent = l.name || l.id;
        sel.append(o);
      }
    }
    if (!topmost || sel.options.length === 0) return;
    // a paint target defaults to the active layer, else the TOP of the stack:
    // the bottom is where the photo usually sits, and a button writes pixels
    const active = Array.from(sel.options).findIndex((o) => o.value === doc.activeLayerId);
    sel.selectedIndex = active >= 0 ? active : sel.options.length - 1;
  };

  const photoSel = select();
  fillLayers(photoSel, () => true);
  // the photo: a layer named like one, else the active layer, else the bottom
  {
    const opts = Array.from(photoSel.options);
    const named = opts.findIndex((o) => /photo|照片|底稿/i.test(o.textContent));
    const active = opts.findIndex((o) => o.value === doc.activeLayerId);
    photoSel.selectedIndex = named >= 0 ? named : active >= 0 ? active : 0;
  }
  const paintSel = select();
  fillLayers(paintSel, (kind, group) => kind === 'image' && !group, true);
  const outlineSel = select();
  fillLayers(outlineSel, (kind, group) => kind === 'image' && !group, true);

  row('照片图层', photoSel);
  row('底图图层', paintSel);
  row('线稿图层', outlineSel);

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

  const outlineBtn = btn('线稿层（大师工作流 L1：实测几何描线）');
  body.append(outlineBtn);
  outlineBtn.addEventListener('click', () => {
    try {
      outlineBtn.disabled = true;
      if (!fit) throw new Error('先执行 ① 面部读取拟合');
      const w = doc.manifest?.canvas.width ?? 0, h = doc.manifest?.canvas.height ?? 0;
      if (!w || !h) throw new Error('无打开的文档');
      const sfit = scaleFit(fit, w, h);
      const buf = new Uint8ClampedArray(w * h * 4);
      drawFaceOutline(buf, w, h, {
        w, h, ...headSpecFromFit(sfit),
        paper: fit.paper ?? [244, 241, 236],
      });
      const ok = doc.applyPixelsToLayer(outlineSel.value, '面部线稿', (data) => { data.set(buf.subarray(0, data.length)); });
      if (!ok) throw new Error('线稿图层没有像素（新建空图层后选择它）');
      say('线稿已生成——把该图层叠在照片上、不透明度 ~55% 对位：线贴住照片边缘 = 几何闸门通过，才进上色');
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      outlineBtn.disabled = false;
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

  // ⑥ 人脸解析 (v20): the 19-class semantic label map — the overlay shows
  // what the model sees, the census answers in words. The model ships with
  // the installer (and in the repo); a checkout without it → the button
  // says how to get it. The same labels the measured-upgrade reads consume
  // (per-side ear bands; feature shapes next).
  const parseBtn = btn('⑥ 人脸解析（语义掩码覆盖层 + 区域占比）');
  body.append(parseBtn);
  parseBtn.addEventListener('click', async () => {
    try {
      parseBtn.disabled = true;
      const { buf, w, h } = pixelsOf(photoSel.value);
      // a selection is the box (the op's rect): parsed whole, a portrait
      // loses an ear; without one the whole layer is parsed
      const box = hooks?.selectionBox?.(photoSel.value) ?? null;
      say(`人脸解析中（模型 ~50 MB，首次加载稍慢）${box ? `：选区框 ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.w)}×${Math.round(box.h)}` : ''}…`);
      const parse = await parseFaceMaskWeb(buf, w, h, box);
      if (!parse) throw new Error('解析模型不在（models/face-parse-r18.onnx，随应用安装）。开发检出里获取：curl -sL https://hf-mirror.com/thedemons/mirayu-models/resolve/main/bisenet-resnet18-celebamask/bisenet_resnet18.onnx -o models/face-parse-r18.onnx');
      const store = doc.getRaster(paintSel.value);
      if (!store) throw new Error('覆盖层没有像素（选择一个有像素的草稿层）');
      const bw = store.width, bh = store.height;
      const buf2 = new Uint8ClampedArray(bw * bh * 4);
      store.exportTo(buf2, bw);
      for (let i = 0; i < bw * bh; i++) {
        const c = PARSE_OVERLAY_COLORS[parse.labels[i]] ?? [255, 0, 255];
        buf2[i * 4] = c[0]; buf2[i * 4 + 1] = c[1]; buf2[i * 4 + 2] = c[2]; buf2[i * 4 + 3] = 255;
      }
      doc.applyPixelsToLayer(paintSel.value, '人脸解析覆盖', (data) => { data.set(buf2.subarray(0, data.length)); });
      // the label map is data, not just this overlay: it goes on the photo
      // layer as `faceParse` (v20) — what the agent's `setMask faceParse`
      // reads, and what 解析类别 below builds a mask from
      const photo = doc.layers.find((l) => l.id === photoSel.value);
      if (photo) {
        doc.withUndo('人脸解析', (m) => {
          photo.faceParse = { W: w, H: h, rle: rleEncodeFaceParse(parse.labels) };
          if (m.version < 20) m.version = 20;
        });
      }
      lastParse = { labels: parse.labels, w, h, photoId: photoSel.value };
      const census = faceParseCensus(parse.labels).map((c) => `c${c.cls}:${c.pct}%`).join(' ');
      say(`解析完成${box ? '（只解析了选区框，框外计为背景）' : ''}：${census}`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      parseBtn.disabled = false;
    }
  });

  // ⑥b 解析类别 → 选区 / 蒙版 — the `setMask faceParse` op's UI side. The
  // class is taken from the photo layer's stored label map (or the parse
  // just run) and mapped into document space through its transform.
  const classSel = select();
  for (const name of faceParseClassNames()) {
    const o = document.createElement('option');
    o.value = name;
    o.textContent = name;
    classSel.append(o);
  }
  classSel.value = 'hair';
  const classRow = row('解析类别', classSel);
  const toSelBtn = btn('载入选区');
  const toMaskBtn = btn('设为蒙版');
  toSelBtn.style.width = toMaskBtn.style.width = 'auto';
  toSelBtn.style.flex = toMaskBtn.style.flex = '1';
  classRow.append(toSelBtn, toMaskBtn);
  /** the chosen class of the photo layer's label map as a document-sized 0..255 mask */
  const classMaskInDoc = (): Uint8Array | null => {
    const photoId = lastParse?.photoId ?? photoSel.value;
    const photo = doc.layers.find((l) => l.id === photoId);
    const wants = faceParseClassIds(classSel.value);
    if (!doc.manifest || !photo || wants === null) return null;
    const want = new Set(wants); // a name may mean several labels (the whole mouth)
    let labels: Uint8Array;
    let w: number, h: number;
    if (lastParse && lastParse.photoId === photoId) {
      ({ labels, w, h } = lastParse);
    } else {
      // a parse stored by an earlier session (or by the agent): decode it
      const fp = photo.faceParse as { W: number; H: number; rle: number[] } | undefined;
      if (!fp) return null;
      const decoded = rleDecodeFaceParse(fp.rle, fp.W, fp.H);
      if (!decoded) return null;
      labels = decoded;
      w = fp.W;
      h = fp.H;
    }
    const t = photo.transform;
    if (t?.rotation) throw new Error('照片图层有旋转：请先栅格化变换');
    const src = document.createElement('canvas');
    src.width = w;
    src.height = h;
    const scx = src.getContext('2d')!;
    const id = scx.createImageData(w, h);
    for (let i = 0; i < labels.length; i++) {
      const v = want.has(labels[i]) ? 255 : 0;
      id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v;
      id.data[i * 4 + 3] = 255;
    }
    scx.putImageData(id, 0, 0);
    const dst = document.createElement('canvas');
    dst.width = doc.manifest.canvas.width;
    dst.height = doc.manifest.canvas.height;
    const dcx = dst.getContext('2d')!;
    dcx.drawImage(src, t?.x ?? 0, t?.y ?? 0, t?.width ?? w, t?.height ?? h);
    const d = dcx.getImageData(0, 0, dst.width, dst.height).data;
    const out = new Uint8Array(dst.width * dst.height);
    for (let i = 0, q = 0; i < d.length; i += 4, q++) out[q] = d[i];
    return out;
  };
  toSelBtn.addEventListener('click', () => {
    try {
      const mask = classMaskInDoc();
      if (!mask) throw new Error('还没有解析结果（先点 ⑥ 人脸解析）');
      if (!hooks?.loadSelection) throw new Error('此面板没有接入选区');
      hooks.loadSelection(mask);
      say(`已载入选区：${classSel.value}`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    }
  });
  toMaskBtn.addEventListener('click', () => {
    try {
      const id = doc.activeLayerId;
      const mask = classMaskInDoc();
      if (!mask) throw new Error('还没有解析结果（先点 ⑥ 人脸解析）');
      if (!id) throw new Error('没有活动图层');
      if (!doc.applySelectionAsMask(id, mask)) throw new Error('当前图层不能挂蒙版（组或调整层请先载入选区）');
      say(`已设为「${doc.layers.find((l) => l.id === id)?.name ?? id}」的蒙版：${classSel.value}`);
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    }
  });

  // ⑦ 网格对比 (the SEE capability's UI side): the same shared kernel the
  // agent's compo_face_grid and the verify script answer with — 10×12
  // per-cell ΔE + edge energy, worst cells ranked. Numbers in the status
  // line; the heat is drawn OVER the canvas (视图 › 网格热图 开/关) — it
  // used to be baked into the paint layer's pixels, destroying them.
  const gridBtn = btn('⑦ 网格对比（照片 vs 渲染 逐格 ΔE——客观点的「哪里」）');
  body.append(gridBtn);
  gridBtn.addEventListener('click', () => {
    try {
      gridBtn.disabled = true;
      const photo = pixelsOf(photoSel.value);
      const paint = pixelsOf(paintSel.value);
      if (photo.w !== paint.w || photo.h !== paint.h) throw new Error(`尺寸不同：照片 ${photo.w}×${photo.h} vs 渲染 ${paint.w}×${paint.h}`);
      const r = gridCompare(photo.buf, paint.buf, photo.w, photo.h, 10, 12);
      const worst = [...r.cells].sort((a, b) => b.dE - a.dE).slice(0, 5)
        .map((k) => `c${k.c}r${k.r}:${k.dE.toFixed(0)}`).join(' ');
      say(`meanΔE=${r.meanDE.toFixed(1)}  p90=${r.p90DE.toFixed(1)}  max=${r.maxDE.toFixed(1)}  最差: ${worst} （门 ≤15：${r.meanDE <= 15 ? '绿' : '红'}）`);
      // the heat over the canvas: where the paint layer's raster sits in the document
      if (hooks?.gridHeat) {
        const m = doc.manifest;
        const layer = doc.layers.find((l) => l.id === paintSel.value);
        const t = layer?.transform;
        const whole = !m || !t || (photo.w === m.canvas.width && photo.h === m.canvas.height);
        hooks.gridHeat(r, whole && m ? { x: 0, y: 0, w: m.canvas.width, h: m.canvas.height } : { x: t?.x ?? 0, y: t?.y ?? 0, w: t?.width ?? photo.w, h: t?.height ?? photo.h });
      }
    } catch (e) {
      say(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      gridBtn.disabled = false;
    }
  });

  body.append(status);

  // the menu toggles the panel, so closing takes the dialog off the screen
  // too (it used to only forget it: the next open left a second one behind),
  // and the head's 确定 / 取消 close it — every button above applies at once
  const close = (): void => {
    shell.close();
    panel = null;
  };
  panel = { body, close };
  const head = body.closest('.dialog')!;
  head.querySelector('[data-act="ok"]')!.addEventListener('click', close);
  head.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
}
