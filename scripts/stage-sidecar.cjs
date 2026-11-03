/**
 * Stages the native engine binary as the Tauri sidecar (bundle.externalBin
 * requires the target-triple-suffixed name). gui:build runs this first.
 */
const { existsSync, mkdirSync, copyFileSync, statSync } = require('node:fs');
const { join, resolve } = require('node:path');
const repo = resolve(__dirname, '..');
const src = join(repo, 'engine-rs', 'target', 'release', 'compo-rs.exe');
if (!existsSync(src)) {
  console.error('stage-sidecar: engine binary missing — cargo build --release in engine-rs first');
  process.exit(1);
}
const triple = 'x86_64-pc-windows-msvc';
const dir = join(repo, 'src-tauri', 'binaries');
mkdirSync(dir, { recursive: true });
const dst = join(dir, `compo-rs-${triple}.exe`);
copyFileSync(src, dst);
const mb = (statSync(dst).size / 1048576).toFixed(1);
console.log(`stage-sidecar: compo-rs → ${dst} (${mb} MB)`);
