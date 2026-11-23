// per-region feature refinement (owner's order): faceDetail re-renders
// the named region at scale x and box-averages it back onto paint-base.
// usage: npx tsx demo/coloring-face-detail.ts eyeL,eyeR 5
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const regions = (process.argv[2] ?? 'eyeL,eyeR').split(',');
const scale = Number(process.argv[3] ?? 5);
await applyOps(root, [{ op: 'faceDetail', id: 'photo-ref', into: 'paint-base', regions, scale }]);
// review crops per region (the head-box space: paint-base at (240,160))
const proj = loadProject(root);
const pb = proj.manifest.layers.find((l) => l.id === 'paint-base');
const img = await loadImage(root + '/' + pb.imageFile);
const c = createCanvas(img.width, img.height);
c.getContext('2d').drawImage(img, 0, 0);
const tag = String(Date.now() % 100000);
const out = `demo/genesis-face/detail-${regions.join('-')}-${tag}.png`;
writeFileSync(out, c.toBuffer('image/png'));
console.log(out);
