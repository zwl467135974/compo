/**
 * Editor build. `npm run editor:dev` serves the app with a dev-only fs API
 * (jail: repo root) so the editor runs and is testable in a plain browser;
 * the Tauri shell swaps in real IPC. `npm run editor:build` emits to ../gui,
 * which is the shell's frontendDist.
 */
import { defineConfig, type Plugin } from 'vite';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCmykProfiles } from '../src/cmyk-node.js';
import { buildMcpHostInfo, connectMcpClient, writeMcpSettings, type McpClientId } from '../src/mcp-settings.js';

const root = dirname(fileURLToPath(import.meta.url)); // editor/
const repo = resolve(root, '..');

interface ProjectPayload {
  dir: string;
  manifest: unknown;
  files: Record<string, string>; // relPath -> data URL
}

function collectReferencedFiles(manifest: unknown): string[] {
  const layers = (manifest as { layers?: Array<Record<string, unknown>> }).layers ?? [];
  const files = new Set<string>();
  for (const layer of layers) {
    if (typeof layer.imageFile === 'string') files.add(layer.imageFile);
    const mask = layer.mask as { file?: unknown } | undefined;
    if (mask && typeof mask.file === 'string') files.add(mask.file);
  }
  return [...files];
}

/** A path inside one project folder, or an error. `rel` "" is the folder
 *  itself — allowed only where a listing asks for it, never a deletion. The
 *  dev jail is the repo; a project command stays in its project. */
function insideProject(dir: string, rel: string, allowRoot: boolean): string {
  const project = resolve(repo, dir);
  const abs = rel ? resolve(project, rel) : project;
  if (abs !== project && abs.startsWith(project + sep)) return abs;
  if (abs === project && allowRoot) return abs;
  throw new Error(`"${rel}" is outside the project`);
}

function readProject(dir: string): ProjectPayload {
  const manifestText = readFileSync(resolve(repo, dir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestText);
  const files: Record<string, string> = {};
  for (const rel of collectReferencedFiles(manifest)) {
    const bytes = readFileSync(resolve(repo, dir, rel));
    files[rel] = `data:image/png;base64,${bytes.toString('base64')}`;
  }
  return { dir, manifest, files };
}

/** Dev-only stand-in for the Tauri IPC surface. Never compiled into builds. */
function devApi(): Plugin {
  return {
    name: 'compo-dev-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/dev-api', (req, res) => {
        const send = (code: number, body: unknown): void => {
          res.statusCode = code;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(body));
        };
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          try {
            if (req.url?.startsWith('/write-image-bytes')) {
              // binary body (no JSON, no base64) — the PSD import worker
              // streams each layer PNG here as it encodes it
              const dir = new URL(req.url, 'http://x').searchParams.get('dir');
              const rel = new URL(req.url, 'http://x').searchParams.get('rel');
              if (!dir || !rel) return send(400, { error: 'dir and rel required' });
              const abs = resolve(repo, dir, rel);
              mkdirSync(dirname(abs), { recursive: true });
              writeFileSync(abs, Buffer.concat(chunks));
              return send(200, { ok: true });
            }
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
            // before `/project`: that handler matches by prefix
            if (req.url?.startsWith('/manifest-read')) {
              // the manifest alone — the external watch reads an agent's write
              // without shipping every pixel
              const dir = new URL(req.url, 'http://x').searchParams.get('dir');
              if (!dir) return send(400, { error: 'dir required' });
              try {
                return send(200, { manifest: JSON.parse(readFileSync(resolve(repo, dir, 'manifest.json'), 'utf8')) });
              } catch {
                return send(200, { manifest: null });
              }
            }
            if (req.url?.startsWith('/project-stat')) {
              // mtime + size of the manifest and of every file under images/:
              // which pixels an external write changed, in one call
              const dir = new URL(req.url, 'http://x').searchParams.get('dir');
              if (!dir) return send(400, { error: 'dir required' });
              const abs = resolve(repo, dir);
              const statOf = (p: string): { mtimeMs: number; size: number } | null => {
                try {
                  const st = statSync(p);
                  return { mtimeMs: st.mtimeMs, size: st.size };
                } catch {
                  return null;
                }
              };
              const files: Record<string, { mtimeMs: number; size: number }> = {};
              const walk = (rel: string): void => {
                for (const entry of readdirSync(resolve(abs, rel), { withFileTypes: true })) {
                  const child = `${rel}/${entry.name}`;
                  if (entry.isDirectory()) walk(child);
                  else files[child] = statOf(resolve(abs, child))!;
                }
              };
              try {
                walk('images');
              } catch {
                // a project with no images yet
              }
              return send(200, { manifest: statOf(resolve(abs, 'manifest.json')), files });
            }
            if (req.url?.startsWith('/list-dir')) {
              // the entries directly under one project folder ("" = the project
              // root): the editor's history snapshots live in snapshots/, and
              // project-stat walks images/ only
              const q = new URL(req.url, 'http://x').searchParams;
              const dir = q.get('dir');
              if (!dir) return send(400, { error: 'dir required' });
              try {
                return send(200, readdirSync(insideProject(dir, q.get('rel') ?? '', true)).sort());
              } catch {
                return send(200, []); // no such folder yet: there is nothing in it
              }
            }
            if (req.url === '/delete-path') {
              // a file the hygiene dialog listed, or a snapshot that is done with
              try {
                const rel = String(body.rel ?? '');
                const abs = insideProject(String(body.dir), rel, false);
                if (rel === 'manifest.json') return send(403, { error: 'refusing to delete manifest.json' });
                if (existsSync(abs)) rmSync(abs, { recursive: true, force: true });
                return send(200, { ok: true });
              } catch (e) {
                return send(403, { error: (e as Error).message });
              }
            }
            if (req.url?.startsWith('/project')) {
              const dir = new URL(req.url, 'http://x').searchParams.get('dir');
              if (!dir) return send(400, { error: 'dir required' });
              return send(200, readProject(dir));
            }
            if (req.url === '/manifest') {
              const abs = resolve(repo, body.dir, 'manifest.json');
              const tmp = `${abs}.tmp`;
              writeFileSync(tmp, body.json, 'utf8');
              renameSync(tmp, abs);
              return send(200, { ok: true });
            }
            if (req.url === '/copy-image') {
              const abs = resolve(repo, body.dir, body.dst);
              mkdirSync(dirname(abs), { recursive: true });
              copyFileSync(resolve(repo, body.dir, body.src), abs);
              return send(200, { ok: true });
            }
            if (req.url === '/save-as') {
              mkdirSync(resolve(repo, body.dst, 'images'), { recursive: true });
              for (const [rel, dataUrl] of Object.entries(body.files as Record<string, string>)) {
                writeFileSync(resolve(repo, body.dst, rel), Buffer.from(dataUrl.split(',')[1], 'base64'));
              }
              const abs = resolve(repo, body.dst, 'manifest.json');
              writeFileSync(abs, body.json, 'utf8');
              return send(200, { ok: true, dir: body.dst });
            }
            if (req.url === '/write-image') {
              // paint results: data URL -> project-relative PNG
              const abs = resolve(repo, body.dir, body.rel);
              mkdirSync(dirname(abs), { recursive: true });
              writeFileSync(abs, Buffer.from(String(body.dataUrl).split(',')[1], 'base64'));
              return send(200, { ok: true });
            }
            if (req.url === '/write-images') {
              // batched variant of /write-image — big imports pay one request
              // per batch instead of one per layer PNG
              for (const it of body.items as Array<{ rel: string; dataUrl: string }>) {
                const abs = resolve(repo, body.dir, it.rel);
                mkdirSync(dirname(abs), { recursive: true });
                writeFileSync(abs, Buffer.from(String(it.dataUrl).split(',')[1], 'base64'));
              }
              return send(200, { ok: true });
            }
            if (req.url?.startsWith('/manifest-stat')) {
              const dir = new URL(req.url, 'http://x').searchParams.get('dir');
              if (!dir) return send(400, { error: 'dir required' });
              try {
                const st = statSync(resolve(repo, dir, 'manifest.json'));
                return send(200, { mtimeMs: st.mtimeMs, size: st.size });
              } catch {
                return send(200, null);
              }
            }
            if (req.url?.startsWith('/read-file')) {
              // test support: stream a repo-relative file's raw bytes so an
              // automated browser run can feed the real import path (the
              // file picker cannot be driven from outside the page)
              const rel = new URL(req.url, 'http://x').searchParams.get('path');
              if (!rel) return send(400, { error: 'path required' });
              const abs = resolve(repo, rel);
              if (!abs.startsWith(repo)) return send(403, { error: 'outside repo' });
              res.statusCode = 200;
              res.setHeader('content-type', 'application/octet-stream');
              res.setHeader('content-length', String(statSync(abs).size));
              createReadStream(abs).pipe(res);
              return;
            }
            if (req.url?.startsWith('/cmyk-profiles')) {
              // CMYK soft proofing: the OS-installed profiles (name + size);
              // bytes come separately so listing stays small
              return send(200, listCmykProfiles().map((p) => ({ name: p.name, size: statSync(p.path).size })));
            }
            if (req.url?.startsWith('/cmyk-profile?')) {
              const name = new URL(req.url, 'http://x').searchParams.get('name');
              if (!name) return send(400, { error: 'name required' });
              const hit = listCmykProfiles().find((p) => p.name.toLowerCase() === name.toLowerCase());
              if (!hit) return send(404, { error: `no CMYK profile named ${name}` });
              return send(200, { bytes: readFileSync(hit.path).toString('base64') });
            }
            if (req.url === '/mcp-info' || req.url === '/mcp-settings' || req.url === '/mcp-connect') {
              const rsBin = resolve(repo, 'engine-rs/target/release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
              const isNative = existsSync(rsBin);
              const binaryPath = isNative ? rsBin : resolve(repo, 'src/mcp.ts');
              if (req.url === '/mcp-info') {
                return send(200, buildMcpHostInfo(binaryPath, isNative));
              }
              if (req.url === '/mcp-settings') {
                writeMcpSettings({
                  ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
                  ...(typeof body.agentDir === 'string' ? { agentDir: body.agentDir } : {}),
                });
                return send(200, buildMcpHostInfo(binaryPath, isNative));
              }
              const client = body.client as McpClientId;
              if (client !== 'codex' && client !== 'claudeDesktop' && client !== 'cursor') {
                return send(400, { error: `unknown client: ${String(body.client)}` });
              }
              return send(200, connectMcpClient(client, Boolean(body.connect), binaryPath, isNative));
            }
            if (req.url === '/dump') {
              // test support: write a posted data URL to a repo-relative file
              const abs = resolve(repo, body.path);
              writeFileSync(abs, Buffer.from(String(body.dataUrl).split(',')[1], 'base64'));
              return send(200, { ok: true, path: body.path });
            }
            send(404, { error: `unknown ${req.url}` });
          } catch (e) {
            send(500, { error: e instanceof Error ? e.message : String(e) });
          }
        });
      });
    },
  };
}

/** Dev + build asset routes for bundled binaries (ML model, Camera Raw
 *  tables): each is served from the repo in dev, and the build copies it
 *  into gui/ (the Tauri frontendDist) so the desktop shell ships it
 *  verbatim — no runtime downloads. The onnxruntime-web wasm binary is
 *  emitted by vite itself as a code-split asset; nothing to configure.
 *  Only the editor's default tier (u2netp, 4.6 MB) is COPIED into the
 *  app assets — the heavy tiers (u2net 88 MB, birefnet_lite 114 MB) ship
 *  once, via the Tauri bundle resources, and the editor loads them from
 *  the resource dir; copying them here too would put 200 MB of onnx in
 *  the installer twice. Dev still serves every tier from the repo. */
function mlAssets(): Plugin {
  const bundled: Array<[string, string]> = [
    ['/models/u2netp.onnx', 'models/u2netp.onnx'],
    ['/assets/camera-raw-tables.gz', 'assets/camera-raw-tables.gz'],
    // T11: the paint engine's wasm shell (built by cargo into the target
    // dir — `cargo build --release --lib --target wasm32-unknown-unknown`
    // in engine-rs, after any change under engine-rs/src/paint)
    ['/assets/compo-paint.wasm', 'engine-rs/target/wasm32-unknown-unknown/release/compo_paint_wasm.wasm'],
  ];
  const devOnly: Array<[string, string]> = [
    ['/models/u2net.onnx', 'models/u2net.onnx'],
    ['/models/birefnet_lite.onnx', 'models/birefnet_lite.onnx'],
    // the face-parsing model ships in the Tauri bundle resources too; dev
    // serves it from the repo, or the panel's parse button has no model
    ['/models/face-parse-r18.onnx', 'models/face-parse-r18.onnx'],
  ];
  let building = false;
  return {
    name: 'compo-ml-assets',
    configResolved(config) {
      // the dev server runs closeBundle too, each time it restarts (a change
      // to this file restarts it): only a build writes into gui/
      building = config.command === 'build';
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const hit = [...bundled, ...devOnly].find(([route]) => req.url === route);
        if (hit) {
          try {
            const bytes = readFileSync(resolve(repo, hit[1]));
            res.statusCode = 200;
            res.setHeader('content-type', 'application/octet-stream');
            res.setHeader('content-length', String(bytes.byteLength));
            res.end(bytes);
          } catch {
            res.statusCode = 404;
            res.end('not found');
          }
          return;
        }
        next();
      });
    },
    closeBundle() {
      if (!building) return;
      for (const [route, file] of bundled) {
        // the ROUTE says where the app asks for it (/assets/x → gui/assets/x).
        // The source path was used as the destination, so the paint engine's
        // wasm — the one entry whose source is not under the repo's assets —
        // landed in gui/engine-rs/target/… and the packaged app never had it
        const dest = resolve(repo, 'gui', route.slice(1));
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(resolve(repo, file), dest);
      }
    },
  };
}

export default defineConfig({
  root,
  plugins: [devApi(), mlAssets()],
  clearScreen: false,
  server: { port: 1421, strictPort: true },
  build: { outDir: resolve(root, '../gui'), emptyOutDir: true },
});
