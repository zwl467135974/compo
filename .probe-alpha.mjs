// probe: the paint-alpha byte rule + the colour modulation rule, from data
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('.', import.meta.url)));
const tsCli = (args) => {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts: ${r.stderr || r.stdout}`);
};
const T = mkdtempSync(join(tmpdir(), 'alpha-probe-'));
// one solid 8x8 PNG per colour value we probe
const colors = [208, 68, 152, 248, 4, 255, 0, 128];
for (const c of colors) {
  const cv = createCanvas(8, 8); const x = cv.getContext('2d');
  x.fillStyle = `rgb(${c},${c},${c})`; x.fillRect(0, 0, 8, 8);
  writeFileSync(join(T, `c${c}.png`), cv.toBuffer('image/png'));
}
const out = [];
for (const op of [0.85, 0.87, 0.88, 0.89, 0.9, 0.91, 0.92, 0.93, 0.95, 0.5, 0.6, 0.25]) {
  const d = join(T, 'p');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3, canvas: { width: 8, height: 8 }, layers: [],
  }) + '\n');
  const ops = [];
  for (const c of colors) {
    ops.push({ op: 'addLayer', layer: { id: `l${c}`, kind: 'image' }, imageSource: join(T, `c${c}.png`) });
    ops.push({ op: 'updateLayer', id: `l${c}`, patch: { opacity: op } });
  }
  // each layer fully covers the canvas — the TOP one wins: probe per-layer by
  // rendering one layer at a time instead
  for (const c of colors) {
    const d2 = join(T, `p${c}`);
    mkdirSync(d2, { recursive: true });
    writeFileSync(join(d2, 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 3, canvas: { width: 8, height: 8 }, layers: [],
    }) + '\n');
    writeFileSync(join(d2, 'photo.png'), readFileSync(join(T, `c${c}.png`)));
    const one = [
      { op: 'addLayer', layer: { id: 'x', kind: 'image' }, imageSource: join(d2, 'photo.png') },
      { op: 'updateLayer', id: 'x', patch: { opacity: op } },
    ];
    writeFileSync(join(T, 'one.json'), JSON.stringify(one));
    tsCli(['apply', d2, join(T, 'one.json')]);
    tsCli(['render', d2, '-o', join(T, 'r.png')]);
  }
  // read all
  const row = { op };
  for (const c of colors) {
    const d2 = join(T, `p${c}`);
    tsCli(['render', d2, '-o', join(d2, 'r.png')]);
    const img = await loadImage(readFileSync(join(d2, 'r.png')));
    const cv = createCanvas(8, 8); const x = cv.getContext('2d');
    x.drawImage(img, 0, 0);
    const px = x.getImageData(0, 0, 8, 8).data;
    row[c] = { a: px[3], rgb: px[0] };
  }
  out.push(row);
}
for (const row of out) {
  const parts = colors.slice(0, 4).map((c) => `c${c}: a=${row[c].a} rgb=${row[c].rgb}`);
  console.log(`op ${row.op}  ${parts.join('  ')}`);
}
rmSync(T, { recursive: true, force: true });
