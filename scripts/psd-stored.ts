/** Extract the stored composite of a psd/psb to PNG (default scratch/d1-<name>/stored.png)
 *  Run: npx tsx scripts/psd-stored.ts <file.psd|psb> [out.png] */
import { createCanvas } from '@napi-rs/canvas';
import { readPsd } from 'ag-psd';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { parsePsb, type PsbCanvas } from '../src/psb.js';
type Cv = { width: number; height: number; toDataURL: (t: string) => string };
const file = resolve(process.argv[2]);
const out = process.argv[3] ?? `scratch/d1-${basename(file).replace(/\.(psd|psb)$/i, '')}/stored.png`;
const buf = new Uint8Array(readFileSync(file));
const cv = extname(file).toLowerCase() === '.psb'
  ? ((parsePsb(buf, (w: number, h: number) => createCanvas(w, h) as unknown as PsbCanvas, { flattenOnly: true }) as { canvas?: Cv | null }).canvas ?? null)
  : ((readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true }) as { canvas?: Cv | null }).canvas ?? null);
if (!cv) throw new Error('no stored composite');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.from(cv.toDataURL('image/png').split(',')[1], 'base64'));
console.log('wrote', out, cv.width + 'x' + cv.height);
