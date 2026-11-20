// Ink-stroke vectorization extracted from the v28 tracer (the proven
// pipeline): per component — lumpy-edge blur, Zhang-Suen thinning,
// simple-point collapse (the 2px diagonal runs ZS leaves), spur pruning,
// skeleton graph walk (nodes never consumed), direction-continuity
// stitching, arc-length resample + smoothing. Returns centerline
// polylines in PX.
export type Pt = [number, number];

const smoothF = (vals: number[], k = 3): number[] => vals.map((_, i) => {
  const a = vals.slice(Math.max(0, i - k), i + k + 1);
  return a.reduce((p, q) => p + q, 0) / a.length;
});

const thin = (m: Uint8Array, W: number, x0: number, y0: number, x1: number, y1: number): void => {
  const at = (x: number, y: number): number => (x < x0 || x > x1 || y < y0 || y > y1 ? 0 : m[y * W + x]);
  const dx = [0, 1, 1, 1, 0, -1, -1, -1];
  const dy = [-1, -1, 0, 1, 1, 1, 0, -1];
  let changed = true;
  while (changed) {
    changed = false;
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
};

export function vectorizeInk(free: Uint8Array, W: number, H: number, minLen = 70): Array<Array<[number, number]>> {
  // components (8-connected)
  const lbl = new Int32Array(W * H).fill(-1);
  const boxes: Array<{ x0: number; y0: number; x1: number; y1: number; n: number }> = [];
  for (let sy = 0; sy < H; sy++) for (let sx = 0; sx < W; sx++) {
    const si = sy * W + sx;
    if (!free[si] || lbl[si] >= 0) continue;
    const cid = boxes.length;
    boxes.push({ x0: W, y0: H, x1: 0, y1: 0, n: 0 });
    const q = [si];
    lbl[si] = cid;
    while (q.length) {
      const idx = q.pop()!;
      const x = idx % W, y = (idx / W) | 0;
      const b = boxes[cid];
      b.n++;
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
      if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
      for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
        const nx = x + dxx, ny = y + dyy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (!free[ni] || lbl[ni] >= 0) continue;
        lbl[ni] = cid;
        q.push(ni);
      }
    }
  }
  const strokes: Array<Array<[number, number]>> = [];
  for (let cid = 0; cid < boxes.length; cid++) {
    const b = boxes[cid];
    if (b.n < 250) continue;
    // blur the mask (the fat brush's lumpy edge seeds skeleton micro-branches)
    const sk = new Uint8Array(W * H);
    {
      const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
      let mk = new Float32Array(bw * bh);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        mk[y * bw + x] = lbl[(b.y0 + y) * W + (b.x0 + x)] === cid ? 1 : 0;
      }
      const r = 3;
      for (const vertical of [false, true]) {
        const src = mk, tmp = new Float32Array(bw * bh);
        for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
          let s = 0, n = 0;
          for (let d = -r; d <= r; d++) {
            if (vertical) {
              const yy = y + d;
              if (yy < 0 || yy >= bh) continue;
              s += src[yy * bw + x]; n++;
            } else {
              const xx = x + d;
              if (xx < 0 || xx >= bw) continue;
              s += src[y * bw + xx]; n++;
            }
          }
          tmp[y * bw + x] = s / n;
        }
        mk = tmp;
      }
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        sk[(b.y0 + y) * W + (b.x0 + x)] = mk[y * bw + x] >= 0.5 ? 1 : 0;
      }
    }
    thin(sk, W, b.x0, b.y0, b.x1, b.y1);
    const has = (x: number, y: number): number => (x < 0 || y < 0 || x >= W || y >= H ? 0 : sk[y * W + x]);
    const deg = new Uint8Array(W * H);
    let pix: Array<[number, number]> = [];
    const redeg = (): void => {
      pix = [];
      for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
        if (!sk[y * W + x]) continue;
        pix.push([x, y]);
        let dd = 0;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) if (dxx || dyy) dd += has(x + dxx, y + dyy);
        deg[y * W + x] = dd;
      }
    };
    redeg();
    if (!pix.length) continue;
    // collapse 2px-wide diagonal runs (simple points)
    const nbConnected = (nb: Array<[number, number]>): boolean => {
      if (nb.length <= 1) return true;
      const key = (p: [number, number]): string => `${p[0]},${p[1]}`;
      const seen = new Set<string>([key(nb[0])]);
      const queue = [nb[0]];
      while (queue.length) {
        const [cx, cy] = queue.pop()!;
        for (const p of nb) {
          const k = key(p);
          if (!seen.has(k) && Math.abs(p[0] - cx) <= 1 && Math.abs(p[1] - cy) <= 1) { seen.add(k); queue.push(p); }
        }
      }
      return seen.size === nb.length;
    };
    for (let rounds = 0; rounds < 30; rounds++) {
      const dels: Array<[number, number]> = [];
      for (const [x, y] of pix) {
        const dd = deg[y * W + x];
        if (dd < 2 || dd > 3) continue;
        const nb: Array<[number, number]> = [];
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if ((!dxx && !dyy) || !has(x + dxx, y + dyy)) continue;
          nb.push([x + dxx, y + dyy]);
        }
        if (nbConnected(nb)) dels.push([x, y]);
      }
      if (!dels.length) break;
      for (const [x, y] of dels) {
        const nb: Array<[number, number]> = [];
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if ((!dxx && !dyy) || !has(x + dxx, y + dyy)) continue;
          nb.push([x + dxx, y + dyy]);
        }
        if (nb.length < 2 || nb.length > 3 || !nbConnected(nb)) continue;
        sk[y * W + x] = 0;
      }
      redeg();
    }
    // spur pruning: strip deg-1 branches up to 20px until stable
    for (let guard = 0; guard < 40; guard++) {
      let pruned = false;
      for (const [x, y] of pix) {
        if (!sk[y * W + x] || deg[y * W + x] !== 1) continue;
        const path: Array<[number, number]> = [[x, y]];
        let px = x, py = y, cx = -1, cy = -1;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if ((dxx || dyy) && has(x + dxx, y + dyy)) { cx = x + dxx; cy = y + dyy; }
        }
        let dead = true;
        while (cx >= 0 && path.length <= 20) {
          path.push([cx, cy]);
          const dd = deg[cy * W + cx];
          if (dd >= 3) { dead = true; break; }
          if (dd === 1) { dead = path.length <= 20; break; }
          let nx = -1, ny = -1;
          for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
            const tx = cx + dxx, ty = cy + dyy;
            if ((dxx || dyy) && has(tx, ty) && !(tx === px && ty === py)) { nx = tx; ny = ty; }
          }
          px = cx; py = cy; cx = nx; cy = ny;
        }
        if (dead && path.length <= 20) {
          for (const [qx, qy] of path) {
            if (deg[qy * W + qx] >= 3) continue;
            sk[qy * W + qx] = 0;
          }
          pruned = true;
        }
      }
      if (!pruned) break;
      redeg();
    }
    if (!pix.length) continue;
    // walk: nodes never consumed; chain pixels consumed once
    const used = new Uint8Array(W * H);
    const nodeAt = (x: number, y: number): boolean => sk[y * W + x] === 1 && deg[y * W + x] !== 2;
    const pairDone = new Set<string>();
    const pk = (a: [number, number], b: [number, number]): string => {
      const i1 = a[1] * W + a[0], i2 = b[1] * W + b[0];
      return i1 < i2 ? `${i1}_${i2}` : `${i2}_${i1}`;
    };
    const edges: Array<Array<[number, number]>> = [];
    const walkChain = (fx: number, fy: number): Array<[number, number]> => {
      const path: Array<[number, number]> = [];
      let px = fx, py = fy, x = fx, y = fy;
      for (;;) {
        path.push([x, y]);
        used[y * W + x] = 1;
        if (nodeAt(x, y)) break;
        const idirx = x - px, idiry = y - py;
        const il = Math.max(1e-6, Math.hypot(idirx, idiry));
        let next: [number, number] | null = null, bestDot = -Infinity;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if (!dxx && !dyy) continue;
          const tx = x + dxx, ty = y + dyy;
          if (!has(tx, ty) || used[ty * W + tx]) continue;
          const dot = ((tx - x) * idirx + (ty - y) * idiry) / (il * Math.hypot(tx - x, ty - y));
          if (dot > bestDot) { bestDot = dot; next = [tx, ty]; }
        }
        if (!next) break;
        px = x; py = y; x = next[0]; y = next[1];
      }
      return path;
    };
    for (const [x, y] of pix) {
      if (!nodeAt(x, y)) continue;
      for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
        if (!dxx && !dyy) continue;
        const tx = x + dxx, ty = y + dyy;
        if (!has(tx, ty) || used[ty * W + tx]) continue;
        if (nodeAt(tx, ty)) {
          const key = pk([x, y], [tx, ty]);
          if (pairDone.has(key)) continue;
          pairDone.add(key);
          edges.push([[x, y], [tx, ty]]);
        } else {
          edges.push([[x, y], ...walkChain(tx, ty)]);
        }
      }
    }
    // isolated rings (closed loops)
    for (const [x, y] of pix) {
      if (used[y * W + x]) continue;
      const ring: Array<[number, number]> = [[x, y]];
      used[y * W + x] = 1;
      let px = x, py = y;
      let cur: [number, number] | null = null;
      for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
        if ((dxx || dyy) && has(x + dxx, y + dyy) && !used[(y + dyy) * W + x + dxx]) cur = [x + dxx, y + dyy];
      }
      while (cur && !(cur[0] === x && cur[1] === y)) {
        ring.push(cur);
        used[cur[1] * W + cur[0]] = 1;
        const [cx, cy] = cur;
        let next: [number, number] | null = null;
        for (let dyy = -1; dyy <= 1; dyy++) for (let dxx = -1; dxx <= 1; dxx++) {
          if (!dxx && !dyy) continue;
          const tx = cx + dxx, ty = cy + dyy;
          if (has(tx, ty) && !used[ty * W + tx] && !(tx === px && ty === py)) next = [tx, ty];
        }
        px = cx; py = cy;
        cur = next;
      }
      let ringLen = 0;
      for (let i = 1; i < ring.length; i++) ringLen += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]);
      if (ring.length > 8 && ringLen >= 150) edges.push(ring);
    }
    // stitch at junctions by direction continuity
    const dirAt = (e: Array<[number, number]>, atStart: boolean): [number, number] => {
      const k = Math.min(6, e.length - 1);
      const [ax, ay] = atStart ? e[k] : e[e.length - 1 - k];
      const [bx, by] = atStart ? e[0] : e[e.length - 1];
      const l = Math.max(1e-6, Math.hypot(bx - ax, by - ay));
      return [(bx - ax) / l, (by - ay) / l];
    };
    const gone = new Set<number>();
    for (let i = 0; i < edges.length; i++) {
      if (gone.has(i) || !edges[i]) continue;
      let poly = edges[i];
      gone.add(i);
      for (const end of [0, 1] as const) {
        for (;;) {
          const e = end === 0 ? poly[0] : poly[poly.length - 1];
          const d0 = dirAt(poly, end === 0);
          let best = -1, bestDot = -Infinity, bestHitS = false;
          for (let j = 0; j < edges.length; j++) {
            if (gone.has(j) || !edges[j]) continue;
            const o = edges[j];
            const hS = Math.hypot(o[0][0] - e[0], o[0][1] - e[1]) < 2.5;
            const hE = Math.hypot(o[o.length - 1][0] - e[0], o[o.length - 1][1] - e[1]) < 2.5;
            if (!hS && !hE) continue;
            const d1 = dirAt(o, hS);
            const dot = d0[0] * d1[0] + d0[1] * d1[1];
            if (dot > bestDot) { bestDot = dot; best = j; bestHitS = hS; }
          }
          if (best < 0 || bestDot < -0.2) break;
          const o = edges[best];
          gone.add(best);
          const cont = bestHitS ? o : [...o].reverse();
          poly = end === 0 ? [...cont.slice(0, -1).reverse(), ...poly] : [...poly, ...cont.slice(1)];
        }
      }
      strokes.push(poly);
    }
  }
  // resample + smooth + length filter
  const out: Array<Array<[number, number]>> = [];
  for (const poly of strokes) {
    let len = 0;
    for (let i = 1; i < poly.length; i++) len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    if (len < minLen) continue;
    const rs: Array<[number, number]> = [poly[0]];
    let acc = 0;
    for (let i = 1; i < poly.length; i++) {
      acc += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
      if (acc >= 6) { rs.push(poly[i]); acc = 0; }
    }
    const sx = smoothF(rs.map((p) => p[0]), 2);
    const sy = smoothF(rs.map((p) => p[1]), 2);
    out.push(rs.map((_, i) => [sx[i], sy[i]]));
  }
  return out;
}
