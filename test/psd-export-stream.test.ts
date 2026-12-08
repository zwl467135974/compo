/**
 * Unit 8 — streaming low-memory PSD export:
 * - byte-exact identity between `exportPsd` (in-memory) and `exportPsdToFile` (disk-staged streaming);
 * - exact-sized backing ArrayBuffer (no 2x doubling slack);
 * - full round-trip of pixel layers, solid layers, groups, clipping, real mask channels,
 *   live adjustments, baked adjustments, live text, blend modes, off-canvas clamping,
 *   opaque vs translucent composites, and empty documents;
 * - temporary spill file is always cleaned up after export (including on cancellation).
 * Run: npx tsx test/psd-export-stream.test.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas, readPsd } from 'ag-psd';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportPsd, exportPsdStream, type PsdStreamSink } from '../src/psd-write.js';
import { exportPsdToFile } from '../src/psd-write-node.js';
import { compose, type AssetMap, type ComposePlatform } from '../src/compose.js';
import { parsePsdFlattened } from '../src/psd.js';
import { setCancelCheck } from '../src/cancel.js';
import type { Manifest } from '../src/types.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);
const platform: ComposePlatform = {
  createCanvas: (w: number, h: number) => createCanvas(w, h) as never,
};

const TMP = mkdtempSync(join(tmpdir(), 'compo-psd-stream-'));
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

async function makeAsset(dir: string, rel: string, w: number, h: number, paint: (c: CanvasRenderingContext2D) => void): Promise<HTMLCanvasElement> {
  const cv = createCanvas(w, h);
  paint(cv.getContext('2d') as unknown as CanvasRenderingContext2D);
  const p = join(dir, rel);
  writeFileSync(p, cv.toBuffer('image/png'));
  return (await loadImage(p)) as unknown as HTMLCanvasElement;
}

async function makeRichProject(name: string, translucentBg: boolean): Promise<{ manifest: Manifest; assets: AssetMap; dir: string }> {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'images'), { recursive: true });
  const assets: AssetMap = new Map();

  assets.set('images/bg.png', await makeAsset(dir, 'images/bg.png', 96, 64, (c) => {
    if (!translucentBg) {
      c.fillStyle = '#204060';
      c.fillRect(0, 0, 96, 64);
    } else {
      c.fillStyle = 'rgba(32, 64, 96, 0.7)';
      c.fillRect(8, 8, 80, 48);
    }
  }));
  assets.set('images/patch.png', await makeAsset(dir, 'images/patch.png', 32, 32, (c) => {
    const g = c.createLinearGradient(0, 0, 32, 32);
    g.addColorStop(0, '#ff4020');
    g.addColorStop(1, '#20a0ff');
    c.fillStyle = g;
    c.fillRect(0, 0, 32, 32);
  }));
  assets.set('images/mask.png', await makeAsset(dir, 'images/mask.png', 32, 32, (c) => {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, 16, 32);
    c.fillStyle = '#000000';
    c.fillRect(16, 0, 16, 32);
  }));
  assets.set('images/empty.png', await makeAsset(dir, 'images/empty.png', 16, 16, () => {}));

  const manifest: Manifest = {
    format: 'compo-project',
    version: 25,
    canvas: { width: 96, height: 64 },
    layers: [
      { id: 'bg', kind: 'image', name: '底图', imageFile: 'images/bg.png', opacity: 1 },
      { id: 'sol', kind: 'solid', name: '色块', solid: { color: [200, 120, 40] }, transform: { x: 4, y: 4, width: 24, height: 24 }, opacity: 0.75, blendMode: 'multiply' },
      { id: 'cl', kind: 'image', name: '剪贴', imageFile: 'images/patch.png', transform: { x: 8, y: 8, width: 20, height: 20 }, clipTo: 'sol' },
      { id: 'grp', kind: 'image', name: '分组', isGroup: true, opacity: 1 },
      { id: 'masked', kind: 'image', name: '带蒙版', parentId: 'grp', imageFile: 'images/patch.png', transform: { x: 40, y: 12, width: 32, height: 32 }, mask: { file: 'images/mask.png', enabled: true, linked: true } },
      { id: 'off', kind: 'image', name: '越界裁切', parentId: 'grp', imageFile: 'images/patch.png', transform: { x: 84, y: 48, width: 32, height: 32 } },
      { id: 'empty', kind: 'image', name: '空层', imageFile: 'images/empty.png' },
      { id: 'adj-live', kind: 'adjustment', name: '色阶', adjustment: { type: 'levels', inBlack: 10, inWhite: 245, gamma: 1.15, outBlack: 0, outWhite: 255 } },
      { id: 'adj-bake', kind: 'adjustment', name: '模糊', adjustment: { type: 'gaussian-blur', radius: 1 } },
      {
        id: 'txt', kind: 'image', name: '标题', imageFile: 'images/patch.png', transform: { x: 10, y: 36, width: 32, height: 20 },
        text: { content: '流式导出\n第二行', font: 'Arial', size: 18, color: [250, 240, 230], align: 'left', originX: 10, originY: 36 },
      },
    ],
  };
  return { manifest, assets, dir };
}

await test('exportPsd (memory) and exportPsdToFile (streaming) emit byte-identical PSDs (opaque + translucent)', async () => {
  for (const translucent of [false, true]) {
    const { manifest, assets, dir } = await makeRichProject(translucent ? 'translucent' : 'opaque', translucent);
    const { bytes: memBytes, report: memRep } = exportPsd(manifest, assets, platform);
    const outPath = join(dir, 'stream.psd');
    const { bytesWritten, report: fileRep } = exportPsdToFile(manifest, assets, platform, outPath);
    const fileBytes = new Uint8Array(readFileSync(outPath));

    assert(bytesWritten === fileBytes.byteLength, `bytesWritten (${bytesWritten}) matches file size (${fileBytes.byteLength})`);
    assert(memBytes.buffer.byteLength === memBytes.byteLength, `in-memory PSD has exact-sized backing buffer (${memBytes.buffer.byteLength} === ${memBytes.byteLength})`);
    assert(Buffer.compare(memBytes, fileBytes) === 0, `memory and file-stream PSDs are byte-identical (translucent=${translucent})`);
    assert(JSON.stringify(memRep) === JSON.stringify(fileRep), 'reports match exactly');
    assert(memRep.layersWritten === 6, `6 pixel/solid layers written, got ${memRep.layersWritten}`);
    assert(memRep.masksWritten === 1, `1 real mask channel written, got ${memRep.masksWritten}`);
    assert(memRep.bakedAdjustments.length === 1 && memRep.bakedAdjustments[0] === '模糊', 'non-live adjustment reported as baked');
    assert(memRep.skipped.length === 1 && memRep.skipped[0] === '空层', 'empty layer reported as skipped');

    // Parse back via ag-psd and verify structure, blend mode, mask, adjustment, text, and header channel count
    const back = readPsd(fileBytes, { skipLayerImageData: false, skipCompositeImageData: false, skipThumbnail: true });
    assert(back.width === 96 && back.height === 64, 'canvas dimensions preserved');
    assert(back.channels === (translucent ? 4 : 3), `header channels = ${translucent ? 4 : 3}, got ${back.channels}`);
    const kids = back.children ?? [];
    const byName = new Map(kids.map((l) => [l.name ?? '', l]));
    assert(byName.get('色块')?.blendMode === 'multiply', `multiply blend preserved (got ${byName.get('色块')?.blendMode})`);
    assert(byName.get('剪贴')?.clipping === true, 'clipping flag preserved');
    const grp = byName.get('分组');
    assert(Array.isArray(grp?.children) && grp.children.length === 2, 'group has 2 children');
    const masked = grp!.children!.find((c) => c.name === '带蒙版');
    assert(masked?.mask !== undefined, 'real mask channel preserved inside group');
    const off = grp!.children!.find((c) => c.name === '越界裁切');
    assert(off?.left === 84 && off?.top === 48 && off?.right === 96 && off?.bottom === 64, `off-canvas layer clipped to canvas bounds (got ${off?.left},${off?.top},${off?.right},${off?.bottom})`);
    assert(byName.get('色阶')?.adjustment?.type === 'levels', 'live levels adjustment preserved');
    assert(byName.get('标题')?.text?.text === '流式导出\n第二行', 'live text preserved');

    // Composite pixels round-trip within 1/255 (for translucent composites,
    // PSD stores white-matted RGB so straight RGB quantizes by ~1/a at faint
    // edges; premultiplied RGB + alpha stay within 1/255)
    const src = compose(manifest, assets, platform);
    const a = src.getContext('2d').getImageData(0, 0, 96, 64).data;
    const flat = parsePsdFlattened(fileBytes);
    const b = (flat.canvas as unknown as { getContext: (k: string) => CanvasRenderingContext2D }).getContext('2d').getImageData(0, 0, 96, 64).data;
    let worst = 0;
    for (let i = 0; i < a.length; i += 4) {
      worst = Math.max(worst, Math.abs(a[i + 3] - b[i + 3]));
      const alphaScale = translucent ? a[i + 3] / 255 : 1;
      for (let c = 0; c < 3; c++) {
        worst = Math.max(worst, Math.abs(a[i + c] - b[i + c]) * alphaScale);
      }
    }
    assert(worst <= 1.01, `composite round-trips within 1/255 (translucent=${translucent}, worst=${worst.toFixed(2)})`);
  }
});

await test('non-seekable PsdStreamSink produces the same bytes as seekable exportPsdToFile', async () => {
  const { manifest, assets } = await makeRichProject('non-seek', true);
  const { bytes: memBytes } = exportPsd(manifest, assets, platform);
  const chunks: Uint8Array[] = [];
  let off = 0;
  const sink: PsdStreamSink = {
    get offset() { return off; },
    write(chunk) {
      chunks.push(chunk.slice());
      off += chunk.byteLength;
    },
  };
  exportPsdStream(manifest, assets, platform, sink);
  const joined = Buffer.concat(chunks);
  assert(Buffer.compare(memBytes, joined) === 0, 'non-seekable sink matches in-memory bytes');
});

await test('empty document (0 drawable layers) exports a readable PSD', async () => {
  const manifest: Manifest = {
    format: 'compo-project',
    version: 13,
    canvas: { width: 32, height: 24 },
    layers: [],
  };
  const { bytes, report } = exportPsd(manifest, new Map(), platform);
  assert(report.layersWritten === 0, '0 pixel layers written');
  const outPath = join(TMP, 'empty.psd');
  const { bytesWritten } = exportPsdToFile(manifest, new Map(), platform, outPath);
  assert(bytesWritten === bytes.byteLength, 'file size matches in-memory size');
  const back = readPsd(bytes, { skipThumbnail: true });
  assert(back.width === 32 && back.height === 24, 'empty PSD parses cleanly');
});

await test('exportPsdToFile cleans up its channel spill file on success and on cancellation', async () => {
  const { manifest, assets, dir } = await makeRichProject('spill-clean', false);
  const spills = () => readdirSync(tmpdir()).filter((f) => f.startsWith(`compo-psd-spill-${process.pid}-`));
  const before = spills().length;
  exportPsdToFile(manifest, assets, platform, join(dir, 'ok.psd'));
  assert(spills().length === before, 'no spill file left after successful export');

  let threw = false;
  setCancelCheck(() => true);
  try {
    exportPsdToFile(manifest, assets, platform, join(dir, 'aborted.psd'));
  } catch {
    threw = true;
  } finally {
    setCancelCheck(null);
  }
  assert(threw, 'aborted export throws');
  assert(spills().length === before, 'no spill file left after aborted export');
});

const results = `${passed} passed, ${failed} failed`;
console.log(`psd-export-stream: ${results}`);
rmSync(TMP, { recursive: true, force: true });
if (failed > 0) process.exit(1);
