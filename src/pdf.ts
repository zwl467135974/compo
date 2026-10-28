/**
 * Minimal single-page PDF writer: one image per page, FlateDecode RGB.
 * DOM-free and dependency-free — the deflate function is injected so node
 * (zlib) and the browser (CompressionStream) share the same PDF assembly.
 * Pixels map to points 1:1 (72 dpi, PS's default export behavior).
 */

export type Deflate = (data: Uint8Array) => Promise<Uint8Array>;

/** Packs straight RGBA into bottom-up RGB rows (PDF image space origin). */
function rgbRows(rgba: Uint8ClampedArray, W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    const src = (H - 1 - y) * W * 4; // flip: PDF rows start at the bottom
    const dst = y * W * 3;
    for (let x = 0; x < W; x++) {
      out[dst + x * 3] = rgba[src + x * 4];
      out[dst + x * 3 + 1] = rgba[src + x * 4 + 1];
      out[dst + x * 3 + 2] = rgba[src + x * 4 + 2];
    }
  }
  return out;
}

/** Assembles the PDF from already-numbered object payloads. */
function assemble(objects: Array<{ head: string; stream?: Uint8Array }>): Uint8Array {
  const enc = (s: string): Uint8Array => {
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 0xff;
    return u8;
  };
  const parts: Uint8Array[] = [enc('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  const offsets: number[] = [];
  let pos = parts[0].length;
  objects.forEach((obj, i) => {
    offsets.push(pos);
    const chunks: Uint8Array[] = [enc(`${i + 1} 0 obj\n${obj.head}\n`)];
    if (obj.stream) {
      chunks.push(enc('stream\n'), obj.stream, enc('\nendstream\n'));
    }
    chunks.push(enc('endobj\n'));
    for (const c of chunks) {
      parts.push(c);
      pos += c.length;
    }
  });
  const xrefPos = pos;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefPos}\n%%EOF\n`;
  parts.push(enc(xref));
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Encodes an RGBA buffer as a one-page PDF (image fills the page). */
export async function encodePdf(
  rgba: Uint8ClampedArray,
  W: number,
  H: number,
  deflate: Deflate,
): Promise<Uint8Array> {
  return encodePdfPages([{ rgba, W, H }], deflate);
}

/** Encodes N pages in one PDF — one image per page, page N above page N+1
 *  in the object order (PDF draws kids in array order, first on the
 *  bottom). Shared by the single-page export and multi-page fixtures. */
export async function encodePdfPages(
  pages: Array<{ rgba: Uint8ClampedArray; W: number; H: number }>,
  deflate: Deflate,
): Promise<Uint8Array> {
  if (!pages.length) throw new Error('encodePdfPages: at least one page required');
  // object layout: 1 catalog, 2 pages-tree, then per page: page, image, content
  const kids: string[] = [];
  const objects: Array<{ head: string; stream?: Uint8Array }> = [
    { head: '<</Type/Catalog/Pages 2 0 R>>' },
    { head: '', stream: undefined },
  ];
  for (let i = 0; i < pages.length; i++) {
    const { rgba, W, H } = pages[i];
    const base = 3 + i * 3; // page object number
    kids.push(`${base} 0 R`);
    const compressed = await deflate(rgbRows(rgba, W, H));
    const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    objects.push({
      head: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Resources<</XObject<</Im0 ${base + 1} 0 R>>>>/Contents ${base + 2} 0 R>>`,
    });
    objects.push({
      head: `<</Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/Length ${compressed.length}>>`,
      stream: compressed,
    });
    objects.push({
      head: `<</Length ${content.length}>>`,
      stream: new Uint8Array([...content].map((c) => c.charCodeAt(0) & 0xff)),
    });
  }
  objects[1] = { head: `<</Type/Pages/Kids[${kids.join(' ')}]/Count ${pages.length}>>` };
  return assemble(objects);
}

/** Encodes an already-made JPEG as a one-page PDF (image fills the page).
 *  CMYK JPEGs go in as DCTDecode DeviceCMYK — the print PDF; RGB JPEGs as
 *  DeviceRGB, a much smaller lossy sibling of the Flate page. JPEG data
 *  carries its own orientation, so no row flip happens here. */
export function encodePdfDct(
  jpeg: Uint8Array,
  W: number,
  H: number,
  cmyk: boolean,
): Uint8Array {
  const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
  return assemble([
    { head: '<</Type/Catalog/Pages 2 0 R>>' },
    { head: '<</Type/Pages/Kids[3 0 R]/Count 1>>' },
    {
      head: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Resources<</XObject<</Im0 4 0 R>>>>/Contents 5 0 R>>`,
    },
    {
      head: `<</Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/${cmyk ? 'DeviceCMYK' : 'DeviceRGB'}/BitsPerComponent 8/Filter/DCTDecode/Length ${jpeg.length}>>`,
      stream: jpeg,
    },
    { head: `<</Length ${content.length}>>`, stream: new Uint8Array([...content].map((c) => c.charCodeAt(0) & 0xff)) },
  ]);
}
