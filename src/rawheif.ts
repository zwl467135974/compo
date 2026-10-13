/**
 * Camera RAW (LibRaw) and HEIF/HEIC (libheif) decode for the Node host.
 * Both libraries ship browser-built Emscripten glue whose loaders assume
 * fetch(); in Node we feed the wasm bytes directly (wasmBinary). The editor
 * decodes with the same wasm builds in the browser, so imported pixels are
 * identical across targets. Import always bakes the result to PNG — a
 * project's images/ never contains a RAW or HEIF file.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { HEIF_EXTS, RAW_EXTS } from './types.js';

const nodeRequire = createRequire(import.meta.url);

export function isDecodedExt(ext: string): boolean {
  return (RAW_EXTS as readonly string[]).includes(ext) || (HEIF_EXTS as readonly string[]).includes(ext);
}

export interface DecodedImage {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

type LibRawFactory = (opts: { wasmBinary: Buffer }) => Promise<{ LibRaw: new () => LibRawInstance }>;
interface LibRawInstance {
  open(bytes: Uint8Array, settings: Record<string, unknown>): unknown;
  imageData(): { width: number; height: number; data: Uint8Array };
}

let librawModule: Promise<{ LibRaw: new () => LibRawInstance }> | null = null;
function libraw(): Promise<{ LibRaw: new () => LibRawInstance }> {
  librawModule ??= (async () => {
    const { default: factory } = (await import('libraw-wasm/dist/libraw.js')) as unknown as {
      default: LibRawFactory;
    };
    return factory({ wasmBinary: readFileSync(nodeRequire.resolve('libraw-wasm/dist/libraw.wasm')) });
  })();
  return librawModule;
}

let heifModule: Promise<HeifApi> | null = null;
interface HeifImage {
  get_width(): number;
  get_height(): number;
  display(target: { data: Uint8ClampedArray; width: number; height: number }, cb: (d: unknown) => void): void;
}
type HeifApi = { HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] } };
function heif(): Promise<HeifApi> {
  heifModule ??= (async () => {
    const { default: factory } = (await import('libheif-js/libheif-wasm/libheif.js')) as unknown as {
      default: (opts: { wasmBinary: Buffer }) => Promise<HeifApi>;
    };
    return factory({ wasmBinary: readFileSync(nodeRequire.resolve('libheif-js/libheif-wasm/libheif.wasm')) });
  })();
  return heifModule;
}

export async function decodeRawBytes(bytes: Uint8Array): Promise<DecodedImage> {
  const mod = await libraw();
  const lr = new mod.LibRaw();
  let img: { width: number; height: number; data: Uint8Array };
  try {
    lr.open(bytes, {});
    img = lr.imageData();
  } catch (e) {
    throw new Error(`RAW decode failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const px = img.width * img.height;
  if (img.data.length === px * 4) return { rgba: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
  // LibRaw hands back 8-bit RGB (3 ch/px) — widen to RGBA for the canvas pipeline
  const rgba = new Uint8ClampedArray(px * 4);
  for (let s = 0, d = 0; s < img.data.length; s += 3, d += 4) {
    rgba[d] = img.data[s];
    rgba[d + 1] = img.data[s + 1];
    rgba[d + 2] = img.data[s + 2];
    rgba[d + 3] = 255;
  }
  return { rgba, width: img.width, height: img.height };
}

export async function decodeHeifBytes(bytes: Uint8Array): Promise<DecodedImage> {
  const libheif = await heif();
  const images = new libheif.HeifDecoder().decode(bytes);
  const first = images?.[0];
  if (!first) throw new Error('HEIF decode failed: no image in file');
  const width = first.get_width();
  const height = first.get_height();
  const rgba = new Uint8ClampedArray(width * height * 4);
  await new Promise<void>((resolve, reject) => {
    first.display({ data: rgba, width, height }, (d) => (d ? resolve() : reject(new Error('HEIF decode failed'))));
  });
  return { rgba, width, height };
}

/** Decode by extension and encode to PNG. RAW files develop at 16 bits —
 *  the latitude stays for later Levels/Curves/Camera Raw (LibRaw's own
 *  dithered 8-bit develop would bake banding in) — HEIF stays 8-bit. */
export async function decodeToPng(bytes: Uint8Array, ext: string): Promise<{ png: Buffer; width: number; height: number; deep: boolean }> {
  if ((RAW_EXTS as readonly string[]).includes(ext)) {
    const { rgba16, width, height } = await decodeRawDeep(bytes);
    const { encodePng16 } = await import('./png16.js');
    return { png: Buffer.from(await encodePng16(rgba16, width, height)), width, height, deep: true };
  }
  const decoded = await decodeHeifBytes(bytes);
  const cv = createCanvas(decoded.width, decoded.height);
  cv.getContext('2d')!.putImageData(new ImageData(decoded.rgba, decoded.width, decoded.height), 0, 0);
  return { png: cv.toBuffer('image/png'), width: decoded.width, height: decoded.height, deep: false };
}

/** RAW develop at full 16-bit depth (LibRaw `-4`): straight RGBA uint16. */
export async function decodeRawDeep(bytes: Uint8Array): Promise<{ rgba16: Uint16Array; width: number; height: number }> {
  const mod = await libraw();
  const lr = new mod.LibRaw();
  let img: { width: number; height: number; colors: number; bits: number; data: Uint8Array | Uint16Array };
  try {
    lr.open(bytes, { outputBps: 16 } as Record<string, unknown>);
    img = lr.imageData() as typeof img;
  } catch (e) {
    throw new Error(`RAW decode failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (img.bits !== 16 || !(img.data instanceof Uint16Array)) {
    throw new Error(`RAW decode: expected 16-bit output (got bits=${String(img.bits)})`);
  }
  const colors = img.colors === 4 ? 3 : img.colors; // LibRaw's 4th channel is green2
  const px = img.width * img.height;
  const rgba16 = new Uint16Array(px * 4);
  for (let s = 0, d = 0; s < px * colors; s += colors, d += 4) {
    if (colors === 3) {
      rgba16[d] = img.data[s];
      rgba16[d + 1] = img.data[s + 1];
      rgba16[d + 2] = img.data[s + 2];
    } else {
      const g = img.data[s];
      rgba16[d] = g;
      rgba16[d + 1] = g;
      rgba16[d + 2] = g;
    }
    rgba16[d + 3] = 65535;
  }
  return { rgba16, width: img.width, height: img.height };
}
