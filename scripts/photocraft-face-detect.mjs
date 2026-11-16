import { spawn } from 'node:child_process';
// drives photocraft-cli (the desktop build — the ZCode panel's wasm build
// has no face detection) headless: doc.open + image.detectFaces (YuNet
// five landmarks). The portable exe lives outside the repo (tmp-photocraft/).
import { writeFileSync } from 'node:fs';
const proc = spawn('D:/work/compo/tmp-photocraft/photocraft-cli.exe', ['serve', '--automation-read-root', 'D:/work/compo'], { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
const pending = new Map();
proc.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  }
});
const send = (id, method, params) => new Promise((r) => { pending.set(id, r); proc.stdin.write(JSON.stringify({ id, method, params }) + '\n'); });
const wt = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ timeout: true }), ms))]);
const open = await wt(send(1, 'doc.open', { path: 'demo/genesis-face/compare/images/real-id.png' }), 30000);
const faces = await wt(send(2, 'engine.execute', { command: 'image.detectFaces', params: { minScore: 0.3, sampleAllLayers: false } }), 60000);
writeFileSync('D:/work/compo/demo/genesis-face/yunet-landmarks.json', JSON.stringify({ source: 'photocraft-cli 0.23.1 image.detectFaces (YuNet/libfacedetection, minScore 0.3)', photo: 'real-id.png 236x299', result: faces }, null, 1));
console.log('landmarks saved, faces:', faces?.result?.faces?.length, 'score:', faces?.result?.faces?.[0]?.score?.toFixed(3));
proc.kill();
process.exit(0);
