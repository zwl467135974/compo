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
): GridCompareResult {
  const cw = w / cols, ch = h / rows;
  const cells: GridCell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = Math.round(c * cw), x1 = Math.min(w, Math.round((c + 1) * cw));
      const y0 = Math.round(r * ch), y1 = Math.min(h, Math.round((r + 1) * ch));
      let ar = 0, ag = 0, ab = 0, br = 0, bg = 0, bb = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        ar += a[i]; ag += a[i + 1]; ab += a[i + 2];
        br += b[i]; bg += b[i + 1]; bb += b[i + 2]; n++;
      }
      ar /= n; ag /= n; ab /= n; br /= n; bg /= n; bb /= n;
      // edge energy on a 3px grid inside the cell
      let ea = 0, eb = 0, m = 0;
      for (let y = y0 + 1; y < y1 - 1; y += 1) for (let x = x0 + 1; x < x1 - 1; x += 1) {
        const i = (y * w + x) * 4;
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
      });
    }
  }
  const meanDE = +(cells.reduce((s, k) => s + k.dE, 0) / cells.length).toFixed(1);
  const sorted = [...cells].sort((x, y) => y.dE - x.dE);
  return {
    cols, rows, cells,
    meanDE,
    p90DE: sorted[Math.floor(cells.length * 0.1)].dE,
    maxDE: sorted[0].dE,
    heat: Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (_, c) => Math.min(9, Math.round(cells[r * cols + c].dE / 12)).toString()).join('')),
    worst: sorted.slice(0, 18),
  };
}
