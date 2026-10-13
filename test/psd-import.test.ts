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
    children: [
      { name: 'Square', blendMode: 'multiply', opacity: 255, canvas: square, mask: { canvas: mask } },
      { name: 'Background', blendMode: 'normal', opacity: 255, canvas: bg },
    ],
  } as never;
  const buffer = writePsd(psd, { generateThumbnail: false, psb: false });

  const parsed = parsePsd(buffer);
  const { manifest, layerAssets, report } = convertPsd(parsed, 'fixture.psd', (layer) => {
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

await test('psd: solid fill layer maps to an editable shape layer', async () => {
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

  const { manifest, layerAssets, report } = convertPsd(parsed, 'fill.psd', () => null, (shape, w, h) => {
    const cv = createCanvas(w, h);
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = `rgb(${shape.color.join(',')})`;
    ctx.fillRect(shape.x0, shape.y0, shape.x1 - shape.x0, shape.y1 - shape.y0);
    return `data:image/png;base64,${cv.toDataURL('image/png')}`;
  });

  const fill = manifest.layers.find((l) => l.name === 'Fill');
  if (!fill) throw new Error('fill layer missing');
  if (fill.shape?.kind !== 'rect') throw new Error('fill layer must carry rect shape metadata');
  if (fill.shape.color[0] !== 20 || fill.shape.color[1] !== 160 || fill.shape.color[2] !== 40) {
    throw new Error(`shape color ${fill.shape.color.join(',')}`);
  }
  if (fill.transform?.x !== 8 || fill.transform?.y !== 8 || fill.transform.width !== 16 || fill.transform.height !== 16) {
    throw new Error(`fill bounds ${JSON.stringify(fill.transform)}`);
  }
  if (!report.notes.some((n) => n.includes('填充层'))) throw new Error('report must note the fill mapping');
  if (layerAssets.length !== 1) throw new Error(`assets ${layerAssets.length}`);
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
      // no compo equivalent — must be noted and skipped
      { name: 'Vib', adjustment: { type: 'vibrance', vibrance: 30 } } as never,
      { name: 'Hue', adjustment: { type: 'hue/saturation', master: { a: 0, b: 0, c: 0, d: 0, hue: 12, saturation: 25, lightness: -5 } } as never },
      { name: 'Lvl', adjustment: { type: 'levels', rgb: { shadowInput: 16, highlightInput: 200, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1.3 }, red: { shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 } } as never },
      { name: 'Bg', blendMode: 'normal', opacity: 255, canvas: bg },
    ],
  } as never;
  const buffer = writePsd(psd, { generateThumbnail: false, psb: false });
  const parsed = parsePsd(buffer);
  const { manifest, layerAssets, report } = convertPsd(parsed, 'adj.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    return { dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height };
  }, undefined, (layer) => {
    const mc = (layer as unknown as { mask?: { canvas?: HTMLCanvasElement } }).mask?.canvas;
    return mc ? mc.toDataURL('image/png') : null;
  });
  const adjs = manifest.layers.filter((l) => l.kind === 'adjustment');
  if (adjs.length !== 2) throw new Error(`expected 2 adjustment layers, got ${adjs.length}`);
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
  if (!report.notes.some((n) => n.includes('vibrance') && n.includes('Vib'))) throw new Error('vibrance must be noted as skipped');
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
    children: [
      { name: 'BW', adjustment: { type: 'black & white', reds: 100, greens: 100, blues: 100 }, mask: { canvas: mask } } as never,
      { name: 'Bg', blendMode: 'normal', opacity: 255, canvas: bg },
    ],
  } as never;
  const buffer = writePsd(psd, { generateThumbnail: false, psb: false });
  const parsed = parsePsd(buffer);
  const { manifest, layerAssets } = convertPsd(parsed, 'bw.psd', (layer) => {
    const cv = layer.canvas as HTMLCanvasElement;
    return { dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height };
  }, undefined, (layer) => {
    const mc = (layer as unknown as { mask?: { canvas?: HTMLCanvasElement } }).mask?.canvas;
    return mc ? mc.toDataURL('image/png') : null;
  });
  const bw = manifest.layers.find((l) => l.name === 'BW');
  if (bw?.kind !== 'adjustment' || bw.adjustment?.type !== 'black-white') throw new Error('bw layer kind');
  if (bw.adjustment.type === 'black-white' && (!approx(bw.adjustment.red, 1 / 3, 0.01) || !approx(bw.adjustment.green, 1 / 3, 0.01) || !approx(bw.adjustment.blue, 1 / 3, 0.01))) {
    throw new Error(`bw weights must normalize to thirds: ${JSON.stringify(bw.adjustment)}`);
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
  // left half keeps pure red, right half becomes equal-weight gray ≈ 85
  const probe = await probeProject(dir, { points: [{ x: 16, y: 32 }, { x: 48, y: 32 }] });
  const [left, right] = probe.points;
  if (!approx(left.r, 255, 3) || left.b > 5) throw new Error(`left rgb(${left.r},${left.g},${left.b}) — mask must hide the adjustment`);
  if (!approx(right.r, 85, 6) || !approx(right.g, 85, 6) || !approx(right.b, 85, 6)) {
    throw new Error(`right rgb(${right.r},${right.g},${right.b}) — expected equal-weight gray`);
  }
});

rmSync('tmp-psd-fixture.compo', { recursive: true, force: true });
rmSync('tmp-psd-adj.compo', { recursive: true, force: true });
rmSync('tmp-psd-bw.compo', { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
