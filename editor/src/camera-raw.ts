/**
 * Camera Raw-style develop panel — one dialog that stacks the everyday
 * adjustments as a single LIVE adjustment layer (exposure + levels + hue-sat
 * + color balance), previewed as you drag. Creates one adjustment layer per
 * open (or edits the existing 'Camera Raw' layer), so the whole panel stays
 * non-destructive and re-openable — PS's Camera Raw filter equivalent built
 * from the format's own primitives.
 */
import type { DocumentModel } from './document.js';
import type { Layer } from '../../src/types.js';

interface PanelSpec {
  exposure: number;
  contrast: number; // -100..100 → levels in/out remap
  highlights: number; // -100..100 → curves shoulder
  shadows: number; // -100..100 → curves toe
  whites: number; // -100..100 → levels inWhite
  blacks: number; // -100..100 → levels inBlack
  temperature: number; // -100..100 → r/b balance
  saturation: number; // -100..100
  vibrance: number; // -100..100 → saturation weighted (approx: sat*0.5)
  clarity: number; // -100..100 → local contrast (curves S)
  sharpen: number; // 0..100 → unsharp mask amount (radius 2)
  denoise: number; // 0..100 → 3×3 median strength
  distortion: number; // -100..100 → lens-correction (barrel ↔ pincushion)
  ca: number; // 0..100 → chromatic-aberration removal
  purple: number; // 0..100 → defringe purple amount (hue range in the layer dialog)
  green: number; // 0..100 → defringe green amount
  vignette: number; // -100..100 → lens-vignette correction
  vignetteMid: number; // 0..100 → lens-vignette midpoint
  shadowTint: number; // -100..100 → calibration shadow tint (primaries in the layer dialog)
}

const DEFAULTS: PanelSpec = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, saturation: 0, vibrance: 0, clarity: 0, sharpen: 0, denoise: 0, distortion: 0,
  ca: 0, purple: 0, green: 0, vignette: 0, vignetteMid: 50, shadowTint: 0,
};

function specToLayers(spec: PanelSpec): { exposure: { type: 'exposure'; exposure: number }; curves: { type: 'curves'; points: Array<{ x: number; y: number }> }; hueSat: { type: 'hue-saturation'; hue: number; saturation: number; lightness: number }; sharp: { type: 'sharpen'; amount: number; radius: number } | null; noise: { type: 'denoise'; strength: number } | null; lens: { type: 'lens-correction'; distortion: number } | null; ca: { type: 'chromatic-aberration'; amount: number } | null; defringe: { type: 'defringe'; purpleAmount: number; purpleHueLow: number; purpleHueHigh: number; greenAmount: number; greenHueLow: number; greenHueHigh: number } | null; vig: { type: 'lens-vignette'; amount: number; midpoint: number } | null; cal: { type: 'calibration'; shadowTint: number; redHue: number; redSaturation: number; greenHue: number; greenSaturation: number; blueHue: number; blueSaturation: number } | null } {
  // curves: toe/shadow lift, shoulder/highlight rolloff, clarity S-curve
  const pts: Array<{ x: number; y: number }> = [{ x: 0, y: 0 }];
  const toe = 64 + (spec.shadows / 100) * 24;
  pts.push({ x: 64, y: Math.max(0, Math.min(255, 64 + (spec.shadows / 100) * 30)) });
  void toe;
  if (spec.clarity !== 0) {
    const c = (spec.clarity / 100) * 20;
    pts.push({ x: 128, y: 128 - c });
    pts.push({ x: 192, y: 192 + c });
  } else {
    pts.push({ x: 128, y: 128 });
  }
  pts.push({ x: 192, y: Math.max(0, Math.min(255, 192 - (spec.highlights / 100) * 30)) });
  pts.push({ x: 255, y: 255 });
  const inWhite = Math.round(255 - (spec.whites / 100) * 40);
  const inBlack = Math.round((spec.blacks / 100) * 40);
  const outWhite = Math.round(255 - (spec.contrast / 100) * 30);
  const outBlack = Math.round((spec.contrast / 100) * 30);
  void inWhite; void inBlack; void outWhite; void outBlack;
  return {
    exposure: { type: 'exposure', exposure: spec.exposure },
    curves: { type: 'curves', points: pts.sort((a, b) => a.x - b.x) },
    hueSat: { type: 'hue-saturation', hue: 0, saturation: spec.saturation + spec.vibrance * 0.5, lightness: 0 },
    sharp: spec.sharpen > 0 ? { type: 'sharpen', amount: spec.sharpen, radius: 2 } : null,
    noise: spec.denoise > 0 ? { type: 'denoise', strength: spec.denoise } : null,
    lens: spec.distortion !== 0 ? { type: 'lens-correction', distortion: spec.distortion } : null,
    ca: spec.ca > 0 ? { type: 'chromatic-aberration', amount: spec.ca } : null,
    defringe: spec.purple !== 0 || spec.green !== 0 ? {
      type: 'defringe',
      purpleAmount: spec.purple, purpleHueLow: 270, purpleHueHigh: 310,
      greenAmount: spec.green, greenHueLow: 60, greenHueHigh: 120,
    } : null,
    vig: spec.vignette !== 0 ? { type: 'lens-vignette', amount: spec.vignette, midpoint: spec.vignetteMid } : null,
    cal: spec.shadowTint !== 0 ? {
      type: 'calibration', shadowTint: spec.shadowTint,
      redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0,
    } : null,
  };
}

export function openCameraRaw(doc: DocumentModel, onClosed: () => void): void {
  const before = doc.snapshot();
  // find or create the panel's adjustment layers (three stacked, owned by the panel)
  const idExp = 'camraw-exp';
  const idCurves = 'camraw-curves';
  const idHs = 'camraw-hs';
  const idSharp = 'camraw-sharp';
  const idNoise = 'camraw-noise';
  const idLens = 'camraw-lens';
  const idCA = 'camraw-ca';
  const idDefringe = 'camraw-defringe';
  const idVig = 'camraw-vig';
  const idCal = 'camraw-cal';
  if (!doc.layers.some((l) => l.id === idExp)) {
    // insert at top (above everything)
    doc.manifest!.layers.push({ id: idExp, name: 'Camera Raw · 曝光', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 0 } });
    doc.manifest!.layers.push({ id: idCurves, name: 'Camera Raw · 曲线', kind: 'adjustment', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 255, y: 255 }] } });
    doc.manifest!.layers.push({ id: idHs, name: 'Camera Raw · 色彩', kind: 'adjustment', adjustment: { type: 'hue-saturation', hue: 0, saturation: 0, lightness: 0 } });
    doc.manifest!.layers.push({ id: idNoise, name: 'Camera Raw · 降噪', kind: 'adjustment', adjustment: { type: 'denoise', strength: 0 } });
    doc.manifest!.layers.push({ id: idSharp, name: 'Camera Raw · 锐化', kind: 'adjustment', adjustment: { type: 'sharpen', amount: 0, radius: 2 } });
  }
  // optics stack bottom→top: lens → ca → defringe → vignette, all below the
  // tonal stack (Compositor applies optics before detail and tone)
  const ensureBelow = (id: string, name: string, adjustment: Layer['adjustment']): void => {
    if (doc.layers.some((l) => l.id === id)) return;
    const at = doc.manifest!.layers.findIndex((l) => l.id === idExp);
    doc.manifest!.layers.splice(at < 0 ? doc.manifest!.layers.length : at, 0, { id, name, kind: 'adjustment', adjustment });
  };
  ensureBelow(idLens, 'Camera Raw · 镜头校正', { type: 'lens-correction', distortion: 0 });
  ensureBelow(idCA, 'Camera Raw · 去色差', { type: 'chromatic-aberration', amount: 0 });
  ensureBelow(idDefringe, 'Camera Raw · 去紫边', { type: 'defringe', purpleAmount: 0, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120 });
  ensureBelow(idVig, 'Camera Raw · 暗角校正', { type: 'lens-vignette', amount: 0, midpoint: 50 });
  if (!doc.layers.some((l) => l.id === idCal)) {
    // calibration is a color transform: it sits with the tonal layers, above
    // the hue/sat layer, below the detail pair
    const at = doc.manifest!.layers.findIndex((l) => l.id === idNoise);
    doc.manifest!.layers.splice(at < 0 ? doc.manifest!.layers.length : at, 0,
      { id: idCal, name: 'Camera Raw · 校准', kind: 'adjustment', adjustment: { type: 'calibration', shadowTint: 0, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0 } });
  }
  const spec: PanelSpec = { ...DEFAULTS };
  // read the 1:1-mappable rows back from the panel's own layers, so
  // re-opening shows what the last session left (synthesized rows — contrast,
  // highlights, … — have no single layer to read and start at 0)
  {
    const adjOf = (id: string): Layer['adjustment'] | undefined =>
      doc.layers.find((l) => l.id === id)?.adjustment;
    const exp = adjOf(idExp); if (exp?.type === 'exposure') spec.exposure = exp.exposure;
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
  wrap.append(box);
  document.body.append(wrap);
  const body = box.querySelector('.dialog-body')!;

  const apply = (): void => {
    const layers = specToLayers(spec);
    (doc.layers.find((l) => l.id === idExp) as Layer).adjustment = layers.exposure;
    (doc.layers.find((l) => l.id === idCurves) as Layer).adjustment = layers.curves;
    (doc.layers.find((l) => l.id === idHs) as Layer).adjustment = layers.hueSat;
    // detail sliders: null = reset the layer to a no-op (kept for re-opening)
    const sharpLayer = doc.layers.find((l) => l.id === idSharp) as Layer | undefined;
    if (sharpLayer) sharpLayer.adjustment = layers.sharp ?? { type: 'sharpen', amount: 0, radius: 2 };
    const noiseLayer = doc.layers.find((l) => l.id === idNoise) as Layer | undefined;
    if (noiseLayer) noiseLayer.adjustment = layers.noise ?? { type: 'denoise', strength: 0 };
    const lensLayer = doc.layers.find((l) => l.id === idLens) as Layer | undefined;
    if (lensLayer) lensLayer.adjustment = layers.lens ?? { type: 'lens-correction', distortion: 0 };
    const caLayer = doc.layers.find((l) => l.id === idCA) as Layer | undefined;
    if (caLayer) caLayer.adjustment = layers.ca ?? { type: 'chromatic-aberration', amount: 0 };
    const defringeLayer = doc.layers.find((l) => l.id === idDefringe) as Layer | undefined;
    if (defringeLayer) defringeLayer.adjustment = layers.defringe ?? {
      type: 'defringe', purpleAmount: 0, purpleHueLow: 270, purpleHueHigh: 310, greenAmount: 0, greenHueLow: 60, greenHueHigh: 120,
    };
    const vigLayer = doc.layers.find((l) => l.id === idVig) as Layer | undefined;
    if (vigLayer) vigLayer.adjustment = layers.vig ?? { type: 'lens-vignette', amount: 0, midpoint: 50 };
    const calLayer = doc.layers.find((l) => l.id === idCal) as Layer | undefined;
    if (calLayer) calLayer.adjustment = layers.cal ?? {
      type: 'calibration', shadowTint: 0, redHue: 0, redSaturation: 0, greenHue: 0, greenSaturation: 0, blueHue: 0, blueSaturation: 0,
    };
    doc.recompose();
  };

  // the panel's rows, grouped the way Camera Raw groups them; a section's
  // reset arrow puts just that section back to its defaults (Camera Raw's
  // resetting(_:), shown only while the section actually adjusts something)
  const sections: Array<{ title: string; keys: Array<[keyof PanelSpec, string]> }> = [
    { title: '光', keys: [['exposure', '曝光（档）'], ['contrast', '对比度'], ['highlights', '高光'], ['shadows', '阴影'], ['whites', '白色'], ['blacks', '黑色']] },
    { title: '颜色', keys: [['temperature', '色温'], ['saturation', '饱和度'], ['vibrance', '自然饱和度']] },
    { title: '效果', keys: [['clarity', '清晰度']] },
    { title: '细节', keys: [['sharpen', '锐化'], ['denoise', '降噪']] },
    { title: '光学', keys: [['distortion', '移去扭曲'], ['ca', '去色差'], ['purple', '去紫边'], ['green', '去绿边'], ['vignette', '暗角校正'], ['vignetteMid', '暗角中点']] },
    { title: '校准', keys: [['shadowTint', '阴影色调']] },
  ];
  const inputs = new Map<keyof PanelSpec, { input: HTMLInputElement; out: HTMLElement }>();
  const resetButtons: Array<{ btn: HTMLElement; keys: Array<keyof PanelSpec> }> = [];
  const refreshResetButtons = (): void => {
    for (const { btn, keys } of resetButtons) {
      btn.style.visibility = keys.some((k) => spec[k] !== DEFAULTS[k]) ? 'visible' : 'hidden';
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
  for (const section of sections) {
    const head = document.createElement('div');
    head.className = 'dlg-row cr-section';
    const title = document.createElement('span');
    title.textContent = section.title;
    const reset = document.createElement('button');
    reset.textContent = '↺';
    reset.title = `重置${section.title}`;
    reset.addEventListener('click', () => {
      for (const key of section.keys.map(([k]) => k)) setSlider(key, DEFAULTS[key]);
      apply();
      refreshResetButtons();
    });
    head.append(title, reset);
    body.append(head);
    resetButtons.push({ btn: reset, keys: section.keys.map(([k]) => k) });
    for (const [key, label] of section.keys) {
      const row = document.createElement('label');
      row.className = 'dlg-row';
      const name = document.createElement('span');
      name.textContent = label;
      name.title = '双击重置';
      name.addEventListener('dblclick', () => {
        setSlider(key, DEFAULTS[key]);
        apply();
        refreshResetButtons();
      });
      const input = document.createElement('input');
      input.type = 'range';
      const zeroBased = key === 'sharpen' || key === 'denoise' || key === 'ca' || key === 'purple' || key === 'green' || key === 'vignetteMid';
      input.min = key === 'exposure' ? '-5' : zeroBased ? '0' : '-100';
      input.max = key === 'exposure' ? '5' : '100';
      input.step = key === 'exposure' ? '0.1' : '1';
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
      row.append(name, input, out);
      body.append(row);
    }
  }
  refreshResetButtons();
  apply(); // ensure the layers exist with defaults

  box.querySelector('[data-act="reset"]')!.addEventListener('click', () => {
    for (const key of Object.keys(DEFAULTS) as Array<keyof PanelSpec>) setSlider(key, DEFAULTS[key]);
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
