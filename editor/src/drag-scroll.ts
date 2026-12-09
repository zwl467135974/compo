/**
 * Edge scrolling for a drag held over a scroll container — the layers list
 * follows a drag toward its ends, which the browser's own drag scrolling does
 * not do for an inner list. No DOM imports: the panel asks this each frame.
 */

/** How far the container scrolls this frame: negative toward its start.
 *  Zero outside the two edge bands and for a pointer that is not over the
 *  container; inside a band the step grows linearly from 1 px at its inner
 *  edge to `max` at the container's own edge. */
export function edgeScrollDelta(pointer: number, start: number, end: number, edge: number, max: number): number {
  if (edge <= 0 || max <= 0 || pointer < start || pointer > end) return 0;
  // a container shorter than two bands splits what it has
  const band = Math.min(edge, Math.max(1, (end - start) / 2));
  const step = (into: number): number => Math.max(1, Math.round(max * Math.min(1, into / band)));
  if (pointer < start + band) return -step(start + band - pointer);
  if (pointer > end - band) return step(pointer - (end - band));
  return 0;
}
