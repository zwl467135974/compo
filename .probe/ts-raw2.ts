import { createCanvas, loadImage } from '@napi-rs/canvas';
async function main() {
  function makePhoto(w: number, h: number) { const cv = createCanvas(w, h); const x = cv.getContext('2d'); const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#2a3a4a'); g.addColorStop(1, '#1a2430'); x.fillStyle = g; x.fillRect(0, 0, w, h); x.fillStyle = '#f2efe9'; x.beginPath(); x.ellipse(w*0.45, h*0.55, w*0.22, h*0.3, -0.2, 0, 6.3); x.fill(); x.fillStyle = '#ddd6c8'; x.fillRect(w*0.2, h*0.7, w*0.5, h*0.2); return cv.toBuffer('image/png'); }
  const { mlPreprocess } = await import('../src/ml-matte-core.js');
  const img = await loadImage(makePhoto(360, 300));
  const cv = createCanvas(img.width, img.height); const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
  const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
  const chw = mlPreprocess(rgba, img.width, img.height, { input: 320, norm: 'unit', post: 'minmax' });
  const ort = await import('onnxruntime-node');
  for (const opts of [{}, { intraOpNumThreads: 1 }, { intraOpNumThreads: 4 }, { graphOptimizationLevel: 'disabled' as const }]) {
    const session = await ort.InferenceSession.create('models/u2net.onnx', opts);
    const feeds: Record<string, ort.Tensor> = {}; feeds[session.inputNames[0]] = new ort.Tensor('float32', chw, [1, 3, 320, 320]);
    const out = await session.run(feeds);
    const raw = out[session.outputNames[0]].data as Float32Array;
    console.log(JSON.stringify(opts).padEnd(40), 'mid', raw[raw.length >> 1], 'last', raw[raw.length - 1]);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
