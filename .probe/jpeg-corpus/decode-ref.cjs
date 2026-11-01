
const { loadImage, createCanvas } = require('@napi-rs/canvas');
const fs = require('fs');
const dir = process.argv[2];
const join = (...p) => p.join('/');
(async () => {
  const meta = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jpg'))) {
    const img = await loadImage(join(dir, f));
    const c = createCanvas(img.width, img.height);
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    fs.writeFileSync(join(dir, 'skia-rgba', f.replace(/\.jpg$/, '.rgba')), Buffer.from(x.getImageData(0, 0, img.width, img.height).data));
    meta.push({ f: f.replace(/\.jpg$/, ''), w: img.width, h: img.height });
    console.log('decoded', f, img.width + 'x' + img.height);
  }
  fs.writeFileSync(join(dir, '..', 'skia-rgba', 'meta.json'), JSON.stringify(meta));
})().catch((e) => { console.error(e); process.exit(1); });
