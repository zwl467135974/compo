// restore the mouth ink: the v3 band-flood erased the connected thin lip
// lines wholesale (they hung off a fat core's ink network). Re-render the
// parametric line art and paste ONLY the mouth-box ink back.
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
const root = 'demo/portrait.compo';
const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
delete fit.ownerFace;
const proj = loadProject(root);
const photoRef = proj.manifest.layers.find((l) => l.id === 'photo-ref') as { faceFit?: unknown };
// the render needs the fit on the source layer
const patch = photoRef.faceFit ? null : { op: 'updateLayer' as const, id: 'photo-ref', patch: { faceFit: fit } };
const { drawFaceOutline } = await import('../src/paint/face-outline.js');
const { portraitOutlineSpec } = await import('./portrait-frame.js');
const spec = portraitOutlineSpec(fit, 1424, 1796);
const fresh = createCanvas(1424, 1796);
const fctx = fresh.getContext('2d');
const fimg = fctx.createImageData(1424, 1796);
drawFaceOutline(fimg.data, 1424, 1796, spec);
fctx.putImageData(fimg, 0, 0);
// the current ink
const la = await loadImage(root + '/images/line-art.png');
const c = createCanvas(1424, 1796);
const ctx = c.getContext('2d');
ctx.drawImage(la, 0, 0);
// paste the fresh mouth-box ink over — white-to-alpha first (the fresh
// render is opaque paper; only the ink may land)
const crop = createCanvas(200, 44);
const cctx = crop.getContext('2d');
cctx.drawImage(fresh, 612, 678, 200, 44, 0, 0, 200, 44);
const cd = cctx.getImageData(0, 0, 200, 44);
for (let i = 0; i < 200 * 44; i++) {
  const L = 0.299 * cd.data[i * 4] + 0.587 * cd.data[i * 4 + 1] + 0.114 * cd.data[i * 4 + 2];
  cd.data[i * 4] = 46; cd.data[i * 4 + 1] = 42; cd.data[i * 4 + 2] = 38;
  cd.data[i * 4 + 3] = Math.max(0, Math.min(255, Math.round((255 - L) / 212 * 255)));
}
cctx.putImageData(cd, 0, 0);
ctx.drawImage(crop, 612, 678);
const out = root + '/images/line-art.png';
writeFileSync(out, c.toBuffer('image/png'));
await applyOps(root, [{ op: 'replaceImage', id: 'line-art', source: out }]);
if (patch) await applyOps(root, [patch]);
console.log('mouth ink restored');
