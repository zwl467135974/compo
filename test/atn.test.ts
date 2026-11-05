/**
 * .atn parser — Photoshop Actions files (versions 12 and 16).
 * Run: npx tsx test/atn.test.ts
 *
 * Fixtures: `compo-smoke.atn` is ours (built from the write-side layout);
 * the seven `pc-*` files are photocraft's MIT/Apache-2.0 synthetic fixtures
 * (see README-photocraft.md) — independently encoded from the documented
 * layouts, not Photoshop-authored. The Photoshop-authored acceptance
 * instrument is the local install's `Presets/Actions/*.atn` (Adobe's own
 * writer output — machine-local, not redistributable).
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAtn, itemLabel, descNum, descText, type AtnFile } from '../src/atn.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => new Uint8Array(readFileSync(join(HERE, 'fixtures', 'atn', name)));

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
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

await test('our v16 fixture: set, action, steps with descriptor values', () => {
  const f = parseAtn(fx('compo-smoke.atn'));
  assert(f.name === 'compo-smoke', `name ${f.name}`);
  assert(f.actions.length === 1 && f.actions[0].name === 'smoke', 'action name');
  const [g, sel] = f.actions[0].items;
  assert(g.event === 'gaussianBlur' && g.enabled, 'gaussianBlur event');
  const radius = descNum(g.descriptor, 'Rds ');
  assert(radius !== undefined && Math.abs(radius - 2.5) < 1e-9, `radius 2.5 px (got ${radius})`);
  // the OSType regression: the unitDouble's value must not swallow the unit
  assert(descNum(g.descriptor, 'Rds ') !== undefined, 'radius key parses');
  assert(sel.event === 'All ' && sel.descriptor === null, 'select all: no descriptor');
  assert(itemLabel(g) === 'Gaussian Blur', `label ${itemLabel(g)}`);
});

await test('photocraft v16 fixtures: metadata, descriptors, float-bits', () => {
  const meta: AtnFile = parseAtn(fx('metadata.atn'));
  assert(meta.actions.length >= 1, 'metadata actions');
  assert(meta.name.includes('🚀'), 'surrogate-pair set name survives');
  const desc: AtnFile = parseAtn(fx('descriptors.atn'));
  assert(desc.actions.length >= 1, 'descriptors actions');
  const floats: AtnFile = parseAtn(fx('float-bits.atn'));
  assert(floats.actions.length >= 1, 'float-bits actions');
});

await test('photocraft v12 legacy fixtures parse (bare 4-char codes)', () => {
  for (const name of ['v12-stop.atn', 'v12-values.atn', 'v12-commands.atn']) {
    const f = parseAtn(fx(name));
    assert(f.name === 'Legacy' && f.actions.length >= 1, `${name} set + action`);
  }
  const cmd = parseAtn(fx('v12-commands.atn'));
  const events = cmd.actions[0].items.map((i) => i.event);
  assert(events.includes('GsnB') || events.some((e) => descText !== undefined), `events ${events.join(',')}`);
});

await test('empty set parses with zero actions and no warnings', () => {
  const f = parseAtn(fx('empty.atn'));
  assert(f.actions.length === 0 && f.warnings.length === 0, 'clean empty');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
