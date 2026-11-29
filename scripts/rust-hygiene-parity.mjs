#!/usr/bin/env node
/**
 * rust-hygiene-parity — the three commands of the iteration list's 3.10
 * (`prune`, `recipe`, `snapshots`) answer the same through the TS CLI and
 * the Rust CLI: the same text, the same JSON, the same files deleted.
 *
 * Run: node scripts/rust-hygiene-parity.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
const TSX = join(repo, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const tsCli = (args) => spawnSync(process.execPath, [TSX, 'src/cli.ts', ...args], { cwd: repo, encoding: 'utf8' });
const rsCli = (args) => spawnSync(RUST, args, { encoding: 'utf8' });

const TMP = mkdtempSync(join(tmpdir(), 'compo-hygiene-parity-'));
let passed = 0, failed = 0;
const say = (ok, name, why = '') => { if (ok) { passed++; console.log(`  ok  ${name}`); } else { failed++; console.log(`FAIL  ${name}${why ? `\n      ${why}` : ''}`); } };
const norm = (s) => s.replace(/\r\n/g, '\n').trimEnd();

try {
  // ---- the fixture -------------------------------------------------------------
  const BASE = join(TMP, 'base');
  mkdirSync(join(BASE, 'images'), { recursive: true });
  const cv = createCanvas(64, 48);
  const x = cv.getContext('2d');
  x.fillStyle = '#335577';
  x.fillRect(0, 0, 64, 48);
  const photo = cv.toBuffer('image/png');
  writeFileSync(join(BASE, 'images', 'photo.png'), photo);
  x.fillStyle = '#aa3300';
  x.fillRect(0, 0, 64, 24);
  writeFileSync(join(BASE, 'images', 'other.png'), cv.toBuffer('image/png'));
  writeFileSync(join(BASE, 'images', 'leftover.png'), photo);
  mkdirSync(join(BASE, 'images', 'nested'), { recursive: true });
  writeFileSync(join(BASE, 'images', 'nested', 'old.png'), photo);
  writeFileSync(join(BASE, 'images', 'unused.mask.png'), photo);
  // the detail layer keeps a file of its own: a baking op on a shared file stamps its recipe on every layer that shares it
  writeFileSync(join(BASE, 'images', 'eyes.png'), photo);
  const layers = [
    { id: 'photo', kind: 'image', imageFile: 'images/photo.png', madeBy: 'agent' },
    // hand-written recipes, as the dialogs and the portrait ops write them
    { id: 'tones', kind: 'solid', solid: { color: [1, 2, 3] }, madeBy: 'agent',
      recipe: { op: 'toneBands', part: 'tone 2', by: 'owner', at: 1764100000000, params: { source: 'photo', levels: [16, 28.5, 44], blur: 4, name: '色阶', clip: true, curve: [{ level: 16, color: [23, 15, 12] }] } } },
    // a glaze layer, as portraitGlaze writes it: the stops and the measured ratios are the record, not inputs
    { id: 'glaze', kind: 'solid', solid: { color: [37, 37, 37] }, mask: { file: 'images/photo.png', enabled: true, linked: true }, madeBy: 'agent',
      recipe: { op: 'portraitGlaze', part: 'glaze rs', by: 'agent', at: 1764100000002, params: { source: 'photo', id: 'glaze', region: 'skin', below: 'strands', levels: [32, 64, 96, 128, 160, 192, 224], ratios: [[1.03, 1.91], [0.61, 0.98], [0.53, 1.05]] } } },
    // the eyes' detail, as portraitDetail writes it: what it measured is the record, not an input
    { id: 'eyes', kind: 'image', imageFile: 'images/eyes.png', madeBy: 'agent',
      recipe: { op: 'portraitDetail', by: 'agent', at: 1764100000003, seed: 7, params: { source: 'photo', id: 'eyes', bake: 'ts', lashes: { count: 16 }, measured: [{ iris: { cx: 625.5, cy: 512, r: 15.5 }, corners: [{ x: 586.3, y: 514.4 }, { x: 651.5, y: 514.9 }], pupil: { cx: 625.5, cy: 512, r: 1.5, measured: true }, opening: [590, 651] }] } } },
    { id: 'strands', kind: 'image', imageFile: 'images/photo.png', madeBy: 'agent',
      recipe: { op: 'fieldStrokes', by: 'agent', at: 1764100000001, seed: 11, params: { source: 'photo', bake: 'native', spacing: 3.6, palette: { bands: 5, stops: [{ level: 20, color: [1, 2, 3] }] } } } },
    { id: 'plain', kind: 'image', imageFile: 'images/photo.png', madeBy: 'agent' },
    // no recipe, and it shares its file with nobody
    { id: 'bare', kind: 'image', imageFile: 'images/other.png', madeBy: 'agent' },
  ];
  writeFileSync(join(BASE, 'manifest.json'), JSON.stringify({ format: 'compo-project', version: 25, canvas: { width: 64, height: 48 }, layers }, null, 2));
  // a recipe the engine stamps itself: a baking op through the TS CLI
  const stamped = tsCli(['apply', BASE, '-']);
  void stamped;
  writeFileSync(join(BASE, 'ops.json'), JSON.stringify([{ op: 'replaceImage', id: 'plain', fill: { width: 64, height: 48, background: '#204060', shapes: [{ shape: 'rect', x: 1, y: 2, width: 10, height: 5, color: '#ff0000' }] } }]));
  const st = tsCli(['apply', BASE, join(BASE, 'ops.json')]);
  if (st.status !== 0) throw new Error(`the stamping op did not run: ${st.stderr || st.stdout}`);
  rmSync(join(BASE, 'ops.json'));
  // two snapshots and an interrupted one
  const stamp = (rel) => { const s = statSync(join(BASE, rel)); return `${s.size}:${Math.floor(s.mtimeMs)}`; };
  for (const [id, name, at, label] of [['s1', '第一次', 1000, '新建图层'], ['s2', '之后', 2000, undefined]]) {
    mkdirSync(join(BASE, 'snapshots', id), { recursive: true });
    writeFileSync(join(BASE, 'snapshots', id, 'snapshot.json'), JSON.stringify({ id, name, at, ...(label ? { label } : {}), files: { 'images/photo.png': stamp('images/photo.png') }, kept: [], lost: [] }));
  }
  mkdirSync(join(BASE, 'snapshots', 'interrupted'), { recursive: true });

  const copy = (name) => { const d = join(TMP, name); cpSync(BASE, d, { recursive: true }); return d; };
  const both = (args) => { const ts = tsCli(args), rs = rsCli(args); return { ts, rs, same: ts.status === rs.status && norm(ts.stdout) === norm(rs.stdout) }; };

  console.log('prune / recipe / snapshots: TS CLI against Rust CLI');
  // ---- prune: the listing is the command ----------------------------------------
  let r = both(['prune', BASE]);
  say(r.same && r.ts.status === 0, 'prune lists the same files in the same words', `ts ${r.ts.status}:\n${norm(r.ts.stdout)}\n      rust ${r.rs.status}:\n${norm(r.rs.stdout)}`);
  r = both(['prune', BASE, '--json']);
  say(r.same && r.ts.status === 0 && JSON.parse(r.ts.stdout).files.length === 3, 'prune --json is the same JSON', `ts:\n${norm(r.ts.stdout)}\n      rust:\n${norm(r.rs.stdout)}`);
  // a raster transform's recipe names the file it read (recipe.input, format
  // v26): a file the manifest names is referenced, so the hygiene does not
  // list it — on either engine
  {
    const withInput = copy('with-input');
    const without = copy('without-input');
    for (const d of [withInput, without]) {
      writeFileSync(join(d, 'images', 'old-read.png'), photo);
      const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
      if (d === withInput) m.layers.find((l) => l.id === 'strands').recipe.input = { file: 'images/old-read.png', stamp: '1:1' };
      writeFileSync(join(d, 'manifest.json'), JSON.stringify(m, null, 2));
    }
    const a = both(['prune', withInput, '--json']);
    const b = both(['prune', without, '--json']);
    say(a.same && b.same && JSON.parse(a.ts.stdout).files.length === 3 && JSON.parse(b.ts.stdout).files.length === 4,
      "a recipe's input is a file the manifest names: not listed by either engine", `with: ${norm(a.ts.stdout)}\n      rust: ${norm(a.rs.stdout)}\n      without: ${norm(b.ts.stdout)}`);
  }
  r = both(['prune', copy('ts-del'), '--delete']);
  const rsDel = rsCli(['prune', copy('rs-del'), '--delete']);
  // the directory names differ, so compare the lines after the first
  say(r.ts.status === 0 && rsDel.status === 0 && norm(r.ts.stdout).split('\n').slice(1).join('\n') === norm(rsDel.stdout).split('\n').slice(1).join('\n') && norm(r.ts.stdout).includes('— deleted'),
    'prune --delete says the same and deletes', `ts:\n${norm(r.ts.stdout)}\n      rust:\n${norm(rsDel.stdout)}`);
  const left = (d) => readdirSync(join(d, 'images'), { recursive: true }).sort().join(' ');
  say(left(join(TMP, 'ts-del')) === left(join(TMP, 'rs-del')) && !existsSync(join(TMP, 'rs-del', 'images', 'leftover.png')) && existsSync(join(TMP, 'rs-del', 'images', 'photo.png')),
    'the same files remain', `${left(join(TMP, 'ts-del'))} vs ${left(join(TMP, 'rs-del'))}`);
  // the snapshots' manifest still names the deleted… no: it names photo.png only. A snapshot naming a deleted file keeps it:
  r = both(['prune', join(TMP, 'no-such-project')]);
  say(r.ts.status !== 0 && r.rs.status !== 0, 'a missing project fails on both');

  // ---- recipe: what made a layer ------------------------------------------------
  for (const id of ['tones', 'glaze', 'eyes', 'strands', 'plain', 'photo']) {
    r = both(['recipe', BASE, id]);
    say(r.same && r.ts.status === 0 && JSON.parse(r.ts.stdout).rerun.length === 1, `recipe ${id}: the same record and rerun batch`, `ts:\n${norm(r.ts.stdout)}\n      rust:\n${norm(r.rs.stdout)}`);
  }
  // the glaze's recipe keeps what it measured for the record; a re-run measures again and leaves the ratios out
  r = both(['recipe', BASE, 'glaze']);
  { const batch = r.ts.status === 0 ? JSON.parse(r.ts.stdout).rerun[0] : null;
    say(r.same && !!batch && batch.op === 'portraitGlaze' && !('ratios' in batch) && batch.id === 'glaze-again' && batch.levels.length === 7 && batch.below === 'strands', 'a glaze recipe re-runs without its recorded ratios, and with its stops — alike on both engines'); }
  // …and the detail's recipe re-runs without what it measured, with its seed and its knobs
  r = both(['recipe', BASE, 'eyes']);
  { const batch = r.ts.status === 0 ? JSON.parse(r.ts.stdout).rerun[0] : null;
    say(r.same && !!batch && batch.op === 'portraitDetail' && !('measured' in batch) && batch.id === 'eyes-again' && batch.seed === 7 && batch.lashes.count === 16 && batch.bake === 'ts', 'a detail recipe re-runs without its recorded measurements, with its seed and its knobs — alike on both engines'); }
  r = both(['recipe', BASE, 'bare']);
  say(r.ts.status === 3 && r.rs.status === 3 && norm(r.ts.stderr) === norm(r.rs.stderr), 'a layer without a recipe: the same words, the same exit', `${r.ts.status}/${r.rs.status}: ${norm(r.ts.stderr)} | ${norm(r.rs.stderr)}`);
  r = both(['recipe', BASE, 'nope']);
  say(r.ts.status === 2 && r.rs.status === 2 && norm(r.ts.stderr) === norm(r.rs.stderr), 'a layer that is not there: the same words, the same exit', `${r.ts.status}/${r.rs.status}: ${norm(r.ts.stderr)} | ${norm(r.rs.stderr)}`);

  // ---- snapshots: the index the agent reads -------------------------------------
  r = both(['snapshots', BASE]);
  const list = r.ts.status === 0 ? JSON.parse(r.ts.stdout) : [];
  say(r.same && r.ts.status === 0 && list.length === 2 && list[0].id === 's2' && list[1].label === '新建图层', 'snapshots: newest first, a label only when there is one', `ts:\n${norm(r.ts.stdout)}\n      rust:\n${norm(r.rs.stdout)}`);
  const none = copy('none');
  rmSync(join(none, 'snapshots'), { recursive: true, force: true });
  r = both(['snapshots', none]);
  say(r.same && JSON.parse(r.ts.stdout).length === 0, 'a project without snapshots: an empty list', `ts: ${norm(r.ts.stdout)} | rust: ${norm(r.rs.stdout)}`);

  // ---- the Rust engine stamps what the TS engine stamps ------------------------
  // the same baking op through both engines: the same recipe on the same layers
  // (`at` is each process's own clock)
  const stamping = [{ op: 'replaceImage', id: 'strands', fill: { width: 64, height: 48, background: '#204060' } }];
  const sa = copy('ts-stamp'), sb = copy('rs-stamp');
  writeFileSync(join(sa, 'ops.json'), JSON.stringify(stamping));
  writeFileSync(join(sb, 'ops.json'), JSON.stringify(stamping));
  const tsApply = tsCli(['apply', sa, join(sa, 'ops.json')]);
  const rsApply = rsCli(['apply', sb, join(sb, 'ops.json')]);
  const strip = (d) => {
    const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
    for (const l of m.layers) if (l.recipe) delete l.recipe.at;
    return JSON.stringify(m);
  };
  say(tsApply.status === 0 && rsApply.status === 0 && strip(sa) === strip(sb), 'a baking op through both engines: the same recipe (it replaces one the layer had)', `ts exit ${tsApply.status}: ${norm(tsApply.stderr || tsApply.stdout).slice(0, 200)}\n      rust exit ${rsApply.status}: ${norm(rsApply.stderr || rsApply.stdout).slice(0, 200)}`);

  // ---- both engines are copy-on-write for the snapshots ------------------------
  const kept = (name) => {
    const d = copy(name);
    // a snapshot as the editor writes one: whole-millisecond stamps
    const s = statSync(join(d, 'images', 'other.png'));
    mkdirSync(join(d, 'snapshots', 'k'), { recursive: true });
    writeFileSync(join(d, 'snapshots', 'k', 'snapshot.json'), JSON.stringify({ id: 'k', name: 'k', at: 1, files: { 'images/other.png': `${s.size}:${Math.floor(s.mtimeMs)}` }, kept: [], lost: [] }));
    const ops = join(d, 'ops.json');
    writeFileSync(ops, JSON.stringify([{ op: 'replaceImage', id: 'bare', fill: { width: 64, height: 48, background: '#00ff00' } }]));
    return { d, ops, original: readFileSync(join(d, 'images', 'other.png')) };
  };
  const record = (d) => JSON.parse(readFileSync(join(d, 'snapshots', 'k', 'snapshot.json'), 'utf8'));
  const ka = kept('ts-cow');
  const kb = kept('rs-cow');
  const tsCow = tsCli(['apply', ka.d, ka.ops]);
  const rsCow = rsCli(['apply', kb.d, kb.ops]);
  const okCow = (k, ran) => ran.status === 0 && record(k.d).kept.join() === 'images/other.png' && record(k.d).lost.length === 0
    && readFileSync(join(k.d, 'snapshots', 'k', 'files', 'images', 'other.png')).equals(k.original);
  say(okCow(ka, tsCow) && okCow(kb, rsCow), 'apply through either engine keeps the snapshot\'s copy of the file it replaces',
    `ts exit ${tsCow.status}: ${JSON.stringify(record(ka.d))} | rust exit ${rsCow.status}: ${JSON.stringify(record(kb.d))}`);
} catch (e) {
  failed++;
  console.error('FAIL  the gate did not finish\n', e instanceof Error ? e.message : e);
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`hygiene parity: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
