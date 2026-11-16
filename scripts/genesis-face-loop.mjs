import { createCanvas } from '@napi-rs/canvas';
import { renderHead } from '../src/paint/facetemplate.js';
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';

// 1. render the drawn face at the photo head box, 2x
const W = 236 * 2, H = 158 * 2;
const cv = createCanvas(W, H);
const ctx = cv.getContext('2d');
const id = ctx.getImageData(0, 0, W, H);
renderHead(id.data, W, H, { w: W, h: H, mode: 'render', turn: 0, lightDeg: 90, elev: 40, ambient: 0.55 });
ctx.putImageData(id, 0, 0);
writeFileSync('tmp-photocraft/drawn-face-2x.png', cv.toBuffer('image/png'));

// 2. compo-rs facelandmarks on the drawn face
const { execFileSync } = await import('node:child_process');
const out = execFileSync('D:/work/compo/engine-rs/target/release/compo-rs.exe', ['facelandmarks', 'D:/work/compo/tmp-photocraft/drawn-face-2x.png'], { encoding: 'utf8' });
const drawnFaces = JSON.parse(out);

// 3. photo ground truth (the compo detection run earlier)
const photoDoc = JSON.parse(readFileSync('D:/work/compo/demo/genesis-face/face-landmarks.json', 'utf8'));
const photoFaces = Array.isArray(photoDoc) ? photoDoc : photoDoc.result.faces;
const photoFace = photoFaces[0];
const keys = ['rightEye', 'leftEye', 'nose', 'mouthRight', 'mouthLeft'];

// 4. unify: the drawn render is 2x of the photo head box placed at photo (0, 20)
const drawn = drawnFaces[0];
const px = (v) => v / 2;
const py = (v) => v / 2 + 20;
const dBox = drawn.rect.map((v, i) => i % 2 === 0 ? v / 2 : v / 2 + (i === 3 ? 20 : 0));
// landmark photo coords
const dl = {
  rightEye: [px(drawn.landmarks[0][0]), py(drawn.landmarks[0][1])],
  leftEye: [px(drawn.landmarks[1][0]), py(drawn.landmarks[1][1])],
  nose: [px(drawn.landmarks[2][0]), py(drawn.landmarks[2][1])],
  mouthRight: [px(drawn.landmarks[3][0]), py(drawn.landmarks[3][1])],
  mouthLeft: [px(drawn.landmarks[4][0]), py(drawn.landmarks[4][1])],
};
const pl = {};
keys.forEach((k, i) => { pl[k] = photoFace.landmarks[i]; });

console.log('landmark        drawn(photo px)   photo truth      Δx      Δy');
for (const k of keys) {
  const dx = dl[k][0] - pl[k][0], dy = dl[k][1] - pl[k][1];
  console.log(`${k.padEnd(14)} (${dl[k][0].toFixed(1)},${dl[k][1].toFixed(1)})       (${pl[k][0].toFixed(1)},${pl[k][1].toFixed(1)})   ${dx >= 0 ? '+' : ''}${dx.toFixed(1)}  ${dy >= 0 ? '+' : ''}${dy.toFixed(1)}`);
}
const dScore = drawn.score, pScore = photoFace.score;
console.log(`\ndetection score: drawn face ${dScore.toFixed(3)}  photo face ${pScore.toFixed(3)}`);
