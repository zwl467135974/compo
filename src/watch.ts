/**
 * Live view: file-watch a project and serve the render to the browser —
 * the audience is a human watching an agent edit in real time.
 *
 * SSE pushes a change event whenever manifest.json or images/ change (debounced:
 * ops batches rewrite the manifest and several pixel files at once). The page
 * swaps the render, shows timing; invalid mid-edit states surface the full
 * validation issue list while the last good render stays up.
 */
import { watch, type FSWatcher } from 'node:fs';
import { createServer, type ServerResponse, type Server } from 'node:http';
import { resolve } from 'node:path';
import { loadProject, CompoValidationError } from './loader.js';
import { renderProjectPng } from './render.js';

export interface WatchHandle {
  port: number;
  close(): Promise<void>;
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>compo — live</title><style>
  body{margin:0;background:#111;color:#ddd;font:13px/1.4 system-ui,sans-serif;display:flex;flex-direction:column;height:100vh}
  header{display:flex;gap:16px;padding:6px 12px;background:#000;border-bottom:1px solid #333;align-items:baseline}
  .stage{flex:1;display:grid;place-items:center;background:repeating-conic-gradient(#222 0 25%,#181818 0 50%) 0 0/24px 24px;overflow:auto}
  img{max-width:100%;max-height:100%;image-rendering:pixelated}
  .err{white-space:pre-wrap;color:#f88;font:12px/1.4 ui-monospace,monospace;max-height:40vh;overflow:auto;padding:8px 12px;background:#201010;display:none}
  #status.err-on{color:#f88}
</style></head><body>
<header><b>compo live</b><span id="status">rendering…</span><span id="layers"></span></header>
<div class="err" id="err"></div>
<div class="stage"><img id="view" alt="render"></div>
<script>
const $ = (id) => document.getElementById(id);
const es = new EventSource('/events');
es.addEventListener('change', (e) => {
  const d = JSON.parse(e.data);
  const status = $('status');
  status.textContent = d.error ? 'invalid' : d.renderMs + ' ms';
  status.classList.toggle('err-on', !!d.error);
  $('layers').textContent = d.error ? '' : d.layers + ' layers';
  const err = $('err');
  if (d.error) { err.style.display = 'block'; err.textContent = d.error; }
  else { err.style.display = 'none'; $('view').src = '/render?v=' + d.version; }
});
</script></body></html>`;

export function startWatch(root: string, opts: { port?: number } = {}): Promise<WatchHandle> {
  const absRoot = resolve(root);
  const clients = new Set<ServerResponse>();
  let version = 0;
  let png: Buffer | null = null;
  let renderMs = 0;
  let layerCount = 0;
  let lastError: string | null = null;
  let timer: NodeJS.Timeout | null = null;

  const notify = (only?: ServerResponse): void => {
    const payload = JSON.stringify({
      version, renderMs: +renderMs.toFixed(1), layers: layerCount, error: lastError,
    });
    const targets = only ? [only] : clients;
    for (const res of targets) res.write(`event: change\ndata: ${payload}\n\n`);
  };

  const render = async (): Promise<void> => {
    try {
      const project = loadProject(absRoot);
      const t0 = performance.now();
      png = await renderProjectPng(project);
      renderMs = performance.now() - t0;
      layerCount = project.manifest.layers.length;
      lastError = null;
    } catch (e) {
      // mid-edit states are expected — keep the last good render on screen
      lastError = e instanceof CompoValidationError ? e.message : String(e);
    }
    version++;
    notify();
  };

  const server: Server = createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    } else if (url === '/render') {
      if (!png) { res.writeHead(503); res.end('not rendered yet'); return; }
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache' });
      res.end(png);
    } else if (url === '/manifest') {
      try {
        const project = loadProject(absRoot);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(project.manifest));
      } catch (e) {
        res.writeHead(422, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(e instanceof Error ? e.message : String(e));
      }
    } else if (url === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      clients.add(res);
      notify(res); // a freshly opened page gets the current state immediately
      req.on('close', () => clients.delete(res));
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });

  const watcher: FSWatcher = watch(absRoot, { recursive: true }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void render(); }, 150);
  });

  return new Promise((resolveStarted) => {
    server.listen(opts.port ?? 0, '127.0.0.1', async () => {
      const port = (server.address() as { port: number }).port;
      await render(); // first frame before we report readiness
      resolveStarted({
        port,
        close: async () => {
          watcher.close();
          for (const res of clients) res.end();
          server.closeAllConnections();
          await new Promise<void>((r) => server.close(() => r()));
        },
      });
    });
  });
}
