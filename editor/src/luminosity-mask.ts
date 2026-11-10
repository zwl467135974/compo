/**
 * 亮度蒙版 (luminosity mask) — the editor's one-click entry: the layer's
 * own brightness becomes its reveal mask (the shared luminosityMask — the
 * setMask { luminosity } op runs the identical function), installed through
 * the mask-write path with one history entry.
 */
import { luminosityMask, type LuminosityOptions } from '../../src/paint/luminosity.js';
import type { DocumentModel } from './document.js';

export async function applyLuminosityMask(
  doc: DocumentModel,
  layerId: string,
  label = '亮度蒙版',
  opts: LuminosityOptions = {},
): Promise<boolean> {
  const layer = doc.layers.find((l) => l.id === layerId);
  const store = doc.getRaster(layerId);
  if (!layer || layer.kind !== 'image' || !store) return false;
  const before = doc.snapshot();
  const W = store.width;
  const H = store.height;
  const buf = new Uint8ClampedArray(W * H * 4);
  store.exportTo(buf, W);
  const mask = luminosityMask(buf, W, H, opts);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const id = cv.getContext('2d')!.createImageData(W, H);
  for (let p = 0; p < mask.length; p++) {
    id.data[p * 4] = mask[p];
    id.data[p * 4 + 1] = mask[p];
    id.data[p * 4 + 2] = mask[p];
    id.data[p * 4 + 3] = 255;
  }
  cv.getContext('2d')!.putImageData(id, 0, 0);
  doc.pushManifestHistory(before, label);
  await doc.writeMaskPixels(layerId, cv.toDataURL('image/png'));
  doc.live.invalidateAll();
  doc.recompose();
  doc.notify();
  return true;
}
