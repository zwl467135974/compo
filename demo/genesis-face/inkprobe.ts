import { createCanvas, loadImage } from '@napi-rs/canvas';
const solo = await loadImage('D:/work/compo/demo/genesis-face/outline-solo.png');
const c = createCanvas(solo.width, solo.height);
c.getContext('2d').drawImage(solo, 0, 0);
const d = c.getContext('2d').getImageData(0, 0, solo.width, solo.height).data;
for (const y of [266, 298]) {
  const darks: number[] = [];
  for (let x = 100; x < 620; x++) {
    const p = (y * solo.width + x) * 4;
    const lum = 0.3*d[p] + 0.59*d[p+1] + 0.11*d[p+2];
    if (lum < 160) darks.push(x);
  }
  const runs: string[] = [];
  let s = darks[0], prev = darks[0];
  for (const x of darks.slice(1)) {
    if (x - prev > 6) { runs.push(s + '-' + prev); s = x; }
    prev = x;
  }
  if (darks.length) runs.push(s + '-' + prev);
  console.log('y=' + y, 'ink runs:', runs.join('  '));
}
