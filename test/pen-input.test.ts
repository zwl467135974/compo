/**
 * Pen input for the paint tools (editor/src/pen-input.ts): a pen's pressure is
 * the only pressure followed — a mouse reports 0.5 in Chromium while its
 * button is held and used to be read as half pressure —, a pen's pose reaches
 * the stroke record under the engine's own names, and the pressure buttons
 * wait for a pen that has actually been seen. The rules are Compositor
 * v1.8.2's (`CanvasView.penPressure`, `PenPressureTests`, `PenInput`).
 * Run: npx tsx test/pen-input.test.ts
 */
import { PenInput, afterThePress, forgetPenInput, penEraserEnd, penPose, penPressure, watchPenInput, type PenInputSurface } from '../editor/src/pen-input.js';
import { mirrorPasses, translateExtras } from '../editor/src/v2-brush.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** what Chromium reports for a mouse drag: 0.5 while the button is held */
const mouse = (pressure: number): Pick<PointerEvent, 'pointerType' | 'pressure'> => ({ pointerType: 'mouse', pressure });
const pen = (pressure: number): Pick<PointerEvent, 'pointerType' | 'pressure'> => ({ pointerType: 'pen', pressure });

await test('penPressure: a mouse is not a pen — its 0.5 paints at full pressure', () => {
  assert(penPressure(mouse(0.5)) === 1, 'a mouse drag reports 0.5 and must paint at full pressure');
  assert(penPressure(mouse(0)) === 1 && penPressure(mouse(1)) === 1, 'a mouse at rest or "fully pressed" (a Force Touch trackpad) is still a mouse');
  assert(penPressure({ pointerType: 'touch', pressure: 0.5 }) === 1 && penPressure({ pointerType: 'touch', pressure: 0.9 }) === 1, "a touch's pressure is the digitizer's guess, not a pen's");
});

await test('penPressure: a pen is followed, clamped to 0..1, and a sample with no reading is full pressure', () => {
  assert(penPressure(pen(0.3)) === 0.3 && penPressure(pen(1)) === 1 && penPressure(pen(0.05)) === 0.05, "the pen's own pressure");
  assert(penPressure(pen(1.7)) === 1, 'above 1 clamps to 1');
  assert(penPressure(pen(0)) === 1 && penPressure(pen(Number.NaN)) === 1, 'a pen sample with no reading keeps the old rule: full pressure');
  assert(penPressure({ pointerType: 'eraser', pressure: 0.4 }) === 0.4, 'a browser that gives the eraser end its own pointer type is still a pen: its pressure is followed');
});

type EndEvent = Pick<PointerEvent, 'pointerType' | 'button' | 'buttons'>;
const end = (pointerType: string, button: number, buttons: number): EndEvent =>
  ({ pointerType: pointerType as PointerEvent['pointerType'], button: button as number, buttons });

await test('penEraserEnd: the eraser end is button 5 or the eraser bit on a pen — never a barrel button, never a mouse', () => {
  assert(penEraserEnd(end('pen', 5, 32)), 'the press: button 5 and the eraser bit');
  assert(penEraserEnd(end('pen', -1, 32)), 'a move while it touches: no button changed, the eraser bit still set');
  assert(penEraserEnd(end('eraser', 0, 1)), 'a browser that gives the end its own pointer type');
  assert(!penEraserEnd(end('pen', 0, 1)), 'the tip is not the eraser end');
  // PhotoCraft: "an eraser button on the barrel is not the eraser end" — the barrel's buttons are the secondary and auxiliary ones
  assert(!penEraserEnd(end('pen', 2, 2)) && !penEraserEnd(end('pen', 1, 4)), 'a barrel button is not the eraser end');
  assert(!penEraserEnd(end('mouse', 5, 32)) && !penEraserEnd(end('touch', 0, 1)), 'a mouse or a touch never is, whatever its buttons say');
});

type PoseEvent = Pick<PointerEvent, 'pointerType' | 'tiltX' | 'tiltY' | 'twist' | 'tangentialPressure'>;
const penPoseEvent = (tiltX: number, tiltY: number, twist: number, tangentialPressure: number, pointerType = 'pen'): PoseEvent =>
  ({ pointerType, tiltX, tiltY, twist, tangentialPressure });

await test('penPose: what a pen reported, under the record\'s names, to two decimals', () => {
  assert(JSON.stringify(penPose(penPoseEvent(40, -20.004, 90, 0.5))) === JSON.stringify({ tiltX: 40, tiltY: -20, rotation: 90, wheel: 0.5 }), 'tilt X / Y, barrel rotation, wheel');
  assert(JSON.stringify(penPose(penPoseEvent(37.4399, 0, 0, 0))) === JSON.stringify({ tiltX: 37.44 }), 'two decimals; an axis at rest is not written');
});

await test('penPose: a pen at rest, or anything that is not a pen, carries no pose', () => {
  assert(penPose(penPoseEvent(0, 0, 0, 0)) === undefined, 'an upright pen writes nothing — the record stays what a mouse writes');
  assert(penPose(penPoseEvent(40, 20, 90, 0.5, 'mouse')) === undefined, 'a mouse that reports a tilt is not believed');
  assert(penPose({ pointerType: 'pen', tiltX: Number.NaN, tiltY: 0, twist: 0, tangentialPressure: 0 }) === undefined, 'a NaN tilt is no reading');
});

await test('penPose: clamped to what the validators take (tilt ±90, rotation 0..360, wheel 0..1)', () => {
  assert(JSON.stringify(penPose(penPoseEvent(120, -120, -90, 2))) === JSON.stringify({ tiltX: 90, tiltY: -90, rotation: 270, wheel: 1 }), 'clamped; a negative twist wraps round');
  assert(penPose(penPoseEvent(0, 0, 0, 0.004)) === undefined, 'a wheel reading that rounds to 0 is not written');
});

/** a listener surface that counts what was added and removed */
class Surface implements PenInputSurface {
  readonly listeners = new Map<string, Set<(e: Event) => void>>();
  #removed = 0;
  get removed(): number {
    return this.#removed;
  }
  addEventListener(type: string, listener: (e: Event) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: (e: Event) => void): void {
    this.#removed++;
    this.listeners.get(type)?.delete(listener);
  }
  /** an event as the handler reads it: its type and pointer type, the surface as its target (as a
   *  window's own event has), and whatever else the test gives (`buttons`, another `target`) */
  fire(type: string, pointerType: string, extra: Record<string, unknown> = {}): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) l({ pointerType, type, target: this, ...extra } as unknown as Event);
  }
  get count(): number {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0);
  }
}

// a read through a function: the compiler keeps a count narrowed by an earlier assert
const listening = (s: Surface): number => s.count;

await test('the pressure buttons wait for a pen: a mouse never counts, a pen\'s hover does, once', () => {
  forgetPenInput();
  // reads through functions: a plain read narrowed by an earlier assert stays narrowed for the compiler
  const calls = { n: 0 };
  const seenCalls = (): number => calls.n;
  const seen = (): boolean => PenInput.seen;
  assert(seen() === false, 'nothing is remembered: a reload starts without a pen');
  const surface = new Surface();
  watchPenInput(surface, () => { calls.n++; });
  assert(surface.count === 3, 'listening for a press, a move and an entry');
  surface.fire('pointerdown', 'mouse');
  surface.fire('pointermove', 'mouse');
  surface.fire('pointermove', 'touch');
  assert(seen() === false && seenCalls() === 0, 'a mouse and a touch do not count');
  // a pen that comes near the tablet counts, before it touches: its hover moves are pen moves
  surface.fire('pointermove', 'pen');
  assert(seen() === true && seenCalls() === 1, 'the first pen event says so once');
  assert(listening(surface) === 0 && surface.removed === 3, 'and nothing more is listened for');
  surface.fire('pointerdown', 'pen');
  watchPenInput(surface, () => { calls.n++; });
  assert(seenCalls() === 1 && listening(surface) === 0, 'later pen events and a second watch add nothing');
  forgetPenInput();
  assert(seen() === false, 'test support: forget, as a reload does');
});

await test('afterThePress: what a hover asks for runs now; what a press asks for waits until the gesture ends', () => {
  // nothing held — a hover or an entry: now
  {
    const surface = new Surface();
    const calls = { n: 0 };
    const shown = (): number => calls.n;
    afterThePress(surface, { type: 'pointermove', buttons: 0 }, () => { calls.n++; });
    assert(shown() === 1 && listening(surface) === 0, 'a hover: now, and nothing is listened for');
  }
  // a press: once the pointer is released, and nothing is listened for after
  {
    const surface = new Surface();
    const calls = { n: 0 };
    const shown = (): number => calls.n;
    afterThePress(surface, { type: 'pointerdown', buttons: 1 }, () => { calls.n++; });
    assert(shown() === 0 && listening(surface) === 3, 'under a press: nothing yet, listening for the three ways a press ends');
    surface.fire('pointermove', 'pen', { buttons: 1 });
    assert(shown() === 0, 'a move with the pointer still down changes nothing');
    surface.fire('pointerup', 'pen', { buttons: 0 });
    assert(shown() === 1 && listening(surface) === 0, 'the release shows it once, and nothing is listened for any more');
    surface.fire('pointerup', 'pen', { buttons: 0 });
    assert(shown() === 1, 'a second release adds nothing');
  }
  // a move that arrives with a button already held (the pen landed outside the canvas) waits the same way
  for (const end of ['pointercancel', 'blur']) {
    const surface = new Surface();
    const calls = { n: 0 };
    const shown = (): number => calls.n;
    afterThePress(surface, { type: 'pointermove', buttons: 32 }, () => { calls.n++; });
    assert(shown() === 0, `${end}: held, so nothing yet`);
    surface.fire(end, 'pen', { buttons: 0 });
    assert(shown() === 1 && listening(surface) === 0, `${end}: ends the wait like a release does`);
  }
  // the press takes the focus off a control (a slider in the options bar, say), and its `blur`
  // reaches the window too: that is not the window losing focus, and does not end the wait
  // (measured in the editor: the boxes came up under the press and the canvas moved)
  {
    const surface = new Surface();
    const calls = { n: 0 };
    const shown = (): number => calls.n;
    afterThePress(surface, { type: 'pointerdown', buttons: 1 }, () => { calls.n++; });
    surface.fire('blur', 'pen', { target: { id: 'opt-size' } });
    assert(shown() === 0 && listening(surface) === 3, 'a control losing the focus: still waiting, still listening');
    surface.fire('blur', 'pen');
    assert(shown() === 1 && listening(surface) === 0, 'the window losing focus: ends the wait');
  }
  // the whole path: the first pen event of the session is a press
  {
    forgetPenInput();
    const surface = new Surface();
    const calls = { n: 0 };
    const shown = (): number => calls.n;
    watchPenInput(surface, (e) => afterThePress(surface, e, () => { calls.n++; }));
    surface.fire('pointerdown', 'pen', { buttons: 1 });
    assert(PenInput.seen === true && shown() === 0, 'the pen counts as seen at once; what it reveals waits');
    surface.fire('pointerup', 'pen', { buttons: 0 });
    assert(shown() === 1, 'and comes with the release');
    forgetPenInput();
  }
});

await test('mirrorPasses: the pose rides along with the pressure when a stroke is reflected', () => {
  const passes = mirrorPasses([{ x: 10, y: 20, pressure: 0.5, tiltX: 30, rotation: 90 }], { mode: 'vertical', center: [100, 100] });
  assert(JSON.stringify(passes) === JSON.stringify([[{ x: 190, y: 20, pressure: 0.5, tiltX: 30, rotation: 90 }]]), 'the position is reflected, the pressure and the pose are not');
  const dual = mirrorPasses([{ x: 10, y: 20, pressure: 1, tiltY: -15 }], { mode: 'dual', center: [100, 100] });
  assert(dual.length === 3 && dual.every((p) => p[0].tiltY === -15 && p[0].pressure === 1), 'every pass of a dual-axis stroke (two directions and the inversion) keeps the pose');
});

await test('translateExtras: 关 stays off, even with a curve drawn', () => {
  const out = translateExtras({ sizeControl: 'off', sizeCurve: [[0, 0], [1, 1]], opacityControl: 'off', opacityCurve: [[0, 0], [1, 1]], flowControl: 'off', flowCurve: [[0, 0], [1, 1]] }) as Record<string, Record<string, Record<string, unknown>>>;
  assert(out.shapeDynamics.size.control === 'off', 'the size control is written as off');
  assert(out.transfer.opacity.control === 'off' && out.transfer.flow.control === 'off', 'so are opacity and flow — a drawn curve no longer implies pen pressure over a chosen 关');
  // no control chosen at all: the curve still implies its control, as it always did
  const implied = translateExtras({ opacityCurve: [[0, 0], [0.5, 0.2], [1, 1]] }) as Record<string, Record<string, Record<string, unknown>>>;
  assert(implied.transfer.opacity.control === 'penPressure', 'a curve with no control chosen implies pen pressure');
});

await test('translateExtras: the pen\'s tilt, rotation and wheel drive a channel; minimum, tilt scale and projection ride along', () => {
  const out = translateExtras({ sizeControl: 'penTilt', sizeMinimum: 0.25, tiltScale: 1.5, brushProjection: true, opacityControl: 'rotation', flowControl: 'stylusWheel' }) as Record<string, Record<string, unknown>>;
  const size = out.shapeDynamics.size as Record<string, unknown>;
  assert(size.control === 'penTilt' && size.minimum === 0.25, 'size ← pen tilt, floored at a quarter of the tip');
  assert(out.shapeDynamics.enabled === true && out.shapeDynamics.tiltScale === 1.5 && out.shapeDynamics.brushProjection === true, 'the section is on, with its tilt scale and projection');
  const tr = out.transfer as Record<string, Record<string, unknown>>;
  assert(tr.opacity.control === 'rotation' && tr.flow.control === 'stylusWheel', 'opacity ← barrel rotation, flow ← wheel');
  assert(out.shapeDynamics.angle === undefined, 'nothing else was invented');
  const clamp = translateExtras({ tiltScale: 9 }) as Record<string, Record<string, unknown>>;
  assert(clamp.shapeDynamics.tiltScale === 2 && clamp.shapeDynamics.enabled === true, 'tilt scale is 0..2');
  const none = translateExtras({ sizeControl: 'nonsense' }) as Record<string, unknown>;
  assert(none.shapeDynamics === undefined, 'a control the engine does not know is not passed on');
});

/** translateExtras's output two levels deep: a section's leaves are `unknown`, its rows are read through `row` */
type Sections = Record<string, Record<string, unknown>>;
const row = (section: Record<string, unknown>, name: string): Record<string, unknown> => section[name] as Record<string, unknown>;

await test('translateExtras: angle takes the two direction controls too; roundness, the flips and one fade length ride along', () => {
  const out = translateExtras({ angleJitter: 0.2, angleControl: 'direction', roundnessJitter: 0.3, roundnessControl: 'penTilt', roundnessMinimum: 0.25, flipXJitter: true, opacityControl: 'fade', flowControl: 'fade', fadeSteps: 12 }) as Sections;
  const sd = out.shapeDynamics;
  assert(sd.enabled === true && row(sd, 'angle').jitter === 0.2 && row(sd, 'angle').control === 'direction', 'angle jitter, with the stroke\'s direction as its control');
  assert(row(sd, 'roundness').jitter === 0.3 && row(sd, 'roundness').control === 'penTilt' && row(sd, 'roundness').minimum === 0.25, 'roundness ← pen tilt, floored at a quarter');
  assert(sd.flipXJitter === true && sd.flipYJitter === undefined, 'a ticked flip is written; an unticked one is not');
  const tr = out.transfer;
  assert(row(tr, 'opacity').control === 'fade' && row(tr, 'opacity').fadeSteps === 12 && row(tr, 'flow').control === 'fade' && row(tr, 'flow').fadeSteps === 12, 'opacity and flow fade over the one fade length');
  const faded = translateExtras({ sizeControl: 'fade', angleControl: 'fade', fadeSteps: 7 }) as Sections;
  assert(row(faded.shapeDynamics, 'size').fadeSteps === 7 && row(faded.shapeDynamics, 'angle').fadeSteps === 7, 'so do size and angle');
  const wrong = translateExtras({ sizeControl: 'direction', opacityControl: 'initialDirection' }) as Record<string, unknown>;
  assert(wrong.shapeDynamics === undefined && wrong.transfer === undefined, "a direction control is angle's alone: nowhere else is it passed on");
});

await test('translateExtras: pressure size is the dialog\'s control alone — the row a ticked box writes paints what the old shortcut did', () => {
  const on = translateExtras({ sizeControl: 'penPressure' }) as Sections;
  assert(on.shapeDynamics.enabled === true && row(on.shapeDynamics, 'size').control === 'penPressure', 'tick on: the size row with pen pressure');
  const off = translateExtras({ sizeControl: 'off' }) as Sections;
  assert(row(off.shapeDynamics, 'size').control === 'off', 'tick off: the control is written as off — there is no second setting left to fall back to');
  const none = translateExtras({}) as Record<string, unknown>;
  assert(none.shapeDynamics === undefined, 'untouched: no shape dynamics at all');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
