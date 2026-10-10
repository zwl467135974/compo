// FNV-1a + channel sums over a PNG — the acceptance comparator for
// "editor render === CLI render, bit-for-bit".
// usage: node pixel-hash.cjs <png>
const { loadImage } = require('@napi-rs/canvas');

const file = process.argv[2];
(async () => {
  const img = await loadImage(file);
  const cv = require('@napi-rs/canvas').createCanvas(img.width, img.height);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let fnv = 0x811c9dc5;
  let sr = 0, sg = 0, sb = 0, sa = 0;
  for (let i = 0; i < d.length; i += 4) { sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; sa += d[i + 3]; }
  for (let i = 0; i < d.length; i++) { fnv ^= d[i]; fnv = Math.imul(fnv, 0x01000193) >>> 0; }
  console.log(JSON.stringify({ file, w: cv.width, h: cv.height, fnv: fnv >>> 0, sr, sg, sb, sa }));
})();
