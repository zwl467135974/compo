/**
 * The Genesis track's asset pipeline (docs/genesis.zh-CN.md): the web is the
 * asset library. Search the keyless CC0/public-domain APIs (Openverse,
 * Wikimedia Commons), download into a local cache library, and import into a
 * project as a normal image layer with the license metadata recorded in the
 * project's credits.json. Red lines (owner-settled 2026-11-12): no watermark
 * bypass, no paywall circumvention, no redistribution of raw assets — the
 * license travels with the asset; plain scraping is out of scope.
 *
 * Node-side only (fetch + fs) — reached through the MCP tools
 * compo_asset_search / compo_asset_import.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const UA = 'compo-assets/1.0 (deterministic compositor; asset retrieval per docs/genesis)';
const DOWNLOAD_CAP = 80 * 1024 * 1024;
/** ND excluded everywhere: compositing is a derivative work. */
const OPENVERSE_ANY = 'cc0,pdm,by,by-sa';

export type AssetSource = 'openverse' | 'wikimedia';

export interface AssetHit {
  source: AssetSource;
  /** stable id within the source (search → import round-trip) */
  id: string;
  title: string;
  creator: string;
  /** normalized SPDX-ish tag, e.g. "CC0 1.0", "CC BY-SA 4.0", "Public domain" */
  license: string;
  /** direct full-res file URL */
  url: string;
  thumb?: string;
  /** the landing page the license is readable on */
  sourcePage: string;
  width: number;
  height: number;
}

export interface LicenseInfo { tag: string; free: boolean }

export function normalizeOpenverseLicense(license: string, version?: string | null): LicenseInfo {
  const v = version || '4.0';
  switch (license) {
    case 'cc0': return { tag: 'CC0 1.0', free: true };
    case 'pdm': return { tag: 'Public Domain Mark 1.0', free: true };
    case 'by': return { tag: `CC BY ${v}`, free: true };
    case 'by-sa': return { tag: `CC BY-SA ${v}`, free: true };
    default: return { tag: license || 'unknown', free: false };
  }
}

/** Wikimedia's LicenseShortName is free text — classify, don't trust. */
export function normalizeWikimediaLicense(shortName: string): LicenseInfo {
  const s = (shortName || '').toLowerCase();
  if (!s) return { tag: 'unknown', free: false };
  if (s.includes('cc0') || s.includes('public domain') || /\bpd\b/.test(s)) return { tag: 'Public domain', free: true };
  const m = s.match(/cc by-sa(?:[- ])?([\d.]+)?|cc by(?:[- ])?([\d.]+)?|attribution(?:[- ])?([\d.]+)?/);
  if (m) {
    if (s.includes('nd') || s.includes('nc')) return { tag: shortName, free: false };
    const v = (m[1] || m[2] || m[3] || '4.0').trim();
    return { tag: s.includes('sa') ? `CC BY-SA ${v}` : `CC BY ${v}`, free: true };
  }
  return { tag: shortName, free: false };
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** strip the thin HTML Wikimedia wraps credits in */
function stripHtml(s: unknown): string {
  return str(s).replace(/<[^>]*>/g, '').trim();
}

export function parseOpenverse(body: unknown, opts: { minW: number; minH: number }): AssetHit[] {
  const results = (body as { results?: unknown[] })?.results ?? [];
  const hits: AssetHit[] = [];
  for (const r of results) {
    const o = r as Record<string, unknown>;
    const lic = normalizeOpenverseLicense(str(o.license), str(o.license_version) || null);
    if (!lic.free) continue;
    const w = num(o.width);
    const h = num(o.height);
    const url = str(o.url);
    if (!url || w < opts.minW || h < opts.minH) continue;
    hits.push({
      source: 'openverse',
      id: str(o.id) || url,
      title: str(o.title) || '(untitled)',
      creator: str(o.creator) || '(unknown)',
      license: lic.tag,
      url,
      thumb: str(o.thumbnail) || undefined,
      sourcePage: str(o.foreign_landing_url) || url,
      width: w,
      height: h,
    });
  }
  return hits;
}

export function parseWikimedia(body: unknown, opts: { minW: number; minH: number }): AssetHit[] {
  const pages = (body as { query?: { pages?: Record<string, unknown> } })?.query?.pages ?? {};
  const hits: AssetHit[] = [];
  for (const p of Object.values(pages)) {
    const o = p as Record<string, unknown>;
    const info = (o.imageinfo as Array<Record<string, unknown>> | undefined)?.[0];
    if (!info) continue;
    const meta = (info.extmetadata as Record<string, { value?: unknown }> | undefined) ?? {};
    const lic = normalizeWikimediaLicense(str(meta.LicenseShortName?.value));
    if (!lic.free) continue;
    const url = str(info.url);
    const w = num(info.width);
    const h = num(info.height);
    if (!url || w < opts.minW || h < opts.minH) continue;
    hits.push({
      source: 'wikimedia',
      id: typeof o.pageid === 'number' ? String(o.pageid) : (str(o.pageid) || url),
      title: stripHtml(o.title),
      creator: stripHtml(meta.Artist?.value) || '(unknown)',
      license: lic.tag,
      url,
      thumb: str(info.thumburl) || undefined,
      sourcePage: str(info.descriptionurl) || url,
      width: w,
      height: h,
    });
  }
  return hits;
}

export interface SearchOpts {
  query: string;
  /** license floor: 'cc0' (default) | 'pdm' | 'by' | 'any' (CC BY/BY-SA + PD —
   *  ND/NC never: compositing is a derivative work) */
  license?: 'cc0' | 'pdm' | 'by' | 'any';
  source?: AssetSource | 'all';
  minW?: number;
  minH?: number;
  count?: number;
}

export async function searchAssets(opts: SearchOpts): Promise<AssetHit[]> {
  const q = opts.query.trim();
  if (!q) throw new Error('asset search: query required');
  const minW = Math.max(1, opts.minW ?? 1);
  const minH = Math.max(1, opts.minH ?? 1);
  const count = Math.min(24, Math.max(1, opts.count ?? 8));
  const want = opts.source ?? 'all';
  const license = opts.license ?? 'cc0';
  const tasks: Promise<AssetHit[]>[] = [];
  if (want === 'all' || want === 'openverse') {
    const lic = license === 'any' ? OPENVERSE_ANY : license;
    tasks.push(fetchJson(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&license=${lic}&page_size=${Math.min(50, count * 3)}`)
      .then((b) => parseOpenverse(b, { minW, minH })));
  }
  if (want === 'all' || want === 'wikimedia') {
    tasks.push(fetchJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(`${q} filetype:bitmap`)}&gsrnamespace=6&gsrlimit=${Math.min(50, count * 3)}&prop=imageinfo&iiprop=url%7Csize%7Cextmetadata&iiurlwidth=320`)
      .then((b) => parseWikimedia(b, { minW, minH })));
  }
  const settled = await Promise.allSettled(tasks);
  const hits = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []));
  // wider first (poster assets), then stable by id for deterministic output
  hits.sort((a, b) => (b.width * b.height - a.width * a.height) || (a.id < b.id ? -1 : 1));
  return hits.slice(0, count);
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`asset search: ${res.status} from ${new URL(url).host}`);
  return await res.json();
}

/** The local asset cache library — download once, reuse offline for free. */
export function assetCacheDir(): string {
  const dir = process.env.COMPO_ASSET_CACHE ?? join(homedir(), '.compo', 'assets');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function cachePathFor(url: string): string {
  const clean = url.split(/[?#]/)[0];
  const ext = (extname(clean) || '.bin').toLowerCase().slice(0, 8);
  return join(assetCacheDir(), createHash('sha256').update(clean).digest('hex').slice(0, 32) + ext);
}

/** Raster magic sniff — reject HTML error pages / SVG / anything the engines
 *  can't composite. */
export function sniffRaster(bytes: Uint8Array): 'png' | 'jpeg' | 'gif' | 'webp' | null {
  if (bytes.length < 4) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'gif';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'webp';
  return null;
}

export interface CreditEntry {
  file: string;
  title: string;
  creator: string;
  license: string;
  sourcePage: string;
  url: string;
  retrievedAt: string;
}

function readCredits(root: string): CreditEntry[] {
  const p = join(root, 'credits.json');
  if (!existsSync(p)) return [];
  try {
    const v = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    return Array.isArray(v) ? (v as CreditEntry[]) : [];
  } catch {
    return [];
  }
}

function writeCredits(root: string, entries: CreditEntry[]): void {
  writeFileSync(join(root, 'credits.json'), `${JSON.stringify(entries, null, 1)}\n`, 'utf8');
}

export interface ImportOpts {
  projectDir: string;
  url: string;
  title?: string;
  creator?: string;
  license?: string;
  sourcePage?: string;
  layerName?: string;
}

export interface ImportResult {
  layerId: string;
  file: string;
  width: number;
  height: number;
  cachePath: string;
  fromCache: boolean;
}

/** Download (or reuse the cache), normalize to a PNG layer, apply the atomic
 *  addLayer op, and record the license in the project's credits.json. */
export async function importAsset(opts: ImportOpts): Promise<ImportResult> {
  const root = resolve(opts.projectDir);
  const url = opts.url;
  if (!/^https?:\/\//.test(url)) throw new Error('asset import: url must be http(s)');
  const cachePath = cachePathFor(url);
  let bytes: Buffer;
  let fromCache = false;
  if (existsSync(cachePath)) {
    bytes = readFileSync(cachePath);
    fromCache = true;
  } else {
    const res = await fetch(url, { headers: { 'user-agent': UA } });
    if (!res.ok) throw new Error(`asset import: ${res.status} from ${new URL(url).host}`);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > DOWNLOAD_CAP) throw new Error(`asset import: ${url} is ${len} bytes — cap is ${DOWNLOAD_CAP}`);
    bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > DOWNLOAD_CAP) throw new Error(`asset import: ${url} exceeded the ${DOWNLOAD_CAP}-byte cap`);
    if (bytes.length < 64) throw new Error(`asset import: ${url} returned ${bytes.length} bytes — not a raster`);
    writeFileSync(cachePath, bytes);
  }
  const kind = sniffRaster(bytes);
  if (!kind) throw new Error(`asset import: ${url} is not a raster the engines can composite (png/jpeg/gif/webp only)`);
  // normalize to a real PNG beside the cache entry — addLayer's imageSource
  // stages from a file path (images/<id>.png in the project)
  const { loadImage, createCanvas } = await import('@napi-rs/canvas');
  const img = await loadImage(bytes);
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  const normPath = `${cachePath}.png`;
  writeFileSync(normPath, cv.toBuffer('image/png'));
  const base = `asset-${createHash('sha256').update(url).digest('hex').slice(0, 10)}`;
  let id = base;
  try {
    // same asset imported twice → suffix, not a duplicate-id failure
    const { loadProject } = await import('./loader.js');
    const layers = loadProject(root).manifest.layers;
    if (layers.some((l) => l.id === base)) {
      let n = 2;
      while (layers.some((l) => l.id === `${base}-${n}`)) n++;
      id = `${base}-${n}`;
    }
  } catch { /* a project applyOps can't load yet — no collision possible */ }
  const { applyOps } = await import('./ops.js');
  await applyOps(root, [{
    op: 'addLayer',
    layer: { id, kind: 'image', name: opts.layerName ?? opts.title ?? id },
    imageSource: normPath,
  } as never]);
  const file = `images/${id}.png`;
  const credits = readCredits(root).filter((e) => e.file !== file);
  credits.push({
    file,
    title: opts.title ?? '(untitled)',
    creator: opts.creator ?? '(unknown)',
    license: opts.license ?? 'unknown — record it or replace the asset',
    sourcePage: opts.sourcePage ?? url,
    url,
    retrievedAt: new Date().toISOString(),
  });
  writeCredits(root, credits);
  return { layerId: id, file, width: img.width, height: img.height, cachePath, fromCache };
}
