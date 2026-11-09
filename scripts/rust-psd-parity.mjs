/**
 * rust-psd-parity — the R5 gate. ag-psd's WRITER authors feature PSDs (the
 * same fixture mechanism test/psd-import.test.ts uses), then the SAME bytes
 * import through the TS engine (src/psd.ts convertPsd) and the Rust engine
 * (compo-rs psd-import). Manifests must match semantically and every layer
 * PNG must match pixel for pixel — the TS import is the 222/258 reference,
 * so byte-parity here carries the corpus score by construction.
 *
 * Run: node scripts/rust-psd-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { inflateSync } from 'node:zlib';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}

const px = (size) => { const c = createCanvas(size, size); const x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, size, size); return c; };
const solid = (color, size = 24) => { const c = createCanvas(size, size); const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, size, size); return c; };
const maskOf = (fill, size = 24) => { const c = createCanvas(size, size); const x = c.getContext('2d'); x.fillStyle = fill; x.fillRect(0, 0, size, size); return c; };

const gradientPhoto = (size) => { const c = createCanvas(size, size); const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, size, size); g.addColorStop(0, '#204060'); g.addColorStop(0.5, '#e0c080'); g.addColorStop(1, '#301010'); x.fillStyle = g; x.fillRect(0, 0, size, size); return c; };
const FIXTURES = {
  // the REAL PS-authored spot-channel instrument — not authorable by
  // ag-psd's writer (5 channels); materials-policy: private repo
  'spot-instrument': { real: join(repo, 'materials', 'spot-channels', 'spot-probe.psd') },
  'warp-instrument': { real: join(repo, 'materials', 'smart-objects-rich', 'smart-probe-cylinder.psd') },
  basic: {
    psd: {
      width: 48, height: 40,
      children: [
        { name: 'bg', canvas: solid('#204060', 48) },
        { name: 'mid', canvas: solid('#ff8800'), opacity: 0.75, blendMode: 'multiply', topLeft: { x: 8, y: 6 } },
        { name: 'top', canvas: solid('#00cc44', 20), topLeft: { x: 20, y: 12 }, hidden: false },
      ],
    },
  },
  'hidden+opacity': {
    psd: {
      width: 32, height: 32,
      children: [
        { name: 'a', canvas: solid('#111111', 32) },
        { name: 'b', canvas: solid('#222222', 32), hidden: true },
        { name: 'c', canvas: solid('#333333', 32), opacity: 0.4 },
      ],
    },
  },
  masks: {
    psd: {
      width: 40, height: 40,
      children: [
        { name: 'm', canvas: solid('#6060c0', 40), mask: { canvas: maskOf('#ffffff', 40), defaultColor: 255, top: 0, left: 0, bottom: 40, right: 40 } },
      ],
    },
  },
  groups: {
    psd: {
      width: 48, height: 48,
      children: [
        { name: 'base', canvas: solid('#0a0a0a', 48) },
        { name: 'grp', opened: true, blendMode: 'pass through', children: [
          { name: 'in1', canvas: solid('#cc0000', 30) },
          { name: 'in2', canvas: solid('#003399', 30), blendMode: 'screen', topLeft: { x: 10, y: 10 } },
        ]},
      ],
    },
  },
  clipping: {
    psd: {
      width: 48, height: 48,
      children: [
        { name: 'base', canvas: solid('#334455', 40), topLeft: { x: 4, y: 4 } },
        { name: 'clipped', canvas: solid('#ffee00', 48), clipped: true },
      ],
    },
  },
  adjustments: {
    psd: {
      width: 24, height: 24,
      children: [
        { name: 'img', canvas: solid('#884422', 24) },
        { name: 'lev', adjustment: { type: 'levels', rgb: { shadowInput: 12, highlightInput: 240, shadowOutput: 4, highlightOutput: 246, midtoneInput: 1.15 } } },
        { name: 'bri', adjustment: { type: 'brightness/contrast', brightness: 18, contrast: -8, useLegacy: true } },
        { name: 'pos', adjustment: { type: 'posterize', levels: 5 } },
        { name: 'thr', adjustment: { type: 'threshold', level: 120 } },
        { name: 'inv', adjustment: { type: 'invert' } },
      ],
    },
  },
  effects: {
    psd: {
      width: 48, height: 48,
      children: [
        { name: 'bg', canvas: solid('#f0f0f0', 48) },
        { name: 'fx', canvas: solid('#2255aa', 24), topLeft: { x: 12, y: 12 }, effects: {
          dropShadow: [{ enabled: true, size: { value: 6, units: 'Pixels' }, distance: { value: 5, units: 'Pixels' }, angle: 135, color: { r: 20, g: 20, b: 20 }, opacity: 0.7 }],
          bevel: { enabled: true, size: { value: 4, units: 'Pixels' }, angle: 120, strength: 0.5, style: 'inner bevel',
            highlightColor: { r: 255, g: 255, b: 255 }, shadowColor: { r: 0, g: 0, b: 0 } },
        }},
      ],
    },
  },
  text: {
    psd: {
      width: 64, height: 32,
      children: [
        { name: 'bg', canvas: solid('#ffffff', 64) },
        { name: 'hello', text: { transform: [1, 0, 0, 1, 0, 0], left: 4, top: 4, right: 40, bottom: 16,
          text: 'Hello', style: { font: { name: 'Arial' }, fontSize: 18, fillColor: { r: 200, g: 30, b: 60 } } } },
      ],
    },
  },
  'gray-16': {
    psd: { width: 20, height: 20, children: [{ name: 'g', canvas: solid('#909090', 20) }], colorMode: 1, bitsPerChannel: 8 },
  },
  psb: {
    psb: true,
    psd: { width: 24, height: 24, children: [{ name: 'p', canvas: solid('#11aa77', 24) }] },
  },
  'adjustments-wide': {
    psd: {
      width: 64, height: 64,
      children: [
        { name: 'g', canvas: gradientPhoto(64), fillOpacity: 0.8 },
        { name: 'hs', adjustment: { type: 'hue/saturation', master: { a: 0, b: 0, c: 0, d: 0, hue: 30, saturation: 25, lightness: -10 } } },
        { name: 'cb', adjustment: { type: 'color balance', shadows: { cyanRed: -20, magentaGreen: 10, yellowBlue: 5 }, midtones: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 }, highlights: { cyanRed: 10, magentaGreen: 0, yellowBlue: -5 }, preserveLuminosity: true } },
        { name: 'cm', adjustment: { type: 'channel mixer', monochrome: false, red: { red: 120, green: 10, blue: 0, constant: 5 }, green: { red: 0, green: 100, blue: 0, constant: 0 }, blue: { red: 0, green: 0, blue: 90, constant: 0 }, gray: { red: 0, green: 0, blue: 0, constant: 0 } } },
        { name: 'vi', adjustment: { type: 'vibrance', vibrance: 35, saturation: 10 } },
        { name: 'ex', adjustment: { type: 'exposure', exposure: 0.8, offset: 0.02, gamma: 0.95 } },
        { name: 'gm', adjustment: { type: 'gradient map', colorStops: [ { location: 0, color: { r: 10, g: 20, b: 30 }, midpoint: 0.5 }, { location: 1, color: { r: 240, g: 230, b: 200 }, midpoint: 0.5 } ], smoothness: 1 } },
        { name: 'bw', adjustment: { type: 'black & white', reds: 45, yellows: 55, greens: 35, cyans: 20, blues: 25, magentas: 30, useTint: true, tintColor: { r: 240, g: 200, b: 160 } } },
        { name: 'sc', adjustment: { type: 'selective color', mode: 'relative', reds: { c: -15, m: 10, y: 0, k: 5 }, yellows: { c: 0, m: 0, y: 0, k: 0 }, greens: { c: 0, m: 0, y: 0, k: 0 }, cyans: { c: 0, m: 0, y: 0, k: 0 }, blues: { c: 0, m: 0, y: 0, k: 0 }, magentas: { c: 0, m: 0, y: 0, k: 0 }, whites: { c: 0, m: 0, y: 0, k: 0 }, neutrals: { c: 0, m: 0, y: 0, k: 0 }, blacks: { c: 10, m: 0, y: 0, k: 0 } } },
      ],
    },
  },
  'rle-300': {
    psd: {
      width: 300, height: 200,
      children: [
        { name: 'photo', canvas: gradientPhoto(300) },
        { name: 'over', canvas: solid('#aa33cc', 200), topLeft: { x: 50, y: 20 }, opacity: 0.6, blendMode: 'overlay' },
      ],
    },
  },
};

// ---------------------------------------------------------- TS convert
const tsHarness = `
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { initializeCanvas, readPsd } = require('ag-psd');
initializeCanvas((w, h) => createCanvas(w, h));
const fs = require('fs');
const { convertPsd } = require(process.argv[2]); // tsx compiles src/psd.ts on import
(async () => {
  const inPath = process.argv[3];
  const outDir = process.argv[4];
  const buf = fs.readFileSync(inPath);
  const psd = readPsd(buf, { skipThumbnail: true, skipCompositeImageData: false, skipLinkedFilesData: true });
  const toPng = (cv) => cv.toDataURL('image/png');
  const rasterOf = (layer) => layer.canvas ? { dataUrl: toPng(layer.canvas), width: layer.canvas.width, height: layer.canvas.height, maskDataUrl: layer.mask?.canvas ? toPng(layer.mask.canvas) : undefined } : null;
  const shapeRasterOf = (shape, w, h) => {
    const cv = createCanvas(w, h); const x = cv.getContext('2d');
    x.fillStyle = 'rgb(' + shape.color.join(',') + ')';
    x.fillRect(shape.x0, shape.y0, shape.x1 - shape.x0, shape.y1 - shape.y0);
    return toPng(cv);
  };
  const maskOf = (layer) => layer.mask?.canvas ? toPng(layer.mask.canvas) : null;
  const assetOf = (rgba, w, h) => {
    const cv = createCanvas(w, h); const x = cv.getContext('2d');
    const id = x.createImageData(w, h); id.data.set(rgba); x.putImageData(id, 0, 0);
    return toPng(cv);
  };
  const spotGrayOf = (plane, w, h) => {
    const cv = createCanvas(w, h); const x = cv.getContext('2d');
    const id = x.createImageData(w, h);
    for (let p = 0; p < w * h; p++) {
      const g = Math.max(0, Math.min(255, Math.round(plane[p] * 255)));
      id.data[p * 4] = g; id.data[p * 4 + 1] = g; id.data[p * 4 + 2] = g; id.data[p * 4 + 3] = 255;
    }
    x.putImageData(id, 0, 0);
    return toPng(cv);
  };
  const { manifest, layerAssets, spotAssets } = await convertPsd(psd, 'fixture.psd', rasterOf, shapeRasterOf, maskOf, assetOf, buf, spotGrayOf);
  fs.writeFileSync(outDir + '/manifest.json', JSON.stringify(manifest, null, 2) + '\\n');
  for (let si = 0; si < spotAssets.length; si++) {
    const img = await loadImage(spotAssets[si].dataUrl);
    const cv = createCanvas(img.width, img.height);
    cv.getContext('2d').drawImage(img, 0, 0);
    fs.writeFileSync(outDir + '/images/spot-' + (si + 1) + '.png', cv.toBuffer('image/png'));
  }
  for (const a of layerAssets) {
    for (const [k, suffix] of [['dataUrl', ''], ['maskDataUrl', '.mask']]) {
      const url = a[k];
      if (!url) continue;
      const img = await loadImage(url);
      const cv = createCanvas(img.width, img.height);
      cv.getContext('2d').drawImage(img, 0, 0);
      fs.writeFileSync(outDir + '/images/' + a.id + suffix + '.png', cv.toBuffer('image/png'));
    }
  }
  console.log('ts ok');
})().catch((e) => { console.error(e); process.exit(1); });
`;
writeFileSync(join(repo, '.probe', '.psd-ts-harness.cjs'), tsHarness);

function decodePngRaw(buf) {
  let off = 8, w = 0, h = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IHDR') {
      w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12);
      if (buf[off + 16] !== 8 || buf[off + 17] !== 6) throw new Error(`IHDR ${buf[off + 16]}/${buf[off + 17]}`);
    }
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * 4, bpp = 4;
  const px = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const A = i >= bpp ? line[i - bpp] : 0, B = prev[i], C = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += A; else if (f === 2) v += B; else if (f === 3) v += (A + B) >> 1;
      else if (f === 4) { const p = A + B - C; const pa = Math.abs(p - A), pb = Math.abs(p - B), pc = Math.abs(p - C); v += pa <= pb && pa <= pc ? A : pb <= pc ? B : C; }
      else if (f !== 0) throw new Error(`filter ${f}`);
      line[i] = v & 255;
    }
    line.copy(px, y * stride);
    prev = line;
  }
  return { w, h, px };
}

const T = process.env.KEEP === '1' ? join(repo, '.probe', 'psd-gate') : mkdtempSync(join(tmpdir(), 'compo-psd-'));
let pass = true;
try {
  let fixtureIndex = 0;
  for (const [name, spec] of Object.entries(FIXTURES)) {
    fixtureIndex++;
    // author the fixture with ag-psd's writer
    const { initializeCanvas, writePsd } = await import('ag-psd');
    initializeCanvas((w, h) => createCanvas(w, h));
    let inPath;
    if (spec.real) {
      inPath = spec.real;
    } else {
      const bytes = Buffer.from(writePsd(spec.psd, { generateThumbnail: false, psb: spec.psb === true }));
      inPath = join(T, name + '.psd');
      writeFileSync(inPath, bytes);
    }

    const tsDir = join(T, name + '-ts');
    const rsDir = join(T, name + '-rs');
    mkdirSync(join(tsDir, 'images'), { recursive: true });
    mkdirSync(join(rsDir, 'images'), { recursive: true });

    const tsx = spawnSync(process.execPath, [join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(repo, '.probe', '.psd-ts-harness.cjs'), join(repo, 'src', 'psd.ts'), inPath, tsDir], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (tsx.status !== 0) {
      console.error(`FAIL  ${name}: ts harness — ${(tsx.stderr || tsx.stdout).split('\n').slice(-3).join(' | ')}`);
      pass = false;
      continue;
    }
    const rs = spawnSync(RUST, ['psd-import', inPath, rsDir], { encoding: 'utf8' });
    if (rs.status !== 0) {
      console.error(`FAIL  ${name}: rust import — ${(rs.stderr || rs.stdout).split('\n').slice(-2).join(' | ')}`);
      pass = false;
      continue;
    }

    // manifest semantic equality
    const ma = JSON.parse(readFileSync(join(tsDir, 'manifest.json'), 'utf8'));
    const mb = JSON.parse(readFileSync(join(rsDir, 'manifest.json'), 'utf8'));
    const maC = JSON.stringify(ma.layers.map((l) => ({ ...l, id: l.id.replace(/\d+/, '#') })));
    const mbC = JSON.stringify(mb.layers.map((l) => ({ ...l, id: l.id.replace(/\d+/, '#') })));
    if (maC !== mbC) {
      console.error(`FAIL  ${name}: manifests differ`);
      console.error('  ts:', maC.slice(0, 500));
      console.error('  rs:', mbC.slice(0, 500));
      pass = false;
      continue;
    }
    // spot channels: semantic equality (names + files)
    const scA = JSON.stringify(ma.spotChannels ?? null);
    const scB = JSON.stringify(mb.spotChannels ?? null);
    if (scA !== scB) {
      console.error(`FAIL  ${name}: spotChannels differ: ${scA} vs ${scB}`);
      pass = false;
      continue;
    }
    // canvas equality
    if (JSON.stringify(ma.canvas) !== JSON.stringify(mb.canvas)) {
      console.error(`FAIL  ${name}: canvas differs ${JSON.stringify(ma.canvas)} vs ${JSON.stringify(mb.canvas)}`);
      pass = false;
      continue;
    }
    // pixel parity on every layer file
    const files = readdirSync(join(tsDir, 'images')).sort();
    let diffs = 0;
    let maxDelta = 0;
    for (const f of files) {
      const pa = decodePngRaw(readFileSync(join(tsDir, 'images', f)));
      const rp = join(rsDir, 'images', f);
      if (!existsSync(rp)) { console.error(`FAIL  ${name}: images/${f} missing on the rust side`); diffs++; continue; }
      const pb = decodePngRaw(readFileSync(rp));
      if (pa.w !== pb.w || pa.h !== pb.h) { console.error(`FAIL  ${name}: images/${f} size ${pa.w}x${pa.h} vs ${pb.w}x${pb.h}`); diffs++; continue; }
      for (let i = 0; i < pa.px.length; i++) {
        const d = Math.abs(pa.px[i] - pb.px[i]);
        if (d > maxDelta) maxDelta = d;
        if (d > 0) { diffs++; break; }
      }
    }
    if (diffs === 0) console.log(`  ok  ${name}: manifest equal, ${files.length} PNGs 0 delta`);
    else { console.error(`  ~~  ${name}: ${diffs} file diffs, max ${maxDelta}/255`); pass = false; }
  }
} finally {
  if (process.env.KEEP !== '1') rmSync(T, { recursive: true, force: true });
}
console.log(pass ? '\npsd parity gate: PASS' : '\npsd parity gate: FAIL');
process.exit(pass ? 0 : 1);
