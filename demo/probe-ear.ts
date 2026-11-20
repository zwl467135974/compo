import { readFileSync } from 'node:fs';
const f = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
for (const side of ['earRowsL', 'earRowsR'] as const) {
  const rows: Array<[number, number, number]> = f.ownerFace[side] ?? [];
  console.log(`${side}: ${rows.length} rows`);
  rows.filter((_, i) => i % 6 === 0).forEach(([yF, oF, iF]) => {
    console.log(`  y=${(yF * 1796) | 0} outer=${(oF * 1424) | 0} inner=${(iF * 1424) | 0}`);
  });
}
