/**
 * aaa-probe — isolates the analytic-AA edge-coverage frontier: a SOLID
 * opaque source rotated through both engines (sampling is identity for a
 * constant color under any filter), diffed per pixel. Reports the delta
 * histogram and the coverage both sides produce on the differing pixels.
 *
 * Run: node .probe/aaa-probe.mjs [rot degrees] [w h x y]
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = process.cwd();
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
const dir = join(repo, '.probe', 'aaa-proj');
const rot = Number(process.argv[2] ?? 37);
const [W, H, X, Y] = process.argv.slice(3).map(Number);

rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, 'images'), { recursive: true });
const c = createCanvas(W ?? 120, H ?? 90);
const x = c.getContext('2d');
x.fillStyle = '#ff0000';
x.fillRect(0, 0, W ?? 120, H ?? 90);
writeFileSync(join(dir, 'images', 'solid.png'), c.toBuffer('image/png'));
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 3, canvas: { width: 320, height: 240 },
  layers: [{ id: 'p', kind: 'image', imageFile: 'images/solid.png',
    transform: { x: X ?? 40, y: Y ?? 30, rotation: rot } }],
}));
const ts = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/cli.ts', 'render', dir, '-o', join(dir, 'ts.png')], { cwd: repo, encoding: 'utf8' });
if (ts.status !== 0) { console.error(ts.stdout, ts.stderr); process.exit(1); }
const rs = spawnSync(RUST, ['render', dir, '-o', join(dir, 'rs.png')], { encoding: 'utf8' });
if (rs.status !== 0) { console.error(rs.stdout, rs.stderr); process.exit(1); }

const read = async (f) => {
  const img = await loadImage(f);
  const cv = createCanvas(img.width, img.height);
  const cx = cv.getContext('2d');
  cx.drawImage(img, 0, 0);
  return { d: cx.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height };
};
const a = await read(join(dir, 'ts.png'));
const b = await read(join(dir, 'rs.png'));
let n = 0, max = 0;
const hist = new Map();
const samples = [];
for (let i = 0; i < a.d.length; i += 4) {
  const d = Math.abs(a.d[i] - b.d[i]);
  if (d > 0) {
    n++;
    max = Math.max(max, d);
    hist.set(d, (hist.get(d) ?? 0) + 1);
    if (samples.length < 14) {
      const px = (i / 4) % a.w, py = Math.floor(i / 4 / a.w);
      samples.push(`${px},${py}: ts_a=${a.d[i + 3]} rs_a=${b.d[i + 3]} ts_r=${a.d[i]} rs_r=${b.d[i]}`);
    }
  }
}
console.log(`rot ${rot}: ${n} differing channels, max ${max}`);
console.log([...hist.entries()].sort((p, q) => q[1] - p[1]).slice(0, 8).map(([d, c2]) => `  delta ${d}: ${c2}`).join('\n'));
console.log(samples.join('\n'));
