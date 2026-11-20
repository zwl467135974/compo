import { readFileSync } from 'node:fs';
const f = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const st: Array<Array<[number, number]>> = f.ownerFace.tracedStrokes;
st.forEach((s, i) => {
  const x0 = s[0][0] * 1424, y0 = s[0][1] * 1796;
  if (y0 > 500) return; // the top-area strokes only
  console.log(`stroke ${i}: n=${s.length} first=(${x0 | 0},${y0 | 0}) last=(${(s[s.length - 1][0] * 1424) | 0},${(s[s.length - 1][1] * 1796) | 0})`);
  console.log('  pts:', s.filter((_, k) => k % 3 === 0).map(([a, b]) => `(${(a * 1424) | 0},${(b * 1796) | 0})`).join(' '));
});
