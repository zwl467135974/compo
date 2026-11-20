// zoomed crops of the overlay regions: forehead arch / chest / shoulders / ears
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';

const lineArt = await loadImage('demo/portrait.compo/images/line-art.png');
const owner = await loadImage('demo/portrait.compo/images/owner-fixes.png');
const W = 1424, H = 1796;
const tag = String(Date.now() % 100000);

const crop = async (name: string, x0: number, y0: number, x1: number, y1: number, zoom = 2) => {
  const cw = Math.round((x1 - x0) * zoom), ch = Math.round((y1 - y0) * zoom);
  const c = createCanvas(cw, ch);
  const ctx = c.getContext('2d');
  // white base
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(lineArt, x0, y0, x1 - x0, y1 - y0, 0, 0, cw, ch);
  // owner in red: read region, tint
  const oc = createCanvas(x1 - x0, y1 - y0);
  const octx = oc.getContext('2d');
  octx.drawImage(owner, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
  const od = octx.getImageData(0, 0, x1 - x0, y1 - y0);
  for (let i = 0; i < od.data.length; i += 4) {
    if (od.data[i + 3] > 40) { od.data[i] = 220; od.data[i + 1] = 20; od.data[i + 2] = 20; }
  }
  const tmp = createCanvas(cw, ch);
  tmp.getContext('2d').drawImage(oc, 0, 0, cw, ch);
  ctx.drawImage(tmp, 0, 0);
  const out = `demo/genesis-face/crop-${name}-${tag}.png`;
  writeFileSync(out, c.toBuffer('image/png'));
  console.log(out);
};

await crop('arch', 400, 200, 1000, 560, 2);
await crop('chest', 480, 800, 980, 1100, 2);
await crop('shoulder-L', 140, 850, 620, 1050, 2);
await crop('ear-L', 380, 460, 620, 700, 3);
await crop('ear-R', 820, 440, 1060, 680, 3);
