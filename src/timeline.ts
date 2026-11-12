/**
 * The v12 document timeline — animation as a function of t (Genesis gap 2,
 * docs/genesis.zh-CN.md). The evaluator's ONLY numeric tools are IEEE f64
 * + - * / and comparisons, so engine-rs/src/timeline.rs mirrors every
 * formula bit-for-bit; the cross-engine gate is scripts/timeline-parity.mjs
 * (same doc, same frame, both engines' rendered PNG, 0 delta).
 *
 * Semantics (docs/format.md §timeline):
 *  - frame k of timeline.frameCount is t = k/(frameCount−1) (single frame → 0)
 *  - each layer with keyframes poses independently; a property animates
 *    between the keyframes that DEFINE it (carry-forward inside the list);
 *    properties no keyframe defines keep the layer's manifest values
 *  - easing shapes the segment ARRIVING at a keyframe; hold jumps at arrival
 *  - `along` travels a DocPath: path-u = the keyframe's own t, warped by the
 *    same easing; it overrides x/y keyframe props
 *  - still renders pose frame 0; deep documents refuse timelines at render
 */
import type { DocPath, Keyframe, Layer, Manifest } from './types.js';
import { flattenPathAnchors } from './paint/pathfill.js';

export interface Pose {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  opacity?: number;
}

export type PathSampler = (id: string, u: number) => { x: number; y: number } | null;

/** Exact easing set — mirror before touching (Rust timeline.rs). */
export const EASINGS: Record<string, (u: number) => number> = {
  linear: (u) => u,
  hold: () => 0,
  easeIn: (u) => u * u * u,
  easeOut: (u) => 1 - (1 - u) * (1 - u) * (1 - u),
  easeInOut: (u) => (u < 0.5 ? 4 * u * u * u : 1 - ((-2 * u + 2) * (-2 * u + 2) * (-2 * u + 2)) / 2),
};

const PROPS = ['x', 'y', 'width', 'height', 'rotation', 'opacity'] as const;
type AnimProp = (typeof PROPS)[number];

/** The pose of one keyframe list at timeline position t. */
export function timelinePose(kfs: Keyframe[], t: number, samplePath?: PathSampler): Pose {
  const pose: Pose = {};
  if (!kfs.length) return pose;
  const defined = (k: Keyframe, p: AnimProp): number | undefined =>
    k[p] !== undefined && typeof k[p] === 'number' ? (k[p] as number) : undefined;
  const alongId = kfs.find((k) => k.along)?.along;
  let pathApplied = false;
  const seg = (): { i: number; uu: number } => {
    if (t <= kfs[0].t) return { i: -1, uu: 0 };
    if (t >= kfs[kfs.length - 1].t) return { i: kfs.length - 1, uu: 1 };
    let i = 0;
    for (let k = 0; k < kfs.length - 1; k++) {
      if (kfs[k].t <= t && t < kfs[k + 1].t) { i = k; break; }
    }
    const span = kfs[i + 1].t - kfs[i].t;
    const raw = span > 0 ? (t - kfs[i].t) / span : 0;
    const easing = kfs[i + 1].easing ?? 'linear';
    const fn = EASINGS[easing] ?? EASINGS.linear;
    return { i, uu: fn(raw) };
  };
  if (alongId && samplePath) {
    const { i, uu } = seg();
    // path-u = the keyframe's own t, eased inside the segment
    const a = kfs[i === -1 ? 0 : i].t;
    const b = kfs[i === -1 ? 0 : Math.min(i + 1, kfs.length - 1)].t;
    const u = a + (b - a) * uu;
    const pt = samplePath(alongId, u);
    if (pt) {
      pose.x = pt.x;
      pose.y = pt.y;
      pathApplied = true;
    }
  }
  if (t <= kfs[0].t || t >= kfs[kfs.length - 1].t) {
    const k = t <= kfs[0].t ? kfs[0] : kfs[kfs.length - 1];
    for (const p of PROPS) {
      const v = defined(k, p);
      if (v !== undefined) pose[p] = v;
    }
    return pose;
  }
  const { i, uu } = seg();
  for (const p of PROPS) {
    if (alongId && pathApplied && (p === 'x' || p === 'y')) continue; // the path owns x/y
    let a: number | undefined;
    for (let j = i; j >= 0; j--) {
      const v = defined(kfs[j], p);
      if (v !== undefined) { a = v; break; }
    }
    let b: number | undefined;
    for (let j = i + 1; j < kfs.length; j++) {
      const v = defined(kfs[j], p);
      if (v !== undefined) { b = v; break; }
    }
    if (a === undefined && b === undefined) continue;
    if (a === undefined) a = b as number;
    if (b === undefined) b = a;
    pose[p] = a + (b - a) * uu;
  }
  return pose;
}

/** t of frame k. Single-frame timelines sit at 0. */
export function frameT(m: Manifest, k: number): number {
  const n = m.timeline?.frameCount ?? 1;
  return n <= 1 ? 0 : k / (n - 1);
}

/** Arc-length sampler over the doc paths — flatten both engines share
 *  (pathfill.ts flattenPathAnchors, tol 0.25, closed loops), cumulative f64
 *  length, linear scan. u clamps to 0..1. */
export function pathSamplerOf(paths: DocPath[] | undefined): PathSampler {
  if (!paths?.length) return () => null;
  const cache = new Map<string, { pts: Array<{ x: number; y: number }>; total: number } | null>();
  const build = (id: string) => {
    const p = paths.find((pp) => pp.id === id);
    if (!p) return null;
    const pts: Array<{ x: number; y: number }> = [];
    for (const sp of p.subpaths) {
      for (const q of flattenPathAnchors(sp.points)) pts.push({ x: q.x, y: q.y });
    }
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i].x - pts[i - 1].x;
      const dy = pts[i].y - pts[i - 1].y;
      total += Math.sqrt(dx * dx + dy * dy);
    }
    return { pts, total };
  };
  return (id, u) => {
    if (!cache.has(id)) cache.set(id, build(id));
    const c = cache.get(id);
    if (!c || c.pts.length < 2 || c.total <= 0) return null;
    const s = (u < 0 ? 0 : u > 1 ? 1 : u) * c.total;
    let acc = 0;
    for (let i = 1; i < c.pts.length; i++) {
      const dx = c.pts[i].x - c.pts[i - 1].x;
      const dy = c.pts[i].y - c.pts[i - 1].y;
      const seg = Math.sqrt(dx * dx + dy * dy);
      if (acc + seg >= s || i === c.pts.length - 1) {
        const f = seg > 0 ? (s - acc) / seg : 0;
        return { x: c.pts[i - 1].x + dx * f, y: c.pts[i - 1].y + dy * f };
      }
      acc += seg;
    }
    return null;
  };
}

/** Applies frame k's poses into the manifest IN PLACE (render functions own
 *  the mutation; the next frame recomputes from the keyframes, so frames are
 *  order-independent). Returns the affected layer ids. */
export function applyTimelineFrame(m: Manifest, k: number, samplePath?: PathSampler): string[] {
  if (!m.timeline) return [];
  const t = frameT(m, k);
  const touched: string[] = [];
  for (const layer of m.layers) {
    if (!layer.keyframes?.length || layer.isGroup || layer.kind !== 'image') continue;
    const pose = timelinePose(layer.keyframes, t, samplePath);
    if (pose.x !== undefined || pose.y !== undefined || pose.width !== undefined ||
      pose.height !== undefined || pose.rotation !== undefined) {
      layer.transform = { ...(layer.transform ?? {}) };
      // x/y/width/height land on integer pixels — the native render's
      // integer-offset contract (subpixel placement = the recorded
      // resampling frontier). Math.round ≡ (v+0.5).floor() both sides.
      if (pose.x !== undefined) layer.transform.x = Math.round(pose.x);
      if (pose.y !== undefined) layer.transform.y = Math.round(pose.y);
      if (pose.width !== undefined) layer.transform.width = Math.round(pose.width);
      if (pose.height !== undefined) layer.transform.height = Math.round(pose.height);
      if (pose.rotation !== undefined) layer.transform.rotation = pose.rotation;
    }
    if (pose.opacity !== undefined) layer.opacity = pose.opacity;
    touched.push(layer.id);
  }
  return touched;
}

/** Render-time guard: deep documents refuse the v12 timeline. */
export function assertNoTimelineDeep(m: Manifest, what: string): void {
  if (!m.timeline) return;
  const deep = m.layers.some((l) => l.kind === 'image' && (l.imageFile?.endsWith('.exr') || l.imageFile?.endsWith('.hdr') || l.imageFile?.endsWith('.dpx')));
  if (deep) throw new Error(`${what}: the v12 timeline is not supported on deep documents yet`);
}

/** Frame-swap pick for v7 layers riding the timeline: linear sweep. */
export function timelineFramePick(layer: Layer, t: number): number {
  const n = layer.animation?.frames.length ?? 1;
  return Math.min(n - 1, Math.round(t * (n - 1)));
}
