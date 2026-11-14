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

/** Build the dialog controls over `extras`; `onChanged` fires on any edit
 *  (the caller stores the object back into paintState.v2Extras). */
export function openV2BrushDialog(extras: V2Extras, onClosed: (extras: V2Extras) => void): void {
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
    onClosed(ex);
    close();
  });
  body.closest('.dialog')!.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
}


