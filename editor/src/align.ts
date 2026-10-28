/**
 * Pure align/distribute geometry — a port of Compositor's LayerAlign (MIT):
 * align moves each item to line up with a target box; distribute spreads
 * three or more evenly by centers or by equal gaps, the outermost two
 * staying put. No DOM imports — Node tests drive boxes directly.
 */

export type AlignKind = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';
export type DistributeKind = 'hcenters' | 'vcenters' | 'hspacing' | 'vspacing';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How far `box` moves to line up with `target` (whole pixels). */
export function alignOffset(kind: AlignKind, box: Box, target: Box): { dx: number; dy: number } {
  const mid = (b: Box, axis: 'x' | 'y'): number => b[axis] + (axis === 'x' ? b.w : b.h) / 2;
  const edge = (b: Box, axis: 'x' | 'y', far: boolean): number =>
    far ? b[axis] + (axis === 'x' ? b.w : b.h) : b[axis];
  switch (kind) {
    case 'left': return { dx: Math.round(target.x - box.x), dy: 0 };
    case 'right': return { dx: Math.round(edge(target, 'x', true) - edge(box, 'x', true)), dy: 0 };
    case 'hcenter': return { dx: Math.round(mid(target, 'x') - mid(box, 'x')), dy: 0 };
    case 'top': return { dx: 0, dy: Math.round(target.y - box.y) };
    case 'bottom': return { dx: 0, dy: Math.round(edge(target, 'y', true) - edge(box, 'y', true)) };
    case 'vcenter': return { dx: 0, dy: Math.round(mid(target, 'y') - mid(box, 'y')) };
  }
}

/** How far each box moves, in their order. The outermost two stay put and
 *  the rest spread evenly between them: their middles, or the gaps between
 *  them (equal spacing). Fewer than three items move nothing. */
export function distributeOffsets(kind: DistributeKind, boxes: Box[]): Array<{ dx: number; dy: number }> {
  const out = boxes.map(() => ({ dx: 0, dy: 0 }));
  if (boxes.length < 3) return out;
  const horizontal = kind === 'hcenters' || kind === 'hspacing';
  const start = (b: Box): number => (horizontal ? b.x : b.y);
  const len = (b: Box): number => (horizontal ? b.w : b.h);
  const order = boxes.map((_, i) => i).sort((a, b) => start(boxes[a]) + len(boxes[a]) / 2 - (start(boxes[b]) + len(boxes[b]) / 2));
  const first = boxes[order[0]];
  const last = boxes[order[order.length - 1]];
  const steps = order.length - 1;
  if (kind === 'hcenters' || kind === 'vcenters') {
    const from = start(first) + len(first) / 2;
    const to = start(last) + len(last) / 2;
    order.forEach((index, rank) => {
      const middle = from + ((to - from) * rank) / steps;
      const delta = Math.round(middle - (start(boxes[index]) + len(boxes[index]) / 2));
      if (horizontal) out[index].dx = delta;
      else out[index].dy = delta;
    });
  } else {
    const span = start(last) + len(last) - start(first);
    const totalLen = order.reduce((acc, i) => acc + len(boxes[i]), 0);
    const gap = (span - totalLen) / steps;
    let position = start(first);
    for (const index of order) {
      const delta = Math.round(position - start(boxes[index]));
      if (horizontal) out[index].dx = delta;
      else out[index].dy = delta;
      position += len(boxes[index]) + gap;
    }
  }
  return out;
}

export const ALIGN_LABELS: Record<AlignKind, string> = {
  left: '左对齐', hcenter: '水平居中', right: '右对齐',
  top: '顶对齐', vcenter: '垂直居中', bottom: '底对齐',
};

export const DISTRIBUTE_LABELS: Record<DistributeKind, string> = {
  hcenters: '水平分布（中心）', vcenters: '垂直分布（中心）',
  hspacing: '水平分布（等间距）', vspacing: '垂直分布（等间距）',
};
