/**
 * The watcher's single-instance guard (the iteration list's 3.11). Two
 * `compo watch` on one project double every render and serve the same
 * picture from two ports; the second used to start without a word.
 *
 * The lock lives in the OS temp dir, keyed by the resolved project path —
 * not in the project, which the watcher itself watches (a lock there would
 * fire a render on the way in and on the way out) and which `compo pack`
 * packs whole. Each claim has a token-specific lease file. That matters on
 * takeover: an old handle can remove or update only its own lease, never the
 * new owner's file. A short-lived claim marker serializes the scan/remove/
 * create transaction so two fresh processes cannot both get in.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export interface WatchLock {
  pid: number;
  /** A process-local owner token; it names this claim's lease file. */
  token: string;
  /** 0 until the server is listening */
  port: number;
  /** epoch ms */
  at: number;
}

type LockEntry = { file: string; lock: WatchLock };

export const lockFileOf = (absRoot: string): string => {
  const key = process.platform === 'win32' ? absRoot.toLowerCase() : absRoot;
  return join(tmpdir(), 'compo-watch', `${createHash('sha1').update(key).digest('hex')}.lock`);
};

const claimFileOf = (base: string): string => `${base}.claim`;
const leaseFileOf = (base: string, token: string): string => `${base}.${token}`;

function parseLockFile(file: string): WatchLock | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<WatchLock>;
    const pid = raw.pid;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
    const token = typeof raw.token === 'string' && raw.token ? raw.token : `legacy-${pid}-${raw.at ?? 0}`;
    const port = raw.port;
    const at = raw.at;
    return {
      pid,
      token,
      port: typeof port === 'number' && Number.isInteger(port) && port >= 0 ? port : 0,
      at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
    };
  } catch {
    return null; // no lock, a partial write, or not one of ours
  }
}

function lockEntries(absRoot: string): LockEntry[] {
  const base = lockFileOf(absRoot);
  const dir = dirname(base);
  const prefix = `${basename(base)}.`;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    // no lock directory yet
  }
  const files = [
    base,
    ...names.filter((name) => name.startsWith(prefix) && name !== `${basename(base)}.claim`).map((name) => join(dir, name)),
  ];
  const entries: LockEntry[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file)) continue;
    seen.add(file);
    const lock = parseLockFile(file);
    if (lock) entries.push({ file, lock });
  }
  return entries;
}

export function readWatchLock(absRoot: string): WatchLock | null {
  const entries = lockEntries(absRoot);
  return entries.sort((a, b) => a.lock.at - b.lock.at).at(-1)?.lock ?? null;
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it runs, we may not signal it; ESRCH: nothing by that pid
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const writeExclusive = (file: string, value: string): boolean => {
  try {
    const fd = openSync(file, 'wx');
    try {
      writeSync(fd, value, undefined, 'utf8');
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
};

const replaceOwned = (file: string, value: string): void => {
  try {
    const fd = openSync(file, 'r+');
    try {
      ftruncateSync(fd, 0);
      writeSync(fd, value, undefined, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    // A --force takeover removed this claim's lease; a late port update is
    // intentionally ignored instead of recreating the old lease.
  }
};

const removeFile = (file: string): void => {
  try {
    unlinkSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
};

function acquireClaim(base: string, token: string): void {
  const marker = claimFileOf(base);
  const value = JSON.stringify({ pid: process.pid, token, at: Date.now() });
  for (let attempt = 0; ; attempt++) {
    if (writeExclusive(marker, value)) return;
    const prior = parseLockFile(marker);
    if (!prior || isRunning(prior.pid)) {
      // A live claim marker is normally only held for a few synchronous file
      // operations. A partially-written marker is busy too: another process
      // may have created it but not finished its one synchronous write yet.
      if (attempt < 20) {
        const wait = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(wait, 0, 0, 5);
        continue;
      }
      if (prior) throw new Error(`compo watch: another watcher is claiming this project (pid ${prior.pid})`);
    }
    removeFile(marker);
  }
}

function releaseClaim(base: string, token: string): void {
  const marker = claimFileOf(base);
  const prior = parseLockFile(marker);
  if (prior?.pid === process.pid && prior.token === token) removeFile(marker);
}

/** Takes the lock for this process, or throws the sentence that says who
 *  holds it and where it is serving. `force` takes it over regardless.
 *  Returns the ownership token that must be used for later updates/releases. */
export function claimWatch(absRoot: string, force = false): string {
  const base = lockFileOf(absRoot);
  mkdirSync(dirname(base), { recursive: true });
  const token = randomUUID();
  acquireClaim(base, token);
  try {
    const entries = lockEntries(absRoot);
    const live = entries.filter(({ lock }) => isRunning(lock.pid));
    if (live.length && !force) {
      const prior = live.sort((a, b) => a.lock.at - b.lock.at).at(-1)!.lock;
      throw new Error(
        `compo watch: "${absRoot}" is already watched — pid ${prior.pid}${prior.port ? `, live at http://127.0.0.1:${prior.port}` : ''}. `
        + 'One watcher per project: open that address, or stop that one first (--force takes the lock over).',
      );
    }
    // Force removes every older lease. Old handles can only update/remove
    // those exact paths, so none of their late cleanup can touch this claim.
    for (const { file } of entries) removeFile(file);
    const lease = leaseFileOf(base, token);
    const value = JSON.stringify({ pid: process.pid, token, port: 0, at: Date.now() } satisfies WatchLock);
    if (!writeExclusive(lease, value)) throw new Error('compo watch: could not create an instance lease');
    return token;
  } finally {
    releaseClaim(base, token);
  }
}

/** Records the port once the server listens, on this claim's lease only. */
export function noteWatchPort(absRoot: string, port: number, token: string): void {
  const lease = leaseFileOf(lockFileOf(absRoot), token);
  const lock = parseLockFile(lease);
  if (!lock || lock.pid !== process.pid || lock.token !== token) return;
  replaceOwned(lease, JSON.stringify({ ...lock, port } satisfies WatchLock));
}

/** Gives the lock up — only this process's claim lease is ever removed. */
export function releaseWatch(absRoot: string, token: string): void {
  const lease = leaseFileOf(lockFileOf(absRoot), token);
  const lock = parseLockFile(lease);
  if (!lock || lock.pid !== process.pid || lock.token !== token) return;
  removeFile(lease);
}
