/**
 * rust-deep-parity — the native deep gate (R6.5): the float compositor, the
 * run8 probe trick, the dither and the PNG-16 / EXR / HDR containers, native
 * (compo-rs) against the frozen TS reference (node src/cli.ts).
 *
 * Containers: HDR is pure RLE → byte-identical required. PNG-16 and EXR
 * carry zlib streams (node zlib vs flate2) → decoded-bit parity required.
 * The 8-bit view of a deep document (the dithered quantizer) is
 * pixel-compared; probe --deep numbers are exact-compared.
 * Run: node scripts/rust-deep-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadImage, createCanvas } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  console.log('building engine-rs …');
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}
const TSX = join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs');

function rustCli(args) {
  const r = spawnSync(RUST, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`rust cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
function tsCli(args) {
  const r = spawnSync(process.execPath, [TSX, join(repo, 'src', 'cli.ts'), ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts cli failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
function tsEval(args) {
  const r = spawnSync(process.execPath, [TSX, ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ts helper failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

/** 8-bit PNGs decode to identical pixels. */
async function pngPixelsEqual(pa, pb) {
  const decode = async (p) => {
    const img = await loadImage(readFileSync(p));
    const cv = createCanvas(img.width, img.height);
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, img.width, img.height).data;
  };
  const a = await decode(pa);
  const b = await decode(pb);
  if (a.length !== b.length) return `size ${a.length} vs ${b.length}`;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  return diff === 0 ? 'ok' : `${diff} of ${a.length} bytes differ`;
}

/** probe --deep JSON: exact value equality (both engines round5). */
function probeDeepEqual(dir, args) {
  const rp = JSON.parse(rustCli(['probe', dir, ...args, '--deep']));
  const tp = JSON.parse(tsCli(['probe', dir, ...args, '--deep']));
  const eq = (a, b) => a === b || Math.abs(a - b) < 1e-12;
  const cmpStats = (a, b) => {
    for (const k of ['mean', 'min', 'max']) {
      for (let c = 0; c < 3; c++) if (!eq(a[k][c], b[k][c])) return `${k}[${c}]: ${a[k][c]} vs ${b[k][c]}`;
    }
    if (!eq(a.coverage, b.coverage)) return `coverage: ${a.coverage} vs ${b.coverage}`;
    return null;
  };
  if (rp.points.length !== tp.points.length) return 'point count differs';
  for (let i = 0; i < rp.points.length; i++) {
    const a = rp.points[i], b = tp.points[i];
    for (const k of ['x', 'y', 'r', 'g', 'b', 'a']) {
      if (!eq(a[k], b[k])) return `point ${i} ${k}: ${a[k]} vs ${b[k]}`;
    }
  }
  if (rp.regions.length !== tp.regions.length) return 'region count differs';
  for (let i = 0; i < rp.regions.length; i++) {
    const why = cmpStats(rp.regions[i], tp.regions[i]);
    if (why) return `region ${i} ${why}`;
  }
  return 'ok';
}

let pass = 0, failCount = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else failCount++;
  console.log(`  ${ok ? 'ok' : 'FAIL'}  ${name}${detail && !ok ? ` — ${detail}` : ''}`);
};

const root = mkdtempSync(join(tmpdir(), 'compo-deep-'));
try {
  tsEval([join(repo, 'scripts', 'deep-fixtures.ts'), root]);

  /* A — png16-basic: the 16-bit asset, the dithered 8-bit view, deep probe */
  const A = join(root, 'png16-basic');
  rustCli(['render', A, '-o', join(A, 'rs.png')]);
  tsCli(['render', A, '-o', join(A, 'ts.png')]);
  check('png16-basic: 8-bit dither view pixel-identical',
    (await pngPixelsEqual(join(A, 'ts.png'), join(A, 'rs.png'))) === 'ok',
    await pngPixelsEqual(join(A, 'ts.png'), join(A, 'rs.png')));
  rustCli(['render', A, '-o', join(A, 'rs16.png'), '--depth', '16']);
  tsCli(['render', A, '-o', join(A, 'ts16.png'), '--depth', '16']);
  const cmpA = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(A, 'ts16.png'), join(A, 'rs16.png')]);
  check('png16-basic: --depth 16 decoded-bit identical', cmpA.startsWith('DIFF 0'), cmpA.trim());
  const probeA = probeDeepEqual(A, ['--at', '10,10', '--at', '30,30', '--at', '47,35', '--region', '0,0,20,20', '--region', '24,18,24,18']);
  check('png16-basic: probe --deep exact', probeA === 'ok', probeA);

  /* B — exr-hdr: linear half floats >1, exposure exact, levels through run8 */
  const B = join(root, 'exr-hdr');
  rustCli(['render', B, '-o', join(B, 'rs.exr'), '--exr']);
  tsCli(['render', B, '-o', join(B, 'ts.exr'), '--exr']);
  const cmpB = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'exr', join(B, 'ts.exr'), join(B, 'rs.exr')]);
  check('exr-hdr: --exr decoded-bit identical (HDR + exposure + run8)', cmpB.startsWith('DIFF 0'), cmpB.trim());
  const probeB = probeDeepEqual(B, ['--at', '2,2', '--at', '20,20', '--region', '0,0,24,24']);
  check('exr-hdr: probe --deep exact (values > 1 agree)', probeB === 'ok', probeB);

  /* C — hdr-container: RGBE RLE is byte-identical */
  const C = join(root, 'hdr-container');
  rustCli(['render', C, '-o', join(C, 'rs.hdr'), '--hdr']);
  tsCli(['render', C, '-o', join(C, 'ts.hdr'), '--hdr']);
  const bytesC = readFileSync(join(C, 'rs.hdr')).equals(readFileSync(join(C, 'ts.hdr')));
  check('hdr-container: --hdr byte-identical', bytesC);

  /* D — kitchen sink: the whole walk on one document */
  const D = join(root, 'kitchen');
  rustCli(['render', D, '-o', join(D, 'rs16.png'), '--depth', '16']);
  tsCli(['render', D, '-o', join(D, 'ts16.png'), '--depth', '16']);
  const cmpD = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(D, 'ts16.png'), join(D, 'rs16.png')]);
  check('kitchen: --depth 16 decoded-bit identical (blend+clip+mask+transform+effects+camera-raw+run8)', cmpD.startsWith('DIFF 0'), cmpD.trim());
  rustCli(['render', D, '-o', join(D, 'rs.png')]);
  tsCli(['render', D, '-o', join(D, 'ts.png')]);
  check('kitchen: 8-bit dither view pixel-identical',
    (await pngPixelsEqual(join(D, 'ts.png'), join(D, 'rs.png'))) === 'ok',
    await pngPixelsEqual(join(D, 'ts.png'), join(D, 'rs.png')));
  const probeD = probeDeepEqual(D, ['--at', '10,10', '--at', '40,30', '--region', '0,0,32,24', '--region', '16,12,32,24']);
  check('kitchen: probe --deep exact', probeD === 'ok', probeD);

  /* F — float-points: the point kinds run float-direct on the deep walk —
   * half-code ramp values make run8 and float-direct distinguishable, so
   * 0-diff proves both engines took the same float path */
  const F = join(root, 'float-points');
  rustCli(['render', F, '-o', join(F, 'rs16.png'), '--depth', '16']);
  tsCli(['render', F, '-o', join(F, 'ts16.png'), '--depth', '16']);
  const cmpF = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(F, 'ts16.png'), join(F, 'rs16.png')]);
  check('float-points: --depth 16 decoded-bit identical (curves+b-c+posterize float-direct)', cmpF.startsWith('DIFF 0'), cmpF.trim());
  const probeF = probeDeepEqual(F, ['--at', '4,4', '--at', '20,8', '--region', '0,0,32,16']);
  check('float-points: probe --deep exact', probeF === 'ok', probeF);

  /* W — wave: the displacement remap runs float on the premultiplied plane
   * in both engines; the seeded integer hash is identical, so 0-diff proves
   * the formula mirrors exactly */
  const WV = join(root, 'wave');
  rustCli(['render', WV, '-o', join(WV, 'rs16.png'), '--depth', '16']);
  tsCli(['render', WV, '-o', join(WV, 'ts16.png'), '--depth', '16']);
  const cmpWV = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(WV, 'ts16.png'), join(WV, 'rs16.png')]);
  check('wave: --depth 16 decoded-bit identical (seeded generators, triangle)', cmpWV.startsWith('DIFF 0'), cmpWV.trim());
  const probeWV = probeDeepEqual(WV, ['--at', '8,8', '--at', '30,20', '--region', '0,0,32,16']);
  check('wave: probe --deep exact', probeWV === 'ok', probeWV);

  /* G — dpx: the REAL scan as a deep asset, both engines decode */
  const G = join(root, 'dpx');
  rustCli(['render', G, '-o', join(G, 'rs16.png'), '--depth', '16']);
  tsCli(['render', G, '-o', join(G, 'ts16.png'), '--depth', '16']);
  const cmpG = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(G, 'ts16.png'), join(G, 'rs16.png')]);
  check('dpx: --depth 16 decoded-bit identical (the real scan + levels)', cmpG.startsWith('DIFF 0'), cmpG.trim());
  const probeG = probeDeepEqual(G, ['--at', '256,256', '--at', '4,4', '--region', '0,0,64,64']);
  check('dpx: probe --deep exact', probeG === 'ok', probeG);

  /* H — deep-color: the four colour kinds float-direct (the R7 symmetry
   * pin — the case that did not exist while TS ran the probe trick) */
  const HN = join(root, 'deep-color');
  rustCli(['render', HN, '-o', join(HN, 'rs16.png'), '--depth', '16']);
  tsCli(['render', HN, '-o', join(HN, 'ts16.png'), '--depth', '16']);
  const cmpH = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(HN, 'ts16.png'), join(HN, 'rs16.png')]);
  check('deep-color: --depth 16 decoded-bit identical (hue-sat+selective+black-white+photo-filter float-direct)', cmpH.startsWith('DIFF 0'), cmpH.trim());
  const probeH = probeDeepEqual(HN, ['--at', '4,4', '--at', '28,12', '--region', '0,0,32,16']);
  check('deep-color: probe --deep exact', probeH === 'ok', probeH);

  /* I — deep-blur-sharpen: the runsAtSixteenBits class float-direct
   * (gaussian + motion + unsharp straight on the premultiplied plane) */
  const IN = join(root, 'deep-blur-sharpen');
  rustCli(['render', IN, '-o', join(IN, 'rs16.png'), '--depth', '16']);
  tsCli(['render', IN, '-o', join(IN, 'ts16.png'), '--depth', '16']);
  const cmpI = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(IN, 'ts16.png'), join(IN, 'rs16.png')]);
  check('deep-blur-sharpen: --depth 16 decoded-bit identical (gaussian+motion+sharpen float-direct)', cmpI.startsWith('DIFF 0'), cmpI.trim());
  const probeI = probeDeepEqual(IN, ['--at', '4,4', '--at', '40,30', '--region', '0,0,24,18']);
  check('deep-blur-sharpen: probe --deep exact', probeI === 'ok', probeI);

  /* J — deep-colour2: color-balance + gradient-map + vibrance float-direct */
  const JN = join(root, 'deep-colour2');
  rustCli(['render', JN, '-o', join(JN, 'rs16.png'), '--depth', '16']);
  tsCli(['render', JN, '-o', join(JN, 'ts16.png'), '--depth', '16']);
  const cmpJ = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(JN, 'ts16.png'), join(JN, 'rs16.png')]);
  check('deep-colour2: --depth 16 decoded-bit identical (color-balance+gradient-map+vibrance float-direct)', cmpJ.startsWith('DIFF 0'), cmpJ.trim());
  const probeJ = probeDeepEqual(JN, ['--at', '4,4', '--at', '40,30', '--region', '0,0,24,18']);
  check('deep-colour2: probe --deep exact', probeJ === 'ok', probeJ);

  /* K — deep-pointwise: vignette + lens-vignette + defringe + dither +
   * scanlines + tonal-contrast float-direct */
  const KN = join(root, 'deep-pointwise');
  rustCli(['render', KN, '-o', join(KN, 'rs16.png'), '--depth', '16']);
  tsCli(['render', KN, '-o', join(KN, 'ts16.png'), '--depth', '16']);
  const cmpK = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(KN, 'ts16.png'), join(KN, 'rs16.png')]);
  check('deep-pointwise: --depth 16 decoded-bit identical (vignette+lens-vignette+defringe+dither+scanlines+tonal-contrast float-direct)', cmpK.startsWith('DIFF 0'), cmpK.trim());
  const probeK = probeDeepEqual(KN, ['--at', '4,4', '--at', '40,30', '--region', '0,0,24,18']);
  check('deep-pointwise: probe --deep exact', probeK === 'ok', probeK);

  /* M — deep-gen: bloom + denoise + grain + add-noise + halftone float-direct */
  const MN = join(root, 'deep-gen');
  rustCli(['render', MN, '-o', join(MN, 'rs16.png'), '--depth', '16']);
  tsCli(['render', MN, '-o', join(MN, 'ts16.png'), '--depth', '16']);
  const cmpM = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(MN, 'ts16.png'), join(MN, 'rs16.png')]);
  check('deep-gen: --depth 16 decoded-bit identical (bloom+denoise+grain+add-noise+halftone float-direct)', cmpM.startsWith('DIFF 0'), cmpM.trim());
  const probeM = probeDeepEqual(MN, ['--at', '4,4', '--at', '40,30', '--region', '0,0,24,18']);
  check('deep-gen: probe --deep exact', probeM === 'ok', probeM);

  /* N — deep-tail: channel-mixer + the geometry resamplers + NLM + rgb-split */
  const NN = join(root, 'deep-tail');
  rustCli(['render', NN, '-o', join(NN, 'rs16.png'), '--depth', '16']);
  tsCli(['render', NN, '-o', join(NN, 'ts16.png'), '--depth', '16']);
  const cmpN = tsEval([join(repo, 'scripts', 'deep-cmp.ts'), 'png16', join(NN, 'ts16.png'), join(NN, 'rs16.png')]);
  check('deep-tail: --depth 16 decoded-bit identical (channel-mixer+lens-correction+chromatic-aberration+denoise-nlm+rgb-split float-direct)', cmpN.startsWith('DIFF 0'), cmpN.trim());
  const probeN = probeDeepEqual(NN, ['--at', '4,4', '--at', '40,30', '--region', '0,0,24,18']);
  check('deep-tail: probe --deep exact', probeN === 'ok', probeN);

  /* E — probe --deep on an 8-bit document: TS promotes, so does native */
  const E = join(root, 'png16-basic');
  const rpE = JSON.parse(rustCli(['probe', E, '--at', '5,5', '--deep']));
  const tpE = JSON.parse(tsCli(['probe', E, '--at', '5,5', '--deep']));
  check('probe --deep on promoted-8bit content agrees', rpE.points[0].r === tpE.points[0].r);
} catch (e) {
  failCount++;
  console.log(`  FAIL  ${e.message}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\ndeep parity gate: ${failCount === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + failCount})`);
process.exit(failCount === 0 ? 0 : 1);
