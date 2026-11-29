/**
 * The task card's clean project, rebuilt in place: the paper, the photo
 * (hidden) and the original line art — so that the batch runs again from
 * the start. The two pictures are read into memory BEFORE the folder goes:
 * the photo and the ink exist only there.
 *
 * This is the one script that may delete under the card. Never point a
 * "make a project" script at cases/task-corpus/portrait-painted-001/proj.
 *
 * Run, from the repo root:
 *   npx tsx scripts/painted-portrait-clean.ts [card dir]
 *   npx tsx src/cli.ts painted-portrait cases/task-corpus/portrait-painted-001/proj cases/task-corpus/portrait-painted-001/portrait.json --print > cases/task-corpus/portrait-painted-001/reference-ops.json
 *   npx tsx src/cli.ts painted-portrait cases/task-corpus/portrait-painted-001/proj cases/task-corpus/portrait-painted-001/portrait.json
 *   npx tsx src/cli.ts render cases/task-corpus/portrait-painted-001/proj -o cases/task-corpus/portrait-painted-001/deliverable.png
 *   npx tsx scripts/task-accept-portrait-painted001.ts cases/task-corpus/portrait-painted-001
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CARD } from './painted-portrait-look.js';

const card = resolve(process.argv[2] ?? CARD);
const proj = resolve(card, 'proj');
const photo = readFileSync(resolve(proj, 'images', 'photo.png'));
const ink = readFileSync(resolve(proj, 'images', 'ink.png'));
const old = JSON.parse(readFileSync(resolve(proj, 'manifest.json'), 'utf8')) as { format: string; version: number; canvas: { width: number; height: number } };
rmSync(proj, { recursive: true, force: true });
mkdirSync(resolve(proj, 'images'), { recursive: true });
writeFileSync(resolve(proj, 'images', 'photo.png'), photo);
writeFileSync(resolve(proj, 'images', 'ink.png'), ink);
writeFileSync(resolve(proj, 'manifest.json'), JSON.stringify({
  format: old.format, version: old.version, canvas: old.canvas,
  layers: [
    { id: 'paper', kind: 'solid', name: '画布底色', solid: { color: [244, 241, 236] } },
    { id: 'photo', kind: 'image', name: '照片', imageFile: 'images/photo.png', visible: false },
    { id: 'ink', kind: 'image', name: '线稿原稿', imageFile: 'images/ink.png' },
  ],
}, null, 2) + '\n');
console.log(`clean project at ${proj} (photo ${photo.length} bytes, ink ${ink.length} bytes)`);
