/**
 * Warp Text geometry — Photoshop's fifteen warp presets as single bicubic
 * Bezier patches: each style's control grid follows bend / horizontal /
 * vertical distortion, every style is the identity at bend 0 and continuous
 * in the bend. Ported grid-for-grid from a clean-room reference whose grids
 * were measured against Photoshop's own renders (arc stays circular in
 * pixels; the other offsets scale with the box; vertical warps swap axes).
 * Pure math, no DOM.
 */
import type { TextWarpStyle } from '../../src/types.js';

export type WarpStyleId = TextWarpStyle;

/** Photoshop's menu order. */
export const WARP_PRESETS: WarpStyleId[] = [
  'arc', 'arcLower', 'arcUpper', 'arch', 'bulge',
  'shellLower', 'shellUpper', 'flag', 'wave', 'fish',
  'rise', 'fisheye', 'inflate', 'squeeze', 'twist',
];

export const WARP_LABELS: Record<WarpStyleId, string> = {
  arc: '扇形', arcLower: '下弧', arcUpper: '上弧', arch: '拱形', bulge: '凸起',
  shellLower: '下壳', shellUpper: '上壳', flag: '旗帜', wave: '波浪', fish: '鱼形',
  rise: '上升', fisheye: '鱼眼', inflate: '膨胀', squeeze: '挤压', twist: '扭转',
};

/** A 4×4 control grid in box units (0..1, y down), row-major: [row][col] = [x, y]. */
type Grid = number[][][];

const cloneRow = (row: number[][]): number[][] => row.map((p) => [p[0], p[1]]);

const restGrid = (): Grid => {
  const g: Grid = [];
  for (let j = 0; j < 4; j++) {
    const row: number[][] = [];
    for (let i = 0; i < 4; i++) row.push([i / 3, j / 3]);
    g.push(row);
  }
  return g;
};

/** A horizontal edge at height y bent into a circular arc of |b|·π that
 *  keeps its chord (b in -1..1, h = box height / width). */
const edgeArc = (y: number, b: number, up: boolean, h: number): number[][] => {
  if (Math.abs(b) < 1e-9) {
    return [0, 1, 2, 3].map((i) => [i / 3, y]);
  }
  const th = Math.abs(b) * Math.PI;
  const k = ((4 / 3) * Math.tan(th / 4) * 0.5) / Math.sin(th / 2);
  const s = (b > 0) === up ? -1 : 1;
  const c = Math.cos(th / 2);
  const n = Math.sin(th / 2);
  const dy = (s * k * n) / h;
  return [[0, y], [k * c, y + dy], [1 - k * c, y + dy], [1, y]];
};

/** Arc: every row is a circular arc of |b|·π around one centre; the inside
 *  edge keeps its chord and the radii grow by the box height. */
const arcGrid = (b: number, h: number): Grid => {
  if (Math.abs(b) < 1e-9) return restGrid();
  const up = b > 0;
  const th = Math.abs(b) * Math.PI;
  const r = 0.5 / Math.sin(th / 2);
  const k = (4 / 3) * Math.tan(th / 4);
  const s = up ? -1 : 1;
  const cy = up ? h + r * Math.cos(th / 2) : -r * Math.cos(th / 2);
  const g: Grid = [];
  for (let j = 0; j < 4; j++) {
    const v = j / 3;
    const big = r + h * (up ? 1 - v : v);
    const at = (a: number): number[] => [0.5 + big * Math.sin(a), cy + s * big * Math.cos(a)];
    const tangent = (a: number): number[] => [Math.cos(a), -s * Math.sin(a)];
    const p0 = at(-th / 2);
    const p3 = at(th / 2);
    const t0 = tangent(-th / 2);
    const t1 = tangent(th / 2);
    const l = k * big;
    const pts = [p0, [p0[0] + l * t0[0], p0[1] + l * t0[1]], [p3[0] - l * t1[0], p3[1] - l * t1[1]], p3];
    g.push(pts.map((p) => [p[0], p[1] / h]));
  }
  return g;
};

const blendRows = (top: number[][], bottom: number[][]): Grid => {
  const g: Grid = [];
  for (let j = 0; j < 4; j++) {
    const t = j / 3;
    g.push(top.map((p, i) => [
      p[0] + (bottom[i][0] - p[0]) * t,
      p[1] + (bottom[i][1] - p[1]) * t,
    ]));
  }
  return g;
};

/** The h/v distortion pass + the vertical axis swap (applied last). */
const distort = (g: Grid, hd: number, vd: number, vertical: boolean): Grid => {
  // vertical distortion: the top and bottom rows scale about their end
  // points' midpoint (by 1 ∓ vd); the middle rows follow by the blend
  if (vd !== 0) {
    const moved = (row: number[][], s: number): number[][] => {
      const mx = (row[0][0] + row[3][0]) / 2;
      const my = (row[0][1] + row[3][1]) / 2;
      return row.map((p) => [
        mx + (p[0] - mx) * s - p[0],
        my + (p[1] - my) * s - p[1],
      ]);
    };
    const d0 = moved(g[0], 1 - vd);
    const d3 = moved(g[3], 1 + vd);
    for (let j = 0; j < 4; j++) {
      const t = j / 3;
      for (let i = 0; i < 4; i++) {
        g[j][i][0] += d0[i][0] + (d3[i][0] - d0[i][0]) * t;
        g[j][i][1] += d0[i][1] + (d3[i][1] - d0[i][1]) * t;
      }
    }
  }
  // horizontal distortion: each column scales about its end points' midpoint
  // by 1 + hd·(2i/3 − 1)
  if (hd !== 0) {
    for (let i = 0; i < 4; i++) {
      const s = 1 + hd * ((2 * i) / 3 - 1);
      const mx = (g[0][i][0] + g[3][i][0]) / 2;
      const my = (g[0][i][1] + g[3][i][1]) / 2;
      for (const row of g) {
        row[i] = [mx + (row[i][0] - mx) * s, my + (row[i][1] - my) * s];
      }
    }
  }
  // vertical orientation: the same grid with the axes swapped
  if (vertical) {
    const out: Grid = [];
    for (let j = 0; j < 4; j++) {
      const row: number[][] = [];
      for (let i = 0; i < 4; i++) row.push([g[i][j][1], g[i][j][0]]);
      out.push(row);
    }
    return out;
  }
  return g;
};

const presetGrid = (style: WarpStyleId, b: number, hd: number, vd: number, vertical: boolean, aspect: number): Grid => {
  const h = vertical ? 1 / aspect : aspect;
  const HD = vertical ? vd : hd;
  const VD = vertical ? hd : vd;
  const g = restGrid();
  switch (style) {
    case 'arc':
      return distort(arcGrid(b, h), HD, VD, vertical);
    case 'arch':
      return distort([0, 1, 2, 3].map((j) => edgeArc(j / 3, b, true, h)), HD, VD, vertical);
    case 'bulge':
      return distort(blendRows(edgeArc(0, b, true, h), edgeArc(1, b, false, h)), HD, VD, vertical);
    case 'arcLower':
      return distort(blendRows(cloneRow(g[0]), edgeArc(1, b, false, h)), HD, VD, vertical);
    case 'arcUpper':
      return distort(blendRows(edgeArc(0, b, true, h), cloneRow(g[3])), HD, VD, vertical);
    case 'shellLower': {
      const a = arcGrid(-b, h);
      g[3] = cloneRow(a[3]);
      g[2][0] = [a[2][0][0], a[2][0][1]];
      g[2][3] = [a[2][3][0], a[2][3][1]];
      return distort(g, HD, VD, vertical);
    }
    case 'shellUpper': {
      const a = arcGrid(b, h);
      g[0] = cloneRow(a[0]);
      g[1][0] = [a[1][0][0], a[1][0][1]];
      g[1][3] = [a[1][3][0], a[1][3][1]];
      return distort(g, HD, VD, vertical);
    }
    case 'flag':
      for (const row of g) {
        row[1][1] -= 2 * b;
        row[2][1] += 2 * b;
      }
      break;
    case 'wave':
      for (const row of g.slice(1, 3)) {
        row[1][1] += (4 / 3) * b;
        row[2][1] -= (4 / 3) * b;
      }
      break;
    case 'fish':
      for (const [row, f] of [[g[0], -2], [g[1], -2 / 3], [g[2], 2 / 3], [g[3], 2]] as Array<[number[][], number]>) {
        row[1][1] += f * b;
        row[2][1] -= f * b;
      }
      break;
    case 'rise':
      for (const row of g) {
        row[0][1] += 2 * b;
        row[1][1] += 2 * b;
      }
      break;
    case 'fisheye':
      for (const [j, i, dx, dy] of [[1, 1, -1, -1], [1, 2, 1, -1], [2, 1, -1, 1], [2, 2, 1, 1]] as Array<[number, number, number, number]>) {
        g[j][i][0] += dx * (2 / 3) * b;
        g[j][i][1] += dy * (2 / 3) * b;
      }
      break;
    case 'inflate':
    case 'squeeze': {
      const s = style === 'inflate' ? 1 : -1;
      for (const p of g[0].slice(1, 3)) p[1] -= b / 3;
      for (const p of g[3].slice(1, 3)) p[1] += b / 3;
      for (const row of g.slice(1, 3)) {
        row[0][0] -= (s * b) / 3;
        row[3][0] += (s * b) / 3;
      }
      for (const [j, i, dx, dy] of [[1, 1, -1, -1], [1, 2, 1, -1], [2, 1, -1, 1], [2, 2, 1, 1]] as Array<[number, number, number, number]>) {
        g[j][i][0] += (s * dx * b) / 9;
        g[j][i][1] += (dy * b) / 9;
      }
      break;
    }
    case 'twist': {
      const a = Math.abs(b);
      if (b >= 0) {
        g[1][1][0] += a;
        g[1][2][1] += a;
        g[2][1][1] -= a;
        g[2][2][0] -= a;
      } else {
        g[1][1][1] += a;
        g[1][2][0] -= a;
        g[2][1][0] += a;
        g[2][2][1] -= a;
      }
      break;
    }
  }
  return distort(g, HD, VD, vertical);
};

const bernstein = (t: number): number[] => {
  const s = 1 - t;
  return [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
};

export interface StyleWarp {
  grid: Grid;
  ox: number;
  oy: number;
  w: number;
  h: number;
}

/** Prepares `style` with bend/distortions in percent (-100..100) for the
 *  box [x0, y0, x1, y1]. Null for an all-zero warp or an empty box. */
export function makeStyleWarp(
  style: WarpStyleId,
  bend: number,
  hDistort: number,
  vDistort: number,
  vertical: boolean,
  bounds: [number, number, number, number],
): StyleWarp | null {
  const [x0, y0, x1, y1] = bounds;
  const hw = (x1 - x0) / 2;
  const hh = (y1 - y0) / 2;
  if (!(hw > 0 && hh > 0)) return null;
  const pct = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(-1, v / 100)) : 0);
  const b = pct(bend);
  const hd = pct(hDistort);
  const vd = pct(vDistort);
  if (b === 0 && hd === 0 && vd === 0) return null;
  return {
    grid: presetGrid(style, b, hd, vd, vertical, hh / hw),
    ox: x0,
    oy: y0,
    w: 2 * hw,
    h: 2 * hh,
  };
}

/** Maps one point through the warp (box-local grid, back to box space). */
export function applyWarp(w: StyleWarp, x: number, y: number): [number, number] {
  const u = (x - w.ox) / w.w;
  const v = (y - w.oy) / w.h;
  const bu = bernstein(u);
  const bv = bernstein(v);
  let px = 0;
  let py = 0;
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const wgt = bu[i] * bv[j];
      px += wgt * w.grid[j][i][0];
      py += wgt * w.grid[j][i][1];
    }
  }
  return [w.ox + px * w.w, w.oy + py * w.h];
}
