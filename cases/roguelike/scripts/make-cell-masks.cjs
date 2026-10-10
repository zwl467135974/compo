// Generates hard cell masks (white reveal / black hide, full canvas size) for
// adjustment layers in a variant sheet. compo v1 has no procedural fill, so
// masks arrive as PNGs like any other pixels.
//
// usage: node make-cell-masks.cjs <outDir> <canvasW> <canvasH> <cellW>
const fs = require('node:fs');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');

const [outDir, wArg, hArg, cellArg] = process.argv.slice(2);
if (!outDir || !wArg || !hArg || !cellArg) {
  console.error('usage: node make-cell-masks.cjs <outDir> <canvasW> <canvasH> <cellW>');
  process.exit(1);
}
const W = Number(wArg);
const H = Number(hArg);
const cellW = Number(cellArg);

fs.mkdirSync(outDir, { recursive: true });
const cells = Math.floor(W / cellW);
for (let c = 0; c < cells; c++) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff';
  ctx.fillRect(c * cellW, 0, cellW, H);
  const file = path.join(outDir, `cell${c}.png`);
  fs.writeFileSync(file, canvas.encodeSync('png'));
  console.log(`${file} (white x=${c * cellW}..${(c + 1) * cellW - 1})`);
}
