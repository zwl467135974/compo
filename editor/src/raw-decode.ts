/**
 * Browser decode of camera RAW (LibRaw) and HEIF/HEIC (libheif) — the same
 * wasm builds the Node host uses, so imported pixels match across targets.
 * Both decoders load lazily: the wasm (~2.8 MB combined) is a separate chunk
 * fetched on first use, never part of the startup bundle.
 */
import { HEIF_EXTS, RAW_EXTS } from '../../src/types.js';

export interface DecodedImage {
  rgba: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

export function isDecodedImportExt(ext: string): boolean {
  return (RAW_EXTS as readonly string[]).includes(ext) || (HEIF_EXTS as readonly string[]).includes(ext);
}

interface LibRawInstance {
  open(bytes: Uint8Array, settings: Record<string, unknown>): unknown;
  imageData(): { width: number; height: number; data: Uint8Array };
}
type LibRawFactory = (opts: { locateFile?: (path: string, dir: string) => string }) => Promise<{ LibRaw: new () => LibRawInstance }>;

let librawModule: Promise<{ LibRaw: new () => LibRawInstance }> | null = null;
function libraw(): Promise<{ LibRaw: new () => LibRawInstance }> {
  librawModule ??= (async () => {
    // ?url makes vite emit the wasm as an asset; the Emscripten loader would
    // otherwise resolve it relative to a bundled chunk URL that doesn't exist
    const [{ default: factory }, { default: wasmUrl }] = await Promise.all([
      import('libraw-wasm/dist/libraw.js'),
      import('libraw-wasm/dist/libraw.wasm?url'),
    ]);
    return (factory as unknown as LibRawFactory)({ locateFile: () => wasmUrl });
  })();
  return librawModule;
}

interface HeifImage {
  get_width(): number;
  get_height(): number;
  display(target: { data: Uint8ClampedArray; width: number; height: number }, cb: (d: unknown) => void): void;
}
let heifModule: Promise<{ HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] } }> | null = null;
function heif(): Promise<{ HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] } }> {
  // the wasm-bundle variant inlines the binary — no URL resolution to break.
  // Its entry invokes the factory itself, so the import yields the ready
  // module (the function branch is kept in case a future build ships a factory).
  heifModule ??= (async () => {
    const { default: mod } = (await import('libheif-js/wasm-bundle')) as unknown as {
      default: { HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] } } | (() => Promise<{ HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] } }>);
    };
    return typeof mod === 'function' ? await mod() : mod;
  })();
  return heifModule;
}

async function decodeCameraRaw(bytes: Uint8Array): Promise<DecodedImage> {
  const mod = await libraw();
  const lr = new mod.LibRaw();
  let img: { width: number; height: number; data: Uint8Array };
  try {
    lr.open(bytes, {});
    img = lr.imageData();
  } catch (e) {
    throw new Error(`RAW 解码失败：${e instanceof Error ? e.message : String(e)}`);
  }
  const px = img.width * img.height;
  if (img.data.length === px * 4) return { rgba: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
  const rgba = new Uint8ClampedArray(px * 4);
  for (let s = 0, d = 0; s < img.data.length; s += 3, d += 4) {
    rgba[d] = img.data[s];
    rgba[d + 1] = img.data[s + 1];
    rgba[d + 2] = img.data[s + 2];
    rgba[d + 3] = 255;
  }
  return { rgba, width: img.width, height: img.height };
}

async function decodeHeif(bytes: Uint8Array): Promise<DecodedImage> {
  const libheif = await heif();
  const images = new libheif.HeifDecoder().decode(bytes);
  const first = images?.[0];
  if (!first) throw new Error('HEIF 解码失败：文件中没有图像');
  const width = first.get_width();
  const height = first.get_height();
  const rgba = new Uint8ClampedArray(width * height * 4);
  await new Promise<void>((resolve, reject) => {
    first.display({ data: rgba, width, height }, (d) => (d ? resolve() : reject(new Error('HEIF 解码失败'))));
  });
  return { rgba, width, height };
}

export function decodeCameraBytes(bytes: Uint8Array, ext: string): Promise<DecodedImage> {
  return (HEIF_EXTS as readonly string[]).includes(ext) ? decodeHeif(bytes) : decodeCameraRaw(bytes);
}
