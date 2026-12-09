/**
 * Photoshop's opacity keys: one digit = tens (0 = 100%), a second digit
 * within the window = the exact percent. The brush's opacity and the
 * selected layers' both read through this (main.ts `typeOpacityDigit`).
 * Run: npx tsx test/opacity-digits.test.ts
 */
import { DIGIT_WINDOW_MS, typedPercent, isOpacityDigit } from '../editor/src/opacity-digits.js';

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

/** types `keys` `gap` ms apart starting at `t0` on a fresh buffer; the percents they asked for */
const typed = (keys: string, gap = 100, t0 = 5000): number[] => {
  const state = { buffer: '', ts: 0 };
  return [...keys].map((k, i) => typedPercent(state, Number(k), t0 + i * gap));
};

await test('typedPercent: one digit is tens, 0 is 100%', () => {
  assert(typed('1')[0] === 10 && typed('5')[0] === 50 && typed('9')[0] === 90, '1 = 10% … 9 = 90%');
  assert(typed('0')[0] === 100, '0 = 100%');
  assert(typedPercent({ buffer: '', ts: 0 }, 7, 9_000_000) === 70, 'a fresh buffer opens a number whatever the clock says');
});

await test('typedPercent: a second digit inside the window is the exact percent', () => {
  assert(typed('45').join() === '40,45', '4 then 5 = 45%');
  assert(typed('05').join() === '100,5', '0 then 5 = 5%');
  assert(typed('00').join() === '100,0', '0 then 0 asks for 0% — the caller clamps it');
  assert(typed('50')[0] === 50 && typed('55')[1] === 55, '5 then 5 = 55%');
  const edge = { buffer: '', ts: 0 };
  typedPercent(edge, 4, 1000);
  assert(typedPercent(edge, 5, 1000 + DIGIT_WINDOW_MS) === 45, 'the window is inclusive');
  assert(typed('45', DIGIT_WINDOW_MS + 1).join() === '40,50', 'a second digit after the window is a new number');
});

await test('typedPercent: a finished number does not wait for a third digit', () => {
  assert(typed('455').join() === '40,45,50', '4, 5, 5 = 45%, then 50%');
  assert(typed('055').join() === '100,5,50', '0, 5, 5 = 5%, then 50%');
  assert(typed('100').join() === '10,10,100', '1, 0 = 10%, and a 0 after it = 100%');
  assert(typed('4507').join() === '40,45,100,7', 'a 0 after a finished number starts one: 07 = 7%');
  const state = { buffer: '', ts: 0 };
  typedPercent(state, 4, 0);
  typedPercent(state, 5, 100);
  const empty = state.buffer === '';
  const again = typedPercent(state, 5, 200);
  assert(empty && again === 50 && state.buffer === '5', 'after two digits the buffer is empty, and the next digit opens a number');
});

await test('isOpacityDigit: a bare digit — and never while a Free Transform is up', () => {
  const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
    ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  for (const d of '0123456789') assert(isOpacityDigit(key(d), false), `${d} is an opacity digit`);
  for (const k of ['a', 'F5', 'Enter', '', '12', '⑤']) assert(!isOpacityDigit(key(k), false), `${JSON.stringify(k)} is not`);
  assert(!isOpacityDigit(key('5', { ctrlKey: true }), false) && !isOpacityDigit(key('5', { metaKey: true }), false), 'Ctrl or ⌘ held');
  assert(!isOpacityDigit(key('5', { altKey: true }), false) && !isOpacityDigit(key('5', { shiftKey: true }), false), 'Alt or Shift held');
  // the transform box is up: the digits are not the layers' to set — until
  // 2026-12-09 they changed the opacity of the layer under it
  assert(!isOpacityDigit(key('5'), true), 'inside a transform');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
