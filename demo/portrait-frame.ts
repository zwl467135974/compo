import { headSpecFromFit, scaleFit, type FaceFitData } from '../src/paint/face-fit.js';
import type { FaceOutlineSpec } from '../src/paint/face-outline.js';

// real-head.png is rows [20, 183) of real-id.png. The latter is embedded
// (not stretched to the canvas) in photo-base.png. These offsets are distinct.
export const PORTRAIT_SCALE = 4;
const photo = { x: 240, y: 80, height: 299 };
const cropY = 20;
export function fitToDoc(x: number, y: number): [number, number] {
  return [photo.x + x * PORTRAIT_SCALE, photo.y + (cropY + y) * PORTRAIT_SCALE];
}
export function docToFit(x: number, y: number): [number, number] {
  return [(x - photo.x) / PORTRAIT_SCALE, (y - photo.y) / PORTRAIT_SCALE - cropY];
}

export function portraitOutlineSpec(fit: FaceFitData, w: number, h: number): FaceOutlineSpec {
  const scaled = scaleFit(fit, fit.W * PORTRAIT_SCALE, fit.H * PORTRAIT_SCALE);
  const [centerXPx, yHairlinePx] = fitToDoc(fit.centerX, fit.yHairline);
  return {
    ...headSpecFromFit(scaled), w, h, centerXPx, yHairlinePx,
    faceH: scaled.faceHpx / h,
    ownerFace: fit.ownerFace && { ...fit.ownerFace },
    eyeDxOffL: fit.eyeDxOff?.left, eyeDxOffR: fit.eyeDxOff?.right,
    // The old curtain is an extrapolation, not an owner stroke. Stop it at
    // the reference edge; the blank margin is still available for new paths.
    hairBoundsPx: { top: fitToDoc(0, 0)[1], bottom: photo.y + photo.height * PORTRAIT_SCALE - 1 },
    paper: fit.paper ?? [244, 241, 236],
  };
}
