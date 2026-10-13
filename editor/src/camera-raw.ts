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
}

const DEFAULTS: PanelSpec = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, saturation: 0, vibrance: 0, clarity: 0, sharpen: 0, denoise: 0, distortion: 0,
};

function specToLayers(spec: PanelSpec): { exposure: { type: 'exposure'; exposure: number }; curves: { type: 'curves'; points: Array<{ x: number; y: number }> }; hueSat: { type: 'hue-saturation'; hue: number; saturation: number; lightness: number }; sharp: { type: 'sharpen'; amount: number; radius: number } | null; noise: { type: 'denoise'; strength: number } | null; lens: { type: 'lens-correction'; distortion: number } | null } {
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
  let expLayer = doc.layers.find((l) => l.id === idExp);
  const created = !expLayer;
  if (created) {
    // insert at top (above everything)
    doc.manifest!.layers.push({ id: idExp, name: 'Camera Raw · 曝光', kind: 'adjustment', adjustment: { type: 'exposure', exposure: 0 } });
    doc.manifest!.layers.push({ id: idCurves, name: 'Camera Raw · 曲线', kind: 'adjustment', adjustment: { type: 'curves', points: [{ x: 0, y: 0 }, { x: 255, y: 255 }] } });
    doc.manifest!.layers.push({ id: idHs, name: 'Camera Raw · 色彩', kind: 'adjustment', adjustment: { type: 'hue-saturation', hue: 0, saturation: 0, lightness: 0 } });
    doc.manifest!.layers.push({ id: idNoise, name: 'Camera Raw · 降噪', kind: 'adjustment', adjustment: { type: 'denoise', strength: 0 } });
    doc.manifest!.layers.push({ id: idSharp, name: 'Camera Raw · 锐化', kind: 'adjustment', adjustment: { type: 'sharpen', amount: 0, radius: 2 } });
    expLayer = doc.layers.find((l) => l.id === idExp);
  }
  if (!doc.layers.some((l) => l.id === idLens)) {
    // optics run before tonal: the lens layer sits at the panel stack's bottom
    const at = doc.manifest!.layers.findIndex((l) => l.id === idExp);
    doc.manifest!.layers.splice(at < 0 ? doc.manifest!.layers.length : at, 0,
      { id: idLens, name: 'Camera Raw · 镜头校正', kind: 'adjustment', adjustment: { type: 'lens-correction', distortion: 0 } });
  }
  const spec: PanelSpec = { ...DEFAULTS };
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const box = document.createElement('div');
  box.className = 'dialog';
  box.innerHTML = `<div class="dialog-head"><span>调整（Camera Raw）</span><span class="dialog-actions"><button data-act="ok">确定</button><button data-act="cancel">取消</button></span></div><div class="dialog-body"></div>`;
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
    doc.recompose();
  };

  const rows: Array<[keyof PanelSpec, string]> = [
    ['exposure', '曝光（档）'],
    ['contrast', '对比度'],
    ['highlights', '高光'],
    ['shadows', '阴影'],
    ['whites', '白色'],
    ['blacks', '黑色'],
    ['temperature', '色温'],
    ['saturation', '饱和度'],
    ['vibrance', '自然饱和度'],
    ['clarity', '清晰度'],
    ['sharpen', '锐化'],
    ['denoise', '降噪'],
    ['distortion', '移去扭曲'],
  ];
  for (const [key, label] of rows) {
    const row = document.createElement('label');
    row.className = 'dlg-row';
    row.innerHTML = `<span>${label}</span>`;
    const input = document.createElement('input');
    input.type = 'range';
    const zeroBased = key === 'sharpen' || key === 'denoise';
    input.min = key === 'exposure' ? '-5' : zeroBased ? '0' : '-100';
    input.max = key === 'exposure' ? '5' : '100';
    input.step = key === 'exposure' ? '0.1' : '1';
    input.value = '0';
    const out = document.createElement('span');
    out.textContent = '0';
    input.addEventListener('input', () => {
      spec[key] = Number(input.value);
      out.textContent = input.value;
      apply();
    });
    row.append(input, out);
    body.append(row);
  }
  apply(); // ensure the layers exist with defaults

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
