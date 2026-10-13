/**
 * PNG DPI metadata — injects (or replaces) a pHYs chunk so exported PNGs
 * carry physical size. Pure byte surgery, dual-target: chunk scan → drop any
 * existing pHYs → insert a fresh one after IHDR. Pixels are untouched.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Returns `png` with a pHYs chunk for `dpi` (1..10000; 72 is the neutral
 *  square-pixel default). Throws on non-PNG input. */
export function pngWithDpi(png: Uint8Array, dpi: number): Uint8Array {
  if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
    throw new Error('not a PNG');
  }
  const safe = Math.max(1, Math.min(10_000, Math.round(dpi)));
  // pHYs stores pixels per metre as a plain integer
  const ppm = Math.round(safe / 0.0254);
  const parts: Uint8Array[] = [png.subarray(0, 8)];
  const be32 = (v: number): Uint8Array => new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const t = new Uint8Array(4);
    for (let i = 0; i < 4; i++) t[i] = type.charCodeAt(i);
    const body = new Uint8Array(4 + data.length);
    body.set(t);
    body.set(data, 4);
    const out = new Uint8Array(12 + data.length);
    out.set(be32(data.length), 0);
    out.set(body, 4);
    out.set(be32(crc32(body)), 8 + data.length);
    return out;
  };
  const phys = new Uint8Array(9);
  {
    const x = be32(ppm);
    const y = be32(ppm);
    for (let i = 0; i < 4; i++) phys[i] = x[i];
    for (let i = 0; i < 4; i++) phys[4 + i] = y[i];
    phys[8] = 1; // unit: metre
  }
  const physChunk = chunk('pHYs', phys);
  let inserted = false;
  let at = 8;
  while (at + 12 <= png.length) {
    const len = (png[at] << 24) | (png[at + 1] << 16) | (png[at + 2] << 8) | png[at + 3];
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    const end = at + 12 + len;
    if (end > png.length) break;
    if (type === 'pHYs') {
      at = end;
      continue; // drop existing
    }
    parts.push(png.subarray(at, end));
    if (!inserted && type === 'IHDR') {
      parts.push(physChunk);
      inserted = true;
    }
    at = end;
    if (type === 'IEND') break;
  }
  if (!inserted) parts.push(physChunk);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Reads the pHYs pixels-per-metre back out (horizontally), or null. */
export function pngDpi(png: Uint8Array): number | null {
  let at = 8;
  while (at + 12 <= png.length) {
    const len = (png[at] << 24) | (png[at + 1] << 16) | (png[at + 2] << 8) | png[at + 3];
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    if (type === 'pHYs' && png[at + 16] === 1) {
      const ppm = (png[at + 8] << 24) | (png[at + 9] << 16) | (png[at + 10] << 8) | png[at + 11];
      return Math.round(ppm * 0.0254);
    }
    at += 12 + len;
    if (type === 'IEND') break;
  }
  return null;
}
