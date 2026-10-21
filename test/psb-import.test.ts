/**
 * PSB import: a spec-following writer builds a Large Document Format file
 * (8-byte lengths/rects, 10-byte channel info, 4-byte RLE row tables, lsct
 * groups, luni names), the hand-rolled reader turns it into the ag-psd
 * document shape, and convertPsd + the engine render it — same downstream as
 * PSD. Run: npx tsx test/psb-import.test.ts
 */
import { createCanvas } from '@napi-rs/canvas';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePsb, type PsbCanvas, type PsbCanvasFactory } from '../src/psb.js';
import { convertPsd } from '../src/psd.js';
import { loadProject } from '../src/loader.js';
import { probeProject } from '../src/probe.js';

const createPsbCanvas: PsbCanvasFactory = (w, h) => createCanvas(w, h) as unknown as PsbCanvas;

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

// ---------------------------------------------------------------- writer
class W {
  private parts: Buffer[] = [];
  u8(v: number): this { const b = Buffer.alloc(1); b.writeUInt8(v); return this.push(b); }
  u16(v: number): this { const b = Buffer.alloc(2); b.writeUInt16BE(v); return this.push(b); }
  i16(v: number): this { const b = Buffer.alloc(2); b.writeInt16BE(v); return this.push(b); }
  u32(v: number): this { const b = Buffer.alloc(4); b.writeUInt32BE(v); return this.push(b); }
  i32(v: number): this { const b = Buffer.alloc(4); b.writeInt32BE(v); return this.push(b); }
  u64(v: number): this { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(v)); return this.push(b); }
  i64(v: number): this { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); return this.push(b); }
  ascii(s: string): this { return this.push(Buffer.from(s, 'latin1')); }
  bytes(b: Buffer | Uint8Array): this { return this.push(Buffer.from(b)); }
  pascal(s: string): this {
    this.u8(s.length);
    this.ascii(s);
    const pad = (4 - ((s.length + 1) % 4)) % 4;
    return this.bytes(Buffer.alloc(pad));
  }
  private push(b: Buffer): this { this.parts.push(b); return this; }
  build(): Buffer { return Buffer.concat(this.parts); }
}

interface Ch { id: number; data: Buffer; rle: boolean }
/** PackBits-encode a row: solid rows become one run, mixed rows go literal. */
function rleRow(row: Uint8Array): Buffer {
  const w = new W();
  let i = 0;
  while (i < row.length) {
    let run = 1;
    while (i + run < row.length && row[i + run] === row[i] && run < 128) run++;
    if (run >= 3) {
      w.u8((1 - run) & 0xff).u8(row[i]);
      i += run;
    } else {
      const start = i;
      let lit = 0;
      while (i < row.length && lit < 128) {
        const nxt = i + 1;
        if (nxt < row.length && row[nxt] === row[i] && nxt + 1 < row.length && row[nxt + 1] === row[i]) break;
        i++; lit++;
      }
      if (lit === 0) { lit = 1; i++; }
      w.u8(lit - 1).bytes(row.slice(start, start + lit));
    }
  }
  return w.build();
}

function channelData(ch: { rle?: boolean }, w: number, h: number, plane: Uint8Array): Buffer {
  const inner = new W();
  if (!ch.rle) {
    inner.u16(0).bytes(plane);
  } else {
    inner.u16(1);
    const rows: Buffer[] = [];
    for (let y = 0; y < h; y++) rows.push(rleRow(plane.subarray(y * w, (y + 1) * w)));
    for (const row of rows) inner.u32(row.length); // PSB: 4-byte row table
    for (const row of rows) inner.bytes(row);
  }
  return inner.build();
}

interface LayerSpec {
  name: string;
  unicodeName?: string;
  top: number; left: number; right: number; bottom: number;
  blend: string;
  opacity: number;
  channels: Array<{ id: number; value: number; rle?: boolean }>;
  maskRect?: { t: number; l: number; b: number; r: number };
  lsct?: number;
}

function writePsbFixture(width: number, height: number, layers: LayerSpec[]): Buffer {
  const records: Buffer[] = [];
  const channelDataBlocks: Buffer[] = [];
  for (const layer of layers) {
    const w = layer.right - layer.left;
    const h = layer.bottom - layer.top;
    const chData = layer.channels.map((c) => channelData(c, w, h, new Uint8Array(w * h).fill(c.value)));
    const extra = new W();
    if (layer.maskRect) {
      const m = new W().i32(layer.maskRect.t).i32(layer.maskRect.l).i32(layer.maskRect.b).i32(layer.maskRect.r).u8(255).u8(0).u16(0).build();
      extra.u32(m.length).bytes(m);
    } else {
      extra.u32(0);
    }
    extra.u32(0); // blending ranges
    extra.pascal(layer.lsct === 3 ? '</Layer group>' : layer.name);
    if (layer.lsct !== undefined) {
      extra.ascii('8BIM').ascii('lsct').u32(4).i32(layer.lsct);
    }
    if (layer.unicodeName) {
      const str = Buffer.from(layer.unicodeName, 'utf16le').swap16();
      const data = new W().u32(layer.unicodeName.length).bytes(str).build();
      const padded = (4 - (data.length % 4)) % 4;
      extra.ascii('8BIM').ascii('luni').u32(data.length + padded).bytes(data).bytes(Buffer.alloc(padded));
    }
    const extraBuf = extra.build();

    // layer records stay 4-byte in PSB except channel data lengths
    const rec = new W();
    rec.i32(layer.top).i32(layer.left).i32(layer.bottom).i32(layer.right);
    rec.u16(layer.channels.length);
    layer.channels.forEach((c, i) => rec.i16(c.id).u64(chData[i].length));
    rec.ascii('8BIM').ascii((layer.blend + ' ').slice(0, 4)); // Photoshop keys are 4 chars ('mul ')
    rec.u8(Math.round(layer.opacity * 255)).u8(0).u8(0).u8(0);
    rec.u32(extraBuf.length).bytes(extraBuf);
    records.push(rec.build());
    channelDataBlocks.push(Buffer.concat(chData));
  }

  const layerInfo = new W();
  layerInfo.i32(layers.length);
  for (const r of records) layerInfo.bytes(r);
  for (const b of channelDataBlocks) layerInfo.bytes(b);
  const layerInfoBuf = layerInfo.build();

  const layerMask = new W();
  layerMask.u64(layerInfoBuf.length).bytes(layerInfoBuf);

  const out = new W();
  out.ascii('8BPB').u16(2).bytes(Buffer.alloc(8)); // Adobe variant: signature, version, 8 reserved
  out.u16(3).i64(height).i64(width).u16(8).u16(3); // channels, H, W, depth, RGB
  out.u64(0); // color mode data
  out.u64(0); // image resources
  const lm = layerMask.build();
  out.u64(lm.length).bytes(lm);
  out.u16(0).bytes(Buffer.alloc(width * height * 3)); // merged preview, raw
  return out.build();
}

// ---------------------------------------------------------------- tests
await test('psb: reader rejects a PSD signature loudly', () => {
  const psdSig = Buffer.alloc(64);
  psdSig.write('8BPS', 0, 'latin1');
  let threw = '';
  try { parsePsb(psdSig, createPsbCanvas); } catch (e) { threw = (e as Error).message; }
  // '8BPS' + version 0 misses version 2 → rejected either way
  if (!threw.includes('PSB')) throw new Error(`expected PSB rejection, got "${threw}"`);
});

await test('psb: fixture → psd shape → convertPsd → rendered pixels', async () => {
  const buffer = writePsbFixture(32, 32, [
    // file order is bottom-to-top: base, square, then the group as real
    // files store it — closer first, child, folder record (the group's top)
    { name: 'Base', top: 0, left: 0, right: 32, bottom: 32, blend: 'norm', opacity: 1,
      channels: [{ id: 0, value: 255 }, { id: 1, value: 0 }, { id: 2, value: 0 }] },
    { name: 'Square', top: 8, left: 8, right: 24, bottom: 24, blend: 'mul', opacity: 1,
      channels: [
        { id: 0, value: 0, rle: true }, { id: 1, value: 255, rle: true }, { id: 2, value: 0, rle: true },
        { id: -1, value: 255, rle: true }, { id: -2, value: 255, rle: true },
      ],
      maskRect: { t: 8, l: 8, b: 24, r: 24 } },
    { name: '</Layer group>', top: 0, left: 0, right: 0, bottom: 0, blend: 'norm', opacity: 1, channels: [], lsct: 3 },
    { name: 'pascal-name', unicodeName: 'Inner·层', top: 4, left: 4, right: 10, bottom: 10, blend: 'norm', opacity: 1,
      channels: [{ id: 0, value: 0 }, { id: 1, value: 0 }, { id: 2, value: 255 }] },
    { name: 'G', top: 0, left: 0, right: 0, bottom: 0, blend: 'norm', opacity: 1, channels: [], lsct: 1 },
  ]);

  const doc = parsePsb(buffer, createPsbCanvas);
  if (doc.width !== 32 || doc.height !== 32) throw new Error(`canvas ${doc.width}x${doc.height}`);
  const kids = doc.children ?? [];
  if (kids.length !== 3) throw new Error(`top children ${kids.length}`);
  // children are bottom-first: Base on the bottom, group on top
  if (kids[0].name !== 'Base') throw new Error(`bottom must be Base, got "${kids[0].name}"`);
  const square = kids[1];
  if (square.blendMode !== 'multiply') throw new Error(`blend ${square.blendMode}`);
  if (!square.mask || !(square.mask as { canvas?: unknown }).canvas) throw new Error('square must carry a mask canvas');
  if (!(square as { canvas?: unknown }).canvas) throw new Error('square must carry pixels');
  const group = kids[2];
  if (!group.children || group.children.length !== 1) throw new Error('group must hold one child');
  if (group.children[0].name !== 'Inner·层') throw new Error(`luni name lost: "${group.children[0].name}"`);

  const { manifest, layerAssets  } = await convertPsd(doc, 'fixture.psb', (layer) => {
    const cv = layer.canvas as { width: number; height: number; toDataURL: (t: string) => string } | undefined;
    const maskCanvas = (layer as { mask?: { canvas?: { toDataURL: (t: string) => string } } }).mask?.canvas;
    if (!cv) return null;
    return {
      dataUrl: cv.toDataURL('image/png'),
      width: cv.width,
      height: cv.height,
      maskDataUrl: maskCanvas ? maskCanvas.toDataURL('image/png') : undefined,
    };
  });
  if (!manifest.layers.some((l) => l.name === 'Inner·层' && l.parentId)) throw new Error('group child must keep parentId');

  const dir = 'tmp-psb-fixture.compo';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const asset of layerAssets) {
    if (asset.dataUrl) writeFileSync(join(dir, `images/${asset.id}.png`), Buffer.from(asset.dataUrl.split(',')[1], 'base64'));
    if (asset.maskDataUrl) writeFileSync(join(dir, `images/${asset.id}.mask.png`), Buffer.from(asset.maskDataUrl.split(',')[1], 'base64'));
  }
  loadProject(dir); // validation = structural round-trip

  // multiply(green, red) → black inside the square; base red outside; blue child on top
  const probe = await probeProject(dir, { points: [{ x: 16, y: 16 }, { x: 4, y: 4 }, { x: 2, y: 2 }] });
  const [inSquare, inInner, baseOnly] = probe.points;
  if (!approx(inSquare.r, 0, 12) || !approx(inSquare.g, 0, 12)) {
    throw new Error(`inSquare rgb(${inSquare.r},${inSquare.g},${inSquare.b}) — expected multiply → black`);
  }
  if (!approx(inInner.b, 255, 3)) throw new Error(`inInner rgb(${inInner.r},${inInner.g},${inInner.b}) — expected the blue child on top`);
  if (!approx(baseOnly.r, 255, 3)) throw new Error(`baseOnly rgb(${baseOnly.r},${baseOnly.g},${baseOnly.b}) — expected red base`);
  rmSync(dir, { recursive: true, force: true });
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
