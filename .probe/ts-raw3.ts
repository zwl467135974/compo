import { createCanvas, loadImage } from '@napi-rs/canvas';
async function main() {
  function mk1(w: number, h: number) { const cv = createCanvas(w, h); const x = cv.getContext('2d'); const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#2a3a4a'); g.addColorStop(1, '#1a2430'); x.fillStyle = g; x.fillRect(0, 0, w, h); x.fillStyle = '#f2efe9'; x.beginPath(); x.ellipse(w*0.45, h*0.55, w*0.22, h*0.3, -0.2, 0, 6.3); x.fill(); x.fillStyle = '#ddd6c8'; x.fillRect(w*0.2, h*0.7, w*0.5, h*0.2); return cv.toBuffer('image/png'); }
  function mk2(w: number, h: number) { const cv = createCanvas(w, h); const x = cv.getContext('2d'); for (let y = 0; y < h; y += 3) { x.fillStyle = 'rgba(' + ((y*13)%256) + ',' + ((y*7+40)%256) + ',' + ((y*3+200)%256) + ',' + (0.4 + 0.6*((y/3)%2)) + ')'; x.fillRect(0, y, w, 3); } x.fillStyle = '#fff'; x.beginPath(); x.arc(w*0.5, h*0.5, Math.min(w,h)*0.28, 0, 6.3); x.fill(); return cv.toBuffer('image/png'); }
  const { mlPreprocess } = await import('../src/ml-matte-core.js');
  const ort = await import('onnxruntime-node');
  for (const [name, mk] of [['blob', mk1], ['bands', mk2]] as const) for (const model of ['u2netp', 'u2net']) {
    const img = await loadImage(mk(352, 288));
    const cv = createCanvas(img.width, img.height); const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
    const N = model === 'birefnet_lite' ? 1024 : 320;
    const chw = mlPreprocess(rgba, img.width, img.height, { input: N, norm: model === 'birefnet_lite' ? 'imagenet' : 'unit', post: model === 'birefnet_lite' ? 'direct' : 'minmax' });
    const session = await ort.InferenceSession.create('models/' + model + '.onnx');
    const feeds: Record<string, ort.Tensor> = {}; feeds[session.inputNames[0]] = new ort.Tensor('float32', chw, [1, 3, N, N]);
    const out = await session.run(feeds);
    const raw = out[session.outputNames[0]].data as Float32Array;
    let h = 0; for (let i = 0; i < raw.length; i++) { const b = new Uint8Array(new Float32Array([raw[i]]).buffer); for (const v of b) h = (h * 31 + v) | 0; }
    console.log(name, model.padEnd(10), 'mid', raw[raw.length >> 1], 'last', raw[raw.length - 1], 'hash', h);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
