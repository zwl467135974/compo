/**
 * Correction as a protocol (the iteration list's 3.7). The owner's hand
 * reaches the agent as structured input: a correction layer committed as a
 * named revision — its strokes as data and an overlay picture to READ — and
 * review marks, a region and a sentence. While a revision is unread a rule
 * that would rewrite a protected layer is refused, force or not; reading
 * carries it. The line's own case: an agent's rule cut the owner's ear
 * outlines into dashes.
 * Run: npx tsx test/review.test.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { listReview, overlayImage } from '../src/review.js';
import type { Manifest } from '../src/types.js';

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

const W = 64, H = 64;
const TMP = mkdtempSync(join(tmpdir(), 'compo-review-'));
const SRC = join(TMP, 'src.png');
{
  const cv = createCanvas(W, H);
  cv.getContext('2d').fillStyle = '#00ff00';
  cv.getContext('2d').fillRect(0, 0, W, H);
  writeFileSync(SRC, cv.toBuffer('image/png'));
}

function png(dir: string, rel: string, colour: string, half = false): void {
  const cv = createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.fillStyle = colour;
  cx.fillRect(0, 0, W, half ? H / 2 : H);
  const p = join(dir, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, cv.toBuffer('image/png'));
}

const STROKE = { brush: { size: 6, hardness: 1, color: [0, 0, 0, 1] }, points: [{ x: 10, y: 20, pressure: 0.8 }, { x: 40, y: 22, pressure: 0.6 }], seed: 11, by: 'owner' };
/** the other kinds a revision carries since 2026-11-30 (src/paint/hand-strokes.ts) */
const DENSITY = { kind: 'density', tool: 'brush', points: [{ x: 3, y: 4, pressure: 1 }, { x: 30, y: 6, pressure: 0.5 }], size: 6, hardness: 0.8, opacity: 0.7, color: [255, 0, 0], target: 'pixels', space: 'layer', selection: false, lockAlpha: false, rendered: 'cpu', replay: 'exact', by: 'owner' };
const CONV = { kind: 'conv', tool: 'blur', points: [{ x: 1, y: 1 }, { x: 9, y: 9 }], size: 12, strength: 0.4, replay: 'exact', by: 'owner' };
const STAMP_WHY = 'reads its source (the clone offset and the pixels under them)';
const STAMP = { kind: 'stamp', tool: 'clone', points: [{ x: 2, y: 2, pressure: 1 }], size: 20, opacity: 1, replay: 'none', why: STAMP_WHY, by: 'owner' };

/** a project with an unattributed ink layer, the owner's correction layer,
 *  and a revision of it — read or unread */
function fresh(name: string, opts: { read?: boolean; marks?: Manifest['marks']; strokes?: unknown[]; version?: number } = {}): string {
  const proj = join(TMP, name);
  mkdirSync(join(proj, 'images', 'revisions'), { recursive: true });
  png(proj, 'images/ink.png', '#ff0000');
  png(proj, 'images/fix.png', '#000000', true);
  png(proj, 'images/revisions/r1.png', '#ffffff');
  const revision = {
    id: 'r1', name: '下颌线', by: 'owner', at: 1_764_000_000_000, layer: 'fix', strokes: opts.strokes ?? [STROKE], unrecorded: 2,
    overlay: 'images/revisions/r1.png', over: 'photo', marks: opts.marks?.map((k) => k.id) ?? [],
    ...(opts.read ? { read: { by: 'agent', at: 1_764_000_100_000 } } : {}),
  };
  writeFileSync(join(proj, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: opts.version ?? 1, canvas: { width: W, height: H },
    layers: [
      { id: 'photo', kind: 'image', imageFile: 'images/ink.png' },
      { id: 'ink', kind: 'image', imageFile: 'images/ink.png' },
      { id: 'fix', kind: 'image', imageFile: 'images/fix.png', madeBy: 'owner' },
    ],
    revisions: [revision],
    ...(opts.marks ? { marks: opts.marks } : {}),
  }) + '\n');
  return proj;
}

const RULE: Op = { op: 'replaceImage', id: 'ink', source: SRC, force: true } as Op;
const manifestOf = (proj: string): Manifest => loadProject(proj).manifest;

await test('the loader reads revisions and marks at any version, and refuses a malformed one', () => {
  loadProject(fresh('load-ok'));
  const noOverlay = fresh('load-no-overlay');
  {
    const m = JSON.parse(readFileSync(join(noOverlay, 'manifest.json'), 'utf8'));
    delete m.revisions[0].overlay;
    writeFileSync(join(noOverlay, 'manifest.json'), JSON.stringify(m));
  }
  let msg = '';
  try { loadProject(noOverlay); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('overlay'), `the overlay is required, got: ${msg}`);
  const badMark = fresh('load-bad-mark', { marks: [{ id: 'm1', rect: [0, 0, 10] as unknown as [number, number, number, number], text: '耳朵', by: 'owner', at: 1 }] });
  let msg2 = '';
  try { loadProject(badMark); } catch (e) { msg2 = (e as Error).message; }
  assert(msg2.includes('rect'), `a three-number rect is refused, got: ${msg2}`);
  const badStroke = fresh('load-bad-stroke');
  {
    const m = JSON.parse(readFileSync(join(badStroke, 'manifest.json'), 'utf8'));
    m.revisions[0].strokes[0].by = 'agent';
    writeFileSync(join(badStroke, 'manifest.json'), JSON.stringify(m));
  }
  let msg3 = '';
  try { loadProject(badStroke); } catch (e) { msg3 = (e as Error).message; }
  assert(msg3.includes('by: "owner"'), `a revision holds the owner's strokes only, got: ${msg3}`);
});

await test('an unread correction stops a rule over a protected layer — force does not carry it', async () => {
  const proj = fresh('unread');
  const inkBefore = readFileSync(join(proj, 'images', 'ink.png'));
  let msg = '';
  try { await applyOps(proj, [RULE]); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('unread') && msg.includes('"r1"') && msg.includes('read: ["r1"]'), `the message names the revision and the way out, got: ${msg}`);
  assert(readFileSync(join(proj, 'images', 'ink.png')).equals(inkBefore), 'nothing changed');
  // what is not a rule still runs, and the report says what is waiting
  const r = await applyOps(proj, [{ op: 'updateLayer', id: 'ink', patch: { opacity: 0.5 } }]);
  assert(r.review?.unread.length === 1 && r.review.unread[0].name === '下颌线' && r.review.unread[0].strokes === 1 && r.review.unread[0].marks === 0, `the report carries the review state, got ${JSON.stringify(r.review)}`);
});

await test('reading the revision carries the rule, and is recorded on the revision', async () => {
  const proj = fresh('read');
  const r = await applyOps(proj, [RULE], { read: [{ id: 'r1', note: '下颌线照主人的手' }] });
  const rev = manifestOf(proj).revisions![0];
  assert(rev.read?.by === 'agent' && rev.read.note === '下颌线照主人的手', `read is stamped with the note, got ${JSON.stringify(rev.read)}`);
  assert(r.review === undefined, `nothing waits any more, got ${JSON.stringify(r.review)}`);
  // a second rule needs no reading now
  await applyOps(proj, [RULE]);
  let msg = '';
  try { await applyOps(proj, [{ op: 'updateLayer', id: 'ink', patch: { opacity: 1 } }], { read: ['nope'] }); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('no revision with id "nope"'), `an unknown id is named, got: ${msg}`);
});

await test('a read revision blocks nothing; the strokes stay the owner\'s', async () => {
  const proj = fresh('already-read', { read: true });
  await applyOps(proj, [RULE]);
  const rev = manifestOf(proj).revisions![0];
  assert(rev.strokes[0].by === 'owner' && rev.layer === 'fix' && rev.unrecorded === 2, 'the revision is untouched by the rule');
});

await test('marks: the agent answers, never deletes, the owner\'s note; its own it may remove', async () => {
  const proj = fresh('marks', { read: true, marks: [{ id: 'm1', rect: [4, 4, 20, 20], text: '这里的耳朵线条断了', by: 'owner', at: 5, layerId: 'ink' }] });
  const add = await applyOps(proj, [{ op: 'addMark', mark: { rect: [1, 1, 8, 8], text: '  我没法处理这一块  ' } }]);
  assert(add.review?.openMarks === 2, `two open marks, got ${JSON.stringify(add.review)}`);
  const mine = manifestOf(proj).marks!.find((k) => k.by === 'agent')!;
  assert(mine.text === '我没法处理这一块' && mine.at > 0 && !mine.layerId, `added trimmed, by the agent, got ${JSON.stringify(mine)}`);
  let msg = '';
  try { await applyOps(proj, [{ op: 'removeMark', id: 'm1' }] as Op[]); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('owner') && msg.includes('resolveMark'), `the owner's note is not the agent's to delete, got: ${msg}`);
  const done = await applyOps(proj, [{ op: 'resolveMark', id: 'm1', note: '已按你的线接上' }, { op: 'removeMark', id: mine.id }] as Op[]);
  assert(done.review === undefined, `one answered, one removed — nothing waits, got ${JSON.stringify(done.review)}`);
  const m1 = manifestOf(proj).marks!.find((k) => k.id === 'm1')!;
  assert(m1.resolved?.by === 'agent' && m1.resolved.note === '已按你的线接上', `resolved with the note, got ${JSON.stringify(m1)}`);
  let msg2 = '';
  try { await applyOps(proj, [{ op: 'resolveMark', id: 'm1' }] as Op[]); } catch (e) { msg2 = (e as Error).message; }
  assert(msg2.includes('already resolved'), `answering twice is refused, got: ${msg2}`);
  let msg3 = '';
  try { await applyOps(proj, [{ op: 'addMark', mark: { rect: [0, 0, 4, 4], text: '   ' } }] as Op[]); } catch (e) { msg3 = (e as Error).message; }
  assert(msg3.includes('empty'), `a mark is a sentence, got: ${msg3}`);
});

await test('compo_revisions lists what waits, and returns the overlay to read', async () => {
  const proj = fresh('listing', { marks: [
    { id: 'm1', rect: [0, 0, 4, 4], text: '旧', by: 'owner', at: 1, resolved: { by: 'owner', at: 2 } },
    { id: 'm2', rect: [0, 0, 4, 4], text: '新', by: 'owner', at: 9 },
  ] });
  const listing = listReview(proj);
  assert(listing.unread === 1 && listing.openMarks === 1, `one unread revision, one open mark, got ${JSON.stringify([listing.unread, listing.openMarks])}`);
  assert(listing.marks[0].id === 'm2', 'open marks come first');
  assert(listing.revisions[0].unread && listing.revisions[0].overlayPath.includes('r1.png'), 'the overlay is named by path for a client that reads files');
  const img = await overlayImage(proj, 'r1');
  const dec = await loadImage(Buffer.from(img.data, 'base64'));
  assert(dec.width === W && dec.height === H && img.mimeType === 'image/jpeg', `the overlay picture at its size, got ${img.mimeType} ${dec.width}×${dec.height}`);
  let msg = '';
  try { await overlayImage(proj, 'nope'); } catch (e) { msg = (e as Error).message; }
  assert(msg.includes('no revision'), `an unknown revision is named, got: ${msg}`);
});

await test('a revision carries every kind of stroke; the loader reads them and refuses a broken one, field by field', () => {
  loadProject(fresh('kinds-ok', { strokes: [STROKE, DENSITY, CONV, STAMP] }));
  const broken: Array<[unknown, string]> = [
    [{ ...DENSITY, size: 'big' }, 'strokes[0].size'],
    [{ ...CONV, tool: 'clone' }, 'strokes[0].tool'],
    [{ ...STAMP, replay: 'exact' }, 'strokes[0].replay'],
    [{ kind: 'foo', points: [{ x: 1, y: 1 }] }, 'strokes[0].kind'],
    [{ brush: { size: 4 }, points: [{ x: 1, y: 1 }] }, 'strokes[0].seed'],
    [{ ...DENSITY, by: 'agent' }, 'by: "owner"'],
  ];
  broken.forEach(([stroke, word], i) => {
    let msg = '';
    try { loadProject(fresh(`kinds-bad-${i}`, { strokes: [stroke] })); } catch (e) { msg = (e as Error).message; }
    assert(msg.includes(word), `${word}: got ${msg || 'nothing'}`);
  });
});

await test('a revision carries a mask stroke\'s record from format 28; below it the loader refuses it by name', () => {
  const maskStroke = { ...STROKE, target: 'mask' };
  let msg = '';
  try {
    loadProject(fresh('mask-at-1', { strokes: [maskStroke] }));
  } catch (e) {
    msg = (e as { issues?: string[] }).issues?.join('\n') ?? String(e);
  }
  assert(/needs version 28/.test(msg), `at v1: ${msg}`);
  loadProject(fresh('mask-at-28', { strokes: [maskStroke], version: 28 }));
});

await test('a revision carries a stroke\'s grain from format 30; below it the loader refuses it by name, and a grain it cannot read names the field', () => {
  const grain = { style: 'canvas', size: 64, seed: 3, depth: 1 };
  let msg = '';
  try {
    loadProject(fresh('grain-at-29', { strokes: [{ ...STROKE, grain }], version: 29 }));
  } catch (e) {
    msg = (e as { issues?: string[] }).issues?.join('\n') ?? String(e);
  }
  assert(/grain on a stroke record needs version 30/.test(msg), `at v29: ${msg}`);
  loadProject(fresh('grain-at-30', { strokes: [{ ...STROKE, grain }], version: 30 }));
  msg = '';
  try {
    loadProject(fresh('grain-unreadable', { strokes: [{ ...STROKE, grain: { style: 'silk', depth: 0.5 } }], version: 30 }));
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(/grain\.style must be noise, canvas, paper or dots/.test(msg), `a grain the engine cannot read: ${msg}`);
});

await test('the listing sums the hand up, unread comes first, and the records come when asked', () => {
  const proj = fresh('hand', { strokes: [STROKE, DENSITY, CONV, STAMP] });
  {
    const m = JSON.parse(readFileSync(join(proj, 'manifest.json'), 'utf8'));
    // a newer revision the agent has read
    m.revisions.push({ ...m.revisions[0], id: 'r2', name: '耳朵', at: m.revisions[0].at + 1000, strokes: [], read: { by: 'agent', at: m.revisions[0].at + 2000 } });
    writeFileSync(join(proj, 'manifest.json'), JSON.stringify(m));
  }
  const listing = listReview(proj);
  assert(listing.revisions.map((r) => r.id).join() === 'r1,r2', `the unread one comes first, got ${listing.revisions.map((r) => r.id)}`);
  const { hand } = listing.revisions[0];
  assert(listing.revisions[0].strokes === 4 && hand.total === 4 && hand.exact === 3 && hand.approx === 0 && hand.none === 1, `the counts, got ${JSON.stringify(hand)}`);
  assert(hand.byKind.engine === 1 && hand.byKind.density === 1 && hand.byKind.conv === 1 && hand.byKind.stamp === 1, 'by kind');
  assert(JSON.stringify(hand.tools) === JSON.stringify([{ tool: 'brush', count: 2 }, { tool: 'blur', count: 1 }, { tool: 'clone', count: 1 }]), `the tools, got ${JSON.stringify(hand.tools)}`);
  assert(JSON.stringify(hand.noneWhy) === JSON.stringify([STAMP_WHY]) && hand.bounds === null, 'why a stroke cannot be replayed; points in two spaces are not boxed together');
  assert(listing.revisions.every((r) => r.records === undefined), 'the records are not printed unless asked');
  const full = listReview(proj, { includeStrokes: true });
  assert(full.revisions[0].records?.map((r) => r.kind ?? 'engine').join() === 'engine,density,conv,stamp', `the records when asked, got ${JSON.stringify(full.revisions[0].records)}`);
});

await test('replayRevision replays paint-engine strokes from a revision (append and replace) and skips non-engine kinds', async () => {
  const proj = fresh('replay-rev', { strokes: [STROKE, DENSITY, CONV, STAMP] });
  // Append onto a fresh agent target layer — only the 1 engine stroke is replayed
  await applyOps(proj, [
    { op: 'addLayer', layer: { id: 'target', name: '重放目标', kind: 'image', madeBy: 'agent' } },
    { op: 'replayRevision', revision: 'r1', id: 'target' },
  ]);
  const m1 = loadProject(proj).manifest;
  const t1 = m1.layers.find((l) => l.id === 'target');
  assert(t1 && Array.isArray(t1.strokes) && t1.strokes.length === 1, `expected 1 replayed stroke, got ${t1?.strokes?.length}`);
  assert(m1.version >= 13, `expected version >= 13, got ${m1.version}`);

  // Replace mode (append: false) on an unread-revision protected owner layer is refused
  let refused = '';
  try {
    await applyOps(proj, [{ op: 'replayRevision', revision: 'r1', id: 'fix', append: false, force: true }]);
  } catch (e) {
    refused = (e as Error).message;
  }
  assert(/unread/.test(refused), `replace on protected layer with unread revision must refuse, got: ${refused}`);

  // Passing read: ['r1'] + force: true allows replace on the owner layer
  await applyOps(proj, [{ op: 'replayRevision', revision: 'r1', id: 'fix', append: false, force: true }], { read: ['r1'] });
  const fixLayer = loadProject(proj).manifest.layers.find((l) => l.id === 'fix');
  assert(fixLayer && Array.isArray(fixLayer.strokes) && fixLayer.strokes.length === 1, `expected 1 stroke after replace`);

  // Revision with only non-engine strokes fails clearly
  const onlyConv = fresh('replay-none', { strokes: [CONV, STAMP] });
  let noneErr = '';
  try {
    await applyOps(onlyConv, [{ op: 'replayRevision', revision: 'r1', id: 'fix' }]);
  } catch (e) {
    noneErr = (e as Error).message;
  }
  assert(/no replayable paint-engine strokes/.test(noneErr), `expected clear error, got: ${noneErr}`);
});

rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const results = `${passed} passed, ${failed} failed`;
console.log(`review: ${results}`);
if (failed > 0) process.exit(1);
