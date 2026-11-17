import { createCanvas, loadImage } from '@napi-rs/canvas';
const photo = await loadImage('demo/genesis-face/compare/images/real-id.png');
const PW = photo.width;
const pc = createCanvas(PW, photo.height); pc.getContext('2d').drawImage(photo, 0, 0);
const pd = pc.getContext('2d').getImageData(0, 0, PW, photo.height).data;
const isSkin = (x: number, y: number): boolean => {
  const p = (y * PW + x) * 4;
  const r = pd[p], g = pd[p+1], b = pd[p+2];
  return r >= 138 && r - b >= 24 && r - b <= 62 && r - g >= 14 && r - g <= 48 && g >= b;
};
const isHair = (x: number, y: number): boolean => {
  const p = (y * PW + x) * 4;
  const l = 0.3*pd[p] + 0.59*pd[p+1] + 0.11*pd[p+2];
  return l < 110;
};
console.log('== A. 每行：皮肤run [x0,x1]（脸型） vs 发外缘（发型） ==');
for (const y of [70, 85, 100, 110, 120, 130, 140, 150, 160, 170, 180]) {
  // longest skin run
  let b0 = -1, b1 = -1, bN = 0, r0 = -1, r1 = -1;
  for (let x = 0; x <= PW; x++) {
    const s = x < PW && isSkin(x, y);
    if (s) { if (r0 < 0) r0 = x; r1 = x; }
    else if (r0 >= 0 && (x - r1 > 3 || x === PW)) { const n = r1 - r0 + 1; if (n > bN) { bN = n; b0 = r0; b1 = r1; } r0 = -1; }
  }
  // hair extent (dark from both edges)
  let l = -1, rr = -1;
  for (let x = 0; x < PW; x++) if (isHair(x, y)) { l = x; break; }
  for (let x = PW - 1; x >= 0; x--) if (isHair(x, y)) { rr = x; break; }
  const cx = 118, faceH = 126, yH = 59;
  const t = ((y - yH) / faceH).toFixed(2);
  console.log(`y=${y} t=${t} skin[${b0},${b1}] half=${((b1-b0)/2).toFixed(0)} c=${((b0+b1)/2).toFixed(0)} | hair[${l},${rr}]`);
}
console.log('== B. 耳区色彩（耳屏位置 y≈115-135，脸缘外 5-15px） ==');
for (const [name, x0, x1, y0, y1] of [['左耳区', 60, 78, 112, 135], ['右耳区', 158, 176, 112, 135]] as Array<[string, number, number, number, number]>) {
  let skin = 0, hair = 0, other = 0, tot = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    tot++;
    if (isSkin(x, y)) skin++;
    else if (isHair(x, y)) hair++;
    else other++;
  }
  console.log(`${name}: skin ${((skin/tot)*100).toFixed(0)}% hair ${((hair/tot)*100).toFixed(0)}% other ${((other/tot)*100).toFixed(0)}%`);
}
console.log('== C. 分缝位置：发冠顶行的暗缝/亮缝中心 ==');
for (const y of [26, 30, 34, 38, 42]) {
  // find the brightest (scalp/part) or the darkest gap in x 100..136
  let bestX = 0, bestL = -1;
  for (let x = 100; x <= 136; x++) {
    const p = (y * PW + x) * 4;
    const l = 0.3*pd[p] + 0.59*pd[p+1] + 0.11*pd[p+2];
    if (l > bestL) { bestL = l; bestX = x; }
  }
  console.log(`y=${y} 最亮点 x=${bestX} luma=${bestL.toFixed(0)}`);
}
