/**
 * Adjustment & effects dialogs. One generic dialog shell + typed editors per
 * adjustment kind and the effects stack. Inputs patch the layer LIVE (the
 * composite updates as you drag — that's the preview); OK takes one undo
 * entry with the pre-dialog snapshot, Cancel restores it.
 */
import type { Adjustment, BlendMode, Layer, LayerEffects, ShapeStrokeSpec } from '../../src/types.js';
import { BLEND_MODES } from '../../src/types.js';
import { applyAdjustment, curveAt } from '../../src/adjustments.js';
import { rasterizeTextToCanvas } from './text-tool.js';
import type { DocumentModel } from './document.js';
import type { Backend } from './backend.js';
import type { Selection } from './selection.js';
import { histogramPicture, histogramStrip, heightsOf, type HistPicture } from './histogram.js';
import { applyLayerWarp, geometryCorners, type GeometrySpec } from './distort.js';

export interface DialogHandle {
  close(): void;
}

function hex(c: [number, number, number]): string {
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}
function toHex(v: string): [number, number, number] {
  return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)];
}

export function openShell(title: string): { body: HTMLDivElement; close: () => void } {
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>${title}</span><span class="dialog-actions"><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div><div class="dialog-body"></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const close = (): void => wrap.remove();
  return { body: box.querySelector('.dialog-body')!, close };
}

function slider(parent: HTMLElement, label: string, min: number, max: number, value: number, step = 1, onInput?: (v: number) => void): HTMLInputElement {
  const row = document.createElement('label');
  row.className = 'dlg-row';
  row.innerHTML = `<span>${label}</span>`;
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const out = document.createElement('span');
  out.textContent = String(value);
  input.addEventListener('input', () => {
    out.textContent = String(Number(input.value));
    onInput?.(Number(input.value));
  });
  row.append(input, out);
  parent.append(row);
  return input;
}

function colorRow(parent: HTMLElement, label: string, value: string, onInput: (v: string) => void): void {
  const row = document.createElement('label');
  row.className = 'dlg-row';
  row.innerHTML = `<span>${label}</span>`;
  const input = document.createElement('input');
  input.type = 'color';
  input.value = value;
  input.addEventListener('input', () => onInput(input.value));
  row.append(input);
  parent.append(row);
}

const ADJ_LABELS: Array<{ kind: Adjustment['type']; label: string; defaults: () => Adjustment }> = [
  { kind: 'exposure', label: '曝光', defaults: () => ({ type: 'exposure', exposure: 0 }) },
  { kind: 'levels', label: '色阶', defaults: () => ({ type: 'levels', inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 }) },
  { kind: 'curves', label: '曲线', defaults: () => ({ type: 'curves', points: [{ x: 0, y: 0 }, { x: 255, y: 255 }] }) },
  { kind: 'hue-saturation', label: '色相/饱和度', defaults: () => ({ type: 'hue-saturation', hue: 0, saturation: 0, lightness: 0 }) },
  { kind: 'gradient-map', label: '渐变映射', defaults: () => ({ type: 'gradient-map', stops: [{ pos: 0, color: [0, 0, 0] }, { pos: 1, color: [255, 255, 255] }] }) },
  { kind: 'black-white', label: '黑白', defaults: () => ({ type: 'black-white', red: 0.3, green: 0.59, blue: 0.11 }) },
  { kind: 'color-balance', label: '色彩平衡', defaults: () => ({ type: 'color-balance', shadow: [0, 0, 0], mid: [0, 0, 0], highlight: [0, 0, 0], preserveLuminosity: true }) },
  { kind: 'gaussian-blur', label: '高斯模糊', defaults: () => ({ type: 'gaussian-blur', radius: 4 }) },
  { kind: 'motion-blur', label: '动感模糊', defaults: () => ({ type: 'motion-blur', angle: 0, distance: 20 }) },
  { kind: 'progressive-blur', label: '渐进模糊', defaults: () => ({ type: 'progressive-blur', from: 0, to: 20 }) },
  { kind: 'field-blur', label: '场景模糊（锚点）', defaults: () => ({ type: 'field-blur', pins: [{ x: 100, y: 80, blur: 12 }] }) },
  { kind: 'tilt-shift', label: '倾斜位移模糊', defaults: () => ({ type: 'tilt-shift', blur: 14, band: 0.25, falloff: 0.35 }) },
  { kind: 'iris-blur', label: '光圈模糊', defaults: () => ({ type: 'iris-blur', cx: 200, cy: 150, rx: 120, ry: 90, blur: 16, angle: 0, feather: 0.5 }) },
  { kind: 'radial-blur', label: '径向模糊', defaults: () => ({ type: 'radial-blur', amount: 30, mode: 'spin' }) },
  { kind: 'halftone', label: '半调图案', defaults: () => ({ type: 'halftone', size: 6, shape: 'circle', contrast: 0 }) },
  { kind: 'camera-raw', label: 'Camera Raw', defaults: () => ({ type: 'camera-raw' }) },
  { kind: 'add-noise', label: '添加杂色', defaults: () => ({ type: 'add-noise', amount: 10, monochromatic: false, seed: 1 }) },
  { kind: 'grain', label: '颗粒', defaults: () => ({ type: 'grain', amount: 25, size: 3, seed: 1 }) },
  { kind: 'vignette', label: '暗角', defaults: () => ({ type: 'vignette', amount: 0.6, feather: 0.5 }) },
  { kind: 'bloom', label: '辉光', defaults: () => ({ type: 'bloom', size: 12, threshold: 160, intensity: 0.5 }) },
  { kind: 'dither', label: '抖动', defaults: () => ({ type: 'dither', matrix: 'bayer4', strength: 0.5 }) },
  { kind: 'scanlines', label: '扫描线', defaults: () => ({ type: 'scanlines', spacing: 3, thickness: 1, opacity: 0.4 }) },
  { kind: 'tonal-contrast', label: '色调对比', defaults: () => ({ type: 'tonal-contrast', highlight: 20, mid: 10, shadow: 15 }) },
  { kind: 'rgb-split', label: 'RGB 色散', defaults: () => ({ type: 'rgb-split', amount: 12, radial: false, blur: 0 }) },
  { kind: 'lens-effects', label: '镜头光效', defaults: () => ({
    type: 'lens-effects', effect: 'anamorphic',
    threshold: 90, flareAmount: 50, flareLength: 60, flareBlue: 80,
    starAmount: 50, starLength: 12, starPoints: 6, starAngle: 15,
    mistStrength: 50, mistSize: 30,
    prismAmount: 80, prismCopies: 5, prismOffset: 6, prismAngle: 180, prismBothWays: false, prismBlur: 0, prismFringe: 30,
    bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: 'round', volumetricAmount: 60, volumetricDecay: 70, volumetricLength: 45, volumetricX: -1, volumetricY: -1,
  }) },
  { kind: 'sharpen', label: '锐化', defaults: () => ({ type: 'sharpen', amount: 40, radius: 2 }) },
  { kind: 'denoise', label: '降噪（中值）', defaults: () => ({ type: 'denoise', strength: 50 }) },
  { kind: 'denoise-nlm', label: '降噪（NLM）', defaults: () => ({ type: 'denoise-nlm', strength: 50 }) },
  { kind: 'lens-correction', label: '镜头校正', defaults: () => ({ type: 'lens-correction', distortion: 0 }) },
  { kind: 'chromatic-aberration', label: '去色差', defaults: () => ({ type: 'chromatic-aberration', amount: 100 }) },
  { kind: 'defringe', label: '去紫边/绿边', defaults: () => ({ type: 'defringe', purpleAmount: 50, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120 }) },
  { kind: 'lens-vignette', label: '暗角校正', defaults: () => ({ type: 'lens-vignette', amount: 50, midpoint: 50 }) },
  { kind: 'calibration', label: '校准', defaults: () => ({ type: 'calibration', shadowTint: 0, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 }) },
];

export function adjustmentKindMenu(): Array<{ label: string; kind: Adjustment['type'] }> {
  return ADJ_LABELS.map((a) => ({ label: a.label, kind: a.kind }));
}

export function defaultAdjustment(kind: Adjustment['type']): Adjustment {
  return ADJ_LABELS.find((a) => a.kind === kind)!.defaults();
}

/** Opens the editor for an existing adjustment layer's settings. */
export function openAdjustmentDialog(doc: DocumentModel, layer: Layer, onClosed: () => void): void {
  const adj = layer.adjustment!;
  const before = doc.snapshot();
  const { body, close } = openShell(layer.name ?? `调整 — ${adj.type}`);
  // what the adjustment reads, histogrammed once: the sliders below change
  // what comes out of it, not what goes in
  const input = adj.type === 'levels' || adj.type === 'curves' ? histogramPicture(doc, layer.id) : null;

  const build = (): void => {
    body.replaceChildren();
    if (adj.type === 'exposure') {
      slider(body, '曝光（档）', -10, 10, adj.exposure, 0.1, (v) => { adj.exposure = v; doc.recompose(); });
    } else if (adj.type === 'levels') {
      body.append(histogramStrip(input));
      slider(body, '输入黑场', 0, 254, adj.inBlack, 1, (v) => { adj.inBlack = Math.min(v, adj.inWhite - 1); doc.recompose(); });
      slider(body, '输入白场', 1, 255, adj.inWhite, 1, (v) => { adj.inWhite = Math.max(v, adj.inBlack + 1); doc.recompose(); });
      slider(body, 'Gamma', 0.01, 10, adj.gamma, 0.01, (v) => { adj.gamma = v; doc.recompose(); });
      slider(body, '输出黑场', 0, 255, adj.outBlack, 1, (v) => { adj.outBlack = Math.min(v, adj.outWhite); doc.recompose(); });
      slider(body, '输出白场', 0, 255, adj.outWhite, 1, (v) => { adj.outWhite = Math.max(v, adj.outBlack); doc.recompose(); });
    } else if (adj.type === 'curves') {
      buildCurves(body, adj, doc, input);
    } else if (adj.type === 'hue-saturation') {
      slider(body, '色相', -180, 180, adj.hue, 1, (v) => { adj.hue = v; doc.recompose(); });
      slider(body, '饱和度', -100, 100, adj.saturation, 1, (v) => { adj.saturation = v; doc.recompose(); });
      slider(body, '明度', -100, 100, adj.lightness, 1, (v) => { adj.lightness = v; doc.recompose(); });
    } else if (adj.type === 'gradient-map') {
      buildGradientMap(body, adj, doc, build);
    } else if (adj.type === 'black-white') {
      slider(body, '红', 0, 2, adj.red, 0.01, (v) => { adj.red = v; doc.recompose(); });
      slider(body, '绿', 0, 2, adj.green, 0.01, (v) => { adj.green = v; doc.recompose(); });
      slider(body, '蓝', 0, 2, adj.blue, 0.01, (v) => { adj.blue = v; doc.recompose(); });
    } else if (adj.type === 'color-balance') {
      const bands: Array<['shadow' | 'mid' | 'highlight', string]> = [['shadow', '阴影'], ['mid', '中间调'], ['highlight', '高光']];
      const chans: Array<[0 | 1 | 2, string]> = [[0, '青-红'], [1, '洋红-绿'], [2, '黄-蓝']];
      for (const [band, bandLabel] of bands) {
        for (const [ch, chLabel] of chans) {
          slider(body, `${bandLabel} ${chLabel}`, -100, 100, adj[band][ch], 1, (v) => { adj[band][ch] = v; doc.recompose(); });
        }
      }
      const pl = document.createElement('label');
      pl.className = 'dlg-row';
      pl.innerHTML = `<span>保留明度</span><input type="checkbox" ${adj.preserveLuminosity !== false ? 'checked' : ''}>`;
      (pl.querySelector('input') as HTMLInputElement).addEventListener('change', (e) => {
        adj.preserveLuminosity = (e.target as HTMLInputElement).checked;
        doc.recompose();
      });
      body.append(pl);
    } else if (adj.type === 'gaussian-blur') {
      slider(body, '半径', 0.1, 250, adj.radius, 0.1, (v) => { adj.radius = v; doc.recompose(); });
    } else if (adj.type === 'iris-blur') {
      slider(body, '模糊 (px)', 0, 250, adj.blur, 1, (v) => { adj.blur = v; doc.recompose(); });
      slider(body, '中心 X', 0, 4000, adj.cx, 1, (v) => { adj.cx = v; doc.recompose(); });
      slider(body, '中心 Y', 0, 4000, adj.cy, 1, (v) => { adj.cy = v; doc.recompose(); });
      slider(body, '横半轴', 1, 2000, adj.rx, 1, (v) => { adj.rx = v; doc.recompose(); });
      slider(body, '纵半轴', 1, 2000, adj.ry, 1, (v) => { adj.ry = v; doc.recompose(); });
      slider(body, '角度', -180, 180, adj.angle ?? 0, 1, (v) => { adj.angle = v; doc.recompose(); });
      slider(body, '羽化', 0, 1, adj.feather ?? 0.5, 0.01, (v) => { adj.feather = v; doc.recompose(); });
      const bk = adj.bokeh ?? {};
      const bkSlider = (label2: string, key: 'brightness' | 'saturation' | 'threshold', dflt: number): void => {
        slider(body, label2, 0, 1, bk[key] ?? dflt, 0.01, (v) => {
          adj.bokeh = { brightness: bk.brightness ?? 0, saturation: bk.saturation ?? 0, threshold: bk.threshold ?? 0.5, [key]: v };
          doc.recompose();
        });
      };
      bkSlider('散景亮度', 'brightness', 0.6);
      bkSlider('散景饱和', 'saturation', 0.3);
      bkSlider('散景阈值', 'threshold', 0.5);
    } else if (adj.type === 'tilt-shift') {
      slider(body, '模糊 (px)', 0, 250, adj.blur, 1, (v) => { adj.blur = v; doc.recompose(); });
      slider(body, '角度', -180, 180, adj.angle ?? 0, 1, (v) => { adj.angle = v; doc.recompose(); });
      slider(body, '清晰带中心', 0, 1, adj.center ?? 0.5, 0.01, (v) => { adj.center = v; doc.recompose(); });
      slider(body, '清晰带宽', 0, 1, adj.band ?? 0.2, 0.01, (v) => { adj.band = v; doc.recompose(); });
      slider(body, '过渡距离', 0, 1, adj.falloff ?? 0.3, 0.01, (v) => { adj.falloff = v; doc.recompose(); });
      const hintTs = document.createElement('p');
      hintTs.className = 'hint';
      hintTs.textContent = '散景（高光保持）走 agent/JSON：bokeh { brightness, saturation, threshold } 各 0..1。';
      body.append(hintTs);
    } else if (adj.type === 'radial-blur') {
      slider(body, '数量', 0, adj.mode === 'zoom' ? 200 : 360, adj.amount, 1, (v) => { adj.amount = v; doc.recompose(); });
      const mode = document.createElement('label');
      mode.className = 'dlg-row';
      mode.innerHTML = `<span>方式</span><select><option value="spin"${adj.mode === 'spin' ? ' selected' : ''}>旋转</option><option value="zoom"${adj.mode === 'zoom' ? ' selected' : ''}>缩放</option></select>`;
      (mode.querySelector('select') as HTMLSelectElement).addEventListener('change', (e) => { adj.mode = (e.target as HTMLSelectElement).value as 'spin' | 'zoom'; doc.recompose(); });
      body.append(mode);
      slider(body, '中心 X', 0, 4000, adj.centerX ?? -1, 1, (v) => { adj.centerX = v < 0 ? undefined : v; doc.recompose(); });
      slider(body, '中心 Y', 0, 4000, adj.centerY ?? -1, 1, (v) => { adj.centerY = v < 0 ? undefined : v; doc.recompose(); });
    } else if (adj.type === 'halftone') {
      slider(body, '单元 (px)', 1, 64, adj.size, 1, (v) => { adj.size = Math.max(1, Math.round(v)); doc.recompose(); });
      const shape = document.createElement('label');
      shape.className = 'dlg-row';
      shape.innerHTML = `<span>形状</span><select><option value="circle"${adj.shape === 'circle' ? ' selected' : ''}>圆点</option><option value="dot"${adj.shape === 'dot' ? ' selected' : ''}>方点</option><option value="line"${adj.shape === 'line' ? ' selected' : ''}>线条</option></select>`;
      (shape.querySelector('select') as HTMLSelectElement).addEventListener('change', (e) => { adj.shape = (e.target as HTMLSelectElement).value as 'circle' | 'dot' | 'line'; doc.recompose(); });
      body.append(shape);
      slider(body, '对比', -100, 100, adj.contrast ?? 0, 1, (v) => { adj.contrast = v; doc.recompose(); });
      const hint2 = document.createElement('p');
      hint2.className = 'hint';
      hint2.textContent = '颜色用 JSON/agent 设置（color / background，各 [r,g,b]）；默认黑点白底。';
      body.append(hint2);
    } else if (adj.type === 'field-blur') {
      const pins = adj.pins;
      const hint3 = document.createElement('p');
      hint3.className = 'hint';
      hint3.textContent = `${pins.length} 个锚点（每点 x/y/blur px）——锚点编辑走 agent/JSON（compo_apply 的 updateLayer）。`;
      body.append(hint3);
      for (const [i, pin] of pins.entries()) {
        slider(body, `锚点 ${i + 1} 模糊 (px)`, 0, 250, pin.blur, 1, (v) => { pin.blur = v; doc.recompose(); });
      }
    } else if (adj.type === 'motion-blur') {
      slider(body, '角度', -90, 90, adj.angle, 1, (v) => { adj.angle = v; doc.recompose(); });
      slider(body, '距离', 1, 2000, adj.distance, 1, (v) => { adj.distance = v; doc.recompose(); });
    } else if (adj.type === 'grain') {
      slider(body, '数量', 0, 400, adj.amount, 1, (v) => { adj.amount = v; doc.recompose(); });
      slider(body, '大小', 1, 10, adj.size, 1, (v) => { adj.size = v; doc.recompose(); });
      slider(body, '种子', 1, 9999, adj.seed ?? 1, 1, (v) => { adj.seed = v; doc.recompose(); });
    } else if (adj.type === 'vignette') {
      slider(body, '数量', 0, 1, adj.amount, 0.01, (v) => { adj.amount = v; doc.recompose(); });
      slider(body, '羽化', 0, 1, adj.feather, 0.01, (v) => { adj.feather = v; doc.recompose(); });
    } else if (adj.type === 'bloom') {
      slider(body, '大小', 1, 100, adj.size, 1, (v) => { adj.size = v; doc.recompose(); });
      slider(body, '阈值', 0, 255, adj.threshold, 1, (v) => { adj.threshold = v; doc.recompose(); });
      slider(body, '强度', 0, 1, adj.intensity, 0.01, (v) => { adj.intensity = v; doc.recompose(); });
    } else if (adj.type === 'dither') {
      const row = document.createElement('label');
      row.className = 'dlg-row';
      row.innerHTML = '<span>矩阵</span>';
      const sel = document.createElement('select');
      for (const m of ['bayer2', 'bayer4', 'bayer8'] as const) {
        const o = document.createElement('option');
        o.value = m; o.textContent = m;
        if (adj.matrix === m) o.selected = true;
        sel.append(o);
      }
      sel.addEventListener('change', () => { adj.matrix = sel.value as typeof adj.matrix; doc.recompose(); });
      row.append(sel);
      body.append(row);
      slider(body, '强度', 0, 1, adj.strength, 0.01, (v) => { adj.strength = v; doc.recompose(); });
    } else if (adj.type === 'scanlines') {
      slider(body, '间距', 1, 16, adj.spacing, 1, (v) => { adj.spacing = v; doc.recompose(); });
      slider(body, '粗细', 1, 16, adj.thickness, 1, (v) => { adj.thickness = v; doc.recompose(); });
      slider(body, '不透明度', 0, 1, adj.opacity, 0.01, (v) => { adj.opacity = v; doc.recompose(); });
    } else if (adj.type === 'sharpen') {
      slider(body, '数量', 0, 100, adj.amount, 1, (v) => { adj.amount = v; doc.recompose(); });
      slider(body, '半径', 1, 10, adj.radius, 1, (v) => { adj.radius = v; doc.recompose(); });
    } else if (adj.type === 'denoise') {
      slider(body, '强度', 0, 100, adj.strength, 1, (v) => { adj.strength = v; doc.recompose(); });
    } else if (adj.type === 'denoise-nlm') {
      slider(body, '强度', 0, 100, adj.strength, 1, (v) => { adj.strength = v; doc.recompose(); });
      slider(body, '保留细节', 0, 100, adj.preserveDetails ?? 50, 1, (v) => { adj.preserveDetails = v; doc.recompose(); });
      slider(body, '减少颜色杂色', 0, 100, adj.colorNoise ?? 50, 1, (v) => { adj.colorNoise = v; doc.recompose(); });
    } else if (adj.type === 'lens-correction') {
      slider(body, '移去扭曲（左桶形 右枕形）', -100, 100, adj.distortion, 1, (v) => { adj.distortion = v; doc.recompose(); });
    } else if (adj.type === 'chromatic-aberration') {
      slider(body, '数量', 0, 100, adj.amount, 1, (v) => { adj.amount = v; doc.recompose(); });
    } else if (adj.type === 'defringe') {
      slider(body, '紫边数量', 0, 100, adj.purpleAmount, 1, (v) => { adj.purpleAmount = v; doc.recompose(); });
      slider(body, '紫边色相下限', 0, 360, adj.purpleHueLow, 1, (v) => { adj.purpleHueLow = v; doc.recompose(); });
      slider(body, '紫边色相上限', 0, 360, adj.purpleHueHigh, 1, (v) => { adj.purpleHueHigh = v; doc.recompose(); });
      slider(body, '绿边数量', 0, 100, adj.greenAmount, 1, (v) => { adj.greenAmount = v; doc.recompose(); });
      slider(body, '绿边色相下限', 0, 360, adj.greenHueLow, 1, (v) => { adj.greenHueLow = v; doc.recompose(); });
      slider(body, '绿边色相上限', 0, 360, adj.greenHueHigh, 1, (v) => { adj.greenHueHigh = v; doc.recompose(); });
    } else if (adj.type === 'lens-vignette') {
      slider(body, '数量（左压暗 右提亮）', -100, 100, adj.amount, 1, (v) => { adj.amount = v; doc.recompose(); });
      slider(body, '中点（小=更靠内）', 0, 100, adj.midpoint, 1, (v) => { adj.midpoint = v; doc.recompose(); });
    } else if (adj.type === 'calibration') {
      slider(body, '阴影色调（左绿 右洋红）', -100, 100, adj.shadowTint, 1, (v) => { adj.shadowTint = v; doc.recompose(); });
      slider(body, '红原色 色相', -100, 100, adj.redHue, 1, (v) => { adj.redHue = v; doc.recompose(); });
      slider(body, '红原色 饱和度', -100, 100, adj.redSaturation, 1, (v) => { adj.redSaturation = v; doc.recompose(); });
      slider(body, '绿原色 色相', -100, 100, adj.greenHue, 1, (v) => { adj.greenHue = v; doc.recompose(); });
      slider(body, '绿原色 饱和度', -100, 100, adj.greenSaturation, 1, (v) => { adj.greenSaturation = v; doc.recompose(); });
      slider(body, '蓝原色 色相', -100, 100, adj.blueHue, 1, (v) => { adj.blueHue = v; doc.recompose(); });
      slider(body, '蓝原色 饱和度', -100, 100, adj.blueSaturation, 1, (v) => { adj.blueSaturation = v; doc.recompose(); });
    } else if (adj.type === 'tonal-contrast') {
      slider(body, '高光', -100, 100, adj.highlight, 1, (v) => { adj.highlight = v; doc.recompose(); });
      slider(body, '中间调', -100, 100, adj.mid, 1, (v) => { adj.mid = v; doc.recompose(); });
      slider(body, '阴影', -100, 100, adj.shadow, 1, (v) => { adj.shadow = v; doc.recompose(); });
    } else if (adj.type === 'rgb-split') {
      slider(body, '色散距离（px）', 0, 200, adj.amount, 1, (v) => { adj.amount = v; doc.recompose(); });
      const row = document.createElement('label');
      row.className = 'dlg-row';
      row.innerHTML = '<span>径向（从中心散开）</span><input type="checkbox" ' + (adj.radial ? 'checked' : '') + '>';
      (row.querySelector('input') as HTMLInputElement).addEventListener('change', (e) => {
        adj.radial = (e.target as HTMLInputElement).checked;
        doc.recompose();
      });
      body.append(row);
      slider(body, '拖影（px）', 0, 100, adj.blur, 1, (v) => { adj.blur = v; doc.recompose(); });
    } else if (adj.type === 'lens-effects') {
      // Compositor's one-dialog model: pick the optic, its own sliders appear
      const EFFECTS: Array<[typeof adj.effect, string]> = [
        ['anamorphic', '变形宽银幕耀斑'], ['starburst', '星芒'], ['mist', '薄雾（黑柔）'],
        ['prism', '棱镜'], ['bokeh', '焦外光斑'], ['volumetric', '体积光'],
      ];
      const sel = document.createElement('select');
      sel.className = 'dlg-row';
      for (const [v, name] of EFFECTS) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = name;
        o.selected = v === adj.effect;
        sel.append(o);
      }
      sel.addEventListener('change', () => {
        adj.effect = sel.value as typeof adj.effect;
        doc.recompose();
        build();
      });
      const wrap = document.createElement('label');
      wrap.className = 'dlg-row';
      wrap.innerHTML = '<span>效果</span>';
      wrap.append(sel);
      body.append(wrap);
      slider(body, '阈值（亮度，>95 看面积）', 50, 100, adj.threshold, 1, (v) => { adj.threshold = v; doc.recompose(); });
      if (adj.effect === 'anamorphic') {
        slider(body, '强度', 0, 100, adj.flareAmount, 1, (v) => { adj.flareAmount = v; doc.recompose(); });
        slider(body, '长度（% 长边）', 1, 100, adj.flareLength, 1, (v) => { adj.flareLength = v; doc.recompose(); });
        slider(body, '镀膜蓝移', 0, 100, adj.flareBlue, 1, (v) => { adj.flareBlue = v; doc.recompose(); });
      } else if (adj.effect === 'starburst') {
        slider(body, '强度', 0, 100, adj.starAmount, 1, (v) => { adj.starAmount = v; doc.recompose(); });
        slider(body, '长度（% 长边）', 2, 40, adj.starLength, 1, (v) => { adj.starLength = v; doc.recompose(); });
        const pts = document.createElement('select');
        for (const n of [4, 6, 8, 12, 14]) {
          const o = document.createElement('option');
          o.value = String(n);
          o.textContent = `${n} 芒`;
          o.selected = n === adj.starPoints;
          pts.append(o);
        }
        pts.addEventListener('change', () => { adj.starPoints = Number(pts.value); doc.recompose(); });
        const pw = document.createElement('label');
        pw.className = 'dlg-row';
        pw.innerHTML = '<span>芒数</span>';
        pw.append(pts);
        body.append(pw);
        slider(body, '角度（°）', -180, 180, adj.starAngle, 1, (v) => { adj.starAngle = v; doc.recompose(); });
      } else if (adj.effect === 'mist') {
        slider(body, '强度', 0, 100, adj.mistStrength, 1, (v) => { adj.mistStrength = v; doc.recompose(); });
        slider(body, '范围', 0, 100, adj.mistSize, 1, (v) => { adj.mistSize = v; doc.recompose(); });
      } else if (adj.effect === 'prism') {
        slider(body, '强度', 0, 100, adj.prismAmount, 1, (v) => { adj.prismAmount = v; doc.recompose(); });
        slider(body, '重影数', 1, 8, adj.prismCopies, 1, (v) => { adj.prismCopies = Math.round(v); doc.recompose(); });
        slider(body, '步距（% 长边）', 0, 50, adj.prismOffset, 1, (v) => { adj.prismOffset = v; doc.recompose(); });
        slider(body, '方向（°，逆时针）', -180, 180, adj.prismAngle, 1, (v) => { adj.prismAngle = v; doc.recompose(); });
        const bw = document.createElement('label');
        bw.className = 'dlg-row';
        bw.innerHTML = `<span>双向重影</span><input type="checkbox" ${adj.prismBothWays ? 'checked' : ''}>`;
        (bw.querySelector('input') as HTMLInputElement).addEventListener('change', (e) => {
          adj.prismBothWays = (e.target as HTMLInputElement).checked;
          doc.recompose();
        });
        body.append(bw);
        slider(body, '柔化', 0, 100, adj.prismBlur, 1, (v) => { adj.prismBlur = v; doc.recompose(); });
        slider(body, '色散边缘', 0, 100, adj.prismFringe, 1, (v) => { adj.prismFringe = v; doc.recompose(); });
      } else if (adj.effect === 'volumetric') {
        slider(body, '强度', 0, 100, adj.volumetricAmount, 1, (v) => { adj.volumetricAmount = v; doc.recompose(); });
        slider(body, '衰减', 0, 100, adj.volumetricDecay, 1, (v) => { adj.volumetricDecay = v; doc.recompose(); });
        slider(body, '延伸（% 长边）', 1, 100, adj.volumetricLength, 1, (v) => { adj.volumetricLength = v; doc.recompose(); });
        const hint = document.createElement('p');
        hint.className = 'hint';
        hint.textContent = '光源默认取画面自身最亮处的重心；X/Y 各 -1 = 自动，0..1 为相对画布的固定位置（agent/JSON 也可设）。';
        body.append(hint);
        slider(body, '光源 X（-1 自动）', -1, 1, adj.volumetricX, 0.01, (v) => { adj.volumetricX = v; doc.recompose(); });
        slider(body, '光源 Y（-1 自动）', -1, 1, adj.volumetricY, 0.01, (v) => { adj.volumetricY = v; doc.recompose(); });
      } else {
        slider(body, '光斑半径（% 长边）', 0.5, 6, adj.bokehRadius, 0.1, (v) => { adj.bokehRadius = v; doc.recompose(); });
        slider(body, '光斑亮度', 0, 100, adj.bokehBrightness, 1, (v) => { adj.bokehBrightness = v; doc.recompose(); });
        slider(body, '边缘聚光', 0, 100, adj.bokehRing, 1, (v) => { adj.bokehRing = v; doc.recompose(); });
        const SHAPES: Array<[typeof adj.bokehShape, string]> = [
          ['round', '圆形（全开）'], ['hexagon', '六边形（光圈叶）'], ['oval', '长椭圆（变形）'], ['cats-eye', '猫眼（暗角夹持）'],
        ];
        const shape = document.createElement('select');
        for (const [v, name] of SHAPES) {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = name;
          o.selected = v === adj.bokehShape;
          shape.append(o);
        }
        shape.addEventListener('change', () => { adj.bokehShape = shape.value as typeof adj.bokehShape; doc.recompose(); });
        const sw = document.createElement('label');
        sw.className = 'dlg-row';
        sw.innerHTML = '<span>光圈形状</span>';
        sw.append(shape);
        body.append(sw);
      }
    } else if (adj.type === 'add-noise') {
      slider(body, '数量', 0.1, 400, adj.amount, 0.1, (v) => { adj.amount = v; doc.recompose(); });
      const mono = document.createElement('label');
      mono.className = 'dlg-row';
      mono.innerHTML = `<span>单色</span><input type="checkbox" ${adj.monochromatic ? 'checked' : ''}>`;
      (mono.querySelector('input') as HTMLInputElement).addEventListener('change', (e) => {
        adj.monochromatic = (e.target as HTMLInputElement).checked;
        doc.recompose();
      });
      body.append(mono);
      slider(body, '种子', 1, 9999, adj.seed ?? 1, 1, (v) => { adj.seed = v; doc.recompose(); });
    }
  };
  build();

  const finish = (accept: boolean): void => {
    if (accept) {
      doc.pushManifestHistory(before, `调整 ${adj.type}`);
    } else {
      doc.manifest = JSON.parse(before);
      doc.recompose();
    }
    close();
    onClosed();
  };
  const actions = document.querySelector('.dialog-actions')!;
  actions.querySelector('[data-act="ok"]')!.addEventListener('click', () => finish(true));
  actions.querySelector('[data-act="cancel"]')!.addEventListener('click', () => finish(false));
}

/** The channel a Curves graph edits: the composite curve, or one colour's —
 *  the colour curves run first, the composite one on top (docs/format.md). */
type CurveChannel = 'rgb' | 'red' | 'green' | 'blue';
const CURVE_CHANNELS: Array<[CurveChannel, string]> = [['rgb', 'RGB'], ['red', '红'], ['green', '绿'], ['blue', '蓝']];
/** A channel's curve colour, as Compositor's CurvesControls: white, red, green, blue. */
const CURVE_COLORS: Record<CurveChannel, string> = { rgb: '#ffffff', red: '#ff463b', green: '#33db4d', blue: '#4d8cff' };
/** A colour channel's graph runs from its colour to its opposite. */
const CURVE_TONES: Record<Exclude<CurveChannel, 'rgb'>, [number, number, number]> = { red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1] };
type CurvePoint = { x: number; y: number };
const straightCurve = (): CurvePoint[] => [{ x: 0, y: 0 }, { x: 255, y: 255 }];
/** The untouched diagonal, from black to white. */
const isStraightCurve = (pts: CurvePoint[]): boolean => pts.length === 2 && pts[0].x === 0 && pts[0].y === 0 && pts[1].x === 255 && pts[1].y === 255;
/** A graph tone, dark enough that the curve and the grid stay clear. */
const toneCss = (c: [number, number, number]): string => `rgb(${Math.round(c[0] * 0.32 * 255)}, ${Math.round(c[1] * 0.27 * 255)}, ${Math.round(c[2] * 0.36 * 255)})`;

function buildCurves(parent: HTMLElement, adj: Extract<Adjustment, { type: 'curves' }>, doc: DocumentModel, input: HistPicture | null): void {
  // the gestures are undiscoverable otherwise (audit ✗73)
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = '点击空白处添加控制点 · 拖动移动 · 双击控制点删除';
  parent.append(hint);
  let channel: CurveChannel = 'rgb';
  let dragIdx = -1;
  let selected: CurvePoint | null = null;
  /** the graph's curve; a colour's is made straight the first time it is touched */
  const points = (): CurvePoint[] => {
    if (channel === 'rgb') return adj.points;
    const own = adj.channels?.[channel];
    if (own) return own;
    adj.channels = { ...adj.channels, [channel]: straightCurve() };
    return adj.channels[channel]!;
  };
  const shown = (): CurvePoint[] => (channel === 'rgb' ? adj.points : adj.channels?.[channel] ?? straightCurve());
  const picker = document.createElement('div');
  picker.className = 'selmode-buttons curves-channels';
  const tabs: Partial<Record<CurveChannel, HTMLButtonElement>> = {};
  for (const [id, label] of CURVE_CHANNELS) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'selmode';
    tab.textContent = label;
    tab.addEventListener('click', () => {
      channel = id;
      dragIdx = -1;
      selected = null;
      draw();
    });
    tabs[id] = tab;
    picker.append(tab);
  }
  parent.append(picker);
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 256;
  cv.className = 'curves-canvas';
  parent.append(cv);
  const ctx = cv.getContext('2d')!;
  const readout = document.createElement('p');
  readout.className = 'hint curves-readout';
  parent.append(readout);
  const reset = document.createElement('button');
  reset.type = 'button';
  parent.append(reset);
  const toPx = (p: CurvePoint): [number, number] => [p.x, 255 - p.y];
  const toPoint = (px: number, py: number): CurvePoint => ({ x: Math.round(px), y: Math.round(255 - py) });
  const atPointer = (e: MouseEvent): CurvePoint => {
    const rect = cv.getBoundingClientRect();
    return toPoint(((e.clientX - rect.left) / rect.width) * 255, ((e.clientY - rect.top) / rect.height) * 255);
  };
  const near = (q: CurvePoint, p: CurvePoint): boolean => Math.abs(q.x - p.x) < 8 && Math.abs(q.y - p.y) < 12;
  /** the curve as the engine reads it: the spline through the points, not chords between them */
  const strokeCurve = (pts: CurvePoint[]): void => {
    const at = curveAt(pts);
    ctx.beginPath();
    for (let x = 0; x <= 255; x++) {
      if (x === 0) ctx.moveTo(x, 255 - at(x));
      else ctx.lineTo(x, 255 - at(x));
    }
    ctx.stroke();
  };

  const draw = (): void => {
    for (const [id, tab] of Object.entries(tabs) as Array<[CurveChannel, HTMLButtonElement | undefined]>) tab?.classList.toggle('active', id === channel);
    // on RGB, where the colour curves show too, it resets them all; on a colour, just that one
    reset.textContent = channel === 'rgb' ? '全部重置' : '重置曲线';
    ctx.clearRect(0, 0, 256, 256);
    if (channel === 'rgb') {
      ctx.fillStyle = '#1b1b1b';
      ctx.fillRect(0, 0, 256, 256);
      // the input's histogram under the grid
      if (input) {
        const h = heightsOf(input.hist.luma, 256);
        ctx.fillStyle = '#6a6a6a';
        for (let k = 0; k < h.length; k++) if (h[k] > 0) ctx.fillRect((k * 256) / h.length, 256 - h[k], 256 / h.length, h[k]);
      }
    } else {
      const color = CURVE_TONES[channel];
      const g = ctx.createLinearGradient(0, 0, 256, 256);
      g.addColorStop(0, toneCss(color));
      g.addColorStop(1, toneCss([1 - color[0], 1 - color[1], 1 - color[2]]));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 256, 256);
    }
    ctx.strokeStyle = '#3a3a3a';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 255; g += 32) {
      ctx.beginPath(); ctx.moveTo(g, 0); ctx.lineTo(g, 256); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, g); ctx.lineTo(256, g); ctx.stroke();
    }
    // on RGB each colour curve that has been touched shows behind, dashed, in
    // its colour — one left straight would only lie on the diagonal
    if (channel === 'rgb') {
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.5;
      for (const id of ['red', 'green', 'blue'] as const) {
        const pts = adj.channels?.[id];
        if (!pts || isStraightCurve(pts)) continue;
        ctx.strokeStyle = CURVE_COLORS[id];
        strokeCurve(pts);
      }
      ctx.setLineDash([]);
    }
    const pts = [...shown()].sort((a, b) => a.x - b.x);
    ctx.strokeStyle = channel === 'rgb' ? '#1473e6' : CURVE_COLORS[channel];
    ctx.lineWidth = 2;
    strokeCurve(pts);
    pts.forEach((p) => {
      const [x, y] = toPx(p);
      ctx.fillStyle = p === selected ? '#1473e6' : '#fff';
      ctx.fillRect(x - 3, y - 3, 6, 6);
    });
    readout.textContent = selected ? `输入 ${Math.round(selected.x)} · 输出 ${Math.round(selected.y)}` : '';
  };
  draw();

  /** an end of the curve keeps its x: the first and the last input are the black and the white point */
  const isEnd = (pts: CurvePoint[], q: CurvePoint): boolean => q.x === Math.min(...pts.map((p) => p.x)) || q.x === Math.max(...pts.map((p) => p.x));
  /** a colour curve left straight is the identity — out of the adjustment again */
  const dropIfStraight = (): void => {
    const channels = adj.channels;
    const own = channels?.[channel as Exclude<CurveChannel, 'rgb'>];
    if (!channels || !own || !isStraightCurve(own)) return;
    delete channels[channel as Exclude<CurveChannel, 'rgb'>];
    if (!channels.red && !channels.green && !channels.blue) delete adj.channels;
  };

  cv.addEventListener('pointerdown', (e) => {
    const p = atPointer(e);
    const pts = points();
    dragIdx = pts.findIndex((q) => near(q, p));
    if (dragIdx < 0 && pts.length < 32) {
      pts.push(p);
      dragIdx = pts.length - 1;
    }
    selected = pts[dragIdx] ?? null;
    // a drag that leaves the graph still runs until the pointer is let go
    cv.setPointerCapture(e.pointerId);
    doc.recompose();
    draw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (dragIdx < 0 || e.buttons !== 1) return;
    const p = atPointer(e);
    const pts = points();
    const q = pts[dragIdx];
    pts[dragIdx] = { x: isEnd(pts, q) ? q.x : Math.max(0, Math.min(255, p.x)), y: Math.max(0, Math.min(255, p.y)) };
    selected = pts[dragIdx];
    doc.recompose();
    draw();
  });
  cv.addEventListener('pointerup', () => (dragIdx = -1));
  cv.addEventListener('dblclick', (e) => {
    const p = atPointer(e);
    const pts = points();
    const idx = pts.findIndex((q) => near(q, p));
    if (idx < 0 || isEnd(pts, pts[idx])) return;
    pts.splice(idx, 1);
    selected = null;
    dropIfStraight();
    doc.recompose();
    draw();
  });
  reset.addEventListener('click', () => {
    if (channel === 'rgb') {
      adj.points = straightCurve();
      delete adj.channels;
    } else if (adj.channels) {
      delete adj.channels[channel as Exclude<CurveChannel, 'rgb'>];
      if (!adj.channels.red && !adj.channels.green && !adj.channels.blue) delete adj.channels;
    }
    selected = null;
    dragIdx = -1;
    doc.recompose();
    draw();
  });
}

/** The gradient-map's built-in ramps, shared with the gradient tool's
 *  停靠 presets (the tool also honours each stop's alpha). */
export const GRADIENT_BUILTIN_STOPS: Array<{ name: string; stops: Array<{ pos: number; color: [number, number, number] }> }> = [
  { name: '黑→白', stops: [{ pos: 0, color: [0, 0, 0] }, { pos: 1, color: [255, 255, 255] }] },
  { name: '蓝红黄', stops: [{ pos: 0, color: [0, 0, 255] }, { pos: 0.5, color: [255, 0, 0] }, { pos: 1, color: [255, 255, 0] }] },
  { name: '光谱', stops: [
    { pos: 0, color: [255, 0, 0] }, { pos: 0.2, color: [255, 255, 0] }, { pos: 0.4, color: [0, 255, 0] },
    { pos: 0.6, color: [0, 255, 255] }, { pos: 0.8, color: [0, 0, 255] }, { pos: 1, color: [255, 0, 255] },
  ] },
  { name: '紫→橙', stops: [{ pos: 0, color: [128, 0, 255] }, { pos: 1, color: [255, 128, 0] }] },
  { name: '深蓝→暖阳', stops: [{ pos: 0, color: [8, 16, 64] }, { pos: 0.55, color: [255, 96, 64] }, { pos: 1, color: [255, 224, 128] }] },
];

/** Custom gradient presets (localStorage), shared by the gradient-map
 *  dialog and the gradient tool's 停靠 list. */
export function loadGradientPresets(): { next: number; list: Array<{ name: string; stops: Array<{ pos: number; color: [number, number, number]; alpha?: number }> }> } {
  try {
    const v = JSON.parse(localStorage.getItem('compo.gradientPresets') ?? 'null');
    if (v && Array.isArray(v.list)) return v;
  } catch { /* corrupt store resets to empty */ }
  return { next: 1, list: [] };
}

export function saveGradientPreset(stops: Array<{ pos: number; color: [number, number, number]; alpha?: number }>): string {
  const store = loadGradientPresets();
  const name = `预设 ${store.next}`;
  store.next += 1;
  store.list.push({ name, stops });
  try { localStorage.setItem('compo.gradientPresets', JSON.stringify(store)); } catch { /* full/blocked storage */ }
  return name;
}

function buildGradientMap(parent: HTMLElement, adj: Extract<Adjustment, { type: 'gradient-map' }>, doc: DocumentModel, rebuild: () => void): void {
  // PS-style gradient bar (audit ✗65): stops drag directly on the bar,
  // double-click recolors, clicking empty track adds a stop
  const bar = document.createElement('div');
  bar.className = 'grad-bar';
  const stopsSorted = (): Array<{ pos: number; color: [number, number, number] }> =>
    [...adj.stops].sort((a, b) => a.pos - b.pos);
  const paintBar = (): void => {
    const sorted = stopsSorted();
    const css = sorted.length
      ? `linear-gradient(to right, ${sorted.map((s) => `rgb(${s.color.join(',')}) ${(s.pos * 100).toFixed(1)}%`).join(', ')})`
      : '#666';
    bar.style.background = css;
    [...bar.querySelectorAll('.grad-stop')].forEach((el) => el.remove());
    for (const s of adj.stops) {
      const h = document.createElement('div');
      h.className = 'grad-stop';
      h.style.left = `${s.pos * 100}%`;
      h.style.background = `rgb(${s.color.join(',')})`;
      h.title = `${Math.round(s.pos * 100)}% — 拖动移动，双击换色`;
      let dragFrom: { x: number; pos: number } | null = null;
      h.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        h.setPointerCapture(e.pointerId);
        dragFrom = { x: e.clientX, pos: s.pos };
      });
      h.addEventListener('pointermove', (e) => {
        if (!dragFrom) return;
        const rect = bar.getBoundingClientRect();
        s.pos = Math.max(0, Math.min(1, dragFrom.pos + (e.clientX - dragFrom.x) / rect.width));
        doc.recompose();
        paintBar();
      });
      h.addEventListener('pointerup', () => (dragFrom = null));
      h.addEventListener('dblclick', () => {
        const pick = document.createElement('input');
        pick.type = 'color';
        pick.value = hex([s.color[0], s.color[1], s.color[2]]);
        pick.addEventListener('input', () => {
          s.color = toHex(pick.value);
          doc.recompose();
          paintBar();
        });
        pick.addEventListener('change', () => pick.remove());
        pick.style.position = 'fixed';
        pick.style.left = '-100px';
        document.body.append(pick);
        pick.click();
      });
      bar.append(h);
    }
  };
  bar.addEventListener('pointerdown', (e) => {
    // click on empty track (not a handle) inserts a stop at that position
    if ((e.target as HTMLElement).classList.contains('grad-stop')) return;
    const rect = bar.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    // sample a color from the neighbors so the ramp doesn't jump
    const sorted = stopsSorted();
    const lo = sorted.filter((s) => s.pos <= pos).pop() ?? sorted[0];
    const hi = sorted.find((s) => s.pos >= pos) ?? sorted[sorted.length - 1];
    const span = hi && lo && hi !== lo ? hi.pos - lo.pos : 1;
    const t = hi && lo && hi !== lo ? (pos - lo.pos) / span : 0;
    const mix = lo?.color ?? [128, 128, 128];
    const mixHi = hi?.color ?? mix;
    adj.stops.push({
      pos,
      color: [0, 1, 2].map((c) => Math.round(mix[c] + (mixHi[c] - mix[c]) * t)) as [number, number, number],
    });
    doc.recompose();
    rebuild();
  });
  paintBar();
  parent.append(bar);

  // ---- preset row: the engine already renders any stop set, so presets are
  // pure data — built-in ramps plus user presets in localStorage. The
  // gradient TOOL stays 2-colour by engine design (multi-stop there would be
  // an engine raise); presets live where multi-stop already exists. ----
  type Stops = typeof adj.stops;
  const BUILTIN = GRADIENT_BUILTIN_STOPS;
  const PRESET_LS = 'compo.gradientPresets';
  const loadCustom = (): { next: number; list: Array<{ name: string; stops: Stops }> } => {
    try {
      const v = JSON.parse(localStorage.getItem(PRESET_LS) ?? 'null');
      if (v && Array.isArray(v.list)) return v;
    } catch { /* corrupt store resets to empty */ }
    return { next: 1, list: [] };
  };
  const presetRow = document.createElement('div');
  presetRow.className = 'dlg-row';
  presetRow.append(Object.assign(document.createElement('span'), { textContent: '预设' }));
  const presetSel = document.createElement('select');
  const saveBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: '存为预设', title: '把当前色标保存为自定义预设' });
  const delBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: '删除', title: '删除选中的自定义预设' });
  const paintPresetOptions = (): void => {
    const custom = loadCustom();
    presetSel.replaceChildren();
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = '选择预设…';
    presetSel.append(ph);
    const ogB = document.createElement('optgroup');
    ogB.label = '内置';
    for (const p of BUILTIN) ogB.append(Object.assign(document.createElement('option'), { value: `b:${p.name}`, textContent: p.name }));
    presetSel.append(ogB);
    if (custom.list.length) {
      const ogC = document.createElement('optgroup');
      ogC.label = '自定义';
      for (const p of custom.list) ogC.append(Object.assign(document.createElement('option'), { value: `c:${p.name}`, textContent: p.name }));
      presetSel.append(ogC);
    }
    delBtn.disabled = !presetSel.value.startsWith('c:');
  };
  presetSel.addEventListener('change', () => {
    const v = presetSel.value;
    if (!v) return;
    const [, name] = v.split(':');
    const found = v.startsWith('b:') ? BUILTIN.find((p) => p.name === name) : loadCustom().list.find((p) => p.name === name);
    if (found) {
      adj.stops = found.stops.map((s) => ({ pos: s.pos, color: [...s.color] as [number, number, number] }));
      doc.recompose();
      // local refresh, NOT rebuild(): rebuilding the dialog resets the
      // select to its placeholder, and then the selected custom preset
      // could never be deleted (delete keys off the live selection)
      paintBar();
      render();
    }
    delBtn.disabled = !v.startsWith('c:');
  });
  saveBtn.addEventListener('click', () => {
    const store = loadCustom();
    const stops = stopsSorted().map((s) => ({ pos: s.pos, color: [...s.color] as [number, number, number] }));
    store.list.push({ name: `自定义 ${store.next}`, stops });
    store.next += 1;
    localStorage.setItem(PRESET_LS, JSON.stringify(store));
    paintPresetOptions();
    presetSel.value = `c:自定义 ${store.next - 1}`;
    delBtn.disabled = false;
  });
  delBtn.addEventListener('click', () => {
    const name = presetSel.value.slice(2);
    if (!presetSel.value.startsWith('c:')) return;
    const store = loadCustom();
    store.list = store.list.filter((p) => p.name !== name);
    localStorage.setItem(PRESET_LS, JSON.stringify(store));
    paintPresetOptions();
  });
  paintPresetOptions();
  presetRow.append(presetSel, saveBtn, delBtn);
  parent.append(presetRow);

  const list = document.createElement('div');
  const render = (): void => {
    list.replaceChildren();
    adj.stops.forEach((stop, i) => {
      const row = document.createElement('div');
      row.className = 'dlg-row';
      const pos = document.createElement('input');
      pos.type = 'range'; pos.min = '0'; pos.max = '1'; pos.step = '0.01'; pos.value = String(stop.pos);
      pos.addEventListener('input', () => { stop.pos = Number(pos.value); doc.recompose(); });
      const color = document.createElement('input');
      color.type = 'color';
      color.value = hex([stop.color[0], stop.color[1], stop.color[2]]);
      color.addEventListener('input', () => { stop.color = toHex(color.value); doc.recompose(); });
      const del = document.createElement('button');
      del.textContent = '×';
      del.disabled = adj.stops.length <= 1;
      del.addEventListener('click', () => { adj.stops.splice(i, 1); doc.recompose(); rebuild(); });
      row.append(pos, color, del);
      list.append(row);
    });
  };
  render();
  parent.append(list);
  const add = document.createElement('button');
  add.textContent = '＋色标';
  add.addEventListener('click', () => {
    adj.stops.push({ pos: 0.5, color: [128, 128, 128] });
    doc.recompose();
    rebuild();
  });
  parent.append(add);
}

/** Custom layer-style presets (localStorage) — the style panel's save/apply
 *  (stage ② of D3; the .asl round-trip is stage ③). */
export interface StylePreset {
  name: string;
  effects: LayerEffects;
}

export function loadStylePresets(): { next: number; list: StylePreset[] } {
  try {
    const v = JSON.parse(localStorage.getItem('compo.stylePresets') ?? 'null');
    if (v && Array.isArray(v.list)) return v;
  } catch { /* corrupt store resets to empty */ }
  return { next: 1, list: [] };
}

/** Deep-copies `effects` into a new preset (empty names get 样式 N). */
export function saveStylePreset(name: string, effects: LayerEffects): StylePreset {
  const store = loadStylePresets();
  const preset: StylePreset = {
    name: name.trim() || `样式 ${store.next}`,
    effects: JSON.parse(JSON.stringify(effects)),
  };
  store.next += 1;
  store.list.push(preset);
  try { localStorage.setItem('compo.stylePresets', JSON.stringify(store)); } catch { /* full/blocked storage */ }
  return preset;
}

export function deleteStylePreset(name: string): void {
  const store = loadStylePresets();
  store.list = store.list.filter((p) => p.name !== name);
  try { localStorage.setItem('compo.stylePresets', JSON.stringify(store)); } catch { /* best-effort */ }
}

/** Effects dialog for an image layer. `initialSnapshot` re-enters after a
 *  preset apply carrying the FIRST open's snapshot, so Cancel/OK still span
 *  the whole dialog session. */
export function openEffectsDialog(doc: DocumentModel, layer: Layer, onClosed: () => void, initialSnapshot?: string): void {
  const before = initialSnapshot ?? doc.snapshot();
  if (!layer.effects) layer.effects = {};
  const fx = layer.effects;
  // effects that existed at open survive disabling (hidden effects keep their
  // parameters); only the sections this open materialized get pruned
  const preExisting = new Set(Object.keys(fx));
  const { body, close } = openShell(`${layer.name ?? layer.id} — 图层效果`);

  // ---- the presets row (stage ②): save the rendered style, apply replaces
  // the layer's effects wholesale, the dialog reopens so every section
  // rebuilds from the new state
  const presetSel = document.createElement('select');
  presetSel.className = 'dlg-input';
  presetSel.style.flex = '1';
  const rebuildPresets = (): void => {
    const s = loadStylePresets();
    presetSel.replaceChildren();
    const none = document.createElement('option');
    none.value = '';
    none.textContent = s.list.length ? '选择预设…' : '（暂无预设）';
    presetSel.append(none);
    for (const p of s.list) {
      const o = document.createElement('option');
      o.value = p.name;
      o.textContent = p.name;
      presetSel.append(o);
    }
  };
  rebuildPresets();
  const presetRow = document.createElement('label');
  presetRow.className = 'dlg-row';
  presetRow.innerHTML = '<span>样式预设</span>';
  const applyBtn = document.createElement('button');
  applyBtn.textContent = '应用';
  applyBtn.addEventListener('click', () => {
    const preset = loadStylePresets().list.find((p) => p.name === presetSel.value);
    if (!preset) return;
    layer.effects = JSON.parse(JSON.stringify(preset.effects));
    doc.recompose();
    close();
    openEffectsDialog(doc, layer, onClosed, before);
  });
  const delBtn = document.createElement('button');
  delBtn.textContent = '删';
  delBtn.title = '删除选中的预设';
  delBtn.addEventListener('click', () => {
    if (!presetSel.value) return;
    deleteStylePreset(presetSel.value);
    rebuildPresets();
  });
  presetRow.append(presetSel, applyBtn, delBtn);
  body.append(presetRow);
  const saveRow = document.createElement('label');
  saveRow.className = 'dlg-row';
  saveRow.innerHTML = '<span>存为预设</span>';
  const nameIn = document.createElement('input');
  nameIn.type = 'text';
  nameIn.className = 'dlg-input';
  nameIn.placeholder = '样式名…';
  const saveBtn = document.createElement('button');
  saveBtn.textContent = '保存';
  saveBtn.addEventListener('click', () => {
    // a preset is the rendered style: drop the disabled sections (this open
    // materialized them; the enabled ones keep whatever the user set)
    const clean = JSON.parse(JSON.stringify(fx)) as Record<string, { enabled?: boolean }>;
    for (const k of Object.keys(clean)) {
      if (clean[k].enabled === false) delete clean[k];
    }
    if (Object.keys(clean).length === 0) return;
    saveStylePreset(nameIn.value, clean as LayerEffects);
    nameIn.value = '';
    rebuildPresets();
  });
  saveRow.append(nameIn, saveBtn);
  body.append(saveRow);

  const section = (title: string, key: keyof LayerEffects, build: (fxBody: HTMLElement, e: Record<string, unknown>) => void, defaults: () => void): void => {
    const head = document.createElement('label');
    head.className = 'dlg-row dlg-section';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = fx[key] !== undefined && (fx[key] as { enabled?: boolean }).enabled !== false;
    head.innerHTML = `<span>${title}</span>`;
    head.prepend(cb);
    const fxBody = document.createElement('div');
    fxBody.className = 'dlg-sub';
    // materialize defaults for untouched effects so the rows render values
    // instead of crashing on undefined — kept disabled until checked
    if (fx[key] === undefined) {
      defaults();
      (fx[key] as unknown as { enabled?: boolean }).enabled = false;
    }
    const sync = (): void => {
      if (fx[key] !== undefined) (fx[key] as { enabled?: boolean }).enabled = cb.checked;
      fxBody.style.display = cb.checked && fx[key] !== undefined ? 'block' : 'none';
      doc.recompose();
    };
    cb.addEventListener('change', sync);
    head.append(cb);
    body.append(head, fxBody);
    build(fxBody, fx[key] as Record<string, unknown>);
    fxBody.style.display = cb.checked && fx[key] !== undefined ? 'block' : 'none';
  };

  const numSlider = (parent: HTMLElement, e: Record<string, unknown>, key: string, label: string, min: number, max: number, step = 1): void => {
    slider(parent, label, min, max, Number(e[key] ?? min), step, (v) => { e[key] = v; doc.recompose(); });
  };
  const colorPick = (parent: HTMLElement, e: Record<string, unknown>, key: string, label: string): void => {
    colorRow(parent, label, hex(e[key] as [number, number, number] ?? [0, 0, 0]), (v) => { e[key] = toHex(v); doc.recompose(); });
  };
  /** PS-style percent: the format stores 0..1, the slider reads 0..100. */
  const pctSlider = (parent: HTMLElement, e: Record<string, unknown>, key: string, label: string, minPct = 0, maxPct = 100, dflt = 0): void => {
    slider(parent, label, minPct, maxPct, Math.round(Number(e[key] ?? dflt) * 100), 1, (v) => { e[key] = v / 100; doc.recompose(); });
  };
  const selectRow = (parent: HTMLElement, label: string, options: Array<[string, string]>, value: string, onChange: (v: string) => void): void => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const sel = document.createElement('select');
    sel.className = 'dlg-input';
    sel.style.width = 'auto';
    sel.style.flex = '1';
    for (const [v, text] of options) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = text;
      if (v === value) o.selected = true;
      sel.append(o);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    row.append(sel);
    parent.append(row);
  };
  const checkRow = (parent: HTMLElement, label: string, value: boolean, onChange: (v: boolean) => void): void => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span><input type="checkbox" ${value ? 'checked' : ''}>`;
    (row.querySelector('input') as HTMLInputElement).addEventListener('change', (ev) => {
      onChange((ev.target as HTMLInputElement).checked);
      doc.recompose();
    });
    parent.append(row);
  };

  /** Contour curve editor (PS's Contour picker): points in 0..255, spline
   *  preview. `get()` may return undefined — the engine reads that as the
   *  identity, so the curve stays unset (dashed) until the first click
   *  materializes it. Ends are pinned; dblclick deletes interior points. */
  const curveRow = (parent: HTMLElement, label: string, get: () => Array<{ x: number; y: number }> | undefined, set: (p: Array<{ x: number; y: number }> | undefined) => void): void => {
    const S = 128;
    const wrap = document.createElement('div');
    wrap.className = 'dlg-row';
    wrap.innerHTML = `<span>${label}</span>`;
    const right = document.createElement('div');
    right.style.cssText = 'display:flex;flex-direction:column;gap:4px;flex:1';
    const cv = document.createElement('canvas');
    cv.width = S;
    cv.height = S;
    cv.className = 'curves-canvas fx-contour';
    const clear = document.createElement('button');
    clear.textContent = '恢复直线';
    clear.addEventListener('click', () => { set(undefined); draw(); });
    right.append(cv, clear);
    wrap.append(right);
    parent.append(wrap);
    const ctx = cv.getContext('2d')!;
    let dragIdx = -1;
    const pts = (): Array<{ x: number; y: number }> => get() ?? [];
    const ensure = (): Array<{ x: number; y: number }> => {
      let p = get();
      if (!p) { p = [{ x: 0, y: 0 }, { x: 255, y: 255 }]; set(p); }
      return p;
    };
    const toPx = (p: { x: number; y: number }): [number, number] => [(p.x / 255) * S, S - (p.y / 255) * S];
    const at = (e: PointerEvent | MouseEvent): { x: number; y: number } => {
      const r = cv.getBoundingClientRect();
      return {
        x: Math.round(Math.max(0, Math.min(255, ((e.clientX - r.left) / r.width) * 255))),
        y: Math.round(Math.max(0, Math.min(255, 255 - ((e.clientY - r.top) / r.height) * 255))),
      };
    };
    function draw(): void {
      ctx.clearRect(0, 0, S, S);
      ctx.fillStyle = '#1b1b1b';
      ctx.fillRect(0, 0, S, S);
      ctx.strokeStyle = '#333';
      for (let g = 1; g < 4; g++) {
        ctx.beginPath(); ctx.moveTo((g * S) / 4, 0); ctx.lineTo((g * S) / 4, S); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, (g * S) / 4); ctx.lineTo(S, (g * S) / 4); ctx.stroke();
      }
      const p = pts();
      ctx.strokeStyle = '#1473e6';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (p.length >= 2) {
        [...p].sort((a, b) => a.x - b.x).forEach((q, i) => {
          const [x, y] = toPx(q);
          i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        });
      } else {
        ctx.setLineDash([4, 3]);
        ctx.moveTo(0, S);
        ctx.lineTo(S, 0);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fff';
      for (const q of p) {
        const [x, y] = toPx(q);
        ctx.fillRect(x - 3, y - 3, 6, 6);
      }
    }
    draw();
    cv.addEventListener('pointerdown', (e) => {
      const p = at(e);
      const list = ensure();
      dragIdx = list.findIndex((q) => Math.abs(q.x - p.x) < 12 && Math.abs(q.y - p.y) < 16);
      if (dragIdx < 0 && list.length < 16) {
        list.push(p);
        list.sort((a, b) => a.x - b.x);
        dragIdx = list.findIndex((q) => q === p);
      }
      doc.recompose();
      draw();
    });
    cv.addEventListener('pointermove', (e) => {
      if (dragIdx < 0 || e.buttons !== 1) return;
      const list = pts();
      const p = at(e);
      const isEnd = dragIdx === 0 || dragIdx === list.length - 1;
      list[dragIdx] = { x: isEnd ? list[dragIdx].x : p.x, y: p.y };
      doc.recompose();
      draw();
    });
    cv.addEventListener('pointerup', () => (dragIdx = -1));
    cv.addEventListener('dblclick', (e) => {
      const list = pts();
      const p = at(e);
      const idx = list.findIndex((q) => Math.abs(q.x - p.x) < 12 && Math.abs(q.y - p.y) < 16);
      if (idx > 0 && idx < list.length - 1) {
        list.splice(idx, 1);
        doc.recompose();
        draw();
      }
    });
  };

  /** Gradient stop rows shared by 渐变叠加 and the glows' gradient fills
   *  (`withAlpha` only where the format carries per-stop opacity). */
  const buildStopsEditor = (b: HTMLElement, stops: Array<{ pos: number; color: [number, number, number]; a?: number }>, withAlpha: boolean): void => {
    const rebuild = (): void => {
      b.querySelectorAll('.fx-stop').forEach((el) => el.remove());
      stops.forEach((st, i) => {
        const row = document.createElement('label');
        row.className = 'dlg-row fx-stop';
        row.innerHTML = `<span>色标 ${i + 1}</span>`;
        const pos = document.createElement('input');
        pos.type = 'number';
        pos.min = '0';
        pos.max = '1';
        pos.step = '0.01';
        pos.value = String(st.pos);
        pos.style.width = '64px';
        pos.addEventListener('change', () => {
          st.pos = Math.max(0, Math.min(1, Number(pos.value) || 0));
          stops.sort((x, y) => x.pos - y.pos);
          doc.recompose();
          rebuild();
        });
        row.append(pos);
        colorRow(row, '颜色', hex(st.color), (v) => { st.color = toHex(v); doc.recompose(); });
        if (withAlpha) {
          // v11: per-stop opacity (PS gradient opacityStops) — the field only
          // shows once some stop carries one, keeping stock gradients clean
          if (stops.some((x) => x.a !== undefined)) {
            const al = document.createElement('input');
            al.type = 'number';
            al.min = '0';
            al.max = '1';
            al.step = '0.05';
            al.title = '不透明度（v11）';
            al.value = String(st.a ?? 1);
            al.style.width = '56px';
            al.addEventListener('change', () => {
              const v = Math.max(0, Math.min(1, Number(al.value) || 1));
              if (v >= 1) delete st.a; else st.a = v;
              doc.recompose();
              rebuild();
            });
            row.append(al);
          }
        }
        if (stops.length > 2) {
          const del = document.createElement('button');
          del.textContent = '删';
          del.addEventListener('click', () => { stops.splice(i, 1); doc.recompose(); rebuild(); });
          row.append(del);
        }
        b.append(row);
      });
    };
    rebuild();
    const add = document.createElement('button');
    add.textContent = '＋ 色标';
    add.addEventListener('click', () => {
      stops.push({ pos: 0.5, color: [128, 128, 128] });
      stops.sort((x, y) => x.pos - y.pos);
      doc.recompose();
      rebuild();
    });
    b.append(add);
  };

  // a glow's gradient fill rides `gradient.stops` over the strength ramp —
  // 清除 falls back to the solid color
  const glowGradient = (b: HTMLElement, e: Record<string, unknown>): void => {
    let g = e.gradient as { stops: Array<{ pos: number; color: [number, number, number] }> } | undefined;
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = '<span>渐变</span>';
    const btn = document.createElement('button');
    const sync = (): void => {
      btn.textContent = g ? '清除渐变' : '＋ 渐变填充';
    };
    btn.addEventListener('click', () => {
      if (g) {
        e.gradient = undefined;
        g = undefined;
      } else {
        const color = (e.color as [number, number, number]) ?? [255, 255, 255];
        g = { stops: [{ pos: 0, color: [255, 255, 255] }, { pos: 1, color }] };
        e.gradient = g;
      }
      doc.recompose();
      sync();
      rebuild();
    });
    row.append(btn);
    b.append(row);
    const zone = document.createElement('div');
    b.append(zone);
    const rebuild = (): void => {
      zone.querySelectorAll('.fx-stop, button').forEach((el) => el.remove());
      if (g) buildStopsEditor(zone, g.stops, false);
    };
    sync();
    rebuild();
  };

  const glowSection = (b: HTMLElement, e: Record<string, unknown>, inner: boolean): void => {
    numSlider(b, e, 'size', '大小', 0, 500);
    colorPick(b, e, 'color', '颜色');
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
    selectRow(b, '混合', [['screen', '滤色'], ['normal', '正常']], String(e.blend ?? 'screen'), (v) => {
      e.blend = v === 'screen' ? undefined : v; // screen is the engine default
      doc.recompose();
    });
    selectRow(b, '方法', [['softer', '较柔和'], ['precise', '精确']], String(e.technique ?? 'softer'), (v) => {
      e.technique = v === 'softer' ? undefined : v;
      doc.recompose();
    });
    pctSlider(b, e, 'spread', '阻塞 %', 0, 100);
    pctSlider(b, e, 'range', '范围 %', 1, 100, 0.5);
    if (inner) {
      selectRow(b, '源', [['edge', '边缘'], ['center', '中心']], String(e.source ?? 'edge'), (v) => {
        e.source = v === 'edge' ? undefined : v;
        doc.recompose();
      });
    }
    curveRow(b, '等高线', () => e.contour as Array<{ x: number; y: number }> | undefined, (p) => { e.contour = p; });
    glowGradient(b, e);
  };

  section('投影', 'shadow', (b, e) => {
    numSlider(b, e, 'angle', '角度', -360, 360);
    numSlider(b, e, 'distance', '距离', 0, 500);
    numSlider(b, e, 'blur', '模糊', 0, 250);
    colorPick(b, e, 'color', '颜色');
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
  }, () => { fx.shadow = { angle: 135, distance: 8, blur: 6, color: [0, 0, 0], opacity: 0.75 }; });

  section('外发光', 'outerGlow', (b, e) => {
    glowSection(b, e, false);
  }, () => { fx.outerGlow = { size: 12, color: [255, 220, 120], opacity: 0.8 }; });

  section('描边', 'stroke', (b, e) => {
    numSlider(b, e, 'size', '大小', 0, 500);
    colorPick(b, e, 'color', '颜色');
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
    // PS stroke alignment; `inside` mirrors position 'inside' (the legacy
    // field the engine's split gates still read)
    const pos = String(e.position ?? (e.inside ? 'inside' : 'outside'));
    selectRow(b, '位置', [['inside', '内部'], ['center', '中心'], ['outside', '外部']], pos, (v) => {
      e.position = v === 'outside' ? undefined : v;
      e.inside = v === 'inside';
      doc.recompose();
    });
  }, () => { fx.stroke = { size: 3, color: [255, 255, 255], opacity: 1, inside: false }; });

  section('颜色叠加', 'colorOverlay', (b, e) => {
    colorPick(b, e, 'color', '颜色');
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
  }, () => { fx.colorOverlay = { color: [255, 0, 0], opacity: 0.5 }; });

  section('图案叠加', 'patternOverlay', (b, e) => {
    const fileRow = document.createElement('label');
    fileRow.className = 'dlg-row';
    fileRow.innerHTML = `<span>图案文件（项目内路径）</span>`;
    const file = document.createElement('input');
    file.type = 'text';
    file.style.width = '150px';
    file.value = String(e.patternFile ?? '');
    file.placeholder = 'images/pattern.png';
    file.addEventListener('change', () => {
      e.patternFile = file.value.trim();
      doc.recompose();
    });
    fileRow.append(file);
    b.append(fileRow);
    numSlider(b, e, 'scale', '缩放 %', 1, 1000);
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
    const blendRow = document.createElement('label');
    blendRow.className = 'dlg-row';
    blendRow.innerHTML = '<span>混合模式</span>';
    const blendSel = document.createElement('select');
    for (const m of BLEND_MODES) {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      if ((e.blend ?? 'normal') === m) o.selected = true;
      blendSel.append(o);
    }
    blendSel.addEventListener('change', () => {
      e.blend = blendSel.value === 'normal' ? undefined : (blendSel.value as BlendMode);
      doc.recompose();
    });
    blendRow.append(blendSel);
    b.append(blendRow);
  }, () => { fx.patternOverlay = { patternFile: '', scale: 100, opacity: 1 }; });

  section('渐变叠加', 'gradientOverlay', (b, e) => {
    numSlider(b, e, 'angle', '角度', -360, 360);
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
    buildStopsEditor(b, e.stops as Array<{ pos: number; color: [number, number, number]; a?: number }>, true);
  }, () => { fx.gradientOverlay = { angle: 90, stops: [{ pos: 0, color: [255, 0, 0] }, { pos: 1, color: [0, 0, 255] }], opacity: 1 }; });

  section('光泽', 'satin', (b, e) => {
    colorPick(b, e, 'color', '颜色');
    numSlider(b, e, 'angle', '角度', -360, 360);
    numSlider(b, e, 'distance', '距离', 0, 100);
    numSlider(b, e, 'blur', '模糊', 0, 50);
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
    selectRow(b, '混合', [['normal', '正常'], ['multiply', '正片叠底'], ['screen', '滤色']], String(e.blend ?? 'normal'), (v) => {
      e.blend = v === 'normal' ? undefined : v; // normal is the engine default
      doc.recompose();
    });
    checkRow(b, '反向', e.invert === true, (v) => { e.invert = v || undefined; });
    curveRow(b, '等高线', () => e.contour as Array<{ x: number; y: number }> | undefined, (p) => { e.contour = p; });
  }, () => { fx.satin = { color: [0, 0, 0], opacity: 0.5, angle: 19, distance: 11, blur: 10 }; });

  section('内阴影', 'innerShadow', (b, e) => {
    numSlider(b, e, 'angle', '角度', -360, 360);
    numSlider(b, e, 'distance', '距离', 0, 200);
    numSlider(b, e, 'blur', '模糊', 0, 100);
    colorPick(b, e, 'color', '颜色');
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
  }, () => { fx.innerShadow = { angle: 135, distance: 4, blur: 4, color: [0, 0, 0], opacity: 0.7 }; });

  section('内发光', 'innerGlow', (b, e) => {
    glowSection(b, e, true);
  }, () => { fx.innerGlow = { size: 6, color: [180, 220, 255], opacity: 0.7 }; });

  section('斜面和浮雕', 'bevelEmboss', (b, e) => {
    selectRow(b, '样式', [['inner', '内斜面'], ['outer', '外斜面'], ['emboss', '浮雕效果'], ['pillow', '枕形浮雕'], ['stroke', '描边浮雕']], String(e.style ?? 'inner'), (v) => { e.style = v; });
    selectRow(b, '方法', [['smooth', '平滑'], ['chiselHard', '雕刻清晰'], ['chiselSoft', '雕刻柔和']], String(e.technique ?? 'smooth'), (v) => {
      e.technique = v === 'smooth' ? undefined : v;
      doc.recompose();
    });
    numSlider(b, e, 'size', '大小', 0, 500);
    numSlider(b, e, 'depth', '深度 %', 0, 1000);
    selectRow(b, '方向', [['up', '上'], ['down', '下']], String(e.direction ?? 'up'), (v) => {
      e.direction = v === 'up' ? undefined : v;
      doc.recompose();
    });
    numSlider(b, e, 'soften', '软化', 0, 50);
    numSlider(b, e, 'angle', '角度', -360, 360);
    numSlider(b, e, 'altitude', '高度', 0, 90);
    curveRow(b, '等高线', () => e.contour as Array<{ x: number; y: number }> | undefined, (p) => { e.contour = p; });
    pctSlider(b, e, 'contourRange', '等高线范围 %', 1, 100, 0.5);
    curveRow(b, '光泽等高线', () => e.glossContour as Array<{ x: number; y: number }> | undefined, (p) => { e.glossContour = p; });
    // Shading: each side carries its own mode and opacity (neither is fixed
    // to screen/multiply); blank per-side opacity falls back to 不透明度
    colorPick(b, e, 'highlightColor', '高光颜色');
    selectRow(b, '高光混合', BLEND_MODES.map((m) => [m, m === 'screen' ? '滤色 (screen)' : m] as [string, string]), String(e.highlightBlend ?? 'screen'), (v) => {
      e.highlightBlend = v === 'screen' ? undefined : (v as BlendMode);
      doc.recompose();
    });
    pctSlider(b, e, 'highlightOpacity', '高光不透明度 %', 0, 100, 1);
    colorPick(b, e, 'shadowColor', '阴影颜色');
    selectRow(b, '阴影混合', BLEND_MODES.map((m) => [m, m === 'multiply' ? '正片叠底 (multiply)' : m] as [string, string]), String(e.shadowBlend ?? 'multiply'), (v) => {
      e.shadowBlend = v === 'multiply' ? undefined : (v as BlendMode);
      doc.recompose();
    });
    pctSlider(b, e, 'shadowOpacity', '阴影不透明度 %', 0, 100, 1);
    numSlider(b, e, 'opacity', '不透明度', 0, 1, 0.01);
  }, () => { fx.bevelEmboss = { style: 'inner', size: 5, depth: 100, angle: 90, altitude: 30, highlightColor: [255, 255, 255], shadowColor: [0, 0, 0], opacity: 1 }; });

  const actions = document.querySelector('.dialog-actions')!;
  actions.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    // prune never-touched sections this open materialized with defaults;
    // effects disabled from a pre-existing state keep enabled:false + params
    for (const key of Object.keys(fx) as Array<keyof LayerEffects>) {
      if (!preExisting.has(key) && (fx[key] as { enabled?: boolean }).enabled === false) delete fx[key];
    }
    // effects are a v2 feature — a v1 project gaining them bumps the version
    if (Object.keys(fx).length > 0 && (doc.manifest!.version ?? 1) < 2) doc.manifest!.version = 2;
    doc.pushManifestHistory(before, '图层效果');
    close();
    onClosed();
  });
  actions.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    doc.manifest = JSON.parse(before);
    doc.recompose();
    close();
    onClosed();
  });
}

/** Direct pixel filter: bakes an adjustment into the active layer's raster
 *  (PS direct-filter territory) instead of stacking an adjustment layer.
 *  Defaults per kind + one strength slider; parametric editing stays on
 *  adjustment layers — that's the non-destructive home for it. */
export function openDirectFilterDialog(doc: DocumentModel, selection: Uint8Array | null, onClosed: () => void): void {
  const layer = doc.activeLayer();
  if (!layer || layer.kind !== 'image' || !doc.manifest) return;
  const menu = adjustmentKindMenu();
  const { body, close } = openShell('直接滤镜（烘进像素）');
  let strength = 100;

  const selRow = document.createElement('label');
  selRow.className = 'dlg-row';
  selRow.innerHTML = '<span>滤镜</span>';
  const kindSel = document.createElement('select');
  for (const m of menu) {
    const o = document.createElement('option');
    o.value = m.kind;
    o.textContent = m.label;
    kindSel.append(o);
  }
  kindSel.style.flex = '1';
  selRow.append(kindSel);
  body.append(selRow);
  slider(body, '强度', 1, 100, strength, 1, (v) => (strength = v));
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = '直接写进当前图层的像素（可撤销）；需要参数化/可逆时请用调整图层。';
  body.append(hint);

  const okBtn = body.closest('.dialog')!.querySelector('[data-act="ok"]')!;
  okBtn.addEventListener('click', () => {
    const label = menu.find((m) => m.kind === kindSel.value)!.label;
    const adj = defaultAdjustment(kindSel.value as Adjustment['type']);
    doc.applyPixelsToLayer(
      layer.id,
      `滤镜：${label}`,
      (data, w, h) => applyAdjustment(data, adj, strength / 100, w, h),
      selection,
    );
    close();
    onClosed();
  });
  body.closest('.dialog')!.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    close();
    onClosed();
  });
}

/** Color Range (PS Select ▸ Color Range): samples the foreground color against
 *  the composite with a fuzziness slider. Pick the sample with Alt-click
 *  (eyedropper) before opening. */
export function openColorRangeDialog(doc: DocumentModel, selection: Selection, fg: [number, number, number], onDone: () => void): void {
  const comp = doc.composite;
  if (!comp) return;
  const rgba = comp.getContext('2d')!.getImageData(0, 0, comp.width, comp.height).data;
  let sample: [number, number, number] = [...fg] as [number, number, number];
  let fuzz = 40;
  const { body, close } = openShell('色彩范围');
  colorRow(body, '取样颜色', hex(sample), (v) => (sample = toHex(v)));
  slider(body, '模糊度', 5, 100, fuzz, 1, (v) => (fuzz = v));
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = '按前景色与合成结果的距离生成选区（Shift 加选 / Alt 减选仍可用）。';
  body.append(hint);
  body.closest('.dialog')!.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    selection.colorRange(rgba, sample, fuzz, 0);
    close();
    onDone();
  });
  body.closest('.dialog')!.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    close();
    onDone();
  });
}

/** Shape-layer editor: re-rasterizes the LayerShape metadata into the
 *  layer's pixels through the document's immutable-raster path (same
 *  geometry code the shape tool draws with; each OK is one undo step). */
export function openShapeDialog(doc: DocumentModel, layer: Layer, onClosed: () => void): void {
  const shape = { ...layer.shape!, color: [...layer.shape!.color] as [number, number, number] };
  const t = layer.transform!;
  // the dialog edits LOCAL copies only — nothing mutates the manifest before
  // OK, so cancel needs no restore
  const origW = Math.round(t.width ?? shape.x1);
  const origH = Math.round(t.height ?? shape.y1);
  let color = shape.color;
  let w = origW;
  let h = origH;
  let radius = shape.radius;
  let smooth = shape.smooth;
  const { body, close } = openShell(`形状 — ${shape.kind}`);

  colorRow(body, '颜色', hex(color), (v) => (color = toHex(v)));
  const num = (parent: HTMLElement, label: string, value: number, apply: (v: number) => void): void => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'number';
    input.step = '1';
    input.value = String(Math.round(value));
    input.style.width = '90px';
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (Number.isFinite(v) && v > 0) apply(v);
    });
    makeScrubbable(input);
    row.append(input);
    parent.append(row);
  };
  num(body, '宽', origW, (v) => (w = Math.round(v)));
  num(body, '高', origH, (v) => (h = Math.round(v)));
  let lineW = shape.lineWidth ?? 2;
  let lineStyle = shape.lineStyle ?? 'solid';
  let lineCap = shape.lineCap ?? 'butt';
  if (shape.kind === 'line') {
    num(body, '线宽', lineW, (v) => (lineW = Math.round(v)));
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = '<span>样式 / 端点</span>';
    const styleSel = document.createElement('select');
    styleSel.innerHTML = '<option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option>';
    styleSel.value = lineStyle;
    styleSel.addEventListener('change', () => (lineStyle = styleSel.value as 'solid' | 'dashed' | 'dotted'));
    const capSel = document.createElement('select');
    capSel.innerHTML = '<option value="butt">齐平</option><option value="round">圆头</option><option value="square">方头</option>';
    capSel.value = lineCap;
    capSel.addEventListener('change', () => (lineCap = capSel.value as 'butt' | 'round' | 'square'));
    row.append(styleSel, capSel);
    body.append(row);
  }
  if (shape.kind === 'roundrect') {
    slider(body, '圆角半径', 0, 100, shape.radius ?? 12, 1, (v) => (radius = v));
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = '<span>平滑圆角</span>';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = shape.smooth === true;
    input.addEventListener('change', () => (smooth = input.checked ? true : undefined));
    row.append(input);
    body.append(row);
  }
  // 形状描边 (PS 图层 › 描边): a path carries a stroke band round its
  // boundary (align picks the side); a rect, roundrect or ellipse an inside
  // stroke — enable/width/colour/dash
  const isPath = shape.kind === 'path';
  let stroke: ShapeStrokeSpec | null = layer.shape!.stroke
    ? { ...layer.shape!.stroke, color: [...layer.shape!.stroke.color] as [number, number, number] }
    : null;
  if (shape.kind !== 'line') {
    const enableRow = document.createElement('label');
    enableRow.className = 'dlg-row';
    enableRow.innerHTML = '<span>描边</span>';
    const enable = document.createElement('input');
    enable.type = 'checkbox';
    enable.checked = stroke !== null;
    enableRow.append(enable);
    body.append(enableRow);
    const strokeBox = document.createElement('div');
    body.append(strokeBox);
    const renderStrokeRows = (): void => {
      strokeBox.innerHTML = '';
      if (!stroke) return;
      num(strokeBox, '描边宽度', stroke.width, (v) => (stroke!.width = Math.round(v)));
      colorRow(strokeBox, '描边颜色', hex(stroke.color), (v) => (stroke!.color = toHex(v)));
      const srow = document.createElement('label');
      srow.className = 'dlg-row';
      const styleSel = document.createElement('select');
      styleSel.innerHTML = '<option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option>';
      styleSel.value = stroke.style ?? 'solid';
      styleSel.addEventListener('change', () => (stroke!.style = styleSel.value as ShapeStrokeSpec['style']));
      if (isPath) {
        srow.innerHTML = '<span>对齐 / 样式</span>';
        const alignSel = document.createElement('select');
        alignSel.innerHTML = '<option value="center">居中</option><option value="inside">内部</option><option value="outside">外部</option>';
        alignSel.value = stroke.align ?? 'center';
        alignSel.addEventListener('change', () => (stroke!.align = alignSel.value as ShapeStrokeSpec['align']));
        srow.append(alignSel, styleSel);
      } else {
        // a rect, roundrect or ellipse: the stroke runs inside, along the shape's own edge
        srow.innerHTML = '<span>样式</span>';
        srow.append(styleSel);
      }
      strokeBox.append(srow);
    };
    enable.addEventListener('change', () => {
      stroke = enable.checked
        ? stroke ?? { width: 4, color: [0, 0, 0], align: isPath ? 'center' : 'inside', style: 'solid' }
        : null;
      renderStrokeRows();
    });
    renderStrokeRows();
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = shape.kind === 'path'
    ? `${shape.points?.length ?? 0} 个锚点 · 确定后按当前参数重新光栅化该钢笔形状。`
    : '确定后按当前参数重新光栅化该形状图层。';
  body.append(hint);

  const dlg = body.closest('.dialog')!;
  dlg.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    void doc.reRasterShapeLayer(layer.id, {
      w, h, fromW: origW, fromH: origH, color,
      ...(shape.kind === 'roundrect' ? { radius, smooth } : {}),
      ...(shape.kind === 'line' ? { lineWidth: lineW, lineStyle, lineCap } : {}),
      ...(shape.kind !== 'line' ? { stroke } : {}),
      label: '编辑形状',
    }).then(() => {
      close();
      onClosed();
    });
  });
  dlg.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    close();
    onClosed();
  });
}

/** Line-level run editor for a text layer: each content line gets a color
 *  swatch; OK re-rasterizes through the shared text rasterizer with the new
 *  line-level runs (the format supports arbitrary segments — this UI edits
 *  at line granularity; agents can write any runs via ops/JSON). */
export function openTextRunsDialog(doc: DocumentModel, layer: Layer, onClosed: () => void): void {
  const spec = layer.text!;
  const before = doc.snapshot();
  const { body, close } = openShell(`文字着色 — ${layer.name ?? layer.id}`);
  const lines = spec.content.split('\n');
  const colors: Array<[number, number, number]> = lines.map((line, i) => {
    // inherit the existing run color covering this line's first char
    let charIdx = 0;
    for (let j = 0; j < i; j++) charIdx += lines[j].length + 1;
    let idx = 0;
    for (const run of spec.runs ?? []) {
      if (charIdx >= idx && charIdx < idx + run.text.length) return run.color ?? spec.color;
      idx += run.text.length;
    }
    return spec.color;
  });
  lines.forEach((line, i) => {
    colorRow(body, line.slice(0, 10) || '(空行)', hex(colors[i]), (v) => (colors[i] = toHex(v)));
  });

  const recommit = async (): Promise<void> => {
    const runs = lines.map((line, i) => ({
      text: line + (i < lines.length - 1 ? '\n' : ''),
      color: colors[i],
    }));
    layer.text = { ...spec, runs };
    const cv = rasterizeTextToCanvas(layer.text, doc.manifest!.canvas.width, doc.manifest!.canvas.height);
    await doc.writeLayerPixels(layer.id, cv.toDataURL('image/png'));
  };
  const dlg = body.closest('.dialog')!;
  dlg.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    void recommit().then(() => {
      doc.pushManifestHistory(before, '文字着色');
      doc.recompose();
      close();
      onClosed();
    });
  });
  dlg.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    doc.manifest = JSON.parse(before);
    doc.recompose();
    close();
    onClosed();
  });
}

/** Numeric scrub (PS habit): drag a number field horizontally to change its
 *  value by `step` per pixel. Typing still wins — once the field has focus,
 *  dragging is disabled until it blurs. */
export function makeScrubbable(input: HTMLInputElement): void {
  input.style.cursor = 'ew-resize';
  input.addEventListener('pointerdown', (e) => {
    if (document.activeElement === input) return; // typing wins
    e.preventDefault();
    try { input.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    const step = Number(input.step) || 1;
    let acc = Number(input.value) || 0;
    let last = e.clientX;
    const move = (ev: PointerEvent): void => {
      acc += (ev.clientX - last) * step;
      last = ev.clientX;
      input.value = String(Math.round(acc * 100) / 100);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const up = (): void => {
      input.removeEventListener('pointermove', move);
      input.removeEventListener('pointerup', up);
      input.removeEventListener('pointercancel', up);
    };
    input.addEventListener('pointermove', move);
    input.addEventListener('pointerup', up);
    input.addEventListener('pointercancel', up);
  });
}

/** Camera-Raw-style geometry corrections for the active layer (Compositor's
 *  Raw geometry sliders): vertical/horizontal keystone, rotate, aspect,
 *  scale, offsets — computed corners go through the same warp commit as the
 *  free distort tool (pixels + painted mask bake into one history entry).
 *  Auto-Upright (line detection) is deliberately not attempted. */
export function openGeometryDialog(doc: DocumentModel, onClosed: () => void, initial?: Partial<GeometrySpec>): void {
  const layer = doc.activeLayer();
  if (!layer || layer.kind !== 'image' || !layer.transform || !doc.getRaster(layer.id)) {
    onClosed();
    return;
  }
  const spec: GeometrySpec = { vertical: 0, horizontal: 0, rotate: 0, aspect: 0, scale: 0, offsetX: 0, offsetY: 0, ...initial };
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>几何校正 — ${layer.name ?? '图层'}</span><span class="dialog-actions"><button data-act="ok">应用</button><button data-act="cancel">取消</button></span></div><div class="dialog-body"></div>`;
  wrap.append(box);
  document.body.append(wrap);
  const body = box.querySelector('.dialog-body')!;
  const note = document.createElement('div');
  note.className = 'dlg-note';
  note.textContent = '作用于活动图层的像素（可撤销）。“自动 Upright”在命令面板（Ctrl+K）——检测结果预填本对话框。';
  body.append(note);
  const rows: Array<[keyof GeometrySpec, string, number, number]> = [
    ['vertical', '垂直（梯形）', -100, 100],
    ['horizontal', '水平（梯形）', -100, 100],
    ['rotate', '旋转', -45, 45],
    ['aspect', '长宽', -100, 100],
    ['scale', '缩放', -100, 100],
    ['offsetX', '偏移 X', -100, 100],
    ['offsetY', '偏移 Y', -100, 100],
  ];
  for (const [key, label, min, max] of rows) {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.value = String(spec[key]);
    const out = document.createElement('span');
    out.textContent = String(spec[key]);
    input.addEventListener('input', () => {
      spec[key] = Number(input.value);
      out.textContent = input.value;
    });
    row.append(input, out);
    body.append(row);
  }
  const adjusted = (): { x: number; y: number }[] => {
    const t = layer.transform!;
    const asset = doc.assets.get(layer.imageFile ?? '');
    const w = t.width ?? asset?.width ?? 0;
    const h = t.height ?? asset?.height ?? 0;
    // corner math runs in the box's own frame; map into doc space through
    // the layer's rotation around the box center (the transform overlay's quad)
    const cx = (t.x ?? 0) + w / 2;
    const cy = (t.y ?? 0) + h / 2;
    const a = ((t.rotation ?? 0) * Math.PI) / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    return geometryCorners(w, h, spec).map((p) => {
      const bx = p.x - w / 2, by = p.y - h / 2;
      return { x: cx + bx * cos - by * sin, y: cy + bx * sin + by * cos };
    });
  };
  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    wrap.remove();
    void (async () => {
      const before = doc.snapshot();
      const corners = adjusted();
      const ok = (await applyLayerWarp(doc, layer.id, corners, '几何校正')) || false;
      if (!ok) {
        doc.manifest = JSON.parse(before);
        doc.recompose();
      }
      onClosed();
    })();
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    wrap.remove();
    onClosed();
  });
}

/** Profile name → proof lookups, so re-enabling a soft proof is instant. */
const proofLookupCache = new Map<string, import('../../src/cmyk.js').ProofLookups>();

/** View › CMYK, as a panel: pick the output profile, proof the canvas with
 *  it (校样颜色), gray what the press can't hold (溢色警告). Applies live;
 *  取消 restores the state the dialog opened with. */
export function openCmykProofDialog(doc: DocumentModel, backend: Backend, onClosed: () => void): void {
  const { body, close } = openShell('CMYK 软打样');
  const openedWith = doc.proof ? { ...doc.proof } : null;
  const state = {
    name: doc.proof?.name ?? '',
    lookups: doc.proof?.lookups ?? null,
    proofsColors: doc.proof?.proofsColors ?? true,
    warnsGamut: doc.proof?.warnsGamut ?? false,
  };

  const apply = (): void => {
    doc.proof = state.lookups && (state.proofsColors || state.warnsGamut)
      ? { name: state.name, lookups: state.lookups, proofsColors: state.proofsColors, warnsGamut: state.warnsGamut }
      : null;
    doc.recompose();
  };

  const row = document.createElement('label');
  row.className = 'dlg-row';
  row.innerHTML = '<span>配置文件</span>';
  const select = document.createElement('select');
  select.innerHTML = '<option value="">（加载中…）</option>';
  select.disabled = true;
  row.append(select);
  body.append(row);
  void backend.cmykProfiles().then((list) => {
    select.disabled = false;
    if (!list.length) {
      select.innerHTML = '<option value="">（未找到 CMYK 配置文件）</option>';
      return;
    }
    select.innerHTML = '';
    for (const p of list) {
      const option = document.createElement('option');
      option.value = p.name;
      option.textContent = `${p.name} (${(p.size / 1024).toFixed(0)} KB)`;
      select.append(option);
    }
    if (!state.name) state.name = list.some((p) => /rswop/i.test(p.name)) ? 'RSWOP' : list[0].name;
    if (!list.some((p) => p.name === state.name)) state.name = list[0].name;
    select.value = state.name;
    void loadProfile(state.name);
  }).catch((e) => { select.innerHTML = `<option value="">${String(e)}</option>`; });

  const loadProfile = (name: string): void => {
    const cached = proofLookupCache.get(name);
    if (cached) { state.name = name; state.lookups = cached; apply(); return; }
    select.disabled = true;
    void backend.cmykProfileBytes(name).then(async (b64) => {
      const { parseIcc, buildProofLookups } = await import('../../src/cmyk.js');
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const lookups = buildProofLookups(parseIcc(bytes));
      proofLookupCache.set(name, lookups);
      state.name = name;
      state.lookups = lookups;
      select.disabled = false;
      apply();
    }).catch((e) => {
      select.disabled = false;
      select.innerHTML = `<option value="${name}">${name} — ${String(e)}</option>`;
    });
  };
  select.addEventListener('change', () => {
    if (select.value) void loadProfile(select.value);
  });

  const checkbox = (label: string, key: 'proofsColors' | 'warnsGamut'): void => {
    const el = document.createElement('label');
    el.className = 'dlg-row';
    el.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = state[key];
    input.addEventListener('change', () => { state[key] = input.checked; apply(); });
    el.append(input);
    body.append(el);
  };
  checkbox('校样颜色（印刷效果）', 'proofsColors');
  checkbox('溢色警告（灰色 = 印不出）', 'warnsGamut');

  const hint = document.createElement('p');
  hint.className = 'dlg-sub';
  hint.style.color = 'var(--text-dim)';
  hint.textContent = '只影响画布显示（打样），不改动文档像素；导出 CMYK 时用同一配置文件。';
  body.append(hint);

  const wrap = body.closest('.dialog-wrap')!;
  wrap.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    close();
    onClosed();
  });
  wrap.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    close();
    doc.proof = openedWith;
    doc.recompose();
    onClosed();
  });
}
