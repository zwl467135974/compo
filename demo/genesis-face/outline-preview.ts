import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawFaceOutline } from '../../src/paint/face-outline.js';
import { loadProject } from '../../src/loader.js';
import { portraitOutlineSpec } from '../portrait-frame.js';

const { root, manifest } = loadProject('demo/portrait.compo');
const { width: w, height: h } = manifest.canvas;
const photo = manifest.layers.find(l => l.id === 'photo-ref');
const line = manifest.layers.find(l => l.id === 'line-art');
if (!photo?.imageFile || !line || photo.transform || line.transform) {
  throw new Error('Expected photo-ref and line-art in native document coordinates');
}
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const cv = createCanvas(w, h);
const ctx = cv.getContext('2d');
const id = ctx.createImageData(w, h);
drawFaceOutline(id.data, w, h, portraitOutlineSpec(fit, w, h));
ctx.putImageData(id, 0, 0);
writeFileSync('demo/genesis-face/outline-solo.png', cv.toBuffer('image/png'));

// Only the comparison sees the photo. The base already has its margins;
// do not stretch the 236x299 source to the document or include owner ink.
const base = await loadImage(join(root, photo.imageFile));
if (base.width !== w || base.height !== h) throw new Error('Photo base is not document-sized');
const compare = createCanvas(w, h);
const overlay = compare.getContext('2d');
overlay.drawImage(base, 0, 0);
overlay.globalAlpha = line.opacity ?? 1;
overlay.drawImage(cv, 0, 0);
writeFileSync('demo/genesis-face/outline-over-photo.png', compare.toBuffer('image/png'));
console.log('wrote outline-solo.png + outline-over-photo.png');
