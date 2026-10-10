// Pixel-level diff between two PNGs of the same size.
// usage: node pixel-diff.cjs <a.png> <b.png>
const { loadImage, createCanvas } = require('@napi-rs/canvas');

const [aFile, bFile] = process.argv.slice(2);
(async () => {
  const load = async (f) => {
    const img = await loadImage(f);
    const cv = createCanvas(img.width, img.height);
    cv.getContext('2d').drawImage(img, 0, 0);
    return { d: cv.getContext('2d').getImageData(0, 0, img.width, img.height).data, n: img.width * img.height };
  };
  const a = await load(aFile);
  const b = await load(bFile);
  if (a.n !== b.n) { console.error('size mismatch'); process.exit(1); }
  // RGB of α=0 pixels is unobservable in compositing (src-over with a=0
  // leaves the destination untouched) and rasters disagree on it legally —
  // compare α everywhere, RGB only where either side has α>0.
  let diff = 0, maxDelta = 0, ignored = 0;
  const deltas = new Map();
  for (let i = 0; i < a.d.length; i += 4) {
    const transparentPair = a.d[i + 3] === 0 && b.d[i + 3] === 0;
    for (let ch = 0; ch < 4; ch++) {
      if (transparentPair && ch < 3) { ignored++; continue; }
      const delta = Math.abs(a.d[i + ch] - b.d[i + ch]);
      if (delta > 0) {
        diff++;
        deltas.set(delta, (deltas.get(delta) ?? 0) + 1);
        if (delta > maxDelta) maxDelta = delta;
      }
    }
  }
  console.log(JSON.stringify({
    totalBytes: a.d.length,
    diffBytes: diff,
    ignoredTransparentRgbBytes: ignored,
    diffPercent: +(100 * diff / a.d.length).toFixed(4),
    maxDelta,
    histogram: [...deltas.entries()].sort((x, y) => x[0] - y[0]),
  }, null, 2));
})();
