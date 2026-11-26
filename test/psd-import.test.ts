/**
 * PSD import round-trip: ag-psd WRITES a fixture PSD (via napi canvases),
 * the converter reads it back into a .compo manifest, and the engine renders
 * it — asserting layer structure, offsets, blend mapping, mask import and
 * final pixels. Run: npx tsx test/psd-import.test.ts
 */
import { createCanvas } from '@napi-rs/canvas';
import { initializeCanvas, writePsd } from 'ag-psd';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parsePsd, convertPsd } from '../src/psd.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';

initializeCanvas((w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement);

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
const approx = (a: number, b: number, tol = 3) => Math.abs(a - b) <= tol;

await test('psd: a JPEG-embedded smart original stages byte-exact with its own mime', async () => {
  // the real-PS instrument for this leg (materials smart-probe-jpg.psd) came
  // back flattened — the place-route identity loss this PS build is known
  // for — so the acceptance rides an owned lnk2+SoLd round-trip until the
  // convert-route instrument re-lands. writePsd emits lnk2/liFD + SoLd for
  // a layer with placedLayer + a linkedFiles entry.
  const src = createCanvas(64, 48);
  const sctx = src.getContext('2d');
  const sid = sctx.createImageData(64, 48);
  for (let i = 0; i < sid.data.length; i += 4) {
    sid.data[i] = 200; sid.data[i + 1] = 40; sid.data[i + 2] = 30; sid.data[i + 3] = 255;
  }
  sctx.putImageData(sid as never, 0, 0);
  const jpeg = await src.encode('jpeg', 90);
  const placedBytes = writePsd({
    width: 64, height: 48,
    children: [
      { name: 'placed', canvas: src, topLeft: { x: 0, y: 0 },
        placedLayer: { id: '20953ddb-9391-11ec-b4f1-c15674f50bc4', type: 'raster',
          transform: [16, 0, 0, 16, 0, 0, 0, 0], width: 64, height: 48,
          boundTop: 0, boundLeft: 0, boundRight: 64, boundBottom: 48 } },
    ],
    linkedFiles: [{ id: '20953ddb-9391-11ec-b4f1-c15674f50bc4', name: 'original.jpg', type: 'jpeg', data: new Uint8Array(jpeg) }],
  } as never);
  assert(Buffer.from(placedBytes).includes('lnk2'), 'the written fixture carries lnk2');
  const parsed = parsePsd(placedBytes);
  const embedded = (parsed.linkedFiles ?? [])[0];
  assert(embedded?.data?.length, `the written linked original parses back (${(parsed.linkedFiles ?? []).length})`);
  const { manifest, layerAssets } = await convertPsd(parsed, 'jpg-linked.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    return {
      dataUrl: cv.toDataURL('image/png'),
      width: cv.width,
      height: cv.height,
      maskDataUrl: undefined,
    };
  });
  const so = manifest.layers.find((l) => l.smartSource !== undefined);
  assert(so, `a layer carries smartSource`);
  assert(so.smartSource === 'images/l1.original.jpg' || so.smartSource!.endsWith('.original.jpg'),
    `smartSource keeps the JPEG ext (${so.smartSource})`);
  const asset = layerAssets.find((a) => a.id.endsWith('.original'));
  assert(asset?.dataUrl, 'the original staged as a dataUrl asset');
  assert(asset.dataUrl.startsWith('data:image/jpeg;base64,'), 'the dataUrl labels the JPEG mime');
  const decoded = Buffer.from(asset.dataUrl.split(',')[1], 'base64');
  assert(decoded.equals(Buffer.from(embedded.data!)), 'the staged bytes equal the embedded original');
});

await test('psd: smart-object import stages the embedded original + smartSource', async () => {
  const { initializeCanvas } = await import('ag-psd');
  initializeCanvas((w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement);
  const raw = readFileSync(resolve('test/fixtures/smart-objects/smartobject-layer.psd'));
  const parsed = parsePsd(new Uint8Array(raw));
  const { manifest, layerAssets, report } = await convertPsd(parsed, 'smartobject-layer.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    return {
      dataUrl: cv.toDataURL('image/png'),
      width: cv.width,
      height: cv.height,
      maskDataUrl: undefined,
    };
  });
  const so = manifest.layers.find((l) => l.smartSource !== undefined);
  assert(so, `a layer carries smartSource (notes: ${report.notes.join(' | ').slice(0, 200)})`);
  assert(so.smartSource!.startsWith('images/'), `smartSource is project-relative (${so.smartSource})`);
  // the staged asset IS the embedded original, byte-exact
  const asset = layerAssets.find((a) => a.id.endsWith('.original'));
  assert(asset?.dataUrl, 'the original staged as a dataUrl asset');
  const embedded = (parsed.linkedFiles ?? [])[0];
  const b64 = asset.dataUrl.split(',')[1];
  const decoded = Buffer.from(b64, 'base64');
  assert(decoded.equals(Buffer.from(embedded.data!)), 'the staged bytes equal the embedded original');
  void manifest;
});

await test('psd: fixture round-trips into a valid v2 project', async () => {
  // fixture: 64×64, blue bg layer + offset red square layer with multiply
  // blend + a white-square-on-black mask on the red layer
  const bg = createCanvas(64, 64);
  const bgx = bg.getContext('2d')!;
  bgx.fillStyle = '#0000ff';
  bgx.fillRect(0, 0, 64, 64);

  const square = createCanvas(64, 64);
  const sx = square.getContext('2d')!;
  sx.fillStyle = '#ff0000';
  sx.fillRect(20, 20, 24, 24);

  const mask = createCanvas(64, 64);
  const mx = mask.getContext('2d')!;
  mx.fillStyle = '#000000';
  mx.fillRect(0, 0, 64, 64);
  mx.fillStyle = '#ffffff';
  mx.fillRect(20, 20, 24, 24); // reveal only the square area

  const psd = {
    width: 64,
    height: 64,
    // ag-psd children are bottom-first — Background below, Square on top
    children: [
      { name: 'Background', blendMode: 'normal', opacity: 255, canvas: bg },
      { name: 'Square', blendMode: 'multiply', opacity: 255, canvas: square, mask: { canvas: mask } },
    ],
  } as never;
  const buffer = writePsd(psd, { generateThumbnail: false, psb: false });

  const parsed = parsePsd(buffer);
  const { manifest, layerAssets, report  } = await convertPsd(parsed, 'fixture.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    const maskCanvas = (layer as unknown as { mask?: { canvas?: HTMLCanvasElement } }).mask?.canvas;
    return {
      dataUrl: cv.toDataURL('image/png'),
      width: cv.width,
      height: cv.height,
      maskDataUrl: maskCanvas ? maskCanvas.toDataURL('image/png') : undefined,
    };
  });

  if (report.layersCreated !== 2) throw new Error(`layersCreated ${report.layersCreated}`);
  if (report.masksImported !== 1) throw new Error(`masksImported ${report.masksImported}`);
  const squareLayer = manifest.layers.find((l) => l.name === 'Square');
  if (!squareLayer?.mask?.file) throw new Error('Square layer must carry a mask');
  if (squareLayer.blendMode !== 'multiply') throw new Error(`blend ${squareLayer.blendMode}`);

  // materialize the project on disk through the normal ops pipeline
  const dir = join('tmp-psd-fixture.compo');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const ops: Op[] = [];
  for (const asset of layerAssets) {
    if (asset.dataUrl) writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
    if (asset.maskDataUrl) {
      writeFileSync(join(dir, `images/${asset.id}.mask.png`), Buffer.from(asset.maskDataUrl.split(',')[1], 'base64'));
    }
  }
  void ops;
  const project = loadProject(dir); // validation passes = structural round-trip
  if (project.manifest.canvas.width !== 64) throw new Error('canvas size');

  // the rendered result: blue bg, red square multiplied over blue → dark
  const probe = await probeProject(dir, { points: [{ x: 32, y: 32 }, { x: 8, y: 8 }, { x: 32, y: 10 }] });
  const [inSquare] = probe.points.slice(0, 1);
  const [bgOnly] = probe.points.slice(1, 2);
  const [maskedOut] = probe.points.slice(2, 3);
  // multiply(red, blue) = (0,0,255×255/255→…) red×blue → (0,0,~255·? ) — red 255,0,0 × blue 0,0,255 = (0,0,0)
  if (!approx(inSquare.r, 0, 12) || !approx(inSquare.b, 0, 12)) {
    throw new Error(`inSquare rgb(${inSquare.r},${inSquare.g},${inSquare.b}) — expected multiply → black`);
  }
  if (!approx(bgOnly.b, 255, 3)) throw new Error(`bgOnly rgb(${bgOnly.r},${bgOnly.g},${bgOnly.b}) — expected blue`);
  // outside the mask reveal, the square's contribution is hidden → blue
  if (!approx(maskedOut.b, 255, 3)) throw new Error(`maskedOut rgb(${maskedOut.r},${maskedOut.g},${maskedOut.b}) — mask must hide the square there`);
});

await test('psd: a solid fill layer with no outline maps to a solid layer — a number, not a PNG', async () => {
  // ag-psd writes vectorFill color layers as real SoCo records — exactly what
  // Photoshop emits for solid fill layers. Its WRITER collapses bounds on
  // canvas-less layers, so patch the layer-record rect back in at its fixed
  // offset (top,left,bottom,right) — the reader honors whatever the file says.
  const psd = {
    width: 32,
    height: 32,
    children: [
      { name: 'Fill', vectorFill: { type: 'color', color: { r: 20, g: 160, b: 40 } } },
    ],
  } as never;
  const buffer = Buffer.from(writePsd(psd, { generateThumbnail: false, psb: false }));
  // walk to the first layer record: header + colormode + resources +
  // layer&mask lens + layer-info len + count → rect (top,left,bottom,right)
  let o = 26;
  o += 4 + buffer.readUInt32BE(o); // color mode data
  o += 4 + buffer.readUInt32BE(o); // image resources
  o += 4;                          // layer & mask info length
  o += 4;                          // layer info length
  o += 2;                          // layer count
  buffer.writeUInt32BE(8, o);        // top
  buffer.writeUInt32BE(8, o + 4);    // left
  buffer.writeUInt32BE(24, o + 8);   // bottom
  buffer.writeUInt32BE(24, o + 12);  // right
  const parsed = parsePsd(buffer);
  const fillBack = (parsed.children ?? [])[0] as unknown as { vectorFill?: { type?: string; color?: { r: number; g: number; b: number } }; left?: number; top?: number; right?: number; bottom?: number };
  if (fillBack?.vectorFill?.type !== 'color') throw new Error('fixture must round-trip a SoCo fill');
  if (fillBack.left !== 8 || fillBack.right !== 24) throw new Error(`fixture bounds ${fillBack.left},${fillBack.top},${fillBack.right},${fillBack.bottom}`);

  const { manifest, layerAssets, report  } = await convertPsd(parsed, 'fill.psd', () => null, (shape, w, h) => {
    const cv = createCanvas(w, h);
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = `rgb(${shape.color.join(',')})`;
    ctx.fillRect(shape.x0, shape.y0, shape.x1 - shape.x0, shape.y1 - shape.y0);
    return `data:image/png;base64,${cv.toDataURL('image/png')}`;
  });

  const fill = manifest.layers.find((l) => l.name === 'Fill');
  if (!fill) throw new Error('fill layer missing');
  if (fill.kind !== 'solid') throw new Error(`fill layer kind "${fill.kind}" — a fill with no outline is a solid`);
  const color = fill.solid?.color;
  if (!color || color[0] !== 20 || color[1] !== 160 || color[2] !== 40) throw new Error(`solid color ${JSON.stringify(color)}`);
  if (fill.transform?.x !== 8 || fill.transform?.y !== 8 || fill.transform.width !== 16 || fill.transform.height !== 16) {
    throw new Error(`fill bounds ${JSON.stringify(fill.transform)}`);
  }
  if (fill.imageFile || fill.shape) throw new Error('a solid carries neither an image file nor a shape');
  if (manifest.version !== 25) throw new Error(`version ${manifest.version} — a solid layer is the v25 kind`);
  if (!report.notes.some((n) => n.includes('填充层'))) throw new Error('report must note the fill mapping');
  if (layerAssets.length !== 0) throw new Error(`assets ${layerAssets.length} — a solid has nothing to rasterize`);
});

await test('psd: adjustment layers map onto live compo adjustments', async () => {
  const bg = createCanvas(64, 64);
  const bx = bg.getContext('2d')!;
  bx.fillStyle = '#000000';
  bx.fillRect(0, 0, 64, 64);
  const psd = {
    width: 64,
    height: 64,
    children: [
      // vibrance maps since the oracle-corpus work (with its paired slider)
      { name: 'Vib', adjustment: { type: 'vibrance', vibrance: 30, saturation: -10 } } as never,
      { name: 'Hue', adjustment: { type: 'hue/saturation', master: { a: 0, b: 0, c: 0, d: 0, hue: 12, saturation: 25, lightness: -5 } } as never },
      { name: 'Lvl', adjustment: { type: 'levels', rgb: { shadowInput: 16, highlightInput: 200, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1.3 }, red: { shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 } } as never },
      { name: 'Bg', blendMode: 'normal', opacity: 255, canvas: bg },
    ],
  } as never;
  const buffer = writePsd(psd, { generateThumbnail: false, psb: false });
  const parsed = parsePsd(buffer);
  const { manifest, layerAssets, report  } = await convertPsd(parsed, 'adj.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    return { dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height };
  }, undefined, (layer) => {
    const mc = (layer as unknown as { mask?: { canvas?: HTMLCanvasElement } }).mask?.canvas;
    return mc ? mc.toDataURL('image/png') : null;
  });
  const adjs = manifest.layers.filter((l) => l.kind === 'adjustment');
  if (adjs.length !== 3) throw new Error(`expected 3 adjustment layers, got ${adjs.length}`);
  const vib = adjs.find((l) => l.name === 'Vib');
  if (vib?.adjustment?.type !== 'vibrance' || vib.adjustment.vibrance !== 30 || vib.adjustment.saturation !== -10) {
    throw new Error(`vibrance values ${JSON.stringify(vib?.adjustment)}`);
  }
  const hue = adjs.find((l) => l.name === 'Hue');
  const lvl = adjs.find((l) => l.name === 'Lvl');
  if (hue?.adjustment?.type !== 'hue-saturation') throw new Error('hue layer kind');
  if (hue.adjustment.type === 'hue-saturation' && (hue.adjustment.hue !== 12 || hue.adjustment.saturation !== 25 || hue.adjustment.lightness !== -5)) {
    throw new Error(`hue values ${JSON.stringify(hue.adjustment)}`);
  }
  if (lvl?.adjustment?.type !== 'levels') throw new Error('levels layer kind');
  if (lvl.adjustment.type === 'levels' && (lvl.adjustment.inBlack !== 16 || lvl.adjustment.inWhite !== 200 || !approx(lvl.adjustment.gamma, 1.3, 0.01))) {
    throw new Error(`levels values ${JSON.stringify(lvl.adjustment)}`);
  }
  if (!report.notes.some((n) => n.includes('逐通道'))) throw new Error('per-channel note missing');
  // adjustment layers carry no pixel asset
  if (layerAssets.some((a) => a.id === lvl.id && a.dataUrl)) throw new Error('levels layer must not carry pixels');

  // materialize + validate + render through the normal pipeline
  const dir = 'tmp-psd-adj.compo';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const asset of layerAssets) {
    if (asset.dataUrl) writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
    if (asset.maskDataUrl) writeFileSync(join(dir, `images/${asset.id}.mask.png`), Buffer.from(asset.maskDataUrl.split(',')[1], 'base64'));
  }
  loadProject(dir); // validation must accept the imported adjustments
});

await test('psd: masked black-white adjustment renders over the right half only', async () => {
  const bg = createCanvas(64, 64);
  const bx = bg.getContext('2d')!;
  bx.fillStyle = '#ff0000';
  bx.fillRect(0, 0, 64, 64);
  const mask = createCanvas(64, 64);
  const mx = mask.getContext('2d')!;
  mx.fillStyle = '#000000';
  mx.fillRect(0, 0, 64, 64);
  mx.fillStyle = '#ffffff';
  mx.fillRect(32, 0, 32, 64); // reveal right half only
  const psd = {
    width: 64,
    height: 64,
    // bottom-first: Bg below, masked B&W adjustment on top
    children: [
      { name: 'Bg', blendMode: 'normal', opacity: 255, canvas: bg },
      { name: 'BW', adjustment: { type: 'black & white', reds: 100, greens: 100, blues: 100 }, mask: { canvas: mask } } as never,
    ],
  } as never;
  const buffer = writePsd(psd, { generateThumbnail: false, psb: false });
  const parsed = parsePsd(buffer);
  const { manifest, layerAssets  } = await convertPsd(parsed, 'bw.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    return { dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height };
  }, undefined, (layer) => {
    const mc = (layer as unknown as { mask?: { canvas?: HTMLCanvasElement } }).mask?.canvas;
    return mc ? mc.toDataURL('image/png') : null;
  });
  const bw = manifest.layers.find((l) => l.name === 'BW');
  if (bw?.kind !== 'adjustment' || bw.adjustment?.type !== 'black-white') throw new Error('bw layer kind');
  // the six hue-band weights import verbatim now (percent); red/green/blue keep percent/100
  if (bw.adjustment.type === 'black-white' && (bw.adjustment.red !== 1 || bw.adjustment.reds !== 100 || bw.adjustment.blues !== 100)) {
    throw new Error(`bw weights must import verbatim: ${JSON.stringify(bw.adjustment)}`);
  }
  if (!bw.mask?.file) throw new Error('adjustment layer mask must import');

  const dir = 'tmp-psd-bw.compo';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const asset of layerAssets) {
    if (asset.dataUrl) writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
    if (asset.maskDataUrl) writeFileSync(join(dir, `images/${asset.id}.mask.png`), Buffer.from(asset.maskDataUrl.split(',')[1], 'base64'));
  }
  loadProject(dir);
  // left half keeps pure red; right half = 6-band equal weights on red:
  // min 0 + (mid-min)·0 + (max-mid)·w[reds=100%] = 1.0 → white
  const probe = await probeProject(dir, { points: [{ x: 16, y: 32 }, { x: 48, y: 32 }] });
  const [left, right] = probe.points;
  if (!approx(left.r, 255, 3) || left.b > 5) throw new Error(`left rgb(${left.r},${left.g},${left.b}) — mask must hide the adjustment`);
  if (!approx(right.r, 255, 6) || !approx(right.g, 255, 6) || !approx(right.b, 255, 6)) {
    throw new Error(`right rgb(${right.r},${right.g},${right.b}) — expected 6-band equal-weight white on red`);
  }
});

await test('psd: vector mask (vmsk) clips a pixel layer to its subpath', async () => {
  const red = createCanvas(64, 64);
  const rx = red.getContext('2d')!;
  rx.fillStyle = '#ff0000';
  rx.fillRect(0, 0, 64, 64);
  const blue = createCanvas(64, 64);
  const bx = blue.getContext('2d')!;
  bx.fillStyle = '#0000ff';
  bx.fillRect(0, 0, 64, 64);
  // closed sharp rectangle over the LEFT half (ag-psd knot units: canvas px)
  const k = (x: number, y: number) => ({ points: [x, y, x, y, x, y] });
  const psd = {
    width: 64,
    height: 64,
    // bottom-first: blue Bg below, red with vector mask on top
    children: [
      { name: 'Bg', blendMode: 'normal', opacity: 1, canvas: blue },
      { name: 'Red', canvas: red, vectorMask: { paths: [{ open: false, knots: [k(0, 0), k(32, 0), k(32, 64), k(0, 64)], fillRule: 'even-odd' }] } },
    ],
  } as never;
  const { manifest, layerAssets, report  } = await convertPsd(psd, 'vm.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    return { dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height };
  }, undefined, undefined, (rgba, w, h) => {
    const cv = createCanvas(w, h);
    const idata = cv.getContext('2d')!.createImageData(w, h);
    idata.data.set(rgba);
    cv.getContext('2d')!.putImageData(idata, 0, 0);
    return cv.toDataURL('image/png');
  });
  const redLayer = manifest.layers.find((l) => l.name === 'Red');
  if (!redLayer?.mask?.file) throw new Error('vector mask must import as a layer mask');
  if (report.masksImported !== 1) throw new Error(`masksImported=${report.masksImported}`);
  const dir = 'tmp-psd-vm.compo';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const asset of layerAssets) {
    if (asset.dataUrl) writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
    if (asset.maskDataUrl) writeFileSync(join(dir, `images/${asset.id}.mask.png`), Buffer.from(asset.maskDataUrl.split(',')[1], 'base64'));
  }
  loadProject(dir);
  const probe = await probeProject(dir, { points: [{ x: 16, y: 32 }, { x: 48, y: 32 }] });
  const [left, right] = probe.points;
  if (!approx(left.r, 255, 3) || left.b > 5) throw new Error(`left rgb(${left.r},${left.g},${left.b}) — vector mask must reveal the left half`);
  if (!approx(right.b, 255, 3) || right.r > 5) throw new Error(`right rgb(${right.r},${right.g},${right.b}) — vector mask must hide the right half`);
});

await test('psd: gradient fill layer (GdFl) maps to an editable shape + gradient overlay', async () => {
  const psd = {
    width: 64,
    height: 64,
    children: [
      {
        name: 'Grad', left: 0, top: 0, right: 64, bottom: 64,
        vectorFill: {
          type: 'solid', angle: 0,
          colorStops: [
            { color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 50 },
            { color: { r: 255, g: 255, b: 255 }, location: 100, midpoint: 50 },
          ],
          opacityStops: [],
        },
      },
    ],
  } as never;
  const shapeRaster = (shape: { color: [number, number, number] }, w: number, h: number): string => {
    const cv = createCanvas(w, h);
    const x = cv.getContext('2d')!;
    x.fillStyle = `rgb(${shape.color.join(',')})`;
    x.fillRect(0, 0, w, h);
    return cv.toDataURL('image/png');
  };
  const { manifest, layerAssets, report  } = await convertPsd(psd, 'grad.psd', () => null, shapeRaster, undefined, (rgba, w, h) => {
    const cv = createCanvas(w, h);
    const idata = cv.getContext('2d')!.createImageData(w, h);
    idata.data.set(rgba);
    cv.getContext('2d')!.putImageData(idata, 0, 0);
    return cv.toDataURL('image/png');
  });
  const grad = manifest.layers.find((l) => l.name === 'Grad');
  if (!grad || grad.kind !== 'image' || !grad.imageFile) throw new Error('gradient fill must become an image layer');
  if (grad.shape?.kind !== 'rect') throw new Error('gradient fill must carry an editable rect shape');
  const ov = grad.effects?.gradientOverlay;
  if (!ov) throw new Error('gradient fill must map to effects.gradientOverlay');
  if (ov.stops.length !== 2 || ov.stops[0].pos !== 0 || ov.stops[0].color[0] !== 0) throw new Error(`stops ${JSON.stringify(ov.stops)}`);
  if (ov.stops[1].pos !== 1 || ov.stops[1].color[0] !== 255) throw new Error(`end stop ${JSON.stringify(ov.stops[1])}`);
  if (ov.angle !== 0) throw new Error(`angle ${ov.angle}`);
  if (!report.notes.some((n) => n.includes('渐变填充') && n.includes('可编辑'))) throw new Error('editable gradient mapping must be noted');
  const dir = 'tmp-psd-grad.compo';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const asset of layerAssets) {
    if (asset.dataUrl) writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
  }
  loadProject(dir);
  const probe = await probeProject(dir, { points: [{ x: 0, y: 32 }, { x: 32, y: 32 }, { x: 63, y: 32 }] });
  const [dark, mid, bright] = probe.points;
  if (dark.r > 12) throw new Error(`left edge rgb(${dark.r}) — gradient must start black`);
  if (!approx(mid.r, 127, 10)) throw new Error(`center rgb(${mid.r}) — gradient midpoint ≈ 127`);
  if (bright.r < 243) throw new Error(`right edge rgb(${bright.r}) — gradient must end white`);
});

await test('psd: pattern fill layer (PtFl) maps to an editable shape + pattern overlay', async () => {
  // 2×2 checker pattern: red / blue / blue / red
  const data = new Uint8Array(2 * 2 * 4);
  const put = (px: number, py: number, r: number, g: number, b: number) => {
    const i = (py * 2 + px) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  };
  put(0, 0, 255, 0, 0); put(1, 0, 0, 0, 255); put(0, 1, 0, 0, 255); put(1, 1, 255, 0, 0);
  const psd = {
    width: 64,
    height: 64,
    patterns: [{ name: 'checker', id: 'p1', x: 0, y: 0, bounds: { x: 0, y: 0, w: 2, h: 2 }, data }],
    children: [
      {
        name: 'Pat', left: 0, top: 0, right: 64, bottom: 64,
        vectorFill: { type: 'pattern', pattern: { id: 'p1', name: 'checker' }, scale: 100 },
      },
    ],
  } as never;
  const shapeRaster = (shape: { color: [number, number, number] }, w: number, h: number): string => {
    const cv = createCanvas(w, h);
    const x = cv.getContext('2d')!;
    x.fillStyle = `rgb(${shape.color.join(',')})`;
    x.fillRect(0, 0, w, h);
    return cv.toDataURL('image/png');
  };
  const { manifest, layerAssets  } = await convertPsd(psd, 'pat.psd', () => null, shapeRaster, undefined, (rgba, w, h) => {
    const cv = createCanvas(w, h);
    const idata = cv.getContext('2d')!.createImageData(w, h);
    idata.data.set(rgba);
    cv.getContext('2d')!.putImageData(idata, 0, 0);
    return cv.toDataURL('image/png');
  });
  const pat = manifest.layers.find((l) => l.name === 'Pat');
  if (!pat || pat.kind !== 'image') throw new Error('pattern fill must become an image layer');
  if (pat.shape?.kind !== 'rect') throw new Error('pattern fill must carry an editable rect shape');
  const pov = pat.effects?.patternOverlay;
  if (!pov || !pov.patternFile.endsWith('.pattern.png') || pov.scale !== 100) throw new Error(`patternOverlay ${JSON.stringify(pov)}`);
  if (!layerAssets.some((a) => a.id === `${pat.id}.pattern` && a.dataUrl)) throw new Error('the pattern tile must be written as a project asset');
  const dir = 'tmp-psd-pat.compo';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const asset of layerAssets) {
    if (asset.dataUrl) writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
  }
  loadProject(dir);
  const probe = await probeProject(dir, { points: [{ x: 0, y: 0 }, { x: 2, y: 1 }, { x: 63, y: 63 }] });
  const at = (i: number): { r: number; g: number; b: number } => probe.points[i];
  const a = at(0), b = at(1), c = at(2);
  if (!approx(a.r, 255, 3) || a.b > 5) throw new Error(`(0,0) rgb(${a.r},${a.g},${a.b}) — tile origin must be red`);
  if (!approx(b.b, 255, 3) || b.r > 5) throw new Error(`(2,1) rgb(${b.r},${b.g},${b.b}) — second tile column must be blue`);
  if (!approx(c.r, 255, 3) || c.b > 5) throw new Error(`(63,62) rgb(${c.r},${c.g},${c.b}) — 2px checker must repeat (odd,odd → red)`);
});

rmSync('tmp-psd-fixture.compo', { recursive: true, force: true });
rmSync('tmp-psd-adj.compo', { recursive: true, force: true });
rmSync('tmp-psd-bw.compo', { recursive: true, force: true });
rmSync('tmp-psd-vm.compo', { recursive: true, force: true });
rmSync('tmp-psd-grad.compo', { recursive: true, force: true });
rmSync('tmp-psd-pat.compo', { recursive: true, force: true });
console.log(`
${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
