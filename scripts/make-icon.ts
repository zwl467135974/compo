/** Generates app-icon.png (1024) for `tauri icon` — layered squares over a
 *  transparency checkerboard: the compositing motif. Run: npx tsx scripts/make-icon.ts */
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SIZE = 1024;

const cv = createCanvas(SIZE, SIZE);
const ctx = cv.getContext('2d');

function roundedRect(x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

ctx.fillStyle = '#14141c';
ctx.fillRect(0, 0, SIZE, SIZE);

// transparency checkerboard, centered band
const cell = 56;
const boardW = cell * 7;
const boardX = (SIZE - boardW) / 2;
const boardY = (SIZE - boardW) / 2;
for (let y = 0; y < 7; y++) {
  for (let x = 0; x < 7; x++) {
    ctx.fillStyle = (x + y) % 2 === 0 ? '#23232e' : '#191922';
    ctx.fillRect(boardX + x * cell, boardY + y * cell, cell, cell);
  }
}

// three cascading layers, bottom-left → top-right
const layers: Array<[string, number, number]> = [
  ['#4bb3e8', -170, 170],
  ['#b64be8', 0, 0],
  ['#e8b34b', 170, -170],
];
const w = 340;
const h = 260;
ctx.globalAlpha = 0.92;
for (const [color, dx, dy] of layers) {
  const x = (SIZE - w) / 2 + dx;
  const y = (SIZE - h) / 2 + dy;
  ctx.fillStyle = color;
  roundedRect(x, y, w, h, 36);
  ctx.fill();
}

const out = resolve(here, '..', 'app-icon.png');
writeFileSync(out, cv.encodeSync('png'));
console.log(`${out} (${SIZE}×${SIZE})`);
