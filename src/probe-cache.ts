/**
 * The probe render cache — one composite per document revision, keyed by
 * CONTENT, so the agent loop (apply → render → probe → adjust → probe)
 * never re-renders pixels that didn't change.
 *
 * Key: sha256 over the manifest bytes plus the mtime:size stamp of every
 * referenced render input. A hit is a revision match, not a timestamp
 * guess — any op that moves a pixel moves the key.
 *
 * Two tiers:
 * - in-process memo: the MCP server is long-lived, so compo_probe between
 *   two compo_apply calls pays only the readout. One entry per project
 *   (the latest revision), FIFO-evicted over a 512 MB budget.
 * - disk sidecar for the CLI's one-shot processes: the 8-bit composite
 *   round-trips as a raw RGBA file (u32 width + u32 height + W·H·4 bytes,
 *   written/read through putImageData/getImageData) under COMPO_PROBE_CACHE
 *   (default ~/.compo/probe-cache), ≥1 MP documents only — below that the
 *   render costs less than the write. Raw beats a PNG container by an
 *   order of magnitude on BOTH sides (a real composite encodes to PNG in
 *   ~300 ms at 1.9 MP — more than the render itself — while the raw write
 *   is ~15 ms), and exactness is constructive: no codec round-trip at all.
 *   Deep planes stay process-local: no cheap lossless container for floats.
 *
 * A memo hit REPLACES the entry when the 8-bit and deep probes of one
 * revision interleave — the second probe re-renders its own kind. Mixed
 * deep/8-bit probing of one revision is rare; the map stays one entry per
 * project.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { renderInputFiles } from './render.js';
import type { Manifest } from './types.js';

export interface ProbeCacheEntry {
  key: string;
  width: number;
  height: number;
  /** logical pixel bytes held (for the memo budget) */
  bytes: number;
  /** the dithered 8-bit composite (8-bit probes) */
  canvas?: Canvas;
  /** the float composite, premultiplied straight-alpha sRGB (deep probes) */
  plane?: Float32Array;
}

const memo = new Map<string, ProbeCacheEntry>(); // resolved root → latest revision
const MEMO_BUDGET = 512 * 1024 * 1024;

/** The call counters (mutated by probe.ts — it knows which tier answered). */
export const probeCacheCounters = { memoHits: 0, fullRenders: 0, sparseRenders: 0, sidecarHits: 0 };

export function probeCacheInfo(): { memoEntries: number; memoHits: number; fullRenders: number; sparseRenders: number; sidecarHits: number } {
  return { memoEntries: memo.size, ...probeCacheCounters };
}

export function resetProbeCache(): void {
  memo.clear();
  probeCacheCounters.memoHits = 0;
  probeCacheCounters.fullRenders = 0;
  probeCacheCounters.sparseRenders = 0;
  probeCacheCounters.sidecarHits = 0;
}

/** The revision key, or null when the project can't be keyed (unreadable
 *  manifest, missing input) — callers fall through to the full render,
 *  which surfaces the loader's proper error. */
export function projectKey(root: string, manifestBytes: Buffer): string | null {
  try {
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as Manifest;
    const h = createHash('sha256');
    h.update('compo-probe-cache-1\0');
    h.update(manifestBytes);
    for (const file of renderInputFiles(manifest)) {
      // bigint stat: ns-resolution stamps, matching render.ts's asset cache —
      // a same-tick same-size rewrite must move the key
      const st = statSync(resolve(root, file), { bigint: true });
      h.update(`\0${file}:${st.mtimeMs}:${st.size}`);
    }
    return h.digest('hex');
  } catch {
    return null;
  }
}

/** LRU-touched hit: only an exact revision match returns the entry. */
export function memoGet(root: string, key: string): ProbeCacheEntry | undefined {
  const resolved = resolve(root);
  const hit = memo.get(resolved);
  if (!hit || hit.key !== key) return undefined;
  memo.delete(resolved);
  memo.set(resolved, hit);
  return hit;
}

export function memoPut(root: string, entry: ProbeCacheEntry): void {
  const resolved = resolve(root);
  memo.delete(resolved);
  memo.set(resolved, entry);
  let total = 0;
  for (const e of memo.values()) total += e.bytes;
  while (total > MEMO_BUDGET && memo.size > 1) {
    const oldest = memo.keys().next().value as string;
    total -= memo.get(oldest)!.bytes;
    memo.delete(oldest);
  }
}

function sidecarDir(): string {
  const env = process.env.COMPO_PROBE_CACHE?.trim();
  return env || join(homedir(), '.compo', 'probe-cache');
}

const SIDECAR_MIN_PIXELS = 1_000_000;
const SIDECAR_BUDGET = 1024 * 1024 * 1024;

/** The cached composite as a live canvas, or null (missing/corrupt — a
 *  corrupt entry unlinks itself and falls through to a full render). */
export async function sidecarGet(root: string, key: string): Promise<Canvas | null> {
  const p = join(sidecarDir(), `${key}.raw`);
  if (!existsSync(p)) return null;
  try {
    const buf = readFileSync(p);
    if (buf.length < 8) throw new Error('short');
    const w = buf.readUInt32LE(0);
    const h = buf.readUInt32LE(4);
    if (w === 0 || h === 0 || w * h > (1 << 28) || buf.length !== 8 + w * h * 4) throw new Error('bad header');
    const cv = createCanvas(w, h);
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(w, h);
    Buffer.from(id.data.buffer, id.data.byteOffset, id.data.byteLength).set(buf.subarray(8));
    ctx.putImageData(id as never, 0, 0);
    const now = new Date();
    try { utimesSync(p, now, now); } catch { /* LRU stamp best-effort */ }
    return cv;
  } catch {
    try { unlinkSync(p); } catch { /* nothing to clean up */ }
    return null;
  }
}

/** Writes the composite through to the sidecar; best-effort — a cache must
 *  never break a probe (read-only homedir, full disk → silently skip). */
export function sidecarPut(key: string, canvas: Canvas): void {
  if (canvas.width * canvas.height < SIDECAR_MIN_PIXELS) return;
  try {
    const ctx = canvas.getContext('2d');
    const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(canvas.width, 0);
    head.writeUInt32LE(canvas.height, 4);
    const bytes = Buffer.concat([head, Buffer.from(id.data.buffer, id.data.byteOffset, id.data.byteLength)]);
    const dir = sidecarDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${key}.raw`), bytes);
    // keep the disk footprint bounded: drop the oldest stamped entries
    let total = bytes.length;
    const entries: Array<{ p: string; at: number; size: number }> = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.raw')) continue;
      const p = join(dir, f);
      try {
        const st = statSync(p);
        entries.push({ p, at: st.mtimeMs, size: st.size });
        total += st.size;
      } catch { /* raced with another process's prune */ }
    }
    entries.sort((a, b) => a.at - b.at);
    for (const e of entries) {
      if (total <= SIDECAR_BUDGET) break;
      try { unlinkSync(e.p); total -= e.size; } catch { /* already gone */ }
    }
  } catch { /* best-effort by contract */ }
}
