/**
 * grid-compare — the face line's SEE kernel: split two same-size rasters
 * into a cols×rows grid and compare per-cell mean colour (ΔE) and edge
 * energy (mean |∇L|). Pure and deterministic — the verify script
 * (scripts/genesis-face-grid-compare.ts) renders its annotated PNG from
 * these numbers; the agent surface (compo_face_grid) answers with them.
 *
 * The owner's method (2026-11-17): per-cell numbers FIRST, then the whole
 * image read — point fixes from eyeballing alone kept mis-locating defects.
 */
export interface GridCell {
  c: number;
  r: number;
  /** photo (a) mean RGB */
  pr: number; pg: number; pb: number;
  /** render (b) mean RGB */
  rr: number; rg: number; rb: number;
  /** euclidean mean-colour distance */
  dE: number;
  /** edge energy (mean |∇L|), photo / render */
  ep: number; er: number;
  /** the share of the cell's pixels that were compared — 1 without a mask;
   *  with one, the share under it (dE is −1 when nothing was compared) */
  coverage: number;
}

export interface GridCompareResult {
  cols: number;
  rows: number;
  cells: GridCell[];
  meanDE: number;
  p90DE: number;
  maxDE: number;
  /** per-row ASCII heat, one char per cell, 0-9 (ΔE/12) */
  heat: string[];
  /** the worst cells, ranked by ΔE */
  worst: GridCell[];
}

const lum = (d: Uint8ClampedArray | Uint8Array, i: number): number =>
  0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

export function gridCompare(
  a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number,
  cols = 10, rows = 12,
  /** optional 0..255 selection: only pixels at or above 128 are compared */
  mask?: Uint8Array | null,
): GridCompareResult {
  const cw = w / cols, ch = h / rows;
  const cells: GridCell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = Math.round(c * cw), x1 = Math.min(w, Math.round((c + 1) * cw));
      const y0 = Math.round(r * ch), y1 = Math.min(h, Math.round((r + 1) * ch));
      let ar = 0, ag = 0, ab = 0, br = 0, bg = 0, bb = 0, n = 0, all = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const p = y * w + x;
        all++;
        if (mask && mask[p] < 128) continue;
        const i = p * 4;
        ar += a[i]; ag += a[i + 1]; ab += a[i + 2];
        br += b[i]; bg += b[i + 1]; bb += b[i + 2]; n++;
      }
      // nothing of the cell lies under the mask: left out of every ranking
      if (!n) {
        cells.push({ c, r, pr: 0, pg: 0, pb: 0, rr: 0, rg: 0, rb: 0, dE: -1, ep: 0, er: 0, coverage: 0 });
        continue;
      }
      ar /= n; ag /= n; ab /= n; br /= n; bg /= n; bb /= n;
      // edge energy on a 3px grid inside the cell
      let ea = 0, eb = 0, m = 0;
      for (let y = y0 + 1; y < y1 - 1; y += 1) for (let x = x0 + 1; x < x1 - 1; x += 1) {
        const p = y * w + x;
        if (mask && mask[p] < 128) continue;
        const i = p * 4;
        const gax = lum(a, i + 4) - lum(a, i - 4);
        const gay = lum(a, i + w * 4) - lum(a, i - w * 4);
        const gbx = lum(b, i + 4) - lum(b, i - 4);
        const gby = lum(b, i + w * 4) - lum(b, i - w * 4);
        ea += Math.hypot(gax, gay); eb += Math.hypot(gbx, gby); m++;
      }
      cells.push({
        c, r,
        pr: +ar.toFixed(1), pg: +ag.toFixed(1), pb: +ab.toFixed(1),
        rr: +br.toFixed(1), rg: +bg.toFixed(1), rb: +bb.toFixed(1),
        dE: +Math.hypot(ar - br, ag - bg, ab - bb).toFixed(1),
        ep: m ? +(ea / m).toFixed(1) : 0, er: m ? +(eb / m).toFixed(1) : 0,
        coverage: +(n / all).toFixed(3),
      });
    }
  }
  const ranked = cells.filter((k) => k.dE >= 0);
  const sorted = [...ranked].sort((x, y) => y.dE - x.dE);
  const heatChar = (dE: number): string => (dE < 0 ? ' ' : Math.min(9, Math.round(dE / 12)).toString());
  return {
    cols, rows, cells,
    // cells outside the mask (dE −1) count in neither
    meanDE: ranked.length ? +(ranked.reduce((s, k) => s + k.dE, 0) / ranked.length).toFixed(1) : 0,
    p90DE: ranked.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.1))].dE : 0,
    maxDE: sorted.length ? sorted[0].dE : 0,
    /** per-row ASCII heat, one char per cell, 0-9 (ΔE/12), a space outside the mask */
    heat: Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (_, c) => heatChar(cells[r * cols + c].dE)).join('')),
    worst: sorted.slice(0, 18),
  };
}
