#!/usr/bin/env node
// crops.mjs — T02 acceptance: per-crop declared verification + a parsed
// BATCH verdict. usage: node crops.mjs <cropsRoot>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: crops.mjs <root>"); process.exit(2); }
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const stems = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const all = { root, crops: [], pass: true };

for (const stem of stems) {
  const dir = join(root, stem);
  const SPEC = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"));
  const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
  const cv = createCanvas(del.width, del.height);
  const x = cv.getContext("2d");
  x.drawImage(del, 0, 0);
  const d = x.getImageData(0, 0, del.width, del.height).data;
  const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };

  const src = await loadImage(readFileSync(join(dir, "images", "source.jpg")));
  const rc = createCanvas(src.width, src.height); const rx = rc.getContext("2d");
  rx.drawImage(src, 0, 0);
  const rd = rx.getImageData(0, 0, src.width, src.height).data;

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  check(`dims ${SPEC.W}×${SPEC.H}`, del.width === SPEC.W && del.height === SPEC.H, `${del.width}×${del.height}`);

  // the fingerprint window vs the source mapped (the crop pin)
  {
    const [wx, wy, ww, wh] = SPEC.fp;
    const [ox, oy] = SPEC.crop;
    let sum = 0, n = 0;
    for (let yy = 0; yy < wh; yy += 3) for (let xx = 0; xx < ww; xx += 3) {
      const p = get(wx + xx, wy + yy); const ri = ((oy + wy + yy) * src.width + (ox + wx + xx)) * 4;
      sum += Math.max(Math.abs(p[0] - rd[ri]), Math.abs(p[1] - rd[ri + 1]), Math.abs(p[2] - rd[ri + 2])); n++;
    }
    const mean = sum / n;
    check(`fingerprint (mean Δ≤10)`, mean <= 10, `mean Δ${mean.toFixed(1)}`);
  }

  const pass = checks.every((c) => c.ok);
  all.pass = all.pass && pass;
  all.crops.push({ stem, pass, checks });
  for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  [${stem}] ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
}

console.error(`\nVERDICT ${all.pass ? "PASS" : "FAIL"} ${all.crops.filter((c) => c.pass).length}/${all.crops.length} crops`);
console.log(JSON.stringify(all));
