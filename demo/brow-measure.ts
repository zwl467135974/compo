// measure the photo's right brow dark-run span vs the painted brow span
import { loadImage, createCanvas } from '@napi-rs/canvas';
const photo = await loadImage('demo/portrait.compo/images/photo-base.png');
const paint = await loadImage('demo/portrait.compo/images/paint-base.png');
for (const [name, img, ox, oy] of [['photo', photo, 0, 0], ['paint', paint, -240, -160]] as Array<[string, typeof photo, number, number]>) {
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height).data;
  // scan the brow rows in doc space y 440-470: dark span x 700-900
  for (const y of [446, 452, 458]) {
    let x0 = -1, x1 = -1;
    for (let x = 700; x <= 920; x++) {
      const i = ((y + oy) * img.width + (x + ox)) * 4;
      const luma = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (luma < 150) { if (x0 < 0) x0 = x; x1 = x; }
    }
    if (x0 >= 0) console.log(`${name} y${y}: dark span ${x0}-${x1} (w ${x1 - x0})`);
    else console.log(`${name} y${y}: none`);
  }
  console.log('---');
}
