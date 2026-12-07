/**
 * Pen input for the paint tools: what a pointer event may tell the brush
 * engines, and whether a pen has turned up at all.
 *
 * Only a pen's pressure is followed. Chromium reports 0.5 for a mouse while its
 * button is held, and a touch's pressure is the digitizer's guess; both paint
 * at full pressure, as they do in Photoshop and in the reference (Compositor
 * v1.8.2 `CanvasView.penPressure` and its `PenPressureTests`).
 *
 * Pure functions over the event's fields, so Node tests need no DOM.
 */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** A pen, whichever end: browsers that give the eraser end its own pointer
 *  type say `"eraser"`; Chromium keeps `"pen"` and marks the end on the
 *  buttons (`penEraserEnd`). */
const isPen = (pointerType: string): boolean => pointerType === 'pen' || pointerType === 'eraser';

/** A pointer event's pressure as the engines take it: a pen's own, 1 for
 *  anything else. A pen sample that carries no reading (0, NaN) keeps the old
 *  rule and paints at full pressure — no tablet was at hand to say what a
 *  driver sends for a zero, so that case was left as it was. */
export function penPressure(e: Pick<PointerEvent, 'pointerType' | 'pressure'>): number {
  if (!isPen(e.pointerType)) return 1;
  return e.pressure > 0 && Number.isFinite(e.pressure) ? clamp(e.pressure, 0, 1) : 1;
}

/** The pen's pose on one sample, in the stroke record's own names (the engine
 *  reads `tiltX`, `tiltY`, `rotation`, `wheel`; W3C Pointer Events `tiltX`,
 *  `tiltY` in degrees, `twist` in degrees, `tangentialPressure` 0..1). Only
 *  what a pen reported and what is not the rest pose, so a mouse's record
 *  stays what it was. */
export interface PenPose {
  tiltX?: number;
  tiltY?: number;
  rotation?: number;
  wheel?: number;
}

export function penPose(e: Pick<PointerEvent, 'pointerType' | 'tiltX' | 'tiltY' | 'twist' | 'tangentialPressure'>): PenPose | undefined {
  if (!isPen(e.pointerType)) return undefined;
  const pose: PenPose = {};
  // two decimals: a record full of 53-bit floats reads as noise and replays no better;
  // what rounds to nothing is not a reading
  const round = (v: number): number => Math.round(v * 100) / 100;
  const tiltX = round(clamp(e.tiltX, -90, 90));
  const tiltY = round(clamp(e.tiltY, -90, 90));
  const rotation = round(((e.twist % 360) + 360) % 360);
  // the engine's resting wheel is 1 (a mouse's); a pen without a wheel reports 0, which is not a reading
  const wheel = round(clamp(e.tangentialPressure, 0, 1));
  if (Number.isFinite(e.tiltX) && tiltX !== 0) pose.tiltX = tiltX;
  if (Number.isFinite(e.tiltY) && tiltY !== 0) pose.tiltY = tiltY;
  if (Number.isFinite(e.twist) && rotation !== 0) pose.rotation = rotation;
  if (Number.isFinite(e.tangentialPressure) && wheel > 0) pose.wheel = wheel;
  return Object.keys(pose).length > 0 ? pose : undefined;
}

/** Whether a pen has been seen since the editor loaded, so the Brush's pressure
 *  buttons show only for someone with one. A pen that comes near the tablet
 *  counts, before it touches (its hover moves carry `pointerType: "pen"`).
 *  Nothing is remembered between launches: with the tablet unplugged the
 *  buttons stay away until a pen turns up again (Compositor `PenInput`). */
export const PenInput = {
  seen: false,
};

/** Whether the event came from the pen's eraser end. Pointer Events keep the
 *  pen a `"pen"` and mark the end two ways: `button` 5 on the press, and the
 *  `buttons` bit 32 while it touches (the barrel's own buttons are the
 *  secondary and auxiliary ones, never 5 — PhotoCraft's rule: "an eraser
 *  button on the barrel is not the eraser end"). A browser that gives the end
 *  its own pointer type says `"eraser"`. Not measured on hardware. */
export function penEraserEnd(e: Pick<PointerEvent, 'pointerType' | 'button' | 'buttons'>): boolean {
  if (e.pointerType === 'eraser') return true;
  if (e.pointerType !== 'pen') return false;
  return e.button === 5 || (e.buttons & 32) !== 0;
}

/** The surface `watchPenInput` listens on: `Window` in the editor, a plain
 *  object with the two methods in tests. */
export interface PenInputSurface {
  addEventListener(type: string, listener: (e: Event) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (e: Event) => void, capture?: boolean): void;
}

export function watchPenInput(target: PenInputSurface, onSeen?: (e: PointerEvent) => void): void {
  if (PenInput.seen) return;
  const found = (e: Event): void => {
    if (!isPen((e as PointerEvent).pointerType) || PenInput.seen) return;
    PenInput.seen = true;
    // once seen it stays seen until the page goes: nothing more to listen for
    for (const kind of ['pointerdown', 'pointermove', 'pointerover']) target.removeEventListener(kind, found, true);
    // the event goes along: the editor looks at it to know whether a press is held (`afterThePress`)
    onSeen?.(e as PointerEvent);
  };
  for (const kind of ['pointerdown', 'pointermove', 'pointerover']) target.addEventListener(kind, found, true);
}

/** The ways a press ends: the pointer is released, the browser takes the
 *  gesture away, or the window loses focus with the pointer still down. */
const PRESS_ENDS = ['pointerup', 'pointercancel', 'blur'] as const;

/** Run `show` now — unless the event that asks for it comes with a press
 *  held. Revealing the pressure buttons can grow the options bar and move the
 *  canvas, and a press must not be mapped through a canvas that moves under
 *  it (measured: the stroke's first dab landed 19 px off); so under a press
 *  `show` waits for the gesture to end. */
export function afterThePress(surface: PenInputSurface, e: Pick<Event, 'type'> & { buttons?: number }, show: () => void): void {
  const held = e.type === 'pointerdown' || (e.buttons ?? 0) !== 0;
  if (!held) {
    show();
    return;
  }
  const end = (ev: Event): void => {
    // the press takes the focus off whatever had it (a slider in the options bar, say), and that
    // control's `blur` passes here too: only the window's own means the press may be lost
    if (ev.type === 'blur' && ev.target !== surface) return;
    for (const kind of PRESS_ENDS) surface.removeEventListener(kind, end, true);
    show();
  };
  for (const kind of PRESS_ENDS) surface.addEventListener(kind, end, true);
}

/** Test support: forget every pen, as a reload does. */
export function forgetPenInput(): void {
  PenInput.seen = false;
}
