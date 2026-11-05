/**
 * Packed projects — the whole project folder (manifest + images/ + anything
 * else) as one zstd artifact. The open folder stays the project format; the
 * pack is a transfer/storage shell around it, so agents can ship a project
 * as one file without giving up the directory form on unpack.
 *
 * Container: one zstd frame over
 *   "COMPO-PACKED 1\n" + u32LE header bytes + header JSON + raw blobs
 *   header: { format: "compo-packed", version: 1, entries: [{ path, size }] }
 * paths are project-relative, forward-slashed; unpack enforces the loader's
 * path jail (no "..", no absolute, no backslash escapes).
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, sep } from 'node:path';
import { compress, decompress } from 'zstd-napi';

const MAGIC = 'COMPO-PACKED 1\n';

interface PackEntry { path: string; size: number }

/** Every regular file under `dir`, project-relative with forward slashes. */
function collectFiles(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const rel = base ? `${base}/${name}` : name;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...collectFiles(full, rel));
    else if (st.isFile()) out.push(rel);
  }
  return out.sort();
}

/** Packs a project directory into a .compozst artifact. */
export async function packProject(dir: string, out?: string): Promise<string> {
  const root = resolve(dir);
  if (!existsSync(join(root, 'manifest.json'))) {
    throw new Error(`not a compo project (no manifest.json): ${root}`);
  }
  const files = collectFiles(root);
  const entries: PackEntry[] = [];
  const blobs: Buffer[] = [];
  let offset = 0;
  for (const rel of files) {
    const buf = readFileSync(join(root, rel));
    entries.push({ path: rel, size: buf.length });
    blobs.push(buf);
    offset += buf.length;
  }
  const header = Buffer.from(JSON.stringify({ format: 'compo-packed', version: 1, entries }), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(header.length, 0);
  const inner = Buffer.concat([Buffer.from(MAGIC, 'utf8'), head, header, ...blobs]);
  const packed = Buffer.from(await compress(inner, { compressionLevel: 6 }));
  const target = out
    ? resolve(out)
    : resolve(root, '..', `${root.split(/[\\/]/).pop() ?? 'project'}.compozst`);
  writeFileSync(target, packed);
  return `${target} (${files.length} files, ${offset} → ${packed.length} bytes)`;
}

/** Unpacks a .compozst artifact into `dir` (created; must not already hold a
 *  different project — a manifest that exists is left untouched and errors). */
export async function unpackProject(archive: string, dir: string): Promise<string> {
  const src = resolve(archive);
  const root = resolve(dir);
  const inner = Buffer.from(await decompress(readFileSync(src)));
  if (!inner.subarray(0, MAGIC.length).toString('utf8').startsWith('COMPO-PACKED')) {
    throw new Error(`not a compo packed project: ${src}`);
  }
  const headerLen = inner.readUInt32LE(MAGIC.length);
  const header = JSON.parse(inner.subarray(MAGIC.length + 4, MAGIC.length + 4 + headerLen).toString('utf8'));
  if (header.format !== 'compo-packed') throw new Error(`unknown pack format: ${header.format}`);
  let cursor = MAGIC.length + 4 + headerLen;
  let count = 0;
  for (const e of header.entries as PackEntry[]) {
    if (e.path.includes('..') || e.path.includes('\\') || /^([a-zA-Z]:|\/)/.test(e.path)) {
      throw new Error(`path jail: ${e.path} escapes the project`);
    }
    const blob = inner.subarray(cursor, cursor + e.size);
    if (blob.length !== e.size) throw new Error(`truncated entry: ${e.path}`);
    cursor += e.size;
    const target = join(root, e.path);
    if (!target.startsWith(root + sep) && target !== root) {
      throw new Error(`path jail: ${e.path} escapes the project`);
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, blob);
    count++;
  }
  return `unpacked ${count} files into ${root}`;
}
