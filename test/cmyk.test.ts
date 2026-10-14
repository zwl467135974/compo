/**
 * CMYK — the ICC lut16 pipeline (against a hand-built synthetic profile),
 * the real-profile transforms (Windows' bundled SWOP, when present), proof
 * lookups and CMYK TIFF export. Run: npx tsx test/cmyk.test.ts
 */
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseIcc, lut16Apply, labToLut16, lut16ToLab, type IccLut16 } from '../src/icc.js';
import { loadCmykProfile, listCmykProfiles } from '../src/cmyk-node.js';
import { rgbToInks, inksToRgb, buildProofLookups, proofLookup } from '../src/cmyk.js';
import { iccApply } from '../src/icc.js';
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
    kind: 'mft2',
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

/* ---- ICC v4 mAB / mBA pipelines (synthetic profile: no installed
 * profile on a stock machine uses them) ---- */

/** One 'curv' tag: the identity (count 0) or a gamma (count 1). */
function curvTag(gamma?: number): number[] {
  const out = [0x63, 0x75, 0x72, 0x76, 0, 0, 0, 0, 0, 0, 0, gamma === undefined ? 0 : 1];
  if (gamma !== undefined) out.push((gamma * 256) >> 8, Math.round(gamma * 256) & 255);
  return out;
}

/** A CLUT element: per-axis grid points, precision, samples. */
function clutElement(grid: number[], precision: number, samples: number[]): number[] {
  const out = [...grid];
  while (out.length % 4 !== 0) out.push(0);
  out.push(precision, 0, 0, 0);
  for (const s of samples) {
    const max = precision === 1 ? 255 : 65535;
    const v = Math.round(Math.min(max, Math.max(0, s * max)));
    if (precision === 1) out.push(v & 255);
    else out.push((v >> 8) & 255, v & 255);
  }
  return out;
}

/** An mAB/mBA tag body around its elements. */
function mabTag(kind: 'mAB ' | 'mBA ', inCh: number, outCh: number,
                elements: { b?: number[][]; matrix?: number[]; m?: number[][]; clut?: number[]; a?: number[][] }): number[] {
  const head = [...kind].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0, inCh, outCh]);
  let body: number[] = [];
  const offsets: Record<string, number> = {};
  const place = (key: 'b' | 'matrix' | 'm' | 'clut' | 'a', bytes: number[][] | number[] | undefined): void => {
    if (!bytes) { offsets[key] = 0; return; }
    offsets[key] = 30 + body.length;
    const flat = (bytes as number[][]).flat?.() ?? bytes;
    body = body.concat(flat as number[]);
  };
  place('b', elements.b);
  place('matrix', elements.matrix);
  place('m', elements.m);
  place('clut', elements.clut);
  place('a', elements.a);
  const o = [offsets.b, offsets.matrix, offsets.m, offsets.clut, offsets.a].flatMap((v) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  return head.concat(o, body);
}

/** A minimal v4 CMYK/Lab profile with the given A2B0/B2A0 tags. */
function v4Profile(a2b: number[], b2a: number[]): Uint8Array {
  const header = new Uint8Array(128);
  header[8] = 4;
  header.set([0x70, 0x72, 0x74, 0x72], 12); // prtr
  header.set([0x43, 0x4d, 0x59, 0x4b], 16); // CMYK
  header.set([0x4c, 0x61, 0x62, 0x20], 20); // Lab
  header.set([0x61, 0x63, 0x73, 0x70], 36); // acsp
  let at = 132 + 2 * 12;
  const a2bAt = at; at += a2b.length;
  const b2aAt = at; at += b2a.length;
  const out = new Uint8Array(at);
  out.set(header);
  out.set([0, 0, 0, 2], 128); // 2 tags
  out.set([0x41, 0x32, 0x42, 0x30], 132); // A2B0
  out.set([a2bAt >>> 24, (a2bAt >> 16) & 255, (a2bAt >> 8) & 255, a2bAt & 255], 136);
  out.set([a2b.length >>> 24, (a2b.length >> 16) & 255, (a2b.length >> 8) & 255, a2b.length & 255], 140);
  out.set([0x42, 0x32, 0x41, 0x30], 144); // B2A0
  out.set([b2aAt >>> 24, (b2aAt >> 16) & 255, (b2aAt >> 8) & 255, b2aAt & 255], 148);
  out.set([b2a.length >>> 24, (b2a.length >> 16) & 255, (b2a.length >> 8) & 255, b2a.length & 255], 152);
  out.set(a2b, a2bAt);
  out.set(b2a, b2aAt);
  return out;
}

await test('mAB/mBA parse: curves, matrix, clut offsets all resolve', () => {
  // A2B0: CMYK(4)→Lab(3) — gamma A curves, 2³·2 clut (precision 1), matrix, para-free B identity
  const a2b = mabTag('mAB ', 4, 3, {
    a: [curvTag(1), curvTag(1), curvTag(1), curvTag(1)],
    clut: clutElement([2, 2, 2, 2], 1, [
      0.1, 0.2, 0.3, 0.1, 0.2, 0.3, 0.1, 0.2, 0.3, 0.1, 0.2, 0.3,
      0.9, 0.8, 0.7, 0.9, 0.8, 0.7, 0.9, 0.8, 0.7, 0.9, 0.8, 0.7,
      0.4, 0.5, 0.6, 0.4, 0.5, 0.6, 0.4, 0.5, 0.6, 0.4, 0.5, 0.6,
      0.1, 0.9, 0.5, 0.1, 0.9, 0.5, 0.1, 0.9, 0.5, 0.1, 0.9, 0.5,
    ]),
    b: [curvTag(), curvTag(), curvTag()],
  });
  // B2A0: Lab(3)→CMYK(4) — B identity curves, 2³ clut (precision 2), A identity
  const corners = 8 * 4;
  const samples: number[] = [];
  for (let i = 0; i < corners; i++) samples.push((i + 1) / (corners + 1));
  const b2a = mabTag('mBA ', 3, 4, {
    b: [curvTag(), curvTag(), curvTag()],
    clut: clutElement([2, 2, 2], 2, samples),
    a: [curvTag(), curvTag(), curvTag(), curvTag()],
  });
  const profile = parseIcc(v4Profile(a2b, b2a));
  assert(profile.version === 4 && profile.colorSpace === 'CMYK', 'header fields');
  const fwd = profile.a2b.get(0)!;
  const rev = profile.b2a.get(0)!;
  assert(fwd.kind === 'mAB' && rev.kind === 'mBA', `kinds ${fwd.kind}/${rev.kind}`);
  if (fwd.kind !== 'mAB' || rev.kind !== 'mBA') return;
  assert(fwd.aCurves?.length === 4 && fwd.aCurves[0].kind === 'gamma', 'A curves parsed');
  assert(fwd.clut?.precision === 1 && fwd.clut.grid.length === 4, 'clut parsed');
  // B2A lattice corners come through exactly: [0,0,0] → first cell
  const corner = iccApply(rev, [0, 0, 0]);
  assert(Math.abs(corner[0] - samples[0]) < 1e-3 && Math.abs(corner[3] - samples[3]) < 1e-3,
    `corner ${corner.slice(0, 4)} vs ${samples.slice(0, 4)}`);
  // the cube center is the mean of all corners
  const center = iccApply(rev, [0.5, 0.5, 0.5]);
  const meanCh0 = samples.filter((_, i) => i % 4 === 0).reduce((a, b2) => a + b2, 0) / (corners / 4);
  assert(Math.abs(center[0] - meanCh0) < 1e-3, `center ${center[0]} vs mean ${meanCh0}`);
  // A2B: white CMYK ([0,0,0,0] — no ink) lands on the clut's low corner
  const white = iccApply(fwd, [0, 0, 0, 0]);
  assert(Math.abs(white[0] - 0.1) < 1e-2 && Math.abs(white[2] - 0.3) < 1e-2, `a2b corner ${white}`);
});

await test('mAB matrix and parametric curves apply in pipeline order', () => {
  // 3→3 mAB with a constant-shift matrix and para type-0 (g=1, identity) B curves
  const matrix = [
    1, 0, 0, 0.1,
    0, 1, 0, -0.05,
    0, 0, 1, 0,
  ].flatMap((v) => {
    const x = Math.round(v * 65536);
    return [(x >> 24) & 255, (x >> 16) & 255, (x >> 8) & 255, x & 255];
  });
  // 'para', reserved, fn=0 (u16 at 8) + reserved (10), then g=1.0 s15.16 at 12
  const g1 = [0x00, 0x01, 0x00, 0x00];
  const para0 = [0x70, 0x61, 0x72, 0x61, 0, 0, 0, 0, 0, 0, 0, 0, ...g1];
  const mab = mabTag('mAB ', 3, 3, {
    matrix,
    b: [para0, para0, para0],
  });
  const profile = parseIcc(v4Profile(mab, mab));
  const t = profile.a2b.get(0)!;
  assert(t.kind === 'mAB' && t.matrix?.length === 12 && t.bCurves?.[0].kind === 'para', 'elements parsed');
  const out = iccApply(t, [0.5, 0.2, 0.9]);
  assert(Math.abs(out[0] - 0.6) < 1e-3 && Math.abs(out[1] - 0.15) < 1e-3 && Math.abs(out[2] - 0.9) < 1e-3,
    `matrix+offset through identity para: ${out}`);
});

console.log(`\n${passed} passed, ${failed} failed`);

/* ---- CMYK JPEG (Adobe APP14, transform 0) + print PDF ---- */

await test('CMYK JPEG: Adobe markers, and Skia decodes the inks back to color', async () => {
  const { encodeCmykJpeg } = await import('../src/jpeg.js');
  const W = 64, H = 64;
  const inks = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (x < 16) inks[i + 3] = 255;                             // K black
      else if (x < 32) inks[i] = 255;                            // C cyan
      else if (x < 48) { inks[i + 1] = 255; inks[i + 2] = 255; } // M+Y red
      // else paper (no ink)
    }
  }
  const jpg = encodeCmykJpeg(inks, W, H, 95);
  assert(jpg[0] === 0xff && jpg[1] === 0xd8 && jpg[jpg.length - 2] === 0xff && jpg[jpg.length - 1] === 0xd9, 'SOI/EOI');
  const adobeAt = Buffer.from(jpg).indexOf(Buffer.from('Adobe'));
  assert(adobeAt > 0 && jpg[adobeAt + 7] === 0, `Adobe APP14 transform ${jpg[adobeAt + 7]}`);
  const sof = Buffer.from(jpg).indexOf(Buffer.from([0xff, 0xc0]));
  assert(sof > 0 && jpg[sof + 9] === 4, `SOF0 components ${jpg[sof + 9]}`);
  // decode through Skia: it must come back as color, not raw components
  const img = await loadImage(Buffer.from(jpg));
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;
  const px = (x: number, y: number): number[] => [d[(y * W + x) * 4], d[(y * W + x) * 4 + 1], d[(y * W + x) * 4 + 2]];
  const near = (a: number[], b: number[], tol: number): boolean => a.every((v, i) => Math.abs(v - b[i]) <= tol);
  assert(near(px(8, 32), [0, 0, 0], 12), `K black → ${px(8, 32)}`);
  assert(near(px(24, 32), [0, 255, 255], 12), `C cyan → ${px(24, 32)}`);
  assert(near(px(40, 32), [255, 0, 0], 12), `M+Y red → ${px(40, 32)}`);
  assert(near(px(56, 32), [255, 255, 255], 8), `paper white → ${px(56, 32)}`);
});

if (RSWOP) {
  await test('render --cmyk-jpeg and the print PDF: structure and roundtrip color', async () => {
    const TMP2 = join(tmpdir(), `compo-cmykjpeg-test-${Date.now()}`);
    mkdirSync(join(TMP2, 'proj', 'images'), { recursive: true });
    writeFileSync(join(TMP2, 'proj', 'manifest.json'), JSON.stringify({
      format: 'compo-project', version: 3, canvas: { width: 8, height: 4 }, layers: [],
    }));
    const cv = createCanvas(8, 4);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 4, 4);
    ctx.fillStyle = '#fff';
    ctx.fillRect(4, 0, 4, 4);
    writeFileSync(join(TMP2, 'half.png'), await cv.encode('png'));
    await applyOps(join(TMP2, 'proj'), [
      { op: 'addLayer', layer: { id: 'half', kind: 'image' }, imageSource: join(TMP2, 'half.png') },
    ]);
    const { renderProjectCmykJpeg, renderProjectPdfCmyk, separateCmykInks } = await import('../src/render.js');
    const { inksToRgb } = await import('../src/cmyk.js');
    const { loadCmykProfile } = await import('../src/cmyk-node.js');
    const { profile } = loadCmykProfile('RSWOP');
    const proj = loadProject(join(TMP2, 'proj'));
    // the baseline is what the actual separated inks print as — white is not
    // zero ink through SWOP
    const { inks, w, h } = await separateCmykInks(proj, 'RSWOP');
    const { bytes } = await renderProjectCmykJpeg(proj, 'RSWOP', 95);
    const img = await loadImage(bytes);
    const cv2 = createCanvas(img.width, img.height);
    const ctx2 = cv2.getContext('2d');
    ctx2.drawImage(img, 0, 0);
    const d = ctx2.getImageData(0, 0, cv2.width, cv2.height).data;
    assert(cv2.width === w && cv2.height === h, 'decode size');
    let worst = 0, sum = 0, n = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        // what a reader shows: the naive CMYK→RGB every decoder applies
        // (Skia/libjpeg) — the profile's own print color is the soft proof's
        // job, not the JPEG's
        for (let c = 0; c < 3; c++) {
          const expected = Math.round((255 - inks[i + c]) * (255 - inks[i + 3]) / 255);
          const err = Math.abs(d[i + c] - expected);
          worst = Math.max(worst, err);
          sum += err;
          n++;
        }
      }
    }
    assert(worst < 20 && sum / n < 6, `jpeg roundtrip worst ${worst}, mean ${sum / n}`);
    const pdf = (await renderProjectPdfCmyk(proj, 'RSWOP', 95)).bytes;
    const text = pdf.subarray(0, 4096).toString('latin1');
    assert(text.startsWith('%PDF-1.4'), 'PDF header');
    assert(text.includes('/DeviceCMYK') && text.includes('/DCTDecode'), 'CMYK DCT image object');
    assert(text.includes('/MediaBox[0 0 8 4]'), 'page at pixel size');
    const jpegAt = pdf.indexOf(Buffer.from([0xff, 0xd8]));
    assert(jpegAt > 0 && pdf.indexOf(Buffer.from('Adobe'), jpegAt) > 0, 'embedded Adobe JPEG');
    rmSync(TMP2, { recursive: true, force: true });
  });
}
process.exit(failed ? 1 : 0);
