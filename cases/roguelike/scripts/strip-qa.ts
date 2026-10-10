// Per-frame QA over a rendered strip: coverage, content bounds, foot alignment.
// Renders once through the engine as a library — probe's CLI takes a single
// region per render, and a strip needs one region per frame cell.
//
// usage: npx tsx strip-qa.ts <projectDir> <frameW> <frameCount> [--expect-foot-aligned]
import { loadProject } from '../../../src/loader.js';
import { renderProjectCanvas } from '../../../src/render.js';

const [dir, wArg, nArg] = process.argv.slice(2);
const expectFootAligned = process.argv.includes('--expect-foot-aligned');
if (!dir || !wArg || !nArg) {
  console.error('usage: npx tsx strip-qa.ts <projectDir> <frameW> <frameCount> [--expect-foot-aligned]');
  process.exit(1);
}
const frameW = Number(wArg);
const count = Number(nArg);

const project = loadProject(dir);
const canvas = await renderProjectCanvas(project);
const { width: W, height: H } = canvas;
if (W !== frameW * count) {
  console.error(`FAIL canvas width ${W} ≠ frameW×count (${frameW}×${count})`);
  process.exit(1);
}

const ctx = canvas.getContext('2d');
const full = ctx.getImageData(0, 0, W, H);
const d = full.data;

interface CellStats {
  frame: string;
  coverage: number;
  topRow: number;
  bottomRow: number;
  mean: [number, number, number];
}
const stats: CellStats[] = [];

for (let c = 0; c < count; c++) {
  const x0 = c * frameW;
  let covered = 0;
  let topRow = -1;
  let bottomRow = -1;
  const sum = [0, 0, 0];
  let counted = 0;
  for (let y = 0; y < H; y++) {
    for (let x = x0; x < x0 + frameW; x++) {
      const i = (y * W + x) * 4;
      if (d[i + 3] > 127) {
        covered++;
        if (topRow < 0) topRow = y;
        bottomRow = y;
        for (let ch = 0; ch < 3; ch++) sum[ch] += d[i + ch];
        counted++;
      }
    }
  }
  stats.push({
    frame: `f${String(c).padStart(2, '0')}`,
    coverage: covered / (frameW * H),
    topRow,
    bottomRow,
    mean: counted ? [sum[0] / counted, sum[1] / counted, sum[2] / counted] : [0, 0, 0],
  });
}

const fmtMean = (m: [number, number, number]) => m.map((v) => v.toFixed(1)).join(',');
console.log('frame  coverage  topRow  bottomRow  mean(r,g,b)');
for (const s of stats) {
  console.log(
    `${s.frame.padEnd(6)}  ${(s.coverage * 100).toFixed(1).padStart(5)}%  ${String(s.topRow).padStart(6)}  ${String(s.bottomRow).padStart(9)}  ${fmtMean(s.mean)}`,
  );
}

let failed = false;
const empty = stats.filter((s) => s.coverage === 0);
if (empty.length) {
  console.error(`FAIL empty frames: ${empty.map((s) => s.frame).join(', ')}`);
  failed = true;
}
const footRows = new Set(stats.filter((s) => s.coverage > 0).map((s) => s.bottomRow));
if (expectFootAligned && footRows.size > 1) {
  console.error(`FAIL foot rows differ across frames: ${[...footRows].join(', ')}`);
  failed = true;
}
console.log(
  expectFootAligned
    ? `foot alignment: ${footRows.size === 1 ? `all frames bottom out at row ${[...footRows][0]}` : `SPLIT (${footRows.size} distinct bottom rows: ${[...footRows].sort((a, b) => a - b).join(', ')})`}`
    : `distinct bottom rows: ${[...footRows].sort((a, b) => a - b).join(', ')}`,
);
process.exit(failed ? 1 : 0);
