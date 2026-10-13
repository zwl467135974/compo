/**
 * Auto-Upright: read the dominant perspective off the pixels and suggest
 * GeometrySpec values (vertical/horizontal keystone + rotate) that pull the
 * picture square. Compositor's Camera Raw only ships Guided upright
 * (hand-drawn guides, first line = rotate, second = ±25 keystone); this is
 * the automatic counterpart, PS Auto-Upright style.
 *
 * Pipeline: downscale luma (≤256) → Sobel edges → magnitude-weighted Hough
 * over line angles → peak lines in the near-horizontal and near-vertical
 * families → the vertical family's vanishing point by pairwise
 * intersection (median) → slider values through the same 0.18·side scale
 * geometryCorners uses. Deterministic, no dependencies.
 */

export interface UprightSuggestion {
  vertical: number;
  horizontal: number;
  rotate: number;
}

interface PeakLine {
  theta: number; // radians, line normal direction
  rho: number; // px, x·cosθ + y·sinθ
  votes: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Box-downsampled Rec.709 luma plane, max side ≤ 256. */
function lumaPlane(rgba: Uint8ClampedArray, W: number, H: number): { plane: Float32Array; w: number; h: number } {
  const step = Math.max(1, Math.ceil(Math.max(W, H) / 256));
  const w = Math.floor(W / step);
  const h = Math.floor(H / step);
  const plane = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let n = 0;
      for (let sy = y * step; sy < (y + 1) * step; sy++) {
        for (let sx = x * step; sx < (x + 1) * step; sx++) {
          const i = (sy * W + sx) * 4;
          sum += 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
          n++;
        }
      }
      plane[y * w + x] = sum / n;
    }
  }
  return { plane, w, h };
}

/** Hough peaks within an angular window, strongest first, thinned so near
 *  duplicates (same angle and offset) do not crowd out real lines. */
function peakLines(
  votes: Float32Array, thetaBins: number, rhoBins: number,
  window: [number, number], halfDiag: number, count: number,
): PeakLine[] {
  const candidates: PeakLine[] = [];
  const [t0, t1] = window;
  for (let t = t0; t < t1; t++) {
    for (let r = 0; r < rhoBins; r++) {
      const v = votes[t * rhoBins + r];
      if (v > 0) candidates.push({ theta: (t * Math.PI) / 180, rho: r * 2 - halfDiag, votes: v });
    }
  }
  candidates.sort((a, b) => b.votes - a.votes);
  const picked: PeakLine[] = [];
  for (const c of candidates) {
    if (picked.length >= count) break;
    const dup = picked.some((p) => {
      const dTheta = Math.abs(((c.theta - p.theta + Math.PI) % Math.PI) - Math.PI / 2) - Math.PI / 2;
      return Math.abs(dTheta) < (3 * Math.PI) / 180 && Math.abs(c.rho - p.rho) < halfDiag * 0.24;
    });
    if (!dup) picked.push(c);
  }
  return picked;
}

/** Intersection of two normal-form lines; null when near-parallel. */
function intersect(a: PeakLine, b: PeakLine): { x: number; y: number } | null {
  const det = Math.cos(a.theta) * Math.sin(b.theta) - Math.sin(a.theta) * Math.cos(b.theta);
  if (Math.abs(det) < Math.sin((5 * Math.PI) / 180)) return null; // <5° apart
  return {
    x: (a.rho * Math.sin(b.theta) - b.rho * Math.sin(a.theta)) / det,
    y: (Math.cos(a.theta) * b.rho - Math.cos(b.theta) * a.rho) / det,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Test/diagnostic hook: receives the peak lines and vanishing point. */
export interface UprightTrace {
  verticals?: PeakLine[];
  horizontals?: PeakLine[];
  vp?: { x: number; y: number } | null;
}

export function detectUpright(rgba: Uint8ClampedArray, W: number, H: number, trace?: UprightTrace): UprightSuggestion {
  const none: UprightSuggestion = { vertical: 0, horizontal: 0, rotate: 0 };
  if (W < 32 || H < 32) return none;
  const { plane, w, h } = lumaPlane(rgba, W, H);
  // votes live in center-origin normal form: ρ = (x−cx)·cosθ + (y−cy)·sinθ
  // ∈ [−halfDiag, halfDiag], so both the θ≈0 and θ≈180 sides of the vertical
  // family stay inside the bins (a corner-origin offset silently drops one)
  const cx = w / 2;
  const cy = h / 2;
  const halfDiag = Math.ceil(Math.hypot(w, h) / 2);
  const rhoBins = Math.ceil(halfDiag) + 1;
  const thetaBins = 180;
  const votes = new Float32Array(thetaBins * rhoBins);
  const cos = new Float32Array(thetaBins);
  const sin = new Float32Array(thetaBins);
  for (let t = 0; t < thetaBins; t++) {
    cos[t] = Math.cos((t * Math.PI) / 180);
    sin[t] = Math.sin((t * Math.PI) / 180);
  }
  // Sobel + vote, weighted by gradient magnitude; threshold keeps the
  // stronger half of the edges so texture noise does not sway the peaks
  let voteTotal = 0;
  let voteCount = 0;
  const edges: Array<{ x: number; y: number; theta: number; m: number }> = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -plane[(y - 1) * w + x - 1] + plane[(y - 1) * w + x + 1]
        - 2 * plane[y * w + x - 1] + 2 * plane[y * w + x + 1]
        - plane[(y + 1) * w + x - 1] + plane[(y + 1) * w + x + 1];
      const gy =
        -plane[(y - 1) * w + x - 1] - 2 * plane[(y - 1) * w + x] - plane[(y - 1) * w + x + 1]
        + plane[(y + 1) * w + x - 1] + 2 * plane[(y + 1) * w + x] + plane[(y + 1) * w + x + 1];
      const m = Math.hypot(gx, gy);
      if (m < 8) continue;
      // line direction is perpendicular to the gradient; θ as the Hough normal
      const theta = Math.round((Math.atan2(gy, gx) * 180) / Math.PI + 360) % 180;
      edges.push({ x, y, theta, m });
      voteTotal += m;
      voteCount++;
    }
  }
  if (voteCount < 64) return none;
  // relative cutoff at half the mean magnitude: trims texture noise without
  // zeroing uniformly-contrast images (a fixed multiple of the mean would)
  const threshold = Math.max(10, (voteTotal / voteCount) * 0.5);
  for (const e of edges) {
    if (e.m < threshold) continue;
    const rho = Math.round(((e.x - cx) * cos[e.theta] + (e.y - cy) * sin[e.theta] + halfDiag) / 2);
    if (rho >= 0 && rho < rhoBins) votes[e.theta * rhoBins + rho] += e.m;
  }
  // horizontal family: line angle (normal θ±90) near 0/180 → θ near 90.
  // vertical family: line near vertical → θ near 0/180.
  const horizontals = peakLines(votes, thetaBins, rhoBins, [84, 96], halfDiag, 6);
  const verticals = peakLines(votes, thetaBins, rhoBins, [0, 12], halfDiag, 6)
    .concat(peakLines(votes, thetaBins, rhoBins, [168, 180], halfDiag, 6));
  if (trace) { trace.verticals = verticals; trace.horizontals = horizontals; }
  // rotate: circular mean of the horizontal lines' angles (their normal is
  // θ, so the line tilts by 90°−θ in y-down degrees); correcting rotates the
  // other way. geometryCorners' rotate is positive clockwise (y-down).
  let rotate = 0;
  if (horizontals.length > 0) {
    let sx = 0, sy = 0, tot = 0;
    for (const line of horizontals) {
      const a = line.theta - Math.PI / 2; // line direction angle
      sx += Math.cos(a) * line.votes;
      sy += Math.sin(a) * line.votes;
      tot += line.votes;
    }
    if (tot > 0) rotate = clamp(-(Math.atan2(sy, sx) * 180) / Math.PI, -45, 45);
  }
  // vertical family vanishing point → which edge converges and how hard.
  // y-down: a VP above the frame (vy < 0) means the top edge is squeezed;
  // geometryCorners' vertical > 0 flares the top back out (and horizontal
  // flares the bottom for a VP below). Squeeze factor t maps through the
  // same 0.18·side scale the manual sliders use.
  let vertical = 0;
  let horizontal = 0;
  if (verticals.length >= 2) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < verticals.length; i++) {
      for (let j = i + 1; j < verticals.length; j++) {
        const p = intersect(verticals[i], verticals[j]);
        if (p && Math.abs(p.x) < 16 * w && Math.abs(p.y) < 16 * h) { xs.push(p.x); ys.push(p.y); }
      }
    }
    const vx = median(xs) + cx; // back to frame coordinates
    const vy = median(ys) + cy;
    if (trace) trace.vp = Number.isFinite(vx) && Number.isFinite(vy) ? { x: vx, y: vy } : null;
    if (Number.isFinite(vx) && Number.isFinite(vy)) {
      if (vy < 0) {
        const t = -vy / (h - vy); // ∈ (0,1): how much the top squeezes
        vertical = clamp((100 * (1 - t)) / 0.36, 0, 100);
      } else if (vy > h) {
        const t = 1 - h / vy; // ∈ (0,1): how much the bottom squeezes
        horizontal = clamp((100 * (1 - t)) / 0.36, 0, 100);
      }
    }
  }
  return { vertical: Math.round(vertical), horizontal: Math.round(horizontal), rotate: Math.round(rotate * 10) / 10 };
}
