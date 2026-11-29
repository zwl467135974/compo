/**
 * A cold judge's sheet: the card's photo and one painting of it, the whole
 * bust and the face, with a label under each — nothing said of how either
 * was made. The judges are read-only readers given this picture and a fixed
 * form (docs: the task card's TASK.md, "Cold judges").
 *
 * Run, from the repo root:
 *   npx tsx scripts/painted-portrait-sheet.ts <painting.png> <out name> [left label] [right label]
 * Writes scratch/face/out/<out name>.png (default labels: 照片 | 画).
 */
import { canvasOf, OUT, rgba, resolveImage, writePng, type Box, type Pic } from './painted-portrait-look.js';
import { createCanvas } from '@napi-rs/canvas';
import { resolve } from 'node:path';

const [paintingFile, outName, leftLabel, rightLabel] = process.argv.slice(2);
if (!paintingFile || !outName) { console.error('usage: npx tsx scripts/painted-portrait-sheet.ts <painting.png> <out name> [left label] [right label]'); process.exit(2); }
const left = leftLabel ?? '照片';
const right = rightLabel ?? '画';
const painting = await rgba(resolveImage(paintingFile));
const photo = await rgba(resolveImage('photo'));
const WHOLE: Box = [150, 100, 1250, 1350];
const FACE: Box = [430, 290, 970, 840];
const crop = (pics: Pic[], box: Box, zoom: number): Pic => {
  const [x0, y0, x1, y1] = box, cw = Math.round((x1 - x0) * zoom), ch = Math.round((y1 - y0) * zoom), gap = 8;
  const cv = createCanvas(pics.length * cw + (pics.length - 1) * gap, ch);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  pics.forEach((pic, k) => { ctx.imageSmoothingEnabled = zoom < 1; ctx.drawImage(canvasOf(pic), x0, y0, x1 - x0, y1 - y0, k * (cw + gap), 0, cw, ch); });
  return { w: cv.width, h: cv.height, d: ctx.getImageData(0, 0, cv.width, cv.height).data };
};
const whole = crop([photo, painting], WHOLE, 0.62);
const face = crop([photo, painting], FACE, 1.2);
const gap = 18, margin = 18, head = 44;
const width = Math.max(whole.w, face.w) + margin * 2;
const height = head + whole.h + gap + head + face.h + margin;
const cv = createCanvas(width, height);
const ctx = cv.getContext('2d');
ctx.fillStyle = '#ffffff';
ctx.fillRect(0, 0, width, height);
ctx.fillStyle = '#333333';
ctx.font = '24px "Microsoft YaHei", sans-serif';
const labelPair = (pic: Pic, y: number): void => {
  const half = (pic.w - 8) / 2;
  ctx.fillText(left, margin + 12, y + 30);
  ctx.fillText(right, margin + half + 8 + 12, y + 30);
};
labelPair(whole, 0);
ctx.drawImage(canvasOf(whole), margin, head);
labelPair(face, head + whole.h + gap);
ctx.drawImage(canvasOf(face), margin, head + whole.h + gap + head);
console.log(writePng(cv, resolve(OUT, `${outName}.png`)) + `  ${width}x${height}`);
