/**
 * CMYK — the ICC lut16 pipeline (against a hand-built synthetic profile),
 * the real-profile transforms (Windows' bundled SWOP, when present), proof
 * lookups and CMYK TIFF export. Run: npx tsx test/cmyk.test.ts
 */
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseIcc, lut16Apply, labToLut16, lut16ToLab, type IccLut16 } from '../src/icc.js';
import { loadCmykProfile, listCmykProfiles, rgbToInks, inksToRgb, buildProofLookups, proofLookup } from '../src/cmyk.js';
import { writeTiffCmyk } from '../src/tiff.js';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectCmyk } from '../src/render.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
const near = (a: number, b: number, tol: number, msg: string): void => {
  if (Math.abs(a - b) > tol) throw new Error(`${msg}: ${a} vs ${b} (±${tol})`);
};

/* ---- a hand-built lut16 with identity everything: value passes through ---- */
function identityLut16(inCh: number, outCh: number, grid: number): IccLut16 {
  const cells = Math.pow(grid, inCh);
  const inputEntries = 2, outputEntries = 2;
  const inputTables = new Uint16Array(inCh * inputEntries).fill(0).map((_, i) => (i % inputEntries === 0 ? 0 : 65535));
  const outputTables = new Uint16Array(outCh * outputEntries).fill(0).map((_, i) => (i % outputEntries === 0 ? 0 : 65535));
  const clut = new Uint16Array(cells * outCh);
  // each CLUT cell copies the nearest input channel value (identity for inCh==outCh)
  const coords = new Array<number>(inCh);
  for (let cell = 0; cell < cells; cell++) {
    let rest = cell;
    for (let c = 0; c < inCh; c++) {
      const stride = Math.pow(grid, inCh - 1 - c);
      coords[c] = Math.floor(rest / stride) / (grid - 1);
      rest %= stride;
    }
    for (let o = 0; o < outCh; o++) clut[cell * outCh + o] = Math.round(coords[o] * 65535);
  }
  return {
    inputChannels: inCh, outputChannels: outCh, grid,
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    inputEntries, outputEntries, inputTables, clut, outputTables,
  };
}

await test('lut16Apply: identity pipeline passes values; midpoint interpolates', () => {
  const lut = identityLut16(4, 3, 2);
  const out = lut16Apply(lut, [0.25, 0.5, 0.75, 1]);
  // with identity tables and a 2-grid CLUT, channel o = average over corners = input[o] for o<3
  near(out[0], 0.25, 1e-6, 'ch0');
  near(out[1], 0.5, 1e-6, 'ch1');
  near(out[2], 0.75, 1e-6, 'ch2');
});

await test('Lab ↔ the v2 lut16 encoding round-trips', () => {
  for (const [l, a, b] of [[50, 0, 0], [100, -30, 40], [0, 0, 0], [23.5, 12.25, -8.5]]) {
    const [L, A, B] = labToLut16(l, a, b);
    const back = lut16ToLab(L, A, B);
    near(back[0], l, 0.35, `L(${l})`);
    near(back[1], a, 0.3, `a(${a})`);
    near(back[2], b, 0.3, `b(${b})`);
  }
});

const RSWOP = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'spool', 'drivers', 'color', 'RSWOP.icm');

if (existsSync(RSWOP)) {
  const { profile } = loadCmykProfile('RSWOP');

  await test('RSWOP parses: CMYK printer, Lab PCS, both pipelines', () => {
    assert(profile.colorSpace === 'CMYK' && profile.deviceClass === 'prtr', `space/class ${profile.colorSpace}/${profile.deviceClass}`);
    assert(profile.a2b.size > 0 && profile.b2a.size > 0, 'pipelines');
    assert(!!profile.white, 'media white read');
    assert(listCmykProfiles().some((p) => /rswop/i.test(p.name)), 'listed by discovery');
  });

  await test('ink directions: black→K, white→~no ink, red→M+Y, primary pixel', () => {
    const black = rgbToInks(profile, 0, 0, 0);
    assert(black[3] > 90, `black K ${black[3]}`);
    assert(black[0] < 10 && black[1] < 10, `black CM ${black[0]},${black[1]}`);
    const white = rgbToInks(profile, 255, 255, 255);
    assert(Math.max(...white) < 8, `white inks ${white.map((v) => v.toFixed(1)).join(',')}`);
    const red = rgbToInks(profile, 255, 0, 0);
    assert(red[1] > 85 && red[2] > 80, `red M/Y ${red[1].toFixed(1)},${red[2].toFixed(1)}`);
    assert(red[0] < 10, `red C ${red[0]}`);
    const cyanPx = rgbToInks(profile, 0, 255, 255);
    assert(cyanPx[0] > 70, `cyan C ${cyanPx[0]}`);
  });

  await test('inks→rgb: paper white shows white, K100 is dark neutral, C100 is cyan', () => {
    const [r, g, b] = inksToRgb(profile, 0, 0, 0, 0);
    assert(r > 245 && g > 245 && b > 240, `paper white ${r},${g},${b}`);
    const [kr, kg, kb] = inksToRgb(profile, 0, 0, 0, 100);
    assert(kr < 60 && Math.abs(kr - kb) < 12, `K100 ${kr},${kg},${kb}`);
    const [cr, cg, cb] = inksToRgb(profile, 100, 0, 0, 0);
    assert(cr < 40 && cb > 150 && cb > cg, `C100 ${cr},${cg},${cb}`);
  });

  await test('proof lookups: white round-trips, neon green marks out of gamut', () => {
    const luts = buildProofLookups(profile);
    const white = proofLookup(luts.proof, 255, 255, 255);
    assert(Math.min(...white) > 235, `proof white ${white.map((v) => v.toFixed(0)).join(',')}`);
    const neon = proofLookup(luts.marked, 0, 255, 30);
    assert(neon[0] === 128 && neon[1] === 128 && neon[2] === 128, `neon marked gray: ${neon}`);
    const paperish = proofLookup(luts.marked, 255, 255, 255);
    assert(paperish[0] === 255, 'paper white not marked (round-trips)');
  });

  await test('CMYK TIFF: header structure and ink layout', async () => {
    const TMP = join(tmpdir(), `compo-cmyk-test-${Date.now()}`);
    mkdirSync(join(TMP, 'proj', 'images'), { recursive: true });
    writeFileSync(join(TMP, 'proj', 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 3, canvas: { width: 8, height: 4 }, layers: [],
    }));
    const cv = createCanvas(8, 4);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 4, 4);
    ctx.fillStyle = '#fff';
    ctx.fillRect(4, 0, 4, 4);
    writeFileSync(join(TMP, 'half.png'), await cv.encode('png'));
    await applyOps(join(TMP, 'proj'), [
      { op: 'addLayer', layer: { id: 'half', kind: 'image' }, imageSource: join(TMP, 'half.png') },
    ]);
    const { bytes, inks } = await renderProjectCmyk(loadProject(join(TMP, 'proj')), 'RSWOP');
    assert(bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42, 'II\\* magic');
    assert(bytes.length === inks.length + 8 + 2 + 11 * 12 + 4 + 8, 'layout size');
    // left half black → heavy K; right half white → light inks
    const kLeft = inks[(1 * 8 + 1) * 4 + 3];
    const kRight = inks[(1 * 8 + 6) * 4 + 3];
    assert(kLeft > 200, `black-side K ${kLeft}`);
    assert(kRight < 30, `white-side K ${kRight}`);
    void loadImage; // keep the import honest (no PNG decode needed here)
    rmSync(TMP, { recursive: true, force: true });
  });
} else {
  console.log('  --  RSWOP.icm not present on this machine; real-profile tests skipped');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
