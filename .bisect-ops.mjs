// per-op bisect: apply prefixes of the batch through both engines, find the
// first op whose render diverges
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('.', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
const tsCli = (args) => {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts: ${r.stderr || r.stdout}`);
};
const rustCli = (args) => {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust: ${r.stderr || r.stdout}`);
};
function makePhoto(w, h) {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  for (let y = 0; y < h; y += 4) {
    x.fillStyle = `rgb(${(y * 13) % 256},${(y * 7 + 40) % 256},${(y * 3 + 200) % 256})`;
    x.fillRect(0, y, w, 4);
  }
  return cv.toBuffer('image/png');
}
function makeProject(dir) {
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'photo.png'), makePhoto(400, 300));
  writeFileSync(join(dir, 'photo2.png'), makePhoto(400, 300));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 3,
    canvas: { width: 400, height: 300 },
    layers: [],
  }) + '\n');
}
const h = readFileSync(join(repo, 'scripts/rust-ops-parity.mjs'), 'utf8');
const batch = eval(h.slice(h.indexOf("const BATCH = ") + 14, h.indexOf("\n];") + 3));
const withSrc = (b, dir) => JSON.parse(JSON.stringify(b).replaceAll('SRC/', dir.replaceAll('\\', '/') + '/'));
async function decode(p) {
  const img = await loadImage(readFileSync(p));
  const c = createCanvas(img.width, img.height); const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, img.width, img.height).data;
}
const T = mkdtempSync(join(tmpdir(), 'sp-bisect-'));
try {
  for (let n = 1; n <= batch.length; n++) {
    const a = join(T, `ts${n}`);
    const b = join(T, `rs${n}`);
    makeProject(a); makeProject(b);
    writeFileSync(join(T, `ops-a${n}.json`), JSON.stringify(withSrc(batch.slice(0, n), a)));
    writeFileSync(join(T, `ops-b${n}.json`), JSON.stringify(withSrc(batch.slice(0, n), b)));
    tsCli(['apply', a, join(T, `ops-a${n}.json`)]);
    rustCli(['apply', b, join(T, `ops-b${n}.json`)]);
    tsCli(['render', a, '-o', join(T, 'ts.png')]);
    rustCli(['render', b, '-o', join(T, 'rs.png')]);
    const da = await decode(join(T, 'ts.png'));
    const db = await decode(join(T, 'rs.png'));
    let max = 0, n2 = 0;
    for (let i = 0; i < da.length; i++) { const d = Math.abs(da[i] - db[i]); if (d > max) max = d; if (d > 0) n2++; }
    const label = batch[n - 1].op + ':' + (batch[n - 1].tool ?? batch[n - 1].id ?? '');
    console.log(`${n} [${label}] max ${max}, ${n2} channels`);
  }
} finally { console.log(T); }
