/**
 * The 3.11 watcher instance guard: one live watcher per project, explicit
 * force takeover, stale-PID recovery, and cleanup when a handle closes.
 * Run: npx tsx test/watch-lock.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { claimWatch, lockFileOf, noteWatchPort, readWatchLock, releaseWatch } from '../src/watch-lock.js';
import { startWatch } from '../src/watch.js';

const root = mkdtempSync(join(tmpdir(), 'compo-watch-lock-'));
const project = join(root, 'project');
mkdirSync(join(project, 'images'), { recursive: true });
writeFileSync(join(project, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 25,
  canvas: { width: 32, height: 24 }, layers: [],
}, null, 2) + '\n');
const absProject = resolve(project);

let passed = 0;
let failed = 0;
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

function clearLock(): void {
  rmSync(lockFileOf(absProject), { force: true });
}

await test('first claim records this process and refuses a second live claim', () => {
  clearLock();
  const token = claimWatch(absProject);
  try {
    const lock = readWatchLock(absProject);
    assert.ok(lock);
    assert.equal(lock.pid, process.pid);
    assert.equal(lock.token, token);
    assert.equal(lock.port, 0);
    assert.throws(() => claimWatch(absProject), /already watched/);
  } finally {
    releaseWatch(absProject, token);
  }
  assert.equal(readWatchLock(absProject), null);
});

await test('port updates and owner checks protect the lock', () => {
  clearLock();
  const token = claimWatch(absProject);
  try {
    noteWatchPort(absProject, 4312, token);
    assert.equal(readWatchLock(absProject)?.port, 4312);
    releaseWatch(absProject, 'some-other-claim');
    assert.equal(readWatchLock(absProject)?.token, token);
  } finally {
    releaseWatch(absProject, token);
  }
});

await test('force takeover leaves the new claim safe from the old handle', () => {
  clearLock();
  const first = claimWatch(absProject);
  const second = claimWatch(absProject, true);
  try {
    assert.notEqual(second, first);
    assert.equal(readWatchLock(absProject)?.token, second);
    releaseWatch(absProject, first);
    assert.equal(readWatchLock(absProject)?.token, second);
  } finally {
    releaseWatch(absProject, second);
  }
  assert.equal(readWatchLock(absProject), null);
});

await test('a dead-PID lock is taken over', () => {
  clearLock();
  const file = lockFileOf(absProject);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ pid: 2147483647, token: 'stale', port: 3999, at: 1 }));
  const token = claimWatch(absProject);
  try {
    assert.equal(readWatchLock(absProject)?.token, token);
    assert.equal(readWatchLock(absProject)?.pid, process.pid);
  } finally {
    releaseWatch(absProject, token);
  }
});

await test('startWatch records its port and close releases the lock idempotently', async () => {
  clearLock();
  const handle = await startWatch(absProject, { port: 0 });
  try {
    assert.equal(readWatchLock(absProject)?.pid, process.pid);
    assert.equal(readWatchLock(absProject)?.port, handle.port);
    await assert.rejects(() => startWatch(absProject, { port: 0 }), /already watched/);
  } finally {
    await handle.close();
    await handle.close();
  }
  assert.equal(readWatchLock(absProject), null);
  assert.equal(existsSync(lockFileOf(absProject)), false);
});

await test('a forced watcher survives closing the watcher it replaced', async () => {
  clearLock();
  const first = await startWatch(absProject, { port: 0 });
  const second = await startWatch(absProject, { port: 0, force: true });
  try {
    const lock = readWatchLock(absProject);
    assert.ok(lock);
    assert.equal(lock.port, second.port);
    await first.close();
    assert.equal(readWatchLock(absProject)?.port, second.port);
  } finally {
    await second.close();
  }
  assert.equal(readWatchLock(absProject), null);
});

clearLock();
rmSync(root, { recursive: true, force: true });
console.log(`\nwatch-lock: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
