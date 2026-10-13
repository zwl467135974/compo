/**
 * Dual-target zlib (RFC 1950) — the one compression dependency of the deep
 * codecs (PNG-16, EXR). Node uses node:zlib; the browser/WebView path uses
 * CompressionStream, whose 'deflate' IS the zlib container. The Node import
 * is hidden from bundlers behind a Function-constructed specifier so the
 * editor bundle never tries to resolve it.
 */

/* Structural Web-streams dialect (the two tsconfigs disagree on which lib
 * declares these — the shapes are what we actually use). */
interface PipeCodec {
  readable: unknown;
  writable: unknown;
}
interface WebStreams {
  ReadableStream: new (src: { start(c: { enqueue(v: Uint8Array): void; close(): void }): void }) => unknown;
  WritableStream: new (sink: { write(chunk: Uint8Array): void }) => unknown;
  CompressionStream: new (f: 'deflate' | 'gzip') => PipeCodec;
  DecompressionStream: new (f: 'deflate' | 'gzip') => PipeCodec;
}

type Zlib = {
  deflateSync: (u8: Uint8Array) => Uint8Array;
  inflateSync: (u8: Uint8Array) => Uint8Array;
  gunzipSync: (u8: Uint8Array) => Uint8Array;
};

let node: Zlib | null = null;
async function loadNode(): Promise<Zlib | null> {
  if (node) return node;
  if (typeof process !== 'undefined' && (process as { versions?: { node?: string } }).versions?.node) {
    const dyn = new Function('s', 'return import(s)') as (s: string) => Promise<Zlib>;
    node = await dyn('node:zlib');
    return node;
  }
  return null;
}

async function streamThrough(u8: Uint8Array, codec: PipeCodec, g: WebStreams): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const source = new g.ReadableStream({
    start(controller): void {
      controller.enqueue(u8);
      controller.close();
    },
  });
  const target = new g.WritableStream({
    write(chunk): void {
      chunks.push(chunk);
      total += chunk.length;
    },
  });
  const piped = (source as { pipeThrough(c: unknown): { pipeTo(s: unknown): Promise<void> } })
    .pipeThrough(codec as never)
    .pipeTo(target as never);
  await piped;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** zlib-compress (level choice is not parity-relevant — only the inflated bytes are). */
export async function zlibDeflate(u8: Uint8Array): Promise<Uint8Array> {
  const z = await loadNode();
  if (z) return z.deflateSync(u8);
  const g = globalThis as unknown as WebStreams;
  if (!g.CompressionStream) throw new Error('no zlib available (neither node:zlib nor CompressionStream)');
  return streamThrough(u8, new g.CompressionStream('deflate'), g);
}

/** zlib-decompress. Throws on corrupt input on both targets. */
export async function zlibInflate(u8: Uint8Array): Promise<Uint8Array> {
  const z = await loadNode();
  if (z) return z.inflateSync(u8);
  const g = globalThis as unknown as WebStreams;
  if (!g.DecompressionStream) throw new Error('no zlib available (neither node:zlib nor DecompressionStream)');
  return streamThrough(u8, new g.DecompressionStream('deflate'), g);
}

/** gzip-decompress (the bundled Camera Raw tables asset). */
export async function gzipInflate(u8: Uint8Array): Promise<Uint8Array> {
  const z = await loadNode();
  if (z) return z.gunzipSync(u8);
  const g = globalThis as unknown as WebStreams;
  if (!g.DecompressionStream) throw new Error('no gzip available (neither node:zlib nor DecompressionStream)');
  return streamThrough(u8, new g.DecompressionStream('gzip'), g);
}
