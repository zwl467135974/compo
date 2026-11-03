/**
 * rust-watch-smoke — the native live-view gate (R6): `compo-rs watch` serves
 * the page, the render PNG, the manifest JSON, an SSE first-frame event, and
 * hot-reloads (an edit bumps the SSE version within the debounce window).
 * Run: node scripts/rust-watch-smoke.mjs
 */
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const RUST = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(RUST)) {
  console.log('building engine-rs …');
  const b = spawnSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'engine-rs', 'Cargo.toml')], { stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), 'compo-watch-'));
mkdirSync(join(dir, 'images'), { recursive: true });
{
  const cv = createCanvas(200, 150);
  const x = cv.getContext('2d');
  x.fillStyle = '#204090';
  x.fillRect(0, 0, 200, 150);
  writeFileSync(join(dir, 'images', 'photo.png'), cv.toBuffer('image/png'));
}
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 3, canvas: { width: 200, height: 150 },
  layers: [{ id: 'bg', kind: 'image', name: 'bg', imageFile: 'images/photo.png', opacity: 1 }],
}) + '\n');

const PORT = 3993;
const server = spawn(RUST, ['watch', dir, '--port', String(PORT)], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, failCount = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else failCount++;
  console.log(`  ${ok ? 'ok' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const get = (path) => new Promise((res, rej) => {
  import('node:http').then(({ default: http }) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path }, (r) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', rej);
    req.setTimeout(8000, () => { req.destroy(); rej(new Error('timeout')); });
  });
});

try {
  // the server renders the first frame before accepting — retry until up
  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
    await sleep(250);
    page = await get('/').catch(() => null);
  }
  check('GET / serves the page', page?.status === 200 && page.headers['content-type']?.includes('text/html'), page ? `${page.body.length} B` : 'unreachable');
  const png = await get('/render');
  check('GET /render serves the PNG', png.status === 200 && png.body.slice(0, 4).toString('hex') === '89504e47', `${png.body.length} B`);
  const man = await get('/manifest');
  const manifestOk = man.status === 200 && JSON.parse(man.body.toString()).canvas.width === 200;
  check('GET /manifest serves the manifest', manifestOk);
  // the SSE first frame arrives on connect
  const first = await new Promise((res) => {
    import('node:http').then(({ default: http }) => {
      const req = http.get({ host: '127.0.0.1', port: PORT, path: '/events' }, (r) => {
        let acc = '';
        r.on('data', (c) => {
          acc += c.toString();
          if (acc.includes('event: change')) {
            const line = acc.split('\n').find((l) => l.startsWith('data: '));
            res(JSON.parse(line.slice(6)));
          }
        });
      });
      req.on('error', () => res(null));
    });
    setTimeout(() => res(null), 8000);
  });
  check('GET /events pushes the first frame', first && first.version >= 1 && !first.error, first ? `v${first.version}, ${first.renderMs} ms` : 'timeout');
  // hot reload: an edit bumps the version inside the debounce window
  const lastVersion = first.version;
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  m.layers.push({ id: 'zz', kind: 'image', name: 'zz', imageFile: 'images/photo.png', opacity: 0.5 });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
  const bumped = await new Promise((res) => {
    const start = Date.now();
    const poll = async () => {
      const ev = await new Promise((res2) => {
        import('node:http').then(({ default: http }) => {
          const req = http.get({ host: '127.0.0.1', port: PORT, path: '/events' }, (r) => {
            let acc = '';
            r.on('data', (c) => {
              acc += c.toString();
              if (acc.includes('event: change')) {
                const line = acc.split('\n').find((l) => l.startsWith('data: '));
                res2(JSON.parse(line.slice(6)));
              }
            });
          });
          req.on('error', () => res2(null));
        });
        setTimeout(() => res2(null), 3000);
      });
      if (ev && ev.version > lastVersion) res(ev);
      else if (Date.now() - start < 6000) await sleep(300).then(poll);
      else res(null);
    };
    poll();
  });
  check('an edit hot-reloads (SSE version bumps)', bumped && bumped.layers === 2, bumped ? `v${bumped.version}, ${bumped.layers} layers` : 'timeout');
} catch (e) {
  failCount++;
  console.log(`  FAIL  ${e.message}`);
}

server.kill();
await sleep(200);
rmSync(dir, { recursive: true, force: true });
console.log(`\nwatch smoke gate: ${failCount === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + failCount})`);
process.exit(failCount === 0 ? 0 : 1);
