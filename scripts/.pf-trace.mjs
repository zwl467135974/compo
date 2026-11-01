// generates an instrumented copy of editor/src/patchfill.ts with stage
// checksums (same algorithm as engine-rs trace()), runs it on the heal
// probe input, prints the PF lines to stderr. Usage: node scripts/.pf-trace.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
let src = readFileSync(join(repo, 'editor/src/patchfill.ts'), 'utf8').replace(/\r\n/g, '\n');

const traceFn = `
function __trace(label: string, L: Level): void {
  const M = 0xffffffffffffffffn;
  const cb = new Uint32Array(L.color.buffer, L.color.byteOffset, L.color.length);
  let c = 0n; for (let i = 0; i < cb.length; i++) c = (c + BigInt(cb[i]) * BigInt(i + 1)) & M;
  const mb = new Uint32Array(L.match.buffer, L.match.byteOffset, L.match.length);
  let mm = 0n; for (let i = 0; i < mb.length; i++) mm = (mm + BigInt(mb[i]) * BigInt(i + 1)) & M;
  const db = new Uint32Array(L.distance.buffer, L.distance.byteOffset, L.distance.length);
  let d = 0n; for (let i = 0; i < db.length; i++) d = (d + BigInt(db[i]) * BigInt(i + 1)) & M;
  console.error('PF ' + label + ' ' + L.w + 'x' + L.h + ' color=' + c.toString(16).padStart(16, '0') + ' match=' + mm.toString(16).padStart(16, '0') + ' dist=' + d.toString(16).padStart(16, '0') + ' src=' + L.sourceCount);
}
`;
src = src.replace('class Level {', traceFn + '\nclass Level {');

const rep = (from, to) => {
  if (!src.includes(from)) throw new Error('anchor not found: ' + from);
  src = src.replace(from, to);
};
rep('  measureTexture(fine);\n  if (guide) {', '  measureTexture(fine);\n  __trace("init", fine);\n  if (guide) {');
rep('    downsample(F, levels[count]);\n    if (!levels[count].sourceCount) break;', '    downsample(F, levels[count]);\n    __trace("down" + count, levels[count]);\n    if (!levels[count].sourceCount) break;');
rep('  fillInward(coarsest);\n  matchRandomly(coarsest, seed);\n  measure(coarsest);\n  settle(coarsest, 12, seed);',
    '  fillInward(coarsest);\n  __trace("fill", coarsest);\n  matchRandomly(coarsest, seed);\n  __trace("rand", coarsest);\n  measure(coarsest);\n  __trace("meas-c", coarsest);\n  settle(coarsest, 12, seed);\n  __trace("settle-c", coarsest);');
rep('    upsample(levels[i + 1], levels[i], (seed + i) | 0);\n    measure(levels[i]);\n    vote(levels[i], 1);\n    measure(levels[i]);\n    settle(levels[i], i === 0 ? 4 : 6, (seed + 0x1000 * (i + 1)) | 0);',
    '    upsample(levels[i + 1], levels[i], (seed + i) | 0);\n    __trace("up" + i, levels[i]);\n    measure(levels[i]);\n    __trace("meas" + i + "a", levels[i]);\n    vote(levels[i], 1);\n    __trace("vote" + i, levels[i]);\n    measure(levels[i]);\n    __trace("meas" + i + "b", levels[i]);\n    settle(levels[i], i === 0 ? 4 : 6, (seed + 0x1000 * (i + 1)) | 0);\n    __trace("settle" + i, levels[i]);');
rep('  vote(fine, finishSharpness);\n  adaptColor(fine);', '  vote(fine, finishSharpness);\n  __trace("votefinal", fine);\n  adaptColor(fine);\n  __trace("adapt", fine);');

writeFileSync(join(repo, 'scripts/.pf-trace-impl.ts'), src);

const driver = `
import { readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { patchFill } from './.pf-trace-impl.js';
const img = await loadImage(readFileSync(process.argv[2]));
const cv = createCanvas(img.width, img.height); const ctx = cv.getContext('2d');
ctx.drawImage(img, 0, 0);
const id = ctx.getImageData(0, 0, img.width, img.height);
const W = img.width, H = img.height;
const cov = new Uint8Array(W * H);
for (let y = 100; y < 145; y++) for (let x = 100; x < 160; x++) cov[y * W + x] = 255;
const ok = patchFill(id.data, W, H, cov, 7);
console.error('PF result ' + ok);
`;
writeFileSync(join(repo, 'scripts/.pf-trace-run.ts'), driver);
const r = spawnSync(process.execPath, [join(repo, 'node_modules/tsx/dist/cli.mjs'), join(repo, 'scripts/.pf-trace-run.ts'), join(repo, '.probe/heal-in.png')], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 });
if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
process.stdout.write(r.stderr.split('\n').filter((l) => l.startsWith('PF ')).join('\n') + '\n');
