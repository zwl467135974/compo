// sanity: does thin() reduce a fat bar / crossing to 1px lines?
const W = 60, H = 40;
const m = new Uint8Array(W * H);
// horizontal bar rows 15-20 (6px thick), cols 5-54
for (let y = 15; y <= 20; y++) for (let x = 5; x <= 54; x++) m[y * W + x] = 1;
// vertical bar cols 25-30, rows 5-34 (crossing)
for (let y = 5; y <= 34; y++) for (let x = 25; x <= 30; x++) m[y * W + x] = 1;
const x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1;
const at = (x: number, y: number): number => (x < x0 || x > x1 || y < y0 || y > y1 ? 0 : m[y * W + x]);
const dx = [0, 1, 1, 1, 0, -1, -1, -1];
const dy = [-1, -1, 0, 1, 1, 1, 0, -1];
let changed = true, iter = 0;
while (changed) {
  changed = false; iter++;
  for (const phase of [0, 1]) {
    const del: number[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!m[y * W + x]) continue;
      const n: number[] = [];
      for (let k = 0; k < 8; k++) n.push(at(x + dx[k], y + dy[k]));
      const B = n.reduce((p, q) => p + q, 0);
      if (B < 2 || B > 6) continue;
      let A = 0;
      for (let k = 0; k < 8; k++) if (n[k] === 0 && n[(k + 1) % 8] === 1) A++;
      if (A !== 1) continue;
      if (phase === 0) { if (n[0] * n[2] * n[4] !== 0 || n[2] * n[4] * n[6] !== 0) continue; }
      else { if (n[0] * n[2] * n[6] !== 0 || n[0] * n[4] * n[6] !== 0) continue; }
      del.push(y * W + x);
    }
    for (const i of del) m[i] = 0;
    if (del.length) changed = true;
  }
}
console.log('iterations:', iter);
let n = 0;
const rows: string[] = [];
for (let y = 0; y < H; y++) {
  let row = '';
  for (let x = 0; x < W; x++) { row += m[y * W + x] ? '#' : '.'; n += m[y * W + x]; }
  rows.push(row);
}
console.log('skeleton px:', n);
console.log(rows.join('\n'));
