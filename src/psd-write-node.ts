/**
 * Node file-streaming PSD exporter — wraps `exportPsdStream` with a disk-backed
 * `PsdStreamSink`: compressed layer channels spill sequentially to a temporary
 * file as each layer finishes and are streamed back in 256 KiB chunks when the
 * layer channel section is written, then composite RLE streams row-by-row with
 * seek-patched header/row-count tables. Peak RAM stays O(1 layer).
 */
import { closeSync, openSync, readSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Manifest } from './types.js';
import type { AssetMap, ComposePlatform, Surface } from './compose.js';
import { exportPsdStream, type PsdExportReport, type PsdStreamSink } from './psd-write.js';

function writeAllSync(fd: number, buf: Uint8Array, position?: number): void {
  let written = 0;
  while (written < buf.byteLength) {
    const n = position === undefined
      ? writeSync(fd, buf, written, buf.byteLength - written)
      : writeSync(fd, buf, written, buf.byteLength - written, position + written);
    if (n <= 0) throw new Error('short write while streaming PSD');
    written += n;
  }
}

export function exportPsdToFile(
  manifest: Manifest,
  assets: AssetMap,
  platform: ComposePlatform,
  outPath: string,
  composite?: Surface,
): { bytesWritten: number; report: PsdExportReport } {
  const spillPath = join(tmpdir(), `compo-psd-spill-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  const outFd = openSync(outPath, 'w');
  let spillFd: number | null = openSync(spillPath, 'w+');
  let offset = 0;
  let spillBytes = 0;

  try {
    const sink: PsdStreamSink = {
      get offset() {
        return offset;
      },
      write(chunk: Uint8Array) {
        if (chunk.byteLength === 0) return;
        writeAllSync(outFd, chunk, offset);
        offset += chunk.byteLength;
      },
      writeAt(pos: number, chunk: Uint8Array) {
        if (chunk.byteLength === 0) return;
        writeAllSync(outFd, chunk, pos);
      },
      stageChannel(chunk: Uint8Array) {
        if (chunk.byteLength === 0) return;
        writeAllSync(spillFd!, chunk, spillBytes);
        spillBytes += chunk.byteLength;
      },
      flushStagedChannels() {
        if (spillBytes > 0) {
          const copyBuf = new Uint8Array(256 * 1024);
          let readPos = 0;
          while (readPos < spillBytes) {
            const want = Math.min(copyBuf.byteLength, spillBytes - readPos);
            const n = readSync(spillFd!, copyBuf, 0, want, readPos);
            if (n <= 0) throw new Error('unexpected EOF on PSD channel spill');
            writeAllSync(outFd, copyBuf.subarray(0, n), offset);
            offset += n;
            readPos += n;
          }
        }
        closeSync(spillFd!);
        spillFd = null;
        try { unlinkSync(spillPath); } catch { /* best-effort cleanup */ }
      },
    };
    const report = exportPsdStream(manifest, assets, platform, sink, composite);
    return { bytesWritten: offset, report };
  } finally {
    closeSync(outFd);
    if (spillFd !== null) {
      try { closeSync(spillFd); } catch { /* ignore */ }
      try { unlinkSync(spillPath); } catch { /* ignore */ }
    }
  }
}
