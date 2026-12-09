/**
 * v2 笔刷设置 dialog (T12): the paint-engine brush spec's dynamics sections
 * as editor controls — spacing, scattering (jitter/axes), shape dynamics
 * (size/angle/roundness jitter, their controls, minimum diameter, minimum
 * roundness, tilt scale, brush projection, flip jitter), Brush
 * Pose, per-channel response curves (size/opacity/flow, the owner's item 1)
 * each with its control (pen pressure / tilt / rotation / wheel, fade), taper,
 * texture + image tips, dual brush, color dynamics, wet edges, noise, and the
 * built-in preset picker. Controls edit the caller-owned extras object
 * (paintState.v2Extras) in flat keys; tools2d hands them to V2StrokeEngine,
 * whose translateExtras reshapes them into the engine's section-shaped brush
 * JSON at stroke time.
 */

import { openShell } from './dialogs.js';
import { fcSample, v2Carry } from './v2-brush.js';

/** 画笔姿态（引擎 brush.rs 的 `Pose`，serde camelCase）：固定的倾斜 / 笔杆角度 / 压力。 */
export interface BrushPose {
  enabled: boolean;
  tiltX?: number;
  tiltY?: number;
  rotation?: number;
  pressure?: number;
  overrideTiltX?: boolean;
  overrideTiltY?: boolean;
  overrideRotation?: boolean;
  overridePressure?: boolean;
}

/** 驱动一个通道的控制（引擎 `Control`，去掉只属于角度的两个方向控制）。 */
const CONTROLS = ['off', 'fade', 'penPressure', 'penTilt', 'stylusWheel', 'rotation'] as const;
const SIZE_CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ['off', '关'], ['penPressure', '笔压力'], ['fade', '渐隐（出锋）'], ['penTilt', '笔倾斜'], ['rotation', '笔杆旋转'], ['stylusWheel', '滚轮'],
];
/** 不透明度、流量与圆度的控制：与尺寸同一张表（渐隐共用「出锋长度」那一步数）。 */
const CHANNEL_CONTROLS: ReadonlyArray<readonly [string, string]> = SIZE_CONTROLS;
/** 角度另有两个方向控制（引擎 `Control::InitialDirection` / `Direction`）。 */
const ANGLE_CONTROLS: ReadonlyArray<readonly [string, string]> = [...SIZE_CONTROLS, ['initialDirection', '初始方向'], ['direction', '方向']];
/** 一份预设里的控制值；不认识的按没选处理。 */
const controlOf = (v: unknown): string | undefined => (typeof v === 'string' && (CONTROLS as readonly string[]).includes(v) ? v : undefined);
const angleControlOf = (v: unknown): string | undefined =>
  (typeof v === 'string' && (['initialDirection', 'direction'] as const).includes(v as 'initialDirection' | 'direction') ? v : controlOf(v));

export interface V2Extras {
  spacing?: number;
  spacingEnabled?: boolean;
  scatterEnabled?: boolean;
  scatterJitter?: number;
  scatterBothAxes?: boolean;
  sizeJitter?: number;
  angleJitter?: number;
  /** 逐通道曲线（第 1 条）：点列表 [[x,y],…]，引擎端是单调三次样条 */
  sizeCurve?: [number, number][];
  opacityCurve?: [number, number][];
  flowCurve?: [number, number][];
  /** 驱动该通道的控制：'off' | 'penPressure' | 'penTilt' | 'stylusWheel' | 'rotation' | 'fade'，
   *  渐隐共用 `fadeSteps`。倾斜、笔杆旋转、滚轮只有笔才有（pen-input.ts）。
   *  尺寸控制是压感尺寸的唯一来源：选项栏的「压感尺寸」勾选框读写的也是它。 */
  sizeControl?: string;
  opacityControl?: string;
  flowControl?: string;
  /** 角度控制：上列六项之外，另有两个只属于角度的方向控制。 */
  angleControl?: string;
  roundnessControl?: string;
  fadeSteps?: number;
  /** Photoshop 的最小直径（0..1）：控制与抖动最多把笔尖收到这个比例 */
  sizeMinimum?: number;
  /** 圆度抖动 0..1，与 Photoshop 的最小圆度（0..1）：控制与抖动最多把笔尖压到这个圆度 */
  roundnessJitter?: number;
  roundnessMinimum?: number;
  /** 翻转抖动：每个 dab 随机把笔尖镜像（笔尖不对称时才看得出） */
  flipXJitter?: boolean;
  flipYJitter?: boolean;
  /** 倾斜缩放 0..2（0–200 %）：尺寸控制取「笔倾斜」时，笔越平笔尖越扁 */
  tiltScale?: number;
  /** 画笔投影：笔尖顺着倾斜方向透视缩短、跟着笔杆转动 */
  brushProjection?: boolean;
  /** 画笔姿态：用固定值代替数位板的输入，每个轴一个替代开关（引擎 `pose`，原样透传） */
  pose?: BrushPose;
  hueJitter?: number;
  saturationJitter?: number;
  /** 对数空间间距 (T19)：按半径计步（大笔尖步数减半） */
  spacingInRadii?: boolean;
  /** 混色笔湿度抖动 (T17)：走 Transfer.wetness（引擎仅在 transfer 启用时读取） */
  wetnessJitter?: number;
  /** 混色笔 (T17)：透传引擎 MixerSettings（enabled 开关 + Wet/Load/Mix/Flow） */
  mixer?: {
    enabled: boolean;
    wet: number;
    load: number;
    mix: number;
    flow: number;
    sampleAllLayers: boolean;
    cleanAfterStroke: boolean;
    loadAfterStroke: boolean;
  };
  /** 所选预设里既不归选项栏、也不归本对话框控件的字段（v2Carry）：随规格原样带过去 */
  carry?: Record<string, unknown>;
  wetEdges?: boolean;
  noise?: boolean;
  textureEnabled?: boolean;
  textureStyle?: string;
  textureScale?: number;
  textureDepth?: number;
  textureMode?: string;
  /** 图片笔尖：引擎 GrayTile serde 形（u16 小端 base64） */
  tipImage?: { width: number; height: number; data: string };
  /** 画布纹理通道 (T17 切片 2)：笔画沉积 alpha 按程序图案调制 */
  grainEnabled?: boolean;
  grainStyle?: string;
  grainSize?: number;
  grainDepth?: number;
  dualEnabled?: boolean;
  /** 第二笔刷尺寸（px，引擎 dualBrush.size） */
  dualSize?: number;
  dualHardness?: number;
  dualSpacing?: number;
  dualScatter?: number;
}

/** Krita-style mini curve editor: drag points, click empty space to add
 *  (≤16), double-click an interior point to remove. Endpoint x stay pinned
 *  at 0 / 1. */
class CurveEditor {
  private readonly cvs: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private pts: [number, number][];
  private drag = -1;
  private redraw: () => void = () => {};
  private readonly W = 224;
  private readonly H = 132;
  private readonly pad = 8;

  constructor(pts: [number, number][] | undefined, onChange: (pts: [number, number][]) => void) {
    this.pts = CurveEditor.normalize(pts);
    const cvs = document.createElement('canvas');
    cvs.width = this.W;
    cvs.height = this.H;
    cvs.style.cssText = 'border:1px solid var(--line); border-radius:3px; background:#262626; cursor:crosshair; touch-action:none;';
    this.cvs = cvs;
    this.ctx = cvs.getContext('2d')!;
    const toPx = (p: [number, number]): [number, number] =>
      [this.pad + p[0] * (this.W - 2 * this.pad), this.H - this.pad - p[1] * (this.H - 2 * this.pad)];
    const toVal = (px: number, py: number): [number, number] =>
      [(px - this.pad) / (this.W - 2 * this.pad), (this.H - this.pad - py) / (this.H - 2 * this.pad)];
    const draw = (): void => {
      const c = this.ctx;
      const { W, H, pad } = this;
      c.clearRect(0, 0, W, H);
      c.strokeStyle = '#3a3a3a';
      c.lineWidth = 1;
      for (let g = 1; g < 4; g++) {
        const gx = pad + ((W - 2 * pad) * g) / 4;
        const gy = pad + ((H - 2 * pad) * g) / 4;
        c.beginPath();
        c.moveTo(gx, pad);
        c.lineTo(gx, H - pad);
        c.moveTo(pad, gy);
        c.lineTo(W - pad, gy);
        c.stroke();
      }
      const line = fcSample(this.pts, 64);
      c.strokeStyle = '#e8e8e8';
      c.lineWidth = 1.5;
      c.beginPath();
      if (line) {
        line.forEach((p, i) => {
          const [x, y] = toPx(p);
          if (i === 0) c.moveTo(x, y);
          else c.lineTo(x, y);
        });
      } else {
        const [x0, y0] = toPx([0, 0]);
        const [x1, y1] = toPx([1, 1]);
        c.moveTo(x0, y0);
        c.lineTo(x1, y1);
      }
      c.stroke();
      c.fillStyle = '#f0f0f0';
      for (const p of this.pts) {
        const [x, y] = toPx(p);
        c.fillRect(x - 3, y - 3, 6, 6);
      }
    };
    const hit = (ev: PointerEvent): number => {
      const r = cvs.getBoundingClientRect();
      const [vx, vy] = toVal(ev.clientX - r.left, ev.clientY - r.top);
      let best = -1;
      let bestD = 0.05;
      this.pts.forEach((p, i) => {
        const d = Math.hypot(p[0] - vx, (p[1] - vy) * (this.H / this.W));
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      return best;
    };
    const clampMove = (): void => {
      const n = this.pts.length;
      this.pts.forEach((p, i) => {
        p[0] = Math.min(1, Math.max(0, p[0]));
        p[1] = Math.min(1, Math.max(0, p[1]));
        if (i > 0) p[0] = Math.max(this.pts[i - 1][0] + 1e-3, p[0]);
        if (i < n - 1) p[0] = Math.min(this.pts[i + 1][0] - 1e-3, p[0]);
      });
      this.pts[0][0] = 0;
      this.pts[n - 1][0] = 1;
    };
    const emit = (): void => {
      draw();
      onChange(this.pts.map((p) => [p[0], p[1]] as [number, number]));
    };
    cvs.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      cvs.setPointerCapture(ev.pointerId);
      let i = hit(ev);
      if (i < 0 && this.pts.length < 16) {
        const r = cvs.getBoundingClientRect();
        const [vx] = toVal(ev.clientX - r.left, ev.clientY - r.top);
        const x = Math.min(1, Math.max(0, vx));
        let at = 0;
        while (at < this.pts.length && this.pts[at][0] < x) at++;
        const yBefore = at > 0 ? this.pts[at - 1][1] : 0;
        const yAfter = at < this.pts.length ? this.pts[at][1] : 1;
        this.pts.splice(at, 0, [x, (yBefore + yAfter) / 2]);
        i = at;
        clampMove();
        emit();
      }
      this.drag = i;
    });
    cvs.addEventListener('pointermove', (ev) => {
      if (this.drag < 0) return;
      const r = cvs.getBoundingClientRect();
      const [vx, vy] = toVal(ev.clientX - r.left, ev.clientY - r.top);
      this.pts[this.drag] = [Math.min(1, Math.max(0, vx)), Math.min(1, Math.max(0, vy))];
      clampMove();
      emit();
    });
    const endDrag = (): void => {
      this.drag = -1;
    };
    cvs.addEventListener('pointerup', endDrag);
    cvs.addEventListener('pointercancel', endDrag);
    cvs.addEventListener('dblclick', (ev) => {
      const i = hit(ev as unknown as PointerEvent);
      if (i > 0 && i < this.pts.length - 1) {
        this.pts.splice(i, 1);
        emit();
      }
    });
    this.redraw = draw;
    draw();
  }

  private static normalize(pts: [number, number][] | undefined): [number, number][] {
    return pts && pts.length >= 2 ? pts.map((p) => [p[0], p[1]] as [number, number]) : [[0, 0], [1, 1]];
  }

  element(): HTMLCanvasElement {
    return this.cvs;
  }

  setPoints(pts: [number, number][] | undefined): void {
    this.pts = CurveEditor.normalize(pts);
    this.redraw();
  }
}

/** Build the dialog controls over `extras`; `onClosed` fires with the edited
 *  extras, `onPreset` fires when the painter picks a built-in preset (the
 *  caller applies its size to the options bar — the preset IS the spec
 *  basis; this dialog mirrors its fields into the controls). */
export interface ImportedPreset {
  name: string;
  brush: {
    size: number;
    hardness: number;
    spacing: number;
    angle: number;
    roundness: number;
    aliased?: boolean;
    tipImage?: { width: number; height: number; data: string };
  };
}

export function openV2BrushDialog(
  extras: V2Extras,
  hooks: {
    onClosed: (extras: V2Extras) => void;
    onPreset?: (brushJson: Record<string, unknown>) => void;
    /** 会话里已导入的 .abr 预设（T18）；absent = 无导入面 */
    importedPresets?: () => ImportedPreset[];
    /** 解析并导入一个 .abr 文件；returns 摘要给状态提示 */
    importAbr?: (file: File) => Promise<{ count: number; warnings: number; fileVersion: number }>;
  },
): void {
  const { body, close } = openShell('v2 笔刷设置');
  const ex: V2Extras = { ...extras };
  const syncs: Array<() => void> = []; // control refresh after a preset pick
  // a slider's readout: every percent slider here already works in percent (10, not 0.1)
  const pct = (v: number): string => `${Math.round(v)}%`;

  const checkbox = (label: string, get: () => boolean, set: (v: boolean) => void, parent: HTMLElement = body): HTMLInputElement => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = get();
    input.addEventListener('change', () => set(input.checked));
    row.append(input);
    parent.append(row);
    syncs.push(() => {
      input.checked = get();
    });
    return input;
  };
  const slider = (label: string, min: number, max: number, get: () => number, set: (v: number) => void, fmt: (v: number) => string = pct, parent: HTMLElement = body): HTMLInputElement => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.value = String(get());
    const out = document.createElement('span');
    out.textContent = fmt(get());
    input.addEventListener('input', () => {
      out.textContent = fmt(Number(input.value));
      set(Number(input.value));
    });
    row.append(input, out);
    parent.append(row);
    syncs.push(() => {
      input.value = String(get());
      out.textContent = fmt(get());
    });
    return input;
  };
  const select = (label: string, options: ReadonlyArray<readonly [string, string]>, get: () => string, set: (v: string) => void, parent: HTMLElement = body): HTMLSelectElement => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const sel = document.createElement('select');
    for (const [v, l] of options) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      sel.append(o);
    }
    sel.value = get();
    sel.addEventListener('change', () => set(sel.value));
    row.append(sel);
    parent.append(row);
    syncs.push(() => {
      sel.value = get();
    });
    return sel;
  };
  const details = (title: string): HTMLElement => {
    const d = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = title;
    d.append(sum);
    body.append(d);
    return d;
  };
  const hint = (text: string, parent: HTMLElement = body): void => {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    parent.append(p);
  };

  // Curve editors get assigned as the 曲线 section builds; applyPreset (only
  // ever invoked from a user click, after setup) refreshes them if present.
  let sizeCurveEd: CurveEditor | null = null;
  let opacityCurveEd: CurveEditor | null = null;
  let flowCurveEd: CurveEditor | null = null;

  /** Mirror a preset's section-shaped brush JSON into the flat extras and
   *  refresh every control — 预设即规格基础. */
  const applyPreset = (b: Record<string, unknown>): void => {
    const sec = (k: string): Record<string, unknown> => ((b[k] ?? {}) as Record<string, unknown>);
    ex.spacing = typeof b.spacing === 'number' ? b.spacing : 0.1;
    ex.spacingEnabled = b.spacingEnabled !== false;
    const sc = sec('scattering');
    ex.scatterEnabled = sc.enabled === true;
    const scat = (sc.scatter ?? {}) as Record<string, unknown>;
    ex.scatterJitter = typeof scat.jitter === 'number' ? scat.jitter : 0;
    ex.scatterBothAxes = scat.bothAxes === true;
    const sd = sec('shapeDynamics');
    const sdSize = (sd.size ?? {}) as Record<string, unknown>;
    const sdAngle = (sd.angle ?? {}) as Record<string, unknown>;
    const sdRoundness = (sd.roundness ?? {}) as Record<string, unknown>;
    ex.sizeJitter = typeof sdSize.jitter === 'number' ? sdSize.jitter : 0;
    ex.angleJitter = typeof sdAngle.jitter === 'number' ? sdAngle.jitter : 0;
    ex.angleControl = angleControlOf(sdAngle.control) ?? 'off';
    ex.roundnessJitter = typeof sdRoundness.jitter === 'number' ? sdRoundness.jitter : 0;
    ex.roundnessControl = controlOf(sdRoundness.control) ?? 'off';
    ex.roundnessMinimum = typeof sdRoundness.minimum === 'number' ? sdRoundness.minimum : 0;
    ex.flipXJitter = sd.flipXJitter === true;
    ex.flipYJitter = sd.flipYJitter === true;
    // the controls as the engine wrote them; a size row with no control reads as the pressureSize shortcut's answer
    ex.sizeControl = controlOf(sdSize.control) ?? (b.pressureSize === true ? 'penPressure' : 'off');
    ex.fadeSteps = typeof sdSize.fadeSteps === 'number' ? sdSize.fadeSteps : 60;
    ex.sizeCurve = Array.isArray(sdSize.curve) ? (sdSize.curve as [number, number][]) : undefined;
    ex.sizeMinimum = typeof sdSize.minimum === 'number' ? sdSize.minimum : 0;
    ex.tiltScale = typeof sd.tiltScale === 'number' ? sd.tiltScale : 0;
    ex.brushProjection = sd.brushProjection === true;
    ex.pose = typeof b.pose === 'object' && b.pose !== null ? { ...(b.pose as BrushPose) } : undefined;
    const tr = sec('transfer');
    const trOp = (tr.opacity ?? {}) as Record<string, unknown>;
    const trFlow = (tr.flow ?? {}) as Record<string, unknown>;
    const trWet = (tr.wetness ?? {}) as Record<string, unknown>;
    ex.opacityControl = controlOf(trOp.control) ?? 'off';
    ex.opacityCurve = Array.isArray(trOp.curve) ? (trOp.curve as [number, number][]) : undefined;
    ex.flowControl = controlOf(trFlow.control) ?? 'off';
    ex.flowCurve = Array.isArray(trFlow.curve) ? (trFlow.curve as [number, number][]) : undefined;
    ex.wetnessJitter = typeof trWet.jitter === 'number' ? trWet.jitter : undefined;
    const cdy = sec('colorDynamics');
    ex.hueJitter = typeof cdy.hueJitter === 'number' ? cdy.hueJitter : 0;
    ex.saturationJitter = typeof cdy.saturationJitter === 'number' ? cdy.saturationJitter : 0;
    ex.wetEdges = b.wetEdges === true;
    ex.noise = b.noise === true;
    const tx = sec('texture');
    ex.textureEnabled = tx.enabled === true;
    const pat = (tx.pattern ?? {}) as Record<string, unknown>;
    const proc = (pat.procedural ?? {}) as Record<string, unknown>;
    ex.textureStyle = typeof proc.style === 'string' ? proc.style : 'noise';
    ex.textureScale = typeof tx.scale === 'number' ? tx.scale : 1;
    ex.textureDepth = typeof tx.depth === 'number' ? tx.depth : 1;
    ex.textureMode = typeof tx.mode === 'string' ? tx.mode : 'multiply';
    const tip = (b.tip ?? {}) as Record<string, unknown>;
    const sampled = (tip.sampled ?? null) as { width: number; height: number; data: string } | null;
    ex.tipImage = sampled && typeof sampled.width === 'number' ? sampled : undefined;
    const db = sec('dualBrush');
    ex.dualEnabled = db.enabled === true;
    ex.dualSize = typeof db.size === 'number' ? db.size : 20;
    ex.dualHardness = typeof db.hardness === 'number' ? db.hardness : 1;
    ex.dualSpacing = typeof db.spacing === 'number' ? db.spacing : 0.25;
    ex.dualScatter = typeof db.scatter === 'number' ? db.scatter : 0;
    // the mixer is the preset's own: what the last preset left behind must not
    // ride on under the next one's name
    ex.mixer = typeof b.mixer === 'object' && b.mixer !== null ? (structuredClone(b.mixer) as V2Extras['mixer']) : undefined;
    ex.spacingInRadii = b.spacingInRadii === true ? true : undefined;
    // what the preset carries beyond these controls rides along unchanged
    ex.carry = v2Carry(b);
    sizeCurveEd?.setPoints(ex.sizeCurve);
    opacityCurveEd?.setPoints(ex.opacityCurve);
    flowCurveEd?.setPoints(ex.flowCurve);
    tipThumbRefresh();
    syncs.forEach((f) => f());
  };

  hint('控件写入当前会话的 v2 笔刷规格；下一笔即按此规格作画（wasm 引擎）。');

  // ---- 预设（38 内置，来自 wasm 引擎的 presets.builtin；按组 optgroup）----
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
      const groups = new Map<string, Array<{ name: string }>>();
      for (const p of list) {
        if (!groups.has(p.group)) groups.set(p.group, []);
        groups.get(p.group)!.push(p);
      }
      for (const [group, items] of groups) {
        const og = document.createElement('optgroup');
        og.label = group;
        for (const p of items) {
          const o = document.createElement('option');
          o.value = p.name;
          o.textContent = p.name;
          og.append(o);
        }
        presetSelect.append(og);
      }
      presetSelect.addEventListener('change', () => {
        const brush = pickFn(presetSelect.value);
        if (!brush) return;
        hooks.onPreset?.(brush);
        applyPreset(brush);
      });
    } catch { /* presets unavailable */ }
  }

  // ---- .abr 导入 (T18)：文件选择 → 解析映射 → 会话 optgroup ----
  if (hooks.importAbr && hooks.importedPresets) {
    const abrBtn = document.createElement('button');
    abrBtn.textContent = '导入 .abr…';
    abrBtn.title = 'Photoshop 笔刷文件（legacy v1/v2；v6+ 暂不支持）——导入进会话预设组';
    const abrIn = document.createElement('input');
    abrIn.type = 'file';
    abrIn.accept = '.abr';
    abrIn.style.display = 'none';
    const rebuildImported = (): void => {
      // drop the previous imported optgroup, re-add from the session list
      presetSelect.querySelector('optgroup[data-imported]')?.remove();
      const list = hooks.importedPresets?.() ?? [];
      if (list.length === 0) return;
      const og = document.createElement('optgroup') as HTMLOptGroupElement;
      og.label = '导入（会话）';
      og.dataset.imported = '1';
      list.forEach((p, i) => {
        const o = document.createElement('option');
        o.value = `__imp_${i}`;
        o.textContent = p.name;
        og.append(o);
      });
      presetSelect.append(og);
    };
    abrIn.addEventListener('change', () => {
      const f = abrIn.files?.[0];
      if (!f) return;
      void hooks.importAbr!(f).then(({ count, warnings, fileVersion }) => {
        rebuildImported();
        abrBtn.textContent = warnings > 0 ? `已导入 ${count}（${warnings} 条警告）` : `已导入 ${count}`;
        presetSelect.value = `__imp_${count - 1}`;
        presetSelect.dispatchEvent(new Event('change'));
      }).catch((err: Error) => {
        abrBtn.textContent = '导入失败';
        abrBtn.title = err.message;
      });
    });
    abrBtn.addEventListener('click', () => abrIn.click());
    const abrRow = document.createElement('div');
    abrRow.className = 'dlg-row';
    abrRow.append(abrBtn, abrIn);
    body.append(abrRow);
    rebuildImported();
    // picking an IMPORTED preset spreads its engine-shaped fragment into ex
    presetSelect.addEventListener('change', () => {
      if (!presetSelect.value.startsWith('__imp_')) return;
      const list = hooks.importedPresets?.() ?? [];
      const p = list[Number(presetSelect.value.slice(6))];
      if (!p) return;
      ex.spacing = p.brush.spacing;
      ex.tipImage = p.brush.tipImage;
      hooks.onPreset?.({ size: p.brush.size });
      hint(`已应用导入预设：${p.name}（${p.brush.size}px）`);
    });
  }

  // ---- 笔尖（计算圆头 / 图片笔尖）----
  const tipThumb = document.createElement('canvas');
  tipThumb.width = 48;
  tipThumb.height = 48;
  tipThumb.style.cssText = 'border:1px solid var(--line); border-radius:3px; background:#1c1c1c;';
  const tipThumbRefresh = (): void => {
    const c = tipThumb.getContext('2d')!;
    c.clearRect(0, 0, 48, 48);
    if (!ex.tipImage) return;
    const bin = atob(ex.tipImage.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const u16 = new Uint16Array(bytes.buffer);
    const off = document.createElement('canvas');
    off.width = ex.tipImage.width;
    off.height = ex.tipImage.height;
    const oc = off.getContext('2d')!;
    const img = oc.createImageData(ex.tipImage.width, ex.tipImage.height);
    for (let i = 0; i < u16.length; i++) {
      const v = u16[i] >> 8;
      img.data[i * 4] = v;
      img.data[i * 4 + 1] = v;
      img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    oc.putImageData(img, 0, 0);
    c.drawImage(off, 0, 0, 48, 48);
  };
  const tipSection = details('笔尖');
  const tipFile = document.createElement('input');
  tipFile.type = 'file';
  tipFile.accept = 'image/png,image/jpeg,image/webp';
  tipFile.style.display = 'none';
  const tipBtn = document.createElement('button');
  tipBtn.textContent = '导入图片笔尖…';
  tipBtn.addEventListener('click', () => tipFile.click());
  const tipClear = document.createElement('button');
  tipClear.textContent = '恢复圆头';
  tipClear.addEventListener('click', () => {
    delete ex.tipImage;
    tipThumbRefresh();
  });
  const tipRow = document.createElement('div');
  tipRow.className = 'dlg-row';
  tipRow.append(tipBtn, tipClear, tipThumb);
  tipSection.append(tipRow, tipFile);
  hint('图片笔尖：亮度×不透明度 = 着墨强度（u16 灰度，长边限 256）。', tipSection);
  /** Decode the picked image into the engine's GrayTile form. */
  tipFile.addEventListener('change', () => {
    const file = tipFile.files?.[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(img.src);
      const scale = Math.min(1, 256 / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const c = off.getContext('2d')!;
      c.drawImage(img, 0, 0, w, h);
      const px = c.getImageData(0, 0, w, h).data;
      const u16 = new Uint16Array(w * h);
      for (let i = 0; i < w * h; i++) {
        const a = px[i * 4 + 3] / 255;
        const l = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
        u16[i] = Math.round(Math.min(1, l * a) * 65535);
      }
      const bytes = new Uint8Array(u16.buffer);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      ex.tipImage = { width: w, height: h, data: btoa(bin) };
      tipThumbRefresh();
    };
    img.src = URL.createObjectURL(file);
  });

  // ---- 出锋（渐隐）：尺寸控制 Fade + 步数 ----
  // the same key as the 尺寸曲线 row's own select below: one change refreshes both reads
  select('尺寸控制', SIZE_CONTROLS, () => ex.sizeControl ?? 'off', (v) => {
    ex.sizeControl = v;
    syncs.forEach((f) => f());
  });
  const fadeRow = document.createElement('label');
  fadeRow.className = 'dlg-row';
  fadeRow.innerHTML = '<span>出锋长度（步）</span>';
  const fadeSteps = document.createElement('input');
  fadeSteps.type = 'number';
  fadeSteps.min = '1';
  fadeSteps.max = '10000';
  fadeSteps.value = String(ex.fadeSteps ?? 60);
  fadeSteps.addEventListener('change', () => {
    ex.fadeSteps = Math.min(10000, Math.max(1, Number(fadeSteps.value)));
  });
  fadeRow.append(fadeSteps);
  body.append(fadeRow);
  syncs.push(() => {
    fadeSteps.value = String(ex.fadeSteps ?? 60);
  });
  // ---- 形状动态里跟控制一起读的三项（引擎 Shape Dynamics）：最小直径、倾斜缩放、画笔投影 ----
  hint('最小直径：控制与抖动最多把笔尖收到这个比例。倾斜缩放与画笔投影在尺寸控制取「笔倾斜」时起作用：笔越平笔尖越扁；投影让笔尖顺着倾斜方向缩短、跟着笔杆转动。');
  slider('最小直径 %', 0, 100, () => Math.round((ex.sizeMinimum ?? 0) * 100), (v) => { ex.sizeMinimum = v / 100; });
  slider('倾斜缩放 %', 0, 200, () => Math.round((ex.tiltScale ?? 0) * 100), (v) => { ex.tiltScale = v / 100; });
  checkbox('画笔投影（笔尖随倾斜透视缩短、跟笔杆转动）', () => ex.brushProjection === true, (v) => { ex.brushProjection = v; });

  // ---- 形状动态的角度与圆度（引擎 Shape Dynamics 的 angle / roundness / flip）：角度控制、
  // 圆度抖动 / 控制 / 最小圆度、翻转抖动 ----
  const sdSection = details('角度与圆度');
  hint('角度控制：笔压力、笔倾斜、笔杆旋转、滚轮、渐隐，以及只属于角度的「初始方向」（第一段的方向）与「方向」（笔画当前的方向）。圆度控制从最小圆度跑到笔尖自己的圆度：笔越平，笔尖越扁。没有数位板时用「画笔姿态」给鼠标一个倾斜或笔杆角度。翻转抖动每个 dab 随机镜像笔尖——笔尖不对称时才看得出（圆度不到 100 %、带了图像笔尖或纹理）。', sdSection);
  select('角度控制', ANGLE_CONTROLS, () => ex.angleControl ?? 'off', (v) => { ex.angleControl = v; }, sdSection);
  slider('角度抖动 %', 0, 100, () => Math.round((ex.angleJitter ?? 0) * 100), (v) => { ex.angleJitter = v / 100; }, pct, sdSection);
  slider('圆度抖动 %', 0, 100, () => Math.round((ex.roundnessJitter ?? 0) * 100), (v) => { ex.roundnessJitter = v / 100; }, pct, sdSection);
  select('圆度控制', CHANNEL_CONTROLS, () => ex.roundnessControl ?? 'off', (v) => { ex.roundnessControl = v; }, sdSection);
  slider('最小圆度 %', 0, 100, () => Math.round((ex.roundnessMinimum ?? 0) * 100), (v) => { ex.roundnessMinimum = v / 100; }, pct, sdSection);
  checkbox('翻转 X 抖动', () => ex.flipXJitter === true, (v) => { ex.flipXJitter = v; }, sdSection);
  checkbox('翻转 Y 抖动', () => ex.flipYJitter === true, (v) => { ex.flipYJitter = v; }, sdSection);

  // ---- 逐通道响应曲线（第 1 条：每通道一条可编辑映射曲线）----
  const curveSection = details('逐通道曲线');
  hint('曲线把控制输入（笔压力 / 笔倾斜 / 笔杆旋转 / 滚轮 / 渐隐）映射到该通道的输出；控制为关时曲线不生效。拖点编辑，空白处点击加点，双击去点。只有笔带笔压与姿态：鼠标、触摸照常落满。', curveSection);
  const curveRow = (label: string, keyCurve: 'sizeCurve' | 'opacityCurve' | 'flowCurve', ctrlOpts: ReadonlyArray<readonly [string, string]>, keyCtrl: 'sizeControl' | 'opacityControl' | 'flowControl'): void => {
    const head = document.createElement('div');
    head.className = 'dlg-row';
    head.innerHTML = `<span>${label}</span>`;
    const sel = document.createElement('select');
    for (const [v, l] of ctrlOpts) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      sel.append(o);
    }
    sel.value = (ex[keyCtrl] as string | undefined) ?? 'off';
    sel.addEventListener('change', () => {
      (ex[keyCtrl] as string | undefined) = sel.value;
      // 尺寸控制 above is the same key when this is the size row: refresh every read
      syncs.forEach((f) => f());
    });
    const reset = document.createElement('button');
    reset.textContent = '线性';
    reset.title = '恢复线性（[[0,0],[1,1]]）';
    reset.addEventListener('click', () => {
      (ex[keyCurve] as [number, number][] | undefined) = [[0, 0], [1, 1]];
      ed.setPoints(ex[keyCurve]);
    });
    head.append(sel, reset);
    curveSection.append(head);
    const ed = new CurveEditor(ex[keyCurve], (pts) => {
      (ex[keyCurve] as [number, number][] | undefined) = pts;
    });
    curveSection.append(ed.element());
    if (keyCurve === 'sizeCurve') sizeCurveEd = ed;
    else if (keyCurve === 'opacityCurve') opacityCurveEd = ed;
    else flowCurveEd = ed;
    syncs.push(() => {
      sel.value = (ex[keyCtrl] as string | undefined) ?? 'off';
    });
  };
  curveRow('尺寸曲线', 'sizeCurve', SIZE_CONTROLS, 'sizeControl');
  curveRow('不透明度曲线', 'opacityCurve', CHANNEL_CONTROLS, 'opacityControl');
  curveRow('流量曲线', 'flowCurve', CHANNEL_CONTROLS, 'flowControl');

  // ---- 画笔姿态：固定的倾斜 / 笔杆角度 / 压力代替数位板的输入（引擎 Brush Pose）----
  const poseSection = details('画笔姿态');
  hint('没有数位板也能试笔的姿态：每个轴勾上「替代」就用这里的固定值，不勾用笔的实时值。这是笔刷规格的一部分，由引擎施加——回放与落笔一致。', poseSection);
  const pose = (): Record<string, unknown> => (ex.pose ?? {}) as unknown as Record<string, unknown>;
  const setPose = (patch: Partial<BrushPose>): void => {
    ex.pose = { ...pose(), ...patch } as BrushPose;
  };
  const deg = (v: number): string => `${Math.round(v)}°`;
  const poseAxis = (
    label: string,
    key: 'tiltX' | 'tiltY' | 'rotation' | 'pressure',
    flag: 'overrideTiltX' | 'overrideTiltY' | 'overrideRotation' | 'overridePressure',
    min: number,
    max: number,
    dflt: number,
    toSlider: (stored: number) => number,
    toStored: (slider: number) => number,
    fmt: (v: number) => string,
  ): void => {
    const stored = (): number => {
      const v = pose()[key];
      return typeof v === 'number' && Number.isFinite(v) ? (v as number) : dflt;
    };
    const row = document.createElement('label');
    row.className = 'dlg-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.title = '替代：用这个固定值，不用笔的实时值';
    box.addEventListener('change', () => setPose({ [flag]: box.checked }));
    const name = document.createElement('span');
    name.textContent = label;
    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    const out = document.createElement('span');
    range.addEventListener('input', () => {
      out.textContent = fmt(Number(range.value));
      // a value set by hand is meant to be used: the axis is overridden and the pose is on
      setPose({ [key]: toStored(Number(range.value)), [flag]: true, enabled: true });
    });
    row.append(box, name, range, out);
    poseSection.append(row);
    syncs.push(() => {
      box.checked = pose()[flag] === true;
      range.value = String(Math.round(toSlider(stored())));
      out.textContent = fmt(Number(range.value));
    });
  };
  checkbox('启用', () => pose().enabled === true, (v) => setPose({ enabled: v }), poseSection);
  poseAxis('倾斜 X', 'tiltX', 'overrideTiltX', -90, 90, 0, (v) => v, (v) => v, deg);
  poseAxis('倾斜 Y', 'tiltY', 'overrideTiltY', -90, 90, 0, (v) => v, (v) => v, deg);
  poseAxis('笔杆旋转', 'rotation', 'overrideRotation', 0, 359, 0, (v) => v, (v) => v, deg);
  poseAxis('压力', 'pressure', 'overridePressure', 0, 100, 100, (v) => Math.round(v * 100), (v) => v / 100, (v) => `${Math.round(v)}%`);

  // ---- 间距 / 散布 / 抖动 / 湿边 / 噪点 ----
  checkbox('间距（关 = 速度间距）', () => ex.spacingEnabled !== false, (v) => { ex.spacingEnabled = v; });
  slider('间距 %', 1, 100, () => Math.round((ex.spacing ?? 0.1) * 100), (v) => { ex.spacing = v / 100; });
  checkbox('对数空间间距（按半径计步，大笔尖步数减半）', () => ex.spacingInRadii === true, (v) => { ex.spacingInRadii = v; });
  checkbox('散布', () => ex.scatterEnabled === true, (v) => { ex.scatterEnabled = v; });
  slider('散布量 %', 0, 100, () => Math.round((ex.scatterJitter ?? 0) * 100), (v) => { ex.scatterJitter = v / 100; ex.scatterEnabled = true; });
  checkbox('双轴散布', () => ex.scatterBothAxes === true, (v) => { ex.scatterBothAxes = v; ex.scatterEnabled = true; });
  slider('尺寸抖动 %', 0, 100, () => Math.round((ex.sizeJitter ?? 0) * 100), (v) => { ex.sizeJitter = v / 100; });
  slider('色相抖动 %', 0, 100, () => Math.round((ex.hueJitter ?? 0) * 100), (v) => { ex.hueJitter = v / 100; });
  slider('饱和抖动 %', 0, 100, () => Math.round((ex.saturationJitter ?? 0) * 100), (v) => { ex.saturationJitter = v / 100; });
  slider('湿度抖动 %', 0, 100, () => Math.round((ex.wetnessJitter ?? 0) * 100), (v) => { ex.wetnessJitter = v / 100; });
  checkbox('湿边', () => ex.wetEdges === true, (v) => { ex.wetEdges = v; });

  // ---- 混色笔 (T17)：湿/载入/混合/流量——引擎经 brush.mixer 走蓄水池路径 ----
  const mxSection = details('混色笔');
  const mx = (): { enabled: boolean; wet: number; load: number; mix: number; flow: number; sampleAllLayers: boolean; cleanAfterStroke: boolean; loadAfterStroke: boolean } =>
    ex.mixer ?? { enabled: false, wet: 0.5, load: 0.5, mix: 0.5, flow: 1, sampleAllLayers: false, cleanAfterStroke: true, loadAfterStroke: true };
  const setMx = (patch: Partial<ReturnType<typeof mx>>): void => {
    ex.mixer = { ...mx(), ...patch };
  };
  checkbox('启用混色笔', () => mx().enabled, (v) => { setMx({ enabled: v }); }, mxSection);
  slider('湿度 Wet %', 0, 100, () => Math.round(mx().wet * 100), (v) => { setMx({ wet: v / 100 }); }, pct, mxSection);
  slider('载入 Load %', 0, 100, () => Math.round(mx().load * 100), (v) => { setMx({ load: v / 100 }); }, pct, mxSection);
  slider('混合 Mix %', 0, 100, () => Math.round(mx().mix * 100), (v) => { setMx({ mix: v / 100 }); }, pct, mxSection);
  slider('流量 Flow %', 1, 100, () => Math.round(mx().flow * 100), (v) => { setMx({ flow: v / 100 }); }, pct, mxSection);
  checkbox('取样所有图层', () => mx().sampleAllLayers, (v) => { setMx({ sampleAllLayers: v }); }, mxSection);
  checkbox('描边后清洁', () => mx().cleanAfterStroke, (v) => { setMx({ cleanAfterStroke: v }); }, mxSection);
  checkbox('描边后载入', () => mx().loadAfterStroke, (v) => { setMx({ loadAfterStroke: v }); }, mxSection);
  hint('混色笔经蓄水池路径作画：湿=拾取画布色的速度，混合=画布色进入落笔色的比例，载入=蓄水池补充速度。v1 每笔起笔即载入前景色（跨笔蓄水为会话态，不参与回放——文档化偏离）；无实时预览，抬笔落定。', mxSection);

  // ---- 画布纹理通道 (T17 切片 2)：笔画沉积按程序图案调制（拾取画布纹理） ----
  const grSection = details('画布纹理');
  checkbox('启用画布纹理', () => ex.grainEnabled === true, (v) => { ex.grainEnabled = v; }, grSection);
  select('图案', [['canvas', '画布'], ['noise', '噪点'], ['paper', '纸纹'], ['dots', '圆点']], () => ex.grainStyle ?? 'canvas', (v) => { ex.grainStyle = v; ex.grainEnabled = true; }, grSection);
  slider('纹理大小 px', 8, 512, () => Math.round(ex.grainSize ?? 128), (v) => { ex.grainSize = v; ex.grainEnabled = true; }, (v) => `${v}px`, grSection);
  slider('深度 %', 1, 100, () => Math.round((ex.grainDepth ?? 0.5) * 100), (v) => { ex.grainDepth = v / 100; ex.grainEnabled = true; }, pct, grSection);
  hint('逐笔画画布纹理：落笔 alpha 按无缝程序图案调制（深度=调制强度）。与笔刷纹理（按 dab）不同，这是整笔通道。无实时预览，抬笔落定。', grSection);
  checkbox('噪点', () => ex.noise === true, (v) => { ex.noise = v; });

  // ---- 纹理 ----
  const txSection = details('纹理');
  checkbox('启用纹理', () => ex.textureEnabled === true, (v) => { ex.textureEnabled = v; }, txSection);
  select('图案', [['noise', '噪点'], ['canvas', '画布'], ['paper', '纸纹'], ['dots', '圆点']], () => ex.textureStyle ?? 'noise', (v) => { ex.textureStyle = v; ex.textureEnabled = true; }, txSection);
  slider('纹理缩放 %', 10, 500, () => Math.round((ex.textureScale ?? 1) * 100), (v) => { ex.textureScale = v / 100; ex.textureEnabled = true; }, pct, txSection);
  slider('深度 %', 1, 100, () => Math.round((ex.textureDepth ?? 1) * 100), (v) => { ex.textureDepth = v / 100; ex.textureEnabled = true; }, pct, txSection);
  select('纹理模式', [['multiply', '正片叠底'], ['subtract', '减去'], ['darken', '变暗'], ['overlay', '叠加']], () => ex.textureMode ?? 'multiply', (v) => { ex.textureMode = v; ex.textureEnabled = true; }, txSection);

  // ---- 双重笔刷 ----
  const dbSection = details('双重笔刷');
  checkbox('启用双重笔刷', () => ex.dualEnabled === true, (v) => { ex.dualEnabled = v; }, dbSection);
  slider('第二笔刷尺寸 px', 1, 200, () => Math.round(ex.dualSize ?? 20), (v) => { ex.dualSize = v; ex.dualEnabled = true; }, (v) => `${v}px`, dbSection);
  slider('第二笔刷硬度 %', 0, 100, () => Math.round((ex.dualHardness ?? 1) * 100), (v) => { ex.dualHardness = v / 100; ex.dualEnabled = true; }, pct, dbSection);
  slider('第二笔刷间距 %', 1, 100, () => Math.round((ex.dualSpacing ?? 0.25) * 100), (v) => { ex.dualSpacing = v / 100; ex.dualEnabled = true; }, pct, dbSection);
  slider('第二笔刷散布 %', 0, 100, () => Math.round((ex.dualScatter ?? 0) * 100), (v) => { ex.dualScatter = v / 100; ex.dualEnabled = true; }, pct, dbSection);

  body.closest('.dialog')!.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    hooks.onClosed(ex);
    close();
  });
  body.closest('.dialog')!.querySelector('[data-act="cancel"]')!.addEventListener('click', close);
}
