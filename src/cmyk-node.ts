/**
 * CMYK profile discovery (Node fs) — split from src/cmyk.ts so the engine
 * (parsing, transforms, proof lookups) stays importable from the browser
 * editor, which loads profiles over its backend instead.
 */
import { parseIcc, type IccProfile } from './cmyk.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, isAbsolute, basename } from 'node:path';

/** Lists CMYK output profiles found on this machine: Windows' own color
 *  folder (SWOP ships there) plus COMPO_CMYK_PROFILES paths (os-separated). */
export function listCmykProfiles(): Array<{ name: string; path: string; description: string }> {
  const dirs = [
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'spool', 'drivers', 'color'),
    ...(process.env.COMPO_CMYK_PROFILES ?? '').split(';').filter(Boolean).map((p) => resolve(p)),
  ];
  const out: Array<{ name: string; path: string; description: string }> = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!/\.(icc|icm)$/i.test(file)) continue;
      const path = join(dir, file);
      const key = file.toLowerCase();
      if (seen.has(key)) continue;
      try {
        const bytes = readFileSync(path);
        if (bytes.length < 132) continue;
        if (bytes.toString('latin1', 16, 20).trim() !== 'CMYK') continue;
        const profile = parseIcc(new Uint8Array(bytes));
        seen.add(key);
        out.push({ name: file.replace(/\.(icc|icm)$/i, ''), path, description: profile.description });
      } catch {
        // non-CMYK or unreadable — not a candidate
      }
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Loads a CMYK profile by name (from listCmykProfiles) or path. */
export function loadCmykProfile(nameOrPath: string): { name: string; path: string; profile: IccProfile } {
  let path = nameOrPath;
  if (!isAbsolute(path)) {
    const hit = listCmykProfiles().find((p) => p.name.toLowerCase() === nameOrPath.toLowerCase());
    if (!hit) throw new Error(`no CMYK profile named "${nameOrPath}" (compo cmyk list shows what's installed)`);
    path = hit.path;
  }
  const profile = parseIcc(new Uint8Array(readFileSync(path)));
  if (profile.colorSpace !== 'CMYK') throw new Error(`${path} is not a CMYK output profile`);
  return { name: basename(path).replace(/\.(icc|icm)$/i, ''), path, profile };
}
