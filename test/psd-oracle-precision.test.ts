/**
 * Unit 9 — PSD oracle & import precision parity:
 * - Sequential relative Selective Color (channel ink clamped before black slider)
 * - 32-bit linear (gamma-2.2 view) Hue/Saturation & Colorize HDR math
 * - Text gamma-1.45 compositing on non-normal blend / partial opacity
 * - PSD `blendingRanges` → `layer.blendIf` import & render
 * Run: npx tsx test/psd-oracle-precision.test.ts
 */
import { createCanvas } from '@napi-rs/canvas';
import { initializeCanvas, readPsd, writePsdUint8Array, type Psd } from 'ag-psd';
import { applyAdjustment } from '../src/adjustments.js';
import { compose, type AssetMap, type ComposePlatform } from '../src/compose.js';
import { convertPsd, remapTextCoverageForLayer, type ConvertedRaster } from '../src/psd.js';
import type { Manifest } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);
const platform: ComposePlatform = {
  createCanvas: (w: number, h: number) => createCanvas(w, h) as never,
};

let passed = 0;
let failed = 0;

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

await test('selective-color relative mode clamps channel ink sequentially before black (PS 27.11 oracle)', () => {
  // Corpus pixel (8, 60) from adjustments/rgb8/selective-color.psd:
  // bg=(20, 90, 200), blues=[C:+20, M:-20, Y:0, K:+5], relative=true → PS=(11, 102, 199)
  const px = new Uint8ClampedArray([20, 90, 200, 255, 0, 9, 255, 255]);
  applyAdjustment(px, {
    type: 'selective-color',
    relative: true,
    ranges: {
      reds: [-30, 10, 0, 0], yellows: [0, 0, 0, 0], greens: [0, 0, 0, 0], cyans: [0, 0, 0, 0],
      blues: [20, -20, 0, 5], magentas: [0, 0, 0, 0], whites: [0, 0, 0, 0], neutrals: [0, 0, 0, 0], blacks: [0, 0, 0, 0],
    },
  }, 1, 2, 1, false, false);
  assert(Math.abs(px[0] - 11) <= 1 && Math.abs(px[1] - 102) <= 1 && Math.abs(px[2] - 199) <= 1,
    `expected ~(11,102,199), got (${px[0]},${px[1]},${px[2]})`);
  assert(px[4] === 0 && Math.abs(px[5] - 48) <= 1 && px[6] === 255,
    `expected ~(0,48,255), got (${px[4]},${px[5]},${px[6]})`);
});

await test('32-bit linear Hue/Saturation & Colorize use HDR chroma scaling and (1-|L|) saturation', () => {
  // Corpus pixel (0, 0) from adjustments/rgb32/hue-saturation.psd:
  // bg=(255, 0, 0), hue=+40, sat=+25, light=-10, linear=true → PS=(255, 210, 0)
  const px = new Uint8ClampedArray([255, 0, 0, 255]);
  applyAdjustment(px, { type: 'hue-saturation', hue: 40, saturation: 25, lightness: -10 }, 1, 1, 1, true, false);
  assert(px[0] === 255 && Math.abs(px[1] - 210) <= 1 && px[2] === 0,
    `rgb32 hue-sat expected (255,210,0), got (${px[0]},${px[1]},${px[2]})`);

  // Corpus pixel (40, 38) from adjustments/rgb32/hue-saturation-colorize.psd:
  // bg=(101, 101, 101), hue=-160, sat=40, light=5, colorize=true, linear=true → PS=(93, 121, 133)
  const px2 = new Uint8ClampedArray([101, 101, 101, 255]);
  applyAdjustment(px2, { type: 'hue-saturation', hue: -160, saturation: 40, lightness: 5, colorize: true }, 1, 1, 1, true, false);
  assert(Math.abs(px2[0] - 93) <= 1 && Math.abs(px2[1] - 121) <= 1 && Math.abs(px2[2] - 133) <= 1,
    `rgb32 colorize expected ~(93,121,133), got (${px2[0]},${px2[1]},${px2[2]})`);
});

await test('text gamma-1.45 blending matches Photoshop on multiply 70% text', () => {
  // Corpus pixel (114, 33) from text/text-on-gradient-blend-multiply.psd:
  // bg=(0, 255, 24), glyph=(40, 40, 140, 255), blend=multiply, opacity=179/255 → PS=(0, 128, 17)
  const bg = createCanvas(4, 4);
  const bx = bg.getContext('2d');
  bx.fillStyle = 'rgb(0, 255, 24)';
  bx.fillRect(0, 0, 4, 4);
  const fg = createCanvas(4, 4);
  const fx = fg.getContext('2d');
  fx.fillStyle = 'rgb(40, 40, 140)';
  fx.fillRect(0, 0, 4, 4);

  const assets: AssetMap = new Map([
    ['bg.png', bg as unknown as HTMLCanvasElement],
    ['fg.png', fg as unknown as HTMLCanvasElement],
  ]);
  const manifest: Manifest = {
    format: 'compo-project',
    version: 13,
    canvas: { width: 4, height: 4 },
    layers: [
      { id: 'bg', kind: 'image', name: 'bg', imageFile: 'bg.png', opacity: 1 },
      {
        id: 'tx', kind: 'image', name: 'tx', imageFile: 'fg.png',
        blendMode: 'multiply', opacity: 179 / 255,
        text: { content: 'A', font: 'Arial', size: 12, color: [40, 40, 140], align: 'left' },
      },
    ],
  };
  const out = compose(manifest, assets, platform);
  const d = out.getContext('2d').getImageData(2, 2, 1, 1).data;
  assert(d[0] === 0 && Math.abs(d[1] - 128) <= 1 && Math.abs(d[2] - 17) <= 1,
    `multiply text expected (0,128,17), got (${d[0]},${d[1]},${d[2]})`);

  // remapTextCoverageForLayer must skip non-normal / partial-opacity text
  const edge = createCanvas(2, 1);
  const ex = edge.getContext('2d');
  const im = ex.createImageData(2, 1);
  im.data.set([40, 40, 140, 128, 40, 40, 140, 255]);
  ex.putImageData(im, 0, 0);
  remapTextCoverageForLayer({ text: {}, blendMode: 'multiply', opacity: 0.7 }, edge as unknown as HTMLCanvasElement);
  const after = ex.getImageData(0, 0, 1, 1).data[3];
  assert(after === 128, `non-normal text alpha untouched (got ${after})`);
});

await test('PSD blendingRanges imports into layer.blendIf (gray + channel + feather)', async () => {
  const solid = (color: string) => {
    const c = createCanvas(8, 8);
    const x = c.getContext('2d');
    x.fillStyle = color;
    x.fillRect(0, 0, 8, 8);
    return c;
  };
  const psd: Psd = {
    width: 8,
    height: 8,
    children: [
      { name: 'bg', canvas: solid('#202020') as never },
      {
        name: 'gray-bi',
        canvas: solid('#ff8000') as never,
        blendingRanges: {
          compositeGrayBlendSource: [40, 70, 210, 240],
          compositeGraphBlendDestinationRange: [0, 0, 255, 255],
          ranges: [],
        },
      },
      {
        name: 'red-bi',
        canvas: solid('#00ff80') as never,
        blendingRanges: {
          compositeGrayBlendSource: [0, 0, 255, 255],
          compositeGraphBlendDestinationRange: [0, 0, 255, 255],
          ranges: [{ sourceRange: [0, 0, 255, 255], destRange: [50, 50, 200, 200] }],
        },
      },
    ],
  };
  const bytes = writePsdUint8Array(psd, { generateThumbnail: false });
  const parsed = readPsd(bytes, { skipThumbnail: true });
  const { manifest } = await convertPsd(parsed, 'bi.psd', (l) => {
    const cv = (l as { canvas?: { width: number; height: number; toDataURL: (f: string) => string } }).canvas;
    if (!cv) return null;
    return { dataUrl: cv.toDataURL('image/png'), width: cv.width, height: cv.height } as ConvertedRaster;
  }, () => '', () => null, () => null, bytes);
  const grayL = manifest.layers.find((l) => l.name === 'gray-bi');
  assert(grayL?.blendIf?.this?.black === 40 && grayL.blendIf.this.white === 240 && grayL.blendIf.this.feather === 30,
    `gray blendIf mapped: ${JSON.stringify(grayL?.blendIf)}`);
  assert(grayL?.blendIf?.under === undefined && grayL?.blendIf?.channel === undefined, 'default under/channel omitted');
  const redL = manifest.layers.find((l) => l.name === 'red-bi');
  assert(redL?.blendIf?.channel === 'red' && redL.blendIf.under?.black === 50 && redL.blendIf.under.white === 200,
    `red channel blendIf mapped: ${JSON.stringify(redL?.blendIf)}`);
});

const results = `${passed} passed, ${failed} failed`;
console.log(`psd-oracle-precision: ${results}`);
if (failed > 0) process.exit(1);
