/**
 * stroke-record-audit — 数位板 owner gate ①的度量端: read a compo-strokes
 * export (or a manifest with layer strokes) and report, per stroke, the
 * sample density (dropped points show up as long consecutive-point gaps on
 * fast strokes) and the pressure profile (a dead pen shows as constant
 * pressure — 1.0 is the >0-fallback for pens without Windows Ink, 0.5 is
 * the mouse default). Run it on strokes drawn by hand with the tablet.
 * Run: npx tsx scripts/stroke-record-audit.ts <compo-strokes.json|manifest.json>
 */
import { readFileSync } from 'node:fs';

interface Pt { x: number; y: number; p?: number }
interface Rec { layer?: string; brush?: unknown; points: Pt[]; seed?: number }
interface File { format?: string; strokes?: Rec[]; layers?: Array<{ id?: string; strokes?: Rec[] }> }

const path = process.argv[2];
if (!path) {
  console.error('usage: npx tsx scripts/stroke-record-audit.ts <compo-strokes.json|manifest.json>');
  process.exit(2);
}
const f = JSON.parse(readFileSync(path, 'utf8')) as File;
const records: Array<Rec & { layer: string }> = [];
if (Array.isArray(f.strokes)) {
  for (const r of f.strokes) records.push({ ...r, layer: r.layer ?? '?' });
} else if (Array.isArray(f.layers)) {
  for (const l of f.layers) for (const r of l.strokes ?? []) records.push({ ...r, layer: l.id ?? '?' });
}
if (records.length === 0) {
  console.error('no stroke records found (not a compo-strokes export or a painted manifest)');
  process.exit(2);
}

const GAP_PX = 20; // consecutive-point gap that means samples were lost mid-stroke
const dist = (a: Pt, b: Pt): number => Math.hypot(b.x - a.x, b.y - a.y);

let suspect = 0;
const rows: string[] = [];
const pressureDead = { all1: 0, allHalf: 0 };
for (let i = 0; i < records.length; i++) {
  const r = records[i];
  const pts = r.points;
  let len = 0, maxGap = 0, gaps = 0;
  for (let k = 1; k < pts.length; k++) {
    const d = dist(pts[k - 1], pts[k]);
    len += d;
    if (d > maxGap) maxGap = d;
    if (d > GAP_PX) gaps++;
  }
  // v2 stroke records carry `pressure`; the legacy display path carries `p`
  const ps = pts.map((q) => (q as Pt & { pressure?: number }).pressure ?? q.p ?? 1);
  const pMin = Math.min(...ps), pMax = Math.max(...ps);
  const distinct = new Set(ps.map((v) => v.toFixed(3))).size;
  const flags: string[] = [];
  if (pts.length >= 2 && gaps > 0) flags.push(`GAP×${gaps}(max ${maxGap.toFixed(0)}px)`);
  if (distinct === 1) {
    if (pMin === 1) { flags.push('PRESSURE=1恒定(回退值→Windows Ink未生效?)'); pressureDead.all1++; }
    else if (pMin === 0.5) { flags.push('PRESSURE=0.5恒定(鼠标默认→设备未被识别为笔)'); pressureDead.allHalf++; }
    else flags.push(`PRESSURE恒定${pMin}`);
  }
  if (flags.length > 0) suspect++;
  rows.push(`#${String(i).padStart(3)} layer=${r.layer} n=${String(pts.length).padStart(4)} len=${len.toFixed(0).padStart(5)}px maxGap=${maxGap.toFixed(1)}px p∈[${pMin.toFixed(2)},${pMax.toFixed(2)}] distinct=${distinct}${flags.length ? '  ⚠ ' + flags.join(', ') : ''}`);
}

console.log(`stroke-record-audit: ${records.length} 条笔画 · 阈值 GAP>${GAP_PX}px`);
console.log(rows.join('\n'));
const dead = pressureDead.all1 === records.length || pressureDead.allHalf === records.length;
console.log(`\n结论: 丢点嫌疑 ${suspect ? suspect : 0} 条; 压感: ${dead ? '失效(全程恒定 — 检查驱动 Windows Ink)' : pressureDead.all1 + pressureDead.allHalf > 0 ? `部分笔画恒定(${pressureDead.all1 + pressureDead.allHalf}/${records.length})` : '有效(随力度变化)'}`);
console.log(`GATE①(零丢点+压感通道): ${suspect === 0 && !dead ? 'PASS' : 'SUSPECT — 见上方 ⚠ 行'}`);
if (suspect > 0 || dead) process.exit(1);
