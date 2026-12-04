/**
 * `isTypingTarget` (editor/src/shortcuts.ts): the document's shortcuts stand
 * back while the user types in a field or a menu — but a checkbox, a radio
 * button or a select is not typed in, so Ctrl+Z runs from there too (the
 * options bar's 对齐边缘 is ticked, then undone). Run: npx tsx test/shortcuts-target.test.ts
 */
import { isTypingTarget } from '../editor/src/shortcuts.js';

let passed = 0, failed = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const key = (target: unknown, mods: { ctrl?: boolean; meta?: boolean; alt?: boolean } = {}): Event =>
  ({ target, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta, altKey: !!mods.alt } as unknown as Event);
const el = (tagName: string, type?: string, editable = false): unknown => ({ tagName, type, isContentEditable: editable });

test('a text field, a textarea and a contenteditable keep every key, Ctrl held or not', () => {
  assert(isTypingTarget(key(el('INPUT', 'text'))) && isTypingTarget(key(el('INPUT', 'text'), { ctrl: true })), 'a text input');
  assert(isTypingTarget(key(el('INPUT', 'number'), { meta: true })), 'a number input');
  assert(isTypingTarget(key(el('TEXTAREA'), { ctrl: true })), 'a textarea');
  assert(isTypingTarget(key(el('DIV', undefined, true), { ctrl: true })), 'a contenteditable');
});

test('a checkbox, a radio button and a select are not typed in: with Ctrl or ⌘ held the shortcuts run from there', () => {
  for (const control of [el('INPUT', 'checkbox'), el('INPUT', 'radio'), el('SELECT')]) {
    assert(isTypingTarget(key(control)), 'a plain key is the control\'s own (Space, the arrows, type-ahead)');
    assert(!isTypingTarget(key(control, { ctrl: true })), 'Ctrl+key reaches the document');
    assert(!isTypingTarget(key(control, { meta: true })), '⌘+key reaches the document');
    assert(isTypingTarget(key(control, { alt: true })), 'Alt alone stays the control\'s (Alt+Down opens a menu)');
  }
});

test('with no form control involved there is nothing being typed', () => {
  assert(!isTypingTarget(key(el('CANVAS'))) && !isTypingTarget(key(null)) && !isTypingTarget(key({})), 'the canvas, no target, a target without a tag');
});
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
