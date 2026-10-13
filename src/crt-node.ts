/**
 * Node-side Camera Raw tables loader: read the bundled gz asset, gunzip,
 * reconstruct once. Dual-target note: the browser fetches
 * /assets/camera-raw-tables.gz and feeds setCrtTables from main.ts.
 */
import { gunzipSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconstructCrtTables, setCrtTables, getCrtTables } from './crt.js';

/** Loads the tables once; subsequent calls are free. */
export function ensureCrtTables(): Uint8Array {
  const hit = getCrtTables();
  if (hit) return hit;
  const root = process.env.COMPO_ASSETS
    ?? resolve(dirname(fileURLToPath(import.meta.url)), '../assets');
  const file = resolve(root, 'camera-raw-tables.gz');
  if (!existsSync(file)) {
    throw new Error(`camera-raw: measured tables missing at ${file} (expected assets/camera-raw-tables.gz)`);
  }
  const tables = reconstructCrtTables(new Uint8Array(gunzipSync(readFileSync(file))));
  setCrtTables(tables);
  return tables;
}
