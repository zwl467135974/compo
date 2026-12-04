/**
 * The rotate pointer, made once for each of sixteen facings: a curved double
 * arrow turned to face out from the box through the corner it sits beside,
 * a white outline under a black arrow so it reads on dark and light alike
 * (Compositor's `rotationCursor`). A CSS cursor from a 28 px PNG, its
 * hotspot in the middle.
 */
const STEPS = 16;
const SIZE = 28;
const cache: string[] = [];

/** `facing` is the angle from `rotateFacing`, in screen space. */
export function rotateCursor(facing: number): string {
  const step = ((Math.round((facing / (2 * Math.PI)) * STEPS) % STEPS) + STEPS) % STEPS;
  cache[step] ??= make(step);
  return cache[step];
}

function make(step: number): string {
  const cv = document.createElement('canvas');
  cv.width = SIZE;
  cv.height = SIZE;
  const ctx = cv.getContext('2d')!;
  ctx.translate(SIZE / 2, SIZE / 2);
  ctx.rotate((step / STEPS) * Math.PI * 2);
  // facing right: a gentle arc bulging outward round a centre behind it, and
  // at each end a head pointing on along the arc
  const scale = 0.75;
  const radius = 10.5 * scale;
  const cx = -6.5 * scale;
  const sweep = Math.PI / 4.4;
  const arc = new Path2D();
  const heads = new Path2D();
  arc.arc(cx, 0, radius, -sweep, sweep);
  for (const end of [-sweep, sweep]) {
    const bx = cx + Math.cos(end) * radius;
    const by = Math.sin(end) * radius;
    // the way the arc runs at this end, away from its middle
    const sign = end > 0 ? 1 : -1;
    const ax = -Math.sin(end) * sign;
    const ay = Math.cos(end) * sign;
    const sx = -ay;
    const sy = ax;
    heads.moveTo(bx + ax * 5.5 * scale, by + ay * 5.5 * scale);
    heads.lineTo(bx + sx * 3.6 * scale, by + sy * 3.6 * scale);
    heads.lineTo(bx - sx * 3.6 * scale, by - sy * 3.6 * scale);
    heads.closePath();
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // a white outline first, so it shows on dark and light alike, then the black arrow over it
  ctx.strokeStyle = '#fff';
  ctx.fillStyle = '#fff';
  ctx.lineWidth = 4.2;
  ctx.stroke(arc);
  ctx.lineWidth = 2.6;
  ctx.stroke(heads);
  ctx.fill(heads);
  ctx.strokeStyle = '#000';
  ctx.fillStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.stroke(arc);
  ctx.fill(heads);
  return `url(${cv.toDataURL('image/png')}) ${SIZE / 2} ${SIZE / 2}, move`;
}
