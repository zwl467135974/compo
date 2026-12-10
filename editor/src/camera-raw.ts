/**
 * Camera Raw-style develop panel — one LIVE adjustment layer carrying the
 * table-driven settings (exposure/contrast/highlights/shadows/whites/blacks,
 * temperature/tint, saturation/vibrance, HSL mixer, parametric curve,
 * calibration primaries, color grading wheels) plus the panel-owned detail
 * and optics layers. The color sliders ride Photoshop's own measured tables
 * (assets/camera-raw-tables.gz, via the reference's MIT-licensed
 * CameraRawTables.bin) — slider-for-slider the same colors as Photoshop's
 * Camera Raw. Sections reset like Camera Raw's (↺ while adjusting,
 * double-click a label for one slider).
 */
import type { DocumentModel } from './document.js';
import type { Layer } from '../../src/types.js';
import { getCrtTables } from '../../src/crt.js';

interface PanelSpec {
  // ---- the camera-raw adjustment kind (measured tables) ----
  exposure: number; // -5..5 stops
  contrast: number; // -100..100 (adaptive by image brightness)
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number; // -100..100
  tint: number;
  saturation: number;
  vibrance: number;
  calRedHue: number; calRedSat: number; // ±100
  calGreenHue: number; calGreenSat: number;
  calBlueHue: number; calBlueSat: number;
  paramShadows: number; paramDarks: number; paramLights: number; paramHighlights: number; // ±100
  gradeShadowHue: number; gradeShadowSat: number; gradeShadowLum: number;
  gradeMidHue: number; gradeMidSat: number; gradeMidLum: number;
  gradeHighHue: number; gradeHighSat: number; gradeHighLum: number;
  gradeGlobalHue: number; gradeGlobalSat: number; gradeGlobalLum: number;
  gradeBlending: number; // 0..100
  gradeBalance: number; // -100..100
  // ---- panel-owned standard layers ----
  clarity: number; // curves S-curve
  sharpen: number; // 0..100
  denoise: number; // 0..100
  distortion: number; // -100..100
  ca: number; // 0..100
  purple: number; // 0..100
  green: number; // 0..100
  vignette: number; // -100..100
  vignetteMid: number; // 0..100
  shadowTint: number; // -100..100 (calibration layer)
}

const DEFAULTS: PanelSpec = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, tint: 0, saturation: 0, vibrance: 0,
  calRedHue: 0, calRedSat: 0, calGreenHue: 0, calGreenSat: 0, calBlueHue: 0, calBlueSat: 0,
  paramShadows: 0, paramDarks: 0, paramLights: 0, paramHighlights: 0,
  gradeShadowHue: 0, gradeShadowSat: 0, gradeShadowLum: 0,
  gradeMidHue: 0, gradeMidSat: 0, gradeMidLum: 0,
  gradeHighHue: 0, gradeHighSat: 0, gradeHighLum: 0,
  gradeGlobalHue: 0, gradeGlobalSat: 0, gradeGlobalLum: 0,
  gradeBlending: 50, gradeBalance: 0,
  clarity: 0, sharpen: 0, denoise: 0, distortion: 0,
  ca: 0, purple: 0, green: 0, vignette: 0, vignetteMid: 50, shadowTint: 0,
};

const MIXER_BANDS = ['红', '橙', '黄', '绿', '浅绿', '蓝', '紫', '洋红'];

/** `target`: a camera-raw adjustment layer the user opened — double-clicked in
 *  the Layers panel, or just made. The panel then edits THAT layer and shows
 *  only what the kind itself carries (light, colour, the mixer, the parametric
 *  curve, the primaries, the grading): the detail and optics layers belong to
 *  the panel's own stack, which 滤镜 › Camera Raw 调整… opens. */
export function openCameraRaw(doc: DocumentModel, onClosed: () => void, target?: Layer): void {
  const layer = target?.adjustment?.type === 'camera-raw' ? target : undefined;
  const own = !layer;
  const before = doc.snapshot();
  const idCr = 'camraw-cr';
  const idCurves = 'camraw-curves';
  const idSharp = 'camraw-sharp';
  const idNoise = 'camraw-noise';
  const idLens = 'camraw-lens';
  const idCA = 'camraw-ca';
  const idDefringe = 'camraw-defringe';
  const idVig = 'camraw-vig';
  const idCal = 'camraw-cal';
  let legacyExposure = 0;
  let legacySaturation = 0;
  // the panel's own stack: made at defaults when missing, the pre-tables
  // tonal layers folded into it. A layer the user opened is left alone.
  if (own) {
    // upgrade path: pre-tables sessions stacked tonal layers — fold their
    // values in, then drop them (the camera-raw kind takes over)
    const oldExp = doc.layers.find((l) => l.id === 'camraw-exp');
    const oldHs = doc.layers.find((l) => l.id === 'camraw-hs');
    if (oldExp?.adjustment?.type === 'exposure') legacyExposure = oldExp.adjustment.exposure;
    if (oldHs?.adjustment?.type === 'hue-saturation') legacySaturation = oldHs.adjustment.saturation;
    doc.manifest!.layers = doc.manifest!.layers.filter((l) => l.id !== 'camraw-exp' && l.id !== 'camraw-hs');

    if (!doc.layers.some((l) => l.id === idCr)) {
      doc.manifest!.layers.push({ id: idCr, name: 'Camera Raw', kind: 'adjustment', adjustment: { type: 'camera-raw' } });
      doc.manifest!.layers.push({ id: idCurves, name: 'Camera Raw · 清晰度', kind: 'adjustment', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 255, y: 255 }] } });
      doc.manifest!.layers.push({ id: idNoise, name: 'Camera Raw · 降噪', kind: 'adjustment', adjustment: { type: 'denoise', strength: 0 } });
      doc.manifest!.layers.push({ id: idSharp, name: 'Camera Raw · 锐化', kind: 'adjustment', adjustment: { type: 'sharpen', amount: 0, radius: 2 } });
    }
    // optics stack below the tonal stack (optics before detail and tone)
    const ensureBelow = (id: string, name: string, adjustment: Layer['adjustment']): void => {
      if (doc.layers.some((l) => l.id === id)) return;
      const at = doc.manifest!.layers.findIndex((l) => l.id === idCr);
      doc.manifest!.layers.splice(at < 0 ? doc.manifest!.layers.length : at, 0, { id, name, kind: 'adjustment', adjustment });
    };
    ensureBelow(idLens, 'Camera Raw · 镜头校正', { type: 'lens-correction', distortion: 0 });
    ensureBelow(idCA, 'Camera Raw · 去色差', { type: 'chromatic-aberration', amount: 0 });
    ensureBelow(idDefringe, 'Camera Raw · 去紫边', { type: 'defringe', purpleAmount: 0, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120 });
    ensureBelow(idVig, 'Camera Raw · 暗角校正', { type: 'lens-vignette', amount: 0, midpoint: 50 });
    if (!doc.layers.some((l) => l.id === idCal)) {
      const at = doc.manifest!.layers.findIndex((l) => l.id === idNoise);
      doc.manifest!.layers.splice(at < 0 ? doc.manifest!.layers.length : at, 0,
        { id: idCal, name: 'Camera Raw · 阴影色调', kind: 'adjustment', adjustment: { type: 'calibration', shadowTint: 0, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 } });
    }
  }

  const spec: PanelSpec = { ...DEFAULTS };
  const crLayer = own ? doc.layers.find((l) => l.id === idCr)! : layer;
  // read back the 1:1-mappable rows from the panel's own layers
  {
    const cr = crLayer.adjustment as Record<string, unknown> | undefined;
    if (cr) {
      const num = (k: string): number => (typeof cr[k] === 'number' ? cr[k] as number : 0);
      spec.exposure = num('exposure') || legacyExposure;
      spec.contrast = num('contrast'); spec.highlights = num('highlights'); spec.shadows = num('shadows');
      spec.whites = num('whites'); spec.blacks = num('blacks');
      spec.temperature = num('temperature'); spec.tint = num('tint');
      spec.saturation = num('saturation') || legacySaturation;
      spec.vibrance = num('vibrance');
      const cal = cr.calibration as Record<string, number> | undefined;
      if (cal) {
        spec.calRedHue = cal.redHue ?? 0; spec.calRedSat = cal.redSaturation ?? 0;
        spec.calGreenHue = cal.greenHue ?? 0; spec.calGreenSat = cal.greenSaturation ?? 0;
        spec.calBlueHue = cal.blueHue ?? 0; spec.calBlueSat = cal.blueSaturation ?? 0;
      }
      const param = cr.parametric as Record<string, number> | undefined;
      if (param) {
        spec.paramShadows = param.shadows ?? 0; spec.paramDarks = param.darks ?? 0;
        spec.paramLights = param.lights ?? 0; spec.paramHighlights = param.highlights ?? 0;
      }
      const g = cr.grading as Record<string, Record<string, number> | number | undefined> | undefined;
      if (g) {
        const wheel = (key: string, prefix: string): void => {
          const w = g[key] as Record<string, number> | undefined;
          if (!w) return;
          const target = spec as unknown as Record<string, number>;
          target[`${prefix}Hue`] = w.hue ?? 0;
          target[`${prefix}Sat`] = w.saturation ?? 0;
          target[`${prefix}Lum`] = w.luminance ?? 0;
        };
        wheel('shadows', 'gradeShadow'); wheel('midtones', 'gradeMid');
        wheel('highlights', 'gradeHigh'); wheel('global', 'gradeGlobal');
        spec.gradeBlending = typeof g.blending === 'number' ? g.blending : 50;
        spec.gradeBalance = typeof g.balance === 'number' ? g.balance : 0;
      }
    }
    const adjOf = (id: string): Layer['adjustment'] | undefined => doc.layers.find((l) => l.id === id)?.adjustment;
    const sharpA = adjOf(idSharp); if (sharpA?.type === 'sharpen') spec.sharpen = sharpA.amount;
    const noiseA = adjOf(idNoise); if (noiseA?.type === 'denoise') spec.denoise = noiseA.strength;
    const lensA = adjOf(idLens); if (lensA?.type === 'lens-correction') spec.distortion = lensA.distortion;
    const caA = adjOf(idCA); if (caA?.type === 'chromatic-aberration') spec.ca = caA.amount;
    const defA = adjOf(idDefringe);
    if (defA?.type === 'defringe') { spec.purple = defA.purpleAmount; spec.green = defA.greenAmount; }
    const vigA = adjOf(idVig); if (vigA?.type === 'lens-vignette') { spec.vignette = vigA.amount; spec.vignetteMid = vigA.midpoint; }
    const calA = adjOf(idCal); if (calA?.type === 'calibration') spec.shadowTint = calA.shadowTint;
  }

  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>调整（Camera Raw）</span><span class="dialog-actions"><button data-act="reset">全部重置</button><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div><div class="dialog-body"></div>`;
  if (layer) box.querySelector('.dialog-head > span')!.textContent = layer.name || '调整（Camera Raw）';
  wrap.append(box);
  document.body.append(wrap);
  const body = box.querySelector('.dialog-body')!;

  const tablesReady = !!getCrtTables();
  if (!tablesReady) {
    const warn = document.createElement('p');
    warn.className = 'hint';
    warn.textContent = '实测色彩表未加载完成——色彩滑杆暂不可用，稍后重开本面板。';
    body.append(warn);
  }

  const apply = (): void => {
    // a layer the user opened keeps every field it came with: the panel
    // writes over a copy of it, and 0 removes a key; its own layer is rebuilt
    const cr: Record<string, unknown> = layer ? { ...(layer.adjustment as Record<string, unknown>) } : { type: 'camera-raw' };
    // the four tables below are the panel's whole — a stale one goes first
    delete cr.calibration; delete cr.mixer; delete cr.parametric; delete cr.grading;
    const put = (key: string, v: number): void => {
      if (v !== 0) cr[key] = v;
      else delete cr[key];
    };
    put('exposure', spec.exposure); put('contrast', spec.contrast);
    put('highlights', spec.highlights); put('shadows', spec.shadows);
    put('whites', spec.whites); put('blacks', spec.blacks);
    put('temperature', spec.temperature); put('tint', spec.tint);
    put('saturation', spec.saturation); put('vibrance', spec.vibrance);
    if (spec.calRedHue || spec.calRedSat || spec.calGreenHue || spec.calGreenSat || spec.calBlueHue || spec.calBlueSat) {
      cr.calibration = {
        redHue: spec.calRedHue || undefined, redSaturation: spec.calRedSat || undefined,
        greenHue: spec.calGreenHue || undefined, greenSaturation: spec.calGreenSat || undefined,
        blueHue: spec.calBlueHue || undefined, blueSaturation: spec.calBlueSat || undefined,
      };
    }
    if (mixerAny()) {
      const mixer: Record<string, number[]> = {};
      if (mixerHue.some((v) => v)) mixer.hue = mixerHue;
      if (mixerSat.some((v) => v)) mixer.saturation = mixerSat;
      if (mixerLum.some((v) => v)) mixer.luminance = mixerLum;
      cr.mixer = mixer;
    }
    if (spec.paramShadows || spec.paramDarks || spec.paramLights || spec.paramHighlights) {
      cr.parametric = {
        shadows: spec.paramShadows || undefined, darks: spec.paramDarks || undefined,
        lights: spec.paramLights || undefined, highlights: spec.paramHighlights || undefined,
      };
    }
    const g: Record<string, unknown> = {};
    const wheel = (key: string, hue: number, sat: number, lum: number): void => {
      if (hue || sat || lum) g[key] = { hue: hue || 0, saturation: sat || 0, luminance: lum || 0 };
    };
    wheel('shadows', spec.gradeShadowHue, spec.gradeShadowSat, spec.gradeShadowLum);
    wheel('midtones', spec.gradeMidHue, spec.gradeMidSat, spec.gradeMidLum);
    wheel('highlights', spec.gradeHighHue, spec.gradeHighSat, spec.gradeHighLum);
    wheel('global', spec.gradeGlobalHue, spec.gradeGlobalSat, spec.gradeGlobalLum);
    if (spec.gradeBlending !== 50) g.blending = spec.gradeBlending;
    if (spec.gradeBalance) g.balance = spec.gradeBalance;
    if (Object.keys(g).length) cr.grading = g;
    crLayer.adjustment = cr as Layer['adjustment'];
    // a layer the user opened carries the camera-raw kind and nothing else:
    // the detail and optics layers below belong to the panel's own stack
    if (layer) {
      doc.recompose();
      return;
    }
    // clarity S-curve on the panel's own curves layer
    const curves = doc.layers.find((l) => l.id === idCurves);
    if (curves) {
      const c = (spec.clarity / 100) * 20;
      curves.adjustment = {
        type: 'curves',
        points: c === 0
          ? [{ x: 0, y: 0 }, { x: 255, y: 255 }]
          : [{ x: 0, y: 0 }, { x: 128, y: Math.round(128 - c) }, { x: 192, y: Math.round(192 + c) }, { x: 255, y: 255 }],
      };
    }
    const set = (id: string, adj: Layer['adjustment']): void => {
      const layer = doc.layers.find((l) => l.id === id);
      if (layer) layer.adjustment = adj;
    };
    set(idSharp, { type: 'sharpen', amount: spec.sharpen, radius: 2 });
    set(idNoise, { type: 'denoise', strength: spec.denoise });
    set(idLens, { type: 'lens-correction', distortion: spec.distortion });
    set(idCA, { type: 'chromatic-aberration', amount: spec.ca });
    set(idDefringe, {
      type: 'defringe',
      purpleAmount: spec.purple, purpleHueLow: 270, purpleHueHigh: 310,
      greenAmount: spec.green, greenHueLow: 60, greenHueHigh: 120,
    });
    set(idVig, { type: 'lens-vignette', amount: spec.vignette, midpoint: spec.vignetteMid });
    set(idCal, { type: 'calibration', shadowTint: spec.shadowTint, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 });
    doc.recompose();
  };

  // ---- mixer arrays live outside PanelSpec (band-switched UI) ----
  const mixerHue = new Array(8).fill(0);
  const mixerSat = new Array(8).fill(0);
  const mixerLum = new Array(8).fill(0);
  const readMixerBack = (): void => {
    const cr = crLayer.adjustment as { mixer?: { hue?: number[]; saturation?: number[]; luminance?: number[] } };
    const m = cr?.mixer;
    if (m?.hue) m.hue.forEach((v, i) => (mixerHue[i] = v));
    if (m?.saturation) m.saturation.forEach((v, i) => (mixerSat[i] = v));
    if (m?.luminance) m.luminance.forEach((v, i) => (mixerLum[i] = v));
  };
  readMixerBack();
  const mixerAny = (): boolean =>
    mixerHue.some((v) => v) || mixerSat.some((v) => v) || mixerLum.some((v) => v);
  /** re-points the three mixer sliders at the selected band (also used by 全部重置) */
  let syncMixerUI = (): void => {};

  const inputs = new Map<string, { input: HTMLInputElement; out: HTMLElement }>();
  const resetButtons: Array<{ btn: HTMLElement; keys: Array<keyof PanelSpec> }> = [];
  const refreshResetButtons = (): void => {
    for (const { btn, keys } of resetButtons) {
      btn.style.visibility = keys.some((k) => spec[k] !== DEFAULTS[k]) ? 'visible' : 'hidden';
    }
    const mixerBtn = document.querySelector('[data-reset="mixer"]') as HTMLElement | null;
    if (mixerBtn) mixerBtn.style.visibility = mixerAny() ? 'visible' : 'hidden';
    const gradeBtn = document.querySelector('[data-reset="grading"]') as HTMLElement | null;
    if (gradeBtn) {
      const any = spec.gradeBlending !== 50 || spec.gradeBalance !== 0
        || ['Shadow', 'Mid', 'High', 'Global'].some((p) => spec[(`grade${p}Hue`) as keyof PanelSpec] !== 0 || spec[(`grade${p}Sat`) as keyof PanelSpec] !== 0 || spec[(`grade${p}Lum`) as keyof PanelSpec] !== 0);
      gradeBtn.style.visibility = any ? 'visible' : 'hidden';
    }
  };
  const setSlider = (key: keyof PanelSpec, value: number): void => {
    spec[key] = value;
    const pair = inputs.get(key);
    if (pair) {
      pair.input.value = String(value);
      pair.out.textContent = String(value);
    }
  };

  const section = (title: string, keys: Array<keyof PanelSpec>): void => {
    const head = document.createElement('div');
    head.className = 'dlg-row cr-section';
    const label = document.createElement('span');
    label.textContent = title;
    const reset = document.createElement('button');
    reset.textContent = '↺';
    reset.title = `重置${title}`;
    reset.addEventListener('click', () => {
      for (const key of keys) setSlider(key, DEFAULTS[key]);
      apply();
      refreshResetButtons();
    });
    head.append(label, reset);
    body.append(head);
    resetButtons.push({ btn: reset, keys });
  };

  const slider = (
    key: keyof PanelSpec, label: string, min: number, max: number, step: number, onChange?: () => void,
  ): void => {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    const name = document.createElement('span');
    name.textContent = label;
    name.title = '双击重置';
    name.addEventListener('dblclick', () => {
      setSlider(key, DEFAULTS[key]);
      onChange?.();
      apply();
      refreshResetButtons();
    });
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(spec[key]);
    const out = document.createElement('span');
    out.textContent = String(spec[key]);
    input.addEventListener('input', () => {
      spec[key] = Number(input.value);
      out.textContent = input.value;
      onChange?.();
      apply();
      refreshResetButtons();
    });
    inputs.set(key, { input, out });
    row.append(name, input, out);
    body.append(row);
  };

  // ---- sections ----
  section('光', ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks']);
  slider('exposure', '曝光（档）', -5, 5, 0.1);
  slider('contrast', '对比度', -100, 100, 1);
  slider('highlights', '高光', -100, 100, 1);
  slider('shadows', '阴影', -100, 100, 1);
  slider('whites', '白色', -100, 100, 1);
  slider('blacks', '黑色', -100, 100, 1);

  section('颜色', ['temperature', 'tint', 'saturation', 'vibrance']);
  slider('temperature', '色温', -100, 100, 1);
  slider('tint', '色调', -100, 100, 1);
  slider('saturation', '饱和度', -100, 100, 1);
  slider('vibrance', '自然饱和度', -100, 100, 1);

  // ---- HSL mixer: band selector + three sliders over shared arrays ----
  {
    const head = document.createElement('div');
    head.className = 'dlg-row cr-section';
    head.innerHTML = '<span>混色器（HSL）</span>';
    const reset = document.createElement('button');
    reset.textContent = '↺';
    reset.title = '重置混色器';
    reset.dataset.reset = 'mixer';
    reset.addEventListener('click', () => {
      mixerHue.fill(0); mixerSat.fill(0); mixerLum.fill(0);
      syncMixerUI();
      apply();
      refreshResetButtons();
    });
    head.append(reset);
    body.append(head);

    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = '<span>颜色</span>';
    const band = document.createElement('select');
    band.id = 'cr-mixer-band';
    MIXER_BANDS.forEach((b, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = b;
      band.append(o);
    });
    row.append(band);
    body.append(row);

    const mixerSliders: Array<[string, number[], string, number]> = [
      ['色相', mixerHue, 'hue', -100],
      ['饱和度', mixerSat, 'saturation', -100],
      ['明度', mixerLum, 'luminance', -100],
    ];
    const mixerInputs: Array<{ input: HTMLInputElement; out: HTMLElement; arr: number[] }> = [];
    for (const [label, arr, , min] of mixerSliders) {
      const r = document.createElement('label');
      r.className = 'dlg-row';
      const name = document.createElement('span');
      name.textContent = label;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = '100';
      input.step = '1';
      input.value = '0';
      const out = document.createElement('span');
      out.textContent = '0';
      input.addEventListener('input', () => {
        arr[Number(band.value)] = Number(input.value);
        out.textContent = input.value;
        apply();
        refreshResetButtons();
      });
      mixerInputs.push({ input, out, arr });
      r.append(name, input, out);
      body.append(r);
    }
    const syncMixer = (): void => {
      const i = Number(band.value);
      for (const { input, out, arr } of mixerInputs) {
        input.value = String(arr[i]);
        out.textContent = String(arr[i]);
      }
    };
    band.addEventListener('change', syncMixer);
    syncMixerUI = syncMixer;
    syncMixer();
  }

  section('参数曲线', ['paramShadows', 'paramDarks', 'paramLights', 'paramHighlights']);
  slider('paramShadows', '阴影', -100, 100, 1);
  slider('paramDarks', '暗调', -100, 100, 1);
  slider('paramLights', '亮调', -100, 100, 1);
  slider('paramHighlights', '高光', -100, 100, 1);

  // the shadow tint lives on the panel's own calibration layer
  section('校准', own ? ['calRedHue', 'calRedSat', 'calGreenHue', 'calGreenSat', 'calBlueHue', 'calBlueSat', 'shadowTint'] : ['calRedHue', 'calRedSat', 'calGreenHue', 'calGreenSat', 'calBlueHue', 'calBlueSat']);
  slider('calRedHue', '红原色 色相', -100, 100, 1);
  slider('calRedSat', '红原色 饱和度', -100, 100, 1);
  slider('calGreenHue', '绿原色 色相', -100, 100, 1);
  slider('calGreenSat', '绿原色 饱和度', -100, 100, 1);
  slider('calBlueHue', '蓝原色 色相', -100, 100, 1);
  slider('calBlueSat', '蓝原色 饱和度', -100, 100, 1);
  if (own) slider('shadowTint', '阴影色调', -100, 100, 1);

  // ---- color grading: wheel selector + hue/sat/lum + blending/balance ----
  {
    const head = document.createElement('div');
    head.className = 'dlg-row cr-section';
    head.innerHTML = '<span>颜色分级</span>';
    const reset = document.createElement('button');
    reset.textContent = '↺';
    reset.title = '重置颜色分级';
    reset.dataset.reset = 'grading';
    reset.addEventListener('click', () => {
      for (const p of ['Shadow', 'Mid', 'High', 'Global']) {
        setSlider((`grade${p}Hue`) as keyof PanelSpec, 0);
        setSlider((`grade${p}Sat`) as keyof PanelSpec, 0);
        setSlider((`grade${p}Lum`) as keyof PanelSpec, 0);
      }
      setSlider('gradeBlending', 50);
      setSlider('gradeBalance', 0);
      apply();
      refreshResetButtons();
    });
    head.append(reset);
    body.append(head);

    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = '<span>轮</span>';
    const wheelSel = document.createElement('select');
    const wheels: Array<[string, string]> = [
      ['阴影', 'Shadow'], ['中间调', 'Mid'], ['高光', 'High'], ['全局', 'Global'],
    ];
    for (const [label, p] of wheels) {
      const o = document.createElement('option');
      o.value = p;
      o.textContent = label;
      wheelSel.append(o);
    }
    row.append(wheelSel);
    body.append(row);
    const hueRow = document.createElement('div');
    hueRow.id = 'cr-grade-hue';
    body.append(hueRow);
    const syncGrade = (): void => {
      const p = wheelSel.value;
      hueRow.replaceChildren();
      const mk = (suffix: 'Hue' | 'Sat' | 'Lum', label: string, min: number, max: number): void => {
        const key = `grade${p}${suffix}` as keyof PanelSpec;
        const r = document.createElement('label');
        r.className = 'dlg-row';
        const name = document.createElement('span');
        name.textContent = label;
        name.addEventListener('dblclick', () => {
          setSlider(key, DEFAULTS[key]);
          apply();
          refreshResetButtons();
        });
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
          apply();
          refreshResetButtons();
        });
        inputs.set(key, { input, out });
        r.append(name, input, out);
        hueRow.append(r);
      };
      mk('Hue', '色相', 0, 360);
      mk('Sat', '饱和度', 0, 100);
      mk('Lum', '明度', -100, 100);
    };
    wheelSel.addEventListener('change', syncGrade);
    syncGrade();
    slider('gradeBlending', '混合', 0, 100, 1);
    slider('gradeBalance', '平衡', -100, 100, 1);
  }

  // clarity, detail and optics live on the panel's own layers — a layer the
  // user opened does not offer them
  if (own) {
    section('效果', ['clarity']);
    slider('clarity', '清晰度', -100, 100, 1);
    section('细节', ['sharpen', 'denoise']);
    slider('sharpen', '锐化', 0, 100, 1);
    slider('denoise', '降噪', 0, 100, 1);
    section('光学', ['distortion', 'ca', 'purple', 'green', 'vignette', 'vignetteMid']);
    slider('distortion', '移去扭曲', -100, 100, 1);
    slider('ca', '去色差', 0, 100, 1);
    slider('purple', '去紫边', 0, 100, 1);
    slider('green', '去绿边', 0, 100, 1);
    slider('vignette', '暗角校正', -100, 100, 1);
    slider('vignetteMid', '暗角中点', 0, 100, 1);
  }

  refreshResetButtons();
  // the panel's layers must exist with their defaults; a layer the user
  // opened is written only when a slider moves
  if (own) apply();

  box.querySelector('[data-act="reset"]')!.addEventListener('click', () => {
    for (const key of Object.keys(DEFAULTS) as Array<keyof PanelSpec>) setSlider(key, DEFAULTS[key]);
    mixerHue.fill(0); mixerSat.fill(0); mixerLum.fill(0);
    syncMixerUI();
    apply();
    refreshResetButtons();
  });

  box.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
    doc.pushManifestHistory(before, 'Camera Raw 调整');
    wrap.remove();
    onClosed();
  });
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    doc.manifest = JSON.parse(before);
    doc.recompose();
    wrap.remove();
    onClosed();
  });
}
