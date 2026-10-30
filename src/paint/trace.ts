/**
 * Selection → vector paths (PS 选区转工作路径, potrace-lite): binary-coverage
 * masks become bezier subpaths, pure and dual-target. Pipeline: boundary
 * following on the CRACK lattice (pixel edges — closed loops by
 * construction, holes trace with opposite winding automatically; the
 * walk tests the two pixels adjacent to each unit edge and prefers the
 * right turn, the tightest hug), collinear collapse + Douglas–Peucker at
 * `tolerance` px, then per-vertex corner detection (turn > 60° keeps a
 * corner anchor) with Catmull–Rom-derived cubic handles on smooth
 * vertices. Loops winding against the majority become `subtract`
 * subpaths (holes), so the result feeds the shared fill kernel directly.
 * No DOM, no Node APIs.
 */
import type { PathAnchor, ShapeSubpath } from '../types.js';

interface Pt { x: number; y: number }

/** Is the directed unit edge from lattice (x,y) in direction (dx,dy) a
 *  boundary edge (inside on the walk's right, outside on its left)?
 *  Horizontal +x covers pixel (x, y)'s top; -x covers (x-1, y)'s top
 *  walked backwards; vertical +y runs between pixels (x-1, y)/(x, y);
 *  -y between (x-1, y-1)/(x, y-1). */
type EdgeOk = (x: number, y: number, dx: number, dy: number) => boolean;

/** Follow one boundary loop from the start of a top edge run. Returns the
 *  lattice corner points (direction changes only) and records every +x top
 *  edge it walks into `visited`, so a run never traces twice. */
function traceLoop(
  sx: number, sy: number,
  inside: (x: number, y: number) => boolean,
  visited: Set<string>,
  maxSteps: number,
): Pt[] {
  const edgeOk: EdgeOk = (x, y, dx, dy): boolean =>
    dx === 1 ? inside(x, y) && !inside(x, y - 1)
      : dx === -1 ? inside(x - 1, y - 1) && !inside(x - 1, y)
        : dy === 1 ? inside(x - 1, y) && !inside(x, y)
          : inside(x, y - 1) && !inside(x - 1, y - 1);
  const pts: Pt[] = [{ x: sx, y: sy }];
  // the start edge itself is forced: +x over pixel (sx, sy)'s top
  let px = sx + 1;
  let py = sy;
  let dx = 1;
  let dy = 0;
  visited.add(`${sx},${sy}`);
  for (let steps = 0; steps < maxSteps; steps++) {
    // arrived back at the start: the closing edge would repeat the start
    if (px === sx && py === sy) break;
    // next direction: right turn first (tightest hug), then straight, left
    let ndx = -dy;
    let ndy = dx;
    if (!edgeOk(px, py, ndx, ndy)) {
      if (edgeOk(px, py, dx, dy)) {
        ndx = dx;
        ndy = dy;
      } else {
        ndx = dy;
        ndy = -dx;
      }
    }
    if (ndx !== dx || ndy !== dy) pts.push({ x: px, y: py });
    dx = ndx;
    dy = ndy;
    if (dx === 1) visited.add(`${px},${py}`);
    px += dx;
    py += dy;
  }
  return pts;
}

/** Douglas–Peucker over a closed ring, anchored at the farthest vertex. */
function simplifyDP(pts: Pt[], tol: number): Pt[] {
  const n = pts.length;
  if (n <= 4 || tol <= 0) return pts;
  let far = 1;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const d = (pts[i].x - pts[0].x) ** 2 + (pts[i].y - pts[0].y) ** 2;
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const out: Pt[] = [];
  const span = (a: number, b: number): void => {
    const count = (b - a + n) % n;
    if (count <= 1) return;
    const ax = pts[a].x, ay = pts[a].y;
    const vx = pts[b].x - ax;
    const vy = pts[b].y - ay;
    const l2 = vx * vx + vy * vy || 1;
    let worstI = -1;
    let worstD = tol * tol;
    for (let k = 1; k < count; k++) {
      const i = (a + k) % n;
      const qx = pts[i].x - ax;
      const qy = pts[i].y - ay;
      const d = (qx * vy - qy * vx) ** 2 / l2;
      if (d > worstD) {
        worstD = d;
        worstI = i;
      }
    }
    if (worstI >= 0) {
      span(a, worstI);
      out.push(pts[worstI]);
      span(worstI, b);
    }
  };
  out.push(pts[0]);
  span(0, far);
  out.push(pts[far]);
  span(far, 0);
  return out;
}

/** Corner-vs-smooth anchor decoration: a turn sharper than `cornerDeg`
 *  keeps a corner (no handles); smooth vertices carry Catmull–Rom cubic
 *  handles (a sixth of the neighbour chord — spline-to-bezier pull). */
function decorate(pts: Pt[], cornerDeg = 60): PathAnchor[] {
  const n = pts.length;
  const out: PathAnchor[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];
    const l1 = Math.hypot(cur.x - prev.x, cur.y - prev.y) || 1;
    const l2 = Math.hypot(next.x - cur.x, next.y - cur.y) || 1;
    const cos = Math.max(-1, Math.min(1, ((cur.x - prev.x) * (next.x - cur.x) + (cur.y - prev.y) * (next.y - cur.y)) / (l1 * l2)));
    const turn = (Math.acos(cos) * 180) / Math.PI; // angle between the edge vectors IS the turn
    if (turn > cornerDeg) {
      out.push({ x: cur.x, y: cur.y });
    } else {
      const tx = (next.x - prev.x) / 6;
      const ty = (next.y - prev.y) / 6;
      out.push({
        x: cur.x, y: cur.y,
        h1: { x: cur.x - tx, y: cur.y - ty },
        h2: { x: cur.x + tx, y: cur.y + ty },
      });
    }
  }
  return out;
}

/** Shoelace signed area (sign = winding). */
function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Trace a coverage mask to bezier subpaths. `tolerance` (px, default 2,
 *  PS 容差 ballpark) drives simplification; loops winding against the
 *  majority become `subtract` subpaths (holes). */
export function traceMaskToSubpaths(
  mask: Uint8Array,
  W: number,
  H: number,
  threshold = 128,
  tolerance = 2,
): ShapeSubpath[] {
  const inside = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x] >= threshold;
  const visited = new Set<string>();
  const loops: Array<{ pts: Pt[]; area: number }> = [];
  const maxSteps = 4 * (W + 1) * (H + 1) + 8;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // the top edge of an inside pixel whose upper neighbour is outside —
      // every boundary (hole bottoms included) starts at exactly one such
      // edge; `visited` keeps run-middles from starting a second trace
      if (!inside(x, y) || inside(x, y - 1) || visited.has(`${x},${y}`)) continue;
      const pts = traceLoop(x, y, inside, visited, maxSteps);
      if (pts.length >= 4) loops.push({ pts, area: signedArea(pts) });
    }
  }
  if (!loops.length) return [];
  // majority winding = the largest-magnitude loop (an outer boundary)
  const refSign = Math.sign(loops.reduce((best, l) => (Math.abs(l.area) > Math.abs(best.area) ? l : best)).area);
  const subs: ShapeSubpath[] = [];
  for (const loop of loops) {
    // collinear collapse (crack lattice points only turn already, but the
    // DP output needs it) then DP then decoration
    const simple = simplifyDP(loop.pts, tolerance);
    if (simple.length < 3) continue;
    subs.push({
      op: Math.sign(loop.area) === refSign ? 'combine' : 'subtract',
      points: decorate(simple),
    });
  }
  return subs;
}
