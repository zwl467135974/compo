import { readFileSync } from 'node:fs';
import { scaleFit, headSpecFromFit } from '../../src/paint/face-fit.js';
import { splineHalfAt } from '../../src/paint/facetemplate.js';

const fit = JSON.parse(readFileSync('demo/genesis-face/face-fit.json', 'utf8'));
const S = 3, W = 236 * S, H = 163 * S;
const sfit = scaleFit(fit, W, H);
const spec: any = { w: W, h: H, ...headSpecFromFit(sfit), paper: fit.paper ?? [244, 241, 236] };
console.log('rowRatios:', JSON.stringify(spec.rowRatios));
console.log('earBands.right:', JSON.stringify(spec.earBands?.right?.top?.toFixed(3)), JSON.stringify(spec.earBands?.right?.bot?.toFixed(3)));
const tbl: Array<[number, number]> = spec.outlineRAnchors ?? spec.outlineAnchors;
console.log('R anchors n=' + tbl.length);
for (const [t, v] of tbl) console.log(`  t=${t.toFixed(3)} v=${v.toFixed(4)}`);
const band = spec.earBands?.right;
const outside = tbl.filter(([tt]: [number, number]) => tt < band.top - 0.03 || tt > band.bot + 0.05);
const src = outside.length >= 4 ? outside : tbl;
console.log('filtered n=' + src.length, 'range', src[0][0].toFixed(3), '..', src[src.length-1][0].toFixed(3));
for (let t = 0.25; t <= 1.0; t += 0.05) console.log(`  spline(${t.toFixed(2)}) = ${(splineHalfAt(src, t) * 100).toFixed(1)}%`);
