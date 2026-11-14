/**
 * v2 笔刷设置 dialog (T12 slice 1): the paint-engine brush spec's dynamics
 * sections as editor controls — spacing, scattering (jitter/axes), shape
 * dynamics (size/angle jitter), color dynamics, wet edges, noise. Controls
 * edit the caller-owned extras object (paintState.v2Extras), which tools2d
 * spreads into the brush spec at stroke time; absent fields ride the engine
 * defaults. The dynamics UI (curves/scatter/texture pickers) deepens here in
 * later slices — the engine already runs every field.
 */

import { openShell } from './dialogs.js';

export interface V2Extras {
  spacing?: number;
  spacingEnabled?: boolean;
  scatterEnabled?: boolean;
  scatterJitter?: number;
  scatterBothAxes?: boolean;
  sizeJitter?: number;
  angleJitter?: number;
  hueJitter?: number;
  saturationJitter?: number;
  wetEdges?: boolean;
  noise?: boolean;
}

/** Build the dialog controls over `extras`; `onClosed` fires with the edited
 *  extras, `onPreset` fires when the painter picks a built-in preset (the
 *  caller applies its brush JSON — the preset IS the spec basis, its size
 *  drives paintState.size). */
export function openV2BrushDialog(
  extras: V2Extras,
  hooks: { onClosed: (extras: V2Extras) => void; onPreset?: (brushJson: Record<string, unknown>) => void },
): void {
  const { body, close } = openShell('v2 笔刷设置');
  const ex: V2Extras = { ...extras };
  const pct = (v: number): string => `${Math.round(v * 100)}%`;

  const checkbox = (label: string, value: boolean, apply: (v: boolean) => void): void => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = value;
    input.addEventListener('change', () => apply(input.checked));
    row.append(input);
    body.append(row);
  };
  const slider = (label: string, min: number, max: number, value: number, apply: (v: number) => void): void => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    const out = document.createElement('span');
    out.textContent = pct(value);
    input.addEventListener('input', () => {
      out.textContent = pct(Number(input.value));
      apply(Number(input.value));
    });
    row.append(input, out);
    body.append(row);
  };

  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = '控件写入当前会话的 v2 笔刷规格；下一笔即按此规格作画（wasm 引擎）。';
  body.append(hint);

  // ---- 预设（38 内置，来自 wasm 引擎的 presets.builtin）----
  const presetSelect = document.createElement('select');
  presetSelect.style.flex = '1';
  const presetRow = document.createElement('label');
  presetRow.className = 'dlg-row';
  presetRow.innerHTML = '<span>内置笔刷</span>';
  presetRow.append(presetSelect);
  body.append(presetRow);
  // engine 引用由调用方经 paint-engine.ts 注入（wasm 模块）
  const presetsFn = (globalThis as unknown as { __compoV2Presets?: () => Array<{ name: string; group: string }> }).__compoV2Presets;
  const pickFn = (globalThis as unknown as { __compoV2PresetBrush?: (name: string) => Record<string, unknown> | null }).__compoV2PresetBrush;
  if (presetsFn && pickFn) {
    try {
      const list = presetsFn();
      for (const p of list) {
        const o = document.createElement('option');
        o.value = p.name;
        o.textContent = `${p.group} › ${p.name}`;
        presetSelect.append(o);
      }
      presetSelect.addEventListener('change', () => {
        const brush = pickFn(presetSelect.value);
        if (brush && hooks.onPreset) hooks.onPreset(brush);
        // 预设即规格基础：把它的关键字段反映进控件
        const b = brush as { spacing?: number; spacingEnabled?: boolean; wetEdges?: boolean; noise?: boolean };
        if (b.spacing !== undefined) ex.spacing = b.spacing;
        ex.spacingEnabled = b.spacingEnabled ?? true;
        ex.wetEdges = b.wetEdges ?? false;
        ex.noise = b.noise ?? false;
      });
    } catch { /* presets unavailable */ }
  }

  // ---- 出锋（渐隐）：尺寸控制 Fade + 步数 ----
  const sizeControlSel = document.createElement('select');
  for (const [v, label] of [['off', '关'], ['penPressure', '笔压力'], ['fade', '渐隐（出锋）']] as const) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = label;
    sizeControlSel.append(o);
  }
  const curControl = (ex as { sizeControl?: string }).sizeControl ?? 'off';
  sizeControlSel.value = curControl;
  const controlRow = document.createElement('label');
  controlRow.className = 'dlg-row';
  controlRow.innerHTML = '<span>尺寸控制</span>';
  controlRow.append(sizeControlSel);
  body.append(controlRow);
  const fadeSteps = document.createElement('input');
  fadeSteps.type = 'number';
  fadeSteps.min = '1';
  fadeSteps.max = '10000';
  fadeSteps.value = String((ex as { fadeSteps?: number }).fadeSteps ?? 60);
  const fadeRow = document.createElement('label');
  fadeRow.className = 'dlg-row';
  fadeRow.innerHTML = '<span>出锋长度（步）</span>';
  fadeRow.append(fadeSteps);
  fadeRow.hidden = sizeControlSel.value !== 'fade';
  body.append(fadeRow);
  sizeControlSel.addEventListener('change', () => {
    (ex as { sizeControl?: string }).sizeControl = sizeControlSel.value;
    fadeRow.hidden = sizeControlSel.value !== 'fade';
  });
  fadeSteps.addEventListener('change', () => {
    (ex as { fadeSteps?: number }).fadeSteps = Math.min(10000, Math.max(1, Number(fadeSteps.value)));
  });

  checkbox('间距（关 = 速度间距）', ex.spacingEnabled !== false, (v) => { ex.spacingEnabled = v; });
  slider('间距 %', 1, 100, Math.round((ex.spacing ?? 0.1) * 100), (v) => { ex.spacing = v / 100; });
  checkbox('散布', ex.scatterEnabled === true, (v) => { ex.scatterEnabled = v; });
  slider('散布量 %', 0, 100, Math.round((ex.scatterJitter ?? 0) * 100), (v) => { ex.scatterJitter = v / 100; ex.scatterEnabled = true; });
  checkbox('双轴散布', ex.scatterBothAxes === true, (v) => { ex.scatterBothAxes = v; ex.scatterEnabled = true; });
  slider('尺寸抖动 %', 0, 100, Math.round((ex.sizeJitter ?? 0) * 100), (v) => { ex.sizeJitter = v / 100; });
  slider('角度抖动 %', 0, 100, Math.round((ex.angleJitter ?? 0) * 100), (v) => { ex.angleJitter = v / 100; });
  slider('色相抖动 %', 0, 100, Math.round((ex.hueJitter ?? 0) * 100), (v) => { ex.hueJitter = v / 100; });
  slider('饱和抖动 %', 0, 100, Math.round((ex.saturationJitter ?? 0) * 100), (v) => { ex.saturationJitter = v / 100; });
  checkbox('湿边', ex.wetEdges === true, (v) => { ex.wetEdges = v; });
  checkbox('噪点', ex.noise === true, (v) => { ex.noise = v; });

  body.closest('.dialog')!.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    hooks.onClosed(ex);
    close();
  });
  body.closest('.dialog')!.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
}


