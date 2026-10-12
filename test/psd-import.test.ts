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
    writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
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
    return `data:image/png;base64,${cv.toBuffer('image/png').toString('base64')}`;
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

rmSync('tmp-psd-fixture.compo', { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
