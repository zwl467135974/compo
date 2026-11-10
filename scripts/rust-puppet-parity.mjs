/**
 * rust-puppet-parity — D9's stage ③ gate: the puppet-warp pipeline (mesh →
 * ARAP solve → triangle rasterization) must produce identical meshes and
 * 0-delta renders across the TS engine and the Rust mirror. The mesh JSONs
 * compare structurally (verts/tris bit-identical); the renders compare
 * pixel-for-pixel. The TS-side runners are written into the run's temp dir
 * (self-contained — no scratch litter).
 *
 * History worth keeping: the first run caught a real bug — the Rust Field
 * constructor's `as usize` wrapped the negative block bound past the
 * document edge, marked the pad ring covered, and minted a phantom outline
 * (+52 vertices on every shape). TS Math.min returns the negative bound and
 * the loop body stays empty.
 *
 * Run: node scripts/rust-puppet-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MESH_TS = pathToFileURL(join(repo, 'src', 'paint', 'puppet-mesh.js')).href;
const SOLVE_TS = pathToFileURL(join(repo, 'src', 'paint', 'puppet-solve.js')).href;
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}

const W = 200, H = 160;
// the shapes: a solid block, a disc (curved outline), an L (saddle corners),
// two components (the anchored-component path)
const shapes = {
  block: (x, y) => x >= 50 && x < 150 && y >= 40 && y < 120,
  disc: (x, y) => Math.hypot(x - 100, y - 80) <= 45,
  lshape: (x, y) => (x >= 40 && x < 90 && y >= 30 && y < 130) || (x >= 40 && x < 160 && y >= 100 && y < 130),
  twocomp: (x, y) => (x >= 30 && x < 80 && y >= 40 && y < 120) || (x >= 120 && x < 170 && y >= 40 && y < 120),
};

function shapePng(f) {
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  // hard alpha edges (the coverage rule is alpha > 12); a gradient fill makes
  // sampled interior values visibly wrong if the warp reads wrong pixels
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#c04040');
  g.addColorStop(1, '#4060c0');
  x.fillStyle = g;
  x.beginPath();
  for (let y = 0; y < H; y++) {
    for (let px = 0; px < W; px++) {
      if (f(px, y)) x.rect(px, y, 1, 1);
    }
  }
  x.fill();
  return cv.toBuffer('image/png');
}

// the TS-side runners: mesh JSON in the Rust schema, and the warp render
// (ops.ts puppetWarp's pipeline verbatim minus the op guards)
const TS_MESH = `
import { readFileSync, writeFileSync } from 'node:fs';
import { buildPuppetMesh } from '${MESH_TS}';
const [covBin, w, h, density, expansion, out] = process.argv.slice(2);
const mesh = buildPuppetMesh(new Uint8Array(readFileSync(covBin)), Number(w), Number(h), { density, expansion: Number(expansion) });
writeFileSync(out, JSON.stringify({ verts: mesh.verts, tris: mesh.tris, spacing: mesh.spacing }));
`;
const TS_WARP = `
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildPuppetMesh } from '${MESH_TS}';
import { PuppetSolver } from '${SOLVE_TS}';
const { createCanvas, loadImage } = createRequire('${pathToFileURL(join(repo, 'package.json')).href}')('@napi-rs/canvas');
const [inPng, density, expansion, sx, sy, dx, dy, mode, out] = process.argv.slice(2);
const img = await loadImage(inPng);
const w = img.width, h = img.height;
const cv = createCanvas(w, h);
const ctx = cv.getContext('2d');
ctx.drawImage(img, 0, 0);
const src = ctx.getImageData(0, 0, w, h);
const coverage = new Uint8Array(w * h);
for (let i = 0; i < w * h; i++) coverage[i] = src.data[i * 4 + 3] > 12 ? 255 : 0;
const mesh = buildPuppetMesh(coverage, w, h, { density, expansion: Number(expansion) });
const solver = new PuppetSolver(mesh, [[Number(sx), Number(sy)]]);
const deformed = solver.solve([[Number(dx), Number(dy)]], mode, 40);
const outBuf = new Uint8ClampedArray(src.data.length);
for (let t = 0; t < mesh.tris.length; t++) {
  const [i0, i1, i2] = mesh.tris[t];
  const src3 = [mesh.verts[i0], mesh.verts[i1], mesh.verts[i2]];
  const dst3 = [deformed[i0], deformed[i1], deformed[i2]];
  const minX = Math.max(0, Math.floor(Math.min(dst3[0][0], dst3[1][0], dst3[2][0])));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(dst3[0][0], dst3[1][0], dst3[2][0])));
  const minY = Math.max(0, Math.floor(Math.min(dst3[0][1], dst3[1][1], dst3[2][1])));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(dst3[0][1], dst3[1][1], dst3[2][1])));
  const det = (dst3[1][0] - dst3[0][0]) * (dst3[2][1] - dst3[0][1]) - (dst3[2][0] - dst3[0][0]) * (dst3[1][1] - dst3[0][1]);
  if (Math.abs(det) < 1e-12) continue;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5, py = y + 0.5;
      const l1 = ((px - dst3[0][0]) * (dst3[2][1] - dst3[0][1]) - (dst3[2][0] - dst3[0][0]) * (py - dst3[0][1])) / det;
      const l2 = ((dst3[1][0] - dst3[0][0]) * (py - dst3[0][1]) - (px - dst3[0][0]) * (dst3[1][1] - dst3[0][1])) / det;
      const l0 = 1 - l1 - l2;
      if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
      const sxx = l0 * src3[0][0] + l1 * src3[1][0] + l2 * src3[2][0];
      const syy = l0 * src3[0][1] + l1 * src3[1][1] + l2 * src3[2][1];
      if (sxx < 0 || syy < 0 || sxx >= w || syy >= h) continue;
      const si = (Math.floor(syy) * w + Math.floor(sxx)) * 4, di = (y * w + x) * 4;
      outBuf[di] = src.data[si]; outBuf[di + 1] = src.data[si + 1];
      outBuf[di + 2] = src.data[si + 2]; outBuf[di + 3] = src.data[si + 3];
    }
  }
}
const oc = createCanvas(w, h);
const oid = oc.getContext('2d').createImageData(w, h);
oid.data.set(outBuf);
oc.getContext('2d').putImageData(oid, 0, 0);
writeFileSync(out, oc.toBuffer('image/png'));
`;

const ts = (script, args) => {
  const r = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), script, ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts: ${r.stderr || r.stdout}`);
  return r.stdout;
};
const rust = (args) => {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust: ${r.stderr || r.stdout}`);
  return r.stdout;
};

const dir = mkdtempSync(join(tmpdir(), 'compo-puppet-parity-'));
const meshRunner = join(dir, 'ts-mesh.mjs');
const warpRunner = join(dir, 'ts-warp.mjs');
writeFileSync(meshRunner, TS_MESH);
writeFileSync(warpRunner, TS_WARP);

let failed = 0, checked = 0;
for (const [name, f] of Object.entries(shapes)) {
  const png = join(dir, `${name}.png`);
  writeFileSync(png, shapePng(f));
  const covBin = join(dir, `${name}.bin`);
  const img = await loadImage(png);
  const cv = createCanvas(W, H);
  const x = cv.getContext('2d');
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, W, H).data;
  const cov = Buffer.alloc(W * H);
  for (let i = 0; i < W * H; i++) cov[i] = d[i * 4 + 3] > 12 ? 255 : 0; // the coverage rule both engines use
  writeFileSync(covBin, cov);

  for (const [density, mode] of [['normal', 'normal'], ['more', 'rigid'], ['fewer', 'distort']]) {
    const tag = `${name}/${density}/${mode}`;
    const tsJson = join(dir, 'a.json');
    const rsJson = join(dir, 'b.json');
    ts(meshRunner, [covBin, String(W), String(H), density, '2', tsJson]);
    rust(['__puppet-mesh', covBin, String(W), String(H), density, '2', rsJson]);
    const a = JSON.parse(readFileSync(tsJson, 'utf8'));
    const b = JSON.parse(readFileSync(rsJson, 'utf8'));
    checked++;
    // structural compare with an exact-integer-tolerant float equal (serde
    // prints 100.0 where JS prints 100 — same value, different string)
    const eq = (x, y) => x === y || (typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x)));
    const meshEq = eq(a.spacing, b.spacing)
      && a.verts.length === b.verts.length
      && a.tris.length === b.tris.length
      && a.verts.every((v, i) => eq(v[0], b.verts[i][0]) && eq(v[1], b.verts[i][1]))
      && a.tris.every((t, i) => t[0] === b.tris[i][0] && t[1] === b.tris[i][1] && t[2] === b.tris[i][2]);
    if (!meshEq) {
      console.error(`FAIL  ${tag}: mesh differs (ts ${a.verts.length}v/${a.tris.length}t vs rs ${b.verts.length}v/${b.tris.length}t)`);
      failed++;
      continue;
    }
    // the render: one pin, the shape moved 20 px right
    const tsPng = join(dir, 'a.png');
    const rsPng = join(dir, 'b.png');
    ts(warpRunner, [png, density, '2', '100', '80', '120', '80', mode, tsPng]);
    rust(['__puppet-warp', png, density, '2', '100', '80', '120', '80', mode, rsPng]);
    const ta = await loadImage(tsPng);
    const ra = await loadImage(rsPng);
    const c1 = createCanvas(W, H); const x1 = c1.getContext('2d'); x1.drawImage(ta, 0, 0);
    const c2 = createCanvas(W, H); const x2 = c2.getContext('2d'); x2.drawImage(ra, 0, 0);
    const p1 = x1.getImageData(0, 0, W, H).data;
    const p2 = x2.getImageData(0, 0, W, H).data;
    let delta = 0, maxD = 0;
    for (let i = 0; i < p1.length; i++) {
      const dd = Math.abs(p1[i] - p2[i]);
      if (dd > 0) { delta++; maxD = Math.max(maxD, dd); }
    }
    if (delta === 0) {
      console.log(`  ok  ${tag}: mesh identical, render 0 delta across ${W * H} px`);
    } else {
      console.error(`FAIL  ${tag}: ${delta} channel samples differ (max ${maxD})`);
      failed++;
    }
  }
}
rmSync(dir, { recursive: true, force: true });
console.log(failed === 0 ? '\npuppet parity gate: PASS' : `\npuppet parity gate: FAIL (${failed}/${checked})`);
process.exit(failed ? 1 : 0);
