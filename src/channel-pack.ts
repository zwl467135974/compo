/**
 * Channel Pack (a port of Compositor 1.5.5's ChannelPack, MIT): game
 * textures pack four grayscale maps into one PNG's red, green, blue and
 * alpha — metallic, ambient occlusion, detail, smoothness, say. Each
 * channel takes a layer's LUMA (or solid black / white).
 *
 * The PNG is written here, not through a canvas: canvas storage is
 * premultiplied, so a packed pixel whose alpha is 0 would lose the color
 * its other channels carry — exactly what a packed texture needs kept.
 */
import { zlibDeflate } from './zwrap.js';
import { crc32 } from './png16.js';

/** the four planes; `null` = solid black (white for alpha by convention) */
export interface PackPlanes {
  r: Uint8Array | null; // W*H luma
  g: Uint8Array | null;
  b: Uint8Array | null;
  a: Uint8Array | null;
}

/** Luma plane of an RGBA buffer (Rec.709, the grayscale readers see). */
export function lumaPlane(data: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(data.length / 4);
  for (let p = 0, i = 0; p < data.length; p += 4, i++) {
    // premultiplied source (canvas getImageData is not, but the compositor's
    // flattened units may be) — un-premultiply before weighing
    const a = data[p + 3] / 255;
    if (a === 0) { out[i] = 0; continue; }
    const r = data[p] / a;
    const g = data[p + 1] / a;
    const b = data[p + 2] / a;
    out[i] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  return out;
}

/** Straight-RGBA8 PNG bytes (filter-0 scanlines) — the shared writer for
 *  packed textures and materialized animation frames. Canvas-free so
 *  alpha-0 pixels keep the color they carry. */
export async function encodeRgbaPng(rgba: Uint8ClampedArray, W: number, H: number): Promise<Uint8Array> {
  const raw = new Uint8Array((W * 4 + 1) * H);
  for (let y = 0; y < H; y++) {
    const row = y * (W * 4 + 1);
    raw[row] = 0;
    raw.set(rgba.subarray(y * W * 4, (y + 1) * W * 4), row + 1);
  }
  const idat = await zlibDeflate(raw);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    out[0] = (data.length >>> 24) & 0xff;
    out[1] = (data.length >>> 16) & 0xff;
    out[2] = (data.length >>> 8) & 0xff;
    out[3] = data.length & 0xff;
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    const crc = crc32(out.subarray(4, 8 + data.length));
    out[8 + data.length] = (crc >>> 24) & 0xff;
    out[9 + data.length] = (crc >>> 16) & 0xff;
    out[10 + data.length] = (crc >>> 8) & 0xff;
    out[11 + data.length] = crc & 0xff;
    return out;
  };
  const ihdr = new Uint8Array(13);
  ihdr[0] = (W >>> 24) & 0xff; ihdr[1] = (W >>> 16) & 0xff; ihdr[2] = (W >>> 8) & 0xff; ihdr[3] = W & 0xff;
  ihdr[4] = (H >>> 24) & 0xff; ihdr[5] = (H >>> 16) & 0xff; ihdr[6] = (H >>> 8) & 0xff; ihdr[7] = H & 0xff;
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  // compression 0, filter 0, interlace 0

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  let total = 0;
  for (const p of parts) total += p.length;
  const png = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    png.set(p, at);
    at += p.length;
  }
  return png;
}

/** Packs the planes into one 8-bit RGBA PNG. Channels with no source read
 *  as black; alpha with no source reads as white (an unused alpha leaves
 *  the texture opaque) — Compositor's defaults. */
export async function packChannelPng(planes: PackPlanes, W: number, H: number): Promise<Uint8Array> {
  const plane = (p: Uint8Array | null, fill: number): Uint8Array =>
    p ?? new Uint8Array(W * H).fill(fill);
  const r = plane(planes.r, 0);
  const g = plane(planes.g, 0);
  const b = plane(planes.b, 0);
  const a = plane(planes.a, 255);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    rgba[i * 4] = r[i];
    rgba[i * 4 + 1] = g[i];
    rgba[i * 4 + 2] = b[i];
    rgba[i * 4 + 3] = a[i];
  }
  return encodeRgbaPng(rgba, W, H);
}
